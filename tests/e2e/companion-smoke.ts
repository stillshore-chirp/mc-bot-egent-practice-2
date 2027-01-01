import {
  shooterReturn,
  isReturnTrial,
  returnTrials,
  type ReturnEvidence,
} from "./shooter-return.js";
import { bankTrial, openWaterTrial, type BankEvidence } from "./bank-trial.js";
import { dawnTrial, type DawnEvidence } from "./dawn-trial.js";
import { safeMeal, type MealEvidence } from "./meal-trial.js";
import { chestReleaseTrial, type ReleaseEvidence } from "./chest-release.js";
import { pursuitHome, type PursuitEvidence } from "./pursuit-home.js";
import { potionTrial, type PotionEvidence } from "./potion-trial.js";
import { bankShots, type BankShotsEvidence } from "./bank-shots.js";
import "../../src/runtime/node-version.js";

import { respawnTrial, type RespawnEvidence } from "./respawn-trial.js";
import {
  nightRestTrial,
  setupNightRest,
  setupShelteredRest,
  shelteredRestTrial,
  type RestEvidence,
} from "./night-rest.js";
import { sentryTrial, type SentryEvidence } from "./sentry-trial.js";
import { patrolTrial, type PatrolEvidence } from "./patrol-trial.js";
import { chestCheck, SmokeEvaluation } from "./evaluation.js";
import { randomBytes } from "node:crypto";
import { createWriteStream, type WriteStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createConnection, createServer } from "node:net";

import { verifyDecision, type DecisionEvidence } from "./decision-trial.js";
import { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type {
  PlayerBody,
  PlayerBodyObservation,
  PlayerOperationResult,
} from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import { verifyIndoorDoors, type DoorEvidence } from "./indoor-doors.js";
import type { Blast } from "../../src/minecraft/blast-observer.js";
import { prepareOrdeal, verifyOrdeal, type OrdealResult } from "./ordeal.js";
import { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
import { verifyRoom, type RoomEvidence } from "./room-trial.js";
import { CompanionRuntime } from "../../src/player/runtime.js";

import { startRecording, type ChestReading } from "./recording.js";
import { LocalRcon } from "./local-rcon.js";
import {
  isMob,
  selectMobs,
  mobEvidence,
  verifyMob,
  type MobEvidence,
} from "./mob-trial.js";

import {
  SmokeError,
  type SmokeCode,
  readServerPosition,
  readInventoryCount,
  readScore,
  expectRconSuccess,
} from "./server-checks.js";
import {
  isRoute,
  prepareRoute,
  routes,
  selectRoutes,
  type RouteName,
  treeLocation,
} from "./routes.js";
import {
  isAmplified,
  prepareAmplified,
  runAmplified,
  type Traversal,
} from "./amplified.js";
import { coverage, type TrialResult } from "./route-coverage.js";
import { verifyControls } from "./route-controls.js";
import {
  Journey,
  isJourney,
  journeys,
  type JourneyEvidence,
} from "./journey.js";

const startupTimeoutMs = 150_000;
const operationTimeoutMs = 90_000;
const observationTimeoutMs = 20_000;
const logFileName = "server-private.log";

interface SmokeEvidence {
  decision?: DecisionEvidence;
  room?: RoomEvidence;
  doors?: DoorEvidence;
  traversals?: Traversal[];
  mob?: MobEvidence;
  journey?: JourneyEvidence;
  fixtureStage?: string;
  ordeal?: OrdealResult;
  localOrdeal?: {
    selected: string;
    observed: Record<string, boolean | number>;
  };
  bank?: BankEvidence;
  respawn?: RespawnEvidence;
  pursuit?: PursuitEvidence;
  potion?: PotionEvidence;
  shooterReturn?: ReturnEvidence;
  bankShots?: BankShotsEvidence;
  patrol?: PatrolEvidence;
  dawn?: DawnEvidence;
  safeMeal?: MealEvidence;
  release?: ReleaseEvidence;
  nightRest?: RestEvidence;
  sentry?: SentryEvidence;
  homestead?: {
    losses: number;
    materials: string[];
    verified: number;
    remaining: number;
    placements: number;
  };
  bridge?: {
    version: boolean;
    via: boolean;
    backwards: boolean;
  };
  serverStarted: boolean;
  serverReady: boolean;
  botConnected: boolean;
  moveBodyObserved: boolean | null;
  moveServerObserved: boolean | null;
  moveBodyServerMatch: boolean | null;
  droppedItemVisibleToBody: boolean | null;
  itemCollectionObservedByBody: boolean | null;
  droppedItemRemovedByServer: boolean | null;
  craftObservedByBody: boolean | null;
  inventoryMatchesServerReadback: boolean | null;
  work?: {
    status: string;
    attempts: number;
    changes: number;
    phase: string;
    last: string;
    blocks?: number;
    pick?: boolean;
  };
  restarted?: boolean;
  chest?: ChestReading[];
  chestOperations?: string[];
  transfer?: {
    status: string;
    sameLife: boolean | null | undefined;
    pending: boolean;
    before: number;
    after: number;
    boxBefore: number;
    boxAfter: number;
    cursorEmpty: boolean;
    closed: boolean;
  };
  edgeExit?: boolean;
  water?: {
    scenario: string;
    minAir: number;
    minHealth: number;
    steadyAir: number;
    steadySamples: number;
    submerged: boolean;
    safe: boolean;
    stopReleased: boolean;
    stopped: boolean;
  };
  recordedFrames?: number;
  providerCalls: number;
}

interface CleanupEvidence {
  recordingClosed: boolean;
  bodyStopped: boolean;
  clientDisconnected: boolean;
  serverProcessExited: boolean;
  ownedProcessGroupGone: boolean;
  minecraftListenerClosed: boolean;
  rconListenerClosed: boolean;
  temporaryWorldRemoved: boolean;
  privateLogClosed: boolean;
}

interface SmokeState {
  directory?: string;
  server?: ChildProcessWithoutNullStreams;
  processGroupId?: number;
  rcon?: LocalRcon;
  client?: MineflayerClient;
  finishRecording?: () => Promise<number>;
  body?: PlayerBody;
  log?: WriteStream;
  minecraftPort?: number;
  rconPort?: number;
  evidence: SmokeEvidence;
}

function freshEvidence(): SmokeEvidence {
  return {
    serverStarted: false,
    serverReady: false,
    botConnected: false,
    moveBodyObserved: null,
    moveServerObserved: null,
    moveBodyServerMatch: null,
    droppedItemVisibleToBody: null,
    itemCollectionObservedByBody: null,
    droppedItemRemovedByServer: null,
    craftObservedByBody: null,
    inventoryMatchesServerReadback: null,
    providerCalls: 0,
  };
}

function freshCleanup(): CleanupEvidence {
  return {
    recordingClosed: true,
    bodyStopped: true,
    clientDisconnected: true,
    serverProcessExited: true,
    ownedProcessGroupGone: true,
    minecraftListenerClosed: true,
    rconListenerClosed: true,
    temporaryWorldRemoved: true,
    privateLogClosed: true,
  };
}

async function main(): Promise<void> {
  const selected = process.env.COMPANION_SMOKE_SCENARIO;
  const matrix = selectRoutes(selected);
  const results = new Map<RouteName, TrialResult>();
  const plan =
    matrix ??
    selectMobs(selected) ??
    (selected === "journeys" ? journeys : [selected]);
  const evaluation = new SmokeEvaluation(plan);
  try {
    for (const scenario of plan) {
      if (!(await runScenario(scenario, results, evaluation))) break;
    }
  } finally {
    await evaluation.finish();
  }
  if (matrix) {
    const cases = coverage(matrix, results);
    process.stderr.write(
      "Route coverage: " +
        JSON.stringify({
          planned: cases.length,
          executed: results.size,
          complete: cases.filter((row) => row.outcome === "complete").length,
          cases,
        }) +
        "\n",
    );
  }
}

async function runScenario(
  scenario: string | undefined,
  results: Map<RouteName, TrialResult>,
  evaluation: SmokeEvaluation,
): Promise<boolean> {
  const state: SmokeState = { evidence: freshEvidence() };
  let failure: SmokeCode | undefined;
  try {
    await executeSmoke(state, scenario, evaluation);
  } catch (error) {
    if (
      scenario === "ordeal" &&
      error instanceof Error &&
      /^RCON_[A-Z_]+$/u.test(error.message)
    )
      state.evidence.fixtureStage =
        String(state.evidence.fixtureStage) + "-" + error.message;
    if (
      scenario === "ordeal" &&
      process.env.COMPANION_SMOKE_PROGRESS === "1" &&
      error instanceof Error &&
      !(error instanceof SmokeError)
    ) {
      const kind =
        "code" in error && error.code === "ENOENT"
          ? "missing-file"
          : error instanceof TypeError
            ? "type"
            : error instanceof RangeError
              ? "range"
              : error.name === "ZodError"
                ? "schema"
                : "other";
      // No error text or full stack: server and database values are private.
      const sites = [
        ...(error.stack ?? "").matchAll(
          /\/(?:src|tests)\/[a-z-]+\/([a-z-]+\.ts):(\d+):\d+/gu,
        ),
      ]
        .slice(0, 3)
        .map((m) => String(m[1]) + "-" + String(m[2]));
      process.stdout.write(
        "ordeal-stage unexpected-" + kind + "-" + sites.join("-") + "\n",
      );
    }
    failure = error instanceof SmokeError ? error.code : "UNEXPECTED_FAILURE";
  }
  const cleanup = await cleanupSmoke(state);
  if (Object.values(cleanup).some((passed) => !passed))
    failure ??= "CLEANUP_FAILED";
  const status = failure === undefined ? "pass" : "incomplete";
  if (isRoute(scenario))
    results.set(scenario, {
      prepared: state.evidence.fixtureStage === "ready",
      ...(state.evidence.journey ? { journey: state.evidence.journey } : {}),
      passed: status === "pass",
    });
  evaluation.record(
    scenario === "ordeal" && process.env.COMPANION_ORDEAL_SCENE
      ? "ordeal-" + process.env.COMPANION_ORDEAL_SCENE
      : scenario,
    state.evidence,
    cleanup,
    failure,
    results,
  );
  process.stdout.write(
    `${JSON.stringify({
      status,
      ...(isJourney(scenario) || isMob(scenario) || isAmplified(scenario)
        ? { scenario }
        : {}),
      ...(failure === undefined ? {} : { code: failure }),
      scope: "isolated-local-minecraft-no-provider",
      actions:
        scenario === "decision" ||
        scenario === "room" ||
        scenario === "daily" ||
        scenario === "respawn" ||
        scenario === "respawn-mirror" ||
        scenario === "ordeal" ||
        scenario === "homestead" ||
        scenario === "bank-air" ||
        scenario === "bank" ||
        scenario === "chest-release" ||
        scenario === "dawn-rest" ||
        scenario === "safe-meal" ||
        scenario === "bed-meal" ||
        scenario === "fork-meal" ||
        scenario === "pinned-meal" ||
        scenario === "emergency-meal" ||
        scenario === "sheltered-rest" ||
        scenario === "night-rest" ||
        scenario === "pursuit-home" ||
        scenario === "supply-contact" ||
        scenario === "bank-open" ||
        scenario === "bank-press" ||
        scenario === "bank-shallow" ||
        scenario === "bank-diagonal" ||
        scenario === "bank-home" ||
        scenario === "bank-shelf" ||
        scenario === "potion-exit" ||
        isReturnTrial(scenario) ||
        scenario === "bank-shots" ||
        scenario === "bank-corner" ||
        scenario === "sentry" ||
        scenario === "patrol" ||
        scenario === "doors"
          ? [scenario]
          : isMob(scenario) || isAmplified(scenario)
            ? [scenario]
            : scenario === "route-fixtures"
              ? ["route-fixtures"]
              : isRoute(scenario) && !state.evidence.journey
                ? []
                : state.evidence.journey
                  ? [state.evidence.journey.scenario]
                  : state.evidence.chest
                    ? ["chest"]
                    : state.evidence.edgeExit !== undefined
                      ? ["edge"]
                      : state.evidence.water
                        ? [state.evidence.water.scenario]
                        : state.evidence.work
                          ? ["fieldwork"]
                          : ["move_to", "collect_item", "craft"],
      evidence: state.evidence,
      cleanup,
    })}\n`,
  );
  if (failure !== undefined) process.exitCode = 1;
  // An independent case is safe only after complete teardown. Never retry
  // infrastructure or configuration failures on the rest of the matrix.
  return (
    Object.values(cleanup).every(Boolean) &&
    (failure === undefined ||
      failure === "JOURNEY_INCOMPLETE" ||
      failure === "SERVER_READBACK_MISMATCH")
  );
}

async function executeSmoke(
  state: SmokeState,
  scenario: string | undefined,
  evaluation: SmokeEvaluation,
): Promise<void> {
  if (
    scenario !== undefined &&
    ((!isJourney(scenario) &&
      !isMob(scenario) &&
      !isAmplified(scenario) &&
      ![
        "tank",
        "shore",
        "edge",
        "chest",
        "route-fixtures",
        "decision",
        "room",
        "daily",
        "bank",
        "bank-air",
        "bank-open",
        "bank-press",
        "bank-shallow",
        "bank-diagonal",
        "bank-home",
        "bank-shelf",
        "respawn",
        "respawn-mirror",
        "chest-release",
        "dawn-rest",
        "safe-meal",
        "pinned-meal",
        "emergency-meal",
        "bed-meal",
        "fork-meal",
        "sheltered-rest",
        "night-rest",
        "pursuit-home",
        "supply-contact",
        "potion-exit",
        ...returnTrials,
        "bank-shots",
        "bank-corner",
        "sentry",
        "patrol",
        "doors",
        "homestead",
        "ordeal",
      ].includes(scenario)) ||
      ((isJourney(scenario) || isMob(scenario) || isAmplified(scenario)) &&
        (process.env.COMPANION_SMOKE_RESTART === "1" ||
          process.env.COMPANION_SMOKE_BIRCH === "1")) ||
      process.env.COMPANION_SMOKE_FIELDWORK === "1")
  )
    throw new SmokeError("ISOLATED_SETUP_FAILED");
  const jarValue = process.env.COMPANION_SMOKE_SERVER_JAR;
  const eulaValue = process.env.COMPANION_SMOKE_EULA_FILE;
  if (jarValue === undefined || eulaValue === undefined)
    throw new SmokeError("SERVER_INPUT_REQUIRED");
  const jarPath = resolve(jarValue);
  const eulaPath = resolve(eulaValue);
  const jarStat = await lstat(jarPath).catch(() => undefined);
  const eulaStat = await lstat(eulaPath).catch(() => undefined);
  if (
    jarStat === undefined ||
    eulaStat === undefined ||
    !jarStat.isFile() ||
    jarStat.isSymbolicLink() ||
    !eulaStat.isFile() ||
    eulaStat.isSymbolicLink()
  ) {
    throw new SmokeError("SERVER_JAR_INVALID");
  }
  const eulaContents = await readFile(eulaPath, "utf8").catch(() => "");
  if (!/^eula=true\s*$/mu.test(eulaContents))
    throw new SmokeError("EULA_NOT_ACCEPTED");

  state.directory = await mkdtemp(join(tmpdir(), "companion-smoke-"));
  await mkdir(join(state.directory, "server"), { mode: 0o700 });
  const serverDirectory = join(state.directory, "server");
  const privateLogPath = join(state.directory, logFileName);
  await copyFile(jarPath, join(serverDirectory, "server.jar"));
  await writeFile(join(serverDirectory, "eula.txt"), eulaContents, {
    encoding: "utf8",
    mode: 0o600,
  });
  const cache = process.env.COMPANION_SMOKE_MOJANG_JAR;
  if (cache) {
    const name = cache.split("/").at(-1) ?? "";
    if (!/^mojang_[0-9.]+\.jar$/.test(name))
      throw new SmokeError("SERVER_JAR_INVALID");
    await mkdir(join(serverDirectory, "cache"));
    await copyFile(cache, join(serverDirectory, "cache", name));
  }
  const via = process.env.COMPANION_SMOKE_VIAVERSION_JAR;
  const backwards = process.env.COMPANION_SMOKE_VIABACKWARDS_JAR;
  const bridge = [via, backwards].some((value) => value !== undefined);
  // Amplified trials read the 26.3 generator settings and biome registry.
  if (isAmplified(scenario) && !bridge)
    throw new SmokeError("ISOLATED_SETUP_FAILED");
  if (bridge) {
    if (!via || !backwards || !cache?.endsWith("mojang_26.3.jar"))
      throw new SmokeError("ISOLATED_SETUP_FAILED");
    const plugins = join(serverDirectory, "plugins");
    await mkdir(plugins, { mode: 0o700 });
    for (const [name, path] of Object.entries({
      ViaVersion: via,
      ViaBackwards: backwards,
    })) {
      if (!path) continue;
      if (!path.endsWith(".jar") || !(await lstat(path)).isFile())
        throw new SmokeError("SERVER_JAR_INVALID");
      await copyFile(path, join(plugins, name + ".jar"));
    }
  }
  const minecraftPort = await unusedLoopbackPort();
  state.minecraftPort = minecraftPort;
  let rconPort = await unusedLoopbackPort();
  while (rconPort === minecraftPort) rconPort = await unusedLoopbackPort();
  state.rconPort = rconPort;

  const rconPassword = randomBytes(24).toString("hex");
  const amplified = isAmplified(scenario);
  const properties = [
    "server-ip=127.0.0.1",
    `server-port=${minecraftPort}`,
    "online-mode=false",
    "white-list=false",
    "spawn-protection=0",
    "enable-command-block=false",
    "allow-flight=false",
    bridge || scenario === "ordeal"
      ? "difficulty=normal"
      : scenario === undefined
        ? "difficulty=peaceful"
        : "difficulty=easy",
    "gamemode=survival",
    "max-players=4",
    "view-distance=5",
    "simulation-distance=5",
    "sync-chunk-writes=true",
    "level-name=companion-fixture",
    "level-seed=0",
    ...(scenario === "ordeal"
      ? ["level-type=minecraft:normal"]
      : amplified
        ? ["level-type=minecraft:amplified"]
        : [
            "level-type=minecraft:flat",
            'generator-settings={"biome":"minecraft:plains","layers":[{"block":"minecraft:bedrock","height":1},{"block":"minecraft:dirt","height":2},{"block":"minecraft:grass_block","height":1}]}',
          ]),
    "generate-structures=false",
    "enable-rcon=true",
    `rcon.port=${rconPort}`,
    `rcon.password=${rconPassword}`,
    "rcon.ip=127.0.0.1",
    "motd=isolated companion smoke",
  ].join("\n");
  await writeFile(
    join(serverDirectory, "server.properties"),
    `${properties}\n`,
    {
      encoding: "utf8",
      mode: 0o600,
    },
  );

  state.log = createWriteStream(privateLogPath, {
    flags: "wx",
    mode: 0o600,
  });
  await new Promise<void>((resolveReady, reject) => {
    state.log?.once("open", () => resolveReady());
    state.log?.once("error", () =>
      reject(new SmokeError("ISOLATED_SETUP_FAILED")),
    );
  });
  const javaHome = process.env.JAVA_HOME?.trim();
  const javaPath =
    javaHome === undefined || javaHome.length === 0
      ? "java"
      : join(resolve(javaHome), "bin", "java");
  const server = spawn(
    javaPath,
    [
      "-Djava.awt.headless=true",
      "-Xms512M",
      amplified ? "-Xmx2G" : "-Xmx1G",
      "-jar",
      "server.jar",
      "--nogui",
    ],
    {
      cwd: serverDirectory,
      detached: process.platform !== "win32",
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        ...(javaHome === undefined || javaHome.length === 0
          ? {}
          : { JAVA_HOME: resolve(javaHome) }),
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  state.server = server;
  if (process.platform !== "win32" && server.pid !== undefined)
    state.processGroupId = server.pid;
  server.stdout.on("data", (chunk: Buffer) => state.log?.write(chunk));
  server.stderr.on("data", (chunk: Buffer) => state.log?.write(chunk));
  await new Promise<void>((resolveStarted, rejectStarted) => {
    server.once("spawn", () => {
      state.evidence.serverStarted = true;
      resolveStarted();
    });
    server.once("error", () =>
      rejectStarted(new SmokeError("SERVER_START_FAILED")),
    );
  });
  const rcon = await waitForRcon(server, rconPort, rconPassword);
  state.rcon = rcon;
  state.evidence.serverReady = true;

  if (bridge) {
    // Paper's RCON version and plugin listings may finish asynchronously.
    // Read only the startup section of the ephemeral server log before login.
    const startup = await readFile(privateLogPath, "utf8");
    state.evidence.bridge = {
      version: /Paper[^\n]*26\.3\b|server version 26\.3\b/iu.test(startup),
      via: /Enabling ViaVersion\b/iu.test(startup),
      backwards: /Enabling ViaBackwards\b/iu.test(startup),
    };
    if (!Object.values(state.evidence.bridge).every(Boolean))
      throw new SmokeError("BRIDGE_NOT_CONFIRMED");
  }
  if (amplified) await prepareAmplified(rcon, serverDirectory);
  else if (scenario === "ordeal") {
    state.evidence.fixtureStage = "terrain";
    await prepareOrdeal(rcon);
    state.evidence.fixtureStage = "connect";
  } else await createFixtureWorld(rcon);
  if (scenario === "route-fixtures") {
    await rcon.command("setworldspawn 0 70 0");
    await verifyControls(rcon, minecraftPort, (stage) => {
      state.evidence.fixtureStage = stage;
    });
    return;
  }
  if (isRoute(scenario))
    await prepareRoute(rcon, routes[scenario], (stage) => {
      state.evidence.fixtureStage = stage;
    });
  if (!amplified) await rcon.command("setworldspawn 0 70 0");
  const suffix = randomBytes(5).toString("hex");
  const botName = `Comp${suffix}`;
  const ownerUsername = `Owner${suffix}`;
  const client = new MineflayerClient({
    bot: {
      host: "127.0.0.1",
      port: minecraftPort,
      username: botName,
      auth: "offline",
      ...(bridge ||
      scenario !== undefined ||
      process.env.COMPANION_SMOKE_FIELDWORK === "1" ||
      cache?.endsWith("mojang_1.21.11.jar")
        ? { version: "1.21.11" }
        : {}),
    },
    ownerUsername,
  });
  const blasts: Blast[] = [];
  if (scenario === "homestead") client.onBlast = (event) => blasts.push(event);
  state.client = client;
  const body = client.createPlayerBody();
  state.body = body;
  const connectController = new AbortController();
  const connectTimer = setTimeout(
    () => connectController.abort(new SmokeError("BOT_CONNECT_FAILED")),
    30_000,
  );
  try {
    await client.connect(connectController.signal);
  } catch {
    throw new SmokeError("BOT_CONNECT_FAILED");
  } finally {
    clearTimeout(connectTimer);
  }
  state.evidence.botConnected = true;
  if (amplified) {
    state.evidence.traversals = [];
    await runAmplified(
      scenario,
      rcon,
      body,
      botName,
      minecraftPort,
      state.evidence.traversals,
      bridge,
      (trip) => evaluation.leg(scenario, trip),
    );
    return;
  }
  await rcon.command(`tp ${botName} 0.5 70 0.5`);
  await waitForBodyPosition(body, 0.5, 70, 0.5);
  if (scenario === "chest-release") {
    if (process.env.COMPANION_SMOKE_RECORD === "1")
      state.finishRecording = await startRecording(
        minecraftPort,
        rcon,
        botName,
        body,
        scenario,
        bridge,
        () => false,
        () => undefined,
        () => undefined,
      );
    state.evidence.release = {
      openedChest: false,
      helmetTransferred: false,
      inspectionClosed: false,
      helmetWorn: false,
      releaseMs: null,
      blockedDecisions: 0,
    };
    await chestReleaseTrial(
      rcon,
      botName,
      ownerUsername,
      body,
      state.evidence.release,
    );
    return;
  }
  if (scenario === "ordeal") {
    const local = await verifyOrdeal(
      client,
      body,
      rcon,
      botName,
      ownerUsername,
      serverDirectory,
      offlineRuntime,
      (stats) => {
        state.evidence.ordeal = stats;
      },
    );
    if (local) state.evidence.localOrdeal = local;
    return;
  }
  if (scenario === "bank" || scenario === "bank-air") {
    const store = CompanionStore.open(":memory:", { ownerUsername });
    const runtime = offlineRuntime(body, ownerUsername, store);
    try {
      state.evidence.bank = {
        wetContact: false,
        attacks: 0,
        hits: 0,
        minHealth: null,
        landedMs: null,
        dryAfter: false,
      };
      await bankTrial(
        rcon,
        botName,
        store,
        body,
        runtime,
        state.evidence.bank,
        scenario === "bank-air",
        async () => {
          if (process.env.COMPANION_SMOKE_RECORD === "1")
            state.finishRecording = await startRecording(
              minecraftPort,
              rcon,
              botName,
              body,
              scenario,
              bridge,
              () => false,
              () => undefined,
              () => undefined,
            );
        },
      );
    } finally {
      await runtime.shutdown();
      store.close();
    }
    return;
  }
  if (scenario === "respawn" || scenario === "respawn-mirror") {
    await respawnTrial(
      client,
      body,
      rcon,
      botName,
      ownerUsername,
      offlineRuntime,
      scenario === "respawn-mirror",
      (e) => {
        state.evidence.respawn = e;
      },
      async (life) => {
        if (process.env.COMPANION_SMOKE_RECORD === "1")
          state.finishRecording = await startRecording(
            minecraftPort,
            rcon,
            botName,
            body,
            scenario,
            bridge,
            () => false,
            () => undefined,
            () => undefined,
            undefined,
            undefined,
            life,
          );
      },
    );
    return;
  }
  if (
    scenario === "homestead" ||
    scenario === "dawn-rest" ||
    scenario === "pursuit-home" ||
    scenario === "supply-contact" ||
    scenario === "bank-open" ||
    scenario === "bank-press" ||
    scenario === "bank-shallow" ||
    scenario === "bank-diagonal" ||
    scenario === "bank-home" ||
    scenario === "bank-shelf" ||
    scenario === "potion-exit" ||
    isReturnTrial(scenario) ||
    scenario === "bank-shots" ||
    scenario === "bank-corner" ||
    scenario === "safe-meal" ||
    scenario === "bed-meal" ||
    scenario === "fork-meal" ||
    scenario === "pinned-meal" ||
    scenario === "emergency-meal" ||
    scenario === "patrol" ||
    scenario === "sheltered-rest" ||
    scenario === "night-rest" ||
    scenario === "sentry"
  ) {
    const store = CompanionStore.open(":memory:", { ownerUsername });
    const clearAt =
      scenario === "sheltered-rest"
        ? await setupShelteredRest(rcon, client.survey, store).catch(
            (err: unknown) => {
              store.close();
              throw err;
            },
          )
        : scenario === "night-rest"
          ? await setupNightRest(
              rcon,
              client.survey,
              store,
              (state.evidence.nightRest = {
                localSleep: false,
                occupiedReadback: false,
                firstBedDistance: null,
                beforeClearDistance: null,
                sleepDelayMs: null,
                safeBedChoices: null,
              }),
            ).catch((err: unknown) => {
              store.close();
              throw err;
            })
          : undefined;
    const room = new ControlRoom(store, client.survey, {
      consult: () => {
        throw Error("Unexpected consultation");
      },
      status: () => ({
        requests: 0,
        usageResponses: 0,
        missingUsageRequests: 0,
        errors: 0,
        inputTokens: null,
        outputTokens: null,
        cachedInputTokens: null,
        lastErrorCode: null,
      }),
    });
    room.rememberLandmarks({
      home:
        scenario === "bank-home"
          ? { x: 49, y: 71, z: 94 }
          : { x: 0, y: 70, z: 0 },
    });
    const runtime = offlineRuntime(body, ownerUsername, store, room);
    try {
      const beginRecording = async () => {
        if (process.env.COMPANION_SMOKE_RECORD === "1")
          state.finishRecording = await startRecording(
            minecraftPort,
            rcon,
            botName,
            body,
            scenario,
            bridge,
            () => false,
            () => undefined,
            () => undefined,
          );
      };
      if (scenario === "sheltered-rest") {
        await beginRecording();
        await shelteredRestTrial(
          rcon,
          botName,
          client.survey,
          store,
          runtime,
          (state.evidence.nightRest = {
            localSleep: false,
            occupiedReadback: false,
            firstBedDistance: null,
            beforeClearDistance: null,
            sleepDelayMs: null,
            safeBedChoices: null,
          }),
        );
        return;
      }
      if (clearAt !== undefined && state.evidence.nightRest) {
        await beginRecording();
        await nightRestTrial(
          rcon,
          botName,
          store,
          runtime,
          clearAt,
          state.evidence.nightRest,
        );
        return;
      }
      if (scenario === "pursuit-home" || scenario === "supply-contact") {
        state.evidence.pursuit = {
          enemyAdvanced: false,
          escapeMoves: 0,
          escapeHomeDistance: null,
          peakDistance: 0,
          atHome: false,
          returnedMs: null,
          patrolFinished: false,
          deaths: 0,
          minHealth: null,
        };
        await pursuitHome(
          rcon,
          botName,
          room,
          store,
          runtime,
          state.evidence.pursuit,
          beginRecording,
          scenario === "supply-contact",
        );
        return;
      }
      if (scenario === "potion-exit") {
        state.evidence.potion = {
          exitThreat: false,
          earlyExit: false,
          guardMs: 0,
          potionEffect: false,
          withdrewMs: null,
          clearOfWitch: false,
          patrolFinished: false,
          deaths: 0,
          minHealth: null,
        };
        await potionTrial(
          rcon,
          botName,
          room,
          store,
          runtime,
          state.evidence.potion,
          beginRecording,
        );
        return;
      }
      if (
        scenario === "bank-open" ||
        scenario === "bank-press" ||
        scenario === "bank-shallow" ||
        scenario === "bank-shelf" ||
        scenario === "bank-diagonal" ||
        scenario === "bank-home"
      ) {
        state.evidence.bank = {
          wetContact: false,
          attacks: 0,
          hits: 0,
          minHealth: null,
          landedMs: null,
          dryAfter: false,
        };
        await openWaterTrial(
          rcon,
          botName,
          store,
          body,
          runtime,
          state.evidence.bank,
          scenario === "bank-press" || scenario === "bank-shelf",
          scenario === "bank-shallow" || scenario === "bank-shelf",
          scenario === "bank-home",
          scenario === "bank-diagonal",
        );
        return;
      }
      if (isReturnTrial(scenario)) {
        const evidence: ReturnEvidence = {
          actualHit: false,
          deaths: 0,
          minHealth: 20,
          escapeMoves: 0,
          atEdge: false,
          shelterMs: null,
          protectedAfter: false,
          placements: 0,
          returnedMs: null,
          reexposed: false,
          distance: null,
          clearedMs: null,
          food: null,
          healthAtReturn: null,
          health: null,
          explorationMs: null,
          outsideMs: null,
          reexposureMs: null,
        };
        state.evidence.shooterReturn = evidence;
        await shooterReturn(
          scenario,
          rcon,
          botName,
          room,
          store,
          body,
          runtime,
          evidence,
          beginRecording,
        );
        return;
      }
      if (scenario === "bank-shots" || scenario === "bank-corner") {
        state.evidence.bankShots = {
          actualHit: false,
          shelterMs: null,
          protectedAfter: false,
          patrolFinished: false,
          deaths: 0,
          minHealth: null,
        };
        await bankShots(
          rcon,
          botName,
          room,
          store,
          runtime,
          state.evidence.bankShots,
          beginRecording,
          scenario === "bank-corner",
        );
        return;
      }
      if (scenario === "dawn-rest") {
        state.evidence.dawn = {
          localSleep: false,
          occupiedReadback: false,
          woke: false,
          fadingStorm: false,
          dawnAttempts: null,
          dawnReady: false,
        };
        await dawnTrial(
          rcon,
          botName,
          client.survey,
          store,
          runtime,
          state.evidence.dawn,
          beginRecording,
        );
        return;
      }
      if (
        scenario === "safe-meal" ||
        scenario === "pinned-meal" ||
        scenario === "emergency-meal" ||
        scenario === "bed-meal" ||
        scenario === "fork-meal"
      ) {
        state.evidence.safeMeal = {
          shotBeforeMeal: false,
          exposedMeal: false,
          coveredMeal: false,
          mealMs: null,
          foodBefore: null,
          foodAfter: null,
          minHealth: null,
          health: null,
          deaths: 0,
          patrolFinished: false,
        };
        await safeMeal(
          rcon,
          botName,
          room,
          store,
          runtime,
          state.evidence.safeMeal,
          beginRecording,
          scenario,
        );
        return;
      }
      if (scenario === "sentry") {
        state.evidence.sentry = {
          atEdge: false,
          coverMs: null,
          patrolVisits: 0,
          patrolFinished: false,
        };
        await sentryTrial(
          rcon,
          botName,
          room,
          store,
          body,
          runtime,
          state.evidence.sentry,
          beginRecording,
        );
        return;
      }
      if (scenario === "patrol") {
        state.evidence.patrol = {
          patrolVisits: 0,
          patrolFinished: false,
          blockedAttempts: 0,
          patrolHeld: false,
          holdMs: null,
        };
        await patrolTrial(
          rcon,
          botName,
          room,
          store,
          body,
          runtime,
          state.evidence.patrol,
          beginRecording,
        );
        return;
      }
      // Isolated disposable fixture only. Once the explosion occurs, the
      // server commands below only measure blocks. The bot does all repairs.
      state.evidence.fixtureStage = "setup";
      await rcon.command("weather clear");
      await rcon.command("fill -3 70 -3 9 74 3 air");
      await rcon.command("fill 1 68 -3 8 69 3 stone");
      await rcon.command("fill 3 69 -2 6 69 2 stone_bricks");
      await expectRconSuccess(rcon, "setblock 4 69 0 dirt");
      await rcon.command("fill 1 69 3 7 69 3 stone_bricks");
      await expectRconSuccess(rcon, "setblock 3 69 3 air");
      await expectRconSuccess(rcon, "setblock 5 70 0 birch_planks");
      await rcon.command("fill 5 70 -1 5 72 -1 stone_bricks");
      await rcon.command("fill 5 70 1 5 72 1 stone_bricks");
      await rcon.command("fill 5 71 0 5 72 0 stone_bricks");
      await rcon.command("effect give " + botName + " resistance 90 4 true");
      await rcon.command("give " + botName + " dirt 4");
      await rcon.command("give " + botName + " birch_planks 4");
      await rcon.command("give " + botName + " stone 32");
      for (const supply of [
        "stone_bricks 32",
        "iron_sword",
        "iron_pickaxe",
        "bread 4",
        "torch 8",
      ])
        await rcon.command("give " + botName + " " + supply);
      const pair = async (floor: string, wall: string) => {
        await rcon.command("scoreboard players set #pair fixture 0");
        await rcon.command(
          "execute if block 4 69 0 " +
            floor +
            " if block 5 70 0 " +
            wall +
            " run scoreboard players set #pair fixture 1",
        );
        return (await readScore(rcon, "#pair", "fixture")) === 1;
      };
      if (!(await pair("dirt", "birch_planks")))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      state.evidence.fixtureStage = "intact";
      await expectRconSuccess(
        rcon,
        "summon creeper 4.75 70 0.5 {NoAI:1b,ignited:1b,Fuse:25s}",
      );
      await delay(3400);
      if (!(await pair("air", "air")))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      state.evidence.fixtureStage = "two-voids";
      for (const e of blasts) room.noteBlast(e);
      const pending = () => roomSchema.parse(store.readRoom()).repairs;
      if (
        !blasts.some((e) =>
          e.cells.some(
            (b) =>
              b.position.x === 4 &&
              b.position.y === 69 &&
              b.position.z === 0 &&
              b.item === "dirt",
          ),
        ) ||
        pending().some((b) => b.item === "dirt" || b.item === "stone") ||
        !pending().some(
          (b) => b.item === "birch_planks" && b.evidence === "blast",
        )
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      state.evidence.fixtureStage = "damage-recorded";
      await delay(8500);
      const lost = pending();
      const start = Date.now();
      const stats = {
        losses: lost.length,
        verified: 0,
        materials: [...new Set(lost.map((r) => r.item))],
        remaining: lost.length,
        placements: 0,
      };
      state.evidence.homestead = stats;
      await runtime.start();
      for (let i = 0; i < 90; i++) {
        await delay(500);
        const left = pending();
        stats.remaining = left.length;
        if (left.some((b) => b.item === "dirt" || b.item === "stone"))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (left.length === 0 && (await pair("air", "birch_planks"))) {
          await rcon.command(
            "execute store success score #paved fixture run execute if block 3 69 3 stone_bricks",
          );
          if ((await readScore(rcon, "#paved", "fixture")) !== 1) continue;
          await rcon.command("scoreboard players set #fixed fixture 0");
          for (const { item, position: p } of lost) {
            await rcon.command(
              [
                "execute if block",
                p.x,
                p.y,
                p.z,
                item,
                "run scoreboard players add #fixed fixture 1",
              ].join(" "),
            );
          }
          stats.placements = store
            .readOutcomeHistory({
              from: new Date(start).toISOString(),
              to: new Date(Date.now() + 1).toISOString(),
              limit: 128,
            })
            .records.filter(
              (o) => o.operation.kind === "place" && o.status === "successful",
            ).length;
          stats.verified = await readScore(rcon, "#fixed", "fixture");
          if (
            stats.verified !== lost.length ||
            stats.placements < lost.length + 1
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          state.evidence.fixtureStage = "paving-and-wall-restored";
          return;
        }
        if (left.length === 1) state.evidence.fixtureStage = "one-repair-left";
      }
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    } finally {
      await runtime.shutdown();
      store.close();
    }
  }
  if (scenario === "doors") {
    const store = CompanionStore.open(":memory:", { ownerUsername });
    const runtime = offlineRuntime(body, ownerUsername, store);
    state.evidence.doors = { stage: "fixture", uses: 0, confirmed: 0 };
    try {
      await verifyIndoorDoors(
        client,
        body,
        rcon,
        botName,
        runtime,
        store,
        state.evidence.doors,
      );
    } finally {
      await runtime.shutdown();
      store.close();
    }
    return;
  }
  if (scenario === "room" || scenario === "daily") {
    state.evidence.room = { stage: "start", errors: 0, live: 0, tiles: 0 };
    await verifyRoom(
      client,
      body,
      rcon,
      botName,
      ownerUsername,
      state.evidence.room,
      scenario === "daily",
    );
    return;
  }
  if (scenario === "decision") {
    state.evidence.decision = await verifyDecision(
      client.requireBot(),
      body,
      rcon,
      botName,
      ownerUsername,
      join(state.directory, "decision.db"),
    );
    if (state.evidence.providerCalls !== 0)
      throw new SmokeError("JOURNEY_INCOMPLETE");
    return;
  }
  if (isMob(scenario)) state.evidence.mob = mobEvidence(scenario);
  if (process.env.COMPANION_SMOKE_RECORD === "1") {
    state.finishRecording = await startRecording(
      minecraftPort,
      rcon,
      botName,
      body,
      scenario ??
        (process.env.COMPANION_SMOKE_FIELDWORK === "1"
          ? "fieldwork"
          : "collect"),
      bridge,
      () =>
        state.evidence.water?.stopped === true ||
        state.evidence.mob?.stopped === true,
      () => state.evidence.chest?.at(-1),
      () => state.evidence.journey,
      () => state.evidence.mob,
    );
    await delay(800);
  }

  if (state.evidence.mob) {
    await verifyMob(
      state.evidence.mob,
      body,
      rcon,
      botName,
      ownerUsername,
      join(state.directory, "work.db"),
      () => {
        state.evidence.providerCalls++;
      },
    );
    if (state.evidence.providerCalls !== 0)
      throw new SmokeError("JOURNEY_INCOMPLETE");
    return;
  }
  if (scenario === "chest") {
    await verifyChest(
      body,
      rcon,
      botName,
      ownerUsername,
      state.evidence,
      join(state.directory, "chest.db"),
    );
    return;
  }
  if (scenario === "tank" || scenario === "shore" || scenario === "edge") {
    await verifyWater(
      scenario,
      body,
      rcon,
      botName,
      ownerUsername,
      state.evidence,
      join(state.directory, "water.db"),
    );
    return;
  }
  if (isJourney(scenario) || process.env.COMPANION_SMOKE_FIELDWORK === "1") {
    const journey = isJourney(scenario)
      ? new Journey(scenario, rcon, botName, body)
      : undefined;
    if (journey) state.evidence.journey = journey.evidence;
    await verifyFieldwork(
      body,
      rcon,
      botName,
      ownerUsername,
      state.evidence,
      join(state.directory, "work.db"),
      journey,
    );
    return;
  }
  const beforeMoveBody = await body.observe();
  const beforeMoveServer = await readServerPosition(rcon, botName);
  const moveResult = await withTimeout(
    body.execute({
      kind: "move_to",
      position: { x: 0.5, y: 70, z: 3.5 },
      range: 0.5,
    }),
    operationTimeoutMs,
    "MOVE_NOT_CONFIRMED",
  );
  const afterMoveBody = moveResult.after ?? (await body.observe());
  const afterMoveServer = await readServerPosition(rcon, botName);
  state.evidence.moveBodyObserved =
    successful(moveResult) &&
    distance(beforeMoveBody.self.position, afterMoveBody.self.position) >= 1.5;
  state.evidence.moveServerObserved =
    distance(beforeMoveServer, afterMoveServer) >= 1.5;
  state.evidence.moveBodyServerMatch =
    distance(afterMoveBody.self.position, afterMoveServer) <= 0.75;
  if (
    !state.evidence.moveBodyObserved ||
    !state.evidence.moveServerObserved ||
    !state.evidence.moveBodyServerMatch
  ) {
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  }

  await rcon.command(
    'summon item 0.5 70 8.5 {Item:{id:"minecraft:oak_log",count:1}}',
  );
  await waitForDroppedItemOnServer(rcon, "#fixture", "fixture", "oak_log");
  const lookResult = await withTimeout(
    body.execute({
      kind: "look",
      target: { x: 0.5, y: 70, z: 8.5 },
    }),
    operationTimeoutMs,
    "ITEM_NOT_VISIBLE",
  );
  if (!successful(lookResult)) throw new SmokeError("ITEM_NOT_VISIBLE");
  const itemEntity = await waitForDroppedItem(body, "oak_log");
  state.evidence.droppedItemVisibleToBody = itemEntity !== undefined;
  if (itemEntity === undefined) throw new SmokeError("ITEM_NOT_VISIBLE");

  const collectResult = await withTimeout(
    body.execute({ kind: "collect_item", entityId: itemEntity.id }),
    operationTimeoutMs,
    "ITEM_COLLECTION_NOT_CONFIRMED",
  );
  const bodyLogCount = inventoryCount(collectResult.after, "oak_log");
  const serverLogCount = await readInventoryCount(
    rcon,
    botName,
    "oak_log",
    "#inventory",
    "fixture",
  );
  const serverItemPresent = await droppedItemExists(
    rcon,
    "#fixture",
    "fixture",
    "oak_log",
  );
  state.evidence.itemCollectionObservedByBody =
    successful(collectResult) &&
    collectResult.itemCollectionOutcome === "collected" &&
    collectResult.observedEffect?.type === "item_collected" &&
    bodyLogCount === 1 &&
    serverLogCount === 1;
  state.evidence.droppedItemRemovedByServer = !serverItemPresent;
  if (
    !state.evidence.itemCollectionObservedByBody ||
    !state.evidence.droppedItemRemovedByServer
  ) {
    throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
  }

  const craftResult = await withTimeout(
    body.execute({ kind: "craft", item: "oak_planks", count: 4 }),
    operationTimeoutMs,
    "CRAFT_NOT_CONFIRMED",
  );
  const bodyAfterCraft = craftResult.after ?? (await body.observe());
  const bodyPlanks = inventoryCount(bodyAfterCraft, "oak_planks");
  const bodyLogsAfterCraft = inventoryCount(bodyAfterCraft, "oak_log");
  const serverPlanks = await readInventoryCount(
    rcon,
    botName,
    "oak_planks",
    "#planks",
    "fixture",
  );
  const serverLogsAfterCraft = await readInventoryCount(
    rcon,
    botName,
    "oak_log",
    "#logs",
    "fixture",
  );
  state.evidence.craftObservedByBody =
    successful(craftResult) && bodyPlanks === 4 && bodyLogsAfterCraft === 0;
  state.evidence.inventoryMatchesServerReadback =
    serverPlanks === bodyPlanks && serverLogsAfterCraft === bodyLogsAfterCraft;
  if (!state.evidence.craftObservedByBody)
    throw new SmokeError("CRAFT_NOT_CONFIRMED");
  if (!state.evidence.inventoryMatchesServerReadback) {
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  }
}

function offlineRuntime(
  body: PlayerBody,
  ownerUsername: string,
  store: CompanionStore,
  room?: ControlRoom,
) {
  return new CompanionRuntime({
    ...(room ? { room } : {}),
    ownerUsername,
    body,
    store,
    agent: {
      async decide() {
        return {
          speech: null,
          goal: null,
          plan: null,
          memoryUpdates: [],
          relationshipSummary: null,
          waitMs: 60000,
          knowledgeQuery: null,
        };
      },
    },
    say: async () => undefined,
  });
}

async function verifyChest(
  body: PlayerBody,
  rcon: LocalRcon,
  botName: string,
  ownerUsername: string,
  evidence: SmokeEvidence,
  database: string,
): Promise<void> {
  const position = { x: 5, y: 70, z: 0 };
  await expectRconSuccess(rcon, "setblock 5 70 0 chest[facing=west]");
  await expectRconSuccess(
    rcon,
    "item replace block 5 70 0 container.0 with minecraft:diamond_helmet",
  );
  await expectRconSuccess(
    rcon,
    "item replace block 5 70 0 container.8 with minecraft:bread 7",
  );
  await expectRconSuccess(
    rcon,
    "item replace block 5 70 0 container.15 with minecraft:dirt 4",
  );
  const records: string[] = [];
  evidence.chestOperations = records;
  const samples: ChestReading[] = [];
  evidence.chest = samples;
  async function serverCount(condition: string) {
    await rcon.command("scoreboard players set #count fixture -1");
    await rcon.command(
      `execute store result score #count fixture if items ${condition}`,
    );
    const count = await readScore(rcon, "#count", "fixture");
    if (count < 0) throw new SmokeError("SERVER_READBACK_MISMATCH");
    return count;
  }
  async function check(
    phase: ChestReading["phase"],
    equipped: boolean,
    amount: number,
  ) {
    const sample = {
      phase,
      helmet: await serverCount(
        "block 5 70 0 container.* minecraft:diamond_helmet",
      ),
      head: await serverCount(
        `entity ${botName} armor.head minecraft:diamond_helmet`,
      ),
      bread: await serverCount("block 5 70 0 container.* minecraft:bread"),
      carried: await readInventoryCount(
        rcon,
        botName,
        "bread",
        "#bread",
        "fixture",
      ),
      untouched: await serverCount("block 5 70 0 container.* minecraft:dirt"),
    };
    samples.push(sample);
    const observed = await body.observe();
    const matched =
      observed.window === null &&
      sample.helmet === Number(!equipped) &&
      sample.head === Number(equipped) &&
      sample.bread === 7 - amount &&
      sample.carried === amount &&
      sample.untouched === 4 &&
      inventoryCount(observed, "bread") === amount &&
      (observed.self.equipment.head?.name === "diamond_helmet") === equipped;
    if (!chestCheck(sample, matched))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  }
  await check("initial", false, 0);
  await delay(1300);
  const store = CompanionStore.open(database);
  const runtime = offlineRuntime(body, ownerUsername, store);
  const completed: string[] = [];
  const detach = body.onEvent((event) => {
    if (
      event.type === "operation_completed" ||
      event.type === "operation_failed"
    ) {
      if (event.type === "operation_completed" && event.status === "successful")
        completed.push(event.operation);
      records.push(
        event.operation +
          "-" +
          (event.type === "operation_completed" ? event.status : "failed"),
      );
    }
  });
  try {
    await runtime.start();
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && !completed.includes("equip"))
      await delay(100);
  } finally {
    detach();
    await runtime.shutdown();
    store.close();
  }
  await check("autonomous", true, 0);
  if (completed.filter((op) => op === "window_transfer").length !== 1)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  await delay(1700);

  // Control: opening and closing the container cannot count as a transfer.
  // Then exercise a partial stack with the normal PlayerBody operation.
  for (const amount of [0, 3]) {
    const opened = await body.execute({
      kind: "open_window",
      target: { kind: "block", position },
    });
    records.push("open-" + opened.status);
    if (!successful(opened)) throw new SmokeError("SERVER_READBACK_MISMATCH");
    let closed: PlayerOperationResult;
    let verified = amount === 0;
    try {
      await delay(1100);
      if (amount > 0) {
        const result = await body.execute({
          kind: "window_transfer",
          item: "bread",
          count: amount,
          direction: "window_to_inventory",
        });
        const inBox = (o: PlayerBodyObservation | null) =>
          o?.window?.slots
            .slice(0, o.window.inventoryStart)
            .reduce((n, i) => n + (i?.name === "bread" ? i.count : 0), 0) ?? -1;
        verified = successful(result);
        evidence.transfer = {
          status: result.status,
          sameLife: result.sameLife,
          pending: result.recoveryRequired,
          before: inventoryCount(result.before, "bread"),
          after: inventoryCount(result.after, "bread"),
          boxBefore: inBox(result.before),
          boxAfter: inBox(result.after),
          cursorEmpty: result.after?.window?.selectedItem === null,
          closed: false,
        };
        await delay(450);
      }
    } finally {
      closed = await body.execute({ kind: "window_close" });
      records.push("close-" + closed.status);
    }
    if (evidence.transfer) evidence.transfer.closed = successful(closed);
    await delay(300);
    await check(amount === 0 ? "inspect" : "partial", true, amount);
    if (!verified || !successful(closed))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await delay(1600);
  }
  await check("settled", true, 3);
}

async function verifyWater(
  scenario: "tank" | "shore" | "edge",
  body: PlayerBody,
  rcon: LocalRcon,
  botName: string,
  ownerUsername: string,
  evidence: SmokeEvidence,
  database: string,
): Promise<void> {
  const tank = scenario === "tank";
  const fixture = tank
    ? [
        "fill -3 70 -3 -3 74 3 glass",
        "fill 3 70 -3 3 74 3 glass",
        "fill -2 70 -3 2 74 -3 glass",
        "fill -2 70 3 2 74 3 glass",
        "fill -2 70 -2 2 72 2 water",
      ]
    : [
        "fill -8 66 -8 8 66 8 stone",
        "fill -7 69 -7 7 69 7 grass_block",
        "fill -4 69 -4 4 69 4 water",
        "fill -3 68 -3 3 68 3 water",
        "fill -2 67 -2 2 67 2 water",
      ];
  for (const command of fixture) await expectRconSuccess(rcon, command);
  await rcon.command(`tp ${botName} 0.5 70 0.5`);
  if (scenario === "edge") {
    // Start in shallow water without low air. The same collision geometry
    // must also allow an ordinary forward jump without the reflex.
    await rcon.command(`tp ${botName} 4.05 69 0.5 -90 0`);
    await waitForBodyPosition(body, 4.05, 69, 0.5);
    await delay(650);
    const start = await readServerPosition(rcon, botName);
    const move = await body.execute({
      kind: "control",
      controls: { jump: true, forward: true },
      ticks: 28,
    });
    await delay(1300);
    const end = await readServerPosition(rcon, botName);
    const { self } = await body.observe();
    evidence.edgeExit =
      successful(move) &&
      start.y < 69.5 &&
      start.x < 4.7 &&
      end.x > 5 &&
      Math.abs(end.y - 70) < 0.01 &&
      distance(self.position, end) < 0.1 &&
      self.inWater === false;
    if (!evidence.edgeExit) throw new SmokeError("SERVER_READBACK_MISMATCH");
    return;
  }
  // Require actual submersion before starting autonomy. Otherwise a dry
  // startup can select exploration before the first water physics tick.
  await waitForBodyPosition(body, 0.5, tank ? 70 : 67, 0.5);
  const store = CompanionStore.open(database);
  const runtime = offlineRuntime(body, ownerUsername, store);
  const result: NonNullable<SmokeEvidence["water"]> = {
    scenario,
    minAir: 300,
    minHealth: 20,
    steadyAir: 300,
    steadySamples: 0,
    submerged: false,
    safe: false,
    stopReleased: false,
    stopped: false,
  };
  evidence.water = result;
  try {
    for (
      let n = 0;
      n < 60 &&
      (await body.observe({ closeRange: true })).self.inWater !== true;
      n++
    )
      await delay(50);
    await runtime.start();
    const start = performance.now();
    // Observe longer than a full breath cycle after the first rise. Health can
    // regenerate, so a single final sample is insufficient.
    while (performance.now() - start < 35000) {
      const pos = await readServerPosition(rcon, botName);
      const air = await readVital("Air");
      const health = await readVital("Health");
      const self = (await body.observe({ closeRange: true })).self;
      result.minAir = Math.min(result.minAir, air);
      result.minHealth = Math.min(result.minHealth, health);
      if (air < 180 && self.inWater === true && pos.y < (tank ? 70.5 : 67.5))
        result.submerged = true;
      if (performance.now() - start > 23000) {
        result.steadySamples++;
        result.steadyAir = Math.min(result.steadyAir, air);
        const safe =
          distance(pos, self.position) < 0.65 &&
          (tank
            ? pos.y > 71.5 && self.inWater === true
            : Math.max(Math.abs(pos.x - 0.5), Math.abs(pos.z - 0.5)) > 4.5 &&
              Math.abs(pos.y - 70) < 0.01 &&
              self.inWater === false);
        result.safe = (result.steadySamples === 1 || result.safe) && safe;
      }
      if (health <= 14) break;
      await delay(400);
    }
    const prior = await readServerPosition(rcon, botName);
    result.stopped =
      (await runtime.stop(ownerUsername)) && store.snapshot().stopped;
    // Cancellation releases controls immediately, but the server still
    // integrates momentum. Bound that travel separately from ongoing drift.
    await delay(450);
    const settled = await readServerPosition(rcon, botName);
    await delay(750);
    const released = await readServerPosition(rcon, botName);
    await delay(tank ? 4100 : 1900);
    const after = await readServerPosition(rcon, botName);
    result.stopReleased =
      result.stopped &&
      store.snapshot().stopped &&
      (tank
        ? prior.y - released.y > 0.15 &&
          prior.y - after.y > 1 &&
          Math.abs(after.y - 70) < 0.01
        : distance(prior, settled) < 0.9 &&
          distance(settled, released) < 0.1 &&
          distance(settled, after) < 0.1);
    if (
      !result.submerged ||
      !result.safe ||
      result.steadySamples < 10 ||
      result.minAir <= 0 ||
      result.steadyAir < 270 ||
      result.minHealth < 20 ||
      !result.stopReleased
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
  }
  async function readVital(key: "Air" | "Health") {
    const reply = await rcon.command(`data get entity ${botName} ${key}`);
    const value = /:\s*(-?\d+(?:\.\d+)?)[sf]?$/iu.exec(reply.trim())?.[1];
    if (value === undefined) throw new SmokeError("SERVER_READBACK_MISMATCH");
    return Number(value);
  }
}

async function verifyFieldwork(
  body: PlayerBody,
  rcon: LocalRcon,
  botName: string,
  ownerUsername: string,
  evidence: SmokeEvidence,
  database: string,
  journey?: Journey,
) {
  if ((await body.observe()).self.inventory.length !== 0)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const alternate = process.env.COMPANION_SMOKE_BIRCH === "1";
  const route = journey?.route?.config;
  const wood = route?.tree ?? (alternate ? "birch" : "oak");
  const [x, z] = route
    ? treeLocation(route)
    : journey
      ? [9, 0]
      : alternate
        ? [-4, -5]
        : [6, 0];
  if (route?.task !== "explore") {
    await expectRconSuccess(rcon, `fill ${x} 70 ${z} ${x} 73 ${z} ${wood}_log`);
    await expectRconSuccess(
      rcon,
      `setblock ${x} 74 ${z} ${wood}_leaves[persistent=true]`,
    );
  }
  await journey?.prepare();
  await delay(500);
  const restart = process.env.COMPANION_SMOKE_RESTART === "1";
  let store = CompanionStore.open(database);
  const makeRuntime = () =>
    new CompanionRuntime({
      ownerUsername,
      body,
      store,
      agent: {
        async decide() {
          evidence.providerCalls++;
          throw new Error("Unexpected inference");
        },
      },
      say: async () => undefined,
    });
  let runtime = makeRuntime();
  const detach = journey?.watch();
  let dispatch: Promise<void> | undefined;
  const request = { rejected: false };
  try {
    await runtime.start();
    if (journey) {
      await journey.confirmEquipment();
      const task = {
        timber: "木材を集めて",
        camp: "作業場を作って",
        explore: "周辺を探索して",
      };
      // The first move can finish before receiveChat resolves. Begin
      // observing immediately, then drain the request during teardown.
      dispatch = runtime
        .receiveChat(ownerUsername, task[journey.task])
        .catch(() => {
          request.rejected = true;
        });
      if (!route) await dispatch;
    }
    const startDeadline = Date.now() + 15000;
    const end = Date.now() + 180000;
    let last = -1;
    while (Date.now() < end) {
      journey?.checkEvents();
      if (request.rejected) throw new SmokeError("JOURNEY_INCOMPLETE");
      const work = store.work();
      if (!work) {
        if (journey && last >= 0) journey.checkWork(null);
        // An attempted decision at startup may predate the owner request.
        // Preserve the failure, but allow the work to be observed.
        if (route ? Date.now() > startDeadline : evidence.providerCalls > 0)
          break;
        await delay(route ? 30 : 500);
        continue;
      }
      await journey?.observe(work);
      if (work.attempts !== last || work.status !== "active") {
        const result = store.snapshot().lastOutcome;
        evidence.work = {
          status: work.status,
          phase: work.phase,
          attempts: work.attempts,
          changes: work.changes,
          last: (result?.operation.kind ?? "") + "-" + (result?.status ?? ""),
          ...(!route || route.task === "camp"
            ? { blocks: 0, pick: false }
            : {}),
        };
        last = work.attempts;
        if (process.env.COMPANION_SMOKE_PROGRESS === "1")
          process.stderr.write(JSON.stringify(evidence.work) + "\n");
      }
      if (work.status !== "active") break;
      if (
        restart &&
        !evidence.restarted &&
        work.site &&
        work.changes >= 6 &&
        !store.snapshot().activeOperation
      ) {
        await runtime.receiveChat(ownerUsername, "作業状況");
        await runtime.receiveChat(ownerUsername, "緊急停止命令");
        await runtime.shutdown();
        store.close();
        store = CompanionStore.open(database);
        runtime = makeRuntime();
        await runtime.start();
        await delay(900);
        if (
          !store.snapshot().stopped ||
          store.snapshot().activeOperation ||
          store.work()?.attempts !== work.attempts
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await runtime.receiveChat(ownerUsername, "再開");
        evidence.restarted = true;
      }
      await delay(route ? 45 : 120);
    }
    const work = store.work();
    if (route) {
      journey.checkWork(work);
      if (evidence.providerCalls > 0)
        throw new SmokeError("JOURNEY_INCOMPLETE");
    }
    if (journey && journey.task !== "camp") {
      if (!work || !evidence.work)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await journey.finish(work);
      return;
    }
    if (
      !work?.site ||
      work.owner !== Boolean(journey) ||
      work.status !== "complete" ||
      !evidence.work
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    evidence.work.status = work.status;
    evidence.work.phase = work.phase;
    // Independent server oracle, without importing the planner's cell list.
    const cells: [number, number, number, string][] = [
      [-1, 0, 2, "crafting_table"],
      [0, 0, 3, "cobblestone"],
      [1, 0, 3, wood + "_planks"],
      [0, 1, 3, wood + "_planks"],
      [1, 1, 3, wood + "_planks"],
      [0, 2, 3, wood + "_planks"],
      [1, 2, 3, wood + "_planks"],
      [0, 2, 2, wood + "_planks"],
      [1, 2, 2, wood + "_planks"],
    ];
    await rcon.command("scoreboard players set #built fixture 0");
    for (const [dx, dy, dz, block] of cells) {
      const x = work.site.x + dx,
        y = work.site.y + dy,
        z = work.site.z + dz;
      await rcon.command(
        `execute if block ${x} ${y} ${z} minecraft:${block} run scoreboard players add #built fixture 1`,
      );
    }
    evidence.work.blocks = await readScore(rcon, "#built", "fixture");
    evidence.work.pick =
      (await readInventoryCount(
        rcon,
        botName,
        "wooden_pickaxe",
        "#tools",
        "fixture",
      )) === 1;
    if (
      (restart && !evidence.restarted) ||
      evidence.work.blocks !== 9 ||
      !evidence.work.pick ||
      evidence.providerCalls !== 0
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await journey?.finish(work);
  } catch (error) {
    await journey?.captureFailure(
      error instanceof SmokeError ? error.code : "UNEXPECTED_FAILURE",
    );
    throw error;
  } finally {
    detach?.();
    await runtime.shutdown();
    await dispatch;
    store.close();
  }
}

async function createFixtureWorld(rcon: LocalRcon): Promise<void> {
  const objective = "fixture";
  const holder = "#fixture";
  await rcon.command("forceload add -16 -16 16 16");
  await delay(1500);
  await expectRconSuccess(rcon, "fill -16 67 -16 16 69 16 stone");
  await expectRconSuccess(rcon, "setblock 0 69 0 grass_block");
  for (const [modern, legacy] of [
    ["advance_time", "doDaylightCycle"],
    ["spawn_mobs", "doMobSpawning"],
  ]) {
    const reply = await rcon.command(`gamerule minecraft:${modern} false`);
    if (/incorrect|unknown|invalid/i.test(reply))
      await rcon.command(`gamerule ${legacy} false`);
  }
  await expectRconSuccess(rcon, "time set noon");
  await expectRconSuccess(rcon, `scoreboard objectives add ${objective} dummy`);
  await expectRconSuccess(
    rcon,
    `scoreboard players set ${holder} ${objective} 0`,
  );
  await rcon.command(
    `execute if block 0 69 0 minecraft:grass_block run scoreboard players set ${holder} ${objective} 1`,
  );
  if ((await readScore(rcon, holder, objective)) !== 1)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  await rcon.command(
    `execute if block 0 70 0 minecraft:air run scoreboard players set ${holder} ${objective} 2`,
  );
  if ((await readScore(rcon, holder, objective)) !== 2)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
}

async function waitForRcon(
  server: ChildProcessWithoutNullStreams,
  port: number,
  password: string,
): Promise<LocalRcon> {
  const deadline = Date.now() + startupTimeoutMs;
  while (Date.now() < deadline) {
    if (server.exitCode !== null || server.signalCode !== null)
      throw new SmokeError("SERVER_START_FAILED");
    try {
      const rcon = new LocalRcon(port, password);
      await rcon.command("list");
      return rcon;
    } catch {
      await delay(500);
    }
  }
  throw new SmokeError("SERVER_READINESS_FAILED");
}

async function waitForBodyPosition(
  body: PlayerBody,
  x: number,
  y: number,
  z: number,
): Promise<PlayerBodyObservation> {
  const deadline = Date.now() + observationTimeoutMs;
  while (Date.now() < deadline) {
    const observation = await body.observe().catch(() => undefined);
    if (
      observation !== undefined &&
      distance(observation.self.position, { x, y, z }) <= 1
    ) {
      return observation;
    }
    await delay(200);
  }
  throw new SmokeError("BOT_CONNECT_FAILED");
}

async function waitForDroppedItem(
  body: PlayerBody,
  itemName: string,
): Promise<{ readonly id: number } | undefined> {
  const deadline = Date.now() + observationTimeoutMs;
  while (Date.now() < deadline) {
    const observation = await body.observe().catch(() => undefined);
    const entity = observation?.perception.entities.find(
      (candidate) => candidate.droppedItem?.name === itemName,
    );
    if (entity !== undefined) return { id: entity.id };
    await delay(200);
  }
  return undefined;
}

async function droppedItemExists(
  rcon: LocalRcon,
  holder: string,
  objective: string,
  itemName: string,
): Promise<boolean> {
  await rcon.command(`scoreboard players set ${holder} ${objective} 0`);
  await rcon.command(
    `execute if entity @e[type=item,nbt={Item:{id:"minecraft:${itemName}"}}] run scoreboard players set ${holder} ${objective} 1`,
  );
  return (await readScore(rcon, holder, objective)) === 1;
}

async function waitForDroppedItemOnServer(
  rcon: LocalRcon,
  holder: string,
  objective: string,
  itemName: string,
): Promise<void> {
  const deadline = Date.now() + observationTimeoutMs;
  while (Date.now() < deadline) {
    if (await droppedItemExists(rcon, holder, objective, itemName)) return;
    await delay(200);
  }
  throw new SmokeError("WORLD_FIXTURE_FAILED");
}

function inventoryCount(
  observation: PlayerBodyObservation | null,
  itemName: string,
): number {
  if (observation === null) return -1;
  return observation.self.inventory
    .filter((item) => item.name === itemName)
    .reduce((total, item) => total + item.count, 0);
}

function successful(result: PlayerOperationResult): boolean {
  return (
    result.status === "successful" &&
    result.before !== null &&
    result.after !== null &&
    result.sameLife === true &&
    !result.recoveryRequired
  );
}

function distance(
  left: { readonly x: number; readonly y: number; readonly z: number },
  right: { readonly x: number; readonly y: number; readonly z: number },
): number {
  return Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
}

async function unusedLoopbackPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new SmokeError("ISOLATED_SETUP_FAILED");
  await new Promise<void>((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
  return address.port;
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  code: SmokeCode,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SmokeError(code)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function cleanupSmoke(state: SmokeState): Promise<CleanupEvidence> {
  const cleanup = freshCleanup();
  if (state.finishRecording) {
    try {
      await delay(850);
      state.evidence.recordedFrames = await withTimeout(
        state.finishRecording(),
        5000,
        "CLEANUP_FAILED",
      );
    } catch {
      cleanup.recordingClosed = false;
    }
  }
  if (state.body !== undefined) {
    try {
      await withTimeout(state.body.stop(), 5_000, "CLEANUP_FAILED");
    } catch {
      cleanup.bodyStopped = false;
    }
  }
  if (state.client !== undefined) {
    const client = state.client;
    const wasConnected = client.isConnected;
    let unsubscribe = (): void => undefined;
    const disconnected = wasConnected
      ? new Promise<boolean>((resolveDisconnected) => {
          unsubscribe = client.onDisconnected(() => resolveDisconnected(true));
        })
      : Promise.resolve(true);
    try {
      await withTimeout(
        client.disconnect("isolated-smoke-cleanup"),
        5_000,
        "CLEANUP_FAILED",
      );
      cleanup.clientDisconnected = await withTimeout(
        disconnected,
        5_000,
        "CLEANUP_FAILED",
      );
    } catch {
      cleanup.clientDisconnected = false;
    } finally {
      unsubscribe();
    }
  }
  if (state.rcon !== undefined) {
    try {
      await state.rcon.close();
    } catch {
      cleanup.rconListenerClosed = false;
    }
  }

  const server = state.server;
  if (server !== undefined && !childExited(server)) {
    try {
      server.stdin.write("stop\n");
      await waitForChildExit(server, 10_000);
    } catch {
      // The bounded signal cleanup below handles an unavailable stdin.
    }
  }
  if (server !== undefined && !childExited(server))
    signalOwnedServer(state, "SIGTERM");
  if (server !== undefined) {
    await waitForChildExit(server, 5_000);
    if (!childExited(server)) signalOwnedServer(state, "SIGKILL");
    await waitForChildExit(server, 5_000);
    cleanup.serverProcessExited = childExited(server);
  }
  if (
    state.processGroupId !== undefined &&
    server !== undefined &&
    childExited(server)
  ) {
    const groupGone = await waitForProcessGroupGone(
      state.processGroupId,
      5_000,
    );
    if (!groupGone) {
      signalOwnedServer(state, "SIGTERM");
      await waitForProcessGroupGone(state.processGroupId, 3_000);
    }
    if (!(await processGroupGone(state.processGroupId)))
      signalOwnedServer(state, "SIGKILL");
    cleanup.ownedProcessGroupGone = await waitForProcessGroupGone(
      state.processGroupId,
      3_000,
    );
  }
  if (state.minecraftPort !== undefined)
    cleanup.minecraftListenerClosed = await waitForPortClosed(
      state.minecraftPort,
    );
  if (state.rconPort !== undefined)
    cleanup.rconListenerClosed = await waitForPortClosed(state.rconPort);

  if (state.log !== undefined) {
    await new Promise<void>((resolveClose) => {
      if (state.log?.closed) return resolveClose();
      state.log?.once("close", resolveClose);
      state.log?.end();
    });
    cleanup.privateLogClosed = state.log.closed;
  }
  const ownedServerStopped =
    state.server === undefined ||
    (cleanup.serverProcessExited && cleanup.ownedProcessGroupGone);
  if (state.directory !== undefined && ownedServerStopped) {
    await rm(state.directory, { recursive: true, force: true }).catch(
      () => undefined,
    );
    cleanup.temporaryWorldRemoved = !(await pathExists(state.directory));
  } else if (state.directory !== undefined) {
    cleanup.temporaryWorldRemoved = false;
  }
  return cleanup;
}

function signalOwnedServer(state: SmokeState, signal: NodeJS.Signals): void {
  const server = state.server;
  if (server === undefined) return;
  try {
    if (state.processGroupId !== undefined)
      process.kill(-state.processGroupId, signal);
    else if (!childExited(server)) server.kill(signal);
  } catch {
    // The process may have exited between the state check and the signal.
  }
}

function childExited(server: ChildProcessWithoutNullStreams): boolean {
  return server.exitCode !== null || server.signalCode !== null;
}

async function waitForChildExit(
  server: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<boolean> {
  if (childExited(server)) return true;
  return new Promise<boolean>((resolveExit) => {
    const timer = setTimeout(() => {
      server.removeListener("exit", onExit);
      resolveExit(childExited(server));
    }, timeoutMs);
    const onExit = (): void => {
      clearTimeout(timer);
      resolveExit(true);
    };
    server.once("exit", onExit);
  });
}

async function processGroupGone(processGroupId: number): Promise<boolean> {
  try {
    process.kill(-processGroupId, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function waitForProcessGroupGone(
  processGroupId: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await processGroupGone(processGroupId)) return true;
    await delay(100);
  }
  return processGroupGone(processGroupId);
}

async function waitForPortClosed(port: number): Promise<boolean> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const open = await new Promise<boolean>((resolveOpen) => {
      const socket = createConnection({ host: "127.0.0.1", port });
      const timer = setTimeout(() => {
        socket.destroy();
        resolveOpen(true);
      }, 400);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.destroy();
        resolveOpen(true);
      });
      socket.once("error", () => {
        clearTimeout(timer);
        resolveOpen(false);
      });
    });
    if (!open) return true;
    await delay(100);
  }
  return false;
}

async function pathExists(path: string): Promise<boolean> {
  return lstat(path)
    .then(() => true)
    .catch(() => false);
}

void main();
