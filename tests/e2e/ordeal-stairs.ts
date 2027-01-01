import { routeStopFailure } from "./probe-cases.js";
import { randomUUID } from "node:crypto";
import { recordWork } from "../../src/control/provision-policy.js";
import type { Execute } from "../../src/control/room.js";
import { initial, detect, address } from "../../src/control/outcomes.js";
import { cell, segment } from "../../src/control/gallery.js";
import {
  ironLandings,
  Prospect,
  type Walk,
  surfaceRoutes,
} from "../../src/control/prospect.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";
import {
  checkpoint,
  makeRoom,
  savedLight,
  observeRouteTorches,
  confirmDarkTorch,
} from "./ordeal-shared.js";

export async function reserveFaceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  deep = false,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const home = deep ? { x: -38, y: 80, z: -18 } : { x: -2, y: 208, z: -18 },
    bed = { x: home.x + 1, y: home.y, z: -20 };
  const landing = { x: 18, y: deep ? 26 : 190, z: -18 };
  try {
    await r.command("difficulty peaceful");
    await r.command("time set 3000");
    await r.command("clear " + bot);
    const { x, y } = home;
    if (deep) {
      // This probe uses a separate workshop, not the shared surface store.
      await r.command("setblock -2 70 3 air");
      await r.command("forceload add -48 -32 -33 -16");
      await delay(700);
      await r.command("fill -41 80 -22 -35 84 -15 air");
      await r.command("fill -35 26 -21 18 83 -15 stone");
    }
    await r.command(`fill ${x - 2} ${y - 1} -21 ${x + 2} ${y - 1} -16 stone`);
    await r.command(`setblock ${x} ${y} -18 chest`);
    await r.command(
      `setblock ${x + 1} ${y} -19 red_bed[facing=north,part=foot] strict`,
    );
    await r.command(
      `setblock ${x + 1} ${y} -20 red_bed[facing=north,part=head] strict`,
    );
    for (let i = x + 3; i <= 18; i++) {
      const h = landing.y + 18 - i;
      await r.command(`fill ${i} ${h - 3} -19 ${i} ${h - 1} -17 stone`);
      if (deep) await r.command(`fill ${i} ${h} -19 ${i} ${h + 4} -17 air`);
      if (i % 6 === 0) await r.command(`setblock ${i} ${h} -18 torch`);
    }
    if (deep) {
      await r.command("fill 19 12 -21 35 30 -15 stone");
    } else {
      await r.command("fill 19 186 -20 26 194 -16 stone");
      // A built floor ends the descent and forces the first level walk.
      await r.command("fill 20 188 -18 24 188 -18 cobblestone");
    }
    await r.command(
      `tp ${bot} ${deep ? 12.5 : 0.5} ${landing.y + (deep ? 6 : 18)} -17.5 -90 25`,
    );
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
        repairs: [
          {
            position: { x: -32, y: 208, z: -18 },
            dimension,
            item: "cobblestone",
            evidence: "blast",
            at: Date.now() - 30000,
          },
        ],
        experience,
        storageMemory: [
          { position: home, dimension, at: Date.now(), stock: {}, space: {} },
        ],
      }),
    );
    let room = makeRoom(client, store);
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
      await delay(deep ? 150 : 420);
      return calls > before;
    };
    // Seed only the approach. The room must observe the actual arrival
    // and choose every operation from the landing onwards.
    if (
      !(await run({
        survey: landing,
        restartFrom: home,
        stairSteps: deep ? 6 : 18,
        returning: false,
        phase: "survey",
        op: {
          kind: "move_to",
          position: { x: 18.5, y: landing.y, z: -17.5 },
          range: 0.45,
        },
      }))
    )
      return false;
    if (key(cell(await readServerPosition(r, bot))) !== key(landing))
      return false;
    const tread = { x: 19, y: 189, z: -18 };
    const nextFace = { x: 20, y: 190, z: -18 };
    // The normal planner can pick up loose stone before the next cut.
    const nextWork = async () => {
      for (let i = 0; i < 5; i++) {
        const step = room.provision(await body.observe(), () => false);
        if (step?.op?.kind !== "collect_item") return step;
        if (!(await run(step))) return;
      }
    };
    if (deep) {
      // Level steps are possible above the target, e.g. around a torch.
      // Measure the horizontal run from the actual final tread.
      let y = landing.y;
      let bottom: Point | undefined;
      const until = Date.now() + 100000;
      while (Date.now() < until) {
        const step = await nextWork();
        if (step?.op?.kind === "move_to") {
          checkpoint(
            "depth-walk-" +
              [step.op.position.x, step.op.position.y, step.op.position.z]
                .map(Math.floor)
                .join("-"),
          );
          if (step.op.position.y > y + 1) return false;
        }
        if (!step?.op || ("returning" in step && step.returning)) {
          checkpoint("depth-stop-" + String(y));
          return false;
        }
        if (!(await run(step))) return false;
        const p = cell(await readServerPosition(r, bot));
        if (p.y < 16 || p.y > y || p.y < y - 1) return false;
        if (p.y !== y) {
          checkpoint("depth-" + String(p.y));
          y = p.y;
          if (y === 16) bottom = p;
        } else if (
          bottom &&
          step.op.kind === "move_to" &&
          p.x === bottom.x + 2 &&
          p.z === bottom.z
        ) {
          const e = roomSchema.parse(store.readRoom()).experience;
          if (
            !e ||
            !ironLandings(
              { ...w.context(), position: home },
              home,
              e,
              Date.now(),
            ).some((q) => key(q) === key(p))
          )
            return false;
          await r.command(
            `execute store success score #reserve fixture run execute if block 19 24 -18 stone if block 19 26 -18 air if block 20 25 -18 air if block ${bottom.x} 15 ${p.z} stone if block ${p.x - 1} 15 ${p.z} stone if block ${p.x} 15 ${p.z} stone if block ${p.x} 17 ${p.z} air`,
          );
          checkpoint("depth-level");
          return (await readScore(r, "#reserve", "fixture")) === 1;
        }
      }
      return false;
    }
    let advanced = false;
    for (let i = 0; i < 14; i++) {
      const step = await nextWork();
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
      if ((await readScore(r, "#reserve", "fixture")) !== 1) return false;
      checkpoint("reserve-advanced");
      break;
    }
    if (!advanced) return false;
    for (let i = 0; i < 6; i++) {
      const step = await nextWork();
      if (!step?.op || !(await run(step))) return false;
      const pos = cell(await readServerPosition(r, bot));
      if (key(pos) !== key({ x: 20, y: 189, z: -18 })) continue;
      const saved = roomSchema.parse(store.readRoom());
      if (
        !saved.experience?.galleries?.length ||
        !saved.experience.passage?.walkedTo ||
        saved.relay
      )
        return false;
      checkpoint("reserve-horizontal");
      for (const restart of [false, true]) {
        if (restart) room = makeRoom(client, store);
        const next = await nextWork();
        checkpoint(
          "reserve-" +
            (restart ? "reloaded-" : "live-") +
            (next?.op?.kind ?? "none"),
        );
        const y = restart ? 189 : 190;
        if (
          next?.op?.kind !== "dig" ||
          key(next.op.position) !== key({ x: 21, y, z: -18 }) ||
          !(await run(next))
        )
          return false;
      }
      await r.command(
        "execute store success score #reserve fixture run execute if block 20 188 -18 cobblestone if block 21 190 -18 air if block 21 189 -18 air",
      );
      return (
        (await readScore(r, "#reserve", "fixture")) === 1 &&
        roomSchema.parse(store.readRoom()).repairs.length === 1
      );
    }
    return false;
  } finally {
    store.close();
  }
}

const stair = (x: number) => ({ x, y: x + 10, z: -25 });
export async function prepareReturnStair(r: LocalRcon) {
  for (const cmd of [
    "fill 7 24 -27 29 43 -23 stone",
    "fill 9 27 -25 12 31 -25 air",
    "fill 13 26 -25 16 30 -25 air",
    "setblock 17 26 -25 cobblestone",
    "fill 17 27 -25 17 31 -25 air",
    "fill 18 29 -25 18 32 -25 air",
    ...Array.from({ length: 9 }, (_, i) => {
      const { x, y } = stair(19 + i);
      return `fill ${x} ${y} -25 ${x} ${y + 4} -25 air`;
    }),
    "setblock 12 28 -26 sea_lantern",
    "setblock 17 28 -26 sea_lantern",
    "setblock 20 31 -26 sea_lantern",
    "setblock 24 35 -26 sea_lantern",
    "setblock 27 38 -26 sea_lantern",
  ])
    await r.command(cmd);
}

// A level mine ends above a dip. The way back starts on the opposite
// lip, where one excess stone leaves a two-block rise into the lit stair.
export async function returnProgressTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const home = { x: 23, y: 80, z: -25 };
  const bed = { x: 24, y: 80, z: -27 };
  const anchor = { x: 26, y: 79, z: -23 };
  const plots = Array.from({ length: 4 }, (_, i) => ({
    ...anchor,
    x: anchor.x - i,
  }));
  const lip = { x: 17, y: 27, z: -25 };
  const notch = { x: 18, y: 28, z: -25 };

  const intact = async (block: "stone" | "air") => {
    await r.command(
      `execute store success score #notch fixture run execute if block 17 26 -25 cobblestone if block 18 27 -25 stone if block 18 28 -25 ${block} if block 19 28 -25 stone if block 25 34 -25 stone`,
    );
    return (await readScore(r, "#notch", "fixture")) === 1;
  };
  const count = (item: string) =>
    readInventoryCount(r, bot, item, "#carry", "fixture");
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "setblock -2 70 3 air",
      "fill 20 80 -28 28 84 -22 air",
      "fill 20 79 -28 28 79 -22 stone",
      "setblock 23 80 -25 chest",
      "setblock 22 80 -25 crafting_table",
      "setblock 24 80 -26 red_bed[facing=north,part=foot] strict",
      "setblock 24 80 -27 red_bed[facing=north,part=head] strict",
      "setblock 26 79 -24 water",
      "fill 23 79 -23 26 79 -23 farmland[moisture=7]",
      "fill 23 80 -23 26 80 -23 wheat[age=2]",
      "tp " + bot + " 12.5 27 -24.5 -90 0",
      "clear " + bot,
      ...[
        "weapon.mainhand with netherite_pickaxe[damage=8]",
        "weapon.offhand with shield",
        "armor.head with iron_helmet",
        "armor.chest with iron_chestplate",
        "armor.legs with iron_leggings",
        "armor.feet with iron_boots",
      ].map((slot) => `item replace entity ${bot} ${slot}`),
      // The field competes for a short food reserve. Upgrading the hoe
      // gives the carried iron a use even with that shortage outstanding.
      ...[
        "bread 2",
        "torch 103",
        "raw_iron 23",
        "iron_sword",
        "iron_axe",
        "iron_shovel",
        "stone_hoe",
      ].map((item) => `give ${bot} ${item}`),
    ])
      await r.command(cmd);
    await delay(1000);
    const c = w.context();
    const { dimension } = c;
    const now = Date.now();
    const experience = initial(dimension, now - 60000);
    experience.passage = {
      origin: { x: 9, y: 27, z: -25 },
      dx: 1,
      dz: 0,
      walked: true,
      walkedTo: 3,
      at: now - 30000,
    };
    const state = roomSchema.parse({
      landmarks: { home, bed },
      experience,
      garden: { dimension, anchor, plots },
      storageMemory: [
        { dimension, position: home, at: now, stock: {}, space: {} },
      ],
      repairs: [
        {
          dimension,
          position: { x: 21, y: 80, z: -27 },
          item: "cobblestone",
          evidence: "blast",
          at: now - 30000,
        },
      ],
    });
    for (const target of [home, bed, { ...anchor, y: anchor.y + 1 }]) {
      const position = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
      for (let n = 0; n < 2; n++)
        recordWork(
          state,
          w,
          c,
          { kind: "move_to", position, range: 2 },
          false,
          now,
        );
    }
    store.writeRoom(state);
    const room = makeRoom(client, store);
    const loaded = async () =>
      (await count("raw_iron")) === 23 &&
      (await count("torch")) === 103 &&
      (await count("netherite_pickaxe")) === 1;
    const start = cell(await readServerPosition(r, bot));
    const path = [
      start,
      ...Array.from({ length: 4 }, (_, i) => ({ x: 13 + i, y: 26, z: -25 })),
      lip,
      ...Array.from({ length: 9 }, (_, i) => stair(19 + i)),
    ];
    const light = () => Math.min(...path.map((p) => w.blockLight(p) ?? 0));
    for (let i = 0; i < 10 && light() < 2; i++) await delay(200);
    checkpoint(`return-light-${light()}`);
    if (
      key(start) !== "12,27,-25" ||
      c.food !== 20 ||
      c.health !== 20 ||
      !(await loaded()) ||
      !(await intact("stone")) ||
      state.workMisses?.length !== 3 ||
      light() < 2 ||
      path.some((p) => !w.safeApproach(p, "ascent"))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let digs = 0;
    for (let i = 0; i < 10; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("return-plan-" + (op?.kind ?? "idle"));
      if (!step || !op) return false;
      const dispatched = { ok: false };
      await room.supply(
        step,
        async (action, _phase, expected, confirmTarget) => {
          if (action.kind === "dig") {
            if (
              digs ||
              key(action.position) !== key(notch) ||
              expected !== "stone" ||
              (await body.observe()).self.equipment.hand?.name !==
                "netherite_pickaxe"
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            // The runtime faces the selected block before validating the cut.
            const { x, y, z } = action.position;
            const look = await body.execute({
              kind: "look",
              target: { x: x + 0.5, y: y + 0.5, z: z + 0.5 },
            });
            if (look.status !== "successful")
              throw new SmokeError("MOVE_NOT_CONFIRMED");
          } else if (
            action.kind !== "move_to" &&
            action.kind !== "equip" &&
            action.kind !== "collect_item"
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          const result = await body.execute(
            action,
            undefined,
            false,
            action.kind === "dig" && expected
              ? {
                  confirmDig: () =>
                    room.mode === "auto" &&
                    room.permits(action, dimension) &&
                    (!confirmTarget || confirmTarget()) &&
                    room.matches(action.position, expected, dimension),
                }
              : undefined,
          );
          checkpoint("return-" + action.kind + "-" + result.status);
          if (result.status !== "successful")
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          if (action.kind === "dig") {
            if (!(await intact("air")))
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            digs++;
          }
          dispatched.ok = true;
          return body.observe();
        },
        () => true,
      );
      if (!dispatched.ok) return false;
      await delay(400);
      const p = cell(await readServerPosition(r, bot));
      checkpoint(`return-x${p.x}-y${p.y}`);
      if (w.context().health !== 20) return false;
      if (p.y >= 35)
        return (
          digs === 1 &&
          key(p) === key(stair(p.x)) &&
          p.x <= 27 &&
          (await intact("air")) &&
          (await loaded())
        );
    }
    return false;
  } finally {
    store.close();
  }
}

// Long U-shaped walk to a 52-step descent. The fifth approach ends on
// the lowest marker. The next light is down a level corridor, not a slope.
export async function continuedStairTrial(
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

export async function longStairTrial(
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
export async function restedDescent(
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
  const walk = async (step: Walk | undefined) => {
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

// The first thirty steps of a marked descent can climb toward the
// workshop. Only the next leg reaches the lower light and the rock face.
export async function litReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: 14, y: 208, z: -18 };
  const work = { x: -20, y: 154, z: -18 };
  const chest = { ...work, z: -19 };
  const dimension = "overworld";
  const w = client.survey;
  const distance = (a: Point, b: Point) =>
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      "clear " + bot,
      "fill 13 207 -19 15 207 -17 stone",
      "setblock 14 208 -18 chest",
      "setblock 15 208 -18 crafting_table",
      "fill -21 153 -19 -20 153 -17 stone",
      "setblock -20 154 -19 chest",
      "setblock -20 154 -17 crafting_table",
      "fill 35 197 -19 36 199 -17 stone",
      "fill 34 198 -19 34 200 -17 stone",
      "fill -5 199 -19 33 201 -17 stone",
      "fill -31 177 -20 -26 186 -16 stone",
      "tp " + bot + " 35.5 200 -17.5 90 0",
      "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
      ...[
        "iron_sword",
        "iron_shovel",
        "iron_axe",
        "iron_hoe",
        "stone_pickaxe 2",
        "stick 8",
        "bread 12",
        "torch 48",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    for (let x = 33; x >= -25; x--) {
      const y = 202 + Math.min(0, x + 5);
      if (x < -5)
        await r.command(`fill ${x} ${y - 3} -19 ${x} ${y - 1} -17 stone`);
      if ((35 - x) % 5 === 0) await r.command(`setblock ${x} ${y} -18 torch`);
    }
    await delay(900);
    const start = await readServerPosition(r, bot);
    const now = Date.now();
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        experience: {
          ...initial(dimension, now),
          alarm: "無収穫の調査が継続",
          depart: now,
          descended: true,
        },
        prospect: Array.from({ length: 12 }, (_, i) => ({
          x: 21 + i,
          y: 208,
          z: -8,
        })),
        storageMemory: [home, chest].map((position) => ({
          dimension,
          position,
          at: now,
          stock: {},
          space: {},
        })),
        relay: {
          dimension,
          work,
          entry: { ...work, x: -21 },
          chest,
          crafting_table: { ...work, z: -17 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          stay: { depart: now - 60000, probes: 0 },
          cache: { at: now, stock: {} },
        },
      }),
    );
    const room = makeRoom(client, store);
    if (
      key(cell(start)) !== "35,200,-18" ||
      distance(start, home) > 24 ||
      w.block(chest) !== "chest" ||
      w.block({ ...work, z: -17 }) !== "crafting_table" ||
      w.block({ x: -25, y: 182, z: -18 }) !== "torch" ||
      w.block({ x: 5, y: 202, z: -18 }) !== "torch"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const run: Execute = async (op, _phase, _expected, confirmDig) => {
      const result = await body.execute(op, undefined, false, {
        terrain: () => room.navigation(dimension),
        ...(confirmDig ? { confirmDig } : {}),
      });
      checkpoint("lit-return-" + op.kind + "-" + result.status);
      if (result.status !== "successful")
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      return body.observe();
    };
    let crossing = false;
    let below = false;
    for (let i = 0; i < 7; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("lit-return-choice-" + (op?.kind ?? "idle"));
      if (
        !crossing &&
        room.decisions[0]?.checks.some(
          (q) => q.blocked && q.detail === "前線で継続・本拠点固有の作業なし",
        )
      )
        checkpoint("lit-return-home-filter");
      if (!step || !op || step.returning) return false;
      if (op.kind === "move_to") {
        const p = op.position;
        // The first walk allows 1.5 blocks of arrival tolerance. The
        // second thirty-step survey can therefore end one tread short.
        if (
          below
            ? key(cell(p)) !== "-25,182,-18"
            : !step.survey || !step.stairSteps
        )
          return false;
        if (
          !crossing &&
          (p.y !== 202 ||
            distance(p, home) >= distance(start, home) ||
            distance(p, work) >= distance(start, work))
        )
          return false;
        await room.supply(step, run, () => true);
        await delay(550);
        const at = await readServerPosition(r, bot);
        checkpoint(`lit-return-at-${Math.floor(at.x)}-${Math.floor(at.y)}`);
        if (!crossing) {
          if (cell(at).y !== 202 || Math.abs(at.x - 5.5) > 2) return false;
          crossing = true;
        } else {
          if (cell(at).y > 184 || Math.abs(at.x + 24.5) > 2) return false;
          below = true;
        }
        continue;
      }
      if (!below) return false;
      if (op.kind === "equip") {
        await room.supply(step, run, () => true);
        await delay(450);
        continue;
      }
      if (op.kind !== "dig") return false;
      const p = op.position;
      if (p.x !== -26 || p.y > 185 || w.block(p) !== "stone") return false;
      await room.supply(step, run, () => true);
      await r.command(
        `execute store success score #lit fixture run execute if block ${p.x} ${p.y} ${p.z} air if block 5 202 -18 torch if block -25 182 -18 torch if block 14 208 -18 chest if block -20 154 -19 chest if block -20 154 -17 crafting_table`,
      );
      return (await readScore(r, "#lit", "fixture")) === 1;
    }
    return false;
  } finally {
    store.close();
  }
}

export async function rejoinStairTrial(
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
export async function routeLightingTrial(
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
  const distance = async (x: number) => {
    const p = await readServerPosition(r, bot);
    return Math.hypot(p.x - x - 0.5, p.y - 74, p.z + 16.5);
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
      !((await distance(-17)) <= 0.5) ||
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
    const dark = new Set<string>();
    for (let x = -20; x <= 20; x++)
      for (let z = -20; z <= -14; z++) {
        const p = { x, y: 74, z };
        if (w.block(p) === "air" && w.blockLight(p) === 0) dark.add(key(p));
      }
    const placed = observeRouteTorches(room, dimension);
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
      if (result.status !== "successful") return false;
      const first = await distance(x);
      await delay(500);
      const settled = await distance(x);
      checkpoint(
        [
          "route-distance",
          Math.round(first * 1000),
          Math.round(settled * 1000),
        ].join("-"),
      );
      const failure = routeStopFailure(first, settled);
      if (failure) {
        checkpoint(failure);
        return false;
      }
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
      // Every coordinate in torches was checked by the server above.
      if (x === 17) {
        const level = await confirmDarkTorch(
          dark,
          placed.splice(0),
          async (p) => torches.some((q) => key(q) === key(p)),
          (p) => savedLight(serverDirectory, p),
        );
        checkpoint("route-source-" + String(level));
        if (level !== 14) return false;
      } else if (placed.length) return false;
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
