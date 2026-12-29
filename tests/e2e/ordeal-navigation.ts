import { randomUUID } from "node:crypto";
import { recordWork } from "../../src/control/provision-policy.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import type { Execute } from "../../src/control/room.js";
import { compareRoad } from "../../src/control/road-review.js";
import { initial } from "../../src/control/outcomes.js";
import { cell } from "../../src/control/gallery.js";
import { setTimeout as delay } from "node:timers/promises";
import { key } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";
import { type Create, checkpoint, makeRoom } from "./ordeal-shared.js";

// The centre is 0.287 blocks past the edge, but the last 0.013 of
// the player's footprint is still supported by the dry bank.
export async function shoreContactTrial(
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
    for (const cmd of [
      "fill 7 205 -22 15 207 -9 stone",
      "fill 8 206 -21 14 207 -17 water",
      "clear " + bot,
      "tp " + bot + " 11.5 208.25 -16.287 0 0",
      'summon item 11.5 208 -11.5 {Item:{id:"minecraft:raw_iron",count:2},Motion:[0.0d,0.0d,0.0d],Tags:["shore_ore"]}',
    ])
      await r.command(cmd);
    await delay(900);
    const start = await body.observe();
    const survey = client.survey;
    const edge = (p: { x: number; y: number; z: number }) =>
      Math.abs(p.x - 11.5) < 0.001 &&
      Math.abs(p.y - 208) < 0.001 &&
      Math.abs(p.z + 16.287) < 0.001;
    // Confirm the client's contact independently on the server.
    await r.command(
      `execute store success score #shore fixture run execute if entity @a[name=${bot},nbt={OnGround:1b}] if block 11 208 -17 air if block 11 207 -17 water if block 11 206 -17 water if block 11 207 -16 stone`,
    );
    const drop = start.perception.nearbyDroppedItems?.entities.find(
      (e) => e.droppedItem?.name === "raw_iron" && e.droppedItem.count === 2,
    );
    if (
      !drop ||
      !edge(start.self.position) ||
      !edge(await readServerPosition(r, bot)) ||
      start.self.inWater !== false ||
      !survey.onGround() ||
      survey.block({ x: 11, y: 208, z: -17 }) !== "air" ||
      survey.block({ x: 11, y: 207, z: -17 }) !== "water" ||
      survey.block({ x: 11, y: 206, z: -17 }) !== "water" ||
      (await readScore(r, "#shore", "fixture")) !== 1 ||
      (await readInventoryCount(r, bot, "raw_iron", "#iron", "fixture")) !== 0
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("shore-contact-dry-supported");
    const first = room.provision(start, () => false);
    checkpoint("shore-contact-choice-" + (first?.op?.kind ?? "idle"));
    if (first?.op?.kind !== "move_to" && first?.op?.kind !== "collect_item")
      return false;
    const from = new Date().toISOString();
    await runtime.start();
    for (let i = 0; i < 60; i++) {
      await delay(150);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 20,
      }).records;
      if (
        ops.some((o) => !o.bodyEvidence.sameLife || o.operation.kind === "dig")
      )
        return false;
      if (
        !ops.some(
          (o) =>
            o.operation.kind === "collect_item" &&
            o.operation.entityId === drop.id &&
            o.status === "successful",
        )
      )
        continue;
      const end = await body.observe();
      const at = await readServerPosition(r, bot);
      if (
        end.self.inWater !== false ||
        end.self.health !== start.self.health ||
        Math.abs(at.y - 208) > 0.01 ||
        at.z < -13.5 ||
        (await readInventoryCount(r, bot, "raw_iron", "#iron", "fixture")) !== 2
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("shore-contact-iron-2");
      return true;
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=shore_ore]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill 7 205 -22 15 207 -9 air");
  }
}

export async function ledgeBankTrial(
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

export async function grassBankTrial(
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

// Use the same movement observer as ordinary supply trips. Flat repeats
// and one emergency crossing must not promote a new step on their own.
export async function trafficTrial(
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

// Start near the edge, with part of the player's head below the
// neighbouring overhang. A straight jump can clear the step.
export async function cornerRise(body: PlayerBody, r: LocalRcon, bot: string) {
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

export async function riverTrial(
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

export async function stalledReturnTrial(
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
