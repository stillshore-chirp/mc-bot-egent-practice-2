import { initial as initialExperience } from "../../src/control/outcomes.js";
import { relayStep, residence } from "../../src/control/relay.js";
import { Stores, type Trip } from "../../src/control/storage.js";
import type { Execute } from "../../src/control/room.js";
import { storageStage } from "./storage-diagnostic.js";
import { setTimeout as delay } from "node:timers/promises";
import { key } from "../../src/minecraft/survey.js";
import type { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
import { ConnectionManager } from "../../src/minecraft/connection-manager.js";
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
  type Create,
  checkpoint,
  executeRepairStep,
  makeRoom,
} from "./ordeal-shared.js";

// A real surface pantry is a valid fallback when the pack is empty.
// Compare the same workshop with three meals, one short of the target.
export async function relayMealsTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const work = { x: 0, y: 26, z: -18 };
  const home = { ...work, x: 4, y: 80 };
  const chest = { ...work, z: -17 };
  const face = { ...work, x: -1, y: 27 };
  const pantry = async () => {
    await r.command(
      "execute store result score #pantry fixture run execute if items block 4 80 -18 container.* minecraft:cooked_beef",
    );
    return readScore(r, "#pantry", "fixture");
  };
  for (const cmd of [
    "difficulty peaceful",
    "time set 3000",
    "setblock -2 70 3 air",
    "fill 3 79 -19 5 79 -17 stone",
    "fill 3 80 -19 5 82 -17 air",
    "setblock 4 80 -18 chest",
    "setblock 4 80 -19 crafting_table",
    "item replace block 4 80 -18 container.0 with cooked_beef 12",
    "fill -3 24 -20 4 29 -16 stone",
    "fill 0 26 -18 3 28 -18 air",
    "fill 0 27 -19 1 28 -17 air",
    "setblock 0 26 -18 torch",
    "setblock 0 26 -17 chest",
    "setblock 0 26 -19 crafting_table",
    "setblock 1 26 -17 furnace",
    "clear " + bot,
    "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
    "give " + bot + " stone_pickaxe",
    "give " + bot + " torch 8",
    "tp " + bot + " 0.5 26 -17.5 90 0",
  ])
    await r.command(cmd);
  await delay(900);
  const w = client.survey;
  for (const meals of [0, 3]) {
    const store = CompanionStore.open(":memory:");
    try {
      if (meals) {
        await r.command("give " + bot + " cooked_beef 3");
        await delay(450);
      }
      const c = w.context();
      const { dimension } = c;
      const at = Date.now();
      const experience = initialExperience(dimension, at - 60000);
      experience.depart = at - 60000;
      experience.descended = true;
      store.writeRoom(
        roomSchema.parse({
          landmarks: { home },
          experience,
          storageMemory: [
            {
              position: home,
              dimension,
              at,
              stock: { cooked_beef: 12 },
              space: {},
            },
            { position: chest, dimension, at, stock: {}, space: {} },
          ],
          relay: {
            dimension,
            work,
            entry: { ...work, x: 1 },
            chest,
            crafting_table: { ...work, z: -19 },
            furnace: { ...chest, x: 1 },
            placed: ["chest", "crafting_table"],
            visits: 1,
            stay: { depart: experience.depart, probes: 0 },
            cache: { at, stock: {} },
          },
        }),
      );
      const room = makeRoom(client, store);
      const pos = await readServerPosition(r, bot);
      if (
        !residence(roomSchema.parse(store.readRoom()), w, c)?.stay ||
        c.health !== 20 ||
        c.food !== 20 ||
        c.stock.stone_pickaxe !== 2 ||
        c.stock.torch !== 8 ||
        (c.stock.cooked_beef ?? 0) !== meals ||
        Math.hypot(pos.x - 0.5, pos.y - 26, pos.z + 17.5) > 0.1 ||
        w.block(home) !== "chest" ||
        (await pantry()) !== 12 ||
        w.block(face) !== "stone" ||
        !w.visibleFloor({ ...face, y: 28 })
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint(`relay-meals-${meals}-${op?.kind ?? "idle"}`);
      if (
        op?.kind === "move_to" &&
        step?.storage &&
        key(step.storage.position) === key(home) &&
        step.take?.item === "cooked_beef"
      ) {
        checkpoint(`relay-meals-pantry-${step.take.count}`);
        if (meals) return false;
        continue;
      }
      if (
        !meals ||
        !step ||
        op?.kind !== "dig" ||
        key(op.position) !== key(face)
      )
        return false;
      await room.supply(
        step,
        async (action, _phase, _expected, guard) => {
          const result = await body.execute(action, undefined, false, {
            ...(guard ? { confirmDig: guard } : {}),
          });
          checkpoint("relay-meals-cut-" + result.status);
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(400);
      await r.command(
        `execute store success score #mealCut fixture run execute if block -1 27 -18 air if block 0 25 -18 stone if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1]`,
      );
      if (
        (await readScore(r, "#mealCut", "fixture")) !== 1 ||
        (await pantry()) !== 12 ||
        (await readInventoryCount(
          r,
          bot,
          "cooked_beef",
          "#food",
          "fixture",
        )) !== 3
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("relay-meals-mined");
      // Separate arrival control: no travel is credited here. The chest
      // contains fewer steaks than the remembered stock; pack only what
      // actually exists, not the one-item deficit or the cached count.
      await r.command(
        "item replace block 4 80 -18 container.0 with cooked_beef 7",
      );
      await r.command("tp " + bot + " 3.5 80 -17.5 -90 25");
      await delay(750);
      const arrival = makeRoom(client, store);
      const load = arrival.provision(await body.observe(), () => false);
      checkpoint("relay-meals-surface-" + (load?.op?.kind ?? "idle"));
      if (
        load?.op?.kind !== "open_window" ||
        !load.storage ||
        key(load.storage.position) !== key(home) ||
        load.take?.item !== "cooked_beef" ||
        load.take.count !== 9 ||
        (await pantry()) !== 7
      )
        return false;
      await executeRepairStep(arrival, body, dimension, load, "relay-meals");
      if (
        (await pantry()) !== 0 ||
        (await readInventoryCount(
          r,
          bot,
          "cooked_beef",
          "#food",
          "fixture",
        )) !== 10
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("relay-meals-packed-7");
      return true;
    } finally {
      store.close();
    }
  }
  return false;
}

// Resume from the chest lid after making torches. The last visit is
// remembered, but the new expedition has not started yet.
export async function relayRekitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  arrived = false,
) {
  const store = CompanionStore.open(":memory:");
  const work = { x: 0, y: 208, z: 0 };
  const chest = { ...work, z: 1 };
  const table = { ...work, z: -1 };
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#kit", "fixture");
  const stored = async () => {
    await r.command(
      "execute store result score #stone fixture run execute if items block 0 208 1 container.* minecraft:cobblestone",
    );
    return readScore(r, "#stone", "fixture");
  };
  try {
    for (const cmd of [
      "time set 3000",
      "fill -4 207 -3 6 207 3 granite",
      "setblock 0 208 0 torch",
      "setblock 0 208 1 chest",
      "setblock 0 208 -1 crafting_table",
      "setblock 1 208 1 furnace",
      ...(arrived
        ? [
            "setblock 1 207 0 air",
            "setblock 1 208 0 cobblestone",
            "setblock 0 209 1 chest",
            "setblock -1 209 0 stone",
          ]
        : []),
      ...Array.from(
        { length: 17 },
        (_, i) =>
          `item replace block 0 208 1 container.${i} with cobblestone ${i < 16 ? 64 : 46}`,
      ),
      "clear " + bot,
      "tp " + bot + (arrived ? " 0.38 208 0.5 90 0" : " 0.5 209.1 1.5 180 45"),
      ...(arrived
        ? ["stick 3", "spruce_log 3", "wooden_pickaxe", "torch 8", "raw_iron 8"]
        : ["stick 2", "spruce_log 2", "cooked_beef 3", "torch 8"]
      ).map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(900);
    const w = client.survey;
    const c = w.context();
    const { dimension } = c;
    const at = Date.now();
    const stock = { cobblestone: 1070 };
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { ...work, y: 262 } },
        experience: arrived
          ? {
              ...initialExperience(dimension, at),
              depart: at - 30000,
              descended: true,
            }
          : initialExperience(dimension, at),
        extraChests: arrived
          ? [{ dimension, anchor: chest, position: { ...chest, y: 209 } }]
          : [],
        storageMemory: [
          { dimension, position: chest, at, stock, space: {} },
          ...(arrived
            ? [
                {
                  dimension,
                  position: { ...chest, y: 209 },
                  at,
                  stock: {},
                  space: {},
                },
              ]
            : []),
        ],
        relay: {
          dimension,
          work,
          entry: { ...work, x: 1 },
          chest,
          crafting_table: table,
          furnace: { ...chest, x: 1 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          stay: { depart: at - 60000, probes: 0 },
          cache: { at, stock },
        },
      }),
    );
    const room = makeRoom(client, store);
    const state = roomSchema.parse(store.readRoom());
    const site = residence(state, w, c);
    const start = await readServerPosition(r, bot);
    if (
      !site?.stay ||
      site.cache?.stock.cobblestone !== 1070 ||
      !!state.experience?.depart !== arrived ||
      w.block(table) !== "crafting_table" ||
      (arrived
        ? Math.hypot(start.x - 0.38, start.y - 208, start.z - 0.5) > 0.05 ||
          w.block(site.entry) !== "cobblestone" ||
          w.block({ ...chest, y: 209 }) !== "chest" ||
          c.stock.wooden_pickaxe !== 1 ||
          c.stock.raw_iron !== 8 ||
          c.stock.stick !== 3 ||
          c.stock.spruce_log !== 3
        : Math.hypot(start.x - 0.5, start.y - 208.875, start.z - 1.5) > 0.05 ||
          Object.keys(c.stock).length !== 4 ||
          c.stock.spruce_log !== 2 ||
          c.stock.cooked_beef !== 3 ||
          c.stock.stick !== 2) ||
      c.stock.torch !== 8 ||
      (await stored()) !== 1070
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint(arrived ? "relay-rekit-raised-entry" : "relay-rekit-on-chest");
    let supplied = false;
    for (let i = 0; i < 6; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("relay-rekit-" + (op?.kind ?? "idle"));
      if (!step || !op) return false;
      if (op.kind === "move_to") {
        if (arrived) return false;
        const { x, y, z } = op.position;
        if (Math.hypot(x - 0.5, y - 208, z - 0.5) > 3) {
          checkpoint("relay-rekit-away");
          return false;
        }
      } else if (op.kind === "open_window") {
        if (
          supplied ||
          op.target.kind !== "block" ||
          key(op.target.position) !== key(chest)
        )
          return false;
      } else if (op.kind === "craft") {
        if (!supplied || op.item !== "stone_pickaxe") return false;
      } else if (op.kind !== "equip" && op.kind !== "look") return false;
      await executeRepairStep(room, body, dimension, step, "relay-rekit");
      if (op.kind === "open_window") {
        if (
          (await stored()) !== 1067 ||
          (await held("cobblestone")) !== 3 ||
          (await held("stick")) !== (arrived ? 3 : 2)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        supplied = true;
        checkpoint("relay-rekit-withdrew-3");
      }
      if (op.kind === "craft") {
        const end = await readServerPosition(r, bot);
        if (
          Math.hypot(end.x - 0.5, end.y - 208, end.z - 0.5) > 3 ||
          (await stored()) !== 1067 ||
          (await held("stone_pickaxe")) !== 1 ||
          (await held("cobblestone")) !== 0 ||
          (await held("stick")) !== (arrived ? 1 : 0) ||
          (await held("torch")) !== 8 ||
          (await held("spruce_log")) !== (arrived ? 3 : 2)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("relay-rekit-crafted");
        if (!arrived) return true;
        // Reveal a vein only after the player has prepared the tool.
        await r.command("setblock -1 209 0 iron_ore");
        await delay(350);
        for (let turn = 0; turn < 3; turn++) {
          const next = room.provision(await body.observe(), () => false);
          const action = next?.op;
          checkpoint("relay-resume-" + (action?.kind ?? "idle"));
          if (!next || !action) return false;
          if (action.kind === "equip" && action.item === "stone_pickaxe") {
            await executeRepairStep(
              room,
              body,
              dimension,
              next,
              "relay-resume",
            );
            continue;
          }
          if (
            action.kind !== "dig" ||
            key(action.position) !== key({ x: -1, y: 209, z: 0 })
          )
            return false;
          await executeRepairStep(room, body, dimension, next, "relay-resume");
          await r.command(
            "execute store success score #ore fixture run execute if block -1 209 0 air if block 1 208 0 cobblestone if items entity " +
              bot +
              " weapon.mainhand minecraft:stone_pickaxe",
          );
          if ((await readScore(r, "#ore", "fixture")) !== 1) return false;
          checkpoint("relay-resume-cut");
          return true;
        }
        return false;
      }
    }
    return false;
  } finally {
    store.close();
  }
}

// The pick alone leaves both ingredient stacks. Either stow snowballs
// or, at a full relay, make four torches so the pick uses the last sticks.
export async function pickaxeSpaceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  packed = false,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 208, z: 5 };
  const scenario = packed ? "packed-bench" : "pickaxe-space";
  // The normal craft turns toward the bench. Keep the face in that view.
  const ore = { ...home, x: -1, z: packed ? 3 : 5 };
  const table = packed ? "0 208 3" : "1 208 4";
  const iron = packed ? 58 : 61;
  const sticks = packed ? 3 : 5;
  const count = (item: string) =>
    readInventoryCount(r, bot, item, "#pack", "fixture");
  const bag = async () =>
    (await body.observe()).self.inventory.filter(
      (i) => i.slot >= 9 && i.slot < 45,
    );
  const snowInBox = async () => {
    await r.command("scoreboard players set #snow fixture 0");
    await r.command(
      "execute store result score #snow fixture run execute if items block 0 208 5 container.* minecraft:snowball",
    );
    return readScore(r, "#snow", "fixture");
  };
  const fullBox = async () => {
    await r.command("scoreboard players set #bricks fixture 0");
    await r.command(
      "execute store result score #bricks fixture run execute if items block 0 208 5 container.* minecraft:stone_bricks",
    );
    return (await readScore(r, "#bricks", "fixture")) === 27 * 64;
  };
  try {
    for (const cmd of [
      "time set 3000",
      "fill -4 207 -1 4 207 7 stone",
      "setblock 0 208 5 chest",
      "setblock " + table + " crafting_table",
      ...(packed
        ? Array.from(
            { length: 27 },
            (_, i) =>
              `item replace block 0 208 5 container.${i} with stone_bricks 64`,
          )
        : []),
      "setblock 2 208 2 torch",
      "setblock 3 208 4 red_bed[part=foot,facing=south]",
      "setblock 3 208 5 red_bed[part=head,facing=south]",
      `setblock -1 208 ${ore.z} iron_ore`,
      "tp " + bot + (packed ? " 0.5 208 4.5 0 50" : " 0.5 208 2.5 0 18"),
      "clear " + bot,
      ...[
        "armor.head with iron_helmet",
        "armor.chest with iron_chestplate",
        "armor.legs with iron_leggings",
        "armor.feet with iron_boots",
        "weapon.offhand with shield",
      ].map((slot) => `item replace entity ${bot} ${slot}`),
      ...[
        "iron_sword",
        "iron_shovel",
        "iron_axe",
        "iron_hoe",
        "bread 12",
        packed ? "torch 134" : "torch 128",
        "iron_ingot " + String(iron),
        "stick " + String(sticks),
        "spruce_log 4",
        "spruce_planks 12",
        "raw_iron 12",
        "cobblestone 32",
        "dirt 32",
        "cobbled_deepslate 12",
        packed ? "coal 52" : "charcoal 16",
        "crafting_table",
        "saddle",
        "leather",
        "water_bucket",
        "bucket",
        "lava_bucket",
        "bow",
        "arrow 32",
        "shears",
        "flint_and_steel",
        "ladder 12",
        "oak_boat",
        "compass",
        "clock",
        ...(packed ? [] : ["book"]),
        "cooked_beef 8",
        "spyglass",
        "snowball 35",
      ].map((item) => `give ${bot} ${item}`),
    ])
      await r.command(cmd);
    await delay(750);
    if (packed) {
      const now = Date.now();
      store.writeRoom(
        roomSchema.parse({
          landmarks: { home: { x: 0, y: 262, z: 5 } },
          relay: {
            dimension: client.survey.context().dimension,
            work: { ...home, z: 4 },
            entry: { ...home, x: 2, z: 4 },
            chest: home,
            crafting_table: { ...home, z: 3 },
            placed: ["chest", "crafting_table"],
            visits: 1,
            stay: { depart: now - 60000, probes: 0 },
            cache: { at: now, stock: { stone_bricks: 27 * 64 } },
          },
        }),
      );
    }
    const room = makeRoom(client, store);
    if (!packed) room.rememberLandmarks({ home });
    const opened = await body.execute({
      kind: "open_window",
      target: { kind: "block", position: home },
    });
    checkpoint(scenario + "-open-" + opened.status);
    if (opened.status !== "successful")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    room.noteInspection(home, await body.observe());
    if ((await body.execute({ kind: "window_close" })).status !== "successful")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const initial = await bag();
    if (
      initial.length !== 36 ||
      !roomSchema
        .parse(store.readRoom())
        .storageMemory?.some(
          (m) =>
            key(m.position) === key(home) && m.space.bow === (packed ? 0 : 27),
        ) ||
      initial.filter((i) => i.name === "snowball").length !== 3 ||
      initial.some((i) => i.name.endsWith("_pickaxe")) ||
      client.survey.block(ore) !== "iron_ore" ||
      (await count("iron_ingot")) !== iron ||
      (await count("stick")) !== sticks ||
      (packed &&
        (!(await fullBox()) ||
          (await count("coal")) !== 52 ||
          (await count("torch")) !== 134 ||
          initial.filter((i) => i.name === "torch").length !== 3)) ||
      (await count("snowball")) !== 35 ||
      (await snowInBox()) !== 0
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint(scenario + "-full");
    let lit = false;
    let deposited = 0;
    let crafted = false;
    for (let i = 0; i < 10; i++) {
      const view = await body.observe();
      const step = room.provision(view, () => false);
      const op = step?.op;
      checkpoint(scenario + "-" + (op?.kind ?? "idle"));
      if (
        packed
          ? !crafted && op?.kind !== "craft"
          : !deposited && op?.kind !== "open_window"
      ) {
        if (
          room.decisions[0]?.checks.some(
            (q) => q.blocked && q.detail === "製作後に完成品を持てる空きがない",
          )
        )
          checkpoint(scenario + "-rejected");
        return false;
      }
      if (!step || !op) return false;
      if (op.kind === "open_window") {
        if (
          packed ||
          op.target.kind !== "block" ||
          key(op.target.position) !== key(home)
        )
          return false;
      } else if (op.kind === "craft") {
        if (crafted || op.item !== (packed && !lit ? "torch" : "iron_pickaxe"))
          return false;
      } else if (op.kind === "dig") {
        if (
          !crafted ||
          key(op.position) !== key(ore) ||
          view.self.equipment.hand?.name !== "iron_pickaxe"
        )
          return false;
      } else if (op.kind === "move_to") {
        const { x, y, z } = op.position;
        checkpoint(
          scenario +
            "-walk-" +
            (/羊|毛|寝床/.test(step.phase)
              ? "bed"
              : /牛|繁殖|群れ/.test(step.phase)
                ? "herd"
                : /原木|伐採/.test(step.phase)
                  ? "wood"
                  : "other"),
        );
        if (Math.hypot(x - home.x, y - home.y, z - home.z) > 5) return false;
      } else if (op.kind !== "equip" && op.kind !== "look") return false;
      const run: Execute = async (action, _phase, _expected, confirmDig) => {
        if (
          action.kind === "window_transfer" &&
          (packed ||
            action.direction !== "inventory_to_window" ||
            action.item !== "snowball")
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        const aim =
          action.kind === "open_window" && action.target.kind === "block"
            ? action.target.position
            : action.kind === "dig"
              ? action.position
              : undefined;
        if (aim) {
          const look = await body.execute({
            kind: "look",
            target: { x: aim.x + 0.5, y: aim.y + 0.5, z: aim.z + 0.5 },
          });
          if (look.status !== "successful")
            throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        const result = await body.execute(
          action,
          undefined,
          false,
          confirmDig ? { confirmDig } : undefined,
        );
        if (result.status !== "successful")
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        return body.observe();
      };
      await room.supply(step, run, () => true);
      await delay(350);
      if (op.kind === "open_window") {
        const moved = await snowInBox();
        const used = (await bag()).length;
        checkpoint(`pickaxe-space-deposited-${moved}-used-${used}`);
        if (
          moved <= deposited ||
          moved + (await count("snowball")) !== 35 ||
          (!crafted && used >= 36)
        )
          return false;
        deposited = moved;
      } else if (op.kind === "craft" && op.item === "torch") {
        if (
          (await count("torch")) !== 138 ||
          (await count("coal")) !== 51 ||
          (await count("stick")) !== 2 ||
          (await count("iron_ingot")) !== iron ||
          (await bag()).length !== 36
        )
          return false;
        lit = true;
        checkpoint("packed-bench-torches");
      } else if (op.kind === "craft") {
        if (
          (await count("iron_pickaxe")) !== 1 ||
          (await count("iron_ingot")) !== iron - 3 ||
          (await count("stick")) !== (packed ? 0 : 3) ||
          (packed && (!lit || (await bag()).length !== 36)) ||
          (await count("spruce_log")) !== 4 ||
          (await count("spruce_planks")) !== 12
        )
          return false;
        crafted = true;
        checkpoint(scenario + "-crafted");
      } else if (op.kind === "dig") {
        await r.command("scoreboard players set #cut fixture 0");
        await r.command(
          `execute store success score #cut fixture run execute if block -1 208 ${ore.z} air if block ${table} crafting_table if block 0 208 5 chest if items entity ${bot} weapon.mainhand iron_pickaxe[damage=1]`,
        );
        return (
          (await readScore(r, "#cut", "fixture")) === 1 &&
          (!packed || (await fullBox())) &&
          (await snowInBox()) === deposited &&
          (await count("snowball")) + deposited === 35
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

// Independent precondition trial. Return the site and inventory to their
// original state before starting the continuous dusk-to-armour scenario.
export async function labelTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  failedMarker = false,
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
      if (failedMarker && mode === "sign") {
        room.sample();
        const marker = room.provision(await body.observe(), () => false);
        if (
          !marker?.storage ||
          marker.displayUse !== "marker" ||
          marker.op?.kind !== "open_window"
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        // Occlude the chest after selection, before the interaction.
        await r.command("fill 3 78 -29 4 80 -29 stone");
        await delay(350);
        const attempted = { rejected: false };
        await room.supply(
          marker,
          async (op) => {
            const result = await body.execute(op);
            checkpoint("marker-open-" + result.status);
            attempted.rejected =
              op.kind === "open_window" &&
              result.status === "failed" &&
              !result.recoveryRequired &&
              !(await body.observe()).window;
            return null;
          },
          () => true,
        );
        await r.command("fill 3 78 -29 4 80 -29 air");
        await delay(850);
        room.sample();
        const next = room.provision(await body.observe(), () => false);
        checkpoint(
          "marker-same-" +
            String(attempted.rejected) +
            "-" +
            (next?.op?.kind ?? "none"),
        );
        if (!attempted.rejected || (next?.storage && next.displayUse))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        // The fixture supplies unrelated travel, never a detour selected for a label.
        const walk = await body.execute({
          kind: "move_to",
          position: { x: 4.5, y: 78, z: -29.5 },
          range: 0.45,
        });
        checkpoint("marker-walk-" + walk.status);
        if (
          walk.status !== "successful" ||
          Math.floor((await readServerPosition(r, bot)).x) !== 4
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("marker-changed-stand");
      }
      const dispatch: Execute = async (op) => {
        checkpoint("labels-" + mode + "-" + op.kind);
        // As in runtime, face the interaction after the unrelated walk.
        if (
          failedMarker &&
          op.kind === "open_window" &&
          op.target.kind === "block"
        ) {
          const q = op.target.position;
          const look = await body.execute({
            kind: "look",
            target: { x: q.x + 0.5, y: q.y + 0.5, z: q.z + 0.5 },
          });
          if (look.status !== "successful")
            throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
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
      if (failedMarker) return;
    }
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
  }
}

export async function storageTrial(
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

// A chest with a solid lid receives activation but never opens a window.
export async function recoveryTrial(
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

export async function restockedChestTrial(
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

export async function litApproachTrial(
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

export async function interruptedChestTrial(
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

export async function stockFloorTrial(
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

export async function wadingStoreTrial(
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

// The furnace and bench are only one step apart on each axis, but
// the player stands in a diagonally adjoining chunk.
export async function craftCornerTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const table = { x: -1, y: 208, z: -1 };
  const ore = { x: 1, y: 209, z: 0 };
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#corner", "fixture");
  try {
    for (const cmd of [
      "time set 3000",
      "fill -5 207 -5 5 207 5 granite",
      "fill -5 208 -5 5 213 5 air",
      "setblock -1 208 -1 crafting_table",
      "setblock 0 208 0 furnace",
      "setblock 1 209 0 stone",
      "clear " + bot,
      "tp " + bot + " 0.5 209 0.5 135 45",
      ...[
        "stick 2",
        "cobblestone 3",
        "torch 12",
        "cooked_beef 4",
        "stone_sword",
        "wooden_pickaxe",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(750);
    const start = await readServerPosition(r, bot);
    const know = () =>
      body
        .knowledge("stone_pickaxe")
        .inferences.find((i) => i.itemName === "stone_pickaxe");
    const initial = know();
    if (
      Math.hypot(start.x - 0.5, start.y - 209, start.z - 0.5) > 0.05 ||
      client.survey.block(table) !== "crafting_table" ||
      initial?.materialAvailabilityWithTable !== "sufficient"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("corner-bench-" + String(initial.craftingTableNearby));
    const room = makeRoom(client, store);
    const dimension = client.survey.context().dimension;
    const craft = room.provision(await body.observe(), () => false);
    checkpoint(
      "corner-" +
        (craft?.op?.kind ?? "none") +
        "-" +
        (craft?.op?.kind === "craft" ? craft.op.item : ""),
    );
    if (craft?.op?.kind !== "craft" || craft.op.item !== "stone_pickaxe")
      throw new SmokeError("JOURNEY_INCOMPLETE");
    await executeRepairStep(room, body, dimension, craft, "corner");
    if (
      !initial.craftableWithCurrentSurface ||
      !initial.craftingTableNearby ||
      (await held("stone_pickaxe")) !== 1 ||
      (await held("stick")) !== 0 ||
      (await held("cobblestone")) !== 0 ||
      know()?.materialAvailabilityWithTable !== "insufficient"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("setblock 1 209 0 iron_ore");
    await delay(350);
    for (let i = 0; i < 3; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint(
        "corner-resume-" +
          (op?.kind ?? "none") +
          (op?.kind === "equip" ? "-" + op.item : ""),
      );
      if (
        !step ||
        !op ||
        !(
          (op.kind === "equip" &&
            ["stone_sword", "stone_pickaxe"].includes(op.item)) ||
          (op.kind === "dig" && key(op.position) === key(ore))
        )
      )
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, dimension, step, "corner");
      if (op.kind === "dig") {
        await r.command(
          "execute store success score #cut fixture if block 1 209 0 air if block -1 208 -1 crafting_table if items entity " +
            bot +
            " weapon.mainhand minecraft:stone_pickaxe",
        );
        if ((await readScore(r, "#cut", "fixture")) !== 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("corner-cut");
        return true;
      }
    }
    throw new SmokeError("JOURNEY_INCOMPLETE");
  } finally {
    store.close();
  }
}
