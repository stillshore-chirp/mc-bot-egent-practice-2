import { describe, it, expect, vi, onTestFinished } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import minecraftData from "minecraft-data";
import type { Bot } from "mineflayer";
import { key, Survey, type Point } from "../../src/minecraft/survey.js";
import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

it("does not treat an isolated structural log, protected chest or locked equipment as available", async () => {
  const { world, store, agent, blocks, send } = setup();
  blocks.set(key(origin), "chest");
  blocks.set(key(target), "spruce_log");
  blocks.set(key({ ...target, y: 69 }), "dirt");
  await send({ op: "zone", zone: { kind: "protect", a: origin, b: origin } });
  const w = {
    ...world,
    trees: () => [target],
    baseChests: () => [origin],
    context: () => ({ ...world.context(), stock: { shield: 1 } }),
  };
  const s = roomSchema.parse(store.readRoom());
  s.locks = ["equip"];
  store.writeRoom(s);
  const room = new ControlRoom(store, w, agent);
  expect(room.provision(view, () => false)).toBeUndefined();
  s.mode = "manual";
  s.locks = [];
  store.writeRoom(s);
  expect(
    new ControlRoom(store, w, agent).provision(view, () => false),
  ).toBeUndefined();
});

it.each([
  "full bag",
  "roomy",
  "move_to",
  "open_window",
  "underground",
  "distant chest",
  "inspection",
] as const)("limits home unload with an active relay (%s)", (mode) => {
  const { store, world, agent, blocks, state } = setup();
  const s = state();
  const home = { x: -112, y: 80, z: -27 };
  const chest = { x: mode === "distant chest" ? -91 : -112, y: 80, z: -24 };
  const work = { x: -112, y: 26, z: -23 };
  const position = { ...work, y: mode === "underground" ? work.y : 73 };
  s.landmarks = { home };
  s.relay = {
    dimension: "overworld",
    work,
    entry: { ...work, x: work.x - 1 },
    chest: { ...work, z: work.z - 1 },
    crafting_table: { ...work, z: work.z + 1 },
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  blocks.set(key(s.relay.chest), "chest");
  blocks.set(key(s.relay.crafting_table), "crafting_table");
  blocks.set(key(chest), "chest");
  if (mode === "open_window" || mode === "move_to") s.locks = [mode];
  if (mode !== "inspection")
    s.storageMemory = [
      {
        dimension: "overworld",
        position: chest,
        stock: { cobblestone: 64 },
        space: { cobblestone: 64 },
        at: Date.now(),
      },
    ];
  store.writeRoom(s);
  const used = mode === "roomy" ? 33 : 36;
  const stock = {
    cobblestone: 214,
    raw_iron: 40,
    iron_pickaxe: 1,
    iron_sword: 1,
    bread: 12,
    torch: 64,
    saddle: used - 9,
  };
  const inventory = Object.entries(stock)
    .flatMap(([name, count]) => {
      const size = name === "saddle" ? 1 : 64;
      return Array.from({ length: Math.ceil(count / size) }, (_, i) => ({
        name,
        count: Math.min(size, count - i * size),
        durability: 100,
      }));
    })
    .map((item, i) => ({ ...item, slot: 9 + i }));
  expect(inventory).toHaveLength(used);
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock, position }),
      baseChests: () => [chest],
    },
    agent,
  );
  const observation = {
    ...view,
    self: { ...view.self, position, inventory },
  } as unknown as PlayerBodyObservation;
  const step = room.provision(observation, () => false);
  const approach = {
    kind: "move_to",
    position: { ...chest, x: chest.x + 0.5, z: chest.z + 0.5 },
  };
  if (mode === "full bag") {
    expect(step).toMatchObject({
      op: approach,
      storage: { position: chest },
      deposit: { item: "cobblestone", count: 64 },
    });
  } else {
    expect(step?.op ?? {}).not.toMatchObject(approach);
    expect(step ?? {}).not.toMatchObject({ storage: { position: chest } });
  }
});

it("stores only unreserved mining surplus up to the free stack space and checks the receipt", async () => {
  const { world, agent, store, blocks, add } = setup();
  blocks.set(key(target), "chest");
  await add(
    { kind: "supply", item: "cobblestone", count: 12 },
    { when: "at", time: Date.now() + 60000 },
  );
  let n = 50;
  const stock = { cobblestone: 60, diamond_pickaxe: 1, raw_iron: 2 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      baseChests: () => [target],
      context: () => ({ ...world.context(), stock }),
    },
    agent,
  );
  const next = (slots = 34) =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: Array.from({ length: slots }, (_, i) => ({
            slot: i + 9,
            name: "stone",
            count: 1,
          })),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  const step = async (received = true) => {
    const a = next();
    if (!a) throw Error();
    const ops: string[] = [];
    await room.supply(
      a,
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "window_transfer") {
          expect(op).toMatchObject({
            direction: "inventory_to_window",
            item: "cobblestone",
            count: 14,
          });
          if (received) {
            n += 14;
            stock.cobblestone -= 14;
          }
        }
        const slots = Array.from({ length: 63 }, (_, i) =>
          i === 0
            ? { name: "cobblestone", count: n }
            : i < 27
              ? { name: "stone", count: 64 }
              : null,
        );
        return {
          ...view,
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            slots,
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
    return ops;
  };
  expect(await step()).toEqual(["open_window", "window_close"]);
  expect(next()?.deposit).toEqual({ item: "cobblestone", count: 14 });
  expect(await step()).toEqual([
    "open_window",
    "window_transfer",
    "window_close",
  ]);
  expect(stock).toEqual({ cobblestone: 46, diamond_pickaxe: 1, raw_iron: 2 });
  expect(next()?.deposit).toBeUndefined();
});

it("leaves the safety reserve and job materials in place even without any other tools", async () => {
  const { world, agent, store, blocks, add } = setup();
  await add(
    { kind: "supply", item: "cobblestone", count: 12 },
    { when: "at", time: Date.now() + 60000 },
  );
  blocks.set(key(target), "chest");
  const stock = { cobblestone: 45 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      baseChests: () => [target],
      context: () => ({ ...world.context(), stock }),
    },
    agent,
  );
  const next = (slots = 34) =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: Array.from({ length: slots }, (_, i) => ({
            slot: i + 9,
            name: "stone",
            count: 1,
          })),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  const scan = next();
  if (!scan) throw Error();
  const exec = vi.fn(
    async () =>
      ({
        ...view,
        window: {
          id: 1,
          type: "minecraft:generic_9x3",
          slots: Array.from({ length: 63 }, () => null),
          selectedItem: null,
          inventoryStart: 27,
          inventoryEnd: 63,
        },
      }) as unknown as PlayerBodyObservation,
  );
  await room.supply(scan, exec, () => true);
  const deposit = next();
  expect(deposit?.deposit).toEqual({ item: "cobblestone", count: 1 });
  stock.cobblestone = 44;
  if (!deposit) throw Error();
  await room.supply(deposit, exec, () => true);
  expect(exec.mock.calls.flat()).not.toContainEqual(
    expect.objectContaining({ kind: "window_transfer" }),
  );
  expect(next()?.deposit).toBeUndefined();
});

it.each([
  "near",
  "roomy",
  "distant",
  "unknown",
  "full",
  "locked",
  "reserved",
  "last",
])(
  "stows duplicate armor during ordinary life only within reach (%s)",
  async (mode) => {
    const { store, world, agent, blocks, add } = setup();
    const p = mode === "distant" ? { ...target, x: 12 } : target;
    blocks.set(key(p), "chest");
    if (mode === "reserved")
      await add(
        { kind: "supply", item: "netherite_leggings", count: 2 },
        { when: "at", time: Date.now() + 60000 },
      );
    const state = roomSchema.parse(store.readRoom());
    if (mode !== "unknown")
      state.storageMemory = [
        {
          dimension: "overworld",
          position: p,
          at: Date.now(),
          stock: {},
          space: { bow: mode === "full" ? 0 : 10 },
        },
      ];
    if (mode === "locked") state.locks.push("open_window");
    store.writeRoom(state);
    const n = mode === "last" ? 1 : 3;
    const size = mode === "roomy" ? 34 : 35;
    const stock = { netherite_leggings: n, saddle: size - n };
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [p],
        context: () => ({ ...world.context(), stock }),
      },
      agent,
    );
    const step = room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: Array.from({ length: size }, (_, i) => ({
            slot: i + 9,
            name: i < n ? "netherite_leggings" : "saddle",
            count: 1,
          })),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    if (mode === "near") {
      expect(step?.op?.kind).toBe("open_window");
      expect(step?.deposit).toEqual({ item: "netherite_leggings", count: 2 });
      if (!step) throw Error();
      blocks.set(key({ ...p, x: p.x + 1, y: p.y - 1 }), "stone");
      const attempts: string[] = [];
      await room.supply(
        step,
        async (op) => {
          attempts.push(op.kind);
          return null;
        },
        () => true,
      );
      expect(attempts).toEqual(["open_window"]);
    } else expect(step?.deposit).toBeUndefined();
  },
);

it.each([
  "near",
  "roomy",
  "last",
  "fragile",
  "other",
  "equipped",
  "reserved",
  "needed",
  "distant",
  "changed",
  "wear",
] as const)(
  "stows a wooden starter only with a usable replacement (%s)",
  async (mode) => {
    const { store, world, agent, blocks, add } = setup();
    const p = mode === "distant" ? { ...target, x: 10 } : target;
    blocks.set(key(p), "chest");
    const starter = "wooden_pickaxe";
    const replacement = mode === "other" ? "iron_axe" : "iron_pickaxe";
    if (mode === "reserved" || mode === "needed")
      await add(
        {
          kind: "supply",
          item: mode === "reserved" ? starter : replacement,
          count: 1,
        },
        { when: "at", time: Date.now() + 60000 },
      );
    const state = roomSchema.parse(store.readRoom());
    state.storageMemory = [
      {
        dimension: "overworld",
        position: p,
        at: Date.now(),
        stock: {},
        space: { bow: 2 },
      },
    ];
    store.writeRoom(state);
    const used = mode === "roomy" ? 34 : 36;
    const wood = { slot: 9, name: starter, durability: 58, count: 1 };
    const better = {
      slot: 10,
      name: replacement,
      durability: mode === "fragile" ? 1 : 120,
      count: 1,
    };
    const bag = [wood, ...(mode === "last" ? [] : [better])];
    while (bag.length < used)
      bag.push({
        slot: bag.length + 9,
        name: "saddle",
        count: 1,
        durability: 0,
      });
    const stock: Record<string, number> = {
      [starter]: 1,
      [replacement]: mode === "last" ? 0 : 1,
      saddle: used - bag.filter((i) => i.name !== "saddle").length,
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [p],
        context: () => ({ ...world.context(), stock }),
      },
      agent,
    );
    const observe = () =>
      ({
        ...view,
        self: {
          ...view.self,
          inventory: bag,
          equipment: { hand: mode === "equipped" ? wood : undefined },
        },
      }) as unknown as PlayerBodyObservation;
    const plan = room.provision(observe(), () => false);
    if (mode !== "near" && mode !== "changed" && mode !== "wear") {
      expect(plan?.deposit).toBeUndefined();
      return;
    }
    expect(plan?.deposit).toEqual({ item: starter, count: 1 });
    if (!plan) throw Error();
    const actions: string[] = [];
    await room.supply(
      plan,
      async (op) => {
        actions.push(op.kind);
        if (op.kind !== "open_window") return null;
        if (mode === "changed") stock[replacement] = 0;
        if (mode === "wear") better.durability = 1;
        return {
          ...observe(),
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            title: "",
            slots: Array.from({ length: 63 }, () => null),
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
          },
        };
      },
      () => true,
    );
    expect(actions.includes("window_transfer")).toBe(mode === "near");
  },
);

it.each([
  "full",
  "reserved",
  "roomy",
  "surface",
  "mine",
  "recipe frees slot",
] as const)(
  "makes pickaxe space with one stack of snowballs (%s)",
  async (mode) => {
    const { store, world, agent, blocks, add, state } = setup();
    blocks.set(key(target), "chest");
    blocks.set(key({ ...origin, x: -1 }), "crafting_table");
    if (mode === "reserved")
      await add(
        { kind: "supply", item: "snowball", count: 1 },
        { when: "at", time: Date.now() + 60000 },
      );
    const s = state();
    s.landmarks = { home: target };
    const work = { x: -30, y: 16, z: 3 };
    let position = origin;
    if (mode === "surface" || mode === "mine") {
      s.relay = {
        dimension: "overworld",
        work,
        entry: { ...work, x: -31 },
        chest: { ...work, z: 2 },
        crafting_table: { ...work, z: 4 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      };
      blocks.set(key(s.relay.chest), "chest");
      blocks.set(key(s.relay.crafting_table), "crafting_table");
      position = mode === "surface" ? { x: -10, y: 53, z: 22 } : work;
    }
    s.storageMemory = [
      {
        dimension: "overworld",
        position: target,
        at: Date.now(),
        stock: { stone: 26 * 64 },
        space: mode === "surface" ? { bow: 1 } : { bow: 1, snowball: 16 },
      },
    ];
    store.writeRoom(s);
    const used = mode === "roomy" ? 33 : 36;
    const stock = {
      iron_ingot: 61,
      stick: mode === "recipe frees slot" ? 2 : 5,
      cobblestone: 27,
      iron_sword: 1,
      bread: 12,
      torch: 64,
      snowball: 35,
      saddle: used - 9,
    };
    const inventory = Object.entries(stock)
      .flatMap(([name, amount]) => {
        const stackSize =
          name === "snowball"
            ? 16
            : name === "saddle" || name === "iron_sword"
              ? 1
              : 64;
        return Array.from(
          { length: Math.ceil(amount / stackSize) },
          (_, i) => ({
            name,
            stackSize,
            count: Math.min(stackSize, amount - i * stackSize),
          }),
        );
      })
      .map((item, i) => ({ ...item, slot: i + 9 }));
    expect(inventory).toHaveLength(used);
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, stock }),
        recipe: survey.recipe.bind(survey),
        baseChests: () => [target],
      },
      agent,
    );
    const observe = () =>
      ({
        ...view,
        self: {
          ...view.self,
          position,
          inventory: [...inventory],
          equipment: { "off-hand": { name: "shield" } },
        },
      }) as unknown as PlayerBodyObservation;
    const next = () => room.provision(observe(), () => false);
    const first = next();
    const pick = { kind: "craft", item: "iron_pickaxe", count: 1 };
    if (mode === "mine") {
      expect(first?.deposit).toBeUndefined();
      expect(first?.storage?.position).not.toEqual(target);
      return;
    }
    if (mode === "surface") {
      expect(first).toMatchObject({
        op: { kind: "move_to" },
        storage: { position: target },
        deposit: { item: "snowball", count: 16 },
      });
      position = origin;
      return;
    }
    if (mode === "roomy" || mode === "recipe frees slot") {
      expect(first?.op).toMatchObject(pick);
      return;
    }
    if (mode === "reserved") {
      expect(first?.deposit).toBeUndefined();
      expect(first?.op?.kind).not.toBe("craft");
      return;
    }
    expect(first).toMatchObject({
      storage: { position: target },
      deposit: { item: "snowball", count: 16 },
    });
    if (!first) throw Error("missing snowball deposit");
    // Only one empty chest slot. A second stack must stay in the pack.
    let stored = 0;
    await room.supply(
      first,
      async (op) => {
        if (op.kind === "window_close") return observe();
        if (op.kind === "window_transfer") {
          expect(op).toMatchObject({
            direction: "inventory_to_window",
            item: "snowball",
            count: 16,
          });
          const index = inventory.findIndex((i) => i.name === op.item);
          expect(inventory[index]?.count).toBe(op.count);
          inventory.splice(index, 1);
          stock.snowball -= op.count;
          stored += op.count;
        }
        return {
          ...observe(),
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            inventoryStart: 27,
            inventoryEnd: 63,
            selectedItem: null,
            slots: Array.from({ length: 63 }, (_, slot) => {
              if (slot < 26) return { slot, name: "stone", count: 64 };
              if (slot === 26 && stored)
                return { slot, name: "snowball", count: stored };
              return null;
            }),
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
    expect(stored).toBe(16);
    expect(inventory).toHaveLength(35);
    expect(stock.snowball).toBe(19);
    expect(next()?.op).toMatchObject(pick);
  },
);

it.each([
  "full relay",
  "stick reserved",
  "coal reserved",
  "four sticks",
  "excess sticks",
  "late change",
  "no torch space",
  "craft locked",
  "roomy",
  "two sticks",
  "three ingots",
] as const)(
  "makes pickaxe space with surplus sticks at a full relay (%s)",
  async (mode) => {
    const { store, world, agent, blocks, add, state } = setup();
    if (mode === "stick reserved" || mode === "coal reserved")
      await add(
        mode === "stick reserved"
          ? { kind: "supply", item: "stick", count: 1 }
          : { kind: "supply", item: "coal", count: 52 },
        { when: "at", time: Date.now() + 60000 },
      );
    const s = state();
    const work = { x: -30, y: 16, z: 3 };
    const chest = { ...work, z: 2 };
    const table = { ...work, z: 4 };
    const full = { at: Date.now(), stock: { stone: 27 * 64 } };
    s.landmarks = { home: target };
    s.relay = {
      dimension: "overworld",
      work,
      entry: { ...work, x: -31 },
      chest,
      crafting_table: table,
      placed: ["chest", "crafting_table"],
      visits: 1,
      cache: full,
    };
    s.storageMemory = [
      { ...full, dimension: "overworld", position: chest, space: { bow: 0 } },
    ];
    if (mode === "craft locked") s.locks.push("craft");
    store.writeRoom(s);
    blocks.set(key(chest), "chest");
    blocks.set(key(table), "crafting_table");
    const used = mode === "roomy" ? 35 : 36;
    const stock: Record<string, number> = {
      iron_ingot: mode === "three ingots" ? 3 : 58,
      stick:
        mode === "two sticks"
          ? 2
          : mode === "four sticks"
            ? 4
            : mode === "excess sticks"
              ? 5
              : 3,
      coal: 52,
      torch: mode === "no torch space" ? 190 : 134,
      bread: 12,
      iron_sword: 1,
      saddle: used - 8,
    };
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position: work,
          stock: { ...stock },
        }),
        recipe: survey.recipe.bind(survey),
        baseChests: () => [chest],
        blockLight: () => 12,
      },
      agent,
    );
    const observe = () => {
      const inventory = Object.entries(stock)
        .flatMap(([name, amount]) => {
          const stackSize = ["saddle", "iron_sword", "iron_pickaxe"].includes(
            name,
          )
            ? 1
            : 64;
          return Array.from(
            { length: Math.ceil(amount / stackSize) },
            (_, i) => ({
              name,
              stackSize,
              count: Math.min(stackSize, amount - i * stackSize),
            }),
          );
        })
        .map((item, i) => ({ ...item, slot: i + 9 }));
      expect(inventory).toHaveLength(used);
      return {
        ...view,
        self: {
          ...view.self,
          position: work,
          inventory,
          equipment: { "off-hand": { name: "shield" } },
        },
      } as unknown as PlayerBodyObservation;
    };
    const next = () => room.provision(observe(), () => false);
    const first = next();
    const pick = { kind: "craft", item: "iron_pickaxe", count: 1 };
    if (["roomy", "two sticks", "three ingots"].includes(mode)) {
      expect(first?.op).toMatchObject(pick);
      return;
    }
    if (mode === "late change") {
      expect(first?.op).toMatchObject({
        kind: "craft",
        item: "torch",
        count: 4,
      });
      if (!first) throw Error("missing torch preparation");
      stock.stick = 2;
      const run = vi.fn();
      await room.supply(first, run, () => true);
      expect(run).not.toHaveBeenCalled();
      expect(next()?.op).toMatchObject(pick);
      return;
    }
    if (mode === "four sticks") {
      expect(first?.op).toMatchObject({
        kind: "craft",
        item: "torch",
        count: 8,
      });
      return;
    }
    if (mode !== "full relay") {
      expect(first?.op ?? {}).not.toMatchObject({
        kind: "craft",
        item: "torch",
      });
      if (mode === "craft locked") expect(first?.op?.kind).not.toBe("craft");
      return;
    }
    const torch = { kind: "craft", item: "torch", count: 4 };
    for (const expected of [torch, pick]) {
      const step = expected === torch ? first : next();
      expect(step?.op).toMatchObject(expected);
      if (!step) throw Error("missing craft");
      await room.supply(
        step,
        async (op) => {
          expect(op).toMatchObject(expected);
          const recipe = survey.recipe(expected.item, stock);
          if (!recipe || recipe.missing) throw Error("missing ingredients");
          for (const [item, n] of Object.entries(recipe.input))
            stock[item] = (stock[item] ?? 0) - n;
          stock[expected.item] = (stock[expected.item] ?? 0) + recipe.count;
          return observe();
        },
        () => true,
      );
    }
    expect(stock).toMatchObject({
      iron_ingot: 55,
      coal: 51,
      torch: 138,
      stick: 0,
      iron_pickaxe: 1,
    });
  },
);

const passingItems = [
  "dirt",
  "egg",
  "string",
  "raw_copper",
  "birch_sapling",
  "spruce_sapling",
] as const;

describe.each(passingItems)("nearby cargo %s", (item) => {
  const dirt = item === "dirt";
  const copper = item === "raw_copper";
  const sapling = item.endsWith("_sapling");
  // Transfers drain the first matching slot before touching the second.
  const stacks = [
    { mode: "stack", piles: [64, 62], reserved: 0, count: 64 },
    { mode: "partial", piles: [62, 64], reserved: 64, count: 62 },
    { mode: "no slot", piles: [62, 64], reserved: 65, count: 0 },
    { mode: "full first", piles: [64, 62], reserved: 64, count: 0 },
    { mode: "reordered", piles: [62, 64], reserved: 64, count: 62 },
  ] as const;
  it.each([
    "near",
    "roomy",
    "reserved",
    "distant",
    "occluded",
    "small",
    "locked",
    "less",
    "changed",
    "stale",
    "freed",
    ...(copper ? stacks.map((s) => s.mode) : []),
    ...(sapling
      ? ([
          "full bag",
          "stump",
          "other stump",
          "cutting",
          "partial fit",
        ] as const)
      : []),
  ] as const)(
    "puts away surplus only at a known nearby chest under pressure (%s)",
    async (mode) => {
      const { store, world, blocks, agent, add } = setup();
      const p = mode === "distant" ? { ...target, x: 10 } : target;
      blocks.set(key(p), "chest");
      const stack = stacks.find((s) => s.mode === mode);
      const count =
        stack?.count ??
        {
          dirt: 64,
          egg: 2,
          string: 7,
          raw_copper: 24,
          birch_sapling: 3,
          spruce_sapling: 2,
        }[item];
      const reserved = stack?.reserved ?? Number(mode === "reserved");
      if (reserved)
        await add(
          { kind: "supply", item, count: reserved },
          { when: "at", time: Date.now() + 60000 },
        );
      const state = roomSchema.parse(store.readRoom());
      if (mode === "locked") state.locks.push("open_window");
      if (mode === "cutting")
        state.woodcut = {
          dimension: "overworld",
          root: { ...origin, x: 6 },
          repeated: true,
          until: Date.now() + 120000,
        };
      state.storageMemory = [
        {
          dimension: "overworld",
          position: p,
          at: Date.now(),
          stock: { [item]: 5 },
          space: { [item]: stack ? 64 : mode === "small" ? count - 1 : count },
        },
      ];
      store.writeRoom(state);
      const used = mode === "roomy" ? 33 : mode === "full bag" ? 36 : 34;
      const less = mode === "less";
      const amount = stack
        ? 126
        : (dirt ? 96 : count) - Number(less && (dirt || copper));
      const name = less && !dirt && !copper ? "bone" : item;
      const slots = Math.ceil(amount / 64);
      const stock: Record<string, number> = {
        [name]: amount,
        saddle: used - slots,
      };
      let bag = Array.from({ length: used }, (_, n) => ({
        slot: n + 9,
        name: n < slots ? name : "saddle",
        count:
          stack?.piles[n] ?? (n < slots ? Math.min(64, amount - 64 * n) : 1),
      }));
      // visibleFloor tests the block immediately below the supplied point.
      const above = { ...p, y: p.y + 1 };
      const visibleFloor = vi.fn(
        (q: Point) => mode !== "occluded" || key(q) !== key(above),
      );
      const room = new ControlRoom(
        store,
        {
          ...world,
          visibleFloor,
          baseChests: () => [p],
          context: () => ({ ...world.context(), stock }),
        },
        agent,
      );
      // A saved stump outside planting reach still needs its own species.
      if (mode === "stump" || mode === "other stump")
        room.rememberCut(
          "overworld",
          { ...origin, x: 6 },
          mode === "stump" ? item.replace("_sapling", "_log") : "oak_log",
        );
      const observe = () =>
        ({
          ...view,
          self: { ...view.self, inventory: bag },
        }) as unknown as PlayerBodyObservation;
      const step = room.provision(observe(), () => false);
      if (mode === "occluded") expect(visibleFloor).toHaveBeenCalledWith(above);
      const transfer =
        mode === "near" ||
        mode === "full bag" ||
        mode === "other stump" ||
        !!stack?.count;
      if (
        !transfer &&
        !["changed", "stale", "freed", "partial fit"].includes(mode)
      ) {
        expect(step?.deposit).toBeUndefined();
        return;
      }
      expect(step?.deposit).toEqual({ item, count });
      if (!step) throw Error();
      const transfers: PlayerOperation[] = [];
      await room.supply(
        step,
        async (op) => {
          if (op.kind === "window_transfer") transfers.push(op);
          const moved = sapling && op.kind === "window_transfer";
          if (op.kind !== "open_window" && !moved) return null;
          if (moved) {
            stock[item] = amount - op.count;
            bag = bag.filter((slot) => slot.name !== item);
          }
          if (mode === "reordered")
            bag = bag.map((slot, i) =>
              i < 2 ? { ...slot, count: i === 0 ? 64 : 62 } : slot,
            );
          if (mode === "changed") stock[item] = amount - 1;
          if (mode === "freed") bag.pop();
          return {
            ...observe(),
            window: {
              id: 1,
              type: "minecraft:generic_9x3",
              title: "",
              slots: Array.from({ length: 63 }, (_, n) => {
                if (n >= 27) return null;
                if (moved && n === 0)
                  return { slot: n, name: item, count: op.count };
                if (mode === "partial fit" && n === 0)
                  return { slot: n, name: item, count: 63 };
                if (mode === "stale" && item === "egg" && n === 0)
                  return { slot: n, name: "egg", count: 15 };
                return mode === "stale" || mode === "partial fit"
                  ? { slot: n, name: "stone", count: 64 }
                  : null;
              }),
              selectedItem: null,
              inventoryStart: 27,
              inventoryEnd: 63,
            },
          } as unknown as PlayerBodyObservation;
        },
        () => true,
      );
      expect(transfers).toEqual(
        transfer && mode !== "reordered"
          ? [
              {
                kind: "window_transfer",
                direction: "inventory_to_window",
                item,
                count,
              },
            ]
          : [],
      );
      if (sapling && transfer)
        expect(
          roomSchema.parse(store.readRoom()).storageMemory?.[0]?.stock[item],
        ).toBe(count);
    },
  );
});

it("makes room before gathering food only when the yield cannot fit", async () => {
  const { store, world, blocks, agent } = setup();
  blocks.set(key(target), "chest");
  const state = roomSchema.parse(store.readRoom());
  state.garden = {
    dimension: "overworld",
    anchor: origin,
    plots: [0, 1, 2, 3].map((z) => ({ ...origin, z })),
  };
  state.storageMemory = [
    {
      dimension: "overworld",
      position: target,
      at: Date.now(),
      stock: {},
      space: { bow: 2 },
    },
  ];
  store.writeRoom(state);
  const stock: Record<string, number> = { netherite_leggings: 5, saddle: 31 };
  const w = {
    ...world,
    baseChests: () => [target],
    context: () => ({ ...world.context(), stock, health: 5, food: 16 }),
  };
  const plan = (size: number, wheat: number) => {
    stock.saddle = size - 5 - (wheat ? 1 : 0);
    stock.wheat = wheat;
    const room = new ControlRoom(store, w, agent);
    const next = room.provision(
      {
        ...view,
        self: {
          ...view.self,
          position: origin,
          inventory: Array.from({ length: size }, (_, i) => ({
            slot: i + 9,
            name:
              i < 5
                ? "netherite_leggings"
                : i === 5 && wheat
                  ? "wheat"
                  : "saddle",
            count: i === 5 && wheat ? wheat : 1,
            stackSize: i === 5 && wheat ? 64 : 1,
          })),
        },
        perception: {
          ...view.perception,
          nearbyDroppedItems: {
            entities: [
              {
                id: 17,
                position: { ...origin, x: 1, dimension: "overworld" },
                distance: 1,
                droppedItem: { name: "wheat", count: 3 },
              },
            ],
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    return { room, next };
  };
  expect(plan(35, 0).next?.op).toEqual({ kind: "collect_item", entityId: 17 });
  expect(plan(36, 1).next?.op).toEqual({ kind: "collect_item", entityId: 17 });
  const { room, next } = plan(36, 0);
  expect(next?.deposit).toEqual({ item: "netherite_leggings", count: 2 });
  if (!next) throw Error();
  stock.netherite_leggings = 1;
  const ops: string[] = [];
  await room.supply(
    next,
    async (op) => {
      ops.push(op.kind);
      return {
        ...view,
        window: {
          id: 1,
          type: "minecraft:generic_9x3",
          slots: Array.from({ length: 63 }, () => null),
          selectedItem: null,
          inventoryStart: 27,
          inventoryEnd: 63,
        },
      } as unknown as PlayerBodyObservation;
    },
    () => true,
  );
  expect(ops).not.toContain("window_transfer");
});

it("does not interrupt work for unchanged storage every two minutes and refreshes after restocking", async () => {
  const { store, world, agent, blocks } = setup();
  blocks.set(key(target), "chest");
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  try {
    const room = new ControlRoom(
      store,
      { ...world, baseChests: () => [target] },
      agent,
    );
    const check = async (minute: number, stock = false) => {
      clock.mockReturnValue(start + minute * 60000);
      const trip = room.provision(view, () => false);
      if (trip?.op?.kind !== "open_window") return false;
      await room.supply(
        trip,
        async () =>
          ({
            ...view,
            window: {
              id: 1,
              type: "minecraft:generic_9x3",
              selectedItem: null,
              inventoryStart: 27,
              inventoryEnd: 63,
              slots: Array.from({ length: 63 }, (_, i) =>
                stock && i === 0 ? { name: "iron_helmet", count: 1 } : null,
              ),
            },
          }) as unknown as PlayerBodyObservation,
        () => true,
      );
      return true;
    };
    expect(room.observedEmpty(target, "overworld")).toBe(false);
    expect(await check(0)).toBe(true);
    expect(room.observedEmpty(target, "overworld")).toBe(true);
    expect(room.observedEmpty(origin, "overworld")).toBe(false);
    expect(room.observedEmpty(target, "the_nether")).toBe(false);
    clock.mockReturnValue(start + 120000);
    expect(room.observedEmpty(target, "overworld")).toBe(true);
    for (const minute of [2, 4, 6, 8, 10, 30])
      expect(await check(minute)).toBe(false);
    const restarted = new ControlRoom(
      store,
      { ...world, baseChests: () => [target] },
      agent,
    );
    expect(restarted.observedEmpty(target, "overworld")).toBe(true);
    expect(restarted.provision(view, () => false)?.op?.kind).not.toBe(
      "open_window",
    );
    const window = {
      id: 1,
      type: "minecraft:generic_9x3",
      selectedItem: null,
      inventoryStart: 27,
      inventoryEnd: 63,
      slots: Array.from({ length: 63 }, () => null),
    };
    const inspect = (dimension: string, p: Point) =>
      room.noteInspection(p, {
        ...view,
        dimension,
        window,
      } as unknown as PlayerBodyObservation);
    inspect("the_nether", target);
    inspect("overworld", origin);
    expect(room.observedEmpty(target, "overworld")).toBe(true);
    room.noteInspection(target, {
      ...view,
      window: {
        ...window,
        slots: [{ name: "iron_helmet", count: 1 }, ...window.slots.slice(1)],
      },
    } as unknown as PlayerBodyObservation);
    expect(room.observedEmpty(target, "overworld")).toBe(false);
    clock.mockReturnValue(start + 32 * 60000);
    expect(room.provision(view, () => false)).toMatchObject({
      take: { item: "iron_helmet" },
    });
    inspect("overworld", target);
    expect(await check(34)).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

it.each(["shallow", "deep", "oxygen", "protected", "locked", "enemy"])(
  "finishes a storage approach only on a usable shelf (%s)",
  async (mode) => {
    const { world, blocks, send, room } = setup();
    const chest = { x: 5, y: 70, z: 0 };
    const landing = { x: 3, y: 70, z: 0 };
    const wet = {
      ...view,
      self: { ...view.self, inWater: true, oxygen: mode === "oxygen" ? 4 : 20 },
      perception: {
        ...view.perception,
        nearbyHostiles: {
          entities: mode === "enemy" ? [{ health: 20, distance: 4 }] : [],
        },
      },
    } as unknown as PlayerBodyObservation;
    let position = origin;
    for (let x = 0; x <= 5; x++) blocks.set(key({ x, y: 69, z: 0 }), "stone");
    for (const x of [2, 3, 4]) blocks.set(key({ x, y: 70, z: 0 }), "water");
    if (mode === "deep") {
      blocks.set(key({ ...landing, y: 69 }), "water");
      blocks.set(key({ ...landing, x: 1 }), "stone");
    }
    blocks.set(key(chest), "chest");
    const ctx = world.context();
    Object.assign(world, {
      baseChests: () => [chest],
      context: () => ({ ...ctx, position, stock: {} }),
    });
    const start = room.provision(view, () => false);
    if (!start || !("storage" in start) || start.op?.kind !== "move_to")
      throw Error("storage trip");
    await room.supply(
      start,
      async () => {
        position = landing;
        return wet;
      },
      () => true,
    );
    if (mode === "locked")
      await send({ op: "mode", mode: "auto", locks: ["open_window"] });
    if (mode === "protected")
      await send({ op: "zone", zone: { kind: "protect", a: chest, b: chest } });
    const decision = room.provision(wet, () => false);
    if (mode === "shallow") {
      expect(decision?.op).toMatchObject({
        kind: "open_window",
        target: { position: chest },
      });
      return;
    }
    expect(decision?.op?.kind).toBe("move_to");
    if (!decision) throw Error();
    await room.supply(
      decision,
      async () => {
        position = origin;
        return view;
      },
      () => true,
    );
    expect(room.provision(view, () => false)?.op).not.toEqual(start.op);
    if (mode === "oxygen") {
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61000);
      try {
        expect(room.provision(view, () => false)?.op).toEqual(start.op);
      } finally {
        clock.mockRestore();
      }
    }
  },
);

it.each([33, 34, 35, 36])(
  "counts only backpack and hotbar slots before depositing (%i occupied)",
  (slots) => {
    const { store, world, agent, blocks } = setup();
    blocks.set(key(target), "chest");
    const stock = {
      cobblestone: 96,
      iron_sword: 1,
      iron_pickaxe: 1,
      bread: 12,
      torch: 24,
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [target],
        context: () => ({ ...world.context(), stock }),
      },
      agent,
    );
    room.noteInspection(target, {
      ...view,
      window: {
        id: 1,
        title: "Chest",
        type: "generic_9x3",
        inventoryStart: 27,
        inventoryEnd: 63,
        selectedItem: null,
        slots: Array.from({ length: 63 }, () => null),
      },
    });
    const inventory = [
      5,
      6,
      7,
      8,
      45,
      ...Array.from({ length: slots }, (_, i) => i + 9),
    ].map((slot) => ({ slot, name: "stone", count: 1 }));
    const step = room.provision(
      {
        ...view,
        self: { ...view.self, inventory },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    expect(!!step?.deposit).toBe(slots >= 34);
  },
);

it("reconsiders the shelter chest after pursuit clears without requiring a bed", () => {
  const { store, world, agent, blocks } = setup();
  const chest = { ...origin, x: 5 };
  blocks.set(key(chest), "chest");
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: origin },
      losses: [
        {
          site: origin,
          dimension: "overworld",
          at: Date.now() - 35000,
          failed: false,
        },
      ],
    }),
  );
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), health: 14.17, food: 17 }),
      baseChests: (home?: Point) => (home ? [chest] : []),
    },
    agent,
  );
  const enemy = {
    health: 20,
    distance: 5,
    position: { ...chest, dimension: "overworld" },
  };
  const risk = {
    ...view,
    perception: { ...view.perception, nearbyHostiles: { entities: [enemy] } },
  } as unknown as PlayerBodyObservation;
  expect(room.provision(risk, () => false)).not.toMatchObject({
    storage: { position: chest },
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6000);
  onTestFinished(() => {
    clock.mockRestore();
  });
  expect(room.provision(view, () => false)).toMatchObject({
    storage: { position: chest },
  });
});

function restockedHome(
  mode: "return" | "stale" | "fresh" | "stocked" | "far" | "known",
) {
  const { store, world, agent, blocks, state } = setup();
  const near = { ...origin, x: mode === "far" ? 20 : 3 };
  const mate = { ...near, z: 1 };
  const other = { ...origin, x: -3, z: 1 };
  const boxes = mode === "known" ? [mate, near, other] : [mate, near];
  for (const p of boxes) blocks.set(key(p), "chest");
  const s = state();
  s.landmarks = { home: origin };
  const at = Date.now() - (mode === "fresh" ? 1000 : 30 * 60_000);
  const dimension = "overworld";
  s.storageMemory = [
    { position: mate, mate: near, dimension, at, stock: {}, space: {} },
  ];
  if (mode === "known")
    s.storageMemory.push({
      position: other,
      dimension,
      at: Date.now(),
      stock: { bread: 12 },
      space: {},
    });
  store.writeRoom(s);
  let position = mode === "return" ? { ...origin, y: 65, x: -3 } : origin;
  const stock: Record<string, number> =
    mode === "stocked"
      ? {
          bread: 4,
          torch: 24,
          shield: 1,
          iron_sword: 1,
          iron_pickaxe: 1,
          iron_axe: 1,
          iron_shovel: 1,
          iron_hoe: 1,
          iron_helmet: 1,
          iron_chestplate: 1,
          iron_leggings: 1,
          iron_boots: 1,
        }
      : { wooden_sword: 1, wooden_pickaxe: 1 };
  const room = () =>
    new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          ...(mode === "return" ? { health: 11, food: 17 } : {}),
          stock: { ...stock },
        }),
        baseChests: () => (mode === "stale" || mode === "return" ? [] : boxes),
        chestMate: (p) =>
          key(p) === key(near) ? mate : key(p) === key(mate) ? near : undefined,
      },
      agent,
    );
  return {
    room,
    near,
    mate,
    other,
    stock,
    state,
    at,
    switchSide: () => {
      position = { ...origin, z: 1 };
    },
  };
}

it.each([0, 12])(
  "refreshes an old double chest once and takes only the bread deficit (%i available)",
  async (initial) => {
    const f = restockedHome("stale");
    const room = f.room();
    const first = room.provision(view, () => false);
    expect(first).toMatchObject({
      op: { kind: "open_window", target: { kind: "block", position: f.near } },
      storage: { position: f.near },
    });
    if (!first) throw Error();
    let bread = initial;
    const operations: string[] = [];
    const execute: Parameters<ControlRoom["supply"]>[1] = async (op) => {
      operations.push(op.kind);
      if (op.kind === "window_close") return view;
      if (op.kind === "window_transfer") {
        expect(op).toMatchObject({
          direction: "window_to_inventory",
          item: "bread",
          count: 4,
        });
        bread -= op.count;
        f.stock.bread = (f.stock.bread ?? 0) + op.count;
      }
      return {
        ...view,
        window: {
          id: 1,
          type: "minecraft:generic_9x6",
          inventoryStart: 54,
          inventoryEnd: 90,
          selectedItem: null,
          slots: Array.from({ length: 90 }, (_, i) =>
            i === 53 && bread ? { name: "bread", count: bread } : null,
          ),
        },
      } as unknown as PlayerBodyObservation;
    };
    await room.supply(first, execute, () => true);
    expect(operations).toEqual(["open_window", "window_close"]);
    const memory = f.state().storageMemory;
    expect(memory).toHaveLength(1);
    expect(memory?.[0]?.at).toBeGreaterThan(f.at);
    expect(memory?.[0]).toMatchObject({
      position: f.near,
      mate: f.mate,
      stock: initial ? { bread: initial } : {},
    });
    f.switchSide();
    const reloaded = f.room();
    const next = reloaded.provision(view, () => false);
    if (initial) {
      expect(next).toMatchObject({
        storage: { position: f.mate },
        take: { item: "bread", count: 4 },
      });
      if (!next) throw Error();
      await reloaded.supply(next, execute, () => true);
      expect(f.stock.bread).toBe(4);
      expect(f.state().storageMemory?.[0]?.stock.bread).toBe(8);
    } else expect(next && "storage" in next).toBeFalsy();
    const again = f.room().provision(view, () => false);
    expect(again && "storage" in again).toBeFalsy();
  },
);

it.each(["fresh", "stocked", "far", "known"] as const)(
  "avoids a blind resupply check when the home chest is %s or another source is known",
  (mode) => {
    const f = restockedHome(mode);
    const step = f.room().provision(view, () => false);
    if (mode === "known")
      expect(step).toMatchObject({
        storage: { position: f.other },
        take: { item: "bread", count: 4 },
      });
    else expect(step && "storage" in step).toBeFalsy();
  },
);

it("checks a nearby empty supply box after a failed climb back to a damaged workshop", async () => {
  const f = restockedHome("return");
  const room = f.room();
  await room.supply(
    {
      phase: "return",
      returning: true,
      survey: origin,
      op: {
        kind: "move_to",
        position: { ...origin, x: 0.5, z: 0.5 },
        range: 2.8,
      },
    },
    async () => null,
    () => true,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 501);
  try {
    expect(room.provisionDue).toBe(true);
    expect(room.provision(view, () => false)).toMatchObject({
      storage: { position: f.near },
      op: { kind: "move_to" },
    });
  } finally {
    clock.mockRestore();
  }
});
