import {
  initial as initialExperience,
  observe,
  record,
  experience,
} from "../../src/control/outcomes.js";
import { prepare, remaining } from "../../src/control/expedition.js";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { randomUUID } from "node:crypto";
import { it, expect, vi, onTestFinished } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

it("works backwards from tool and food recipes, protects reservations and yields to new owner work", async () => {
  const { world, store, agent, blocks, add } = setup();
  const plot = { ...origin, x: 3 };
  const ctx = world.context();
  const stock: Record<string, number> = { birch_log: 1 };
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const w = {
    ...world,
    context: () => ({ ...ctx, stock }),
    recipe: survey.recipe.bind(survey),
    trees: () => [plot],
  };
  const room = new ControlRoom(store, w, agent);
  const next = () => room.provision(view, () => false);
  blocks.set(key(target), "crafting_table");
  const starter = next();
  expect(starter?.trace?.route).toContain("wooden_sword");
  expect(starter?.trace?.route.at(-1)).toMatch(/_planks$/);
  expect(starter?.op).toMatchObject({
    kind: "craft",
    item: "birch_planks",
    count: 4,
  });
  delete stock.birch_log;
  stock.birch_planks = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stick" });
  stock.birch_planks = 2;
  stock.stick = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "wooden_sword" });
  stock.wheat = 3;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "bread" });
  await add(
    { kind: "supply", item: "wheat", count: 3 },
    { when: "at", time: Date.now() + 100000 },
  );
  const reserved = new ControlRoom(store, w, agent);
  expect(reserved.provision(view, () => false)?.op).toMatchObject({
    kind: "craft",
    item: "wooden_sword",
  });
  delete stock.birch_planks;
  delete stock.stick;
  delete stock.wheat;
  blocks.set(key(plot), "spruce_log");
  blocks.set(key({ ...plot, y: 69 }), "grass_block");
  blocks.set(key({ ...plot, y: 71 }), "spruce_log");
  blocks.set(key({ ...plot, y: 72 }), "spruce_leaves");
  const pending = next();
  if (!pending) throw Error();
  expect(pending.op).toMatchObject({ kind: "dig", position: plot });
  await room.command(
    {
      command: {
        op: "add",
        plan: {
          title: "move",
          goal: "",
          priority: 50,
          schedule: { when: "now" },
          deadline: null,
          intent: { kind: "move", target },
        },
        urgent: true,
      },
      request: randomUUID(),
      dimension: ctx.dimension,
    },
    {
      interrupted: vi.fn(),
      stop: async () => false,
      resume: async () => false,
      stopped: () => false,
    },
  );
  const exec = vi.fn();
  await room.supply(pending, exec, () => true);
  expect(exec).not.toHaveBeenCalled();
  expect(next()).toBeUndefined();
  expect(agent.consult).not.toHaveBeenCalled();
});

it("keeps iron as the floor for tools and armor; preserves stronger gear and never duplicates starter tools", () => {
  const { world, store, agent, blocks } = setup();
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  blocks.set(key(target), "crafting_table");
  let stock: Record<string, number> = {
    stick: 64,
    iron_ingot: 36,
    wooden_pickaxe: 1,
    stone_pickaxe: 1,
    golden_pickaxe: 1,
    copper_pickaxe: 1,
    wooden_sword: 1,
    copper_helmet: 1,
    diamond_boots: 1,
    netherite_shovel: 1,
  };
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false)?.op;
  for (const item of [
    "iron_sword",
    "shield",
    "iron_chestplate",
    "iron_leggings",
    "iron_helmet",
    "iron_pickaxe",
    "iron_axe",
    "iron_hoe",
  ]) {
    if (item === "shield") {
      stock.shield = 1;
      continue;
    }
    const op = new ControlRoom(store, w, agent).provision(
      {
        ...view,
        self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
      } as unknown as PlayerBodyObservation,
      () => false,
    )?.op;
    expect(op).toMatchObject({ kind: "craft", item });
    stock[item] = 1;
  }
  stock = {
    copper_ingot: 99,
    gold_ingot: 99,
    oak_planks: 64,
    stick: 64,
    wooden_sword: 1,
    wooden_pickaxe: 1,
    stone_axe: 1,
    wooden_shovel: 1,
    stone_hoe: 1,
  };
  expect(next()).toBeUndefined();
  stock.iron_ingot = 2;
  expect(next()).toBeUndefined();
  stock.iron_ingot = 3;
  expect(next()).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
});

it.each(["vein", "recovered", "transferred", "unknown"])(
  "uses the same stock for smelting but only credits a witnessed vein (%s)",
  (source) => {
    const { world, store, agent, blocks, state } = setup();
    blocks.set(key(target), "furnace");
    const now = Date.now();
    const held = { key: "branch/1/42/0/0/1", retry: now + 900000 };
    const s = state();
    s.experience = {
      ...initialExperience("overworld", now - 500),
      emptyTrips: 1,
      dryPassages: [held],
      depart: now - 200,
      descended: true,
    };
    store.writeRoom(s);
    if (source === "recovered") {
      new ControlRoom(store, world, agent).life("死亡", true);
      expect(
        roomSchema.parse(store.readRoom()).experience?.depart,
      ).toBeUndefined();
    }
    const e = experience.parse(roomSchema.parse(store.readRoom()).experience);
    const empty = observe(
      { ...world.context(), stock: { raw_iron: 23, coal: 3 } },
      view,
    );
    const full = { ...empty, raw: 24 };
    const mined = source === "vein";
    const op = mined
      ? "dig"
      : source === "transferred"
        ? "window_transfer"
        : "collect_item";
    const site = mined
      ? "dig/1"
      : source === "transferred"
        ? "storage/1"
        : "pickup/1";
    record(
      e,
      "stock",
      site,
      op,
      empty,
      full,
      true,
      now - 50,
      now,
      false,
      mined,
    );
    record(
      e,
      "stock",
      site,
      op,
      empty,
      full,
      true,
      now - 50,
      now + 1,
      false,
      mined,
    );
    expect(e.oreCutAt).toBe(mined ? now : undefined);
    expect(e.emptyTrips).toBe(mined ? 0 : 1);
    expect(e.sites[0]?.gained).toBe(source === "transferred" ? 0 : 1);
    expect(e.dryPassages).toEqual([held]);
    store.writeRoom({ ...roomSchema.parse(store.readRoom()), experience: e });
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          stock: { raw_iron: 24, coal: 3 },
        }),
        ironSites: () => [target],
      },
      agent,
    );
    expect(room.provision(view, () => false)?.trace?.route).toEqual([
      "鉄の確保",
      "製錬",
    ]);
    const smelted = { ...full, raw: 0, ingots: 24 };
    const gear = { ...smelted, ingots: 16, armor: 1 };
    record(e, "fire", "", "smelt", full, smelted, true, now + 2, now + 3);
    record(e, "craft", "", "craft", smelted, gear, true, now + 4, now + 5);
    record(
      e,
      "wear",
      "",
      "equip",
      gear,
      { ...gear, armor: 0, worn: 1 },
      true,
      now + 6,
      now + 7,
    );
    expect(e.result).toBe("鉄防具を装着");
    expect(e.dryPassages).toEqual([held]);
    expect(e.oreCutAt).toBe(mined ? now : undefined);
  },
);

it("leaves an occupied furnace untouched and checks a prior batch before withdrawing", async () => {
  const { world, store, agent, blocks } = setup();
  blocks.set(key(target), "furnace");
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock: { raw_iron: 24, coal: 1 } }),
    ironSites: () => [target],
  };
  const room = new ControlRoom(store, w, agent);
  const pending = room.provision(view, () => false);
  if (!pending) throw Error();
  expect(pending.trace?.iron?.map((x) => x.item)).toContain("iron_pickaxe");
  expect(pending.trace?.route).toEqual(["鉄の確保", "製錬"]);
  const kinds: string[] = [];
  await room.supply(
    pending,
    async (op) => {
      kinds.push(op.kind);
      return {
        ...view,
        window:
          op.kind === "open_window"
            ? {
                type: "minecraft:furnace",
                inventoryStart: 3,
                selectedItem: null,
                slots: [null, null, { name: "iron_ingot", count: 2 }],
              }
            : null,
      } as unknown as PlayerBodyObservation;
    },
    () => true,
  );
  expect(kinds).toEqual(["open_window", "window_close"]);
  expect(roomSchema.parse(store.readRoom()).smelting).toBeUndefined();
});

it.each([0, 1, 2, 3])(
  "reserves the furnace with %i planks left and uses only verified charcoal for torches",
  async (left) => {
    const { world, store, agent, blocks } = setup();
    blocks.set(key(target), "furnace");
    const stock: Record<string, number> = {
      stick: 4,
      birch_log: 2,
      birch_planks: 2,
      stone_axe: 1,
      stone_sword: 1,
      stone_pickaxe: 1,
    };
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock }),
      ironSites: () => [target],
      recipe: survey.recipe.bind(survey),
    };
    const room = new ControlRoom(store, w, agent);
    const fire = room.provision(view, () => false);
    expect(fire).toMatchObject({
      input: { ore: "birch_log", fuel: "birch_planks", count: 2, units: 2 },
    });
    if (!fire) throw Error();
    const slots: ({ name: string; count: number } | null)[] = [
      null,
      left ? { name: "birch_planks", count: left } : null,
      null,
    ];
    const added: number[] = [];
    const execute = async (op: PlayerOperation) => {
      if (op.kind === "window_transfer") {
        if (op.direction === "inventory_to_window") {
          if (op.item === "birch_planks") added.push(op.count);
          slots[op.item === "birch_log" ? 0 : 1] = {
            name: op.item,
            count: op.count + (op.item === "birch_planks" ? left : 0),
          };
          stock[op.item] = (stock[op.item] ?? 0) - op.count;
        } else {
          stock[op.item] = op.count;
          slots[3] = slots[2] ?? null;
          slots[2] = null;
        }
      }
      return {
        ...view,
        window: {
          type: "minecraft:furnace",
          id: 3,
          inventoryStart: 3,
          selectedItem: null,
          slots: [...slots],
        },
      } as unknown as PlayerBodyObservation;
    };
    await room.supply(fire, execute, () => true);
    expect(added).toEqual(left < 2 ? [2 - left] : []);
    expect(room.awaitingSmelt).toBe(true);
    expect(room.provision(view, () => false)).toBeUndefined();
    const saved = roomSchema.parse(store.readRoom());
    if (!saved.smelting) throw Error();
    saved.smelting.check = 0;
    store.writeRoom(saved);
    slots.splice(0, 3, null, null, { name: "charcoal", count: 2 });
    const resumed = new ControlRoom(store, w, agent),
      take = resumed.provision(view, () => false);
    if (!take) throw Error();
    await resumed.supply(take, execute, () => true);
    expect(stock.charcoal).toBe(2);
    expect(resumed.provision(view, () => false)?.op).toMatchObject({
      kind: "craft",
      item: "torch",
    });
  },
);

it("brings charcoal supplies back to shelter, then requires an observed furnace", () => {
  const { store, world, agent, blocks } = setup();
  const stock = {
    birch_log: 1,
    birch_planks: 1,
    stick: 2,
    stone_axe: 1,
    iron_pickaxe: 1,
    iron_sword: 1,
    wooden_shovel: 1,
    wooden_hoe: 1,
  };
  let position = { ...origin, x: 76 };
  let safe = true;
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock, position }),
    safeApproach: () => safe,
    beds: () => [
      {
        head: origin,
        foot: origin,
        indoor: true,
        occupied: false,
        unsafe: false,
      },
    ],
    ironSites: () => (blocks.has(key(target)) ? [target] : []),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false);
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 0.5 } });
  safe = false;
  expect(next()?.op?.kind).toBe("move_to");
  const detour = (blocked: boolean, thunder = false) =>
    new ControlRoom(
      store,
      {
        ...w,
        context: () => ({ ...w.context(), rain: true }),
        thunderstorm: () => thunder,
        block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
        safeApproach: (p: Point) => p.z > 3 && p.x > 40,
      },
      agent,
    ).provision(view, (p) => blocked && p.x < 75 && p.x > 71);
  const leg = detour(false)?.op;
  expect(leg?.kind).toBe("move_to");
  if (leg?.kind !== "move_to") throw Error();
  expect(leg.position.x).toBeLessThan(position.x - 5);
  expect(leg.position.z).toBeGreaterThan(3);
  expect(detour(true)).toHaveProperty("op.kind", "move_to");
  expect(detour(false, true)).toHaveProperty("op.kind", "move_to");
  safe = true;
  position = origin;
  expect(next()).toBeUndefined();
  blocks.set(key(target), "furnace");
  expect(next()?.op).toMatchObject({
    kind: "open_window",
    target: { position: target },
  });
});

it("turns withdrawn deepslate into a missing axe rather than returning it as surplus", async () => {
  const { world, store, agent, blocks } = setup();
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const stock: Record<string, number> = {
    bread: 1,
    iron_sword: 1,
    iron_pickaxe: 1,
    stick: 2,
  };
  blocks.set(key(target), "chest");
  blocks.set(key({ ...origin, z: 2 }), "crafting_table");
  const w = {
    ...world,
    baseChests: () => [target],
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
  };
  const room = new ControlRoom(store, w, agent);
  const next = () => room.provision(view, () => false);
  let stored = 60;
  const step = async () => {
    const a = next();
    if (!a) throw Error();
    await room.supply(
      a,
      async (op) => {
        if (op.kind === "window_transfer") {
          expect(op).toMatchObject({
            direction: "window_to_inventory",
            item: "cobbled_deepslate",
            count: 3,
          });
          stored -= op.count;
          stock.cobbled_deepslate = op.count;
        }
        return {
          ...view,
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            slots: Array.from({ length: 63 }, (_, i) =>
              i === 0 ? { name: "cobbled_deepslate", count: stored } : null,
            ),
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
  };
  await step();
  await step();
  expect(stock.cobbled_deepslate).toBe(3);
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stone_axe" });
  stock.cobbled_deepslate = 27;
  expect(next()?.deposit).toBeUndefined();
  const full = {
    ...view,
    self: {
      ...view.self,
      inventory: Array.from({ length: 34 }, (_, i) => ({
        slot: i + 9,
        name: "stone",
        count: 64,
      })),
    },
  } as unknown as PlayerBodyObservation;
  expect(room.provision(full, () => false)?.deposit).toEqual({
    item: "cobbled_deepslate",
    count: 4,
  });
});

it("makes room for the whole furnace output only if it cannot stack", () => {
  const { world, store, blocks, agent, state } = setup(),
    chest = { ...origin, x: -2 };
  blocks.set(key(chest), "chest");
  blocks.set(key(target), "furnace");
  const s = state();
  s.smelting = {
    dimension: "overworld",
    position: target,
    ore: "cobblestone",
    count: 4,
    check: 0,
  };
  s.storageMemory = [
    {
      dimension: "overworld",
      position: chest,
      at: Date.now(),
      stock: {},
      space: { bow: 1 },
    },
  ];
  store.writeRoom(s);
  const plan = (count: number) => {
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [chest],
        context: () => ({
          ...world.context(),
          stock: { stone: count, mace: 2, saddle: 33 },
        }),
      },
      agent,
    );
    return room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: Array.from({ length: 36 }, (_, i) => ({
            slot: i + 9,
            name: i === 0 ? "stone" : i < 3 ? "mace" : "saddle",
            count: i === 0 ? count : 1,
            stackSize: i === 0 ? 64 : 1,
          })),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  };
  expect(plan(60)?.op).toMatchObject({
    kind: "open_window",
    target: { position: target },
  });
  expect(plan(61)?.deposit).toEqual({ item: "mace", count: 1 });
});

it("uses furnace time to prepare torch handles but never consumes reserved boards or misses a ready batch", async () => {
  const { store, agent, world, blocks, add } = setup();
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock: { birch_planks: 2 } }),
    recipe: survey.recipe.bind(survey),
  };
  blocks.set(key(target), "furnace");
  const state = roomSchema.parse(store.readRoom());
  state.smelting = {
    dimension: "overworld",
    position: target,
    ore: "birch_log",
    count: 1,
    check: Date.now() + 9000,
  };
  store.writeRoom(state);
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false);
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stick" });
  state.smelting.ore = "raw_iron";
  store.writeRoom(state);
  const logs = {
    ...w,
    context: () => ({ ...world.context(), stock: { birch_log: 1 } }),
  };
  expect(
    new ControlRoom(store, logs, agent).provision(view, () => false)?.op,
  ).toMatchObject({ kind: "craft", item: "birch_planks" });
  state.smelting.ore = "birch_log";
  store.writeRoom(state);
  await add(
    { kind: "supply", item: "birch_planks", count: 2 },
    { when: "at", time: Date.now() + 30000 },
  );
  state.jobs = roomSchema.parse(store.readRoom()).jobs;
  store.writeRoom(state);
  expect(next()).toBeUndefined();
  state.smelting.check = 0;
  store.writeRoom(state);
  expect(next()?.op).toMatchObject({ kind: "open_window" });
});

it.each([0, 2, 3])(
  "resumes iron work with a packed kit and %i ingots during a torch order",
  (ingots) => {
    const { store, world, agent, state } = setup();
    const observed = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
    } as unknown as PlayerBodyObservation;
    const s = state();
    s.landmarks = { home: origin };
    s.experience = initialExperience("overworld", Date.now());
    if (ingots) s.experience.method = "装備の製作";
    else s.experience.alarm = "鉄の工程が15分停滞";
    prepare(s, { ...world.context(), stock: {} }, Date.now());
    expect(remaining(s)).toBe(128);
    store.writeRoom(s);
    const stock = {
      bread: 10,
      iron_ingot: ingots,
      stone_pickaxe: 1,
      iron_sword: 1,
      stone_axe: 1,
      stick: 4,
      torch: 63,
      charcoal: 2,
      oak_planks: 2,
    };
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position: { ...origin, x: 17 },
        stock,
      }),
      block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
      safeApproach: () => true,
      recipe: survey.recipe.bind(survey),
    };
    const next = () =>
      new ControlRoom(store, w, agent).provision(observed, () => false);
    for (const charcoal of [2, 0]) {
      stock.charcoal = charcoal;
      const leg = next();
      expect(leg?.op?.kind).toBe("move_to");
      expect(leg?.trace?.route).toContain("防具の材料を探索");
    }
    stock.charcoal = 2;
    expect(remaining(state())).toBe(128);
    stock.torch = 3;
    expect(next()?.op).toMatchObject({ kind: "craft", item: "torch" });
  },
);

it("searches beyond completed work for armour before making a spare wooden shovel", () => {
  const { store, world, agent, state } = setup();
  const observed = {
    ...view,
    perception: { ...view.perception, blocks: [], entities: [] },
    self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
  } as unknown as PlayerBodyObservation;
  const s = state();
  s.landmarks = { home: origin };
  store.writeRoom(s);
  const stock = {
    bread: 4,
    iron_pickaxe: 1,
    iron_sword: 1,
    stone_axe: 1,
    stick: 4,
    torch: 8,
    oak_planks: 2,
  };
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x: 17 },
      stock,
    }),
    block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
    safeApproach: () => true,
    recipe: survey.recipe.bind(survey),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(observed, () => false);
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 32.5 } });
  Object.assign(stock, { raw_iron: 24, iron_ingot: 3, shield: 1 });
  const furnace = { ...origin, x: 18 };
  const batch = new ControlRoom(
    store,
    {
      ...w,
      ironSites: () => [furnace],
      block: (p) => (key(p) === key(furnace) ? "furnace" : w.block(p)),
    },
    agent,
  ).provision(observed, () => false);
  expect(batch?.op).toMatchObject({ kind: "open_window" });
});

it.each([
  [true, "iron_pickaxe"],
  [false, "iron_pickaxe"],
  [true, "stone_pickaxe"],
  [false, "stone_pickaxe"],
] as const)(
  "finishes a split smelt before upgrading tools or mining again (shield=%s, pick=%s)",
  (shield, pick) => {
    const { store, world, agent } = setup();
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const ore = { ...origin, x: 13 };
    const table = { ...origin, z: 12 };
    const stock = {
      bread: 4,
      torch: 8,
      [pick]: 1,
      iron_sword: 1,
      stone_axe: 1,
      stick: 6,
      oak_planks: 4,
      raw_iron: 24,
      iron_ingot: 3,
      ...(shield ? { shield: 1 } : {}),
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock }),
        block: (p) =>
          key(p) === key(target)
            ? "furnace"
            : key(p) === key(ore)
              ? "iron_ore"
              : key(p) === key(table)
                ? "crafting_table"
                : "air",
        safeApproach: () => true,
        recipe: survey.recipe.bind(survey),
        ironSites: () => [ore, target],
      },
      agent,
    );
    const observed = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: {
        ...view.self,
        equipment: shield ? { "off-hand": { name: "shield" } } : {},
      },
    } as unknown as PlayerBodyObservation;
    expect(room.provision(observed, () => false)).toMatchObject({
      op: { kind: "open_window" },
      input: { ore: "raw_iron", count: 6, fuel: "oak_planks", units: 4 },
    });
  },
);

it("keeps the last coal for armour instead of making more torches", () => {
  const { store, world, agent, blocks } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  blocks.set(key(target), "furnace");
  const stock = {
    bread: 12,
    torch: 1,
    coal: 1,
    stick: 2,
    iron_ingot: 2,
    raw_iron: 24,
    stone_pickaxe: 1,
    iron_sword: 1,
    stone_axe: 1,
  };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      recipe: survey.recipe.bind(survey),
      ironSites: () => [target],
    },
    agent,
  );
  expect(room.provision(view, () => false)).toMatchObject({
    op: { kind: "open_window" },
    input: { ore: "raw_iron", count: 8, fuel: "coal", units: 1 },
  });
});

it("reserves iron for successive armour pieces while a serviceable pick remains", () => {
  const { store, world, agent, blocks } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  blocks.set(key(target), "crafting_table");
  const stock: Record<string, number> = {
    stick: 4,
    stone_pickaxe: 1,
    iron_sword: 1,
    iron_ingot: 4,
    bread: 4,
    torch: 8,
  };
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false)?.op;
  expect(next()).toMatchObject({ kind: "craft", item: "iron_boots" });
  stock.iron_boots = 1;
  stock.stone_shovel = 1;
  for (const count of [1, 2, 3, 4]) {
    stock.iron_ingot = count;
    const op = next();
    if (op?.kind === "craft")
      expect(op.item).not.toMatch(/^iron_(pickaxe|shovel|hoe|axe)$/u);
  }
  stock.iron_ingot = 5;
  expect(next()).toMatchObject({ kind: "craft", item: "iron_helmet" });
  Object.assign(stock, {
    iron_helmet: 1,
    iron_chestplate: 1,
    iron_leggings: 1,
  });
  expect(next()).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
  delete stock.iron_boots;
  delete stock.stone_pickaxe;
  expect(next()).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
});

it.each([
  "carried",
  "not carried",
  "closer relay",
  "low field",
  "below home",
  "place locked",
  "closer surface bench",
  "local placement",
  "protected",
  "move_to",
  "craft",
  "gone",
] as const)(
  "selects a surface pickaxe bench near a farm (%s)",
  async (mode) => {
    const { store, world, blocks, state, agent } = setup();
    const survey = new Survey(
      () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
      "test",
    );
    const home = { x: 0, y: 80, z: 0 };
    const table = { ...home, x: 2 };
    const other = { ...home, x: 16 };
    const inMine = mode === "closer relay";
    const work = inMine ? { x: 0, y: 43, z: -1 } : { x: 0, y: 26, z: -55 };
    let position = inMine
      ? { x: 6.5, y: work.y, z: 0.5 }
      : { ...home, x: 30.5, z: 0.5 };
    const s = state();
    s.landmarks = { home };
    s.relay = {
      dimension: "overworld",
      entry: { ...work, x: -1 },
      work,
      chest: { ...work, z: work.z - 1 },
      crafting_table: { ...work, z: work.z + 1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    const underground = s.relay.crafting_table;
    if (mode === "low field" || mode === "below home") {
      position = { x: 19.5, y: 63, z: 0.5 };
      if (mode === "low field") {
        const anchor = { x: 19, y: 62, z: 1 };
        const plots = [0, 1, 2, 3].map((i) => ({ ...anchor, x: anchor.x + i }));
        s.garden = { dimension: "overworld", anchor, plots };
        for (const plot of plots) blocks.set(key(plot), "farmland");
      }
    }
    const benches = inMine ? [table, underground] : [underground, table];
    // Keep the closer surface bench outside the local scan and list it last.
    if (mode === "closer surface bench") {
      blocks.set(key(other), "crafting_table");
      benches.push(other);
    }
    blocks.set(key(s.relay.chest), "chest");
    blocks.set(key(underground), "crafting_table");
    blocks.set(key(home), "chest");
    if (mode !== "gone") blocks.set(key(table), "crafting_table");
    s.repairs = [
      {
        position: { ...home, x: -60 },
        dimension: "overworld",
        item: "cobblestone",
        evidence: "blast",
        at: Date.now() - 30000,
      },
    ];
    if (mode === "protected")
      s.zones.push({
        kind: "protect",
        dimension: "overworld",
        id: 1,
        a: table,
        b: table,
      });
    if (mode === "move_to" || mode === "craft") s.locks = [mode];
    if (mode === "place locked") s.locks = ["place"];
    store.writeRoom(s);
    // The crop beds cannot support a station. Only one variant has a safe pad.
    for (let x = 28; x <= 32; x++)
      for (let z = -2; z <= 2; z++)
        blocks.set(key({ x, y: 79, z }), "farmland");
    const pad = { ...home, x: 32 };
    if (mode === "local placement" || mode === "place locked")
      blocks.set(key({ ...pad, y: 79 }), "grass_block");
    const stock = {
      iron_ingot: 32,
      stick: 5,
      raw_iron: 51,
      crafting_table: mode === "not carried" ? 0 : 1,
      iron_sword: 1,
      iron_shovel: 1,
      iron_axe: 1,
      iron_hoe: 1,
      bread: 12,
      torch: 128,
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, stock }),
        recipe: survey.recipe.bind(survey),
        craftingTables: () => benches,
        safeApproach: () => true,
      },
      agent,
    );
    const observe = () => {
      const v = wearingIron(position);
      return {
        ...v,
        self: { ...v.self, equipment: { ...v.self.equipment, hand: null } },
      };
    };
    const next = () => room.provision(observe(), () => false);
    const action = next();
    if (mode === "local placement") {
      expect(action?.op).toMatchObject({
        kind: "place",
        item: "crafting_table",
        position: pad,
      });
      return;
    }
    if (
      ["protected", "move_to", "craft", "gone", "below home"].includes(mode)
    ) {
      expect(action?.op?.kind).not.toBe("move_to");
      expect(action?.op?.kind).not.toBe("craft");
      return;
    }
    const target = inMine
      ? underground
      : mode === "closer surface bench"
        ? other
        : table;
    expect(action?.op).toMatchObject({
      kind: "move_to",
      position: { ...target, x: target.x + 0.5, z: target.z + 0.5 },
    });
    if (!action) throw Error("missing workshop approach");
    await room.supply(
      action,
      async (op) => {
        if (op.kind !== "move_to") throw Error("expected workshop approach");
        position = { ...target, x: target.x + 1.5, z: target.z + 0.5 };
        return observe();
      },
      () => true,
    );
    expect(next()?.op).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
  },
);

it("rechecks the existing surface bench after stepping past the local scan to eat", () => {
  const { store, world, blocks, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const s = state();
  s.landmarks = { home: origin };
  let position = { ...origin, x: 2.5, z: 0.5 };
  const table = { ...origin, x: -9 };
  blocks.set(key(table), "crafting_table");
  let food = 17;
  let benches = [table];
  const next = () => {
    store.writeRoom(s);
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          food,
          health: 5,
          stock: { iron_ingot: 3, stick: 2, torch: 16 },
        }),
        recipe: survey.recipe.bind(survey),
        craftingTables: () => benches,
      },
      agent,
    );
    return room.provision(view, () => false)?.op ?? {};
  };
  const go = { kind: "move_to", position: { ...table, x: -8.5, z: 0.5 } };
  expect(next()).not.toMatchObject(go);
  food = 20;
  expect(next()).toMatchObject(go);
  // Already in reach of the table, just outside the retreat radius.
  position = { ...origin, x: -8.5, z: 0.5 };
  expect(next()).toMatchObject({ kind: "craft" });
  food = 17;
  expect(next()).toMatchObject({ kind: "move_to", position: { x: 0.5 } });
  food = 20;
  position = { ...origin, x: 2.5, z: 0.5 };
  s.locks = ["move_to"];
  expect(next()).not.toMatchObject(go);
  s.locks = [];
  s.zones = [
    { kind: "protect", dimension: "overworld", a: table, b: table, id: 1 },
  ];
  expect(next()).not.toMatchObject(go);
  s.zones = [];
  blocks.delete(key(table));
  expect(next()).not.toMatchObject(go);
  const far = { ...origin, x: -58 };
  blocks.set(key(far), "crafting_table");
  benches = [far];
  expect(next()).not.toMatchObject({ kind: "move_to", position: { x: -57.5 } });
});

it.each([
  "selection",
  "preview",
  "changed",
  "late-change",
  "filled",
  "blocked",
  "interrupted",
  "inspect",
  "short",
  "resume",
  "resume-repair",
  "resume-filled",
  "resume-blocked",
  "resume-away",
  "resume-unwalked",
  "resume-return",
] as const)(
  "keeps the first reserve goal through the last face check (%s)",
  async (mode) => {
    const { store, world, blocks, agent, state } = setup();
    const s = state();
    const bed = { ...origin, x: -2 };
    const position = { x: 18, y: 52, z: 0 };
    const face = { x: 19, y: 53, z: 0 };
    const e = initialExperience("overworld", Date.now());
    e.alarm = "無収穫の調査が継続";
    s.landmarks = { home: origin, bed };
    s.experience = e;
    const resume = mode.startsWith("resume");
    if (resume) {
      e.alarm = "";
      e.galleries = [{ y: 52, line: 0, alongX: true, low: 17, high: 18 }];
      e.passage = {
        origin: { ...position, x: mode === "resume-away" ? 15 : 17 },
        dx: 1,
        dz: 0,
        at: Date.now() - 21600000,
        ...(mode === "resume-unwalked"
          ? {}
          : { walked: true as const, walkedTo: 1 }),
      };
      if (mode === "resume-repair")
        s.repairs = [
          {
            position: { ...position, x: -33 },
            dimension: "overworld",
            item: "cobblestone",
            at: Date.now() - 30000,
            evidence: "blast",
          },
        ];
      if (mode === "resume-return") e.until = Date.now() + 120000;
    }
    if (mode === "blocked" || mode === "resume-blocked") s.locks = ["dig"];
    store.writeRoom(s);
    blocks.set(key(bed), "red_bed");
    blocks.set(key(origin), "chest");
    blocks.set(key(position), "torch");
    for (let x = 18; x <= 21; x++)
      for (
        let y = 50;
        y <= (x === 18 || (mode === "inspect" && x === 19) ? 51 : 55);
        y++
      )
        blocks.set(key({ x, y, z: 0 }), "stone");
    const stock = {
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_sword: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      torch: 128,
      bread: 24,
      iron_ingot: 4,
      raw_iron: 9,
      iron_block: 8,
    };
    const w = {
      ...world,
      blockLight: () => 12,
      visibleFloor: () => true,
      safeApproach: () => true,
      context: () => ({ ...world.context(), position, stock }),
    };
    const room = new ControlRoom(store, w, agent);
    const gear = (name: string) => ({ name, count: 1, durability: 100 });
    const v = {
      ...view,
      self: {
        ...view.self,
        position,
        equipment: {
          hand: gear("iron_pickaxe"),
          "off-hand": gear("shield"),
          head: gear("iron_helmet"),
          torso: gear("iron_chestplate"),
          legs: gear("iron_leggings"),
          feet: gear("iron_boots"),
        },
      },
    } as unknown as PlayerBodyObservation;
    if (resume) {
      if (mode === "resume-filled") stock.iron_ingot += 43;
      const preview = room.provision(v, () => false, "preview");
      expect(state().experience?.depart).toBeUndefined();
      const fresh =
        mode === "resume" || mode === "resume-repair"
          ? room
          : new ControlRoom(store, w, agent);
      const next = fresh.provision(v, () => false, "selection");
      if (mode !== "resume" && mode !== "resume-repair") {
        expect(next?.probe).toBeUndefined();
        expect(state().experience?.depart).toBeUndefined();
        return;
      }
      expect(preview?.op).toEqual({ kind: "dig", position: face });
      expect(next?.op).toEqual({ kind: "dig", position: face });
      if (!next) throw Error();
      const run = vi.fn(async () => v);
      await fresh.supply(next, run, () => true);
      expect(run).toHaveBeenCalledTimes(1);
      expect(state().repairs).toHaveLength(mode === "resume-repair" ? 1 : 0);
      return;
    }
    await room.supply(
      {
        phase: "survey",
        survey: position,
        restartFrom: origin,
        stairSteps: 18,
        returning: false,
        op: {
          kind: "move_to",
          position: { ...position, x: 18.5, z: 0.5 },
          range: 0.45,
        },
      },
      async () => v,
      () => true,
    );
    if (mode === "preview") room.provision(v, () => false, "preview");
    if (mode === "filled") stock.iron_ingot += 43;
    if (mode === "short") stock.iron_ingot += 42;
    const action = room.provision(v, () => false, "selection");
    if (mode === "blocked" || mode === "filled") {
      expect(action?.probe).toBeUndefined();
      if (mode === "filled") expect(state().experience?.alarm).toBe("");
      return;
    }
    if (mode === "inspect")
      expect(action).toMatchObject({
        inspectFace: true,
        survey: { ...position, x: 19 },
        op: { kind: "move_to" },
      });
    else expect(action?.op).toEqual({ kind: "dig", position: face });
    if (!action) throw Error();
    if (mode === "changed") blocks.set(key(face), "glass");
    const dispatch = vi.fn<Parameters<ControlRoom["supply"]>[1]>(
      async (op, _phase, _expected, confirmDig) => {
        if (op.kind === "dig") {
          expect(confirmDig?.()).toBe(true);
          if (mode === "late-change") {
            blocks.set(key(face), "glass");
            expect(confirmDig?.()).toBe(false);
            return null;
          }
        }
        return v;
      },
    );
    await room.supply(action, dispatch, () => mode !== "interrupted");
    expect(dispatch).toHaveBeenCalledTimes(
      mode === "changed" || mode === "interrupted" ? 0 : 1,
    );
  },
);

function wearingIron(position: Point) {
  return {
    ...view,
    self: {
      ...view.self,
      position,
      equipment: {
        hand: { name: "iron_pickaxe", durability: 100 },
        "off-hand": { name: "shield", durability: 100 },
        head: { name: "iron_helmet", durability: 100 },
        torso: { name: "iron_chestplate", durability: 100 },
        legs: { name: "iron_leggings", durability: 100 },
        feet: { name: "iron_boots", durability: 100 },
      },
    },
  } as unknown as PlayerBodyObservation;
}

it.each([
  "working",
  "lighting",
  "one short",
  "stairs",
  "no bed",
  "no gallery",
  "filled",
  "dig",
  "move_to",
  "no departure",
] as const)(
  "checks the iron trip after finishing the kit (%s)",
  async (mode) => {
    const { store, world, blocks, agent, state } = setup();
    const s = state();
    const home = { x: 0, y: 80, z: 0 };
    const bed = { ...home, x: -2 };
    const position = { x: 2.5, y: mode === "stairs" ? 58 : home.y, z: 0.5 };
    const ore = { x: 15, y: position.y, z: 0 };
    const dark = { ...home, x: 2, z: 2 };
    if (mode === "lighting") blocks.set(key({ ...dark, y: 79 }), "stone");
    const work = { x: 0, y: 26, z: -55 };
    const e = initialExperience("overworld", Date.now());
    if (mode !== "no gallery")
      e.galleries = [{ y: 16, line: -55, alongX: true, low: 8, high: 15 }];
    if (mode !== "no departure") {
      e.depart = Date.now() - 60000;
      e.descended = true;
    }
    s.experience = e;
    s.landmarks = { home, bed };
    s.relay = {
      dimension: "overworld",
      entry: { ...work, x: -1 },
      work,
      chest: { ...work, z: work.z - 1 },
      crafting_table: { ...work, z: work.z + 1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    blocks.set(key(s.relay.chest), "chest");
    blocks.set(key(s.relay.crafting_table), "crafting_table");
    blocks.set(key(home), "chest");
    if (mode !== "no bed") blocks.set(key(bed), "red_bed");
    blocks.set(key(ore), "iron_ore");
    if (mode === "dig" || mode === "move_to") s.locks = [mode];
    if (mode === "filled" || mode === "one short")
      s.storageMemory = [
        {
          dimension: "overworld",
          position: home,
          stock: { raw_iron: 64, iron_ingot: mode === "filled" ? 41 : 40 },
          space: {},
          at: Date.now(),
        },
      ];
    store.writeRoom(s);
    const stock = {
      raw_iron: 23,
      iron_pickaxe: 1,
      iron_sword: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      iron_axe: 1,
      torch: mode === "lighting" ? 129 : 128,
      bread: 12,
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, stock }),
        ironSites: () => [ore],
        ...(mode === "lighting" && {
          blockLight: (p: Point) =>
            key(p) === key(dark) && world.block(p) === "air" ? 0 : 12,
          visibleFloor: (p: Point) => key(p) === key(dark),
        }),
        safeApproach: () => true,
      },
      agent,
    );
    const preview = room.provision(
      wearingIron(position),
      () => false,
      "preview",
    );
    if (mode === "lighting") {
      const place = { kind: "place", item: "torch", position: dark };
      expect(preview?.op).toMatchObject(place);
      const light = room.provision(wearingIron(position), () => false);
      expect(light?.op).toMatchObject(place);
      if (!light) throw Error();
      await room.supply(
        light,
        async () => {
          blocks.set(key(dark), "torch");
          stock.torch--;
          return wearingIron(position);
        },
        () => true,
      );
      expect(world.block(dark)).toBe("torch");
    }
    const step = room.provision(wearingIron(position), () => false);
    const approach = { kind: "move_to", position: { ...ore, x: 15.5, z: 0.5 } };
    if (["working", "lighting", "one short", "stairs"].includes(mode)) {
      const left = mode === "one short" ? 1 : 105;
      expect(step?.op).toMatchObject(approach);
      expect(room.decisions[0]?.checks).toContainEqual(
        expect.objectContaining({
          area: "採鉄",
          detail: `備蓄まで残り ${String(left)} 個`,
        }),
      );
      expect(state().experience?.depart).toBe(e.depart);
    } else {
      expect(step?.op ?? {}).not.toMatchObject(approach);
      expect(
        room.decisions[0]?.checks.some(
          (row) => row.area === "採鉄" && row.detail.startsWith("備蓄まで残り"),
        ),
      ).toBe(false);
      if (mode === "filled") expect(step?.op).toBeUndefined();
      if (mode === "no departure")
        expect(state().experience?.depart).toBeUndefined();
    }
  },
);

it.each([
  "ready",
  "small haul",
  "torch order",
  "after batch",
  "reserve coal",
  "near target",
  "no stay",
  "filled",
  "open_window",
  "no bed",
  "no gallery",
] as const)("checks a home batch after the relay trip ended (%s)", (mode) => {
  const { store, world, blocks, agent, state } = setup();
  const s = state();
  const home = { x: 0, y: 80, z: 0 };
  const bed = { ...home, x: -2 };
  const furnace = { ...home, x: 4 };
  const ore = { ...home, x: 15 };
  const position = { ...home, x: 2.5, z: 0.5 };
  const work = { x: 0, y: 26, z: -55 };
  const now = Date.now();
  const e = initialExperience("overworld", now);
  if (mode !== "no gallery")
    e.galleries = [{ y: 16, line: -55, alongX: true, low: 8, high: 15 }];
  s.experience = e;
  s.landmarks = { home, bed };
  s.relay = {
    dimension: "overworld",
    entry: { ...work, x: -1 },
    work,
    chest: { ...work, z: work.z - 1 },
    crafting_table: { ...work, z: work.z + 1 },
    placed: ["chest", "crafting_table"],
    visits: 1,
    stay: { depart: now - 60000, probes: e.probes },
  };
  if (mode === "no stay") delete s.relay.stay;
  s.expedition = {
    started: now - 60000,
    initial: 24,
    made: ["torch order", "after batch", "reserve coal"].includes(mode)
      ? 36
      : 128,
    withdrawn: 0,
    used: 0,
    uncertain: 0,
    deposited: 0,
    returned: 0,
    frequent: true,
  };
  blocks.set(key(s.relay.chest), "chest");
  blocks.set(key(s.relay.crafting_table), "crafting_table");
  blocks.set(key(home), "chest");
  blocks.set(key(furnace), "furnace");
  if (mode === "after batch") blocks.set(key(ore), "iron_ore");
  if (mode !== "no bed") blocks.set(key(bed), "red_bed");
  if (mode === "open_window") s.locks = ["open_window"];
  s.storageMemory = [
    {
      dimension: "overworld",
      position: home,
      stock:
        mode === "filled"
          ? { raw_iron: 64, iron_ingot: 24 }
          : mode === "near target"
            ? { raw_iron: 64, iron_ingot: 23 }
            : {},
      space: {},
      at: now,
    },
  ];
  store.writeRoom(s);
  const stock = {
    iron_pickaxe: 1,
    iron_sword: 1,
    iron_axe: 1,
    iron_shovel: 1,
    iron_hoe: 1,
    raw_iron: mode === "small haul" || mode === "after batch" ? 23 : 40,
    ...(mode === "after batch" ? { iron_ingot: 17 } : {}),
    ...(mode === "reserve coal"
      ? { coal: 1 }
      : mode === "near target"
        ? { coal: 17 }
        : {}),
    spruce_planks: 1,
    spruce_log: 9,
    torch: 152,
    bread: 12,
  };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), position, stock }),
      baseChests: () => [home],
      ironSites: () => (mode === "after batch" ? [furnace, ore] : [furnace]),
    },
    agent,
  );
  const observed = wearingIron(position);
  for (const stage of ["preview", "selection"] as const) {
    const step = room.provision(observed, () => false, stage);
    if (mode === "ready" || mode === "torch order")
      expect(step).toMatchObject({
        op: {
          kind: "open_window",
          target: { kind: "block", position: furnace },
        },
        furnace,
        input: { ore: "raw_iron", count: 1, fuel: "spruce_planks", units: 1 },
      });
    else if (mode === "reserve coal" || mode === "near target")
      expect(step).toMatchObject({
        furnace,
        input: { ore: "raw_iron", count: 8, fuel: "coal", units: 1 },
      });
    else {
      expect(step ?? {}).not.toMatchObject({ furnace });
      if (mode === "after batch") {
        expect(step?.op).toMatchObject({
          kind: "move_to",
          position: { ...ore, x: 15.5, z: 0.5 },
        });
        expect(room.decisions[0]?.checks).toContainEqual(
          expect.objectContaining({
            area: "採鉄",
            detail: "備蓄まで残り 88 個",
          }),
        );
      }
    }
  }
  expect(state().smelting).toBeUndefined();
});

it("starts a first iron trip only with a stocked kit, a bed and a real reserve shortfall", async () => {
  const { store, world, blocks, agent, state, add } = setup();
  const s = state();
  const bed = { ...origin, x: -2 };
  const ore = { ...origin, x: 15 };
  s.landmarks = { home: origin, bed };
  blocks.set(key(origin), "chest");
  blocks.set(key(bed), "red_bed");
  blocks.set(key(ore), "iron_ore");
  blocks.set(key({ ...origin, y: 69 }), "iron_block");
  const stock = {
    iron_pickaxe: 1,
    iron_sword: 1,
    iron_shovel: 1,
    iron_hoe: 1,
    iron_axe: 1,
    torch: 128,
    bread: 24,
    iron_ingot: 3,
    iron_block: 1,
  };
  const observation = wearingIron(origin);
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock }),
        ironSites: () => [ore],
      },
      agent,
    ).provision(observation, () => false);
  };
  const trip = () => next()?.op;
  expect(trip()).toMatchObject({
    kind: "move_to",
    position: { ...ore, x: 15.5, z: 0.5 },
  });
  for (const lock of ["dig", "move_to"] as const) {
    s.locks = [lock];
    expect(trip()).toBeUndefined();
  }
  s.locks = [];
  blocks.delete(key(bed));
  expect(trip()).toBeUndefined();
  blocks.set(key(bed), "red_bed");
  s.storageMemory = [
    {
      dimension: "overworld",
      position: origin,
      stock: { raw_iron: 64, iron_ingot: 52 },
      space: {},
      at: Date.now(),
    },
  ];
  expect(trip()).toBeUndefined();
  stock.iron_ingot = 2;
  expect(trip()).toMatchObject({
    kind: "move_to",
    position: { ...ore, x: 15.5, z: 0.5 },
  });
  await add({ kind: "supply", item: "cobblestone", count: 2 });
  s.jobs = state().jobs;
  expect(s.jobs).toHaveLength(1);
  expect(trip()).toBeUndefined();
});

it.each([
  [0, "iron_ore"],
  [1, "coal"],
  [2, "glass"],
] as const)(
  "keeps reserved materials and leaves occupied kiln slot %i alone",
  async (index, name) => {
    const { world, store, blocks, agent, add } = setup();
    const stock: Record<string, number> = {
      sand: 1,
      birch_planks: 1,
      torch: 8,
      stone_pickaxe: 1,
      bread: 4,
      stone_sword: 1,
    };
    const site = { ...origin, x: -1 };
    blocks.set(key(target), "furnace");
    blocks.set(key({ ...site, y: site.y - 1 }), "stone");
    await add(
      { kind: "supply", item: "sand", count: 1 },
      { when: "at", time: Date.now() + 300000 },
    );
    await add(
      { kind: "supply", item: "birch_planks", count: 1 },
      { when: "at", time: Date.now() + 300000 },
    );
    const s = roomSchema.parse(store.readRoom());
    s.landmarks = { ...s.landmarks, home: origin };
    s.repairs = [
      {
        position: site,
        item: "glass",
        dimension: "overworld",
        evidence: "blast",
        at: Date.now() - 25000,
      },
    ];
    store.writeRoom(s);
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock }),
      safeApproach: () => true,
      ironSites: () => [target],
    };
    const room = () => new ControlRoom(store, w, agent);
    const next = (r: ControlRoom) =>
      r.provision(
        {
          ...view,
          perception: { ...view.perception, entities: [], blocks: [] },
        },
        () => false,
      );
    const kiln = { input: { ore: "sand" } };
    expect(next(room())).not.toMatchObject(kiln);
    stock.sand = 2;
    expect(next(room())).not.toMatchObject(kiln);
    stock.birch_planks = 2;
    const active = room();
    const a = next(active);
    expect(a).toMatchObject(kiln);
    if (!a) throw Error();
    const ops: string[] = [];
    await active.supply(
      a,
      async (op) => {
        ops.push(op.kind);
        return {
          ...view,
          window: {
            type: "minecraft:furnace",
            inventoryStart: 3,
            selectedItem: null,
            slots: [0, 1, 2].map((i) =>
              i === index ? { name, count: 1 } : null,
            ),
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
    expect(ops).toEqual(["open_window", "window_close"]);
    expect(roomSchema.parse(store.readRoom()).smelting).toBeUndefined();
  },
);

it("prepares a sword locally before going back to a remote furnace after losing all equipment", () => {
  const { store, world, blocks, agent, state } = setup();
  const position = { x: -35, y: 16, z: 5 };
  const batch = {
    position,
    dimension: "overworld",
    ore: "oak_log",
    count: 2,
    check: 0,
  };
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const tree = { ...origin, x: 3 };
  const stock: Record<string, number> = {};
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
    trees: () => [tree],
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false, "selection");
  blocks.set(key(position), "furnace");
  blocks.set(key(target), "crafting_table");
  for (const [y, b] of [
    [69, "grass_block"],
    [70, "spruce_log"],
    [71, "spruce_log"],
    [72, "spruce_leaves"],
  ] as const)
    blocks.set(key({ ...tree, y }), b);
  store.writeRoom({ ...state(), smelting: batch });
  expect(next()?.op).toMatchObject({ kind: "dig", position: tree });
  stock.spruce_log = 1;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "spruce_planks" });
  delete stock.spruce_log;
  stock.spruce_planks = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stick" });
  stock.spruce_planks = 2;
  stock.stick = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "wooden_sword" });
  delete stock.spruce_planks;
  stock.wooden_sword = 1;
  stock.stick = 3;
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { x: -34.5, y: 16, z: 5.5 },
  });
  expect(state().smelting).toEqual(batch);
});

it("resumes a distant receipt after respawn without discarding it or starting a second firing", () => {
  const { store, world, blocks, agent, state } = setup();
  const position = { x: -35, y: 16, z: 5 };
  const batch = {
    position,
    dimension: "overworld",
    ore: "oak_log",
    count: 2,
    check: 0,
  };
  const w = { ...world, context: () => ({ ...world.context(), stock: {} }) };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false, "selection");
  blocks.set(key(position), "furnace");
  const saved = { ...state(), smelting: batch };
  store.writeRoom(saved);
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { x: -34.5, y: 16, z: 5.5 },
  });
  expect(state().smelting).toEqual(batch);
  for (const lock of ["move_to", "open_window"] as const) {
    store.writeRoom({ ...saved, locks: [lock] });
    expect(next()?.op).toBeUndefined();
    expect(state().smelting).toEqual(batch);
  }
  store.writeRoom({
    ...saved,
    smelting: { ...batch, check: Date.now() + 60000 },
  });
  expect(next()?.op).toBeUndefined();
  store.writeRoom(saved);
  blocks.set(key(position), "air");
  next();
  expect(state().smelting).toBeUndefined();
});

it("rechecks only the remembered workshop for an unobserved remote batch", () => {
  const { store, world, agent, state } = setup();
  const work = { x: -36, y: 16, z: 4 };
  const furnace = { ...work, x: -35, z: 5 };
  const dimension = "overworld";
  const batch = {
    dimension,
    position: furnace,
    ore: "oak_log",
    count: 2,
    check: 0,
  };
  const w = {
    ...world,
    block: () => null,
    context: () => ({ ...world.context(), stock: {} }),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false, "selection");
  const saved = roomSchema.parse({
    landmarks: { home: origin },
    smelting: batch,
    relay: {
      dimension,
      work,
      entry: { ...work, x: -35 },
      chest: { ...work, z: 3 },
      crafting_table: { ...work, z: 5 },
      furnace,
      placed: ["chest", "crafting_table"],
      visits: 1,
    },
  });
  store.writeRoom(saved);
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { x: -35.5, y: 16, z: 4.5 },
  });
  expect(state().smelting).toEqual(batch);
  store.writeRoom({ ...saved, relay: undefined });
  expect(next()?.op).toBeUndefined();
  expect(state().smelting).toEqual(batch);
});

it("keeps an inaccessible stacked batch, prepares handles and resumes without charging twice", async () => {
  const { store, agent, world, blocks, state } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const stock: Record<string, number> = { birch_planks: 2 };
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      stock,
      position: { x: 1.5, y: 70, z: -0.5 },
    }),
    recipe: survey.recipe.bind(survey),
  };
  const batch = {
    dimension: "overworld",
    position: target,
    ore: "birch_log",
    count: 4,
    check: 0,
  };
  store.writeRoom({ ...state(), smelting: batch });
  for (const y of [70, 71]) blocks.set(key({ ...target, y }), "furnace");
  blocks.set(key({ x: 1, y: 69, z: 0 }), "stone");
  blocks.set(key({ ...target, y: 69, z: 2 }), "diorite");
  const wall = { ...target, y: 71, z: 1 };
  blocks.set(key(wall), "stone");
  const room = new ControlRoom(store, w, agent),
    next = () => room.provision(view, () => false, "selection");
  const clock = vi.spyOn(Date, "now"),
    start = Date.now();
  onTestFinished(() => {
    clock.mockRestore();
  });
  clock.mockReturnValue(start);
  const ops: PlayerOperation[] = [];
  const attempt = async () => {
    const step = next();
    if (!step?.op) throw Error("missing recovery");
    let moved = false,
      taken = false;
    await room.supply(
      step,
      async (op) => {
        ops.push(op);
        if (op.kind === "craft") {
          stock.stick = 4;
          delete stock.birch_planks;
          return view;
        }
        if (op.kind === "move_to") {
          moved = true;
          return view;
        }
        if (!moved) return null;
        if (op.kind === "window_transfer") {
          taken = true;
          stock.charcoal = op.count;
        }
        const output = { name: "charcoal", count: 4 };
        return {
          ...view,
          window: {
            id: 3,
            type: "minecraft:furnace",
            inventoryStart: 3,
            selectedItem: null,
            slots: [null, null, taken ? null : output, taken ? output : null],
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
  };
  await attempt();
  expect(ops.map((o) => o.kind)).toEqual(["open_window"]);
  expect(state().smelting).toEqual(batch);
  clock.mockReturnValue(start + 1000);
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stick" });
  await attempt();
  expect(state().smelting).toEqual(batch);
  // Failure backoff must survive previews. Once it expires, even three
  // identical failures must not make the next real open unreachable.
  for (const minutes of [1, 2, 3]) {
    clock.mockReturnValue(start + minutes * 60000 + 1000);
    await attempt();
    expect(ops.at(-1)?.kind).toBe("open_window");
    expect(state().smelting).toEqual(batch);
    clock.mockReturnValue(start + minutes * 60000 + 2000);
    expect(next()?.op?.kind).not.toBe("open_window");
  }
  blocks.delete(key(wall));
  clock.mockReturnValue(start + 241000);
  await attempt();
  expect(ops.map((o) => o.kind)).toEqual([
    "open_window",
    "craft",
    "open_window",
    "open_window",
    "open_window",
    "open_window",
    "move_to",
    "open_window",
    "window_transfer",
    "window_close",
  ]);
  expect(ops.at(-4)).toMatchObject({ position: { x: 2.5, y: 70, z: 2.5 } });
  expect(ops.at(-2)).toMatchObject({
    direction: "window_to_inventory",
    item: "charcoal",
    count: 4,
  });
  expect(state().smelting).toBeUndefined();
  expect(next()?.op).toMatchObject({ kind: "craft", item: "torch" });
});

it.each([
  "box",
  "held",
  "stored pick",
  "missing",
  "stone",
  "iron",
  "diamond",
  "netherite",
])("prepares for iron without repeating starter tools (%s)", (mode) => {
  const { world, blocks, agent, store } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const chest = { ...origin, z: 2 };
  blocks.set(key(chest), "chest");
  blocks.set(key(target), "crafting_table");
  const stock: Record<string, number> = {
    wooden_pickaxe: 1,
    wooden_sword: 1,
    wooden_shovel: 1,
    wooden_hoe: 1,
    wooden_axe: 1,
    stick: 8,
    bread: 12,
    torch: 32,
    oak_planks: 6,
  };
  if (["stone", "iron", "diamond", "netherite"].includes(mode))
    stock[mode + "_pickaxe"] = 1;
  if (mode === "held") stock.cobblestone = 3;
  const supply: Record<string, number> = {
    wooden_pickaxe: 1,
    cobblestone: mode === "missing" ? 2 : mode === "held" ? 0 : 64,
  };
  if (mode === "stored pick") supply.stone_pickaxe = 1;
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: chest },
      storageMemory: [
        {
          position: chest,
          dimension: "overworld",
          stock: supply,
          space: {},
          at: Date.now(),
        },
      ],
    }),
  );
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      recipe: survey.recipe.bind(survey),
      baseChests: () => [chest],
    },
    agent,
  );
  const next = room.provision(view, () => false);
  if (mode === "box" || mode === "stored pick")
    expect(next).toMatchObject({
      op: { kind: "open_window" },
      take:
        mode === "box"
          ? { item: "cobblestone", count: 3 }
          : { item: "stone_pickaxe", count: 1 },
    });
  else if (mode === "held")
    expect(next?.op).toMatchObject({ kind: "craft", item: "stone_pickaxe" });
  else {
    expect(next?.take?.item ?? "").not.toMatch(
      /^(?:cobblestone|wooden_pickaxe|stone_pickaxe)$/u,
    );
    if (next?.op?.kind === "craft")
      expect(next.op.item).not.toMatch(/^(?:wooden|stone)_/u);
  }
});

function lightingPlan() {
  const { store, world, agent, blocks, state, add } = setup();
  blocks.set(key(target), "chest");
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const stock: Record<string, number> = {
    bread: 8,
    stone_pickaxe: 1,
    stone_sword: 1,
    stone_axe: 1,
  };
  const chest: Record<string, number> = { charcoal: 64, stick: 64 };
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    baseChests: () => [target],
    recipe: survey.recipe.bind(survey),
  };
  let room: ControlRoom;
  function next(made = 0, withdrawn = 0, slots = 0) {
    const s = state();
    s.landmarks = { home: origin };
    s.storageMemory = [
      {
        dimension: "overworld",
        position: target,
        at: Date.now(),
        stock: chest,
        space: {},
      },
    ];
    prepare(s, { ...w.context(), stock: {} }, Date.now());
    if (!s.expedition) throw Error();
    Object.assign(s.expedition, { made, withdrawn });
    store.writeRoom(s);
    const inventory = Array.from({ length: slots }, (_, i) => ({
      slot: i + 9,
      name: "saddle",
      count: 1,
    }));
    const observed = {
      ...view,
      self: { ...view.self, inventory },
    } as unknown as PlayerBodyObservation;
    room = new ControlRoom(store, w, agent);
    return room.provision(observed, () => false);
  }
  return { next, stock, chest, add, active: () => room, state };
}
it("takes enough ingredients for the outstanding torch order and resumes after interruption", () => {
  const { next, stock, chest } = lightingPlan();
  expect(next()?.take).toEqual({ item: "charcoal", count: 32 });
  stock.charcoal = 32;
  chest.charcoal = 32;
  expect(next()?.take).toEqual({ item: "stick", count: 32 });
  stock.stick = 32;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "torch", count: 4 });
  stock.charcoal = 1;
  stock.stick = 2;
  expect(next(100, 23)?.take).toEqual({ item: "charcoal", count: 1 });
  stock.charcoal = 2;
  expect(next(100, 23)?.op).toMatchObject({ kind: "craft", item: "torch" });
});
it("crafts the available part without waiting for a full fuel or handle supply", () => {
  const { next, stock, chest } = lightingPlan();
  chest.charcoal = 3;
  expect(next()?.take).toEqual({ item: "charcoal", count: 3 });
  stock.charcoal = 3;
  delete chest.charcoal;
  expect(next()?.take).toEqual({ item: "stick", count: 3 });
  stock.stick = 1;
  delete chest.stick;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "torch", count: 4 });
});
it("does not count reserved sticks or expand a withdrawal in a tight pack", async () => {
  const { next, stock, add } = lightingPlan();
  await add(
    { kind: "supply", item: "stick", count: 4 },
    { when: "at", time: Date.now() + 60000 },
  );
  stock.charcoal = 32;
  stock.stick = 6;
  expect(next()?.take).toEqual({ item: "stick", count: 30 });
  expect(next(0, 0, 34)?.op).toMatchObject({ kind: "craft", item: "torch" });
  stock.stick = 4;
  expect(next(0, 0, 34)?.take).toEqual({ item: "stick", count: 1 });
});

it("limits a transfer to the observed contents and replans from the actual withdrawal", async () => {
  const { next, stock, active, state } = lightingPlan();
  const step = next();
  if (!step) throw Error();
  expect(step.take).toEqual({ item: "charcoal", count: 32 });
  let left = 3;
  await active().supply(
    step,
    async (op) => {
      if (op.kind === "window_close") return view;
      if (op.kind === "window_transfer") {
        expect(op).toMatchObject({
          item: "charcoal",
          count: 3,
          direction: "window_to_inventory",
        });
        stock.charcoal = op.count;
        left -= op.count;
      }
      return {
        ...view,
        window: {
          id: 1,
          type: "minecraft:generic_9x3",
          inventoryStart: 27,
          inventoryEnd: 63,
          selectedItem: null,
          slots: Array.from({ length: 63 }, (_, i) =>
            i === 0 && left
              ? { name: "charcoal", count: left }
              : i === 1
                ? { name: "stick", count: 64 }
                : null,
          ),
        },
      } as unknown as PlayerBodyObservation;
    },
    () => true,
  );
  expect(left).toBe(0);
  expect(state().expedition).toMatchObject({ made: 0, withdrawn: 0 });
  expect(active().provision(view, () => false)?.take).toEqual({
    item: "stick",
    count: 3,
  });
});
it("uses available coal and falls back to making sticks without requiring a full stack", () => {
  const { stock, chest, next } = lightingPlan();
  delete chest.charcoal;
  chest.coal = 16;
  expect(next()?.take).toEqual({ item: "coal", count: 16 });
  stock.coal = 1;
  stock.oak_planks = 2;
  delete chest.stick;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stick" });
});
