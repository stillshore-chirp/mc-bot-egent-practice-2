import { z } from "zod";
import { pursuitHome, type PursuitEvidence } from "./pursuit-home.js";
import {
  bridgeMismatch,
  diamondMismatch,
  diamondStages,
  junctionProgress,
  runProbe,
} from "./probe-cases.js";
import { randomUUID } from "node:crypto";
import {
  digContact,
  escapeRoute,
  travelContact,
  visibleThreats,
} from "../../src/player/field-defense.js";
import { recordWork } from "../../src/control/provision-policy.js";
import { Provisioner } from "../../src/control/provision.js";
import { fieldExit } from "../../src/control/garden.js";
import { relayStep } from "../../src/control/relay.js";
import { Stores, type Trip } from "../../src/control/storage.js";
import type { Execute } from "../../src/control/room.js";
import { compareRoad } from "../../src/control/road-review.js";
import {
  initial,
  detect,
  observe,
  address,
  record,
} from "../../src/control/outcomes.js";
import {
  cell,
  reconcilePassageStep,
  recordPassageCut,
  recordPassageWalk,
  retrace,
  segment,
  torchLightsFloor,
} from "../../src/control/gallery.js";
import { storageStage } from "./storage-diagnostic.js";
import type { RepairWork } from "../../src/control/repair.js";
import { DecisionChecks } from "../../src/control/decision.js";
import { step as missionStep, timberStep } from "../../src/control/planning.js";
import {
  Prospect,
  nearbyWorkface,
  surfaceRoutes,
} from "../../src/control/prospect.js";
import { verifyExit, withFixedGround } from "./fixture-ground.js";
import { timberTrial, edgeTrial, treePostsTrial } from "./timber-trial.js";
import { setTimeout as delay } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import nbt from "prismarine-nbt";
import { key, type Point } from "../../src/minecraft/survey.js";
import { ControlRoom } from "../../src/control/room.js";
import { workshopAccess } from "../../src/control/workshop-access.js";
import { roomSchema } from "../../src/control/model.js";
import { ConnectionManager } from "../../src/minecraft/connection-manager.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { InferenceBlocked } from "../../src/player/inference-budget.js";
import { CompanionRuntime } from "../../src/player/runtime.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";

export interface OrdealResult {
  kilnRepair: boolean;
  lowerRepair: boolean;
  rockSurvey: boolean;
  rainyRepair: boolean;
  repairEscape: boolean;
  stumpPickup: boolean;
  dryTimber: boolean;
  escapeTurn: boolean;
  stored: number;
  fixed: number;
  structure: boolean;
  intact: boolean;
  found: number;
  acquired: number;
  crafted: boolean;
  departureBeforeRest: number;
  worn: number;
  emptyVisits: number;
  beforeRestVisits: number;
  torchLight: number;
  failures: number;
  rested: boolean;
  dusk: boolean;
  coveredThreats: number;
  steps: number;
  peakDistance: number;
  recent: string[];
  pending: number;
}

// Synthetic reconstruction of failure conditions, never a copy of a player's world.
// Keep normal generation, time, difficulty and spawning. Rebuild only the local site.
export async function prepareOrdeal(r: LocalRcon) {
  await r.command("forceload add -32 -32 56 32", 30000);
  await delay(3500);
  for (let x = -25; x <= 48; x += 12) {
    await r.command(`fill ${x} 70 -24 ${x + 11} 101 24 air`, 30000);
    await r.command(`fill ${x} 64 -24 ${x + 11} 67 24 stone`);
    await r.command(`fill ${x} 68 -24 ${x + 11} 68 24 dirt`);
    await r.command(`fill ${x} 69 -24 ${x + 11} 69 24 grass_block`);
  }
  for (const cmd of [
    "fill -25 70 12 -11 72 23 dirt",
    "fill -25 73 12 -11 73 23 grass_block",
    "fill 11 70 -9 15 70 7 grass_block",
    "fill 14 71 -7 16 71 -2 dirt",
    "fill 14 70 -8 18 70 1 grass_block",
    "fill 7 69 8 22 69 11 water",
    "fill -3 69 9 2 69 10 farmland[moisture=7]",
    "fill -3 70 9 2 70 10 wheat[age=3]",
    "fill -4 69 11 4 69 11 water",
    "fill -4 70 -5 -4 72 5 oak_planks",
    "setblock -2 70 -4 torch",
    "setblock 3 70 -4 torch",
    "setblock -3 70 4 torch",
    "setblock 3 70 2 torch",
    "fill -4 70 -5 2 72 -5 oak_planks",
    "fill -4 70 5 2 72 5 oak_planks",
    "fill -4 73 -5 2 73 5 oak_planks",
    "setblock -2 70 3 chest",
    "setblock 0 70 3 crafting_table",
    "setblock 2 70 3 furnace",
    "setblock 1 70 -4 torch",
    "fill 4 69 1 6 69 3 air",
    "setblock 5 68 2 air",
    "fill 2 70 4 9 70 4 cobblestone_wall",
    "setblock 5 70 4 air",
    "setblock 7 69 -3 air",
    "setblock 8 69 -3 air",
    "fill -10 66 -2 -7 69 2 stone_bricks",
    "fill -9 67 -1 -8 68 1 air",
    "fill 41 70 -9 49 74 9 stone",
    "fill 40 70 -6 40 72 6 iron_ore",
    "fill 31 70 2 33 71 8 stone",
    "fill 23 69 -12 25 69 -3 water",
    "fill 12 69 14 17 69 18 stone",
    "fill 12 70 14 17 70 18 stone",
    "fill 12 71 14 17 71 18 grass_block",
    "scoreboard objectives add fixture dummy",
  ])
    await r.command(cmd);
  for (const x of [0, 1, 2, -1]) {
    await r.command(`setblock ${x} 70 -2 red_bed[facing=north,part=foot]`);
    await r.command(`setblock ${x} 70 -3 red_bed[facing=north,part=head]`);
  }
  for (const [x, z] of [
    [8, -7],
    [18, 6],
    [26, 4],
    [34, -5],
  ]) {
    await r.command(
      `fill ${Number(x) - 2} 74 ${Number(z) - 2} ${Number(x) + 2} 76 ${Number(z) + 2} oak_leaves[persistent=true]`,
    );
    await r.command(`fill ${x} 70 ${z} ${x} 74 ${z} oak_log`);
  }
  for (const cmd of [
    "fill -32 169 -18 0 169 -18 stone",
    "fill -32 169 -18 -32 169 -4 stone",
    "fill -32 169 -4 -6 169 -4 stone",
    "fill -6 117 -5 60 172 -3 stone",
    "fill 47 118 -4 59 120 -4 air",
    "setblock 54 116 -4 iron_ore",
  ])
    await r.command(cmd);
  for (let d = 0; d <= 52; d++) {
    const x = d - 6,
      y = 170 - d;
    await r.command(`fill ${x} ${y} -4 ${x} ${y + 2} -4 air`);
    if ([4, 10, 20, 30, 40, 46, 52].includes(d))
      await r.command(`setblock ${x} ${y} -4 torch`);
  }
  await r.command("setblock 58 118 -4 torch");
  // Existing lighting must be present in the initial chunk transfer.
  await r.command("fill -1 82 -19 38 101 -17 stone");
  for (let x = 0; x <= 17; x++) {
    const y = 99 - Math.max(0, x - 1);
    await r.command(`fill ${x} ${y} -18 ${x} ${y + 2} -18 air`);
  }
  for (const cmd of [
    "fill 18 83 -18 37 85 -18 air",
    "setblock 34 81 -18 iron_ore",
    ...[5, 11, 17, 26, 36].map(
      (x) => `setblock ${x} ${x <= 17 ? 100 - x : 83} -18 torch`,
    ),
  ])
    await r.command(cmd);
  for (const z of [-0.5, 0.5])
    await expectRconSuccess(
      r,
      `summon pillager -8.5 67 ${z} {PersistenceRequired:1b}`,
    );
}

// Independent evidence from the disposable Paper fixture only. This fixture
// uses the default zlib region format. Do not infer brightness from block IDs.
async function savedLight(serverDirectory: string, p: Point) {
  const x = p.x >> 4;
  const z = p.z >> 4;
  const data = await readFile(
    join(
      serverDirectory,
      "companion-fixture",
      "dimensions",
      "minecraft",
      "overworld",
      "region",
      `r.${x >> 5}.${z >> 5}.mca`,
    ),
  );
  const start = data.readUIntBE(((x & 31) + (z & 31) * 32) * 4, 3) * 4096;
  if (!start || data[start + 4] !== 2)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  const raw = data.subarray(start + 5, start + 4 + data.readUInt32BE(start));
  const chunk = nbt.simplify(nbt.parseUncompressed(inflateSync(raw))) as {
    xPos: number;
    zPos: number;
    sections: { Y: number; BlockLight?: number[] }[];
  };
  if (chunk.xPos !== x || chunk.zPos !== z)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  const section = chunk.sections.find((t) => t.Y === p.y >> 4);
  const i = ((p.y & 15) << 8) | ((p.z & 15) << 4) | (p.x & 15);
  const b = section?.BlockLight?.[i >> 1];
  return b == null ? 0 : (b >> ((i & 1) * 4)) & 15;
}

function makeRoom(
  client: MineflayerClient,
  store: CompanionStore,
  world = client.survey,
) {
  return new ControlRoom(store, world, {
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
}

// Injected dirt and plain stone jobs below represent known foundations of
// completed designs. Only the aggregate yard trial discovers its paving.
// Separate ordinary-rain trial. An indoor start, offset exit, a protected
// inner bank, an empty kit and no inference. The only earth supply in the
// working strip is beyond the old search ring. Read back the repair in Paper.
async function rainyTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 18, y: 70, z: -18 },
    hole = { x: 25, y: 69, z: -18 };
  const protect = (
    id: number,
    x: number,
    z: number,
    x2: number,
    z2: number,
  ) => ({
    id,
    dimension: "overworld",
    kind: "protect",
    a: { x, y: 60, z },
    b: { x: x2, y: 82, z: z2 },
  });
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      locks: ["open_window"],
      zones: [
        protect(1, -25, -40, 14, 30),
        protect(2, 15, -13, 58, 30),
        protect(3, 15, -48, 58, -23),
        protect(4, 31, -21, 35, -15),
      ],
      repairs: [
        {
          position: hole,
          item: "dirt",
          evidence: "design",
          dimension: "overworld",
          at: Date.now(),
        },
      ],
    }),
  );
  const room = makeRoom(client, store);
  const runtime = new CompanionRuntime({
    body,
    ownerUsername: owner,
    store,
    room,
    agent: {
      async decide() {
        throw new InferenceBlocked("hour");
      },
    },
    say: async () => undefined,
  });
  try {
    for (const command of [
      "time set 2500",
      "minecraft:weather rain 12000",
      "fill 16 69 -20 20 69 -16 stone_bricks",
      "fill 16 70 -20 20 72 -16 birch_planks hollow",
      "fill 17 70 -19 19 71 -17 air",
      "setblock 20 69 -17 iron_block",
      "setblock 20 70 -17 air",
      "setblock 20 71 -17 air",
      "setblock 25 69 -18 air",
      "fill 32 70 -19 34 70 -17 grass_block",
      "fill 48 70 -20 51 70 -16 dirt",
      "tp " + bot + " 18.5 70 -18.5",
    ])
      await r.command(command);
    const w = client.survey;
    const rainLevel = () =>
      Number(Reflect.get(client.requireBot(), "rainState"));
    // Paper ramps weather and sends chunk and inventory updates separately.
    // Do not start the clock until the complete fixture is visible.
    // Run in the actual player's dimension, not the command sender's.
    // A missing entity, predicate error or unreadable score fails closed.
    // The smoke launcher only enables the protocol bridge for Paper 26.3.
    // Its loot conditions use "type"; native 1.21.11 uses "condition".
    const key = process.env.COMPANION_SMOKE_VIAVERSION_JAR
      ? "type"
      : "condition";
    const verifyWeather = async () => {
      const matches = async (test: string) => {
        await r.command("scoreboard players set #weather fixture 0");
        const reply = await r.command(
          "execute as " +
            bot +
            ` at @s if predicate {${key}:"minecraft:weather_check",` +
            test +
            "} run scoreboard players set #weather fixture 1",
        );
        if (
          /error|invalid|unknown|expected|incorrect|parse|incomplete|malformed|position/iu.test(
            reply,
          )
        ) {
          checkpoint("weather-command-invalid");
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        return readScore(r, "#weather", "fixture");
      };
      const rain = await matches("raining:true");
      const calm = await matches("thundering:false");
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        checkpoint("weather-rain-" + String(rain) + "-calm-" + String(calm));
      return rain === 1 && calm === 1 ? 1 : 0;
    };
    const ready = () => {
      const c = w.context();
      return {
        rain: c.rain && rainLevel() >= 0.9,
        calm: !w.thunderstorm(),
        empty: !c.stock.dirt,
        arrived:
          Math.hypot(
            c.position.x - 18.5,
            c.position.y - 70,
            c.position.z + 18.5,
          ) < 0.7,
        protectedBank: w.block({ x: 32, y: 70, z: -18 }) === "grass_block",
        interior: [70, 71].every(
          (y) => w.block({ x: 18, y, z: -19 }) === "air",
        ),
        hole: w.block(hole) === "air",
        bank: w.block({ x: 48, y: 70, z: -18 }) === "dirt",
      };
    };
    let last = "";
    for (let t = 0; t < 80; t++) {
      await delay(200);
      const missing = Object.entries(ready())
        .filter(([, ok]) => !ok)
        .map(([k]) => k)
        .join(",");
      if (missing !== last && process.env.COMPANION_SMOKE_PROGRESS === "1")
        console.log("rainy prerequisites", t, missing || "ready");
      if (!missing) break;
      last = missing;
    }
    // Server placement and client receipt are distinct prerequisites.
    // Preserve the exact location, material and rain requirements.
    await r.command("scoreboard players set #source fixture 0");
    await r.command(
      "execute if block 48 70 -18 dirt run scoreboard players set #source fixture 1",
    );
    await r.command(
      "execute if block 48 70 -18 grass_block run scoreboard players set #source fixture 2",
    );
    const source = await readScore(r, "#source", "fixture");
    const received = w.block({ x: 48, y: 70, z: -18 });
    const missing = Object.entries(ready())
      .filter(([, ok]) => !ok)
      .map(([k]) => k);
    if (
      source !== 1 ||
      missing.length ||
      process.env.COMPANION_SMOKE_PROGRESS === "1"
    )
      console.log(
        "rainy bank",
        ["other", "dirt", "grass"][source] ?? "unknown",
        received === "dirt"
          ? "dirt"
          : received === "grass_block"
            ? "grass"
            : received === null
              ? "unloaded"
              : "other",
        missing.join(",") || "ready",
      );
    if ((await verifyWeather()) !== 1) {
      checkpoint("rain-prerequisite-mismatch");
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    if (source !== 1 || missing.length)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const start = new Date().toISOString();
    await runtime.start();
    for (let i = 0; i < 85; i++) {
      await delay(1000);
      const steps = store.readOutcomeHistory({
        from: start,
        to: new Date().toISOString(),
        limit: 120,
      }).records;
      if (process.env.COMPANION_SMOKE_PROGRESS === "1" && i % 5 === 0)
        console.log(
          "rainy",
          i,
          w.context().rain,
          rainLevel(),
          w.context().stock.dirt ?? 0,
          Math.floor(w.context().position.x),
          Math.floor(w.context().position.z),
          steps
            .slice(-3)
            .map((x) => x.operation.kind + "/" + x.status)
            .join(","),
        );
      if (w.block(hole) !== "dirt") continue;
      const dug = steps.some(
        (e) =>
          e.operation.kind === "dig" &&
          e.operation.position.x >= 48 &&
          e.status === "successful",
      );
      const placed = steps.some(
        (e) =>
          e.operation.kind === "place" &&
          e.operation.item === "dirt" &&
          e.status === "successful",
      );
      if (!placed) continue;
      await r.command("scoreboard players set #rain fixture 0");
      await r.command(
        "execute if block 25 69 -18 dirt if block 32 70 -18 grass_block if block 20 69 -17 iron_block run scoreboard players set #rain fixture 1",
      );
      const score = await readScore(r, "#rain", "fixture");
      const wet = await verifyWeather();
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        console.log(
          "rainy result",
          dug,
          w.context().rain,
          score,
          wet,
          rainLevel(),
        );
      if (
        !dug ||
        !w.context().rain ||
        !(await body.observe()).time.raining ||
        score !== 1 ||
        wet !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      return true;
    }
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  } finally {
    await runtime.shutdown();
    store.close();
    for (const command of [
      "weather clear",
      "clear " + bot,
      "tp " + bot + " 0.5 70 0.5",
      "fill 16 70 -20 20 72 -16 air",
      "fill 16 69 -20 20 69 -16 grass_block",
      "setblock 25 69 -18 grass_block",
      "fill 32 70 -19 34 70 -17 air",
      "fill 48 70 -20 51 70 -16 air",
      "kill @e[type=item,x=15,y=68,z=-22,dx=38,dy=6,dz=10]",
    ])
      await r.command(command);
    await delay(900);
  }
}

type Create = (
  body: PlayerBody,
  owner: string,
  store: CompanionStore,
  room: ControlRoom,
) => CompanionRuntime;
// Independent precondition trial. Return the site and inventory to their
// original state before starting the continuous dusk-to-armour scenario.
async function labelTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    for (const { mode, x, sample, label } of [
      { mode: "sign", x: 3, sample: "wheat", label: "農作物" },
      { mode: "frame", x: 13, sample: "andesite", label: null },
      { mode: "resume", x: 8, sample: "cobblestone", label: null },
      { mode: "fuel", x: 18, sample: "charcoal", label: "燃料" },
      { mode: "ore", x: 23, sample: "raw_iron", label: "鉱物" },
    ] as const) {
      const room = makeRoom(client, store);
      const p = { x, y: 78, z: -27 };
      const item = label ? "oak_sign" : "item_frame";
      checkpoint("labels-" + mode + "-setup");
      for (const command of [
        "clear " + bot,
        "fill 1 77 -31 26 77 -24 stone",
        "setblock " + String(x) + " 78 -27 chest[facing=north,type=left]",
        "setblock " + String(x + 1) + " 78 -27 chest[facing=north,type=right]",
        "setblock " + String(x) + " 78 -27 chest[facing=north,type=left]",
        "item replace block " +
          String(x) +
          " 78 -27 container.0 with " +
          sample +
          " 40",
        "item replace block " +
          String(x + 1) +
          " 78 -27 container.1 with oak_log 4",
        "item replace block " +
          String(x) +
          " 78 -27 container.2 with " +
          item +
          " 2",
        "tp " + bot + " " + String(x + 0.5) + " 78 -29.5 0 0",
      ])
        await r.command(command);
      if (mode === "fuel" || mode === "ore") {
        await r.command(
          "item replace block " +
            String(x + 1) +
            " 78 -27 container.3 with iron_axe",
        );
        await r.command(
          "item replace block " +
            String(x + 1) +
            " 78 -27 container.4 with " +
            (mode === "fuel" ? "stick" : "charcoal") +
            " 30",
        );
      }
      if (mode === "resume") {
        await r.command("give " + bot + " cobblestone 98");
        await r.command("setblock 8 79 -27 chest[facing=north]");
        await r.command("setblock 8 79 -28 birch_wall_sign[facing=north]");
      }
      await delay(550);
      const world = client.survey;
      if (!world.chestMate(p)) throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("labels-" + mode + "-inspect");
      const opened = await body.execute({
        kind: "open_window",
        target: { kind: "block", position: p },
      });
      if (opened.status !== "successful")
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      room.noteInspection(p, await body.observe());
      await body.execute({ kind: "window_close" });
      const dispatch: Execute = async (op) => {
        checkpoint("labels-" + mode + "-" + op.kind);
        const result = await body.execute(op);
        if (result.status !== "successful")
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        return body.observe();
      };
      for (const expected of mode === "frame"
        ? ["open_window", "open_window", "place"]
        : ["open_window", "place"]) {
        if (mode === "resume" && expected === "place") {
          await r.command("tp " + bot + " 10.5 78 -30.5 0 0");
          await delay(550);
        }
        room.sample();
        checkpoint("labels-" + mode + "-plan-" + expected);
        if (!world.chestDisplay(p))
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const step = room.provision(await body.observe(), () => false);
        if (!step || step.op?.kind !== expected)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        if (mode === "resume" && expected === "place") {
          // Simulate interruption after the frame appears but before insertion.
          checkpoint("labels-resume-interrupt");
          if (
            !("chestSample" in step.op) ||
            step.op.item !== "item_frame" ||
            step.op.chestSample !== "cobblestone"
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          // Interrupt at the switch to the sample. Looking up a placement
          // site again here can race the update of the frame's metadata.
          const gate = { equippedFrame: false, interrupted: false };
          const result = await body.execute(step.op, undefined, false, {
            confirmPlacement: () => {
              const held = world.live().equipment[0];
              if (held === "item_frame") gate.equippedFrame = true;
              if (gate.equippedFrame && held === "cobblestone")
                gate.interrupted = true;
              return !gate.interrupted;
            },
          });
          for (let i = 0; i < 30; i++) {
            if (
              world.chestDisplay(p)?.emptyFrame &&
              !world.context().stock.item_frame &&
              world.context().stock.cobblestone === 98
            )
              break;
            await delay(50);
          }
          const blank = world.chestDisplay(p)?.emptyFrame;
          if (
            !gate.interrupted ||
            result.status === "successful" ||
            !blank ||
            world.context().stock.item_frame ||
            world.context().stock.cobblestone !== 98
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          room.sample();
          checkpoint("labels-resume-insert");
          const resume = room.provision(await body.observe(), () => false);
          if (
            !resume?.op ||
            !("chestSample" in resume.op) ||
            resume.op.emptyFrameId !== blank.id
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          await room.supply(resume, dispatch, () => true);
        } else await room.supply(step, dispatch, () => true);
        await delay(350);
      }
      checkpoint("labels-" + mode + "-readback");
      if (mode === "fuel" || mode === "ore") {
        const recheck = await body.execute({
          kind: "open_window",
          target: { kind: "block", position: p },
        });
        if (recheck.status !== "successful")
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        room.noteInspection(p, await body.observe());
        await body.execute({ kind: "window_close" });
        room.sample();
        const next = room.provision(await body.observe(), () => false);
        if (next?.op && "chestSample" in next.op)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await r.command(
          "execute store result score #other fixture run data get block " +
            String(x + 1) +
            " 78 -27 Items[{Slot:4b}].count",
        );
        if ((await readScore(r, "#other", "fixture")) !== 30)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      await r.command("scoreboard players set #display fixture 0");
      const condition =
        mode === "frame"
          ? "entity @e[type=item_frame,x=13,y=78,z=-28,distance=..2,nbt={Item:{id:'minecraft:andesite'}}]"
          : mode === "resume"
            ? "entity @e[type=item_frame,x=8,y=78,z=-28,distance=..2,nbt={Item:{id:'minecraft:cobblestone'}}]"
            : "block " +
              String(x) +
              " 78 -28 oak_wall_sign[facing=north] if data block " +
              String(x) +
              " 78 -28 {front_text:{messages:['','" +
              label +
              "','','']}}";
      await r.command(
        "execute if " +
          condition +
          " run scoreboard players set #display fixture 1",
      );
      await r.command(
        "execute store result score #markers fixture run data get block " +
          String(x) +
          " 78 -27 Items[{Slot:2b}].count",
      );
      await r.command(
        "execute store result score #sample fixture run data get block " +
          String(x) +
          " 78 -27 Items[{Slot:0b}].count",
      );
      if (
        (await readScore(r, "#markers", "fixture")) !== 1 ||
        (await readScore(r, "#sample", "fixture")) !==
          (mode === "frame" ? 39 : 40) ||
        (await readScore(r, "#display", "fixture")) !== 1 ||
        world.context().stock[item] ||
        (world.context().stock[sample] ?? 0) !== (mode === "resume" ? 97 : 0) ||
        world.chestDisplay(p) ||
        world.chestDisplay({ ...p, x: x + 1 })
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
  }
}

async function storageTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  await litApproachTrial(client, body, r, bot);
  await stockFloorTrial(client, body, r, bot);
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const old = { x: 22, y: 70, z: -13 };
  const home = { x: 23, y: 70, z: -16 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      zones: [
        { id: 1, dimension: "overworld", kind: "supply", a: old, b: old },
      ],
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    await r.command("time set 1000");
    await r.command("fill 20 70 -21 20 72 -11 stone_bricks");
    await r.command("setblock 24 70 -13 crafting_table");
    await r.command("setblock 22 70 -13 chest[facing=north,type=left]");
    await r.command("setblock 23 70 -13 chest[facing=north,type=right]");
    await r.command("setblock 22 70 -13 chest[facing=north,type=left]");
    await delay(450);
    const right = { ...old, x: 23 };
    if (
      client.survey.chestMate(old)?.x !== right.x ||
      client.survey.chestMate(right)?.x !== old.x
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("storage-double-chest");
    await r.command("setblock 23 70 -13 air");
    await r.command("setblock 22 70 -13 chest");
    for (let i = 0; i < 27; i++)
      await r.command(
        "item replace block 22 70 -13 container." +
          String(i) +
          " with stone 64",
      );
    const stacks = async () => {
      await r.command(
        "execute store result score #old fixture run data get block 22 70 -13 Items",
      );
      return readScore(r, "#old", "fixture");
    };
    if ((await stacks()) !== 27) throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("tp " + bot + " 23.5 70 -15.5");
    await r.command("give " + bot + " oak_planks 8");
    await r.command("give " + bot + " cobblestone 48");
    await r.command("give " + bot + " wooden_shovel 33");
    await r.command(
      'summon item 35.5 70 -15.5 {Tags:["storage_pickup"],Item:{id:"minecraft:torch",count:1},Motion:[0.0d,0.0d,0.0d]}',
    );
    await delay(700);
    const distraction = (
      await body.observe()
    ).perception.nearbyDroppedItems?.entities.find(
      (e) =>
        e.droppedItem?.name === "torch" &&
        e.distance > 10 &&
        e.distance < 14 &&
        Math.abs(e.position.x - 35.5) < 1,
    );
    if (!distraction) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("stored-distant-torch");
    const c = client.survey.context();
    if (
      c.stock.chest ||
      c.stock.cobblestone !== 48 ||
      c.stock.oak_planks !== 8 ||
      c.position.x < 23
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const start = new Date().toISOString();
    await runtime.start();
    let previousStage = "";
    for (let i = 0; i < 75; i++) {
      await delay(1000);
      const stock = client.survey.context().stock;
      const boxes = roomSchema.parse(store.readRoom()).extraChests ?? [];
      const history = store.readOutcomeHistory({
        from: start,
        to: new Date().toISOString(),
        limit: 200,
      }).records;
      const stage = storageStage(
        boxes.length,
        stock.chest ?? 0,
        history.some(
          (h) =>
            h.status === "successful" &&
            h.operation.kind === "craft" &&
            h.operation.item === "chest",
        ),
        history.some(
          (h) =>
            h.status === "successful" &&
            h.operation.kind === "place" &&
            h.operation.item === "chest",
        ),
        history.some(
          (h) =>
            h.status === "successful" &&
            h.operation.kind === "window_transfer" &&
            h.operation.item === "cobblestone",
        ),
        room.decisions[0],
      );
      if (stage !== previousStage) {
        checkpoint("stored-" + stage);
        previousStage = stage;
      }
      if (process.env.COMPANION_SMOKE_PROGRESS === "1" && i % 5 === 0)
        process.stdout.write(
          "storage " +
            JSON.stringify([
              i,
              boxes.length,
              stock.cobblestone,
              stock.chest,
              stock.oak_planks,
              history
                .slice(-4)
                .map(({ operation: op, status }) => [
                  op.kind,
                  status,
                  op.kind === "craft"
                    ? op.item === "chest"
                      ? "chest"
                      : "other-craft"
                    : op.kind === "collect_item"
                      ? op.entityId === distraction.id
                        ? "distant-torch"
                        : "other-drop"
                      : null,
                ]),
            ]) +
            "\n",
        );
      if (!boxes[0] || stock.cobblestone !== 32) continue;
      const { x, y, z } = boxes[0].position;
      const pos = [x, y, z].join(" ");
      await r.command("scoreboard players set #stored fixture 0");
      await r.command(
        "execute if block " +
          pos +
          " chest if data block " +
          pos +
          ' Items[{id:"minecraft:cobblestone",count:16}] run scoreboard players set #stored fixture 16',
      );
      await r.command(
        "execute store result score #held fixture run clear " +
          bot +
          " cobblestone 0",
      );
      const amount = await readScore(r, "#stored", "fixture");
      if (
        history.some(
          ({ operation: op }) =>
            op.kind === "collect_item" && op.entityId === distraction.id,
        ) ||
        boxes.length !== 1 ||
        amount !== 16 ||
        (await stacks()) !== 27 ||
        (await readScore(r, "#held", "fixture")) !== 32 ||
        !history.some(
          (a) =>
            a.operation.kind === "craft" &&
            a.operation.item === "chest" &&
            a.status === "successful",
        ) ||
        history.filter(
          (a) =>
            a.operation.kind === "place" &&
            a.operation.item === "chest" &&
            a.status === "successful",
        ).length !== 1 ||
        !history.some(
          (a) =>
            a.operation.kind === "window_transfer" &&
            a.operation.item === "cobblestone" &&
            a.status === "successful",
        )
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const saved = roomSchema.parse(store.readRoom());
      const remembered = new Stores();
      remembered.refresh(saved, client.survey, client.survey.context());
      if (
        remembered.cacheAt(boxes[0].position, "overworld")?.cobblestone !==
          amount ||
        remembered.cacheAt(old, "overworld")?.stone !== 27 * 64 ||
        remembered.inspect(client.survey.context())
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("storage-recalled-after-transfer");
      return amount;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[type=item,tag=storage_pickup]");
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 20 70 -21 26 72 -11 air");
    await r.command("kill @e[type=item,x=19,y=68,z=-22,dx=9,dy=5,dz=13]");
    await delay(800);
  }
}

// The owner is absent. Reaching the waypoint confirms the movement only.
// Let the runtime execute a fresh decision, never replay a saved plan.
async function goalHandoffTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const goal = {
    source: "owner" as const,
    title: "Approach the owner",
    successCondition: "Observe the owner within two blocks",
  };
  const target = { x: 10.5, y: 208, z: -16.5 };
  const plot = { x: 12, y: 208, z: -17 };
  const saved = () => {
    const value = store.snapshot().goal;
    return (
      value?.source === goal.source &&
      value.title === goal.title &&
      value.successCondition === goal.successCondition
    );
  };
  let issued = false;
  let runtime = new CompanionRuntime({
    ownerUsername: owner,
    body,
    store,
    agent: {
      async decide() {
        const first = !issued;
        issued = true;
        return {
          speech: null,
          goal,
          plan: first
            ? {
                purpose: "Walk toward the last known meeting point",
                steps: [
                  {
                    operation: {
                      kind: "move_to" as const,
                      position: target,
                      range: 0.45,
                    },
                    expectedOutcome: "Reach the meeting point",
                  },
                ],
              }
            : null,
          memoryUpdates: [],
          relationshipSummary: null,
          waitMs: 60000,
          knowledgeQuery: null,
        };
      },
    },
    say: async () => undefined,
  });
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -3 207 -20 15 207 -14 stone",
      "fill -3 208 -20 15 211 -14 air",
      "setblock 12 208 -17 dirt",
      "clear " + bot,
      "give " + bot + " bread 4",
      "tp " + bot + " 0.5 208 -16.5 -90 0",
    ])
      await r.command(cmd);
    await delay(800);
    const start = await readServerPosition(r, bot);
    if (
      Math.abs(start.x - 0.5) > 0.5 ||
      start.y !== 208 ||
      client.survey.block(plot) !== "dirt"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("goal-approach");
    await runtime.start();
    let witnessed = false;
    for (let i = 0; i < 500; i++) {
      await delay(50);
      const state = store.snapshot();
      if (state.activeOperation?.operation.kind === "move_to") {
        const status = runtime.recordingStatus();
        witnessed ||= status.executingHead && status.goal?.title === goal.title;
      }
      if (state.lastOutcome?.operation.kind === "move_to") break;
    }
    const arrived = await readServerPosition(r, bot);
    const move = store.snapshot();
    checkpoint(
      [
        "goal-move",
        Number(witnessed),
        move.lastOutcome?.status,
        Number(saved()),
        Number(runtime.status().goal?.title === goal.title),
      ].join("-"),
    );
    if (
      !witnessed ||
      move.lastOutcome?.operation.kind !== "move_to" ||
      move.lastOutcome.status !== "successful" ||
      move.plan ||
      runtime.status().goal?.title === goal.title ||
      runtime.recordingStatus().savedGoal?.title !== goal.title ||
      !saved() ||
      Math.hypot(
        arrived.x - target.x,
        arrived.y - target.y,
        arrived.z - target.z,
      ) > 0.6
    )
      return false;
    checkpoint("goal-waypoint");
    if (!(await runtime.stop(owner)) || !store.snapshot().stopped || !saved())
      return false;
    await runtime.shutdown();
    await client.disconnect("goal handoff");
    await delay(700);
    await client.connect(AbortSignal.timeout(30000));
    await delay(700);
    const room = makeRoom(client, store);
    runtime = create(body, owner, store, room);
    await runtime.start();
    const stopped = runtime.status();
    if (
      !stopped.stopped ||
      stopped.currentOperation ||
      stopped.goal ||
      !saved() ||
      client.survey.block(plot) !== "dirt"
    )
      return false;
    checkpoint("goal-stopped");
    const title = "Clear a soil sample";
    await room.command(
      {
        request: randomUUID(),
        dimension: client.survey.context().dimension,
        command: {
          op: "add",
          urgent: false,
          plan: {
            title,
            goal: "",
            priority: 50,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "clear", a: plot, b: plot },
          },
        },
      },
      {
        interrupted: () => undefined,
        stopped: () => store.snapshot().stopped,
        stop: async () => false,
        resume: async () => false,
      },
    );
    // resume() waits for the turn. Inspect the active dig before it settles.
    const resumed = runtime.resume(owner).catch(() => false);
    let local = false;
    let mixed = false;
    for (let i = 0; i < 400; i++) {
      await delay(25);
      const state = store.snapshot();
      const active = state.activeOperation;
      if (active?.operation.kind === "dig") {
        const status = runtime.recordingStatus();
        mixed ||= !saved() || status.goal?.title === goal.title;
        local ||=
          status.currentOperation?.kind === "dig" &&
          status.mission?.title === title &&
          status.executingHead &&
          key(active.operation.position) === key(plot);
      }
      if (state.lastOutcome?.operation.kind === "dig") break;
    }
    const ok = await resumed;
    const result = store.snapshot().lastOutcome;
    if (
      !ok ||
      !local ||
      mixed ||
      !saved() ||
      result?.operation.kind !== "dig" ||
      key(result.operation.position) !== key(plot) ||
      result.status !== "successful"
    )
      return false;
    checkpoint("goal-local-dig");
    await r.command(
      "execute store success score #handoff fixture run execute if block 12 208 -17 air",
    );
    return (await readScore(r, "#handoff", "fixture")) === 1;
  } finally {
    await runtime.shutdown();
    store.close();
    if (client.isConnected) {
      await r.command("clear " + bot);
      await r.command("tp " + bot + " 0.5 70 0.5");
    }
    await r.command("fill -3 207 -20 15 211 -14 air");
  }
}

// Disposable probe only. Keep gameplay inactive until the restart has
// delivered its first death, terrain and inventory, as on process startup.
async function reconnectLossTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const losses = () => roomSchema.parse(store.readRoom()).losses;
  let joined = 0,
    deaths = 0,
    respawns = 0,
    beforeReady = false;
  let kill: Promise<boolean> | undefined;
  const off = body.onEvent((event) => {
    if (event.type === "reconnected" && ++joined === 2)
      kill = r.command("kill " + bot).then(
        () => true,
        () => false,
      );
    if (event.type === "bot_death") {
      deaths++;
      beforeReady = !client.isConnected;
    }
    if (event.type === "bot_respawn") respawns++;
  });
  const observed = () => ({ joined, deaths, respawns, beforeReady });
  const login = async () => {
    await client.disconnect("reconnect trial");
    await delay(700);
    await client.connect(AbortSignal.timeout(30000));
  };
  try {
    for (const cmd of [
      "time set 3000",
      "fill -5 69 -9 30 69 10 grass_block",
      "fill -5 70 -9 30 80 10 air",
      "fill 24 74 4 28 75 8 birch_leaves[persistent=true]",
      "fill 26 70 6 26 74 6 birch_log",
      "scoreboard objectives add lives deathCount",
      "scoreboard players set " + bot + " lives 0",
      "spawnpoint " + bot + " 0 70 0",
      "tp " + bot + " 18.5 70 0.5",
      "give " + bot + " raw_iron 12",
      "item replace entity " + bot + " armor.head with iron_helmet",
    ])
      await r.command(cmd);
    await delay(600);
    await login();
    if (
      joined !== 1 ||
      losses().length ||
      client.survey.context().stock.raw_iron !== 12
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("login-alive");
    await login();
    if (!(await kill)) throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 100 && (!respawns || !client.isConnected); i++)
      await delay(100);
    const loss = losses()[0];
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log(
        "loss checks",
        joined,
        deaths,
        respawns,
        beforeReady,
        losses().length,
        loss?.site.x,
        loss?.site.y,
        loss?.carried?.includes("raw_iron"),
        loss?.carried?.includes("iron_helmet"),
      );
    if (
      observed().joined !== 2 ||
      !observed().beforeReady ||
      !loss ||
      losses().length !== 1 ||
      observed().deaths !== 1 ||
      respawns !== 1 ||
      key(loss.site) !== "18,70,0" ||
      !loss.carried?.includes("raw_iron") ||
      !loss.carried.includes("iron_helmet") ||
      client.survey.context().stock.raw_iron ||
      Math.abs(client.survey.context().position.x) > 3
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("login-loss");
    await delay(Math.max(0, loss.at + 8100 - Date.now()));
    const live = await body.observe();
    if (room.contestedPickup(live, loss.site))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const next = room.provision(live, () => false, "preview");
    if (!next || !("loss" in next))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("login-rescue");
    await runtime.start();
    for (let i = 0; i < 450 && observed().deaths === 1; i++) {
      await delay(100);
      const stock = client.survey.context().stock;
      if (
        stock.raw_iron === 12 &&
        (stock.birch_log || stock.birch_planks || stock.stick)
      )
        break;
    }
    const raw = await readInventoryCount(r, bot, "raw_iron", "#raw", "fixture");
    let timber = 0;
    for (const name of ["birch_log", "birch_planks", "stick"])
      timber += await readInventoryCount(r, bot, name, "#timber", "fixture");
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log("loss result", raw, timber, deaths);
    if (
      raw !== 12 ||
      !timber ||
      observed().deaths !== 1 ||
      (await readScore(r, bot, "lives")) !== 1
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("login-resumed");
  } finally {
    off();
    await runtime.shutdown();
    store.close();
  }
}

// A chest with a solid lid receives activation but never opens a window.
async function recoveryTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const manager = new ConnectionManager(
    client,
    {
      maxAttempts: 3,
      initialDelayMs: 500,
      maxDelayMs: 1000,
      multiplier: 2,
    },
    30_000,
  );
  let requests = 0,
    disconnects = 0,
    reconnects = 0;
  const recoveredOnce = () =>
    requests === 1 && disconnects === 1 && reconnects === 1;
  const off = body.onEvent((event) => {
    if (event.type === "operation_recovery_required") requests++;
    if (event.type === "disconnected") disconnects++;
    if (event.type === "reconnected") reconnects++;
  });
  try {
    await manager.connect();
    client.canRecoverOperation = () => manager.state === "connected";
    await r.command("tp " + bot + " 23.5 70 -15.5");
    await r.command("setblock 23 70 -13 stone");
    await r.command("setblock 23 71 -13 chest");
    await r.command("setblock 23 72 -13 stone");
    await r.command(
      "item replace entity " + bot + " hotbar.4 with stone_pickaxe",
    );
    await delay(800);
    const position = { x: 23, y: 71, z: -13 };
    await body.execute({
      kind: "look",
      target: { x: 23.5, y: 71.5, z: -12.5 },
    });
    const before = await body.observe();
    if (
      client.survey.block(position) !== "chest" ||
      client.survey.block({ ...position, y: 72 }) !== "stone" ||
      before.window ||
      !before.perception.blocks.some(
        ({ position: p }) =>
          p.x === position.x && p.y === position.y && p.z === position.z,
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("storage-blocked-window");
    const blocked = await body.execute({
      kind: "open_window",
      target: { kind: "block", position },
    });
    if (
      !blocked.recoveryRequired ||
      requests !== 1 ||
      blocked.status === "successful"
    ) {
      checkpoint(
        "storage-window-" +
          blocked.status +
          "-" +
          (blocked.detail?.includes("occluded")
            ? "occluded"
            : blocked.detail?.includes("reach")
              ? "reach"
              : "unexpected"),
      );
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    checkpoint("storage-recovery-request");
    for (
      let i = 0;
      i < 300 && (!reconnects || manager.state !== "connected");
      i++
    )
      await delay(100);
    if (
      disconnects !== 1 ||
      reconnects !== 1 ||
      manager.state !== "connected" ||
      (await body.observe()).window
    )
      throw new SmokeError("BOT_CONNECT_FAILED");
    checkpoint("storage-reconnected");
    const equip = await body.execute({
      kind: "equip",
      item: "stone_pickaxe",
      destination: "hand",
    });
    const move = await body.execute({
      kind: "move_to",
      position: { x: 26.5, y: 70, z: -15.5 },
      range: 0.6,
    });
    const after = await body.observe();
    if (
      equip.status !== "successful" ||
      move.status !== "successful" ||
      after.self.equipment.hand?.name !== "stone_pickaxe" ||
      Math.floor(client.survey.context().position.x) !== 26 ||
      !recoveredOnce()
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #recovered fixture 0");
    await r.command(
      "execute positioned 26.5 70 -15.5 if entity @a[name=" +
        bot +
        ',distance=..1,nbt={SelectedItem:{id:"minecraft:stone_pickaxe"}}] run scoreboard players set #recovered fixture 1',
    );
    if ((await readScore(r, "#recovered", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("storage-recovery-arrival");
  } finally {
    off();
    delete client.canRecoverOperation;
    await manager.shutdown("storage recovery trial complete");
  }
}

// Use the observed start of a real one-block move as the previous
// footing. Compare the two route choices on the same loaded terrain.
async function blastAlleyTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const enemy = "@e[type=creeper,tag=alley_pursuit,limit=1]";
  const position = { x: 0, y: 207, z: 30 };
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "give " + bot + " dirt 1",
      "fill -8 206 -2 4 207 34 dirt",
      "fill -8 208 -2 4 211 34 stone",
      "fill -7 208 0 0 210 0 air",
      "fill 0 208 1 0 210 26 air",
      // An iron block supports ordinary navigation beyond the
      // three-block alley but is not a local escape landing.
      "setblock 0 207 4 iron_block",
      "fill -3 208 27 3 210 33 air",
      "setblock 0 207 30 air",
      "tp " + bot + " 0.03 208 0.5 90 0",
    ])
      await r.command(cmd);
    await delay(600);
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { x: 0, y: 208, z: 28 } },
        repairs: [
          {
            dimension,
            position,
            item: "dirt",
            evidence: "design",
            at: Date.now(),
          },
        ],
      }),
    );
    const room = makeRoom(client, store);
    const plan = room.provision(await body.observe(), () => false, "preview");
    checkpoint("alley-plan-" + (plan?.op?.kind ?? "none"));
    if (!plan || !("repair" in plan) || plan.op?.kind !== "move_to")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command(
      'summon creeper -5.5 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["alley_pursuit"]}',
    );
    await delay(500);
    const start = await body.observe();
    const mob = visibleThreats(start, owner).find((m) => m.name === "creeper");
    const map = body.worksite?.();
    const from = await readServerPosition(r, bot);
    const before = await readServerPosition(r, enemy);
    if (
      !mob ||
      !map ||
      Math.abs(mob.distance - 5.53) > 0.2 ||
      Math.abs(from.x - 0.03) > 0.02 ||
      Math.abs(from.z - 0.5) > 0.05 ||
      Math.abs(before.x + 5.5) > 0.05 ||
      Math.abs(before.z - 0.5) > 0.05
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Replay an earlier leg along this alley, as in the unit regression.
    let minimum: number | undefined;
    const hazards = [mob.position];
    const step = escapeRoute(
      start,
      map,
      hazards,
      () => true,
      [],
      undefined,
      undefined,
      (d) => {
        minimum = d;
      },
      false,
      false,
      undefined,
      [{ x: 0.5, y: 208, z: 3.5 }],
    );
    checkpoint(
      "alley-exit-" +
        (step?.kind === "move_to" ? String(step.position.z) : "none"),
    );
    if (step?.kind !== "move_to" || Math.floor(step.position.z) < 2)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await expectRconSuccess(r, "data merge entity " + enemy + " {NoAI:0b}");
    await delay(250); // Let the live mob acquire its target before the corner.
    const sprint = { escapeSprint: true };
    if (
      (
        await body.execute(step, undefined, true, {
          ...sprint,
          ...(minimum !== undefined ? { escapeGap: { hazards, minimum } } : {}),
        })
      ).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const turn = await readServerPosition(r, bot);
    if (turn.z < 1 || turn.z - from.z < 0.9)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("alley-turn-" + String(Math.floor(turn.z)));
    // Follow the original repair approach down the lane. Replan the actual
    // placement from fresh observations without teleporting either actor.
    const result = await body.execute(plan.op, undefined, true, sprint);
    const end = await readServerPosition(r, bot);
    const after = await readServerPosition(r, enemy);
    const gap = Math.hypot(end.x - after.x, end.z - after.z);
    checkpoint(
      "alley-gap-" +
        String(Math.floor(gap)) +
        "-advance-" +
        String(Math.floor(after.x - before.x)),
    );
    if (
      result.status !== "successful" ||
      end.z < 27 ||
      after.x - before.x < 1 ||
      gap <= mob.distance ||
      (await body.observe()).self.health !== start.self.health
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    for (let i = 0; i < 5; i++) {
      const action = room.provision(await body.observe(), () => false);
      const op = action?.op;
      if (
        !action ||
        !op ||
        (op.kind !== "equip" && !("repair" in action)) ||
        (op.kind === "place" && key(op.position) !== key(position))
      )
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, dimension, action, "alley");
      await delay(500);
      if (op.kind !== "place") continue;
      await r.command(
        "execute store success score #alley fixture if block 0 207 30 dirt",
      );
      if (
        (await readScore(r, "#alley", "fixture")) !== 1 ||
        (await readInventoryCount(r, bot, "dirt", "#alleyLeft", "fixture")) !==
          0 ||
        roomSchema.parse(store.readRoom()).repairs.length ||
        (await body.observe()).self.health !== start.self.health
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("alley-repaired");
      return true;
    }
    throw new SmokeError("JOURNEY_INCOMPLETE");
  } finally {
    store.close();
    await r.command("kill " + enemy);
  }
}

async function blastPocketTrial(
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  for (const cmd of [
    "clear " + bot,
    "fill -1 207 -2 23 211 8 stone",
    "fill 0 208 -1 0 210 7 air",
    "fill 1 208 0 3 210 0 air",
    "fill 3 208 1 3 210 4 air",
    "fill 4 208 4 22 210 4 air",
    "tp " + bot + " 0.5 208 -0.5 0 0",
    'summon creeper 0.5 208 6.5 {NoAI:1b,PersistenceRequired:1b,Tags:["pocket_pursuit"]}',
    'summon item 21.5 208 4.5 {Item:{id:"minecraft:iron_sword",count:1},PickupDelay:0s}',
  ])
    await r.command(cmd);
  await delay(600);
  const from = await readServerPosition(r, bot);
  if (
    (
      await body.execute({
        kind: "move_to",
        position: { x: 0.5, y: 208, z: 0.5 },
        range: 0.3,
      })
    ).status !== "successful"
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  const start = await body.observe();
  const mob = visibleThreats(start, owner).find((m) => m.name === "creeper");
  const map = body.worksite?.();
  if (
    !mob ||
    !map ||
    Math.abs(mob.distance - 6) > 0.4 ||
    Math.abs(from.z + 0.5) > 0.2
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const choose = (trail: (typeof from)[]) =>
    escapeRoute(
      start,
      map,
      [mob.position],
      () => true,
      [],
      undefined,
      undefined,
      undefined,
      false,
      false,
      undefined,
      trail,
    );
  const baseline = choose([]);
  const step = choose([from]);
  checkpoint(
    [
      "pocket",
      baseline?.kind === "move_to" ? Math.floor(baseline.position.z) : 99,
      step?.kind === "move_to" ? Math.floor(step.position.x) : 99,
    ].join("-"),
  );
  if (
    baseline?.kind !== "move_to" ||
    baseline.position.z >= 0 ||
    step?.kind !== "move_to" ||
    step.position.x < 3
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  await expectRconSuccess(
    r,
    "data merge entity @e[tag=pocket_pursuit,limit=1] {NoAI:0b}",
  );
  const sprint = { escapeSprint: true };
  if (
    (await body.execute(step, undefined, true, sprint)).status !==
      "successful" ||
    (await readServerPosition(r, bot)).x < 3
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  const to = { x: 21.5, y: 208, z: 4.5 };
  if (
    (
      await body.execute(
        { kind: "move_to", position: to, range: 0.6 },
        undefined,
        true,
        sprint,
      )
    ).status !== "successful"
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  await delay(600);
  const p = await readServerPosition(r, bot);
  const enemy = await readServerPosition(r, "@e[tag=pocket_pursuit,limit=1]");
  const gap = Math.hypot(p.x - enemy.x, p.z - enemy.z);
  checkpoint(
    [
      "pocket-gap",
      Math.floor(gap),
      "advance",
      Math.floor(Math.hypot(enemy.x - 0.5, enemy.z - 6.5)),
    ].join("-"),
  );
  if (
    gap <= mob.distance ||
    Math.hypot(enemy.x - 0.5, enemy.z - 6.5) < 1 ||
    (await readInventoryCount(r, bot, "iron_sword", "#kit", "fixture")) !== 1 ||
    (await body.observe()).self.health !== start.self.health
  )
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  checkpoint("pocket-recovered");
}

async function blastCoverTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    await r.command("fill 9 87 -17 19 91 -15 stone");
    await r.command("fill 10 88 -16 18 90 -16 air");
    await r.command("setblock 11 89 -15 iron_ore");
    await r.command("clear " + bot);
    for (const item of ["stone_pickaxe", "bread 8", "torch 24", "cobblestone"])
      await r.command("give " + bot + " " + item);
    await r.command("tp " + bot + " 10.5 88 -15.5 -90 0");
    await expectRconSuccess(
      r,
      'summon creeper 17.5 88 -15.5 {NoAI:1b,PersistenceRequired:1b,Tags:["pinned_blast"]}',
    );
    await delay(650);
    const before = await body.observe();
    if (
      !before.perception.nearbyHostiles?.entities.some(
        (m) => m.name === "creeper" && Math.abs(m.distance - 7) < 0.1,
      ) ||
      client.survey.block({ x: 11, y: 89, z: -15 }) !== "iron_ore" ||
      client.survey.context().stock.cobblestone !== 1
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await expectRconSuccess(
      r,
      "data merge entity @e[tag=pinned_blast,limit=1] {NoAI:0b}",
    );
    // Observe real pursuit before the miner can obstruct the line of sight.
    let closing = false;
    for (let i = 0; i < 30; i++) {
      await delay(50);
      const contact = (
        await body.observe()
      ).perception.nearbyHostiles?.entities.find((m) => m.name === "creeper");
      if (contact && contact.distance < 6.7 && contact.distance > 4) {
        closing = true;
        break;
      }
    }
    if (!closing) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("blast-approach");
    await runtime.start();
    let screened = false;
    for (let i = 0; i < 60; i++) {
      await delay(150);
      if (client.survey.context().health <= 0) break;
      if (client.survey.block({ x: 12, y: 89, z: -16 }) !== "cobblestone")
        continue;
      if (!screened) checkpoint("blast-screen");
      screened = true;
      if (client.survey.block({ x: 11, y: 89, z: -15 }) !== "air") continue;
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 30,
      }).records;
      const placed = ops.find(
        (o) =>
          o.operation.kind === "place" &&
          o.status === "successful" &&
          key(o.operation.position) === key({ x: 12, y: 89, z: -16 }),
      );
      const dug = ops.find(
        (o) =>
          o.operation.kind === "dig" &&
          o.status === "successful" &&
          key(o.operation.position) === key({ x: 11, y: 89, z: -15 }),
      );
      if (
        !placed?.bodyEvidence.completedAt ||
        !dug?.bodyEvidence.startedAt ||
        !placed.purpose?.includes("クリーパー") ||
        !placed.purpose.includes("ブロック") ||
        placed.bodyEvidence.completedAt > dug.bodyEvidence.startedAt
      )
        continue;
      await r.command("scoreboard players set #blast fixture 0");
      await r.command(
        "execute positioned 10.5 88 -15.5 if entity @a[name=" +
          bot +
          ",distance=..1.5] if entity @e[tag=pinned_blast,distance=..6.8] if block 12 89 -16 cobblestone if block 11 89 -15 air run scoreboard players set #blast fixture 1",
      );
      if ((await readScore(r, "#blast", "fixture")) !== 1) continue;
      if (
        (await readInventoryCount(
          r,
          bot,
          "cobblestone",
          "#blast",
          "fixture",
        )) !== 0 ||
        client.survey.context().health !== (before.self.health ?? 0)
      )
        break;
      checkpoint("blast-working-behind-cover");
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=pinned_blast]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 9 87 -17 19 91 -15 air");
    await delay(550);
  }
}

// Reproduce the competing directions of travel. The two stationary threats
// are visible throughout the first move. They must not drag the second move
// east as well when a safe southern exit gets closer to home.
// A two-high sealed lane in the disposable Paper world. Read the live
// position and server result before removing the fixture.
async function sealedTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  level: 88 | 89,
  resume = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    await r.command("fill 9 87 -17 12 90 -15 stone");
    await r.command("fill 10 88 -16 11 89 -16 air");
    if (resume) {
      await r.command("clear " + bot);
      await r.command("give " + bot + " stone_pickaxe");
      await r.command("give " + bot + " bread 8");
      await r.command("give " + bot + " torch 24");
    }
    await r.command("give " + bot + " cobblestone 1");
    await r.command("tp " + bot + " 10.5 88 -15.5 -90 0");
    await delay(650);
    const count = await readInventoryCount(
      r,
      bot,
      "cobblestone",
      "#plug",
      "fixture",
    );
    if (level === 89)
      await r.command("setblock 11 88 -16 " + (resume ? "iron_ore" : "stone"));
    await r.command(`setblock 11 ${level} -16 lava`);
    await delay(120);
    checkpoint(level === 89 ? "blocked-upper-inflow" : "blocked-inflow");
    const from = new Date().toISOString();
    if (resume && client.survey.block({ x: 11, y: 88, z: -16 }) !== "iron_ore")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await runtime.start();
    for (let i = 0; i < 40; i++) {
      await delay(100);
      if (client.survey.block({ x: 11, y: level, z: -16 }) !== "cobblestone")
        continue;
      await r.command("scoreboard players set #sealed fixture 0");
      await r.command(
        "execute positioned 10.5 88 -15.5 if entity @a[name=" +
          bot +
          `,distance=..0.8] if block 10 88 -16 air if block 10 89 -16 air if block 11 ${level} -16 cobblestone run scoreboard players set #sealed fixture 1`,
      );
      if (
        (await readScore(r, "#sealed", "fixture")) !== 1 ||
        client.survey.context().health <= 0 ||
        (await readInventoryCount(
          r,
          bot,
          "cobblestone",
          "#plug",
          "fixture",
        )) !==
          count - 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint(level === 89 ? "upper-inflow-sealed" : "inflow-sealed");
      if (resume) {
        // Keep the same runtime, position, equipment and sealed opening.
        // Only the autonomous controller can choose the next operation.
        for (let tick = 0; tick < 75; tick++) {
          await delay(200);
          const ops = store.readOutcomeHistory({
            from,
            to: new Date().toISOString(),
            limit: 20,
          }).records;
          if (
            !ops.some(
              (o) =>
                o.operation.kind === "dig" &&
                key(o.operation.position) === key({ x: 11, y: 88, z: -16 }) &&
                o.status === "successful",
            )
          )
            continue;
          await r.command("scoreboard players set #resumed fixture 0");
          await r.command(
            "execute if block 11 89 -16 cobblestone if block 11 88 -16 air run scoreboard players set #resumed fixture 1",
          );
          if (
            (await readScore(r, "#resumed", "fixture")) !== 1 ||
            client.survey.context().health <= 0
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint("sealed-mining-resumed");
          return true;
        }
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 9 87 -17 12 90 -15 air");
    await delay(550);
  }
}

function startMineTrip(store: CompanionStore) {
  const experience = initial("overworld", Date.now());
  experience.depart = Date.now();
  experience.descended = true;
  const work = { x: 10, y: 250, z: -15 };
  store.writeRoom(
    roomSchema.parse({
      experience,
      landmarks: { home: { ...work, y: 262, x: 30 } },
      relay: {
        dimension: "overworld",
        work,
        entry: { ...work, x: 9 },
        chest: { ...work, z: -16 },
        crafting_table: { ...work, z: -14 },
        furnace: { ...work, x: 11 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
    }),
  );
}

async function executeRepairStep(
  room: ControlRoom,
  body: PlayerBody,
  dimension: string,
  step: Parameters<ControlRoom["supply"]>[0],
  scenario: string,
  opened?: (p: Point) => void,
) {
  await room.supply(
    step,
    async (op, _phase, expected) => {
      // Match the production supply dispatcher: turn toward the
      // support before checking visibility and the placement guard.
      const p =
        op.kind === "place"
          ? op.position
          : op.kind === "open_window" && op.target.kind === "block"
            ? op.target.position
            : undefined;
      if (p) {
        const looked = await body.execute({
          kind: "look",
          target: {
            x: p.x + 0.5,
            y: p.y + (op.kind === "place" ? 0 : 0.5),
            z: p.z + 0.5,
          },
        });
        if (looked.status !== "successful") return null;
      }
      const result = await body.execute(
        op,
        undefined,
        false,
        op.kind === "place" && expected === "air"
          ? {
              repairPlacement: step.op === op && "repair" in step,
              confirmPlacement: () =>
                room.permits(op, dimension) &&
                room.matches(op.position, "air", dimension),
            }
          : undefined,
      );
      if (result.detail?.includes("No visible supporting"))
        checkpoint(scenario + "-hidden");
      checkpoint(scenario + "-" + result.status);
      if (result.status !== "successful") return null;
      const after = await body.observe();
      if (
        p &&
        op.kind === "open_window" &&
        after.window?.inventoryStart === 3 &&
        !after.window.slots.slice(0, 3).some(Boolean)
      )
        opened?.(p);
      return after;
    },
    () => true,
  );
}

// Two isolated raised edges and an empty patch. The first edge becomes
// obstructed on approach. Follow the real second trip through construction.
async function soilTripTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const home = { x: 12, y: 208, z: -15 };
  const patch = { ...home, x: 14, y: 207 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      repairs: [
        {
          position: patch,
          item: "dirt",
          dimension,
          at: Date.now(),
          evidence: "design",
        },
      ],
    }),
  );
  try {
    for (const cmd of [
      "fill 8 206 -24 36 207 -6 dirt",
      "setblock 14 207 -15 air",
      "setblock 24 208 -15 dirt",
      "setblock 32 208 -15 dirt",
      "clear " + bot,
      "tp " + bot + " 12.5 208 -14.5 -90 10",
    ])
      await r.command(cmd);
    await delay(1300);
    const room = makeRoom(client, store);
    if (
      client.survey.context().stock.dirt ||
      client.survey.block(patch) !== "air"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let trips = 0,
      dug = false,
      held = false;
    for (let i = 0; i < 12; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint(
        "soil-" + (op?.kind ?? "none") + "-" + String(step?.bank?.x ?? 0),
      );
      if (!step || !op) return false;
      if (step.bank && op.kind === "move_to") {
        if (
          step.bank.x !== [24, 32][trips++] ||
          (op.position.x === step.bank.x + 0.5 &&
            op.position.z === step.bank.z + 0.5)
        )
          return false;
      }
      if (op.kind === "dig" && (op.position.x !== 32 || trips !== 2 || dug))
        return false;
      if (
        op.kind === "place" &&
        (!held || op.item !== "dirt" || key(op.position) !== key(patch))
      )
        return false;
      await executeRepairStep(room, body, dimension, step, "soil");
      if (op.kind === "move_to" && step.bank?.x === 24)
        await r.command("setblock 24 209 -15 stone");
      await delay(450);
      if (op.kind === "dig") dug = client.survey.block(op.position) === "air";
      if (dug && !held && (client.survey.context().stock.dirt ?? 0) > 0) {
        if (
          (await readInventoryCount(r, bot, "dirt", "#held", "fixture")) !== 1
        )
          return false;
        held = true;
        checkpoint("soil-held");
      }
      if (op.kind === "place") {
        await r.command(
          "execute store success score #soil fixture run execute if block 14 207 -15 dirt if block 24 208 -15 dirt if block 32 208 -15 air if block 32 207 -15 dirt",
        );
        return (
          (await readScore(r, "#soil", "fixture")) === 1 &&
          (await readInventoryCount(r, bot, "dirt", "#left", "fixture")) ===
            0 &&
          !roomSchema
            .parse(store.readRoom())
            .repairs.some((a) => key(a.position) === key(patch))
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function yardTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const home = { x: 22, y: 208, z: -15 };
  const repairs = Array.from({ length: 128 }, (_, i) => ({
    dimension,
    item: "dirt",
    evidence: "design",
    at: Date.now(),
    position: { x: 14 + (i % 16), y: 207, z: -23 + 2 * Math.floor(i / 16) },
  }));
  store.writeRoom(roomSchema.parse({ landmarks: { home }, repairs }));
  try {
    for (const cmd of [
      "time set 1000",
      "weather rain",
      "fill 10 206 -27 34 207 -3 dirt",
      ...Array.from(
        { length: 8 },
        (_, i) => `fill 14 207 ${-23 + 2 * i} 29 207 ${-23 + 2 * i} air`,
      ),
      "setblock 22 208 -8 crafting_table",
      "clear " + bot,
      "tp " + bot + " 22.5 208 -13.5 180 30",
      ...[
        "iron_sword",
        "iron_pickaxe",
        "wooden_shovel",
        "wooden_axe",
        "wooden_hoe",
        "dirt 64",
        "torch 4",
        "stick",
        "charcoal",
        "bread 4",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1500);
    const room = makeRoom(client, store);
    const remaining = () =>
      roomSchema
        .parse(store.readRoom())
        .repairs.filter((q) => q.evidence === "design").length;
    if (
      remaining() !== 128 ||
      repairs.some((q) => client.survey.block(q.position) !== "air") ||
      client.survey.context().stock.torch !== 4
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let made = false,
      placed = 0;
    for (let i = 1; i <= 32; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      const before = remaining();
      checkpoint(`yard-${i}-${op?.kind ?? "none"}-${before}`);
      if (!step || !op || before < 16) return false;
      await executeRepairStep(room, body, dimension, step, "yard");
      if (op.kind === "craft" && op.item === "torch") {
        if (
          !placed ||
          made ||
          (await readInventoryCount(r, bot, "torch", "#lit", "fixture")) !==
            8 ||
          remaining() !== before
        )
          return false;
        made = true;
        checkpoint("yard-stock-eight");
      }
      if (op.kind === "place" && op.item === "dirt") {
        const p = op.position;
        await r.command(
          `execute store success score #patch fixture run execute if block ${p.x} ${p.y} ${p.z} dirt`,
        );
        if (
          !repairs.some((q) => key(q.position) === key(p)) ||
          (await readScore(r, "#patch", "fixture")) !== 1 ||
          remaining() !== before - 1
        )
          return false;
        placed++;
        if (made)
          return (
            (await readInventoryCount(r, bot, "dirt", "#dirt", "fixture")) ===
            64 - placed
          );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

// At the same height, a pillar top is hidden but a side face can
// support the window. Keep the repair queued throughout the timber job.
async function highWindowTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const position = { x: 37, y: 211, z: -15 };
  const dimension = client.survey.context().dimension;
  const stock = (name: string) =>
    readInventoryCount(r, bot, name, "#window", "fixture");
  const pending = () =>
    roomSchema
      .parse(store.readRoom())
      .repairs.some((q) => key(q.position) === key(position));
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { x: 32, y: 208, z: -15 } },
        repairs: [
          {
            dimension,
            position,
            item: "glass",
            at: Date.now() - 40000,
            evidence: "blast",
          },
        ],
      }),
    );
    for (const cmd of [
      "fill -2 207 -20 46 207 -10 stone",
      "fill 37 208 -15 37 210 -15 stone",
      "setblock 4 207 -15 dirt",
      "fill 4 208 -15 4 211 -15 birch_log",
      "fill 3 212 -16 5 213 -14 birch_leaves[persistent=true]",
      'summon husk 43.5 208 -14.5 {NoAI:1b,PersistenceRequired:1b,Tags:["window_guard"]}',
      "tp " + bot + " 10.5 208 -14.5 90 0",
      "clear " + bot,
      ...[
        "glass",
        "iron_sword",
        "iron_pickaxe",
        "iron_axe",
        "bread 4",
        "torch 8",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(1500);
    const room = makeRoom(client, store);
    if (
      client.survey.safeApproach(position, "supply") ||
      !pending() ||
      (await stock("glass")) !== 1 ||
      (await stock("birch_log")) !== 0
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("window-blocked");
    for (let i = 0; i < 15; i++) {
      const observed = await body.observe();
      const drop = observed.perception.nearbyDroppedItems?.entities.find(
        (e) => e.droppedItem?.name === "birch_log",
      );
      const step = room.provision(observed, () => false);
      const action = step?.op;
      const target =
        action?.kind === "move_to"
          ? Math.floor(action.position.x)
          : action?.kind === "dig"
            ? Math.floor(action.position.y)
            : 0;
      const seen = drop
        ? [Math.floor(drop.position.y), Math.round(10 * drop.distance)].join(
            "-",
          )
        : "none";
      checkpoint(
        ["window-wood", action?.kind ?? "none", target, seen].join("-"),
      );
      if (
        !step?.op ||
        !pending() ||
        step.phase === "修繕箇所の手前まで移動" ||
        "repair" in step
      )
        return false;
      if (
        drop &&
        action?.kind === "move_to" &&
        drop.position.y > 209.5 &&
        Math.floor(drop.position.x) === 4 &&
        Math.floor(drop.position.z) === -15
      )
        return false;
      await executeRepairStep(room, body, dimension, step, "window");
      // Let the lower logs settle. Request the next decision immediately
      // on the last cut to catch a drop still falling above the root.
      if (step.op.kind === "dig" && step.op.position.y < 211) await delay(700);
      const held = await stock("birch_log");
      const at = client.survey.context().position;
      checkpoint(
        "window-after-" + [Math.floor(at.x), Math.floor(at.y), held].join("-"),
      );
      if (step.op.kind === "dig" && step.op.position.y === 211) {
        await r.command(
          'execute store result score #logs fixture if entity @e[type=item,x=0,y=206,z=-20,dx=9,dy=9,dz=10,nbt={Item:{id:"minecraft:birch_log"}}]',
        );
        checkpoint(
          "window-drops-" + String(await readScore(r, "#logs", "fixture")),
        );
      }
      if (held === 4) break;
    }
    if (
      !pending() ||
      (await stock("birch_log")) !== 4 ||
      (await stock("glass")) !== 1 ||
      client.survey.block(position) !== "air"
    )
      return false;
    checkpoint("window-wood-complete");
    await r.command("setblock 38 211 -15 stone");
    await r.command("kill @e[tag=window_guard]");
    await delay(600);
    for (let i = 0; i < 8; i++) {
      const step = room.provision(await body.observe(), () => false);
      checkpoint("window-repair-" + (step?.op?.kind ?? "none"));
      if (!step?.op || !pending()) return false;
      await executeRepairStep(room, body, dimension, step, "window");
      if (!pending()) break;
    }
    await r.command(
      "execute store success score #placed fixture run execute if block 37 211 -15 glass",
    );
    return (
      !pending() &&
      (await readScore(r, "#placed", "fixture")) === 1 &&
      (await stock("glass")) === 0 &&
      (await stock("birch_log")) === 4
    );
  } finally {
    store.close();
  }
}

// A solid obsidian band can be walked on by the player, but the surface
// survey cannot certify a continuous repair stance across it. Only one
// repair is pending, so a successful walk cannot stand in for construction.
async function repairSupplyTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  scenario: "upslope" | "workshop",
) {
  const store = CompanionStore.open(":memory:");
  const uphill = scenario === "upslope";
  const position = uphill
    ? { x: 37, y: 214, z: -15 }
    : { x: 25, y: 208, z: -15 };
  const home = uphill ? { x: 34, y: 214, z: -15 } : { x: 22, y: 208, z: -15 };
  const dimension = client.survey.context().dimension;
  const item = "cobblestone_wall";
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      repairs: [
        {
          position,
          dimension,
          item,
          evidence: "blast",
          at: Date.now() - 40000,
        },
      ],
    }),
  );
  try {
    for (const cmd of [
      "fill 7 207 -17 45 207 -13 stone",
      ...(uphill
        ? [
            ...Array.from(
              { length: 6 },
              (_, i) => `fill ${13 + 3 * i} 208 -17 45 ${208 + i} -13 stone`,
            ),
            "fill 17 209 -17 17 209 -13 obsidian",
            'summon husk 43.5 214 -14.5 {NoAI:1b,PersistenceRequired:1b,Tags:["uphill_repair"]}',
          ]
        : [
            "setblock 22 208 -15 crafting_table",
            "setblock 8 207 -15 dirt",
            "fill 8 208 -15 8 211 -15 oak_log",
            "fill 7 212 -16 9 213 -14 oak_leaves[persistent=true]",
          ]),
      "tp " + bot + " 10.5 208 -14.5 -90 -10",
      "clear " + bot,
      ...[
        uphill ? item : "cobblestone 6",
        "iron_pickaxe",
        "iron_sword",
        "bread 4",
        "torch 8",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(1500);
    const room = makeRoom(client, store);
    const pending = () =>
      roomSchema
        .parse(store.readRoom())
        .repairs.some((repair) => key(repair.position) === key(position));
    const placed = async () => {
      await r.command(
        `execute store success score #wall fixture run execute if block ${position.x} ${position.y} ${position.z} cobblestone_wall`,
      );
      return (await readScore(r, "#wall", "fixture")) === 1;
    };
    if (
      (uphill
        ? client.survey.safeApproach(position, "supply")
        : client.survey.block(home) !== "crafting_table" ||
          client.survey.context().stock.cobblestone !== 6 ||
          client.survey.context().stock[item]) ||
      (await placed()) ||
      !pending()
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let crafted = false;
    for (let i = 0; i < 5; i++) {
      const step = room.provision(await body.observe(), () => false);
      const act = step?.op;
      const here = client.survey.context().position;
      checkpoint(
        `${scenario}-${act?.kind ?? "none"}-x${Math.floor(here.x)}-y${Math.floor(here.y)}`,
      );
      if (!step || !act || !pending()) return false;
      if (
        uphill &&
        i === 0 &&
        (act.kind !== "move_to" ||
          step.phase !== "修繕箇所の手前まで移動" ||
          act.position.x >= 35 ||
          act.position.y <= 208 ||
          !client.survey.safeApproach(act.position))
      )
        return false;
      if (
        !uphill &&
        i === 0 &&
        (act.kind !== "move_to" ||
          act.position.x !== home.x + 0.5 ||
          act.position.z !== home.z + 0.5)
      )
        return false;
      const crafting =
        !uphill &&
        !crafted &&
        i > 0 &&
        act.kind === "craft" &&
        act.item === item;
      const equipping =
        crafted && act.kind === "equip" && act.destination === "hand";
      if (equipping) checkpoint("workshop-equip-" + act.item);
      const lighting = act.kind === "place" && act.item === "torch";
      if (act.kind === "place") checkpoint(scenario + "-place-" + act.item);
      if (
        i > 0 &&
        !crafting &&
        !equipping &&
        !lighting &&
        (!("repair" in step) ||
          key((step as RepairWork).repair.position) !== key(position))
      )
        return false;
      if (
        !crafting &&
        !equipping &&
        act.kind !== "move_to" &&
        act.kind !== "place"
      )
        return false;
      await executeRepairStep(room, body, dimension, step, scenario);
      if (crafting) {
        if (
          (await readInventoryCount(r, bot, item, "#crafted", "fixture")) !==
            6 ||
          client.survey.context().stock.cobblestone ||
          !pending()
        )
          return false;
        crafted = true;
        checkpoint("workshop-crafted-six");
      } else if (equipping) {
        if (
          !pending() ||
          (await placed()) ||
          (await body.observe()).self.equipment.hand?.name !== act.item
        )
          return false;
      } else if (act.kind === "move_to" || lighting) {
        if (
          !pending() ||
          (await placed()) ||
          (uphill && client.survey.context().position.y <= 208)
        )
          return false;
      } else {
        const block = await placed();
        const queued = pending();
        const remaining = await readInventoryCount(
          r,
          bot,
          item,
          "#rest",
          "fixture",
        );
        // The block packet can precede the hand slot update. Only
        // await the client when Paper already confirms consumption.
        let held = client.survey.context().stock[item] ?? 0;
        if (uphill && block && !queued && remaining === 0 && held > 0) {
          checkpoint("upslope-slot-lag");
          for (const ms of [50, 100, 200, 400, 800]) {
            await delay(ms);
            held = client.survey.context().stock[item] ?? 0;
            if (held === 0) break;
          }
        }
        checkpoint(
          scenario +
            "-readback-" +
            [Number(block), Number(queued), held, remaining].join("-"),
        );
        return (
          block &&
          !queued &&
          (uphill ? held === 0 && remaining === 0 : crafted && remaining === 5)
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

// The first inventory log is suitable for generic lumber but cannot
// replace the oak missing from this wall.
async function repairOakTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const dimension = client.survey.context().dimension;
  const store = CompanionStore.open(":memory:");
  const gap = { x: 12, y: 209, z: -19 },
    bed = { x: 9, y: 208, z: -15 };
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { x: 12, y: 208, z: -15 }, bed },
        repairs: [
          {
            position: gap,
            dimension,
            item: "oak_planks",
            evidence: "blast",
            at: Date.now() - 30000,
          },
        ],
      }),
    );
    for (const cmd of [
      "time set 2000",
      "difficulty peaceful",
      "fill 8 207 -21 16 207 -13 iron_block",
      "fill 10 208 -19 14 210 -19 oak_planks",
      "setblock 12 209 -19 air",
      "setblock 9 208 -14 red_bed[facing=north,part=foot] strict",
      "setblock 9 208 -15 red_bed[facing=north,part=head] strict",
      "clear " + bot,
      "tp " + bot + " 12.5 208 -16.5 180 0",
      "item replace entity " + bot + " inventory.0 with spruce_log 3",
      "item replace entity " + bot + " inventory.1 with oak_log 1",
      ...[
        "bread 12",
        "torch 16",
        "iron_sword",
        "iron_pickaxe",
        "iron_axe",
        "iron_shovel",
        "shield",
        "iron_helmet",
        "iron_chestplate",
        "iron_leggings",
        "iron_boots",
        "iron_hoe",
        "stick 8",
        "coal 8",
        "iron_ingot 40",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(900);
    const room = makeRoom(client, store);
    const held = (item: string) =>
      readInventoryCount(r, bot, item, "#oakHeld", "fixture");
    const check = async (planks: number) => {
      const done = planks === 3;
      await r.command(
        "execute store success score #oakWall fixture run execute if block 12 208 -19 oak_planks if block 12 209 -19 " +
          (done ? "oak_planks" : "air"),
      );
      return (
        (await readScore(r, "#oakWall", "fixture")) === 1 &&
        roomSchema.parse(store.readRoom()).repairs.length === (done ? 0 : 1) &&
        (await held("spruce_log")) === 3 &&
        (await held("spruce_planks")) === 0 &&
        (await held("oak_log")) === (planks === 0 ? 1 : 0) &&
        (await held("oak_planks")) === planks
      );
    };
    const logs = Object.keys(client.survey.context().stock).filter((item) =>
      item.endsWith("_log"),
    );
    if (logs.join(",") !== "spruce_log,oak_log" || !(await check(0)))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let craft = room.provision(await body.observe(), () => false);
    for (let i = 0; i < 6 && craft?.op?.kind === "equip"; i++) {
      await executeRepairStep(room, body, dimension, craft, "repair-oak-equip");
      craft = room.provision(await body.observe(), () => false);
    }
    checkpoint(
      "repair-oak-" +
        (craft?.op?.kind === "craft"
          ? craft.op.item
          : (craft?.op?.kind ?? "none")),
    );
    if (
      craft?.op?.kind !== "craft" ||
      craft.op.item !== "oak_planks" ||
      craft.op.count !== 4
    )
      return false;
    await executeRepairStep(room, body, dimension, craft, "repair-oak-craft");
    await delay(350);
    if (!(await check(4))) throw new SmokeError("SERVER_READBACK_MISMATCH");
    for (let i = 0; i < 4; i++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op || !("repair" in step)) return false;
      const act = step.op;
      if (
        act.kind !== "move_to" &&
        (act.kind !== "place" ||
          act.item !== "oak_planks" ||
          key(act.position) !== key(gap))
      )
        return false;
      await executeRepairStep(room, body, dimension, step, "repair-oak");
      await delay(350);
      if (act.kind !== "place") continue;
      if (!(await check(3))) throw new SmokeError("SERVER_READBACK_MISMATCH");
      const next = room.provision(await body.observe(), () => false, "preview");
      if (
        next &&
        ("repair" in next ||
          (next.op?.kind === "craft" && next.op.item.endsWith("_planks")))
      )
        return false;
      const to = { x: 15.5, y: 208, z: -15.5 };
      const moved = await body.execute({
        kind: "move_to",
        position: to,
        range: 0.6,
      });
      await delay(200);
      const end = await readServerPosition(r, bot);
      return (
        moved.status === "successful" &&
        end.y === to.y &&
        Math.hypot(end.x - to.x, end.z - to.z) <= 0.75 &&
        (await check(3))
      );
    }
    return false;
  } finally {
    store.close();
  }
}

async function ironSupportTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const dimension = client.survey.context().dimension;
  const store = CompanionStore.open(":memory:");
  const fence = { x: 10, y: 208, z: -18 },
    plank = { x: 14, y: 210, z: -18 },
    gap = { x: 12, y: 208, z: -20 };
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { x: 12, y: 208, z: -15 } },
        repairs: [gap, plank, fence].map((position) => ({
          position,
          dimension,
          item: position === plank ? "oak_planks" : "bamboo_fence",
          evidence: "blast",
          at: Date.now() - 30000,
        })),
      }),
    );
    for (const cmd of [
      "time set 2000",
      "difficulty peaceful",
      "fill 8 207 -21 16 207 -13 iron_block",
      "setblock 12 207 -20 air",
      "setblock 14 211 -18 iron_block",
      "clear " + bot,
      "tp " + bot + " 12.5 208 -16.5 0 0",
      ...[
        "oak_planks",
        "bamboo_fence 2",
        "bread 12",
        "torch 16",
        "iron_sword",
        "iron_pickaxe",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(900);
    const room = makeRoom(client, store);
    const state = () => roomSchema.parse(store.readRoom()).repairs;
    const held = (item: string) =>
      readInventoryCount(r, bot, item, "#held", "fixture");
    const check = async (done: boolean) => {
      await r.command(
        "execute store success score #supports fixture run execute if block 10 207 -18 iron_block if block 14 211 -18 iron_block if block 12 207 -20 air if block 12 208 -20 air " +
          (done
            ? "if block 10 208 -18 bamboo_fence if block 14 210 -18 oak_planks"
            : "if block 10 208 -18 air if block 14 210 -18 air"),
      );
      return (
        (await readScore(r, "#supports", "fixture")) === 1 &&
        (await held("oak_planks")) === (done ? 0 : 1) &&
        (await held("bamboo_fence")) === (done ? 1 : 2)
      );
    };
    if (!(await check(false)) || state().length !== 3)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const done = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const step = room.provision(await body.observe(), () => false);
      checkpoint("iron-support-" + (step?.op?.kind ?? "none"));
      if (!step?.op || !("repair" in step)) return false;
      const act = step.op;
      if (act.kind !== "move_to" && act.kind !== "place") return false;
      if (
        act.kind === "place" &&
        (done.has(key(act.position)) || key(act.position) === key(gap))
      )
        return false;
      await executeRepairStep(room, body, dimension, step, "iron-support");
      await delay(350);
      if (act.kind === "place") {
        done.add(key(act.position));
        if (
          state().length !== 3 - done.size ||
          client.survey.block(act.position) !== act.item
        )
          return false;
      }
      if (done.size === 2) {
        const next = room.provision(await body.observe(), () => false);
        return (
          next?.op?.kind !== "place" &&
          state().some((x) => key(x.position) === key(gap)) &&
          (await check(true))
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function ceilingRepair(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const dimension = client.survey.context().dimension;
  const gap = { x: 11, y: 209, z: -19 };
  const other = { x: 16, y: 209, z: -18 };
  let passed = true;
  for (const [mode, feet] of [
    ["near", "12.5 208 -17.5"],
    ["lower", "10.5 207 -18.5"],
    ["edge", "12.5 208 -15.5"],
    ["lowest", "9.5 206 -16.5"],
    ["missing", "12.5 208 -17.5"],
  ] as const) {
    const store = CompanionStore.open(":memory:", { ownerUsername: owner });
    const home = { x: 14, y: 208, z: -15 };
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        repairs: [gap, other].map((position) => ({
          position,
          dimension,
          item: "stone",
          evidence: "design",
          at: Date.now() - 40000,
        })),
      }),
    );
    const room = makeRoom(client, store);
    const runtime = create(body, owner, store, room);
    const missing = mode === "missing";
    try {
      // The only support touching the first gap is overhead. The
      // adjacent ceiling can hide its centre but leave the face clear.
      for (const cmd of [
        "time set 2200",
        "fill 7 206 -22 18 212 -12 air",
        "fill 7 206 -22 18 206 -12 stone",
        ...(mode === "lowest"
          ? ["setblock 9 205 -17 stone", "setblock 9 206 -17 air"]
          : []),
        "fill 12 207 -20 18 207 -13 cobblestone",
        "fill 9 210 -18 11 210 -17 stone",
        ...(missing ? [] : ["setblock 11 210 -19 stone"]),
        "setblock 16 208 -18 stone",
        "clear " + bot,
        "item replace entity " + bot + " weapon.mainhand with stone 2",
        ...["iron_pickaxe", "iron_sword", "bread 4", "torch 8"].map(
          (i) => "give " + bot + " " + i,
        ),
        "tp " + bot + " " + feet + " 0 0",
      ])
        await r.command(cmd);
      await delay(450);
      const support = client.survey.repairFace(
        client.survey.context().position,
        gap,
      );
      if (support === missing) throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("ceiling-" + mode + "-support-" + String(support));
      const from = new Date().toISOString();
      let ok = false;
      await runtime.start();
      for (let i = 0; i < 90; i++) {
        await delay(100);
        const ops = store.readOutcomeHistory({
          from,
          to: new Date().toISOString(),
          limit: 30,
        }).records;
        const places = ops.filter(
          (o) => o.operation.kind === "place" && o.operation.item === "stone",
        );
        if (!places.length) continue;
        const first = places[0];
        if (
          first?.operation.kind !== "place" ||
          (!missing && key(first.operation.position) !== key(gap))
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const actions = places.map((o) =>
          o.operation.kind === "place" ? key(o.operation.position) : "",
        );
        if (
          places.some((o) => o.status !== "successful") ||
          (missing && actions.includes(key(gap)))
        ) {
          checkpoint(
            ["failed", places.length, places.at(-1)?.status].join("-"),
          );
          break;
        }
        if (!actions.includes(key(other))) continue;
        const pending = roomSchema.parse(store.readRoom()).repairs;
        const count = await readInventoryCount(
          r,
          bot,
          "stone",
          "#stock",
          "fixture",
        );
        const matches = async (p: Point, block: string) => {
          await r.command(
            `execute store success score #patch fixture run execute if block ${p.x} ${p.y} ${p.z} ${block}`,
          );
          return (await readScore(r, "#patch", "fixture")) === 1;
        };
        checkpoint(
          "ceiling-" +
            mode +
            "-" +
            [places.length, pending.length, count].join("-"),
        );
        ok =
          actions.join(";") ===
            (missing ? [key(other)] : [key(gap), key(other)]).join(";") &&
          ops.every((o) => o.bodyEvidence.sameLife) &&
          count === Number(missing) &&
          pending.length === Number(missing) &&
          (!missing || pending.some((q) => key(q.position) === key(gap))) &&
          (await matches(gap, missing ? "air" : "stone")) &&
          (await matches(other, "stone")) &&
          (await matches({ x: 13, y: 208, z: -18 }, "air")) &&
          (await matches({ x: 13, y: 209, z: -18 }, "air"));
        break;
      }
      if (!ok) {
        checkpoint("ceiling-" + mode + "-miss");
        passed = false;
      }
    } finally {
      await runtime.shutdown();
      store.close();
      await r.command("tp " + bot + " 0.5 70 0.5");
      await r.command("clear " + bot);
      await r.command("fill 7 206 -22 18 212 -12 air");
      if (mode === "lowest") await r.command("setblock 9 205 -17 air");
    }
  }
  return passed;
}

async function submergedRepair(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const dimension = client.survey.context().dimension;
  const sites = [9, 11, 13].map((x) => ({ x, y: 212, z: -14 }));
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { x: 15, y: 212, z: -15 } },
      repairs: sites.map((position) => ({
        position,
        dimension,
        item: "stone",
        at: Date.now() - 40000,
        evidence: "design",
      })),
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "fill 5 207 -21 18 211 -8 stone",
      "fill 9 208 -16 11 211 -14 water",
      "fill 9 212 -13 11 212 -13 stone",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone 2",
      ...["iron_pickaxe", "iron_sword", "bread 4", "torch 6"].map(
        (i) => "give " + bot + " " + i,
      ),
      "tp " + bot + " 10.5 208 -14.5 -90 -10",
    ])
      await r.command(cmd);
    await delay(5200);
    const start = await body.observe();
    const air = start.self.oxygen;
    checkpoint("dive-" + String(air));
    if (!start.self.inWater || air === null || air > 15 || air < 8)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await runtime.start();
    let recovered = false;
    let seen = 0;
    for (let i = 0; i < 125; i++) {
      await delay(120);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 40,
      }).records;
      const view = await body.observe();
      const pending = roomSchema.parse(store.readRoom()).repairs;
      // A torch can also be placed on the landing. It must wait for
      // air too, but it cannot prove or invalidate a stone repair.
      const placements = ops.filter((o) => o.operation.kind === "place");
      const repaired = new Set<string>();
      for (const entry of placements) {
        const op = entry.operation;
        if (
          entry.status !== "successful" ||
          op.kind !== "place" ||
          op.item !== "stone"
        )
          continue;
        if (!sites.some((site) => key(site) === key(op.position))) return false;
        repaired.add(key(op.position));
      }
      if (ops.length !== seen) {
        seen = ops.length;
        checkpoint(
          [
            "air",
            Math.floor(view.self.position.y),
            view.self.oxygen,
            pending.length,
            repaired.size,
            placements.filter(
              (o) =>
                o.operation.kind === "place" && o.operation.item === "torch",
            ).length,
          ].join("-"),
        );
      }
      if (
        ops.some((o) => !o.bodyEvidence.sameLife) ||
        (view.self.health ?? 0) < (start.self.health ?? 0)
      )
        return false;
      if (
        placements.some(
          (o) =>
            (o.bodyEvidence.before.position?.y ?? 0) < 212 ||
            o.bodyEvidence.before.inWater !== false ||
            (o.bodyEvidence.before.oxygen ?? 0) <= air,
        )
      ) {
        checkpoint("early-placement");
        return false;
      }
      if (
        !recovered &&
        view.self.position.y >= 211 &&
        (view.self.oxygen ?? 0) > air
      )
        recovered = true;
      if (pending.length !== 1 || repaired.size !== 2) continue;
      const p = await readServerPosition(r, bot);
      const held = await readInventoryCount(
        r,
        bot,
        "stone",
        "#stock",
        "fixture",
      );
      for (const site of sites) {
        const placed = repaired.has(key(site));
        if (placed === pending.some((q) => key(q.position) === key(site)))
          return false;
        const block = placed ? "stone" : "air";
        await r.command(
          `execute store success score #patch fixture run execute if block ${site.x} 212 -14 ${block}`,
        );
        if ((await readScore(r, "#patch", "fixture")) !== 1) return false;
      }
      await r.command(
        "execute store result score #air fixture run data get entity " +
          bot +
          " Air",
      );
      const oxygen = await readScore(r, "#air", "fixture");
      checkpoint(["ashore", Math.floor(p.y), oxygen, held].join("-"));
      return recovered && p.y >= 212 && oxygen === 300 && held === 0;
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill 5 207 -21 18 212 -8 air");
  }
}

async function interruptedRepair(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  retry = false,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const position = { x: 54, y: 217, z: -15 };
  const item = "cobblestone_wall";
  const pending = () =>
    roomSchema
      .parse(store.readRoom())
      .repairs.some((q) => key(q.position) === key(position));
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { ...position, x: 51 } },
        repairs: [
          {
            position,
            dimension,
            item,
            at: Date.now() - 40000,
            evidence: "blast",
          },
        ],
      }),
    );
    for (const cmd of [
      "fill 7 207 -17 62 207 -13 stone",
      ...[13, 16, 19, 22, 25, 28, 36, 40, 44].map(
        (x, i) => `fill ${x} 208 -17 62 ${208 + i} -13 stone`,
      ),
      "fill 17 209 -17 17 209 -13 obsidian",
      "fill 39 214 -17 39 214 -13 obsidian",
      "tp " + bot + " 10.5 208 -14.5 -90 -10",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
      ...[item, "iron_sword", "bread 4", "torch 4"].map(
        (i) => "give " + bot + " " + i,
      ),
      'summon husk 60.5 217 -14.5 {NoAI:1b,PersistenceRequired:1b,Tags:["repair_resume"]}',
    ])
      await r.command(cmd);
    await delay(1500);
    let room = makeRoom(client, store);
    const next = async () => room.provision(await body.observe(), () => false);
    const walk = "修繕箇所の手前まで移動";
    const first = await next();
    if (first?.phase !== walk) throw new SmokeError("WORLD_FIXTURE_FAILED");
    await executeRepairStep(room, body, dimension, first, "first-leg");
    const here = client.survey.context().position;
    const onward = await next();
    checkpoint(["waypoint", Math.floor(here.x), Math.floor(here.y)].join("-"));
    if (!pending() || here.x < 28 || here.y !== 214 || onward?.phase !== walk)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Both cases start from the same viable route and keep the queue.
    if (retry) {
      // Restore failures in the same seven cells as the live retry policy.
      const state = roomSchema.parse(store.readRoom());
      const op = { kind: "place" as const, item, position };
      for (let i = 0; i < 2; i++)
        recordWork(
          state,
          client.survey,
          client.survey.context(),
          op,
          false,
          Date.now(),
        );
      store.writeRoom(state);
      room = makeRoom(client, store);
    } else {
      await r.command("clear " + bot + " " + item);
      await delay(400);
      if (client.survey.context().stock[item])
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    for (let i = 0; i < 2; i++) {
      const step = await next();
      if (step?.phase === walk || !pending()) {
        checkpoint(retry ? "blocked-repair-trip" : "empty-repair-trip");
        return false;
      }
    }
    const ore = { x: Math.floor(here.x) + 1, y: 214, z: Math.floor(here.z) };
    await r.command(`setblock ${ore.x} 214 ${ore.z} iron_ore`);
    await delay(450);
    for (let i = 0; i < 5; i++) {
      const step = await next();
      const act = step?.op;
      checkpoint("mine-" + (act?.kind ?? "none"));
      if (
        !step ||
        !act ||
        !pending() ||
        step.phase === walk ||
        !(
          act.kind === "equip" ||
          act.kind === "collect_item" ||
          (act.kind === "dig" && key(act.position) === key(ore))
        )
      )
        return false;
      await executeRepairStep(room, body, dimension, step, "mine");
      await delay(850);
      if (await readInventoryCount(r, bot, "raw_iron", "#ore", "fixture"))
        break;
    }
    if (
      !pending() ||
      client.survey.block(ore) !== "air" ||
      (await readInventoryCount(r, bot, "raw_iron", "#ore", "fixture")) !== 1
    )
      return false;
    checkpoint("mined-before-repair");
    await r.command(
      retry ? "setblock 54 217 -16 stone" : "give " + bot + " " + item,
    );
    await delay(400);
    for (let i = 0; i < 6; i++) {
      const step = await next();
      const act = step?.op;
      checkpoint("resume-" + (act?.kind ?? "none"));
      if (!step || !act || !pending() || (i === 0 && step.phase !== walk))
        return false;
      await executeRepairStep(room, body, dimension, step, "resume");
      if (act.kind === "place" && act.item === item) {
        await r.command(
          "execute store success score #wall fixture run execute if block 54 217 -15 cobblestone_wall",
        );
        return (
          (await readScore(r, "#wall", "fixture")) === 1 &&
          !pending() &&
          (await readInventoryCount(r, bot, item, "#rest", "fixture")) === 0
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function oreClimbTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  startMineTrip(store);
  try {
    for (const cmd of [
      "fill 7 207 -17 55 207 -13 stone",
      ...Array.from(
        { length: 11 },
        (_, i) =>
          `fill ${10 + 4 * i} 207 -17 ${13 + 4 * i} ${207 + i} -13 stone`,
      ),
      "fill 52 218 -17 55 218 -13 stone",
      "fill 52 219 -15 53 219 -15 iron_ore",
      "tp " + bot + " 10.5 208 -14.5 -90 -12",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...["iron_sword", "bread 8", "torch 12"].map(
        (item) => "give " + bot + " " + item,
      ),
    ])
      await r.command(cmd);
    await delay(1300);
    const room = makeRoom(client, store);
    const raw = () => readInventoryCount(r, bot, "raw_iron", "#ore", "fixture");
    const seen = client.survey
      .ironSites()
      .filter((v) => v.x === 52 && v.y === 219);
    checkpoint("climb-visible-" + String(seen.length));
    if (!seen.length || (await raw()))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 14; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      const act = step?.op;
      const pos = client.survey.context().position;
      checkpoint(
        `climb-${act?.kind ?? "none"}-x${Math.floor(pos.x)}-y${Math.floor(pos.y)}`,
      );
      if (
        i === 2 &&
        (pos.x <= 11 ||
          pos.y <= 208 ||
          act?.kind !== "move_to" ||
          act.position.x !== 52.5)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (
        !step ||
        !act ||
        (i === 0 && (act.kind !== "move_to" || act.position.x !== 52.5)) ||
        (i === 1 &&
          (act.kind !== "move_to" ||
            act.position.x >= 52 ||
            act.position.x <= 11 ||
            act.position.y <= 208))
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await room.supply(
        step,
        async (op, _phase, _expected, confirmDig) => {
          // Only the initial direct walk fails by injection. The next
          // observation must still be too far away for a direct dig.
          if (i === 0) return null;
          const result = await body.execute(
            op,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          );
          checkpoint("climb-" + result.status);
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(850);
      if (
        (await raw()) === 2 &&
        client.survey.context().stock.raw_iron === 2 &&
        [52, 53].every(
          (x) => client.survey.block({ x, y: 219, z: -15 }) === "air",
        )
      ) {
        checkpoint("climb-both-mined");
        return true;
      }
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 207 -17 55 219 -13 air");
  }
}

async function ironDetourTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "fill 6 207 -21 14 207 -12 stone",
      "fill 26 201 -17 28 201 -13 stone",
      "fill 10 208 -17 10 209 -17 iron_ore",
      "tp " + bot + " 10.5 208 -14.5 180 5",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
      ...["iron_sword", "bread 4", "torch 5", "raw_iron"].map(
        (item) => "give " + bot + " " + item,
      ),
      'summon item 27.5 202 -14.5 {Tags:["detour"],Item:{id:"minecraft:stick",count:2},Motion:[0.0d,0.0d,0.0d]}',
    ])
      await r.command(cmd);
    await delay(850);
    const room = makeRoom(client, store);
    const raw = () => readInventoryCount(r, bot, "raw_iron", "#ore", "fixture");
    for (let i = 0; i < 6; i++) {
      const v = await body.observe();
      const spare = v.perception.nearbyDroppedItems?.entities.find(
        (d) => d.droppedItem?.name === "stick" && d.droppedItem.count === 2,
      );
      if (
        !spare ||
        Math.floor(spare.position.y) !== 202 ||
        Math.floor(spare.position.x) !== 27 ||
        v.self.position.y < 208 ||
        (i === 0 && (await raw()) !== 1)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const step = room.provision(v, () => false, "selection");
      const op = step?.op;
      checkpoint("detour-observed-" + (op?.kind ?? "none"));
      if (
        !step ||
        !op ||
        (op.kind === "collect_item" && op.entityId === spare.id)
      )
        return false;
      if (
        i === 0 &&
        (op.kind !== "dig" || client.survey.block(op.position) !== "iron_ore")
      )
        return false;
      await room.supply(
        step,
        async (action, _phase, _expected, confirmDig) => {
          const result = await body.execute(
            action,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          );
          checkpoint("detour-" + result.status);
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(650);
      const count = await raw();
      if (count > 1) {
        const after = await body.observe();
        checkpoint("detour-raw-" + String(count));
        return (
          client.survey.context().stock.raw_iron === count &&
          after.self.position.y >= 208 &&
          after.perception.nearbyDroppedItems?.entities.some(
            (d) => d.id === spare.id && d.droppedItem?.count === 2,
          ) === true &&
          (await readInventoryCount(r, bot, "stick", "#spare", "fixture")) === 0
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function mineralStackTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    for (const cmd of [
      "fill 7 207 -18 15 211 -12 stone",
      "fill 8 208 -17 11 210 -13 air",
      "setblock 10 210 -15 glowstone",
      "setblock 12 209 -15 coal_ore",
      "setblock 13 209 -15 iron_ore",
      "tp " + bot + " 10.5 208 -14.5 -90 5",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...[
        "iron_sword",
        "bread 8",
        "torch 12",
        "cobblestone 16",
        "saddle 29",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(800);

    const start = await body.observe();
    const slots = (v: typeof start) =>
      v.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45).length;
    if (
      slots(start) !== 34 ||
      !start.perception.blocks.some((b) => b.name === "coal_ore") ||
      start.perception.blocks.some((b) => b.name === "iron_ore")
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("minerals-visible-coal-34");
    // Use the runtime so the approach can clear the lower stone (#876).
    const from = new Date().toISOString();
    await runtime.start();
    let last = 0;
    for (let turn = 0; turn < 80; turn++) {
      await delay(200);
      const events = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 40,
      }).records;
      const cut = events.find((a) => a.operation.kind === "dig")?.operation;
      if (cut?.kind === "dig" && cut.position.x !== 12) return false;
      if (last === events.length) continue;
      last = events.length;
      const recent = events.at(-1);
      if (recent)
        checkpoint(`minerals-${recent.operation.kind}-${recent.status}`);
      if (
        events.some(
          (e) =>
            !e.bodyEvidence.sameLife ||
            (e.operation.kind === "collect_item" && e.status !== "successful"),
        )
      )
        return false;
      const coal = await readInventoryCount(r, bot, "coal", "#ore", "fixture");
      const iron = await readInventoryCount(
        r,
        bot,
        "raw_iron",
        "#ore",
        "fixture",
      );
      checkpoint(`minerals-coal-${coal}-iron-${iron}`);
      if (coal === 1 && iron === 1) {
        const after = await body.observe();
        return (
          slots(after) === 36 &&
          [12, 13].every(
            (x) => client.survey.block({ x, y: 209, z: -15 }) === "air",
          ) &&
          after.self.health === 20
        );
      }
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 207 -18 15 211 -12 air");
    await delay(500);
  }
}

async function ironStackTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  open = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  startMineTrip(store);
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    for (const cmd of [
      "fill 7 207 -21 13 211 -12 stone",
      "fill 8 209 -17 12 209 -13 iron_ore",
      "fill 9 209 -16 11 209 -14 stone",
      "fill 10 208 -15 10 210 -15 air",
      "setblock 10 210 -15 glowstone",
      ...(open
        ? [
            "fill 11 208 -15 12 209 -15 air",
            "setblock 13 209 -15 iron_ore",
            'summon item 12.5 208 -14.5 {Item:{id:"minecraft:raw_iron",count:1},Motion:[0.0d,0.0d,0.0d]}',
          ]
        : []),
      "setblock 10 250 -16 chest",
      "setblock 10 250 -14 crafting_table",
      "setblock 11 250 -15 furnace",
      "tp " + bot + " 10.5 208 -14.5 180 0",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...["iron_sword", "bread 8", "torch 12", "raw_iron 6", "saddle 29"].map(
        (item) => "give " + bot + " " + item,
      ),
    ])
      await r.command(cmd);
    await delay(850);
    const start = await body.observe();
    const raw = () => readInventoryCount(r, bot, "raw_iron", "#ore", "fixture");
    if (
      start.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45).length !==
        34 ||
      (await raw()) !== 6
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // A bare body.execute omits the runtime's terrain and permission
    // checks. Drive the actual planner through pickup and its next cut.
    const from = new Date().toISOString();
    await runtime.start();
    let last = 0;
    let recovered = false;
    for (let tick = 0; tick < 240; tick++) {
      await delay(200);
      const records = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      if (last === records.length) continue;
      const count = await raw();
      const recent = records.slice(last);
      last = records.length;
      const pickups = records.filter(
        (a) => a.operation.kind === "collect_item",
      );
      const digs = records.filter(
        (a) => a.operation.kind === "dig" && a.status === "successful",
      );
      checkpoint(
        "stacks-raw-" +
          String(count) +
          "-cuts-" +
          String(digs.length) +
          "-pickups-" +
          String(pickups.length),
      );
      if (
        records.some((a) => !a.bodyEvidence.sameLife) ||
        pickups.some((a) => a.status !== "successful")
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (!recovered) {
        if (open && digs.length && !pickups.length)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (count < (open ? 7 : 9) || !pickups.length) continue;
        if (open && (digs.length || count !== 7))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        recovered = true;
        checkpoint("stacks-collected-" + String(count));
        continue;
      }
      if (
        !recent.some(
          (a) => a.operation.kind === "dig" && a.status === "successful",
        )
      )
        continue;
      const p = await readServerPosition(r, bot);
      if (!open) {
        // A one-high slit in the face is not a walkable passage.
        await r.command(
          "execute store success score #passage fixture run execute unless block 11 208 -15 stone unless block 11 209 -15 stone unless block 12 209 -15 iron_ore",
        );
        if (
          (await readScore(r, "#passage", "fixture")) !== 1 ||
          p.x < 11 ||
          digs.length < 4
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      if (
        (client.survey.context().stock.raw_iron ?? 0) < (open ? 7 : 9) ||
        count < (open ? 7 : 9)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("stacks-resumed");
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 207 -21 13 211 -12 air");
    await r.command("fill 9 250 -16 11 250 -14 air");
  }
}

async function stowGearTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: "gear" | "tools" | "dirt" | "drops" | "copper" | "saplings" = "gear",
) {
  const wooden = mode === "tools";
  const copper = mode === "copper";
  const drops = mode === "drops" || mode === "saplings";
  const piles: [string, number][] =
    mode === "saplings"
      ? [
          ["birch_sapling", 1],
          ["spruce_sapling", 1],
        ]
      : [
          ["egg", 2],
          ["string", 7],
        ];
  const store = CompanionStore.open(":memory:");
  const p = { x: 10, y: 208, z: -18 };
  try {
    for (const cmd of [
      "fill 7 207 -21 13 207 -12 stone",
      "setblock 10 208 -18 chest",
      "setblock 12 208 -18 crafting_table",
      "tp " + bot + " 10.5 208 -15.5 180 30",
      "clear " + bot,
      "item replace entity " + bot + " armor.legs with netherite_leggings",
      ...(drops || copper
        ? [
            "item replace entity " +
              bot +
              " weapon.mainhand with netherite_pickaxe",
            ...(copper
              ? ["give " + bot + " raw_copper 126"]
              : piles.map(([item, count]) => `give ${bot} ${item} ${count}`)),
          ]
        : mode === "dirt"
          ? [
              "item replace entity " +
                bot +
                " weapon.mainhand with netherite_pickaxe",
              "give " + bot + " dirt 189",
            ]
          : wooden
            ? [
                "item replace entity " +
                  bot +
                  " weapon.mainhand with netherite_pickaxe",
                "give " + bot + " wooden_pickaxe",
                "give " + bot + " wooden_axe",
                "give " + bot + " iron_axe",
              ]
            : ["give " + bot + " netherite_leggings 3"]),
      "give " + bot + (mode === "dirt" ? " saddle 31" : " saddle 32"),
    ])
      await r.command(cmd);
    await delay(650);
    const room = makeRoom(client, store);
    const dispatch: Execute = async (op) => {
      const result = await body.execute(op);
      if (result.status !== "successful")
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      return body.observe();
    };
    const open = await dispatch(
      { kind: "open_window", target: { kind: "block", position: p } },
      "inspect",
    );
    if (!open?.window) throw new SmokeError("WORLD_FIXTURE_FAILED");
    room.noteInspection(p, open);
    await dispatch({ kind: "window_close" }, "close");
    const before = await body.observe();
    const used = (v: typeof before) =>
      v.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45).length;
    if (mode !== "gear") {
      const start = wooden ? 36 : 35;
      if (used(before) !== start) throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (
        mode === "saplings" &&
        (await readInventoryCount(r, bot, "raw_iron", "#kit", "fixture")) !== 0
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (copper) {
        await expectRconSuccess(r, "fill 9 208 -17 11 210 -17 iron_block");
        await delay(350);
        // A no-action preview starts the routine supply cooldown.
        const screened = makeRoom(client, store);
        screened.noteInspection(p, open);
        const hidden = screened.provision(
          await body.observe(),
          () => false,
          "preview",
        );
        if (hidden?.deposit || client.survey.visibleFloor({ ...p, y: p.y + 1 }))
          return false;
        checkpoint("stow-screened");
        await expectRconSuccess(r, "fill 9 208 -17 11 210 -17 air");
        await delay(350);
      }
      for (const remaining of [start - 1, start - 2]) {
        const step = room.provision(await body.observe(), () => false);
        checkpoint("tools-" + (step?.op?.kind ?? "none"));
        if (
          step?.op?.kind !== "open_window" ||
          (copper
            ? step.deposit?.item !== "raw_copper" ||
              step.deposit.count !== (remaining === 34 ? 64 : 62)
            : drops
              ? !piles.some(
                  ([item, count]) =>
                    step.deposit?.item === item && step.deposit.count === count,
                )
              : wooden
                ? !step.deposit?.item.startsWith("wooden_")
                : step.deposit?.item !== "dirt" || step.deposit.count !== 64)
        )
          return false;
        await room.supply(step, dispatch, () => true);
        await delay(250);
        if (used(await body.observe()) !== remaining) return false;
        checkpoint("tools-left-" + String(remaining));
      }
      await r.command(
        copper
          ? 'execute store success score #kit fixture run execute if data block 10 208 -18 {Items:[{id:"minecraft:raw_copper",count:64},{id:"minecraft:raw_copper",count:62}]}'
          : drops
            ? `execute store success score #kit fixture run execute if data block 10 208 -18 {Items:[${piles.map(([item, count]) => `{id:"minecraft:${item}",count:${count}}`).join(",")}]}`
            : wooden
              ? "execute store success score #kit fixture run execute if items block 10 208 -18 container.* wooden_pickaxe if items block 10 208 -18 container.* wooden_axe"
              : 'execute store success score #kit fixture run execute if data block 10 208 -18 {Items:[{Slot:0b,id:"minecraft:dirt",count:64},{Slot:1b,id:"minecraft:dirt",count:64}]}',
      );
      if ((await readScore(r, "#kit", "fixture")) !== 1) return false;
      await r.command("setblock 11 208 -16 iron_ore");
      await delay(350);
      await dispatch(
        { kind: "look", target: { x: 11.5, y: 208.5, z: -15.5 } },
        "view",
      );
      await delay(300);
      const mine = room.provision(await body.observe(), () => false);
      checkpoint("tools-resume-" + (mine?.op?.kind ?? "none"));
      if (mine?.op?.kind !== "dig" || mine.op.position.x !== 11) return false;
      await room.supply(mine, dispatch, () => true);
      await delay(850);
      const next = room.provision(await body.observe(), () => false);
      if (mode === "saplings" && next && "storage" in next) return false;
      if (next?.op?.kind === "collect_item")
        await room.supply(next, dispatch, () => true);
      const end = await body.observe();
      const stock = client.survey.context().stock;
      const later = room.provision(end, () => false);
      checkpoint("tools-iron-" + String(stock.raw_iron ?? 0));
      return (
        used(end) === start - 1 &&
        (await readInventoryCount(r, bot, "raw_iron", "#kit", "fixture")) ===
          1 &&
        stock.netherite_pickaxe === 1 &&
        (copper
          ? !stock.raw_copper
          : drops
            ? piles.every(([item]) => !stock[item])
            : wooden
              ? stock.iron_axe === 1
              : stock.dirt === 61) &&
        !stock.wooden_pickaxe &&
        !stock.wooden_axe &&
        !later?.deposit &&
        !(later && "storage" in later)
      );
    }
    if (
      used(before) !== 35 ||
      before.self.food !== 20 ||
      before.self.health !== 20
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const plan = room.provision(before, () => false);
    checkpoint("stow-" + (plan?.op?.kind ?? "none"));
    if (
      plan?.op?.kind !== "open_window" ||
      plan.deposit?.item !== "netherite_leggings" ||
      plan.deposit.count !== 2
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await room.supply(plan, dispatch, () => true);
    await r.command(
      "execute store result score #kit fixture run execute if items block 10 208 -18 container.* netherite_leggings",
    );
    const after = await body.observe();
    if (
      (await readScore(r, "#kit", "fixture")) !== 2 ||
      used(after) !== 33 ||
      after.self.equipment.legs?.name !== "netherite_leggings" ||
      client.survey.context().stock.netherite_leggings !== 1 ||
      room.provision(after, () => false)?.deposit
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("stow-kept");
    return true;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 207 -21 13 210 -12 air");
  }
}

async function gearTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  double = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    for (const cmd of [
      "fill 7 207 -21 13 207 -12 stone",
      ...(double
        ? [
            "setblock 10 208 -18 chest[facing=north,type=left]",
            "setblock 11 208 -18 chest[facing=north,type=right]",
            "setblock 10 208 -18 chest[facing=north,type=left]",
          ]
        : ["setblock 10 208 -18 chest"]),
      "clear " + bot,
      "tp " + bot + " 10.5 208 -15.5 180 30",
      "item replace entity " +
        bot +
        " armor.head with netherite_helmet[damage=10]",
      "item replace entity " + bot + " armor.chest with iron_chestplate",
      "item replace entity " +
        bot +
        " armor.legs with netherite_leggings[damage=12]",
      "item replace entity " +
        bot +
        " weapon.mainhand with netherite_sword[damage=10]",
      ...[
        "netherite_helmet",
        "netherite_chestplate",
        "netherite_leggings",
        "netherite_boots",
        "netherite_sword",
      ].map(
        (name, i) =>
          "item replace block 10 208 -18 container." +
          String(i) +
          " with " +
          name,
      ),
    ])
      await r.command(cmd);
    await delay(800);
    const initial = (await body.observe()).self.equipment;
    if (
      initial.head?.durability !== 397 ||
      initial.legs?.durability !== 543 ||
      initial.hand?.durability !== 2021 ||
      initial.feet !== null ||
      initial.torso?.name !== "iron_chestplate"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    for (let round = 1; round <= 2; round++) {
      await body.execute({
        kind: "look",
        target: { x: double ? 11 : 10.5, y: 208.5, z: -17.5 },
      });
      if (double) {
        const { blocks } = (await body.observe()).perception;
        if (
          ![10, 11].every(
            (x) =>
              client.survey.chestMate({ x, y: 208, z: -18 })?.x === 21 - x &&
              blocks.some(
                (b) =>
                  b.position.x === x &&
                  b.position.y === 208 &&
                  b.position.z === -18,
              ),
          )
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("gear-pair-visible");
      }
      await runtime.receiveChat(owner, "gear up");
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      const closes = ops.filter(
        (e) => e.operation.kind === "window_close" && e.status === "successful",
      ).length;
      const transfers = ops.filter(
        (e) =>
          e.operation.kind === "window_transfer" && e.status === "successful",
      ).length;
      checkpoint(
        "gear-closed-" + String(closes) + "-moved-" + String(transfers),
      );
      await r.command("scoreboard players set #kit fixture 0");
      await r.command(
        "execute if items block 10 208 -18 container.0 netherite_helmet if items block 10 208 -18 container.2 netherite_leggings if items block 10 208 -18 container.4 netherite_sword if items entity " +
          bot +
          " armor.chest netherite_chestplate if items entity " +
          bot +
          " armor.feet netherite_boots run scoreboard players set #kit fixture 1",
      );
      const after = await body.observe();
      if (
        closes !== round ||
        transfers !== 2 ||
        after.window ||
        after.self.equipment.head?.durability !== 397 ||
        after.self.equipment.legs?.durability !== 543 ||
        (await readScore(r, "#kit", "fixture")) !== 1 ||
        (await readInventoryCount(
          r,
          bot,
          "iron_chestplate",
          "#old",
          "fixture",
        )) !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    checkpoint("gear-reserves");
    return true;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 207 -21 13 210 -12 air");
  }
}

async function ledgeBankTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  blocked: boolean,
  edge = "11.77406112779 207.0615782272 -16.30000001192093",
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "fill 7 206 -24 15 210 -10 stone",
      "fill 8 208 -23 14 209 -11 air",
      "fill 8 207 -18 14 207 -17 water",
      "setblock 12 207 -18 stone",
      "setblock 10 209 -17 stone",
      "setblock 10 209 -16 stone",
      "fill 12 208 -16 14 208 -16 stone",
      "clear " + bot,
      "tp " + bot + " " + edge + " 0 0",
      "summon item 11.5 208 " +
        (blocked ? "-21.5" : "-12.5") +
        ' {Item:{id:"minecraft:raw_iron",count:2},Motion:[0.0d,0.0d,0.0d]}',
    ])
      await r.command(cmd);
    await delay(450);
    const start = await body.observe();
    const first = room.provision(start, () => false);
    if (
      !start.self.inWater ||
      first?.op?.kind !== "move_to" ||
      first.op.position.z !== -15.5 ||
      first.op.position.y !== 208
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("ledge-" + (first.swim ? "swim" : "walk"));
    const from = new Date().toISOString();
    const begin = Date.now();
    // Trigger the cave-in at dispatch, before a delayed test observer
    // could close a bank the player has already crossed.
    let caveIn: Promise<boolean> | undefined;
    const off = body.onEvent((event) => {
      if (!blocked || caveIn || event.type !== "operation_dispatched") return;
      const op = store.snapshot().activeOperation?.operation;
      if (op?.kind === "move_to" && op.position.z === -15.5)
        caveIn = expectRconSuccess(r, "setblock 11 209 -16 stone").then(
          () => true,
          () => false,
        );
    });
    try {
      await runtime.start();
      if (blocked) {
        for (let i = 0; i < 200 && !caveIn; i++) await delay(10);
        if (!(await caveIn)) throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("ledge-blocked");
      }
    } finally {
      off();
    }
    let landed = false;
    let seen = 0;
    while (Date.now() - begin < 13000) {
      await delay(100);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 30,
      }).records;
      const view = await body.observe();
      const pos = view.self.position;
      if (seen !== ops.length) {
        for (const {
          operation,
          bodyEvidence: { after },
          status,
        } of ops.slice(seen))
          checkpoint(
            [
              "edge",
              operation.kind === "move_to"
                ? Math.floor(operation.position.z)
                : operation.kind,
              status,
              after.position && Math.floor(after.position.y),
              after.position && Math.floor(after.position.z),
              after.inWater ? "wet" : "dry",
            ].join("-"),
          );
        seen = ops.length;
      }
      if (
        ops.some((o) => !o.bodyEvidence.sameLife) ||
        view.self.health !== start.self.health
      )
        return false;
      if (
        !landed &&
        !view.self.inWater &&
        pos.y >= 208 &&
        (blocked ? pos.z < -18 : pos.z > -16)
      ) {
        const p = await readServerPosition(r, bot);
        if (p.y < 208 || (blocked ? p.z >= -18 : p.z <= -16)) continue;
        checkpoint("ledge-dry-" + String(Date.now() - begin));
        landed = true;
      }
      if (
        !landed ||
        !ops.some(
          (o) =>
            o.operation.kind === "collect_item" && o.status === "successful",
        )
      )
        continue;
      const moves = ops.filter((o) => o.operation.kind === "move_to");
      const arrival = moves.find(
        (o) =>
          o.status === "successful" &&
          o.bodyEvidence.after.inWater === false &&
          o.operation.kind === "move_to" &&
          (blocked
            ? o.operation.position.z < -18
            : o.operation.position.z === -15.5),
      );
      const iron = await readInventoryCount(
        r,
        bot,
        "raw_iron",
        "#iron",
        "fixture",
      );
      checkpoint("ledge-iron-" + String(iron));
      return (
        !!arrival &&
        ops
          .slice(ops.indexOf(arrival) + 1)
          .some(
            (o) =>
              o.operation.kind === "collect_item" && o.status === "successful",
          ) &&
        (!blocked ||
          (moves.length >= 2 &&
            moves[0]?.operation.kind === "move_to" &&
            moves[0].operation.position.z === -15.5 &&
            moves[0].bodyEvidence.after.inWater === true &&
            moves[0].status !== "successful")) &&
        iron === 2 &&
        !view.self.inWater
      );
    }
    checkpoint("ledge-timeout");
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill 7 206 -24 15 210 -10 air");
  }
}

async function grassBankTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    // Only the east bank has continuous footing. Side exits are closer
    // but require crossing the deeper water next to the starting shelf.
    for (const command of [
      "fill -6 204 -22 17 207 -9 stone",
      "fill -5 205 -21 9 207 -10 water",
      "fill -1 205 -16 9 206 -16 dirt",
      "fill 0 207 -16 9 207 -16 seagrass",
      "clear " + bot,
      "tp " + bot + " 0.5 207 -15.5 -90 0",
      'summon item 13.5 208 -15.5 {Item:{id:"minecraft:raw_iron",count:2},Motion:[0.0d,0.0d,0.0d]}',
    ])
      await r.command(command);
    await delay(1000);
    const start = await body.observe();
    if (
      !start.self.inWater ||
      client.survey.block(cell(start.self.position)) !== "seagrass"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("grass-bank-wet");
    const first = room.provision(start, () => false);
    if (
      !first?.swim ||
      first.op?.kind !== "move_to" ||
      first.op.position.x !== 6.5
    )
      return false;
    checkpoint("grass-bank-route");
    const from = new Date().toISOString();
    await runtime.start();
    let landed = false;
    for (let i = 0; i < 80; i++) {
      await delay(250);
      const view = await body.observe();
      if (
        view.self.health !== start.self.health ||
        (landed && view.self.inWater)
      )
        return false;
      if (view.self.inWater || view.self.position.x < 10) continue;
      const pos = await readServerPosition(r, bot);
      if (pos.y < 208 || pos.x < 10) continue;
      if (!landed) checkpoint("grass-bank-dry");
      landed = true;
      if (
        (await readInventoryCount(r, bot, "raw_iron", "#ore", "fixture")) !== 2
      )
        continue;
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 40,
      }).records;
      if (
        !ops.some(
          (e) =>
            e.operation.kind === "collect_item" && e.status === "successful",
        ) ||
        ops.some((e) => e.operation.kind === "dig")
      )
        continue;
      checkpoint("grass-bank-iron-2");
      return true;
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

async function automaticIronTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const experience = initial(client.survey.context().dimension, Date.now());
  experience.probes = 22;
  experience.result = "回収失敗";
  experience.lastId = "miss";
  store.writeRoom(roomSchema.parse({ experience }));
  const room = makeRoom(client, store);
  // Isolate the fallback path during the provisioner's cooldown.
  Object.defineProperty(room, "provisionDue", { get: () => false });
  const runtime = create(body, owner, store, room);
  const count = (name: string) =>
    readInventoryCount(r, bot, name, "#ore", "fixture");
  try {
    for (const cmd of [
      "fill 4 207 -20 21 207 -11 cobblestone",
      "tp " + bot + " 10.5 208 -15.5 -90 0",
      "clear " + bot,
      "give " + bot + " raw_iron 7",
      'summon item 13.5 208 -15.5 {Item:{id:"minecraft:raw_iron",count:2},Motion:[0.0d,0.0d,0.0d]}',
    ])
      await r.command(cmd);
    await delay(1200);
    const drop = (
      await body.observe()
    ).perception.nearbyDroppedItems?.entities.find(
      (d) => d.droppedItem?.name === "raw_iron",
    );
    if (!drop || (await count("raw_iron")) !== 7)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("auto-start-7");
    await runtime.start();
    let picked = false;
    for (let i = 0; i < 80; i++) {
      await delay(250);
      const outcome = store.snapshot().lastOutcome;
      if (
        outcome?.operation.kind !== "collect_item" ||
        outcome.status !== "successful"
      )
        continue;
      const saved = roomSchema.parse(store.readRoom()).experience;
      if (!picked) {
        if (
          outcome.operation.entityId !== drop.id ||
          outcome.purpose !==
            "Collect one nearby visible dropped item autonomously." ||
          (await count("raw_iron")) !== 9
        )
          return false;
        checkpoint("auto-picked-9");
        if (
          saved?.lastId !== outcome.operationId ||
          saved.incidental !== undefined ||
          saved.progress <= experience.progress ||
          saved.probes !== 0 ||
          saved.sites[0]?.gained !== 2 ||
          !saved.recentIds?.includes("miss")
        )
          return false;
        checkpoint("auto-progress-2");
        picked = true;
        await r.command(
          'summon item 16.5 208 -15.5 {Item:{id:"minecraft:bread",count:3},Motion:[0.0d,0.0d,0.0d]}',
        );
      } else if (
        outcome.operation.entityId !== drop.id &&
        (await count("bread")) === 3
      ) {
        if (
          saved?.sites[0]?.gained !== 2 ||
          saved.lastId === outcome.operationId ||
          (await count("raw_iron")) !== 9
        )
          return false;
        checkpoint("auto-next-bread-3");
        // Drop ore within server pickup range while no collection is pending.
        await r.command(
          "execute at " +
            bot +
            ' run summon item ~ ~ ~ {Item:{id:"minecraft:raw_iron",count:2},Motion:[0.0d,0.0d,0.0d]}',
        );
        await delay(600);
        if (
          (await count("raw_iron")) !== 11 ||
          store.snapshot().lastOutcome?.operationId !== outcome.operationId
        )
          return false;
        checkpoint("passive-iron-11");
        const next = roomSchema.parse(store.readRoom()).experience;
        if (
          !next ||
          next.incidental?.before !== 9 ||
          next.incidental.after !== 11 ||
          next.progress <= saved.progress ||
          next.lastId !== saved.lastId ||
          next.sites[0]?.gained !== 2
        )
          return false;
        checkpoint("passive-progress");
        await r.command(
          'summon item 19.5 208 -15.5 {Item:{id:"minecraft:bread",count:2},Motion:[0.0d,0.0d,0.0d]}',
        );
        for (let j = 0; j < 50; j++) {
          await delay(250);
          if ((await count("bread")) !== 5) continue;
          const last = roomSchema.parse(store.readRoom()).experience;
          if (
            last?.progress !== next.progress ||
            (await count("raw_iron")) !== 11
          )
            return false;
          checkpoint("passive-next-bread-5");
          return true;
        }
        return false;
      }
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

async function restockedChestTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  screened = false,
) {
  const store = CompanionStore.open(":memory:");
  const position = { x: 10, y: 207, z: -15 };
  const mate = { ...position, x: 11 };
  const dimension = client.survey.context().dimension;
  const at = Date.now() - (screened ? 1000 : 3600000);
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: position },
        storageMemory: [
          {
            dimension,
            position,
            mate,
            stock: screened ? { bread: 16, iron_chestplate: 2 } : {},
            space: {},
            at,
          },
        ],
      }),
    );
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "effect give " + bot + " saturation 1 4 true",
      "fill 7 206 -20 14 206 -12 " + (screened ? "iron_block" : "stone"),
      "fill 7 207 -20 14 210 -12 air",
      ...(screened ? ["fill 10 207 -16 10 208 -16 iron_block"] : []),
      "setblock 10 207 -15 chest[facing=north,type=left]",
      "setblock 11 207 -15 chest[facing=north,type=right]",
      "setblock 10 207 -15 chest[facing=north,type=left]",
      "item replace block 11 207 -15 container.0 with bread 16",
      "item replace block 10 207 -15 container.0 with iron_chestplate",
      "item replace block 10 207 -15 container.1 with iron_chestplate",
      "tp " + bot + " 10.5 207 -17.5 0 0",
    ])
      await r.command(cmd);
    await delay(850);
    const room = makeRoom(client, store);
    if (
      client.survey.chestMate(position)?.x !== mate.x ||
      room.observedEmpty(mate, dimension) === screened ||
      client.survey.context().stock.bread
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let opened = 0;
    const run: Execute = async (op) => {
      if (op.kind === "open_window" && op.target.kind === "block") {
        const q = op.target.position;
        await body.execute({
          kind: "look",
          target: { x: q.x + 0.5, y: q.y + 0.5, z: q.z + 0.5 },
        });
      }
      if ((await body.execute(op)).status !== "successful")
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const view = await body.observe();
      if (op.kind === "open_window") {
        if (view.window?.inventoryStart !== 54)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        opened++;
      }
      return view;
    };
    const next = async () => room.provision(await body.observe(), () => false);
    // One inventory check, then a separate transfer for each shortage.
    if (screened) {
      const approach = await next();
      checkpoint("screened-" + (approach?.op?.kind ?? "none"));
      if (approach?.op?.kind !== "move_to")
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await room.supply(approach, run, () => true);
      const actual = await readServerPosition(r, bot);
      if (
        Math.hypot(actual.x - 10.5, actual.z + 17.5) < 0.8 ||
        client.survey.block({ x: 10, y: 207, z: -16 }) !== "iron_block"
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await delay(550);
    }
    for (const expected of [
      ...(screened ? [] : [undefined]),
      "bread",
      "iron_chestplate",
    ]) {
      const step = await next();
      if (!step || !("storage" in step) || step.op?.kind !== "open_window")
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      const trip = step as Trip;
      if (
        trip.deposit ||
        trip.take?.item !== expected ||
        (expected && trip.take?.count !== (expected === "bread" ? 4 : 1))
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("restock-" + (expected ?? "check"));
      await room.supply(step, run, () => true);
      await delay(550);
    }
    const wear = await next();
    if (wear?.op?.kind !== "equip" || wear.op.item !== "iron_chestplate")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await room.supply(wear, run, () => true);
    await delay(550);
    if (!room.provisionDue) throw new SmokeError("MOVE_NOT_CONFIRMED");
    const again = await next();
    const memory = roomSchema.parse(store.readRoom()).storageMemory;
    await r.command(
      'execute store result score #left fixture run data get block 11 207 -15 Items[{id:"minecraft:bread"}].count',
    );
    await r.command(
      "execute store success score #worn fixture if items entity " +
        bot +
        " armor.chest iron_chestplate",
    );
    if (
      opened !== (screened ? 2 : 3) ||
      (again && "storage" in again) ||
      memory?.length !== 1 ||
      !memory[0]?.mate ||
      memory[0].at <= at ||
      memory[0].stock.bread !== 12 ||
      memory[0].stock.iron_chestplate !== 1 ||
      (await readScore(r, "#worn", "fixture")) !== 1 ||
      (await readScore(r, "#left", "fixture")) !== 12 ||
      (await readInventoryCount(r, bot, "bread", "#held", "fixture")) !== 4
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("restocked-double-chest-equipped");
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 206 -20 14 210 -12 air");
  }
}

// The crop lies outside the recovery radius and is not a saved field.
// All supplies are present before dispatch. A blind return loses the meal.
async function recoveryCropTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  mode: boolean | "harvest" | "bone-meal" = false,
) {
  const fertilize = mode === "bone-meal";
  const distant = mode === "bone-meal" ? false : mode;
  const counters = [
    ["mealPickup", "picked_up:minecraft.bone_meal"],
    ["mealApplied", "used:minecraft.bone_meal"],
    ["mealWheat", "picked_up:minecraft.wheat"],
    ["mealBread", "crafted:minecraft.bread"],
    ["mealEaten", "used:minecraft.bread"],
  ] as const;
  const added: string[] = [];
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 12, y: 208, z: -16 };
  const crop = { x: -5, y: 208, z: -16 };
  const anchor = { ...crop, y: crop.y - 1 };
  store.writeRoom(
    roomSchema.parse(
      distant
        ? {
            garden: {
              dimension: client.survey.context().dimension,
              anchor,
              plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z: anchor.z + z })),
            },
          }
        : { landmarks: { home } },
    ),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      ...(distant
        ? [
            "forceload add -10 -20 127 -12",
            "fill -10 207 -20 127 207 -12 grass_block",
          ]
        : ["fill -10 207 -20 18 207 -12 grass_block"]),
      "setblock -5 207 -15 water",
      "setblock -5 207 -16 farmland[moisture=7]",
      fertilize
        ? "setblock -5 208 -16 wheat[age=6]"
        : "setblock -5 208 -16 wheat[age=7]",
      "setblock -2 208 -14 crafting_table",
      "tp " +
        bot +
        (distant === "harvest"
          ? " 120.5 208 -15.5 -90 20"
          : distant
            ? " 122.5 208 -15.5 90 10"
            : " 1.5 208 -15.5 90 10"),
      "clear " + bot,
      "give " + bot + " wheat 2",
      // Replanting should not depend on the random seed yield.
      ...(fertilize ? ["give " + bot + " wheat_seeds 1"] : []),
      ...(distant === "harvest"
        ? [
            "fill 123 208 -16 123 211 -16 birch_log",
            "setblock 123 212 -16 birch_leaves[persistent=true]",
            "give " + bot + " stone_axe",
          ]
        : []),
    ])
      await r.command(cmd);
    await delay(2500);
    const w = client.survey;
    if (distant === "harvest") {
      const root = { x: 123, y: 208, z: -16 };
      await body.execute({
        kind: "look",
        target: { x: 123.5, y: 208.5, z: -15.5 },
      });
      const cut = timberStep(
        w,
        w.context(),
        "採木",
        (p) => key(p) === key(root),
      );
      if (w.context().health !== 20 || cut?.op?.kind !== "dig" || !cut.harvest)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const dispatch: Execute = async (op, _phase, _expected, guard) => {
        const result = await body.execute(
          op,
          undefined,
          true,
          guard ? { confirmDig: guard } : undefined,
        );
        if (result.status !== "successful")
          throw new SmokeError("JOURNEY_INCOMPLETE");
        return body.observe();
      };
      await room.supply(cut, dispatch, () => true);
      await delay(800);
      const preview = async () =>
        room.provision(await body.observe(), () => false, "preview");
      let healthy = await preview();
      if (healthy?.op?.kind === "collect_item") {
        await room.supply(healthy, dispatch, () => true);
        await delay(400);
        healthy = await preview();
      }
      if (
        w.block(root) !== "air" ||
        healthy?.op?.kind !== "dig" ||
        healthy.harvest !== cut.harvest ||
        healthy.expectedBlock !== "birch_log"
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("harvest-would-continue");
    }
    if (fertilize) {
      for (const [name, stat] of counters) {
        await expectRconSuccess(
          r,
          `scoreboard objectives add ${name} minecraft.${stat}`,
        );
        added.push(name);
        await r.command(`scoreboard players set ${bot} ${name} 0`);
        if ((await readScore(r, bot, name)) !== 0)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
      }
      await r.command(
        "execute store success score #unripe fixture run execute if block -5 208 -16 wheat[age=6]",
      );
      if ((await readScore(r, "#unripe", "fixture")) !== 1)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    await r.command("effect give " + bot + " minecraft:hunger 2 180 true");
    await delay(2250);
    await r.command("damage " + bot + " 13 minecraft:generic");
    if (fertilize)
      await r.command(
        'summon item -0.5 208 -15.5 {Item:{id:"minecraft:bone_meal",count:1},Motion:[0.0d,0.0d,0.0d]}',
      );
    await delay(600);
    const start = await body.observe();
    const drop = start.perception.nearbyDroppedItems?.entities.find(
      (d) => d.droppedItem?.name === "bone_meal" && d.droppedItem.count === 1,
    );
    if (
      fertilize &&
      (!drop ||
        w.context().stock.bone_meal ||
        w.context().stock.bread ||
        w.context().stock.wheat_seeds !== 1 ||
        w.cropAge(crop) !== 6)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (
      start.self.health !== 7 ||
      start.self.food !== 16 ||
      w.context().stock.wheat !== 2 ||
      Boolean(distant) === w.foodCrops().some((p) => key(p) === key(crop))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const first = room.provision(start, () => false, "preview");
    checkpoint("crop-first-" + (first?.op?.kind ?? "none"));
    if (fertilize) {
      if (first?.op?.kind !== "collect_item" || first.op.entityId !== drop?.id)
        return false;
    } else if (
      first?.op?.kind !== "move_to" ||
      (distant
        ? first.visitField !== false ||
          first.op.position.x < 99 ||
          first.op.position.x > 117
        : first.expectedBlock !== "wheat")
    )
      return false;
    const from = new Date().toISOString();
    await runtime.start();
    let last = "";
    for (let i = 0; i < (distant ? 240 : 120); i++) {
      await delay(250);
      const c = w.context();
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      const op = ops.at(-1)?.operation.kind;
      if (op && op !== last) {
        checkpoint("crop-" + op);
        last = op;
      }
      if (c.health <= 0 || (c.food < 18 && c.position.x > (distant ? 123 : 3)))
        return false;
      if (
        c.food >= 18 &&
        c.health > 7 &&
        ops.some(
          (e) =>
            e.status === "successful" &&
            e.operation.kind === "dig" &&
            key(e.operation.position) === key(crop),
        ) &&
        ops.some(
          (e) =>
            e.status === "successful" &&
            e.operation.kind === "craft" &&
            e.operation.item === "bread",
        ) &&
        ops.some(
          (e) => e.status === "successful" && e.operation.kind === "consume",
        )
      ) {
        await r.command(
          "execute store result score #meal fixture run data get entity " +
            bot +
            " foodLevel",
        );
        await r.command(
          "execute store result score #healed fixture run data get entity " +
            bot +
            " Health 10",
        );
        if (fertilize) {
          if (ops.some((e) => !e.bodyEvidence.sameLife)) return false;
          const actions = ops
            .filter((e) => e.status === "successful")
            .map((e) => e.operation);
          const order = [
            actions.findIndex(
              (a) => a.kind === "collect_item" && a.entityId === drop?.id,
            ),
            actions.findIndex(
              (a) =>
                a.kind === "use" &&
                a.target.kind === "block" &&
                key(a.target.position) === key(crop),
            ),
            actions.findIndex(
              (a) => a.kind === "dig" && key(a.position) === key(crop),
            ),
            actions.findIndex(
              (a) =>
                a.kind === "place" &&
                a.item === "wheat_seeds" &&
                key(a.position) === key(crop),
            ),
            actions.findIndex((a) => a.kind === "craft" && a.item === "bread"),
            actions.findIndex(
              (a) => a.kind === "consume" && (!a.item || a.item === "bread"),
            ),
          ];
          checkpoint("crop-order-" + order.join("-"));
          if (order.some((n, i) => n <= (order[i - 1] ?? -1))) return false;
          // With random growth disabled, the third grain must come from
          // the treated crop. Counters survive actions between observations.
          for (const [name] of counters) {
            const count = await readScore(r, bot, name);
            checkpoint("crop-" + name + "-" + String(count));
            if (count !== 1) return false;
          }
          await r.command(
            "execute store success score #replanted fixture run execute if block -5 208 -16 wheat[age=0] if block -5 207 -16 farmland",
          );
          if (
            (await readScore(r, "#replanted", "fixture")) !== 1 ||
            (await readInventoryCount(
              r,
              bot,
              "bone_meal",
              "#mealLeft",
              "fixture",
            )) !== 0
          )
            return false;
        }
        const hp = await readScore(r, "#healed", "fixture");
        const fed = await readScore(r, "#meal", "fixture");
        checkpoint("crop-fed-" + String(fed) + "-hp-" + String(hp));
        if (distant === "harvest") {
          await r.command(
            "execute store success score #uncut fixture run execute if block 123 208 -16 air if block 123 209 -16 birch_log if block 123 210 -16 birch_log if block 123 211 -16 birch_log",
          );
          if ((await readScore(r, "#uncut", "fixture")) !== 1) return false;
          checkpoint("harvest-paused");
        }
        if (distant) {
          const at = await readServerPosition(r, bot);
          checkpoint("garden-arrival-" + String(Math.floor(at.x)));
          if (Math.abs(at.x - crop.x) > 8) return false;
        }
        return (
          fed >= 18 &&
          hp > 70 &&
          w.block(crop) === "wheat" &&
          w.cropAge(crop) !== 7
        );
      }
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    for (const name of added)
      await r.command("scoreboard objectives remove " + name);
    if (distant) await r.command("forceload remove -10 -20 127 -12");
  }
}

async function mealReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  source:
    | "bread"
    | "berries"
    | "reserve"
    | "recovering"
    | "choice"
    | "second"
    | "work" = "bread",
) {
  const wild = source !== "bread",
    work = source === "work",
    recovering = source === "recovering",
    reserve = source === "reserve" || recovering,
    second = source === "second",
    held = reserve || source === "choice" || second;
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: wild ? 10 : 16, y: 208, z: -16 },
    anchor = { x: 18, y: 207, z: -16 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      repairs: work
        ? [
            {
              dimension: client.survey.context().dimension,
              position: { x: -6, y: 207, z: -16 },
              at: Date.now(),
              item: "dirt",
              evidence: "design",
            },
          ]
        : [],
      garden: wild
        ? undefined
        : {
            dimension: client.survey.context().dimension,
            anchor,
            plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z: anchor.z + z })),
          },
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "fill -18 207 -20 22 207 -12 cobblestone",
      ...(wild
        ? [
            second
              ? "setblock 0 208 -16 crafting_table"
              : "setblock 1 208 -16 crafting_table",
            ...(work
              ? [
                  "setblock -6 207 -16 air",
                  "setblock -6 206 -16 dirt",
                  "setblock 13 208 -16 chest",
                  "item replace block 13 208 -16 container.0 with bread 5",
                ]
              : reserve
                ? []
                : [
                    "fill 13 207 -18 13 207 -14 grass_block",
                    "fill 13 208 -18 13 208 -14 sweet_berry_bush[age=3]",
                  ]),
          ]
        : [
            "setblock -12 208 -16 chest",
            "setblock -13 208 -16 crafting_table",
          ]),
      "tp " +
        bot +
        (work ? " -2.5 208 -15.5 -90 10" : " 10.5 208 -15.5 -90 10"),
      "clear " + bot,
      ...(work ? ["give " + bot + " dirt 1"] : []),
      ...(held ? ["give " + bot + " rotten_flesh 6"] : []),
      ...(wild
        ? [
            "give " + bot + " iron_ingot 3",
            "give " + bot + " stick 2",
            "give " + bot + " torch 16",
          ]
        : []),
    ])
      await r.command(cmd);
    await delay(2500);
    await r.command(
      "effect give " +
        bot +
        (held
          ? " minecraft:hunger 2 205 true"
          : " minecraft:hunger 2 180 true"),
    );
    await delay(2250);
    await r.command(
      "damage " +
        bot +
        (recovering
          ? " 11 minecraft:generic"
          : held
            ? " 16 minecraft:generic"
            : " 13 minecraft:generic"),
    );
    if (second)
      await r.command(
        'summon item 12.5 208 -15.5 {Item:{id:"minecraft:sweet_berries",count:1},Motion:[0.0d,0.0d,0.0d]}',
      );
    if (!wild)
      await r.command(
        'summon item 16.5 208 -15.5 {Item:{id:"minecraft:bread",count:5},Motion:[0.0d,0.0d,0.0d]}',
      );
    await delay(600);
    const start = await body.observe();
    if (
      (start.self.health ?? 20) >= 12 ||
      (start.self.food ?? 20) >= 18 ||
      (held &&
        (start.self.food !== 15 ||
          start.self.health !== (recovering ? 9 : 4) ||
          client.survey.context().stock.rotten_flesh !== 6)) ||
      (wild
        ? client.survey.ripeBerries().length > 0 === (reserve || work)
        : !start.perception.nearbyDroppedItems?.entities.some(
            (d) => d.droppedItem?.name === "bread",
          ) || !client.survey.baseChests().some((p) => p.x === -12))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (work) {
      const back = room.provision(start, () => false);
      if (!back?.retreat || back.op?.kind !== "move_to") return false;
      await executeRepairStep(room, body, start.dimension, back, "recover");
      const here = client.survey.context();
      if (here.position.x < 8 || here.stock.dirt !== 1 || here.food >= 18)
        return false;
      checkpoint("recover-home-wounded");
    }
    if (!reserve) {
      const first = room.provision(
        work ? await body.observe() : start,
        () => false,
        "preview",
      );
      checkpoint(
        "recover-first-" +
          (first && "storage" in first
            ? "inspect"
            : (first?.op?.kind ?? "none")),
      );
      if (
        work
          ? !(first && "storage" in first)
          : first?.op?.kind !== (wild && !second ? "use" : "collect_item")
      )
        return false;
    } else checkpoint("recover-reserve-start");
    const from = new Date().toISOString();
    await runtime.start();
    let fed = false,
      craftedAtTable = false,
      priorHealth = start.self.health ?? 20,
      injuries = 0;
    let hurtBeforeReserve = false;
    for (let i = 0; i < 120; i++) {
      await delay(250);
      const c = client.survey.context();
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      if (held && c.health <= 0) return false;
      if (held && c.health < priorHealth) {
        if (++injuries > 1) return false;
        if (
          second &&
          fed &&
          c.food === 17 &&
          c.stock.rotten_flesh === 6 &&
          ops.some(
            (e) => e.operation.kind === "use" && e.status === "successful",
          )
        ) {
          hurtBeforeReserve = true;
          checkpoint("recover-hurt-after-fruit");
        }
      }
      priorHealth = c.health;
      if (!fed) {
        if (c.position.x < (work ? 8 : 9) || c.health <= 0) return false;
        if (
          !ops.some(
            (e) => e.operation.kind === "consume" && e.status === "successful",
          )
        )
          continue;
        if (
          (work &&
            !ops.some(
              (e) =>
                e.operation.kind === "window_transfer" &&
                e.operation.item === "bread" &&
                e.operation.direction === "window_to_inventory" &&
                e.status === "successful",
            )) ||
          (!reserve &&
            !work &&
            !ops.some(
              (e) =>
                e.operation.kind === "collect_item" &&
                e.status === "successful",
            )) ||
          (wild &&
            !work &&
            !second &&
            !reserve &&
            !ops.some(
              (e) => e.operation.kind === "use" && e.status === "successful",
            )) ||
          c.food <= (start.self.food ?? 20)
        )
          return false;
        await r.command(
          "execute store result score #meal fixture run data get entity " +
            bot +
            " foodLevel",
        );
        if ((await readScore(r, "#meal", "fixture")) <= (start.self.food ?? 20))
          return false;
        if (
          second &&
          (Math.floor(c.position.x) <= 10 ||
            c.food !== 17 ||
            c.stock.rotten_flesh !== 6 ||
            ops.some((e) => e.operation.kind === "use"))
        )
          return false;
        fed = true;
        checkpoint(second ? "recover-one-berry-17" : "recover-fed");
      }
      // Regeneration may cross the starting health after leaving the table.
      if (
        wild &&
        c.position.x < 4 &&
        ops.some(
          (e) => e.operation.kind === "craft" && e.status === "successful",
        )
      )
        craftedAtTable = true;
      if (
        c.health > (start.self.health ?? 20) &&
        (wild
          ? craftedAtTable
          : c.position.x < -8 &&
            ops.some(
              (e) =>
                e.operation.kind === "open_window" && e.status === "successful",
            ))
      ) {
        if (wild) {
          await r.command(
            "execute store result score #healed fixture run data get entity " +
              bot +
              " Health 10",
          );
          const hp = await readScore(r, "#healed", "fixture");
          if (hp <= 10 * (start.self.health ?? 20)) return false;
          checkpoint(
            "recover-vitals-" +
              String(start.self.food) +
              "-" +
              String(c.food) +
              "-" +
              String(start.self.health) +
              "-" +
              String(hp),
          );
        }
        if (held) {
          await r.command(
            "execute store result score #remaining fixture run clear " +
              bot +
              " rotten_flesh 0",
          );
          const left = await readScore(r, "#remaining", "fixture");
          checkpoint("recover-reserve-left-" + String(left));
          if (
            (left !== 6 && !(left === 5 && (reserve || hurtBeforeReserve))) ||
            (reserve && left !== 5) ||
            (second &&
              (!ops.some(
                (e) => e.operation.kind === "use" && e.status === "successful",
              ) ||
                ops.filter(
                  (e) =>
                    e.operation.kind === "consume" && e.status === "successful",
                ).length < 2)) ||
            (reserve &&
              (ops.filter((e) => e.operation.kind === "consume").length !== 1 ||
                ops.some((e) => e.operation.kind === "collect_item")))
          )
            return false;
        }
        if (
          work &&
          (client.survey.block({ x: -6, y: 207, z: -16 }) !== "air" ||
            c.stock.dirt !== 1)
        )
          return false;
        checkpoint("recover-resumed");
        return true;
      }
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

async function packedTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 10, y: 208, z: -16 },
    anchor = { x: 12, y: 207, z: -16 };
  const dimension = client.survey.context().dimension;
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      garden: {
        dimension,
        anchor,
        plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z: anchor.z + z })),
      },
    }),
  );
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    for (const cmd of [
      "fill 5 207 -22 16 207 -10 stone",
      "setblock 10 208 -18 chest",
      "setblock 10 208 -14 crafting_table",
      "fill 12 207 -16 12 207 -13 farmland[moisture=7]",
      "fill 12 208 -16 12 208 -13 wheat[age=7]",
      "tp " + bot + " 10.5 208 -15.5 -90 30",
      "clear " + bot,
      "item replace entity " + bot + " armor.legs with netherite_leggings",
      "give " + bot + " wheat_seeds 30",
      "give " + bot + " netherite_leggings 5",
      "give " + bot + " saddle 30",
    ])
      await r.command(cmd);
    await delay(2500);
    await r.command("effect give " + bot + " minecraft:hunger 2 180 true");
    await delay(2250);
    await r.command("damage " + bot + " 15 minecraft:generic");
    await r.command(
      'summon item 12.5 208 -15.5 {Item:{id:"minecraft:wheat",count:3},Motion:[0.0d,0.0d,0.0d]}',
    );
    await delay(600);
    const start = await body.observe();
    if (
      start.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45).length !==
        36 ||
      (start.self.health ?? 20) >= 12 ||
      (start.self.food ?? 20) >= 18 ||
      !start.perception.nearbyDroppedItems?.entities.some(
        (d) => d.droppedItem?.name === "wheat",
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("packed-full");
    const from = new Date().toISOString();
    await runtime.start();
    const seen = new Set<string>();
    for (let i = 0; i < 120; i++) {
      await delay(250);
      const c = client.survey.context();
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      for (const entry of ops) {
        const tag = entry.operation.kind + "-" + entry.status;
        if (!seen.has(tag)) {
          seen.add(tag);
          checkpoint("packed-" + tag);
        }
      }
      if (
        ops.some(
          (e) => e.operation.kind === "collect_item" && e.status === "failed",
        ) &&
        !seen.has("window_transfer-successful")
      )
        return false;
      if (c.food <= (start.self.food ?? 20) || !seen.has("consume-successful"))
        continue;
      await r.command(
        "execute store result score #packed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#packed", "fixture");
      await r.command(
        "execute store result score #packed fixture run execute if items block 10 208 -18 container.* netherite_leggings",
      );
      const deposited = await readScore(r, "#packed", "fixture");
      checkpoint("packed-fed");
      return (
        seen.has("window_transfer-successful") &&
        seen.has("craft-successful") &&
        fed > (start.self.food ?? 20) &&
        deposited > 0 &&
        deposited + (c.stock.netherite_leggings ?? 0) === 5 &&
        client.survey.wornArmor().includes("netherite_leggings") &&
        c.stock.saddle === 30
      );
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

// Independent fixtures begin after the long return, with the lower drops
// already tracked. All movement and pickups are performed by the player.
async function salvageTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const dispatch: Execute = async (op, _p, _expected, guard) => {
    const result = await body.execute(
      op,
      undefined,
      true,
      guard ? { confirmDig: guard } : undefined,
    );
    return result.status === "successful" ? body.observe() : null;
  };
  const count = async (item: string) => {
    await r.command(
      "execute store result score #salvage fixture run clear " +
        bot +
        " " +
        item +
        " 0",
    );
    return readScore(r, "#salvage", "fixture");
  };
  // Keep unrelated storage and crops from the common fixture outside survey range.
  for (const blocked of [true, false]) {
    const store = CompanionStore.open(":memory:");
    try {
      const site = { x: 16, y: 202, z: -16 };
      await r.command("clear " + bot);
      await r.command("kill @e[type=item,tag=salvage]");
      await r.command("fill 6 201 -18 18 211 -14 air");
      await r.command(
        "fill 6 201 -18 18 207 -14 " + (blocked ? "bedrock" : "stone"),
      );
      if (blocked) await r.command("fill 15 202 -16 16 204 -16 air");
      else
        for (let i = 1; i <= 6; i++)
          await r.command(`fill ${10 + i} ${208 - i} -17 17 207 -15 air`);
      await r.command("tp " + bot + " 10.5 208 -15.5 -90 45");
      const drop = (coords: string, item: string, n: number) =>
        r.command(
          `summon item ${coords} {Tags:["salvage"],Item:{id:"minecraft:${item}",count:${n}},Motion:[0.0d,0.0d,0.0d]}`,
        );
      await drop("16.5 202 -15.5", "raw_iron", 9);
      await drop(
        blocked ? "15.5 202 -15.5" : "17.5 202 -15.5",
        "iron_pickaxe",
        1,
      );
      if (blocked) await drop("7.5 208 -15.5", "torch", 3);
      await delay(700);
      const start = await body.observe();
      if (
        !["raw_iron", "iron_pickaxe"].every((name) =>
          start.perception.nearbyDroppedItems?.entities.some(
            (d) => d.droppedItem?.name === name,
          ),
        ) ||
        client.survey.context().stock.raw_iron ||
        start.self.health !== 20
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      store.writeRoom(
        roomSchema.parse({
          losses: [
            {
              site,
              dimension: start.dimension,
              at: Date.now() - 60000,
              failed: false,
              carried: ["raw_iron", "iron_pickaxe"],
            },
          ],
        }),
      );
      const room = makeRoom(client, store);
      const first = room.provision(start, () => false);
      if (!first?.op || !("loss" in first))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (
        blocked &&
        (first.op.kind !== "collect_item" ||
          first.op.entityId !==
            start.perception.nearbyDroppedItems?.entities.find(
              (d) => d.droppedItem?.name === "raw_iron",
            )?.id)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint(blocked ? "salvage-closed" : "salvage-stairs");
      await room.supply(first, dispatch, () => true);
      await delay(700);
      const current = await body.observe();
      if (blocked) {
        if (
          !roomSchema.parse(store.readRoom()).losses[0]?.failed ||
          client.survey.context().stock.raw_iron ||
          Math.floor(current.self.position.y) !== 208
        )
          return false;
        checkpoint("salvage-failed-once");
        const other = current.perception.nearbyDroppedItems?.entities.find(
          (d) => d.droppedItem?.name === "iron_pickaxe",
        );
        const torch = current.perception.nearbyDroppedItems?.entities.find(
          (d) => d.droppedItem?.name === "torch",
        );
        const next = room.provision(current, () => false);
        if (!other || !torch) throw new SmokeError("WORLD_FIXTURE_FAILED");
        // A missing pick normally outranks torches. Keep both visible.
        if (next?.op?.kind === "collect_item" && next.op.entityId === other.id)
          checkpoint("salvage-repeat");
        if (
          next?.op?.kind !== "collect_item" ||
          next.op.entityId !== torch.id ||
          !room.contestedPickup(current, other.position)
        )
          return false;
        checkpoint("salvage-replanned");
        await room.supply(next, dispatch, () => true);
        await delay(700);
        if (
          (await count("torch")) !== 3 ||
          (await count("raw_iron")) !== 0 ||
          client.survey.context().stock.torch !== 3
        )
          return false;
        checkpoint("salvage-upper-torches");
      } else {
        if (first.op.kind !== "move_to" || current.self.position.y >= 208)
          return false;
        checkpoint("salvage-descended");
        for (let i = 0; i < 4 && !client.survey.context().stock.raw_iron; i++) {
          const next = room.provision(await body.observe(), () => false);
          if (!next?.op || !("loss" in next)) return false;
          await room.supply(next, dispatch, () => true);
          await delay(700);
        }
        const end = client.survey.context();
        if (
          end.stock.raw_iron !== 9 ||
          end.health !== 20 ||
          Math.floor(end.position.y) !== 202 ||
          (await count("raw_iron")) !== 9
        )
          return false;
        checkpoint("salvage-lower-iron");
      }
    } finally {
      store.close();
    }
  }
  return true;
}

async function nearbySalvageTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const site = { x: 16, y: 208, z: -16 };
  try {
    for (const cmd of [
      "difficulty peaceful",
      "fill 5 207 -19 22 207 -13 stone",
      "clear " + bot,
      "item replace entity " + bot + " armor.chest with iron_chestplate",
      "tp " + bot + " 8.5 208 -15.5 -90 10",
      'summon item 16.5 208 -15.5 {Tags:["nearSalvage"],PickupDelay:32767s,Item:{id:"minecraft:netherite_pickaxe",count:1},Motion:[0.0d,0.0d,0.0d]}',
      'summon item 19.5 208 -15.5 {Tags:["nearSalvage"],Item:{id:"minecraft:diamond_chestplate",count:1},Motion:[0.0d,0.0d,0.0d]}',
    ])
      await r.command(cmd);
    await delay(850);
    const start = await body.observe();
    store.writeRoom(
      roomSchema.parse({
        losses: [
          {
            site,
            dimension: start.dimension,
            at: Date.now() - 30000,
            failed: false,
            carried: ["netherite_pickaxe", "diamond_chestplate"],
          },
        ],
      }),
    );
    const room = makeRoom(client, store);
    const dispatch: Execute = async (op) => {
      const outcome = await body.execute(op, undefined, true);
      checkpoint(`salvage-near-${op.kind}-${outcome.status}`);
      return outcome.status === "successful" ? body.observe() : null;
    };
    const target = (v: typeof start, name: string) =>
      v.perception.nearbyDroppedItems?.entities.find(
        (d) => d.droppedItem?.name === name,
      );
    const pick = target(start, "netherite_pickaxe");
    const first = room.provision(start, () => false);
    if (
      !pick ||
      pick.distance < 6 ||
      !target(start, "diamond_chestplate") ||
      !first ||
      !("loss" in first) ||
      first.op?.kind !== "collect_item" ||
      first.op.entityId !== pick.id
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await room.supply(first, dispatch, () => true);
    await delay(650);
    const near = await body.observe();
    const alternate = target(near, "diamond_chestplate");
    const pos = await readServerPosition(r, bot);
    checkpoint(`salvage-near-arrival-${Math.round(pos.x * 10)}`);
    if (
      !alternate ||
      !target(near, "netherite_pickaxe") ||
      Math.abs(pos.x - 16.5) > 2 ||
      !roomSchema.parse(store.readRoom()).losses[0]?.failed
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const second = room.provision(near, () => false);
    checkpoint("salvage-near-next-" + (second?.op?.kind ?? "none"));
    if (
      !second ||
      second.op?.kind !== "collect_item" ||
      second.op.entityId !== alternate.id
    )
      return false;
    checkpoint("salvage-near-alternate");
    await room.supply(second, dispatch, () => true);
    await delay(600);
    const wear = room.provision(await body.observe(), () => false);
    if (
      !wear ||
      wear.op?.kind !== "equip" ||
      wear.op.item !== "diamond_chestplate"
    )
      return false;
    await room.supply(wear, dispatch, () => true);
    await delay(450);
    const after = await body.observe();
    const next = room.provision(after, () => false);
    if (
      (next && "loss" in next) ||
      next?.op?.kind === "collect_item" ||
      !target(after, "netherite_pickaxe")
    )
      return false;
    const walk = await body.execute({
      kind: "move_to",
      position: { x: 8.5, y: 208, z: -15.5 },
      range: 0.45,
    });
    await r.command(
      "execute store success score #nearGear fixture run execute if items entity " +
        bot +
        " armor.chest diamond_chestplate if entity @e[tag=nearSalvage,type=item]",
    );
    checkpoint("salvage-near-return-" + walk.status);
    return (
      walk.status === "successful" &&
      (await readServerPosition(r, bot)).x < 10 &&
      (await readScore(r, "#nearGear", "fixture")) === 1 &&
      client.survey.context().health === 20
    );
  } finally {
    store.close();
    await r.command("kill @e[type=item,tag=nearSalvage]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 5 207 -19 22 207 -13 air");
    await delay(500);
  }
}

async function burialTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    await r.command("fill 9 87 -17 13 91 -15 stone");
    await r.command("fill 10 88 -16 11 90 -16 air");
    await r.command("setblock 11 88 -16 gravel");
    await r.command("setblock 11 89 -16 gravel");
    await r.command("tp " + bot + " 10.7 88 -15.5");
    await delay(550);
    checkpoint("burial-wall");
    const wall = await body.observe();
    if (wall.self.suffocating !== false || wall.self.health !== 20)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("setblock 11 89 -16 air");
    await r.command("tp " + bot + " 10.96 88 -15.5");
    await r.command("setblock 11 90 -16 gravel");
    await delay(950);
    const trapped = await body.observe();
    checkpoint("burial-fall");
    if (
      (trapped.self.health ?? 20) >= 20 ||
      Math.floor(trapped.self.position.x) !== 10
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("burial-damaged");
    if (!trapped.self.suffocating)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const from = new Date().toISOString();
    await runtime.start();
    checkpoint("burial-start");
    for (let i = 0; i < 36; i++) {
      await delay(100);
      const c = client.survey.context();
      if (c.health <= 9) break;
      if (
        !store
          .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 20 })
          .records.some(
            (a) =>
              a.operation.kind === "dig" &&
              a.status === "successful" &&
              a.purpose === "頭に重なった落下ブロックを除去",
          )
      )
        continue;
      checkpoint("burial-cleared");
      await delay(1250);
      await r.command("scoreboard players set #clearHead fixture 0");
      await r.command(
        "execute if block 11 89 -16 air if block 11 88 -16 gravel run scoreboard players set #clearHead fixture 1",
      );
      const after = await body.observe();
      return (
        (await readScore(r, "#clearHead", "fixture")) === 1 &&
        after.self.suffocating === false &&
        (after.self.health ?? 0) >= c.health &&
        store
          .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 20 })
          .records.filter((a) => a.purpose === "頭に重なった落下ブロックを除去")
          .length === 1
      );
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 9 87 -17 13 91 -15 air");
    await delay(500);
  }
}

// The same four falling blocks and gear in both runs. Opening the west
// corridor is the only change. No assistance during the escape.
async function stackedBurialTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  sealed: boolean,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const w = client.survey;
  const tag = sealed ? "burial-sealed" : "burial-stack";
  const counters = [
    ["stackDeaths", "deathCount"],
    ["stackHarm", "minecraft.custom:minecraft.damage_taken"],
    ["stackMined", "minecraft.mined:minecraft.gravel"],
  ] as const;
  const added: string[] = [];
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#stackHeld", "fixture");
  const check = async (condition: string) => {
    await r.command(
      "execute store success score #stackOk fixture run execute " + condition,
    );
    return (await readScore(r, "#stackOk", "fixture")) === 1;
  };
  const retained = async () =>
    (await readScore(r, bot, "stackDeaths")) === 0 &&
    (await held("raw_iron")) === 7 &&
    (await held("iron_pickaxe")) === 1 &&
    (await held("iron_shovel")) === 1 &&
    (await check("if items entity " + bot + " armor.chest iron_chestplate"));
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty normal",
      "fill 5 87 -17 11 94 -15 stone",
      "fill 10 88 -16 10 93 -16 air",
      ...(sealed ? [] : ["fill 6 88 -16 9 89 -16 air"]),
      "clear " + bot,
      "item replace entity " + bot + " armor.chest with iron_chestplate",
      "item replace entity " + bot + " weapon.mainhand with iron_shovel",
      "give " + bot + " iron_pickaxe",
      "give " + bot + " raw_iron 7",
      "give " + bot + " bread 8",
      "tp " + bot + " 10.5 88 -15.5 180 0",
    ])
      await r.command(cmd);
    for (const [name, criterion] of counters) {
      await expectRconSuccess(
        r,
        "scoreboard objectives add " + name + " " + criterion,
      );
      added.push(name);
      await r.command("scoreboard players set " + bot + " " + name + " 0");
    }
    await delay(550);
    const initial = await body.observe();
    if (
      initial.self.health !== 20 ||
      initial.self.suffocating !== false ||
      !(await retained()) ||
      !(await check("if block 9 89 -16 " + (sealed ? "stone" : "air")))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Leave two empty cells below the column so gravity fills feet and head.
    await r.command("fill 10 90 -16 10 93 -16 gravel");
    await delay(950);
    const trapped = await body.observe();
    if (
      !trapped.self.suffocating ||
      !(await check(
        "if block 10 88 -16 gravel if block 10 89 -16 gravel if block 10 90 -16 gravel if block 10 91 -16 gravel",
      ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let lowest = trapped.self.health ?? 20,
      falls = 0,
      reblocked = 0,
      covered = true,
      clearSince = 0;
    const head = { x: 10, y: 89, z: -16 };
    const from = new Date().toISOString();
    await runtime.start();
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      await delay(50);
      const c = w.context();
      lowest = Math.min(lowest, c.health);
      const column = w.block(head) === "gravel";
      // Count a fresh fall into the old cell separately from a hit on the
      // player. A moving player may still overlap its edge.
      const inside =
        Math.abs(c.position.x - 10.5) < 0.74 &&
        Math.floor(c.position.y + trapped.self.eyeHeight) === 89;
      if (column && !covered) {
        falls++;
        if (inside) reblocked++;
      }
      covered = column;
      if (column && inside) clearSince = 0;
      else if (!clearSince) clearSince = Date.now();
      if (lowest <= 0 || (clearSince && Date.now() - clearSince >= 1400)) break;
    }
    await runtime.shutdown();
    const after = await body.observe();
    const p = cell(await readServerPosition(r, bot));
    const damage = await readScore(r, bot, "stackHarm");
    const mined = await readScore(r, bot, "stackMined");
    const deaths = await readScore(r, bot, "stackDeaths");
    const moved = p.x < 10 && p.x >= 6 && p.y === 88 && p.z === -16;
    const actions = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 60,
    }).records;
    const walks = actions.filter(
      (a) => a.operation.kind === "move_to" && a.status === "successful",
    ).length;
    const digs = actions
      .filter((a) => a.operation.kind === "dig" && a.status === "successful")
      .map((a) => Date.parse(a.observedAt));
    const interrupted = actions.filter(
      (a) =>
        a.operation.kind !== "dig" &&
        Date.parse(a.observedAt) > Math.min(...digs) &&
        Date.parse(a.observedAt) < Math.max(...digs),
    ).length;
    checkpoint(`${tag}-interleaved-${interrupted}`);
    for (const a of actions) {
      const evidence = a.bodyEvidence;
      if (
        (a.operation.kind === "dig" || a.operation.kind === "move_to") &&
        evidence.startedAt &&
        evidence.completedAt
      )
        checkpoint(
          `${tag}-${a.operation.kind}-${a.status}-ms-${Date.parse(evidence.completedAt) - Date.parse(evidence.startedAt)}`,
        );
    }
    checkpoint(
      `${tag}-falls-${falls}-reblocked-${reblocked}-mined-${mined}-walks-${walks}-west-${Number(moved)}`,
    );
    checkpoint(
      `${tag}-damage10-${damage}-minhp10-${Math.round(lowest * 10)}-hp10-${Math.round((after.self.health ?? 0) * 10)}-deaths-${deaths}`,
    );
    if (
      !clearSince ||
      Date.now() - clearSince < 1400 ||
      lowest <= 0 ||
      after.self.suffocating !== false ||
      !(await retained()) ||
      !(await check(
        "as " + bot + " at @s if block ~ ~1 ~ air if block ~ ~-1 ~ stone",
      ))
    )
      return false;
    // Keep the work check independent of the lateral-escape verdict so the
    // previous dig-only implementation can report its outcome too.
    const rock = { x: p.x, y: 89, z: -17 };
    if (!(await check(`if block ${rock.x} 89 -17 stone`))) return false;
    const equip = await body.execute({
      kind: "equip",
      item: "iron_pickaxe",
      destination: "hand",
    });
    const cut =
      equip.status === "successful" &&
      (await body.execute({ kind: "dig", position: rock })).status ===
        "successful";
    await delay(300);
    const worked =
      cut &&
      (await check(`if block ${rock.x} 89 -17 air`)) &&
      (await retained());
    checkpoint(`${tag}-work-${Number(worked)}`);
    return (
      worked &&
      (sealed
        ? interrupted === 0 &&
          mined >= 3 &&
          falls >= 2 &&
          reblocked >= 2 &&
          (await check(
            "if block 10 89 -16 air if block 10 90 -16 air if block 10 91 -16 air",
          ))
        : moved && walks > 0 && reblocked === 0)
    );
  } finally {
    await runtime.shutdown();
    store.close();
    for (const name of added)
      await r.command("scoreboard objectives remove " + name);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 5 87 -17 11 94 -15 air");
    await delay(500);
  }
}

async function lavaTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  step = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    await r.command("fill 9 87 -17 17 90 -15 stone");
    await r.command("fill 10 88 -16 16 89 -16 air");
    for (const [slot, item] of [
      ["head", "helmet"],
      ["chest", "chestplate"],
      ["legs", "leggings"],
      ["feet", "boots"],
    ] as const)
      await r.command(
        "item replace entity " + bot + " armor." + slot + " with iron_" + item,
      );
    await r.command("give " + bot + " bread 4");
    const y = step ? 87 : 88;
    if (step) {
      await r.command("setblock 10 86 -16 stone");
      await r.command("setblock 10 87 -16 air");
    }
    await r.command("tp " + bot + " 10.5 " + String(y) + " -15.5");
    await delay(550);
    const before = client.survey.context();
    if (before.health < 14 || Math.floor(before.position.y) !== y)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await r.command("setblock 10 " + String(y) + " -16 lava");
    if (step) checkpoint("lava-pit-contact");
    await runtime.start();
    for (let i = 0; i < 32; i++) {
      await delay(100);
      const c = client.survey.context();
      if (c.health <= 8) break;
      const moved = store
        .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 20 })
        .records.some(
          (a) =>
            a.operation.kind === "move_to" &&
            a.status === "successful" &&
            a.purpose === "坑道の溶岩から離脱" &&
            (a.bodyEvidence.after.position?.x ?? 0) > 13,
        );
      if (
        process.env.COMPANION_SMOKE_PROGRESS === "1" &&
        (moved || i % 5 === 0)
      )
        process.stdout.write(
          "lava status " +
            [i, c.position.x.toFixed(1), c.health, moved].join(" ") +
            "\n",
        );
      if (!moved || c.position.x < 13 || Math.floor(c.position.y) !== 88)
        continue;
      await r.command("scoreboard players set #dry fixture 0");
      await r.command(
        "execute as " +
          bot +
          " at @s if block ~ ~ ~ air if block ~ ~-1 ~ stone run scoreboard players set #dry fixture 1",
      );
      if ((await readScore(r, "#dry", "fixture")) !== 1) continue;
      // Leave the spill and fire ticks active past the burn duration.
      // Cleanup water must never contribute to the survival result.
      for (let j = 0; j < 36; j++) {
        await delay(500);
        const live = client.survey.context();
        if (
          process.env.COMPANION_SMOKE_PROGRESS === "1" &&
          (j % 4 === 0 ||
            live.health <= 4 ||
            Math.floor(live.position.y) !== 88)
        )
          process.stdout.write(
            "burn " +
              [
                j,
                live.health,
                live.food,
                live.stock.bread,
                Math.floor(live.position.y) === 88,
                Math.floor(live.position.x) - 10,
              ].join(" ") +
              "\n",
          );
        if (live.health <= 4 || Math.floor(live.position.y) !== 88)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      const survived = client.survey.context();
      if (
        (survived.stock.bread ?? 0) >= (before.stock.bread ?? 0) &&
        survived.health < before.health &&
        survived.food < 20
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await r.command("scoreboard players set #alive fixture 0");
      await r.command(
        "execute as " +
          bot +
          " at @s if block ~ ~ ~ air if block ~ ~-1 ~ stone if items entity @s armor.head iron_helmet if items entity @s armor.chest iron_chestplate if items entity @s armor.legs iron_leggings if items entity @s armor.feet iron_boots run scoreboard players set #alive fixture 1",
      );
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        process.stdout.write(
          "lava settled " +
            [survived.health, survived.food, survived.stock.bread].join(" ") +
            "\n",
        );
      return (await readScore(r, "#alive", "fixture")) === 1;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await r.command("fill 10 88 -16 16 88 -16 water");
    await runtime.shutdown();
    store.close();
    await delay(450);
    await r.command("tp " + bot + " 0.5 70 0.5");
    for (const slot of ["head", "chest", "legs", "feet"])
      await r.command(
        "item replace entity " + bot + " armor." + slot + " with air",
      );
    await r.command("clear " + bot + " bread 4");
    await r.command("fill 9 87 -17 17 90 -15 air");
    if (step) await r.command("setblock 10 86 -16 air");
    await delay(550);
  }
}

async function digContactTrial(
  species: "husk" | "creeper",
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const position = { x: 17, y: 71, z: -16 };
  const action = { kind: "dig", position } as const;
  const stop = new AbortController();
  await r.command("tp " + bot + " 15.5 70 -15.5");
  await r.command("setblock 17 71 -16 stone");
  try {
    await delay(600);
    const watchDig = {
      accept: digContact(await body.observe()),
      interrupt: () => {
        stop.abort();
      },
    };
    const pending = body.execute(action, stop.signal, false, { watchDig });
    try {
      await delay(350);
      await expectRconSuccess(
        r,
        `summon ${species} 10.5 70 -15.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["blast_dig"]}`,
      );
      const result = await pending;
      if (
        !stop.signal.aborted ||
        result.status !== "interrupted" ||
        result.recoveryRequired ||
        client.survey.block(position) !== "stone" ||
        !visibleThreats(await body.observe(), owner).some(
          (m) => m.name === species && m.distance <= 6,
        )
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint(species + "-dig-interrupted");
    } finally {
      stop.abort();
      await pending;
      await r.command("kill @e[tag=blast_dig]");
    }
    await delay(1100);
    if (
      (await body.execute(action, undefined, false, { watchDig })).status !==
        "successful" ||
      client.survey.block(position) !== "air"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(species + "-dig-resumed");
    return true;
  } finally {
    await r.command("setblock 17 71 -16 air");
    // Keep the mined drop out of the subsequent recovery trial.
    await r.command("kill @e[type=item,x=17,y=70,z=-16,distance=..4]");
  }
}

async function travelBlastTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const stop = new AbortController();
  try {
    await r.command("tp " + bot + " 15.5 70 -15.5");
    await r.command(
      "item replace entity " + bot + " armor.chest with iron_chestplate",
    );
    await r.command(
      "item replace entity " + bot + " armor.legs with iron_leggings",
    );
    await r.command("give " + bot + " iron_sword");
    await delay(650);
    const watch = travelContact(await body.observe(), owner);
    if (watch(-1, "zombie")) throw new SmokeError("WORLD_FIXTURE_FAILED");
    let seen: number | undefined;
    checkpoint("blast-walk");
    const walking = body.execute(
      { kind: "move_to", position: { x: 31.5, y: 70, z: -15.5 }, range: 0.6 },
      stop.signal,
      false,
      {
        travelContact: watch,
        onTravelThreat: (id) => {
          seen = id;
          stop.abort();
        },
      },
    );
    try {
      for (let i = 0; i < 60 && client.survey.context().position.x < 17; i++)
        await delay(50);
      const x = client.survey.context().position.x;
      if (x < 17 || x >= 22) throw new SmokeError("MOVE_NOT_CONFIRMED");
      checkpoint("blast-enter");
      await expectRconSuccess(
        r,
        'summon creeper 25.5 70 -15.5 {NoAI:1b,PersistenceRequired:1b,Tags:["blast_travel"]}',
      );
      const result = await walking;
      const fresh = await body.observe();
      if (
        result.status !== "interrupted" ||
        !visibleThreats(fresh, owner).some(
          (m) => m.id === seen && m.name === "creeper" && m.distance <= 10,
        ) ||
        fresh.self.position.x >= 25.5
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("blast-interrupted");
    } finally {
      stop.abort();
      await walking;
    }
    return true;
  } finally {
    await r.command("kill @e[tag=blast_travel]");
    for (const item of ["iron_sword", "iron_chestplate", "iron_leggings"])
      await r.command("clear " + bot + " " + item + " 1");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await delay(650);
  }
}

async function cornerContactTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    await r.command("clear " + bot);
    await r.command("fill 14 84 -17 19 87 -15 stone");
    await r.command("fill 15 85 -16 18 86 -16 air");
    await r.command("tp " + bot + " 15.5 85 -15.5");
    await expectRconSuccess(
      r,
      'summon husk 17.5 85 -15.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["corner_fixture"]}',
    );
    await delay(800);
    if (client.survey.wornArmor().length)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("corner-unarmored");
    if (
      !visibleThreats(await body.observe(), owner).some(
        (m) => m.name === "husk" && m.distance < 2.95,
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("corner-contact");
    const from = new Date().toISOString();
    await runtime.start();
    for (let i = 0; i < 35; i++) {
      await delay(150);
      const actions = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 10,
      }).records;
      if (
        !actions.some(
          (a) => a.operation.kind === "attack" && a.status === "successful",
        )
      )
        continue;
      await r.command(
        "execute store result score #corner fixture run data get entity @e[tag=corner_fixture,limit=1] Health",
      );
      const hp = await readScore(r, "#corner", "fixture");
      if (
        hp <= 0 ||
        hp >= 20 ||
        client.survey.context().health <= 0 ||
        actions.some(
          (a) => a.operation.kind === "move_to" || a.operation.kind === "dig",
        )
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("corner-defended");
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=corner_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 14 84 -17 19 87 -15 air");
    await delay(600);
  }
}

async function timberReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const home = { x: 0, y: 70, z: 0 };
  const wood = () =>
    readInventoryCount(r, bot, "birch_log", "#wood", "fixture");
  try {
    for (const cmd of [
      "difficulty normal",
      "time set 22800",
      "weather clear",
      "fill -32 69 -32 32 69 32 grass_block",
      "fill -32 70 -32 32 74 32 air",
      "fill -5 70 -4 5 72 -4 stone_bricks",
      "fill -4 70 2 4 72 2 stone_bricks",
      "fill 1 70 2 1 71 2 air",
      "fill -2 70 -3 -2 72 1 oak_planks",
      "fill -5 73 -4 5 73 2 oak_planks",
      "clear " + bot,
      "tp " + bot + " 15.5 70 7.5",
      "setblock 16 70 7 birch_log",
      "scoreboard objectives add losses deathCount",
      "scoreboard players set " + bot + " losses 0",
      "scoreboard objectives add harm minecraft.custom:minecraft.damage_taken",
      "scoreboard players set " + bot + " harm 0",
      "fill 9 70 9 17 72 9 stone",
    ])
      await r.command(cmd);
    await expectRconSuccess(
      r,
      "summon husk 13.5 70 10.5 {NoAI:1b,PersistenceRequired:1b}",
    );
    const rule = await r.command("gamerule minecraft:advance_time true");
    if (/incorrect|unknown|invalid/i.test(rule))
      await expectRconSuccess(r, "gamerule doDaylightCycle true");
    await delay(700);
    checkpoint("return-wood");
    if (
      (await body.execute({ kind: "dig", position: { x: 16, y: 70, z: 7 } }))
        .status !== "successful"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("return-pickup");
    if (
      (
        await body.execute({
          kind: "move_to",
          position: { x: 16.5, y: 70, z: 7.5 },
          range: 0.45,
        })
      ).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    for (let i = 0; i < 15 && (await wood()) === 0; i++) await delay(100);
    if ((await wood()) !== 1) throw new SmokeError("SERVER_READBACK_MISMATCH");
    room.rememberLandmarks({ home });
    await room.command(
      {
        request: randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "伐採後の巡回",
            priority: 45,
            goal: "",
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "patrol", route: [home, { ...home, x: 4 }] },
          },
        },
      },
      {
        interrupted: () => undefined,
        stopped: () => store.snapshot().stopped,
        stop: async () => store.stop().stopped,
        resume: async () => false,
      },
    );
    for (const x of [0.5, 2.5])
      await expectRconSuccess(
        r,
        `summon zombie ${x} 70 3.5 {IsBaby:0b,PersistenceRequired:1b,Tags:["logging"]}`,
      );
    await expectRconSuccess(
      r,
      "item replace entity @e[tag=logging] weapon.mainhand with minecraft:iron_axe",
    );
    let close = false,
      away = false,
      screen = false;
    const start = Date.now();
    await runtime.start();
    let last = "";
    while (Date.now() - start < 60000) {
      await delay(200);
      const p = await readServerPosition(r, bot);
      const v = await body.observe();
      const seen = visibleThreats(v, owner);
      const mobs = seen.filter((m) => m.name === "zombie");
      const active = store.snapshot().activeOperation;
      const escape =
        !!active?.purpose?.includes("離脱") ||
        active?.purpose === "Protect worksite";
      const patrol =
        active?.purpose?.startsWith("Dashboard mission") &&
        active.operation.kind === "move_to";
      const state = [
        escape
          ? "escape"
          : patrol
            ? "patrol"
            : (active?.operation.kind ?? "none"),
        Math.round(p.x),
        Math.round(p.z),
        mobs.length,
        Math.floor(mobs[0]?.distance ?? 99),
        Math.floor(v.self.health ?? 0),
      ].join("-");
      if (last !== state) {
        last = state;
        checkpoint("return-" + state);
      }
      if (await readScore(r, bot, "losses")) break;
      if (
        !close &&
        patrol &&
        p.x < 14 &&
        !seen.some((m) => m.name === "husk") &&
        client.survey
          .live()
          .entities.some(
            (m) => m.name === "husk" && Math.hypot(m.x - p.x, m.z - p.z) < 5,
          )
      )
        screen = true;
      if (
        screen &&
        mobs.length === 2 &&
        mobs.every(
          (m) =>
            m.position.x > 3 &&
            m.distance < 11 &&
            m.equipment?.mainHand === "iron_axe",
        ) &&
        escape
      )
        close = true;
      if (
        close &&
        escape &&
        mobs.length === 2 &&
        mobs.every((m) => m.distance > 10)
      )
        away = true;
      if (close && patrol && !seen.length && p.x < 6) away = true;
      const job = roomSchema.parse(store.readRoom()).jobs[0];
      if (job?.status === "done" && job.cycles === 1) {
        const damage = await readScore(r, bot, "harm");
        checkpoint(
          "return-result-" +
            [Number(screen), Number(close), Number(away), damage].join("-"),
        );
        if (
          away &&
          !damage &&
          Math.hypot(p.x - 4.5, p.z - 0.5) < 2 &&
          (await wood()) === 1 &&
          v.self.inventory.some((i) => i.name === "birch_log" && i.count === 1)
        )
          return true;
        break;
      }
    }
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

async function pursuitReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  scenario: "armored" | "circuit" | "distant" | "wounded" = "armored",
) {
  const distant = scenario === "distant";
  const wounded = scenario === "wounded";
  const fixed = scenario === "circuit" || distant;
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const e: PursuitEvidence = {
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
  try {
    // A separate control isolates the specified pursuer. The original
    // night scenario keeps natural spawns and identical success checks.
    if (fixed) {
      await r.command("gamerule minecraft:spawn_mobs false");
      await r.command(
        "execute store result score #spawning fixture run gamerule minecraft:spawn_mobs",
      );
      if ((await readScore(r, "#spawning", "fixture")) !== 0)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    await r.command("tp " + bot + (distant ? " 10.5 70 0.5" : " 0.5 70 0.5"));
    await pursuitHome(
      r,
      bot,
      room,
      store,
      runtime,
      e,
      async () => undefined,
      scenario,
    );
    if (distant) return true;
    const view = await body.observe();
    if (
      travelContact(view, owner)(-1, "zombie") !== wounded ||
      !e.patrolFinished ||
      !e.dirtRetained ||
      !e.interruptedBeforeHit
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    return true;
  } finally {
    const label = {
      distant: "distant-return",
      wounded: "wounded-return",
      circuit: "armored-fixed",
      armored: "armored-return",
    }[scenario];
    checkpoint(
      [
        label,
        ...(distant
          ? [Number(e.enemyAdvanced), Number(e.atHome)]
          : [
              Number(e.passedScreen),
              Number(e.interruptedBeforeHit),
              e.nearestContact == null ? 0 : Math.round(e.nearestContact * 10),
            ]),
        e.escapeMoves,
        e.peakDistance,
        e.returnedMs,
        Number(e.patrolFinished),
        ...(distant ? [] : [Number(e.dirtRetained)]),
        e.minHealth,
        e.deaths,
      ].join("-"),
    );
    await runtime.shutdown();
    store.close();
    if (fixed) await r.command("gamerule minecraft:spawn_mobs true");
  }
}

async function visitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    await r.command("fill -20 70 -16 -6 75 -4 air");
    await r.command("fill -20 69 -16 -6 69 -4 stone");
    await r.command("tp " + bot + " -14.5 70 -5.5");
    await delay(600);
    const room = makeRoom(client, store);
    const first = { x: -15, y: 70, z: -14 },
      second = { x: -8, y: 70, z: -14 };
    await room.command(
      {
        request: randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "退避を挟んだ巡回",
            priority: 50,
            goal: "",
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "patrol", route: [first, second] },
          },
        },
      },
      {
        interrupted: () => undefined,
        stopped: () => store.snapshot().stopped,
        stop: async () => store.stop().stopped,
        resume: async () => false,
      },
    );
    const read = () => roomSchema.parse(store.readRoom()).jobs[0];
    // The server position can briefly lag the client action result.
    const at = async (p: Point) => {
      for (let tick = 0; tick < 10; tick++) {
        const q = await readServerPosition(r, bot);
        if (Math.hypot(q.x - p.x - 0.5, q.y - p.y, q.z - p.z - 0.5) <= 1.45)
          return true;
        await delay(100);
      }
      return false;
    };
    const visits: number[] = [];
    const run = async () => {
      const j = room.ready();
      if (!j) throw new SmokeError("JOURNEY_INCOMPLETE");
      await room.run(
        j,
        await body.observe(),
        async (op) => {
          if (op.kind !== "move_to") throw new SmokeError("MOVE_NOT_CONFIRMED");
          visits.push(Math.floor(op.position.x));
          const result = await body.execute(op);
          return result.status === "successful" ? await body.observe() : null;
        },
        () => true,
      );
    };

    await run();
    if (!(await at(first))) throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("visit-arrival-" + String(read()?.cursor));
    // Only the timing of the interruption is scripted. Walk away with the
    // same body, then let the actual scheduler choose the next waypoint.
    const away = { x: -15, y: 70, z: -8 };
    const step = await body.execute({
      kind: "move_to",
      position: { x: -14.5, y: 70, z: -7.5 },
      range: 0.5,
    });
    if (step.status !== "successful" || !(await at(away)))
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await run();
    checkpoint("visit-route-" + visits.join("-"));
    if (
      visits.length !== 2 ||
      visits[0] !== first.x ||
      visits[1] !== second.x ||
      !(await at(second)) ||
      read()?.cursor !== 2
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await run();
    if (read()?.status !== "done" || read()?.cycles !== 1)
      throw new SmokeError("JOURNEY_INCOMPLETE");
    checkpoint("visit-done");
  } finally {
    store.close();
  }
}

// A bend breaks sight, but not the walkable route from the last contact.
// Keep both actors in the same life, with no relocation during the retreat.
async function pinnedMiner(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const from = new Date().toISOString();
  const history = () =>
    store.readOutcomeHistory({ from, to: new Date().toISOString(), limit: 60 })
      .records;
  try {
    for (const cmd of [
      "fill -6 230 -1 2 234 3 stone",
      "fill -5 231 0 0 233 0 air",
      "fill -3 231 2 -3 232 2 air",
      "setblock 1 232 0 iron_ore",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5 -90 0",
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      "give " + bot + " stone_sword",
      "give " + bot + " bread 8",
      "give " + bot + " torch 16",
      'summon husk -4.85 231 0.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["miner_contact_fixture"]}',
    ])
      await r.command(cmd);
    await delay(700);
    const v = await body.observe();
    if (
      !v.perception.nearbyHostiles?.entities.some(
        (m) => m.name === "husk" && m.distance > 5 && m.distance < 6,
      ) ||
      v.self.equipment.hand?.name !== "stone_pickaxe" ||
      client.survey.wornArmor().length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await runtime.start();
    const selector = "@e[tag=miner_contact_fixture,limit=1]";
    let closing = 0,
      hit = false;
    for (let i = 0; i < 150; i++) {
      await delay(80);
      const ops = history();
      if (ops.some((a) => !a.bodyEvidence.sameLife))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (!hit) {
        if (
          ops.some(
            (a) =>
              a.operation.kind === "look_sweep" ||
              a.operation.kind === "dig" ||
              (a.operation.kind === "equip" &&
                a.operation.item === "stone_pickaxe"),
          )
        ) {
          checkpoint("miner-abandoned-defense");
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        if (
          !ops.some(
            (a) =>
              a.status === "successful" &&
              a.operation.kind === "equip" &&
              a.operation.item === "stone_sword",
          )
        )
          continue;
        // Change only the approaching contact, not player position or inventory.
        closing++;
        if (closing === 1 || closing === 4 || closing === 7) {
          const x = closing === 1 ? -4 : closing === 4 ? -3 : -2.25;
          await r.command("tp " + selector + " " + String(x) + " 231 0.5");
          checkpoint("miner-closing-" + String(closing));
        }
        if (
          !ops.some(
            (a) => a.operation.kind === "attack" && a.status === "successful",
          )
        )
          continue;
        await r.command(
          "execute store result score #minerhp fixture run data get entity " +
            selector +
            " Health 10",
        );
        const hp = await readScore(r, "#minerhp", "fixture");
        if (hp <= 0 || hp >= 200 || closing < 7)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("miner-hit-" + String(hp));
        hit = true;
        await r.command("tp " + selector + " -2.5 231 2.5");
      } else if (
        ops.some(
          (a) => a.operation.kind === "dig" && a.status === "successful",
        ) &&
        (await readInventoryCount(
          r,
          bot,
          "raw_iron",
          "#minerore",
          "fixture",
        )) === 1
      ) {
        checkpoint("miner-ore");
        return true;
      }
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=miner_contact_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -6 230 -1 2 234 3 air");
  }
}

async function mealContactTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const from = new Date().toISOString();
  const history = () =>
    store.readOutcomeHistory({ from, to: new Date().toISOString(), limit: 40 })
      .records;
  const bread = () => readInventoryCount(r, bot, "bread", "#loaves", "fixture");
  const food = async () => {
    await r.command(
      "execute store result score #fed fixture run data get entity " +
        bot +
        " foodLevel",
    );
    return readScore(r, "#fed", "fixture");
  };
  try {
    for (const cmd of [
      "fill -4 230 -1 1 233 4 stone",
      "fill -2 231 0 0 232 0 air",
      "fill 0 231 1 0 232 1 air",
      "fill -2 231 3 -2 232 3 air",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    const hungry = await food();
    if (hungry <= 6 || hungry >= 18 || (await bread()) !== 5)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await runtime.start();
    for (
      let i = 0;
      i < 100 && store.snapshot().activeOperation?.operation.kind !== "consume";
      i++
    )
      await delay(40);
    await delay(250);
    if (store.snapshot().activeOperation?.operation.kind !== "consume")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("meal-start-" + String(hungry));
    // Bring a stationary enemy into reach without an attack or damage wake.
    await expectRconSuccess(
      r,
      'summon husk -1.5 231 0.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["meal_contact_fixture"]}',
    );
    let hit = false;
    for (let i = 0; i < 150; i++) {
      await delay(80);
      const ops = history();
      const meal = ops.find(
        (a) => a.operation.kind === "consume" && a.status === "successful",
      );
      if (!hit) {
        if (meal) {
          checkpoint("meal-exposed");
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        if (
          !ops.some(
            (a) => a.operation.kind === "attack" && a.status === "successful",
          )
        )
          continue;
        await r.command(
          "execute store result score #mob fixture run data get entity @e[tag=meal_contact_fixture,limit=1] Health 10",
        );
        const hp = await readScore(r, "#mob", "fixture");
        if (
          hp <= 0 ||
          hp >= 200 ||
          !ops.some(
            (a) => a.operation.kind === "consume" && a.status === "interrupted",
          ) ||
          (await bread()) !== 5 ||
          (await food()) !== hungry
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("meal-push-" + String(hp));
        hit = true;
        await r.command("tp @e[tag=meal_contact_fixture] -1.5 231 3.5");
      } else if (meal) {
        const fed = await food();
        if (
          (await bread()) !== 4 ||
          fed < 19 ||
          ops.some((a) => !a.bodyEvidence.sameLife) ||
          client.survey.context().health !== 20
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("meal-resumed-" + String(fed));
        return true;
      }
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=meal_contact_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -4 230 -1 1 233 4 air");
  }
}

async function blindMealTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  empty = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    for (const cmd of [
      "fill -4 230 -1 3 233 17 stone",
      "fill -3 231 0 2 232 0 air",
      "fill 2 231 0 2 232 16 air",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      empty
        ? 'summon item 2.5 231 12.5 {Tags:["bend_fixture"],Item:{id:"minecraft:bread",count:5},Motion:[0.0d,0.0d,0.0d]}'
        : "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    await expectRconSuccess(
      r,
      'summon husk -1.5 231 0.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["bend_fixture"]}',
    );
    await expectRconSuccess(
      r,
      "damage " +
        bot +
        " 8 minecraft:mob_attack by @e[tag=bend_fixture,limit=1]",
    );
    await delay(500);
    const start = await body.observe();
    const contact = visibleThreats(start, owner).find((m) => m.name === "husk");
    if (
      !contact ||
      (empty && start.self.inventory.length > 0) ||
      contact.distance > 4 ||
      (start.self.food ?? 20) >= 18 ||
      (start.self.health ?? 20) > 13
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const close = body.trackContact?.(contact.id, 7);
    const from = new Date().toISOString();
    checkpoint("bend-contact");
    await runtime.start();
    let screened = false;
    for (let i = 0; i < 160; i++) {
      await delay(100);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 20,
      }).records;
      const legs = ops.filter(
        (a) => a.operation.kind === "move_to" && a.status === "successful",
      );
      if (
        empty &&
        ops.some(
          (o) =>
            o.operation.kind === "collect_item" ||
            (o.operation.kind === "move_to" &&
              o.purpose !== "包囲・復活地点の危険から離脱"),
        ) &&
        legs.filter((o) => o.purpose === "包囲・復活地点の危険から離脱")
          .length < 2
      ) {
        checkpoint("bend-early-supply");
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      if (!screened && legs.length === 1) {
        const view = await body.observe();
        if (visibleThreats(view, owner).length || !close?.())
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("bend-hidden-" + String(Math.floor(view.self.position.z)));
        screened = true;
      }
      if (
        store.snapshot().activeOperation?.operation.kind === "consume" &&
        legs.length < 2
      ) {
        checkpoint("bend-early");
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      const meal = ops.find(
        (a) => a.operation.kind === "consume" && a.status === "successful",
      );
      if (!meal) continue;
      const p = await readServerPosition(r, bot);
      const bread = await readInventoryCount(
        r,
        bot,
        "bread",
        "#loaves",
        "fixture",
      );
      await r.command(
        "execute store result score #fed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#fed", "fixture");
      if (
        !screened ||
        legs.length < 2 ||
        (meal.bodyEvidence.before.position?.z ?? 0) < 10 ||
        p.z < 10 ||
        bread !== 4 ||
        fed < 19 ||
        ops.some((a) => !a.bodyEvidence.sameLife)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (client.survey.context().health <= (start.self.health ?? 20)) continue;
      checkpoint(
        "bend-fed-" +
          String(fed) +
          "-health-" +
          String(Math.floor(client.survey.context().health)),
      );
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=bend_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -4 230 -1 3 233 17 air");
  }
}

// Two scripted hits from stationary mobs isolate cancellation from natural
// attack timing. Paper holds the player at the start of the first retreat,
// then releases them just before the second hit. All walks use real navigation.
// An attack can interrupt eating before a source is visible. Damage is
// injected only during distinct meals, never during the intervening walk.
async function interruptedMealTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  stairs = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const from = new Date().toISOString();
  try {
    for (const cmd of [
      ...(stairs
        ? [
            "fill -1 230 -1 22 255 1 stone",
            ...Array.from(
              { length: 22 },
              (_, x) =>
                "fill " + [x, 231 + x, 0, x, 233 + x, 0].join(" ") + " air",
            ),
          ]
        : ["fill -26 230 -26 26 230 26 stone"]),
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    const start = await body.observe();
    if (
      (start.self.food ?? 20) >= 18 ||
      (start.self.food ?? 0) <= 6 ||
      visibleThreats(start, owner).length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("hit-hunger-" + String(start.self.food));
    await runtime.start();
    let lastId: string | undefined;
    let previous: Point | undefined;
    const hits = 3;
    let count = 0;
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      await delay(60);
      const live = store.snapshot().activeOperation;
      if (live?.operation.kind === "consume" && live.operationId !== lastId) {
        const p = await readServerPosition(r, bot);
        const moved = previous
          ? Math.hypot(p.x - previous.x, p.z - previous.z)
          : 0;
        checkpoint(
          "hit-attempt-" +
            String(count + 1) +
            "-distance-" +
            String(Math.floor(moved)) +
            "-level-" +
            String(Math.floor(p.y)),
        );
        if (previous && (moved < 2 || (stairs && p.y <= previous.y)))
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        previous = p;
        lastId = live.operationId;
        if (count < hits) {
          await delay(350);
          if (store.snapshot().activeOperation?.operationId !== lastId)
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          await expectRconSuccess(r, "damage " + bot + " 2 minecraft:generic");
          count++;
        }
      }
      if (count < hits) continue;
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 40,
      }).records;
      const ate = ops.find(
        (o) => o.operation.kind === "consume" && o.status === "successful",
      );
      if (!ate) continue;
      const health = client.survey.context().health;
      if (health <= (ate.bodyEvidence.before.health ?? 20)) continue;
      const bread = await readInventoryCount(
        r,
        bot,
        "bread",
        "#hitBread",
        "fixture",
      );
      await r.command(
        "execute store result score #hitFed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#hitFed", "fixture");
      const interruptions = ops.filter(
        (o) => o.operation.kind === "consume" && o.status === "interrupted",
      ).length;
      const walks = ops.filter(
        (o) => o.operation.kind === "move_to" && o.status === "successful",
      ).length;
      checkpoint(
        "hit-finish-" +
          [interruptions, walks, bread, fed, Math.floor(health)].join("-"),
      );
      return (
        interruptions === hits &&
        walks >= hits &&
        bread === 4 &&
        fed >= 18 &&
        ops.every((o) => o.bodyEvidence.sameLife)
      );
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command(
      stairs ? "fill -1 230 -1 22 255 1 air" : "fill -26 230 -26 26 230 26 air",
    );
  }
}

async function woundedTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const from = new Date().toISOString();
  const history = () =>
    store.readOutcomeHistory({ from, to: new Date().toISOString(), limit: 40 })
      .records;
  const hit = () =>
    expectRconSuccess(
      r,
      "damage " +
        bot +
        " 3 minecraft:mob_attack by @e[tag=wounded_fixture,limit=1]",
    );
  try {
    for (const cmd of [
      "fill -27 230 -27 27 230 27 stone",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    const hungry = client.survey.context().food;
    if (hungry >= 18) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("wounded-hungry-" + String(hungry));
    await runtime.start();
    for (
      let i = 0;
      i < 100 && store.snapshot().activeOperation?.operation.kind !== "consume";
      i++
    )
      await delay(40);
    if (store.snapshot().activeOperation?.operation.kind !== "consume")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("wounded-eating");
    for (const z of [-0.5, 1.5])
      await expectRconSuccess(
        r,
        "summon husk -2.5 231 " +
          String(z) +
          ' {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["wounded_fixture"]}',
      );
    await hit();
    checkpoint("wounded-hit");
    for (
      let i = 0;
      i < 50 && store.snapshot().activeOperation?.operation.kind !== "move_to";
      i++
    )
      await delay(40);
    const first = store.snapshot().activeOperation;
    const meal = history().find((a) => a.operation.kind === "consume");
    if (
      first?.operation.kind !== "move_to" ||
      meal?.status !== "interrupted" ||
      meal.bodyEvidence.reasonCode === "recovery_required"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("wounded-start");
    const until = Date.now() + 2100;
    while (Date.now() < until) {
      await r.command("tp " + bot + " 0.5 231 0.5");
      await delay(110);
    }
    const here = await readServerPosition(r, bot);
    if (
      Math.hypot(here.x - 0.5, here.z - 0.5) > 1.5 ||
      store.snapshot().activeOperation?.operationId !== first.operationId
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const again = Date.now();
    await hit();
    let turned = false;
    for (let i = 0; i < 100; i++) {
      await delay(50);
      const second = store.snapshot().activeOperation;
      if (
        second?.operation.kind !== "move_to" ||
        second.operationId === first.operationId
      )
        continue;
      const a = first.operation.position,
        b = second.operation.position;
      if (Math.hypot(a.x - b.x, a.z - b.z) < 1.8 || Date.now() - again > 1500)
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      checkpoint("wounded-turn-" + String(Date.now() - again));
      turned = true;
      break;
    }
    if (
      !turned ||
      !history().some(
        (a) =>
          a.operationId === first.operationId && a.status === "interrupted",
      )
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    for (let i = 0; i < 80; i++) {
      await delay(250);
      const ops = history();
      if (
        !ops.some(
          (a) => a.operation.kind === "consume" && a.status === "successful",
        )
      )
        continue;
      const p = await readServerPosition(r, bot);
      await r.command(
        "execute store result score #fed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#fed", "fixture");
      if (
        !ops.some(
          (a) => a.operation.kind === "move_to" && a.status === "successful",
        ) ||
        Math.hypot(p.x + 2.5, p.z - 0.5) < 7 ||
        fed <= hungry ||
        ops.some((a) => !a.bodyEvidence.sameLife) ||
        client.survey.context().health <= 0
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint(
        "wounded-fed-" +
          String(fed) +
          "-distance-" +
          String(Math.floor(Math.hypot(p.x + 2.5, p.z - 0.5))) +
          "-health-" +
          String(Math.floor(client.survey.context().health)),
      );
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=wounded_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -27 230 -27 27 230 27 air");
  }
}

async function endermanTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const target = "@e[tag=ender_fixture,limit=1]";
  const seen = async () =>
    (await body.observe()).perception.nearbyHostiles?.entities.find(
      (e) => e.name === "enderman",
    );
  const ore = () => readInventoryCount(r, bot, "raw_iron", "#ore", "fixture");
  try {
    for (const cmd of [
      "difficulty normal",
      "time set 18000",
      "fill -10 207 -35 30 211 5 stone",
      "fill -9 208 -34 29 210 4 air",
      "setblock 10 211 -15 glowstone",
      "tp " + bot + " 10.5 208 -15.5 -90 30",
      "clear " + bot,
      "effect give " + bot + " instant_health 1 4 true",
      "effect give " + bot + " saturation 1 4 true",
      ...[
        "head with iron_helmet",
        "chest with diamond_chestplate",
        "legs with diamond_leggings",
        "feet with iron_boots",
      ].map(
        (equipment) => "item replace entity " + bot + " armor." + equipment,
      ),
      "item replace entity " + bot + " weapon.mainhand with netherite_pickaxe",
      "give " + bot + " netherite_sword",
      "give " + bot + " bread 4",
      "setblock 11 208 -16 iron_ore",
      'summon enderman 6.5 208 -15.5 {NoAI:1b,PersistenceRequired:1b,Tags:["ender_fixture"]}',
    ])
      await r.command(cmd);
    await delay(650);
    const neutral = client.survey
      .live()
      .entities.find((e) => e.name === "enderman");
    if (!neutral || (await ore())) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const quiet = !neutral.hostile && !(await seen());
    checkpoint(quiet ? "ender-neutral" : "ender-false-alarm");
    const from = new Date().toISOString();
    const history = () =>
      store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
    await runtime.start();
    for (let i = 0; i < 32 && !(await ore()); i++) await delay(200);
    if (
      !(await ore()) ||
      history().some(
        (a) =>
          a.operation.kind === "attack" ||
          a.purpose === "包囲・復活地点の危険から離脱",
      )
    )
      return false;
    checkpoint("ender-mined");
    await r.command("fill 8 208 -19 8 210 -12 stone");
    // Trigger anger behind cover. Only the server fixture provokes the mob.
    await expectRconSuccess(r, "data merge entity " + target + " {NoAI:0b}");
    await expectRconSuccess(
      r,
      "damage " + target + " 1 minecraft:player_attack by " + bot,
    );
    await delay(350);
    if (
      !client.survey
        .live()
        .entities.some((e) => e.number === neutral.number && e.hostile) ||
      (await seen())
    )
      return false;
    checkpoint("ender-occluded");
    await r.command("fill 8 208 -19 8 210 -12 air");
    let angry = false,
      hurt = false,
      hit = false,
      returned = false;
    for (let i = 0; i < 90; i++) {
      await delay(180);
      const hostile = await seen();
      const health = client.survey.context().health;
      if (health <= 0 || history().some((a) => !a.bodyEvidence.sameLife))
        return false;
      if (hostile && hostile.id === neutral.number && !angry) {
        angry = true;
        checkpoint("ender-angry");
      }
      if (health < 20 && !hurt) {
        hurt = true;
        checkpoint("ender-wounded");
      }
      if (
        !returned &&
        (hit ||
          history().some(
            (a) =>
              a.purpose === "包囲・復活地点の危険から離脱" &&
              a.status === "successful",
          ))
      ) {
        await expectRconSuccess(
          r,
          "execute at " + bot + " run tp " + target + " ~-2 ~ ~",
        );
        returned = true;
        checkpoint("ender-recontact");
      }
      if (
        !hit &&
        history().some(
          (a) => a.operation.kind === "attack" && a.status === "successful",
        )
      ) {
        await r.command(
          "execute store result score #hurt fixture run data get entity " +
            target +
            " Health",
        );
        const hp = await readScore(r, "#hurt", "fixture");
        if (hp > 0 && hp < 39) {
          hit = true;
          checkpoint("ender-hit-" + String(hp));
        }
      }
      if (i % 10 === 0)
        checkpoint("ender-health-" + String(Math.floor(health)));
      if (!hit || hostile || !returned) continue;
      await r.command(
        "execute store success score #alive fixture run execute if entity " +
          target,
      );
      if (await readScore(r, "#alive", "fixture")) continue;
      checkpoint("ender-cleared");
      // Picking up a second drop can also collect the iron, without a
      // separate collect_item operation. Require real displacement toward
      // the drop and the server-side inventory change on the same life.
      const position = (await body.observe()).self.position;
      const dropX = position.x + (position.x > 10 ? -2.5 : 2.5);
      const resume = new Date().toISOString();
      if ((await ore()) !== 1) return false;
      await expectRconSuccess(
        r,
        "summon item " +
          [dropX, position.y, position.z].join(" ") +
          ' {Item:{id:"minecraft:raw_iron",count:1},PickupDelay:0s,Motion:[0.0d,0.0d,0.0d]}',
      );
      let approached = false;
      for (let j = 0; j < 60; j++) {
        await delay(200);
        const p = client.survey.context().position,
          count = await ore();
        const distance = Math.hypot(p.x - dropX, p.z - position.z);
        if (distance < 1.6) approached = true;
        const resumed = history().filter(
          (a) =>
            a.bodyEvidence.completedAt !== null &&
            a.bodyEvidence.completedAt >= resume,
        );
        if (resumed.some((a) => !a.bodyEvidence.sameLife)) return false;
        if (j % 15 === 14)
          checkpoint(
            "ender-post-" +
              String(count) +
              "-" +
              String(Math.round(distance)) +
              "-" +
              String(resumed.length) +
              "-" +
              (resumed.at(-1)?.operation.kind ?? "none"),
          );
        const action = resumed.find(
          (a) =>
            (a.operation.kind === "collect_item" ||
              a.operation.kind === "move_to") &&
            a.status === "successful",
        );
        if (count === 2 && approached && action) {
          checkpoint("ender-resumed-" + action.operation.kind);
          return quiet && angry && hurt && client.survey.context().health > 0;
        }
      }
      return false;
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=ender_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -10 207 -35 30 211 5 air");
  }
}

async function chaseTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  single: boolean | "shield" = false,
  species: "husk" | "creeper" = "husk",
  pursuit = false,
  counter: boolean | "repeat" = false,
) {
  const shieldOnly = single === "shield";
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: -2, y: 70, z: 3 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      losses: [
        {
          dimension: client.survey.context().dimension,
          site: { x: 8, y: 70, z: -16 },
          at: Date.now() - 30000,
          failed: false,
          carried:
            pursuit && !counter
              ? ["raw_iron", "iron_chestplate"]
              : ["raw_iron"],
        },
      ],
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    await r.command(single ? "time set 4000" : "time set 12700");
    await r.command("tp " + bot + " 15.5 70 -15.5");
    if (single) {
      // Isolate the ore choice from the separate yard repair fixtures.
      await r.command("fill 4 69 1 6 69 3 grass_block");
      await r.command("fill 7 69 -3 8 69 -3 grass_block");
      await r.command("fill 8 70 -12 18 72 -12 stone");
      await r.command("setblock 18 70 -6 iron_ore");
      await r.command("give " + bot + " stone_pickaxe");
      if (await readInventoryCount(r, bot, "raw_iron", "#ore", "fixture"))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    if (shieldOnly) {
      await r.command(
        "item replace entity " + bot + " weapon.offhand with shield",
      );
      await r.command("give " + bot + " iron_sword");
    }
    // Only the moving pursuit starts with a reclaimed stack. The stationary
    // controls must still reach new ore after they escape without cargo.
    if (pursuit && !counter) await r.command("give " + bot + " raw_iron 1");
    for (const z of single ? [-15.5] : [-16.5, -14.5])
      await expectRconSuccess(
        r,
        `summon ${species} ${pursuit ? 11.75 : 10.5} 70 ${z} {NoAI:1b,PersistenceRequired:1b,Tags:["chase_fixture"]}`,
      );
    await delay(800);
    if (
      client.survey.live().entities.filter((e) => e.name === species).length <
      (single ? 1 : 2)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // The blind iron return would run straight through the pursuit.
    const exposed = await body.observe();
    if (
      shieldOnly &&
      (exposed.self.equipment["off-hand"]?.name !== "shield" ||
        client.survey.wornArmor().length ||
        !client.survey.context().stock.iron_sword ||
        !exposed.perception.nearbyHostiles?.entities.some(
          (e) => e.name === "husk" && e.distance <= 6,
        ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (
      !room.contestedPickup(exposed, { x: 8, y: 70, z: -16 }) ||
      room
        .provision(exposed, () => false, "preview")
        ?.phase.includes("失った原石")
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const from = new Date().toISOString();
    if (pursuit) {
      if (!counter)
        await expectRconSuccess(
          r,
          "data merge entity @e[tag=chase_fixture,limit=1] {NoAI:0b}",
        );
      checkpoint("pursuit-enabled");
      if (counter) {
        // Keep the pursuer in reach after a hit without moving it again.
        if (counter === "repeat")
          await expectRconSuccess(
            r,
            "attribute @e[tag=chase_fixture,limit=1] minecraft:knockback_resistance base set 1",
          );
        // Reset health only after the independent lava survival check.
        await r.command("effect give " + bot + " instant_health 1 4 true");
        await r.command(
          "item replace entity " + bot + " armor.chest with iron_chestplate",
        );
        await r.command(
          "item replace entity " + bot + " armor.legs with iron_leggings",
        );
        await r.command("give " + bot + " iron_sword");
        await delay(350);
      }
    }
    await runtime.start();
    if (counter) {
      await expectRconSuccess(
        r,
        "damage " +
          bot +
          " 2 minecraft:mob_attack by @e[tag=chase_fixture,limit=1]",
      );
      checkpoint("pursuer-hit");
    }
    let returned = false;
    let firstHitHealth: number | undefined;
    for (let i = 0; i < (counter ? 400 : 80); i++) {
      // Reintroduce the same contact before the next escape observation.
      await delay(counter ? 40 : 250);
      const moves = store
        .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 40 })
        .records.filter(
          (a) =>
            a.operation.kind === "move_to" &&
            a.status === "successful" &&
            (!counter || a.purpose === "包囲・復活地点の危険から離脱"),
        )
        .map((a) => a.bodyEvidence.after.position);
      if (
        process.env.COMPANION_SMOKE_PROGRESS === "1" &&
        (i % 8 === 0 || moves.length >= 2)
      )
        process.stdout.write("chase " + JSON.stringify(moves) + "\n");
      if (counter) {
        if (i % 40 === 0 && process.env.COMPANION_SMOKE_PROGRESS === "1") {
          const obs = await body.observe();
          const ops = store.readOutcomeHistory({
            from,
            to: new Date().toISOString(),
            limit: 5,
          }).records;
          process.stdout.write(
            "counter-state " +
              [
                obs.self.health,
                obs.self.equipment.hand?.name,
                obs.perception.nearbyHostiles?.entities.find(
                  (e) => e.name === "husk",
                )?.distance,
                ...ops.map((a) => a.operation.kind + "-" + a.status),
              ].join(" ") +
              "\n",
          );
        }
        if (!moves.length) continue;
        if (!returned) {
          await r.command(
            "execute at " +
              bot +
              " run tp @e[tag=chase_fixture,limit=1] ~-2 ~ ~",
          );
          checkpoint("armored-return");
          returned = true;
          continue;
        }
        const hits = store
          .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 40 })
          .records.filter(
            (a) => a.operation.kind === "attack" && a.status === "successful",
          );
        if (!hits.length) continue;
        if (counter === "repeat" && moves.length > 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (firstHitHealth !== undefined && hits.length < 2) continue;
        await r.command(
          "execute store result score #hurt fixture run data get entity @e[tag=chase_fixture,limit=1] Health",
        );
        const hp = await readScore(r, "#hurt", "fixture");
        if (hp <= 0 || hp >= 20 || client.survey.context().health <= 0)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (counter === "repeat") {
          if (process.env.COMPANION_SMOKE_PROGRESS === "1")
            process.stdout.write("counter-health " + String(hp) + "\n");
          if (firstHitHealth === undefined) {
            firstHitHealth = hp;
            continue;
          }
          if (
            hp >= firstHitHealth ||
            hits.some((h) => !h.bodyEvidence.sameLife)
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint("armored-repeat");
        }
        checkpoint("armored-counter");
        return true;
      }
      const [a, b] = moves;
      if (!a || !b) continue;
      if (shieldOnly || pursuit) {
        const record = z.object({
          outcome: z.object({
            operation: z.object({ kind: z.literal("move_to") }),
            status: z.literal("successful"),
          }),
          melee: z.object({
            species: z.literal("husk"),
            armor: z.literal(0),
            before: z.number().positive().max(6),
            after: z.number(),
            toOrigin: z.number(),
          }),
        });
        const observed = store.recall("move_to", 8).some(({ metadata }) => {
          const contact = record.safeParse(metadata);
          if (!contact.success) return false;
          const { before, after, toOrigin } = contact.data.melee;
          return (
            after > before &&
            (shieldOnly ? Math.abs(toOrigin - before) < 0.1 : toOrigin < before)
          );
        });
        if (!observed) throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint(shieldOnly ? "stationary-contact" : "moving-contact");
      }
      const distance = (p: Point) => Math.hypot(p.x - home.x, p.z - home.z);
      const gap = (p: Point) =>
        Math.min(
          ...(single ? [-15.5] : [-14.5, -16.5]).map((z) =>
            Math.hypot(p.x - 10.5, p.z - z),
          ),
        );
      if (pursuit) {
        const tracked = client.survey
          .live()
          .entities.find((e) => e.name === "husk");
        if (
          !tracked ||
          tracked.x <= 11.75 ||
          a.x < 20 ||
          client.survey.context().health <= 0 ||
          Math.hypot(b.x - tracked.x, b.z - tracked.z) < 7
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-cleared");
        // Stop the loop to compare the same drop before and after the
        // pursuit window, with no other work changing the inventory.
        await runtime.shutdown();
        await r.command("kill @e[tag=chase_fixture]");
        // The ledge comparison requires a single drop. Remove incidental
        // loot from this chase and previous trials before placing the sword.
        await delay(1200);
        await r.command("kill @e[type=item,x=17,y=70,z=-10,distance=..22]");
        // Inside the eight-block loss radius, on the near side of the wall.
        await expectRconSuccess(
          r,
          'summon item 13.5 70 -10.5 {Tags:["return_sword"],Item:{id:"minecraft:iron_sword",count:1},Motion:[0.0d,0.0d,0.0d]}',
        );
        // The dying mob remains tracked briefly after the kill.
        for (let i = 0; i < 24; i++) {
          await delay(100);
          const seen = (await body.observe()).perception;
          if (
            seen.nearbyDroppedItems?.entities.some(
              (e) => e.droppedItem?.name === "iron_sword",
            ) &&
            !seen.nearbyHostiles?.entities.some((e) => e.name === "husk")
          )
            break;
        }
        const clear = await body.observe();
        const sword = clear.perception.nearbyDroppedItems?.entities.find(
          (e) => e.droppedItem?.name === "iron_sword",
        );
        checkpoint(sword ? "sword-seen" : "sword-missing");
        if (
          !sword ||
          clear.perception.nearbyHostiles?.entities.some(
            (e) => e.name === "husk",
          )
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const withdrawn = room.provision(clear, () => false, "preview");
        if (
          !room.contestedPickup(clear, sword.position) ||
          !withdrawn?.retreat ||
          withdrawn.op?.kind !== "move_to" ||
          distance(withdrawn.op.position) >= distance(clear.self.position)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-hold");
        // Only the worn piece matches the recorded loss after this swap.
        await r.command("clear " + bot + " raw_iron 1");
        await r.command(
          "item replace entity " + bot + " armor.chest with iron_chestplate",
        );
        await delay(350);
        const armored = await body.observe();
        const holding = room.provision(armored, () => false, "preview");
        if (
          client.survey.context().stock.raw_iron ||
          client.survey.context().stock.iron_chestplate ||
          !client.survey.wornArmor().includes("iron_chestplate") ||
          !holding?.retreat ||
          holding.op?.kind !== "move_to" ||
          distance(holding.op.position) >= distance(armored.self.position)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-worn-armor");
        await delay(6600);
        const back = armored.self.position;
        await r.command("setblock 17 83 -10 stone");
        await r.command("tp " + bot + " 17.5 84 -9.5");
        await delay(450);
        const ledge = await body.observe();
        const below = ledge.perception.nearbyDroppedItems?.entities.find(
          (e) => e.id === sword.id,
        );
        if (
          !below ||
          ledge.self.position.y - below.position.y < 13 ||
          !room.contestedPickup(ledge, below.position) ||
          room.provision(ledge, () => false, "preview")?.op?.kind ===
            "collect_item"
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-ledge");
        await r.command(`tp ${bot} ${back.x} ${back.y} ${back.z}`);
        await r.command("setblock 17 83 -10 air");
        await delay(450);
        const level = await body.observe();
        // Reuse the actual encounter and two views of the same sword.
        // A separate store keeps the ore-free case independent of the
        // original loss and its in-memory pursuit timer.
        const supplies = CompanionStore.open(":memory:", {
          ownerUsername: owner,
        });
        try {
          const lost = roomSchema.parse(store.readRoom()).losses[0];
          if (!lost) throw new SmokeError("SERVER_READBACK_MISMATCH");
          supplies.writeRoom(
            roomSchema.parse({
              losses: [
                {
                  dimension: lost.dimension,
                  at: lost.at,
                  site: lost.site,
                  failed: false,
                  carried: ["bread", "iron_sword"],
                },
              ],
            }),
          );
          makeRoom(client, supplies).noteContestedLoss(exposed);
          const restored = makeRoom(client, supplies);
          if (
            !restored.contestedPickup(ledge, below.position) ||
            restored.contestedPickup(level, below.position)
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint("pursuit-supplies");
        } finally {
          supplies.close();
        }
        const next = room.provision(level, () => false, "selection");
        checkpoint("pursuit-next-" + (next?.op?.kind ?? "idle"));
        if (next?.op?.kind !== "collect_item" || next.op.entityId !== sword.id)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await room.supply(
          next,
          async (op) => {
            if ((await body.execute(op)).status !== "successful")
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            return body.observe();
          },
          () => true,
        );
        if (
          (await readInventoryCount(
            r,
            bot,
            "iron_sword",
            "#sword",
            "fixture",
          )) !== 1
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-recovered");
        // Simulate the loss event only after the original recovery checks.
        const sampled = makeRoom(client, store);
        sampled.sample();
        sampled.life("死亡", true);
        if (
          !roomSchema
            .parse(store.readRoom())
            .losses[0]?.carried?.includes("iron_chestplate")
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        return true;
      }
      if (
        a.x < 21 ||
        gap(a) < 10 ||
        distance(b) >= distance(a) - 1 ||
        gap(b) <= gap(a)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await r.command("scoreboard players set #turn fixture 0");
      await r.command(
        "execute positioned 22.5 70 -8.5 if entity @a[name=" +
          bot +
          ",distance=..3] run scoreboard players set #turn fixture 1",
      );
      if ((await readScore(r, "#turn", "fixture")) !== 1)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (single) {
        checkpoint("chase-resume-" + species);
        for (let j = 0; j < 84; j++) {
          await delay(250);
          if (!client.survey.context().stock.raw_iron) continue;
          const history = store.readOutcomeHistory({
            from,
            to: new Date().toISOString(),
            limit: 40,
          }).records;
          const cut = history.findIndex(
            ({ operation, status }) =>
              operation.kind === "dig" &&
              operation.position.x === 18 &&
              operation.position.z === -6 &&
              operation.position.y === 70 &&
              status === "successful",
          );
          if (
            cut < 0 ||
            history
              .slice(0, cut)
              .filter(
                (x) =>
                  x.operation.kind === "move_to" && x.status === "successful",
              ).length < 2 ||
            client.survey.context().health <= 0 ||
            client.survey.block({ x: 18, y: 70, z: -6 }) !== "air" ||
            (await readInventoryCount(
              r,
              bot,
              "raw_iron",
              "#ore",
              "fixture",
            )) !== 1
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          if (
            shieldOnly &&
            client.survey.context().health < (exposed.self.health ?? 20)
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint(shieldOnly ? "shield-miner-ore" : "chase-ore-" + species);
          return true;
        }
        throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
      }
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    if (single) {
      await r.command("fill 8 70 -12 18 72 -12 air");
      await r.command("setblock 18 70 -6 air");
      await r.command("fill 4 69 1 6 69 3 air");
      await r.command("fill 7 69 -3 8 69 -3 air");
      await r.command("clear " + bot + " stone_pickaxe 1");
      await r.command("clear " + bot + " raw_iron 1");
    }
    if (shieldOnly) {
      await r.command("clear " + bot + " shield 1");
      await r.command("clear " + bot + " iron_sword 1");
    }
    if (counter) {
      await r.command("clear " + bot + " iron_chestplate 1");
      await r.command("clear " + bot + " iron_leggings 1");
    }
    if (pursuit) {
      if (!counter) await r.command("clear " + bot + " iron_chestplate 1");
      await r.command("kill @e[tag=return_sword]");
      await r.command("clear " + bot + " iron_sword 1");
    }
    await r.command("kill @e[tag=chase_fixture]");
    await r.command("kill @e[type=item,x=8,y=68,z=-20,dx=6,dy=5,dz=9]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await delay(800);
  }
}

// A late overhead obstruction can trap a worker after a previously safe
// fill. Exercise real placement, restore the controller, open one exit,
// then check position and the surrounding blocks on the server.
async function hollowTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const here = { x: -18, y: 70, z: -19 },
    p = { ...here, x: -17 };
  const repair = {
    position: p,
    item: "dirt",
    dimension: "overworld",
    at: Date.now(),
    evidence: "design" as const,
  };
  const state = roomSchema.parse({
    landmarks: { home: here },
    repairs: [repair],
  });
  store.writeRoom(state);
  let room = makeRoom(client, store);
  const run = async (a: Parameters<ControlRoom["supply"]>[0]) => {
    await room.supply(
      a,
      async (op) => {
        if (op.kind === "place" || op.kind === "dig") {
          const { x, y, z } = op.position;
          const look = await body.execute({
            kind: "look",
            target: {
              x: x + 0.5,
              y: y + (op.kind === "place" ? 0 : 0.5),
              z: z + 0.5,
            },
          });
          if (look.status !== "successful")
            throw new SmokeError("WORLD_FIXTURE_FAILED");
        }
        const result = await body.execute(op);
        if (process.env.COMPANION_SMOKE_PROGRESS === "1")
          console.log("exit step", op.kind, result.status);
        if (result.status !== "successful")
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        return body.observe();
      },
      () => true,
    );
    await delay(350);
  };
  try {
    // No mining history. A two-block ledge needs a step and a low ceiling
    // needs a cut. Only movement is requested after the fixture is ready.
    try {
      checkpoint("bridge-counters");
      for (const [name, stat] of [
        ["bridgePlaced", "used"],
        ["bridgePicked", "picked_up"],
      ] as const) {
        await expectRconSuccess(
          r,
          "scoreboard objectives add " +
            name +
            " minecraft." +
            stat +
            ":minecraft.cobblestone",
        );
        await r.command("scoreboard players set " + bot + " " + name + " 0");
        if ((await readScore(r, bot, name)) !== 0)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
      }
      for (const line of [
        "fill -20 79 -20 -11 85 -18 bedrock",
        "fill -19 80 -19 -17 83 -19 air",
        "fill -16 82 -19 -12 83 -19 air",
        "setblock -14 83 -19 stone",
        "setblock -13 81 -19 stone",
        "setblock -12 81 -19 air",
        "setblock -12 80 -19 stone",
        "give " + bot + " cobblestone 2",
        "give " + bot + " stone_pickaxe 1",
        "tp " + bot + " -18.5 80 -18.5",
      ])
        await r.command(line);
      await delay(900);
      const view = client.survey;
      const low = { x: -17, y: 80, z: -19 },
        ceiling = { x: -14, y: 83, z: -19 };
      const blocks = view.context().stock.cobblestone ?? 0;
      if (
        !blocks ||
        view.block(low) !== "air" ||
        view.block(ceiling) !== "stone"
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const count = () =>
        readInventoryCount(r, bot, "cobblestone", "#bridge", "fixture");
      if (blocks !== (await count()))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const stock = async () => {
        // A pickup may fall between RCON reads. Discard torn samples.
        const used = await readScore(r, bot, "bridgePlaced");
        for (let n = 0; n < 3; n++) {
          const picked = await readScore(r, bot, "bridgePicked");
          const held = await count();
          if (
            picked === (await readScore(r, bot, "bridgePicked")) &&
            held === (view.context().stock.cobblestone ?? 0)
          )
            return { used, picked, held };
          await delay(50);
        }
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      };
      checkpoint("terrain-route-start");
      const moved = await body.execute(
        {
          kind: "move_to",
          position: { x: -12.5, y: 82, z: -18.5 },
          range: 0.5,
        },
        undefined,
        true,
        { terrain: () => room.navigation(view.context().dimension) },
      );
      const after = view.context();
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        checkpoint(
          "terrain-route-" +
            moved.status +
            "-" +
            String(Number(view.block(low) === "cobblestone")) +
            "-" +
            String(Number(view.block(ceiling) === "air")),
        );
      if (
        moved.status !== "successful" ||
        view.block(low) !== "cobblestone" ||
        view.block(ceiling) !== "air" ||
        (after.stock.cobblestone ?? 0) > blocks ||
        Math.floor(after.position.y) !== 82 ||
        Math.floor(after.position.x) !== -13
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");

      // Continue from the same landing, using only the remaining supplies.
      const gap = { x: -12, y: 81, z: -19 };
      const branch = { origin: cell(after.position), dx: 1, dz: 0 };
      const memory = initial(after.dimension, Date.now());
      memory.depart = Date.now();
      const step = segment(
        view,
        after,
        branch,
        () => false,
        memory,
        undefined,
        true,
        (after.stock.cobblestone ?? 0) > 0,
      );
      if (step?.kind !== "bridge" || view.block(gap) !== "air")
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const walk = async (p: typeof gap) =>
        body.execute(
          {
            kind: "move_to",
            position: { ...p, x: p.x + 0.5, z: p.z + 0.5 },
            range: 0.6,
          },
          undefined,
          true,
          { terrain: () => room.navigation(after.dimension) },
        );
      checkpoint("bridge-start-stock");
      const landing = await stock();
      checkpoint("gallery-bridge");
      const forward = await walk(step.p);
      const end = view.context();
      const fail = (stage: string): never => {
        checkpoint(stage);
        throw new SmokeError("BRIDGE_NOT_CONFIRMED");
      };
      const onBridge = async () => {
        await r.command(
          "execute store success score #bridgeFloor fixture run execute if block -12 81 -19 cobblestone",
        );
        return (
          view.block(gap) === "cobblestone" &&
          (await readScore(r, "#bridgeFloor", "fixture")) === 1
        );
      };
      checkpoint("bridge-end-stock");
      const crossing = await stock();
      checkpoint("bridge-position");
      const arrived =
        key(cell(end.position)) === key(step.p) &&
        key(cell(await readServerPosition(r, bot))) === key(step.p);
      checkpoint("bridge-floor");
      const mismatch = bridgeMismatch(blocks, landing, crossing, {
        moved: forward.status === "successful",
        arrived,
        floor: await onBridge(),
      });
      if (mismatch) fail(mismatch);
      checkpoint(
        crossing.picked === 0
          ? "bridge-no-pickup"
          : landing.picked === 1
            ? "bridge-early-pickup"
            : "bridge-late-pickup",
      );
      if (!recordPassageWalk(memory, branch, after, end, step.p))
        fail("bridge-record");
      const back = retrace(view, end, memory, () => false);
      if (!back || key(back) !== key(branch.origin))
        return fail("bridge-retrace");
      checkpoint("bridge-return-move");
      if ((await walk(back)).status !== "successful")
        fail("bridge-return-move");
      checkpoint("bridge-return-position");
      if (
        key(cell(view.context().position)) !== key(branch.origin) ||
        key(cell(await readServerPosition(r, bot))) !== key(branch.origin)
      )
        fail("bridge-return-position");
      checkpoint("bridge-return-floor");
      if (!(await onBridge())) fail("bridge-return-floor");
      checkpoint("gallery-bridge-return");
    } finally {
      await r.command("scoreboard objectives remove bridgePicked");
      await r.command("scoreboard objectives remove bridgePlaced");
      await r.command("tp " + bot + " 0.5 70 0.5");
      await r.command("clear " + bot);
      await r.command("fill -20 79 -20 -11 85 -18 air");
      await r.command("kill @e[type=item,x=-20,y=79,z=-20,dx=10,dy=7,dz=3]");
      await delay(600);
    }
    for (const line of [
      "time set 3500",
      "fill -19 70 -20 -19 71 -18 dirt",
      "setblock -18 70 -20 grass_block",
      "setblock -18 70 -18 dirt",
      "give " + bot + " dirt",
      "tp " + bot + " -17.5 70 -18.5",
    ])
      await r.command(line);
    await delay(650);
    // Use the job selected from the reloaded queue. A hand-built copy
    // cannot retire that entry when the placement is acknowledged.
    const patch = room.provision(await body.observe(), () => false);
    if (
      !patch ||
      !("repair" in patch) ||
      patch.op?.kind !== "place" ||
      key(patch.op.position) !== key(p) ||
      patch.op.item !== "dirt"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await run(patch);
    const repaired = roomSchema.parse(store.readRoom());
    if (
      client.survey.block(p) !== "dirt" ||
      !repaired.lastSoilRepair ||
      key(repaired.lastSoilRepair.position) !== key(p) ||
      repaired.repairs.some((q) => key(q.position) === key(p))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("escape-repair-retired");
    await r.command("setblock -18 72 -19 cobblestone_wall");
    await r.command("setblock -17 70 -19 grass_block");
    await delay(500);
    room = makeRoom(client, store);
    for (const kind of ["dig", "move_to"]) {
      const a = room.provision(await body.observe(), () => false);
      if (!a?.reopen || a.op?.kind !== kind)
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await run(a);
      if (
        roomSchema
          .parse(store.readRoom())
          .repairs.some((q) => key(q.position) === key(p))
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log("exit step readback");
    // A deliberate escape opening must not become a fresh repair on reload.
    room = makeRoom(client, store);
    const next = room.provision(await body.observe(), () => false);
    const stateAfterExit = roomSchema.parse(store.readRoom());
    const retired =
      !stateAfterExit.lastSoilRepair &&
      !stateAfterExit.repairs.some((q) => key(q.position) === key(p));
    await verifyExit(r, bot, retired);
    if (
      next?.reopen ||
      (next &&
        "repair" in next &&
        key((next as RepairWork).repair.position) === key(p)) ||
      (next?.op?.kind === "place" && key(next.op.position) === key(p))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("escape-open");
    return true;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -19 70 -20 -17 72 -18 air");
    await r.command("kill @e[type=item,x=-20,y=69,z=-21,dx=5,dy=4,dz=5]");
    await delay(500);
  }
}

// Only fixed checkpoint names reach the verification output, never RCON
// replies. Keep the last one even if the aggregate has not been created.
function checkpoint(stage: string) {
  process.stdout.write("ordeal-stage " + stage + "\n");
}

async function reserveFaceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const home = { x: -2, y: 208, z: -18 },
    bed = { x: -1, y: 208, z: -20 };
  const landing = { x: 18, y: 190, z: -18 };
  try {
    await r.command("difficulty peaceful");
    await r.command("time set 3000");
    await r.command("clear " + bot);
    await r.command("fill -4 207 -21 0 207 -16 stone");
    await r.command("setblock -2 208 -18 chest");
    await r.command(
      "setblock -1 208 -19 red_bed[facing=north,part=foot] strict",
    );
    await r.command(
      "setblock -1 208 -20 red_bed[facing=north,part=head] strict",
    );
    for (let i = 1; i <= 18; i++) {
      await r.command(`fill ${i} ${205 - i} -19 ${i} ${207 - i} -17 stone`);
      if (i % 6 === 0) await r.command(`setblock ${i} ${208 - i} -18 torch`);
    }
    await r.command("fill 19 186 -20 26 194 -16 stone");
    await r.command("tp " + bot + " 0.5 208 -17.5 -90 25");
    for (const [slot, item] of [
      ["weapon.mainhand", "netherite_pickaxe"],
      ["weapon.offhand", "shield"],
      ["armor.head", "iron_helmet"],
      ["armor.chest", "iron_chestplate"],
      ["armor.legs", "iron_leggings"],
      ["armor.feet", "iron_boots"],
    ]) {
      await r.command(`item replace entity ${bot} ${slot} with ${item}`);
    }
    for (const item of [
      "bread 24",
      "torch 128",
      "stick 8",
      "oak_planks 24",
      "coal 8",
      "iron_sword",
      "netherite_axe",
      "netherite_shovel",
      "iron_hoe",
      "raw_iron 9",
      "iron_ingot 4",
      "iron_block 8",
    ])
      await r.command("give " + bot + " " + item);
    await delay(1000);
    const dimension = w.context().dimension;
    const experience = initial(dimension, Date.now());
    experience.depart = Date.now();
    experience.alarm = "無収穫の調査が継続";
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home, bed },
        experience,
        storageMemory: [
          { position: home, dimension, at: Date.now(), stock: {}, space: {} },
        ],
      }),
    );
    const room = makeRoom(client, store);
    let calls = 0;
    const run = async (step: Parameters<ControlRoom["supply"]>[0]) => {
      const before = calls;
      await room.supply(
        step,
        async (action, _phase, _expected, confirmDig) => {
          calls++;
          const operationId = randomUUID();
          store.save({
            activeOperation: {
              operationId,
              operation: action,
              expectedOutcome: step.phase,
            },
          });
          const result = await body.execute(
            action,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          );
          checkpoint("reserve-" + action.kind + "-" + result.status);
          if (result.status !== "successful")
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          store.recordOutcome(
            {
              operationId,
              operation: result.operation,
              status: result.status,
              summary: step.phase,
            },
            result,
          );
          return body.observe();
        },
        () => true,
      );
      await delay(420);
      return calls > before;
    };
    // Seed only the approach. The room must observe the actual arrival
    // and choose every operation from the landing onwards.
    if (
      !(await run({
        survey: landing,
        restartFrom: home,
        stairSteps: 18,
        returning: false,
        phase: "survey",
        op: {
          kind: "move_to",
          position: { x: 18.5, y: 190, z: -17.5 },
          range: 0.45,
        },
      }))
    )
      return false;
    if (key(cell(await readServerPosition(r, bot))) !== key(landing))
      return false;
    const tread = { x: 19, y: 189, z: -18 };
    const nextFace = { x: 20, y: 190, z: -18 };
    let advanced = false;
    for (let i = 0; i < 14; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      checkpoint("reserve-pick-" + (step?.op?.kind ?? "none"));
      if (!step?.op) return false;
      if (advanced) {
        if (step.op.kind !== "dig" || key(step.op.position) !== key(nextFace))
          return false;
        await r.command(
          "execute store success score #reserve fixture run execute if block 20 190 -18 stone",
        );
        if ((await readScore(r, "#reserve", "fixture")) !== 1) return false;
      }
      if (!(await run(step))) {
        checkpoint("reserve-not-issued");
        return false;
      }
      const p = cell(await readServerPosition(r, bot));
      if (!advanced) {
        if (step.op.kind === "move_to")
          advanced =
            key(p) === key(tread) &&
            !!roomSchema.parse(store.readRoom()).experience?.passage?.walked;
        continue;
      }
      if (key(p) !== key(tread)) return false;
      await r.command(
        "execute store success score #reserve fixture run execute if block 18 190 -18 torch if block 18 189 -18 stone if block 19 188 -18 stone if block 19 189 -18 air if block 19 190 -18 air if block 19 191 -18 air if block 19 192 -18 air if block 20 190 -18 air",
      );
      if ((await readScore(r, "#reserve", "fixture")) === 1) {
        checkpoint("reserve-advanced");
        return true;
      }
    }
    return false;
  } finally {
    store.close();
  }
}

// Long U-shaped walk to a 52-step descent. The fifth approach ends on
// the lowest marker. The next light is down a level corridor, not a slope.
async function continuedStairTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const home = { x: 0, y: 208, z: -18 };
  const tread = (x: number) => ({ x, y: home.y - x, z: home.z });
  const recent = Array.from({ length: 12 }, (_, i) => ({
    ...home,
    x: -20 - i,
  }));
  const trip = new Prospect();
  const store = CompanionStore.open(":memory:");
  try {
    await r.command("difficulty peaceful");
    await r.command("time set 3000");
    await r.command("clear " + bot);
    await r.command("fill -3 207 -20 0 207 -16 stone");
    for (let i = 1; i <= 42; i++) {
      await r.command(`fill ${i} ${206 - i} -19 ${i} ${207 - i} -17 stone`);
      if (i % 6 === 0) await r.command(`setblock ${i} ${208 - i} -18 torch`);
    }
    await r.command("fill 43 165 -19 46 165 -17 stone");
    await r.command("fill 43 166 -18 44 166 -18 iron_ore");
    await r.command("tp " + bot + " 0.5 208 -17.5 -90 20");
    await r.command(
      "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
    );
    for (const item of [
      "bread 12",
      "torch 32",
      "iron_sword",
      "stone_axe",
      "oak_planks 8",
      "stick 8",
      "shield",
    ])
      await r.command("give " + bot + " " + item);
    await delay(1000);
    const count = () =>
      readInventoryCount(r, bot, "raw_iron", "#deepOre", "fixture");
    if ((await count()) !== 0) return false;
    // Split the approach at genuine service stops. Only the first five
    // stops are supplied, the lower landing must be found independently.
    for (let i = 1; i <= 6; i++) {
      const leg = trip.plan(
        w,
        w.context(),
        home,
        () => false,
        recent,
        undefined,
        true,
        undefined,
        i <= 5 ? tread(6 * i) : undefined,
      );
      if (!leg?.stairSteps || leg.returning || leg.op?.kind !== "move_to") {
        checkpoint("deep-stop-" + String(i));
        return false;
      }
      const result = await body.execute(leg.op);
      let p = cell(await readServerPosition(r, bot));
      for (let tick = 0; tick < 10 && key(p) !== key(leg.survey); tick++) {
        await delay(100);
        p = cell(await readServerPosition(r, bot));
      }
      checkpoint(
        `deep-${i}-${result.status}-${p.x}-y-${p.y}-target-${leg.survey.x}`,
      );
      if (
        result.status !== "successful" ||
        key(p) !== key(leg.survey) ||
        key(p) !== key(tread(i <= 5 ? i * 6 : 42))
      )
        return false;
      trip.recordResult(leg, true, recent);
    }
    store.writeRoom(
      roomSchema.parse({ landmarks: { home }, prospect: recent }),
    );
    const room = makeRoom(client, store);
    let cuts = 0;
    for (let i = 0; i < 10; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      checkpoint("deep-work-" + (step?.op?.kind ?? "none"));
      if (!step?.op) return false;
      await room.supply(
        step,
        async (action, _phase, _expected, confirmDig) => {
          if (action.kind === "dig" && w.block(action.position) !== "iron_ore")
            return null;
          const result = await body.execute(
            action,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          );
          if (result.status !== "successful") return null;
          if (action.kind === "dig") cuts++;
          return body.observe();
        },
        () => true,
      );
      await delay(500);
      const collected = await count();
      if (cuts === 2 && collected === 2) {
        await r.command(
          "execute store success score #deepOre fixture run execute if block 43 166 -18 air if block 44 166 -18 air",
        );
        checkpoint("deep-iron-" + String(collected));
        return (await readScore(r, "#deepOre", "fixture")) === 1;
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function longStairTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const home = { x: 0, y: 170, z: -18 };
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -15 - i,
    y: 170,
    z: 4,
  }));
  const trip = new Prospect(),
    w = client.survey;
  const store = CompanionStore.open(":memory:");
  store.writeRoom(roomSchema.parse({ landmarks: { home } }));
  const room = makeRoom(client, store);
  try {
    checkpoint("long-approach");
    await r.command("time set 16000");
    await r.command("minecraft:weather rain 12000");
    // An inaccessible drop remains on the stairs through both crossings.
    await r.command(
      'summon item 39.5 125 -3.5 {Tags:["lower_ore"],PickupDelay:32767s,Item:{id:"minecraft:raw_iron",count:1},Motion:[0.0d,0.0d,0.0d]}',
    );
    await r.command(
      "item replace entity " +
        bot +
        " weapon.mainhand with stone_pickaxe[damage=130]",
    );
    // One last use, plus two spares. Equip a spare for a higher minimum,
    // then resume the old tool for ordinary one-block work.
    await r.command(
      "item replace entity " +
        bot +
        " inventory.0 with stone_pickaxe[damage=119]",
    );
    await r.command(
      "item replace entity " +
        bot +
        " inventory.1 with stone_pickaxe[damage=118]",
    );
    for (const stack of [
      "bread 8",
      "torch 24",
      "raw_iron 2",
      "iron_sword",
      "stone_axe",
      "stick 6",
      "oak_planks 4",
    ])
      await r.command("give " + bot + " " + stack);
    await r.command(
      "item replace entity " + bot + " weapon.offhand with shield",
    );
    await r.command("tp " + bot + " 0.5 170 -17.5 90 0");
    await delay(800);
    const rainyNight = async () => {
      const c = w.context();
      return (
        c.tick >= 12541 &&
        c.tick <= 23458 &&
        c.rain &&
        !w.thunderstorm() &&
        (await body.observe()).time.raining
      );
    };
    for (let i = 0; i < 60 && !(await rainyNight()); i++) await delay(100);
    if (!(await rainyNight())) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("rainy-night-approach");
    let used = 0;
    for (let leg = 1; leg <= 7; leg++) {
      const step = trip.plan(
        w,
        w.context(),
        home,
        () => false,
        recent,
        undefined,
        true,
      );
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        process.stdout.write(
          "long-step " +
            JSON.stringify([
              leg,
              step?.survey.x,
              step?.survey.y,
              step?.stairSteps,
              step?.gallery,
              step?.returning,
              w.context().food,
            ]) +
            "\n",
        );
      if (!step || step.op?.kind !== "move_to")
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (leg <= 5) {
        if (!step.stairSteps || step.returning || step.gallery)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        used += step.stairSteps;
      } else if (leg === 6) {
        if (
          !step.gallery ||
          step.survey.x !== 58 ||
          used + Math.ceil(58 - w.context().position.x) > 150
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
      } else if (!step.returning || !step.via)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      let moved = false;
      if (leg === 7) {
        await room.supply(
          step,
          async (op) => {
            moved = (await body.execute(op)).status === "successful";
            return moved ? body.observe() : null;
          },
          () => true,
        );
      } else moved = (await body.execute(step.op)).status === "successful";
      const p = w.context().position;
      if (
        !moved ||
        Math.hypot(
          Math.floor(p.x) - step.survey.x,
          Math.floor(p.y) - step.survey.y,
          Math.floor(p.z) - step.survey.z,
        ) > step.op.range
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      trip.recordResult(step, true, recent);
      if (leg === 6) {
        await r.command("scoreboard players set #long fixture 0");
        await r.command(
          "execute positioned 58.5 118 -3.5 if entity @a[name=" +
            bot +
            ",distance=..2] if block 54 116 -4 iron_ore if block 54 117 -4 stone run scoreboard players set #long fixture 1",
        );
        if ((await readScore(r, "#long", "fixture")) !== 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("wall-visible");
        const x = Math.floor(p.x);
        await r.command("fill 54 118 -3 61 120 0 stone");
        await delay(550);
        const face = () => trip.sampleWall(w, w.context(), () => false);
        const exp = initial(w.context().dimension, 1);
        for (let i = 0; i < 26; i++)
          detect(exp, 1 + 7300 * i, "探索待ち", "", true);
        checkpoint("idle-reconnect");
        const idleStore = CompanionStore.open(":memory:");
        try {
          const stale = initial(w.context().dimension, Date.now() - 900001);
          stale.last = Date.now() - 5000;
          idleStore.writeRoom(roomSchema.parse({ experience: stale }));
          const observed = await body.observe();
          makeRoom(client, idleStore).provision(
            observed,
            () => false,
            "preview",
          );
          const switched = roomSchema.parse(idleStore.readRoom()).experience;
          if (switched?.alarm !== "鉄の工程が15分停滞" || !switched.switched)
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          const reopened = makeRoom(client, idleStore);
          reopened.provision(await body.observe(), () => false, "preview");
          if (
            reopened.decisions[0]?.review?.alarm !== switched.alarm ||
            roomSchema.parse(idleStore.readRoom()).experience?.switched !==
              switched.switched
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
        } finally {
          idleStore.close();
        }
        const branch = { origin: cell(p), dx: 0, dz: 1 };
        const probe = () => segment(w, w.context(), branch, () => false, exp);
        const candidate = probe();
        if (
          !exp.alarm ||
          candidate?.kind !== "dig" ||
          candidate.p.z !== -3 ||
          candidate.p.y !== 119
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("wall-nearest");
        const first = face();
        if (
          first?.position.x !== x ||
          first.position.y !== 119 ||
          first.position.z !== -3
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const ore = { x, y: 119, z: -2 };
        const sees = () => w.ironSites().some((q) => key(q) === key(ore));
        await r.command("setblock " + String(x) + " 119 -2 iron_ore");
        await delay(400);
        checkpoint("wall-hidden");
        const next = face();
        const blocked: string[] = [];
        if (
          !next ||
          key(probe()?.p ?? home) !== key(candidate.p) ||
          segment(
            w,
            w.context(),
            branch,
            (q) => q.z === -3,
            exp,
            (reason) => blocked.push(reason),
          ) ||
          blocked.length !== 1 ||
          blocked[0] !== "次の掘進区間が保護範囲" ||
          key(next.position) !== key(first.position) ||
          sees() ||
          trip.sampleWall(w, w.context(), (q) => q.z === -3)?.position.z ===
            -3 ||
          trip.sampleWall(w, w.context(), () => true)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("wall-pick");
        const hand = (await body.observe()).self.equipment.hand;
        if (
          !(await rainyNight()) ||
          hand?.name !== "stone_pickaxe" ||
          hand.durability !== 1
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const change = await body.execute(
          { kind: "equip", item: "stone_pickaxe", destination: "hand" },
          undefined,
          true,
          { minimumDurability: 13 },
        );
        if (
          change.status !== "successful" ||
          change.after?.self.equipment.hand?.durability !== 13
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        const resume = () =>
          body.execute(
            { kind: "equip", item: "stone_pickaxe", destination: "hand" },
            undefined,
            true,
            { minimumDurability: 1 },
          );
        const last = await resume();
        if (
          last.status !== "successful" ||
          last.after?.self.equipment.hand?.durability !== 1
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await body.execute({
          kind: "look",
          target: { x: x + 0.5, y: 119.5, z: -2.5 },
        });
        const result = await body.execute({
          kind: "dig",
          position: first.position,
        });
        trip.recordSample(result.status === "successful");
        await delay(500);
        await r.command("scoreboard players set #wall fixture 0");
        await r.command(
          "execute if block " +
            String(x) +
            " 119 -3 air if block " +
            String(x) +
            " 118 -3 stone if block " +
            String(x) +
            " 119 -2 iron_ore store result score #wall fixture run clear " +
            bot +
            " stone_pickaxe 0",
        );
        if (
          result.status !== "successful" ||
          w.context().stock.stone_pickaxe !== 2 ||
          !sees() ||
          (await readScore(r, "#wall", "fixture")) !== 2
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("wall-exposed");
        const spare = await resume();
        if (
          spare.status !== "successful" ||
          spare.after?.self.equipment.hand?.durability !== 12
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        const adjacent = { x: x + 1, y: 119, z: -3 };
        const continued = await body.execute({
          kind: "dig",
          position: adjacent,
        });
        await delay(450);
        await r.command("scoreboard players set #continued fixture 0");
        await r.command(
          "execute if block " +
            String(adjacent.x) +
            " 119 -3 air if items entity " +
            bot +
            " weapon.mainhand stone_pickaxe[damage=120] store result score #continued fixture run clear " +
            bot +
            " stone_pickaxe[damage=118] 0",
        );
        if (
          continued.status !== "successful" ||
          (await readScore(r, "#continued", "fixture")) !== 1
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("wall-continued");
      }
    }
    if (w.context().position.y < 121)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("long-ascent");
    const view = await body.observe();
    const c = w.context();
    const lower = view.perception.nearbyDroppedItems?.entities.find(
      (e) =>
        e.droppedItem?.name === "raw_iron" &&
        e.distance <= 24 &&
        e.position.y <= c.position.y - 8,
    );
    if (!lower || c.stock.raw_iron !== 2)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("lower-ore-visible");
    const onward = room.provision(view, () => false);
    checkpoint("lower-ore-route-" + (onward?.op?.kind ?? "idle"));
    if (
      !room.decisions[0]?.checks.some(
        (check) => check.detail === "階下の原料・携行分の持ち帰りを優先",
      ) ||
      onward?.op?.kind !== "move_to" ||
      onward.op.position.y <= c.position.y
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    if (
      (await body.execute(onward.op)).status !== "successful" ||
      w.context().position.y <= c.position.y
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #cargo fixture 0");
    await r.command(
      "execute if entity @e[type=item,tag=lower_ore] store result score #cargo fixture run clear " +
        bot +
        " raw_iron 0",
    );
    if (
      !(await rainyNight()) ||
      (await readScore(r, "#cargo", "fixture")) !== 2
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("ore-carried-up");
  } finally {
    store.close();
    await r.command("weather clear");
    await r.command("kill @e[type=item,tag=lower_ore]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -34 168 -20 1 174 -2 air");
    await r.command("fill -7 116 -5 60 174 -3 air");
    await r.command("fill 54 118 -3 61 120 0 air");
    await r.command("kill @e[type=item,x=53,y=116,z=-6,dx=10,dy=6,dz=7]");
    await r.command("clear " + bot);
  }
}
// A second circuit starts over forty blocks from the same staircase.
// Walk the outgoing and return legs before timing the real rest interval.
async function restedDescent(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  alternate: boolean | "surface" = false,
) {
  const w = client.survey;
  const home = { x: -42, y: 99, z: -18 };
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -42,
    y: 99,
    z: 12 + i,
  }));
  const trip = new Prospect();
  const walk = async (step: ReturnType<Prospect["plan"]>) => {
    if (!step || step.op?.kind !== "move_to")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const result = await body.execute(step.op);
    const p = w.context().position;
    if (
      result.status !== "successful" ||
      Math.hypot(
        Math.floor(p.x) - step.survey.x,
        Math.floor(p.y) - step.survey.y,
        Math.floor(p.z) - step.survey.z,
      ) > step.op.range
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordResult(step, true, recent);
  };
  try {
    checkpoint("rested-out");
    for (const cmd of [
      "fill -44 98 -19 -1 98 -17 stone",
      "fill -1 99 -18 -1 101 -18 air",
      "time set 1500",
      "tp " + bot + " -41.5 99 -17.5 -90 0",
    ])
      await r.command(cmd);
    await delay(800);
    await walk(trip.plan(w, w.context(), home, () => false, recent));
    checkpoint("rested-back");
    // No second sector available. Only the return to base remains open.
    const back = trip.plan(
      w,
      w.context(),
      home,
      (p) => p.x !== home.x || p.z !== home.z,
      recent,
    );
    if (!back?.returning) throw new SmokeError("WORLD_FIXTURE_FAILED");
    await walk(back);
    const fresh = (memory?: ReturnType<typeof initial>) =>
      trip.reconsider(
        w,
        w.context(),
        home,
        () => false,
        recent,
        () => true,
        true,
        undefined,
        false,
        memory,
      );
    if (fresh()) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("rested-wait");
    const resume = Date.now() + 20100;
    if (alternate === "surface") {
      // No soil or eligible landing on the remaining ledge. The only
      // way out is a narrow spur between the usual surface bearings.
      await r.command("fill -37 99 -19 -37 101 -17 bedrock");
      checkpoint(
        "surface-at-" +
          [
            w.context().position.x,
            w.context().position.y,
            w.context().position.z,
          ]
            .map(Math.floor)
            .join("-"),
      );
      await r.command("fill -42 98 -43 -42 98 -20 cobblestone");
      const pending = initial(w.context().dimension, Date.now());
      pending.surfacePending = true;
      pending.until = trip.resumeAt;
      await delay(Math.max(500, resume - Date.now()));
      for (let i = 0; i < 3; i++)
        if (fresh(pending)) throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("surface-wait");
      await r.command("setblock -42 98 -44 dirt");
      await delay(500);
      if (fresh(pending)?.survey.z !== -44)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("surface-reserved");
      // Keep the world and the clock, remove the underground handoff.
      delete pending.surfacePending;
      pending.until = 0;
      const site = fresh(pending);
      checkpoint(
        "surface-connected-" +
          String(!!site) +
          "-" +
          String(w.block({ x: -42, y: 98, z: -44 }) === "dirt"),
      );
      if (
        !site?.restartFrom ||
        site.survey.x !== -42 ||
        site.survey.z !== -44 ||
        !trip.localWork(Date.now(), w.context().dimension)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (fresh(pending)?.survey.z !== -44)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await walk(site);
      const p = await readServerPosition(r, bot);
      if (
        p.z > -42 ||
        trip.localWork(Date.now(), w.context().dimension) ||
        recent.at(-1)?.z !== -44
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("surface-arrived");
      const homeward = trip.plan(
        w,
        w.context(),
        home,
        (p) => p.x !== home.x || p.z !== home.z,
        recent,
      );
      if (!homeward?.returning) throw new SmokeError("WORLD_FIXTURE_FAILED");
      await walk(homeward);
      if ((await readServerPosition(r, bot)).z < -21)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("surface-returned");
      return;
    }
    // A side approach closes after it has been selected. Its failure must
    // not hold the independent, lit stair until the full rest expires.
    await r.command("fill -42 98 -28 -42 98 -20 cobblestone");
    await r.command("setblock -42 98 -28 andesite");
    await delay(400);
    const inspect = () =>
      trip.inspect(
        w,
        w.context(),
        home,
        (p) => p.x > -40,
        recent,
        true,
        false,
        () => true,
        undefined,
      );
    const side = inspect();
    if (side?.op?.kind !== "move_to" || side.inspection.z !== -28)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("fill -44 99 -30 -40 102 -26 bedrock");
    await delay(400);
    if ((await body.execute(side.op)).status !== "failed")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordInspection(side.inspection, false, w, undefined);
    checkpoint("rested-side-missed");
    // Return from a partial approach without restarting the rest timer.
    // Reopen the side so it is the recorded miss that excludes it.
    if (
      back.op?.kind !== "move_to" ||
      (await body.execute(back.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("fill -44 99 -30 -40 102 -26 air");
    await delay(400);
    const alternative = inspect();
    if (
      alternative?.inspection.z === -28 ||
      recent.some((p) => key(p) === key(side.inspection))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await delay(Math.max(1, resume - Date.now()));
    const first = fresh();
    if (!first) checkpoint("rested-stalled");
    if (!first?.restartFrom || first.survey.x <= -20 || first.survey.x >= 0)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Replay a completed surface inspection beside the first leg. Only
    // that memory differs. The target of this trip lies down the stairs.
    const memory = initial(w.context().dimension, Date.now());
    const site = { ...first.survey, z: -17 };
    if (site.y !== home.y || w.block({ ...site, y: site.y - 1 }) !== "stone")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    memory.inspections = [{ ...site, ground: "stone", at: Date.now() }];
    checkpoint("rested-inspected");
    let through = fresh(memory);
    if (!through?.stairStart || key(through.survey) !== key(first.survey))
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    if (alternate) {
      // A second, deeper stair opens to the north. Congestion closes its
      // first destination after selection. Return under our own power.
      await r.command("fill -24 99 -19 -21 102 -17 bedrock");
      for (let d = 1; d <= 18; d++) {
        const z = -20 - d,
          y = 99 - d;
        await r.command(`fill -42 ${y - 1} ${z} -42 99 ${z} air`);
        await r.command(`setblock -42 ${y - 1} ${z} stone`);
        if (d % 6 === 0) await r.command(`setblock -42 ${y} ${z} torch`);
      }
      await delay(700);
      checkpoint("other-stair-open");
      const north = fresh(memory);
      checkpoint(
        "other-stair-choice-" +
          [
            north?.survey.x,
            north?.survey.y,
            north?.survey.z,
            Number(north?.stairStart ?? false),
            Number(w.block({ x: -42, y: 81, z: -38 }) === "torch"),
            Number(
              surfaceRoutes(
                w,
                w.context().position,
                () => false,
              )({ x: -42, y: 81, z: -38 }),
            ),
          ].join("-"),
      );
      if (
        !north?.stairStart ||
        north.op?.kind !== "move_to" ||
        north.survey.z > -34
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      // The test platform is suspended over the flat world. Prevent the
      // navigator from digging underneath the obstruction into the void.
      await r.command("fill -47 97 -24 -31 103 -12 bedrock outline");
      await r.command("fill -44 80 -40 -40 101 -22 bedrock");
      await delay(400);
      checkpoint("other-stair-blocked");
      const failed = await body.execute(north.op);
      const after = w.context().position;
      checkpoint(
        "other-stair-outcome-" +
          [
            failed.status,
            Math.floor(after.x),
            Math.floor(after.y),
            Math.floor(after.z),
          ].join("-"),
      );
      if (failed.status !== "failed")
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      trip.recordResult(north, false, recent);
      const until = Date.now() + 20100;
      if (fresh(memory) || recent.some((p) => key(p) === key(north.survey)))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("other-stair-return");
      if ((await body.execute(back.op)).status !== "successful")
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await delay(Math.max(400, until - Date.now()));
      if (fresh(memory) || !trip.localWork(Date.now(), w.context().dimension))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("other-stair-no-exit");
      await r.command("fill -31 98 -19 -31 98 -17 stone");
      await r.command("fill -31 99 -19 -31 102 -17 air");
      await r.command("fill -24 99 -19 -21 102 -17 air");
      await delay(500);
      const east = fresh(memory);
      if (!east?.stairStart || key(east.survey) !== key(first.survey))
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      through = east;
      checkpoint("other-stair-resume");
    }
    checkpoint("rested-approach");
    await walk(through);
    const next = () =>
      trip.plan(w, w.context(), home, () => false, recent, undefined, true);
    for (let i = 1; i < 3 && w.context().position.y > 91; i++) {
      const down = next();
      if (!down || down.returning) throw new SmokeError("WORLD_FIXTURE_FAILED");
      await walk(down);
    }
    checkpoint("rested-arrival");
    if (w.context().position.y > 91 || recent.length > 16)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #rested fixture 0");
    await r.command(
      "execute if entity @a[name=" +
        bot +
        ",x=9,y=82,z=-19,dx=10,dy=8,dz=2] if block 34 81 -18 iron_ore if block 34 82 -18 stone run scoreboard players set #rested fixture 1",
    );
    if ((await readScore(r, "#rested", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    if (alternate === "surface")
      await r.command("fill -42 98 -44 -42 98 -20 air");
    await r.command("fill -44 98 -30 -40 102 -20 air");
    await r.command("fill -44 98 -19 -1 98 -17 air");
  }
}

// Keep the same shooters and exit. Opening the roof exposes only the
// start of the route. Observe both verdicts without moving into the gap.
async function coverTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const target = { x: 20, y: 111, z: 0 };
  const check = () => {
    const reasons: string[] = [];
    const safe = w.observeApproaches(
      (_, why) => reasons.push(why),
      () => w.safeApproach(target, "travel"),
    );
    return { safe, reasons };
  };
  try {
    checkpoint("cover-pair");
    for (const cmd of [
      "fill -10 107 -2 -6 107 2 stone",
      "fill -10 110 -2 22 110 2 stone",
      'summon pillager -8.5 108 -0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["cover_probe"]}',
      'summon pillager -8.5 108 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["cover_probe"]}',
      "tp " + bot + " 0.5 111 0.5 -90 0",
    ])
      await r.command(cmd);
    await delay(850);
    const sky = w.context();
    if (sky.tick >= 10500 || sky.rain || w.thunderstorm())
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const before = check();
    if (!before.safe || before.reasons[0] !== "covered")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("fill -10 110 -2 -1 110 2 air");
    await delay(500);
    checkpoint("cover-open");
    const gap = check();
    if (gap.safe || gap.reasons[0] !== "unshielded")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("fill -10 110 -2 -1 110 2 stone");
    await delay(500);
    checkpoint("cover-restored");
    const after = check();
    if (!after.safe || after.reasons[0] !== "covered")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const walk = await body.execute({
      kind: "move_to",
      position: { x: 20.5, y: 111, z: 0.5 },
      range: 1.5,
    });
    await r.command("scoreboard players set #cover fixture 0");
    await r.command(
      "execute positioned 20.5 111 0.5 if entity @a[name=" +
        bot +
        ",distance=..2] if block -8 110 0 stone run scoreboard players set #cover fixture 1",
    );
    if (
      walk.status !== "successful" ||
      (await readScore(r, "#cover", "fixture")) !== 1
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("covered-arrival");
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("kill @e[tag=cover_probe]");
    await r.command("fill -10 107 -2 22 110 2 air");
    await delay(500);
  }
}

// Use the same movement observer as ordinary supply trips. Flat repeats
// and one emergency crossing must not promote a new step on their own.
async function trafficTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    const w = client.survey;
    const room = makeRoom(client, store);
    const read = () => store.traffic.read(w.context().dimension);
    const walk = async (x: number, y: number, retreat = false) => {
      const move = { reached: false };
      await room.supply(
        {
          phase: "通行確認",
          ...(retreat ? { retreat: true as const } : {}),
          op: {
            kind: "move_to",
            position: { x: x + 0.5, y, z: -17.5 },
            range: 0.45,
          },
        },
        async (op) => {
          move.reached = (await body.execute(op)).status === "successful";
          if (!move.reached) return null;
          // Entering the target voxel can precede landing. Inspect the
          // stable result in this fixture, without delaying live travel.
          for (
            let i = 0;
            i < 12 && Math.abs(w.context().position.y - y) > 0.001;
            i++
          )
            await delay(50);
          await delay(100);
          return body.observe();
        },
        () => true,
      );
      if (
        !move.reached ||
        key(cell(w.context().position)) !== key({ x, y, z: -18 })
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
    };
    checkpoint("traffic-flat");
    await r.command("tp " + bot + " 30.5 83 -17.5 -90 0");
    await delay(900);
    await walk(34, 83);
    await walk(30, 83);
    if (read().legs !== 2 || read().candidates.length)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("traffic-step");
    await r.command("setblock 31 83 -18 stone");
    await delay(350);
    await walk(31, 84, true);
    if (read().legs !== 2) throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("traffic-descent");
    await walk(30, 83);
    if (read().candidates.length || read().legs !== 3)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("traffic-ascent");
    await walk(31, 84);
    const result = read(),
      top = result.candidates[0];
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      process.stdout.write(
        "traffic-counts " +
          JSON.stringify([
            result.legs,
            result.samples,
            result.gaps,
            result.candidates.length,
            top?.ms,
          ]) +
          "\n",
      );
    if (
      top?.kind !== "step" ||
      top.from.x !== 30 ||
      top.to.x !== 31 ||
      top.forward !== 1 ||
      top.reverse !== 1 ||
      top.climbs !== 1 ||
      top.ms <= 0
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const review = compareRoad(top, {
      block: (p) => w.block(p),
      forbidden: () => false,
      reserved: () => false,
    });
    if (
      review.present?.blocks !== 1 ||
      review.present.rises !== 1 ||
      review.decision !== "cost" ||
      review.proposal?.work.kind !== "stairs" ||
      review.proposal.netMs >= 0
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("scoreboard players set #traffic fixture 0");
    await r.command(
      `execute positioned 31.5 84 -17.5 if entity @a[name=${bot},distance=..1] if block 31 83 -18 stone run scoreboard players set #traffic fixture 1`,
    );
    if ((await readScore(r, "#traffic", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("road-setup");
    // A new section of turf ends a descending flight. There is no
    // flat approach behind the lower cell for an extra block.
    for (const command of [
      "fill 31 83 -18 32 83 -18 grass_block",
      "setblock 29 82 -18 air",
      "setblock 29 83 -17 crafting_table",
      "give " + bot + " cobblestone 14",
    ])
      await r.command(command);
    await delay(500);
    await walk(30, 83);
    for (let i = 0; i < 4; i++) {
      await walk(31, 84);
      await walk(30, 83);
    }
    const edge = read().candidates.find(
      (a) => a.from.x === 30 && a.to.x === 31,
    );
    if (!edge) throw new SmokeError("MOVE_NOT_CONFIRMED");
    const provision = new Provisioner(),
      roads = provision.roads,
      state = roomSchema.parse({});
    const site = { x: 31, y: 83, z: -18 };
    const inspect = () =>
      compareRoad(edge, {
        block: (p) => w.block(p),
        forbidden: () => false,
        reserved: () => false,
      });
    checkpoint("road-review");
    const plan = inspect();
    if (plan.decision !== "improve" || plan.proposal?.work.kind !== "crest")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    roads.consider(w.context().dimension, [plan]);
    const initial = await body.observe();
    if (roads.next(state, w, initial, { cobblestone: 6 }, Date.now()))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const stock = () => w.context().stock;
    const dispatch: Execute = async (op, _p, _expected, guard) => {
      checkpoint("road-execute-" + op.kind);
      if (op.kind === "place" || op.kind === "dig") {
        const { x, y, z } = op.position;
        await body.execute({
          kind: "look",
          target: {
            x: x + 0.5,
            y: y + (op.kind === "place" ? 0 : 0.5),
            z: z + 0.5,
          },
        });
      }
      const result = await body.execute(
        op,
        undefined,
        true,
        guard
          ? op.kind === "dig"
            ? { confirmDig: guard }
            : { confirmPlacement: guard }
          : undefined,
      );
      if (process.env.COMPANION_SMOKE_PROGRESS === "1") {
        const state = w.roadSite(site);
        process.stdout.write(
          "road-result " +
            JSON.stringify([
              op.kind,
              result.status,
              stock().cobblestone_stairs ?? 0,
              w.block(site) === "cobblestone_stairs",
              state.busy,
              state.facing,
              state.half,
              state.shape,
            ]) +
            "\n",
        );
      }
      if (result.status !== "successful") return null;
      return body.observe();
    };
    for (const kind of ["craft", "dig"]) {
      checkpoint("road-" + kind);
      const v = await body.observe();
      const a = roads.next(state, w, v, stock(), Date.now());
      if (a?.op.kind !== kind) throw new SmokeError("SERVER_READBACK_MISMATCH");
      const goal = {
        kind: "move_to" as const,
        position: { x: 32.5, y: 84, z: -17.5 },
        range: 0.45,
      };
      const trip =
        kind === "dig"
          ? roads.trip(state, w, v, stock(), Date.now(), goal, () => true)
          : undefined;
      if (kind === "dig" && !trip)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const ok = trip
        ? await provision.run(
            {
              op: goal,
              phase: "帰宅",
              survey: cell(goal.position),
              returning: true,
              maintenance: trip,
            },
            state,
            w,
            new Stores(),
            dispatch,
            () => true,
          )
        : await roads.run(a, state, w, stock, dispatch, () => true);
      if (trip) {
        if (
          trip.report.result !== "arrived" ||
          !trip.report.built ||
          key(cell(w.context().position)) !== key(cell(goal.position))
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        checkpoint("road-original-arrival");
        await walk(30, 83);
      }
      if (!ok) {
        await delay(350);
        if (process.env.COMPANION_SMOKE_PROGRESS === "1")
          process.stdout.write(
            "road-settled " +
              JSON.stringify([
                stock().cobblestone_stairs ?? 0,
                w.block(site) === "cobblestone_stairs",
                w.roadSite(site).facing,
              ]) +
              "\n",
          );
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
    }
    checkpoint("road-pass");
    if (inspect().proposal || w.block(site) !== "cobblestone_stairs")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    for (const [start, finish, y] of [
      [30, 32, 84],
      [32, 30, 83],
    ] as const) {
      const capture = w.watchFootfalls();
      let trip;
      try {
        await walk(finish, y);
      } finally {
        trip = capture();
      }
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        process.stdout.write(
          "road-elapsed " +
            JSON.stringify([trip?.gaps, trip?.steps.map((p) => p[3])]) +
            "\n",
        );
      if (
        !trip ||
        trip.gaps ||
        trip.steps.length !== 3 ||
        trip.steps[0]?.[0] !== start ||
        trip.steps[1]?.[0] !== 31 ||
        trip.steps[2]?.[0] !== finish
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    await r.command("scoreboard players set #traffic fixture 0");
    await r.command(
      `execute positioned 30.5 83 -17.5 if entity @a[name=${bot},distance=..1] if block 31 83 -18 cobblestone_stairs[facing=east,half=bottom] if block 31 82 -18 stone if block 32 83 -18 grass_block run scoreboard players set #traffic fixture 1`,
    );
    if ((await readScore(r, "#traffic", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // Even an interruption between excavating the next tread and
    // installing it must leave a real walkable route to the upper path.
    checkpoint("road-side-exit");
    for (const command of [
      "fill 61 100 -20 65 100 -16 stone",
      "fill 62 101 -20 65 102 -16 dirt",
      "fill 62 101 -18 62 102 -18 air",
      "setblock 62 101 -18 grass_block",
      "setblock 62 102 -19 grass_block",
      "setblock 63 102 -18 cobblestone_stairs[facing=east,half=bottom]",
      "setblock 60 99 -18 stone",
      "tp " + bot + " 60.5 100 -17.5 -90 0",
    ])
      await r.command(command);
    await delay(650);
    const lower = { x: 61, y: 101, z: -18 },
      upper = { x: 62, y: 102, z: -18 };
    const extension = compareRoad(
      {
        ...edge,
        from: lower,
        to: upper,
        forward: 20,
        reverse: 0,
        climbs: 20,
        ms: 9500,
        blocks: 20,
        witness: [],
      },
      {
        block: (p) => w.block(p),
        stair: (p) => w.roadSite(p),
        forbidden: () => false,
        reserved: () => false,
      },
    );
    const next = new Provisioner().roads;
    next.consider(w.context().dimension, [extension]);
    const goal = {
      kind: "move_to" as const,
      position: { x: 64.5, y: 103, z: -17.5 },
      range: 0.45,
    };
    const trip = next.trip(
      state,
      w,
      await body.observe(),
      stock(),
      Date.now(),
      goal,
      () => true,
    );
    const work = trip?.step.road.work;
    if (
      trip?.step.op.kind !== "move_to" ||
      work?.kind !== "crest" ||
      !work.landing
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    let cuts = 0;
    const finished = await next.interrupt(
      trip,
      goal,
      state,
      w,
      stock,
      async (...args) => {
        const observed = await dispatch(...args);
        if (observed && args[0].kind === "dig") cuts++;
        return observed;
      },
      () => cuts < 2,
    );
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      process.stdout.write(
        "road-interrupt " +
          JSON.stringify([
            cuts,
            trip.report.result,
            key(cell(w.context().position)) === key(lower),
            Math.round(Math.abs(w.context().position.y - lower.y) * 100),
          ]) +
          "\n",
      );
    if (
      finished ||
      cuts !== 2 ||
      w.block(work.landing) !== "air" ||
      w.block(work.at) !== "air"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    for (const p of [
      work.at,
      work.landing,
      { x: 63, y: 103, z: -19 },
      { x: 64, y: 103, z: -18 },
    ]) {
      const step = await body.execute({
        kind: "move_to",
        position: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 },
        range: 0.45,
      });
      if (
        step.status !== "successful" ||
        key(cell(w.context().position)) !== key(p)
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    checkpoint("road-side-arrival");

    // The corner immediately beside the player hides the original
    // diagonal at this small offset. Keep it intact and use the other exit.
    for (const command of [
      "setblock 62 101 -18 grass_block",
      "setblock 62 102 -19 grass_block",
      "setblock 62 102 -17 grass_block",
      "fill 61 101 -19 61 102 -19 dirt",
      "tp " + bot + " 61.49 101 -17.5 -90 0",
    ])
      await r.command(command);
    await delay(650);
    const opposite = { x: 62, y: 102, z: -17 };
    if (
      w.visibleFloor({ ...work.landing, y: 103 }) ||
      !w.visibleFloor({ ...opposite, y: 103 })
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("road-visible-exit");
    const mirrored = new Provisioner().roads;
    mirrored.consider(w.context().dimension, [extension]);
    const resume = mirrored.trip(
      state,
      w,
      await body.observe(),
      stock(),
      Date.now(),
      goal,
      () => true,
    );
    if (
      !resume ||
      !(await mirrored.interrupt(
        resume,
        goal,
        state,
        w,
        stock,
        dispatch,
        () => true,
      )) ||
      w.block(work.landing) !== "grass_block" ||
      w.block(opposite) !== "air" ||
      w.block(work.at) !== "cobblestone_stairs" ||
      !(await dispatch(goal, "resume")) ||
      key(cell(w.context().position)) !== key(cell(goal.position))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("road-visible-arrival");
  } finally {
    store.close();
    await r.command("tp " + bot + " 30.5 83 -17.5");
    await r.command("fill 61 100 -20 65 102 -16 air");
    await r.command("setblock 60 99 -18 air");
    await r.command("fill 31 83 -18 32 83 -18 air");
    await r.command("setblock 29 82 -18 stone");
    await r.command("setblock 29 83 -17 stone");
    await r.command("clear " + bot + " cobblestone_stairs 3");
    await r.command("clear " + bot + " cobblestone 8");
  }
}

// A gallery with a covered deposit and fixed lights. Route choices must
// depend on the staircase and the measured light, never on the deposit.
async function bankTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  fromCamp: boolean,
) {
  const home = { x: 65, y: 70, z: -18 };
  const work = { x: 0, y: 52, z: -18 };
  const tip = { x: 11, y: 16, z: -18 };
  const axis = { origin: { ...tip, x: 7 }, dx: 1, dz: 0 };
  const landing = { x: 12, y: 17, z: -18 };
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "fill 9 15 -20 14 20 -16 cobblestone",
      "fill 11 16 -18 11 19 -18 air",
      "setblock 11 16 -18 water",
      "fill 12 16 -18 13 19 -18 stone",
      "fill 12 17 -18 12 19 -18 air",
      "fill -1 51 -19 1 51 -17 stone",
      "fill -1 52 -19 1 54 -17 air",
      "setblock 0 52 -19 chest",
      "item replace block 0 52 -19 container.0 with stick 2",
      "item replace block 0 52 -19 container.1 with cobblestone 3",
      "setblock 0 52 -17 crafting_table",
      "setblock 1 52 -19 furnace",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...["iron_sword", "bread 8", "torch 16", "raw_iron 4", "coal"].map(
        (item) => "give " + bot + " " + item,
      ),
      "tp " + bot + " 11.5 16 -17.5 -90 0",
    ])
      await r.command(cmd);
    await delay(700);
    const c = client.survey.context();
    const dimension = c.dimension;
    const experience = initial(dimension, Date.now());
    experience.depart = Date.now();
    experience.descended = true;
    if (!fromCamp) {
      experience.alarm = "無収穫の調査が継続";
      experience.passage = {
        ...axis,
        walked: true,
        walkedTo: 4,
        at: Date.now(),
      };
    }
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        experience,
        prospect: [tip],
        relay: {
          dimension,
          work,
          entry: { ...work, x: -1 },
          chest: { ...work, z: -19 },
          crafting_table: { ...work, z: -17 },
          furnace: { ...work, x: 1, z: -19 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          cache: { at: Date.now(), stock: { stick: 2, cobblestone: 3 } },
          stay: { depart: experience.depart, probes: experience.probes },
        },
      }),
    );
    const room = makeRoom(client, store);
    // eslint-disable-next-line @typescript-eslint/dot-notation
    const trip = room["provisioner"]["prospect"];
    if (fromCamp) {
      // Seed only the confirmed arrival. Selection and the intervening
      // trip are exercised separately in the displaced camp regression.
      if (key(cell(await readServerPosition(r, bot))) !== key(tip))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      trip.recordResult(
        {
          phase: "歩行済みの坑道を再開",
          survey: tip,
          returning: false,
          gallery: true,
          alternativeLanding: true,
          resumeFace: true,
          restartFrom: home,
        },
        true,
        [],
        dimension,
      );
      checkpoint("bank-from-camp");
    } else {
      trip.resumeLevel(c, home);
      trip.rememberBranch(axis, true);
    }
    for (const wet of [true, false]) {
      const v = await body.observe();
      const next = room.provision(v, () => false);
      const op = next?.op;
      checkpoint("bank-" + (wet ? "exit-" : "resume-") + (op?.kind ?? "none"));
      if (
        !next ||
        v.self.inWater !== wet ||
        (wet
          ? op?.kind !== "move_to" || key(cell(op.position)) !== key(landing)
          : op?.kind !== "dig" ||
            key(op.position) !== key({ ...landing, x: 13, y: 18 })) ||
        (wet && (!next.swim || !next.guardSwim))
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await room.supply(
        next,
        async (action, _phase, _expected, guard) => {
          // The isolated dispatcher uses the real body without the runtime.
          // Link its result so the return planner can see a completed cut.
          const operationId = randomUUID();
          store.save({
            activeOperation: {
              operationId,
              operation: action,
              expectedOutcome: next.phase,
            },
          });
          const result = await body.execute(action, undefined, true, {
            ...(guard ? { confirmDig: guard } : {}),
            ...(next.swim && next.guardSwim
              ? { surfaceSwim: next.guardSwim }
              : {}),
          });
          checkpoint("bank-" + action.kind + "-" + result.status);
          if (result.status !== "successful")
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          store.recordOutcome(
            {
              operationId,
              operation: result.operation,
              status: result.status,
              summary: next.phase,
            },
            result,
          );
          return body.observe();
        },
        () => true,
      );
      await delay(400);
      if (key(cell(await readServerPosition(r, bot))) !== key(landing))
        throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    await r.command("scoreboard players set #bank fixture 0");
    await r.command(
      "execute if block 11 16 -18 water if block 13 18 -18 air if block 13 17 -18 stone if items entity " +
        bot +
        " weapon.mainhand stone_pickaxe[damage=1] run scoreboard players set #bank fixture 1",
    );
    if ((await readScore(r, "#bank", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("clear " + bot + " stone_pickaxe");
    await delay(450);
    if (roomSchema.parse(store.readRoom()).experience?.probes !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const plan = async () =>
      room.provision(await body.observe(), () => false)?.op;
    let returnOp = await plan();
    if (returnOp?.kind === "equip") {
      if ((await body.execute(returnOp)).status !== "successful")
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      returnOp = await plan();
    }
    checkpoint("bank-refill-" + (returnOp?.kind ?? "none"));
    if (
      returnOp?.kind !== "move_to" ||
      key(cell(returnOp.position)) !== key(work)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill 9 15 -20 14 20 -16 stone");
    await r.command("item replace block 0 52 -19 container.0 with air");
    await r.command("item replace block 0 52 -19 container.1 with air");
    await r.command("fill -1 51 -19 1 54 -17 stone");
  }
}

// One return leg, changing only the workshop floor and equipment.
// The isolated staircase is the only path from the gallery to the surface.
async function relayExitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const work = { x: 0, y: 200, z: 12 },
    entry = { ...work, x: -1 },
    tip = { ...work, x: 12 },
    home = { x: 26, y: 210, z: 12 };
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "clear " + bot,
      "fill -2 199 11 13 199 13 stone",
      "setblock 0 200 11 chest",
      "setblock 0 200 13 crafting_table",
      "setblock -1 200 12 torch",
      "setblock 1 200 11 furnace",
      ...Array.from(
        { length: 10 },
        (_, i) => `setblock ${14 + i} ${200 + i} 12 stone`,
      ),
      "fill 24 209 11 26 209 13 stone",
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...["iron_sword", "bread 8", "torch 16", "raw_iron 4", "coal"].map(
        (item) => "give " + bot + " " + item,
      ),
      "tp " + bot + " 12.5 200 12.5 -90 0",
    ])
      await r.command(cmd);
    await delay(750);
    const w = client.survey;
    const c = w.context();
    const experience = initial(c.dimension, Date.now());
    experience.depart = Date.now();
    experience.descended = true;
    experience.alarm = "無収穫の調査が継続";
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        experience,
        prospect: [tip],
        relay: {
          dimension: c.dimension,
          work,
          entry,
          chest: { ...work, z: 11 },
          crafting_table: { ...work, z: 13 },
          furnace: { ...work, x: 1, z: 11 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          stay: { depart: experience.depart, probes: experience.probes },
        },
      }),
    );
    const room = makeRoom(client, store);
    // eslint-disable-next-line @typescript-eslint/dot-notation
    const trip = room["provisioner"]["prospect"];
    trip.resumeWorkshop({ ...c, position: work }, home, entry);
    trip.recordResult(
      { survey: tip, phase: "return", returning: true, via: true },
      true,
    );
    const plan = async () => room.provision(await body.observe(), () => false);
    const intact = await plan();
    checkpoint("relay-intact-" + (intact?.op?.kind ?? "idle"));
    if (
      intact?.op?.kind !== "move_to" ||
      key(cell(intact.op.position)) !== key(work)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("setblock 0 199 12 magma_block");
    await delay(400);
    if (w.block({ ...work, y: 199 }) !== "magma_block")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // The floor changed after selection. Do not dispatch the old walk.
    await room.supply(
      intact,
      async () => {
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      },
      () => true,
    );
    checkpoint("relay-stale-cancelled");
    const unsafe = await plan();
    checkpoint("relay-hot-" + (unsafe?.op?.kind ?? "idle"));
    if (unsafe?.op?.kind !== "move_to" || unsafe.op.position.y <= tip.y)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("setblock 0 199 12 stone");
    await r.command("setblock 0 200 11 air");
    await delay(400);
    if (w.block({ ...work, z: 11 }) !== "air")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 5; i++) {
      const next = await plan();
      checkpoint("relay-return-" + (next?.op?.kind ?? "idle"));
      if (next?.op?.kind !== "move_to" || next.op.position.y <= tip.y)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await room.supply(
        next,
        async (action) => {
          if ((await body.execute(action)).status !== "successful")
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          return body.observe();
        },
        () => true,
      );
      await delay(650);
      const p = await readServerPosition(r, bot);
      if (
        p.y >= home.y &&
        Math.abs(p.x - home.x) < 3 &&
        Math.abs(p.z - home.z) < 2 &&
        w.context().health >= c.health &&
        w.context().stock.raw_iron === 4
      ) {
        checkpoint("relay-surface");
        return;
      }
    }
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -2 199 11 26 210 13 air");
  }
}

async function outcropTurnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const home = { x: 0, y: 207, z: -15 };
  const trip = new Prospect();
  const memory = initial(w.context().dimension, Date.now());
  const next = () =>
    trip.inspect(
      w,
      w.context(),
      home,
      () => false,
      [],
      true,
      false,
      () => true,
      memory,
    );
  try {
    for (const cmd of [
      "fill -23 206 -16 23 210 -14 bedrock",
      "fill -23 207 -15 23 209 -15 air",
      "fill -23 206 -15 23 206 -15 cobblestone",
      ...[7, 16, -21].map((x) => "setblock " + String(x) + " 206 -15 andesite"),
      "tp " + bot + " 0.5 207 -14.5 -90 0",
    ])
      await r.command(cmd);
    await delay(750);
    // Set up the local inspection period without replaying the long trip.
    trip.plan(w, w.context(), home, () => false);
    trip.recordResult({ returning: true, survey: home, phase: "return" }, true);
    const first = next();
    if (first?.op?.kind !== "move_to" || first.inspection.x !== 7)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("fill 1 207 -15 10 209 -15 bedrock");
    await delay(400);
    if ((await body.execute(first.op)).status !== "failed")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordInspection(first.inspection, false, w, memory);
    checkpoint("outcrop-missed");
    await r.command("fill 1 207 -15 10 209 -15 air");
    await delay(400);
    const step = next();
    if (
      step?.op?.kind !== "move_to" ||
      step.inspection.x !== -21 ||
      (await body.execute(step.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await delay(300);
    const p = await readServerPosition(r, bot);
    if (Math.hypot(p.x + 20.5, p.y - 207, p.z + 14.5) > 2)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    trip.recordInspection(step.inspection, true, w, memory);
    if (
      memory.inspections?.length !== 1 ||
      memory.inspections[0]?.x !== -21 ||
      next()?.inspection.x !== 16
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("outcrop-arrived-and-reassessed");
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -23 206 -16 23 210 -14 air");
  }
}

async function treadTurnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const start = { x: 11, y: 25, z: -18 };
  const side = { ...start, z: -17 };
  for (const cmd of [
    "fill 9 23 -20 16 31 -14 cobblestone",
    "fill 11 25 -18 11 28 -17 air",
    "fill 11 24 -18 11 24 -17 stone",
    "fill 12 25 -18 12 26 -18 stone",
    "fill 12 27 -18 12 29 -18 air",
    "fill 13 27 -18 13 30 -18 air",
    "fill 14 28 -18 14 30 -18 air",
    "setblock 11 26 -16 stone",
    "setblock 11 25 -18 torch",
    "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
    "tp " + bot + " 11.5 25 -17.5 -90 0",
  ])
    await r.command(cmd);
  await delay(850);
  const trip = new Prospect(),
    e = initial(w.context().dimension, Date.now());
  e.depart = Date.now();
  e.alarm = "無収穫の調査が継続";
  trip.resumeLevel(w.context(), { ...start, y: 51 });
  const arrive = (survey: Point) =>
    trip.recordResult(
      {
        phase: "階段の岩面",
        survey,
        alternativeLanding: true,
        returning: false,
        inspectFace: true,
        stairSteps: 1,
      },
      true,
    );
  arrive(start);
  const next = () => trip.branchStep(w, w.context(), () => false, e);
  const first = next();
  if (first?.kind !== "dig" || key(first.p) !== key({ x: 12, y: 26, z: -18 }))
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  if (
    (await body.execute({ kind: "dig", position: first.p })).status !==
    "successful"
  )
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  trip.rememberBranch(first.branch, true);
  checkpoint("tread-first-cut");
  const step = next();
  if (step?.kind !== "inspect" || key(step.p) !== key(side) || step.steps !== 1)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  checkpoint("tread-side");
  const move = await body.execute({
    kind: "move_to",
    position: { x: step.p.x + 0.5, y: step.p.y, z: step.p.z + 0.5 },
    range: 0.45,
  });
  if (
    move.status !== "successful" ||
    key(cell(await readServerPosition(r, bot))) !== key(side)
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  arrive(step.p);
  const cut = next();
  if (cut?.kind !== "dig" || key(cut.p) !== key({ x: 11, y: 26, z: -16 }))
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  checkpoint("tread-arrived");
  if (
    (await body.execute({ kind: "dig", position: cut.p })).status !==
    "successful"
  )
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  await r.command("scoreboard players set #turn fixture 0");
  await r.command(
    `execute if block 12 26 -18 air if block 11 26 -16 air if block 12 25 -18 stone if block 13 26 -18 cobblestone if block 14 27 -18 cobblestone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=2] run scoreboard players set #turn fixture 1`,
  );
  if ((await readScore(r, "#turn", "fixture")) !== 1)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  checkpoint("tread-intact");
}

async function wallDirectionTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  for (const dx of [1, -1] as const) {
    const x = 11 + dx;
    const target = { x: x + dx, y: 17, z: -18 };
    const step = { x, y: 16, z: -18 };
    const side = dx === 1 ? "east" : "west";
    for (const cmd of [
      "fill 8 14 -20 14 20 -16 stone",
      `fill 11 15 -18 ${11 - dx} 17 -18 air`,
      `fill ${x} 16 -18 ${x} 18 -18 air`,
      `setblock ${x} 17 -18 stone`,
      "setblock 11 15 -18 torch",
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      `tp ${bot} 11.5 15 -17.5 ${-90 * dx} 0`,
    ])
      await r.command(cmd);
    await delay(850);
    const e = initial(w.context().dimension, Date.now());
    const visible = () => w.visibleFloor({ ...target, y: 18 });
    const choose = () =>
      nearbyWorkface(w, w.context(), e, () => false, Date.now());
    const behind = choose();
    if (visible() || behind?.x !== 11 - dx || w.block(target) !== "stone")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint(side + "-occluded");
    await r.command(`setblock ${x} 17 -18 air`);
    await delay(450);
    const first = choose();
    if (!visible() || !first || key(first) !== key(step))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(side + "-seen");
    const moved = await body.execute(
      {
        kind: "move_to",
        position: { x: x + 0.5, y: 16, z: -17.5 },
        range: 0.45,
      },
      undefined,
      false,
      { stopOnStall: "resumeFace" },
    );
    if (
      moved.status !== "successful" ||
      key(cell(await readServerPosition(r, bot))) !== key(step)
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint(side + "-arrived");
    const cut = segment(
      w,
      w.context(),
      { origin: step, dx, dz: 0 },
      () => false,
      e,
    );
    if (
      cut?.kind !== "dig" ||
      key(cut.p) !== key(target) ||
      cut.rock !== "stone"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (
      (await body.execute({ kind: "dig", position: cut.p })).status !==
      "successful"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("scoreboard players set #wall fixture 0");
    await r.command(
      `execute if block ${target.x} 17 -18 air if block ${x} 15 -18 stone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1] run scoreboard players set #wall fixture 1`,
    );
    if ((await readScore(r, "#wall", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(side + "-cut");
  }
}

// Hold local physics only during the first attempt. No server teleport,
// digging, or inventory correction may help the retry.
async function faceStallTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const driver = client.requireBot();
  const start = { x: 11, y: 15, z: -18 };
  for (const cmd of [
    "fill 8 14 -20 14 20 -16 stone",
    "fill 11 15 -18 12 17 -18 air",
    "fill 10 16 -18 10 18 -18 air",
    "setblock 11 15 -18 torch",
    "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
    "tp " + bot + " 11.5 15 -17.5 90 0",
  ])
    await r.command(cmd);
  await delay(850);
  const e = initial(w.context().dimension, Date.now());
  const choose = () =>
    nearbyWorkface(w, w.context(), e, () => false, Date.now());
  const first = choose();
  if (
    !first ||
    key(first) !== key({ x: 10, y: 16, z: -18 }) ||
    !driver.physicsEnabled
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const moveTo = (p: Point) =>
    body.execute(
      {
        kind: "move_to",
        position: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 },
        range: 0.45,
      },
      undefined,
      false,
      { stopOnStall: "resumeFace" },
    );
  const before = observe(w.context()),
    at = Date.now();
  checkpoint("face-stall-start");
  driver.physicsEnabled = false;
  const failed = await moveTo(first).finally(() => {
    driver.physicsEnabled = true;
  });
  const elapsed = Date.now() - at;
  checkpoint("face-stall-ms-" + String(elapsed));
  if (
    failed.status !== "unverified" ||
    elapsed >= 10000 ||
    key(cell(await readServerPosition(r, bot))) !== key(start)
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  record(
    e,
    failed.operationId,
    address("gallery", first),
    "move_to",
    before,
    observe(w.context()),
    false,
    at,
    Date.now(),
  );
  const next = choose();
  checkpoint("face-retry");
  if (!next || key(next) !== key({ x: 12, y: 15, z: -18 }))
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const retryAt = Date.now();
  const moved = await moveTo(next);
  if (
    moved.status !== "successful" ||
    key(cell(await readServerPosition(r, bot))) !== key(next)
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  record(
    e,
    moved.operationId,
    address("gallery", next),
    "move_to",
    before,
    observe(w.context()),
    true,
    retryAt,
    Date.now(),
  );
  const trip = new Prospect();
  trip.resumeLevel(w.context(), { ...start, y: 52 });
  checkpoint("face-retry-arrived");
  const cut = trip.branchStep(w, w.context(), () => false, e);
  if (cut?.kind !== "dig" || cut.rock !== "stone")
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  if (
    (await body.execute({ kind: "dig", position: cut.p })).status !==
    "successful"
  )
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  await r.command("scoreboard players set #face fixture 0");
  await r.command(
    `execute if block ${cut.p.x} ${cut.p.y} ${cut.p.z} air if block 10 15 -18 stone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1] run scoreboard players set #face fixture 1`,
  );
  if ((await readScore(r, "#face", "fixture")) !== 1)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  checkpoint("face-retry-cut");
}

// Replay only the earlier decisions. The target and the subsequent cuts
// must still come from the newly connected player's view of the stair.
function afterMining(w: MineflayerClient["survey"]) {
  const now = Date.now();
  const e = initial(w.context().dimension, now - 600000);
  const reading = observe(w.context());
  for (let i = 0; i < 3; i++) {
    const at = now - 480000 + i * 30000;
    record(
      e,
      "visit-" + String(i),
      "stairs/17/83/-18",
      "move_to",
      reading,
      reading,
      true,
      at - 1000,
      at,
    );
  }
  for (let i = 0; i < 229; i++) {
    const at = now - 360000 + i * 1500;
    record(
      e,
      "cut-" + String(i),
      "probe/" + String(i) + "/22/70",
      "dig",
      reading,
      reading,
      true,
      at - 1000,
      at,
    );
  }
  e.alarm = "無収穫の調査が継続";
  return roomSchema.parse(JSON.parse(JSON.stringify({ experience: e })))
    .experience;
}

async function galleryTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: "gallery" | "early" | "revisit" = "gallery",
) {
  const w = client.survey;
  const home = { x: 0, y: 99, z: -18 };
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -16 - i,
    y: 99,
    z: -18,
  }));
  const trip = new Prospect();
  const checks = new DecisionChecks();
  const revisit = mode === "revisit";
  let saved: ReturnType<typeof afterMining>;
  const plan = () =>
    trip.plan(w, w.context(), home, () => false, recent, checks, true, saved);
  try {
    if (mode !== "gallery")
      await r.command(
        "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      );
    else {
      await bankTrial(client, body, r, bot, false);
      await bankTrial(client, body, r, bot, true);
      await relayExitTrial(client, body, r, bot);
    }
    checkpoint("gallery-build");
    await r.command("time set 2200");
    await r.command("tp " + bot + " 0.5 99 -17.5 -90 0");
    await delay(900);
    if (revisit) {
      saved = afterMining(w);
      if (!saved) throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("stair-reload");
    }
    for (const stage of ["stairs", "gallery", "climb", "home"]) {
      checkpoint("gallery-" + stage);
      const step = plan();
      if (process.env.COMPANION_SMOKE_PROGRESS === "1") {
        const c = w.context();
        process.stdout.write(
          "gallery-check " +
            JSON.stringify([
              stage,
              c.health,
              c.food,
              c.tick,
              c.rain,
              step?.survey.x,
              checks.rows.map((a) => a.detail),
              [5, 11, 17, 26, 36].map((x) =>
                w.blockLight({ x, y: x <= 17 ? 100 - x : 83, z: -18 }),
              ),
            ]) +
            "\n",
        );
      }
      if (
        !step ||
        step.op?.kind !== "move_to" ||
        (stage === "stairs" && step.survey.x !== (revisit ? 15 : 17)) ||
        (stage === "gallery" && (!step.gallery || step.survey.x !== 36)) ||
        (stage === "climb" && (!step.via || !step.returning)) ||
        (stage === "home" && (!step.returning || step.via))
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const started = Date.now(),
        before = observe(w.context());
      const result = await body.execute(step.op);
      const p = w.context().position;
      if (
        result.status !== "successful" ||
        Math.hypot(
          Math.floor(p.x) - step.survey.x,
          Math.floor(p.y) - step.survey.y,
          Math.floor(p.z) - step.survey.z,
        ) > step.op.range
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      trip.recordResult(step, true, recent);
      if (mode !== "gallery" && stage === "stairs") {
        const exp = saved ?? initial(w.context().dimension, started);
        record(
          exp,
          "arrived",
          address("stairs", step.survey),
          "move_to",
          before,
          observe(w.context()),
          true,
          started,
          Date.now(),
        );
        if (
          !step.stairSteps ||
          !exp.depart ||
          !exp.descended ||
          Boolean(exp.alarm) !== revisit ||
          Boolean(step.alternativeLanding) !== revisit
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        // A move may complete while falling through the target cell.
        // Observe the actual tread before planning the next cut.
        for (
          let i = 0;
          i < 20 && Math.abs(w.context().position.y - step.survey.y) > 0.05;
          i++
        )
          await delay(50);
        const base = cell(w.context().position);
        if (
          Math.abs(w.context().position.y - step.survey.y) > 0.05 ||
          key(base) !== key(step.survey)
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        checkpoint(revisit ? "alternative-landing" : "early-landing");
        for (const y of [base.y + 1, base.y]) {
          const cut = trip.branchStep(w, w.context(), () => false, exp);

          if (
            cut?.kind !== "dig" ||
            cut.p.y !== y ||
            cut.p.x !== base.x ||
            cut.p.z !== base.z + 1 ||
            cut.rock !== "stone"
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          const target = {
            x: cut.p.x + 0.5,
            y: cut.p.y + 0.5,
            z: cut.p.z + 0.5,
          };
          if (
            (await body.execute({ kind: "look", target })).status !==
              "successful" ||
            (await body.execute({ kind: "dig", position: cut.p })).status !==
              "successful" ||
            w.block(cut.p) !== "air"
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          trip.rememberBranch(cut.branch, true);
          checkpoint("early-cut");
        }
        await r.command("scoreboard players set #early fixture 0");
        await r.command(
          `execute if block ${base.x} ${base.y} -17 air if block ${base.x} ${base.y + 1} -17 air if block ${base.x - 1} ${base.y} -18 stone if block ${base.x} ${base.y - 1} -18 stone if block 17 82 -18 stone if block 17 83 -18 torch if items entity ${bot} weapon.mainhand stone_pickaxe[damage=2] run scoreboard players set #early fixture 1`,
        );
        if ((await readScore(r, "#early", "fixture")) !== 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("early-stairs-intact");
        return;
      }
      if (stage === "gallery") {
        if (w.ironSites().some((q) => q.x === 34 && q.y === 81 && q.z === -18))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await r.command("scoreboard players set #gallery fixture 0");
        await r.command(
          "execute positioned 36.5 83 -17.5 if entity @a[name=" +
            bot +
            ",distance=..2] if block 34 81 -18 iron_ore if block 34 82 -18 stone run scoreboard players set #gallery fixture 1",
        );
        if ((await readScore(r, "#gallery", "fixture")) !== 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        // Check actual loaded torch blocks without relying on a light packet.
        // The stair changes height, and the gallery source is ahead of the probe.
        if (
          !torchLightsFloor(w, { x: 15, y: 85, z: -18 }, 5) ||
          !torchLightsFloor(w, { x: 34, y: 83, z: -18 }, 8) ||
          torchLightsFloor(w, { x: 34, y: 82, z: -18 }, 8)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        // Re-enter an already open section with a stale return anchor.
        // Neither collecting nor digging may be required to find the exit.
        const anchor = cell(p);
        const route = { origin: anchor, dx: -1, dz: 0 };
        const exp = initial(w.context().dimension, 1);
        exp.depart = Date.now();
        exp.passage = { origin: home, dx: 0, dz: -1, at: exp.depart - 1000 };
        const advance = async (i: number) => {
          const before = w.context();
          const part = segment(w, before, route, () => false, exp);
          if (part?.kind !== "walk" || part.p.x !== anchor.x - i)
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          const target = { x: part.p.x + 0.5, y: part.p.y, z: part.p.z + 0.5 };
          if (
            (
              await body.execute({
                kind: "move_to",
                position: target,
                range: 0.6,
              })
            ).status !== "successful" ||
            !recordPassageWalk(exp, route, before, w.context(), target)
          )
            throw new SmokeError("MOVE_NOT_CONFIRMED");
        };
        for (let i = 1; i <= 7; i++) await advance(i);
        // Compare the two stone faces one level above a run the bot just
        // walked. Only the recorded walk, not hidden blocks, ranks the sides.
        checkpoint("gallery-staggered");
        const base = cell(w.context().position);
        const raised = { x: base.x, y: base.y + 1, z: base.z + 1 };
        // Arrival is checked by the body with a tolerance. Use the actual
        // end of the recorded run, not the centre of the requested cell.
        const x0 = base.x;
        await r.command(`fill ${x0} 84 -17 ${x0} 86 -17 air`);
        await r.command(
          "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
        );
        await r.command(`tp ${bot} ${x0 + 0.5} 84 -16.5 -90 0`);
        await delay(500);
        const survey = new Prospect();
        const context = w.context();
        checkpoint("staggered-arrival");
        if (key(cell(context.position)) !== key(raised))
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        survey.resumeLevel(context, home);
        const chooseFace = (galleries = exp.galleries) =>
          survey.branchStep(w, w.context(), () => false, {
            ...exp,
            galleries,
            alarm: "無収穫の調査が継続",
          });
        const blank = chooseFace([]);
        const chosen = chooseFace();
        checkpoint("staggered-choices");
        if (
          blank?.kind !== "dig" ||
          blank.p.x !== x0 + 1 ||
          chosen?.kind !== "dig" ||
          chosen.p.x !== x0 - 1 ||
          chosen.p.y !== 85
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        survey.rememberBranch(chosen.branch, true);
        for (const y of [85, 84]) {
          const cut = y === 85 ? chosen : chooseFace();
          if (
            cut?.kind !== "dig" ||
            cut.p.x !== x0 - 1 ||
            cut.p.y !== y ||
            cut.p.z !== -17 ||
            (await body.execute({ kind: "dig", position: cut.p })).status !==
              "successful"
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          await delay(250);
        }
        await r.command("scoreboard players set #gallery fixture 0");
        await r.command(
          `execute if block ${x0 + 1} 85 -17 stone if block ${x0 - 1} 85 -17 air if block ${x0 - 1} 84 -17 air if items entity ` +
            bot +
            " weapon.mainhand stone_pickaxe[damage=2] run scoreboard players set #gallery fixture 1",
        );
        if ((await readScore(r, "#gallery", "fixture")) !== 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await r.command(`tp ${bot} ${x0 + 0.5} 83 -17.5 90 0`);
        await delay(400);
        await r.command(`fill ${x0 - 1} 84 -17 ${x0} 86 -17 stone`);
        await r.command("clear " + bot);
        await r.command(
          `kill @e[type=item,x=${x0 - 2},y=83,z=-18,dx=4,dy=4,dz=3]`,
        );
        checkpoint("gallery-interruption");
        // The return goal was chosen before the ground changed. Invalidate
        // the straight leg, then let normal movement find its own detour.
        const back = () => retrace(w, w.context(), exp, () => false);
        const mouth = back();
        if (!mouth || key(mouth) !== key(anchor))
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const waitBlock = async (x: number, y: number, name: string) => {
          for (let i = 0; i < 60; i++) {
            if (w.block({ x, y, z: -18 }) === name) return;
            await delay(50);
          }
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        };
        await r.command("fill 31 83 -17 34 85 -17 air");
        checkpoint("gallery-flood");
        await r.command("setblock 33 82 -18 water");
        await waitBlock(33, 82, "water");
        if (back()) throw new SmokeError("SERVER_READBACK_MISMATCH");
        await r.command("setblock 33 82 -18 stone");
        await waitBlock(33, 82, "stone");
        if (!back()) throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("gallery-gravel");
        for (const y of [83, 84]) {
          await r.command("setblock 32 85 -18 gravel");
          await waitBlock(32, y, "gravel");
        }
        if (back()) throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("gallery-bypass");
        const transit = { bypass: false };
        const watch = setInterval(() => {
          const q = cell(w.context().position);
          if (q.x === 32 && q.z === -17 && q.y === 83) transit.bypass = true;
        }, 50);
        try {
          const result = await body.execute({
            kind: "move_to",
            position: { x: mouth.x + 0.5, y: mouth.y, z: mouth.z + 0.5 },
            range: 0.55,
          });
          if (
            result.status !== "successful" ||
            key(cell(w.context().position)) !== key(anchor) ||
            !transit.bypass
          )
            throw new SmokeError("MOVE_NOT_CONFIRMED");
        } finally {
          clearInterval(watch);
        }
        checkpoint("gallery-arrival");
        await r.command("scoreboard players set #bypass fixture 0");
        await r.command(
          `execute positioned ${anchor.x + 0.5} 83 -17.5 if entity @a[name=${bot},distance=..1] if block 32 83 -18 gravel if block 32 84 -18 gravel run scoreboard players set #bypass fixture 1`,
        );
        if ((await readScore(r, "#bypass", "fixture")) !== 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        // Restore the fixture only after independent evidence of arrival.
        await r.command("fill 32 83 -18 32 84 -18 air");
        await r.command("fill 31 83 -17 34 85 -17 stone");
        await waitBlock(32, 83, "air");
        await waitBlock(32, 84, "air");
        checkpoint("gallery-reentry");
        exp.depart = Date.now();
        for (let i = 1; i <= 12; i++) await advance(i);
        checkpoint("gallery-revisit");
        // At the far end of the extension, sample a real, supported wall.
        // Preserve the covered deposit and reopen the fixture before climbing.
        const wall = anchor.x - 13;
        await r.command(`fill ${wall - 1} 83 -18 ${wall} 85 -18 stone`);
        await r.command(`setblock ${wall - 1} 83 -18 air`);
        await r.command(
          "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
        );
        await delay(500);
        const cut = segment(w, w.context(), route, () => false, exp);
        if (cut?.kind !== "dig" || cut.p.x !== wall || cut.p.y !== 84)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        await body.execute({
          kind: "look",
          target: { x: wall + 0.5, y: 84.5, z: -17.5 },
        });
        const mined = await body.execute({ kind: "dig", position: cut.p });
        await r.command("scoreboard players set #gallery fixture 0");
        await r.command(
          `execute if block ${wall} 84 -18 air if block ${wall} 83 -18 stone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1] run scoreboard players set #gallery fixture 1`,
        );
        if (
          mined.status !== "successful" ||
          (await readScore(r, "#gallery", "fixture")) !== 1
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        recordPassageCut(exp, route);
        checkpoint("gallery-extension");
        // Step into the opened cell outside the gallery walk dispatcher.
        // The next observation, not the command, has to establish progress.
        for (const [distance, height] of [
          [13, 83],
          [14, 84],
        ] as const) {
          const x = anchor.x - distance;
          const cutStep = segment(w, w.context(), route, () => false, exp);
          if (
            cutStep?.kind !== "dig" ||
            cutStep.p.x !== x ||
            cutStep.p.y !== height
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          const beforeCut = observe(w.context());
          const started = Date.now();
          const opened = await body.execute({
            kind: "dig",
            position: cutStep.p,
          });
          if (opened.status !== "successful" || w.block(cutStep.p) !== "air")
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          recordPassageCut(exp, route);
          record(
            exp,
            "gallery-" + String(distance),
            address("probe", cutStep.p),
            "dig",
            beforeCut,
            observe(w.context()),
            true,
            started,
            Date.now(),
          );
          checkpoint("gallery-ceiling");
          const high = segment(w, w.context(), route, () => false, exp);
          if (
            high?.kind !== "dig" ||
            high.p.x !== x ||
            high.p.y !== 85 ||
            high.p.z !== -18
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          const beforeHigh = observe(w.context());
          const highStart = Date.now();
          const raised = await body.execute({ kind: "dig", position: high.p });
          if (raised.status !== "successful" || w.block(high.p) !== "air")
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          recordPassageCut(exp, route);
          record(
            exp,
            "ceiling-" + String(distance),
            address("probe", high.p),
            "dig",
            beforeHigh,
            observe(w.context()),
            true,
            highStart,
            Date.now(),
          );
          const arrived = await body.execute({
            kind: "move_to",
            position: { x: x + 0.5, y: 83, z: -17.5 },
            range: 0.55,
          });
          if (
            arrived.status !== "successful" ||
            !reconcilePassageStep(w, w.context(), exp, () => false) ||
            exp.passage.walkedTo !== distance
          )
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          await r.command("scoreboard players set #continued fixture 0");
          await r.command(
            `execute positioned ${x + 0.5} 83 -17.5 if entity @a[name=${bot},distance=..1] if block ${x} 83 -18 air if block ${x} 84 -18 air if block ${x} 85 -18 air run scoreboard players set #continued fixture 1`,
          );
          if ((await readScore(r, "#continued", "fixture")) !== 1)
            throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        checkpoint("gallery-settled");
        for (const remaining of [5, 0]) {
          const mouth = retrace(w, w.context(), exp, () => false);
          if (
            mouth?.x !== anchor.x - remaining ||
            retrace(w, w.context(), exp, (q) => q.x === mouth.x - 2)
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          if (
            (
              await body.execute({
                kind: "move_to",
                position: { x: mouth.x + 0.5, y: mouth.y, z: mouth.z + 0.5 },
                range: 0.55,
              })
            ).status !== "successful" ||
            key(cell(w.context().position)) !== key(mouth)
          )
            throw new SmokeError("MOVE_NOT_CONFIRMED");
        }
        await r.command(`fill ${wall - 1} 83 -18 ${wall} 85 -18 air`);
        // RCON can acknowledge the reset before Mineflayer has received
        // the block and light updates needed for the climb.
        const reopened = () =>
          [wall - 1, wall].every(
            (x) =>
              [83, 84, 85].every((y) => w.block({ x, y, z: -18 }) === "air") &&
              (w.blockLight({ x, y: 83, z: -18 }) ?? 0) >= 2,
          );
        for (let i = 0; !reopened() && i < 40; i++) await delay(50);
        if (!reopened()) throw new SmokeError("WORLD_FIXTURE_FAILED");
        await r.command("clear " + bot);
        await r.command("scoreboard players set #gallery fixture 0");
        await r.command(
          "execute positioned " +
            String(anchor.x + 0.5) +
            " 83 -17.5 if entity @a[name=" +
            bot +
            ",distance=..1] if block 34 82 -18 stone run scoreboard players set #gallery fixture 1",
        );
        if ((await readScore(r, "#gallery", "fixture")) !== 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
    }
    if (recent.length !== 14 || recent.at(-1)?.x !== 36)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await restedDescent(client, body, r, bot);
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -1 81 -19 38 101 -17 air");
    await delay(450);
  }
}

async function contestedRepairTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const home = { x: 0, y: 208, z: -16 };
  const site = { ...home, x: 13 };
  try {
    for (const command of [
      "time set 3000",
      "fill -24 206 -22 24 207 -10 dirt",
      "setblock 14 207 -16 air",
      "setblock -18 207 -16 air",
      "tp " + bot + " 13.5 208 -15.5 -90 0",
      "clear " + bot,
      "give " + bot + " dirt 2",
      'summon item 13.5 208 -15.5 {Item:{id:"minecraft:iron_sword",count:1},PickupDelay:0s}',
      'summon husk 18.5 208 -15.5 {NoAI:1b,PersistenceRequired:1b,Tags:["repair_guard"]}',
    ])
      await r.command(command);
    await delay(900);
    if (
      (await readInventoryCount(r, bot, "iron_sword", "#kit", "fixture")) !== 1
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const at = Date.now();
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        losses: [
          {
            dimension,
            site,
            at: at - 280000,
            failed: false,
            carried: ["iron_sword"],
          },
        ],
        repairs: [14, -18].map((x) => ({
          dimension,
          position: { ...home, x, y: 207 },
          item: "dirt",
          evidence: "design",
          at,
        })),
      }),
    );
    const room = makeRoom(client, store);
    const view = await body.observe();
    room.noteContestedLoss(view);
    const back = room.provision(view, () => false);
    if (!back?.retreat || back.op?.kind !== "move_to")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await executeRepairStep(room, body, dimension, back, "retreat");
    await delay(600);
    if (Math.abs((await readServerPosition(r, bot)).x) > 3)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const repair = async (x: number) => {
      for (let i = 0; i < 6; i++) {
        const step = room.provision(await body.observe(), () => false);
        const op = step?.op;
        checkpoint(
          [
            "patch",
            x,
            op?.kind ?? "none",
            op && "position" in op ? Math.floor(op.position.x) : 0,
          ].join("-"),
        );
        if (
          !step ||
          !op ||
          (op.kind !== "equip" && !("repair" in step)) ||
          (op.kind === "move_to" && op.position.x * x <= 0) ||
          (op.kind === "place" && op.position.x !== x)
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        await executeRepairStep(room, body, dimension, step, "repair");
        await delay(600);
        if (op.kind === "place") {
          await r.command(
            `execute store success score #patch fixture if block ${x} 207 -16 dirt`,
          );
          if ((await readScore(r, "#patch", "fixture")) !== 1)
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          return;
        }
      }
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    };
    await repair(-18);
    const remaining = roomSchema.parse(store.readRoom()).repairs;
    if (
      remaining.length !== 1 ||
      remaining[0]?.position.x !== 14 ||
      Date.now() - at >= 20000
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // The first site is now the only outstanding repair. It must stay
    // queued even after the other one has been finished.
    const retry = room.provision(await body.observe(), () => false, "preview");
    if (retry && "repair" in retry) throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("patch-deferred");
    await r.command("tp @e[tag=repair_guard,limit=1] 38 208 -11");
    await r.command(
      "execute store success score #away fixture positioned 38 208 -11 if entity @e[tag=repair_guard,distance=..2]",
    );
    if ((await readScore(r, "#away", "fixture")) !== 1)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await delay(Math.max(0, at + 20100 - Date.now()));
    await repair(14);
    if (
      roomSchema.parse(store.readRoom()).repairs.length ||
      (await readInventoryCount(r, bot, "dirt", "#left", "fixture")) !== 0
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("both-repaired");
  } finally {
    store.close();
  }
}

async function repairOrderTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const home = { x: 10, y: 208, z: -16 };
  const repairs = [9, 11].map((x) => ({
    position: { ...home, x },
    dimension,
    item: "dirt",
    evidence: "design",
    at: Date.now(),
  }));
  store.writeRoom(roomSchema.parse({ landmarks: { home }, repairs }));
  try {
    for (const cmd of [
      "time set 3000",
      "fill 4 207 -21 16 207 -11 dirt",
      "fill 9 208 -17 11 208 -15 dirt",
      "fill 9 208 -16 11 208 -16 air",
      "setblock 10 210 -16 cobblestone_wall",
      "tp " + bot + " 10.5 208 -15.5 -90 0",
      "clear " + bot,
      "give " + bot + " dirt 2",
    ])
      await r.command(cmd);
    await delay(800);
    const room = makeRoom(client, store);
    const expectBlock = async (x: number, y: number, name: string) => {
      await r.command(
        `execute store success score #block fixture run execute if block ${x} ${y} -16 ${name}`,
      );
      if ((await readScore(r, "#block", "fixture")) !== 1)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    };
    let first = 0;
    for (const [i, kind] of ["place", "move_to", "place"].entries()) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      const op = step?.op;
      checkpoint(
        `patch-${i}-${op?.kind ?? "none"}-${op && "position" in op ? Math.floor(op.position.x) : 0}`,
      );
      if (i === 0 && op?.kind === "place") first = op.position.x;
      const last = 20 - first;
      if (
        ![9, 11].includes(first) ||
        !step ||
        !("repair" in step) ||
        op?.kind !== kind ||
        (op.kind === "place" && op.position.x !== (i === 0 ? first : last))
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await executeRepairStep(room, body, dimension, step, "patch-" + kind);
      await delay(500);
      const pos = await readServerPosition(r, bot);
      const queued = roomSchema.parse(store.readRoom()).repairs;
      checkpoint(
        `patch-after-${Math.floor(pos.x)}-${Math.floor(pos.y)}-${Math.floor(pos.z)}-queue-${queued.length}`,
      );
      const outside = Math.floor(pos.z) !== home.z || pos.x < 9 || pos.x >= 12;
      if (
        (i === 0 ? outside || Math.floor(pos.x) !== 10 : !outside) ||
        (i === 2
          ? queued.length !== 0
          : queued.length !== 1 || queued[0]?.position.x !== last)
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await expectBlock(first, 208, "dirt");
      await expectBlock(last, 208, i === 2 ? "dirt" : "air");
      await expectBlock(10, 210, "cobblestone_wall");
    }
    // After construction, verify movement on the remaining outside path.
    const from = await readServerPosition(r, bot);
    const moved = await body.execute({
      kind: "move_to",
      position: { x: from.x, y: 208, z: from.z < -15.5 ? -20.5 : -10.5 },
      range: 0.6,
    });
    const end = await readServerPosition(r, bot);
    if (
      moved.status !== "successful" ||
      Math.abs(end.z - from.z) < 2 ||
      (await readInventoryCount(r, bot, "dirt", "#dirt", "fixture")) !== 0
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("patch-exit-preserved");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 4 207 -21 16 211 -11 air");
  }
}

async function litApproachTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: -25, y: 213, z: 12 };
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -27 212 10 32 212 14 stone",
      ...[-25, -17, -9, -1, 7, 15, 23, 31].map(
        (x) => `setblock ${x} 213 10 torch`,
      ),
      "tp " + bot + " 17.5 213 12.5 -90 0",
      "give " + bot + " bread 12",
      "give " + bot + " torch 22",
      "give " + bot + " stone_pickaxe",
      "give " + bot + " stone_sword",
      "give " + bot + " raw_iron 23",
      'summon item 27.5 213 12.5 {Tags:["margin_ore"],Item:{id:"minecraft:raw_iron",count:1},Motion:[0.0d,0.0d,0.0d]}',
    ])
      await r.command(cmd);
    await delay(800);
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        provisionUntil: Date.now() + 1800000,
      }),
    );
    const room = makeRoom(client, store);
    const count = () =>
      readInventoryCount(r, bot, "raw_iron", "#held", "fixture");
    const start = await readServerPosition(r, bot);
    if (start.x - home.x < 40 || (await count()) !== 23)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 4; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint(
        "margin-" +
          (op?.kind === "move_to" && op.position.x < 0
            ? "back"
            : (op?.kind ?? "none")),
      );
      if (!step || !op || !["equip", "collect_item"].includes(op.kind))
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await room.supply(
        step,
        async (action) => {
          const result = await body.execute(action);
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(500);
      if ((await count()) === 24) break;
    }
    if (
      (await count()) !== 24 ||
      (await readServerPosition(r, bot)).x < 25 ||
      (await readInventoryCount(r, bot, "torch", "#lit", "fixture")) !== 22
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("margin-ore-collected");
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("kill @e[tag=margin_ore]");
    await r.command("fill -27 213 10 32 213 14 air");
    await r.command("fill -27 212 10 32 212 14 air");
  }
}

async function interruptedChestTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const a = { x: 10, y: 207, z: -15 },
    b = { ...a, x: 12 };
  const dimension = client.survey.context().dimension;
  const item = "netherite_chestplate";
  const positions = [a, b];
  store.writeRoom(
    roomSchema.parse({
      zones: positions.map((p, i) => ({
        id: i + 1,
        kind: "supply",
        dimension,
        a: p,
        b: p,
      })),
      storageMemory: positions.map((position) => ({
        dimension,
        position,
        at: Date.now(),
        stock: { [item]: 1 },
        space: {},
      })),
    }),
  );
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill 7 206 -17 14 206 -4 stone",
      "fill 7 207 -17 14 210 -4 air",
      ...positions.flatMap((p) => [
        "setblock " + String(p.x) + " 207 -15 chest[facing=south]",
        "item replace block " +
          String(p.x) +
          " 207 -15 container.0 with " +
          item,
      ]),
      "tp " + bot + " 10.5 207 -12.5 180 0",
      'summon husk 10.5 207 -6.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["supply_intercept"]}',
      "damage " + bot + " 12 minecraft:generic",
    ])
      await r.command(cmd);
    await delay(550);
    const room = makeRoom(client, store);
    const next = async () => room.provision(await body.observe(), () => false);
    const distance = async () =>
      (await body.observe()).perception.nearbyHostiles?.entities.find(
        (e) => e.name === "husk",
      )?.distance;
    const isTrip = (
      step: NonNullable<Awaited<ReturnType<typeof next>>>,
    ): step is Trip => "storage" in step;
    const far = await distance();
    const start = await next();
    checkpoint(
      "intercept-plan-" +
        (start?.op?.kind ?? "none") +
        "-" +
        String(Math.floor(far ?? -1)) +
        "-" +
        String(Math.floor(client.survey.context().health)),
    );
    if (
      !far ||
      !start ||
      !isTrip(start) ||
      start.take?.item !== item ||
      key(start.storage.position) !== key(a) ||
      start.op?.kind !== "open_window" ||
      client.survey.context().health >= 14
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("intercept-first");
    // Inject the two recorded results at the executor boundary. Preserve
    // real inventory, threat observations, selection and the second transfer.
    let active = true;
    const calls: string[] = [];
    await room.supply(
      start,
      async (op) => {
        calls.push(op.kind);
        if (op.kind === "move_to") {
          await r.command("tp @e[tag=supply_intercept] 10.5 207 -9.5");
          active = false;
        }
        return null;
      },
      () => active,
    );
    await delay(300);
    const near = await distance();
    if (!near || near >= far || calls.join(",") !== "open_window,move_to")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const retry = await next();
    checkpoint("intercept-retry-" + (retry?.op?.kind ?? "none"));
    if (
      !retry ||
      !isTrip(retry) ||
      retry.take?.item !== item ||
      key(retry.storage.position) !== key(b) ||
      retry.op?.kind !== "open_window"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("intercept-switched");
    await r.command("kill @e[tag=supply_intercept]");
    await delay(300);
    const run: Execute = async (op) => {
      if (op.kind === "open_window" && op.target.kind === "block")
        await body.execute({
          kind: "look",
          target: {
            x: op.target.position.x + 0.5,
            y: op.target.position.y + 0.5,
            z: op.target.position.z + 0.5,
          },
        });
      const result = await body.execute(op);
      checkpoint("intercept-" + op.kind + "-" + result.status);
      return result.status === "successful" ? body.observe() : null;
    };
    await room.supply(retry, run, () => true);
    await delay(600);
    const equip = await next();
    if (!equip || equip.op?.kind !== "equip" || equip.op.item !== item)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await room.supply(equip, run, () => true);
    await r.command("scoreboard players set #worn fixture 0");
    await r.command(
      "execute if items block 10 207 -15 container.0 netherite_chestplate unless items block 12 207 -15 container.0 netherite_chestplate if items entity " +
        bot +
        " armor.chest netherite_chestplate run scoreboard players set #worn fixture 1",
    );
    if ((await readScore(r, "#worn", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    store.close();
    await r.command("kill @e[tag=supply_intercept]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill 7 206 -17 14 210 -4 air");
  }
}

async function stockFloorTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  bob = false,
) {
  const store = CompanionStore.open(":memory:");
  const local = { x: 10, y: 207, z: -15 };
  const upper = [
    { ...local, y: 231 },
    { ...local, x: 13, y: 232 },
  ];
  const dimension = client.survey.context().dimension;
  store.writeRoom(
    roomSchema.parse({
      zones: [local, ...upper].map((p, i) => ({
        id: i + 1,
        kind: "supply",
        dimension,
        a: p,
        b: p,
      })),
    }),
  );
  try {
    for (const cmd of [
      "time set 3000",
      "effect give " + bot + " saturation 1 4 true",
      "fill 7 206 -17 13 210 -10 bedrock",
      "fill 9 207 -15 11 209 -12 air",
      "setblock 10 207 -15 chest[facing=south]",
      "setblock 10 231 -15 chest",
      "setblock 13 232 -15 chest",
      "setblock 11 207 -13 stone",
      "item replace block 10 207 -15 container.0 with iron_pickaxe",
      "tp " + bot + " 10.5 207 -12.5 180 0",
      "clear " + bot,
      "give " + bot + " bread 5",
      "give " + bot + " torch 18",
    ])
      await r.command(cmd);
    await delay(850);
    const room = makeRoom(client, store);
    const count = () =>
      readInventoryCount(r, bot, "iron_pickaxe", "#held", "fixture");
    let failures = 0;
    const dispatch: Execute = async (op) => {
      const result = await body.execute(op);
      if (op.kind === "move_to" && result.status === "failed") {
        failures++;
        if (bob) {
          // Keep the real failed ascent. Recreate the transient vertical
          // displacement at completion, then let gravity settle the player.
          await r.command("tp " + bot + " 10.5 208.35 -12.5 180 0");
          for (
            let i = 0;
            i < 30 && client.survey.context().position.y < 208;
            i++
          )
            await delay(10);
          if (client.survey.context().position.y < 208)
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          checkpoint("floor-raised");
        }
      }
      checkpoint("floor-" + op.kind + "-" + result.status);
      return result.status === "successful" ? body.observe() : null;
    };
    const opened = await dispatch(
      { kind: "open_window", target: { kind: "block", position: local } },
      "",
    );
    if (!opened?.window || (await count()) !== 0)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    room.noteInspection(local, opened);
    await dispatch({ kind: "window_close" }, "");
    if (bob) {
      await r.command("fill 9 207 -15 11 207 -12 water replace air");
      await delay(550);
      if (!(await body.observe()).self.inWater)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    const start = await readServerPosition(r, bot);
    for (let i = 0; i < 2; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      checkpoint("floor-plan-" + String(i) + "-" + (step?.op?.kind ?? "none"));
      if (!step || !("storage" in step))
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      const trip = step as Trip;
      if (
        i === 0
          ? trip.op?.kind !== "move_to" ||
            trip.storage.position.y !== 231 ||
            trip.take
          : trip.op?.kind !== "open_window" ||
            trip.take?.item !== "iron_pickaxe" ||
            key(trip.storage.position) !== key(local)
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await room.supply(step, dispatch, () => true);
      await delay(750);
      const p = await readServerPosition(r, bot);
      const held = await count();
      const drift = Math.hypot(start.x - p.x, start.y - p.y, start.z - p.z);
      if (bob)
        checkpoint(`floor-held-${held}-drift-${Math.round(drift * 100)}`);
      if (drift > 0.5 || failures !== 1 || held !== i)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    if (bob) await r.command("fill 9 207 -15 11 207 -12 air replace water");
    const rock = { x: 11, y: 207, z: -13 };
    if (
      !(await dispatch(
        { kind: "equip", item: "iron_pickaxe", destination: "hand" },
        "",
      )) ||
      !(await dispatch({ kind: "dig", position: rock }, ""))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command(
      "execute store success score #cut fixture if block 11 207 -13 air",
    );
    if ((await readScore(r, "#cut", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("floor-pick-and-cut");
    if (bob) return;
    // No empty slot: bread must be skipped, but the torch stack can grow.
    const table = { ...local, x: 9, z: -13 };
    const state = roomSchema.parse({
      relay: {
        dimension,
        work: { ...local, z: -13 },
        entry: { ...local, z: -12 },
        chest: local,
        crafting_table: table,
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
    });
    await r.command("setblock 9 207 -13 crafting_table");
    for (let i = 0; i < 27; i++)
      await r.command(
        "item replace block 10 207 -15 container." +
          String(i) +
          " with " +
          (i === 0 ? "torch 14" : "stone 64"),
      );
    await r.command("give " + bot + " bread 5");
    await r.command("give " + bot + " torch 10");
    await delay(500);
    const boxes = new Stores();
    boxes.refresh(state, client.survey, client.survey.context());
    const step = () => {
      const c = client.survey.context();
      if (!state.relay) throw new SmokeError("WORLD_FIXTURE_FAILED");
      return relayStep(
        client.survey,
        c,
        state.relay,
        c.stock,
        undefined,
        boxes.cacheAt(local, dimension),
        0,
        boxes.recentSpace(local, dimension),
      );
    };
    if (
      !(await dispatch(
        {
          kind: "look",
          target: { x: local.x + 0.5, y: local.y + 0.5, z: local.z + 0.5 },
        },
        "",
      ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const inspect = step();
    if (
      !inspect ||
      !("storage" in inspect) ||
      !(await boxes.run(state, client.survey, inspect, dispatch, () => true)) ||
      boxes.recentSpace(local, dimension)?.bread !== 0 ||
      boxes.recentSpace(local, dimension)?.torch !== 50
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (const withdrawing of [false, true]) {
      if (withdrawing) {
        await r.command("clear " + bot + " torch 6");
        await delay(400);
      }
      const trip = step();
      if (!trip || !("storage" in trip))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const request = withdrawing ? trip.take : trip.deposit;
      if (
        request?.item !== "torch" ||
        request.count !== (withdrawing ? 4 : 2) ||
        !(await boxes.run(state, client.survey, trip, dispatch, () => true))
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await r.command(
        'execute store result score #stored fixture run data get block 10 207 -15 Items[{id:"minecraft:torch"}].count',
      );
      if (
        (await readScore(r, "#stored", "fixture")) !==
          (withdrawing ? 12 : 16) ||
        (await readInventoryCount(r, bot, "torch", "#held", "fixture")) !==
          (withdrawing ? 24 : 26) ||
        (await readInventoryCount(r, bot, "bread", "#held", "fixture")) !== 10
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    checkpoint("relay-full-stack-roundtrip");
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 206 -17 13 232 -10 air");
  }
}

async function wadingStoreTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const position = { x: 10, y: 207, z: -17 };
  const dimension = client.survey.context().dimension;
  store.writeRoom(
    roomSchema.parse({
      zones: [{ id: 1, kind: "supply", dimension, a: position, b: position }],
    }),
  );
  try {
    for (const cmd of [
      "time set 3000",
      "fill 5 206 -20 15 206 -10 stone",
      "fill 5 207 -13 15 207 -10 stone",
      "fill 5 207 -20 15 207 -14 water",
      "setblock 10 207 -17 chest[facing=south]",
      "item replace block 10 207 -17 container.0 with iron_ingot 7",
      "tp " + bot + " 10.5 208 -11.5 180 0",
      "clear " + bot,
    ])
      await r.command(cmd);
    await delay(900);
    const room = makeRoom(client, store);
    const sequence: string[] = [];
    const count = () =>
      readInventoryCount(r, bot, "iron_ingot", "#held", "fixture");
    const remembered = () =>
      roomSchema
        .parse(store.readRoom())
        .storageMemory?.find((m) => key(m.position) === key(position))?.stock
        .iron_ingot ?? 0;
    if ((await count()) !== 0) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const isTrip = (
      action: Parameters<ControlRoom["supply"]>[0],
    ): action is Trip => "storage" in action;
    let requested = 0;
    for (let i = 0; i < 6; i++) {
      const v = await body.observe();
      const step = room.provision(v, () => false, "selection");
      const op = step?.op;
      checkpoint(
        `wade-${i}-${op?.kind ?? "none"}-wet-${Number(v.self.inWater)}`,
      );
      if (
        !step ||
        !op ||
        (i % 3 === 0 && (v.self.inWater || !("storage" in step))) ||
        (i % 3 === 1 && (!v.self.inWater || op.kind !== "open_window")) ||
        (i % 3 !== 1 && op.kind !== "move_to")
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      if (i === 3 || i === 4) {
        if (
          !isTrip(step) ||
          step.take?.item !== "iron_ingot" ||
          step.take.count <= 0
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        if (i === 3) requested = step.take.count;
        if (step.take.count !== requested)
          throw new SmokeError("MOVE_NOT_CONFIRMED");
      }
      await room.supply(
        step,
        async (action) => {
          const result = await body.execute(action);
          sequence.push(action.kind);
          checkpoint("wade-" + action.kind + "-" + result.status);
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(550);
      if (i % 3 === 2) {
        const pos = await readServerPosition(r, bot);
        const held = await count();
        await r.command(
          "execute store result score #left fixture run data get block 10 207 -17 Items[0].count",
        );
        const left = await readScore(r, "#left", "fixture");
        checkpoint(`wade-count-${held}-memory-${remembered()}-left-${left}`);
        if (
          (await body.observe()).self.inWater ||
          pos.z < -13 ||
          held !== (i === 2 ? 0 : Math.min(7, requested)) ||
          remembered() !== 7 - held ||
          left !== 7 - held
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
    }
    if (
      sequence.join(",") !==
      "move_to,open_window,window_close,move_to,move_to,open_window,window_transfer,window_close,move_to"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("wade-checked-supplied-ashore");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 5 206 -20 15 210 -10 air");
  }
}

async function fieldExitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const home = { x: -34, y: 210, z: -15 };
  const plots = [10, 9, 8, 7].map((x) => ({ x, y: 209, z: -15 }));
  const dimension = client.survey.context().dimension;
  const experience = initial(dimension, Date.now());
  experience.side = {
    since: Date.now(),
    until: Date.now() + 180000,
    steps: 9,
    reason: "探索休止",
  };
  const state = roomSchema.parse({
    experience,
    garden: { dimension, anchor: plots[0], plots },
    landmarks: { home },
  });
  try {
    for (const cmd of [
      "fill -10 209 -15 10 209 -15 stone",
      "fill 7 209 -15 10 209 -15 farmland[moisture=7]",
      "fill 7 210 -15 10 210 -15 wheat[age=1]",
      "tp " + bot + " 10.5 210 -14.5 90 0",
    ])
      await r.command(cmd);
    await delay(750);
    const start = await readServerPosition(r, bot);
    if (Math.abs(start.y - 209.9375) > 0.01)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const next = () =>
      fieldExit(
        state,
        client.survey,
        client.survey.context(),
        home,
        () => false,
      );
    state.replant = { position: { x: 9, y: 210, z: -15 }, dimension };
    if (next()) throw new SmokeError("MOVE_NOT_CONFIRMED");
    delete state.replant;
    const leg = next();
    checkpoint(leg ? "field-exit-leg" : "field-exit-stalled");
    if (
      !leg ||
      (await body.execute({ kind: "move_to", position: leg, range: 1 }))
        .status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const end = await readServerPosition(r, bot);
    if (end.x - home.x > 40 || end.y !== 210)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command(
      "execute store success score #rows fixture run execute " +
        plots
          .map(
            (p) =>
              "if block " +
              String(p.x) +
              " 209 -15 farmland if block " +
              String(p.x) +
              " 210 -15 wheat",
          )
          .join(" "),
    );
    if ((await readScore(r, "#rows", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("field-exit-intact-" + String(Math.round(end.x - home.x)));
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -10 209 -15 10 210 -15 air");
  }
}

async function sowLedgeTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const position = { x: 10, y: 210, z: -15 };
  const dimension = client.survey.context().dimension;
  store.writeRoom(roomSchema.parse({ replant: { position, dimension } }));
  try {
    // The usual 2.8-block approach finishes below the field. A stair on
    // the right leads to its edge without jumping on the tilled block.
    for (const cmd of [
      "time set 3000",
      "fill 6 207 -21 16 207 -12 stone",
      "fill 6 208 -21 10 209 -12 dirt",
      "fill 11 208 -14 11 208 -12 dirt",
      "fill 9 209 -15 10 209 -15 farmland[moisture=7]",
      "setblock 8 209 -15 water",
      "setblock 9 210 -15 wheat[age=1]",
      "fill 9 210 -17 9 211 -17 iron_ore",
      "tp " + bot + " 11.5 208 -15.5 90 0",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
      ...["iron_sword", "bread 4", "torch 5", "raw_iron", "wheat_seeds"].map(
        (item) => "give " + bot + " " + item,
      ),
    ])
      await r.command(cmd);
    await delay(850);
    const room = makeRoom(client, store);
    const seeds = () =>
      readInventoryCount(r, bot, "wheat_seeds", "#seed", "fixture");
    if (
      (await seeds()) !== 1 ||
      (await readServerPosition(r, bot)).y !== 208 ||
      client.survey.block({ ...position, y: 209 }) !== "farmland"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Allow a hand change after sowing and then the pickaxe, but
    // require the ore to be removed before any further trip.
    for (let i = 0; i < 5; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      const op = step?.op;
      checkpoint("sow-plan-" + (op?.kind ?? "none"));
      if (op?.kind === "equip") checkpoint("sow-equipped-" + op.item);
      if (
        !step ||
        !op ||
        (i === 0
          ? op.kind !== "move_to"
          : i === 1
            ? op.kind !== "place"
            : op.kind !== "dig" && op.kind !== "equip") ||
        (op.kind === "place" && op.item !== "wheat_seeds") ||
        (op.kind === "dig" && client.survey.block(op.position) !== "iron_ore")
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await executeRepairStep(room, body, dimension, step, "sow-" + op.kind);
      await delay(550);
      const feet = await readServerPosition(r, bot);
      checkpoint(`sow-height-${Math.round(feet.y * 100)}`);
      if (feet.y < 209.9) throw new SmokeError("MOVE_NOT_CONFIRMED");
      if (op.kind === "place") {
        await r.command(
          "execute store success score #sown fixture run execute if block 10 210 -15 wheat",
        );
        const crop = await readScore(r, "#sown", "fixture");
        const count = await seeds();
        const pending = !!roomSchema.parse(store.readRoom()).replant;
        checkpoint(
          `sow-crop-${crop}-seeds-${count}-pending-${Number(pending)}`,
        );
        if (crop !== 1 || count !== 0 || pending)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("sow-wheat");
      }
      if (op.kind === "dig") {
        const { x, y, z } = op.position;
        await r.command(
          `execute store success score #mined fixture run execute if block ${x} ${y} ${z} air`,
        );
        if (
          (await readScore(r, "#mined", "fixture")) !== 1 ||
          client.survey.block(position) !== "wheat"
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("sow-mined");
        return;
      }
    }
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 6 207 -21 16 211 -12 air");
  }
}

async function bedExitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    // Two closer beds across a gap. A third is on the same bank, one step up.
    for (const cmd of [
      "clear " + bot,
      "time set 14000",
      "fill -10 208 -21 -6 208 -18 stone",
      "fill 1 208 -21 15 208 -18 stone",
      "setblock 0 207 -20 stone",
      ...[-7, -9, 12].flatMap((x) => [
        `setblock ${x} 209 -19 red_bed[facing=north,part=foot] strict`,
        `setblock ${x} 209 -20 red_bed[facing=north,part=head] strict`,
      ]),
      "tp " + bot + " 0.5 208 -19.5 -90 0",
    ])
      await r.command(cmd);
    await delay(1250);
    const room = makeRoom(client, store);
    const s = client.survey;
    const start = s.context();
    checkpoint(`beds-found-${s.beds().length}`);
    if (s.beds().length !== 3 || start.tick < 12541 || start.health !== 20)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (const [i, x] of [-7, -9, 1, 12, 12].entries()) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint(`beds-${i}-${op?.kind ?? "none"}`);
      if (
        !step ||
        op?.kind !== (i === 4 ? "sleep" : "move_to") ||
        Math.floor(op.position.x) !== x
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      const results: boolean[] = [];
      await room.supply(
        step,
        async (action) => {
          // Match the normal dispatcher's facing check before using a bed.
          if (action.kind === "sleep") {
            const p = action.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const res = await body.execute(action);
          checkpoint("beds-" + res.status);
          results.push(res.status === "successful");
          return res.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      const success = i >= 2;
      if (
        results.length !== 1 ||
        results[0] !== success ||
        s.context().health !== 20
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      if (i < 4) {
        // Normal supply pauses for 500 ms after a failed move.
        // Read the landing after the jump rather than its apex.
        await delay(room.provisionDue ? 450 : 550);
        const pos = await readServerPosition(r, bot);
        checkpoint(`beds-pos-${Math.floor(pos.x)}-${Math.round(pos.y * 100)}`);
        if (
          i < 2
            ? Math.floor(pos.x) !== 0 || pos.y !== 208
            : i === 2
              ? pos.y !== 209 || Math.floor(pos.x) !== 1
              : pos.x < 10 || pos.y < 209 || pos.y > 209.6
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
    }
    await r.command(
      "execute store success score #rest fixture run execute if block 12 209 -20 red_bed[occupied=true]",
    );
    if (
      (await readScore(r, "#rest", "fixture")) !== 1 ||
      !(await body.observe()).self.sleeping
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("beds-slept");
  } finally {
    store.close();
    await r.command("time set 3000");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -10 207 -21 15 210 -18 air");
  }
}

async function twinDoorsTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const s = client.survey;
  try {
    const room = makeRoom(client, store);
    const dimension = s.context().dimension;
    const wall = (block: string) =>
      r.command("fill 1 208 -20 1 209 -20 " + block);
    for (const scene of ["clear", "brief", "blocked", "clear-again"]) {
      checkpoint("twin-" + scene);
      for (const cmd of [
        "clear " + bot,
        "fill -25 207 -26 9 207 -14 bedrock",
        "fill -20 207 -23 0 211 -17 bedrock hollow",
        ...[0, -20].flatMap((x) =>
          ["lower", "upper"].map(
            (half, i) =>
              `setblock ${x} ${208 + i} -20 oak_door[half=${half},facing=${x === 0 ? "east" : "west"},hinge=right,open=false,powered=false] strict`,
          ),
        ),
        "setblock 6 208 -20 oak_log",
        "give " + bot + " stone_axe",
        "tp " + bot + " -4.5 208 -19.5 -90 0",
      ])
        await r.command(cmd);
      await wall(scene === "blocked" ? "bedrock" : "air");
      await delay(550);
      const start = await readServerPosition(r, bot);
      if (
        Math.abs(start.x + 4.5) > 0.05 ||
        start.y !== 208 ||
        s.block({ x: -1, y: 208, z: -20 }) !== "air" ||
        s.context().health !== 20 ||
        ![0, -20].every((x) => s.block({ x, y: 208, z: -20 }) === "oak_door")
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const trail = s.watchFootfalls();
      const t = Date.now();
      const route = { detour: false };
      const stop = body.onEvent((e) => {
        if (e.type !== "operation_path_updated") return;
        if (e.pathLength >= 30) route.detour = true;
        checkpoint(`twin-${e.status.toLowerCase()}-${e.pathLength}`);
      });
      let done = false;
      const interrupt = async () => {
        if (scene !== "brief") return;
        while (!done && s.context().position.x < -2.3) await delay(25);
        if (done) return;
        await wall("bedrock");
        checkpoint("twin-closed");
        await delay(450);
        await wall("air");
        checkpoint("twin-open");
      };
      const [result] = await Promise.all([
        body
          .execute(
            {
              kind: "move_to",
              position: { x: 5.5, y: 208, z: -19.5 },
              range: 0.6,
            },
            undefined,
            false,
            {
              securePassage: (p) =>
                room.permits(
                  { kind: "use", target: { kind: "block", position: p } },
                  dimension,
                ),
              terrain: () => room.navigation(dimension),
            },
          )
          .finally(() => {
            done = true;
            stop();
          }),
        interrupt(),
      ]);
      const steps = trail()?.steps ?? [];
      const west = Math.min(0, ...steps.map((p) => p[0]));
      checkpoint(
        `twin-${scene}-${result.status}-west${Math.abs(west)}-steps${steps.length}-ms${Date.now() - t}`,
      );
      const end = await readServerPosition(r, bot);
      if (
        (scene === "brief" && !route.detour) ||
        (scene !== "blocked" && (west < -5 || steps.length > 18)) ||
        result.status !== "successful" ||
        Math.abs(end.x - 5.5) > 0.7 ||
        end.y !== 208 ||
        !steps.some(
          ([x, , z]) => x === (scene === "blocked" ? -20 : 0) && z === -20,
        ) ||
        s.context().health !== 20
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      if (
        (
          await body.execute({
            kind: "dig",
            position: { x: 6, y: 208, z: -20 },
          })
        ).status !== "successful"
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await delay(600);
      if (!s.context().stock.oak_log) {
        const drop = (
          await body.observe()
        ).perception.nearbyDroppedItems?.entities.find(
          (d) => d.droppedItem?.name === "oak_log",
        );
        if (drop)
          await body.execute({ kind: "collect_item", entityId: drop.id });
      }
      await delay(300);
      if (
        (await readInventoryCount(r, bot, "oak_log", "#wood", "fixture")) !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("twin-wood");
    }
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -25 207 -26 9 211 -14 air");
  }
}

async function doorwayTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    const room = makeRoom(client, store);
    for (const cmd of [
      "clear " + bot,
      "fill -7 207 -22 7 207 -18 stone_bricks",
      "fill 0 208 -22 0 210 -18 stone_bricks",
      "setblock 0 208 -20 oak_door[half=lower,facing=east,hinge=right,open=false,powered=false] strict",
      "setblock 0 209 -20 oak_door[half=upper,facing=east,hinge=right,open=false,powered=false] strict",
      "tp " + bot + " 0.4875 208 -19.5967 90 0",
    ])
      await r.command(cmd);
    await delay(500);
    const initial = await readServerPosition(r, bot);
    const dimension = client.survey.context().dimension;
    if (
      Math.abs(initial.x - 0.4875) > 0.02 ||
      initial.y !== 208 ||
      client.survey.block({ x: 0, y: 208, z: -20 }) !== "oak_door" ||
      !room.navigation(dimension)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("doorway-start");
    const walk = async (x: number) => {
      const result = await body.execute(
        { kind: "move_to", position: { x, y: 208, z: -19.5 }, range: 0.6 },
        undefined,
        false,
        {
          securePassage: (position) =>
            room.permits(
              { kind: "use", target: { kind: "block", position } },
              dimension,
            ),
          terrain: () => room.navigation(dimension),
        },
      );
      const here = await readServerPosition(r, bot);
      checkpoint("doorway-" + result.status);
      if (
        result.status !== "successful" ||
        Math.abs(here.x - x) > 0.7 ||
        here.y !== 208
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    };
    await walk(-3.5);
    await walk(-5.5);
    await walk(3.5);
    checkpoint("doorway-return");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -7 207 -22 7 210 -18 air");
  }
}

async function workbenchTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "clear " + bot,
      "fill 1 207 -22 22 207 -17 stone",
      "tp " + bot + " 2.5 208 -19.5 -90 0",
      "give " + bot + " diamond 5",
      "give " + bot + " stick 2",
      "give " + bot + " netherite_boots 5",
      "give " + bot + " saddle 29",
    ])
      await r.command(cmd);
    await delay(800);
    // Reproduce an existing indirect question before the remote workshop
    // becomes available. The second room only gets the saved order.
    const first = makeRoom(client, store);
    await first.command(
      {
        request: randomUUID(),
        dimension: client.survey.context().dimension,
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "剣の製作",
            goal: "",
            priority: 50,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "supply", item: "diamond_sword", count: 1 },
          },
        },
      },
      {
        interrupted: () => undefined,
        stop: async () => false,
        resume: async () => false,
        stopped: () => false,
      },
    );
    const job = first.ready(),
      initialView = await body.observe();
    if (
      !job ||
      initialView.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45)
        .length !== 36
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await first.run(
      job,
      initialView,
      async () => null,
      () => true,
    );
    const saved = roomSchema.parse(store.readRoom());
    const question = saved.messages.find(
      (m) => m.job === job.id && m.topic === "question" && !m.resolved,
    );
    if (!question || !/_(log|planks) が不足/u.test(job.phase))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("setblock 19 208 -20 crafting_table");
    await r.command("setblock 13 208 -18 chest");
    const survey = client.survey;
    const setupUntil = Date.now() + 4000;
    while (
      survey.block({ x: 19, y: 208, z: -20 }) !== "crafting_table" ||
      survey.block({ x: 13, y: 208, z: -18 }) !== "chest"
    ) {
      if (Date.now() >= setupUntil)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await delay(100);
    }
    checkpoint("bench-waiting");
    const room = makeRoom(client, store);
    const stop = Date.now() + 30000;
    while (Date.now() < stop) {
      room.sample();
      const next = room.ready();
      if (!next) break;
      await room.run(
        next,
        await body.observe(),
        async (op) => {
          if (op.kind === "open_window" && op.target.kind === "block") {
            const p = op.target.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const result = await body.execute(op);
          checkpoint("bench-" + op.kind + "-" + result.status);
          if (result.status !== "successful") return null;
          return body.observe();
        },
        () => true,
      );
      await delay(250);
    }
    const final = roomSchema.parse(store.readRoom());
    await r.command(
      "execute store result score #boots fixture run execute if items block 13 208 -18 container.* netherite_boots",
    );
    if (
      client.survey.context().position.x < 16 ||
      !final.messages.find((m) => m.id === question.id)?.resolved ||
      !final.jobs.some((j) => j.id === job.id && j.status === "done") ||
      (await readScore(r, "#boots", "fixture")) !== 1 ||
      (await readInventoryCount(
        r,
        bot,
        "diamond_sword",
        "#sword",
        "fixture",
      )) !== 1 ||
      (await readInventoryCount(r, bot, "diamond", "#gems", "fixture")) !== 3 ||
      (await readInventoryCount(r, bot, "stick", "#handle", "fixture")) !== 1 ||
      client.survey.context().stock.netherite_boots !== 4 ||
      client.survey.context().stock.saddle !== 29
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("bench-done");
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 1 207 -22 22 208 -17 air");
    await r.command("kill @e[type=item,x=1,y=207,z=-22,dx=22,dy=4,dz=6]");
  }
}

async function diamondSupplyTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  layout:
    | "straight"
    | "junction"
    | "refill"
    | "waypoint"
    | "shallow"
    | "entrance"
    | "ration"
    | "ration-edge"
    | "ration-walk"
    | "last-slot"
    | "packed-mine" = "straight",
) {
  const edge = layout === "ration-edge";
  const ration = layout === "ration" || layout === "ration-walk" || edge;
  const junction = layout === "junction";
  const waypoint = layout === "waypoint";
  const packed = layout === "packed-mine";
  const last = layout === "last-slot";
  const entrance = layout === "entrance";
  const shallow = layout === "shallow";
  const refill = layout === "refill" || waypoint || shallow || entrance;
  checkpoint(junction ? "diamond-junction" : "diamond-order");
  const store = CompanionStore.open(":memory:");
  try {
    // Independent starting kit: no pick or diamonds. Only the approach
    // wall is visible. No fixture edits between dispatch and readback.
    for (const cmd of [
      "clear " + bot,
      "fill 2 77 -30 9 77 -24 stone",
      "fill 6 78 -29 8 80 -25 stone",
      "setblock 7 79 -27 diamond_ore",
      "setblock 7 78 -27 diamond_ore",
      layout === "ration" || edge
        ? "setblock 4 78 -26 air"
        : "setblock 4 78 -26 crafting_table",
      "give " + bot + " iron_ingot 3",
      "give " + bot + " stick 3",
      ...(last
        ? [
            "give " + bot + " cooked_beef 4",
            "give " + bot + " cobblestone 16",
            "give " + bot + " saddle 31",
          ]
        : []),
      ...(packed
        ? [
            "setblock 4 78 -28 chest",
            "item replace entity " +
              bot +
              " armor.legs with netherite_leggings",
            "give " + bot + " cooked_beef 4",
            "give " + bot + " netherite_leggings 5",
            "give " + bot + " saddle 28",
          ]
        : []),
      ...(refill
        ? [
            "setblock 4 78 -27 stone",
            "setblock 3 79 -27 stone",
            "setblock 2 80 -27 stone",
            "fill -1 81 -28 1 81 -26 stone",
            "setblock -1 82 -27 crafting_table",
          ]
        : []),
      ...(junction
        ? [
            // T junction: one fresh cut, a blind end and an offset passage
            // to the original wall. No artificial movement after setup.
            "fill 2 78 -30 5 79 -24 polished_andesite",
            "fill 2 78 -29 4 79 -29 air",
            "setblock 3 79 -29 stone",
            "fill 3 78 -28 3 79 -27 air",
            "fill 4 78 -27 5 79 -27 air",
            "setblock 2 78 -28 crafting_table",
            "setblock 4 78 -26 crafting_table",
            "tp " + bot + " 2.5 78 -28.5 -90 0",
          ]
        : ["tp " + bot + " 5.5 78 -26.5 -90 0"]),
    ])
      await r.command(cmd);
    await delay(650);
    const world = client.survey;
    const stock = () => world.context().stock;
    if (
      stock().diamond ||
      stock().diamond_sword ||
      stock().stick !== 3 ||
      stock().iron_pickaxe ||
      stock().iron_ingot !== 3 ||
      (await body.observe()).perception.blocks.some(
        (b) => b.name === "diamond_ore",
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (packed || last) {
      if (
        (await body.observe()).self.inventory.filter(
          (i) => i.slot >= 9 && i.slot < 45,
        ).length !== (last ? 35 : 36) ||
        world.context().food !== 20
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint(last ? "last-slot-start" : "packed-mine-full");
    }
    if (ration) {
      checkpoint("ration-setup");
      const plots = [-29, -28, -27, -26, -25, -24].map((z) => ({
        x: 0,
        y: 77,
        z,
      }));
      store.writeRoom(
        roomSchema.parse({
          garden: {
            anchor: plots[0],
            plots,
            dimension: world.context().dimension,
          },
        }),
      );
      for (const command of [
        edge ? "fill 0 77 -30 1 77 -24 stone" : "fill -4 77 -34 1 77 -20 stone",
        ...(layout === "ration" || edge
          ? ["setblock 1 78 -25 crafting_table"]
          : []),
        "fill 0 77 -29 0 77 -24 farmland[moisture=7]",
        "fill 0 78 -29 0 78 -24 wheat[age=7]",
        "setblock 1 78 -29 torch",
        "tp " + bot + " 1.5 78 -26.5 90 0",
        "give " + bot + " wheat_seeds 6",
        "effect give " + bot + " minecraft:hunger 2 170 true",
      ])
        await r.command(command);
      await delay(2550);
      await r.command("damage " + bot + " 10 minecraft:generic");
      await delay(400);
      const { food, health } = world.context();
      if (
        food >= 18 ||
        food < 13 ||
        health < 1 ||
        health >= 12 ||
        stock().bread ||
        stock().wheat
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("ration-hungry");
    }
    const initialHealth = world.context().health;
    let ate = false,
      harvested = false,
      baked = false;
    const meal = {
      replanted: false,
      tool: false,
      walked: false,
      cut: undefined as number | undefined,
    };
    let room = makeRoom(client, store);
    await room.command(
      {
        request: randomUUID(),
        dimension: world.context().dimension,
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "採掘から製作",
            goal: "",
            priority: 50,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "supply", item: "diamond_sword", count: 1 },
          },
        },
      },
      {
        interrupted: () => undefined,
        stop: async () => false,
        resume: async () => false,
        stopped: () => false,
      },
    );
    const job = room.ready();
    if (!job) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const detour = {
      cut: false,
      upstairs: false,
      resumed: false,
      missed: false,
      via: false,
    };
    const landing = { x: 3.5, y: 80, z: -26.5 };
    const visited: string[] = [];
    const cuts = new Set<number>();
    const preparation = new Set<string>();
    const entryFood = world.context().food;
    const progress = {
      pick: false,
      single: false,
      preCraft: false,
      crafted: false,
    };
    let stored = 0;
    const dispatch: Execute = async (op, _phase, _expected, guard) => {
      if (
        packed &&
        op.kind === "window_transfer" &&
        op.direction === "inventory_to_window" &&
        op.item === "netherite_leggings"
      )
        stored++;

      if (packed && op.kind === "open_window" && op.target.kind === "block") {
        const p = op.target.position;
        // Match the runtime: face the box before the visibility check.
        await body.execute({
          kind: "look",
          target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
        });
      }
      // Simulate one failed direct approach. Both subsequent legs
      // must be selected by the planner and traversed by the real body.
      if (
        waypoint &&
        detour.upstairs &&
        !detour.missed &&
        op.kind === "move_to" &&
        op.position.x === 5.5 &&
        op.position.y === 78 &&
        op.position.z === -26.5
      ) {
        detour.missed = true;
        return null;
      }
      const sword = op.kind === "craft" && op.item === "diamond_sword";
      if (sword && stock().diamond === 2) progress.preCraft = true;
      const result = await body.execute(
        op,
        undefined,
        true,
        guard ? { confirmDig: guard } : undefined,
      );
      if (op.kind === "craft" && op.item === "iron_pickaxe") {
        preparation.add("pick-" + result.status);
        if (
          result.failureReason?.code ===
          "no_recipe_for_current_inventory_and_surface"
        )
          preparation.add("pick-recipe-miss");
      }
      if (op.kind === "move_to" && result.status !== "successful")
        preparation.add("walk-failed");
      if (result.status === "successful") {
        if (
          op.kind === "dig" &&
          op.position.x === 7 &&
          op.position.z === -27 &&
          [78, 79].includes(op.position.y)
        )
          cuts.add(op.position.y);
        if (stock().iron_pickaxe) progress.pick = true;
        if (stock().diamond === 1) progress.single = true;
        if (sword) progress.crafted = true;
      }
      if (edge && !ate) {
        if (world.context().position.y < 77 + 15 / 16) {
          checkpoint("ration-left-field");
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        if (
          op.kind === "place" &&
          op.item === "wheat_seeds" &&
          result.status === "successful" &&
          world.block(op.position) === "wheat"
        )
          meal.replanted = true;
      }
      if (ration) {
        if (
          op.kind === "open_window" ||
          (op.kind === "move_to" && op.position.y < 77)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (result.status === "successful") {
          if (
            !baked &&
            op.kind === "move_to" &&
            world.context().position.x >= 2
          )
            meal.walked = true;
          if (
            ate &&
            op.kind === "craft" &&
            op.item === "iron_pickaxe" &&
            stock().iron_pickaxe === 1
          ) {
            meal.tool = true;
            checkpoint("ration-tool");
          }
          if (ate && op.kind === "dig") {
            const { x, y, z } = op.position;
            if (y < 78) {
              checkpoint("ration-floor");
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            }
            if (meal.tool && x === 6 && y === 80 && z >= -29 && z <= -25) {
              meal.cut ??= z;
              checkpoint("ration-cut");
            }
          }
        }
      }
      if (refill && result.status === "successful") {
        const { x, y, z } = world.context().position;
        if (op.kind === "dig" && !detour.upstairs) detour.cut = true;
        if (
          detour.missed &&
          !detour.resumed &&
          op.kind === "move_to" &&
          op.position.x === landing.x &&
          op.position.y === landing.y &&
          op.position.z === landing.z &&
          Math.floor(x) === 3 &&
          Math.floor(y) === 80 &&
          Math.floor(z) === -27
        )
          detour.via = true;
        if (
          detour.upstairs &&
          op.kind === "move_to" &&
          op.position.x === 5.5 &&
          op.position.y === 78 &&
          op.position.z === -26.5 &&
          Math.floor(x) === 5 &&
          Math.floor(y) === 78 &&
          Math.floor(z) === -27
        )
          detour.resumed = true;
      }
      if (junction && op.kind === "move_to" && result.status === "successful") {
        const { x, z } = world.context().position;
        visited.push(String(Math.floor(x)) + "," + String(Math.floor(z)));
      }
      return result.status === "successful" ? body.observe() : null;
    };
    let collected = false;
    let fullWithOre = false;
    const stop = Date.now() + 45000;
    while (Date.now() < stop) {
      room.sample();
      const v = await body.observe(),
        ready = room.ready();
      // Model only the interruption. Travel back must come from the order;
      // no teleport, inventory change or route correction after dispatch.
      if (refill && detour.cut && !detour.upstairs) {
        checkpoint("refill-ascent");
        if (entrance) {
          // Walk both ends before going up. The saved remote route and
          // its intermediate destination are exhausted, not the entrance.
          for (const z of [-25.5, -26.5]) {
            const leg = await body.execute({
              kind: "move_to",
              position: { x: 5.5, y: 78, z },
              range: 0.4,
            });
            const here = cell(world.context().position);
            if (
              leg.status !== "successful" ||
              here.x !== 5 ||
              here.y !== 78 ||
              here.z !== Math.floor(z)
            )
              throw new SmokeError("MOVE_NOT_CONFIRMED");
          }
        }
        if (waypoint) {
          const climbed = await body.execute({
            kind: "move_to",
            position: landing,
            range: 0.5,
          });
          const arrived = cell(world.context().position);
          if (
            climbed.status !== "successful" ||
            arrived.x !== 3 ||
            arrived.y !== 80 ||
            arrived.z !== -27
          )
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          const saved = roomSchema.parse(store.readRoom());
          const e = (saved.experience ??= initial(
            world.context().dimension,
            Date.now(),
          ));
          e.passage = {
            origin: arrived,
            dx: 1,
            dz: 0,
            walked: true,
            at: Date.now(),
          };
          store.writeRoom(saved);
        }
        const trip = await body.execute({
          kind: "move_to",
          position: { x: 0.5, y: 82, z: -26.5 },
          range: 0.65,
        });
        if (
          trip.status !== "successful" ||
          Math.floor(world.context().position.y) !== 82
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (shallow || entrance) {
          // Preserve the gallery actually reached before the interruption.
          // A more recent cut on the upper landing must not hide it.
          const saved = roomSchema.parse(store.readRoom());
          const order = saved.jobs.find((j) => j.id === job.id);
          if (!order?.miningFace) throw new SmokeError("WORLD_FIXTURE_FAILED");
          const e = (saved.experience ??= initial(
            world.context().dimension,
            Date.now(),
          ));
          e.passage = {
            origin: order.miningFace.stance,
            dx: entrance ? 0 : 1,
            dz: entrance ? 1 : 0,
            ...(entrance ? { walkedTo: 1 } : {}),
            walked: true,
            at: Date.now(),
          };
          order.miningFace = entrance
            ? { stance: { x: 65, y: 16, z: -27 }, route: "spent" }
            : { stance: cell(landing) };
          store.writeRoom(saved);
          checkpoint(entrance ? "refill-spent" : "refill-shallow-cut");
        }
        // Drop all planner memory. Only the saved order and fresh
        // observations may determine the return from the workshop.
        room = makeRoom(client, store);
        detour.upstairs = true;
        continue;
      }
      if (stock().diamond === 1) progress.single = true;
      if (stock().diamond === 2) collected = true;
      if (
        last &&
        stock().diamond &&
        v.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45).length === 36
      )
        fullWithOre = true;
      // This diagnostic drives the body directly for eating. The planner
      // owns the crop, crafting and return to the interrupted order.
      if (ration && world.context().food < 20 && stock().bread) {
        const beforeMeal = world.context().food;
        if (
          !harvested ||
          !baked ||
          (edge && !meal.replanted) ||
          (await body.execute({ kind: "consume", item: "bread" })).status !==
            "successful"
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await delay(250);
        if (world.context().food <= beforeMeal || world.context().food < 18)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        ate = true;
        checkpoint("ration-eaten");
      } else if (ready) await room.run(ready, v, dispatch, () => true);
      else {
        const task = room.provision(v, () => false);
        preparation.add(
          !task
            ? "no-task"
            : task.miningJob === job.id
              ? "mining-task"
              : "other-task",
        );
        if (ration && !ate && task?.miningJob)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (task && (packed || last || ration || task.miningJob === job.id)) {
          await room.supply(task, dispatch, () => true);
          if (
            ration &&
            task.op?.kind === "dig" &&
            task.expectedBlock === "wheat" &&
            world.block(task.op.position) !== "wheat"
          )
            harvested = true;
          if (
            ration &&
            task.op?.kind === "craft" &&
            task.op.item === "bread" &&
            stock().bread
          )
            baked = true;
        }
      }
      if (
        roomSchema.parse(store.readRoom()).jobs.find((j) => j.id === job.id)
          ?.status === "done"
      )
        break;
      await delay(200);
    }
    if (refill && (!detour.resumed || (waypoint && !detour.via))) {
      checkpoint("refill-return");
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    if (packed) {
      await r.command(
        "execute store result score #spares fixture run execute if items block 4 78 -28 container.* netherite_leggings",
      );
      const inBox = await readScore(r, "#spares", "fixture");
      checkpoint("packed-mine-stored-" + String(inBox));
      if (
        stored !== 1 ||
        inBox !== 4 ||
        stock().netherite_leggings !== 1 ||
        !world.wornArmor().includes("netherite_leggings") ||
        stock().saddle !== 28
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("packed-mine-preserved");
    }
    if (last) {
      if (
        !fullWithOre ||
        stock().saddle !== 31 ||
        (stock().cobblestone ?? 0) <= 16
      ) {
        checkpoint("last-slot-missing");
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      checkpoint("last-slot-received");
    }
    if (
      ration &&
      (!ate ||
        world.context().health <= initialHealth ||
        stock().iron_pickaxe !== 1 ||
        !meal.tool ||
        meal.cut === undefined ||
        (layout === "ration-walk" && !meal.walked) ||
        (await readInventoryCount(
          r,
          bot,
          "iron_pickaxe",
          "#pick",
          "fixture",
        )) !== 1)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // The crop drops affect which lane the miner enters. Verify the
    // actual three-block cut, its intact floor and the same buried ore.
    const passage = ration
      ? [77, 78, 79, 80]
          .map(
            (y) =>
              "if block 6 " +
              String(y) +
              " " +
              String(meal.cut) +
              (y === 77 ? " stone " : " air "),
          )
          .join("")
      : "if block 6 80 -27 air ";
    checkpoint("diamond-readback");
    await r.command("scoreboard players set #diamond fixture 0");
    await r.command(
      "execute " +
        passage +
        "if block 7 78 -27 air if block 7 79 -27 air if items entity " +
        bot +
        " inventory.* diamond_sword run scoreboard players set #diamond fixture 1",
    );
    await r.command(
      "execute " +
        passage +
        "if block 7 78 -27 air if block 7 79 -27 air if items entity " +
        bot +
        " hotbar.* diamond_sword run scoreboard players set #diamond fixture 1",
    );
    const state = roomSchema.parse(store.readRoom());
    const fork = junctionProgress(visited);
    const verdicts = {
      route: fork === "fork-complete",
      collected,
      sword: stock().diamond_sword === 1 && !stock().diamond,
      job: state.jobs.length === 1 && state.jobs[0]?.status === "done",
      answers: !state.messages.some(
        (m) => m.topic === "question" && !m.resolved,
      ),
      server: (await readScore(r, "#diamond", "fixture")) === 1,
    };
    const mismatch = diamondMismatch(junction, verdicts);
    if (mismatch) {
      if (junction && fork) checkpoint(fork);
      checkpoint(
        "start-hp-" +
          String(Math.floor(initialHealth)) +
          "-food-" +
          String(entryFood),
      );
      for (const phase of preparation) checkpoint(phase);
      // Query after the deadline, never while the planner is acting.
      if (!progress.pick) {
        const held = stock();
        for (const [item, short] of [
          ["iron_ingot", "iron"],
          ["stick", "stick"],
          ["iron_pickaxe", "pick"],
        ] as const) {
          const n = await readInventoryCount(r, bot, item, "#kit", "fixture");
          checkpoint(
            short + "-server-" + String(n) + "-bot-" + String(held[item] ?? 0),
          );
        }
      }
      checkpoint(progress.pick ? "pick-held" : "pick-unseen");
      checkpoint(
        cuts.size === 2 ? "cut-both" : cuts.size === 1 ? "cut-one" : "cut-none",
      );
      checkpoint(progress.single ? "one-held" : "one-unseen");
      checkpoint(progress.preCraft ? "pair-at-craft" : "pair-unseen");
      checkpoint(progress.crafted ? "sword-crafted" : "craft-unconfirmed");
      for (const label of diamondStages(junction, verdicts)) checkpoint(label);
      checkpoint(mismatch);
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 2 77 -30 9 80 -24 air");
    if (ration) {
      await r.command("fill -4 77 -34 1 80 -20 air");
      await r.command("kill @e[type=item,x=0,y=77,z=-30,dx=1,dy=5,dz=7]");
    }
    if (refill) await r.command("fill -1 81 -28 2 82 -26 air");
    await r.command("kill @e[type=item,x=2,y=77,z=-30,dx=8,dy=5,dz=7]");
    await delay(400);
  }
}

// Start near the edge, with part of the player's head below the
// neighbouring overhang. A straight jump can clear the step.
async function cornerRise(body: PlayerBody, r: LocalRcon, bot: string) {
  try {
    for (const cmd of [
      "fill -1 199 -1 5 199 5 stone",
      "fill 0 200 1 4 200 4 stone",
      "setblock 1 202 0 stone",
      "tp " + bot + " 0.775 200 0.441 -90 0",
    ])
      await r.command(cmd);
    await delay(700);
    const start = await readServerPosition(r, bot);
    if (
      start.x <= 0.7 ||
      start.x >= 1 ||
      start.y !== 200 ||
      Math.floor(start.z) !== 0
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (const z of [1, 4]) {
      const walk = await body.execute({
        kind: "move_to",
        position: { x: 4.5, y: 201, z: z + 0.5 },
        range: 0.65,
      });
      const at = cell(await readServerPosition(r, bot));
      checkpoint("corner-rise-" + walk.status + "-" + String(at.y));
      if (
        walk.status !== "successful" ||
        at.x !== 4 ||
        at.y !== 201 ||
        at.z !== z
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    await r.command("scoreboard players set #rise fixture 0");
    await r.command(
      "execute if block 1 202 0 stone if block 0 200 1 stone if block 1 200 1 stone run scoreboard players set #rise fixture 1",
    );
    if ((await readScore(r, "#rise", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("corner-rise-intact");
    return true;
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -1 199 -1 5 202 5 air");
    await delay(400);
  }
}

// A level flush rock floor, an ore hidden below it and exposed ore beyond
// the initial sight range. Only the walking surface may direct the first leg.
async function rockTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  // A straight return is on cooldown. The first stair is outside the
  // initial scan, and retrying the destination cannot count as a leg.
  checkpoint("mine-return-setup");
  try {
    const w = client.survey;
    const home = { x: 42, y: 212, z: 0 };
    await r.command("fill 0 199 -1 30 199 1 stone");
    for (let i = 1; i <= 12; i++)
      await r.command(
        `fill ${30 + i} ${199 + i} -1 ${30 + i} ${199 + i} 1 stone`,
      );
    await r.command("tp " + bot + " 0.5 200 0.5 -90 0");
    await delay(700);
    const trip = new Prospect();
    const c = w.context();
    if (c.position.y !== 200 || w.block({ x: 28, y: 199, z: 0 }) !== "stone")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const available = (a: { survey: Point }) => a.survey.x !== home.x;
    const first = trip.plan(
      w,
      c,
      home,
      () => false,
      [c.position],
      new DecisionChecks(),
      true,
      undefined,
      undefined,
      available,
    );
    checkpoint("mine-return-gallery");
    if (
      !first?.via ||
      !first.returning ||
      first.survey.y !== 200 ||
      first.op?.kind !== "move_to" ||
      (await body.execute(first.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordResult(first, true);
    const landing = w.context();
    if (
      landing.position.x < 24 ||
      landing.position.y !== 200 ||
      !trip.returningToBase
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("mine-return-ascent");
    // The remaining distance is now below 32. Re-enter the normal
    // survey planner with the original destination still unavailable.
    const next = trip.plan(
      w,
      landing,
      home,
      () => false,
      [],
      new DecisionChecks(),
      true,
      undefined,
      undefined,
      available,
    );
    if (
      !next?.via ||
      next.survey.y <= 200 ||
      next.op?.kind !== "move_to" ||
      (await body.execute(next.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #ascent fixture 0");
    await r.command(
      "execute if entity @a[name=" +
        bot +
        ",x=31,y=201,z=-2,dx=12,dy=12,dz=4] if block 28 199 0 stone run scoreboard players set #ascent fixture 1",
    );
    if (
      (await readScore(r, "#ascent", "fixture")) !== 1 ||
      w.context().position.y <= 200
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 0 199 -1 42 212 1 air");
  }
  await diamondSupplyTrial(client, body, r, bot);
  await diamondSupplyTrial(client, body, r, bot, "junction");
  await trafficTrial(client, body, r, bot);
  await galleryTrial(client, body, r, bot);
  // Keep the daylight controls independent of night spawns. The long
  // descent has its own starting equipment and a separate survey history.
  await coverTrial(client, body, r, bot);
  const w = client.survey;
  try {
    checkpoint("outcrop-setup");
    for (const cmd of [
      "time set 3000",
      "fill 24 69 -20 28 69 -16 andesite",
      "setblock 18 69 -18 andesite",
      "setblock 26 68 -18 iron_ore",
      "setblock 36 69 -18 iron_ore",
      "tp " + bot + " 8.5 70 -17.5 -90 0",
    ])
      await r.command(cmd);
    await delay(700);
    const c = w.context();
    if (
      c.rain ||
      w.thunderstorm() ||
      c.tick < 3000 ||
      c.tick >= 4000 ||
      Math.hypot(c.position.x - 8.5, c.position.y - 70, c.position.z + 17.5) >
        0.75 ||
      w.block({ x: 26, y: 69, z: -18 }) !== "andesite"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("outcrop-baseline");
    const ores = () => w.ironSites().filter((p) => w.block(p) === "iron_ore");
    // At radius 48 the exposed face (28 blocks away) and the fixture's
    // eastern ore wall are in range. The deposit under andesite is not visible.
    const exposed = (p: Point) => p.x === 36 && p.y === 69 && p.z === -18;
    const initialOres = ores();
    if (
      !initialOres.some(exposed) ||
      initialOres.some(
        (p) =>
          !exposed(p) &&
          !(p.x === 40 && p.y >= 70 && p.y <= 72 && Math.abs(p.z) <= 6),
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const recent = Array.from({ length: 9 }, (_, i) => ({ x: i, y: 70, z: 1 }));
    const trip = new Prospect();
    // Simulate a missed earlier leg on another bearing. A real walk
    // must still reach the visible outcrop before recording it.
    const missed = trip.plan(
      w,
      c,
      c.position,
      (p) => p.x > c.position.x + 1,
      recent,
    );
    if (!missed || missed.returning)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    trip.recordResult(missed, false, recent);
    if (recent.length !== 9) throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("outcrop-selection");
    const selection = new DecisionChecks();
    const leg = trip.plan(
      w,
      c,
      c.position,
      () => false,
      recent,
      selection,
      true,
    );
    if (!leg || leg.op?.kind !== "move_to") {
      // Diagnose the *expected* fixture surface only after planning failed.
      // Never feed the known destination back to the prospector.
      const expected = { x: 26, y: 70, z: -18 };
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        console.log(
          "outcrop-check",
          JSON.stringify({
            health: c.health,
            food: c.food,
            ready:
              w.block(expected) === "air" &&
              w.block({ ...expected, y: 71 }) === "air",
            visible: w.visibleFloor(expected, true),
            safe: w.safeApproach(expected, "supply"),
            connected: surfaceRoutes(w, c.position, () => false, 37)(expected),
            excluded:
              Math.hypot(
                missed.survey.x - expected.x,
                missed.survey.y - expected.y,
                missed.survey.z - expected.z,
              ) < 15,
            reasons: selection.rows.map((row) => row.detail),
          }),
        );
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    checkpoint("outcrop-target");
    if (
      leg.survey.x < 24 ||
      leg.survey.x > 28 ||
      leg.survey.z < -20 ||
      leg.survey.z > -16 ||
      leg.survey.y !== 70
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("outcrop-move");
    if ((await body.execute(leg.op)).status !== "successful")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("outcrop-arrival");
    const landed = w.context().position;
    if (
      Math.hypot(
        landed.x - leg.op.position.x,
        landed.y - leg.op.position.y,
        landed.z - leg.op.position.z,
      ) > leg.op.range
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordResult(leg, true, recent);
    if (recent.at(-1) !== leg.survey || recent.includes(missed.survey))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("screened");
    const visible = ores();
    if (visible.some((p) => p.x === 26 && p.y === 68 && p.z === -18))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("exposed");
    if (!visible.some(exposed))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("rock-readback");
    await r.command("scoreboard players set #face fixture 0");
    await r.command(
      "execute positioned 26.5 70 -17.5 if entity @a[name=" +
        bot +
        ",distance=..2] if block 26 68 -18 iron_ore if block 26 69 -18 andesite if block 36 69 -18 iron_ore run scoreboard players set #face fixture 1",
    );
    if ((await readScore(r, "#face", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("exposed-dig");
    const area = {
      kind: "source" as const,
      dimension: c.dimension,
      id: 2,
      a: { x: 26, y: 68, z: -18 },
      b: { x: 36, y: 69, z: -18 },
    };
    const supply = roomSchema.parse({
      seq: 3,
      zones: [area],
      jobs: [
        {
          id: 1,
          title: "ore",
          goal: "",
          priority: 50,
          dimension: c.dimension,
          intent: { kind: "supply", item: "iron_ore", count: 1 },
          schedule: { when: "now" },
          deadline: null,
          status: "working",
          next: 0,
          cursor: 0,
          tries: 0,
          approved: [],
          cycles: 0,
          matched: 0,
          start: 0,
          urgent: false,
          triggered: true,
          skipped: [],
          phase: "",
        },
      ],
    });
    const job = supply.jobs[0];
    if (!job) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const nextOre = async () =>
      missionStep(supply, job, await body.observe(), w, w.context()).op;
    const approach = await nextOre();
    if (approach?.kind !== "move_to" || approach.position.x !== 36.5)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command(
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
    );
    await delay(400);
    const walk = await body.execute(approach);
    const ore = { x: 36, y: 69, z: -18 };
    if (
      walk.status !== "successful" ||
      !w
        .ironSites()
        .some((p) => p.x === ore.x && p.y === ore.y && p.z === ore.z)
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const dig = await nextOre();
    if (
      dig?.kind !== "dig" ||
      dig.position.x !== ore.x ||
      dig.position.y !== ore.y ||
      dig.position.z !== ore.z
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    if ((await body.execute(dig)).status !== "successful")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("scoreboard players set #face fixture 0");
    await r.command(
      "execute if block 26 68 -18 iron_ore if block 26 69 -18 andesite if block 36 69 -18 air run scoreboard players set #face fixture 1",
    );
    if ((await readScore(r, "#face", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // The other long-range approaches are blocked. Return on foot,
    // then inspect a different, connected outcrop during the pause.
    checkpoint("local-inspection");
    const home = { x: 8, y: 70, z: -18 };
    const back = trip.plan(
      w,
      w.context(),
      home,
      (p) => Math.floor(p.x) !== 8 || Math.floor(p.z) !== -18,
      recent,
    );
    if (
      !back?.returning ||
      back.op?.kind !== "move_to" ||
      (await body.execute(back.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordResult(back, true, recent);
    await r.command("fill 13 69 -21 13 69 -15 birch_stairs[facing=east]");
    await delay(400);
    if (w.block({ x: 13, y: 69, z: -18 }) !== "birch_stairs")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const memory = initial(c.dimension, Date.now());
    const nearby = (history = memory) =>
      trip.inspect(
        w,
        w.context(),
        home,
        (p) => Math.abs(p.z + 18) > 3 || p.x < 4 || p.x > 22,
        recent,
        true,
        false,
        () => true,
        history,
      );
    const step = nearby();
    if (
      step?.inspection.x !== 18 ||
      step.op?.kind !== "move_to" ||
      (await body.execute(step.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #face fixture 0");
    await r.command(
      "execute positioned 18.5 70 -17.5 if entity @a[name=" +
        bot +
        ",distance=..2] if block 26 68 -18 iron_ore if block 18 69 -18 andesite run scoreboard players set #face fixture 1",
    );
    if ((await readScore(r, "#face", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    trip.recordInspection(step.inspection, true, w, memory);
    if (
      nearby() ||
      recent.includes(step.inspection) ||
      !trip.localWork(Date.now(), c.dimension)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("local-inspection-reload");
    const restored = roomSchema.parse(
      JSON.parse(JSON.stringify({ experience: memory })),
    ).experience;
    if (!restored || (await body.execute(back.op)).status !== "successful")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    // Same return and terrain. Only the restored history distinguishes the
    // empty outcrop from an unvisited candidate.
    if (
      nearby(initial(c.dimension, Date.now()))?.inspection.x !== 18 ||
      nearby(restored)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("setblock 18 69 -18 granite");
    await delay(400);
    const changed = nearby(restored);
    if (
      changed?.inspection.x !== 18 ||
      changed.op?.kind !== "move_to" ||
      (await body.execute(changed.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #face fixture 0");
    await r.command(
      "execute positioned 18.5 70 -17.5 if entity @a[name=" +
        bot +
        ",distance=..2] if block 26 68 -18 iron_ore if block 18 69 -18 granite run scoreboard players set #face fixture 1",
    );
    if ((await readScore(r, "#face", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await r.command("kill @e[type=item,x=34,y=68,z=-20,dx=5,dy=5,dz=5]");
    await r.command("clear " + bot);
    await r.command("fill 13 69 -21 13 69 -15 grass_block");
    await r.command("setblock 18 69 -18 grass_block");
    await r.command("fill 24 69 -20 28 69 -16 grass_block");
    await r.command("setblock 26 68 -18 dirt");
    await r.command("setblock 36 69 -18 grass_block");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await delay(500);
  }
  await longStairTrial(client, body, r, bot);
  return true;
}

// Two remembered repairs, one directly under an intact walking surface.
// Movement to its X/Z is possible but there is no way down. The controller
// must leave that entry pending and actually fill the other opening.
async function lowerTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: -18, y: 70, z: -19 };
  const pit = { x: -10, y: 65, z: -19 };
  const open = { x: -3, y: 69, z: -19 };
  const sealed = { x: -13, y: 69, z: -13 };
  const repairs = [pit, open, sealed].map((position) => ({
    position,
    item: "dirt",
    dimension: "overworld",
    at: Date.now(),
    evidence: "design",
  }));
  store.writeRoom(roomSchema.parse({ landmarks: { home }, repairs }));
  const room = makeRoom(client, store);
  try {
    for (const command of [
      "time set 3000",
      "fill -11 66 -19 -11 68 -19 air",
      "setblock -10 65 -19 air",
      // Same departure height, but the walkable roof is four blocks higher.
      "fill -15 70 -15 -11 73 -11 stone",
      "fill -14 70 -14 -12 72 -12 air",
      "setblock -13 69 -13 air",
      "setblock -3 69 -19 air",
      "give " + bot + " dirt 2",
      "tp " + bot + " -17.5 70 -18.5",
    ])
      await r.command(command);
    await delay(700);
    const w = client.survey;
    if (
      w.block(pit) !== "air" ||
      w.block(sealed) !== "air" ||
      w.block({ x: -14, y: 70, z: -13 }) !== "air" ||
      w.block({ x: -14, y: 73, z: -13 }) !== "stone" ||
      w.block(open) !== "air" ||
      w.block({ x: -11, y: 69, z: -19 }) !== "grass_block" ||
      !w.safeApproach(pit, "supply")
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const pending = () => roomSchema.parse(store.readRoom()).repairs;
    const id = (
      row: Pick<RepairWork["repair"], "dimension" | "item" | "position">,
    ) =>
      JSON.stringify([
        row.dimension,
        row.item,
        row.position.x,
        row.position.y,
        row.position.z,
      ]);
    const initial = repairs.map(id);
    let before: string[] = [];
    for (const kind of ["move_to", "place"]) {
      const step = room.provision(await body.observe(), () => false);
      if (
        !step ||
        !("repair" in step) ||
        id((step as RepairWork).repair) !== initial[1] ||
        step.op?.kind !== kind
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      if (kind === "move_to") {
        before = pending().map(id);
        if (
          !initial.every(
            (site) => before.filter((q) => q === site).length === 1,
          )
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
      }
      checkpoint(kind === "move_to" ? "lower-walk" : "lower-place");
      await room.supply(
        step,
        async (op) => {
          if (op.kind === "place") {
            await body.execute({
              kind: "look",
              target: { x: open.x + 0.5, y: open.y, z: open.z + 0.5 },
            });
          }
          if ((await body.execute(op)).status !== "successful")
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          return body.observe();
        },
        () => true,
      );
      await delay(350);
    }
    checkpoint("lower-readback");
    const left = pending().map(id).sort();
    await r.command("scoreboard players set #lower fixture 0");
    await r.command(
      "execute if block -10 65 -19 air if block -11 69 -19 grass_block if block -3 69 -19 dirt if block -13 69 -13 air if block -14 73 -13 stone run scoreboard players set #lower fixture 1",
    );
    if ((await readScore(r, "#lower", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("lower-memory");
    const expected = before.filter((site) => site !== initial[1]).sort();
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log(
        "lower repairs",
        before.length,
        left.length,
        expected.filter((q) => !left.includes(q)).length,
        left.filter((q) => !expected.includes(q)).length,
      );
    if (JSON.stringify(left) !== JSON.stringify(expected))
      throw new SmokeError("SERVER_READBACK_MISMATCH");

    // Retain both inaccessible sites. A walkable rim exposes the opposite
    // wall of this three-deep shaft, but its floor is outside reach.
    const shaft = [67, 68, 69].map((y) => ({ x: -7, y, z: -19 }));
    await r.command("fill -7 67 -19 -7 69 -19 air");
    await r.command("give " + bot + " dirt 3");
    await delay(600);
    const next = roomSchema.parse(store.readRoom());
    next.repairs.push(
      ...shaft.map((position) => ({
        position,
        item: "dirt",
        dimension: "overworld",
        at: Date.now(),
        evidence: "design" as const,
      })),
    );
    store.writeRoom(next);
    if (shaft.some((q) => w.block(q) !== "air"))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const resumed = makeRoom(client, store);
    let placed = 0;
    let rejectedAt = 0;
    let failedFace: string | undefined;
    let lip: { x: number; z: number } | undefined;
    for (let i = 0; i < 7 && placed < 3; i++) {
      checkpoint("shaft-plan");
      const task = resumed.provision(await body.observe(), () => false);
      if (
        !task ||
        !("repair" in task) ||
        !task.op ||
        !["move_to", "place"].includes(task.op.kind)
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      // Change the final permission check once. The server must see no
      // placement. Walk a second task on the same surface by ordinary Body
      // movement; the next repair approach must use another side.
      if (!rejectedAt && task.op.kind === "place") {
        checkpoint("shaft-declined");
        const before = w.context();
        lip = before.position;
        failedFace = task.op.face;
        await resumed.supply(
          task,
          async (op) => {
            const result = await body.execute(op, undefined, false, {
              confirmPlacement: () => false,
            });
            if (
              result.status !== "failed" ||
              !result.detail?.includes("Placement site changed")
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            rejectedAt = Date.now();
            return null;
          },
          () => true,
        );
        if (
          !rejectedAt ||
          !failedFace ||
          shaft.some((q) => w.block(q) !== "air") ||
          w.context().stock.dirt !== before.stock.dirt
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("shaft-other-task");
        const walk = await body.execute({
          kind: "move_to",
          position: { x: 9.5, y: 70, z: -18.5 },
          range: 0.65,
        });
        if (walk.status !== "successful" || w.context().position.x < 8)
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        continue;
      }
      if (rejectedAt && placed === 0) {
        if (
          !lip ||
          Date.now() - rejectedAt >= 60_000 ||
          (task.op.kind === "move_to" &&
            Math.hypot(task.op.position.x - lip.x, task.op.position.z - lip.z) <
              0.9) ||
          (task.op.kind === "place" &&
            (!task.op.face || task.op.face === failedFace))
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
      }
      const target = shaft[placed];
      if (
        !target ||
        id((task as RepairWork).repair) !==
          id({ dimension: "overworld", item: "dirt", position: target })
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint(
        task.op.kind === "place"
          ? placed === 0
            ? "shaft-bottom"
            : placed === 1
              ? "shaft-middle"
              : "shaft-surface"
          : "shaft-walk",
      );
      await resumed.supply(
        task,
        async (op) => {
          if (op.kind === "place") {
            await body.execute({
              kind: "look",
              target: { x: target.x + 0.5, y: target.y, z: target.z + 0.5 },
            });
          }
          const result = await body.execute(
            op,
            undefined,
            false,
            op.kind === "place"
              ? { confirmPlacement: () => w.block(target) === "air" }
              : undefined,
          );
          if (result.status !== "successful") {
            checkpoint(
              result.detail?.includes("No visible supporting")
                ? "shaft-hidden"
                : "shaft-operation",
            );
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          }
          return body.observe();
        },
        () => true,
      );
      await delay(350);
      checkpoint("shaft-layer");
      if (task.op.kind === "place") placed++;
      if (
        w.context().position.y < 69.99 ||
        shaft.some((q, k) => w.block(q) !== (k < placed ? "dirt" : "air"))
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    checkpoint("shaft-readback");
    await r.command("scoreboard players set #shaft fixture 0");
    await r.command(
      "execute if block -7 67 -19 dirt if block -7 68 -19 dirt if block -7 69 -19 dirt if block -13 69 -13 air if block -10 65 -19 air run scoreboard players set #shaft fixture 1",
    );
    if (
      (await readScore(r, "#shaft", "fixture")) !== 1 ||
      !rejectedAt ||
      placed !== 3 ||
      JSON.stringify(pending().map(id).sort()) !== JSON.stringify(expected)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    return true;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -11 66 -19 -11 67 -19 stone");
    await r.command("setblock -11 68 -19 dirt");
    await r.command("setblock -10 65 -19 stone");
    await r.command("fill -15 70 -15 -11 73 -11 air");
    await r.command("setblock -13 69 -13 grass_block");
    await r.command("setblock -3 69 -19 grass_block");
    await r.command("setblock -7 67 -19 stone");
    await r.command("setblock -7 68 -19 dirt");
    await r.command("setblock -7 69 -19 grass_block");
    await delay(500);
  }
}

async function workshopTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  lowerDrop = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const work = { x: -85, y: 53, z: -20 },
    entry = { ...work, x: -86 },
    chest = { ...work, z: -21 },
    crafting_table = { ...work, z: -19 },
    furnace = { ...chest, x: -84 };
  const experience = initial("overworld", Date.now());
  experience.depart = Date.now();
  experience.descended = true;
  store.writeRoom(
    roomSchema.parse({
      experience,
      landmarks: { home: chest, bed: entry, respawn: { ...work, y: 70 } },
      relay: {
        dimension: "overworld",
        work,
        entry,
        chest,
        crafting_table,
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
    }),
  );
  let room = makeRoom(client, store);
  try {
    if (lowerDrop) {
      // The standalone probe has no preceding kiln terrain setup.
      await r.command("forceload add -100 -22 -81 -18");
      await r.command("fill -100 48 -22 -81 56 -18 stone");
    }
    for (const cmd of [
      "clear " + bot,
      "fill -87 52 -22 -82 56 -18 stone",
      "fill -86 53 -21 -84 54 -19 air",
      "setblock -85 53 -21 chest",
      "setblock -85 53 -19 crafting_table",
      "setblock -86 53 -20 torch",
      "tp " + bot + " -84.5 53 -19.5",
      ...[
        "furnace",
        "stone_pickaxe 2",
        "iron_sword",
        "torch 24",
        "bread 12",
        "birch_planks",
        "raw_iron 24",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1000);
    let fired = false;
    for (let i = 0; i < 10; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      checkpoint("workshop-" + (step?.op?.kind ?? "idle"));
      if (!step?.op) throw new SmokeError("WORLD_FIXTURE_FAILED");
      await room.supply(
        step,
        async (op, _phase, _expected, confirmDig) => {
          const p =
            op.kind === "place"
              ? op.position
              : op.kind === "open_window" && op.target.kind === "block"
                ? op.target.position
                : undefined;
          if (p)
            await body.execute({
              kind: "look",
              target: {
                x: p.x + 0.5,
                y: p.y + (op.kind === "place" ? 0 : 0.5),
                z: p.z + 0.5,
              },
            });
          if (
            (
              await body.execute(
                op,
                undefined,
                false,
                confirmDig ? { confirmDig } : undefined,
              )
            ).status !== "successful"
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          return body.observe();
        },
        () => true,
      );
      if (step.op.kind === "place" && step.op.item === "furnace") {
        // Simulate an unloaded station only for the first planning step.
        // Movement, arrival and the subsequent furnace cycle use Paper.
        for (const command of [
          "fill -100 52 -21 -87 55 -19 stone",
          "fill -99 53 -20 -87 54 -20 air",
          "fill -99 55 -20 -87 55 -20 glowstone",
          "tp " + bot + " -97.5 53 -19.5",
          "clear " + bot + " stone_pickaxe",
          "give " + bot + " stick 5",
          "give " + bot + " cobblestone 3",
        ])
          await r.command(command);
        await delay(650);
        const saved = roomSchema.parse(store.readRoom());
        if (!saved.relay || client.survey.block(furnace) !== "furnace")
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        saved.relay.furnace = furnace;
        // Isolate workshop navigation from opportunistic lighting.
        saved.locks.push("place");
        store.writeRoom(saved);
        const unseen = new Proxy(client.survey, {
          get(target, prop): unknown {
            if (prop === "block")
              return (p: Point) =>
                p.x >= -86 && p.x <= -83 ? null : target.block(p);
            const real: unknown = Reflect.get(target, prop, target);
            return typeof real === "function" ? real.bind(target) : real;
          },
        });
        const recheck = makeRoom(client, store, unseen);
        const back = recheck.provision(
          await body.observe(),
          () => false,
          "selection",
        );
        checkpoint(
          "workshop-recheck-" +
            (back?.op?.kind ?? "idle") +
            (back?.op?.kind === "place" ? "-" + back.op.item : ""),
        );
        if (
          back?.op?.kind !== "move_to" ||
          key(cell(back.op.position)) !== key(work) ||
          !back.phase.includes("記憶した炉")
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        if (
          (await body.execute(back.op)).status !== "successful" ||
          key(cell(client.survey.context().position)) !== key(work)
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        await r.command("clear " + bot + " stick");
        await r.command("clear " + bot + " cobblestone");
        await r.command("give " + bot + " stone_pickaxe 2");
        await delay(500);
        saved.locks.pop();
        store.writeRoom(saved);
        room = makeRoom(client, store);
        if (lowerDrop) {
          await r.command("fill -83 50 -20 -83 51 -20 air");
          await r.command("setblock -83 49 -20 stone");
          await r.command(
            'summon item -82.5 50 -19.5 {Tags:["relay_drop"],Item:{id:"minecraft:raw_iron",count:1},Motion:[0.0d,0.0d,0.0d]}',
          );
          await delay(600);
          const items = (await body.observe()).perception.nearbyDroppedItems;
          if (
            !items?.entities.some(
              (d) =>
                d.droppedItem?.name === "raw_iron" &&
                d.distance <= 4 &&
                Math.floor(d.position.y) === 50,
            )
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          checkpoint("relay-drop-below");
        }
        checkpoint("workshop-rechecked");
      }
      const current = client.survey.context();
      if (cell(current.position).y !== work.y)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const batch = roomSchema.parse(store.readRoom()).smelting;
      if (batch) {
        if (
          batch.ore !== "raw_iron" ||
          batch.position.x !== furnace.x ||
          batch.position.z !== furnace.z
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        fired = true;
        room = makeRoom(client, store);
        await delay(Math.max(0, batch.check - Date.now()) + 900);
      }
      if (
        fired &&
        current.stock.iron_ingot === 1 &&
        current.stock.raw_iron === 23 &&
        cell(current.position).x === -84 &&
        client.survey.block(furnace) === "furnace" &&
        client.survey.block(chest) === "chest" &&
        client.survey.block(crafting_table) === "crafting_table"
      ) {
        checkpoint("workshop-ingot-and-advance");
        if (lowerDrop) {
          await r.command("scoreboard players set #below fixture 0");
          await r.command(
            "execute if entity @e[type=item,tag=relay_drop] run scoreboard players set #below fixture 1",
          );
          if (
            (await readScore(r, "#below", "fixture")) !== 1 ||
            (await readInventoryCount(
              r,
              bot,
              "raw_iron",
              "#cargo",
              "fixture",
            )) !== 23 ||
            (await readInventoryCount(
              r,
              bot,
              "iron_ingot",
              "#cargo",
              "fixture",
            )) !== 1 ||
            Math.floor((await readServerPosition(r, bot)).y) !== work.y
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint("relay-drop-ingot-held");
          return;
        }
        const pending = roomSchema.parse(store.readRoom());
        const remote = { ...work, x: -75 };
        await r.command("setblock -75 53 -20 air");
        pending.repairs.push({
          position: remote,
          item: "stone",
          dimension: "overworld",
          at: Date.now() - 15000,
          evidence: "design",
        });
        store.writeRoom(pending);
        room = makeRoom(client, store);
        await r.command("setblock -83 54 -20 air");
        await r.command("setblock -83 53 -20 coal_ore");
        await body.execute({
          kind: "look",
          target: { x: -82.5, y: 53.5, z: -19.5 },
        });
        await delay(450);
        for (let turn = 0; turn < 4; turn++) {
          const ore = room.provision(
            await body.observe(),
            () => false,
            "selection",
          );
          if (
            !ore?.op ||
            !["equip", "dig", "collect_item"].includes(ore.op.kind)
          )
            break;
          checkpoint("mineral-" + ore.op.kind);
          await room.supply(
            ore,
            async (op, _phase, _expected, confirmDig) => {
              await body.execute(
                op,
                undefined,
                false,
                confirmDig ? { confirmDig } : undefined,
              );
              return body.observe();
            },
            () => true,
          );
          await delay(850);
          if (
            client.survey.context().stock.coal === 1 &&
            client.survey.block({ x: -83, y: 53, z: -20 }) === "air"
          ) {
            checkpoint("mineral-coal-recovered");
            const afterCoal = roomSchema.parse(store.readRoom());
            const site = afterCoal.repairs.findIndex(
              (q) => key(q.position) === key(remote),
            );
            if (site < 0 || client.survey.block(remote) !== "air")
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            afterCoal.repairs.splice(site, 1);
            store.writeRoom(afterCoal);
            for (const command of [
              "clear " + bot,
              "tp " + bot + " -84.5 53 -19.5",
              ...[
                "iron_sword",
                "bread 12",
                "stone_pickaxe 2",
                "birch_log 4",
                "birch_planks 4",
              ].map((item) => "give " + bot + " " + item),
            ])
              await r.command(command);
            await delay(800);
            room = makeRoom(client, store);
            let charcoal = false;
            for (let index = 0; index < 8; index++) {
              const step = room.provision(
                await body.observe(),
                () => false,
                "selection",
              );
              checkpoint("workshop-light-" + (step?.op?.kind ?? "idle"));
              if (
                step?.op?.kind !== "open_window" &&
                step?.op?.kind !== "craft"
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                step,
                async (op) => {
                  if (op.kind === "open_window")
                    await body.execute({
                      kind: "look",
                      target: {
                        x: furnace.x + 0.5,
                        y: furnace.y + 0.5,
                        z: furnace.z + 0.5,
                      },
                    });
                  if ((await body.execute(op)).status !== "successful")
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  return body.observe();
                },
                () => true,
              );
              await delay(600);
              const firing = roomSchema.parse(store.readRoom()).smelting;
              if (firing) {
                if (
                  firing.ore !== "birch_log" ||
                  key(firing.position) !== key(furnace)
                )
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                await delay(Math.max(0, firing.check - Date.now()) + 900);
                room = makeRoom(client, store);
              }
              const stock = client.survey.context().stock;
              if (stock.charcoal) charcoal = true;
              if ((stock.torch ?? 0) >= 8) break;
            }
            if (!charcoal || (client.survey.context().stock.torch ?? 0) < 8)
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("workshop-light-ready");
            // Simulate a camera turn at the end of a real ore approach.
            for (const cmd of [
              "fill -83 52 -20 -79 52 -20 stone",
              "fill -83 53 -20 -79 54 -20 air",
              "setblock -79 53 -20 coal_ore",
            ])
              await r.command(cmd);
            await delay(600);
            await body.execute({
              kind: "look",
              target: { x: -78.5, y: 53.5, z: -19.5 },
            });
            const sight = { turned: false, checked: false };
            for (let i = 0; i < 7; i++) {
              const action = room.provision(
                await body.observe(),
                () => false,
                "selection",
              );
              checkpoint("ore-turn-" + (action?.op?.kind ?? "idle"));
              if (
                !action?.op ||
                !["equip", "move_to", "look", "dig", "collect_item"].includes(
                  action.op.kind,
                )
              )
                break;
              if (action.op.kind === "dig" && !sight.checked)
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                action,
                async (op, _phase, _expected, confirmDig) => {
                  if (
                    (
                      await body.execute(
                        op,
                        undefined,
                        false,
                        confirmDig ? { confirmDig } : undefined,
                      )
                    ).status !== "successful"
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  if (op.kind === "move_to" && !sight.turned) {
                    await body.execute({
                      kind: "look",
                      target: { x: -85, y: 54, z: -19.5 },
                    });
                    sight.turned = true;
                  } else if (op.kind === "look" && sight.turned)
                    sight.checked = true;
                  return body.observe();
                },
                () => true,
              );
              await delay(750);
              if (client.survey.context().stock.coal === 1) break;
            }
            if (
              !sight.checked ||
              client.survey.context().stock.coal !== 1 ||
              client.survey.block({ x: -79, y: 53, z: -20 }) !== "air"
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("ore-turn-recovered");
            // Fail only the direct leg. The stair, alternative movement,
            // subsequent observations and inventory changes are real.
            for (const cmd of [
              "tp " + bot + " -84.5 53 -19.5",
              "fill -81 53 -20 -77 55 -20 air",
              "fill -80 53 -20 -77 53 -20 stone",
              "setblock -77 54 -20 iron_ore",
            ])
              await r.command(cmd);
            await delay(750);
            await body.execute({
              kind: "look",
              target: { x: -76.5, y: 54.5, z: -19.5 },
            });
            const direct = room.provision(
              await body.observe(),
              () => false,
              "selection",
            );
            if (
              direct?.op?.kind !== "move_to" ||
              direct.op.position.x !== -76.5
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await room.supply(
              direct,
              async () => null,
              () => true,
            );
            await delay(850);
            for (let index = 0; index < 6; index++) {
              const leg = room.provision(
                await body.observe(),
                () => false,
                "selection",
              );
              checkpoint("ore-climb-" + (leg?.op?.kind ?? "idle"));
              if (
                !leg?.op ||
                (index === 0 &&
                  (leg.op.kind !== "move_to" ||
                    leg.op.position.x <= -84 ||
                    leg.op.position.x >= -76.5 ||
                    leg.op.position.y !== 54))
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                leg,
                async (op, _phase, _expected, confirmDig) => {
                  if (
                    (
                      await body.execute(
                        op,
                        undefined,
                        false,
                        confirmDig ? { confirmDig } : undefined,
                      )
                    ).status !== "successful"
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  return body.observe();
                },
                () => true,
              );
              await delay(750);
              if (client.survey.context().stock.raw_iron === 1) break;
            }
            if (
              client.survey.context().stock.raw_iron !== 1 ||
              client.survey.block({ x: -77, y: 54, z: -20 }) !== "air"
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("ore-climb-recovered");
            // A second ore block is firm footing, not an open drop.
            for (const cmd of [
              "fill -84 52 -20 -79 52 -18 stone",
              "fill -84 53 -20 -79 55 -18 air",
              "fill -81 51 -19 -81 52 -19 iron_ore",
              "tp " + bot + " -81.5 53 -18.5",
            ])
              await r.command(cmd);
            await delay(750);
            await body.execute({
              kind: "look",
              target: { x: -80.5, y: 52.95, z: -18.5 },
            });
            for (let i = 0; i < 4; i++) {
              const step = room.provision(
                await body.observe(),
                () => false,
                "selection",
              );
              const row = room.decisions[0];
              checkpoint(
                "tread-pass-" +
                  (row?.orePass ?? "none") +
                  "-" +
                  Object.keys(row?.ores.iron_ore ?? {}).join("-"),
              );
              checkpoint("ore-tread-" + (step?.op?.kind ?? "idle"));
              if (
                !step?.op ||
                !["dig", "equip", "collect_item"].includes(step.op.kind) ||
                (step.op.kind === "dig" &&
                  key(step.op.position) !== "-81,52,-19")
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                step,
                async (op, _phase, _expected, confirmDig) => {
                  if (
                    (
                      await body.execute(
                        op,
                        undefined,
                        false,
                        confirmDig ? { confirmDig } : undefined,
                      )
                    ).status !== "successful"
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  return body.observe();
                },
                () => true,
              );
              await delay(750);
              if (client.survey.context().stock.raw_iron === 2) break;
            }
            if (
              client.survey.context().stock.raw_iron !== 2 ||
              client.survey.block({ x: -81, y: 52, z: -19 }) !== "air" ||
              client.survey.block({ x: -81, y: 51, z: -19 }) !== "iron_ore" ||
              (
                await body.execute({
                  kind: "move_to",
                  position: { x: -83.5, y: 53, z: -18.5 },
                  range: 0.6,
                })
              ).status !== "successful" ||
              client.survey.context().position.x > -83
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("ore-tread-recovered");
            const beforeHaul = store.readRoom();
            // Inject only the missing acknowledgement. The world, subsequent
            // planning, resupply and successful craft use the Paper fixture.
            for (const command of [
              "clear " + bot,
              "tp " + bot + " -84.5 53 -19.5",
              ...[
                "iron_sword",
                "bread 12",
                "torch 24",
                "stick 2",
                "iron_ingot 6",
              ].map((item) => "give " + bot + " " + item),
            ])
              await r.command(command);
            await delay(900);
            const fresh = roomSchema.parse(store.readRoom());
            if (!fresh.relay) throw new SmokeError("WORLD_FIXTURE_FAILED");
            // Isolate the workbench from lighting and travel to the coal face.
            fresh.locks.push("place", "move_to", "open_window", "dig");
            fresh.relay.cache = { at: Date.now(), stock: {} };
            fresh.relay.stay = { depart: 1, probes: 2 };
            fresh.storageMemory = [
              {
                position: chest,
                dimension: "overworld",
                at: Date.now(),
                stock: {},
                space: {},
              },
            ];
            store.writeRoom(fresh);
            room = makeRoom(client, store);
            const plan = async () =>
              room.provision(await body.observe(), () => false, "selection");
            const missed = await plan();
            checkpoint(
              "workshop-first-" +
                (missed?.op?.kind === "craft"
                  ? missed.op.item
                  : (missed?.op?.kind ?? "idle")),
            );
            if (
              missed?.op?.kind !== "craft" ||
              missed.op.item !== "iron_pickaxe"
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            const unknown = {
              source: "unknown" as const,
              observedAt: null,
              dimension: null,
              position: null,
              yaw: null,
              pitch: null,
              health: null,
              food: null,
              oxygen: null,
              inWater: null,
              inLava: null,
              onFire: null,
              suffocating: null,
              sleeping: null,
            };
            await room.supply(
              missed,
              async (operation) => {
                store.save({
                  activeOperation: {
                    operationId: "workshop-miss",
                    operation,
                    expectedOutcome: "Craft one iron pickaxe",
                  },
                });
                store.recordOutcome({
                  operation,
                  operationId: "workshop-miss",
                  status: "unverified",
                  summary: "Fixture craft miss",
                  bodyEvidence: {
                    source: "unknown",
                    startedAt: null,
                    completedAt: null,
                    sameLife: true,
                    recoveryRequired: false,
                    reasonCode: null,
                    before: unknown,
                    after: unknown,
                  },
                });
                return null;
              },
              () => true,
            );
            await delay(2100);
            if (store.snapshot().lastOutcome?.operationId !== "workshop-miss")
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            const held = await plan();
            const initialStock = client.survey.context().stock;
            if (
              (held?.op?.kind === "craft" && held.op.item === "iron_pickaxe") ||
              initialStock.stick !== 2 ||
              initialStock.iron_ingot !== 6 ||
              initialStock.iron_pickaxe
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("workshop-miss-held");
            await r.command("give " + bot + " stick 2");
            await delay(650);
            const renewed = await plan();
            checkpoint(
              "workshop-next-" +
                (renewed?.op?.kind === "craft"
                  ? renewed.op.item
                  : (renewed?.op?.kind ?? "idle")),
            );
            if (
              renewed?.op?.kind !== "craft" ||
              renewed.op.item !== "iron_pickaxe"
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            const materials = () => {
              const stock = client.survey.context().stock;
              return [
                stock.iron_ingot ?? 0,
                stock.stick ?? 0,
                stock.iron_pickaxe ?? 0,
              ].join("-");
            };
            const serverMaterials = async () => {
              const counts = [];
              for (const item of ["iron_ingot", "stick", "iron_pickaxe"]) {
                counts.push(
                  await readInventoryCount(r, bot, item, "#craft", "fixture"),
                );
              }
              return counts.join("-");
            };
            const supplied = await serverMaterials();
            checkpoint("workshop-begin-" + supplied);
            if (supplied !== "6-4-0" || materials() !== supplied)
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            let attempted = false;
            await room.supply(
              renewed,
              async (op) => {
                if (
                  attempted ||
                  op.kind !== "craft" ||
                  op.item !== "iron_pickaxe" ||
                  op.count !== 1
                )
                  throw new SmokeError("WORLD_FIXTURE_FAILED");
                attempted = true;
                const result = await body.execute(op);
                const immediate = materials();
                const actual = await serverMaterials();
                checkpoint(
                  "workshop-craft-" +
                    result.status +
                    "-client-" +
                    immediate +
                    "-server-" +
                    actual,
                );
                if (result.status !== "successful" || actual !== "3-2-1")
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                // The recipe result and remaining ingredients can arrive in
                // different slot updates. Only wait after server confirmation.
                for (let poll = 0; poll < 20 && materials() !== actual; poll++)
                  await delay(50);
                if (materials() !== actual) {
                  checkpoint("workshop-unsynced-" + materials());
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                }
                return body.observe();
              },
              () => true,
            );
            if (materials() !== "3-2-1") {
              checkpoint("workshop-after-supply-" + materials());
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            }
            checkpoint("workshop-supplied-and-crafted");
            // The real workshop is loaded. Restore a known gallery in the
            // fixture memory and check departure, without forcing a path.
            for (const item of [
              "iron_helmet",
              "iron_chestplate",
              "iron_leggings",
              "iron_boots",
              "iron_axe",
              "iron_shovel",
              "iron_hoe",
              "shield",
              "raw_iron 45",
            ])
              await r.command("give " + bot + " " + item);
            await delay(700);
            const returnToMine = async (visits: number) => {
              const e = initial("overworld", Date.now());
              e.galleries = [
                { y: 16, line: 1, alongX: true, low: 7, high: 12 },
              ];
              store.writeRoom(
                roomSchema.parse({
                  ...fresh,
                  locks: [],
                  experience: e,
                  relay: { ...fresh.relay, visits, furnace },
                }),
              );
              room = makeRoom(client, store);
              const chosen = await plan();
              const started = !!roomSchema.parse(store.readRoom()).experience
                ?.depart;
              checkpoint(
                "workshop-visit-" +
                  String(visits) +
                  "-" +
                  String(started) +
                  "-" +
                  (chosen?.op?.kind ?? "idle"),
              );
              return started;
            };
            if ((await returnToMine(0)) || !(await returnToMine(1)))
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            checkpoint("workshop-returned");
            await r.command("give " + bot + " raw_iron 80");
            await delay(700);
            if (
              client.survey.context().stock.raw_iron !== 125 ||
              (await returnToMine(1))
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("workshop-quota-met");
            // A partial yield covers departure, but not the reserve.
            for (const cmd of [
              "clear " + bot + " bread",
              "give " + bot + " bread 4",
              "give " + bot + " wheat 15",
              "give " + bot + " wheat_seeds 6",
              "fill -83 53 -21 -83 54 -18 air",
              "fill -83 55 -21 -83 55 -18 glowstone",
              "fill -83 52 -21 -83 52 -18 farmland[moisture=7]",
              "fill -83 53 -21 -83 53 -18 wheat[age=2]",
            ])
              await r.command(cmd);
            const plots = [-21, -20, -19, -18].map((z) => ({
              x: -83,
              y: 52,
              z,
            }));
            store.writeRoom(
              roomSchema.parse({
                landmarks: { home: work },
                provisionUntil: Date.now() + 60000,
                garden: { dimension: "overworld", anchor: plots[0], plots },
                locks: ["place", "move_to", "open_window", "dig", "equip"],
              }),
            );
            room = makeRoom(client, store);
            await delay(800);
            for (let i = 0; i < 4; i++) {
              checkpoint("field-bake-" + String(i));
              const bake = await plan();
              if (bake?.op?.kind !== "craft" || bake.op.item !== "bread")
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                bake,
                async (op) => {
                  if ((await body.execute(op)).status !== "successful")
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  return body.observe();
                },
                () => true,
              );
              await delay(650);
            }
            const bag = client.survey.context().stock;
            checkpoint(
              "field-readback-" + String(bag.bread) + "-" + String(bag.wheat),
            );
            if (
              bag.bread !== 8 ||
              bag.wheat !== 3 ||
              plots.some(
                (p) => client.survey.block({ ...p, y: 53 }) !== "wheat",
              )
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("field-departure-meals");
            // Miss the remembered landing by one block. Only four
            // torches remain, and the old face has already been cut.
            for (const bread of [1, 0]) {
              for (const command of [
                "clear " + bot,
                "fill -90 15 -22 -80 19 -18 stone",
                "fill -88 16 -20 -82 17 -20 air",
                "tp " + bot + " -83.5 16 -19.5",
                "item replace entity " +
                  bot +
                  " weapon.mainhand with stone_pickaxe",
                ...["torch 4", "iron_sword", ...(bread ? ["bread 1"] : [])].map(
                  (item) => "give " + bot + " " + item,
                ),
              ])
                await r.command(command);
              await delay(800);
              const trip = initial("overworld", Date.now());
              trip.depart = Date.now();
              trip.descended = true;
              trip.galleries = [
                { y: 16, line: -20, alongX: true, low: -88, high: -82 },
              ];
              store.writeRoom(
                roomSchema.parse({
                  ...fresh,
                  locks: [],
                  experience: trip,
                  landmarks: { home: { ...work, y: 70 } },
                  relay: { ...fresh.relay, furnace },
                }),
              );
              room = makeRoom(client, store);
              for (let attempt = 0; attempt < 5; attempt++) {
                const next = await plan();
                const op = next?.op;
                checkpoint("reserve-" + (op?.kind ?? "idle"));
                if (
                  !next ||
                  !op ||
                  !["dig", "move_to", "equip", "look"].includes(op.kind) ||
                  (op.kind === "move_to" && op.position.y !== 16)
                )
                  throw new SmokeError("WORLD_FIXTURE_FAILED");
                await room.supply(
                  next,
                  async (action, _phase, _expected, confirmDig) => {
                    if (
                      (
                        await body.execute(
                          action,
                          undefined,
                          false,
                          confirmDig ? { confirmDig } : undefined,
                        )
                      ).status !== "successful"
                    )
                      throw new SmokeError("SERVER_READBACK_MISMATCH");
                    return body.observe();
                  },
                  () => true,
                );
                if (op.kind === "dig") {
                  await delay(450);
                  const { x, y, z } = op.position;
                  await r.command("scoreboard players set #reserve fixture 0");
                  await r.command(
                    `execute if block ${x} ${y} ${z} air if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1] run scoreboard players set #reserve fixture 1`,
                  );
                  if (
                    (await readScore(r, "#reserve", "fixture")) !== 1 ||
                    client.survey.context().stock.torch !== 4 ||
                    (client.survey.context().stock.bread ?? 0) !== bread
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  checkpoint(
                    bread ? "reserve-mined" : "fed-without-reserve-mined",
                  );
                  break;
                }
                if (attempt === 4)
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
              }
            }
            // Reproduce an unproductive ascent below the same workshop.
            // The rejected move is injected, the subsequent craft runs in Paper.
            for (const cmd of [
              "clear " + bot,
              "fill -87 16 -22 -83 20 -18 stone",
              "fill -86 17 -21 -84 19 -19 air",
              "setblock -84 17 -20 crafting_table",
              "tp " + bot + " -84.5 17 -19.5",
              ...[
                "iron_sword",
                "bread 8",
                "torch 32",
                "raw_iron 30",
                "coal",
                "stick 2",
                "cobblestone 12",
              ].map((item) => "give " + bot + " " + item),
            ])
              await r.command(cmd);
            await delay(900);
            store.writeRoom(roomSchema.parse(beforeHaul));
            const fieldRoom = makeRoom(client, store);
            const haul = fieldRoom.provision(
              await body.observe(),
              () => false,
              "selection",
            );
            checkpoint("haul-" + (haul?.op?.kind ?? "idle"));
            if (
              haul?.op?.kind !== "move_to" ||
              haul.op.position.y !== work.y ||
              !haul.deliveryFurnace
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await fieldRoom.supply(
              haul,
              async () => null,
              () => true,
            );
            await delay(800);
            const replacement = fieldRoom.provision(
              await body.observe(),
              () => false,
              "selection",
            );
            checkpoint("haul-recovery-" + (replacement?.op?.kind ?? "idle"));
            if (
              replacement?.op?.kind !== "craft" ||
              replacement.op.item !== "stone_pickaxe"
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await fieldRoom.supply(
              replacement,
              async (op) => {
                if ((await body.execute(op)).status !== "successful")
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                return body.observe();
              },
              () => true,
            );
            await delay(600);
            const recovered = client.survey.context();
            if (
              recovered.stock.stone_pickaxe !== 1 ||
              recovered.stock.raw_iron !== 30 ||
              cell(recovered.position).y !== 17
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("haul-recovered");
            // A short mining leg would consume the next slot. Use the
            // workshop chest now and keep the picks and iron for departure.
            for (const cmd of [
              "clear " + bot,
              "tp " + bot + " -84.5 53 -19.5",
              ...[
                "stone_pickaxe",
                "iron_sword",
                "bread 8",
                "torch 34",
                "raw_iron 38",
                "cobblestone 505",
                "andesite 64",
                "dirt 1216",
              ].map((item) => "give " + bot + " " + item),
            ])
              await r.command(cmd);
            await delay(900);
            const loaded = roomSchema.parse(beforeHaul);
            loaded.storageMemory = [];
            store.writeRoom(loaded);
            const packing = makeRoom(client, store);
            const cargoView = await body.observe();
            const slots = cargoView.self.inventory.filter(
              (i) => i.slot >= 9 && i.slot < 45,
            );
            checkpoint("packing-slots-" + String(slots.length));
            const unload = packing.provision(
              cargoView,
              () => false,
              "selection",
            );
            if (
              slots.length !== 33 ||
              unload?.deposit?.item !== "andesite" ||
              unload.deposit.count !== 64
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await packing.supply(
              unload,
              async (op) => {
                if (op.kind === "open_window")
                  await body.execute({
                    kind: "look",
                    target: {
                      x: chest.x + 0.5,
                      y: chest.y + 0.5,
                      z: chest.z + 0.5,
                    },
                  });
                if ((await body.execute(op)).status !== "successful")
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                return body.observe();
              },
              () => true,
            );
            const packed = client.survey.context().stock;
            if (
              packed.andesite ||
              packed.raw_iron !== 38 ||
              packed.stone_pickaxe !== 1 ||
              packed.cobblestone !== 505 ||
              (
                await body.execute({
                  kind: "move_to",
                  position: { x: entry.x + 0.5, y: entry.y, z: entry.z + 0.5 },
                  range: 0.45,
                })
              ).status !== "successful" ||
              key(cell(client.survey.context().position)) !== key(entry)
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("packing-departed");
            // The copper pickup turns the camera away from another visible ore.
            for (const cmd of [
              "clear " + bot,
              "tp " + bot + " -84.5 53 -19.5",
              "fill -83 52 -20 -81 52 -20 stone",
              "fill -83 53 -20 -81 54 -20 air",
              "setblock -81 53 -20 gold_ore",
              ...["iron_pickaxe", "bread 8", "torch 24", "iron_sword"].map(
                (item) => "give " + bot + " " + item,
              ),
              'summon item -82.5 53 -19.5 {Item:{id:"minecraft:raw_copper",count:1},Motion:[0.0d,0.0d,0.0d]}',
            ])
              await r.command(cmd);
            await delay(800);
            await body.execute({
              kind: "look",
              target: { x: -80.5, y: 53.5, z: -19.5 },
            });
            store.writeRoom(roomSchema.parse(beforeHaul));
            const revisit = makeRoom(client, store);
            const pickupSight = { turned: false, checked: false };
            for (let index = 0; index < 7; index++) {
              const obs = await body.observe();
              const action = revisit.provision(obs, () => false, "selection");
              checkpoint("pickup-vein-" + (action?.op?.kind ?? "idle"));
              if (
                !action?.op ||
                (index === 0 &&
                  (action.op.kind !== "collect_item" ||
                    !obs.perception.blocks.some(
                      (b) => b.name === "gold_ore",
                    ))) ||
                (action.op.kind === "dig" && !pickupSight.checked)
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await revisit.supply(
                action,
                async (op, _phase, _expected, confirmDig) => {
                  if (
                    (
                      await body.execute(
                        op,
                        undefined,
                        false,
                        confirmDig ? { confirmDig } : undefined,
                      )
                    ).status !== "successful"
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  if (op.kind === "collect_item" && !pickupSight.turned) {
                    await body.execute({
                      kind: "look",
                      target: { x: -86, y: 54, z: -19.5 },
                    });
                    pickupSight.turned = true;
                  } else if (op.kind === "look" && pickupSight.turned)
                    pickupSight.checked = true;
                  return body.observe();
                },
                () => true,
              );
              await delay(750);
              if (client.survey.context().stock.raw_gold === 1) break;
            }
            if (
              !pickupSight.checked ||
              client.survey.context().stock.raw_gold !== 1 ||
              client.survey.context().stock.raw_copper !== 1 ||
              client.survey.block({ x: -81, y: 53, z: -20 }) !== "air"
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("pickup-vein-recovered");
            return;
          }
        }
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    store.close();
    if (lowerDrop) {
      await r.command("kill @e[type=item,tag=relay_drop]");
      await r.command("fill -83 50 -20 -83 51 -20 stone");
    }
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("setblock -75 53 -20 stone");
    await r.command("fill -87 52 -22 -82 56 -18 stone");
    if (lowerDrop) await r.command("forceload remove -100 -22 -81 -18");
    await delay(500);
  }
}

async function herdTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const log = (...args: (string | number)[]) => {
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log("herd", ...args);
  };
  try {
    const chest = { x: -1, y: 70, z: 0 };
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "clear " + bot,
      "fill -8 68 -8 9 69 8 grass_block",
      "fill -8 70 -8 9 80 8 air",
      "fill -2 70 -3 5 70 3 oak_fence outline",
      "fill -1 70 -2 4 70 2 air",
      "setblock -2 70 0 crafting_table",
      "setblock -1 70 0 chest",
      "item replace block -1 70 0 container.0 with wheat 16",
      "tp " + bot + " 0.5 70 0.5 -90 5",
      "give " + bot + " bread 16",
      "summon cow 2.5 70 -0.25",
      "summon cow 2.5 70 1.25",
      "summon cow 3.5 70 2.25 {Age:-24000}",
    ])
      await r.command(cmd);
    await delay(550);
    let room = makeRoom(client, store),
      active = true;
    const fed: number[] = [];
    let resumed = false;
    const dispatch: Execute = async (op, _phase, _expected, confirmFeed) => {
      if (op.kind === "open_window")
        await body.execute({
          kind: "look",
          target: { x: -0.5, y: 70.5, z: 0.5 },
        });
      const res = await body.execute(
        op,
        undefined,
        false,
        confirmFeed ? { confirmFeed } : undefined,
      );
      log(op.kind, res.status, client.survey.context().stock.wheat ?? 0);
      if (fed.length === 2 && res.status === "successful") resumed = true;
      if (
        op.kind === "use" &&
        op.target.kind === "entity" &&
        res.status === "successful"
      ) {
        fed.push(op.target.entityId);
        if (fed.length === 1) active = false;
      }
      return res.status === "successful" ? body.observe() : null;
    };
    const opened = await dispatch(
      { kind: "open_window", target: { kind: "block", position: chest } },
      "",
    );
    if (!opened?.window) return false;
    room.noteInspection(chest, opened);
    await dispatch({ kind: "window_close" }, "");
    await dispatch({ kind: "look", target: { x: 2.5, y: 70.8, z: 0.5 } }, "");
    const view = await body.observe();
    const localCows = () =>
      client.survey
        .herd()
        .animals.filter(
          (e) =>
            e.name === "cow" &&
            e.position.x >= -2 &&
            e.position.x <= 5 &&
            e.position.z >= -3 &&
            e.position.z <= 3,
        );
    const calves = () => localCows().filter((e) => e.age === "young").length;
    if (localCows().length !== 3 || calves() !== 1) return false;
    const task = room.provision(view, () => false, "selection");
    log(
      "task",
      task?.op?.kind ?? "none",
      Number(!!task?.pair),
      Number(room.provisionDue),
      Number(!!task),
    );
    if (!task?.pair) return false;
    await room.supply(task, dispatch, () => active);
    const first = roomSchema.parse(store.readRoom()).breeding;
    log("first", first?.fed ?? 0, client.survey.context().stock.wheat ?? 0);
    if (first?.fed !== 1 || client.survey.context().stock.wheat !== 1)
      return false;
    await client.disconnect("feeding restart");
    await delay(500);
    await client.connect(AbortSignal.timeout(25000));
    await delay(700);
    active = true;
    room = makeRoom(client, store);
    const next = room.provision(await body.observe(), () => false, "selection");
    log("resume", Number(!!next?.pair));
    if (!next?.pair) return false;
    await room.supply(next, dispatch, () => active);
    const record = roomSchema.parse(store.readRoom()).breeding;
    log("outcome", record?.result ?? "none", record?.fed ?? 0, calves());
    const count = async () => {
      await r.command(
        "execute store result score #herd fixture run execute if entity @e[type=minecraft:cow,x=-2,y=69,z=-3,dx=7,dy=4,dz=6]",
      );
      await r.command(
        "execute store result score #grain fixture run execute if items block -1 70 0 container.* wheat",
      );
      return [
        await readScore(r, "#herd", "fixture"),
        await readScore(r, "#grain", "fixture"),
      ];
    };
    const [total, grain] = await count();
    log("counts", total ?? 0, grain ?? 0);
    if (
      total !== 4 ||
      grain !== 14 ||
      record?.result !== "born" ||
      calves() !== 2 ||
      fed.length !== 2 ||
      client.survey.context().stock.bread !== 16
    )
      return false;
    const more = room.provision(await body.observe(), () => false, "selection");
    if (more?.pair || !more?.op) return false;
    log("continue", more.op.kind);
    await room.supply(more, dispatch, () => true);
    return resumed;
  } finally {
    store.close();
  }
}
async function tableTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const inv = (item: string) =>
    readInventoryCount(r, bot, item, "#craft", "fixture");
  for (const cmd of [
    "time set 3000",
    "fill -6 69 -6 6 69 6 stone",
    "fill -6 70 -6 6 75 6 air",
    "setblock 1 70 0 crafting_table",
    "tp " + bot + " 0.5 70 0.5",
  ])
    await r.command(cmd);
  await delay(500);
  for (let i = 0; i < 8; i++) {
    const many = i % 2 === 0;
    for (const cmd of [
      "clear " + bot,
      ...(many
        ? ["iron_sword", "bread 12", "torch 24", "stick 4", "iron_ingot 6"]
        : ["iron_ingot 3", "stick 3"]
      ).map((t) => "give " + bot + " " + t),
    ])
      await r.command(cmd);
    await delay(450);
    const outcome = await body.execute({
      kind: "craft",
      item: "iron_pickaxe",
      count: 1,
    });
    const counts = [
      await inv("iron_ingot"),
      await inv("stick"),
      await inv("iron_pickaxe"),
    ].join("-");
    checkpoint("table-" + String(i) + "-" + outcome.status + "-" + counts);
    const stock = client.survey.context().stock;
    if (
      outcome.status !== "successful" ||
      counts !== (many ? "3-2-1" : "0-1-1") ||
      [stock.iron_ingot ?? 0, stock.stick ?? 0, stock.iron_pickaxe ?? 0].join(
        "-",
      ) !== counts
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  }
  return true;
}

async function riverTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  try {
    const report = (...data: (string | number)[]) => {
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        console.log("river", ...data);
    };
    let room = makeRoom(client, store);
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -6 66 -24 30 69 24 stone",
      "fill -6 70 -24 30 81 24 air",
      "fill 1 67 -24 20 69 24 water",
      "setblock 0 70 -2 crafting_table",
      "setblock 23 70 0 dirt",
      "tp " + bot + " 0.5 70 0.5 -90 10",
      "give " + bot + " oak_planks 5",
    ])
      await r.command(cmd);
    await delay(550);
    let mounted = 0;
    const rides = () => mounted;
    const execute: Execute = async (
      op,
      _phase,
      _expected,
      _guard,
      _timber,
      boatCourse,
    ) => {
      if (op.kind === "dig")
        await body.execute({
          kind: "look",
          target: {
            x: op.position.x + 0.5,
            y: op.position.y + 0.5,
            z: op.position.z + 0.5,
          },
        });
      const result = await body.execute(
        op,
        undefined,
        false,
        boatCourse ? { boatCourse } : undefined,
      );
      const p = await readServerPosition(r, bot);
      const v = await body.observe();
      if (
        op.kind === "mount" ||
        op.kind === "move_vehicle" ||
        op.kind === "dismount"
      ) {
        await r.command("scoreboard players set #ride fixture 0");
        await r.command(
          "execute as " +
            bot +
            " on vehicle if entity @s[type=minecraft:oak_boat] run scoreboard players set #ride fixture 1",
        );
        const riding = await readScore(r, "#ride", "fixture");
        if (op.kind === "mount" && riding === 1) mounted++;
        if (
          riding !== Number(op.kind !== "dismount") ||
          riding !== Number(v.self.mountedEntityId !== null)
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        report("ride", riding, Number(v.self.mountedEntityId !== null));
      }
      const e = client.survey.boats().nearby[0];
      report(
        op.kind,
        result.status,
        Math.round(p.x * 100) / 100,
        p.y,
        Math.round(p.z * 100) / 100,
        e?.position.x ?? 0,
        Number(!!e?.uuid),
        client.survey.context().stock.oak_boat ?? 0,
      );
      return result.status === "successful" ? v : null;
    };
    const trip = async (x: number) => {
      const start = Date.now();
      await room.supply(
        {
          phase: "対岸の作業場所へ",
          op: { kind: "move_to", position: { x, y: 70, z: 0.5 }, range: 1 },
        },
        execute,
        () => true,
      );
      const p = await readServerPosition(r, bot);
      report("trip", Date.now() - start, p.x, p.y);
      return p;
    };
    report(
      "water",
      client.survey.riverCell({ x: 1, y: 70, z: 0 }) ?? "unknown",
    );
    // Submit only the work. Travel, obtaining a boat and the next
    // excavation step must all be chosen by the same persisted job.
    const plot = { x: 23, y: 70, z: 0 };
    await room.command(
      {
        request: randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "対岸の整地",
            goal: "",
            priority: 50,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "clear", a: plot, b: plot },
          },
        },
      },
      {
        interrupted: () => undefined,
        stop: async () => false,
        resume: async () => false,
        stopped: () => false,
      },
    );
    const started = Date.now();
    for (let turn = 0; turn < 4; turn++) {
      const job = room.ready();
      if (!job) break;
      await room.run(job, await body.observe(), execute, () => true);
      if (turn === 0) {
        const arrived = await readServerPosition(r, bot);
        report("mission", Date.now() - started, arrived.x, arrived.y);
        if (arrived.x < 21 || arrived.y !== 70 || rides() !== 1) return false;
      }
    }
    if (
      client.survey.block(plot) !== "air" ||
      roomSchema.parse(store.readRoom()).jobs[0]?.status !== "done"
    )
      return false;
    await client.disconnect("river return");
    await delay(700);
    await client.connect(AbortSignal.timeout(30000));
    await delay(700);
    room = makeRoom(client, store);
    const back = await trip(-1.5);
    if (back.x >= 1 || back.y !== 70 || rides() !== 2) return false;
    for (const cmd of [
      "kill @e[type=minecraft:oak_boat]",
      "fill 13 67 -24 20 69 24 stone",
      "tp " + bot + " 0.5 70 0.5 -90 10",
    ])
      await r.command(cmd);
    await delay(550);
    if ((await trip(14.5)).x > 1) return false;
    await r.command("give " + bot + " oak_planks 5");
    await r.command("fill 13 70 -24 13 73 24 stone");
    await delay(350);
    if (
      (await trip(14.5)).x > 1 ||
      client.survey.context().stock.oak_planks !== 5
    )
      return false;
    await r.command("fill 13 70 -24 13 73 24 air");
    await r.command("summon minecraft:oak_boat 2.5 70 0.5");
    await delay(600);
    if (
      (await trip(14.5)).x > 1 ||
      client.survey.context().stock.oak_planks !== 5
    )
      return false;
    await r.command("kill @e[type=minecraft:oak_boat]");
    await r.command("fill 1 69 3 12 69 3 oak_planks");
    await delay(500);
    if ((await trip(14.5)).x < 13 || rides() !== 2) return false;
    await r.command("fill 1 69 3 12 69 3 water");
    await r.command("tp " + bot + " 0.5 70 0.5 -90 10");
    await delay(550);
    // Independent baseline. The displacement above is fixture setup,
    // not a fourth attempt to reach an identical site with the same bag.
    room = makeRoom(client, store);
    const last = await trip(14.5);
    return last.x >= 13 && last.y === 70 && rides() === 3;
  } finally {
    store.close();
  }
}
async function stackedKilnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const furnace = { x: 0, y: 70, z: 0 };
  const batch = {
    position: furnace,
    dimension: "overworld",
    ore: "birch_log",
    count: 4,
    check: 0,
  };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { x: -1, y: 70, z: 0 } },
      smelting: batch,
    }),
  );
  const inventory = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -6 69 -6 6 69 6 diorite",
      "fill -6 70 -6 6 75 6 air",
      "fill -2 70 -2 3 72 3 stone",
      "fill -1 70 -1 -1 71 2 air",
      "setblock -1 69 0 stone",
      "fill 0 70 1 0 71 2 air",
      "fill 0 70 0 2 71 0 furnace",
      "item replace block 0 70 0 container.2 with charcoal 4",
      "tp " + bot + " -0.5 70 -0.5",
      ...[
        "stick 4",
        "bread 12",
        "iron_sword",
        "stone_pickaxe 2",
        "birch_log 4",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(700);
    const room = makeRoom(client, store);
    const plan = async () =>
      room.provision(await body.observe(), () => false, "selection");
    const step = await plan();
    checkpoint("stacked-" + (step?.op?.kind ?? "none"));
    if (step?.op?.kind !== "open_window")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await executeRepairStep(room, body, "overworld", step, "stacked");
    const position = client.survey.context().position;
    checkpoint(position.z > 1.6 ? "stacked-south" : "stacked-near");
    if (
      position.z <= 1.6 ||
      roomSchema.parse(store.readRoom()).smelting ||
      (await inventory("charcoal")) !== 4 ||
      (await inventory("birch_log")) !== 4
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command(
      "execute store success score #empty fixture run execute unless data block 0 70 0 Items[0]",
    );
    if ((await readScore(r, "#empty", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("stacked-collected");
    const next = await plan();
    if (next?.op?.kind !== "craft" || next.op.item !== "torch")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await executeRepairStep(room, body, "overworld", next, "stacked-light");
    const torches = await inventory("torch");
    if (!torches || torches + 4 * (await inventory("charcoal")) !== 16)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("stacked-torches");
    return true;
  } finally {
    store.close();
  }
}

async function distributionTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  parallel: boolean,
  construction = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 0, y: 70, z: 0 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      locks: construction && !parallel ? ["place"] : [],
    }),
  );
  let room = makeRoom(client, store);
  const state = () => roomSchema.parse(store.readRoom());
  const inventory = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -9 69 -9 9 69 9 stone",
      "fill -9 70 -9 9 83 9 air",
      "setblock 0 70 2 crafting_table",
      ...(construction ? ["fill -3 70 -3 3 71 -3 stone"] : []),
      "setblock -3 70 -2 furnace",
      "item replace block -3 70 -2 container.0 with sand 3",
      "setblock 4 70 -2 smoker",
      "setblock 0 70 -2 blast_furnace",
      ...(parallel && !construction
        ? ["setblock -1 70 -2 blast_furnace", "setblock 1 70 -2 blast_furnace"]
        : []),
      "kill @e[type=item,x=-12,y=66,z=-12,dx=24,dy=16,dz=24]",
      "tp " + bot + " 0.5 70 0.5",
      ...[
        "bread 8",
        "torch 32",
        "iron_pickaxe",
        "iron_sword",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "shield",
        "iron_ingot",
        "raw_iron 24",
        "coal 3",
        ...(construction ? ["cobblestone 24"] : []),
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(700);
    const started = Date.now();
    let sites: Point[] = [];
    let resumed = false,
      overlap = false,
      finished = 0;
    const log = (event: string, ...values: number[]) => {
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        console.log("kiln-bank", event, Date.now() - started, ...values);
    };
    const read = async (condition: string) => {
      await r.command("scoreboard players set #line fixture 0");
      await r.command(
        "execute " + condition + " run scoreboard players set #line fixture 1",
      );
      return (await readScore(r, "#line", "fixture")) === 1;
    };
    for (let i = 0; i < 36; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      if (!step?.op) throw new SmokeError("WORLD_FIXTURE_FAILED");
      log(step.op.kind, i);
      if (
        step.op.kind === "craft" &&
        !finished &&
        !(construction && parallel && step.op.item === "furnace" && !resumed)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await executeRepairStep(room, body, "overworld", step, "line");
      const { firing, smelting } = state();
      const active = smelting ? [smelting, ...(firing?.others ?? [])] : [];
      const held = client.survey.context().stock;
      if (finished) {
        if (step.op.kind === "craft") {
          if (
            !/^iron_(helmet|chestplate|leggings|boots)$/u.test(step.op.item) ||
            (await inventory(step.op.item)) !== 1
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          log("next", finished);
          return true;
        }
        continue;
      }
      if (!resumed && smelting) {
        sites = firing?.sites ?? [];
        if (sites.length !== (parallel ? (construction ? 4 : 3) : 1))
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        log("first", smelting.count, sites.length);
        await client.disconnect("furnace restart");
        await delay(700);
        await client.connect(AbortSignal.timeout(30000));
        await delay(700);
        room = makeRoom(client, store);
        resumed = true;
        if (!parallel)
          await delay(Math.max(0, smelting.check - Date.now()) + 400);
        continue;
      }
      if (!resumed) continue;
      log(
        "stocks",
        active.length,
        firing?.outstanding ?? 0,
        held.raw_iron ?? 0,
        held.iron_ingot ?? 0,
      );
      if (!smelting && !firing) {
        finished = Date.now() - started;
        if (
          overlap !== parallel ||
          (construction &&
            (await inventory("cobblestone")) !== (parallel ? 0 : 24)) ||
          (await inventory("raw_iron")) !== 1 ||
          (await inventory("coal")) !== 0 ||
          (await inventory("iron_ingot")) !== 24 ||
          !(await read(
            "if items block -3 70 -2 container.0 minecraft:sand unless data block 4 70 -2 Items[0] " +
              sites
                .map(
                  ({ x }) =>
                    "unless data block " + String(x) + " 70 -2 Items[0]",
                )
                .join(" "),
          ))
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        log("finish", finished);
        continue;
      }
      if (parallel && active.length === 3 && !overlap) {
        overlap = await read(
          active
            .map((b) => b.position)
            .map(
              ({ x }) =>
                "if block " +
                String(x) +
                (construction && x !== 0
                  ? " 70 -2 furnace[lit=true] if items block "
                  : " 70 -2 blast_furnace[lit=true] if items block ") +
                String(x) +
                " 70 -2 container.0 minecraft:raw_iron",
            )
            .join(" "),
        );
        log("concurrent", Number(overlap), ...active.map((b) => b.count));
        if (!overlap) throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      if (smelting && (!parallel || !firing?.outstanding))
        await delay(Math.max(0, smelting.check - Date.now()) + 400);
    }
    return false;
  } finally {
    store.close();
  }
}

async function capacityTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 0, y: 70, z: 0 };
  const reserved = { ...home, x: -3, z: -2 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      zones: [
        {
          id: 1,
          kind: "deny",
          dimension: "overworld",
          a: reserved,
          b: reserved,
        },
      ],
    }),
  );
  let room = makeRoom(client, store);
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -9 69 -9 9 69 9 stone",
      "fill -9 70 -9 9 83 9 air",
      "fill -3 70 -3 3 71 -3 stone",
      "setblock 0 70 2 crafting_table",
      "setblock 0 70 -2 furnace",
      "item replace block 0 70 -2 container.0 with sand 3",
      "setblock -3 70 -2 furnace",
      "tp " + bot + " 0.5 70 0.5",
      ...[
        "bread 8",
        "torch 32",
        "iron_pickaxe",
        "iron_sword",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "shield",
        "raw_iron 24",
        "coal 3",
        "cobblestone 32",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(700);
    let resumed = false;
    const checked = new Set<string>();
    const placed = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        console.log(
          "kiln-bank",
          i,
          step?.op?.kind ?? "idle",
          step?.op?.kind === "place" ? step.op.item : "other",
          step?.op?.kind === "place" || step?.op?.kind === "move_to"
            ? step.op.position.x
            : 0,
          step?.op?.kind === "place" || step?.op?.kind === "move_to"
            ? step.op.position.z
            : 0,
          placed.size,
          checked.size,
          client.survey.context().stock.cobblestone ?? 0,
        );
      if (!step?.op) throw new SmokeError("WORLD_FIXTURE_FAILED");
      if ("input" in step && step.input && !resumed) {
        if (placed.size !== 4 || checked.size !== 4)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        await client.disconnect("workshop restart");
        await delay(700);
        await client.connect(AbortSignal.timeout(30000));
        await delay(700);
        room = makeRoom(client, store);
        resumed = true;
        checked.clear();
        continue;
      }
      if (step.op.kind === "place" && step.op.item === "furnace") {
        if (
          resumed ||
          step.op.position.z !== -2 ||
          placed.has(key(step.op.position))
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        placed.add(key(step.op.position));
      }
      await executeRepairStep(room, body, "overworld", step, "bank", (p) => {
        if (placed.has(key(p))) checked.add(key(p));
      });
      const batch = roomSchema.parse(store.readRoom()).smelting;
      if (!batch) continue;
      const count = (name: string) =>
        readInventoryCount(r, bot, name, "#stock", "fixture");
      await r.command("scoreboard players set #bank fixture 0");
      await r.command(
        "execute if items block 0 70 -2 container.0 minecraft:sand if block -3 70 -2 furnace unless data block -3 70 -2 Items[0] " +
          Array.from(
            { length: 5 },
            (_, i) =>
              "if block " +
              String(i - 2) +
              " 70 -1 air if block " +
              String(i - 2) +
              " 70 -2 furnace",
          ).join(" ") +
          " run scoreboard players set #bank fixture 1",
      );
      if (
        !resumed ||
        checked.size !== 4 ||
        !placed.has(key(batch.position)) ||
        batch.count !== 8 ||
        (await count("cobblestone")) !== 0 ||
        (await count("raw_iron")) !== 16 ||
        (await count("coal")) !== 2 ||
        (await readScore(r, "#bank", "fixture")) !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      return true;
    }
    return false;
  } finally {
    store.close();
  }
}

// Only the controller chooses the next operation. Reload it from the
// recorded batch on each firing, without advancing the server clock.
async function kilnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: -66, y: 70, z: -18 };
  const sites = [
    { item: "stone", position: { ...home, x: -64, z: -17 } },
    { item: "stone", position: { ...home, x: -64, z: -16 } },
    { item: "glass", position: { ...home, x: -67 } },
    { item: "smooth_stone", position: { ...home, z: -16 } },
    { item: "stone_bricks", position: { ...home, x: -64 } },
  ];
  const repairs = sites.map((q) => ({
    ...q,
    dimension: "overworld",
    at: Date.now() - 15000,
    evidence: q.item === "stone" ? "design" : "blast",
  }));
  // The risk callback is advisory. Fence off resources from the other
  // scenarios with the normal deny zones of this isolated room only.
  const min = { x: -119, y: 69, z: -39 },
    // Include the fifth log of the fixture tree in the permitted volume.
    max = { x: -51, y: 74, z: 1 };
  const axes = ["x", "y", "z"] as const;
  const zones = axes.flatMap((axis, i) =>
    [false, true].map((above) => {
      const a = { x: -512, y: -512, z: -512 },
        b = { x: 512, y: 512, z: 512 };
      if (above) a[axis] = max[axis] + 1;
      else b[axis] = min[axis] - 1;
      return {
        id: 1 + 2 * i + Number(above),
        kind: "deny",
        dimension: "overworld",
        a,
        b,
      };
    }),
  );
  const outside = (p: Point) =>
    axes.some((axis) => p[axis] < min[axis] || p[axis] > max[axis]);
  store.writeRoom(roomSchema.parse({ landmarks: { home }, repairs, zones }));
  let room = makeRoom(client, store);
  const state = () => roomSchema.parse(store.readRoom());
  let fetched = false,
    shore = false;
  const fired: string[] = [];
  const cuts = new Set<number>();
  let verifiedLogs = 0;
  try {
    for (const cmd of [
      "time set 2500",
      "forceload add -125 -45 -33 10",
      ...Array.from(
        { length: 10 },
        (_, i) =>
          "fill " +
          String(-125 + i * 9) +
          " 48 -45 " +
          String(-117 + i * 9) +
          " 68 10 stone",
      ),
      ...Array.from(
        { length: 10 },
        (_, i) =>
          "fill " +
          String(-125 + i * 9) +
          " 70 -45 " +
          String(-117 + i * 9) +
          " 103 10 air",
      ),
      "fill -125 69 -45 -36 69 10 grass_block",
    ])
      await r.command(cmd);
    // At this angle the corner is nearer than the first hit on the log.
    // The same sightline must stop at an intervening leaf.
    const crown = { x: -107, y: 74, z: -18 };
    await r.command("setblock -107 73 -18 birch_log");
    await r.command("tp " + bot + " -107.66 70 -17.49");
    await delay(500);
    if (!client.survey.visibleFloor(crown))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("setblock -108 72 -18 birch_leaves[persistent=true]");
    await delay(350);
    if (client.survey.visibleFloor(crown))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // Test the body as well as planning. The temporary log is separate
    // from the fuel tree and cannot contribute inventory to the trial.
    const above = {
      kind: "dig" as const,
      position: { ...crown, y: crown.y - 1 },
    };
    const covered = await body.execute(above);
    if (
      covered.status !== "failed" ||
      client.survey.block(above.position) !== "birch_log"
    ) {
      checkpoint("kiln-covered-log");
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    await r.command("setblock -108 72 -18 air");
    await r.command("setblock -107 73 -18 air");
    checkpoint("crown-sightline");
    await workshopTrial(client, body, r, bot, owner);
    for (const cmd of [
      "fill -109 73 -20 -105 75 -16 birch_leaves[persistent=true]",
      "fill -107 70 -18 -107 74 -18 birch_log",
      "tp " + bot + " -65.5 70 -17.5",
      "setblock -66 70 -20 furnace",
      "setblock -65 70 -20 blast_furnace",
      "setblock -100 70 -13 sand",
      "setblock -102 70 -14 dirt",
      "setblock -102 71 -14 grass_block",
      "setblock -58 70 -11 sand",
      "setblock -58 69 -12 water",
      "give " + bot + " cobblestone 7",
      "give " + bot + " birch_planks 4",
    ])
      await r.command(cmd);
    await delay(1500);
    for (let i = 0; i < 36; i++) {
      const evaluate = async (stage: "preview" | "selection") =>
        room.provision(await body.observe(), outside, stage);
      const preview = await evaluate("preview");
      const step = preview?.shore ? await evaluate("selection") : preview;
      if (
        preview?.shore &&
        (room.decisions[0]?.stage !== "selection" ||
          !room.decisions[0].shore ||
          room.decisions[1]?.stage !== "preview" ||
          !room.decisions[1].shore)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (
        preview?.shore &&
        (!step?.shore || JSON.stringify(step.op) !== JSON.stringify(preview.op))
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (step?.timber && outside(step.timber))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (step?.shore) shore = true;
      checkpoint("kiln-" + (step?.op?.kind ?? "hold").replaceAll("_", "-"));
      if (process.env.COMPANION_SMOKE_PROGRESS === "1") {
        const obs = room.decisions[0];
        console.log(
          "kiln status",
          i,
          obs?.checks
            .filter((c) => c.blocked)
            .map((c) => c.area)
            .join(","),
          client.survey.context().stock.sand ?? 0,
          state().repairs.length,
          step?.phase,
          Math.round(Math.abs(client.survey.context().position.x - home.x)),
          client.survey.context().tick,
          step?.timber
            ? Math.round(
                Math.hypot(step.timber.x - home.x, step.timber.z - home.z),
              )
            : -1,
          !!step?.kilnFuel,
          step?.timber ? step.timber.y - home.y : null,
          client.survey.block({ x: -107, y: 70, z: -18 }) === "birch_log",
          client.survey.safeApproach({ x: -107, y: 70, z: -18 }, "supply"),
          client.survey.trees((p) => p.x === -107 && p.z === -18).length,
          !!client.survey.timberRoute([{ x: -107, y: 70, z: -18 }], home),
        );
      }
      if (
        !step?.op ||
        ![
          "place",
          "craft",
          "open_window",
          "dig",
          "move_to",
          "collect_item",
        ].includes(step.op.kind)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");

      await room.supply(
        step,
        async (op, _phase, expected, confirmDig) => {
          if (op.kind === "dig" && expected === "sand" && !confirmDig)
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          const q =
            op.kind === "place" || (op.kind === "dig" && !!confirmDig)
              ? op.position
              : op.kind === "open_window" && op.target.kind === "block"
                ? op.target.position
                : undefined;
          if (q) {
            await body.execute({
              kind: "look",
              target: {
                x: q.x + 0.5,
                y: q.y + (op.kind === "place" ? 0 : 0.5),
                z: q.z + 0.5,
              },
            });
          }
          const log =
            op.kind === "dig" &&
            op.position.x === crown.x &&
            op.position.z === crown.z &&
            op.position.y >= 70 &&
            op.position.y <= 74
              ? op.position
              : undefined;
          const visible =
            log && client.survey.visibleFloor({ ...log, y: log.y + 1 });
          const result = await body.execute(
            op,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          );
          if (result.status !== "successful") {
            // Fixed labels and fixture-relative numbers only. Keep the
            // exact failed action even when it was a compound supply step.
            checkpoint("kiln-failed-" + op.kind + "-" + result.status);
            if (log) {
              const eye = result.before?.self;
              const distance = eye
                ? Math.hypot(
                    log.x + 0.5 - eye.position.x,
                    log.y + 0.5 - eye.position.y - eye.eyeHeight,
                    log.z + 0.5 - eye.position.z,
                  )
                : null;
              checkpoint(
                "kiln-log-" +
                  String(log.y - 70) +
                  "-" +
                  (visible ? "visible" : "hidden") +
                  "-range-cm-" +
                  (distance === null
                    ? "missing"
                    : String(Math.round(distance * 100))) +
                  "-" +
                  (client.survey.block(log) === "birch_log"
                    ? "remaining"
                    : "changed"),
              );
            }
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          }
          if (log) {
            cuts.add(log.y);
            checkpoint("kiln-log-cut-" + String(log.y - 70));
          }
          return body.observe();
        },
        () => true,
      );
      if (step.op.kind === "dig" || step.op.kind === "collect_item") {
        await delay(400);
        const live = client.survey.context();
        if (
          (live.stock.birch_log ?? 0) > 0 &&
          Math.abs(live.position.x - home.x) > 32
        ) {
          fetched = true;
          const count = live.stock.birch_log ?? 0;
          if (count > verifiedLogs) {
            const held = await readInventoryCount(
              r,
              bot,
              "birch_log",
              "#logs",
              "fixture",
            );
            if (held < count) {
              checkpoint("kiln-log-stock-mismatch");
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            }
            verifiedLogs = held;
            checkpoint("kiln-log-held-" + String(held));
          }
        }
      }
      const batch = state().smelting;
      if (batch) {
        if (batch.position.x !== -66 || batch.position.z !== -20) {
          checkpoint("kiln-wrong-furnace");
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        if ("input" in step && step.input)
          fired.push(batch.ore + "-" + String(batch.count));
        checkpoint("kiln-wait");
        room = makeRoom(client, store);
        await delay(Math.max(0, batch.check - Date.now()) + 600);
      }
      if (sites.every((q) => client.survey.block(q.position) === q.item)) break;
    }
    if (cuts.size !== 5 || !verifiedLogs) {
      checkpoint("kiln-incomplete-timber");
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    checkpoint("kiln-readback");
    await r.command("scoreboard players set #kiln fixture 0");
    const expectedBlocks = [
      "-100 70 -13 air",
      "-100 69 -13 grass_block",
      "-102 71 -14 grass_block",
      "-58 70 -11 sand",
      "-58 69 -12 water",
      "-107 70 -18 air",
      "-107 71 -18 air",
      "-107 72 -18 air",
      "-107 73 -18 air",
      "-107 74 -18 air",
      "-64 70 -17 stone",
      "-64 70 -16 stone",
      "-67 70 -18 glass",
      "-66 70 -16 smooth_stone",
      "-64 70 -18 stone_bricks",
      "-65 70 -20 blast_furnace",
    ];
    await r.command(
      "execute if block " +
        expectedBlocks.join(" if block ") +
        " run scoreboard players set #kiln fixture 1",
    );
    const saved = state();
    // Block updates and the final slot update arrive independently.
    const confirmed = await readScore(r, "#kiln", "fixture");
    // Keep the original combined assertion. On failure, identify the
    // mismatching fixture cells without another full server run.
    if (confirmed !== 1) {
      for (const [index, condition] of expectedBlocks.entries()) {
        await r.command("scoreboard players set #cell fixture 0");
        await r.command(
          "execute if block " +
            condition +
            " run scoreboard players set #cell fixture 1",
        );
        if ((await readScore(r, "#cell", "fixture")) !== 1)
          checkpoint("kiln-mismatch-" + String(index));
      }
    }
    const initialCount = client.survey.context().stock.stone_bricks;
    for (
      let attempt = 0;
      attempt < 20 && client.survey.context().stock.stone_bricks !== 3;
      attempt++
    )
      await delay(50);
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log(
        "kiln checks",
        confirmed,
        fetched,
        shore,
        !!saved.smelting,
        saved.repairs.length,
        fired.join(","),
        initialCount,
        client.survey.context().stock.stone_bricks,
      );
    if (
      confirmed !== 1 ||
      !fetched ||
      !shore ||
      saved.smelting ||
      saved.repairs.some((q) =>
        sites.some(
          (site) =>
            site.position.x === q.position.x &&
            site.position.y === q.position.y &&
            site.position.z === q.position.z,
        ),
      ) ||
      fired.sort().join(",") !==
        "cobblestone-1,cobblestone-2,cobblestone-4,sand-1,stone-1" ||
      client.survey.context().stock.stone_bricks !== 3
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    return true;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -67 70 -20 -64 70 -16 air");
    await r.command("kill @e[type=item,x=-68,y=68,z=-21,dx=6,dy=5,dz=6]");
    await r.command("fill -102 70 -14 -102 71 -14 air");
    await r.command("setblock -58 70 -11 air");
    await r.command("setblock -58 69 -12 grass_block");
    await r.command("forceload remove -125 -45 -33 10");
    await delay(500);
  }
}

async function woundedPickupTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const home = { x: 0, y: 208, z: -16 };
  try {
    for (const cmd of [
      "time set 3000",
      "fill -6 207 -21 24 207 -11 grass_block",
      "tp " + bot + " 0.5 208 -15.5 -90 0",
      "clear " + bot,
      'summon item 17.5 208 -15.5 {Item:{id:"minecraft:iron_sword",count:1},Motion:[0.0d,0.0d,0.0d]}',
      'summon item 3.5 208 -15.5 {Item:{id:"minecraft:bread",count:1},Motion:[0.0d,0.0d,0.0d]}',
      "effect give " + bot + " minecraft:hunger 2 205 true",
    ])
      await r.command(cmd);
    await delay(2300);
    await r.command("damage " + bot + " 16 minecraft:generic");
    await delay(600);
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        losses: [
          {
            dimension,
            site: { ...home, x: 10 },
            at: Date.now() - 30000,
            failed: false,
            carried: ["iron_sword", "bread"],
          },
        ],
      }),
    );
    const room = makeRoom(client, store);
    const view = await body.observe();
    const drops = view.perception.nearbyDroppedItems?.entities ?? [];
    const sword = drops.find((d) => d.droppedItem?.name === "iron_sword");
    const bread = drops.find((d) => d.droppedItem?.name === "bread");
    if (
      !sword ||
      !bread ||
      view.self.health !== 4 ||
      !room.contestedPickup(view, sword.position) ||
      room.contestedPickup(view, bread.position)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const step = room.provision(view, () => false);
    if (step?.op?.kind !== "collect_item" || step.op.entityId !== bread.id)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await executeRepairStep(room, body, dimension, step, "near-meal");
    const count = (name: string) =>
      readInventoryCount(r, bot, name, "#wounded", "fixture");
    if ((await count("bread")) !== 1 || (await count("iron_sword")) !== 0)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // The choice of both pickups is autonomous. Simulate the meal between them.
    if (
      (await body.execute({ kind: "consume", item: "bread" })).status !==
      "successful"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 60 && client.survey.context().health < 6; i++)
      await delay(100);
    const next = room.provision(await body.observe(), () => false);
    checkpoint(
      "pickup-fed-" +
        String(Math.floor(client.survey.context().health)) +
        "-" +
        (next?.op?.kind ?? "none"),
    );
    if (
      client.survey.context().health < 6 ||
      next?.op?.kind !== "collect_item" ||
      next.op.entityId !== sword.id
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await executeRepairStep(room, body, dimension, next, "distant-sword");
    if (
      (await count("iron_sword")) !== 1 ||
      (await count("bread")) !== 0 ||
      (await readServerPosition(r, bot)).x < 15
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("pickup-resumed");
  } finally {
    store.close();
  }
}

// Keep the same distant log and position throughout the departure
// decisions before injury, while hungry and after a meal.
async function hungryTimberTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: -26, y: 208, z: -20 };
  const target = { ...home, x: 40 };
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -29 207 -24 43 207 -16 grass_block",
      "tp " + bot + " 18.5 208 -19.5 -90 0",
      "setblock 40 208 -20 birch_log",
      "setblock 40 209 -20 birch_leaves[persistent=true]",
      "give " + bot + " stone_sword",
      "give " + bot + " cobblestone 3",
      "give " + bot + " wheat 2",
    ])
      await r.command(cmd);
    await delay(1000);
    store.writeRoom(roomSchema.parse({ landmarks: { home } }));
    const room = makeRoom(client, store);
    const preview = async () =>
      room.provision(await body.observe(), () => false, "preview");
    const first = await preview();
    if (first?.timber?.x !== target.x || first.op?.kind !== "move_to")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("timber-ready");
    await r.command("effect give " + bot + " minecraft:hunger 2 205 true");
    await delay(2250);
    await r.command("damage " + bot + " 7 minecraft:generic");
    await delay(600);
    const c = client.survey.context();
    if (
      c.health !== 13 ||
      c.food !== 15 ||
      client.survey.block(target) !== "birch_log"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const hungry = await preview();
    if (
      hungry?.timber ||
      (hungry?.op?.kind === "move_to" && hungry.op.position.x > 30)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("timber-postponed");
    // Supply one meal as a control. The separate recover-work scene
    // checks autonomous retrieval and consumption.
    await r.command("give " + bot + " bread");
    await delay(400);
    if (
      (await body.execute({ kind: "consume", item: "bread" })).status !==
      "successful"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await delay(350);
    await r.command(
      "execute store result score #fed fixture run data get entity " +
        bot +
        " foodLevel",
    );
    const fed = await readScore(r, "#fed", "fixture");
    let next = room.provision(await body.observe(), () => false);
    // Eating may leave a tool unequipped. Honor the actual supply
    // action before checking which destination is chosen.
    if (next?.op?.kind === "equip") {
      await executeRepairStep(room, body, c.dimension, next, "reequip");
      await delay(600);
      next = room.provision(await body.observe(), () => false);
    }
    checkpoint(
      [
        "timber-fed",
        fed,
        Math.floor(client.survey.context().health),
        next?.op?.kind ?? "none",
        next?.timber?.x ?? 0,
      ].join("-"),
    );
    if (fed < 18 || next?.timber?.x !== target.x || next.op?.kind !== "move_to")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await executeRepairStep(room, body, c.dimension, next, "recover");
    if ((await readServerPosition(r, bot)).x <= 30)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("timber-resumed");
  } finally {
    store.close();
  }
}

// Cross the workshop recheck boundary while the main expedition is paused.
// Seed the completed return only. Movement, the next choice and the cut
// use the same controller and player throughout.
async function localTimberTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: "pending" | "early" | "miss" | "split" | "standard",
) {
  const pending = mode === "pending",
    early = mode === "early",
    miss = mode === "miss",
    splitFloor = mode === "split";
  const store = CompanionStore.open(":memory:");
  const home = { x: -26, y: 208, z: -20 };
  const stock = [
    "stone_axe",
    "stone_pickaxe",
    "stone_shovel",
    "stone_sword",
    "stone_hoe",
    "bread 10",
    "torch 59",
    "stick 10",
    "raw_iron 22",
  ];
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -29 207 -24 -2 207 -16 grass_block",
      ...(early
        ? [-26, -18, -10, -3].map((x) => `setblock ${x} 207 -18 sea_lantern`)
        : []),
      ...(pending
        ? [
            "setblock -26 206 -23 stone",
            "setblock -26 207 -23 water",
            "setblock -26 207 -22 farmland[moisture=7]",
          ]
        : []),
      ...(splitFloor
        ? [
            "fill -28 209 -21 -26 209 -19 oak_planks",
            "fill -29 207 -22 -25 207 -18 air",
            "setblock -25 207 -20 oak_planks",
            "tp " + bot + " -25.5 210 -19.5 -90 0",
          ]
        : ["tp " + bot + " -25.5 208 -19.5 -90 0"]),
      "setblock -6 208 -20 birch_log",
      "setblock -6 209 -20 birch_leaves[persistent=true]",
      ...stock.map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(700);
    // The same pad is reused. Loose fixtures must not become supply jobs.
    await r.command(
      "execute store success score #loose fixture if entity @e[type=item,x=-29,y=207,z=-24,dx=27,dy=3,dz=8]",
    );
    if ((await readScore(r, "#loose", "fixture")) !== 0)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("local-timber-clear");
    const now = Date.now();
    const c = client.survey.context();
    if (splitFloor && (c.position.y !== 210 || c.health !== 20))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const experience = initial(c.dimension, now);
    experience.alarm = "鉄の工程が15分停滞";
    if (!early)
      experience.side = {
        since: now - 200000,
        until: now - 10000,
        reason: "照明",
        steps: 10,
      };
    store.writeRoom(
      roomSchema.parse({
        // No pillar or lighting job on the broken floor. Keep the
        // ordinary movement planner and prove it can leave without placing.
        ...(splitFloor ? { locks: ["place"] } : {}),
        landmarks: { home },
        ...(pending
          ? {
              replant: {
                dimension: c.dimension,
                position: { ...home, z: -22 },
              },
            }
          : {}),
        experience,
        expedition: {
          started: now - 200000,
          initial: 0,
          made: 68,
          used: 9,
          frequent: true,
          withdrawn: 0,
          deposited: 0,
          returned: 0,
        },
      }),
    );
    const room = makeRoom(client, store);
    // eslint-disable-next-line @typescript-eslint/dot-notation
    const trip = room["provisioner"]["prospect"];
    trip.resumeWorkshop(c, home, home);
    trip.recordResult({ survey: home, phase: "return", returning: true }, true);
    let crossed = false;
    const fault = { injected: false };
    for (let i = 0; i < (miss ? 12 : 6); i++) {
      const a = room.provision(await body.observe(), () => false);
      const op = a?.op;
      checkpoint(
        "local-timber-" +
          (op?.kind ?? "none") +
          (a?.timber ? "-tree" : "") +
          (op?.kind === "place" && op.item === "torch" ? "-torch" : "") +
          "-" +
          String(Math.floor(client.survey.context().position.x - home.x)),
      );
      if (
        !a ||
        !op ||
        (op.kind !== "move_to" &&
          op.kind !== "equip" &&
          op.kind !== "dig" &&
          op.kind !== "collect_item") ||
        (op.kind === "move_to" && (!a.timber || op.position.x < home.x + 1)) ||
        (op.kind === "dig" && (!crossed || a.expectedBlock !== "birch_log"))
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await room.supply(
        a,
        async (operation, _phase, _expected, guard, water) => {
          if (miss && !fault.injected && operation.kind === "dig") {
            // Fail only the first cut at execution time, leaving that tree
            // intact. The alternate tree is now visible on the same bank.
            if (operation.position.x !== -6)
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await r.command("setblock -5 208 -17 birch_log");
            await r.command(
              "setblock -5 209 -17 birch_leaves[persistent=true]",
            );
            fault.injected = true;
            checkpoint("timber-cut-injected-miss");
            return null;
          }
          if (
            fault.injected &&
            operation.kind === "dig" &&
            operation.position.x !== -5
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          const result = await body.execute(operation, undefined, true, {
            ...(guard ? { confirmDig: guard } : {}),
            ...(water ? { timberWater: water } : {}),
          });
          if (result.status !== "successful")
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          return body.observe();
        },
        () => true,
      );
      await delay(fault.injected ? 750 : 450);
      crossed ||= client.survey.context().position.x - home.x > 16;
      if (client.survey.context().stock.birch_log) break;
    }
    await r.command("scoreboard players set #localTree fixture 0");
    await r.command(
      miss
        ? "execute if block -6 208 -20 birch_log if block -5 208 -17 air run scoreboard players set #localTree fixture 1"
        : "execute if block -6 208 -20 air run scoreboard players set #localTree fixture 1",
    );
    if (
      (pending &&
        (roomSchema.parse(store.readRoom()).replant?.position.z !== -22 ||
          client.survey.context().stock.wheat_seeds ||
          client.survey.block({ ...home, y: 207, z: -22 }) !== "farmland")) ||
      (splitFloor &&
        (client.survey.context().position.y !== 208 ||
          client.survey.context().health !== c.health ||
          client.survey.block({ x: -26, y: 209, z: -20 }) !== "oak_planks")) ||
      (miss && !fault.injected) ||
      !crossed ||
      (await readScore(r, "#localTree", "fixture")) !== 1 ||
      (await readInventoryCount(r, bot, "birch_log", "#logs", "fixture")) !==
        1 ||
      (await readInventoryCount(r, bot, "torch", "#lit", "fixture")) !== 59
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    if (pending) {
      await r.command("setblock -26 207 -23 grass_block");
      await r.command("setblock -26 206 -23 air");
    }
    await r.command("fill -29 207 -24 -2 209 -16 air");
    await delay(500);
  }
}

export async function verifyOrdeal(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  serverDirectory: string,
  create: Create,
  publish: (s: OrdealResult) => void,
) {
  const scenes = {
    kiln: async () => ({
      // Sand covers the grass until collection. Keep the original floor
      // assertion independent of random grass decay during the firings.
      kilnRepair: await withFixedGround(r, () =>
        kilnTrial(client, body, r, bot, owner),
      ),
    }),
    lower: async () => ({
      lowerRepair: await withFixedGround(r, () =>
        lowerTrial(client, body, r, bot, owner),
      ),
    }),
    rock: async () => ({ rockSurvey: await rockTrial(client, body, r, bot) }),
    timber: async () => {
      await localTimberTrial(client, body, r, bot, "early");
      await localTimberTrial(client, body, r, bot, "standard");
      await localTimberTrial(client, body, r, bot, "pending");
      const dryTimber = await timberTrial(client.survey, body, r, bot);
      checkpoint("stumpPickup");
      const stumpPickup = await edgeTrial(client.survey, body, r, bot);
      return { dryTimber, stumpPickup };
    },
    repairs: async () => {
      const repairEscape = await withFixedGround(r, () =>
        hollowTrial(client, body, r, bot, owner),
      );
      checkpoint("rainyRepair");
      const rainyRepair = await withFixedGround(r, () =>
        rainyTrial(client, body, r, bot, owner),
      );
      for (let i = 0; i < 60 && client.survey.context().rain; i++)
        await delay(200);
      if (
        client.survey.context().rain ||
        (await body.observe()).time.raining !== false
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      return { repairEscape, rainyRepair };
    },
    storage: async () => ({
      stored: await storageTrial(client, body, r, bot, owner, create),
    }),
    escape: async () => ({
      escapeTurn:
        (await digContactTrial("creeper", client, body, r, bot, owner)) &&
        (await digContactTrial("husk", client, body, r, bot, owner)) &&
        (await travelBlastTrial(client, body, r, bot, owner)) &&
        (await cornerContactTrial(client, body, r, bot, owner, create)) &&
        (await chaseTrial(client, body, r, bot, owner, create)) &&
        (await chaseTrial(client, body, r, bot, owner, create, true)) &&
        (await chaseTrial(client, body, r, bot, owner, create, "shield")) &&
        (await chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "creeper",
        )) &&
        (await chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "husk",
          true,
        )) &&
        (await lavaTrial(client, body, r, bot, owner, create)) &&
        (await sealedTrial(client, body, r, bot, owner, create, 88)) &&
        (await sealedTrial(client, body, r, bot, owner, create, 89)) &&
        (await chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "husk",
          true,
          true,
        )),
    }),
  };
  const selected = process.env.COMPANION_ORDEAL_SCENE;
  // Diagnostic selectors cannot be represented by the acceptance scene enum.
  if (selected?.startsWith("probe/")) {
    const actions = {
      "mine-hut": () => mineHutTrial(client, body, r, bot),
      "forest-hut": () => forestHutTrial(client, body, r, bot, owner, create),
      "table-grid": () => tableTrial(client, body, r, bot),
      diamond: () => diamondSupplyTrial(client, body, r, bot),
      refill: () => diamondSupplyTrial(client, body, r, bot, "refill"),
      labels: () => labelTrial(client, body, r, bot),
      waypoint: () => diamondSupplyTrial(client, body, r, bot, "waypoint"),
      entrance: () => diamondSupplyTrial(client, body, r, bot, "entrance"),
      shallow: () => diamondSupplyTrial(client, body, r, bot, "shallow"),
      junction: () => diamondSupplyTrial(client, body, r, bot, "junction"),
      traffic: () => trafficTrial(client, body, r, bot),
      "relay-exit": () => relayExitTrial(client, body, r, bot),
      "stacked-kiln": () => stackedKilnTrial(client, body, r, bot, owner),
      "surface-spur": async () => {
        await restedDescent(client, body, r, bot, "surface");
        return true;
      },
      "second-descent": async () => {
        await restedDescent(client, body, r, bot, true);
        return true;
      },
      gallery: () => galleryTrial(client, body, r, bot),
      "outcrop-turn": () => outcropTurnTrial(client, body, r, bot),
      "tread-turn": () => treadTurnTrial(client, body, r, bot),
      "wall-direction": () => wallDirectionTrial(client, body, r, bot),
      "face-stall": () => faceStallTrial(client, body, r, bot),
      "early-face": () => galleryTrial(client, body, r, bot, "early"),
      "corner-rise": () => cornerRise(body, r, bot),
      "stair-memory": () => galleryTrial(client, body, r, bot, "revisit"),
      cover: () => coverTrial(client, body, r, bot),
      "reserve-face": () => reserveFaceTrial(client, body, r, bot),
      "continue-stairs": () => continuedStairTrial(client, body, r, bot),
      stairs: () => longStairTrial(client, body, r, bot),
      timber: () => timberTrial(client.survey, body, r, bot),
      stump: () => edgeTrial(client.survey, body, r, bot),
      hollow: () =>
        withFixedGround(r, () => hollowTrial(client, body, r, bot, owner)),
      rain: () =>
        withFixedGround(r, () => rainyTrial(client, body, r, bot, owner)),
      "ration-edge": () =>
        diamondSupplyTrial(client, body, r, bot, "ration-edge"),
      ration: () => diamondSupplyTrial(client, body, r, bot, "ration"),
      "ration-walk": () =>
        diamondSupplyTrial(client, body, r, bot, "ration-walk"),
      doorway: () => doorwayTrial(client, body, r, bot),
      bench: () => workbenchTrial(client, body, r, bot),
      "last-slot": () => diamondSupplyTrial(client, body, r, bot, "last-slot"),
      "packed-mine": () =>
        diamondSupplyTrial(client, body, r, bot, "packed-mine"),
      "soil-trip": () => soilTripTrial(client, body, r, bot),
      yard: () => yardTrial(client, body, r, bot),
      raised: () => raisedTrial(client, body, r, bot),
      "raised-yard": () => raisedTrial(client, body, r, bot, true, true),
      "resume-outside": () => resumeOutsideTrial(client, body, r, bot),
      "survey-door": () => surveyDoorTrial(client, body, r, bot),
      "raised-button": () => raisedTrial(client, body, r, bot, false, true),
      "lower-window": () => lowerWindowTrial(client, body, r, bot),
      underfloor: () => lowerWindowTrial(client, body, r, bot, "underfloor"),
      "sand-door": () => sandTripTrial(client, body, r, bot, "door"),
      "sand-slope": () => sandTripTrial(client, body, r, bot, "slope"),
      "sand-far": () => sandTripTrial(client, body, r, bot, "far"),
      "raised-return": () => raisedTrial(client, body, r, bot, true),
      wool: () => woolTrial(client, body, r, bot),
      "wool-bed": () => woolTrial(client, body, r, bot, true),
      "stalled-far": () => stalledReturnTrial(client, body, r, bot, true),
      "stalled-return": () => stalledReturnTrial(client, body, r, bot),
      "side-stair": () => rejoinStairTrial(client, body, r, bot),
      "offset-entry": () => offsetEntranceTrial(client, body, r, bot),
      "yard-gate": () => yardGateTrial(client, body, r, bot),
      "route-lighting": () =>
        routeLightingTrial(client, body, r, bot, serverDirectory),
      "grass-contact": () => firstIronTrial(client, body, r, bot, "contact"),
      "grass-pickup": () => firstIronTrial(client, body, r, bot, "pickup"),
      "grass-tufts": () => firstIronTrial(client, body, r, bot, "tufts"),
      "grass-descent": () => firstIronTrial(client, body, r, bot, true),
      "grass-ore": () => firstIronTrial(client, body, r, bot, "ore"),
      "first-iron": () => firstIronTrial(client, body, r, bot),
      "stocked-field": () => stockedFieldTrial(client, body, r, bot),
      "first-field": () => firstFieldTrial(client, body, r, bot),
      "till-bank": () => tillBankTrial(client, body, r, bot),
      "recover-field": () => firstFieldTrial(client, body, r, bot, true),
      "replant-tree": () =>
        withFixedGround(r, () => replantTreeTrial(client, body, r, bot)),
      forest: () => forestTrial(client, body, r, bot),
      "far-sheep": () => firstShearsTrial(client, body, r, bot, true),
      "first-shears": () => firstShearsTrial(client, body, r, bot),
      "bed-wood": () => firstBedTrial(client, body, r, bot, "wood"),
      "bed-yard": () => firstBedTrial(client, body, r, bot, "yard"),
      "first-bed": () => firstBedTrial(client, body, r, bot),
      "first-bed-no-table": () =>
        firstBedTrial(client, body, r, bot, "no-table"),
      "first-bed-near": () => firstBedTrial(client, body, r, bot, true),
      "first-workshop": () => firstWorkshopTrial(client, body, r, bot),
      "high-window": () => highWindowTrial(client, body, r, bot),
      "repair-oak": () => repairOakTrial(client, body, r, bot),
      "iron-support": () => ironSupportTrial(client, body, r, bot),
      "repair-ceiling": () =>
        ceilingRepair(client, body, r, bot, owner, create),
      "repair-air": () => submergedRepair(client, body, r, bot, owner, create),
      "repair-retry": () => interruptedRepair(client, body, r, bot, true),
      "repair-resume": () => interruptedRepair(client, body, r, bot),
      upslope: () => repairSupplyTrial(client, body, r, bot, "upslope"),
      workshop: () => repairSupplyTrial(client, body, r, bot, "workshop"),
      climb: () => oreClimbTrial(client, body, r, bot),
      detour: () => ironDetourTrial(client, body, r, bot),
      "open-stacks": () =>
        ironStackTrial(client, body, r, bot, owner, create, true),
      "mineral-stacks": () =>
        mineralStackTrial(client, body, r, bot, owner, create),
      stacks: () => ironStackTrial(client, body, r, bot, owner, create),
      "stow-tools": () => stowGearTrial(client, body, r, bot, "tools"),
      "stow-drops": () => stowGearTrial(client, body, r, bot, "drops"),
      "spare-saplings": () => stowGearTrial(client, body, r, bot, "saplings"),
      "stow-copper": () => stowGearTrial(client, body, r, bot, "copper"),
      "stow-dirt": () => stowGearTrial(client, body, r, bot, "dirt"),
      stow: () => stowGearTrial(client, body, r, bot),
      "expand-line": () =>
        distributionTrial(client, body, r, bot, owner, true, true),
      "single-line": () =>
        distributionTrial(client, body, r, bot, owner, false, true),
      herd: () => herdTrial(client, body, r, bot, owner),
      river: () => riverTrial(client, body, r, bot, owner),
      parallel: () => distributionTrial(client, body, r, bot, owner, true),
      serial: () => distributionTrial(client, body, r, bot, owner, false),
      capacity: () => capacityTrial(client, body, r, bot, owner),
      gear: () => gearTrial(client, body, r, bot, owner, create),
      "gear-pair": () => gearTrial(client, body, r, bot, owner, create, true),
      "goal-handoff": () =>
        goalHandoffTrial(client, body, r, bot, owner, create),
      "reconnect-loss": () =>
        reconnectLossTrial(client, body, r, bot, owner, create),
      "recover-wild": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "berries"),
      "screened-chest": () => restockedChestTrial(client, body, r, bot, true),
      "restocked-chest": () => restockedChestTrial(client, body, r, bot),
      "injured-harvest": () =>
        recoveryCropTrial(client, body, r, bot, owner, create, "harvest"),
      "distant-crop": () =>
        recoveryCropTrial(client, body, r, bot, owner, create, true),
      "recover-bone-meal": () =>
        withFixedGround(r, () =>
          recoveryCropTrial(client, body, r, bot, owner, create, "bone-meal"),
        ),
      "recover-crop": () =>
        recoveryCropTrial(client, body, r, bot, owner, create),
      "recover-work": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "work"),
      "recover-second": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "second"),
      "recover-choice": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "choice"),
      "recover-between": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "recovering"),
      "recover-reserve": () =>
        mealReturnTrial(client, body, r, bot, owner, create, "reserve"),
      recover: () => mealReturnTrial(client, body, r, bot, owner, create),
      packed: () => packedTrial(client, body, r, bot, owner, create),
      "salvage-near": () => nearbySalvageTrial(client, body, r, bot),
      salvage: () => salvageTrial(client, body, r, bot),
      burial: () => burialTrial(client, body, r, bot, owner, create),
      "burial-stack": () =>
        stackedBurialTrial(client, body, r, bot, owner, create, false),
      "burial-sealed": () =>
        stackedBurialTrial(client, body, r, bot, owner, create, true),
      lava: () => lavaTrial(client, body, r, bot, owner, create),
      "blast-cover": () => blastCoverTrial(client, body, r, bot, owner, create),
      "lava-resume": () =>
        sealedTrial(client, body, r, bot, owner, create, 89, true),
      "lava-step": () => lavaTrial(client, body, r, bot, owner, create, true),
      "timber-return": () =>
        timberReturnTrial(client, body, r, bot, owner, create),
      "wounded-return": () =>
        pursuitReturnTrial(client, body, r, bot, owner, create, "wounded"),
      "distant-return": () =>
        pursuitReturnTrial(client, body, r, bot, owner, create, "distant"),
      "blast-alley": () => blastAlleyTrial(client, body, r, bot, owner),
      "blast-pocket": () => blastPocketTrial(body, r, bot, owner),
      "armored-fixed": () =>
        pursuitReturnTrial(client, body, r, bot, owner, create, "circuit"),
      "armored-return": () =>
        pursuitReturnTrial(client, body, r, bot, owner, create),
      "repair-retreat": () => contestedRepairTrial(client, body, r, bot),
      "repair-order": () => repairOrderTrial(client, body, r, bot),
      "recover-pickup": () => woundedPickupTrial(client, body, r, bot),
      "recover-timber": () => hungryTimberTrial(client, body, r, bot),
      "split-floor": () => localTimberTrial(client, body, r, bot, "split"),
      "timber-reselect": () => localTimberTrial(client, body, r, bot, "miss"),
      "timber-break": () => localTimberTrial(client, body, r, bot, "early"),
      "lit-approach": () => litApproachTrial(client, body, r, bot),
      "intercept-chest": () => interruptedChestTrial(client, body, r, bot),
      "stock-floor": () => stockFloorTrial(client, body, r, bot),
      "stock-bob": () => stockFloorTrial(client, body, r, bot, true),
      "wading-store": () => wadingStoreTrial(client, body, r, bot),
      "auto-iron": () =>
        automaticIronTrial(client, body, r, bot, owner, create),
      "relay-drop": () => workshopTrial(client, body, r, bot, owner, true),
      "ledge-bank": async () => {
        // Full precision at the collision boundary, a rounded position,
        // and the position just after the drop was collected.
        for (const edge of [
          undefined,
          "11.774 207.062 -16.3",
          "11.5811 207.15904 -16.4189",
        ]) {
          if (
            !(await ledgeBankTrial(
              client,
              body,
              r,
              bot,
              owner,
              create,
              false,
              edge,
            ))
          )
            return false;
        }
        return true;
      },
      "ledge-shut": () =>
        ledgeBankTrial(client, body, r, bot, owner, create, true),
      "grass-bank": () => grassBankTrial(client, body, r, bot, owner, create),
      "field-exit": () => fieldExitTrial(client, body, r, bot),
      "sow-ledge": () => sowLedgeTrial(client, body, r, bot),
      "bed-exit": () => bedExitTrial(client, body, r, bot),
      "tree-posts": () => treePostsTrial(body, r, bot, checkpoint),
      "twin-doors": () => twinDoorsTrial(client, body, r, bot),
      "patrol-visit": () => visitTrial(client, body, r, bot),
      enderman: () => endermanTrial(client, body, r, bot, owner, create),
      "counter-repeat": () =>
        chaseTrial(
          client,
          body,
          r,
          bot,
          owner,
          create,
          true,
          "husk",
          true,
          "repeat",
        ),
      "pinned-miner": () => pinnedMiner(client, body, r, bot, owner, create),
      "meal-stairs": () =>
        interruptedMealTrial(client, body, r, bot, owner, create, true),
      "meal-hit": () =>
        interruptedMealTrial(client, body, r, bot, owner, create),
      "meal-contact": () =>
        mealContactTrial(client, body, r, bot, owner, create),
      "blind-resupply": () =>
        blindMealTrial(client, body, r, bot, owner, create, true),
      "blind-meal": () => blindMealTrial(client, body, r, bot, owner, create),
      wounded: () => woundedTrial(client, body, r, bot, owner, create),
      chase: () => chaseTrial(client, body, r, bot, owner, create),
      creeper: () => digContactTrial("creeper", client, body, r, bot, owner),
      husk: () => digContactTrial("husk", client, body, r, bot, owner),
    };
    return runProbe(selected, actions, async () => {
      // Only the diamond trial rebuilds its world and opens a fresh store per run.
      for (const cmd of [
        "time set 3000",
        "weather clear",
        "effect clear " + bot,
        "effect give " + bot + " instant_health 1 4 true",
        "effect give " + bot + " saturation 1 4 true",
        "experience set " + bot + " 0 levels",
        "experience set " + bot + " 0 points",
        "kill @e[type=experience_orb,x=2,y=77,z=-30,dx=8,dy=5,dz=7]",
        "kill @e[type=item,x=2,y=77,z=-30,dx=8,dy=5,dz=7]",
        "fill 2 77 -30 9 80 -24 air",
        "scoreboard players reset #diamond fixture",
      ])
        await r.command(cmd);
    });
  }
  if (selected !== undefined) {
    if (!Object.hasOwn(scenes, selected))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint(selected);
    const observed = await scenes[selected as keyof typeof scenes]();
    if (
      !Object.entries(observed).every(([k, v]) =>
        k === "stored" ? v === 16 : v === true,
      )
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    if (selected === "storage") await recoveryTrial(client, body, r, bot);
    return { selected, observed };
  }
  checkpoint("kilnRepair");
  const { kilnRepair } = await scenes.kiln();
  checkpoint("lowerRepair");
  const { lowerRepair } = await scenes.lower();
  checkpoint("rockSurvey");
  const { rockSurvey } = await scenes.rock();
  checkpoint("dryTimber");
  const { dryTimber, stumpPickup } = await scenes.timber();
  checkpoint("repairEscape");
  const { repairEscape, rainyRepair } = await scenes.repairs();
  checkpoint("stored");
  const { stored } = await scenes.storage();
  checkpoint("escapeTurn");
  const { escapeTurn } = await scenes.escape();
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  // Restore an old parent and a later material subtask while survival,
  // storage, iron and deadline-sensitive sleep compete. Use copper here:
  // reserving the iron needed by the armour test would change its contract.
  const waiting = (id: number, item: string) => ({
    id,
    title: item,
    dimension: "overworld",
    goal: "",
    priority: 50,
    intent: { kind: "supply", item, count: 12 },
    schedule: { when: "now" },
    deadline: null,
    status: "waiting",
    next: 0,
    cursor: 0,
    tries: 0,
    approved: [],
    cycles: 0,
    matched: 0,
    start: 0,
    urgent: false,
    triggered: true,
    skipped: [],
    phase:
      item +
      " が不足。保管庫・採取範囲を指定するか、代替材を使った版を保存してください",
  });
  const parent = waiting(2, "copper_ingot"),
    child = waiting(4, "raw_copper");
  const state = roomSchema.parse({
    seq: 5,
    jobs: [{ ...child, parent: parent.id }, parent],
    messages: [child, parent].map((j) => ({
      id: j.id + 1,
      job: j.id,
      at: Date.now() - 1200000,
      from: "system",
      thread: null,
      topic: "question",
      text: j.title + " ・ " + j.phase,
      important: true,
      read: false,
      resolved: false,
      approval: null,
      proposal: null,
      version: null,
    })),
    landmarks: { home: { x: -2, y: 70, z: 3 } },
    zones: [
      {
        kind: "protect",
        id: 1,
        dimension: "overworld",
        a: { x: 7, y: 67, z: -3 },
        b: { x: 8, y: 71, z: -3 },
      },
    ],
  });
  store.writeRoom(state);
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  checkpoint("homestead");
  const stats: OrdealResult = {
    kilnRepair,
    lowerRepair,
    rockSurvey,
    rainyRepair,
    stumpPickup,
    repairEscape,
    dryTimber,
    escapeTurn,
    stored,
    fixed: 0,
    structure: false,
    intact: false,
    found: 0,
    acquired: 0,
    crafted: false,
    departureBeforeRest: 0,
    worn: 0,
    emptyVisits: 0,
    beforeRestVisits: 0,
    torchLight: 0,
    failures: 0,
    rested: false,
    dusk: false,
    coveredThreats: 0,
    steps: 0,
    peakDistance: 0,
    recent: [],
    pending: 0,
  };
  publish(stats);
  const score = async (condition: string) => {
    await r.command("scoreboard players set #ok fixture 0");
    await r.command(
      "execute " + condition + " run scoreboard players set #ok fixture 1",
    );
    return (await readScore(r, "#ok", "fixture")) === 1;
  };
  try {
    // Two gaps in one road. Each has at least two intact bricks at each
    // end. Build it only after the other scenes so their resource and
    // movement choices cannot be influenced by these repairs.
    const paving = [-4, -3, -2, -1, 0, 3, 4, 5, 6];
    const ends = [-6, -5, 1, 2, 7, 8]
      .map((x) => `if block ${x} 69 -10 stone_bricks`)
      .join(" ");
    const crater = Array.from({ length: 9 }, (_, i) => ({
      x: 4 + (i % 3),
      y: 69,
      z: 1 + Math.floor(i / 3),
    }));
    crater.push({ x: 5, y: 68, z: 2 });
    const untouched = crater
      .map(({ x, y, z }) => `if block ${x} ${y} ${z} air`)
      .join(" ");
    await r.command("fill -6 69 -10 8 69 -10 stone_bricks");
    await r.command("fill -4 69 -10 0 69 -10 air");
    await r.command("fill 3 69 -10 6 69 -10 air");
    const gaps = paving.map((x) => `if block ${x} 69 -10 air`).join(" ");
    if (!(await score(`${ends} ${gaps} ${untouched}`)))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Match surviving tools/food. No armour, ores, fuel, repair stock or resistance.
    for (const item of [
      "iron_pickaxe",
      "iron_sword",
      "stone_axe",
      "bread 4",
      "torch 8",
    ])
      await expectRconSuccess(r, "give " + bot + " " + item);
    await r.command("time set 11800");
    for (let i = 0; i < 50 && client.survey.context().tick < 11800; i++)
      await delay(100);
    await delay(800);
    let start = Date.now();
    const s = client.survey;
    stats.coveredThreats = s
      .live()
      .entities.filter((e) => e.name === "pillager").length;
    if (
      s.context().tick < 11800 ||
      s.context().tick >= 12541 ||
      s.beds().filter((b) => b.indoor && !b.unsafe).length < 2 ||
      stats.coveredThreats < 2 ||
      s.blockLight({ x: -2, y: 70, z: -4 }) !== 14 ||
      s.blockLight({ x: 3, y: 70, z: 2 }) !== 14 ||
      !(await score(
        "if block 5 68 2 air if block 5 70 4 air if block -2 70 3 chest",
      )) ||
      s.ironSites().some((p) => s.block(p) === "iron_ore")
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Mark originally dark walking surfaces independently of the planner.
    const dark = new Set<string>();
    for (let x = -30; x <= 26; x++)
      for (let z = -25; z <= 31; z++)
        for (let y = 66; y <= 74; y++) {
          const p = { x, y, z };
          if (
            s.block(p) === "air" &&
            s.blockLight(p) === 0 &&
            /^(grass_block|dirt)$/u.test(s.block({ x, y: y - 1, z }) ?? "")
          )
            dark.add([x, y, z].join(" "));
        }
    if (!dark.size) throw new SmokeError("WORLD_FIXTURE_FAILED");
    // No further changes from the test runner. Scoreboard reads are independent
    // of the bot's journal and of the stored repair list.
    await runtime.start();
    // Allow a full daylight cycle including the walk home, fuel gathering
    // and smelting for both armour and paving. Deadlocks still fail below.
    for (let k = 0; k < 720; k++) {
      await delay(1000);
      const c = s.context();
      const health = room.questionHealth;
      if (
        room.ready() ||
        room.progress()?.id !== child.id ||
        health.waiting !== 1 ||
        health.broken ||
        health.repeated ||
        health.stale !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      stats.dusk ||= c.tick >= 12541;
      stats.peakDistance = Math.max(
        stats.peakDistance,
        Math.floor(Math.hypot(c.position.x, c.position.z)),
      );
      if (!stats.rested)
        stats.departureBeforeRest = Math.max(
          stats.departureBeforeRest,
          stats.peakDistance,
        );
      stats.acquired = Math.max(stats.acquired, c.stock.raw_iron ?? 0);
      const pending = roomSchema.parse(store.readRoom()).repairs;
      stats.pending = pending.length;
      if (pending.some((q) => crater.some((p) => key(p) === key(q.position))))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const end = Date.now();
      if (end <= start) continue;
      const history = store.readOutcomeHistory({
        from: new Date(start).toISOString(),
        to: new Date(end).toISOString(),
        limit: 200,
      }).records;
      if (history.length >= 200)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      start = end;
      stats.steps += history.length;
      stats.recent = stats.recent
        .concat(
          history.map(
            (a) =>
              a.operation.kind +
              "/" +
              a.status +
              "/" +
              (a.bodyEvidence.reasonCode ?? ""),
          ),
        )
        .slice(-8);
      stats.emptyVisits += history.filter(
        (a) =>
          a.operation.kind === "open_window" &&
          a.operation.target.kind === "block" &&
          a.operation.target.position.x === -2,
      ).length;
      if (!stats.rested) stats.beforeRestVisits = stats.emptyVisits;
      for (const a of history) {
        if (
          a.operation.kind !== "place" ||
          a.operation.item !== "torch" ||
          a.status !== "successful"
        )
          continue;
        const { x, y, z } = a.operation.position;
        const pos = [x, y, z].join(" ");
        if (
          !stats.torchLight &&
          dark.has(pos) &&
          (await score("if block " + pos + " torch"))
        ) {
          await delay(250);
          await r.command("save-all flush", 30000);
          stats.torchLight = await savedLight(serverDirectory, { x, y, z });
          if (stats.torchLight !== 14)
            throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
      }
      stats.failures += history.filter(
        (a) => a.operation.kind === "sleep" && a.status !== "successful",
      ).length;
      stats.rested ||= history.some(
        (a) => a.operation.kind === "sleep" && a.bodyEvidence.after.sleeping,
      );
      stats.crafted ||= history.some(
        (a) =>
          a.operation.kind === "craft" &&
          /^iron_(boots|helmet|chestplate|leggings)$/u.test(a.operation.item) &&
          a.status === "successful",
      );
      stats.found += history.filter(
        (a) =>
          a.operation.kind === "dig" &&
          a.operation.position.x === 40 &&
          a.operation.position.y >= 70 &&
          a.operation.position.y <= 72 &&
          Math.abs(a.operation.position.z) <= 6 &&
          a.status === "successful",
      ).length;
      if (
        k % 5 === 0 ||
        s
          .live()
          .equipment.some((n) =>
            /^iron_(?:boots|helmet|chestplate|leggings)$/u.test(n ?? ""),
          )
      ) {
        await r.command("scoreboard players set #paving fixture 0");
        for (const x of paving)
          await r.command(
            `execute if block ${x} 69 -10 stone_bricks run scoreboard players add #paving fixture 1`,
          );
        stats.fixed = await readScore(r, "#paving", "fixture");
        stats.structure = await score(
          `if block 5 70 4 cobblestone_wall ${ends}`,
        );
        stats.intact = await score(
          `${untouched} if block 7 69 -3 air if block 8 69 -3 air if block 0 70 9 wheat if block 7 69 8 water`,
        );
        stats.worn = 0;
        for (const [slot, item] of [
          ["feet", "boots"],
          ["head", "helmet"],
          ["chest", "chestplate"],
          ["legs", "leggings"],
        ])
          if (
            await score(
              `if items entity ${bot} armor.${slot} minecraft:iron_${item}`,
            )
          )
            stats.worn++;
        if (
          stats.worn &&
          stats.found >= 4 &&
          stats.acquired >= 4 &&
          stats.crafted &&
          stats.departureBeforeRest <= 6 &&
          stats.fixed === 9 &&
          stats.structure &&
          stats.intact &&
          stats.dusk &&
          stats.rested &&
          stats.emptyVisits <= 3 &&
          stats.beforeRestVisits <= 1 &&
          stats.torchLight === 14 &&
          stats.failures <= 4 &&
          stats.peakDistance >= 30
        )
          return;
        if (process.env.COMPANION_SMOKE_PROGRESS === "1")
          process.stdout.write(
            "ordeal " +
              JSON.stringify({
                ...stats,
                tick: c.tick,
                beds: s
                  .beds()
                  .filter((b) => b.indoor && !b.unsafe && !b.occupied).length,
                water:
                  s.block({
                    x: Math.floor(c.position.x),
                    y: Math.floor(c.position.y),
                    z: Math.floor(c.position.z),
                  }) === "water",
                health: c.health,
                food: c.food,
                loc: c.position,
                stock: c.stock,
                sites: s.exposedStone().length,
                destination: history
                  .filter((h) => h.operation.kind === "move_to")
                  .map((h) =>
                    h.operation.kind === "move_to"
                      ? h.operation.position
                      : null,
                  )
                  .at(-1),
                work: roomSchema
                  .parse(store.readRoom())
                  .repairs.slice(0, 4)
                  .map((b) => [
                    b.item,
                    b.position,
                    s.safeApproach(b.position, "supply"),
                  ]),
              }) +
              "\n",
          );
      }
      if (
        !stats.intact ||
        stats.departureBeforeRest > 6 ||
        stats.failures > 4 ||
        stats.emptyVisits > 3 ||
        stats.beforeRestVisits > 1 ||
        (k > 110 && !stats.rested) ||
        (k > 90 && stats.peakDistance < 5 && !stats.fixed)
      )
        break;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

async function firstWorkshopTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "fill -26 207 -26 26 207 26 grass_block",
      "setblock 2 208 0 crafting_table",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      ...[
        "wooden_sword",
        "wooden_pickaxe",
        "wooden_axe",
        "wooden_shovel",
        "wooden_hoe",
        "stick 3",
        "oak_log 2",
        "oak_planks 3",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(1500);
    const room = makeRoom(client, store);
    const w = client.survey;
    const c = w.context();
    if (
      w.baseChests().length ||
      c.stock.oak_log !== 2 ||
      c.stock.oak_planks !== 3 ||
      room.landmarks?.home ||
      w.block({ x: 2, y: 208, z: 0 }) !== "crafting_table"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let chest: Point | undefined;
    for (let i = 0; i < 10; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("initial-" + (op?.kind ?? "none"));
      const held = w.context().stock;
      checkpoint(
        `kit-${held.oak_log ?? 0}-${held.oak_planks ?? 0}-${held.chest ?? 0}-${w.recipe("chest", held)?.missing ?? 99}`,
      );
      if (!step || !op || (op.kind === "move_to" && !chest)) return false;
      if (op.kind === "craft" && ["chest", "oak_planks"].includes(op.item))
        checkpoint("make-" + op.item);
      await executeRepairStep(room, body, c.dimension, step, "initial");
      // Sample after the server has sent its inventory and block updates.
      await delay(500);
      if (op.kind === "place" && op.item === "chest") {
        chest = op.position;
        const { x, y, z } = chest;
        await r.command(
          `execute store success score #initial fixture run execute if block ${x} ${y} ${z} chest`,
        );
        const placed = await readScore(r, "#initial", "fixture");
        const seen = w.baseChests().some((p) => key(p) === key(op.position));
        const remaining = await readInventoryCount(
          r,
          bot,
          "chest",
          "#remaining",
          "fixture",
        );
        const planks = await readInventoryCount(
          r,
          bot,
          "oak_planks",
          "#boards",
          "fixture",
        );
        checkpoint(`placed-${placed}-${Number(seen)}-${remaining}-${planks}`);
        if (
          placed !== 1 ||
          !seen ||
          remaining !== 0 ||
          planks !== 3 ||
          w.context().stock.oak_log
        )
          return false;
        checkpoint("initial-chest-confirmed");
      }
      if (chest && op.kind === "move_to") {
        const q = w.context().position;
        if (
          Math.hypot(q.x - c.position.x, q.z - c.position.z) > 8 &&
          w.block(chest) === "chest"
        ) {
          checkpoint("initial-departed");
          return true;
        }
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function woolTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  bed = false,
) {
  const item = bed ? "white_bed" : "white_wool";
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -8 207 -8 10 207 8 stone",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      ...(bed
        ? [
            "setblock -1 208 0 crafting_table",
            ...["shears", "white_wool 2", "oak_planks 3"].map(
              (i) => "give " + bot + " " + i,
            ),
          ]
        : ["give " + bot + " iron_ingot 2"]),
      'summon sheep 2.8 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["wool_target"]}',
      'summon sheep 1.5 208 -1.5 {NoAI:1b,Color:14b,Tags:["wool_other"]}',
      'summon sheep 1.5 208 2.5 {NoAI:1b,Age:-24000,Tags:["wool_other"]}',
    ])
      await r.command(cmd);
    await delay(900);
    const room = makeRoom(client, store),
      w = client.survey;
    const group = () =>
      w
        .herd()
        .animals.filter((a) => a.position.y === 208 && a.name === "sheep");
    const target = group().find(
      (a) =>
        a.fleece?.item === "white_wool" &&
        !a.fleece.sheared &&
        a.age === "adult",
    );
    if (
      !target ||
      group().length !== 3 ||
      (bed
        ? w.context().stock.white_wool !== 2 ||
          w.context().stock.shears !== 1 ||
          w.context().stock.white_bed
        : w.context().stock.iron_ingot !== 2 ||
          w.context().stock.white_wool ||
          w.context().stock.shears)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await room.command(
      {
        request: randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "白い羊毛の回収",
            goal: "",
            priority: 50,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "supply", item, count: 1 },
          },
        },
      },
      {
        interrupted: () => undefined,
        stop: async () => false,
        resume: async () => false,
        stopped: () => false,
      },
    );
    let uses = 0;
    for (let tick = 0; tick < 14; tick++) {
      const j = room.ready();
      if (j)
        await room.run(
          j,
          await body.observe(),
          async (op, _phase, item, guard) => {
            checkpoint("wool-" + op.kind);
            if (op.kind === "attack")
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            if (op.kind === "use") {
              if (
                op.target.kind !== "entity" ||
                op.target.entityId !== target.id ||
                item !== "shears" ||
                !guard ||
                ++uses !== 1
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
            }
            const result = await body.execute(
              op,
              undefined,
              false,
              guard
                ? { confirmFeed: (held) => held === item && guard() }
                : undefined,
            );
            checkpoint("wool-" + result.status);
            return result.status === "successful" ? body.observe() : null;
          },
          () => true,
        );
      await delay(500);
      const status = roomSchema.parse(store.readRoom()).jobs[0]?.status;
      if (status === "waiting") {
        checkpoint("wool-waiting");
        return false;
      }
      if (status !== "done") continue;
      const amount = await readInventoryCount(r, bot, item, "#wool", "fixture");
      const tools = await readInventoryCount(
        r,
        bot,
        "shears",
        "#tools",
        "fixture",
      );
      await r.command(
        "execute store result score #alive fixture run execute if entity @e[type=sheep,tag=wool_target]",
      );
      const alive = await readScore(r, "#alive", "fixture");
      const animals = group();
      checkpoint(`wool-result-${amount}-${tools}-${alive}-${uses}`);
      return (
        uses === 1 &&
        alive === 1 &&
        amount > 0 &&
        amount === w.context().stock[item] &&
        tools === 1 &&
        !w.context().stock.iron_ingot &&
        animals.length === 3 &&
        animals.every((e) => e.fleece?.sheared === (e.uuid === target.uuid))
      );
    }
    return false;
  } finally {
    store.close();
  }
}

// Keep every repair waypoint under the controller's control. The only
// connection to the lower terrace is the flight beyond the iron door.
async function lowerWindowTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  scenario: "lower-window" | "underfloor" = "lower-window",
) {
  const store = CompanionStore.open(":memory:");
  const under = scenario === "underfloor";
  const item = under ? "oak_planks" : "glass";
  const home = { x: 2, y: 208, z: 6 },
    target = under ? { x: 0, y: 203, z: -18 } : { x: 0, y: 201, z: -19 };
  let tracking = false;
  const dimension = "overworld";
  const stairs = Array.from({ length: 8 }, (_, i) => ({
    y: 207 - i,
    z: -4 - i,
  }));
  const stair = "oak_stairs[facing=south,half=bottom]";
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home, bed: { x: -2, y: 208, z: 5 } },
        storageMemory: [
          { dimension, position: home, stock: {}, space: {}, at: Date.now() },
        ],
        repairs: [
          {
            dimension,
            item,
            position: target,
            evidence: "blast",
            at: Date.now() - 15000,
          },
        ],
      }),
    );
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",

      "fill -3 207 -3 3 207 7 oak_planks",
      "fill -3 207 0 3 211 7 oak_planks hollow",
      "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
      "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
      "setblock -1 209 -1 stone_button[face=wall,facing=north]",
      "setblock 1 209 1 stone_button[face=wall,facing=south]",
      "setblock 2 208 6 chest",
      "setblock 0 208 6 furnace",
      "setblock -2 208 6 red_bed[facing=north,part=foot] strict",
      "setblock -2 208 5 red_bed[facing=north,part=head] strict",
      ...stairs.flatMap(({ y, z }) => [
        `fill -1 199 ${z} 1 ${y - 1} ${z} stone_bricks`,
        `fill -1 ${y} ${z} 1 ${y} ${z} ${stair}`,
      ]),
      "fill -5 199 -21 5 199 -12 stone_bricks",
      ...(under
        ? [
            "setblock 0 208 -1 dirt",
            // Only the underside of this floor touches the missing plank.
            "fill -1 204 -19 1 204 -17 iron_block",
          ]
        : ["fill -4 200 -19 4 203 -19 oak_planks", "setblock 0 201 -19 air"]),
      "tp " + bot + " 0.5 208 4.5 180 0",
      "clear " + bot,
      ...[
        ...(under ? ["oak_planks"] : ["glass", "oak_planks 24"]),
        "bread 12",
        "torch 32",
        "iron_ingot 40",
        "iron_sword",
        "iron_pickaxe",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "shield",
        "iron_helmet",
        "iron_chestplate",
        "iron_leggings",
        "iron_boots",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    if (under) {
      await expectRconSuccess(
        r,
        "scoreboard objectives add entryDirt minecraft.mined:minecraft.dirt",
      );
      tracking = true;
      await r.command("scoreboard players set " + bot + " entryDirt 0");
    }
    await delay(1100);
    const room = makeRoom(client, store),
      w = client.survey;

    const position = async () => cell(await readServerPosition(r, bot));
    const held = () =>
      readInventoryCount(r, bot, item, "#windowHeld", "fixture");
    const remaining = () => roomSchema.parse(store.readRoom()).repairs.length;
    const intact = async (block: string) => {
      for (const condition of [
        ...(under
          ? [
              `if block 0 208 -1 ${block === "air" ? "dirt" : "air"} if block 0 207 -1 oak_planks if block 0 207 0 oak_planks if block 0 207 1 oak_planks`,
              `if block 0 203 -18 ${block} if block 0 202 -18 air if block 0 203 -17 air if block 0 203 -19 air if block 1 203 -18 air if block -1 203 -18 air`,
              ...[-19, -18, -17].map((z) =>
                [-1, 0, 1]
                  .map((x) => `if block ${x} 204 ${z} iron_block`)
                  .join(" "),
              ),
              ...Array.from({ length: 10 }, (_, i) =>
                Array.from(
                  { length: 11 },
                  (_, j) => `if block ${j - 5} 199 ${-21 + i} stone_bricks`,
                ).join(" "),
              ),
            ]
          : [`if block 0 201 -19 ${block} if block 0 200 -19 oak_planks`]),
        "if block 0 208 0 iron_door[half=lower,open=false] if block 0 209 0 iron_door[half=upper] " +
          "if block -1 209 -1 stone_button if block 1 209 1 stone_button",
        ...[-1, 0, 1].map((x) =>
          stairs
            .map(({ y, z }) => `if block ${x} ${y} ${z} ${stair}`)
            .join(" "),
        ),
      ]) {
        await r.command(
          "execute store success score #lowerWindow fixture run execute " +
            condition,
        );
        if ((await readScore(r, "#lowerWindow", "fixture")) !== 1) return false;
      }
      return (
        !under ||
        (await readScore(r, bot, "entryDirt")) === (block === "air" ? 0 : 1)
      );
    };
    if (
      key(await position()) !== key({ x: 0, y: 208, z: 4 }) ||
      w.block(home) !== "chest" ||
      w.block({ x: -2, y: 208, z: 5 }) !== "red_bed" ||
      remaining() !== 1 ||
      (await held()) !== 1 ||
      !(await intact("air"))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let exited = false;
    for (let i = 0; i < 12; i++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op || step.bedding || "survey" in step) {
        checkpoint(scenario + "-no-route");
        return false;
      }
      const gate = step.workshopDoor;
      checkpoint(scenario + "-" + (gate?.cross ? "cross" : step.op.kind));
      if (step.op.kind === "equip") {
        await executeRepairStep(room, body, dimension, step, scenario);
        continue;
      }
      if (step.op.kind === "move_to") {
        await room.supply(
          step,
          async (op) => {
            if (op.kind !== "move_to") return null;
            const result = await body.execute(op, undefined, false, {
              stopOnStall: true,
              ...(gate ? { workshopDoor: gate } : {}),
              ...(under ? { terrain: () => room.navigation(dimension) } : {}),
              securePassage: (q) =>
                room.permits(
                  { kind: "use", target: { kind: "block", position: q } },
                  dimension,
                ),
            });
            return result.status === "successful" ? body.observe() : null;
          },
          () => true,
        );
        await delay(250);
        if (gate?.cross) {
          if (exited || key(await position()) !== key({ x: 0, y: 208, z: -1 }))
            return false;
          if (
            under &&
            (w.block({ x: 0, y: 208, z: -1 }) !== "air" ||
              (await readScore(r, bot, "entryDirt")) !== 1)
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          exited = true;
        }
        continue;
      }
      if (
        !exited ||
        step.op.kind !== "place" ||
        step.op.item !== item ||
        key(step.op.position) !== key(target) ||
        !("repair" in step)
      )
        return false;
      const before = await position();
      if (
        before.y !== 200 ||
        before.z > -12 ||
        remaining() !== 1 ||
        (await held()) !== 1
      )
        return false;
      await executeRepairStep(room, body, dimension, step, scenario);
      await delay(400);
      if (remaining() !== 0 || (await held()) !== 0 || !(await intact(item)))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      // Probe continued mobility only after all autonomous work has been verified.
      const to = { x: before.x <= 0 ? 3.5 : -2.5, y: 200, z: -14.5 };
      const moved = await body.execute(
        { kind: "move_to", position: to, range: 0.6 },
        undefined,
        false,
        { stopOnStall: true },
      );
      await delay(200);
      const end = await readServerPosition(r, bot);
      return (
        moved.status === "successful" &&
        end.y === 200 &&
        Math.hypot(end.x - to.x, end.z - to.z) <= 0.75 &&
        (!under || (remaining() === 0 && (await held()) === 0)) &&
        (await intact(item))
      );
    }
    return false;
  } finally {
    store.close();
    if (tracking) await r.command("scoreboard objectives remove entryDirt");
  }
}

// Supply a bed so an unrelated wool trip cannot satisfy the exit check. Only provisioning
// chooses where to walk, which block to dig and where to smelt the sand.
async function sandTripTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  scenario: "door" | "far" | "slope",
) {
  const store = CompanionStore.open(":memory:");
  const door = scenario !== "far",
    slope = scenario === "slope";
  const home = { x: 2, y: 208, z: 6 },
    kiln = { x: 0, y: 208, z: 6 },
    bank = { x: 0, y: 208, z: door ? -18 : -50 },
    pane = { x: 3, y: 209, z: 3 };
  const dimension = "overworld";
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home, bed: { x: -2, y: 208, z: 5 } },
        storageMemory: [
          { dimension, position: home, stock: {}, space: {}, at: Date.now() },
        ],
        repairs: [
          {
            dimension,
            item: "glass",
            position: pane,
            evidence: "blast",
            at: Date.now() - 15000,
          },
        ],
      }),
    );
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      `fill -6 207 ${bank.z - 5} 6 207 -2 grass_block`,
      "fill -3 207 -1 3 207 7 oak_planks",
      "fill -3 207 0 3 211 7 oak_planks hollow",
      ...(door
        ? [
            "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
            "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
            "setblock -1 209 -1 stone_button[face=wall,facing=north]",
            "setblock 1 209 1 stone_button[face=wall,facing=south]",
          ]
        : ["fill 0 208 0 0 209 0 air"]),
      "setblock 3 209 3 air",
      "setblock 2 208 6 chest",
      "setblock 0 208 6 furnace",
      "setblock -2 208 6 red_bed[facing=north,part=foot] strict",
      "setblock -2 208 5 red_bed[facing=north,part=head] strict",
      `setblock 0 208 ${bank.z} sand`,
      ...(slope
        ? [
            "setblock 1 208 -18 sand",
            "setblock 1 209 -18 grass_block",
            "fill -2 206 -20 2 206 -20 sandstone",
            "fill -2 207 -20 2 207 -20 air",
            "setblock 2 206 -20 water",
          ]
        : []),
      "tp " + bot + " 0.5 208 4.5 180 0",
      "clear " + bot,
      ...[
        "oak_planks 24",
        "bread 12",
        "torch 32",
        "iron_ingot 40",
        "iron_sword",
        "iron_pickaxe",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "shield",
        "iron_helmet",
        "iron_chestplate",
        "iron_leggings",
        "iron_boots",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1100);
    const room = makeRoom(client, store),
      w = client.survey;
    const held = () =>
      readInventoryCount(r, bot, "sand", "#sandHeld", "fixture");
    const check = async (condition: string) => {
      await r.command(
        "execute store success score #sandDoor fixture run execute " +
          condition,
      );
      return (await readScore(r, "#sandDoor", "fixture")) === 1;
    };
    if (
      key(cell(await readServerPosition(r, bot))) !==
        key({ x: 0, y: 208, z: 4 }) ||
      w.block(home) !== "chest" ||
      w.block(kiln) !== "furnace" ||
      w.block(pane) !== "air" ||
      w.block({ x: -2, y: 208, z: 5 }) !== "red_bed" ||
      w.block(bank) !== "sand" ||
      w.context().stock.glass ||
      (await held()) !== 0 ||
      !(await check(
        `if block 0 208 0 ${door ? "iron_door[open=false]" : "air"} unless data block 0 208 6 Items[0]`,
      ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const trip = { exited: false, dug: false, returned: false };
    const intact = () =>
      check(
        "if block 1 208 -18 sand if block 1 209 -18 grass_block if block 2 206 -20 water if block 0 207 -18 grass_block",
      );
    if (slope && !(await intact()))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let collected = false,
      fired = false;
    for (let i = 0; i < 20; i++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op || step.bedding || "survey" in step) {
        checkpoint("sand-" + scenario + "-no-trip");
        return false;
      }
      const gate = step.workshopDoor;
      checkpoint(
        "sand-" + scenario + "-" + (gate?.cross ? "cross" : step.op.kind),
      );
      await room.supply(
        step,
        async (op, _phase, expected, guard) => {
          if (
            op.kind === "dig" &&
            (!trip.exited ||
              trip.dug ||
              expected !== "sand" ||
              !guard ||
              key(op.position) !== key(bank))
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          const p =
            op.kind === "dig" || op.kind === "place"
              ? op.position
              : op.kind === "open_window" && op.target.kind === "block"
                ? op.target.position
                : undefined;
          if (p)
            await body.execute({
              kind: "look",
              target: {
                x: p.x + 0.5,
                y: p.y + (op.kind === "place" ? 0 : 0.5),
                z: p.z + 0.5,
              },
            });
          const result = await body.execute(
            op,
            undefined,
            false,
            op.kind === "move_to"
              ? {
                  stopOnStall: true,
                  ...(gate ? { workshopDoor: gate } : {}),
                  securePassage: (q) =>
                    room.permits(
                      { kind: "use", target: { kind: "block", position: q } },
                      dimension,
                    ),
                }
              : op.kind === "dig" && guard
                ? { confirmDig: guard }
                : op.kind === "place" && guard
                  ? { confirmPlacement: guard }
                  : undefined,
          );
          if (result.status !== "successful") return null;
          if (op.kind === "dig") trip.dug = true;
          if (!door && op.kind === "move_to") {
            const at = cell(await readServerPosition(r, bot));
            if (step.shore && Math.abs(at.z - bank.z) <= 2) trip.exited = true;
            if (collected && at.z >= 1) trip.returned = true;
          }
          if (op.kind === "move_to" && gate?.cross) {
            await delay(200);
            const at = cell(await readServerPosition(r, bot));
            if (
              at.y !== 208 ||
              at.x !== 0 ||
              at.z !== (trip.exited ? 1 : -1) ||
              trip.returned ||
              (trip.exited && !collected)
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            if (trip.exited) trip.returned = true;
            else trip.exited = true;
          }
          return body.observe();
        },
        () => true,
      );
      await delay(400);
      if (trip.dug && !collected && (await held()) === 1) {
        if (
          (await readServerPosition(r, bot)).z >= 0 ||
          w.block(bank) !== "air"
        )
          return false;
        collected = true;
        checkpoint("sand-" + scenario + "-collected");
      }
      const updated = roomSchema.parse(store.readRoom());
      if (slope && fired && w.block(pane) === "glass") {
        return (
          !updated.smelting &&
          !updated.repairs.length &&
          (await intact()) &&
          (await check(
            "if block 3 209 3 glass if block 0 208 -18 air if block 0 208 6 furnace",
          ))
        );
      }
      const batch = updated.smelting;
      if (!batch || fired) continue;
      const at = cell(await readServerPosition(r, bot));
      fired =
        trip.returned &&
        at.y === 208 &&
        Math.abs(at.x) <= 2 &&
        at.z >= 1 &&
        at.z <= 6 &&
        key(batch.position) === key(kiln) &&
        batch.ore === "sand" &&
        batch.count === 1 &&
        (await held()) === 0 &&
        (await check(
          `if block 0 208 ${bank.z} air ` +
            (door
              ? "if block 0 208 0 iron_door if block 0 209 0 iron_door if block -1 209 -1 stone_button if block 1 209 1 stone_button "
              : "if block 0 208 0 air ") +
            "if block 0 208 6 furnace[lit=true] if items block 0 208 6 container.0 minecraft:sand",
        ));
      if (!slope || !fired) return fired;
      checkpoint("sand-slope-fired");
      await delay(Math.max(0, batch.check - Date.now()) + 600);
    }
    return false;
  } finally {
    store.close();
  }
}

// A long return can be selected before the entrance loads. The ordinary
// move ends within the chest radius while still outside the button wall.
async function resumeOutsideTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 208, z: 5 };
  const dimension = "overworld";
  store.writeRoom(
    roomSchema.parse({
      // Isolate route selection from the independent lighting survey.
      locks: ["place"],
      landmarks: { home },
      storageMemory: [
        { dimension, position: home, at: Date.now(), stock: {}, space: {} },
      ],
    }),
  );
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      "fill -34 207 -35 34 207 -2 grass_block",
      "fill -3 207 -1 3 207 6 iron_block",
      "fill -3 207 0 3 211 6 iron_block hollow",
      "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
      "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
      "setblock -1 209 -1 stone_button[face=wall,facing=north]",
      "setblock 1 209 1 stone_button[face=wall,facing=south]",
      "setblock 0 208 5 chest",
      "tp " + bot + " 0.5 208 -6.5 0 0",
      "clear " + bot,
      ...[
        "iron_pickaxe",
        "iron_sword",
        "iron_shovel",
        "iron_axe",
        "iron_hoe",
        "bread 12",
        "torch 48",
        "stick 8",
        "stone_pickaxe 2",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(700);
    const room = makeRoom(client, store);
    type Work = Parameters<ControlRoom["supply"]>[0];
    const next = async () => room.provision(await body.observe(), () => false);
    const walk = async (step: Work) => {
      const result = { moved: false };
      await room.supply(
        step,
        async (op) => {
          if (op.kind !== "move_to") return null;
          const res = await body.execute(op, undefined, false, {
            terrain: () => room.navigation(dimension),
            ...(step.workshopDoor ? { workshopDoor: step.workshopDoor } : {}),
            securePassage: (position) =>
              room.permits(
                { kind: "use", target: { kind: "block", position } },
                dimension,
              ),
          });
          result.moved = res.status === "successful";
          return result.moved ? body.observe() : null;
        },
        () => true,
      );
      if (!result.moved) throw new SmokeError("MOVE_NOT_CONFIRMED");
      return cell(await readServerPosition(r, bot));
    };
    // Initialize a real prospect, then exercise a completed return through
    // the travel executor. No further destinations are supplied by the test.
    const start = await next();
    checkpoint("resume-start-" + (start?.op?.kind ?? "none"));
    if (
      !start ||
      !("survey" in start) ||
      !("returning" in start) ||
      start.returning
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const arrived = await walk({
      phase: "return",
      survey: home,
      returning: true,
      op: {
        kind: "move_to",
        position: { x: 0.5, y: 208, z: 3.5 },
        range: 0.45,
      },
    });
    if (arrived.z !== 3) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const back = Date.now();
    const visits = () => roomSchema.parse(store.readRoom()).prospect.length;
    const count = visits();
    await delay(1500);
    const early = await next();
    checkpoint("resume-early-" + (early?.op?.kind ?? "none"));
    if (early?.op) return false;
    await delay(20100);
    for (const cross of [false, true]) {
      const step = await next();
      checkpoint(
        "resume-" +
          (step?.workshopDoor
            ? step.workshopDoor.cross
              ? "cross"
              : "approach"
            : (step?.op?.kind ?? "none")),
      );
      if (step?.workshopDoor?.cross !== cross || "survey" in step) return false;
      const actual = await walk(step);
      checkpoint(
        "resume-position-" +
          key(actual).replaceAll(",", "-") +
          "-visits-" +
          String(visits() - count),
      );
      if (actual.x !== 0 || actual.z !== (cross ? -1 : 1) || visits() !== count)
        return false;
      await delay(500);
    }
    const retry = await next();
    checkpoint(
      "resume-retry-" +
        (retry?.op?.kind ?? "none") +
        (retry && "restartFrom" in retry
          ? "-restart"
          : retry?.inspection
            ? "-inspect"
            : retry?.workshopDoor
              ? "-door"
              : "-other"),
    );
    if (
      !retry ||
      !("restartFrom" in retry) ||
      !("survey" in retry) ||
      retry.op?.kind !== "move_to" ||
      retry.op.position.z >= -1
    )
      return false;
    const target = cell(retry.op.position);
    const actual = await walk(retry);
    const elapsed = Date.now() - back;
    checkpoint("resume-arrived-" + String(Math.round(elapsed / 1000)));
    if (
      elapsed >= 180000 ||
      Math.hypot(
        actual.x - target.x,
        actual.y - target.y,
        actual.z - target.z,
      ) > retry.op.range ||
      !roomSchema
        .parse(store.readRoom())
        .prospect.some((p) => key(p) === key(target))
    )
      return false;
    await delay(650);
    const follow = await next();
    checkpoint(
      "resume-follow-" +
        (follow?.workshopDoor
          ? "door"
          : follow && "returning" in follow
            ? follow.returning
              ? "return"
              : "survey"
            : (follow?.op?.kind ?? "none")),
    );
    await r.command(
      "execute store success score #restart fixture run execute if block 0 208 0 iron_door[open=false] if block -1 209 -1 stone_button if block 1 209 1 stone_button",
    );
    const intact = await readScore(r, "#restart", "fixture");
    checkpoint("resume-door-" + String(intact));
    return (
      follow?.op?.kind === "move_to" &&
      "returning" in follow &&
      !follow.returning &&
      !follow.workshopDoor &&
      intact === 1
    );
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -34 207 -35 34 211 6 air");
  }
}

async function surveyDoorTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 208, z: 5 },
    survey = { x: -1, y: 208, z: 1 };
  store.writeRoom(roomSchema.parse({ landmarks: { home } }));
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      "fill -3 207 -7 3 207 6 iron_block",
      "fill -3 207 0 3 211 6 iron_block hollow",
      "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
      "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
      "setblock -1 209 -1 stone_button[face=wall,facing=north]",
      "setblock 1 209 1 stone_button[face=wall,facing=south]",
      "setblock -1 208 1 chest",
      "setblock -1 209 1 hopper",
      "setblock 1 208 2 crafting_table",
      "setblock 0 208 5 chest",
      "item replace block 0 208 5 container.0 with bread 6",
      "tp " + bot + " -1.5 208 -5.5 0 0",
      "clear " + bot,
      "give " + bot + " wooden_pickaxe",
      "give " + bot + " wooden_sword",
    ])
      await r.command(cmd);
    await delay(700);
    const room = makeRoom(client, store);
    let crossed = false;
    for (let turn = 0; turn < 10; turn++) {
      const step: Parameters<ControlRoom["supply"]>[0] | undefined =
        turn === 0
          ? {
              phase: "資材の探索を終え拠点に戻る",
              op: {
                kind: "move_to",
                position: { x: -0.5, y: 208, z: 1.5 },
                range: 2.8,
              },
              survey,
              returning: true,
            }
          : room.provision(await body.observe(), () => false);
      if (!step?.op) {
        checkpoint("survey-door-no-step");
        return false;
      }
      const gate = step.workshopDoor;
      if (turn === 1 && !gate) {
        checkpoint("survey-door-other-" + step.op.kind);
        return false;
      }
      if (crossed && gate) return false;
      await room.supply(
        step,
        async (op) => {
          if (op.kind === "open_window" && op.target.kind === "block") {
            if (!crossed) return null;
            const p = op.target.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const result = await body.execute(
            op,
            undefined,
            false,
            op.kind === "move_to"
              ? {
                  ...(gate ? { workshopDoor: gate } : {}),
                  securePassage: (p) =>
                    room.permits(
                      { kind: "use", target: { kind: "block", position: p } },
                      "overworld",
                    ),
                }
              : undefined,
          );
          checkpoint(
            "survey-door-" +
              (gate ? (gate.cross ? "cross" : "approach") : op.kind) +
              "-" +
              result.status,
          );
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      const actual = cell(await readServerPosition(r, bot));
      if (turn === 0) {
        checkpoint("survey-door-outside-" + String(actual.z));
        if (actual.z !== -1) return false;
        const live = workshopAccess(
          roomSchema.parse(store.readRoom()),
          client.survey,
          client.survey.context(),
          step.op,
        );
        checkpoint(
          "survey-door-leg-" +
            (live?.workshopDoor
              ? live.workshopDoor.cross
                ? "cross"
                : "approach"
              : "none"),
        );
      }
      if (gate?.cross) {
        if (actual.z !== 1 || actual.x !== 0 || actual.y !== 208) return false;
        crossed = true;
      }
      if (
        crossed &&
        (await readInventoryCount(r, bot, "bread", "#doorFood", "fixture")) > 0
      ) {
        await delay(1300);
        await r.command(
          "execute store success score #doorFood fixture run execute if block 0 208 0 iron_door[open=false] if block -1 209 -1 stone_button if block 1 209 1 stone_button",
        );
        return (
          actual.z >= 1 && (await readScore(r, "#doorFood", "fixture")) === 1
        );
      }
      await delay(650);
    }
    return false;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -3 207 -7 3 211 6 air");
  }
}

async function raisedTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  distant = false,
  broken = false,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: 2, y: 208, z: 5 };
  store.writeRoom(roomSchema.parse({ landmarks: { home } }));
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      "fill -12 201 -12 12 201 12 grass_block",
      ...Array.from(
        { length: 6 },
        (_, i) => `fill -9 202 ${-7 + i} 9 ${202 + i} -2 dirt`,
      ),
      "fill -3 207 -1 3 207 6 oak_planks",
      "fill -3 207 0 3 211 6 oak_planks hollow",
      ...(!distant && !broken ? ["fill -2 207 3 2 207 3 iron_block"] : []),
      "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
      "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
      "setblock -1 209 -1 stone_button[face=wall,facing=north]",
      ...(broken
        ? []
        : ["setblock 1 209 1 stone_button[face=wall,facing=south]"]),
      "setblock -2 208 5 crafting_table",
      "setblock 2 208 5 chest",
      "item replace block 2 208 5 container.0 with bread 6",
      ...(distant ? ["fill -4 207 -46 4 207 -2 grass_block"] : []),
      "tp " +
        bot +
        (distant
          ? broken
            ? " 2.5 208 -17.5 0 0"
            : " 2.5 208 -41.5 0 0"
          : " 2.5 202 5.5 180 0"),
      "clear " + bot,
      "give " + bot + " wooden_pickaxe",
      "give " + bot + " wooden_sword",
      ...(broken ? ["give " + bot + " oak_log"] : []),
    ])
      await r.command(cmd);
    await delay(1100);
    const room = makeRoom(client, store),
      w = client.survey;
    if (
      !w.baseChests().some((p) => key(p) === key(home)) ||
      w.block({ x: 0, y: 208, z: 0 }) !== "iron_door" ||
      w.context().stock.bread ||
      w.context().position.y !== (distant ? 208 : 202) ||
      (distant && w.context().position.z > (broken ? -17 : -41))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let entered = false;
    let approached = false;
    let supplied = false,
      exited = false,
      placed = 0;
    for (let turn = 0; turn < (broken ? 22 : 12); turn++) {
      // After taking food, request an outside leg then a second entry.
      const step = supplied
        ? workshopAccess(roomSchema.parse(store.readRoom()), w, w.context(), {
            kind: "move_to",
            position: exited ? home : { x: 0, y: 208, z: -10 },
            range: 2,
          })
        : room.provision(await body.observe(), () => false);
      if (!step?.op) return false;
      const gate = step.workshopDoor;
      checkpoint(
        "raised-" + (gate ? (gate.cross ? "cross" : "approach") : step.op.kind),
      );
      await room.supply(
        step,
        async (op, _phase, _expected, guard) => {
          if (op.kind === "place") {
            if (!entered || op.item !== "oak_button" || ++placed > 1)
              return null;
            const p = op.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 },
            });
          }
          if (op.kind === "open_window" && op.target.kind === "block") {
            if (!entered) throw new SmokeError("WORLD_FIXTURE_FAILED");
            const p = op.target.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const result = await body.execute(
            op,
            undefined,
            false,
            op.kind === "move_to"
              ? {
                  stopOnStall: true,
                  ...(gate ? { workshopDoor: gate } : {}),
                  securePassage: (p) =>
                    room.permits(
                      { kind: "use", target: { kind: "block", position: p } },
                      "overworld",
                    ),
                }
              : op.kind === "place" && guard
                ? { confirmPlacement: guard }
                : undefined,
          );
          checkpoint("raised-" + op.kind + "-" + result.status);
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(500);
      const { position: q, stock } = w.context();
      checkpoint(
        `raised-at-${Math.floor(q.x)}-${Math.floor(q.y)}-${Math.floor(q.z)}`,
      );
      if (gate && q.y === 208 && Math.floor(q.x) === 0) {
        if (!gate.cross && Math.floor(q.z) === -1) approached = true;
        if (approached && gate.cross && Math.floor(q.z) === 1) {
          if (broken && distant && !entered) {
            // The old control can be picked up on arrival, after crafting.
            await r.command("give " + bot + " stone_button");
            await delay(350);
            if (
              !w.context().stock.stone_button ||
              !w.context().stock.oak_button
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
          }
          entered = true;
        }
      }
      if (supplied && gate?.cross && q.y === 208 && Math.floor(q.x) === 0) {
        if (Math.floor(q.z) === -1) {
          if (exited) return false;
          exited = true;
          // Verify a new use of the outside control after the pulse ends.
          await delay(1600);
          await r.command(
            "execute store success score #closed fixture run execute if block 0 208 0 iron_door[open=false] if block 1 209 1 oak_button[powered=false]",
          );
          if ((await readScore(r, "#closed", "fixture")) !== 1) return false;
        } else if (exited && Math.floor(q.z) === 1)
          return (
            placed === 1 &&
            (!distant || stock.stone_button === 1) &&
            w.block({ x: 1, y: 209, z: 1 }) === "oak_button"
          );
      }
      if (stock.bread && entered && !supplied) {
        const got = await readInventoryCount(
          r,
          bot,
          "bread",
          "#loaf",
          "fixture",
        );
        await r.command(
          "execute store success score #gate fixture run execute if block 0 208 0 iron_door if block -1 209 -1 stone_button if block 1 209 1 " +
            (broken ? "oak_button[face=wall,facing=south]" : "stone_button") +
            " if block 2 207 5 oak_planks if block 2 208 0 oak_planks if block 3 208 5 oak_planks",
        );
        const intact = await readScore(r, "#gate", "fixture");
        checkpoint(`raised-supplied-${got}-${intact}`);
        if (!got || got !== stock.bread || intact !== 1) return false;
        if (
          !distant &&
          !broken &&
          w.block({ x: 0, y: 207, z: 3 }) !== "iron_block"
        )
          return false;
        if (!broken) return true;
        supplied = true;
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function firstShearsTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  far = false,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const home = { x: far ? -103 : -2, y: 208, z: 1 };
  const furnace = { x: 0, y: 208, z: -2 };
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  const sheep = () => w.herd().animals.filter((a) => a.name === "sheep");
  try {
    checkpoint("first-shears-start");
    store.writeRoom(roomSchema.parse({ landmarks: { home } }));
    for (const cmd of [
      "difficulty peaceful",
      "time set 14000",
      "fill -8 207 -8 10 207 8 iron_block",
      ...(far
        ? ["forceload add -103 1", "fill -104 207 1 -102 207 1 iron_block"]
        : []),
      `setblock ${home.x} 208 1 chest`,
      "setblock -1 208 0 crafting_table",
      "setblock 0 208 -2 furnace[facing=south]",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      ...(far
        ? ["shears 1", "white_wool 2", "oak_planks 3"]
        : ["raw_iron 2", "coal 1", "white_wool 2", "oak_planks 3"]
      ).map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(900);
    // Passive mobs under the raised pad can still be tracked. Relocate
    // sheep to a separate grass platform in this disposable scene only.
    await r.command("gamerule minecraft:spawn_mobs false");
    await r.command("forceload add 512 512");
    await delay(450);
    await r.command("fill 512 207 512 527 207 527 grass_block");
    await r.command("tp @e[type=sheep] 520 208 520");
    await delay(650);
    const room = makeRoom(client, store);
    const start = w.context().stock;
    checkpoint(
      [
        "first-shears-initial",
        w.beds().length,
        sheep().length,
        start.shears ?? 0,
        start.iron_ingot ?? 0,
        start.raw_iron ?? 0,
        start.coal ?? 0,
        start.white_wool ?? 0,
        start.oak_planks ?? 0,
        Number(w.block(furnace) === "furnace"),
      ].join("-"),
    );
    if (
      w.beds().length ||
      sheep().length ||
      (far
        ? start.shears !== 1
        : start.shears || start.raw_iron !== 2 || start.coal !== 1) ||
      start.iron_ingot ||
      start.white_wool !== 2 ||
      start.oak_planks !== 3 ||
      w.block(furnace) !== "furnace"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let loaded = false,
      recovered = false;
    let target: string | undefined;
    const addSheep = async () => {
      await r.command(
        'summon sheep 2.8 208 0.5 {NoAI:1b,PersistenceRequired:1b,Color:0b,Age:0,Tags:["wool_target"]}',
      );
      await delay(650);
      target = sheep().find(
        (a) =>
          a.age === "adult" &&
          a.fleece?.item === "white_wool" &&
          !a.fleece.sheared,
      )?.uuid;
      if (!target) throw new SmokeError("WORLD_FIXTURE_FAILED");
    };
    if (far) await addSheep();
    for (let turn = 0; turn < 16; turn++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op || (!target && sheep().length)) return false;
      const op = step.op;
      checkpoint("first-shears-" + op.kind);
      if (op.kind === "dig" || op.kind === "attack") return false;
      if (op.kind === "use") {
        if (!target || step.shear?.uuid !== target) return false;
        await room.supply(
          step,
          async (act, _phase, item, guard) => {
            if (act.kind !== "use" || item !== "shears" || !guard) return null;
            const result = await body.execute(act, undefined, false, {
              confirmFeed: (hand) => hand === item && guard(),
            });
            checkpoint("first-shears-use-" + result.status);
            return result.status === "successful" ? body.observe() : null;
          },
          () => true,
        );
        await delay(550);
        const shorn = sheep().some(
          (a) => a.uuid === target && a.fleece?.sheared,
        );
        const tools = await held("shears");
        checkpoint(`first-shears-verified-${Number(shorn)}-${tools}`);
        if (!shorn || tools !== 1) return false;
        if (!far) return true;
        const pickup = room.provision(await body.observe(), () => false);
        if (pickup?.op?.kind === "collect_item") {
          await executeRepairStep(
            room,
            body,
            w.context().dimension,
            pickup,
            "wool",
          );
          await delay(550);
        }
        const count = await held("white_wool");
        const back = room.provision(await body.observe(), () => false);
        checkpoint(`far-sheep-wool-${count}-${back?.op?.kind ?? "none"}`);
        return (
          count >= 3 &&
          sheep().some((a) => a.uuid === target && a.fleece?.sheared) &&
          back?.op?.kind === "move_to" &&
          Math.abs(back.op.position.x - home.x) < 2
        );
      }
      if (op.kind === "craft" && (!recovered || op.item !== "shears" || target))
        return false;
      await executeRepairStep(
        room,
        body,
        w.context().dimension,
        step,
        "shears",
      );
      await delay(550);
      const { smelting } = roomSchema.parse(store.readRoom());
      if (smelting) {
        if (!loaded) {
          await r.command(
            "execute store success score #hot fixture run execute if block 0 208 -2 furnace[lit=true] if items block 0 208 -2 container.0 raw_iron",
          );
          if (
            key(smelting.position) !== key(furnace) ||
            smelting.ore !== "raw_iron" ||
            smelting.count !== 2 ||
            (await readScore(r, "#hot", "fixture")) !== 1 ||
            (await held("raw_iron")) !== 0 ||
            (await held("coal")) !== 0
          )
            return false;
          loaded = true;
          checkpoint("first-shears-loaded-two");
        }
        await delay(Math.max(0, smelting.check - Date.now()) + 400);
      } else if (loaded && !recovered) {
        await r.command(
          "execute store success score #empty fixture run execute if block 0 208 -2 furnace unless data block 0 208 -2 Items[0]",
        );
        if (
          (await readScore(r, "#empty", "fixture")) !== 1 ||
          (await held("iron_ingot")) !== 2
        )
          return false;
        recovered = true;
        checkpoint("first-shears-recovered-two");
      } else if (op.kind === "craft") {
        if (
          (await held("shears")) !== 1 ||
          (await held("iron_ingot")) !== 0 ||
          sheep().length
        )
          return false;
        checkpoint("first-shears-before-sheep");
        await addSheep();
      }
    }
    return false;
  } finally {
    if (far) await r.command("forceload remove -103 1");
    await r.command("forceload remove 512 512");
    await r.command("gamerule minecraft:spawn_mobs true");
    store.close();
    checkpoint("first-shears-finished");
  }
}

async function firstBedTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  near: boolean | "no-table" | "yard" | "wood" = false,
) {
  const wood = near === "wood";
  const yard = near === "yard" || wood;
  const noTable = near === "no-table";
  const store = CompanionStore.open(":memory:");
  const home = yard ? { x: 2, y: 208, z: 5 } : { x: -2, y: 208, z: 1 };
  store.writeRoom(roomSchema.parse({ landmarks: { home } }));
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 14000",
      "fill -8 207 -8 10 207 8 " + (noTable ? "iron_block" : "oak_planks"),
      ...(yard
        ? [
            "fill -3 207 0 3 211 6 oak_planks hollow",
            "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
            "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
            "setblock -1 209 -1 stone_button[face=wall,facing=north]",
            "setblock 1 209 1 stone_button[face=wall,facing=south]",
            "setblock 2 208 5 chest",
            ...(wood
              ? [
                  "setblock -2 208 5 crafting_table",
                  "fill -6 207 -16 6 207 -2 grass_block",
                  "fill 0 208 -12 0 210 -12 oak_log",
                  "setblock 0 211 -12 oak_leaves[persistent=true]",
                ]
              : ["setblock -2 208 -7 crafting_table"]),
          ]
        : noTable
          ? [
              "setblock -3 208 1 chest[facing=north,type=left]",
              "setblock -2 208 1 chest[facing=north,type=right]",
              "setblock -3 208 1 chest[facing=north,type=left]",
              "setblock -3 208 0 furnace",
            ]
          : [
              "setblock -2 208 1 chest",
              near
                ? "setblock -1 208 0 crafting_table"
                : "setblock -3 208 0 crafting_table",
            ]),
      "tp " +
        bot +
        (wood
          ? " 0.5 208 1.5 180 0"
          : yard
            ? " 0.5 208 -0.5 180 0"
            : " 0.5 208 0.5 -90 0"),
      "clear " + bot,
      ...(wood
        ? ["white_wool 4", "netherite_axe", "birch_planks 1"]
        : yard
          ? ["white_wool 4", "oak_planks 4"]
          : noTable
            ? ["white_wool 3", "oak_log 2"]
            : ["iron_ingot 2", "white_wool 2", "oak_planks 3"]
      ).map((i) => "give " + bot + " " + i),
      ...(noTable || yard
        ? []
        : [
            'summon sheep 2.8 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["wool_target"]}',
          ]),
    ])
      await r.command(cmd);
    await delay(1000);
    const room = makeRoom(client, store),
      w = client.survey;
    if (
      w.beds().length ||
      (wood
        ? w.context().stock.white_wool !== 4 ||
          w.context().stock.oak_log ||
          w.context().stock.oak_planks
        : yard
          ? w.context().stock.white_wool !== 4 ||
            w.context().stock.oak_planks !== 4
          : noTable
            ? w.chestMate(home)?.x !== -3 ||
              w.craftingTables().length ||
              w.context().stock.white_wool !== 3 ||
              w.context().stock.oak_log !== 2 ||
              Object.keys(w.context().stock).some(
                (k) => k !== "white_wool" && k !== "oak_log",
              )
            : w.context().stock.white_wool !== 2 ||
              w.context().stock.iron_ingot !== 2) ||
      room.ready()
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let table: Point | undefined;
    let madeTable = false,
      sheared = false,
      picked = false,
      crafted = false,
      placed = false;
    let logs = 0;
    for (let turn = 0; turn < (wood ? 36 : 18); turn++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) {
        checkpoint("bedding-idle");
        return false;
      }
      const op = step.op;
      checkpoint(
        "bedding-" + op.kind + ("item" in op ? "-" + (op.item ?? "none") : ""),
      );
      if (
        wood &&
        op.kind === "dig" &&
        (op.position.x !== 0 || op.position.z !== -12 || ++logs > 3)
      )
        return false;
      if (yard && !wood && step.workshopDoor?.cross && !crafted) return false;
      if (yard && !wood && op.kind === "craft" && w.context().position.z >= 0)
        return false;
      if (yard && op.kind === "place" && op.position.z <= 0) return false;
      if (op.kind === "attack" || (noTable && op.kind === "dig")) return false;
      await room.supply(
        step,
        async (act, _phase, item, guard) => {
          const p =
            act.kind === "place" || act.kind === "sleep"
              ? act.position
              : act.kind === "open_window" && act.target.kind === "block"
                ? act.target.position
                : undefined;
          if (p)
            await body.execute({
              kind: "look",
              target: {
                x: p.x + 0.5,
                y: p.y + (act.kind === "place" ? 0 : 0.5),
                z: p.z + 0.5,
              },
            });
          const result = await body.execute(
            act,
            undefined,
            false,
            yard && act.kind === "move_to"
              ? {
                  stopOnStall: true,
                  ...(step.workshopDoor
                    ? { workshopDoor: step.workshopDoor }
                    : {}),
                  securePassage: (p) =>
                    room.permits(
                      { kind: "use", target: { kind: "block", position: p } },
                      "overworld",
                    ),
                }
              : guard
                ? act.kind === "place"
                  ? { confirmPlacement: guard }
                  : { confirmFeed: (held) => held === item && guard() }
                : undefined,
          );
          checkpoint("bedding-result-" + result.status);
          if (act.kind === "craft" && result.status !== "successful")
            checkpoint(
              "bedding-miss-" +
                (result.detail?.includes("missing ingredient")
                  ? "materials"
                  : result.detail?.includes("recipe")
                    ? "recipe"
                    : result.detail?.includes("window")
                      ? "window"
                      : "other"),
            );
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      if (op.kind === "sleep") {
        const bed = w.beds()[0];
        checkpoint(
          [
            "bedding-check",
            Number(!!bed),
            Number(placed),
            Number(sheared),
            Number(picked),
            Number(crafted),
          ].join("-"),
        );
        if (
          !bed ||
          !placed ||
          !crafted ||
          (!noTable && !yard && (!sheared || !picked))
        )
          return false;
        const { head: h, foot: f } = bed;
        let check = " if entity @e[type=sheep,tag=wool_target]";
        if (yard) {
          if (w.context().position.z <= 0 || h.z <= 0 || f.z <= 0) return false;
          if (wood && logs !== 3) return false;
          check = wood
            ? " if block 0 208 0 iron_door if block -2 208 5 crafting_table if block 0 208 -12 air if block 0 209 -12 air if block 0 210 -12 air"
            : " if block 0 208 0 iron_door if block -2 208 -7 crafting_table";
        }
        if (noTable) {
          if (!table) return false;
          check =
            ` if block ${table.x} ${table.y} ${table.z} crafting_table` +
            [table, h, f]
              .map((p) => ` if block ${p.x} ${p.y - 1} ${p.z} iron_block`)
              .join("");
        }
        await r.command(
          `execute store success score #rest fixture run execute if block ${h.x} ${h.y} ${h.z} white_bed[part=head,occupied=true] if block ${f.x} ${f.y} ${f.z} white_bed[part=foot]${check}`,
        );
        const occupied = await readScore(r, "#rest", "fixture");
        checkpoint(`bedding-occupied-${occupied}`);
        return (
          occupied === 1 &&
          (await body.observe()).self.sleeping &&
          w.beds().length === 1 &&
          !w.context().stock.white_bed
        );
      }
      await delay(550);
      const stock = w.context().stock;
      if (op.kind === "use" && step.shear)
        sheared =
          w
            .herd()
            .animals.some(
              (a) => a.uuid === step.shear?.uuid && a.fleece?.sheared,
            ) &&
          stock.shears === 1 &&
          !stock.iron_ingot;
      if (sheared && (stock.white_wool ?? 0) >= 3) picked = true;
      if (noTable && op.kind === "craft" && op.item === "crafting_table")
        madeTable = stock.crafting_table === 1;
      if (noTable && op.kind === "place" && op.item === "crafting_table") {
        if (
          !madeTable ||
          stock.crafting_table ||
          w.block(op.position) !== op.item
        )
          return false;
        table = op.position;
        checkpoint("bedding-table-placed");
      }
      if (op.kind === "craft" && op.item === "white_bed")
        crafted = stock.white_bed === 1 && (!noTable || !!table);
      checkpoint(
        [
          "bedding-stock",
          stock.white_wool ?? 0,
          stock.shears ?? 0,
          stock.white_bed ?? 0,
          stock.iron_ingot ?? 0,
        ].join("-"),
      );
      const head = step.bedHead;
      if (op.kind === "place" && head) {
        const found = w.beds()[0];
        checkpoint(
          [
            "bedding-site",
            key(op.position),
            key(head),
            found ? key(found.foot) : "missing",
            found ? key(found.head) : "missing",
          ]
            .join("-")
            .replaceAll(",", "_"),
        );
        placed =
          !!found &&
          key(found.head) === key(head) &&
          key(found.foot) === key(op.position);
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function tillBankTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: -18, y: 226, z: -20 };
  try {
    for (const cmd of [
      "time set 1000",
      "fill -9 207 -9 9 207 9 stone",
      "fill -1 207 0 0 207 1 grass_block",
      "setblock 1 207 1 water",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      "item replace entity " + bot + " hotbar.0 with wooden_hoe",
      "item replace entity " + bot + " hotbar.1 with netherite_sword",
      "item replace entity " + bot + " hotbar.3 with wheat_seeds",
      "item replace entity " + bot + " weapon.offhand with shield",
      "effect give " + bot + " minecraft:hunger 2 205 true",
    ])
      await r.command(cmd);
    await delay(2300);
    await r.command("damage " + bot + " 9 minecraft:generic");
    await delay(500);
    store.writeRoom(roomSchema.parse({ landmarks: { home } }));
    const room = makeRoom(client, store);
    if (
      (
        await body.execute({
          kind: "equip",
          item: "netherite_sword",
          destination: "hand",
        })
      ).status !== "successful"
    )
      return false;
    for (let i = 0; i < 5; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("bank-" + (op?.kind ?? "none"));
      if (!step || !op) return false;
      if (op.kind === "use" && op.target.kind === "block") {
        const p = op.target.position;
        const before = client.survey.block(p);
        await body.execute({
          kind: "look",
          target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
        });
        const hand = await r.command(
          "data get entity " + bot + " SelectedItem.id",
        );
        checkpoint(
          "bank-hand-" + (hand.includes("wooden_hoe") ? "hoe" : "other"),
        );
        await room.supply(
          step,
          async (a) => {
            const result = await body.execute(a, undefined, false, {
              confirmTilling: () => client.survey.block(p) === before,
            });
            checkpoint("bank-till-" + result.status);
            return result.status === "successful" ? body.observe() : null;
          },
          () => true,
        );
        await r.command(
          `execute store success score #land fixture run execute if block ${p.x} ${p.y} ${p.z} farmland`,
        );
        if (
          !hand.includes("wooden_hoe") ||
          (await readScore(r, "#land", "fixture")) !== 1 ||
          client.survey.block(p) !== "farmland" ||
          client.requireBot().getControlState("sneak")
        )
          return false;
      } else
        await executeRepairStep(
          room,
          body,
          client.survey.context().dimension,
          step,
          "bank-step",
        );
      if (op.kind === "place") {
        const p = op.position;
        await r.command(
          `execute store success score #bank fixture run execute if block ${p.x} ${p.y} ${p.z} wheat`,
        );
        await r.command(
          `execute store success score #shield fixture run execute if items entity ${bot} weapon.offhand minecraft:shield`,
        );
        return (
          (await readScore(r, "#bank", "fixture")) === 1 &&
          (await readScore(r, "#shield", "fixture")) === 1
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function rejoinStairTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:"),
    w = client.survey;
  const home = { x: 9, y: 209, z: -12 },
    base = { x: 14, y: 203, z: -12 };
  const count = (item: string) =>
    readInventoryCount(r, bot, item, "#side", "fixture");
  try {
    // A natural side pocket two blocks below the lip. The lowest
    // recorded cut was the ceiling, not the intact floor.
    for (const cmd of [
      "difficulty peaceful",
      "clear " + bot,
      "fill 6 199 -19 17 211 -10 stone",
      "fill 13 200 -17 15 204 -15 air",
      "fill 13 202 -14 15 205 -13 air",
      ...Array.from(
        { length: 6 },
        (_, i) =>
          "fill " +
          [14 - i, 203 + i, -12, 14 - i, 205 + i, -12].join(" ") +
          " air",
      ),
      "tp " + bot + " 14.5 200 -14.5 0 25",
      "give " + bot + " cobblestone 4",
      "give " + bot + " stone_pickaxe",
    ])
      await r.command(cmd);
    await delay(650);
    const c = w.context(),
      experience = initial(c.dimension, Date.now());
    experience.sites.push({
      key: address("probe", { ...base, y: 205 }),
      at: Date.now(),
      result: "新しい岩面",
      visits: 1,
      dry: 0,
      cost: 0,
      food: 0,
      wear: 1,
      gained: 0,
      retry: 0,
    });
    const first = experience.sites[0];
    if (!first) throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (const n of [1, 2, 3])
      experience.sites.push({
        ...first,
        key: address("probe", { x: base.x - n, y: 205 + n, z: base.z }),
      });
    const s = roomSchema.parse({ landmarks: { home }, experience });
    // Replay a saved failed journey, without injecting any successful move.
    for (let n = 0; n < 2; n++)
      recordWork(
        s,
        w,
        c,
        { kind: "move_to", position: home, range: 2 },
        false,
        Date.now(),
      );
    store.writeRoom(s);
    const room = makeRoom(client, store);
    const dispatch: Execute = async (op, _, expected, confirm) => {
      if (op.kind === "place") {
        const p = op.position;
        const look = await body.execute({
          kind: "look",
          target: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 },
        });
        if (look.status !== "successful") return null;
      }
      const result = await body.execute(
        op,
        undefined,
        false,
        op.kind === "place"
          ? {
              confirmPlacement: () =>
                room.permits(op, c.dimension) &&
                !!expected &&
                room.matches(op.position, expected, c.dimension) &&
                (!confirm || confirm()),
            }
          : undefined,
      );
      checkpoint("side-" + op.kind + "-" + result.status);
      return result.status === "successful" ? body.observe() : null;
    };
    for (let i = 0; i < 7; i++) {
      const q = cell(await readServerPosition(r, bot));
      if (q.y >= base.y && q.z === base.z) {
        if (
          (await count("cobblestone")) !== 3 ||
          w.block({ x: 14, y: 202, z: -12 }) !== "stone"
        )
          return false;
        checkpoint("side-stair-" + String(q.y));
        const next = room.provision(
          await body.observe(),
          () => false,
          "selection",
        );
        if (next?.exitGuard) {
          checkpoint("side-repeated");
          return false;
        }
        checkpoint("side-released");
        await r.command(
          'summon item 9.5 208 -11.5 {Item:{id:"minecraft:raw_iron",count:1},Motion:[0.0d,0.0d,0.0d]}',
        );
        await delay(400);
        const up = await dispatch(
          {
            kind: "move_to",
            position: { x: 9.5, y: 208, z: -11.5 },
            range: 0.45,
          },
          "test remaining stairs",
        );
        await delay(650);
        if (!up || (await count("raw_iron")) !== 1) return false;
        checkpoint("side-picked-up");
        return w.context().health === 20;
      }
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      checkpoint("side-next-" + (step?.op?.kind ?? "none"));
      if (!step?.op || !step.exitGuard) return false;
      await room.supply(step, dispatch, () => true);
      await delay(450);
    }
    return false;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill 6 199 -19 17 211 -10 air");
  }
}

// One ordinary goal per leg. Only block light counts, independent of sky light.
async function routeLightingTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  serverDirectory: string,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const line = Array.from({ length: 35 }, (_, i) => ({
    x: i - 17,
    y: 74,
    z: -17,
  }));
  const held = () => readInventoryCount(r, bot, "torch", "#route", "fixture");
  const arrived = async (x: number) => {
    const p = await readServerPosition(r, bot);
    return Math.hypot(p.x - x - 0.5, p.y - 74, p.z + 16.5) <= 0.5;
  };
  const snapshot = () => {
    const torches: Point[] = [];
    for (let x = -20; x <= 20; x++)
      for (let z = -20; z <= -14; z++) {
        const p = { x, y: 74, z };
        if (w.block(p) === "torch") torches.push(p);
      }
    return torches;
  };
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 18000",
      "fill -20 74 -20 20 77 -14 air",
      "fill -20 73 -20 20 73 -14 stone",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with iron_sword",
      "give " + bot + " torch 48",
      "tp " + bot + " -16.5 74 -16.5 -90 0",
    ])
      await r.command(cmd);
    await delay(1000);
    if (
      !(await arrived(-17)) ||
      (await held()) !== 48 ||
      (await body.observe()).self.equipment.hand?.name !== "iron_sword" ||
      snapshot().length ||
      line.some(
        (p) =>
          w.block({ ...p, y: 73 }) !== "stone" ||
          w.block(p) !== "air" ||
          w.blockLight(p) !== 0,
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const room = makeRoom(client, store);
    const dimension = w.context().dimension;
    let outward: Point[] = [];
    for (const x of [17, -17]) {
      checkpoint(x === 17 ? "route-out" : "route-back");
      const result = await body.execute(
        {
          kind: "move_to",
          position: { x: x + 0.5, y: 74, z: -16.5 },
          range: 0.45,
        },
        undefined,
        false,
        { terrain: () => room.navigation(dimension), routeLighting: true },
      );
      checkpoint("route-" + result.status);
      if (result.status !== "successful" || !(await arrived(x))) return false;
      await delay(500);
      const torches = snapshot();
      const remaining = await held();
      checkpoint(["route-stock", remaining, torches.length].join("-"));
      if (
        (await body.observe()).self.equipment.hand?.name !== "iron_sword" ||
        torches.length < 2 ||
        remaining !== 48 - torches.length
      )
        return false;
      if (x === 17) {
        // Avoid prescribing a placement side or an exact interval.
        for (const [i, p] of torches.entries())
          if (torches.slice(0, i).some((q) => Math.abs(q.x - p.x) < 8))
            return false;
        outward = torches;
      } else if (JSON.stringify(torches) !== JSON.stringify(outward))
        return false;
      checkpoint("route-blocks");
      const checks = [
        ...line.map((p) => `if block ${p.x} 73 -17 stone`),
        ...torches.map((p) => `if block ${p.x} 74 ${p.z} torch`),
      ];
      for (let i = 0; i < checks.length; i += 16) {
        await r.command("scoreboard players set #route fixture 0");
        const conditions = checks.slice(i, i + 16).join(" ");
        await r.command(
          `execute ${conditions} run scoreboard players set #route fixture 1`,
        );
        if ((await readScore(r, "#route", "fixture")) !== 1) return false;
      }
      // A client may receive the placement before the updated light array.
      checkpoint("route-light");
      await r.command("save-all flush", 30000);
      let minimum = 15;
      for (const p of line)
        minimum = Math.min(minimum, await savedLight(serverDirectory, p));
      checkpoint("route-minimum-" + String(minimum));
      if (minimum < 1) return false;
    }
    checkpoint("route-lit");
    return true;
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -20 73 -20 20 77 -14 air");
    await r.command("time set 3000");
  }
}

async function offsetEntranceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const volume = "-7 207 -6 7 211 8";
  const matches = async (condition: string) => {
    await r.command(
      "execute store success score #entry fixture run execute " + condition,
    );
    return (await readScore(r, "#entry", "fixture")) === 1;
  };
  try {
    for (const cmd of [
      "difficulty peaceful",
      "fill -7 207 -6 7 207 -1 iron_block",
      "fill -7 207 0 7 211 8 oak_planks hollow",
      "fill 0 208 0 0 210 0 iron_block",
      "setblock 5 208 0 iron_door[half=lower,facing=south,hinge=left] strict",
      "setblock 5 209 0 iron_door[half=upper,facing=south,hinge=left] strict",
      "setblock 4 209 -1 stone_button[face=wall,facing=north]",
      "setblock 6 209 1 stone_button[face=wall,facing=south]",
      "clear " + bot,
      "give " + bot + " iron_pickaxe",
      "give " + bot + " iron_axe",
      "give " + bot + " cobblestone 12",
      "tp " + bot + " 0.5 208 4.5 180 0",
    ])
      await r.command(cmd);
    await delay(700);
    // Keep a pristine copy far below the route, including air and both controls.
    await r.command("clone " + volume + " -7 159 -6");
    const intact = "if blocks " + volume + " -7 159 -6 all";
    const start = cell(await readServerPosition(r, bot));
    if (
      start.x !== 0 ||
      start.y !== 208 ||
      start.z !== 4 ||
      !(await matches(
        "if block 0 208 0 iron_block if block 5 208 0 iron_door[open=false] " +
          "if block 4 209 -1 stone_button[powered=false] " +
          "if block 6 209 1 stone_button[powered=false] " +
          intact,
      ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const room = makeRoom(client, store);
    const dimension = client.survey.context().dimension;
    for (const z of [-4, 4]) {
      const button = z < 0 ? "6 209 1" : "4 209 -1";
      let done = false;
      const observe = async () => {
        let attempts = 0;
        while (!done && attempts < 3) {
          const p = client.survey.context().position;
          // The closed south-facing panel occupies the north edge of its cell.
          // Sample only as the player overlaps that edge, not while waiting.
          if (
            Math.abs(p.x - 5.5) < 0.5 &&
            Math.abs(p.y - 208) < 0.4 &&
            Math.abs(p.z - 0.1) < 0.35
          ) {
            attempts++;
            if (
              await matches(
                "if block 5 208 0 iron_door[open=true] if block " +
                  button +
                  " stone_button[powered=true]",
              )
            )
              return true;
          }
          await delay(40);
        }
        return false;
      };
      const [res, opened] = await Promise.all([
        body
          .execute(
            {
              kind: "move_to",
              position: { x: 0.5, y: 208, z: z + 0.5 },
              range: 0.45,
            },
            undefined,
            false,
            {
              terrain: () => room.navigation(dimension),
              securePassage: (position) =>
                room.permits(
                  { kind: "use", target: { kind: "block", position } },
                  dimension,
                ),
            },
          )
          .finally(() => {
            done = true;
          }),
        observe(),
      ]);
      const actual = cell(await readServerPosition(r, bot));
      const held = await readInventoryCount(
        r,
        bot,
        "cobblestone",
        "#entry",
        "fixture",
      );
      let unchanged = await matches(intact);
      if (!unchanged) {
        // Allow the stone button to release before comparing block states.
        await delay(1100);
        unchanged = await matches(intact);
      }
      checkpoint(
        `entry-${z < 0 ? "out" : "in"}-${res.status}-open-${opened}-intact-${unchanged}-held-${held}`,
      );
      if (
        res.status !== "successful" ||
        actual.x !== 0 ||
        actual.y !== 208 ||
        actual.z !== z ||
        !opened ||
        !unchanged ||
        held !== 12
      )
        return false;
    }
    // An explicit workshop approach used to bypass gate interaction.
    await r.command("fill -7 208 -3 7 209 -3 bamboo_fence");
    await r.command("setblock 2 209 -3 air");
    await r.command(
      "setblock 2 208 -3 spruce_fence_gate[facing=north,open=false]",
    );
    await r.command("tp " + bot + " 0.5 208 -5.5 0 0");
    await delay(500);
    await r.command("clone " + volume + " -7 159 -6");
    const approach = await body.execute(
      {
        kind: "move_to",
        position: { x: 5.5, y: 208, z: -0.5 },
        range: 0.45,
      },
      undefined,
      false,
      {
        terrain: () => room.navigation(dimension),
        workshopDoor: { door: { x: 5, y: 208, z: 0 }, cross: false },
        securePassage: (position) =>
          room.permits(
            { kind: "use", target: { kind: "block", position } },
            dimension,
          ),
      },
    );
    const landing = cell(await readServerPosition(r, bot));
    // Opening a gate from behind can reverse its facing. Check it
    // separately, then compare all surrounding blocks to the original.
    const closed = await matches(
      "if block 2 208 -3 spruce_fence_gate[open=false,powered=false]",
    );
    checkpoint("entry-yard-closed-" + String(closed));
    if (closed) await r.command("clone 2 208 -3 2 208 -3 2 160 -3");
    const restored = closed && (await matches(intact));
    checkpoint("entry-yard-" + approach.status + "-intact-" + String(restored));
    if (
      approach.status !== "successful" ||
      landing.x !== 5 ||
      landing.z !== -1 ||
      landing.y !== 208 ||
      !restored
    )
      return false;
    return true;
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill " + volume + " air");
    await r.command("fill -7 159 -6 7 163 8 air");
  }
}

async function yardGateTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "difficulty peaceful",
      "fill 7 207 -22 13 207 -12 iron_block",
      "fill 7 208 -17 13 209 -17 bamboo_fence",
      "setblock 10 209 -17 air",
      "setblock 10 208 -17 spruce_fence_gate[facing=north,open=false]",
      "clear " + bot,
      "give " + bot + " cobblestone 12",
      "tp " + bot + " 9.5 208 -13.5 180 0",
    ])
      await r.command(cmd);
    await delay(700);
    const room = makeRoom(client, store);
    const dimension = client.survey.context().dimension;
    for (const [z, height, open] of [
      [-21, 2, false],
      [-14, 2, false],
      [-21, 1, false],
      [-14, 1, true],
    ] as const) {
      if (height === 1) {
        if (open)
          await r.command(
            "setblock 10 208 -17 spruce_fence_gate[facing=north,open=true]",
          );
        else await r.command("fill 7 209 -17 13 209 -17 air");
        await delay(300);
      }
      const res = await body.execute(
        {
          kind: "move_to",
          position: { x: 9.5, y: 208, z: z + 0.5 },
          range: 0.45,
        },
        undefined,
        false,
        {
          terrain: () => room.navigation(dimension),
          securePassage: (position) =>
            room.permits(
              { kind: "use", target: { kind: "block", position } },
              dimension,
            ),
        },
      );
      const actual = cell(await readServerPosition(r, bot));
      const held = await readInventoryCount(
        r,
        bot,
        "cobblestone",
        "#yard",
        "fixture",
      );
      checkpoint(
        "yard-" +
          res.status +
          "-held-" +
          String(held) +
          "-z-" +
          String(actual.z),
      );
      if (res.status !== "successful" || actual.z !== z || held !== 12)
        return false;
      await r.command(
        "execute store success score #yard fixture run execute if block 10 208 -17 spruce_fence_gate[open=false]",
      );
      if ((await readScore(r, "#yard", "fixture")) !== 1) return false;
      for (let x = 7; x <= 13; x++)
        for (let y = 208; y < 208 + height; y++)
          if (
            x !== 10 &&
            client.survey.block({ x, y, z: -17 }) !== "bamboo_fence"
          )
            return false;
      checkpoint("yard-closed");
    }
    return true;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 207 -22 13 210 -12 air");
  }
}

async function firstIronTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  grass: boolean | "contact" | "tufts" | "pickup" | "ore" = false,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#firstIron", "fixture");
  const home = { x: 12, y: 208, z: -14 };
  try {
    store.writeRoom(
      roomSchema.parse({
        storageMemory: [
          {
            dimension: w.context().dimension,
            position: home,
            at: Date.now(),
            space: {},
            stock: {},
          },
        ],
        repairs: [
          {
            position: { x: 15, y: 208, z: -16 },
            dimension: w.context().dimension,
            item: "bamboo_fence",
            evidence: "blast",
            at: Date.now() - 30000,
          },
        ],
        landmarks: { home, bed: { x: 9, y: 208, z: -15 } },
      }),
    );
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      ...(grass
        ? [
            "fill -23 201 -49 47 205 21 stone",
            "fill -23 206 -49 47 206 21 dirt",
            "fill -23 207 -49 47 207 21 grass_block",
          ]
        : ["fill 7 207 -35 19 207 -11 grass_block"]),
      ...(grass === "tufts"
        ? [
            "fill -23 208 -49 47 208 21 short_grass",
            "fill 6 208 -20 18 208 -8 air",
          ]
        : []),
      ...(grass === "pickup"
        ? ["fill 35 207 -14 36 207 -14 air", "setblock 36 206 -14 iron_ore"]
        : []),
      "fill 11 207 -15 13 207 -13 iron_block",
      "setblock 12 208 -14 chest",
      "setblock 9 208 -14 red_bed[facing=north,part=foot] strict",
      "setblock 9 208 -15 red_bed[facing=north,part=head] strict",
      ...(grass ? [] : ["fill 12 208 -29 13 208 -29 iron_ore"]),
      "setblock 15 208 -17 bamboo_fence",
      "setblock 15 208 -15 bamboo_fence",
      "clear " + bot,
      "tp " + bot + " 12.5 208 -14.5 180 15",
      ...[
        "bread 24",
        "torch 128",
        "iron_ingot 3",
        "iron_block",
        "stick 8",
        "oak_planks 24",
        "coal 8",
        "iron_sword",
        "netherite_pickaxe",
        "netherite_axe",
        "netherite_shovel",
        "iron_hoe",
        "shield",
        "netherite_helmet",
        "netherite_chestplate",
        "netherite_leggings",
        "netherite_boots",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1100);
    const room = makeRoom(client, store);
    const state = () => roomSchema.parse(store.readRoom());
    if (
      state().experience?.galleries?.length ||
      w.context().health !== 20 ||
      (await held("raw_iron")) !== 0 ||
      (await held("iron_ingot")) !== 3 ||
      w.ironSites().filter((p) => w.block(p) === "iron_ore").length !==
        (grass ? 0 : 2)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let top: Point | undefined;
    let oreFloor: Point | undefined;
    let stone = 0;
    let turfs = 0;
    let resume: Point | undefined;
    let backOnStair = false;
    let resumedCuts = 0;
    for (let i = 0; i < (grass ? 32 : 20); i++) {
      const v = await body.observe();
      const step = room.provision(v, () => false, "selection");
      const op = step?.op;
      if (op?.kind === "move_to")
        checkpoint(
          `first-iron-travel-${Math.round(Math.hypot(op.position.x - home.x, op.position.z - home.z))}`,
        );
      checkpoint("first-iron-" + (op?.kind ?? "none"));
      if (grass === "pickup" && op && "position" in op) {
        checkpoint(
          "pickup-target-" +
            [op.position.x, op.position.y, op.position.z]
              .map(Math.floor)
              .join("-"),
        );
      }
      if (grass && op?.kind === "dig") {
        const here = cell(v.self.position);
        const name = w.block(op.position);
        if (
          !name ||
          (!["stone", "grass_block", "dirt"].includes(name) &&
            !(grass === "pickup" && name === "iron_ore") &&
            !(grass === "ore" && name === "copper_ore")) ||
          (here.x === op.position.x && here.z === op.position.z)
        )
          return false;
        if (
          grass === "tufts" &&
          name === "grass_block" &&
          w.block({ ...op.position, y: op.position.y + 1 }) === "short_grass"
        )
          turfs++;
        top ??= here;
        if (name === "stone") stone++;
        if (backOnStair && name === "stone") resumedCuts++;
        checkpoint(`grass-cut-${name}-at-${op.position.y}`);
      }
      if (
        !step ||
        !op ||
        (!grass && op.kind === "dig" && w.block(op.position) !== "iron_ore") ||
        op.kind === "craft"
      )
        return false;
      if (op.kind === "open_window") {
        await executeRepairStep(room, body, v.dimension, step, "first-iron");
      } else
        await room.supply(
          step,
          async (action, _phase, _expected, confirmDig) => {
            const result = await body.execute(
              action,
              undefined,
              false,
              confirmDig ? { confirmDig } : undefined,
            );
            checkpoint("first-iron-" + result.status);
            return result.status === "successful" ? body.observe() : null;
          },
          () => true,
        );
      await delay(550);
      if (grass) {
        const bottom = cell(await readServerPosition(r, bot));
        if (grass === "ore" && top && !oreFloor && bottom.y === top.y - 1) {
          // Place the seam only after the autonomous choice of direction.
          // Lower the fourth tread by mining copper, leaving the coal below it.
          const x = top.x + 4 * (bottom.x - top.x),
            z = top.z + 4 * (bottom.z - top.z);
          oreFloor = { x, y: top.y - 5, z };
          await expectRconSuccess(
            r,
            `setblock ${x} ${top.y - 4} ${z} copper_ore`,
          );
          await expectRconSuccess(
            r,
            `setblock ${x} ${oreFloor.y} ${z} coal_ore`,
          );
          await delay(350);
          checkpoint("grass-ore-ready");
        }
        if (grass === "pickup") {
          if (op.kind === "collect_item" && (await held("raw_iron")) === 1) {
            const prior = cell(v.self.position);
            checkpoint(
              "pickup-height-" + String(prior.y) + "-" + String(bottom.y),
            );
            if (key(prior) !== key(bottom)) resume = prior;
          } else if (resume && !backOnStair && op.kind === "move_to") {
            if (key(bottom) !== key(resume)) return false;
            checkpoint("pickup-rejoined");
            backOnStair = true;
          }
        }
        if (top && stone && bottom.y <= top.y - 5) {
          // Measure clearance on both sides of the transition, using the
          // higher floor as the reference even on the downhill side.
          const { x, z } = top;
          const dx = (bottom.x - x) / 5,
            dz = (bottom.z - z) / 5;
          if (
            !Number.isInteger(dx) ||
            !Number.isInteger(dz) ||
            Math.abs(dx) + Math.abs(dz) !== 1
          )
            return false;
          for (let i = 1; i <= 5; i++) {
            const y = top.y - i + 1;
            const checks = [i - 1, i].flatMap((k) =>
              [0, 1, 2].map((h) => {
                // Only the unexcavated surface can still have a tuft.
                const expected =
                  k === 0 &&
                  h === 0 &&
                  grass === "tufts" &&
                  w.block({ x, y, z }) === "short_grass"
                    ? "short_grass"
                    : "air";
                return `if block ${x + k * dx} ${y + h} ${z + k * dz} ${expected}`;
              }),
            );
            await r.command(
              "execute store success score #stair fixture run execute " +
                checks.join(" "),
            );
            if ((await readScore(r, "#stair", "fixture")) !== 1) {
              checkpoint("stair-narrow-" + String(i));
              return false;
            }
          }
          checkpoint("stair-clear-five");
          if (
            grass === "pickup" &&
            (!backOnStair || resumedCuts < 2 || (await held("raw_iron")) !== 1)
          )
            return false;
          if (
            (await held("cobblestone")) < 1 ||
            w.block(home) !== "chest" ||
            w.block({ x: 9, y: 208, z: -15 }) !== "red_bed"
          )
            return false;
          if (grass === "tufts") {
            checkpoint("tufts-cut-" + String(turfs));
            if (turfs < 2) return false;
          }
          if (grass === "contact") {
            const dx = Math.sign(bottom.x - top.x),
              dz = Math.sign(bottom.z - top.z);
            const x = bottom.x + dx * 4,
              z = bottom.z + dz * 4;
            await r.command("difficulty normal");
            await r.command(
              "fill " +
                [
                  Math.min(bottom.x, x) - (dx === 0 ? 1 : 0),
                  bottom.y,
                  Math.min(bottom.z, z) - (dz === 0 ? 1 : 0),
                  Math.max(bottom.x, x) + (dx === 0 ? 1 : 0),
                  bottom.y + 2,
                  Math.max(bottom.z, z) + (dz === 0 ? 1 : 0),
                ].join(" ") +
                " air",
            );
            await r.command(
              "summon spider " +
                [x + 0.5, bottom.y, z + 0.5].join(" ") +
                ' {Tags:["step_fixture"],PersistenceRequired:1b,NoAI:1b}',
            );
            await delay(600);
            const obs = await body.observe();
            const nearby = obs.perception.nearbyHostiles?.entities.find(
              (e) => e.name === "spider" && e.distance <= 5,
            );
            if (!nearby) throw new SmokeError("WORLD_FIXTURE_FAILED");
            const current = room.provision(obs, () => false, "preview");
            const saved = state();
            checkpoint(
              saved.experience?.descended ? "step-descended" : "step-no-record",
            );
            const restarted = makeRoom(client, store);
            const next = restarted.provision(obs, () => false, "selection");
            checkpoint("step-in-place-" + (current?.op?.kind ?? "none"));
            checkpoint("step-reloaded-" + (next?.op?.kind ?? "none"));
            if (
              current?.op?.kind !== "move_to" ||
              next?.op?.kind !== "move_to" ||
              !next.retreat ||
              next.op.position.y <= bottom.y
            )
              return false;
            const dispatch: Execute = async (action) => {
              const result = await body.execute(action);
              checkpoint("step-" + action.kind + "-" + result.status);
              return result.status === "successful" ? body.observe() : null;
            };
            await restarted.supply(next, dispatch, () => true);
            await delay(450);
            const back = await readServerPosition(r, bot);
            const gap = Math.hypot(back.x - x - 0.5, back.z - z - 0.5);
            checkpoint(
              "step-gap-" +
                String(Math.floor(gap)) +
                "-rise-" +
                String(Math.floor(back.y - bottom.y)),
            );
            if (
              back.y < top.y ||
              gap <= nearby.distance ||
              w.context().health < 20
            )
              return false;
            const follow = restarted.provision(
              await body.observe(),
              () => false,
              "selection",
            );
            checkpoint("step-resume-" + (follow?.op?.kind ?? "none"));
            if (!follow?.op || follow.retreat) return false;
            const results: boolean[] = [];
            await restarted.supply(
              follow,
              async (action) => {
                const result = await dispatch(action, "resume");
                results.push(!!result);
                return result;
              },
              () => true,
            );
            return (
              results.length > 0 &&
              results.every(Boolean) &&
              w.context().health === 20
            );
          }
          for (const p of [top, bottom]) {
            const step = await body.execute({
              kind: "move_to",
              position: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 },
              range: 0.45,
            });
            const actual = cell(await readServerPosition(r, bot));
            checkpoint(`grass-walk-${step.status}-y-${actual.y}`);
            if (step.status !== "successful" || key(actual) !== key(p))
              return false;
          }
          if (grass === "ore") {
            if (!oreFloor) return false;
            const count = await held("raw_copper");
            await r.command(
              `execute store success score #stair fixture run execute if block ${oreFloor.x} ${oreFloor.y} ${oreFloor.z} coal_ore`,
            );
            const floor = await readScore(r, "#stair", "fixture");
            checkpoint(`grass-copper-${count}-floor-${floor}`);
            if (count < 1 || floor !== 1) return false;
          }
          return w.context().health === 20;
        }
        continue;
      }
      const raw = await held("raw_iron");
      if (raw >= 2) {
        const test = [
          "if block 12 208 -29 air",
          "if block 13 208 -29 air",
          "if block 12 208 -14 chest",
          "if block 9 208 -15 red_bed",
          "if items entity " + bot + " armor.chest netherite_chestplate",
        ];
        for (let x = 11; x <= 13; x++)
          for (let z = -15; z <= -13; z++)
            test.push(`if block ${x} 207 ${z} iron_block`);
        await r.command(
          "execute store success score #firstOk fixture run execute " +
            test.join(" "),
        );
        checkpoint(`first-iron-held-${raw}`);
        return (
          (await readScore(r, "#firstOk", "fixture")) === 1 &&
          (await held("iron_ingot")) === 3 &&
          (await held("iron_block")) === 1
        );
      }
    }
    return false;
  } finally {
    if (grass === "contact") await r.command("kill @e[tag=step_fixture]");
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    if (grass) {
      await r.command("fill -23 201 -49 47 205 21 air");
      await r.command("fill -23 206 -49 47 210 21 air");
    } else await r.command("fill 7 207 -35 19 210 -11 air");
    await delay(500);
  }
}

// Fill all four remembered plots. An empty one would trigger a separate
// harvest for seed expansion when the player carries just one seed.
async function stockedFieldTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey,
    dimension = w.context().dimension;
  const anchor = { x: 12, y: 207, z: -19 },
    crop = { ...anchor, y: 208 },
    gap = { x: 15, y: 208, z: -16 };
  const plots = [0, 1, 2, 3].map((i) => ({ ...anchor, x: anchor.x + i }));
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: {
          home: { x: 12, y: 208, z: -14 },
          bed: { x: 9, y: 208, z: -15 },
        },
        garden: { dimension, anchor, plots },
        repairs: [
          {
            position: gap,
            dimension,
            item: "bamboo_fence",
            evidence: "blast",
            at: Date.now() - 30000,
          },
        ],
      }),
    );
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      "fill 7 207 -23 19 207 -11 grass_block",
      "fill 12 206 -20 15 206 -19 dirt",
      "setblock 12 207 -20 water",
      "fill 12 207 -19 15 207 -19 farmland[moisture=7]",
      "fill 13 208 -19 15 208 -19 wheat[age=1]",
      "setblock 12 208 -19 wheat[age=7]",
      "setblock 9 208 -14 red_bed[facing=north,part=foot] strict",
      "setblock 9 208 -15 red_bed[facing=north,part=head] strict",
      "setblock 15 208 -17 bamboo_fence",
      "setblock 15 208 -15 bamboo_fence",
      "clear " + bot,
      "tp " + bot + " 12.5 208 -14.5 180 15",
      ...[
        "wheat_seeds",
        "bread 24",
        "torch 128",
        "iron_ingot 3",
        "stick 8",
        "oak_planks 24",
        "coal 8",
        "iron_sword",
        "iron_pickaxe",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "shield",
        "iron_helmet",
        "iron_chestplate",
        "iron_leggings",
        "iron_boots",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1100);
    const room = makeRoom(client, store);
    const state = () => roomSchema.parse(store.readRoom());
    const held = (item: string) =>
      readInventoryCount(r, bot, item, "#fieldHeld", "fixture");
    const check = async (plant: string, fence = "air") => {
      await r.command(
        "execute store success score #stockedField fixture run execute " +
          `if block 12 207 -19 farmland if block 12 208 -19 ${plant} if block 15 208 -16 ${fence} ` +
          "if block 15 208 -17 bamboo_fence if block 15 208 -15 bamboo_fence " +
          plots
            .slice(1)
            .map(
              (p) =>
                `if block ${p.x} 207 -19 farmland if block ${p.x} 208 -19 wheat`,
            )
            .join(" "),
      );
      return (await readScore(r, "#stockedField", "fixture")) === 1;
    };
    const start = w.context();
    if (
      start.health !== 20 ||
      start.food < 18 ||
      start.stock.bread !== 24 ||
      start.stock.iron_ingot !== 3 ||
      start.stock.torch !== 128 ||
      start.stock.wheat_seeds !== 1 ||
      (await held("wheat")) !== 0 ||
      (await held("bamboo_fence")) !== 0 ||
      !w.foodCrops().some((p) => key(p) === key(crop)) ||
      !(await check("wheat[age=7]"))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let harvested = false,
      sown = false,
      supplied = false;
    for (let i = 0; i < 18; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("stocked-field-" + (op?.kind ?? "none"));
      if (!step || !op) return false;
      if (op.kind === "dig") {
        if (
          harvested ||
          key(op.position) !== key(crop) ||
          step.expectedBlock !== "wheat" ||
          w.cropAge(crop) !== 7
        )
          return false;
      } else if (op.kind === "place") {
        if (
          supplied
            ? op.item !== "bamboo_fence" ||
              key(op.position) !== key(gap) ||
              !("repair" in step)
            : !harvested ||
              sown ||
              op.item !== "wheat_seeds" ||
              key(op.position) !== key(crop)
        )
          return false;
      } else if (
        op.kind !== "equip" &&
        op.kind !== "move_to" &&
        op.kind !== "collect_item"
      )
        return false;
      await executeRepairStep(room, body, dimension, step, "stocked-field");
      await delay(550);
      const current = state();
      if (supplied && op.kind === "place")
        return (
          !current.repairs.length &&
          !current.replant &&
          (await held("bamboo_fence")) === 0 &&
          (await held("wheat")) === 1 &&
          (await check("wheat", "bamboo_fence"))
        );
      if (
        current.repairs.length !== 1 ||
        !current.repairs.some(
          (r) => key(r.position) === key(gap) && r.item === "bamboo_fence",
        )
      )
        return false;
      if (op.kind === "dig") {
        if (
          !current.replant ||
          key(current.replant.position) !== key(crop) ||
          !(await check("air"))
        )
          return false;
        harvested = true;
      }
      if (op.kind === "place") {
        if (current.replant || !(await check("wheat")) || w.cropAge(crop) === 7)
          return false;
        sown = true;
      }
      if (!supplied && sown && (await held("wheat")) === 1) {
        checkpoint("stocked-field-replanted-and-held");
        await r.command("give " + bot + " bamboo_fence");
        await delay(350);
        if ((await held("bamboo_fence")) !== 1)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        supplied = true;
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function firstFieldTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  injured = false,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 1000",
      "fill -12 207 -12 12 207 12 grass_block",
      "fill -10 208 -9 1 208 9 short_grass",
      "setblock 0 208 0 air",
      "setblock 7 207 0 water",
      "setblock -4 225 0 stone",
      "tp " + bot + " -3.5 226 0.5 -90 0",
      "clear " + bot,
      "give " + bot + " stone_hoe",
    ])
      await r.command(cmd);
    await delay(1000);
    // Check the survey from the high ground before starting the farming trial.
    if (
      w.context().position.y !== 226 ||
      !w.fieldWater().some((p) => key(p) === "7,207,0")
    )
      return false;
    checkpoint("sow-bank-below");
    await r.command("tp " + bot + " 0.5 208 0.5 -90 0");
    await delay(500);
    if (injured) {
      await r.command("difficulty normal");
      await r.command("effect give " + bot + " minecraft:hunger 2 205 true");
      await delay(2300);
      await r.command("damage " + bot + " 9 minecraft:generic");
      await delay(500);
      if (w.context().health !== 11 || w.context().food >= 18) return false;
      checkpoint("sow-injured");
    }
    store.writeRoom(
      roomSchema.parse({ landmarks: { home: { x: -4, y: 208, z: 0 } } }),
    );
    let room = makeRoom(client, store);
    let succeeded = false;
    let firstAnchor: string | undefined;
    const dispatch: Execute = async (op, _phase, _expected, guard) => {
      const p =
        op.kind === "use" && op.target.kind === "block"
          ? op.target.position
          : op.kind === "dig" || op.kind === "place"
            ? op.position
            : undefined;
      if (p)
        await body.execute({
          kind: "look",
          target: {
            x: p.x + 0.5,
            y: p.y + (op.kind === "place" ? 0 : 0.5),
            z: p.z + 0.5,
          },
        });
      const result = await body.execute(
        op,
        undefined,
        op.kind === "dig",
        guard
          ? op.kind === "place"
            ? { confirmPlacement: guard }
            : { confirmDig: guard }
          : undefined,
      );
      succeeded = result.status === "successful";
      if (!succeeded && op.kind === "use" && p) {
        const pos = w.context().position;
        const reason = result.detail?.includes("occluded")
          ? "occluded"
          : result.detail?.includes("field of view")
            ? "view"
            : "other";
        checkpoint(
          `sow-${reason}-dx${Math.round(p.x + 0.5 - pos.x)}-dz${Math.round(p.z + 0.5 - pos.z)}`,
        );
      }
      checkpoint("sow-" + op.kind + "-" + result.status);
      return result.status === "successful" ? body.observe() : null;
    };
    let walks = 0,
      longest = 0;
    let cuts = 0,
      seen = false,
      reloaded = false;
    if (w.context().stock.wheat_seeds || w.foodCrops().length) return false;
    for (let turn = 0; turn < 90; turn++) {
      await delay(550);
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) {
        checkpoint("sow-idle");
        return false;
      }
      if (w.context().stock.wheat_seeds && step.op.kind === "move_to") {
        longest = Math.max(longest, ++walks);
        if (walks > 4) {
          checkpoint("sow-repeated-travel");
          return false;
        }
      }
      if (step.op.kind === "dig" && step.expectedBlock !== "short_grass")
        return false;
      await room.supply(step, dispatch, () => true);
      if (step.op.kind === "dig" && w.block(step.op.position) === "air") cuts++;
      if (w.context().stock.wheat_seeds) seen = true;
      if (step.op.kind === "place" && w.block(step.op.position) === "wheat")
        walks = 0;
      const g = roomSchema.parse(store.readRoom()).garden;
      if (!g) continue;
      if (!cuts || !seen || w.block(g.anchor) !== "farmland") return false;
      const planted = g.plots.filter(
        (p) => w.block({ ...p, y: p.y + 1 }) === "wheat",
      );
      if (!planted.length) continue;
      if (!reloaded) {
        firstAnchor = key(g.anchor);
        checkpoint("sow-first");
        room = makeRoom(client, store);
        reloaded = true;
      }
      if (key(g.anchor) !== firstAnchor) return false;
      if (planted.length < 3) continue;
      if (g.starting) return false;
      for (const p of planted) {
        await r.command(
          `execute store success score #planted fixture run execute if block ${p.x} ${p.y} ${p.z} farmland if block ${p.x} ${p.y + 1} ${p.z} wheat`,
        );
        if ((await readScore(r, "#planted", "fixture")) !== 1) return false;
      }
      checkpoint(`sow-cuts-${cuts}-plants-${planted.length}-walks-${longest}`);
      await delay(500);
      const next = room.provision(await body.observe(), () => false);
      if (injured) {
        checkpoint(
          `sow-after-${w.context().health}-${w.context().food}-${next?.op?.kind ?? "none"}-${next?.retreat ? "return" : "local"}`,
        );
        return (
          w.context().health === 11 &&
          w.context().food < 18 &&
          !(next && "firstField" in next) &&
          next?.expectedBlock !== "short_grass"
        );
      }
      if (!next?.op || "garden" in next || next.expectedBlock === "short_grass")
        return false;
      succeeded = false;
      await room.supply(next, dispatch, () => true);
      return succeeded;
    }
    return false;
  } finally {
    store.close();
  }
}

// Keep growth and random leaf drops out of this probe. The second sapling
// remains available both when work resumes and when the same site is revisited.
async function replantTreeTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const root = { x: 1, y: 208, z: -17 };
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#grove", "fixture");
  const check = async (condition: string) => {
    await r.command("scoreboard players set #grove fixture 0");
    await r.command(
      "execute " + condition + " run scoreboard players set #grove fixture 1",
    );
    return (await readScore(r, "#grove", "fixture")) === 1;
  };
  const planted = async () =>
    (await check(
      "if block 1 207 -17 dirt if block 1 208 -17 oak_sapling " +
        "if block 1 209 -17 air if block 1 210 -17 air if block 1 211 -17 air",
    )) && (await held("oak_sapling")) === 1;
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -8 207 -22 7 207 -12 grass_block",
      "fill -8 208 -22 7 216 -12 air",
      "setblock 1 207 -17 dirt",
      "fill 1 208 -17 1 211 -17 oak_log",
      "fill 0 212 -18 2 212 -16 oak_leaves[persistent=true]",
      "clear " + bot,
      "give " + bot + " stone_axe",
      "give " + bot + " bread 8",
      "give " + bot + " oak_sapling 2",
      "tp " + bot + " 0.33 208 -16.5 -90 35",
    ])
      await r.command(cmd);
    await delay(800);
    if (
      (await held("oak_log")) !== 0 ||
      (await held("oak_sapling")) !== 2 ||
      !(await check("if block 1 208 -17 oak_log if block 1 211 -17 oak_log"))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("tree-ready");
    const room = makeRoom(client, store);
    const first = timberStep(
      w,
      w.context(),
      "採木",
      (p) => key(p) === key(root),
    );
    if (first?.op?.kind !== "dig" || first.harvest?.logs.length !== 4)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const next = async () => room.provision(await body.observe(), () => false);
    let cuts = 0;
    let plants = 0;
    let stepsAside = 0;
    const dispatch: Execute = async (op, _phase, _expected, guard) => {
      if (op.kind === "dig" || op.kind === "place") {
        const p = op.position;
        if (op.kind === "dig") {
          if (p.x !== root.x || p.z !== root.z || w.block(p) !== "oak_log")
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          cuts++;
        } else {
          const feet = cell(await readServerPosition(r, bot));
          if (
            ++plants !== 1 ||
            op.item !== "oak_sapling" ||
            key(p) !== key(root) ||
            key(feet) === key(root) ||
            cuts !== 4 ||
            (await held("oak_log")) !== 4 ||
            (await held("oak_sapling")) !== 2
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint("tree-harvested");
        }
        await body.execute({
          kind: "look",
          target: {
            x: p.x + 0.5,
            y: p.y + (op.kind === "place" ? 0 : 0.5),
            z: p.z + 0.5,
          },
        });
      }
      const result = await body.execute(
        op,
        undefined,
        op.kind === "dig",
        guard
          ? op.kind === "place"
            ? { confirmPlacement: guard }
            : { confirmDig: guard }
          : undefined,
      );
      if (result.status !== "successful") {
        checkpoint(
          "tree-miss-" +
            op.kind +
            "-" +
            result.status +
            "-" +
            (result.itemCollectionOutcome ?? "none"),
        );
        // A falling item can be auto-collected between observing and
        // executing the pickup. Check all four logs on the server below.
        if (op.kind === "collect_item") return null;
        throw new SmokeError("JOURNEY_INCOMPLETE");
      }
      return body.observe();
    };
    checkpoint("tree-cut");
    await room.supply(first, dispatch, () => true);
    for (let i = 0; i < 12 && !plants; i++) {
      await delay(800);
      const step = await next();
      checkpoint(
        "tree-next-" +
          (step?.op?.kind ?? "none") +
          "-logs-" +
          String(await held("oak_log")) +
          "-saplings-" +
          String(await held("oak_sapling")) +
          "-distance-" +
          String(
            Math.round(
              10 *
                Math.hypot(
                  w.context().position.x - 1.5,
                  w.context().position.z + 16.5,
                ),
            ),
          ),
      );
      if (
        !step?.op ||
        !["dig", "equip", "collect_item", "place", "move_to"].includes(
          step.op.kind,
        )
      )
        return false;
      if (
        step.op.kind === "move_to" &&
        (!step.stump ||
          ++stepsAside > 1 ||
          Math.hypot(step.op.position.x - 1.5, step.op.position.z + 16.5) > 1)
      )
        return false;
      if (step.op.kind === "place") {
        const alternate = async () => {
          const action = await next();
          if (action?.op?.kind !== "craft" || action.op.item !== "oak_planks")
            throw new SmokeError("JOURNEY_INCOMPLETE");
        };
        await r.command("clear " + bot + " oak_sapling");
        await delay(400);
        if (await held("oak_sapling"))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await alternate();
        checkpoint("tree-no-seed");
        await r.command("give " + bot + " oak_sapling 2");
        await r.command("setblock 1 207 -16 dirt_path");
        await delay(400);
        if (
          (await held("oak_sapling")) !== 2 ||
          w.block({ x: 1, y: 207, z: -16 }) !== "dirt_path"
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await alternate();
        checkpoint("tree-path");
        await r.command("setblock 1 207 -16 grass_block");
        await delay(400);
        const fresh = await next();
        if (fresh?.op?.kind !== "place") return false;
        await room.supply(fresh, dispatch, () => true);
        break;
      }
      await room.supply(step, dispatch, () => true);
    }
    await delay(600);
    if (plants !== 1 || !(await planted()) || (await held("oak_log")) !== 4)
      return false;
    checkpoint("tree-planted");
    // No planks, fuel or sticks were supplied. Resume ordinary provisioning.
    const work = await next();
    checkpoint("tree-work-" + (work?.op?.kind ?? "none"));
    if (work?.op?.kind !== "craft" || work.op.item !== "oak_planks")
      return false;
    await room.supply(work, dispatch, () => true);
    await delay(500);
    if ((await held("oak_log")) !== 3 || (await held("oak_planks")) !== 4)
      return false;
    checkpoint("tree-work-resumed");
    for (const x of [-5.5, 0.5]) {
      const result = await body.execute({
        kind: "move_to",
        position: { x, y: 208, z: -16.5 },
        range: 0.45,
      });
      const at = await readServerPosition(r, bot);
      if (
        result.status !== "successful" ||
        Math.hypot(at.x - x, at.y - 208, at.z + 16.5) > 0.6
      )
        return false;
    }
    const revisit = (await next())?.op;
    if (
      !revisit ||
      (revisit.kind === "place" && revisit.item === "oak_sapling") ||
      (revisit.kind === "dig" && key(revisit.position) === key(root)) ||
      !(await planted())
    )
      return false;
    checkpoint("tree-revisited");
    return true;
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -8 207 -22 7 216 -12 air");
  }
}

async function forestTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: -50, y: 208, z: 0 },
    w = client.survey;
  const state = () => roomSchema.parse(store.readRoom());
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 1000",
      "fill -12 207 -12 12 207 12 grass_block",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      ...[
        "stone_axe",
        "oak_log 3",
        "oak_planks 20",
        "cobblestone 8",
        "bread 4",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    for (const [x, z] of [
      [2, 0],
      [-3, -1],
      [-5, 6],
      [5, 6],
      [0, -7],
    ]) {
      await r.command(`fill ${x} 208 ${z} ${x} 210 ${z} oak_log`);
      await r.command(`setblock ${x} 211 ${z} oak_leaves[persistent=true]`);
    }
    await delay(1000);
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        woodcut: {
          dimension: w.context().dimension,
          root: { x: 1, y: 208, z: -5 },
          until: 0,
          repeated: false,
        },
      }),
    );
    let room = makeRoom(client, store);
    const dispatch: Execute = async (op, _phase, _expected, guard) => {
      const p =
        op.kind === "place" || op.kind === "dig"
          ? op.position
          : op.kind === "open_window" && op.target.kind === "block"
            ? op.target.position
            : undefined;
      if (p)
        await body.execute({
          kind: "look",
          target: {
            x: p.x + 0.5,
            y: p.y + (op.kind === "place" ? 0 : 0.5),
            z: p.z + 0.5,
          },
        });
      const result = await body.execute(
        op,
        undefined,
        op.kind === "dig",
        guard
          ? op.kind === "place"
            ? { confirmPlacement: guard }
            : { confirmDig: guard }
          : undefined,
      );
      checkpoint(
        "forest-" +
          op.kind +
          ("item" in op ? "-" + (op.item ?? "none") : "") +
          "-" +
          result.status,
      );
      return result.status === "successful" ? body.observe() : null;
    };
    let placed = 0,
      stored = 0,
      received = 0;
    for (const visit of [1, 2]) {
      // Select the tree for each visit. A route leg alone is not a harvest.
      for (let leg = 0; ; leg++) {
        if (leg >= 4) return false;
        const tree = timberStep(
          w,
          w.context(),
          "採木",
          (p) => p.x === (visit === 1 ? 2 : -3),
          home,
        );
        if (!tree?.op) return false;
        await room.supply(tree, dispatch, () => true);
        if (tree.op.kind === "dig") break;
        await delay(400);
      }
      for (let turn = 0; turn < 44; turn++) {
        await delay(550);
        const step = room.provision(await body.observe(), () => false);
        if (!step?.op) {
          if (state().smelting) continue;
          checkpoint("forest-idle");
          return false;
        }
        if (step.op.kind === "move_to" && Math.abs(step.op.position.x) > 10) {
          checkpoint("forest-left");
          return false;
        }
        await room.supply(step, dispatch, () => true);
        if (step.op.kind === "place") placed++;
        const s = state(),
          site = s.forest;
        if (!site) continue;
        if (!s.landmarks?.home || key(s.landmarks.home) !== key(home))
          return false;
        if (step.op.kind === "open_window" && "input" in step && s.smelting) {
          checkpoint("forest-resume");
          room = makeRoom(client, store);
        }
        if (
          step.op.kind === "open_window" &&
          "furnace" in step &&
          w.context().stock.charcoal === 1
        )
          received++;
        if (step.op.kind !== "craft" || step.op.item !== "torch") continue;
        const { chest: b, crafting_table: t, furnace: f } = site;
        const point = (p: Point) => [p.x, p.y, p.z].join(" ");
        await r.command(
          `execute store success score #site fixture run execute if block ${point(b)} chest if block ${point(t)} crafting_table if block ${point(f)} furnace if data block ${point(b)} Items[{id:"minecraft:oak_log"}] unless data block ${point(f)} Items[0]`,
        );
        const ok = await readScore(r, "#site", "fixture");
        await r.command(
          `execute store result score #wood fixture run data get block ${point(b)} Items[0].count`,
        );
        const wood = await readScore(r, "#wood", "fixture");
        const torches = await readInventoryCount(
          r,
          bot,
          "torch",
          "#lit",
          "fixture",
        );
        checkpoint(
          `forest-check-${visit}-${ok}-${wood}-${torches}-${placed}-${received}`,
        );
        if (
          !ok ||
          placed !== 3 ||
          wood <= stored ||
          received !== visit ||
          torches !== 4 * visit ||
          w.context().stock.oak_log !== 3
        )
          return false;
        stored = wood;
        break;
      }
      if (received !== visit || w.context().stock.torch !== 4 * visit)
        return false;
      room = makeRoom(client, store);
    }
    return true;
  } finally {
    store.close();
  }
}

async function stalledReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  far = false,
) {
  const store = CompanionStore.open(":memory:");
  const x = far ? 48 : 3;
  const home = { x: 0, y: 208, z: 0 },
    hole = { x: 6, y: 206, z: 1 },
    w = client.survey;
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -9 201 -9 54 201 9 grass_block",
      "fill -2 207 -2 2 207 2 oak_planks",
      "setblock 0 208 0 chest",
      "fill 5 205 0 7 207 2 dirt",
      "setblock 6 206 1 air",
      `fill ${x} 202 0 ${x} 204 0 oak_log`,
      `setblock ${x} 205 0 oak_leaves[persistent=true]`,
      "tp " + bot + " 0.5 202 0.5 -90 0",
      "clear " + bot,
      ...[
        "netherite_axe",
        "netherite_sword",
        "netherite_pickaxe",
        "cooked_beef 2",
        "torch 64",
        "dirt",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(950);
    const { dimension } = w.context(),
      now = Date.now();
    const s = roomSchema.parse({
      landmarks: { home },
      repairs: [
        {
          position: hole,
          item: "dirt",
          dimension,
          at: now,
          evidence: "design",
        },
      ],
      storageMemory: [
        { position: home, dimension, stock: {}, space: {}, at: now },
      ],
      experience: {
        ...initial(dimension, now),
        alarm: "日中の待機超過",
        repeats: 12,
        idle: now - 80000,
      },
    });
    for (let i = 0; i < 2; i++)
      recordWork(
        s,
        w,
        w.context(),
        { kind: "move_to", position: { x: 0.5, y: 208, z: 0.5 }, range: 2.8 },
        false,
        now,
      );
    store.writeRoom(s);
    const room = makeRoom(client, store);
    if (
      w.context().stock.oak_log ||
      w.context().position.y !== 202 ||
      w.block(hole) !== "air"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (far) {
      // A live failed return keeps a different state from a reloaded miss.
      const outcomes: string[] = [];
      await room.supply(
        {
          phase: "帰還",
          survey: home,
          returning: true,
          op: {
            kind: "move_to",
            position: { x: 0.5, y: 208, z: 0.5 },
            range: 2.8,
          },
        },
        async (op) => {
          const result = await body.execute(op);
          checkpoint("stalled-return-" + result.status);
          outcomes.push(result.status);
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(550);
      if (
        outcomes.length !== 1 ||
        outcomes[0] === "successful" ||
        w.context().position.y !== 202
      )
        return false;
    }
    for (let i = 0; i < 16; i++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) {
        checkpoint("stalled-idle");
        return false;
      }
      if (step.op.kind === "move_to" && step.op.position.y > 204) return false;
      await room.supply(
        step,
        async (op, _p, _e, guard, timberWater) => {
          if (op.kind === "dig")
            await body.execute({
              kind: "look",
              target: {
                x: op.position.x + 0.5,
                y: op.position.y + 0.5,
                z: op.position.z + 0.5,
              },
            });
          const result = await body.execute(
            op,
            undefined,
            op.kind === "dig",
            guard
              ? { confirmDig: guard }
              : timberWater
                ? { timberWater }
                : undefined,
          );
          checkpoint(
            "stalled-" +
              op.kind +
              ("item" in op ? "-" + (op.item ?? "empty") : "") +
              "-" +
              result.status,
          );
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(550);
      if (w.context().stock.oak_log === 3) {
        const n = await readInventoryCount(
          r,
          bot,
          "oak_log",
          "#logs",
          "fixture",
        );
        const repairs = roomSchema.parse(store.readRoom()).repairs;
        await r.command(
          `execute store success score #stalled fixture run execute if block 0 208 0 chest if block 6 206 1 air if block ${x} 202 0 air if block ${x} 203 0 air if block ${x} 204 0 air`,
        );
        const intact = await readScore(r, "#stalled", "fixture");
        checkpoint(`stalled-check-${n}-${intact}-${repairs.length}`);
        return (
          n === 3 &&
          intact === 1 &&
          repairs.some(
            (q) => key(q.position) === key(hole) && q.item === "dirt",
          ) &&
          w.context().stock.dirt === 1
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

async function forestHutTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey;
  const work = { x: 0, y: 208, z: 0 };
  const home = { ...work, x: -50 };
  const forest = {
    dimension: w.context().dimension,
    work,
    chest: { ...work, x: -1, z: -1 },
    furnace: { ...work, z: -1 },
    crafting_table: { ...work, x: 1, z: -1 },
  };
  const state = () => roomSchema.parse(store.readRoom());
  type Hut = Pick<
    NonNullable<ReturnType<typeof state>["hut"]>,
    "door" | "inside" | "outside"
  >;
  const point = (p: Point, dy = 0) => [p.x, p.y + dy, p.z].join(" ");
  const enemy = "@e[type=husk,tag=hut_guard]";
  const wood = async () => {
    await r.command(
      'execute store result score #wood fixture run data get block -1 208 -1 Items[{id:"minecraft:oak_log"}].count',
    );
    return readScore(r, "#wood", "fixture");
  };
  const sealed = async ({ door, inside }: Hut, danger: boolean) => {
    await r.command("scoreboard players set #hut fixture 0");
    await r.command(
      "execute " +
        (danger ? "if" : "unless") +
        " entity " +
        enemy +
        " if block " +
        point(door) +
        " oak_door[half=lower,open=false]" +
        " if block " +
        point(door, 1) +
        " oak_door[half=upper,open=false]" +
        " if block " +
        point(inside, 2) +
        " cobblestone" +
        " if block -1 208 -1 chest if block 0 208 -1 furnace" +
        " if block 1 208 -1 crafting_table if items entity " +
        bot +
        " armor.feet iron_boots run scoreboard players set #hut fixture 1",
    );
    return (await readScore(r, "#hut", "fixture")) === 1;
  };
  const at = async (p: Point) =>
    key(cell(w.context().position)) === key(p) &&
    key(cell(await readServerPosition(r, bot))) === key(p);
  const built = ({ inside, door }: Hut) => {
    if (
      w.block(door) !== "oak_door" ||
      w.block({ ...door, y: door.y + 1 }) !== "oak_door"
    )
      return false;
    for (let x = inside.x - 1; x <= inside.x + 1; x++)
      for (let z = inside.z - 1; z <= inside.z + 1; z++)
        for (let y = inside.y; y <= inside.y + 2; y++) {
          if (y < inside.y + 2 && x === door.x && z === door.z) continue;
          const empty = y < inside.y + 2 && x === inside.x && z === inside.z;
          if (w.block({ x, y, z }) !== (empty ? "air" : "cobblestone"))
            return false;
        }
    return true;
  };
  let runtime: CompanionRuntime | undefined;
  try {
    for (const cmd of [
      "difficulty normal",
      "time set 1000",
      "fill -15 207 -15 15 207 15 grass_block",
      "fill -15 208 -15 15 213 15 air",
      "setblock -1 208 -1 chest[facing=south]",
      "item replace block -1 208 -1 container.0 with oak_log 8",
      "setblock 0 208 -1 furnace[facing=south]",
      "setblock 1 208 -1 crafting_table",
      "tp " + bot + " 0.5 208 0.5 180 0",
      "clear " + bot,
      "item replace entity " + bot + " armor.feet with iron_boots",
      ...[
        "cobblestone 64",
        "oak_planks 12",
        "oak_log 5",
        "torch 8",
        "bread 4",
        "iron_axe",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(800);
    const stock = w.context().stock;
    if (
      !(await at(work)) ||
      (await wood()) !== 8 ||
      stock.oak_log !== 5 ||
      stock.oak_door ||
      stock.cobblestone !== 64 ||
      stock.oak_planks !== 12
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const now = Date.now();
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        forest,
        woodcut: {
          dimension: forest.dimension,
          root: { ...work, z: 8 },
          repeated: true,
          until: now + 120000,
        },
        storageMemory: [
          {
            dimension: forest.dimension,
            position: forest.chest,
            at: now,
            stock: { oak_log: 8 },
            space: {},
          },
        ],
      }),
    );
    runtime = create(body, owner, store, makeRoom(client, store));
    const from = new Date().toISOString();
    await runtime.start();
    let hut: Hut | undefined;
    checkpoint("hut-start");
    for (let i = 0; i < 900; i++) {
      await delay(100);
      const site = state().hut;
      if (site && built(site)) {
        hut = site;
        break;
      }
    }
    if (!hut || (await wood()) !== 8) return false;
    checkpoint("hut-built");
    const { outside, door, inside } = hut;
    const start = cell(await readServerPosition(r, bot));
    if (key(start) === key(inside) || key(start) === key(door)) return false;
    const x = outside.x + 0.5 + 4 * (outside.x - door.x);
    const z = outside.z + 0.5 + 4 * (outside.z - door.z);
    await expectRconSuccess(
      r,
      `summon husk ${x} ${outside.y} ${z} {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["hut_guard"]}`,
    );
    let seen = false,
      sheltered = false;
    for (let i = 0; i < 100; i++) {
      await delay(150);
      if (!seen)
        seen = visibleThreats(await body.observe(), owner).some(
          (m) => m.name === "husk",
        );
      if (!seen || !(await at(inside))) continue;
      if (!(await sealed(hut, true))) continue;
      checkpoint("hut-sealed");
      await delay(5200);
      if (
        !(await at(inside)) ||
        !(await sealed(hut, true)) ||
        (await wood()) !== 8
      )
        return false;
      sheltered = true;
      break;
    }
    if (!sheltered) return false;
    checkpoint("hut-inside-closed");
    await r.command("kill " + enemy);
    const resumed = new Date().toISOString();
    let exited = false;
    for (let i = 0; i < 280; i++) {
      await delay(100);
      if (!exited && (await at(outside))) {
        exited = true;
        checkpoint("hut-outside");
      }
      if (w.context().stock.oak_log !== 3 || (await wood()) !== 10) continue;
      const here = cell(await readServerPosition(r, bot));
      if (
        key(here) === key(inside) ||
        key(here) === key(door) ||
        !(await at(here)) ||
        !(await sealed(hut, false))
      )
        continue;
      const history = (start: string) =>
        store.readOutcomeHistory({
          from: start,
          to: new Date().toISOString(),
          limit: 200,
        }).records;
      if (
        !history(from).some(
          ({ operation: op, status }) =>
            status === "successful" &&
            op.kind === "craft" &&
            op.item === "oak_door",
        ) ||
        !history(resumed).some(
          ({ operation: op, status }) =>
            status === "successful" &&
            op.kind === "window_transfer" &&
            op.direction === "inventory_to_window" &&
            op.item === "oak_log" &&
            op.count === 2,
        )
      )
        continue;
      checkpoint("hut-outside-closed-and-stored");
      const saved = state();
      return (
        exited &&
        built(hut) &&
        !!saved.landmarks?.home &&
        key(saved.landmarks.home) === key(home) &&
        !!saved.forest &&
        key(saved.forest.work) === key(work) &&
        (await readInventoryCount(r, bot, "iron_axe", "#axe", "fixture")) === 1
      );
    }
    return false;
  } finally {
    await runtime?.shutdown();
    store.close();
    await r.command("kill " + enemy);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -15 207 -15 15 213 15 air");
  }
}

async function mineHutTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const work = { x: 0, y: 53, z: 0 },
    entry = { ...work, z: 5 };
  const chest = { ...work, x: -1 },
    crafting_table = { ...work, x: 1 };
  const furnace = { ...work, z: -1 };
  const dimension = client.survey.context().dimension;
  try {
    for (const cmd of [
      "difficulty peaceful",
      "fill -4 52 -2 4 55 6 stone",
      "fill 0 53 0 0 54 5 air",
      // The east wall is only two blocks deep. A recess would open into air.
      "fill 3 53 1 3 54 5 air",
      "setblock -1 53 0 chest[facing=east]",
      "setblock -1 54 0 air",
      "setblock 1 53 0 crafting_table",
      "setblock 0 53 -1 furnace[facing=south]",
      "setblock 0 53 5 torch",
      "tp " + bot + " 0.5 53 0.5 0 0",
      "clear " + bot,
      "give " + bot + " iron_pickaxe",
      "give " + bot + " oak_door",
    ])
      await r.command(cmd);
    await delay(850);
    const stock = client.survey.context().stock;
    if (
      stock.oak_door !== 1 ||
      stock.iron_pickaxe !== 1 ||
      Object.keys(stock).length !== 2 ||
      key(cell(await readServerPosition(r, bot))) !== key(work)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: chest, respawn: { ...work, y: 70 } },
        relay: {
          work,
          entry,
          chest,
          crafting_table,
          furnace,
          dimension,
          placed: ["chest", "crafting_table"],
          visits: 1,
        },
      }),
    );
    const room = makeRoom(client, store);
    const cuts = new Set<string>();
    const runProvision: Execute = async (op, _phase, _item, guard) => {
      if (op.kind === "place" || op.kind === "dig") {
        const p = op.position;
        if (
          op.kind === "dig" &&
          (p.x < -2 ||
            p.x > -1 ||
            p.y < 53 ||
            p.y > 54 ||
            p.z < 2 ||
            p.z >= entry.z)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (op.kind === "place" && op.item !== "oak_door")
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await body.execute({
          kind: "look",
          target: {
            x: p.x + 0.5,
            y: p.y + (op.kind === "place" ? 0 : 0.5),
            z: p.z + 0.5,
          },
        });
      }
      const result = await body.execute(
        op,
        undefined,
        op.kind === "dig",
        op.kind === "move_to"
          ? { terrain: () => room.navigation(dimension) }
          : guard
            ? op.kind === "place"
              ? { confirmPlacement: guard }
              : { confirmDig: guard }
            : undefined,
      );
      checkpoint("mine-hut-" + op.kind + "-" + result.status);
      if (result.status !== "successful") return null;
      if (op.kind === "dig") cuts.add(key(op.position));
      return body.observe();
    };
    for (let n = 0; n < 16; n++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) return false;
      await room.supply(step, runProvision, () => true);
      await delay(550);
      const state = roomSchema.parse(store.readRoom());
      const h = state.mineHut;
      if (!h || client.survey.block(h.door) !== "oak_door") continue;
      const z = h.outside.z;
      if (
        !state.relay ||
        state.hut ||
        key(state.relay.work) !== key(work) ||
        key(h.outside) !== key({ ...work, z }) ||
        key(h.door) !== key({ x: -1, y: 53, z }) ||
        key(h.inside) !== key({ x: -2, y: 53, z }) ||
        cuts.size !== 4 ||
        client.survey.context().stock.oak_door ||
        ![h.door, h.inside].every(
          (p) => cuts.has(key(p)) && cuts.has(key({ ...p, y: 54 })),
        )
      )
        return false;
      // Walk the full passage after installation, with no further excavation.
      for (const p of [work, entry]) {
        const result = await body.execute(
          {
            kind: "move_to",
            position: { ...p, x: 0.5, z: p.z + 0.5 },
            range: 0.41,
          },
          undefined,
          false,
          { terrain: () => room.navigation(dimension) },
        );
        if (
          result.status !== "successful" ||
          key(cell(await readServerPosition(r, bot))) !== key(p)
        )
          return false;
      }
      // Read each cross-section from Paper, including the back of the recess,
      // both flanks, the thin east wall, floor, ceiling and both door halves.
      for (let i = 0; i <= entry.z; i++) {
        const checks: string[] = [];
        if (!i) checks.push("if block 0 53 -1 furnace");
        for (let x = -3; x <= 3; x++)
          for (let y = 52; y <= 55; y++) {
            let block = "stone";
            if (y === 53 || y === 54) {
              if (!x) block = i === entry.z && y === 53 ? "torch" : "air";
              if (!i && x === -1) block = y === 53 ? "chest" : "air";
              if (!i && x === 1 && y === 53) block = "crafting_table";
              if (i && x === 3) block = "air";
              if (i === z && x === -2) block = "air";
              if (i === z && x === -1)
                block =
                  y === 53
                    ? "oak_door[half=lower,open=false]"
                    : "oak_door[half=upper,open=false]";
            }
            checks.push(`if block ${x} ${y} ${i} ${block}`);
          }
        await r.command(
          "execute store success score #shaft fixture run execute " +
            checks.join(" "),
        );
        if ((await readScore(r, "#shaft", "fixture")) !== 1) return false;
      }
      checkpoint("mine-hut-four-cuts-passage-clear");
      return true;
    }
    return false;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
  }
}
