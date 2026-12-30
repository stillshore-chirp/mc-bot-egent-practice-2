import { watchStarvation } from "./starvation-observer.js";
import { Survey } from "./survey.js";
import { watchBlasts, type Blast } from "./blast-observer.js";
import mineflayer, { type Bot, type BotOptions } from "mineflayer";
import { states } from "minecraft-protocol";
import { pathfinder, type PartiallyComputedPath } from "mineflayer-pathfinder";
import { AppError } from "../domain/errors.js";
import { sameMinecraftIdentity } from "../domain/minecraft-identity.js";
import {
  correctOpenDoorPath,
  NavigationMovements,
} from "./navigation-movements.js";
import type { AnimalCheck } from "../decision/animal-conservation.js";
import { MineflayerPlayerBody, type PlayerBody } from "./player-body.js";

export interface MineflayerClientOptions {
  readonly bot: BotOptions;
  readonly ownerUsername: string;
}

export const MAX_MINECRAFT_CHAT_TEXT_LENGTH = 2_000;

const CHAT_COMMAND_GUARD = "\u200B";

/** Split below Mineflayer's per-packet limit and guard any slash-leading chunk. */
function splitMinecraftChatText(
  message: string,
  maxChunkLength: number,
): string[] {
  const chunks: string[] = [];
  for (let start = 0; start < message.length;) {
    const startsWithSlash = message[start] === "/";
    const guard = startsWithSlash ? CHAT_COMMAND_GUARD : "";
    let end = Math.min(message.length, start + maxChunkLength - guard.length);
    if (
      end < message.length &&
      end > start &&
      isHighSurrogate(message.charCodeAt(end - 1)) &&
      isLowSurrogate(message.charCodeAt(end))
    ) {
      end -= 1;
    }
    chunks.push(`${guard}${message.slice(start, end)}`);
    start = end;
  }
  return chunks;
}

function protectSlashLeadingLines(message: string): string {
  return message
    .split(/\r\n|\r|\n/u)
    .map((line) => {
      const leadingWhitespace = /^\s*/u.exec(line)?.[0] ?? "";
      const content = line.slice(leadingWhitespace.length);
      return content.startsWith("/")
        ? `${leadingWhitespace}${CHAT_COMMAND_GUARD}${content}`
        : line;
    })
    .join("\n");
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

interface ConnectionLogger {
  warn(fields: Readonly<Record<string, unknown>>, message: string): void;
}

type MovementPacketKind = "position" | "position_look" | "look";

interface MovementPacketFiniteState {
  readonly kind: MovementPacketKind;
  readonly positionFinite: boolean | null;
  readonly rotationFinite: boolean | null;
}

function movementPacketFiniteState(
  name: unknown,
  payload: unknown,
): MovementPacketFiniteState | undefined {
  if (name !== "position" && name !== "position_look" && name !== "look")
    return undefined;
  const packet =
    typeof payload === "object" && payload !== null
      ? (payload as Record<string, unknown>)
      : {};
  const finite = (value: unknown): boolean =>
    typeof value === "number" && Number.isFinite(value);
  return {
    kind: name,
    positionFinite:
      name === "look"
        ? null
        : finite(packet.x) && finite(packet.y) && finite(packet.z),
    rotationFinite:
      name === "position" ? null : finite(packet.yaw) && finite(packet.pitch),
  };
}

// Mineflayer 4.39 shares a single stateId across windows. An inventory
// update interleaved with workbench clicks then asks Paper to resync the
// entire grid mid-recipe. Remember only the server revisions, never slots.
function windowRevisions(client: Bot["_client"]) {
  const revisions = new Map<number, number>();
  function remember(packet: unknown, initial: boolean) {
    if (!packet || typeof packet !== "object") return;
    const { windowId, stateId } = packet as Record<string, unknown>;
    if (
      typeof windowId !== "number" ||
      !Number.isSafeInteger(windowId) ||
      windowId < 0 ||
      typeof stateId !== "number" ||
      !Number.isSafeInteger(stateId) ||
      stateId < 0
    )
      return;
    if (initial || windowId === 0 || revisions.has(windowId))
      revisions.set(windowId, stateId);
  }
  client.on("window_items", (packet) => remember(packet, true));
  client.on("set_slot", (packet) => remember(packet, false));
  client.on("login", () => revisions.clear());
  client.on("respawn", () => revisions.clear());
  const close = (packet: unknown) => {
    if (
      packet &&
      typeof packet === "object" &&
      "windowId" in packet &&
      typeof packet.windowId === "number"
    )
      revisions.delete(packet.windowId);
  };
  client.on("close_window", close);
  return (name: unknown, packet: unknown) => {
    if (name === "close_window") close(packet);
    if (name !== "window_click" || !packet || typeof packet !== "object")
      return packet;
    const { windowId, stateId } = packet as Record<string, unknown>;
    // Negative ids deliberately request an authoritative window refresh.
    if (
      typeof windowId !== "number" ||
      typeof stateId !== "number" ||
      stateId < 0
    )
      return packet;
    const revision = revisions.get(windowId);
    return revision === undefined || revision === stateId
      ? packet
      : { ...packet, stateId: revision };
  };
}

function guardPacketWrites(
  bot: Bot,
  logger: ConnectionLogger | undefined,
  isSpawned: () => boolean,
): void {
  const client = bot._client;
  // Forward writes with the original caller receiver.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const write = client.write;
  if (typeof write !== "function") return;
  const revise = bot.supportFeature("stateIdUsed")
    ? windowRevisions(client)
    : undefined;
  const warnedKinds = new Set<MovementPacketKind>();
  client.write = new Proxy(write, {
    apply(target, thisArg, args) {
      const finiteState = movementPacketFiniteState(args[0], args[1]);
      if (
        finiteState !== undefined &&
        (finiteState.positionFinite === false ||
          finiteState.rotationFinite === false)
      ) {
        if (!warnedKinds.has(finiteState.kind)) {
          warnedKinds.add(finiteState.kind);
          logger?.warn(
            {
              packetKind: finiteState.kind,
              positionFinite: finiteState.positionFinite,
              rotationFinite: finiteState.rotationFinite,
              clientPlayState: client.state === states.PLAY,
              spawned: isSpawned(),
            },
            "Suppressed a movement packet with non-finite values",
          );
        }
        return;
      }
      if (revise && (args[0] === "window_click" || args[0] === "close_window"))
        args[1] = revise(args[0], args[1]);
      Reflect.apply(target, thisArg, args);
    },
  });
}

export interface EntityMetadataEntry {
  readonly key: number;
  readonly value: unknown;
}

export interface EntityMetadataPacket {
  readonly entityId: number;
  readonly metadata: readonly EntityMetadataEntry[];
}

function parseEntityMetadataPacket(
  packet: unknown,
): EntityMetadataPacket | undefined {
  if (typeof packet !== "object" || packet === null) return undefined;
  const candidate = packet as {
    readonly entityId?: unknown;
    readonly metadata?: unknown;
  };
  if (
    typeof candidate.entityId !== "number" ||
    !Number.isInteger(candidate.entityId) ||
    !Array.isArray(candidate.metadata)
  )
    return undefined;
  const metadata = candidate.metadata.filter(
    (entry): entry is EntityMetadataEntry => {
      if (typeof entry !== "object" || entry === null) return false;
      const metadataEntry = entry as { readonly key?: unknown };
      return (
        typeof metadataEntry.key === "number" &&
        Number.isInteger(metadataEntry.key)
      );
    },
  );
  return { entityId: candidate.entityId, metadata };
}

/**
 * Mineflayer can receive air supply for another entity. Only accept the
 * bot's own air-supply metadata; an invalid own value is explicitly unknown.
 */
export function oxygenFromEntityMetadata(
  packet: EntityMetadataPacket,
  botEntityId: number,
  metadataKeys: readonly string[] | undefined,
  legacyMetadata = false,
): number | null | undefined {
  if (packet.entityId !== botEntityId) return undefined;
  const airSupply = packet.metadata.find(
    (entry) =>
      metadataKeys?.[entry.key] === "air_supply" ||
      (legacyMetadata && entry.key === 1),
  );
  if (airSupply === undefined) return undefined;
  if (
    typeof airSupply.value !== "number" ||
    !Number.isFinite(airSupply.value)
  ) {
    return null;
  }
  if (airSupply.value < -20 || airSupply.value > 300) return null;
  const oxygen = Math.max(0, Math.ceil(airSupply.value / 15));
  return Number.isFinite(oxygen) && oxygen <= 20 ? oxygen : null;
}

export class MineflayerClient {
  private botInstance: Bot | undefined;
  private playerBodyInstance: MineflayerPlayerBody | undefined;
  private connecting: Promise<void> | undefined;
  private spawned = false;
  private intentionalDisconnect = false;
  private connectionEpoch = 0;
  private authoritativeOxygen: number | null | undefined;
  private readonly chatListeners = new Set<
    (username: string, message: string) => void
  >();
  private readonly disconnectListeners = new Set<(reason: string) => void>();

  public canRecoverOperation?: () => boolean;
  public animalCheck?: AnimalCheck;
  public onBlast?: (event: Blast) => void;
  public excluded?: (
    p: { x: number; y: number; z: number },
    dimension: string,
  ) => boolean;
  public readonly survey: Survey;
  public constructor(
    private readonly options: MineflayerClientOptions,
    private readonly logger?: ConnectionLogger,
  ) {
    this.survey = new Survey(
      () => this.requireBot(),
      options.ownerUsername,
      () => this.authoritativeOxygen ?? null,
    );
  }

  public get isConnected(): boolean {
    return this.spawned && this.botInstance !== undefined;
  }

  public createPlayerBody(): PlayerBody {
    this.playerBodyInstance ??= new MineflayerPlayerBody(
      () => this.requireBot(),
      this.options.ownerUsername,
      () => this.authoritativeOxygen ?? null,
      (point, dimension) => this.animalCheck?.(point, dimension),
      () => this.canRecoverOperation?.() === true,
    );
    if (this.botInstance !== undefined)
      this.playerBodyInstance.attach(this.botInstance);
    return this.playerBodyInstance;
  }

  public connect(signal?: AbortSignal): Promise<void> {
    if (this.isConnected) return Promise.resolve();
    if (this.connecting !== undefined) return this.connecting;
    const connecting = this.connectOnce(signal).finally(() => {
      if (this.connecting === connecting) this.connecting = undefined;
    });
    this.connecting = connecting;
    return connecting;
  }

  private async connectOnce(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true)
      throw signal.reason instanceof Error
        ? signal.reason
        : new Error("Minecraft connection cancelled");
    if (
      sameMinecraftIdentity(
        this.options.bot.username,
        this.options.ownerUsername,
      )
    ) {
      throw new AppError({
        category: "connection",
        code: "MINECRAFT_IDENTITY_CONFLICT",
        message: "Bot and owner Minecraft identities conflict",
        retryable: false,
      });
    }

    this.intentionalDisconnect = false;
    const connectionEpoch = ++this.connectionEpoch;
    const botOptions: BotOptions & {
      readonly respawnPositionDelayMs?: number;
    } =
      this.options.bot.version === "26.1" ||
      this.options.bot.version === "1.21.11"
        ? // The upstream 1.5s delay freezes physics while the server can
          // already deal damage. Still wait for chunks before admitting actions.
          { ...this.options.bot, respawnPositionDelayMs: 0 }
        : this.options.bot;
    const bot = mineflayer.createBot({ ...botOptions, viewDistance: 18 });
    watchStarvation(bot);
    this.survey.watch(bot);
    this.botInstance = bot;
    if (this.onBlast)
      watchBlasts(bot, (event) => {
        if (this.botInstance !== bot || !this.spawned) return;
        try {
          this.onBlast?.(event);
        } catch {
          this.logger?.warn({}, "Could not record observed blast damage");
        }
      });
    this.survey.route([]);
    this.spawned = false;
    this.authoritativeOxygen = undefined;
    guardPacketWrites(bot, this.logger, () => this.spawned);
    bot.loadPlugin(pathfinder);
    this.playerBodyInstance?.attach(bot);

    const sendsPlayerLoadedPacket = bot.supportFeature(
      "sendsPlayerLoadedPacket",
    );
    const sendsClientTickEndPacket = bot.supportFeature(
      "sendsClientTickEndPacket",
    );
    const usesNamedMetadata = bot.supportFeature("mcDataHasEntityMetadata");
    let connectionOpen = true;
    let connectSettled = false;
    let spawnGeneration = 0;
    let afterDeath = false;
    let cancelTerrainWait: (() => void) | undefined;
    let invalidatePendingSpawn: (() => void) | undefined;
    let rejectPendingConnect: ((reason: string) => void) | undefined;

    const isCurrentConnection = (): boolean =>
      this.botInstance === bot &&
      this.connectionEpoch === connectionEpoch &&
      connectionOpen;
    const onPathUpdate = (result: PartiallyComputedPath): void => {
      if (
        !isCurrentConnection() ||
        !this.spawned ||
        bot.pathfinder.goal == null
      )
        return;
      correctOpenDoorPath(bot, result);
      this.survey.route(result.path);
    };
    // Move the correction ahead of observers already attached by instrumentation.
    // Mineflayer-pathfinder assigns results.path only after path_update returns.
    bot.prependListener("path_update", onPathUpdate);
    const invalidateSpawnWork = (): void => {
      spawnGeneration += 1;
      cancelTerrainWait?.();
    };
    bot.on("death", () => {
      if (!isCurrentConnection() || this.intentionalDisconnect) return;
      // The initial chunk wait belongs to this life too.
      invalidateSpawnWork();
      afterDeath = true;
    });
    const onPhysicsTick = (): void => {
      if (
        !sendsClientTickEndPacket ||
        !isCurrentConnection() ||
        this.intentionalDisconnect ||
        bot._client.state !== states.PLAY
      )
        return;
      // Close the previous physics tick before the next movement packet.
      bot._client.write("tick_end", {});
    };
    if (sendsClientTickEndPacket) bot.on("physicsTick", onPhysicsTick);

    bot._client.on("entity_metadata", (packet) => {
      if (!isCurrentConnection()) return;
      const metadataPacket = parseEntityMetadataPacket(packet as unknown);
      if (metadataPacket === undefined) return;
      const entityValue: unknown = Reflect.get(bot, "entity");
      if (typeof entityValue !== "object" || entityValue === null) return;
      const botEntity = entityValue as Bot["entity"];
      const metadataKeys =
        usesNamedMetadata && botEntity.name !== undefined
          ? bot.registry.entitiesByName[botEntity.name]?.metadataKeys
          : undefined;
      const oxygen = oxygenFromEntityMetadata(
        metadataPacket,
        botEntity.id,
        metadataKeys,
        !usesNamedMetadata,
      );
      if (oxygen !== undefined) this.authoritativeOxygen = oxygen;
    });

    bot.on("chat", (username, message) => {
      if (!isCurrentConnection() || this.intentionalDisconnect) return;
      if (
        sameMinecraftIdentity(username, bot.username) ||
        sameMinecraftIdentity(username, this.options.bot.username)
      )
        return;
      for (const listener of this.chatListeners) listener(username, message);
    });

    bot.on("end", (reason) => {
      bot.off("physicsTick", onPhysicsTick);
      bot.off("path_update", onPathUpdate);
      if (this.botInstance !== bot || this.connectionEpoch !== connectionEpoch)
        return;
      connectionOpen = false;
      invalidatePendingSpawn?.();
      this.spawned = false;
      this.authoritativeOxygen = undefined;
      this.botInstance = undefined;
      rejectPendingConnect?.(reason);
      this.logger?.warn(
        { intentional: this.intentionalDisconnect },
        "Minecraft connection ended",
      );
      for (const listener of this.disconnectListeners) listener(reason);
    });

    bot.on("kicked", (reason) => {
      this.logger?.warn(
        { reasonType: typeof reason },
        "Minecraft bot was kicked",
      );
    });

    await new Promise<void>((resolve, reject) => {
      const cleanupConnectWait = (): void => {
        bot.off("login", onLogin);
        signal?.removeEventListener("abort", onAbort);
      };
      const settleResolve = (): void => {
        if (connectSettled) return;
        connectSettled = true;
        cleanupConnectWait();
        resolve();
      };
      const settleReject = (error: Error): void => {
        if (connectSettled) return;
        connectSettled = true;
        cleanupConnectWait();
        reject(error);
      };
      rejectPendingConnect = (reason): void =>
        settleReject(
          new AppError({
            category: "connection",
            code: "MINECRAFT_CONNECT_FAILED",
            message: "Minecraft connection ended before it was ready",
            retryable: true,
            confirmedState: { reasonType: typeof reason },
          }),
        );
      invalidatePendingSpawn = invalidateSpawnWork;

      const isCurrentSpawn = (generation: number): boolean =>
        isCurrentConnection() &&
        spawnGeneration === generation &&
        !this.intentionalDisconnect;

      const onLogin = (): void => {
        if (!isCurrentConnection()) return;
        if (!sameMinecraftIdentity(bot.username, this.options.ownerUsername))
          return;
        this.intentionalDisconnect = true;
        connectionOpen = false;
        invalidateSpawnWork();
        this.spawned = false;
        settleReject(
          new AppError({
            category: "connection",
            code: "MINECRAFT_IDENTITY_CONFLICT",
            message: "Bot and owner Minecraft identities conflict",
            retryable: false,
          }),
        );
        bot.end("identity conflict");
      };

      const waitForEscapeTerrain = () => {
        // The first escape step is at most seven blocks. At +/-8 the
        // square touches at most two columns per axis, so checking its
        // corners covers all columns the first retreat needs. Hostiles
        // can already hit us while the outer 5x5 is still streaming.
        const world = bot.world;
        const ready = () => {
          const { position, height } = bot.entity;
          return (
            height > 0 &&
            Number.isFinite(position.x) &&
            Number.isFinite(position.z) &&
            [-8, 8].every((dx) =>
              [-8, 8].every((dz) =>
                Boolean(world.getColumnAt(position.offset(dx, 0, dz))),
              ),
            )
          );
        };
        if (ready()) return;
        return new Promise<void>((resolve, reject) => {
          const finish = () => {
            clearTimeout(timer);
            world.off("chunkColumnLoad", loaded);
            cancelTerrainWait = undefined;
          };
          const loaded = () => {
            if (ready()) {
              finish();
              resolve();
            }
          };
          const timer = setTimeout(() => {
            finish();
            reject(new Error("Respawn terrain unavailable"));
          }, 10000);
          cancelTerrainWait = () => {
            finish();
            resolve();
          };
          world.on("chunkColumnLoad", loaded);
        });
      };

      const onSpawn = (): void => {
        if (!isCurrentConnection() || this.intentionalDisconnect) return;
        cancelTerrainWait?.();
        const generation = ++spawnGeneration;
        const respawning = afterDeath;
        afterDeath = false;
        void (async () => {
          if (sendsPlayerLoadedPacket) {
            if (respawning) await waitForEscapeTerrain();
            else await bot.waitForChunksToLoad();
          }
          if (!isCurrentSpawn(generation)) return;
          // On Paper 1.21.11, touching a full block with the default double
          // half-width causes repeated position corrections at a water edge.
          // Match the float-sized player; never shrink a custom collision box.
          const physics = bot.physics as
            | (Bot["physics"] & {
                playerHalfWidth?: number;
              })
            | undefined;
          if (bot.version === "1.21.11" && physics?.playerHalfWidth === 0.3)
            physics.playerHalfWidth = Math.fround(0.3);
          // Pathfinder is injected after the bot registry is prepared. Apply
          // the companion's safe walk policy before admitting body actions on
          // every spawn, including respawns and newly connected Bot instances.
          const movements = new NavigationMovements(bot);
          if (this.excluded)
            movements.exclusionAreasStep.push((block) =>
              this.excluded?.(block.position, bot.game.dimension) ? 100 : 0,
            );
          bot.pathfinder.setMovements(movements);
          if (sendsPlayerLoadedPacket) bot._client.write("player_loaded", {});
          this.spawned = true;
          settleResolve();
        })().catch((error: unknown) => {
          if (!isCurrentSpawn(generation)) return;
          connectionOpen = false;
          invalidateSpawnWork();
          this.spawned = false;
          if (!connectSettled) {
            settleReject(
              new AppError(
                {
                  category: "connection",
                  code: "MINECRAFT_CONNECT_FAILED",
                  message: "Minecraft chunks failed to load",
                  retryable: true,
                  confirmedState: {
                    errorType:
                      error instanceof Error ? error.name : typeof error,
                  },
                },
                { cause: error },
              ),
            );
          } else {
            this.logger?.warn(
              { errorType: error instanceof Error ? error.name : typeof error },
              "Minecraft respawn chunks failed to load",
            );
          }
          bot.end("chunk loading failed");
        });
      };

      const onError = (error: Error): void => {
        if (!isCurrentConnection()) return;
        connectionOpen = false;
        invalidateSpawnWork();
        this.spawned = false;
        if (!connectSettled)
          settleReject(
            new AppError(
              {
                category: "connection",
                code: "MINECRAFT_CONNECT_FAILED",
                message: "Minecraft connection failed",
                retryable: true,
                confirmedState: { errorType: error.name },
              },
              { cause: error },
            ),
          );
        bot.end("connection error");
      };

      const onAbort = (): void => {
        if (!isCurrentConnection()) return;
        this.intentionalDisconnect = true;
        connectionOpen = false;
        invalidateSpawnWork();
        this.spawned = false;
        settleReject(
          signal?.reason instanceof Error
            ? signal.reason
            : new Error("Minecraft connection cancelled"),
        );
        bot.end("connect cancelled");
      };

      const onRespawn = (): void => {
        if (!isCurrentConnection()) return;
        invalidateSpawnWork();
        this.spawned = false;
        this.authoritativeOxygen = undefined;
      };

      bot.once("login", onLogin);
      bot.on("spawn", onSpawn);
      bot.on("error", onError);
      bot._client.on("respawn", onRespawn);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted === true) onAbort();
    });
  }

  public async disconnect(reason = "shutdown"): Promise<void> {
    this.intentionalDisconnect = true;
    this.spawned = false;
    this.authoritativeOxygen = undefined;
    this.botInstance?.end(reason);
  }

  public onChat(
    listener: (username: string, message: string) => void,
  ): () => void {
    this.chatListeners.add(listener);
    return () => this.chatListeners.delete(listener);
  }

  public onDisconnected(listener: (reason: string) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  public async say(message: string): Promise<void> {
    const safeMessage = protectSlashLeadingLines(message);
    if (
      safeMessage.length === 0 ||
      safeMessage.length > MAX_MINECRAFT_CHAT_TEXT_LENGTH
    ) {
      throw new AppError({
        category: "validation",
        code: "INVALID_CHAT_MESSAGE",
        message: `Minecraft chat message must contain 1-${MAX_MINECRAFT_CHAT_TEXT_LENGTH} characters`,
        retryable: false,
      });
    }
    const bot = this.requireBot();
    const supportedChunkLength = bot.supportFeature("lessCharsInChat")
      ? 100
      : 256;
    const configuredChunkLength = this.options.bot.chatLengthLimit;
    if (
      configuredChunkLength !== undefined &&
      (!Number.isInteger(configuredChunkLength) || configuredChunkLength < 2)
    ) {
      throw new AppError({
        category: "validation",
        code: "INVALID_CHAT_LENGTH_LIMIT",
        message: "Minecraft chat chunk limit must be an integer of at least 2",
        retryable: false,
      });
    }
    const maxChunkLength =
      configuredChunkLength !== undefined && configuredChunkLength >= 2
        ? Math.min(configuredChunkLength, supportedChunkLength)
        : supportedChunkLength;
    for (const chunk of splitMinecraftChatText(safeMessage, maxChunkLength)) {
      bot.chat(chunk);
    }
  }

  public requireBot(): Bot {
    if (this.botInstance === undefined || !this.spawned) {
      throw new AppError({
        category: "connection",
        code: "MINECRAFT_NOT_READY",
        message: "Minecraft bot is not connected and spawned",
        retryable: true,
      });
    }
    return this.botInstance;
  }
}
