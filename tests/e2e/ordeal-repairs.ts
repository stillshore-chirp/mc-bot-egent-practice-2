import { bridgeMismatch } from "./probe-cases.js";
import { recordWork } from "../../src/control/provision-policy.js";
import { initial } from "../../src/control/outcomes.js";
import {
  cell,
  recordPassageWalk,
  retrace,
  segment,
} from "../../src/control/gallery.js";
import type { RepairWork } from "../../src/control/repair.js";
import { verifyExit } from "./fixture-ground.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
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
import {
  type Create,
  checkpoint,
  executeRepairStep,
  makeRoom,
} from "./ordeal-shared.js";

// Injected dirt and plain stone jobs below represent known foundations of
// completed designs. Only the aggregate yard trial discovers its paving.
// Separate ordinary-rain trial. An indoor start, offset exit, a protected
// inner bank, an empty kit and no inference. The only earth supply in the
// working strip is beyond the old search ring. Read back the repair in Paper.
export async function rainyTrial(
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

export async function ceilingRepair(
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

// The flooded return leg runs west. Only water recovery controls the
// escape. The work check starts after the server confirms a dry landing.
export async function galleryAirTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  lower = false,
) {
  const level = lower ? 210 : 208;
  const threshold = lower ? 14 : 5;
  const vital = async (field: "Air" | "Health") => {
    await r.command(
      `execute store result score #vital fixture run data get entity ${bot} ${field}`,
    );
    return readScore(r, "#vital", "fixture");
  };
  let lost = false;
  const unharmed = () => !lost;
  let dispatched: string | undefined;
  const off = body.onEvent((event) => {
    if (
      event.type === "bot_death" ||
      event.type === "bot_damaged" ||
      event.type === "disconnected"
    )
      lost = true;
    if (
      event.type === "operation_dispatched" &&
      event.operation === "move_to"
    ) {
      dispatched = event.operationId;
      body.setWaterRecoveryEnabled?.(true);
    }
  });
  try {
    for (const cmd of [
      "difficulty peaceful",
      "fill -7 207 -16 7 213 -14 stone",
      ...(lower
        ? ["fill -5 210 -15 1 211 -15 water", "fill 1 208 -15 3 209 -15 water"]
        : ["fill -5 208 -15 3 209 -15 water"]),
      `setblock -5 ${level} -16 crafting_table`,
      `setblock -5 ${level} -14 chest`,
      `fill ${lower ? 3 : 2} 210 -15 5 212 -15 air`,
      "setblock 6 211 -15 iron_ore",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      `tp ${bot} 0.5 ${level} -14.5 90 0`,
    ])
      await r.command(cmd);
    await delay(lower ? 3000 : 9000);
    // Wait for real submersion. Enable recovery at dispatch so even an
    // earlier emergency threshold cannot turn this into admission refusal.
    let start = await body.observe();
    for (let i = 0; i < 80 && (start.self.oxygen ?? 21) > threshold; i++) {
      await delay(80);
      start = await body.observe();
    }
    const air = await vital("Air");
    checkpoint("gallery-air-start-" + String(air));
    if (
      !body.setWaterRecoveryEnabled ||
      !start.self.inWater ||
      start.self.oxygen !== threshold ||
      air <= 0 ||
      air > threshold * 15 ||
      (await vital("Health")) !== 20 ||
      key(cell(await readServerPosition(r, bot))) !== `0,${level},-15` ||
      client.survey.block({ x: 0, y: level, z: -15 }) !== "water" ||
      client.survey.block({ x: 0, y: level + 1, z: -15 }) !== "water" ||
      client.survey.block({ x: 0, y: level + 2, z: -15 }) !== "stone"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const walk = await body.execute({
      kind: "move_to",
      position: { x: -4.5, y: level, z: -14.5 },
      range: 0.5,
    });
    checkpoint("gallery-air-return-" + walk.status);
    if (
      dispatched !== walk.operationId ||
      walk.status !== "interrupted" ||
      !walk.sameLife ||
      !body.recoveringBreath?.()
    )
      return false;
    for (let i = 0; i < 120; i++) {
      await delay(100);
      const view = await body.observe();
      if (i % 10 === 0) {
        const p = await readServerPosition(r, bot);
        checkpoint(
          `gallery-air-swim-${Math.round(p.x * 10)}-${Math.round(p.y * 10)}-${String(view.self.oxygen)}`,
        );
      }
      if (!unharmed() || view.self.health !== 20 || view.self.oxygen === 0) {
        checkpoint("gallery-air-unrecovered-" + String(view.self.oxygen));
        return false;
      }
      if (
        view.self.inWater ||
        view.self.oxygen !== 20 ||
        body.recoveringBreath() ||
        !client.survey.onGround()
      )
        continue;
      const p = await readServerPosition(r, bot);
      const restored = await vital("Air");
      if (restored < 300) continue;
      checkpoint(`gallery-air-bank-${Math.floor(p.x)}-${restored}`);
      if (
        p.x < 4 ||
        Math.abs(p.y - 210) > 0.01 ||
        restored !== 300 ||
        (await vital("Health")) !== 20
      )
        return false;
      // Aim at the ore only after breathing, position and footing are proven.
      const look = await body.execute({
        kind: "look",
        target: { x: 6.5, y: 211.5, z: -14.5 },
      });
      if (look.status !== "successful") return false;
      const cut = await body.execute({
        kind: "dig",
        position: { x: 6, y: 211, z: -15 },
      });
      checkpoint("gallery-air-mining-" + cut.status);
      await r.command(
        `execute store success score #gallery_air fixture run execute if block 6 211 -15 air if block 0 ${level + 2} -15 stone if block 1 ${level + 2} -15 stone if block 4 209 -15 stone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1]`,
      );
      if (
        !unharmed() ||
        cut.status !== "successful" ||
        !cut.sameLife ||
        (await readScore(r, "#gallery_air", "fixture")) !== 1 ||
        (await vital("Health")) !== 20
      )
        return false;
      if (lower) return true;
      // Cross a one-deep channel on a normal pickup without disabling recovery.
      await r.command("fill 0 209 -15 3 209 -15 stone");
      await r.command("fill 0 210 -15 3 210 -15 water");
      await r.command("fill 0 211 -15 3 212 -15 air");
      await r.command(
        'summon item 0.5 210 -14.5 {Item:{id:"minecraft:iron_ingot",count:1},Motion:[0.0d,0.0d,0.0d]}',
      );
      await delay(400);
      const drop = (
        await body.observe()
      ).perception.nearbyDroppedItems?.entities.find(
        (d) => d.droppedItem?.name === "iron_ingot",
      );
      if (!drop) throw new SmokeError("WORLD_FIXTURE_FAILED");
      const pickup = await body.execute({
        kind: "collect_item",
        entityId: drop.id,
      });
      const end = await readServerPosition(r, bot);
      checkpoint(`gallery-air-wade-${pickup.status}-${Math.floor(end.x)}`);
      return (
        unharmed() &&
        pickup.status === "successful" &&
        !!pickup.sameLife &&
        end.x < 2 &&
        !body.recoveringBreath() &&
        (await readInventoryCount(r, bot, "iron_ingot", "#held", "fixture")) ===
          1 &&
        (await vital("Health")) === 20
      );
    }
    return false;
  } finally {
    off();
    body.setWaterRecoveryEnabled?.(false);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -7 207 -16 7 213 -14 air");
  }
}

export async function submergedRepair(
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

export async function interruptedRepair(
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

// A late overhead obstruction can trap a worker after a previously safe
// fill. Exercise real placement, restore the controller, open one exit,
// then check position and the surrounding blocks on the server.
export async function hollowTrial(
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

export async function contestedRepairTrial(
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

export async function repairOrderTrial(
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
