import { initial } from "../../src/control/outcomes.js";
import type { Execute } from "../../src/control/room.js";
import { setTimeout as delay } from "node:timers/promises";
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

// Inspect only the local box. The other store remains uninspected.
// After staging, let the room choose every operation.
export async function homeUnloadTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: boolean | "sort" | "expand" = false,
) {
  const sort = mode === "sort";
  const expand = mode === "expand";
  const underground = !!mode;
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 208, z: 5 };
  const work = { x: 0, y: underground ? 154 : 184, z: 0 };
  const box = underground ? { ...work, z: -1 } : home;
  const upper = { ...box, y: box.y + 1 };
  const furnace = { ...work, x: -1, z: 1 };
  const bed = { x: -1, y: 208, z: -1 };
  const dimension = "overworld";
  const count = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  const used = async () =>
    (await body.observe()).self.inventory.filter(
      (i) => i.slot >= 9 && i.slot < 45,
    ).length;
  const dispatch: Execute = async (op) => {
    const result = await body.execute(op);
    if (result.status !== "successful") {
      if (expand)
        checkpoint(
          result.detail?.includes("occluded")
            ? "expand-occluded"
            : result.detail?.includes("field of view")
              ? "expand-view"
              : "expand-failed-" + op.kind,
        );
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    return body.observe();
  };
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -6 207 -5 6 207 7 stone",
      "setblock 0 208 5 chest",
      ...(underground
        ? [
            // Only the expansion case has a furnace and room for a second lid.
            "fill -6 153 -2 26 157 2 stone",
            "fill -5 154 0 25 156 0 air",
            "fill 0 154 -1 0 155 1 air",
            ...(expand
              ? [
                  "setblock 0 156 -1 air",
                  "setblock -1 154 1 furnace[facing=north]",
                  "setblock 2 155 0 iron_ore",
                  "setblock -1 208 0 red_bed[facing=north,part=foot] strict",
                  "setblock -1 208 -1 red_bed[facing=north,part=head] strict",
                  `setblock 0 154 -1 chest{Items:[${Array.from(
                    { length: 27 },
                    (_, i) => `{Slot:${i}b,id:cobblestone,count:64}`,
                  ).join(",")}]}`,
                ]
              : ["setblock 0 154 -1 chest"]),
            "setblock 0 154 1 crafting_table",
            ...[-1, 6, 14, 22].map((x) => `setblock ${x} 154 0 torch`),
            ...(expand ? [] : [0, 1, 2, 3]).map(
              (i) => `item replace block 0 154 -1 container.${i} with saddle`,
            ),
            `tp ${bot} 0.5 154 0.5 180 35`,
          ]
        : [
            "fill -2 183 -1 2 183 1 stone",
            "setblock 0 184 -1 chest",
            "setblock 0 184 1 crafting_table",
            `tp ${bot} 0.5 208 2.5 0 18`,
          ]),
      "clear " + bot,
      ...[
        "armor.head with iron_helmet",
        "armor.chest with iron_chestplate",
        "armor.legs with iron_leggings",
        "armor.feet with iron_boots",
        "weapon.offhand with shield",
        "weapon.mainhand with iron_pickaxe",
      ].map((slot) => `item replace entity ${bot} ${slot}`),
      ...[
        "iron_sword",
        "iron_axe",
        "iron_hoe",
        "iron_shovel",
        "bread 12",
        "torch 64",
        ...(expand
          ? ["raw_iron", "oak_planks 16", "cobblestone 256", "saddle 21"]
          : sort
            ? ["raw_iron 39", "gravel", "saddle 23"]
            : ["raw_iron 40", "cobblestone 214", "saddle 24"]),
      ].map((item) => `give ${bot} ${item}`),
      // Keep the full stack first: a partial transfer from it alone
      // changes the totals without making room for a new drop.
      ...(sort
        ? [
            `item replace entity ${bot} inventory.23 with cobblestone 64`,
            `item replace entity ${bot} inventory.24 with cobblestone 5`,
          ]
        : []),
    ])
      await r.command(cmd);
    await delay(700);
    const experience = initial(dimension, Date.now());
    if (underground) {
      experience.depart = Date.now();
      experience.descended = true;
      experience.galleries = [
        { y: work.y, line: 0, alongX: true, low: -5, high: 25 },
      ];
    }
    store.writeRoom(
      roomSchema.parse({
        landmarks: expand ? { home, bed } : { home },
        experience,
        relay: {
          dimension,
          work,
          entry: { ...work, x: -2 },
          chest: { ...work, z: -1 },
          crafting_table: { ...work, z: 1 },
          placed: ["chest", "crafting_table"],
          visits: 1,
          stay: { depart: Date.now() - 60000, probes: 0 },
          ...(expand ? { furnace } : {}),
          cache: {
            at: Date.now(),
            stock: expand
              ? { cobblestone: 27 * 64 }
              : underground
                ? { saddle: 4 }
                : {},
          },
        },
      }),
    );
    const room = makeRoom(client, store);
    const open = await dispatch(
      { kind: "open_window", target: { kind: "block", position: box } },
      "inspect",
    );
    if (!open?.window) throw new SmokeError("WORLD_FIXTURE_FAILED");
    room.noteInspection(box, open);
    await dispatch({ kind: "window_close" }, "close");
    if (!sort && !expand)
      await r.command(
        underground
          ? `tp ${bot} 24.5 154 0.5 90 0`
          : `tp ${bot} 0.5 208 -1.5 0 0`,
      );
    await delay(500);
    const state = roomSchema.parse(store.readRoom());
    const start = await readServerPosition(r, bot);
    if (
      !state.relay ||
      !!state.experience?.depart !== underground ||
      (underground &&
        (!state.experience?.descended ||
          (expand
            ? client.survey.block(furnace) !== "furnace"
            : state.relay.furnace) ||
          state.storageMemory?.some((m) => m.position.y === home.y) ||
          client.survey.block(home) !== "chest" ||
          client.survey.block(state.relay.crafting_table) !==
            "crafting_table")) ||
      !state.storageMemory?.some(
        (m) =>
          m.position.x === box.x &&
          m.position.y === box.y &&
          m.position.z === box.z &&
          (expand
            ? m.space.cobblestone === 0 && m.stock.cobblestone === 27 * 64
            : underground
              ? m.space.cobblestone === 23 * 64
              : (m.space.cobblestone ?? 0) >= 64),
      ) ||
      start.y !== box.y ||
      (underground
        ? Math.hypot(start.x - (sort || expand ? 0.5 : 24.5), start.z - 0.5) >
          0.1
        : Math.abs(start.z + 1.5) > 0.1) ||
      (await used()) !== (sort || expand ? 34 : 36) ||
      (await count("cobblestone")) !== (expand ? 256 : sort ? 69 : 214) ||
      (await count("raw_iron")) !== (expand ? 1 : sort ? 39 : 40) ||
      (await count("raw_gold")) !== 0
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const next = async () => room.provision(await body.observe(), () => false);
    if (expand) {
      const ore = { x: 2, y: 155, z: 0 };
      const survey = client.survey;
      if (
        survey.block(upper) !== "air" ||
        survey.block({ ...upper, y: 156 }) !== "air" ||
        survey.block({ ...upper, z: -2 }) !== "stone" ||
        survey.block(ore) !== "iron_ore" ||
        (await count("oak_planks")) !== 16
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const same = (p: typeof box, q: typeof box) =>
        p.x === q.x && p.y === q.y && p.z === q.z;
      let crafted = false;
      let placed = false;
      let stored = 0;
      for (let i = 0; i < 15; i++) {
        const step = await next();
        const op = step?.op;
        checkpoint("expand-" + (op?.kind ?? "idle"));
        if (!step || !op || step.returning) return false;
        if (op.kind === "craft" && op.item === "chest" && !crafted) {
          await executeRepairStep(room, body, dimension, step, "expand-craft");
          if ((await count("chest")) !== 1) return false;
          crafted = true;
        } else if (
          op.kind === "place" &&
          crafted &&
          !placed &&
          op.item === "chest" &&
          same(op.position, upper)
        ) {
          await executeRepairStep(room, body, dimension, step, "expand-place");
          await delay(350);
          if (survey.block(upper) !== "chest" || (await count("chest")) !== 0)
            return false;
          const fresh = roomSchema.parse(store.readRoom());
          if (
            !fresh.extraChests?.some(
              (q) => same(q.position, upper) && same(q.anchor, box),
            )
          )
            return false;
          placed = true;
        } else if (
          op.kind === "open_window" &&
          placed &&
          op.target.kind === "block" &&
          same(op.target.position, upper) &&
          (!step.deposit || step.deposit.item === "cobblestone")
        ) {
          await executeRepairStep(room, body, dimension, step, "expand-store");
          await delay(350);
          if ((await body.observe()).window) return false;
          await r.command(
            "execute store result score #upper fixture run execute if items block 0 155 -1 container.* cobblestone",
          );
          const total = await readScore(r, "#upper", "fixture");
          const held = await count("cobblestone");
          checkpoint(`expand-stored-${total}-held-${held}`);
          if (
            (step.deposit && total <= stored) ||
            held < 32 ||
            total + held !== 256
          )
            return false;
          stored = total;
        } else if (
          op.kind === "equip" &&
          ["iron_sword", "iron_pickaxe"].includes(op.item)
        ) {
          await executeRepairStep(room, body, dimension, step, "expand-equip");
        } else if (op.kind === "dig" && same(op.position, ore)) {
          if (
            stored < 128 ||
            (await used()) > 32 ||
            (await count("raw_iron")) !== 1 ||
            (await count("bread")) !== 12 ||
            (await count("torch")) !== 64 ||
            (await count("oak_planks")) !== 8
          )
            return false;
          await room.supply(
            step,
            async (action, phase, _expected, guard) => {
              if (action.kind !== "dig") return dispatch(action, phase);
              await dispatch(
                { kind: "look", target: { x: 2.5, y: 155.5, z: 0.5 } },
                "aim",
              );
              const result = await body.execute(
                action,
                undefined,
                false,
                guard ? { confirmDig: guard } : undefined,
              );
              return result.status === "successful" ? body.observe() : null;
            },
            () => true,
          );
          await r.command(
            `execute store success score #expand fixture run execute if block 2 155 0 air if block 0 154 -1 chest if block 0 155 -1 chest if block 0 156 -1 air if block 0 155 -2 stone if block -1 154 1 furnace if block 0 154 1 crafting_table if items entity ${bot} weapon.mainhand iron_pickaxe[damage=1]`,
          );
          if ((await readScore(r, "#expand", "fixture")) !== 1) return false;
          // Probe both lids only after the autonomous work has finished.
          checkpoint("expand-mined");
          for (const position of [box, upper]) {
            await dispatch(
              {
                kind: "look",
                target: {
                  x: position.x + 0.5,
                  y: position.y + 0.5,
                  z: position.z + 0.5,
                },
              },
              "look at chest",
            );
            checkpoint(position === box ? "expand-lower" : "expand-upper");
            const view = await dispatch(
              { kind: "open_window", target: { kind: "block", position } },
              "verify",
            );
            const win = view?.window;
            if (win?.inventoryStart !== 27) return false;
            const slots = win.slots.slice(0, win.inventoryStart);
            const amount = slots.reduce((n, item) => n + (item?.count ?? 0), 0);
            await dispatch({ kind: "window_close" }, "close");
            if (
              slots.some((item) => item && item.name !== "cobblestone") ||
              amount !== (position === box ? 27 * 64 : stored)
            )
              return false;
          }
          checkpoint("expand-mined-both-opened");
          return !!roomSchema.parse(store.readRoom()).relay;
        } else return false;
      }
      return false;
    }
    if (sort) {
      const stacks = (await body.observe()).self.inventory
        .filter((i) => i.name === "cobblestone")
        .sort((a, b) => a.slot - b.slot);
      if (
        stacks[0]?.count !== 64 ||
        stacks[1]?.count !== 5 ||
        (await count("gravel")) !== 1
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const stored = async (item: string) => {
        await r.command(
          `execute store result score #box fixture run execute if items block 0 154 -1 container.* ${item}`,
        );
        return readScore(r, "#box", "fixture");
      };
      for (const item of ["gravel", "cobblestone"]) {
        const step = await next();
        checkpoint("sort-" + item + "-" + (step?.op?.kind ?? "idle"));
        if (step?.op?.kind !== "open_window" || step.deposit?.item !== item)
          return false;
        await executeRepairStep(room, body, dimension, step, "sort-store");
        await delay(350);
        const slots = await used();
        const stone = await count("cobblestone");
        checkpoint(`sort-held-${stone}-slots-${slots}`);
        if (
          (await count("raw_iron")) !== 39 ||
          (await count("gravel")) !== 0 ||
          (await stored("gravel")) !== 1 ||
          (item === "gravel"
            ? slots !== 33 || stone !== 69
            : slots !== 32 ||
              stone < 32 ||
              stone >= 69 ||
              (await stored("cobblestone")) + stone !== 69)
        )
          return false;
      }
      // The first new item brings the load back to 33 slots in the mine.
      // The next exposed vein should still be worked from there.
      await expectRconSuccess(
        r,
        'summon item 5.5 154 0.5 {Tags:["unload_fixture"],Item:{id:"minecraft:raw_gold",count:1},Motion:[0.0d,0.0d,0.0d]}',
      );
      await delay(500);
      const pickup = await next();
      checkpoint("sort-pick-" + (pickup?.op?.kind ?? "idle"));
      if (pickup?.op?.kind !== "collect_item") return false;
      await executeRepairStep(room, body, dimension, pickup, "sort-gold");
      await delay(450);
      if (
        (await count("raw_gold")) !== 1 ||
        (await used()) !== 33 ||
        (await readServerPosition(r, bot)).x < 3.5
      )
        return false;
      await r.command("setblock 9 155 0 iron_ore");
      await delay(400);
      const progress = { mined: false };
      for (let i = 0; i < 6; i++) {
        const step = await next();
        const op = step?.op;
        checkpoint("sort-work-" + (op?.kind ?? "idle"));
        if (
          !step ||
          !op ||
          step.returning ||
          (op.kind === "move_to"
            ? op.position.x < 8
            : op.kind === "dig"
              ? progress.mined ||
                op.position.x !== 9 ||
                op.position.y !== 155 ||
                op.position.z !== 0
              : op.kind !== "look" && op.kind !== "collect_item")
        )
          return false;
        await room.supply(
          step,
          async (action, _phase, _expected, guard) => {
            // As in the runtime, aim only after the controller selects a cut.
            if (action.kind === "dig") {
              const p = action.position;
              const look = await body.execute({
                kind: "look",
                target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
              });
              if (look.status !== "successful") return null;
            }
            const result = await body.execute(
              action,
              undefined,
              false,
              guard ? { confirmDig: guard } : undefined,
            );
            if (result.status !== "successful") return null;
            if (action.kind === "dig") progress.mined = true;
            return body.observe();
          },
          () => true,
        );
        await delay(650);
        if (progress.mined && (await count("raw_iron")) === 40) {
          await r.command(
            "execute store success score #face fixture run execute if block 9 155 0 air if block 0 154 -1 chest if block 0 154 1 crafting_table",
          );
          return (
            (await readScore(r, "#face", "fixture")) === 1 &&
            (await count("raw_gold")) === 1 &&
            (await used()) === 33 &&
            (await readServerPosition(r, bot)).x > 6
          );
        }
      }
      return false;
    }
    const approach = await next();
    checkpoint("unload-start-" + (approach?.op?.kind ?? "idle"));
    if (underground && approach?.op?.kind === "move_to")
      checkpoint(
        "cargo-target-" +
          (approach.op.position.y === home.y
            ? "surface"
            : approach.op.position.y === work.y
              ? "mine"
              : "other"),
      );
    if (
      approach?.op?.kind !== "move_to" ||
      (underground
        ? approach.op.position.y !== work.y ||
          Math.hypot(approach.op.position.x, approach.op.position.z) > 3
        : approach.deposit?.item !== "cobblestone" ||
          approach.storage?.position.x !== home.x ||
          approach.storage.position.y !== home.y ||
          approach.storage.position.z !== home.z)
    )
      return false;
    await executeRepairStep(room, body, dimension, approach, "unload-walk");
    await delay(400);
    const at = await readServerPosition(r, bot);
    if (
      at.y !== box.y ||
      Math.hypot(at.x - 0.5, at.z - (box.z + 0.5)) > 3.7 ||
      (await used()) !== 36
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    let stored = 0;
    for (let i = 0; i < 4; i++) {
      const step = await next();
      checkpoint("unload-next-" + (step?.op?.kind ?? "idle"));
      if (stored && step?.op?.kind === "collect_item") {
        const slots = await used();
        await executeRepairStep(room, body, dimension, step, "unload-step");
        await delay(400);
        const picked = await count("raw_gold");
        checkpoint("unload-picked-" + String(picked));
        return (
          picked === 1 &&
          (await count("raw_iron")) === 40 &&
          (await used()) === slots + 1 &&
          !!roomSchema.parse(store.readRoom()).relay
        );
      }
      if (
        step?.op?.kind !== "open_window" ||
        step.deposit?.item !== "cobblestone"
      )
        return false;
      await executeRepairStep(room, body, dimension, step, "unload-step");
      await delay(350);
      stored += step.deposit.count;
      await r.command(
        `execute store result score #box fixture run execute if items block 0 ${box.y} ${box.z} container.* cobblestone`,
      );
      const slots = await used();
      checkpoint(`unload-stored-${stored}-used-${slots}`);
      if (
        slots >= 36 ||
        (await readScore(r, "#box", "fixture")) !== stored ||
        (await count("cobblestone")) !== 214 - stored ||
        (await count("raw_iron")) !== 40
      )
        return false;
      if (!i) {
        // A new item type needs the slot released by the deposit.
        await expectRconSuccess(
          r,
          `summon item ${underground ? "4.5 154 0.5" : "-2.5 208 2.5"} {Tags:["unload_fixture"],Item:{id:"minecraft:raw_gold",count:1},Motion:[0.0d,0.0d,0.0d]}`,
        );
        await delay(450);
      }
    }
    return false;
  } finally {
    store.close();
    await r.command("kill @e[tag=unload_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -6 207 -5 6 208 7 air");
    await r.command(
      underground
        ? "fill -6 153 -2 26 157 2 air"
        : "fill -2 183 -1 2 184 1 air",
    );
  }
}

export async function stowGearTrial(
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

export async function gearTrial(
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

export async function packedTrial(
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
export async function salvageTrial(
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

export async function nearbySalvageTrial(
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

export async function sparePickTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  // Compare independent returns. With no room the planner can leave on
  // another trip, which would also end the opportunity to make a spare.
  for (const mode of ["full", "space", "consume"] as const) {
    if (!(await returnedPick(client, body, r, bot, mode))) return false;
  }
  return true;
}

async function returnedPick(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: "full" | "space" | "consume",
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 208, z: 5 };
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -6 207 -8 6 207 7 stone",
      "setblock 0 208 5 chest",
      "setblock 1 208 4 crafting_table",
      "tp " + bot + " 0.5 208 1.5 0 0",
      "clear " + bot,
      ...[
        "iron_pickaxe",
        "iron_sword",
        "iron_shovel",
        "iron_axe",
        "iron_hoe",
        "bread 16",
        "torch 48",
        "stick 12",
        "stone_pickaxe",
        mode === "consume" ? "cobblestone 3" : "cobblestone 12",
        "saddle 26",
      ].map((i) => "give " + bot + " " + i),
      ...[
        "head iron_helmet",
        "chest iron_chestplate",
        "legs iron_leggings",
        "feet iron_boots",
      ].map(
        (i) =>
          "item replace entity " + bot + " armor." + i.replace(" ", " with "),
      ),
    ])
      await r.command(cmd);
    await delay(800);
    const dimension = client.survey.context().dimension;
    const experience = initial(dimension, Date.now());
    experience.alarm = "無収穫の調査が継続";
    store.writeRoom(
      roomSchema.parse({
        locks: ["place", "open_window"],
        landmarks: { home },
        experience,
        storageMemory: [
          { dimension, position: home, stock: {}, space: {}, at: Date.now() },
        ],
      }),
    );
    const room = makeRoom(client, store);
    const run: Execute = async (op) => {
      const result = await body.execute(op);
      checkpoint("spare-" + op.kind + "-" + result.status);
      return result.status === "successful" ? body.observe() : null;
    };
    for (const returning of [false, true]) {
      const survey = returning ? home : { ...home, z: -2 };
      await room.supply(
        {
          phase: "survey",
          survey,
          returning,
          ...(returning ? {} : { restartFrom: home }),
          op: {
            kind: "move_to",
            position: { x: 0.5, y: 208, z: returning ? 3.5 : -1.5 },
            range: 0.45,
          },
        },
        run,
        () => true,
      );
    }
    const counts = async () => {
      const values = [];
      for (const item of ["stone_pickaxe", "cobblestone", "stick"])
        values.push(await readInventoryCount(r, bot, item, "#kit", "fixture"));
      checkpoint("spare-counts-" + values.join("-"));
      return values.join("-");
    };
    const next = async () => {
      for (let i = 0; !room.provisionDue && i < 65; i++) await delay(100);
      if (!room.provisionDue) throw new SmokeError("WORLD_FIXTURE_FAILED");
      const view = await body.observe();
      const used = view.self.inventory.filter(
        (i) => i.slot >= 9 && i.slot < 45,
      ).length;
      const step = room.provision(view, () => false);
      checkpoint(
        "spare-" +
          String(used) +
          "-" +
          (step?.op?.kind === "craft"
            ? step.op.item
            : (step?.op?.kind ?? "none")),
      );
      return { step, used };
    };
    if (mode === "space") {
      await expectRconSuccess(r, "clear " + bot + " saddle 1");
      await delay(450);
    }
    if ((await counts()) !== (mode === "consume" ? "1-3-12" : "1-12-12"))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const open = await next();
    if (open.used !== (mode === "space" ? 35 : 36))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (mode === "full") {
      if (open.step?.op?.kind === "craft") {
        await room.supply(open.step, run, () => true);
        await counts();
        return false;
      }
      return (await counts()) === "1-12-12";
    }
    const expected = mode === "consume" ? "2-0-10" : "2-9-10";
    if (
      open.step?.op?.kind !== "craft" ||
      open.step.op.item !== "stone_pickaxe"
    )
      return false;
    await room.supply(open.step, run, () => true);
    if ((await counts()) !== expected) return false;
    await expectRconSuccess(r, "clear " + bot + " saddle 1");
    await delay(600);
    const after = await next();
    return (
      after.used === 35 &&
      !(
        after.step?.op?.kind === "craft" &&
        after.step.op.item === "stone_pickaxe"
      ) &&
      (await counts()) === expected
    );
  } finally {
    store.close();
  }
}

// No ore is exposed until the missing tool or lighting order is ready.
export async function readyPickTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode: "pick" | "torches" = "pick",
) {
  const lighting = mode === "torches";
  const pick = lighting ? "iron_pickaxe" : "stone_pickaxe";
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 208, z: 5 };
  const count = (name: string) =>
    readInventoryCount(r, bot, name, "#ready", "fixture");
  let opens = 0,
    closes = 0,
    transfers = 0;
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -6 207 -8 6 207 7 stone",
      "setblock 0 208 5 chest",
      "setblock 1 208 4 crafting_table",
      ...(lighting
        ? [
            "item replace block 0 208 5 container.0 with charcoal 64",
            "item replace block 0 208 5 container.1 with stick 64",
          ]
        : ["item replace block 0 208 5 container.0 with cobblestone 64"]),
      "tp " + bot + " 0.5 208 2.5 0 18",
      "clear " + bot,
      ...[
        lighting ? pick : "wooden_pickaxe",
        lighting ? "iron_sword" : "stone_sword",
        "iron_shovel",
        "iron_axe",
        lighting ? "iron_hoe" : "stone_hoe",
        "bread 16",
        ...(lighting
          ? [
              "iron_helmet",
              "iron_chestplate",
              "iron_leggings",
              "iron_boots",
              "shield",
            ]
          : ["torch 64", "stick 8"]),
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(700);
    // Equip for the next trip so lighting is the only initial shortage.
    store.writeRoom(roomSchema.parse({ landmarks: { home } }));
    const room = makeRoom(client, store);
    const start = await body.execute({
      kind: "open_window",
      target: { kind: "block", position: home },
    });
    if (start.status !== "successful")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    room.noteInspection(home, await body.observe());
    if ((await body.execute({ kind: "window_close" })).status !== "successful")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Exclude the initial inspection from autonomous restocking costs.
    const materials = async () => {
      const stored = async (item: string) => {
        await r.command(
          `execute store result score #box fixture run data get block 0 208 5 Items[{id:"minecraft:${item}"}].count`,
        );
        return readScore(r, "#box", "fixture");
      };
      const held = await count("torch");
      const fuel = await count("charcoal");
      const sticks = await count("stick");
      const fuelLeft = await stored("charcoal");
      const sticksLeft = await stored("stick");
      const observed = [held, fuel, sticks, fuelLeft, sticksLeft];
      checkpoint("torch-held-box-" + observed.join("-"));
      return { held, fuel, sticks, fuelLeft, sticksLeft };
    };
    if (lighting) {
      const { held, fuel, sticks, fuelLeft, sticksLeft } = await materials();
      if (held || fuel || sticks || fuelLeft !== 64 || sticksLeft !== 64)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    const ore = { x: -1, y: 208, z: 5 };
    let prepared = false,
      cut = false;
    let compared = false;
    // Allow the old one-at-a-time behaviour to finish for comparison.
    for (let i = 0; i < (lighting ? 106 : 10); i++) {
      room.sample();
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      if (!lighting || !op) checkpoint("ready-pick-" + (op?.kind ?? "none"));
      if (!step || !op || (!prepared && op.kind === "move_to")) {
        if (lighting)
          checkpoint(
            "torch-stop-" +
              (op?.kind ?? "none") +
              "-" +
              String(client.survey.context().stock.torch ?? 0),
          );
        return false;
      }
      if (op.kind === "dig") {
        if (
          !prepared ||
          op.position.x !== ore.x ||
          op.position.y !== ore.y ||
          op.position.z !== ore.z ||
          (await body.observe()).self.equipment.hand?.name !== pick
        )
          return false;
        cut = true;
      }
      await room.supply(
        step,
        async (act, _phase, _expected, confirmDig) => {
          if (act.kind === "open_window") opens++;
          if (act.kind === "window_close") closes++;
          if (act.kind === "window_transfer") transfers++;
          const target =
            act.kind === "open_window" && act.target.kind === "block"
              ? act.target.position
              : act.kind === "dig"
                ? act.position
                : undefined;
          if (target)
            await body.execute({
              kind: "look",
              target: {
                x: target.x + 0.5,
                y: target.y + 0.5,
                z: target.z + 0.5,
              },
            });
          const result = await body.execute(
            act,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          );
          if (!lighting || result.status !== "successful")
            checkpoint("ready-action-" + act.kind + "-" + result.status);
          if (lighting && result.status !== "successful")
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(lighting && !prepared ? 120 : 450);
      if (!prepared) {
        if (lighting) {
          const torches = client.survey.context().stock.torch ?? 0;
          if (!compared && torches >= 24) {
            checkpoint(
              "torch-first-" +
                [await count("torch"), opens, closes, transfers].join("-"),
            );
            compared = true;
          }
          if (torches < 128) continue;
          const { held, fuel, sticks, fuelLeft, sticksLeft } =
            await materials();
          const order = roomSchema.parse(store.readRoom()).expedition;
          if (
            held !== 128 ||
            fuel ||
            sticks ||
            fuelLeft !== 32 ||
            sticksLeft !== 32 ||
            order?.made !== 128 ||
            !order.finished ||
            (await count("raw_iron")) !== 0
          )
            return false;
        } else {
          if ((await count("stone_pickaxe")) !== 1) continue;
          await r.command(
            "execute store result score #box fixture run data get block 0 208 5 Items[0].count",
          );
          if (
            (await readScore(r, "#box", "fixture")) !== 61 ||
            (await count("stick")) !== 6 ||
            (await count("wooden_pickaxe")) !== 1 ||
            (await count("raw_iron")) !== 0
          )
            return false;
          checkpoint("ready-pick-crafted");
        }
        prepared = true;
        await r.command("setblock -1 208 5 iron_ore");
        await delay(350);
      }
      if (cut && (await count("raw_iron")) === 1) {
        await r.command(
          "execute store success score #exposed fixture run execute if block -1 208 5 air",
        );
        checkpoint("ready-pick-ore");
        return (
          (await readScore(r, "#exposed", "fixture")) === 1 &&
          (await count(pick)) === 1 &&
          (!lighting || (opens === 2 && closes === 2 && transfers === 2))
        );
      }
    }
    return false;
  } finally {
    if (lighting)
      checkpoint(
        "torch-open-close-transfer-" + [opens, closes, transfers].join("-"),
      );
    store.close();
  }
}
