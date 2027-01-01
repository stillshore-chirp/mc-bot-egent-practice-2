import { randomUUID } from "node:crypto";
import {
  travelContact,
  visibleThreats,
} from "../../src/player/field-defense.js";
import type { Execute } from "../../src/control/room.js";
import {
  address,
  initial,
  observe,
  record,
} from "../../src/control/outcomes.js";
import { cell } from "../../src/control/gallery.js";
import { timberStep } from "../../src/control/planning.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type {
  PlayerBody,
  PlayerItemCollectionOutcome,
} from "../../src/minecraft/player-body.js";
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

// Keep the original return, actual movement interrupt and subsequent
// detour in the same life. The obstacle is not removed to clear the path.
export async function timberBlastTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey;
  const work = { x: 30, y: 208, z: 0 };
  const tree = { x: 0, y: 208, z: 0 };
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 1000",
      "fill -14 207 -15 36 207 15 grass_block",
      "fill -14 208 -15 36 211 15 air",
      "setblock 30 208 1 chest",
      "setblock 30 208 -1 crafting_table",

      "clear " + bot,
      "give " + bot + " birch_log 4",
      "scoreboard objectives add losses deathCount",
      "scoreboard players set " + bot + " losses 0",
      "scoreboard objectives add harm minecraft.custom:minecraft.damage_taken",
      "scoreboard players set " + bot + " harm 0",
      "tp " + bot + " -0.5 208 0.5 -90 0",
      "difficulty normal",
    ])
      await r.command(cmd);
    await delay(850);
    const dimension = w.context().dimension;
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { x: 30, y: 226, z: 0 } },
        relay: {
          dimension,
          work,
          entry: { ...work, x: 29 },
          chest: { ...work, z: 1 },
          crafting_table: { ...work, z: -1 },
          placed: ["chest", "crafting_table"],
          visits: 1,
        },
      }),
    );
    const room = makeRoom(client, store);
    // Begin on the return leg, after the logs were picked up. Both
    // inventory and the mob remain under the server's control from here.
    // End an outward leg with no further tree. Use the normal transition
    // to the return leg, without changing the planner's private state.
    await room.supply(
      {
        phase: "採木",
        timber: tree,
        op: { kind: "move_to", position: tree, range: 1 },
      },
      async () => null,
      () => true,
    );
    const wood = () =>
      readInventoryCount(r, bot, "birch_log", "#wood", "fixture");
    if ((await wood()) !== 4) throw new SmokeError("WORLD_FIXTURE_FAILED");
    // The failed outward move defers planning for 500 ms. Wait only
    // during setup, before the creeper and the first return decision.
    if (!room.provisionDue) checkpoint("blast-log-outbound-cooldown");
    for (let i = 0; i < 20 && !room.provisionDue; i++) await delay(50);
    if (!room.provisionDue) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const initial = w.context().health;
    const back = room.provision(await body.observe(), () => false);
    if (!back?.timberReturn || back.op?.kind !== "move_to")
      throw new SmokeError("JOURNEY_INCOMPLETE");
    checkpoint("blast-log-ready");
    await expectRconSuccess(
      r,
      'summon creeper 4.5 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["log_guard"]}',
    );
    await delay(500);
    let interrupted = 0;
    for (let i = 0; i < 9; i++) {
      const v = await body.observe();
      const a = i ? room.provision(v, () => false) : back;
      if (!a || a.op?.kind !== "move_to") return false;
      const leg: { contact?: { id: number }; stopped: boolean } = {
        stopped: false,
      };
      const stop = new AbortController();
      await room.supply(
        a,
        async (op) => {
          const res = await body.execute(op, stop.signal, false, {
            travelContact: travelContact(v, owner, a.contactExit),
            onTravelThreat: (id) => {
              if (leg.contact) return;
              leg.contact = { id };
              if (
                visibleThreats(v, owner).some(
                  (m) => m.id === id && m.name === "creeper",
                )
              )
                interrupted++;
              stop.abort();
            },
          });
          leg.stopped = res.status === "interrupted";
          checkpoint("blast-log-" + res.status);
          return res.status === "successful" ? body.observe() : null;
        },
        () => !leg.contact,
        () => leg.contact ?? false,
      );
      const c = w.context();
      const gap = Math.hypot(c.position.x - 4.5, c.position.z - 0.5);
      checkpoint(`blast-log-gap-${Math.floor(gap)}`);
      if (
        c.health < initial ||
        interrupted !== 1 ||
        (await wood()) !== 4 ||
        (!i && (!leg.contact || !leg.stopped)) ||
        (i > 0 && !!leg.contact)
      )
        return false;
      if (i === 1 && gap <= 6) return false;
      if (i > 1 && Math.hypot(c.position.x - 30.5, c.position.z - 0.5) <= 3) {
        const pos = await readServerPosition(r, bot);
        return (
          Math.hypot(pos.x - 30.5, pos.z - 0.5) <= 3 &&
          Math.abs(pos.y - work.y) < 1 &&
          (await readScore(r, bot, "losses")) === 0 &&
          (await readScore(r, bot, "harm")) === 0
        );
      }
    }
    return false;
  } finally {
    store.close();
    await r.command("kill @e[tag=log_guard]");
  }
}

export async function timberReturnTrial(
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

// Keep the same distant log and position throughout the departure
// decisions before injury, while hungry and after a meal.
export async function hungryTimberTrial(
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

// An inventory increase alone cannot confirm collection of the selected
// entity. Keep the failure even when the server already has the log.
export async function failTimberPickup(
  outcome: PlayerItemCollectionOutcome | undefined,
  count: () => Promise<number>,
  stage = checkpoint,
): Promise<never> {
  const reason = {
    entity_removed: "gone",
    target_unobservable: "unseen",
    invalid_target: "invalid",
    path_failed: "path",
    pickup_out_of_range: "range",
    deadline_expired: "timeout",
    collected: "event",
  } satisfies Record<PlayerItemCollectionOutcome, string>;
  const logs = await count().catch(() => undefined);
  const stock =
    logs === undefined
      ? "unread"
      : logs === 0
        ? "none"
        : logs === 1
          ? "one"
          : "many";
  stage("pickup-" + (outcome ? reason[outcome] : "unknown") + "-" + stock);
  throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
}

// Cross the workshop recheck boundary while the main expedition is paused.
// Seed the completed return only. Movement, the next choice and the cut
// use the same controller and player throughout.
export async function relayFuelTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const work = { x: 0, y: 198, z: 0 };
  const home = { x: -38, y: 218, z: 0 };
  const root = { ...work, x: 21 };
  const inventory = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -5 197 -5 25 197 5 grass_block",
      "fill -5 198 -5 25 204 5 air",
      "setblock 0 198 -1 chest",
      "setblock 0 198 1 crafting_table",
      "setblock 1 198 -1 furnace",
      "setblock 21 198 0 birch_log",
      "setblock 21 199 0 birch_leaves[persistent=true]",
      "tp " + bot + " 0.5 198 0.5 -90 0",
      ...[
        "iron_sword",
        "iron_pickaxe",
        "stone_axe",
        "bread 8",
        "torch 16",
        "raw_iron 33",
        "stick",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(750);
    const c = client.survey.context();
    const experience = initial(c.dimension, Date.now() - 20000);
    experience.depart = 1;
    experience.descended = true;
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        experience,
        relay: {
          dimension: c.dimension,
          work,
          entry: { ...work, x: -1 },
          chest: { ...work, z: -1 },
          crafting_table: { ...work, z: 1 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          furnace: { ...work, x: 1, z: -1 },
        },
      }),
    );
    if (
      (await inventory("raw_iron")) !== 33 ||
      (await inventory("birch_log")) !== 0 ||
      client.survey.block(root) !== "birch_log"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const room = makeRoom(client, store);
    let via = false,
      log = false;
    for (let k = 0; k < 24; k++) {
      const a = room.provision(await body.observe(), () => false);
      const op = a?.op;
      if (!a || !op) throw new SmokeError("JOURNEY_INCOMPLETE");
      checkpoint(
        "relay-fuel-" +
          op.kind +
          (a.timber ? "-tree" : "") +
          "-" +
          String(Math.floor(client.survey.context().position.x)),
      );
      if (via && !log && op.kind === "move_to" && !a.timber)
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, c.dimension, a, "relay-fuel");
      await delay(350);
      const x = client.survey.context().position.x;
      if (!via && op.kind === "move_to" && a.timber && x > 8 && x < 17)
        via = true;
      if (await inventory("birch_log")) log = true;
      if (roomSchema.parse(store.readRoom()).smelting?.ore === "raw_iron")
        break;
    }
    await r.command(
      "execute store success score #fired fixture run execute if block 21 198 0 air if block 21 197 0 grass_block if items block 1 198 -1 container.0 minecraft:raw_iron if block 1 198 -1 furnace[lit=true]",
    );
    const held = await inventory("raw_iron");
    checkpoint("relay-fuel-remaining-" + String(held));
    if (
      !via ||
      !log ||
      held >= 33 ||
      (await readScore(r, "#fired", "fixture")) !== 1
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("relay-fuel-fired");
    return true;
  } finally {
    store.close();
  }
}

export async function localTimberTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode:
    | "contact"
    | "pending"
    | "early"
    | "miss"
    | "split"
    | "standard"
    | "relay"
    | "circuit"
    | "ring"
    | "yard",
) {
  const contact = mode === "contact",
    pending = mode === "pending",
    early = mode === "early",
    miss = mode === "miss",
    ring = mode === "ring",
    circuit = mode === "circuit" || ring,
    relay = mode === "relay" || circuit,
    yard = mode === "yard",
    splitFloor = mode === "split";
  const store = CompanionStore.open(":memory:");
  const home = { x: -26, y: 208, z: -20 };
  const preferred = { x: -20, y: 208, z: -23 };
  const alternate = { x: -14, y: 208, z: -17 };
  const enclosure = async () => {
    await r.command(
      "execute store success score #yard fixture run execute if block -21 208 -19 spruce_fence_gate[open=false,powered=false] if block -21 209 -19 air",
    );
    if ((await readScore(r, "#yard", "fixture")) !== 1) return false;
    for (let x = -29; x <= -21; x++)
      for (let z = -24; z <= -16; z++) {
        if (x === -21 && z === -19) continue;
        if (x !== -29 && x !== -21 && z !== -24 && z !== -16) continue;
        for (const y of [208, 209])
          if (client.survey.block({ x, y, z }) !== "bamboo_fence") return false;
      }
    return true;
  };
  const stock = [
    "stone_axe",
    ...(relay ? [] : ["stone_pickaxe"]),
    "stone_shovel",
    "stone_sword",
    "stone_hoe",
    "bread 10",
    "torch 59",
    ...(relay ? ["cobblestone 3"] : ["stick 10", "raw_iron 22"]),
  ];
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -29 207 -24 -2 207 -16 grass_block",
      ...(yard
        ? [
            "fill -29 208 -24 -21 209 -24 bamboo_fence",
            "fill -29 208 -16 -21 209 -16 bamboo_fence",
            "fill -29 208 -23 -29 209 -17 bamboo_fence",
            "fill -21 208 -23 -21 209 -17 bamboo_fence",
            "setblock -21 209 -19 air",
            "setblock -21 208 -19 spruce_fence_gate[facing=east,open=false]",
          ]
        : []),
      ...(early || relay || contact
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
      ...(relay ? [preferred, alternate] : [{ x: -6, z: -20 }]).flatMap(
        ({ x, z }) => [
          `setblock ${x} 208 ${z} birch_log`,
          `setblock ${x} 209 ${z} birch_leaves[persistent=true]`,
        ],
      ),
      ...(mode === "relay"
        ? ["setblock -14 208 -16 crafting_table", "setblock -15 208 -18 stone"]
        : []),
      ...(yard ? ["cooked_beef 4"] : stock).map(
        (item) => "give " + bot + " " + item,
      ),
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
    if (yard) {
      if (
        !(await enclosure()) ||
        key(cell(c.position)) !== key(home) ||
        c.stock.cooked_beef !== 4 ||
        Object.keys(c.stock).length !== 1 ||
        client.survey.block({ x: -6, y: 208, z: -20 }) !== "birch_log"
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("timber-yard-closed");
    }
    if (splitFloor && (c.position.y !== 210 || c.health !== 20))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const experience = initial(c.dimension, relay ? now - 20000 : now);
    if (relay) {
      // Only the previous shuttle is replayed. Derive its preferred waypoint
      // from this forest without dispatching or selecting a replacement.
      const route = timberStep(client.survey, c, "採木", () => true, home);
      if (
        route?.op?.kind !== "move_to" ||
        !route.timber ||
        key(route.timber) !== key(preferred) ||
        c.stock.stick ||
        Object.keys(c.stock).some((item) =>
          /_(pickaxe|log|planks)$/u.test(item),
        )
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const reading = observe(c, await body.observe());
      const outbound = address("timber", route.op.position);
      // Compare two different shuttles (ABAB CDCD) with one longer
      // circuit (ABCD ABCD) before the next live route selection.
      const stops = [
        outbound,
        "timber/-27/208/-17",
        "timber/-25/208/-22",
        "timber/-27/208/-19",
      ];
      for (let i = 0; i < (circuit ? 8 : 4); i++) {
        const reached = circuit || i % 2 === 0;
        const at = now - 20000 + i * (circuit ? 2400 : 5000);
        record(
          experience,
          randomUUID(),
          ring
            ? (stops[i % stops.length] ?? "")
            : circuit
              ? (stops[(i < 4 ? 0 : 2) + (i % 2)] ?? "")
              : reached
                ? outbound
                : "timber-relay/-26/154/-20",
          "move_to",
          reading,
          reached ? reading : undefined,
          reached,
          at,
          at + 1000,
        );
      }
      checkpoint(
        experience.supply?.hold === outbound
          ? "timber-relay-held"
          : "timber-relay-unheld",
      );
    }
    if (!yard) experience.alarm = "鉄の工程が15分停滞";
    if (!early && !relay && !yard)
      experience.side = {
        since: now - 200000,
        until: now - 10000,
        reason: "照明",
        steps: 10,
      };
    store.writeRoom(
      roomSchema.parse({
        // Keep the broken floor and the route comparison free of optional
        // pillars and lighting work. Movement and tree selection stay live.
        ...(splitFloor || relay || contact ? { locks: ["place"] } : {}),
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
        expedition: yard
          ? undefined
          : {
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
    if (!relay && !yard) {
      trip.resumeWorkshop(c, home, home);
      trip.recordResult(
        { survey: home, phase: "return", returning: true },
        true,
      );
    }
    let crossed = false;
    let checkedRoute = false;
    const fault = { injected: false };
    for (let i = 0; i < (miss || contact ? 12 : 6); i++) {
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
      if (contact && a?.timberReturn && op?.kind === "move_to") {
        if (fault.injected || client.survey.context().stock.birch_log)
          throw new SmokeError("JOURNEY_INCOMPLETE");
        let active = true;
        const current = () => active;
        // Inject only dispatch cancellation by defense. The interrupted
        // return and the next choice both come from the live planner.
        await room.supply(
          a,
          async () => {
            active = false;
            fault.injected = true;
            return null;
          },
          current,
          () => true,
        );
        if (current()) throw new SmokeError("WORLD_FIXTURE_FAILED");
        await r.command("setblock -5 208 -17 birch_log");
        await r.command("setblock -5 209 -17 birch_leaves[persistent=true]");
        checkpoint("empty-return-contact");
        await delay(500);
        continue;
      }
      if (relay && !checkedRoute && op?.kind !== "equip") {
        checkedRoute = true;
        const switched =
          op?.kind === "move_to" &&
          a?.timber &&
          key(a.timber) === key(alternate);
        checkpoint(
          switched
            ? "timber-relay-switched"
            : a?.timber && key(a.timber) === key(preferred)
              ? "timber-relay-repeat"
              : "timber-relay-other",
        );
        if (!switched) throw new SmokeError("JOURNEY_INCOMPLETE");
      }
      if (
        !a ||
        !op ||
        (op.kind !== "move_to" &&
          op.kind !== "equip" &&
          op.kind !== "dig" &&
          op.kind !== "collect_item") ||
        (op.kind === "move_to" && (!a.timber || op.position.x < home.x + 1)) ||
        (op.kind === "dig" &&
          (a.expectedBlock !== "birch_log" ||
            (relay ? key(op.position) !== key(alternate) : !crossed)))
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
          const result = await body.execute(operation, undefined, !yard, {
            ...(yard && operation.kind === "move_to"
              ? {
                  terrain: () => room.navigation(c.dimension),
                  securePassage: (position: Point) =>
                    room.permits(
                      { kind: "use", target: { kind: "block", position } },
                      c.dimension,
                    ),
                }
              : {}),
            ...(guard ? { confirmDig: guard } : {}),
            ...(water ? { timberWater: water } : {}),
          });
          if (
            result.status !== "successful" &&
            operation.kind === "collect_item"
          )
            return failTimberPickup(result.itemCollectionOutcome, () =>
              readInventoryCount(r, bot, "birch_log", "#logs", "fixture"),
            );
          if (result.status !== "successful")
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          return body.observe();
        },
        () => true,
      );
      await delay(fault.injected ? 750 : 450);
      if (
        contact &&
        !fault.injected &&
        op.kind === "move_to" &&
        a.timber &&
        client.survey.context().position.x - home.x > 16
      ) {
        await r.command("setblock -6 208 -20 air");
        await delay(450);
        checkpoint("timber-target-lost");
      }
      crossed ||= client.survey.context().position.x - home.x > 16;
      if (client.survey.context().stock.birch_log) break;
    }
    if (relay) {
      const held = (item: string) =>
        readInventoryCount(r, bot, item, "#logs", "fixture");
      await r.command(
        "execute store success score #localTree fixture run execute if block -20 208 -23 birch_log if block -14 208 -17 air",
      );
      if (
        !checkedRoute ||
        (await readScore(r, "#localTree", "fixture")) !== 1 ||
        (await held("birch_log")) !== 1 ||
        (await held("birch_planks")) !== 0
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const work = room.provision(await body.observe(), () => false);
      checkpoint("timber-relay-process-" + (work?.op?.kind ?? "idle"));
      if (work?.op?.kind !== "craft" || work.op.item !== "birch_planks")
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, c.dimension, work, "relay-boards");
      await delay(500);
      if ((await held("birch_log")) !== 0 || (await held("birch_planks")) !== 4)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("timber-relay-processed");
      if (mode !== "relay") return;
      // The expedition also needs a portable bench. Let the planner choose
      // how to spend the four boards, then exercise the recovered tool.
      for (const item of ["stick", "stone_pickaxe"]) {
        const next = room.provision(await body.observe(), () => false);
        if (next?.op?.kind !== "craft" || next.op.item !== item)
          throw new SmokeError("JOURNEY_INCOMPLETE");
        await executeRepairStep(room, body, c.dimension, next, "relay-tool");
        await delay(500);
      }
      if (
        (await held("stone_pickaxe")) !== 1 ||
        (await held("cobblestone")) !== 0 ||
        (await held("birch_planks")) !== 2
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("relay-pick-confirmed");
      const equip = await body.execute({
        kind: "equip",
        item: "stone_pickaxe",
        destination: "hand",
      });
      if (
        equip.status !== "successful" ||
        equip.after?.self.equipment.hand?.name !== "stone_pickaxe"
      )
        throw new SmokeError("JOURNEY_INCOMPLETE");
      const cut = await body.execute({
        kind: "dig",
        position: { x: -15, y: 208, z: -18 },
      });
      await r.command(
        "execute store success score #cut fixture run execute if block -15 208 -18 air if block -14 208 -16 crafting_table",
      );
      if (
        cut.status !== "successful" ||
        (await readScore(r, "#cut", "fixture")) !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("relay-pick-used");
      return;
    }
    await r.command("scoreboard players set #localTree fixture 0");
    await r.command(
      contact
        ? "execute if block -6 208 -20 air if block -5 208 -17 air run scoreboard players set #localTree fixture 1"
        : miss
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
      ((miss || contact) && !fault.injected) ||
      !crossed ||
      (await readScore(r, "#localTree", "fixture")) !== 1 ||
      (await readInventoryCount(r, bot, "birch_log", "#logs", "fixture")) !==
        1 ||
      (yard
        ? !(await enclosure()) || (await readServerPosition(r, bot)).x <= -10
        : (await readInventoryCount(r, bot, "torch", "#lit", "fixture")) !== 59)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    if (contact) checkpoint("empty-return-recovered");
    if (yard) checkpoint("timber-yard-log-and-closed-gate");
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

// A tall spruce saves the stump for climbing. Its first cut is hidden
// from every side, with an unobstructed second tree in the same survey.
export async function spruceScreenTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const root = { x: 2, y: 208, z: -17 };
  const first = { ...root, y: 209 };
  const screen = { ...first, x: 1 };
  const exposed = () => w.visibleFloor({ ...first, y: 210 });
  const logs = () =>
    readInventoryCount(r, bot, "spruce_log", "#spruce", "fixture");
  const check = async (conditions: string) => {
    await r.command(
      "execute store success score #trees fixture run execute " + conditions,
    );
    return (await readScore(r, "#trees", "fixture")) === 1;
  };
  const intact =
    "if block 3 209 -17 spruce_leaves if block 2 209 -18 spruce_leaves " +
    "if block 2 209 -16 spruce_leaves if block 2 215 -17 spruce_leaves " +
    "if block -7 208 -17 birch_log if block -7 211 -17 birch_log " +
    "if block -7 212 -17 birch_leaves";
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -10 207 -22 7 207 -12 grass_block",
      "fill -10 208 -22 7 216 -12 air",
      "setblock 2 207 -17 dirt",
      "fill 2 208 -17 2 214 -17 spruce_log",
      "fill 1 215 -18 3 215 -16 spruce_leaves",
      "setblock 1 209 -17 spruce_leaves",
      "setblock 3 209 -17 spruce_leaves",
      "setblock 2 209 -18 spruce_leaves",
      "setblock 2 209 -16 spruce_leaves",
      "setblock 1 208 -17 snow[layers=1]",
      "setblock 2 208 -18 snow[layers=1]",
      "fill -7 208 -17 -7 211 -17 birch_log",
      "fill -8 212 -18 -6 212 -16 birch_leaves",
      "setblock -2 208 -20 furnace",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with iron_axe",
      ...[
        "iron_pickaxe",
        "iron_sword",
        "iron_shovel",
        "bread 12",
        "torch 32",
        "raw_iron 25",
      ].map((item) => "give " + bot + " " + item),
      "tp " + bot + " 0.0 208 -16.5 -90 0",
    ])
      await r.command(cmd);
    await delay(850);
    const room = makeRoom(client, store);
    const next = async () => room.provision(await body.observe(), () => false);
    if (
      exposed() ||
      !w.visibleFloor({ ...screen, y: 210 }) ||
      (await logs()) !== 0 ||
      !(await check(
        intact +
          " if block 1 208 -17 snow if block 1 209 -17 spruce_leaves" +
          " if block 2 208 -17 spruce_log if block 2 209 -17 spruce_log" +
          " if block 2 214 -17 spruce_log",
      ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let cuts = 0;
    for (let i = 0; i < 12; i++) {
      const step = await next();
      const op = step?.op;
      checkpoint(
        "spruce-" +
          (op?.kind === "equip" ? "equip-" + op.item : (op?.kind ?? "idle")),
      );
      if (!step || !op) return false;
      if (cuts < 2 && op.kind !== "dig" && op.kind !== "equip") return false;
      if (op.kind === "dig") {
        const p = op.position;
        if (
          (cuts === 0 && key(p) !== key(screen)) ||
          (cuts === 1 && key(p) !== key(first)) ||
          (cuts > 0 && (p.x !== root.x || p.z !== root.z || p.y <= root.y)) ||
          step.expectedBlock !== (cuts ? "spruce_log" : "spruce_leaves")
        )
          return false;
      } else if (
        op.kind !== "collect_item" &&
        op.kind !== "move_to" &&
        op.kind !== "equip"
      )
        return false;
      await room.supply(
        step,
        async (action, _phase, expected, guard) => {
          if (action.kind === "dig") {
            const p = action.position;
            if (!guard || w.block(p) !== expected)
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const result = await body.execute(
            action,
            undefined,
            action.kind === "dig",
            guard ? { confirmDig: guard } : undefined,
          );
          if (result.status !== "successful") {
            if (action.kind === "collect_item") return null;
            throw new SmokeError("JOURNEY_INCOMPLETE");
          }
          if (action.kind === "dig") cuts++;
          return body.observe();
        },
        () => true,
      );
      await delay(650);
      if (cuts === 1) {
        if (
          !exposed() ||
          !(await check("if block 1 209 -17 air if block 2 209 -17 spruce_log"))
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("spruce-exposed");
      }
      const held = await logs();
      if (cuts < 2 || !held) continue;
      const follow = await next();
      checkpoint(`spruce-held-${held}-next-${follow?.op?.kind ?? "idle"}`);
      return (
        !!follow?.op &&
        w.context().stock.spruce_log === held &&
        (await check(
          intact +
            " if block 1 209 -17 air if block 2 209 -17 air if block 2 208 -17 spruce_log",
        ))
      );
    }
    return false;
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("kill @e[type=item,x=-10,y=207,z=-22,dx=18,dy=10,dz=11]");
    await r.command("fill -10 207 -22 7 216 -12 air");
  }
}

// Keep growth and random leaf drops out of this probe. The second sapling
// remains available both when work resumes and when the same site is revisited.
export async function replantTreeTrial(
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

export async function forestTrial(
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
