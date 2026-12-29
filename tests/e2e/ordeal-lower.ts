import { cell } from "../../src/control/gallery.js";
import type { RepairWork } from "../../src/control/repair.js";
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
import { checkpoint, executeRepairStep, makeRoom } from "./ordeal-shared.js";

// Two isolated raised edges and an empty patch. The first edge becomes
// obstructed on approach. Follow the real second trip through construction.
export async function soilTripTrial(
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

export async function yardTrial(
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
export async function highWindowTrial(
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
export async function repairSupplyTrial(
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
export async function repairOakTrial(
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

export async function ironSupportTrial(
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

// Two remembered repairs, one directly under an intact walking surface.
// Movement to its X/Z is possible but there is no way down. The controller
// must leave that entry pending and actually fill the other opening.
export async function lowerTrial(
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

// Keep every repair waypoint under the controller's control. The only
// connection to the lower terrace is the flight beyond the iron door.
export async function lowerWindowTrial(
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
