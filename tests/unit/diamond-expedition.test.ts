import { it, expect } from "vitest";
import { Vec3 } from "vec3";
import {
  crafted,
  heading,
  visibleFace,
} from "../../src/minecraft/mine-route.js";

it("accepts only a first-hit exposed face in reach", () => {
  const eye = new Vec3(0.5, 65.62, 0.5),
    rock = new Vec3(1, 65, 0),
    cell = new Vec3(2, 65, 0);
  for (const name of ["stone", "iron_ore", "deepslate_diamond_ore"]) {
    expect(
      visibleFace(eye, cell, () => ({ position: rock, name })),
    ).toBeUndefined();
    expect(visibleFace(eye, cell, () => ({ position: cell, name }))).toBe(name);
  }
  expect(visibleFace(eye, cell, () => null)).toBeUndefined();
  expect(
    visibleFace(eye, new Vec3(6, 65, 0), () => {
      throw Error("too far");
    }),
  ).toBeUndefined();
});
it("uses the same excavation headings independent of ore placement", () => {
  const steps = Array.from({ length: 57 }, (_, i) => heading(i, 0));
  expect(steps[0]).toEqual(new Vec3(1, 0, 0));
  expect(steps[14]).toEqual(new Vec3(0, 0, 1));
  expect(steps[56]).toEqual(steps[0]);
});
it("requires full pickup credit and material and product deltas", () => {
  const before = { diamond: 3, sticks: 4, pickaxes: 0 },
    after = { diamond: 0, sticks: 2, pickaxes: 1 };
  expect(crafted(before, after, 3)).toBe(true);
  expect(crafted(before, after, 2)).toBe(false);
  expect(crafted({ ...before, diamond: 4 }, { ...after, diamond: 1 }, 3)).toBe(
    false,
  );
  for (const change of [{ diamond: 3 }, { sticks: 4 }, { pickaxes: 0 }])
    expect(crafted(before, { ...after, ...change }, 3)).toBe(false);
});

import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { DiamondExpedition } from "../../src/minecraft/diamond-expedition.js";

function scenario() {
  const pos = new Vec3(1, 60, 2);
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: pos, id: 9 },
    health: 20,
    food: 19,
    game: { dimension: "overworld" },
    time: { timeOfDay: 700 },
    inventory: { items: () => [{ name: "diamond", count: 5 }] },
  });
  const plan = new DiamondExpedition(bot as unknown as Bot, (p) => p.x >= 0, {
    home: pos,
    table: pos,
    chest: pos,
    entry: pos,
    outward: 0,
  });
  const controller = new AbortController();
  plan.signal = controller.signal;
  return { bot, plan, pos, controller };
}

it("requires a fresh nearby matching drop collected by this player and an actual dig", () => {
  const { bot, plan, pos } = scenario();
  const release = plan.evidence();
  const drop = (id: number, v = pos) => ({
    id,
    position: v,
    getDroppedItem: () => ({ name: "diamond" }),
  });
  const collect = (e: ReturnType<typeof drop>, player = 9) => {
    bot.emit("itemDrop", e);
    bot.emit("playerCollect", { id: player }, e);
  };
  collect(drop(1));
  plan.observed.push({ v: pos, item: "raw_iron", at: Date.now() });
  collect(drop(2));
  plan.observed.push({ v: pos, item: "diamond", at: Date.now() - 5000 });
  collect(drop(3));
  plan.observed.push({ v: pos, item: "diamond", at: Date.now() });
  collect(drop(4), 12);
  collect(drop(5, pos.offset(5, 0, 1)));
  expect(plan.pickups.diamond).toBe(0);
  collect(drop(6));
  bot.emit("playerCollect", { id: 9 }, drop(6));
  expect(plan.pickups.diamond).toBe(1);
  expect(plan.credit("diamond")).toBe(0);
  plan.mined.diamond = 1;
  expect(plan.credit("diamond")).toBe(1);
  release();
  expect(bot.listenerCount("itemDrop")).toBe(0);
  expect(bot.listenerCount("playerCollect")).toBe(0);
});
it("stops before protected terrain, abort, death or dimension changes", () => {
  const { bot, plan, controller } = scenario();
  expect(() => plan.check()).not.toThrow();
  expect(() => plan.check(new Vec3(-1, 60, 2))).toThrow();
  bot.game.dimension = "the_nether";
  expect(() => plan.check()).toThrow();
  bot.game.dimension = "overworld";
  bot.health = 0;
  expect(() => plan.check()).toThrow();
  bot.health = 20;
  controller.abort();
  expect(() => plan.check()).toThrow();
});
it("attempts a night wood search despite nearby enemies and low health", async () => {
  const { bot, plan, pos } = scenario();
  Object.assign(bot, {
    health: 3,
    food: 4,
    entities: { 1: { type: "hostile", position: pos.offset(3, 0, 0) } },
  });
  bot.time.timeOfDay = 17000;
  Object.assign(plan.base, { grove: pos.offset(15, 0, 0) });
  let attempted = 0;
  Object.assign(bot, {
    pathfinder: {
      goto: async () => {
        attempted++;
      },
    },
  });
  Object.assign(plan, {
    danger: () => true,
    report: () => undefined,
    wait: async () => {
      throw Error("waiting");
    },
    ray: () => undefined,
  });
  await plan.timber(true);
  expect(attempted).toBeGreaterThan(0);
});

it("reserves sticks once per missing spare instead of counting completed tools twice", () => {
  const { bot, plan } = scenario();
  let stone = 1;
  bot.inventory.items = () => [{ name: "stone_pickaxe", count: stone }];
  expect(plan.sticksNeeded()).toBe(8);

  stone = 3;
  expect(plan.sticksNeeded()).toBe(4);
});

it("casts the full eye-to-step distance before normalizing the direction", () => {
  const cell = new Vec3(0, 62, -1);
  expect(
    visibleFace(new Vec3(0.5, 64.62, 0.5), cell, (_origin, d, r) => {
      expect(d.norm()).toBeCloseTo(1);
      return r >= 2.3 && r <= 4.5
        ? { position: cell, name: "grass_block" }
        : null;
    }),
  ).toBe("grass_block");
});

it("rejects a resumed route with an unobserved gap before moving or digging", async () => {
  const { plan, bot, pos } = scenario();
  Object.assign(bot, {
    inventory: { items: () => [] },
    pathfinder: { setGoal: () => undefined },
    clearControlStates: () => undefined,
  });
  plan.trail = [pos, pos.offset(10, 0, 0), pos];
  await expect(
    plan.run(new AbortController().signal, () => undefined),
  ).rejects.toThrow("unverified_trail");
  expect(bot.listenerCount("itemDrop")).toBe(0);
  expect(plan.active).toBe(false);
});

it("follows previously visited steps only up to a blocked cell", async () => {
  const { bot, plan, pos } = scenario();
  plan.report = () => undefined;
  plan.knownSteps = Array.from({ length: 12 }, (_, i) => pos.offset(i, 0, 0));
  plan.name = (v) => (v.y === 59 || v.x === 8 ? "stone" : "air");
  const visits: Vec3[] = [];
  plan.walk = async (p) => {
    visits.push(p);
    bot.entity.position = p;
  };
  plan.danger = () => true;
  bot.time.timeOfDay = 17000;
  bot.health = 4;
  bot.food = 3;
  await plan.retrace();
  expect(plan.trail).toHaveLength(7);
  expect(visits.map((p) => p.x)).toEqual([1, 6, 7]);
});

it("separates a time-bound inventory gain from dropped-item receipts and rejects other sources", () => {
  const { plan, bot, pos } = scenario();
  const empty: unknown[] = [];
  Object.assign(bot, {
    entities: empty,
    inventory: { items: () => [{ name: "diamond", count: 1 }] },
  });
  plan.mined.diamond = 1;
  const record = {
    v: pos,
    item: "diamond" as const,
    at: Date.now(),
    before: 0,
  };
  for (const bad of [
    { at: Date.now() - 6000 },
    { v: pos.offset(9, 0, 0) },
    { before: 2 },
  ]) {
    plan.pending = { ...record, ...bad };
    expect(plan.credit("diamond")).toBe(0);
  }
  empty.push({ id: 12, position: pos, type: "player" });
  plan.pending = record;
  expect(plan.credit("diamond")).toBe(0);
  empty.pop();
  plan.pending = record;
  expect(plan.credit("diamond")).toBe(1);
  expect(plan.pickups.diamond).toBe(0);
  plan.pickups.diamond = 1;
  plan.mined.diamond = 2;
  expect(plan.recovered("diamond")).toBe(1);
});

it("counts only the selected compost inputs and restores reporting after cancellation", async () => {
  const { plan, bot } = scenario();
  bot.inventory.items = () => [
    { name: "birch_leaves", count: 4 },
    { name: "short_grass", count: 2 },
    { name: "wheat_seeds", count: 3 },
    { name: "wheat", count: 2 },
    { name: "bone_meal", count: 1 },
  ];
  expect(plan.leaves()).toBe(6);
  plan.makeMeal = async () => {
    expect(plan.composting).toBe(true);
    plan.converting = true;
    throw Error("abort");
  };
  await expect(plan.compost()).rejects.toThrow("abort");
  expect(plan.composting).toBe(false);
  expect(plan.converting).toBe(false);
});
it("keeps building stone and earned materials when unloading into limited space", async () => {
  const { plan, bot, pos } = scenario();
  const deposits: number[] = [];
  let closed = false;
  Object.assign(bot, {
    inventory: {
      emptySlotCount: () => 3,
      items: () =>
        ["cobblestone", "raw_iron", "diamond", "iron_pickaxe"].map(
          (name, type) => ({ name, type, count: 64, stackSize: 64 }),
        ),
    },
    openContainer: async () => ({
      slots: [{ type: 0, stackSize: 64, count: 43 }],
      inventoryStart: 1,
      deposit: async (type: number, _: unknown, n: number) => {
        expect(type).toBe(0);
        deposits.push(n);
      },
      close: async () => {
        closed = true;
      },
    }),
  });
  plan.wait = async () => undefined;
  plan.indoor = () => true;
  plan.see = () => "chest";
  plan.walk = async () => undefined;
  Object.assign(plan, { block: () => ({ position: pos }) });
  await plan.unload();
  expect(deposits).toEqual([21]);
  expect(closed).toBe(true);
});

it("skips occluded leaf faces and stops when the shears break", async () => {
  const { plan, bot, pos } = scenario();
  Object.assign(plan.base, { grove: pos, home: pos.offset(30, 0, 0) });
  const attempted: number[] = [];
  let shears = true;
  Object.assign(bot, {
    entities: {},
    heldItem: { name: "shears" },
    canDigBlock: () => true,
    dig: async ({ position }: { position: Vec3 }) => {
      attempted.push(position.x);
      if (position.x === 2) throw Error("Block not in view");
      shears = false;
      Object.assign(bot, { heldItem: null });
    },
  });
  bot.inventory.items = () => (shears ? [{ name: "shears", count: 1 }] : []);
  Object.assign(plan, {
    walk: async () => undefined,
    attempt: async () => undefined,
    wait: async () => undefined,
    equip: async () => undefined,
    report: () => undefined,
    ray: (_: Vec3, d: Vec3) => ({
      name: "birch_leaves",
      position: pos.offset(d.x > 0 ? 2 : 1, 1, 0),
      getProperties: () => ({ persistent: false }),
    }),
  });
  await plan.gatherLeaves();
  expect(attempted).toEqual([2, 3]);
});

it("can take a physically open step under threat while injured at night", async () => {
  const { bot, plan, pos } = scenario();
  bot.health = 3;
  bot.food = 4;
  bot.time.timeOfDay = 17000;
  plan.trail = [pos];
  plan.name = (p) => (p.y === pos.y - 1 ? "stone" : "air");
  plan.danger = () => true;
  plan.wait = async () => undefined;
  plan.attempt = async (p) => {
    bot.entity.position = p;
  };
  expect(await plan.step(new Vec3(1, 0, 0), false)).toBe(true);
  expect(plan.pos).toEqual(pos.offset(1, 0, 0));
});

it("clears the shared height before stepping down into solid rock", async () => {
  const { plan, pos, bot } = scenario();
  const column = pos.offset(1, 0, 0);
  const solid = new Set([-2, -1, 0, 1, 2, 3]);
  plan.trail = [pos];
  plan.name = (p) =>
    p.x === column.x && p.z === column.z && solid.has(p.y - pos.y)
      ? "stone"
      : "air";
  plan.cut = async (p) => {
    expect(p.x).toBe(column.x);
    expect(p.z).toBe(column.z);
    return solid.delete(p.y - pos.y);
  };
  plan.wait = async () => undefined;
  plan.attempt = async (p) => {
    expect([...solid]).toEqual([-2, 3]);
    bot.entity.position = p;
  };
  expect(await plan.step(new Vec3(1, 0, 0), true)).toBe(true);
  expect(plan.pos).toEqual(column.offset(0, -1, 0));
});

it("covers an exposed pit from the current footing and never moves into it", async () => {
  const { plan, pos, bot } = scenario();
  const direction = new Vec3(1, 0, 0);
  const floor = pos.offset(0, -1, 0);
  const placed: Vec3[] = [];
  bot.inventory.items = () => [{ name: "cobblestone", count: 3 }];
  plan.name = (q) => (q.equals(floor) ? "stone" : "air");
  plan.wait = async () => undefined;
  plan.danger = () => false;
  Object.assign(plan, {
    block: (q: Vec3) => ({ position: q }),
    equip: async () => undefined,
  });
  Object.assign(bot, {
    placeBlock: async ({ position }: { position: Vec3 }, d: Vec3) => {
      placed.push(position.plus(d));
    },
  });
  expect(await plan.step(direction, true)).toBe(false);
  expect(placed).toEqual([floor.plus(direction)]);
  expect(plan.trail).toHaveLength(0);
  await plan.guardDrop(pos.offset(-1, 0, 0), direction);
  expect(placed).toHaveLength(1);
});

it("backs away one step at a time at the end of an excavation", async () => {
  const { plan, pos, bot } = scenario();
  bot.time.timeOfDay = 18000;
  plan.danger = () => false;
  plan.wait = async () => {
    throw Error("waiting");
  };
  const hops: number[] = [];
  plan.report = () => undefined;
  plan.trail = Array.from({ length: 12 }, (_, i) => pos.offset(i, 0, 0));
  plan.attempt = async (p) => {
    hops.push(p.x - pos.x);
  };
  plan.walk = async () => undefined;
  await plan.back();
  expect(hops).toEqual([10, 9, 4, 0]);
});

it("backs out of a dead end without losing the route home or revisiting the rejected branch", async () => {
  const { plan, bot, pos } = scenario();
  plan.trail = Array.from({ length: 22 }, (_, i) => pos.offset(i, 0, 0));
  bot.entity.position = pos.offset(21, 0, 0);
  plan.report = () => undefined;
  plan.danger = () => false;
  plan.walk = async (p) => {
    bot.entity.position = p;
  };
  plan.name = (p) => (p.y === pos.y - 1 ? "stone" : "air");
  const blocked = new Set<string>();
  expect(await plan.branchAway(blocked)).toBe(true);
  expect(plan.trail).toHaveLength(12);
  expect(plan.pos).toEqual(pos.offset(11, 0, 0));
  expect(blocked.has(pos.offset(12, 0, 0).toString())).toBe(true);
  expect(blocked.size).toBe(10);
});

it("makes 36 torches and leaves enough sticks and planks for the two picks and smelt", async () => {
  const { plan, bot, pos } = scenario();
  const stock = {
    birch_log: 13,
    stick: 2,
    stone_axe: 1,
    birch_planks: 0,
    torch: 0,
    charcoal: 0,
  };
  Object.assign(bot, {
    inventory: {
      items: () =>
        Object.entries(stock).map(([name, count], type) => ({
          name,
          count,
          type,
        })),
    },
  });
  let output = 0;
  Object.assign(bot, {
    openFurnace: async () => ({
      inputItem: () => null,
      fuelItem: () => null,
      outputItem: () => (output ? { name: "charcoal", count: output } : null),
      putFuel: async (_: number, meta: unknown, n: number) => {
        expect(n).toBe(6);
        stock.birch_planks -= n;
      },
      putInput: async (_: number, meta: unknown, n: number) => {
        stock.birch_log -= n;
        output = n;
      },
      takeOutput: async () => {
        stock.charcoal = output;
      },
      close: async () => undefined,
    }),
  });
  Object.assign(plan, {
    report: () => undefined,
    walk: async () => undefined,
    wait: async () => undefined,
    block: () => ({ position: pos }),
    furnaceSite: async () => pos,
  });
  plan.craft = async (n) => {
    if (n === "stick") stock.birch_planks -= 2;
    if (n === "birch_planks") stock.birch_log--;
    if (n === "torch") {
      stock.stick--;
      stock.charcoal--;
    }
    if (n !== "stick" && n !== "torch" && n !== "birch_planks")
      throw Error("unexpected recipe");
    stock[n] += 4;
  };
  await plan.makeLights();
  expect(stock.torch).toBe(36);
  expect(stock.stick).toBeGreaterThanOrEqual(4);
  expect(stock.birch_planks).toBeGreaterThanOrEqual(2);
  expect(stock.birch_log).toBe(0);
});

import { kit, type Slot } from "../../src/minecraft/expedition-kit.js";

it("budgets fresh iron for missing equipment and counts only worn protection when departing", () => {
  const stock: Record<string, number> = {
    bread: 2,
    torch: 12,
    stone_pickaxe: 1,
    stone_sword: 1,
  };
  const worn: Partial<Record<Slot, string>> = {};
  const check = () =>
    kit(
      (n) => stock[n] ?? 0,
      (slot) => worn[slot],
    );
  expect(check().iron).toBe(14);
  expect(check().craft).toEqual(["shield", "iron_chestplate", "iron_sword"]);
  expect(check().ready("raw_iron", true)).toBe(true);
  expect(check().ready("diamond", true)).toBe(false);
  Object.assign(stock, {
    diamond_chestplate: 1,
    netherite_sword: 1,
    shield: 1,
    iron_pickaxe: 1,
    bread: 4,
  });
  expect(check().iron).toBe(3);
  expect(check().ready("diamond", true)).toBe(false);
  worn["off-hand"] = "shield";
  worn.torso = "diamond_chestplate";
  expect(check().ready("diamond", true)).toBe(true);
  stock.torch = 11;
  expect(check().ready("diamond", true)).toBe(false);
  expect(check().ready("diamond", false)).toBe(true);
  stock.bread = 0;
  stock.cod_bucket = 4;
  expect(check().ready("diamond", false)).toBe(false);
});

it("starts mining without a meal reserve under threat at night", async () => {
  const { plan, bot } = scenario();
  bot.food = 20;
  bot.health = 4;
  bot.time.timeOfDay = 16000;
  bot.inventory.items = () =>
    ["stone_sword", "stone_pickaxe", "torch"].map((name) => ({
      name,
      count: 12,
    }));
  Object.assign(plan, {
    worn: () => undefined,
    report: () => undefined,
    restock: async () => undefined,
    danger: () => true,
    search: async () => {
      plan.credit = () => 14;
    },
  });
  await expect(plan.acquire("raw_iron")).resolves.toBeUndefined();
});

it.each([
  "torch",
  "bread",
  "iron_pickaxe",
  "iron_sword",
  "shield",
  "iron_chestplate",
])(
  "distinguishes a missing pick from optional supplies when losing %s",
  async (missing) => {
    const { plan, bot, pos } = scenario();
    const stock: Record<string, number> = {
      bread: 2,
      torch: 12,
      iron_pickaxe: 1,
      iron_sword: 1,
    };
    stock[missing] = missing === "torch" ? 3 : 0;
    bot.inventory.items = () =>
      Object.entries(stock).map(([name, count]) => ({ name, count }));
    const gear: Partial<Record<Slot, string>> = {
      torso: "iron_chestplate",
      "off-hand": "shield",
    };
    plan.worn = (slot) => (gear[slot] === missing ? undefined : gear[slot]);
    plan.trail = [pos];
    let returned = false;
    let surveyed = false;
    Object.assign(bot.inventory, { emptySlotCount: () => 0 });
    bot.health = 5;
    bot.food = 17;
    bot.time.timeOfDay = 18000;
    Object.assign(plan, {
      report: () => undefined,
      danger: () => true,
      wait: async () => undefined,
      back: async () => {
        returned = true;
      },
      survey: async () => {
        surveyed = true;
      },
    });
    await plan.search("diamond");
    expect(returned).toBe(true);
    expect(surveyed).toBe(missing !== "iron_pickaxe");
    expect(plan.knownSteps).toEqual([pos]);
  },
);

it("uses verified iron for the new pick, shield, armor and sword and verifies equipped items", async () => {
  const { plan, bot, pos } = scenario();
  const stock: Record<string, number> & {
    raw_iron: number;
    birch_planks: number;
    iron_ingot: number;
  } = {
    raw_iron: 14,
    stick: 6,
    birch_planks: 20,
    iron_ingot: 0,
  };
  const gear: Partial<Record<Slot, string>> = {};
  let output = 0;
  bot.inventory.items = () =>
    Object.entries(stock)
      .filter(([, n]) => n > 0)
      .map(([name, count]) => ({ name, count }));
  plan.worn = (slot) => gear[slot];
  Object.assign(bot, {
    registry: { itemsByName: { raw_iron: { id: 1 } } },
    equip: async (item: { name: string }, slot: Slot) => {
      gear[slot] = item.name;
      stock[item.name] = 0;
    },
    openFurnace: async () => ({
      inputItem: () => null,
      fuelItem: () => null,
      outputItem: () => (output ? { name: "iron_ingot", count: output } : null),
      putInput: async (_: number, m: unknown, n: number) => {
        stock.raw_iron -= n;
        output = n;
      },
      putFuel: async (_: number, m: unknown, n: number) => {
        expect(n).toBe(10);
        stock.birch_planks -= n;
      },
      takeOutput: async () => {
        stock.iron_ingot = output;
      },
      close: async () => undefined,
    }),
  });
  const cost: Record<string, number> = {
    iron_pickaxe: 3,
    shield: 1,
    iron_chestplate: 8,
    iron_sword: 2,
  };
  Object.assign(plan, {
    report: () => undefined,
    walk: async () => undefined,
    block: () => ({ position: pos }),
    wait: async () => undefined,
    furnaceSite: async () => pos,
  });
  plan.craft = async (n) => {
    stock.iron_ingot -= cost[n] ?? 99;
    stock[n] = 1;
  };
  plan.mined.raw_iron = 14;
  plan.gains.raw_iron = 13;
  await expect(plan.smelt()).rejects.toThrow("iron_origin");
  plan.gains.raw_iron = 14;
  await plan.smelt();
  expect(stock).toMatchObject({
    raw_iron: 0,
    iron_ingot: 0,
    iron_pickaxe: 1,
    iron_sword: 1,
  });
  expect(gear).toMatchObject({
    torso: "iron_chestplate",
    "off-hand": "shield",
  });
});

it.each(["dark", "cancelled", "no pick", "blocked"] as const)(
  "rechecks tools, permissions and cancellation after optional lighting (%s)",
  async (mode) => {
    const { plan, bot, controller } = scenario();
    let started = false;
    bot.inventory.items = () => [
      { name: mode === "no pick" ? "stone_pickaxe" : "iron_pickaxe", count: 1 },
    ];
    Object.assign(plan, {
      worn: () => undefined,
      danger: () => true,
      report: () => undefined,
      makeLights: async () => {
        if (mode === "cancelled") controller.abort();
        throw Error(mode === "blocked" ? "policy" : "timber");
      },
      restock: async () => {
        started = true;
      },
    });
    if (mode === "dark")
      await expect(plan.prepareTrip("diamond")).resolves.toBeUndefined();
    else await expect(plan.prepareTrip("diamond")).rejects.toThrow();
    expect(started).toBe(mode === "dark");
  },
);
