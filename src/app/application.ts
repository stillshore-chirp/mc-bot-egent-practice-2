import type { Bot } from "mineflayer";
import type { Point } from "../minecraft/survey.js";
import type { Expedition } from "../player/runtime.js";
export type ExpeditionFactory = (
  bot: Bot,
  allowed: (p: Point) => boolean,
) => Expedition;
import { playRecording } from "../evaluation/play.js";
import { Recorder } from "../dashboard/recorder.js";
import { ControlRoom } from "../control/room.js";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import OpenAI from "openai";
import type { Logger } from "pino";

import {
  DashboardHttpServer,
  type DashboardSnapshot,
} from "../dashboard/http-server.js";
import { ConnectionManager } from "../minecraft/connection-manager.js";
import {
  MAX_MINECRAFT_CHAT_TEXT_LENGTH,
  MineflayerClient,
} from "../minecraft/mineflayer-client.js";
import { createLogger } from "../observability/logger.js";
import { loadPersona } from "../persona/persona.js";
import { CompanionAgent } from "../player/agent.js";
import { CompanionStore } from "../player/store.js";
import { CompanionRuntime } from "../player/runtime.js";
import type { AppConfig } from "../config/schema.js";

const CHAT_COMMAND_GUARD = "\u200B";

function truncateMinecraftChatText(text: string): string {
  let end = Math.min(text.length, MAX_MINECRAFT_CHAT_TEXT_LENGTH);
  if (
    end < text.length &&
    end > 0 &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff &&
    text.charCodeAt(end) >= 0xdc00 &&
    text.charCodeAt(end) <= 0xdfff
  ) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** Normalize outgoing chat while ensuring no line can become a slash command. */
export function sanitizeMinecraftChatText(text: string): string {
  const protectedLines = text.split(/\r\n|\r|\n/u).map((line) => {
    const leadingWhitespace = /^\s*/u.exec(line)?.[0] ?? "";
    const content = line.slice(leadingWhitespace.length);
    return content.startsWith("/")
      ? `${leadingWhitespace}${CHAT_COMMAND_GUARD}${content}`
      : line;
  });
  return truncateMinecraftChatText(
    protectedLines.join(" ").replace(/\s+/gu, " ").trim(),
  );
}

export interface CompanionApplication {
  start(): Promise<void>;
  shutdown(reason?: string): Promise<void>;
}

class PlayerCompanionApplication implements CompanionApplication {
  #unsubscribeChat: (() => void) | undefined;
  #shutdownPromise: Promise<void> | undefined;

  public constructor(
    private readonly connection: ConnectionManager,
    private readonly minecraft: MineflayerClient,
    private readonly runtime: CompanionRuntime,
    private readonly store: CompanionStore,
    private readonly dashboard: DashboardHttpServer | undefined,
    private readonly logger: Logger,
    private readonly recording: ReturnType<typeof playRecording>,
    private readonly expedition?: () => Expedition,
  ) {}

  public async start(): Promise<void> {
    try {
      await this.dashboard?.start();
      await this.connection.connect();
      this.#unsubscribeChat = this.minecraft.onChat((username, message) => {
        void this.runtime
          .receiveChat(username, message)
          .catch((error: unknown) => {
            this.logger.error(
              { code: "OWNER_MESSAGE_FAILED", errorType: errorType(error) },
              "owner message could not be processed",
            );
          });
      });
      await this.runtime.start(this.expedition?.());
      this.logger.info("Minecraft companion is running");
    } catch (error) {
      await this.shutdown("startup_failed").catch((shutdownError: unknown) => {
        this.logger.error(
          {
            code: "STARTUP_CLEANUP_FAILED",
            errorType: errorType(shutdownError),
          },
          "companion startup cleanup failed",
        );
      });
      throw error;
    }
  }

  public async shutdown(reason = "shutdown"): Promise<void> {
    if (this.#shutdownPromise !== undefined) return this.#shutdownPromise;
    this.#shutdownPromise = (async () => {
      const errors: Error[] = [];
      const capture = async (operation: () => Promise<void> | void) => {
        try {
          await operation();
        } catch (error) {
          errors.push(
            error instanceof Error
              ? error
              : new Error("Companion shutdown operation failed", {
                  cause: error,
                }),
          );
        }
      };

      await capture(() => this.#unsubscribeChat?.());
      this.#unsubscribeChat = undefined;
      await capture(() => this.runtime.shutdown());
      await capture(() => this.connection.shutdown(reason));
      await capture(() => this.dashboard?.close());
      await capture(() => this.store.close());
      await capture(() =>
        this.recording?.finish(!errors.length && reason !== "startup_failed"),
      );

      const firstError = errors[0];
      if (firstError !== undefined) throw firstError;
    })();
    return this.#shutdownPromise;
  }
}

export function createApplication(
  config: AppConfig,
  expedition?: ExpeditionFactory,
): CompanionApplication {
  const logger = createLogger(config);
  const persona = loadPersona(config.personaPath);
  if (config.databasePath !== ":memory:") {
    mkdirSync(dirname(config.databasePath), { recursive: true });
  }

  const recording = playRecording({
    game: config.minecraft.version,
    model: config.openai.model,
    effort: config.openai.reasoningEffort,
    settings: {
      limits: config.openai.limits,
      memoryLimit: config.memoryContextLimit,
      control: config.dashboard.controlEnabled,
    },
    promptVersion: "companion-v1",
  });
  const store = CompanionStore.open(config.databasePath, {
    evaluation: recording?.outcome,
    ownerUsername: config.ownerUsername,
  });
  const minecraft = new MineflayerClient(
    {
      bot: {
        host: config.minecraft.host,
        port: config.minecraft.port,
        username: config.minecraft.username,
        auth: config.minecraft.auth,
        version: config.minecraft.version,
      },
      ownerUsername: config.ownerUsername,
    },
    logger,
  );
  const connection = new ConnectionManager(
    minecraft,
    {
      maxAttempts: config.connection.reconnectMaxAttempts + 1,
      initialDelayMs: config.connection.reconnectDelayMs,
      maxDelayMs: config.connection.reconnectDelayMs,
      multiplier: 1,
    },
    config.connection.timeoutMs,
    config.connection.reconnectEnabled,
  );
  const body = minecraft.createPlayerBody();
  const access =
    config.dashboard.enabled &&
    (config.dashboard.localAccess === true ||
      config.dashboard.authToken !== undefined);
  const recorder = access
    ? new Recorder([
        config.openai.apiKey,
        ...(config.dashboard.authToken ? [config.dashboard.authToken] : []),
      ])
    : undefined;
  const agent = new CompanionAgent({
    evaluation: recording?.inference,
    recorder,
    budget: store.inferenceBudget(config.openai.limits),
    client: new OpenAI({ apiKey: config.openai.apiKey }),
    model: config.openai.model,
    reasoningEffort: config.openai.reasoningEffort,
    persona,
  });
  const room =
    access && config.dashboard.controlEnabled
      ? new ControlRoom(store, minecraft.survey, agent, recorder)
      : undefined;
  if (room)
    minecraft.animalCheck = (p, dimension) => room.animalContext(p, dimension);
  if (room)
    minecraft.survey.useLandmarks(room.landmarks, (value) =>
      room.rememberLandmarks(value),
    );
  if (room) minecraft.excluded = (p, dimension) => room.excludes(p, dimension);
  if (room) minecraft.onBlast = (event) => room.noteBlast(event);
  const runtime = new CompanionRuntime({
    recorder,
    room,
    ownerUsername: config.ownerUsername,
    body,
    store,
    agent,
    memoryContextLimit: config.memoryContextLimit,
    say: async (text) => {
      const safeText = sanitizeMinecraftChatText(text);
      if (safeText.length > 0) await minecraft.say(safeText);
    },
    logger,
  });
  minecraft.canRecoverOperation = () =>
    config.connection.reconnectEnabled &&
    connection.state === "connected" &&
    runtime.status().running;
  const dashboard = config.dashboard.enabled
    ? new DashboardHttpServer({
        host: config.dashboard.host,
        localAccess: config.dashboard.localAccess === true,
        survey: minecraft.survey,
        recording: recorder
          ? {
              recorder,
              life: (from, after) => store.life.read(from, after),
              status: () => runtime.recordingStatus(),
            }
          : undefined,
        ...(room
          ? {
              control: {
                read: (since: number, version: number) =>
                  room.snapshot(since, version),
                send: (input: unknown) => runtime.control(input),
              },
            }
          : {}),
        port: config.dashboard.port,
        ...(config.dashboard.authToken === undefined
          ? {}
          : { authToken: config.dashboard.authToken }),
        getSnapshot: (query) =>
          createDashboardSnapshot(connection, runtime, store, query),
      })
    : undefined;

  return new PlayerCompanionApplication(
    connection,
    minecraft,
    runtime,
    store,
    dashboard,
    logger,
    recording,
    expedition
      ? () => {
          if (!room) throw Error("Expedition requires control room policy");
          const bot = minecraft.requireBot();
          return expedition(
            bot,
            (p) =>
              minecraft.isConnected &&
              room.expeditionAllowed(p, bot.game.dimension),
          );
        }
      : undefined,
  );
}

export function createDashboardSnapshot(
  connection: Pick<ConnectionManager, "state">,
  runtime: CompanionRuntime,
  store: CompanionStore,
  query: string,
): DashboardSnapshot {
  const status = runtime.status();
  const work = store.work();
  const snapshot = store.snapshot();
  const usage = status.usage ?? {
    requestedModel: null,
    requestedReasoningEffort: null,
    requests: 0,
    usageResponses: 0,
    missingUsageRequests: 0,
    errors: 0,
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    lastErrorCode: null,
  };
  return {
    generatedAt: new Date().toISOString(),
    connectionState: connection.state,
    runtime: {
      ...(work
        ? {
            work: {
              activity: work.activity,
              status: work.status,
              phase: work.phase,
              changes: work.changes,
              attempts: work.attempts,
              idle: work.idle,
            },
          }
        : {}),
      running: status.running,
      stopped: status.stopped,
      thinking: status.thinking,
      goal:
        status.goal === null
          ? null
          : {
              title: status.goal.title,
              successCondition: status.goal.successCondition,
            },
      currentOperation: status.currentOperation,
      nextWakeAt: status.nextWakeAt,
      lastOutcome: status.lastOutcome,
      recentErrors: status.recentErrors,
      usage,
    },
    plan:
      snapshot.plan === null
        ? null
        : {
            purpose: snapshot.plan.purpose,
            firstStep:
              snapshot.plan.steps[0] === undefined
                ? null
                : {
                    kind: snapshot.plan.steps[0].operation.kind,
                    expectedOutcome: snapshot.plan.steps[0].expectedOutcome,
                  },
          },
    activeOperation:
      snapshot.activeOperation === null
        ? null
        : {
            kind: snapshot.activeOperation.operation.kind,
            expectedOutcome: snapshot.activeOperation.expectedOutcome,
          },
    memories: store.recall(query, 20).map((memory) => ({
      content: memory.content,
      source: memory.source,
      updatedAt: memory.updatedAt,
    })),
  };
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}
