import { recordWork } from "../../src/control/provision-policy.js";
import { move } from "../../src/control/planning.js";
import { randomUUID } from "node:crypto";
import {
  initial,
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
import { DecisionChecks } from "../../src/control/decision.js";
import { Prospect, nearbyWorkface } from "../../src/control/prospect.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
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
import { checkpoint, makeRoom } from "./ordeal-shared.js";
import { restedDescent } from "./ordeal-stairs.js";

// A gallery with a covered deposit and fixed lights. Route choices must
// depend on the staircase and the measured light, never on the deposit.
export async function bankTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: boolean | "inspection" | "granite",
) {
  const granite = mode === "granite";
  const fromCamp = mode === true;
  const inspect = mode === "inspection";
  const box = { x: -11, y: 70, z: -18 };
  const home = { x: 65, y: 70, z: -18 };
  const work = { x: 0, y: 52, z: -18 };
  const tip = { x: 11, y: 16, z: -18 };
  const axis = { origin: { ...tip, x: 7 }, dx: 1, dz: 0 };
  const landing = { x: granite ? 13 : 12, y: granite ? 16 : 17, z: -18 };
  const face = { ...landing, x: inspect ? 13 : landing.x };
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
      // A usable furnace would already defer the inspection. Leave a
      // dry, visible stance one step beyond the bank, away from the old axis.
      ...(inspect
        ? [
            "setblock -11 70 -18 chest",
            "fill 13 17 -18 13 19 -18 air",
            "fill 14 16 -18 14 19 -18 stone",
            "setblock 13 17 -18 torch",
          ]
        : ["setblock 1 52 -19 furnace"]),
      "clear " + bot,
      ...(inspect
        ? [
            `item replace entity ${bot} armor.head with iron_helmet`,
            `item replace entity ${bot} armor.chest with iron_chestplate`,
            `item replace entity ${bot} armor.legs with iron_leggings`,
            `item replace entity ${bot} armor.feet with iron_boots`,
            `item replace entity ${bot} weapon.mainhand with iron_pickaxe`,
            `give ${bot} iron_shovel`,
          ]
        : [`item replace entity ${bot} weapon.mainhand with stone_pickaxe`]),
      ...[
        "iron_sword",
        "bread 8",
        inspect ? "torch 186" : "torch 16",
        inspect ? "raw_iron 19" : "raw_iron 4",
        "coal",
      ].map((item) => "give " + bot + " " + item),
      ...(granite
        ? [
            "fill 4 15 -19 14 19 -17 stone",
            "fill 5 16 -18 13 17 -18 air",
            "fill 11 15 -18 12 15 -18 granite",
            "setblock 5 16 -18 water",
            ...Array.from(
              { length: 7 },
              (_, i) => `setblock ${i + 6} 16 -18 water[level=${i + 1}]`,
            ),
            "setblock 14 18 -18 stone",
          ]
        : []),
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
      if (!inspect) experience.alarm = "無収穫の調査が継続";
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
        ...(inspect
          ? { zones: [{ id: 1, kind: "supply", dimension, a: box, b: box }] }
          : {}),
        experience,
        prospect: [tip],
        relay: {
          dimension,
          work,
          entry: { ...work, x: -1 },
          chest: { ...work, z: -19 },
          crafting_table: { ...work, z: -17 },
          ...(inspect ? {} : { furnace: { ...work, x: 1, z: -19 } }),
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
    if (
      inspect &&
      (c.health !== 20 ||
        c.food !== 20 ||
        c.stock.raw_iron !== 19 ||
        c.stock.torch !== 186 ||
        client.survey.block(box) !== "chest" ||
        client.survey.block({ ...face, x: 14, y: 18 }) !== "stone")
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const stages = inspect
      ? ["exit", "align", "resume", "foot"]
      : ["exit", "resume"];
    const pickups = new Set<number>();
    while (stages.length) {
      const stage = stages[0];
      if (!stage) throw new SmokeError("WORLD_FIXTURE_FAILED");
      const wet = stage === "exit";
      const v = await body.observe();
      const next = room.provision(v, () => false);
      const op = next?.op;
      checkpoint("bank-" + stage + "-" + (op?.kind ?? "none"));
      if (granite) {
        if (
          wet &&
          (!v.self.inWater ||
            client.survey.block(tip) !== "water" ||
            client.survey.block(landing) !== "air" ||
            client.survey.block({ ...tip, x: 12 }) !== "water")
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        if (op && "position" in op)
          checkpoint(
            "bank-target-" + key(cell(op.position)).replaceAll(",", "_"),
          );
      }
      if (inspect && stage === "align") {
        // Verify the competing inspection is actually available in this room.
        // eslint-disable-next-line @typescript-eslint/dot-notation
        const scan = room["stores"].inspect(client.survey.context());
        if (
          scan?.op?.kind !== "move_to" ||
          key(scan.storage.position) !== key(box)
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("bank-unchecked-box");
      }
      if (inspect && next?.storage && key(next.storage.position) === key(box)) {
        checkpoint("bank-diverted-to-inspection");
        throw new SmokeError("JOURNEY_INCOMPLETE");
      }
      const stance = wet ? landing : face;
      const cut = {
        ...face,
        x: face.x + 1,
        y: stage === "foot" || granite ? 17 : 18,
      };
      // A loose drop from the upper cut can take priority over the lower cut.
      // Dispatch it once, then let the room choose again from a fresh view.
      const pickup =
        stage === "foot" &&
        !pickups.size &&
        op?.kind === "collect_item" &&
        v.perception.nearbyDroppedItems?.entities.some(
          (e) =>
            e.id === op.entityId &&
            e.droppedItem?.name === "cobblestone" &&
            e.distance <= 3,
        );
      if (
        !next ||
        v.self.inWater !== wet ||
        (wet || stage === "align"
          ? op?.kind !== "move_to" || key(cell(op.position)) !== key(stance)
          : !pickup && (op?.kind !== "dig" || key(op.position) !== key(cut))) ||
        (wet && !granite && (!next.swim || !next.guardSwim))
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
          if ((inspect || granite) && action.kind === "dig") {
            const p = action.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const result = await body.execute(action, undefined, true, {
            ...(guard ? { confirmDig: guard } : {}),
            ...(next.swim && next.guardSwim
              ? { surfaceSwim: next.guardSwim }
              : {}),
          });
          checkpoint("bank-" + action.kind + "-" + result.status);
          if (pickup && action.kind === "collect_item") {
            // Collision can pick up the drop between selection and execution.
            const count = await readInventoryCount(
              r,
              bot,
              "cobblestone",
              "#bankStone",
              "fixture",
            );
            checkpoint("bank-collected-" + String(count));
            // The lower block can obstruct a drop. A failed pickup is not
            // a successful collection. Preserve that outcome and require
            // the planner to make the next cut without retrying the drop.
            if (
              (result.status === "successful" && count !== 1) ||
              (result.status !== "successful" && result.status !== "failed")
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            pickups.add(action.entityId);
          } else if (result.status !== "successful")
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
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      if (pickup && !pickups.has(op.entityId))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (!pickup) stages.shift();
      await delay(400);
      if (pickup) {
        // A failed collection delays the next decision in the live room.
        for (let i = 0; !room.provisionDue && i < 10; i++) await delay(100);
        if (!room.provisionDue) throw new SmokeError("WORLD_FIXTURE_FAILED");
      }
      if (key(cell(await readServerPosition(r, bot))) !== key(stance))
        throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    if (granite) {
      await r.command(
        `execute store success score #bank fixture run execute if block 11 15 -18 granite if block 12 15 -18 granite if block 13 16 -18 air if block 14 17 -18 air if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1]`,
      );
      if (
        (await readScore(r, "#bank", "fixture")) !== 1 ||
        (await body.observe()).self.inWater ||
        client.survey.context().health !== 20 ||
        client.survey.context().stock.raw_iron !== 4
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("granite-bank-cut");
      return;
    }
    if (inspect) {
      await r.command(
        `execute store success score #bank fixture run execute if block 11 16 -18 water if block 13 16 -18 stone if block 14 18 -18 air if block 14 17 -18 air if block 14 16 -18 stone if block -11 70 -18 chest if items entity ${bot} weapon.mainhand iron_pickaxe[damage=2]`,
      );
      const state = roomSchema.parse(store.readRoom());
      if (
        (await readScore(r, "#bank", "fixture")) !== 1 ||
        state.experience?.probes !== 2 ||
        state.storageMemory?.some((m) => key(m.position) === key(box)) ||
        client.survey.context().stock.raw_iron !== 19
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("bank-two-cuts-box-deferred");
      return;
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
    if (inspect) await r.command("setblock -11 70 -18 air");
    if (granite) await r.command("fill 4 15 -19 8 19 -17 stone");
    await r.command("fill 9 15 -20 14 20 -16 stone");
    await r.command("item replace block 0 52 -19 container.0 with air");
    await r.command("item replace block 0 52 -19 container.1 with air");
    await r.command("fill -1 51 -19 1 54 -17 stone");
  }
}

// One return leg, changing only the workshop floor and equipment.
// The isolated staircase is the only path from the gallery to the surface.
export async function relayExitTrial(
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

export async function outcropTurnTrial(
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

export async function treadTurnTrial(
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

// The last fresh cut is a dry step down into a dead end. The upper
// landing has a side gallery with a face hidden from the lower step.
export async function galleryRetraceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  deadEnd = false,
) {
  const trial = deadEnd ? "gallery-dead-end" : "gallery-retrace";
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const a = { x: 0, y: deadEnd ? 16 : 17, z: -18 };
  const b = { x: 0, y: 16, z: -17 };
  const home = { x: 0, y: 80, z: -24 };
  const work = { ...home, y: 26 };
  const face = { x: -3, y: a.y + 1, z: -18 };
  const at = async () => cell(await readServerPosition(r, bot));
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "setblock -2 70 3 air",
      "fill -5 14 -22 9 22 -8 cobblestone",
      ...(deadEnd
        ? [
            // The repaired cobblestone tread at B is level with landing A.
            // The side face is visible from A but gravel hides it from B.
            "fill -2 15 -18 0 15 -18 stone",
            "fill -2 16 -18 0 18 -18 air",
            "fill 0 16 -17 0 18 -17 air",
            "fill 0 17 -19 0 19 -19 air",
            "fill 0 18 -20 0 20 -20 air",
            "setblock -1 16 -18 torch",
            "fill -4 16 -18 -3 18 -18 stone",
          ]
        : [
            "fill 0 17 -18 0 19 -18 air",
            "fill 0 16 -17 0 19 -17 air",
            "setblock 0 16 -18 stone",
            "setblock 0 15 -17 stone",
            "fill 0 18 -19 0 20 -19 air",
            "fill 0 19 -20 0 21 -20 air",
            "fill -2 17 -18 -1 19 -18 air",
            "fill -2 16 -18 -1 16 -18 stone",
            // An existing torch also confirms the lit route if the network
            // light section has not arrived after the terrain update.
            "setblock -1 17 -18 torch",
            "fill -4 17 -18 -3 19 -18 stone",
          ]),
      "fill -1 16 -17 -1 17 -17 gravel",
      // Two terminal flows at level seven keep the lower landing dry.
      "fill 0 16 -16 0 16 -9 air",
      "fill 1 16 -17 8 16 -17 air",
      "setblock 0 17 -16 air",
      "setblock 0 18 -16 stone",
      "setblock 1 17 -17 air",
      "setblock 0 16 -9 water",
      "setblock 8 16 -17 water",
      "fill -1 25 -25 1 25 -23 stone",
      "fill -1 26 -25 1 28 -23 air",
      "setblock 0 26 -25 chest",
      "setblock 0 26 -23 crafting_table",
      "setblock -1 26 -24 torch",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...["stone_pickaxe", "torch 8", "cooked_beef 12", "cobblestone 6"].map(
        (item) => "give " + bot + " " + item,
      ),
      "tp " + bot + (deadEnd ? " 0.5 16 -17.5 0 0" : " 0.5 16 -16.5 0 0"),
    ])
      await r.command(cmd);
    for (let i = 0; i < 40; i++) {
      await delay(100);
      if (
        w.block({ ...b, z: -16 }) === "water" &&
        w.block({ ...b, x: 1 }) === "water"
      )
        break;
    }
    await delay(400);
    const side = { ...a, x: -1 };
    const lights = () =>
      checkpoint(
        trial +
          "-light-" +
          [a, b, side, { ...a, x: -2 }]
            .map((p) => w.blockLight(p) ?? "unknown")
            .join("-"),
      );
    lights();
    const c = w.context();
    const { dimension } = c;
    if (
      key(await at()) !== key(deadEnd ? a : b) ||
      c.stock.stone_pickaxe !== 2 ||
      c.stock.torch !== 8 ||
      c.stock.cooked_beef !== 12 ||
      c.stock.cobblestone !== 6 ||
      w.block(b) !== "air" ||
      w.block(side) !== "torch" ||
      !torchLightsFloor(w, b, 5) ||
      !torchLightsFloor(w, { ...a, x: -2 }, 5) ||
      w.block({ ...b, z: -16 }) !== "water" ||
      w.block({ ...b, x: 1 }) !== "water" ||
      w.block({ ...b, x: -1 }) !== "gravel" ||
      w.block(face) !== "stone" ||
      w.visibleFloor({ ...face, y: face.y + 1 }) !== deadEnd
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const now = Date.now();
    const experience = initial(dimension, now - 60000);
    experience.depart = now - 60000;
    experience.descended = true;
    const reading = observe(c, await body.observe());
    const cuts = deadEnd ? [17, 16, 18] : [18, 17, 19, 16];
    for (const y of cuts) {
      const t = now - (5 - experience.probes) * 1000;
      record(
        experience,
        randomUUID(),
        address("probe", { ...b, y }),
        "dig",
        reading,
        reading,
        true,
        t - 500,
        t,
      );
    }
    experience.alarm = "無収穫の調査が継続";
    if (deadEnd) {
      // The cut is known but neither the advance nor the return is seeded.
      experience.passage = { origin: a, dx: 0, dz: 1, at: now - 500 };
    } else {
      experience.passage = {
        origin: b,
        dx: 0,
        dz: 1,
        walked: true,
        turns: [a],
        at: now - 500,
      };
      const back = retrace(w, c, experience, () => false);
      if (!back || key(back) !== key(a) || experience.probes !== 4)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        experience,
        prospect: [a],
        relay: {
          dimension,
          work,
          entry: { ...work, x: -1 },
          chest: { ...work, z: -25 },
          crafting_table: { ...work, z: -23 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          cache: { at: now, stock: {} },
          stay: { depart: experience.depart, probes: 0 },
        },
      }),
    );
    const room = makeRoom(client, store);
    let returns = 0;
    let advanced = false;
    checkpoint(trial + (deadEnd ? "-landing" : "-lower"));
    for (let i = 0; i < 9; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint(trial + "-" + (op?.kind ?? "idle"));
      if (!step || !op) return false;
      if (deadEnd && op.kind === "move_to") {
        const target = key(cell(op.position));
        if (returns && target === key(b)) {
          checkpoint("gallery-dead-end-reentry");
          return false;
        }
        if (
          !returns &&
          (target !== key(advanced ? a : b) ||
            (advanced ? !("retrace" in step && step.retrace) : !step.branch))
        )
          return false;
      }
      if (op.kind === "place") {
        const { x, y, z } = op.position;
        const item = ["torch", "cobblestone"].includes(op.item)
          ? op.item
          : "other";
        checkpoint(`${trial}-place-${item}-${x}-${y}-${z}`);
        lights();
        return false;
      }
      if (op.kind === "dig") {
        if (
          !returns ||
          key(op.position) !== key(face) ||
          w.block(face) !== "stone"
        )
          return false;
      } else if (op.kind !== "move_to" && op.kind !== "equip") return false;
      const progress = { done: false };
      await room.supply(
        step,
        async (action, _phase, _expected, guard) => {
          if (action.kind === "dig") {
            const p = action.position;
            const looked = await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
            if (looked.status !== "successful") return null;
          }
          const operationId = randomUUID();
          store.save({
            activeOperation: {
              operationId,
              operation: action,
              expectedOutcome: step.phase,
            },
          });
          const result = await body.execute(action, undefined, false, {
            ...(guard ? { confirmDig: guard } : {}),
          });
          store.recordOutcome(
            {
              operationId,
              operation: result.operation,
              status: result.status,
              summary: step.phase,
            },
            result,
          );
          progress.done = result.status === "successful";
          return progress.done ? body.observe() : null;
        },
        () => true,
      );
      if (!progress.done) return false;
      await delay(350);
      const here = await at();
      if (op.kind === "move_to") {
        if (deadEnd && !returns) {
          if (!advanced) {
            const passage = roomSchema.parse(store.readRoom()).experience
              ?.passage;
            if (
              key(here) !== key(b) ||
              passage?.walkedTo !== 1 ||
              key(passage.origin) !== key(a)
            )
              return false;
            advanced = true;
            checkpoint("gallery-dead-end-advanced");
          } else {
            if (key(here) !== key(a)) return false;
            returns++;
            checkpoint("gallery-dead-end-retraced");
          }
        } else if (deadEnd && key(here) === key(b)) {
          return false;
        } else if (key(here) === key(a)) {
          returns++;
          checkpoint(trial + "-upper");
        } else if (key(here) === key(b)) {
          checkpoint(trial + "-lower");
          if (returns >= 2) {
            checkpoint(trial + "-loop");
            return false;
          }
        } else checkpoint(trial + "-other");
      }
      if (op.kind === "dig") {
        await r.command(
          `execute store success score #retrace fixture run execute if block -3 ${face.y} -18 air if block 0 ${a.y - 1} -18 stone if block 0 15 -17 ${deadEnd ? "cobblestone" : "stone"} if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1]`,
        );
        if (
          (await readScore(r, "#retrace", "fixture")) !== 1 ||
          roomSchema.parse(store.readRoom()).experience?.probes !==
            cuts.length + 1
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint(trial + "-cut");
        return true;
      }
    }
    return false;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -5 14 -22 9 22 -8 stone");
    await r.command("fill -1 25 -25 1 28 -23 stone");
  }
}

// A change in any neighbour of the destination invalidates a retry.
// Both trials must seed failures against a fully loaded workshop.
async function waitForRelay(
  w: MineflayerClient["survey"],
  work: Point,
  start: Point,
  face: Point,
  scene: "waypoint" | "ledge",
) {
  const ready = () => {
    const c = w.context();
    return (
      w.block(work) === "air" &&
      w.block({ ...work, z: -19 }) === "chest" &&
      w.block({ ...work, z: -17 }) === "crafting_table" &&
      w.block({ ...work, x: -1 }) === "torch" &&
      w.block({ ...work, y: 25 }) === "stone" &&
      w.block({ ...work, y: 27 }) === "air" &&
      w.block({ ...work, x: 1 }) === "air" &&
      w.block(face) === "stone" &&
      (scene === "ledge"
        ? c.stock.cobblestone === 12 && c.stock.raw_iron === 19
        : c.stock.torch === 8) &&
      key(cell(c.position)) === key(start)
    );
  };
  for (let i = 0; i < 50 && !ready(); i++) await delay(100);
  if (!ready()) throw new SmokeError("WORLD_FIXTURE_FAILED");
}

export async function galleryRepeatTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const work = { x: 0, y: 26, z: -18 },
    dry = { ...work, x: 11 },
    other = { ...work, x: -9 };
  const home = { ...work, y: 80 };
  for (const cmd of [
    "difficulty peaceful",
    "fill -12 24 -20 13 30 -16 cobblestone",
    "fill -9 25 -18 11 25 -18 stone",
    "fill -9 26 -18 11 28 -18 air",
    "fill -11 26 -18 -10 28 -18 stone",
    ...[-9, 0, 11].map((x) => "setblock " + String(x) + " 26 -18 torch"),
    "clear " + bot,
    "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
    "give " + bot + " cooked_beef 8",
    "give " + bot + " torch 12",
    "tp " + bot + " 11.5 26 -17.5 90 0",
  ])
    await r.command(cmd);
  await delay(800);
  const c = w.context();
  if (key(cell(await readServerPosition(r, bot))) !== key(dry))
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const e = initial(c.dimension, Date.now() - 60000);
  e.depart = Date.now() - 60000;
  e.alarm = "無収穫の調査が継続";
  const recent: Point[] = [];
  const trip = new Prospect();
  const next = () =>
    trip.plan(w, w.context(), home, () => false, recent, undefined, true, e);
  // Seed one dry visit. Walk the return, then let the survey choose again.
  trip.recordResult(
    {
      phase: "調査",
      survey: dry,
      gallery: true,
      returning: false,
      restartFrom: home,
    },
    true,
    recent,
    c.dimension,
  );
  record(
    e,
    randomUUID(),
    address("gallery", dry),
    "move_to",
    observe(c),
    observe(c),
    true,
    Date.now() - 5000,
    Date.now() - 4000,
  );
  const back = {
    ...move(work, "前線へ", 0.45),
    survey: work,
    gallery: true as const,
    returning: false,
    relayEntry: { ...work, x: 1 },
  };
  const started = Date.now();
  if (
    !back.op ||
    (await body.execute(back.op)).status !== "successful" ||
    key(cell(await readServerPosition(r, bot))) !== key(work)
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  trip.recordResult(back, true, recent, c.dimension);
  record(
    e,
    randomUUID(),
    address("gallery", work),
    "move_to",
    observe(c),
    observe(w.context()),
    true,
    started,
    Date.now(),
  );
  const out = next();
  checkpoint("gallery-repeat-target-" + String(out?.survey.x));
  if (
    !out?.gallery ||
    out.op?.kind !== "move_to" ||
    key(out.survey) !== key(other)
  )
    return false;
  if ((await body.execute(out.op)).status !== "successful") return false;
  const at = cell(await readServerPosition(r, bot));
  checkpoint("gallery-repeat-arrival-" + String(at.x));
  if (key(at) !== key(other)) return false;
  trip.recordResult(out, true, recent, c.dimension);
  const face = trip.branchStep(w, w.context(), () => false, e);
  checkpoint("gallery-repeat-" + (face?.kind ?? "none"));
  if (face?.kind !== "dig" || face.rock !== "stone" || face.p.x !== -10)
    return false;
  const p = face.p;
  await body.execute({
    kind: "look",
    target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
  });
  if (
    (await body.execute({ kind: "dig", position: p })).status !== "successful"
  )
    return false;
  await r.command(
    "execute store success score #other fixture if block -10 " +
      String(p.y) +
      " -18 air",
  );
  if ((await readScore(r, "#other", "fixture")) !== 1) return false;
  checkpoint("gallery-repeat-rock-removed");
  return true;
}

// Two remembered runs on the same level. The eleven-step dry route
// turns south before the only natural face comes into view.
export async function galleryTransferTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: boolean | "empty" | "interrupted" | "via" = false,
) {
  const via = mode === "via";
  const reentry = !!mode && !via;
  const interrupted = mode === "interrupted";
  const empty = mode === "empty" || interrupted;
  const trial = via
    ? "relay-waypoint"
    : interrupted
      ? "gallery-interrupted"
      : empty
        ? "gallery-empty-relay"
        : reentry
          ? "gallery-reentry"
          : "gallery-transfer";
  const visited = { x: 1, y: 16, z: -18 };
  const neighbor = { ...visited, x: 2 };
  const middle = { ...visited, z: -14 };
  const fork = { ...middle, z: -12 };
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const home = { x: 0, y: 80, z: -18 };
  const work = { ...home, y: 26 };
  const chest = { ...work, z: -19 };
  const start = { x: 11, y: 16, z: -18 };
  const end = via ? { ...start, x: 0 } : { x: 6, y: 16, z: -12 };
  const face = via ? { ...end, z: -17, y: 17 } : { ...end, x: 7, y: 17 };
  const visible = () => w.visibleFloor({ ...face, y: 18 });
  const at = async () => cell(await readServerPosition(r, bot));
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "setblock -2 70 3 air",
      ...(reentry
        ? [
            "fill -12 14 -20 9 29 -10 cobblestone",
            "fill -10 15 -12 6 15 -12 stone",
            "fill -10 16 -12 6 18 -12 air",
            "fill -3 15 -15 1 15 -15 stone",
            "fill -3 16 -15 1 18 -15 air",
            "fill 1 15 -18 1 15 -13 stone",
            "fill 1 16 -18 1 18 -13 air",
            "setblock 2 15 -18 stone",
            "fill 2 16 -18 2 18 -18 air",
            "setblock 1 16 -15 torch",
            "setblock 3 16 -12 torch",
          ]
        : [
            "fill -4 14 -20 13 20 -10 cobblestone",
            "fill -2 15 -18 11 15 -12 stone",
            "fill -2 16 -18 11 18 -18 air",
            "fill 6 16 -18 6 18 -12 air",
            "fill -2 16 -12 6 18 -12 air",
            "setblock 11 16 -18 torch",
            "setblock 6 16 -18 torch",
            "setblock 6 16 -15 torch",
          ]),
      ...(via
        ? ["fill 0 16 -17 0 18 -16 stone", "setblock 0 17 -19 sea_lantern"]
        : ["fill 7 16 -12 8 18 -12 stone"]),
      "fill -1 25 -19 1 25 -17 stone",
      "fill -1 26 -19 1 28 -17 air",
      "setblock 0 26 -19 chest",
      "setblock 0 26 -17 crafting_table",
      "setblock 1 26 -19 furnace",
      "setblock -1 26 -18 torch",
      ...(reentry
        ? Array.from({ length: 10 }, (_, i) => {
            // Descend west five steps, south three, then east to the fork.
            const x = i < 5 ? -2 - i : i < 8 ? -6 : i - 13;
            const z = i < 5 ? -18 : Math.min(-15, i - 22);
            const y = 25 - i;
            return [
              `setblock ${x} ${y - 1} ${z} stone`,
              `fill ${x} ${y} ${z} ${x} ${y + 3} ${z} air`,
              ...(i === 4 || i === 9 ? [`setblock ${x} ${y} ${z} torch`] : []),
            ];
          }).flat()
        : []),
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...(empty
        ? ["raw_iron 18", "stick 3", "cooked_beef 12"]
        : ["stone_pickaxe", "torch 8", "cooked_beef 11"]
      ).map((item) => "give " + bot + " " + item),
      "tp " + bot + (reentry ? " 0.5 26 -17.5 90 0" : " 11.5 16 -17.5 90 0"),
    ])
      await r.command(cmd);
    if (via) await waitForRelay(w, work, start, face, "waypoint");
    else await delay(900);
    const c = w.context();
    const { dimension } = c;
    const now = Date.now();
    const experience = initial(dimension, now - 60000);
    experience.depart = now - 60000;
    experience.descended = true;
    experience.alarm = "無収穫の調査が継続";
    experience.galleries = [
      { y: 16, line: start.z, alongX: true, low: -2, high: start.x },
      { y: 16, line: end.z, alongX: true, low: -2, high: end.x },
    ];
    if (reentry) {
      experience.galleries = [
        // Extend the remembered run past the stair junction. Both ends
        // are blind, so neither arrival can be credited as a new cut.
        empty
          ? {
              y: 16,
              line: visited.x,
              alongX: false,
              low: visited.z,
              high: middle.z,
            }
          : {
              y: 16,
              line: visited.z,
              alongX: true,
              low: visited.x,
              high: neighbor.x,
            },
        { y: 16, line: end.z, alongX: true, low: -10, high: end.x },
      ];
    }
    if (interrupted)
      experience.galleries.push({
        y: 16,
        line: middle.x,
        alongX: false,
        low: middle.z,
        high: fork.z,
      });
    const misses = roomSchema.parse({});
    if (via) {
      experience.galleries = [];
      const direct = move(work, "", 0.45).op;
      if (!direct) throw new SmokeError("WORLD_FIXTURE_FAILED");
      for (const t of [now - 3000, now - 2000])
        recordWork(misses, w, c, direct, false, t);
    }
    if (mode === true) {
      // Seed only the previous dry landing. The next descent runs live.
      record(
        experience,
        randomUUID(),
        address("gallery", visited),
        "move_to",
        observe(c),
        observe(c),
        true,
        now - 30000,
        now - 20000,
      );
      if (
        experience.sites[0]?.dry !== 1 ||
        w.block(visited) !== "air" ||
        w.block(neighbor) !== "air"
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    if (
      key(await at()) !== key(reentry ? work : start) ||
      c.food !== 20 ||
      c.health !== 20 ||
      c.stock.stone_pickaxe !== (empty ? 1 : 2) ||
      c.stock.cooked_beef !== (empty ? 12 : 11) ||
      (c.stock.torch ?? 0) !== (empty ? 0 : 8) ||
      (empty && (c.stock.raw_iron !== 18 || c.stock.stick !== 3)) ||
      w.block(face) !== "stone" ||
      visible() ||
      nearbyWorkface(w, c, experience, () => false, now, home)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        workMisses: misses.workMisses,
        experience,
        prospect: empty ? [work] : reentry ? [visited, work] : [start],
        relay: {
          dimension,
          work,
          entry: { ...work, x: -1 },
          chest,
          crafting_table: { ...work, z: -17 },
          furnace: { ...work, x: 1, z: -19 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          cache: { at: now, stock: {} },
          ...(empty
            ? { lastVisit: experience.depart, detour: experience.depart }
            : {}),
          stay: { depart: empty ? experience.depart : now - 120000, probes: 0 },
        },
      }),
    );
    const room = makeRoom(client, store);
    if (empty) {
      // Inspect once before departure. A stale memory cannot prove that the
      // relay has no torches, fuel or timber for the return trip.
      const look = await body.execute({
        kind: "look",
        target: { x: 0.5, y: 26.5, z: -18.5 },
      });
      if (look.status !== "successful") return false;
      const open = await body.execute({
        kind: "open_window",
        target: { kind: "block", position: chest },
      });
      const view = await body.observe();
      if (
        open.status !== "successful" ||
        view.window?.inventoryStart !== 27 ||
        view.window.slots.slice(0, 27).some(Boolean)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      room.noteInspection(chest, view);
      const close = await body.execute({ kind: "window_close" });
      if (close.status !== "successful") return false;
    }
    checkpoint(`${trial}-hidden`);
    const stages = empty
      ? ["depart", "middle", ...(interrupted ? ["miss"] : []), "walk", "cut"]
      : ["walk", "cut"];
    for (const stage of stages) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint(`${trial}-${stage}-${op?.kind ?? "idle"}`);
      if (!step || !op) return false;
      if (
        mode === true &&
        op.kind === "move_to" &&
        key(cell(op.position)) === key(neighbor)
      ) {
        checkpoint("gallery-reentry-dry-neighbor");
        return false;
      }
      if (op.kind === "move_to" && key(cell(op.position)) === key(work)) {
        checkpoint(`${trial}-return-to-relay`);
        return false;
      }
      if (via && "position" in op) {
        checkpoint("waypoint-" + key(cell(op.position)).replaceAll(",", "_"));
      }
      if (
        via &&
        stage === "walk" &&
        (!step.survey || !step.via || step.relayEntry)
      )
        return false;
      const goal =
        stage === "depart"
          ? visited
          : stage === "middle"
            ? middle
            : stage === "miss"
              ? fork
              : end;
      if (
        stage === "cut"
          ? op.kind !== "dig" || key(op.position) !== key(face)
          : op.kind !== "move_to" || key(cell(op.position)) !== key(goal)
      )
        return false;
      const progress = { done: false };
      await room.supply(
        step,
        async (action, _phase, _expected, guard) => {
          if (action.kind === "dig") {
            const p = action.position;
            const looked = await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
            if (looked.status !== "successful") return null;
          }
          const operationId = randomUUID();
          store.save({
            activeOperation: {
              operationId,
              operation: action,
              expectedOutcome: step.phase,
            },
          });
          // Cancel the chosen approach before the first step. The other
          // branch stays reachable without changing terrain or inventory.
          const result = await body.execute(
            action,
            stage === "miss" ? AbortSignal.abort() : undefined,
            false,
            {
              ...(guard ? { confirmDig: guard } : {}),
              ...(step.survey && step.resumeFace
                ? { stopOnStall: "resumeFace" as const }
                : {}),
            },
          );
          store.recordOutcome(
            {
              operationId,
              operation: result.operation,
              status: result.status,
              summary: step.phase,
            },
            result,
          );
          progress.done = result.status === "successful";
          return progress.done ? body.observe() : null;
        },
        () => true,
      );
      await delay(350);
      if (stage === "miss") {
        const latest = roomSchema.parse(store.readRoom()).experience?.sites[0];
        if (
          progress.done ||
          key(await at()) !== key(middle) ||
          latest?.key !== address("gallery", fork) ||
          latest.result !== "未到達"
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        // An interrupted operation defers the next supply decision.
        // Inspect the first eligible choice, not the idle cooldown.
        for (let i = 0; i < 10 && !room.provisionDue; i++) await delay(50);
        if (!room.provisionDue) throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint(trial + "-missed");
        continue;
      }
      if (!progress.done || key(await at()) !== key(goal)) return false;
      if (stage === "depart" || stage === "middle") {
        const e = roomSchema.parse(store.readRoom()).experience;
        const here = w.context();
        if (
          !e?.sites.some(
            (s) => s.key === address("gallery", goal) && s.dry === 1,
          ) ||
          e.probes !== 0 ||
          visible() ||
          nearbyWorkface(w, here, e, () => false, Date.now(), home) ||
          here.stock.torch ||
          here.stock.raw_iron !== 18 ||
          here.stock.stick !== 3
        )
          return false;
        checkpoint(
          stage === "depart"
            ? "gallery-empty-relay-dry-landing"
            : "gallery-empty-relay-dry-middle",
        );
      }
      if (stage === "walk") {
        if (!visible() || w.block(face) !== "stone") return false;
        checkpoint(`${trial}-arrived`);
      }
    }
    await r.command(
      via
        ? `execute store success score #transfer fixture run execute if block 0 17 -17 air if block 0 16 -17 stone if block 0 15 -18 stone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1]`
        : `execute store success score #transfer fixture run execute if block 7 17 -12 air if block 7 16 -12 stone if block 6 15 -12 stone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1]`,
    );
    if (
      (await readScore(r, "#transfer", "fixture")) !== 1 ||
      roomSchema.parse(store.readRoom()).experience?.probes !== 1 ||
      (empty &&
        ((await readInventoryCount(r, bot, "raw_iron", "#raw", "fixture")) !==
          18 ||
          (await readInventoryCount(r, bot, "torch", "#light", "fixture")) !==
            0))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(`${trial}-mined`);
    return true;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command(
      reentry
        ? "fill -12 14 -20 9 29 -10 stone"
        : "fill -4 14 -20 13 20 -10 stone",
    );
    await r.command("fill -1 25 -19 1 28 -17 stone");
  }
}

// Begin at a previously reached iron landing. The only visible natural
// face is one level below it. The room must choose the stance and both cuts.
export async function lowFaceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: boolean | "ledge" = false,
) {
  const reserveScan = mode === true;
  const ledge = mode === "ledge";
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 80, z: -18 };
  const work = { ...home, y: 26 };
  const box = { x: -2, y: 70, z: 3 };
  const landing = { x: 11, y: 16, z: -18 };
  const stance = { x: 13, y: ledge ? 14 : 15, z: -18 };
  const foot = { ...stance, x: 14 };
  const head = { ...foot, y: foot.y + 1 };
  const at = async () => cell(await readServerPosition(r, bot));
  const w = client.survey;
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      // Only the comparison keeps the shared, uninspected surface chest.
      ...(reserveScan ? [] : ["setblock -2 70 3 air"]),
      "fill 9 13 -20 16 20 -16 cobblestone",
      "fill 11 16 -18 13 19 -18 air",
      "fill 12 15 -18 13 15 -18 air",
      "fill 12 14 -18 15 14 -18 stone",
      "fill 14 15 -18 15 16 -18 stone",
      "setblock 14 17 -18 air",
      ...(ledge
        ? [
            "fill 12 14 -18 13 14 -18 air",
            "fill 12 13 -18 15 13 -18 stone",
            "fill 14 14 -18 15 15 -18 stone",
            "setblock 14 16 -18 air",
          ]
        : []),
      "setblock 11 16 -18 torch",
      "fill -1 25 -19 1 25 -17 stone",
      "fill -1 26 -19 1 28 -17 air",
      "setblock 0 26 -19 chest",
      "setblock 0 26 -17 crafting_table",
      "setblock -1 26 -18 torch",
      "clear " + bot,
      `item replace entity ${bot} weapon.mainhand with iron_pickaxe`,
      `item replace entity ${bot} weapon.offhand with shield`,
      `item replace entity ${bot} armor.head with iron_helmet`,
      `item replace entity ${bot} armor.chest with iron_chestplate`,
      `item replace entity ${bot} armor.legs with iron_leggings`,
      `item replace entity ${bot} armor.feet with iron_boots`,
      ...[
        "iron_sword",
        "iron_shovel",
        "iron_axe",
        "iron_hoe",
        "bread 12",
        "torch 64",
        "raw_iron 19",
        ...(ledge ? ["cobblestone 12"] : []),
      ].map((item) => `give ${bot} ${item}`),
      `tp ${bot} 11.5 16 -17.5 -90 15`,
    ])
      await r.command(cmd);
    if (ledge) await waitForRelay(w, work, landing, head, "ledge");
    else await delay(800);
    if (
      (reserveScan &&
        (w.block(box) !== "chest" ||
          (await readInventoryCount(r, bot, "raw_iron", "#raw", "fixture")) !==
            19)) ||
      key(await at()) !== key(landing) ||
      w.block(head) !== "stone" ||
      w.block(foot) !== "stone" ||
      !w.visibleFloor({ ...head, y: head.y + 1 })
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const dimension = w.context().dimension;
    const experience = initial(dimension, Date.now());
    experience.depart = Date.now();
    experience.descended = true;
    experience.galleries = [
      { y: 16, line: -18, alongX: true, low: 7, high: 11 },
    ];
    const misses = roomSchema.parse({});
    if (ledge) {
      const direct = move(work, "", 0.45).op;
      if (!direct || !w.visibleFloor(stance, true))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      for (const t of [Date.now() - 3000, Date.now() - 2000])
        recordWork(misses, w, w.context(), direct, false, t);
    }
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        workMisses: misses.workMisses,
        experience,
        prospect: [landing],
        relay: {
          dimension,
          work,
          entry: { ...work, x: -1 },
          chest: { ...work, z: -19 },
          crafting_table: { ...work, z: -17 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          cache: { at: Date.now(), stock: {} },
          stay: { depart: experience.depart, probes: 0 },
        },
      }),
    );
    const room = makeRoom(client, store);
    const stages = [stance, head, foot, foot];
    const pickups = new Set<number>();
    let landedShort = false;
    for (let i = 0; i < stages.length;) {
      const target = stages[i];
      if (!target) return false;
      const view = await body.observe();
      const step = room.provision(view, () => false);
      const op = step?.op;
      checkpoint(`low-face-${i}-${op?.kind ?? "idle"}`);
      if (ledge && op?.kind === "move_to") {
        checkpoint("ledge-goal-" + key(cell(op.position)).replaceAll(",", "_"));
      }
      if (reserveScan && i === 1) {
        // Inspect the candidates from this exact decision before dispatching
        // the first cut. No additional refresh, opening or route is injected.
        // eslint-disable-next-line @typescript-eslint/dot-notation
        const scan = room["stores"].inspect(w.context());
        if (
          scan?.op?.kind !== "move_to" ||
          key(scan.storage.position) !== key(box) ||
          room.decisions[0]?.needs.length !== 0
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("reserve-scan-unchecked-chest");
      }
      if (
        reserveScan &&
        ((step?.storage && key(step.storage.position) === key(box)) ||
          (op?.kind === "move_to" && key(cell(op.position)) === key(box)))
      ) {
        checkpoint(`reserve-scan-diverted-${i}`);
        return false;
      }
      if (!step || !op || step.returning) return false;
      const pickup =
        i >= 2 &&
        op.kind === "collect_item" &&
        pickups.size < 2 &&
        !pickups.has(op.entityId) &&
        view.perception.nearbyDroppedItems?.entities.some(
          (d) => d.id === op.entityId && d.droppedItem?.name === "cobblestone",
        );
      if (
        !pickup &&
        (i === 0 || i === 3
          ? op.kind !== "move_to" || key(cell(op.position)) !== key(target)
          : op.kind !== "dig" || key(op.position) !== key(target))
      )
        return false;
      const progress = { dispatched: false };
      await room.supply(
        step,
        async (action, _phase, _expected, guard) => {
          if (action.kind === "dig") {
            const p = action.position;
            const look = await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
            if (look.status !== "successful") return null;
          }
          const operationId = randomUUID();
          store.save({
            activeOperation: {
              operationId,
              operation: action,
              expectedOutcome: step.phase,
            },
          });
          const result = await body.execute(action, undefined, false, {
            ...(guard ? { confirmDig: guard } : {}),
            ...(i === 0 ? { stopOnStall: "resumeFace" as const } : {}),
          });
          store.recordOutcome(
            {
              operationId,
              operation: result.operation,
              status: result.status,
              summary: step.phase,
            },
            result,
          );
          progress.dispatched = true;
          if (result.status !== "successful") {
            if (pickup && result.status === "failed") return null;
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          }
          return body.observe();
        },
        () => true,
      );
      if (!progress.dispatched) return false;
      await delay(400);
      if (pickup) {
        pickups.add(op.entityId);
        for (let n = 0; !room.provisionDue && n < 10; n++) await delay(100);
        continue;
      }
      const actual = await at();
      if (ledge) checkpoint("ledge-at-" + key(actual).replaceAll(",", "_"));
      if (
        ledge &&
        i === 0 &&
        !landedShort &&
        key(actual) === key({ ...stance, x: stance.x - 1 })
      ) {
        // A fall can settle one cell short after client confirmation.
        // Require a new autonomous decision and actual server arrival.
        landedShort = true;
        continue;
      }
      if (key(actual) !== key(i === 3 ? foot : stance)) return false;
      if (i === 0) checkpoint("low-face-arrived-" + String(stance.y));
      i++;
    }
    await r.command(
      `execute store success score #low fixture run execute if block 14 ${foot.y} -18 air if block 14 ${head.y} -18 air if block 14 ${foot.y - 1} -18 stone if block 13 ${foot.y - 1} -18 stone if block 15 ${head.y} -18 stone if items entity ${bot} weapon.mainhand iron_pickaxe[damage=2]`,
    );
    const state = roomSchema.parse(store.readRoom());
    return (
      (await readScore(r, "#low", "fixture")) === 1 &&
      state.experience?.probes === 2 &&
      (!reserveScan ||
        (w.block(box) === "chest" &&
          !state.storageMemory?.some((m) => key(m.position) === key(box)) &&
          (await readInventoryCount(r, bot, "raw_iron", "#raw", "fixture")) ===
            19))
    );
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill 9 13 -20 16 20 -16 stone");
    await r.command("fill -1 25 -19 1 28 -17 stone");
  }
}

export async function wallDirectionTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const home = { x: 11, y: 80, z: -18 };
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
      nearbyWorkface(w, w.context(), e, () => false, Date.now(), home);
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
export async function faceStallTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const driver = client.requireBot();
  const start = { x: 11, y: 15, z: -18 };
  const home = { ...start, y: 52 };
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
    nearbyWorkface(w, w.context(), e, () => false, Date.now(), home);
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
  trip.resumeLevel(w.context(), home);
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

export async function galleryTrial(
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
