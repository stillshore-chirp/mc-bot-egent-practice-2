import type { Execute } from "../../src/control/room.js";
import { initial } from "../../src/control/outcomes.js";
import { cell } from "../../src/control/gallery.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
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
import {
  type Create,
  checkpoint,
  executeRepairStep,
  makeRoom,
} from "./ordeal-shared.js";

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

// The first ore is outside direct reach. Its removal reveals a second
// mineral, so continuing the trip requires a fresh observation and dig.
export async function remoteRepairOreTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  startMineTrip(store);
  const remote = { x: -4, y: 208, z: -15 };
  const ore = { x: 17, y: 208, z: -15 };
  const next = { ...ore, x: 18 };
  try {
    const state = roomSchema.parse(store.readRoom());
    state.repairs.push({
      position: remote,
      dimension: "overworld",
      item: "stone",
      evidence: "design",
      at: Date.now() - 15000,
    });
    store.writeRoom(state);
    for (const cmd of [
      "fill -5 207 -17 20 207 -13 stone",
      "fill -5 208 -17 20 211 -13 air",
      "setblock 17 208 -15 diamond_ore",
      "setblock 18 208 -15 coal_ore",
      "tp " + bot + " 10.5 208 -14.5 -90 9",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
      "give " + bot + " bread 8",
      "give " + bot + " torch 12",
      "give " + bot + " iron_sword",
    ])
      await r.command(cmd);
    await delay(1100);
    const room = makeRoom(client, store);
    let mined = false;
    for (let i = 0; i < 10; i++) {
      const view = await body.observe();
      const inSight = view.perception.blocks.some(
        (b) => b.name === "diamond_ore" && key(b.position) === key(ore),
      );
      const step = room.provision(view, () => false, "selection");
      const op = step?.op;
      checkpoint(
        "ore-approach-" +
          (step?.oreSight ?? "none") +
          "-" +
          (op?.kind ?? "idle"),
      );
      if (
        !i &&
        (!inSight ||
          (await readServerPosition(r, bot)).x > 11 ||
          (await readInventoryCount(r, bot, "diamond", "#ore", "fixture")) !==
            0)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      if (
        !step ||
        !op ||
        (!i &&
          (step.oreSight !== "camera" ||
            op.kind !== "move_to" ||
            key(cell(op.position)) !== key(ore)))
      )
        return false;
      if (op.kind === "dig") {
        const target = mined ? next : ore;
        if (
          key(op.position) !== key(target) ||
          step.oreSight !== "camera" ||
          (!mined && (!inSight || (await readServerPosition(r, bot)).x < 13))
        )
          return false;
      } else if (
        !["move_to", "look", "collect_item", "equip"].includes(op.kind)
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
          if (result.status !== "successful")
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          return body.observe();
        },
        () => true,
      );
      await delay(650);
      if (op.kind === "dig") mined = true;
      const world = client.survey;
      if (
        mined &&
        world.context().stock.diamond === 1 &&
        world.context().stock.coal === 1
      ) {
        checkpoint("ore-approach-diamond-and-coal");
        return (
          world.block(ore) === "air" &&
          world.block(next) === "air" &&
          world.block(remote) === "air" &&
          roomSchema
            .parse(store.readRoom())
            .repairs.some((q) => key(q.position) === key(remote)) &&
          (await readInventoryCount(r, bot, "diamond", "#ore", "fixture")) ===
            1 &&
          (await readInventoryCount(r, bot, "coal", "#ore", "fixture")) === 1
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

export async function oreClimbTrial(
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

export async function ironDetourTrial(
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

export async function mineralStackTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const experience = initial(client.survey.context().dimension, Date.now());
  const held = { key: "branch/0/42/0/0/-1", retry: Date.now() + 900000 };
  experience.emptyTrips = 1;
  experience.dryPassages = [held];
  store.writeRoom(roomSchema.parse({ experience }));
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
        const saved = roomSchema.parse(store.readRoom()).experience;
        if (
          !saved?.oreCutAt ||
          saved.oreCutAt < Date.parse(from) ||
          saved.emptyTrips !== 0 ||
          saved.dryPassages?.[0]?.key !== held.key ||
          saved.dryPassages[0].retry !== held.retry
        )
          return false;
        checkpoint("minerals-cut-remembered");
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

export async function ironStackTrial(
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

export async function automaticIronTrial(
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
  experience.emptyTrips = 1;
  const held = { key: "branch/0/42/0/0/-1", retry: Date.now() + 900000 };
  experience.dryPassages = [held];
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
      if (picked && i % 10 === 0) {
        const n = await count("bread");
        checkpoint(
          `auto-follow-${outcome?.operation.kind ?? "none"}-${outcome?.status ?? "missing"}-${n}`,
        );
      }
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
        if (
          saved.emptyTrips !== 1 ||
          saved.dryPassages?.[0]?.key !== held.key ||
          saved.dryPassages[0].retry !== held.retry
        )
          return false;
        checkpoint("auto-remembered");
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
        if (
          next.emptyTrips !== 1 ||
          next.dryPassages?.[0]?.key !== held.key ||
          next.dryPassages[0].retry !== held.retry
        )
          return false;
        checkpoint("passive-remembered");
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

export async function firstIronTrial(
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

export async function workshopPickTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = "overworld";
  const home = { x: 0, y: 208, z: -2 };
  const bench = { x: 1, y: 208, z: 0 };
  const ore = { x: 0, y: 209, z: 0 };
  const work = { x: 0, y: 154, z: 0 };
  const chest = { ...work, z: -1 };
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#pick", "fixture");
  try {
    for (const cmd of [
      // Finished paving is walkable but not a site for a portable bench.
      "fill -3 207 -4 35 207 4 stone_bricks",
      "setblock 0 208 -2 chest",
      "setblock 1 208 0 crafting_table",
      "setblock -1 208 -1 red_bed[facing=north,part=foot] strict",
      "setblock -1 208 -2 red_bed[facing=north,part=head] strict",
      // The visible face is within four blocks of the arrival. The camera
      // can select it even when the carried ore covers a smelting batch.
      "setblock 0 208 0 stone",
      "setblock 0 209 0 iron_ore",
      "fill -1 153 -1 1 153 1 stone",
      "setblock 0 154 -1 chest",
      "setblock 0 154 1 crafting_table",
      "clear " + bot,
      "tp " + bot + " 31.5 208 0.5 90 0",
      ...[
        "armor.head with iron_helmet",
        "armor.chest with iron_chestplate",
        "armor.legs with iron_leggings",
        "armor.feet with iron_boots",
        "weapon.offhand with shield",
      ].map((slot) => "item replace entity " + bot + " " + slot),
      ...[
        "crafting_table",
        "iron_ingot 32",
        "stick 5",
        "raw_iron 51",
        "iron_axe",
        "iron_hoe",
        "iron_shovel",
        "iron_sword",
        "bread 12",
        "torch 152",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1100);
    const now = Date.now();
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home, bed: { x: -1, y: 208, z: -2 } },
        experience: initial(dimension, now),
        repairs: [
          {
            dimension,
            position: { x: 31, y: 209, z: 2 },
            item: "bamboo_fence",
            evidence: "blast",
            at: now - 30000,
          },
        ],
        storageMemory: [home, chest].map((position) => ({
          position,
          dimension,
          at: now,
          stock: {},
          space: {},
        })),
        relay: {
          dimension,
          work,
          entry: { ...work, x: -1 },
          chest,
          crafting_table: { ...work, z: 1 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          stay: { depart: now - 60000, probes: 0 },
          cache: { at: now, stock: {} },
        },
      }),
    );
    const room = makeRoom(client, store);
    const w = client.survey;
    const c = w.context();
    if (
      c.health !== 20 ||
      c.food !== 20 ||
      c.position.x < 31 ||
      w.wornArmor().length !== 4 ||
      Object.keys(c.stock).some((item) => item.endsWith("_pickaxe")) ||
      !w.craftingTables().some((p) => key(p) === key(bench)) ||
      w.block(ore) !== "iron_ore" ||
      w.block({ x: 31, y: 208, z: 2 }) !== "air" ||
      (await held("crafting_table")) !== 1 ||
      (await held("iron_ingot")) !== 32 ||
      (await held("stick")) !== 5 ||
      (await held("raw_iron")) !== 51
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 7; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("workshop-pick-" + (op?.kind ?? "idle"));
      if (!step || !op) return false;
      if (i === 0) {
        if (op.kind !== "move_to" || key(cell(op.position)) !== key(bench)) {
          checkpoint("workshop-pick-missed-bench");
          return false;
        }
      } else if (i === 1) {
        if (op.kind !== "craft" || op.item !== "iron_pickaxe") return false;
      } else if (
        op.kind !== "equip" &&
        op.kind !== "look" &&
        !(op.kind === "move_to" && key(cell(op.position)) === key(ore)) &&
        !(op.kind === "dig" && key(op.position) === key(ore))
      )
        return false;
      const execution = { done: false };
      await room.supply(
        step,
        async (action, _phase, _expected, confirmDig) => {
          const result = await body.execute(
            action,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          );
          checkpoint("workshop-pick-" + result.status);
          execution.done = result.status === "successful";
          return execution.done ? body.observe() : null;
        },
        () => true,
      );
      if (!execution.done) return false;
      await delay(350);
      if (i === 0) {
        const p = await readServerPosition(r, bot);
        if (Math.hypot(p.x - 1.5, p.y - 208, p.z - 0.5) > 3.1) return false;
      }
      if (
        i === 1 &&
        ((await held("iron_pickaxe")) !== 1 ||
          (await held("iron_ingot")) !== 29 ||
          (await held("stick")) !== 3 ||
          (await held("crafting_table")) !== 1)
      )
        return false;
      if (op.kind === "dig") {
        await r.command(
          "execute store success score #cut fixture run execute if block 0 209 0 air if block 0 208 0 stone if block 1 208 0 crafting_table if block 31 209 2 air if block 0 154 1 crafting_table if items entity " +
            bot +
            " weapon.mainhand iron_pickaxe[damage=1]",
        );
        return (
          (await readScore(r, "#cut", "fixture")) === 1 &&
          (await held("crafting_table")) === 1 &&
          (await held("raw_iron")) >= 51
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

// Already resupplied at the surface, outside the home arrival radius.
// The remembered underground workshop has storage and a table but no kiln.
export async function surfaceFurnaceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  returned = false,
  transfer = false,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = "overworld";
  const home = { x: 0, y: 208, z: -1 };
  const furnace = { x: 1, y: 208, z: 0 };
  const work = { x: 0, y: 154, z: 0 };
  const chest = { ...work, z: -1 };
  const bed = { x: -1, y: 208, z: -1 };
  const ore = transfer ? 24 : returned ? 40 : 28;
  const boards = returned ? 1 : 2;
  const amount = returned ? 1 : 3;
  const ingots = returned ? 0 : 1;
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#surface", "fixture");
  const near = (p: Point) => Math.hypot(p.x - 1.5, p.y - 208, p.z - 0.5) <= 3.2;
  const state = () => roomSchema.parse(store.readRoom());
  try {
    for (const cmd of [
      "fill -2 207 -3 10 207 3 stone",
      "setblock 0 208 -1 chest",
      "setblock 1 208 1 crafting_table",
      "setblock 1 208 0 furnace[facing=east]",
      // There is no supported side bay for another furnace at depth.
      "fill 0 153 -1 0 153 1 stone",
      "setblock -1 153 0 stone",
      "setblock 0 154 -1 chest",
      "setblock 0 154 1 crafting_table",
      ...(returned
        ? [
            "setblock -1 208 0 red_bed[facing=north,part=foot] strict",
            "setblock -1 208 -1 red_bed[facing=north,part=head] strict",
            "fill -5 153 0 -2 153 0 stone",
          ]
        : []),
      "clear " + bot,
      "tp " + bot + " 7.5 208 0.5 90 0",
      `item replace entity ${bot} armor.head with iron_helmet`,
      `item replace entity ${bot} armor.chest with iron_chestplate`,
      `item replace entity ${bot} armor.legs with iron_leggings`,
      `item replace entity ${bot} armor.feet with iron_boots`,
      ...(returned
        ? [`item replace entity ${bot} weapon.offhand with shield`]
        : []),
      ...[
        `raw_iron ${transfer ? ore - 1 : ore}`,
        ...(returned
          ? ["iron_hoe", "iron_pickaxe", "spruce_log 9"]
          : ["iron_ingot"]),
        `spruce_planks ${boards}`,
        "cobblestone 128",
        "stone_pickaxe 2",
        "stick 4",
        "iron_sword",
        "iron_axe",
        "iron_shovel",
        "bread 12",
        returned ? "torch 152" : "torch 148",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1000);
    const experience = initial(dimension, Date.now());
    const prior = { key: "branch/0/42/0/0/-1", retry: Date.now() + 900000 };
    if (transfer) experience.dryPassages = [prior];
    if (returned)
      experience.galleries = [
        { y: work.y, line: work.z, alongX: true, low: -5, high: -1 },
      ];
    store.writeRoom(
      roomSchema.parse({
        landmarks: returned ? { home, bed } : { home },
        ...(returned
          ? {
              expedition: {
                started: Date.now() - 60000,
                initial: 1,
                made: 36,
                withdrawn: 0,
                used: 0,
                deposited: 0,
                returned: 0,
                frequent: true,
              },
            }
          : {}),
        experience,
        storageMemory: [home, chest].map((position) => ({
          position,
          dimension,
          at: Date.now(),
          stock: {},
          space: {},
        })),
        relay: {
          dimension,
          work,
          entry: { ...work, x: -1 },
          chest,
          crafting_table: { ...work, z: 1 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          ...(returned
            ? { stay: { depart: Date.now() - 60000, probes: 0 } }
            : {}),
          cache: { at: Date.now(), stock: {} },
        },
      }),
    );
    const room = makeRoom(client, store);
    if (transfer) {
      // The test supplies the transfer. The planner chooses all subsequent steps.
      const position = { x: 7, y: 208, z: -2 };
      await r.command("setblock 7 208 -2 chest");
      await r.command("item replace block 7 208 -2 container.0 with raw_iron");
      await delay(450);
      if ((await held("raw_iron")) !== 23)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      for (const op of [
        { kind: "look", target: { x: 7.5, y: 208.5, z: -1.5 } },
        { kind: "open_window", target: { kind: "block", position } },
        {
          kind: "window_transfer",
          item: "raw_iron",
          count: 1,
          direction: "window_to_inventory",
        },
        { kind: "window_close" },
      ] as const) {
        const result = await body.execute(op);
        if (
          result.status !== "successful" ||
          !result.sameLife ||
          result.recoveryRequired
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      await r.command(
        "execute store success score #transfer fixture run execute if block 7 208 -2 chest unless data block 7 208 -2 Items[0]",
      );
      if (
        (await readScore(r, "#transfer", "fixture")) !== 1 ||
        (await held("raw_iron")) !== 24
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("transfer-23-24");
      await r.command("setblock 7 208 -2 air");
      await delay(400);
    }
    const c = client.survey.context();
    if (
      c.health !== 20 ||
      c.food !== 20 ||
      near(c.position) ||
      c.stock.coal ||
      c.stock.stone_pickaxe !== 2 ||
      c.stock.torch !== (returned ? 152 : 148) ||
      (returned &&
        (state().experience?.depart ||
          !state().relay?.stay ||
          client.survey.block(bed) !== "red_bed" ||
          client.survey.wornArmor().length !== 4 ||
          (await held("spruce_log")) !== 9)) ||
      c.stock.bread !== 12 ||
      (await held("spruce_planks")) !== boards ||
      (await held("raw_iron")) !== ore ||
      (await held("iron_ingot")) !== ingots
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const choose = async () => {
      const step = room.provision(await body.observe(), () => false);
      checkpoint("surface-choice-" + (step?.op?.kind ?? "idle"));
      if (step?.op?.kind === "move_to")
        checkpoint(
          "surface-target-" +
            ("furnace" in step
              ? "furnace"
              : "relayEntry" in step
                ? "relay"
                : "storage" in step
                  ? "storage"
                  : "other"),
        );
      return step;
    };
    const walk = await choose();
    if (returned && room.decisions[0]?.needs.length !== 0)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (
      walk?.op?.kind !== "move_to" ||
      !("furnace" in walk) ||
      key(walk.furnace) !== key(furnace) ||
      key(cell(walk.op.position)) !== key(furnace)
    )
      return false;
    await executeRepairStep(room, body, dimension, walk, "surface-walk");
    if (!near(await readServerPosition(r, bot)))
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const load = await choose();
    if (
      load?.op?.kind !== "open_window" ||
      !("furnace" in load) ||
      key(load.furnace) !== key(furnace) ||
      load.input?.ore !== "raw_iron" ||
      load.input.count !== amount ||
      load.input.fuel !== "spruce_planks" ||
      load.input.units !== boards
    )
      return false;
    await executeRepairStep(room, body, dimension, load, "surface-load");
    const batch = state().smelting;
    await r.command(
      // A single board has already been consumed when the furnace lights.
      "execute store success score #fired fixture run execute if block 1 208 0 furnace[lit=true] if items block 1 208 0 container.0 minecraft:raw_iron" +
        (returned
          ? " unless data block 1 208 0 Items[{Slot:1b}]"
          : " if items block 1 208 0 container.1 minecraft:spruce_planks"),
    );
    if (
      !batch ||
      key(batch.position) !== key(furnace) ||
      batch.count !== amount ||
      (await readScore(r, "#fired", "fixture")) !== 1 ||
      (await held("raw_iron")) !== ore - amount ||
      (await held("spruce_planks")) !== 0
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(returned ? "return-fired-one" : "surface-fired-three");
    await delay(Math.max(0, batch.check - Date.now()) + 900);
    const collect = await choose();
    if (
      collect?.op?.kind !== "open_window" ||
      !("furnace" in collect) ||
      key(collect.furnace) !== key(furnace) ||
      collect.input
    )
      return false;
    await executeRepairStep(room, body, dimension, collect, "surface-take");
    await delay(650);
    await r.command(
      "execute store success score #empty fixture run execute if block 1 208 0 furnace unless data block 1 208 0 Items[0] if block 0 154 -1 chest if block 0 154 1 crafting_table",
    );
    if (
      state().smelting ||
      (await readScore(r, "#empty", "fixture")) !== 1 ||
      (await held("iron_ingot")) !== ingots + amount ||
      (returned && (await held("spruce_log")) !== 9) ||
      (await held("raw_iron")) !== ore - amount
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(returned ? "return-received-one" : "surface-received-three");
    const next = await choose();
    if (transfer) {
      const saved = state().experience;
      if (
        !saved ||
        saved.oreCutAt !== undefined ||
        saved.dryPassages?.[0]?.key !== prior.key ||
        saved.dryPassages[0].retry !== prior.retry
      )
        return false;
      checkpoint("transfer-remembered");
    }
    if (returned)
      return (
        next?.op?.kind === "craft" &&
        next.op.item === "spruce_planks" &&
        !!state().relay
      );
    return next?.op?.kind === "craft" && next.op.item === "iron_pickaxe";
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -2 207 -3 10 208 3 air");
    await r.command("fill -2 153 -2 2 154 2 air");
    if (returned) await r.command("fill -5 153 0 -3 153 0 air");
  }
}

export async function ironArrivalTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  variant: boolean | "corner" = false,
) {
  const store = CompanionStore.open(":memory:");
  startMineTrip(store);
  const corner = variant === "corner";
  const screen = variant === true;
  const ore = { x: 33, y: screen ? 209 : 208, z: -15 };
  const chamber = "32 207 -17 35 210 -11";
  const rocks = new Set(["34,209,-14", "33,209,-14", "33,208,-14"]);
  const cuts = new Set<string>();
  const local = (p: Point) =>
    p.x >= 33 && p.x < 35 && p.y >= 208 && p.y < 209 && p.z >= -15 && p.z < -12;
  const stone = { ...ore, x: 32 };
  const tunnel = "25 207 -16 34 210 -14";
  const w = client.survey;
  const surveyed = () => w.ironSites().some((p) => key(p) === key(ore));
  const raw = () => readInventoryCount(r, bot, "raw_iron", "#ore", "fixture");
  try {
    for (const cmd of [
      "fill 6 207 -20 39 207 -10 stone",
      // A single-file heading has no side stance or view over the screen.
      // Save its empty shape to check every wall, the floor and the ceiling.
      ...(screen
        ? [
            "fill " + tunnel + " stone",
            "fill 25 208 -15 33 209 -15 air",
            "clone " + tunnel + " 25 190 -16",
          ]
        : []),
      `setblock 33 ${ore.y} -15 iron_ore`,
      // Face west. Only the surrounding survey can see the eastern ore.
      "tp " + bot + " 10.5 208 -14.5 90 0",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...["iron_sword", "bread 8", "torch 12"].map(
        (item) => "give " + bot + " " + item,
      ),
    ])
      await r.command(cmd);
    await delay(1200);
    const room = makeRoom(client, store);
    if (!surveyed() || (await raw()) !== 0)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let arrival: Point | undefined;
    let moved = false;
    let cleared = false;
    let mined = false;
    for (let i = 0; i < 12; i++) {
      const view = await body.observe();
      const inView = view.perception.blocks.some(
        (b) => b.name === "iron_ore" && key(b.position) === key(ore),
      );
      const step = room.provision(view, () => false);
      const op = step?.op;
      checkpoint("arrival-" + (op?.kind ?? "idle"));
      if (!step || !op) return false;
      if (!arrival) {
        if (
          inView ||
          step.oreSight !== "survey" ||
          op.kind !== "move_to" ||
          key(cell(op.position)) !== key(ore)
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
      } else if (!mined) {
        if (corner) {
          if (!local(await readServerPosition(r, bot))) return false;
          if (op.kind === "dig") {
            const target = key(op.position);
            if (target === key(ore)) {
              if (cuts.size < 2 || !surveyed()) return false;
            } else if (
              !rocks.has(target) ||
              cuts.has(target) ||
              surveyed() ||
              w.block(op.position) !== "granite"
            )
              return false;
          } else if (
            op.kind !== "look" &&
            op.kind !== "equip" &&
            op.kind !== "collect_item" &&
            !(op.kind === "move_to" && cuts.size && local(op.position))
          )
            return false;
        } else if (screen) {
          const here = cell(await readServerPosition(r, bot));
          if (key(here) !== key(arrival)) return false;
          if (op.kind === "dig") {
            if (!cleared) {
              if (
                surveyed() ||
                inView ||
                key(op.position) !== key(stone) ||
                w.block(stone) !== "stone"
              )
                return false;
            } else if (!surveyed() || key(op.position) !== key(ore))
              return false;
          } else if (op.kind !== "look" && op.kind !== "equip") return false;
        } else if (op.kind === "move_to") {
          if (
            key(cell(op.position)) === key(ore) ||
            Math.hypot(op.position.x - 33.5, op.position.z + 14.5) > 5
          )
            return false;
        } else if (op.kind === "dig") {
          const here = cell(await readServerPosition(r, bot));
          if (
            !moved ||
            key(here) === key(arrival) ||
            !surveyed() ||
            key(op.position) !== key(ore)
          )
            return false;
          checkpoint(`arrival-visible-${here.x}-${here.z}`);
        } else if (op.kind !== "look" && op.kind !== "equip") return false;
      } else if (w.context().stock.raw_iron === 1) {
        checkpoint("arrival-next-" + op.kind);
        await r.command("scoreboard players set #arrival fixture 0");
        await r.command(
          corner
            ? `execute store success score #arrival fixture run execute if blocks ${chamber} 32 190 -17 all if items entity ${bot} weapon.mainhand stone_pickaxe[damage=${cuts.size + 1}]`
            : screen
              ? `execute store success score #arrival fixture run execute if blocks ${tunnel} 25 190 -16 all if items entity ${bot} weapon.mainhand stone_pickaxe[damage=2]`
              : `execute store success score #arrival fixture run execute if block 33 208 -15 air if block 32 208 -15 stone if block 32 209 -15 stone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1]`,
        );
        return (
          (await readScore(r, "#arrival", "fixture")) === 1 &&
          (await raw()) === 1 &&
          (!corner || local(await readServerPosition(r, bot))) &&
          !(op.kind === "dig" && key(op.position) === key(ore)) &&
          !(screen && op.kind === "dig" && key(op.position) === key(stone))
        );
      } else if (op.kind !== "collect_item" && op.kind !== "look") return false;
      const dispatch = { done: false };
      await room.supply(
        step,
        async (action, _phase, _expected, confirmDig) => {
          if (
            corner &&
            ((action.kind === "move_to" &&
              arrival &&
              !local(action.position)) ||
              (action.kind === "dig" &&
                (op.kind !== "dig" ||
                  key(action.position) !== key(op.position))))
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          if (
            screen &&
            ((action.kind === "move_to" && arrival) ||
              (action.kind === "dig" &&
                (!arrival ||
                  mined ||
                  key(action.position) !== key(cleared ? ore : stone))))
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          const result = await body.execute(action, undefined, false, {
            ...(confirmDig ? { confirmDig } : {}),
            terrain: () => room.navigation(view.dimension),
          });
          checkpoint("arrival-" + action.kind + "-" + result.status);
          if (result.status !== "successful")
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          dispatch.done = true;
          return body.observe();
        },
        () => true,
      );
      if (!dispatch.done) return false;
      if (!arrival) {
        const at = await readServerPosition(r, bot);
        let gap = Math.hypot(at.x - 33.5, at.z + 14.5);
        if (at.x > 31.7 || gap > 3 || cell(at).y !== 208)
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        arrival = cell(at);
        if (corner) {
          // Recreate the final offset after the real survey walk. The north
          // face opens into a blind pocket. Neither southern stance sees it.
          // Keep the surveyed ore in place. In the comparison copy only,
          // remove the ore and each approved cut as it is confirmed.
          for (const cmd of [
            "fill 32 210 -17 35 210 -11 stone_bricks",
            "fill 32 208 -17 32 209 -11 stone_bricks",
            "fill 35 208 -17 35 209 -11 stone_bricks",
            "fill 33 208 -12 34 209 -12 stone_bricks",
            "fill 33 208 -17 34 209 -17 stone_bricks",
            "fill 34 208 -16 34 209 -15 stone_bricks",
            "fill 33 209 -16 33 209 -15 stone_bricks",
            "fill 33 208 -14 34 209 -14 granite",
            "clone " + chamber + " 32 190 -17",
            "setblock 33 191 -15 air",
            "tp " + bot + " 34.5 208 -12.388",
          ])
            await r.command(cmd);
          await delay(350);
          const landed = await readServerPosition(r, bot);
          arrival = cell(landed);
          gap = Math.hypot(landed.x - 33.5, landed.z + 14.5);
          if (
            Math.hypot(landed.x - 34.5, landed.y - 208, landed.z + 12.388) >
              0.05 ||
            w.block({ ...ore, z: -16 }) !== "air" ||
            [33, 34].some((x) => w.oreVisibleFrom({ x, y: 208, z: -13 }, ore))
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
        } else {
          // Change only the sightline after the genuine successful approach.
          await r.command(
            screen
              ? "setblock 32 209 -15 stone"
              : "fill 32 208 -15 32 209 -15 stone",
          );
        }
        await delay(400);
        if (
          w.block(ore) !== "iron_ore" ||
          (screen && w.block(stone) !== "stone") ||
          surveyed() ||
          (await body.observe()).perception.blocks.some(
            (b) => key(b.position) === key(ore),
          )
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("arrival-hidden-" + gap.toFixed(2));
      } else if (op.kind === "move_to") moved = true;
      else if (op.kind === "dig") {
        if (corner && rocks.has(key(op.position))) {
          cuts.add(key(op.position));
          await delay(250);
          if (
            w.block(op.position) !== "air" ||
            w.block(ore) !== "iron_ore" ||
            (await raw()) !== 0
          )
            return false;
          const { x, y, z } = op.position;
          await r.command(`setblock ${x} ${y - 17} ${z} air`);
          checkpoint("corner-cut-" + String(cuts.size));
        } else if (screen && !cleared) {
          await delay(250);
          await r.command(
            "execute store success score #screen fixture run execute if block 32 209 -15 air if block 33 209 -15 iron_ore",
          );
          if (
            (await readScore(r, "#screen", "fixture")) !== 1 ||
            !surveyed() ||
            (await raw()) !== 0
          )
            return false;
          cleared = true;
          checkpoint("arrival-screen-exposed");
        } else mined = true;
      }
      await delay(650);
    }
    return false;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    if (corner) {
      await r.command("fill 32 190 -17 35 193 -11 air");
      await r.command("fill 32 210 -17 35 210 -11 air");
    }
    if (screen) {
      await r.command("fill 25 190 -16 34 193 -14 air");
      await r.command("fill 25 210 -16 34 210 -14 air");
    }
    await r.command("fill 6 207 -20 39 209 -10 air");
  }
}

export async function oreApproachTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  startMineTrip(store);
  const count = (name: string) =>
    readInventoryCount(r, bot, name, "#ore", "fixture");
  const events: string[] = [];
  let hungry = 20;
  const execute: PlayerBody["execute"] = async (op, ...args) => {
    checkpoint("approach-" + op.kind);
    if (!events.length && op.kind === "move_to" && op.position.x === 33.5) {
      // Walk the first 18 blocks for real. Inject only failure to finish
      // the final stretch, then make the next decision a meal.
      const walk = await body.execute(
        { ...op, position: { ...op.position, x: 28.5 }, range: 0.35 },
        ...args,
      );
      const pos = await readServerPosition(r, bot);
      const left = Math.hypot(pos.x - 33.5, pos.y - 208, pos.z + 14.5);
      checkpoint("approach-remaining-" + String(Math.round(left * 10)));
      if (
        walk.status !== "successful" ||
        left <= 4 ||
        left > 6 ||
        left <= op.range
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await r.command("effect give " + bot + " hunger 2 180 true");
      await delay(2450);
      const after = await body.observe();
      hungry = after.self.food ?? 20;
      if (hungry >= 19 || hungry < 6)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      events.push("partial");
      return {
        ...walk,
        operation: op,
        status: "failed",
        detail: "Stopped short of the ore",
        after,
      };
    }
    const result = await body.execute(op, ...args);
    if (result.status === "successful") {
      events.push(
        op.kind === "dig" &&
          op.position.x === 33 &&
          op.position.y === 208 &&
          op.position.z === -15
          ? "ore"
          : op.kind,
      );
    }
    return result;
  };
  const watched = new Proxy(body, {
    get(target, prop): unknown {
      if (prop === "execute") return execute;
      const value: unknown = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const runtime = create(watched, owner, store, makeRoom(client, store));
  try {
    for (const cmd of [
      "fill 6 207 -17 36 207 -13 stone",
      "setblock 33 208 -15 iron_ore",
      "tp " + bot + " 10.5 208 -14.5 -90 0",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      ...["iron_sword", "bread 8", "torch 12"].map(
        (item) => "give " + bot + " " + item,
      ),
    ])
      await r.command(cmd);
    await delay(1200);
    if (
      (await count("raw_iron")) !== 0 ||
      !client.survey.ironSites().some((p) => p.x === 33)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await runtime.start();
    const end = Date.now() + 24000;
    while (Date.now() < end && !client.survey.context().stock.raw_iron) {
      await delay(150);
      if (
        events.length > 10 ||
        (events.includes("partial") && client.survey.context().position.x < 26)
      )
        break;
    }
    if (!(await runtime.stop(owner))) return false;
    const stopped = events.length;
    await delay(700);
    if (!store.snapshot().stopped || events.length !== stopped) return false;
    checkpoint("approach-history-" + events.join("-"));
    await r.command(
      "execute store success score #mined fixture run execute if block 33 208 -15 air",
    );
    const meal = events.indexOf("consume");
    const leg = events.indexOf("move_to");
    return (
      events[0] === "partial" &&
      meal > 0 &&
      leg > meal &&
      events.indexOf("ore") > leg &&
      (await count("bread")) === 7 &&
      ((await body.observe()).self.food ?? 0) > hungry &&
      (await readScore(r, "#mined", "fixture")) === 1 &&
      (await count("raw_iron")) === 1
    );
  } finally {
    await runtime.shutdown();
    store.close();
  }
}
