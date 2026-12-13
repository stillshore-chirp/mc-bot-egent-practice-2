import "../../src/runtime/node-version.js";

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

import { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type {
  PlayerBody,
  PlayerBodyObservation,
  PlayerOperationResult,
} from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import { CompanionRuntime } from "../../src/player/runtime.js";

import { startRecording } from "./recording.js";
import { LocalRcon } from "./local-rcon.js";

const startupTimeoutMs = 150_000;
const operationTimeoutMs = 90_000;
const observationTimeoutMs = 20_000;
const logFileName = "server-private.log";

type SmokeCode =
  | "SERVER_INPUT_REQUIRED"
  | "SERVER_JAR_INVALID"
  | "EULA_NOT_ACCEPTED"
  | "ISOLATED_SETUP_FAILED"
  | "SERVER_START_FAILED"
  | "SERVER_READINESS_FAILED"
  | "WORLD_FIXTURE_FAILED"
  | "BOT_CONNECT_FAILED"
  | "MOVE_NOT_CONFIRMED"
  | "ITEM_NOT_VISIBLE"
  | "ITEM_COLLECTION_NOT_CONFIRMED"
  | "CRAFT_NOT_CONFIRMED"
  | "SERVER_READBACK_MISMATCH"
  | "CLEANUP_FAILED"
  | "UNEXPECTED_FAILURE";

class SmokeError extends Error {
  public constructor(public readonly code: SmokeCode) {
    super(code);
    this.name = "SmokeError";
  }
}

interface SmokeEvidence {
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
    blocks: number;
    pick: boolean;
  };
  restarted?: boolean;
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
  const state: SmokeState = { evidence: freshEvidence() };
  let failure: SmokeCode | undefined;
  try {
    await executeSmoke(state);
  } catch (error) {
    failure = error instanceof SmokeError ? error.code : "UNEXPECTED_FAILURE";
  }
  const cleanup = await cleanupSmoke(state);
  if (Object.values(cleanup).some((passed) => !passed))
    failure ??= "CLEANUP_FAILED";
  const status = failure === undefined ? "pass" : "incomplete";
  process.stdout.write(
    `${JSON.stringify({
      status,
      ...(failure === undefined ? {} : { code: failure }),
      scope: "isolated-local-minecraft-no-provider",
      actions:
        state.evidence.edgeExit !== undefined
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
}

async function executeSmoke(state: SmokeState): Promise<void> {
  const scenario = process.env.COMPANION_SMOKE_SCENARIO;
  if (
    scenario !== undefined &&
    (!["tank", "shore", "edge"].includes(scenario) ||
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
  const minecraftPort = await unusedLoopbackPort();
  state.minecraftPort = minecraftPort;
  let rconPort = await unusedLoopbackPort();
  while (rconPort === minecraftPort) rconPort = await unusedLoopbackPort();
  state.rconPort = rconPort;

  const rconPassword = randomBytes(24).toString("hex");
  const properties = [
    "server-ip=127.0.0.1",
    `server-port=${minecraftPort}`,
    "online-mode=false",
    "white-list=false",
    "spawn-protection=0",
    "enable-command-block=false",
    "allow-flight=false",
    scenario === undefined ? "difficulty=peaceful" : "difficulty=easy",
    "gamemode=survival",
    "max-players=4",
    "view-distance=5",
    "simulation-distance=5",
    "sync-chunk-writes=true",
    "level-name=companion-fixture",
    "level-seed=0",
    "level-type=minecraft:flat",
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
    ["-Xms512M", "-Xmx1G", "-jar", "server.jar", "--nogui"],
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

  await createFixtureWorld(rcon);
  await rcon.command("setworldspawn 0 70 0");
  const suffix = randomBytes(5).toString("hex");
  const botName = `Comp${suffix}`;
  const ownerUsername = `Owner${suffix}`;
  const client = new MineflayerClient({
    bot: {
      host: "127.0.0.1",
      port: minecraftPort,
      username: botName,
      auth: "offline",
      ...(scenario !== undefined ||
      process.env.COMPANION_SMOKE_FIELDWORK === "1" ||
      cache?.endsWith("mojang_1.21.11.jar")
        ? { version: "1.21.11" }
        : {}),
    },
    ownerUsername,
  });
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
  await rcon.command(`tp ${botName} 0.5 70 0.5`);
  await waitForBodyPosition(body, 0.5, 70, 0.5);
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
      () => state.evidence.water?.stopped === true,
    );
    await delay(800);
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
  if (process.env.COMPANION_SMOKE_FIELDWORK === "1") {
    await verifyFieldwork(
      body,
      rcon,
      botName,
      ownerUsername,
      state.evidence,
      join(state.directory, "work.db"),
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
  const runtime = new CompanionRuntime({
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
) {
  if ((await body.observe()).self.inventory.length !== 0)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const alternate = process.env.COMPANION_SMOKE_BIRCH === "1";
  const wood = alternate ? "birch" : "oak";
  const [x, z] = alternate ? [-4, -5] : [6, 0];
  await expectRconSuccess(rcon, `fill ${x} 70 ${z} ${x} 73 ${z} ${wood}_log`);
  await expectRconSuccess(
    rcon,
    `setblock ${x} 74 ${z} ${wood}_leaves[persistent=true]`,
  );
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
  try {
    await runtime.start();
    const end = Date.now() + 180000;
    let last = -1;
    while (Date.now() < end) {
      const work = store.work();
      if (!work) {
        if (evidence.providerCalls > 0) break;
        await delay(500);
        continue;
      }
      if (work.attempts !== last || work.status !== "active") {
        const result = store.snapshot().lastOutcome;
        evidence.work = {
          status: work.status,
          phase: work.phase,
          attempts: work.attempts,
          changes: work.changes,
          last: (result?.operation.kind ?? "") + "-" + (result?.status ?? ""),
          blocks: 0,
          pick: false,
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
      await delay(120);
    }
    const work = store.work();
    if (
      !work?.site ||
      work.owner ||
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
  } finally {
    await runtime.shutdown();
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

async function readServerPosition(
  rcon: LocalRcon,
  botName: string,
): Promise<{ readonly x: number; readonly y: number; readonly z: number }> {
  const reply = await rcon.command(`data get entity ${botName} Pos`);
  const match =
    /\[(-?\d+(?:\.\d+)?)(?:d)?,\s*(-?\d+(?:\.\d+)?)(?:d)?,\s*(-?\d+(?:\.\d+)?)(?:d)?\]/u.exec(
      reply,
    );
  if (match === null) throw new SmokeError("SERVER_READBACK_MISMATCH");
  const position = {
    x: Number(match[1]),
    y: Number(match[2]),
    z: Number(match[3]),
  };
  if (![position.x, position.y, position.z].every(Number.isFinite))
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  return position;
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

async function readInventoryCount(
  rcon: LocalRcon,
  botName: string,
  itemName: string,
  holder: string,
  objective: string,
): Promise<number> {
  await rcon.command(`scoreboard players set ${holder} ${objective} 0`);
  await rcon.command(
    `execute as ${botName} store result score ${holder} ${objective} run clear @s minecraft:${itemName} 0`,
  );
  const count = await readScore(rcon, holder, objective);
  if (count < 0 || !Number.isSafeInteger(count))
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  return count;
}

async function readScore(
  rcon: LocalRcon,
  holder: string,
  objective: string,
): Promise<number> {
  const reply = await rcon.command(
    `scoreboard players get ${holder} ${objective}`,
  );
  const escapedHolder = escapeRegExp(holder);
  const escapedObjective = escapeRegExp(objective);
  const match = new RegExp(
    `^(?:Score ${escapedHolder} is|${escapedHolder} has) (-?\\d+)(?: \\[${escapedObjective}\\])?$`,
    "iu",
  ).exec(reply.trim());
  if (match === null) throw new SmokeError("SERVER_READBACK_MISMATCH");
  return Number(match[1]);
}

async function expectRconSuccess(
  rcon: LocalRcon,
  command: string,
): Promise<void> {
  const reply = (await rcon.command(command)).trim();

  if (
    /^(?:Unknown command|Incorrect argument|Expected |No entity was found|Nothing changed)/iu.test(
      reply,
    )
  ) {
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  }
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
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
