import { heat } from "../../src/control/smelting.js";
import { randomUUID } from "node:crypto";
import { cell } from "../../src/control/gallery.js";
import { reservedSite } from "../../src/control/homestead.js";
import { initial } from "../../src/control/outcomes.js";
import { residence } from "../../src/control/relay.js";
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
import { checkpoint, executeRepairStep, makeRoom } from "./ordeal-shared.js";
import { workshopTrial } from "./ordeal-workshop.js";

export async function localCharcoalTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  mode: "local" | "rock" | "remote" | "receipt" | "armed" = "local",
) {
  const rock = mode === "rock";
  const armed = mode === "armed";
  const receipt = mode === "receipt" || armed;
  const remote = receipt || mode === "remote";
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const dimension = "overworld";
  const scenario = remote
    ? "relay-charcoal"
    : rock
      ? "rock-kiln"
      : "local-charcoal";
  const home = { x: 0, y: rock ? 270 : 208, z: remote ? 80 : 0 };
  const work = { x: 0, y: rock ? 208 : remote ? 200 : 154, z: 0 };
  const chest = { ...work, z: rock ? 1 : -1 };
  const table = { ...work, z: -chest.z };
  const entry = { ...work, x: rock ? 1 : -1 };
  const kiln = { ...work, x: 1, z: -1 };
  const repair = { ...work, x: -54, z: 2 };
  const boards = rock ? 3 : 4;
  const xyz = (p: Point) => [p.x, p.y, p.z].join(" ");
  const state = () => roomSchema.parse(store.readRoom());
  const relayPresent = () => {
    const w = client.survey;
    const site = residence(state(), w, w.context());
    return (
      !!site?.stay &&
      site.visits > 0 &&
      key(site.work) === key(work) &&
      key(site.entry) === key(entry) &&
      key(site.chest) === key(chest) &&
      key(site.crafting_table) === key(table) &&
      w.block(chest) === "chest" &&
      w.block(table) === "crafting_table"
    );
  };
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  try {
    for (const cmd of [
      "time set 3000",
      ...(remote
        ? [
            "fill -3 199 -4 4 199 4 stone_bricks",
            ...Array.from(
              { length: 8 },
              (_, i) =>
                `fill ${5 + i} ${200 + i} -4 ${5 + i} ${200 + i} 4 stone_bricks`,
            ),
            "fill 13 207 -4 70 207 4 stone_bricks",
            "setblock " + xyz(kiln) + " furnace[facing=east]",
            "setblock 67 208 -1 crafting_table",
          ]
        : rock
          ? [
              "fill -2 207 -2 4 207 2 granite",
              "fill -2 208 -2 4 211 2 stone",
              "fill -1 208 0 4 210 0 air",
              "fill 0 209 -1 1 210 1 air",
              "setblock 0 208 0 torch",
            ]
          : [
              "fill -3 207 -4 10 207 4 iron_block",
              "setblock 0 208 -1 furnace[facing=east]",
              "fill -1 153 -1 0 153 1 stone",
            ]),
      "setblock " + xyz(chest) + " chest",
      "setblock " + xyz(table) + " crafting_table",
      "clear " + bot,
      "tp " +
        bot +
        (remote
          ? " 67.5 208 0.5 90 0"
          : rock
            ? " 0.5 208 0.5 -90 35"
            : " 6.5 208 0.5 90 0"),
      ...(rock
        ? ["item replace entity " + bot + " weapon.mainhand with stone_pickaxe"]
        : []),
      ...(receipt
        ? [
            "item replace block " + xyz(kiln) + " container.2 with charcoal 2",
            ...(armed
              ? ["give " + bot + " spruce_planks 2", "give " + bot + " stick 1"]
              : []),
          ]
        : [
            "spruce_log 2",
            "spruce_planks " + String(boards),
            "stick 3",
            ...(remote
              ? ["iron_pickaxe", "furnace", "raw_iron 21", "cobblestone 12"]
              : rock
                ? ["cobblestone 63"]
                : ["wooden_pickaxe"]),
            ...(remote
              ? ["stone_sword", "stone_axe", "stone_hoe", "stone_shovel"]
              : ["wooden_sword", "wooden_axe"]),
            "cooked_beef 12",
          ].map((item) => "give " + bot + " " + item)),
    ])
      await r.command(cmd);
    await delay(900);
    const now = Date.now();
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        smelting: receipt
          ? {
              dimension,
              position: kiln,
              ore: "oak_log",
              count: 2,
              check: now - 60000,
            }
          : undefined,
        repairs: remote
          ? [
              {
                dimension,
                position: repair,
                item: "cobblestone",
                evidence: "blast",
                at: now - 30000,
              },
            ]
          : [],
        experience: initial(dimension, now),
        storageMemory: [
          { position: chest, dimension, at: now, stock: {}, space: {} },
        ],
        relay: {
          dimension,
          work,
          entry,
          chest,
          crafting_table: table,
          ...(remote ? { furnace: kiln } : {}),
          placed: ["chest", "crafting_table"],
          visits: 1,
          stay: { depart: now - 60000, probes: 0 },
          cache: { at: now, stock: {} },
        },
      }),
    );
    const room = makeRoom(client, store);
    const { stock, position } = client.survey.context();
    if (receipt) {
      if (
        !relayPresent() ||
        (armed
          ? stock.spruce_planks !== 2 ||
            stock.stick !== 1 ||
            !!stock.wooden_sword
          : Object.values(stock).some(Boolean)) ||
        Math.abs(position.x - 67.5) > 0.1 ||
        client.survey.block(kiln) !== "furnace"
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const next = async () =>
        room.provision(await body.observe(), () => false, "selection");
      if (armed) {
        const prepare = await next();
        checkpoint("receipt-prepare-" + (prepare?.op?.kind ?? "idle"));
        if (prepare?.op?.kind !== "craft" || prepare.op.item !== "wooden_sword")
          throw new SmokeError("JOURNEY_INCOMPLETE");
        await executeRepairStep(
          room,
          body,
          dimension,
          prepare,
          "receipt-sword",
        );
        if ((await held("wooden_sword")) !== 1 || !state().smelting)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      let walk = await next();
      if (armed && walk?.op?.kind === "equip") {
        await executeRepairStep(room, body, dimension, walk, "receipt-equip");
        walk = await next();
      }
      if (
        armed &&
        (await body.observe()).self.equipment.hand?.name !== "wooden_sword"
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("receipt-" + (walk?.op?.kind ?? "idle"));
      if (walk?.op?.kind !== "move_to")
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, dimension, walk, "receipt-walk");
      const pending = state().smelting;
      if (
        !pending ||
        key(pending.position) !== key(kiln) ||
        pending.count !== 2 ||
        (await held("charcoal")) !== 0
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const pickup = await next();
      checkpoint("receipt-" + (pickup?.op?.kind ?? "idle"));
      if (
        pickup?.op?.kind !== "open_window" ||
        !("furnace" in pickup) ||
        key(pickup.furnace) !== key(kiln) ||
        pickup.input
      )
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, dimension, pickup, "receipt-pickup");
      await r.command(
        "execute store success score #empty fixture run execute unless data block " +
          xyz(kiln) +
          " Items[0]",
      );
      if (
        (await readScore(r, "#empty", "fixture")) !== 1 ||
        state().smelting ||
        (await held("charcoal")) !== 2
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("receipt-charcoal-2");
      return true;
    }
    if (
      !relayPresent() ||
      (remote
        ? Math.abs(position.x - 67.5) > 0.1 ||
          stock.iron_pickaxe !== 1 ||
          stock.furnace !== 1 ||
          client.survey.block(kiln) !== "furnace" ||
          client.survey.ironSites().some((p) => key(p) === key(kiln)) ||
          state().repairs.length !== 1
        : rock
          ? key(cell(position)) !== key(work) ||
            stock.cobblestone !== 63 ||
            stock.stone_pickaxe !== 1 ||
            stock.furnace
          : Math.abs(position.x - 6.5) > 0.1 ||
            client.survey.block({ ...home, z: -1 }) !== "furnace" ||
            stock.wooden_pickaxe !== 1) ||
      stock.coal ||
      stock.charcoal ||
      stock.torch ||
      stock.spruce_log !== 2 ||
      stock.spruce_planks !== boards ||
      stock.stick !== 3 ||
      stock[remote ? "stone_axe" : "wooden_axe"] !== 1 ||
      stock[remote ? "stone_sword" : "wooden_sword"] !== 1 ||
      stock.cooked_beef !== 12
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint(scenario + "-relay");
    const choose = async () => {
      const step = room.provision(await body.observe(), () => false);
      checkpoint(scenario + "-choice-" + (step?.op?.kind ?? "idle"));
      if (remote && step?.op?.kind === "move_to")
        checkpoint(
          "relay-charcoal-x-" + String(Math.floor(step.op.position.x)),
        );
      return step;
    };
    // The eastern bays have headroom. Both western columns must remain
    // solid, as must the floor below the passage and both appliances.
    const intact = async (opened?: Point, block = "air") => {
      const checks = [
        "if block 0 208 0 torch",
        "if block 0 208 -1 crafting_table",
        "if block 0 208 1 chest",
        "if block 0 209 1 air",
        "if block 0 209 0 air",
        "if block 1 208 0 air",
        "if block 1 209 0 air",
      ];
      for (const x of [-1, 0, 1])
        for (const z of [-1, 0, 1])
          checks.push(`if block ${x} 207 ${z} granite`);
      for (const z of [-1, 1])
        checks.push(
          `if block -1 208 ${z} stone`,
          `if block -1 209 ${z} stone`,
          `if block 1 209 ${z} air`,
          `if block 1 208 ${z} ${opened?.z === z ? block : "stone"}`,
        );
      await r.command(
        "execute store success score #bays fixture run execute " +
          checks.join(" "),
      );
      return (await readScore(r, "#bays", "fixture")) === 1;
    };
    let furnace: Point = remote ? kiln : { ...home, z: -1 };
    if (rock) {
      if (!(await intact())) throw new SmokeError("WORLD_FIXTURE_FAILED");
      let opened: Point | undefined;
      let crafted = false;
      let installed = false;
      for (let i = 0; i < 8 && !installed; i++) {
        const step = await choose();
        if (!step?.op) return false;
        const op = step.op;
        if (op.kind === "dig") {
          const p = op.position;
          if (opened || p.x !== 1 || p.y !== 208 || Math.abs(p.z) !== 1)
            return false;
          await executeRepairStep(room, body, dimension, step, "rock-dig");
          if (!(await intact(p)))
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          opened = p;
          checkpoint("rock-kiln-opened");
        } else if (op.kind === "craft" && op.item === "furnace" && !crafted) {
          await executeRepairStep(room, body, dimension, step, "rock-craft");
          if ((await held("furnace")) !== 1)
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          crafted = true;
        } else if (
          op.kind === "place" &&
          op.item === "furnace" &&
          opened &&
          crafted &&
          key(op.position) === key(opened)
        ) {
          await executeRepairStep(room, body, dimension, step, "rock-place");
          if (!(await intact(opened, "furnace")) || (await held("furnace")))
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          furnace = opened;
          installed = true;
          checkpoint("rock-kiln-installed");
        } else if (op.kind === "equip" || op.kind === "collect_item") {
          await executeRepairStep(room, body, dimension, step, "rock-prepare");
        } else return false;
      }
      if (!installed) return false;
    } else {
      const walk = await choose();
      if (
        walk?.op?.kind !== "move_to" ||
        !("furnace" in walk) ||
        key(walk.furnace) !== key(furnace) ||
        key(cell(walk.op.position)) !== key(furnace)
      )
        return false;
      await executeRepairStep(room, body, dimension, walk, "local-walk");
      const at = await readServerPosition(r, bot);
      if (
        Math.hypot(
          at.x - furnace.x - 0.5,
          at.y - furnace.y,
          at.z - furnace.z - 0.5,
        ) > 3.2
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    const pos = xyz(furnace);
    const nextWork = async () => {
      let step = await choose();
      for (let i = 0; i < 3 && step?.op?.kind === "equip"; i++) {
        await executeRepairStep(room, body, dimension, step, "local-equip");
        step = await choose();
      }
      return step;
    };
    const load = await nextWork();

    if (
      load?.op?.kind !== "open_window" ||
      !("furnace" in load) ||
      key(load.furnace) !== key(furnace) ||
      load.input?.ore !== "spruce_log" ||
      load.input.count !== 2 ||
      load.input.fuel !== "spruce_planks" ||
      load.input.units !== 2
    )
      return false;
    await executeRepairStep(room, body, dimension, load, "local-load");
    const batch = state().smelting;
    await r.command(
      `execute store success score #lit fixture run execute if block ${pos} furnace[lit=true] if items block ${pos} container.0 minecraft:spruce_log if items block ${pos} container.1 minecraft:spruce_planks`,
    );
    if (
      !batch ||
      key(batch.position) !== key(furnace) ||
      (await readScore(r, "#lit", "fixture")) !== 1 ||
      (await held("spruce_log")) !== 0 ||
      (await held("spruce_planks")) !== boards - 2
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(scenario + "-fired");
    await delay(Math.max(0, batch.check - Date.now()) + 900);
    const collect = await nextWork();
    if (
      collect?.op?.kind !== "open_window" ||
      !("furnace" in collect) ||
      key(collect.furnace) !== key(furnace) ||
      collect.input
    )
      return false;
    await executeRepairStep(room, body, dimension, collect, "local-collect");
    await delay(650);
    await r.command(
      `execute store success score #empty fixture run execute if block ${pos} furnace unless data block ${pos} Items[0] if block ${xyz(chest)} chest if block ${xyz(table)} crafting_table`,
    );
    if (
      state().smelting ||
      (await readScore(r, "#empty", "fixture")) !== 1 ||
      (await held("charcoal")) !== 2
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(scenario + "-received");
    for (let i = 0; i < 2; i++) {
      const next = await nextWork();
      if (next?.op?.kind !== "craft" || next.op.item !== "torch") return false;
      await executeRepairStep(room, body, dimension, next, "local-light");
      if ((await held("torch")) === 8) break;
    }
    if (
      !relayPresent() ||
      (rock && !(await intact(furnace, "furnace"))) ||
      (remote &&
        (!state().repairs.some((r) => key(r.position) === key(repair)) ||
          (await held("furnace")) !== 1 ||
          (await held("raw_iron")) !== 21)) ||
      (await held("torch")) !== 8 ||
      (await held("charcoal")) !== 0 ||
      (await held("stick")) !== 1 ||
      (await held("spruce_planks")) !== boards - 2
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(scenario + "-torches-8");
    return true;
  } finally {
    store.close();
  }
}

export async function masonryTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  recessed: boolean | "rear" = false,
) {
  const rear = recessed === "rear";
  const initial = rear ? 2 : recessed ? 5 : 9;
  const required = rear ? 4 : 1;
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 0, y: 208, z: 0 };
  const state = () => roomSchema.parse(store.readRoom());
  const inventory = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -14 206 -14 14 206 14 dirt",
      "fill -14 207 -14 14 207 14 grass_block",
      "fill -14 208 -14 14 214 14 air",
      "setblock -2 208 0 furnace",
      "setblock 2 208 0 crafting_table",
      "fill -2 207 3 2 207 3 stone_bricks",
      ...(recessed ? [] : ["setblock 0 207 3 air"]),
      "fill -2 208 -3 2 208 -3 cobblestone_wall",
      "setblock 0 208 -3 air",
      ...(recessed
        ? [
            "fill -1 207 9 2 207 10 stone",
            "fill -1 209 9 2 209 10 grass_block",
            "fill 0 207 10 1 208 11 stone",
            "fill 0 209 11 1 209 11 grass_block",
            ...(rear
              ? [
                  "fill -2 207 9 3 207 12 stone",
                  "fill -2 209 9 3 209 12 grass_block",
                  "fill -1 208 10 2 208 12 stone",
                ]
              : []),
            "tp " + bot + " 0.5 208 1.5 0 0",
          ]
        : [
            "fill 10 207 0 11 208 0 stone",
            "fill 10 209 0 11 209 0 grass_block",
            "tp " + bot + " 10.5 208 -2.5 0 0",
          ]),
      "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
      ...[
        "bread 12",
        "torch 32",
        "stick 8",
        "iron_sword",
        "birch_planks 8",
        "cobblestone " + String(initial),
        "coal",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(750);
    const repair = {
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 20000,
    };
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        repairs: [
          ...(recessed
            ? []
            : [
                {
                  ...repair,
                  item: "stone_bricks",
                  position: { ...home, z: 3, y: 207 },
                },
              ]),
          { ...repair, item: "cobblestone_wall", position: { ...home, z: -3 } },
        ],
      }),
    );
    const room = makeRoom(client, store);
    if (
      (await inventory("cobblestone")) !== initial ||
      client.survey
        .exposedStone()
        .filter((p) =>
          recessed
            ? p.z === 10 && (p.x === 0 || p.x === 1)
            : p.z === 0 && (p.x === 10 || p.x === 11),
        ).length !== 2
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let acquired = false;
    let cuts = 0;
    if (recessed && client.survey.exposedStone().some((p) => p.z >= 11))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 32; i++) {
      const next = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      if (!next?.op) {
        const batch = state().smelting;
        if (!batch || batch.check <= Date.now())
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await delay(batch.check - Date.now() + 350);
        continue;
      }
      checkpoint("masonry-" + next.op.kind);
      if (recessed && next.op.kind === "craft")
        checkpoint("masonry-craft-" + next.op.item);
      if (recessed && next.op.kind === "move_to")
        checkpoint(
          [
            "masonry-view",
            Math.floor(next.op.position.x),
            Math.floor(next.op.position.z),
          ].join("-"),
        );
      if (recessed && next.op.kind === "dig") {
        const target = next.op.position;
        if (
          target.z !== (rear ? 12 : 11) ||
          (rear && (target.x < -1 || target.x > 2)) ||
          !client.survey
            .exposedStone()
            .some(
              (p) => p.x === target.x && p.y === target.y && p.z === target.z,
            )
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("masonry-side-visible");
      }
      if (
        (!recessed && i === 0 && next.op.kind !== "dig") ||
        (next.op.kind === "dig" && ++cuts > required)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await executeRepairStep(room, body, "overworld", next, "masonry");
      await delay(350);
      if (
        !acquired &&
        (await inventory("cobblestone")) === initial + required
      ) {
        acquired = true;
        checkpoint(recessed ? "masonry-six" : "masonry-ten");
      }
      if (!state().repairs.length) break;
    }
    await r.command(
      "execute store success score #built fixture run execute if block 0 207 3 stone_bricks if block 0 208 -3 cobblestone_wall" +
        (recessed
          ? " if block 0 209 9 grass_block if block 1 209 9 grass_block if block 0 207 9 stone if block 1 207 9 stone if block 0 207 11 stone if block 1 207 11 stone if block 0 209 11 grass_block if block 1 209 11 grass_block if block 0 208 10 stone if block 1 208 10 stone"
          : " if block 10 207 0 stone if block 11 207 0 stone") +
        (rear
          ? [-1, 0, 1, 2]
              .map(
                (x) =>
                  ` if block ${x} 208 10 stone if block ${x} 208 11 stone if block ${x} 207 12 stone if block ${x} 208 12 air if block ${x} 209 12 grass_block`,
              )
              .join("")
          : ""),
    );
    if (
      !acquired ||
      cuts !== required ||
      state().repairs.length ||
      state().smelting ||
      (await readScore(r, "#built", "fixture")) !== 1 ||
      (await inventory("stone_bricks")) !== (recessed ? 0 : 3) ||
      (await inventory("cobblestone_wall")) !== 5
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(recessed ? "masonry-wall-repaired" : "masonry-both-repaired");
    return true;
  } finally {
    store.close();
  }
}

export async function pavingWhileSmeltingTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  layout:
    "direct" | "hidden" | "diagonal" | "row" | "corner" | "road" = "direct",
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 0, y: 208, z: 0 };
  const hidden = layout === "hidden";
  const corner = layout === "corner";
  const roadGap = layout === "road";
  const row = layout === "row" || roadGap;
  const diagonal = layout === "diagonal" || row;
  const count = diagonal || corner ? 6 : 4;
  const furnace = diagonal ? { ...home, x: 2, z: 2 } : { ...home, x: -2 };
  const at = [furnace.x, furnace.y, furnace.z].join(" ");
  // At least 25 cardinal steps to a stand, but within the local radius.
  const rock = corner
    ? { ...home, z: 10 }
    : diagonal
      ? { ...home, x: 13, z: 14 }
      : { ...home, x: 6 };
  const face = [rock.x, rock.y, rock.z].join(" ");
  const support = [rock.x, rock.y - 1, rock.z].join(" ");
  const target = { ...home, z: 3, y: 207 };
  const inventory = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  const state = () => roomSchema.parse(store.readRoom());
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -12 206 -12 18 206 18 dirt",
      "fill -12 207 -12 18 207 18 grass_block",
      "fill -12 208 -12 18 214 18 air",
      `setblock ${at} furnace`,
      roadGap
        ? "fill -4 207 3 4 207 3 stone_bricks"
        : "fill -2 207 3 2 207 3 stone_bricks",
      roadGap ? "fill -2 207 3 2 207 3 air" : "setblock 0 207 3 air",
      `fill ${support} ${face} stone`,
      `setblock ${rock.x} 209 ${rock.z} grass_block`,
      ...(corner
        ? [
            "fill -1 207 9 2 207 10 stone",
            "fill -1 209 9 2 209 10 grass_block",
            "fill 0 207 10 1 208 11 stone",
            "fill 0 209 11 1 209 11 grass_block",
          ]
        : []),
      ...(row
        ? [
            "fill 14 207 14 16 208 14 stone",
            "fill 14 209 14 16 209 14 grass_block",
          ]
        : []),
      ...(hidden ? ["fill 2 208 0 2 209 0 oak_planks"] : []),
      "tp " + bot + (hidden ? " 0.5 208 -2.5 -90 0" : " 0.5 208 0.5 -90 0"),
      ...[
        "bread 12",
        "torch 32",
        "stick 8",
        "iron_sword",
        "iron_pickaxe",
        "birch_planks 8",
        ...(roadGap ? ["cobblestone 4"] : row ? [] : ["cobblestone 3"]),
        "raw_iron " + String(count),
        "coal",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(750);
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        repairs: (roadGap ? [-2, -1, 0, 1, 2] : [0]).map((x) => ({
          position: { ...target, x },
          dimension: "overworld",
          item: "stone_bricks",
          evidence: roadGap ? "yard" : "blast",
          at: Date.now() - 20000,
        })),
      }),
    );
    const room = makeRoom(client, store);
    const run = (step: Parameters<typeof executeRepairStep>[3]) =>
      executeRepairStep(room, body, "overworld", step, "paving");
    const visible = () =>
      client.survey.exposedStone().some((p) => key(p) === key(rock));
    if (hidden) {
      if (!visible()) throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("paving-view");
      // Observe from the entrance before approaching the furnace. Only the
      // setup walk is prescribed; later return to this view is autonomous.
      room.provision(await body.observe(), () => false, "selection");
      const walk = await body.execute({
        kind: "move_to",
        position: { x: 0.5, y: 208, z: 0.5 },
        range: 0.3,
      });
      if (walk.status !== "successful" || visible())
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("paving-hidden");
    }
    // Start from a known load in the single furnace. The planner owns every
    // decision from here through pickup, the next firing and construction.
    await run(
      heat(client.survey.context(), furnace, {
        ore: "raw_iron",
        count,
        fuel: "coal",
        units: 1,
      }),
    );
    const receipt = state().smelting;
    if (
      receipt?.ore !== "raw_iron" ||
      receipt.count !== count ||
      visible() === hidden
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (corner && client.survey.exposedStone().some((p) => p.z === 11))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let side: Point | undefined;
    if (
      roadGap &&
      ((await inventory("cobblestone")) !== 4 || state().repairs.length !== 5)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("paving-loaded");
    let seenAgain = false;
    let stone = false,
      recovered = false;
    for (let i = 0; i < (roadGap ? 44 : 28); i++) {
      const next = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      const active = state().smelting;
      if (!next?.op) {
        if (row && !stone)
          checkpoint(
            [
              "paving-short",
              await inventory("cobblestone"),
              client.survey.exposedStone().length,
              Math.round((receipt.check - Date.now()) / 1000),
            ].join("-"),
          );
        if (!stone || !active || active.check <= Date.now())
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await delay(active.check - Date.now() + 350);
        continue;
      }
      if (hidden && !stone) {
        if (next.op.kind === "dig" && (!seenAgain || !visible()))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (
          next.op.kind === "move_to" &&
          !seenAgain &&
          (next.op.position.x > 2 || next.op.position.z > -1)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      if (corner && next.op.kind === "dig") {
        const p = next.op.position;
        if (
          side ||
          p.z !== 11 ||
          (p.x !== 0 && p.x !== 1) ||
          p.y !== 208 ||
          !client.survey.exposedStone().some((q) => key(q) === key(p))
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        side = p;
        checkpoint("paving-side-visible");
      }
      checkpoint("paving-" + next.op.kind);
      await run(next);
      await delay(300);
      if (hidden && !seenAgain && visible()) {
        seenAgain = true;
        checkpoint("paving-in-view");
      }
      if (row && !stone && next.op.kind === "collect_item")
        checkpoint("paving-held-" + String(await inventory("cobblestone")));
      if (!stone && (await inventory("cobblestone")) === (roadGap ? 8 : 4)) {
        if (Date.now() >= receipt.check || state().smelting?.ore !== "raw_iron")
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        stone = true;
        checkpoint("paving-stone-before-due");
      }
      if (!recovered && (await inventory("iron_ingot")) === count) {
        const lag = Date.now() - receipt.check;
        checkpoint("paving-iron-lag-ms-" + String(lag));
        if (!stone || lag > 8000 || state().smelting)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        recovered = true;
      }
      if (recovered && !state().repairs.length) break;
    }
    const check = async (condition: string) => {
      await r.command(
        "execute store success score #paved fixture run execute " + condition,
      );
      return (await readScore(r, "#paved", "fixture")) === 1;
    };
    if (
      hidden &&
      (!seenAgain ||
        !(await check(
          "if block 2 208 0 oak_planks if block 2 209 0 oak_planks",
        )))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const road = await check(
      roadGap
        ? Array.from(
            { length: 9 },
            (_, i) => `if block ${i - 4} 207 3 stone_bricks`,
          ).join(" ")
        : "if block 0 207 3 stone_bricks",
    );
    const quarry = corner
      ? !!side &&
        (await check(
          "if block 0 208 10 stone if block 1 208 10 stone " +
            "if block 0 209 9 grass_block if block 1 209 9 grass_block " +
            "if block 0 207 11 stone if block 1 207 11 stone " +
            "if block 0 209 11 grass_block if block 1 209 11 grass_block " +
            `if block ${side.x} 208 11 air if block ${1 - side.x} 208 11 stone`,
        ))
      : await check(`if block ${face} air if block ${support} stone`);
    if (row)
      for (let x = 13; x <= 16; x++)
        if (
          !(await check(
            `if block ${x} 207 14 stone if block ${x} 208 14 air if block ${x} 209 14 grass_block`,
          ))
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
    const empty = await check(`unless data block ${at} Items[0]`);
    // The first load leaves burn time. Only our spare fuel may remain.
    const fuel = await check(
      `if items block ${at} container.1 minecraft:birch_planks unless items block ${at} container.0 * unless items block ${at} container.2 *`,
    );
    const left = await inventory("stone_bricks");
    checkpoint(
      [
        "paving-final",
        Number(road),
        Number(quarry),
        Number(empty),
        Number(fuel),
        left,
        state().repairs.length,
      ].join("-"),
    );
    if (
      !recovered ||
      state().smelting ||
      state().repairs.length ||
      left !== 3 ||
      !road ||
      !quarry ||
      !(empty || fuel)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("paving-repaired");
    return true;
  } finally {
    store.close();
  }
}

// Fix the fractional landing position independently of the random velocity
// of a mined drop. The diagonal paving probe covers the actual cut and firing.
export async function quarryEdgeTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const held = () =>
    readInventoryCount(r, bot, "cobblestone", "#edge", "fixture");
  const cap = { x: 13, y: 209, z: 14 };
  const under = { ...cap, y: 207 };
  const w = client.survey;
  for (const command of [
    "clear " + bot,
    "fill 8 207 8 18 207 18 grass_block",
    "fill 8 208 8 18 211 18 air",
    "setblock 13 207 14 stone",
    "setblock 13 209 14 grass_block",
    "give " + bot + " cobblestone 3",
    "tp " + bot + " 13.52 208 13.33 0 30",
    'summon item 13.19 208 14.96 {Item:{id:"minecraft:cobblestone",count:1},Motion:[0.0d,0.0d,0.0d]}',
  ])
    await r.command(command);
  await delay(750);
  const target = (
    await body.observe()
  ).perception.nearbyDroppedItems?.entities.find(
    (d) => d.droppedItem?.name === "cobblestone",
  );
  if (
    !target ||
    target.distance < 1.4 ||
    (await held()) !== 3 ||
    w.block(cap) !== "grass_block" ||
    w.block(under) !== "stone"
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  let checks = 0;
  const result = await body.execute(
    { kind: "collect_item", entityId: target.id },
    undefined,
    false,
    {
      securePassage: () => {
        checks++;
        return true;
      },
    },
  );
  const stock = await held();
  checkpoint(
    ["quarry-edge", result.itemCollectionOutcome ?? "none", stock, checks].join(
      "-",
    ),
  );
  if (
    result.status !== "successful" ||
    result.itemCollectionOutcome !== "collected" ||
    stock !== 4 ||
    checks < 12
  )
    throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
  const next = await body.execute({
    kind: "move_to",
    position: { x: 13.5, y: 208, z: 9.5 },
    range: 0.5,
  });
  const pos = await readServerPosition(r, bot);
  if (
    next.status !== "successful" ||
    Math.hypot(pos.x - 13.5, pos.z - 9.5) > 0.6 ||
    (await held()) !== 4 ||
    w.block(cap) !== "grass_block" ||
    w.block(under) !== "stone"
  )
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  checkpoint("quarry-edge-return");
  return true;
}

export async function stackedKilnTrial(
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

// One ingot short of boots. Both furnaces are empty and reachable, but
// the first observed one belongs to a scheduled job, not a protected zone.
export async function reservedKilnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  late = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const dimension = "overworld";
  const first = { x: 0, y: 70, z: -1 };
  const spare = { x: -2, y: 70, z: 0 };
  const state = () => roomSchema.parse(store.readRoom());
  const reserved = (other = false) => {
    const s = state();
    return (
      !s.zones.length &&
      reservedSite(s, dimension, first) &&
      reservedSite(s, dimension, spare) === other
    );
  };
  const inventory = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  const read = async (condition: string) => {
    await r.command("scoreboard players set #reserved fixture 0");
    await r.command(
      "execute store success score #reserved fixture run execute " + condition,
    );
    return (await readScore(r, "#reserved", "fixture")) === 1;
  };
  const untouched =
    "if block 0 70 -1 blast_furnace[lit=false] unless data block 0 70 -1 Items[0]";
  const empty =
    untouched +
    " if block -2 70 0 blast_furnace unless data block -2 70 0 Items[0]";
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -6 69 -6 6 69 6 stone",
      "fill -6 70 -6 6 76 6 air",
      "item replace entity " + bot + " armor.chest with iron_chestplate",
      "item replace entity " + bot + " armor.head with iron_helmet",
      "item replace entity " + bot + " armor.legs with iron_leggings",
      "setblock 0 70 -1 blast_furnace",
      "setblock -2 70 0 blast_furnace",
      "setblock 0 70 2 crafting_table",
      "kill @e[type=item,x=-32,y=38,z=-32,dx=64,dy=64,dz=64]",
      "tp " + bot + " 0.5 70 0.5",
      ...[
        "bread 12",
        "torch 128",
        "iron_pickaxe",
        "iron_sword",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "shield",
        "iron_ingot 3",
        "raw_iron 24",
        "spruce_planks",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(700);
    await r.command("kill @e[type=item,x=-32,y=38,z=-32,dx=64,dy=64,dz=64]");
    await delay(250);
    const room = makeRoom(client, store);
    room.rememberLandmarks({ home: { x: 0, y: 70, z: 0 } });
    const reserve = (p: Point) =>
      room.command(
        {
          request: randomUUID(),
          dimension,
          command: {
            op: "add",
            urgent: false,
            plan: {
              title: "炉の移設準備",
              goal: "",
              priority: 45,
              schedule: { when: "at", time: Date.now() + 600000 },
              deadline: null,
              intent: { kind: "clear", a: p, b: { ...p, y: 71 } },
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
    if (!late) await reserve(first);
    const sites = client.survey.ironSites().map(key);
    if (
      sites[0] !== key(first) ||
      sites[1] !== key(spare) ||
      (!late && !reserved()) ||
      !(await read(empty)) ||
      (await inventory("raw_iron")) !== 24 ||
      (await inventory("iron_ingot")) !== 3 ||
      (await inventory("spruce_planks")) !== 1
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("reserved-kiln-ready");
    const choose = async () =>
      room.provision(await body.observe(), () => false);
    let load = await choose();
    for (let i = 0; i < 4 && load?.op?.kind === "equip"; i++) {
      await executeRepairStep(room, body, dimension, load, "reserved-equip");
      load = await choose();
    }
    checkpoint("reserved-first-" + (load?.op?.kind ?? "none"));
    if (
      load?.op?.kind !== "open_window" ||
      !("furnace" in load) ||
      load.input?.ore !== "raw_iron" ||
      load.input.count !== 1
    )
      return false;
    if (late) {
      if (key(load.furnace) !== key(first))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await reserve(first);
      if (!reserved()) throw new SmokeError("WORLD_FIXTURE_FAILED");
      await executeRepairStep(room, body, dimension, load, "reserved-stale");
      if (
        state().smelting ||
        !(await read(empty)) ||
        (await inventory("raw_iron")) !== 24 ||
        (await inventory("spruce_planks")) !== 1
      ) {
        checkpoint("reserved-stale-conflict");
        return false;
      }
      checkpoint("reserved-stale-rejected");
      // Match the runtime retry cadence after a cancelled load.
      for (let i = 0; i < 20 && !room.provisionDue; i++) await delay(50);
      load = await choose();
      if (
        load?.op?.kind !== "open_window" ||
        !("furnace" in load) ||
        load.input?.ore !== "raw_iron" ||
        load.input.count !== 1
      )
        return false;
    }
    await executeRepairStep(room, body, dimension, load, "reserved-load");
    if (
      await read(
        "if block 0 70 -1 blast_furnace[lit=true] if items block 0 70 -1 container.0 minecraft:raw_iron",
      )
    ) {
      checkpoint("reserved-kiln-conflict");
      return false;
    }
    const { smelting, firing } = state();
    if (
      !smelting ||
      firing ||
      key(smelting.position) !== key(spare) ||
      key(load.furnace) !== key(spare) ||
      !(await read(
        untouched +
          " if block -2 70 0 blast_furnace[lit=true] if items block -2 70 0 container.0 minecraft:raw_iron",
      ))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("reserved-kiln-loaded");
    if (late) await reserve(spare);
    await delay(Math.max(0, smelting.check - Date.now()) + 400);
    const take = await choose();
    checkpoint("reserved-next-" + (take?.op?.kind ?? "none"));
    if (
      take?.op?.kind !== "open_window" ||
      !("furnace" in take) ||
      key(take.furnace) !== key(spare)
    )
      return false;
    await executeRepairStep(room, body, dimension, take, "reserved-take");
    if (
      state().smelting ||
      !reserved(late) ||
      !(await read(empty)) ||
      (await inventory("iron_ingot")) !== 4 ||
      (await inventory("raw_iron")) !== 23 ||
      (await inventory("spruce_planks")) !== 0
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("reserved-kiln-recovered");
    return true;
  } finally {
    store.close();
  }
}

export async function relayBankTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  wet = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const work = { x: 0, y: 26, z: 0 };
  const chest = { ...work, z: 1 };
  const furnace = { ...chest, x: 1 };
  const dimension = "overworld";
  const inventory = (item: string) =>
    readInventoryCount(r, bot, item, "#bank", "fixture");
  const read = async (condition: string) => {
    await r.command("scoreboard players set #pair fixture 0");
    await r.command(
      "execute store success score #pair fixture run execute " + condition,
    );
    return (await readScore(r, "#pair", "fixture")) === 1;
  };
  const intact =
    "if block 0 26 -1 crafting_table if block 0 26 1 chest if block 0 27 1 air if block 0 26 0 torch if block 0 27 0 air if block 1 26 0 air if block 1 27 0 air if block 1 26 1 furnace if block 1 27 1 air if block -1 26 0 granite if block -1 28 0 stone";
  try {
    const now = Date.now();
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { ...work, y: 70 } },
        experience: {
          ...initial(dimension, now),
          depart: now - 60000,
          descended: true,
        },
        relay: {
          dimension,
          work,
          entry: { ...work, x: 1 },
          chest,
          furnace,
          crafting_table: { ...work, z: -1 },
          placed: ["chest", "crafting_table"],
          visits: 2,
          stay: { depart: now - 60000, probes: 0 },
          cache: { at: now, stock: {} },
        },
        storageMemory: [
          { position: chest, dimension, at: now, stock: {}, space: {} },
        ],
      }),
    );
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -4 24 -4 5 30 4 stone",
      "fill 0 26 -1 0 27 1 air",
      "fill 1 26 0 1 28 1 air",
      "fill 2 26 1 4 28 1 air",
      "setblock -1 26 0 granite",
      ...(wet ? ["setblock -2 27 0 water"] : []),
      "setblock 0 26 -1 crafting_table",
      "setblock 0 26 1 chest",
      "setblock 1 26 1 furnace",
      "setblock 0 26 0 torch",
      "kill @e[type=item,x=-5,y=23,z=-5,dx=11,dy=9,dz=11]",
      "tp " + bot + " 0.5 26 0.5 90 0",
      ...[
        "stone_pickaxe",
        "stone_pickaxe",
        "iron_sword",
        "bread 12",
        "torch 24",
        "cobblestone 32",
        "raw_iron 24",
        "coal 3",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(700);
    const room = makeRoom(client, store);
    if (
      !(await read(
        intact + " if block -1 27 0 stone unless data block 1 26 1 Items[0]",
      )) ||
      (await inventory("raw_iron")) !== 24 ||
      (await inventory("iron_ingot")) !== 0 ||
      (await inventory("coal")) !== 3 ||
      (await inventory("cobblestone")) !== 32 ||
      (await inventory("furnace")) !== 0
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const started = Date.now();
    const log = (event: string) =>
      checkpoint("relay-bank-" + event + "-" + String(Date.now() - started));
    let overlap = false;
    let recovered = false;
    for (let i = 0; i < 32; i++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) {
        log("idle");
        return false;
      }
      const op = step.op;
      log(
        op.kind +
          (op.kind === "craft" || op.kind === "place" ? "-" + op.item : ""),
      );
      await executeRepairStep(room, body, dimension, step, "relay-bank");
      if (recovered) {
        if (op.kind !== "craft" || op.item !== "iron_chestplate") return false;
        return (
          (await inventory("iron_ingot")) === 16 &&
          (await inventory("iron_chestplate")) === 1 &&
          (await read(intact))
        );
      }
      const { smelting, firing } = roomSchema.parse(store.readRoom());
      if (smelting && !overlap) {
        if (
          await read(
            "if block -1 27 0 stone if block 1 26 1 furnace[lit=true] if items block 1 26 1 container.0 minecraft:raw_iron",
          )
        ) {
          log("single");
          return (
            wet &&
            (await inventory("cobblestone")) === 32 &&
            (await inventory("furnace")) === 0 &&
            (await inventory("raw_iron")) === 16 &&
            (await inventory("coal")) === 2 &&
            (await read(intact + " if block -2 27 0 water"))
          );
        }
        if (wet) return false;
        if (
          await read(
            "if block -1 27 0 furnace[lit=true] if block 1 26 1 furnace[lit=true] if items block -1 27 0 container.0 minecraft:raw_iron if items block 1 26 1 container.0 minecraft:raw_iron",
          )
        ) {
          if (
            (await inventory("raw_iron")) !== 8 ||
            (await inventory("coal")) !== 1 ||
            !firing?.others.length
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          log("overlap");
          overlap = true;
        }
      }
      if (overlap && !smelting && !firing) {
        if (
          (await inventory("iron_ingot")) !== 24 ||
          (await inventory("coal")) !== 0 ||
          (await inventory("raw_iron")) !== 0 ||
          (await inventory("furnace")) !== 0 ||
          (await inventory("cobblestone")) !== 25 ||
          !(await read(
            intact +
              " if block -1 27 0 furnace unless data block -1 27 0 Items[0] unless data block 1 26 1 Items[0]",
          ))
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        recovered = true;
        log("recovered");
      }
      if (smelting && (!firing?.outstanding || firing.others.length))
        await delay(Math.max(0, smelting.check - Date.now()) + 400);
      else await delay(300);
    }
    return false;
  } finally {
    store.close();
  }
}

// A chestplate leaves a demand of 7 + 5 + 4. Carry enough ore that even
// the serial comparison stays above the processing threshold throughout.
export async function plankBankTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  surface = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 0, y: 70, z: 0 };
  const scenario = surface ? "surface-bank" : "plank-bank";
  const work = { x: 0, y: 16, z: 0 };
  const chest = { ...work, z: -1 };
  const relayPresent = () => {
    const state = roomSchema.parse(store.readRoom());
    const w = client.survey;
    const site = residence(state, w, w.context());
    return (
      !!site?.stay &&
      key(site.work) === key(work) &&
      key(site.chest) === key(chest) &&
      key(site.crafting_table) === "0,16,1" &&
      site.visits > 0
    );
  };
  const inventory = (item: string) =>
    readInventoryCount(r, bot, item, "#bank", "fixture");
  const read = async (condition: string) => {
    await r.command("scoreboard players set #pair fixture 0");
    await r.command(
      "execute store success score #pair fixture run execute " + condition,
    );
    return (await readScore(r, "#pair", "fixture")) === 1;
  };
  const both = (lit: boolean) =>
    read(
      [-1, 1]
        .map((x) => {
          const p = String(x) + " 70 -2";
          return lit
            ? `if block ${p} blast_furnace[lit=true] if items block ${p} container.0 minecraft:raw_iron`
            : `if block ${p} blast_furnace unless data block ${p} Items[0]`;
        })
        .join(" "),
    );
  const intact = () =>
    read("if block 0 16 -1 chest if block 0 16 1 crafting_table");
  try {
    const now = Date.now();
    const dimension = "overworld";
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        locks: ["place"],
        ...(surface
          ? {
              experience: initial(dimension, now),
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
              storageMemory: [
                { position: chest, dimension, at: now, stock: {}, space: {} },
              ],
            }
          : {}),
      }),
    );
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "fill -9 69 -9 9 69 9 stone",
      "fill -9 70 -9 9 83 9 air",
      ...(surface
        ? [
            "fill -2 15 -2 1 19 2 stone",
            "fill -1 16 -1 0 18 1 air",
            "setblock 0 16 -1 chest",
            "setblock 0 16 1 crafting_table",
          ]
        : []),
      "setblock 0 70 2 crafting_table",
      "setblock -1 70 -2 blast_furnace",
      "setblock 1 70 -2 blast_furnace",
      "kill @e[type=item,x=-12,y=66,z=-12,dx=24,dy=16,dz=24]",
      "tp " + bot + " 0.5 70 0.5",
      "item replace entity " + bot + " armor.chest with iron_chestplate",
      ...[
        "bread 12",
        "torch 128",
        "iron_pickaxe",
        "iron_sword",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "shield",
        "raw_iron 51",
        surface ? "spruce_planks 12" : "spruce_log 4",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(700);
    const room = makeRoom(client, store);
    let raw = await inventory("raw_iron");
    let iron = await inventory("iron_ingot");
    if (
      raw !== 51 ||
      iron !== 0 ||
      (await inventory("spruce_log")) !== (surface ? 0 : 4) ||
      (await inventory("spruce_planks")) !== (surface ? 12 : 0) ||
      (surface && (!relayPresent() || !(await intact()))) ||
      client.survey.wornArmor().join() !== "iron_chestplate" ||
      !(await both(false))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const started = Date.now();
    const log = (event: string, ...progress: number[]) =>
      checkpoint(
        scenario + "-" + [event, ...progress, Date.now() - started].join("-"),
      );
    const loads: number[] = [];
    let overlap = false;
    let collected = 0;
    log("start");
    for (let i = 0; i < 30; i++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) {
        log("idle", collected);
        return false;
      }
      await executeRepairStep(room, body, "overworld", step, scenario);
      if (step.op.kind === "craft" && step.op.item === "spruce_planks")
        log("planks", await inventory("spruce_planks"));
      const { smelting, firing } = roomSchema.parse(store.readRoom());
      const left = await inventory("raw_iron");
      const held = await inventory("iron_ingot");
      if (left < raw) {
        loads.push(raw - left);
        log("load", raw - left);
        const concurrent = await both(true);
        if (surface && loads.length === 1 && !firing?.outstanding) {
          // Confirm a single live charge before failing the serial path.
          const x = smelting?.position.x;
          if (
            concurrent ||
            (x !== -1 && x !== 1) ||
            !(await read(
              `if block ${x} 70 -2 blast_furnace[lit=true] if items block ${x} 70 -2 container.0 minecraft:raw_iron unless data block ${-x} 70 -2 Items[0]`,
            ))
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          log("single", raw - left);
          return false;
        }
        if (concurrent && !firing?.others.length)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (!overlap && concurrent) {
          overlap = true;
          log("overlap");
        }
      }
      // Count actual withdrawals. Serial production can spend earlier
      // output on armour before the next furnace charge is prepared.
      if (held > iron) {
        collected += held - iron;
        log("received", collected);
      } else if (held < iron) log("spent", iron - held);
      raw = left;
      iron = held;
      if (collected >= 16) {
        const elapsed = Date.now() - started;
        const accounted =
          held +
          7 * (await inventory("iron_leggings")) +
          5 * (await inventory("iron_helmet")) +
          4 * (await inventory("iron_boots"));
        if (
          collected !== 16 ||
          accounted !== 16 ||
          raw !== 35 ||
          smelting ||
          firing ||
          (surface &&
            (!relayPresent() ||
              !(await intact()) ||
              (await inventory("spruce_planks")) !== 0)) ||
          !(await both(false))
        ) {
          log("mismatch", collected, accounted);
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        checkpoint(scenario + "-recovered-16-" + String(elapsed));
        const parallel =
          overlap && loads.length === 2 && loads.every((n) => n === 8);
        log(parallel ? "parallel" : "unmatched", loads.length);
        return parallel;
      }
      if (smelting && !firing?.outstanding)
        await delay(Math.max(0, smelting.check - Date.now()) + 400);
    }
    log("incomplete", collected);
    return false;
  } finally {
    store.close();
  }
}

export async function distributionTrial(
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

export async function capacityTrial(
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
      if ("input" in step && !resumed) {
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

// Classify a failed server readback, never infer success from a place action.
export function kilnPlacementStage(
  sites: readonly { position: Point }[],
  placed: ReadonlySet<string>,
  exhausted: boolean,
) {
  if (sites.every((q) => placed.has(key(q.position))))
    return "kiln-after-placement";
  return exhausted ? "kiln-limit-before-placement" : "kiln-early-readback";
}

// Only the controller chooses the next operation. Reload it from the
// recorded batch on each firing, without advancing the server clock.
export async function kilnTrial(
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
    const placed = new Set<string>();
    const limit = 36;
    let steps = 0;
    for (let i = 0; i < limit; i++) {
      steps = i + 1;
      // Record the view that actually selected the drop, without a second
      // survey or an RCON round trip while it is falling towards the player.
      const evaluate = async (stage: "preview" | "selection") => {
        const decision = await body.observe();
        return { decision, step: room.provision(decision, outside, stage) };
      };
      const first = await evaluate("preview");
      const preview = first.step;
      const { decision, step } = preview?.shore
        ? await evaluate("selection")
        : first;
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
      if (
        step?.op?.kind !== "collect_item" &&
        process.env.COMPANION_SMOKE_PROGRESS === "1"
      ) {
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

      // A later inventory change or an item merge can obscure why a
      // pickup failed. Do not use diagnostics to satisfy the five-log gate.
      const logSnapshot = async (phase: string) => {
        const held = await readInventoryCount(
          r,
          bot,
          "birch_log",
          "#logs",
          "fixture",
        );
        await r.command(
          'execute store result score #drops fixture if entity @e[type=item,x=-110,y=69,z=-21,dx=6,dy=7,dz=6,nbt={Item:{id:"minecraft:birch_log"}}]',
        );
        checkpoint(
          "kiln-" +
            phase +
            "-held-" +
            String(held) +
            "-drops-" +
            String(await readScore(r, "#drops", "fixture")),
        );
      };
      if (
        cuts.size === 5 &&
        verifiedLogs < 5 &&
        (step.op.kind === "move_to" || step.op.kind === "craft")
      )
        await logSnapshot("last-" + step.op.kind);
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
          if (op.kind === "collect_item" && cuts.size) {
            const selected =
              decision.perception.nearbyDroppedItems?.entities.find(
                (e) => e.id === op.entityId,
              );
            const target =
              result.before?.perception.nearbyDroppedItems?.entities.find(
                (e) => e.id === op.entityId,
              );
            checkpoint(
              [
                "kiln-pickup",
                result.itemCollectionOutcome ?? "unknown",
                result.itemCollectionPathFailureReason ?? "none",
                target ? Math.round(target.distance * 100) : "missing",
                target?.droppedItem?.count ?? 0,
                "selected",
                selected ? Math.round(selected.distance * 100) : "missing",
                selected?.droppedItem?.count ?? 0,
              ].join("-"),
            );
            if (result.status !== "successful")
              await logSnapshot("failed-pickup");
          }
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
          if (op.kind === "place") placed.add(key(op.position));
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
        if ("furnace" in step && step.input)
          fired.push(batch.ore + "-" + String(batch.count));
        checkpoint("kiln-wait");
        room = makeRoom(client, store);
        await delay(Math.max(0, batch.check - Date.now()) + 600);
      }
      if (sites.every((q) => client.survey.block(q.position) === q.item)) break;
    }
    if (cuts.size !== 5 || verifiedLogs !== 5) {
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
      checkpoint(kilnPlacementStage(sites, placed, steps === limit));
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

// Supply a bed so an unrelated wool trip cannot satisfy the exit check. Only provisioning
// chooses where to walk, which block to dig and where to smelt the sand.
export async function sandTripTrial(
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
