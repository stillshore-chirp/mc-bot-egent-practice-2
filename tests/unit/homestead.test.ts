import {
  earliestReceipt,
  heat,
  nextLoad,
  settleBatch,
  smelt,
} from "../../src/control/smelting.js";
import { FurnaceBank, furnaceDemand } from "../../src/control/furnace-bank.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import { DecisionChecks } from "../../src/control/decision.js";
import { supportedLip } from "../../src/control/yard.js";
import { surfaceRoutes } from "../../src/control/prospect.js";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import minecraftData from "minecraft-data";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { afterEach, expect, it, vi } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { position, roomSchema, type Stock } from "../../src/control/model.js";
import { designGarden } from "../../src/control/garden.js";
import {
  canPatch,
  pavingDemand,
  findBreach,
  keepsExit,
  surveyYard,
} from "../../src/control/repair.js";
import { offset } from "../../src/control/homestead.js";
import { CompanionStore } from "../../src/player/store.js";
import type { CompanionAgent } from "../../src/player/agent.js";
import { key, Survey, type Point } from "../../src/minecraft/survey.js";
import { watchBlasts, type Blast } from "../../src/minecraft/blast-observer.js";
import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";

const origin = { x: 0, y: 64, z: 0 };
const floor = offset(origin, 2, -1);
const wall = offset(floor);
const view = {
  dimension: "overworld",
  self: { equipment: {}, inventory: [], eyeHeight: 1.62 },
  perception: { entities: [], blocks: [], placementCandidates: [] },
} as unknown as PlayerBodyObservation;
const visible = (p: Point) =>
  ({
    ...view,
    perception: {
      ...view.perception,
      blocks: [{ name: "birch_planks", position: p, distance: 3 }],
    },
  }) as unknown as PlayerBodyObservation;
const stores: CompanionStore[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const s of stores.splice(0)) s.close();
});
function fixture() {
  const store = CompanionStore.open(":memory:");
  stores.push(store);
  const state = roomSchema.parse({ landmarks: { home: origin } });
  store.writeRoom(state);
  const blocks = new Map<string, string>();
  const put = (p: Point, n: string) => blocks.set(key(p), n);
  const stock: Stock = { dirt: 2, birch_planks: 3, bricks: 1 };
  const c = {
    dimension: "overworld" as const,
    day: 1,
    tick: 200,
    food: 20,
    health: 20,
    away: true,
    position: origin,
    rain: false,
    stock,
  };
  const w = {
    block: (p: Point) => blocks.get(key(p)) ?? "air",
    context: () => c,
    safeApproach: () => true,
    recipe: () => undefined,
  };
  const agent = {
    consult: vi.fn<CompanionAgent["consult"]>(),
    status: vi.fn<CompanionAgent["status"]>(),
  };
  const open = (chests?: Point[], crops?: Point[], age?: number) =>
    new ControlRoom(
      store,
      {
        ...w,
        baseChests: () => chests ?? [],
        foodCrops: () => crops ?? [],
        cropAge: () => age ?? null,
      },
      agent,
    );
  const event: Blast = {
    center: floor,
    at: Date.now() - 15000,
    dimension: c.dimension,
    cells: [
      { position: wall, item: "birch_planks" },
      { position: floor, item: "bricks" },
    ],
  };
  put(offset(floor, 0, -1), "dirt");
  return { open, store, c, stock, state, w, event, put, blocks };
}

it.each([true, false])(
  "correlates a nearby creeper with a blast and losses in either packet order (%s)",
  (before) => {
    vi.useFakeTimers();
    const bot = Object.assign(new EventEmitter(), {
      _client: new EventEmitter(),
      game: { dimension: "overworld" },
      entities: {},
    });
    const report = vi.fn();
    watchBlasts(bot as unknown as Bot, report);
    const gone = (name: string) =>
      bot.emit("entityGone", { name, position: new Vec3(2, 64, 0) });
    const change = () =>
      bot.emit(
        "blockUpdate",
        { position: new Vec3(2, 63, 0), name: "dirt", boundingBox: "block" },
        { name: "air" },
      );
    const explosion = () => bot._client.emit("explosion", { center: wall });
    change();
    explosion();
    vi.advanceTimersByTime(2000);
    expect(report).not.toHaveBeenCalled();
    if (before) {
      gone("creeper");
      change();
    }
    explosion();
    if (!before) {
      gone("creeper");
      change();
    }
    vi.advanceTimersByTime(2000);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ cells: [{ position: floor, item: "dirt" }] }),
    );
    gone("tnt");
    gone("creeper");
    change();
    explosion();
    vi.advanceTimersByTime(2000);
    gone("creeper");
    change();
    explosion();
    bot.emit("respawn");
    vi.advanceTimersByTime(2000);
    expect(report).toHaveBeenCalledTimes(1);
  },
);

it("repairs actual losses bottom-up across restart, but never counts a packet alone as a repair", async () => {
  const { open, event, put, store } = fixture();
  const room = open();
  room.noteBlast({
    ...event,
    cells: [
      ...event.cells,
      { position: offset(floor, 1, 0), item: "grass_block" },
      { position: offset(floor, 0, 0, 1), item: "dirt" },
      { position: offset(floor, 0, 0, -1), item: "stone" },
    ],
  });
  room.noteBlast(event);
  const saved = () => roomSchema.parse(store.readRoom()).repairs;
  expect(saved()).toHaveLength(2);
  const attempt = async (change: boolean) => {
    const r = open();
    const a = r.provision(view, () => false);
    if (!a) throw Error();
    await r.supply(
      a,
      async (op) => {
        if (change && op.kind === "place") put(op.position, op.item);
        return view;
      },
      () => true,
    );
    return a.op;
  };
  expect(await attempt(false)).toMatchObject({
    kind: "place",
    position: floor,
    item: "bricks",
  });
  expect(saved()).toHaveLength(2);
  expect(await attempt(true)).toMatchObject({ position: floor });
  expect(saved()).toHaveLength(1);
  expect(await attempt(true)).toMatchObject({
    position: wall,
    item: "birch_planks",
  });
  expect(saved()).toHaveLength(0);
});
it("checks risk, occupation, changed blocks, disabled controls and reservations before a repair", async () => {
  const { open, event, put, store, state, w } = fixture();
  const r = open();
  r.noteBlast({
    ...event,
    cells: [
      ...event.cells,
      { position: offset(origin, 90), item: "bricks" },
      { position: offset(origin, 3), item: "chest" },
    ],
  });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(2);
  const next = (room = r) => room.provision(view, () => false);
  const pending = next();
  if (!pending) throw Error();
  put(floor, "water");
  const execute = vi.fn();
  await r.supply(pending, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  put(floor, "air");
  expect(open().provision(view, () => true)?.op?.kind).toBe("place");
  const occupied = {
    ...view,
    perception: { ...view.perception, entities: [{ position: floor }] },
  } as unknown as PlayerBodyObservation;
  expect(open().provision(occupied, () => false)?.op?.kind).not.toBe("place");
  const plan = roomSchema.parse(store.readRoom());
  w.safeApproach = () => false;
  expect(next(open())?.op?.kind).toBe("place");
  w.safeApproach = () => true;
  plan.locks = ["place"];
  store.writeRoom(plan);
  expect(next(open())?.op?.kind).not.toBe("place");
  plan.locks = [];
  plan.zones = [
    { kind: "protect", a: floor, b: wall, dimension: "overworld", id: 1 },
  ];
  store.writeRoom(plan);
  expect(next(open())?.op?.kind).not.toBe("place");
  store.writeRoom(state);
  const clean = open();
  clean.noteBlast({ ...event, dimension: "the_nether" });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(0);
  store.stop();
  clean.noteBlast(event);
  expect(next(clean)).toBeUndefined();
});
it("only restores the wall above a collapsed sill, leaving the ground and doorway alone", () => {
  const { state, c, w, put } = fixture();
  const cap = offset(floor, 0, 3);
  put(cap, "birch_planks");
  const test = () => findBreach(state, w, c, visible(cap));
  expect(test()).toBe(0);
  for (const side of [-1, 1]) {
    put(offset(floor, side, 0), "grass_block");
    for (const y of [1, 2]) put(offset(floor, side, y), "birch_planks");
    put(offset(floor, side, 0, 1), "dirt");
  }
  put(offset(floor, 0, -1, 1), "dirt");
  put(offset(floor, 0, 0, 2), "dirt");
  put(floor, "dirt_path");
  expect(test()).toBe(0);
  put(floor, "air");
  expect(test()).toBe(2);
  expect(test()).toBe(0);
  expect(state.repairs.map((r) => r.position)).toEqual([wall, offset(wall)]);
  expect(state.repairs.every((r) => r.item === "birch_planks")).toBe(true);
});
it("inspects storage for the exact missing material and withdraws only the repair quantity", async () => {
  const { open, event, put, stock } = fixture();
  const chest = offset(origin, -2, 0);
  put(chest, "chest");
  stock.bricks = 0;
  const room = open([chest]);
  room.noteBlast(event);
  const next = () => room.provision(view, () => false);
  const ops: PlayerOperation[] = [];
  let stored = 18;
  for (let i = 0; i < 2; i++) {
    const a = next();
    if (!a) throw Error();
    await room.supply(
      a,
      async (op) => {
        ops.push(op);
        if (op.kind === "window_transfer") {
          stock.bricks = op.count;
          stored -= op.count;
        }
        return {
          ...view,
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            slots: Array.from({ length: 63 }, (_, i) =>
              i === 0 ? { name: "bricks", count: stored } : null,
            ),
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
  }
  expect(ops).toContainEqual(
    expect.objectContaining({
      kind: "window_transfer",
      item: "bricks",
      count: 1,
    }),
  );
  expect(next()?.op).toMatchObject({
    kind: "place",
    position: floor,
    item: "bricks",
  });
});

function repairTimber(item = "oak_planks", designated = false) {
  const { c, stock, state, store, w, put } = fixture();
  const spruce = offset(origin, 8, 0),
    oak = offset(origin, 60, 0);
  Object.assign(stock, {
    spruce_log: 3,
    bread: 8,
    torch: 16,
    iron_pickaxe: 1,
    iron_sword: 1,
    stick: 8,
  });
  for (let x = 0; x < 64; x++) put(offset(origin, x, -1), "grass_block");
  for (const [root, species] of [
    [spruce, "spruce"],
    [oak, "oak"],
  ] as const) {
    put(root, species + "_log");
    put(offset(root), species + "_leaves");
  }
  put(floor, "iron_block");
  if (designated)
    state.zones.push({
      id: 1,
      kind: "source",
      a: oak,
      b: oak,
      dimension: c.dimension,
    });
  state.repairs.push({
    item,
    position: wall,
    at: Date.now() - 25000,
    dimension: c.dimension,
    evidence: "blast",
  });
  store.writeRoom(state);
  const registry = minecraftData("26.1");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const room = new ControlRoom(
    store,
    {
      ...w,
      ironSites: () => [offset(origin, -1, 0)],
      trees: () => [spruce, oak],
      timberRoute: ([target]) =>
        target &&
        (target.x - c.position.x > 16
          ? { target, via: offset(c.position, 13, 0) }
          : { target }),
      recipe: survey.recipe.bind(survey),
    },
    { consult: vi.fn(), status: vi.fn() },
  );
  return {
    c,
    put,
    stock,
    room,
    oak,
    next: () => room.provision(view, () => false),
  };
}

it("uses the recipe of the missing board even if a different log appears first", () => {
  const { stock, next } = repairTimber();
  stock.oak_log = 1;
  expect(next()?.op).toMatchObject({
    kind: "craft",
    item: "oak_planks",
    count: 4,
  });
});

it.each([true, false])(
  "keeps the required log species past the repair radius and rechecks the cut (source %s)",
  async (designated) => {
    vi.useFakeTimers();
    const { c, room, next, oak } = repairTimber("oak_planks", designated);
    for (const x of [13, 26, 39, 52, 58]) {
      const step = next();
      expect(step).toMatchObject({ op: { kind: "move_to" }, timber: oak });
      if (!step) throw Error();
      await room.supply(
        step,
        async () => view,
        () => true,
      );
      c.position = offset(origin, x, 0);
      vi.advanceTimersByTime(3000);
    }
    expect(next()?.op).toMatchObject({ kind: "dig", position: oak });
    await room.command(
      {
        command: { op: "zone", zone: { kind: "protect", a: oak, b: oak } },
        request: randomUUID(),
        dimension: c.dimension,
      },
      {
        interrupted: vi.fn(),
        stop: async () => true,
        resume: async () => false,
        stopped: () => false,
      },
    );
    expect(next()?.op?.kind).not.toBe("dig");
  },
);

it.each(["oak_planks", "bamboo_fence"])(
  "does not mill or harvest spruce for an unavailable %s",
  (item) => {
    const { put, next, oak } = repairTimber(item);
    put(oak, "air");
    for (let turn = 0; turn < 3; turn++) {
      const step = next();
      expect(step?.timber).toBeUndefined();
      expect(step?.op).not.toEqual(
        expect.objectContaining({ kind: "craft", item: "spruce_planks" }),
      );
    }
  },
);
it("follows the bamboo fence recipe through a bamboo block", () => {
  const { stock, next } = repairTimber("bamboo_fence");
  stock.bamboo_block = 2;
  expect(next()?.op).toMatchObject({
    kind: "craft",
    item: "bamboo_planks",
    count: 2,
  });
});

it("keeps other logs usable as kiln fuel for a repair", () => {
  const { stock, put, next } = repairTimber("smooth_stone");
  delete stock.birch_planks;
  stock.stone = 1;
  put(offset(origin, -1, 0), "furnace");
  expect(next()?.op).toMatchObject({
    kind: "craft",
    item: "spruce_planks",
    count: 4,
  });
});

function gardenFixture() {
  const f = fixture();
  const anchor = offset(origin, 1, -1);
  const at = (x: number, z: number) => offset(anchor, x, 0, z);
  for (let z = -4; z <= 4; z++) {
    f.put(at(-2, z), "water");
    for (let x = -1; x <= 3; x++) f.put(at(x, z), "grass_block");
  }
  f.put(anchor, "farmland");
  f.put(offset(anchor), "wheat");
  f.stock.wheat_seeds = 35;
  f.stock.wooden_hoe = 1;
  const room = () => f.open([], [offset(anchor)]);
  const plan = () => designGarden(f.state, f.w, f.c.dimension, anchor);
  return { ...f, anchor, at, room, plan };
}
const withHoe = {
  ...view,
  self: { ...view.self, equipment: { hand: { name: "wooden_hoe" } } },
} as unknown as PlayerBodyObservation;

it("selects a reproducible irrigated rectangle and respects building, access, crop and protection boundaries", () => {
  const { plan, at, put, state, c } = gardenFixture();
  const wide = plan();
  expect(wide?.plots).toHaveLength(24);
  expect(plan()).toEqual(wide);
  const path = at(1, 0);
  put(path, "dirt_path");
  put(offset(at(0, -1)), "carrots");
  put(offset(at(-1, 1)), "white_bed");
  put(offset(at(0, 1), 0, 2), "oak_fence");
  state.zones = [
    {
      kind: "protect",
      id: 3,
      dimension: c.dimension,
      a: at(2, 0),
      b: at(2, 3),
    },
  ];
  expect(plan()).toBeUndefined();
  // Make just one side accessible, keeping the other obstacles.
  put(offset(at(0, -1)), "air");
  put(offset(at(1, -1)), "carrots");
  const plots = plan()?.plots;
  if (!plots) throw Error();
  const xs = new Set(plots.map((p) => p.x)),
    zs = new Set(plots.map((p) => p.z));
  expect(xs.size * zs.size).toBe(plots.length);
  expect(plots.every((p) => p.x < at(3, 0).x)).toBe(true);
  for (const p of [path, at(1, -1), at(-1, 1), at(0, 1), at(2, 0)])
    expect(plots).not.toContainEqual(p);
  for (let z = -4; z <= 4; z++) put(at(-2, z), "air");
  expect(plan()).toBeUndefined();
});

it("tills and sows in separate verified steps, resumes the same plot after restart and stops at capacity", async () => {
  const { room, put, w, stock, store, c } = gardenFixture();
  const execute = async (op: PlayerOperation) => {
    if (op.kind === "move_to") c.position = op.position;
    else if (op.kind === "use" && op.target.kind === "block") {
      expect(w.block(op.target.position)).toBe("grass_block");
      put(op.target.position, "farmland");
    } else if (op.kind === "place") {
      expect(w.block(offset(op.position, 0, -1))).toBe("farmland");
      expect(w.block(op.position)).toBe("air");
      put(op.position, "wheat");
      stock.wheat_seeds = (stock.wheat_seeds ?? 0) - 1;
    } else throw Error();
    return withHoe;
  };
  const saved = () => roomSchema.parse(store.readRoom()).garden;
  let n = 0;
  for (; n < 90; n++) {
    const r = room();
    const a = r.provision(withHoe, () => false);
    if (!a || !("garden" in a)) break;
    if (n === 0) expect(a.op?.kind).toBe("use");
    if (n === 1) expect(a.op?.kind).toBe("place");
    await r.supply(a, execute, () => true);
  }
  expect(n).toBeLessThan(90);
  expect(
    saved()?.plots.filter((p) => w.block(offset(p)) === "wheat"),
  ).toHaveLength(24);
  expect(stock.wheat_seeds).toBe(12);
  expect(room().provision(withHoe, () => false)).toBeUndefined();
});
it("defers expansion when seed is scarce or a new obstruction or danger appears", async () => {
  const { room, stock, put, c } = gardenFixture();
  stock.wheat_seeds = 1;
  expect(room().provision(withHoe, () => false)).toBeUndefined();
  stock.wheat_seeds = 2;
  c.tick = 14500;
  c.rain = true;
  expect(room().provision(withHoe, () => false)).toHaveProperty("garden");
  c.tick = 100;
  expect(room().provision(withHoe, () => true)).toHaveProperty("garden");
  const r = room();
  const action = r.provision(view, () => false);
  if (!action || !("garden" in action)) throw Error();
  expect(action.op).toMatchObject({ kind: "equip", item: "wooden_hoe" });
  put(offset(position.parse(action.garden)), "torch");
  const run = vi.fn();
  await r.supply(action, run, () => true);
  expect(run).not.toHaveBeenCalled();
});

it("prepares one nearby plot while smelting without going on a trip or relying on an acknowledgement", async () => {
  const { room, state, store, stock, put } = gardenFixture();
  put(origin, "furnace");
  state.smelting = {
    dimension: "overworld",
    ore: "raw_iron",
    count: 3,
    check: Date.now() + 30000,
    position: origin,
  };
  store.writeRoom(state);
  const r = room();
  const a = r.provision(withHoe, () => false);
  if (!a || !("garden" in a)) throw Error();
  expect(a.op?.kind).toBe("use");
  expect(a.trace?.route).toContain("待ち時間を活用");
  await r.supply(
    a,
    async () => withHoe,
    () => true,
  );
  expect(room().provision(withHoe, () => false)?.op?.kind).toBe("use");
  expect(stock.wheat_seeds).toBe(35);
});
it("collects seed from a mature row even when fed, replants first and continues the same field", async () => {
  const { open, stock, anchor, put, store } = gardenFixture();
  stock.bread = 8;
  stock.wheat_seeds = 1;
  const p = offset(anchor);
  const r = open([], [p], 7);
  const next = () => r.provision(withHoe, () => false);
  const a = next();
  if (!a) throw Error();
  expect(a.op).toMatchObject({ kind: "dig", position: p });
  const plan = roomSchema.parse(store.readRoom()).garden;
  await r.supply(
    a,
    async () => {
      put(p, "air");
      stock.wheat_seeds = 4;
      return withHoe;
    },
    () => true,
  );
  const b = next();
  if (!b) throw Error();
  expect(b.op).toMatchObject({
    kind: "place",
    position: p,
    item: "wheat_seeds",
  });
  await r.supply(
    b,
    async () => {
      put(p, "wheat");
      stock.wheat_seeds = 3;
      return withHoe;
    },
    () => true,
  );
  expect(next()?.op?.kind).toBe("use");
  expect(roomSchema.parse(store.readRoom()).garden).toEqual(plan);
});

it("moves onto a solid edge to mend a distant brick floor and never aims a walk at the void itself", () => {
  const { open, c, put, event } = fixture();
  c.position = offset(origin, -6, 0);
  const rim = offset(floor, -1, 0);
  for (let x = -6; x < 1; x++) put(offset(origin, x, -1), "dirt_path");
  put(rim, "stone");
  const room = open();
  room.noteBlast(event);
  const next = () => room.provision(view, () => false)?.op;
  expect(next()).toMatchObject({
    kind: "move_to",
    position: offset(rim, 0.5, 1, 0.5),
  });
  c.position = offset(rim, 0.5, 1, 0.5);
  expect(next()).toMatchObject({
    kind: "place",
    position: floor,
    item: "bricks",
  });
});
it("remembers only broken wall spans, leaving craters, flat gates, cliffs and crops alone", () => {
  const { state, w, c, put } = fixture();
  for (let x = -13; x <= 13; x++)
    for (let z = -8; z <= 8; z++) {
      for (let y = -5; y < 0; y++)
        put(offset(origin, x, y, z), y === -1 ? "grass_block" : "dirt");
    }
  for (const x of [-10, -9, -8, -6, -5, 0, 1, 2, 8, 9, 10])
    put(offset(origin, x, 0, 5), "cobblestone_wall");
  for (let x = 3; x <= 7; x++)
    for (let z = 4; z <= 6; z++)
      for (let d = 1; d <= (x === 5 ? 4 : 2); d++)
        put(offset(origin, x, -d, z), "air");
  for (const x of [-11, -7, -3, 1]) {
    for (let z = -5; z <= -2; z++)
      for (let d = 1; d <= 3; d++) put(offset(origin, x, -d, z), "air");
  }
  put(offset(origin, -11, -2, -4), "water");
  put(offset(origin, -7, -1, -6), "farmland");
  state.zones.push({
    id: 1,
    dimension: c.dimension,
    kind: "protect",
    a: offset(origin, -3, -3, -3),
    b: offset(origin, -3, 1, -3),
  });
  for (let x = 11; x <= 13; x++)
    for (let z = -3; z <= 3; z++) put(offset(origin, x, -1, z), "air");
  expect(surveyYard(state, w, c)).toBe(5);
  expect(
    state.repairs.filter((r) => r.item === "cobblestone_wall"),
  ).toHaveLength(5);
  expect(state.repairs.some((r) => r.position.x < 0 || r.position.x > 10)).toBe(
    false,
  );
  expect(surveyYard(state, w, c)).toBe(0);
  const post = state.repairs.find((r) => r.item === "cobblestone_wall");
  if (!post) throw Error("Missing post");
  expect(canPatch(state, w, c, post)).toBe(false);
  put(offset(post.position, 0, -1), "dirt");
  expect(canPatch(state, w, c, post)).toBe(true);
  put(offset(origin, 6, 0, 5), "oak_fence_gate");
  expect(canPatch(state, w, c, post)).toBe(false);
});

it("uses existing iron supports without mining iron or making natural ground a repair target", () => {
  const { w, c, state, put } = fixture();
  const position = offset(origin, 3, 1);
  const test = (item: string) =>
    canPatch(state, w, c, {
      item,
      position,
      evidence: "blast",
      dimension: c.dimension,
      at: Date.now(),
    });
  put(position, "air");
  for (const [x, y, z] of [
    [0, -1, 0],
    [0, 1, 0],
    [1, 0, 0],
  ] as const)
    put(offset(position, x, y, z), "air");
  expect(test("oak_planks")).toBe(false);
  put(offset(position), "iron_block");
  expect(test("oak_planks")).toBe(true);
  expect(test("bamboo_fence")).toBe(false);
  put(offset(position), "air");
  put(offset(position, 0, -1), "iron_block");
  expect(test("bamboo_fence")).toBe(true);
  expect(test("iron_block")).toBe(false);
  expect(test("dirt")).toBe(false);
  state.zones.push({
    id: 1,
    kind: "protect",
    dimension: c.dimension,
    a: position,
    b: position,
  });
  expect(test("bamboo_fence")).toBe(false);
});

it("checks the remaining exit on an iron floor under a low ceiling", () => {
  const { w, put } = fixture();
  const exit = offset(origin, -1, 0),
    fill = offset(origin, 1, 0);
  for (const z of [-1, 1]) put(offset(origin, 0, 0, z), "stone");
  put(offset(origin, 0, 2), "stone");
  put(exit, "air");
  put(offset(exit), "air");
  put(offset(exit, 0, -1), "iron_block");
  expect(keepsExit(w, origin, fill)).toBe(true);
  put(offset(exit, 0, -1), "air");
  expect(keepsExit(w, origin, fill)).toBe(false);
});

it.each(["soil", "repair"])(
  "does not restart a %s trip after turning back wounded without a field",
  (task) => {
    vi.useFakeTimers();
    const { c, open, stock, state, store, put } = fixture();
    for (let x = -1; x <= 17; x++)
      for (let z = -1; z <= 1; z++)
        put(offset(origin, x, -1, z), "grass_block");
    const hole = task === "soil" ? floor : offset(origin, 14, -1);
    put(hole, "air");
    put(offset(hole, 0, -1), "dirt");
    if (task === "soil") {
      delete stock.dirt;
      put(offset(origin, 12, 0), "dirt");
    }
    state.repairs = [
      {
        evidence: "design",
        position: hole,
        dimension: c.dimension,
        item: "dirt",
        at: Date.now(),
      },
    ];
    store.writeRoom(state);
    c.health = 7;
    c.food = 14;
    c.position = offset(origin, 12, 0);
    const room = open();
    const next = () => room.provision(view, () => false);
    expect(next()?.retreat).toBe(true);
    c.position = origin;
    for (const food of [14, 19]) {
      c.food = food;
      expect(next()?.op?.kind).not.toBe("move_to");
      vi.advanceTimersByTime(6000);
    }
    c.health = 18;
    const again = next();
    expect(again?.op?.kind).toBe("move_to");
    expect(again).toHaveProperty(task === "soil" ? "bank" : "repair");
  },
);

it("keeps a repair within reach available during recovery", () => {
  const { c, open, state, store } = fixture();
  c.health = 7;
  c.food = 14;
  state.repairs = [
    {
      evidence: "design",
      position: floor,
      dimension: c.dimension,
      item: "dirt",
      at: Date.now(),
    },
  ];
  store.writeRoom(state);
  expect(open().provision(view, () => false)?.op).toMatchObject({
    kind: "place",
    position: floor,
  });
});

it("does not alternate successful walks when two soil banks are hidden on arrival", async () => {
  vi.useFakeTimers();
  const { state, put, c, stock, store, w, open } = fixture();
  delete stock.dirt;
  const banks = [12, 21].map((x) => offset(origin, x, 0));
  for (const q of banks) {
    for (let x = -1; x <= 1; x++)
      for (let z = -1; z <= 1; z++) put(offset(q, x, -1, z), "grass_block");
    put(q, "dirt");
  }
  state.repairs = [
    {
      evidence: "design",
      position: floor,
      dimension: c.dimension,
      item: "dirt",
      at: Date.now(),
    },
  ];
  store.writeRoom(state);
  let seen = false;
  Object.assign(w, { visibleFloor: () => seen });
  const room = new ControlRoom(store, w, {
    consult: vi.fn<CompanionAgent["consult"]>(),
    status: vi.fn<CompanionAgent["status"]>(),
  });
  const next = () => room.provision(view, () => false);
  const visited = new Set<string>();
  for (let i = 0; i < 2; i++) {
    const step = next();
    if (!step?.bank || step.op?.kind !== "move_to")
      throw Error("missing bank approach");
    expect(visited.has(key(step.bank))).toBe(false);
    visited.add(key(step.bank));
    const at = step.op.position;
    await room.supply(
      step,
      async () => {
        c.position = at;
        return view;
      },
      () => true,
    );
    vi.advanceTimersByTime(1000);
  }
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  Object.assign(w, { recipe: survey.recipe.bind(survey) });
  stock.charcoal = 1;
  stock.stick = 1;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "torch" });
  expect(roomSchema.parse(store.readRoom()).repairs).toContainEqual(
    state.repairs[0],
  );
  delete stock.charcoal;
  delete stock.stick;
  expect(next()?.bank).toBeUndefined();
  // Let the ordinary idle recheck run, still inside the approach cooldown.
  vi.advanceTimersByTime(5100);
  seen = true;
  expect(next()?.op).toMatchObject({ kind: "dig", position: banks[1] });
  seen = false;
  vi.advanceTimersByTime(91000);
  expect(next()?.op?.kind).toBe("move_to");
  seen = true;
  state.locks = ["dig"];
  store.writeRoom(state);
  expect(open().provision(view, () => false)?.op?.kind).not.toBe("dig");
});

it("collects missing dirt from a lower terrace without digging a flat lawn or protected land", () => {
  const { state, put, c, stock, store, open } = fixture();
  delete stock.dirt;
  for (let x = 9; x <= 16; x++)
    for (let z = -3; z <= 3; z++) {
      put(offset(origin, x, -5, z), "grass_block");
      if (x > 11) put(offset(origin, x, -4, z), "dirt");
    }
  state.repairs = [
    {
      evidence: "design",
      position: floor,
      dimension: c.dimension,
      item: "dirt",
      at: Date.now(),
    },
  ];
  store.writeRoom(state);
  const step = open().provision(view, () => false);
  expect(step).toMatchObject({
    bank: { x: 12 },
    op: { kind: "move_to", position: { x: 11.5 }, range: 0.65 },
  });
  c.position = offset(origin, 10, -4, 0);
  expect(open().provision(view, () => false)?.op).toMatchObject({
    kind: "dig",
    position: { x: 12, y: 60 },
  });
  state.zones.push({
    kind: "protect",
    dimension: c.dimension,
    id: 1,
    a: offset(origin, 11, -6, -6),
    b: offset(origin, 17, 0, 6),
  });
  store.writeRoom(state);
  expect(open().provision(view, () => false)?.op?.kind).not.toBe("dig");
});

it.each(["water", "seagrass", "kelp"])(
  "resumes from shallow water only via safe dry land with headroom (%s)",
  (wet) => {
    const { put, open, c, store, state } = fixture();
    for (let x = 0; x < 3; x++) {
      put(offset(origin, x, 0), "water");
      put(offset(origin, x, -1), "dirt");
    }
    put(origin, wet);
    put(offset(origin, 2, 0), wet);
    const land = offset(origin, 3, 0);
    put(land, "grass_block");
    const step = (oxygen = 20) =>
      open().provision(
        { ...view, self: { ...view.self, inWater: true, oxygen } },
        () => false,
      );
    expect(step()?.op).toMatchObject({
      kind: "move_to",
      position: { x: 3.5, y: 65 },
    });
    expect(step(3)?.op).toMatchObject({
      kind: "move_to",
      position: { x: 3.5, y: 65 },
    });
    put(offset(origin, 1, -1), "water");
    expect(step()).toBeUndefined();
    put(offset(origin, 1, -1), "dirt");
    state.zones.push({
      kind: "protect",
      dimension: c.dimension,
      id: 1,
      a: land,
      b: land,
    });
    store.writeRoom(state);
    expect(step()).toBeUndefined();
  },
);

it("works on the nearest foundation first and changes site after a failed approach", async () => {
  vi.useFakeTimers();
  const { put, open, store, state, c } = fixture();
  // Both sites have a continuous route away from the failed stance.
  for (let x = 1; x < 5; x++) put(offset(origin, x, -1), "dirt");
  for (let z = 0; z <= 6; z++) put(offset(origin, 0, -1, z), "dirt");
  for (let x = 1; x <= 17; x++)
    put(offset(origin, x, -1 - Math.max(0, x - 14), 6), "dirt");
  for (let z = 0; z <= 5; z++) put(offset(origin, 17, -4, z), "dirt");
  const close = offset(origin, 6, -1),
    far = offset(origin, 18, -4);
  for (const p of [close, far]) {
    put(offset(p, 0, -1), "stone");
    put(offset(p, -1, 0), "grass_block");
    state.repairs.push({
      evidence: "design",
      dimension: c.dimension,
      position: p,
      item: "dirt",
      at: Date.now(),
    });
  }
  store.writeRoom(state);
  const room = open(),
    next = () => room.provision(view, () => false);
  const first = next();
  expect(first).toMatchObject({
    repair: { position: close },
    op: { kind: "move_to" },
  });
  if (!first) throw Error();
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  vi.advanceTimersByTime(1000);
  expect(next()).toMatchObject({ repair: { position: far } });
  vi.advanceTimersByTime(91000);
  expect(next()).toMatchObject({ repair: { position: close } });
});

it.each([-1, 0, 1])(
  "avoids a roofed stance despite a %i block difference at departure",
  (dy) => {
    const { put, open, store, state, c } = fixture();
    const buried = offset(origin, 16, -1);
    const other = offset(origin, 0, dy - 1, 20);
    c.position = offset(origin, 0, dy);
    for (const position of [buried, other]) {
      put(offset(position, 0, -1), "stone");
      state.repairs.push({
        evidence: "design",
        dimension: c.dimension,
        position,
        item: "dirt",
        at: Date.now(),
      });
    }
    for (let z = 0; z < 20; z++) put(offset(origin, 0, dy - 1, z), "dirt");
    for (let x = 1; x <= 15; x++) put(offset(origin, x, -1), "stone");
    put(offset(origin, 10, -1), "water");
    put(offset(origin, 15, 3), "grass_block");
    store.writeRoom(state);
    const room = open();
    const next = () => room.provision(view, () => false);
    expect(next()).toMatchObject({ repair: { position: other } });
    expect(room.decisions[0]?.checks).toContainEqual(
      expect.objectContaining({
        blocked: true,
        detail: "足場まで歩ける経路を確認できない",
      }),
    );
    put(offset(origin, 10, -1), "stone");
    expect(next()).toMatchObject({ repair: { position: buried } });
  },
);

it.each([
  "stone",
  "cobbled_deepslate",
  "polished_andesite",
  "mossy_cobblestone",
  "birch_planks",
  "blue_concrete",
])(
  "passes over an isolated lower stance, then rechecks it after %s stairs open",
  (support) => {
    const { put, open, store, state, c } = fixture();
    const pit = offset(origin, 8, -5);
    const other = offset(origin, 0, -1, 15);
    for (const p of [pit, other]) {
      put(offset(p, 0, -1), "stone");
      state.repairs.push({
        evidence: "design",
        dimension: c.dimension,
        position: p,
        item: "dirt",
        at: Date.now(),
      });
    }
    for (let z = 0; z < 15; z++) put(offset(origin, 0, -1, z), "dirt");
    for (let x = 1; x <= 7; x++) put(offset(origin, x, -1), "dirt");
    // Same horizontal position as the surface, four blocks below it.
    put(offset(pit, -1, 0), "stone");
    store.writeRoom(state);
    const room = open();
    const next = () => room.provision(view, () => false);
    expect(next()).toMatchObject({ repair: { position: other } });
    expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(2);
    for (let x = 4; x <= 7; x++) {
      put(offset(origin, x, -1), "air");
      put(offset(origin, x, 2 - x), support);
    }
    put(offset(origin, 5, -3), "water");
    expect(next()).toMatchObject({ repair: { position: other } });
    put(offset(origin, 5, -3), support);
    expect(next()).toMatchObject({
      repair: { position: pit },
      op: { kind: "move_to", position: { y: origin.y - 4 } },
    });
  },
);

it.each([
  ["four", 4, true],
  ["six", 6, true],
  ["nine", 9, true],
  ["enough", 10, false],
  ["wall first", 9, true],
  ["one stone", 9, false],
  ["finished wall", 4, false],
  ["unsupported wall", 4, false],
  ["locked", 4, false],
  ["distant", 4, false],
  ["protected", 4, false],
  ["no pick", 4, false],
] as const)(
  "counts shared masonry supplies at the quarry (%s)",
  (scenario, amount, gather) => {
    const { c, stock, state, store, put, w } = fixture();
    const furnace = offset(origin, -2, 0);
    const bench = offset(origin, 0, 0, 3);
    const rock =
      scenario === "protected"
        ? offset(origin, 7, 0, 2)
        : offset(origin, 10, 0, scenario === "distant" ? 7 : 2);
    c.position = offset(origin, 10, 0);
    put(rock, "stone");
    put(furnace, "furnace");
    put(bench, "crafting_table");
    for (const [item, position] of [
      ["stone_bricks", floor],
      ["cobblestone_wall", offset(origin, 5, 0, 4)],
    ] as const) {
      put(offset(position, 0, -1), "stone");
      state.repairs.push({
        position,
        item,
        evidence: "blast",
        at: Date.now() - 20000,
        dimension: c.dimension,
      });
    }
    if (scenario === "wall first") state.repairs.reverse();
    if (scenario === "one stone") stock.stone = 1;
    if (scenario === "finished wall") stock.cobblestone_wall = 1;
    if (scenario === "unsupported wall") put(offset(origin, 5, -1, 4), "air");
    if (scenario === "locked") state.locks.push("dig");
    store.writeRoom(state);
    Object.assign(stock, {
      cobblestone: amount,
      iron_sword: 1,
      iron_pickaxe: 1,
      bread: 12,
      torch: 32,
      stick: 8,
      coal: 2,
    });
    if (scenario === "no pick") delete stock.iron_pickaxe;
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const next = () =>
      new ControlRoom(
        store,
        {
          ...w,
          ironSites: () => [furnace],
          exposedStone: () => [rock],
          recipe: survey.recipe.bind(survey),
        },
        { consult: vi.fn(), status: vi.fn() },
      ).provision(
        {
          ...view,
          self: {
            ...view.self,
            equipment:
              scenario === "no pick" ? {} : { hand: { name: "iron_pickaxe" } },
          },
        } as unknown as PlayerBodyObservation,
        () => false,
      )?.op;
    expect(next()).toMatchObject(
      gather
        ? { kind: "dig", position: rock }
        : { kind: "move_to", position: { x: -1.5, z: 0.5 } },
    );
  },
);

it.each([
  "empty",
  "firing",
  "short firing",
  "unsafe firing",
  "far firing",
  "full firing",
  "enough",
  "denied",
  "locked",
  "disconnected",
  "unseen",
] as const)(
  "only scouts a reachable quarry corner once when still short (%s)",
  (mode) => {
    vi.useFakeTimers();
    const { c, stock, state, put, w } = fixture();
    const firing = mode.endsWith("firing");
    const face = offset(origin, 0, 0, 10);
    const corner = offset(origin, 3, 0, 11);
    for (let z = 0; z <= 11; z++)
      for (let x = 0; x <= 3; x++) {
        if (mode !== "disconnected" || z !== 6)
          put(offset(origin, x, -1, z), "grass_block");
      }
    put(face, "stone");
    put(offset(face), "grass_block");
    for (const [x, z] of [
      [-1, 0],
      [1, 0],
      [0, 1],
    ] as const)
      put(offset(face, x, 0, z), "stone");
    for (let x = -1; x <= 1; x++) put(offset(face, x, 1, -1), "grass_block");
    if (mode === "denied")
      state.zones.push({
        id: 1,
        kind: "deny",
        dimension: c.dimension,
        a: corner,
        b: corner,
      });
    if (mode === "locked") state.locks.push("dig");
    const gap = offset(origin, 0, 0, -3);
    put(offset(gap, 0, -1), "grass_block");
    state.repairs.push({
      item: firing ? "stone_bricks" : "cobblestone_wall",
      position: gap,
      evidence: "blast",
      dimension: c.dimension,
      at: Date.now() - 20000,
    });
    if (firing) {
      const furnace = offset(origin, mode === "far firing" ? -16 : -2, 0);
      put(furnace, "furnace");
      state.smelting = {
        position: furnace,
        ore: "raw_iron",
        dimension: c.dimension,
        count: 6,
        check: Date.now() + (mode === "short firing" ? 37000 : 60000),
      };
    }
    Object.assign(stock, {
      iron_pickaxe: 1,
      iron_sword: 1,
      bread: 8,
      torch: 32,
      stick: 4,
      cobblestone: firing
        ? mode === "full firing"
          ? 4
          : 3
        : mode === "enough"
          ? 6
          : 5,
    });
    const planner = new Provisioner();
    const storage = new Stores();
    const world = {
      ...w,
      exposedStone: () => (mode === "unseen" ? [] : [face]),
    };
    const next = (stage: "preview" | "selection" = "selection") =>
      planner.next(
        state,
        world,
        c,
        view,
        storage,
        (p) => mode === "unsafe firing" && key(p) === key(corner),
        stage,
      );
    const scout = {
      op: { kind: "move_to", position: { x: 3.5, y: 64, z: 11.5 } },
    };
    if (mode === "empty" || mode === "firing") {
      expect(next("preview")).toMatchObject(scout);
      expect(next()).toMatchObject(scout);
      vi.advanceTimersByTime(3000);
    }
    expect(next()?.op ?? {}).not.toMatchObject(scout.op);
  },
);

it.each([
  "side",
  "no arrival",
  "expired",
  "blocked",
  "hazard",
  "full",
  "no edge",
] as const)(
  "continues around an empty quarry side only after a confirmed approach (%s)",
  (mode) => {
    vi.useFakeTimers();
    const { c, state, stock, put, w } = fixture();
    const face = offset(origin, 0, 0, 10);
    const rear = offset(origin, -1, 0, 14);
    const gap = offset(origin, 0, 0, -3);
    put(offset(gap, 0, -1), "grass_block");
    state.repairs.push({
      item: "cobblestone_wall",
      position: gap,
      dimension: c.dimension,
      evidence: "blast",
      at: Date.now() - 20000,
    });
    for (let x = -2; x <= 4; x++)
      for (let z = 0; z <= 14; z++) {
        put(offset(origin, x, -1, z), "grass_block");
        if (x >= -2 && x <= 1 && z >= 9 && z <= 12)
          put(offset(origin, x, 1, z), "grass_block");
      }
    for (let z = 10; z <= 12; z++)
      for (const x of [-1, 0]) put(offset(origin, x, 0, z), "stone");
    Object.assign(stock, {
      iron_sword: 1,
      iron_pickaxe: 1,
      bread: 12,
      torch: 32,
      stick: 8,
      cobblestone: 5,
    });
    const planner = new Provisioner();
    const storage = new Stores();
    let visible = [face];
    const next = (stage: "preview" | "selection" = "selection") =>
      planner.next(
        state,
        { ...w, exposedStone: () => visible },
        c,
        view,
        storage,
        (p) => mode === "hazard" && key(p) === key(rear),
        stage,
      )?.op;
    expect(next()).toMatchObject({
      kind: "move_to",
      position: { x: 3.5, z: 11.5 },
    });
    if (mode !== "no arrival") c.position = { x: 3.5, y: 64, z: 11.5 };
    visible = [];
    if (mode === "expired") vi.advanceTimersByTime(125000);
    if (mode === "blocked") put(offset(rear), "stone");
    if (mode === "no edge") put(offset(origin, 1, 1, 11), "air");
    if (mode === "full") stock.cobblestone = 6;
    const turn = { kind: "move_to", position: { x: -0.5, z: 14.5 } };
    if (mode === "side") {
      expect(next("preview")).toMatchObject(turn);
      expect(next()).toMatchObject(turn);
    }
    expect(next() ?? {}).not.toMatchObject(turn);
  },
);

it.each([
  "picked",
  "no pickup",
  "no cut",
  "enough",
  "blocked",
  "expired",
  "preview",
] as const)(
  "looks back once after collecting at an overhang outside furnace work (%s)",
  (mode) => {
    vi.useFakeTimers();
    const { c, state, stock, put, w } = fixture();
    const site = offset(origin, 0, -1, 6);
    const face = offset(origin, 10, 0);
    put(offset(origin, -2, 0), "furnace");
    put(face, "stone");
    put(offset(face), "grass_block");
    put(offset(site, 0, -1), "dirt");
    for (let x = 0; x <= 10; x++) put(offset(origin, x, -1), "stone");
    state.repairs.push({
      position: site,
      dimension: c.dimension,
      item: "stone_bricks",
      evidence: "blast",
      at: Date.now() - 20000,
    });
    Object.assign(stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      bread: 8,
      torch: 32,
      stick: 4,
      coal: 1,
      cobblestone: 2,
    });
    c.position = offset(origin, 9, 0);
    let seen = true;
    const planner = new Provisioner(),
      storage = new Stores();
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const world = {
      ...w,
      exposedStone: () => (seen ? [face] : []),
      ironSites: () => [offset(origin, -2, 0)],
      recipe: survey.recipe.bind(survey),
    };
    const held = {
      ...view,
      self: { ...view.self, equipment: { hand: { name: "stone_pickaxe" } } },
    } as unknown as PlayerBodyObservation;
    const next = (stage: "selection" | "preview" = "selection") =>
      planner.next(
        state,
        world,
        c,
        held,
        storage,
        (p) => !seen && mode === "blocked" && p.x === 8,
        stage,
      )?.op;
    expect(next(mode === "preview" ? "preview" : "selection")).toMatchObject({
      kind: "dig",
      position: face,
    });
    seen = false;
    if (mode !== "no cut") put(face, "air");
    if (mode !== "no pickup") stock.cobblestone = mode === "enough" ? 4 : 3;
    vi.advanceTimersByTime(mode === "expired" ? 60000 : 3000);
    const inspection = { kind: "move_to", position: { x: 8.5, y: 64, z: 0.5 } };
    if (mode === "picked") {
      expect(next("preview")).toMatchObject(inspection);
      expect(next()).toMatchObject(inspection);
    }
    expect(next() ?? {}).not.toMatchObject(inspection);
  },
);

it("returns to a base workbench after quarrying instead of leaving for another tree", () => {
  const { state, stock, c, put, store, w } = fixture();
  const bench = offset(origin, 0, 0, 3);
  const tree = offset(origin, 0, 0, 22);
  const wallSite = offset(origin, 5, 0, 4);
  state.repairs = [
    {
      dimension: c.dimension,
      position: wallSite,
      item: "cobblestone_wall",
      at: Date.now() - 20000,
      evidence: "blast",
    },
  ];
  store.writeRoom(state);
  c.position = offset(origin, 6, 0, 15);
  put(bench, "crafting_table");
  put(offset(wallSite, 0, -1), "grass_block");
  put(tree, "oak_log");
  put(offset(tree, 0, -1), "dirt");
  put(offset(tree), "oak_leaves");
  delete stock.birch_planks;
  Object.assign(stock, {
    cobblestone: 6,
    iron_pickaxe: 1,
    iron_sword: 1,
    bread: 4,
    stick: 2,
    torch: 8,
  });
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  let blocked = false;
  const next = () =>
    new ControlRoom(
      store,
      {
        ...w,
        trees: () => [tree],
        safeApproach: (p) => !blocked || key(bench) !== key(p),
        recipe: survey.recipe.bind(survey),
      },
      { consult: vi.fn(), status: vi.fn() },
    ).provision(view, () => false)?.op;
  const toBench = { kind: "move_to", position: { x: 0.5, z: 3.5 } };
  expect(next()).toMatchObject(toBench);
  blocked = true;
  expect(next()).toMatchObject(toBench);
  blocked = false;
  store.writeRoom({ ...state, locks: ["move_to"] });
  expect(next()).not.toMatchObject(toBench);
  store.writeRoom(state);
  put(bench, "air");
  expect(next()).not.toMatchObject(toBench);
  c.position = offset(bench, 2, 0);
  expect(next()).not.toMatchObject({ kind: "craft", item: "cobblestone_wall" });
  put(bench, "crafting_table");
  expect(next()).toMatchObject({ kind: "craft", item: "cobblestone_wall" });
});

it("can regain higher ground without walking straight to a rejected repair site", () => {
  const { state, store, stock, c, w, put, open } = fixture();
  c.position = { x: 2, y: 58, z: 27 };
  const dst = { ...floor };
  state.repairs = [
    {
      dimension: "overworld",
      position: dst,
      at: Date.now() - 40000,
      evidence: "design",
      item: "dirt",
    },
  ];
  store.writeRoom(state);
  stock.bread = 4;
  for (let z = 4; z <= 20; z++) put({ x: 2, y: 63, z }, "grass_block");
  let safe = true;
  const route = (p: Point) => safe && p.z >= 4;
  const observe = () => {
    Object.assign(w, { safeApproach: route });
    return open().provision(view, () => false);
  };
  // The path currently ends four blocks short of a floating target.
  // Keep the repair pending until there is a lip to work from.
  expect(observe()?.phase).not.toBe("修繕箇所の手前まで移動");
  expect(roomSchema.parse(store.readRoom()).repairs).toEqual(state.repairs);
  for (let z = 1; z < 4; z++) put({ x: 2, y: 63, z }, "grass_block");
  const choice = observe();
  expect(choice?.op).toMatchObject({
    kind: "move_to",
    position: { x: 2.5, y: 64, z: 5.5 },
  });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(1);
  safe = false;
  expect(observe()?.op?.kind).toBe("move_to");
  expect(roomSchema.parse(store.readRoom()).repairs).toEqual(state.repairs);
  safe = true;
  state.locks = ["move_to"];
  store.writeRoom(state);
  expect(observe()?.op?.kind).not.toBe("move_to");
  expect(roomSchema.parse(store.readRoom()).repairs).toEqual(state.repairs);
});

it.each(["torch", "iron_boots", "none", "ongoing", "blast"])(
  "continues supplying %s while a large foundation still needs repair, and resumes work",
  async (supply) => {
    const { state, put, store, stock, c, w } = fixture();
    Object.assign(stock, {
      dirt: 64,
      wooden_axe: 1,
      wooden_hoe: 1,
      wooden_shovel: 1,
      iron_sword: 1,
      iron_pickaxe: 1,
      bread: 4,
      torch: 4,
      stick: 1,
      ...(["torch", "blast"].includes(supply) ? { charcoal: 1 } : {}),
      ...(supply === "ongoing" ? { charcoal: 20, stick: 20 } : {}),
      ...(supply === "iron_boots" ? { iron_ingot: 4 } : {}),
    });
    c.rain = true;
    put(offset(origin, 0, 0, 2), "crafting_table");
    for (let x = -8; x < 8; x++)
      for (let z = -4; z < 4; z++) {
        const p = offset(origin, x, -1, z);
        state.repairs.push({
          evidence: "design",
          item: "dirt",
          dimension: c.dimension,
          position: p,
          at: Date.now(),
        });
        put(offset(p, 0, -1), "dirt");
      }
    if (supply === "blast") {
      const fresh = state.repairs[0];
      if (!fresh) throw Error();
      fresh.evidence = "blast";
      fresh.item = "bricks";
    }
    store.writeRoom(state);
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const room = new ControlRoom(
      store,
      { ...w, recipe: survey.recipe.bind(survey) },
      { consult: vi.fn(), status: vi.fn() },
    );
    const performed: string[] = [];
    for (let i = 0; i < (supply === "ongoing" ? 43 : 16); i++) {
      const action = room.provision(view, () => false);
      if (!action) throw Error("unexpected wait");
      await room.supply(
        action,
        async (op) => {
          if (op.kind === "place") {
            put(op.position, op.item);
            stock[op.item] = (stock[op.item] ?? 0) - 1;
            performed.push(op.item);
          } else if (op.kind === "craft") {
            stock[op.item] = (stock[op.item] ?? 0) + op.count;
            if (op.item === "torch") {
              stock.charcoal = (stock.charcoal ?? 0) - 1;
              stock.stick = (stock.stick ?? 0) - 1;
              // Continuous demand, e.g. another player taking each batch.
              if (supply === "ongoing") stock.torch = 4;
            }
            if (op.item === "iron_boots") delete stock.iron_ingot;
            performed.push(op.item);
          } else performed.push(op.kind);
          return view;
        },
        () => true,
      );
    }
    expect(performed[0]).toBe("dirt");
    if (supply === "ongoing") {
      expect(performed.slice(12, 32)).toEqual(
        Array.from({ length: 20 }, () => "torch"),
      );
      expect(performed[32]).toBe("dirt");
      expect(performed[40]).toBe("dirt");
    } else if (supply === "torch" || supply === "iron_boots") {
      expect(performed).toContain(supply);
      expect(performed.slice(performed.indexOf(supply) + 1)).toContain("dirt");
    } else expect(performed.every((n) => n === "dirt")).toBe(true);
    expect(roomSchema.parse(store.readRoom()).repairs.length).toBeGreaterThan(
      100,
    );
  },
);

it.each([true, false])(
  "heads home after a distant timber attempt (success %s) rather than chaining destinations",
  async (success) => {
    vi.useFakeTimers();
    const { c, open, put, stock } = fixture();
    const tree = offset(origin, 60, 0);
    c.position = offset(tree, -2, 0);
    for (let x = 0; x <= 60; x++) put(offset(origin, x, -1), "grass_block");
    const room = open();
    await room.supply(
      {
        phase: "timber",
        op: { kind: "dig", position: tree },
        timber: tree,
        expectedBlock: "oak_log",
      },
      async () => (success ? view : null),
      () => true,
    );
    if (success) stock.oak_log = 1;
    vi.advanceTimersByTime(1000);
    const next = room.provision(view, () => false);
    expect(next?.op?.kind).toBe("move_to");
    if (next?.op?.kind === "move_to")
      expect(next.op.position.x).toBeLessThan(50);
    expect(next?.phase).toContain("拠点");
  },
);

it("mines on reaching a visible iron face even when a distant repair quarry becomes visible again", async () => {
  const { state, stock, c, put, store, w } = fixture();
  const ore = offset(origin, 39, 0, 4),
    stone = offset(origin, 18, 0, 14),
    hole = offset(origin, 5, 0, 4);
  state.repairs = [
    {
      dimension: c.dimension,
      position: hole,
      item: "cobblestone_wall",
      at: Date.now() - 20000,
      evidence: "blast",
    },
  ];
  store.writeRoom(state);
  c.position = offset(origin, 19, 0, 13);
  put(offset(hole, 0, -1), "grass_block");
  put(ore, "iron_ore");
  put(stone, "stone");
  Object.assign(stock, {
    cobblestone: 5,
    iron_pickaxe: 1,
    iron_sword: 1,
    bread: 4,
    torch: 8,
  });
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const room = new ControlRoom(
    store,
    {
      ...w,
      ironSites: () => [ore],
      exposedStone: () => (c.position.x > 30 ? [stone] : []),
      recipe: survey.recipe.bind(survey),
    },
    { consult: vi.fn(), status: vi.fn() },
  );
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand: { name: "iron_pickaxe" } } },
  } as unknown as PlayerBodyObservation;
  const walk = room.provision(equipped, () => false);
  expect(walk).toMatchObject({
    expectedBlock: "iron_ore",
    op: { kind: "move_to" },
  });
  if (!walk) throw Error();
  await room.supply(
    walk,
    async () => equipped,
    () => true,
  );
  c.position = offset(ore, -2, 0);
  expect(room.provision(equipped, () => false)?.op).toEqual({
    kind: "dig",
    position: ore,
  });
});

it("returns via safe land beyond the bed search after a restart at dusk", () => {
  const { open, c, put, w } = fixture();
  c.health = 13.8;
  c.food = 17;
  c.tick = 11000;
  c.position = offset(origin, 90, 0);
  for (let x = 0; x <= 90; x++) put(offset(origin, x, -1), "grass_block");
  const next = () => open().provision(view, () => false)?.op;
  expect(next()).toMatchObject({ kind: "move_to", position: { x: 68.5 } });
  w.safeApproach = () => false;
  expect(next()).toMatchObject({ kind: "move_to", position: { x: 68.5 } });
});

it("leaves the last horizontal exit below a wall and finishes from outside, including a late obstruction", async () => {
  const { open, c, state, put, store } = fixture();
  const hole = offset(origin, 1, 0);
  state.repairs = [
    {
      position: hole,
      dimension: c.dimension,
      item: "dirt",
      evidence: "design",
      at: Date.now(),
    },
  ];
  store.writeRoom(state);
  c.position = offset(origin, 0.5, 0, 0.5);
  for (let i = -1; i <= 2; i++) put(offset(origin, i, -1), "grass_block");
  for (const p of [
    offset(origin, -1, 0),
    offset(origin, 0, 0, 1),
    offset(origin, 0, 0, -1),
  ])
    put(p, "dirt");
  const room = open();
  const place = room.provision(view, () => false);
  expect(place?.op?.kind).toBe("place");
  if (!place) throw Error();
  put(offset(origin, 0, 2), "cobblestone_wall");
  const execute = vi.fn(async () => view);
  await room.supply(place, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  const step = room.provision(view, () => false);
  expect(step?.op).toMatchObject({ kind: "move_to", position: { x: 2.5 } });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(1);
  c.position = offset(origin, 2.5, 0, 0.5);
  const patch = room.provision(view, () => false);
  expect(patch?.op).toMatchObject({ kind: "place", position: hole });
  if (!patch) throw Error();
  await room.supply(
    patch,
    async () => {
      put(hole, "dirt");
      return view;
    },
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(0);
});

it("reopens only the last confirmed soil repair after restart without requeuing the escape route", async () => {
  const { open, c, put, store, state } = fixture();
  const p = offset(origin, 1, 0);
  for (const q of [
    offset(origin, -1, 0),
    offset(origin, 0, 0, 1),
    offset(origin, 0, 0, -1),
  ])
    put(q, "grass_block");
  put(offset(p, 0, -1), "dirt");
  state.repairs = [
    {
      position: p,
      item: "dirt",
      dimension: c.dimension,
      evidence: "design",
      at: Date.now(),
    },
  ];
  store.writeRoom(state);
  const room = open();
  const a = room.provision(view, () => false);
  if (!a || a.op?.kind !== "place") throw Error();
  await room.supply(
    a,
    async () => {
      put(p, "dirt");
      return view;
    },
    () => true,
  );
  const saved = roomSchema.parse(store.readRoom());
  expect(saved.lastSoilRepair?.position).toEqual(p);
  put(offset(origin, 0, 2), "cobblestone_wall");
  put(p, "grass_block");
  const choose = () => open().provision(view, () => false);
  for (const override of [
    { lastSoilRepair: undefined },
    { lastSoilRepair: { ...saved.lastSoilRepair, at: Date.now() - 610000 } },
    { locks: ["dig"] },
    { locks: ["move_to"] },
    { zones: [{ id: 1, a: p, b: p, kind: "protect", dimension: c.dimension }] },
  ]) {
    store.writeRoom({ ...saved, ...override });
    expect(choose()?.reopen).toBeFalsy();
  }
  store.writeRoom(saved);
  expect(open().provision(view, () => true)?.reopen).toBe(true);
  c.position = offset(origin, 5, 0);
  expect(choose()?.reopen).toBeFalsy();
  c.position = origin;
  put(offset(p, 1, 0), "water");
  expect(choose()?.reopen).toBeFalsy();
  put(offset(p, 1, 0), "air");
  const restored = open();
  const release = restored.provision(view, () => false);
  expect(release?.op).toMatchObject({ kind: "dig", position: p });
  if (!release) throw Error();
  put(p, "oak_planks");
  const execute = vi.fn(async () => view);
  await restored.supply(release, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  put(p, "grass_block");
  await restored.supply(
    release,
    async () => {
      put(p, "air");
      return view;
    },
    () => true,
  );
  expect(choose()?.op).toMatchObject({ kind: "move_to", position: { x: 1.5 } });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(0);
});

it.each([
  [2, 0],
  [-2, 1],
])(
  "steps to the rim of a two-deep single column before filling from %i,%i",
  (x, z) => {
    const { open, c, state, put, store } = fixture();
    const bottom = offset(origin, 5, -2, 2);
    for (let i = -3; i <= 3; i++)
      for (let j = -2; j <= 2; j++) {
        if (i || j) {
          put(offset(bottom, i, 1, j), "grass_block");
          put(offset(bottom, i, 0, j), "dirt");
        }
      }
    put(offset(bottom, 0, -1), "dirt");
    for (const position of [offset(bottom), bottom])
      state.repairs.push({
        position,
        dimension: c.dimension,
        item: "dirt",
        evidence: "design",
        at: Date.now(),
      });
    store.writeRoom(state);
    c.position = offset(bottom, x + 0.5, 2, z + 0.5);
    const room = open();
    const step = room.provision(view, () => false)?.op;
    expect(step?.kind).toBe("move_to");
    if (step?.kind !== "move_to") throw Error();
    c.position = step.position;
    expect(
      Math.hypot(c.position.x - bottom.x - 0.5, c.position.z - bottom.z - 0.5),
    ).toBe(1);
    expect(room.provision(view, () => false)?.op).toMatchObject({
      kind: "place",
      position: bottom,
    });
  },
);

it("rechecks shortage work without waiting for inference after a fruitless pass", () => {
  vi.useFakeTimers();
  const { open, stock, c } = fixture();
  c.rain = true;
  const room = open();
  expect(room.provision(view, () => false)).toBeUndefined();
  stock.shield = 1;
  vi.advanceTimersByTime(5000);
  expect(room.provision(view, () => false)?.op).toMatchObject({
    kind: "equip",
    item: "shield",
  });
});

it("can fetch soil beyond an exhausted inner ring and switch to another bank after failure", async () => {
  const { state, store, put, stock, open, c } = fixture();
  c.rain = true;
  delete stock.dirt;
  state.repairs.push({
    evidence: "design",
    item: "dirt",
    dimension: c.dimension,
    position: floor,
    at: Date.now(),
  });
  for (let x = -3; x <= 36; x++)
    for (let z = -4; z <= 4; z++) {
      if (x !== floor.x || z !== 0)
        put(offset(origin, x, -1, z), "grass_block");
      if (x >= 30) put(offset(origin, x, 0, z), "grass_block");
    }
  store.writeRoom(state);
  const room = open();
  const first = room.provision(view, () => false);
  expect(first?.op?.kind).toBe("move_to");
  if (!first || first.op?.kind !== "move_to") throw Error();
  expect(first.op.position.x).toBeGreaterThan(28);
  vi.useFakeTimers();
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  vi.advanceTimersByTime(5000);
  const next = room.provision(view, () => false);
  expect(next?.op?.kind).toBe("move_to");
  if (next?.op?.kind !== "move_to") throw Error();
  expect(
    Math.hypot(
      next.op.position.x - first.op.position.x,
      next.op.position.z - first.op.position.z,
    ),
  ).toBeGreaterThan(3);
  const rejected = open().provision(view, (p) => p.x > 15);
  expect(rejected?.expectedBlock).toBe("grass_block");
});

it("chooses the same survey in ordinary rain and during a thunderstorm", () => {
  const { w, c, open, put, stock } = fixture();
  c.rain = true;
  Object.assign(stock, {
    bread: 4,
    stone_pickaxe: 1,
    stone_sword: 1,
    torch: 10,
  });
  for (let x = -24; x <= 24; x++)
    for (let z = -24; z <= 24; z++)
      put(offset(origin, x, -1, z), "grass_block");
  const step = open().provision(view, () => false);
  expect(step).toHaveProperty("survey");
  if (step?.op?.kind !== "move_to") throw Error();
  c.rain = false;
  expect(open().provision(view, () => false)?.op).toEqual(step.op);
  c.rain = true;
  Object.assign(w, { thunderstorm: () => true });
  expect(open().provision(view, () => false)?.op).toEqual(step.op);
});

it("routes from a brick floor through an offset wooden door but never through a closed barrier", () => {
  const { w, put } = fixture();
  for (let x = 0; x <= 7; x++)
    for (let z = 0; z < 3; z++) {
      put(offset(origin, x, -1, z), x === 3 ? "iron_block" : "stone_bricks");
      if (x === 3)
        for (const y of [0, 1])
          put(offset(origin, x, y, z), z === 2 ? "oak_door" : "glass");
    }
  const end = offset(origin, 7, 0);
  const route = (reject = (p: Point) => p.x < 0) =>
    surfaceRoutes(w, origin, reject)(end);
  expect(route()).toBe(true);
  expect(route((p) => p.x === 3 && p.z === 2)).toBe(false);
  put(offset(origin, 3, -1, 2), "glass");
  put(offset(origin, 3, 0, 2), "spruce_fence_gate");
  put(offset(origin, 3, 1, 2), "air");
  expect(route()).toBe(true);
  expect(route((p) => p.x === 3 && p.z === 2)).toBe(false);
  for (const obstacle of [
    "bamboo_fence",
    "iron_door",
    "water",
    "lava",
    "unknown",
  ]) {
    put(offset(origin, 3, 0, 2), obstacle);
    expect(route()).toBe(false);
  }
});

it("avoids a nearby blind dig and rechecks visibility when the soil can be reached", () => {
  const { w, stock, c, store, state, put, open } = fixture();
  delete stock.dirt;
  state.repairs.push({
    evidence: "design",
    item: "dirt",
    dimension: c.dimension,
    position: floor,
    at: Date.now(),
  });
  for (let x = 11; x <= 13; x++)
    for (let z = -1; z <= 1; z++) {
      put(offset(origin, x, -1, z), "dirt");
      if (x >= 12) put(offset(origin, x, 0, z), "grass_block");
    }
  c.position = offset(origin, 10, 0);
  store.writeRoom(state);
  let visible = false;
  Object.assign(w, { visibleFloor: () => visible });
  expect(open().provision(view, () => false)?.op?.kind).not.toBe("dig");
  visible = true;
  expect(open().provision(view, () => false)?.op?.kind).toBe("dig");
});

it.each([
  [60000, false, true],
  [8000, false, false],
  [60000, true, true],
] as const)(
  "fits nearby pickup before smelting (%i, danger %s)",
  (remaining, danger, expected) => {
    const { open, state, store, put, c } = fixture();
    put(origin, "furnace");
    state.smelting = {
      dimension: c.dimension,
      ore: "raw_iron",
      count: 3,
      check: Date.now() + remaining,
      position: origin,
    };
    store.writeRoom(state);
    const visibleDrop = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 91,
              distance: 2,
              position: { ...origin, x: 2, dimension: c.dimension },
              droppedItem: { name: "iron_pickaxe", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const plan = open().provision(visibleDrop, () => danger);
    if (expected)
      expect(plan?.op).toMatchObject({ kind: "collect_item", entityId: 91 });
    else expect(plan).toBeUndefined();
  },
);

it("keeps the 41st local action available, still checking danger before dispatch", async () => {
  const { open, stock } = fixture(),
    room = open();
  const current = () => true;
  for (let id = 1; id <= 41; id++) {
    const v = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id,
              distance: 1,
              position: { ...origin, x: 1, dimension: "overworld" },
              droppedItem: { name: "coal", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const plan = room.provision(v, () => false);
    expect(plan?.op).toMatchObject({ kind: "collect_item", entityId: id });
    if (!plan) throw Error();
    await room.supply(
      plan,
      async () => {
        stock.coal = id;
        return view;
      },
      current,
    );
  }
  expect(stock.coal).toBe(41);
  stock.shield = 1;
  const danger = {
    ...view,
    perception: {
      ...view.perception,
      nearbyHostiles: { entities: [{ distance: 3, health: 10 }] },
    },
  } as unknown as PlayerBodyObservation;
  expect(room.provision(danger, () => false)?.op?.kind).toBe("equip");
  expect(room.decisions[0]?.checks).toContainEqual(
    expect.objectContaining({ area: "安全", blocked: false }),
  );
  expect(room.provision(view, () => false)?.op?.kind).toBe("equip");
});

it("records the repair risk alongside the proposal without rerunning the planner", () => {
  vi.useFakeTimers();
  const { open, w, event, c } = fixture();
  let safe = false;
  const route = vi.fn(() => safe);
  w.safeApproach = route;
  const room = open();
  room.noteBlast({ ...event, at: Date.now() });
  room.provision(view, () => false);
  const calls = route.mock.calls.length;
  const first = room.decisions[0];
  expect(first?.checks).toContainEqual(
    expect.objectContaining({
      area: "安全",
      detail: "接近に危険あり・操作後に再観測",
      blocked: false,
    }),
  );
  expect(first?.repairs).toBe(2);
  expect(first?.op).toBe("place");
  expect(route).toHaveBeenCalledTimes(calls);
  safe = true;
  vi.advanceTimersByTime(6000);
  expect(room.provision(view, () => false)?.op?.kind).toBe("place");
  expect(room.decisions[0]?.op).toBe("place");
  expect(room.decisions[1]).toEqual(first);
  const danger = {
    ...view,
    perception: {
      ...view.perception,
      nearbyHostiles: {
        entities: [{ distance: 7, health: 10 }],
        candidateSearchMayBeTruncated: true,
      },
    },
  } as unknown as PlayerBodyObservation;
  for (let i = 0; i < 8; i++) {
    vi.advanceTimersByTime(6000);
    expect(room.provision(danger, () => false)).toHaveProperty("op");
  }
  expect(room.decisions).toHaveLength(6);
  expect(room.decisions[0]).toMatchObject({
    nearest: 7,
    partial: true,
  });
  expect(room.decisions[0]?.checks).toContainEqual(
    expect.objectContaining({ area: "安全", blocked: false }),
  );
  expect(room.decisions[0]?.needs).toContainEqual({ name: "food", count: 4 });
  c.food = 1;
  expect(room.decisions[0]?.food).toBe(20);
});

it.each([
  "retry",
  "unseen",
  "gone",
  "blocked",
  "unsafe",
  "expired",
  "detour",
  "locked",
  "enough",
  "protected",
])(
  "revisits an observed quarry only within the furnace budget (%s)",
  (mode) => {
    vi.useFakeTimers();
    const { c, stock, state, put, w } = fixture();
    const furnace = offset(origin, -2, 0);
    const site = offset(origin, 0, -1, 4);
    const face = offset(origin, 6, 0);
    const entrance = offset(origin, 0, 0, -3);
    const planner = new Provisioner();
    const storage = new Stores();
    put(furnace, "furnace");
    put(face, "stone");
    put(offset(site, 0, -1), "dirt");
    for (let z = -3; z <= 0; z++) put(offset(origin, 0, -1, z), "grass_block");
    state.repairs.push({
      position: site,
      dimension: c.dimension,
      item: "stone_bricks",
      evidence: "blast",
      at: Date.now() - 20000,
    });
    Object.assign(stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      stick: 4,
      bread: 8,
      torch: 32,
      cobblestone: 3,
    });
    let visible = mode !== "unseen";
    const world = { ...w, exposedStone: () => (visible ? [face] : []) };
    const next = (stage: "selection" | "preview" = "selection") =>
      planner.next(
        state,
        world,
        c,
        view,
        storage,
        (p) => mode === "unsafe" && key(p) === key(entrance),
        stage,
      );
    c.position = entrance;
    next();
    visible = false;
    c.position = origin;
    vi.advanceTimersByTime(mode === "expired" ? 901000 : 5000);
    if (mode === "gone") put(face, "air");
    if (mode === "blocked") put(offset(entrance, 0, -1), "air");
    if (mode === "locked") state.locks.push("dig");
    if (mode === "enough") stock.cobblestone = 4;
    if (mode === "protected")
      state.zones.push({
        id: 1,
        kind: "deny",
        dimension: c.dimension,
        a: face,
        b: face,
      });
    const receipt = {
      position: furnace,
      dimension: c.dimension,
      ore: "raw_iron",
      count: 4,
      check: Date.now() + (mode === "detour" ? 27000 : 40000),
    };
    state.smelting = { ...receipt };
    const walk = { kind: "move_to", position: { x: 0.5, y: 64, z: -2.5 } };
    if (mode === "retry") {
      expect(next("preview")?.op).toMatchObject(walk);
      expect(next()?.op).toMatchObject(walk);
      // Losing the view must not cause repeated walks or a blind dig.
      vi.advanceTimersByTime(3100);
      expect(next()?.op).toBeUndefined();
    } else {
      expect(next()?.op).toBeUndefined();
    }
    expect(state.smelting).toEqual(receipt);
  },
);

it.each(["time", "short", "cut off"])(
  "budgets a diagonal quarry approach by the furnace deadline (%s)",
  (mode) => {
    vi.useFakeTimers();
    const { c, stock, state, put, w } = fixture();
    const furnace = offset(origin, 2, 0, 3);
    const site = offset(origin, -4, -1, -10);
    const face = offset(origin, 13, 0, 14);
    put(furnace, "furnace");
    put(face, "stone");
    put(offset(face), "grass_block");
    put(offset(site, 0, -1), "dirt");
    for (let x = 0; x <= 15; x++)
      for (let z = 0; z <= 16; z++) {
        if (mode === "cut off" && z === 8) continue;
        put(offset(origin, x, -1, z), "grass_block");
      }
    state.repairs.push({
      position: site,
      dimension: c.dimension,
      item: "stone_bricks",
      evidence: "blast",
      at: Date.now() - 20000,
    });
    Object.assign(stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      stick: 4,
      bread: 8,
      torch: 32,
      cobblestone: 2,
    });
    state.smelting = {
      position: furnace,
      dimension: c.dimension,
      ore: "raw_iron",
      count: 6,
      check: Date.now() + (mode === "short" ? 49000 : 58000),
    };
    const step = new Provisioner().next(
      state,
      { ...w, exposedStone: () => [face] },
      c,
      view,
      new Stores(),
      () => false,
    );
    if (mode === "time")
      expect(step?.op).toMatchObject({ kind: "equip", item: "stone_pickaxe" });
    else expect(step?.op).toBeUndefined();
  },
);

it.each([
  "revisit",
  "seen row",
  "spent row",
  "at lip",
  "at lip unsafe",
  "denied row",
  "due",
  "no pickup",
  "not cut",
  "enough",
  "blocked",
  "other load",
  "risk",
  "preview",
] as const)(
  "rechecks the last cut once after collecting the stone during smelting (%s)",
  (mode) => {
    vi.useFakeTimers();
    const { c, stock, state, put, w } = fixture();
    const furnace = offset(origin, -2, 0);
    const site = offset(origin, 0, -1, 6);
    const face = offset(origin, 3, 0);
    put(furnace, "furnace");
    put(face, "stone");
    put(offset(face), "grass_block");
    put(offset(site, 0, -1), "dirt");
    for (let x = 0; x <= 3; x++) put(offset(origin, x, -1), "stone");
    state.repairs.push({
      position: site,
      dimension: c.dimension,
      item: "stone_bricks",
      evidence: "blast",
      at: Date.now() - 20000,
    });
    state.smelting = {
      position: furnace,
      dimension: c.dimension,
      ore: "raw_iron",
      count: 4,
      check: Date.now() + 40000,
    };
    Object.assign(stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      bread: 8,
      torch: 32,
      stick: 4,
      cobblestone: 2,
    });
    const lip = mode.startsWith("at lip");
    if (lip) c.position = offset(origin, 2, 0);
    const planner = new Provisioner();
    const storage = new Stores();
    let seen = true;
    const second = offset(face, 0, 0, 1);
    const row = mode.endsWith("row");
    if (row) {
      put(second, "stone");
      put(offset(second), "grass_block");
      for (let x = 1; x <= 3; x++) put(offset(origin, x, -1, 1), "stone");
    }
    const world = {
      ...w,
      exposedStone: () => (seen ? (row ? [face, second] : [face]) : []),
    };
    const held = {
      ...view,
      self: { ...view.self, equipment: { hand: { name: "stone_pickaxe" } } },
    } as unknown as PlayerBodyObservation;
    const next = (stage: "selection" | "preview" = "selection") =>
      planner.next(
        state,
        world,
        c,
        held,
        storage,
        (p) =>
          !seen &&
          ((mode === "risk" && key(p) === key(origin)) ||
            (mode === "at lip unsafe" && key(p) === key(offset(origin, 1, 0)))),
        stage,
      )?.op;
    expect(next(mode === "preview" ? "preview" : "selection")).toMatchObject({
      kind: "dig",
      position: face,
    });
    seen = false;
    if (mode === "spent row") put(second, "air");
    if (mode === "denied row")
      state.zones.push({
        id: 1,
        kind: "deny",
        dimension: c.dimension,
        a: second,
        b: second,
      });
    c.position = offset(origin, 2, 0);
    if (mode !== "not cut") put(face, "air");
    if (mode !== "no pickup") stock.cobblestone = mode === "enough" ? 4 : 3;
    if (mode === "other load") state.smelting.check += 10000;
    if (mode === "blocked") {
      put(offset(origin, 1, 0), "stone");
      put(offset(origin, 1, 1), "stone");
    }
    vi.advanceTimersByTime(mode === "due" ? 35000 : 4000);
    if (mode === "revisit" || row || mode === "at lip") {
      const move = {
        kind: "move_to",
        position:
          mode === "seen row"
            ? { x: 1.5, y: 64, z: 1.5 }
            : lip
              ? { x: 1.5, y: 64, z: 0.5 }
              : { x: 0.5, y: 64, z: 0.5 },
      };
      expect(next("preview")).toMatchObject(move);
      expect(next()).toMatchObject(move);
      vi.advanceTimersByTime(3500);
    }
    expect(next()).toBeUndefined();
  },
);

it.each([
  ["five missing", 4, true],
  ["seven stones", 7, true],
  ["eight stones", 8, false],
  ["finished brick", 4, false],
  ["missing support", 4, false],
  ["changed end", 4, false],
  ["doorway", 4, false],
  ["reserved", 4, false],
  ["unregistered", 4, true],
  ["another dimension", 4, true],
  ["duplicate", 8, false],
] as const)(
  "budgets the full registered road while placing only from the ends (%s)",
  (mode, amount, needsMore) => {
    const { c, stock, state, put, w } = fixture();
    const site = offset(origin, 0, -1, 5);
    const furnace = offset(origin, -2, 0);
    const face = offset(origin, 3, 0);
    put(furnace, "furnace");
    put(face, "stone");
    for (const x of [-4, -3, 3, 4]) put(offset(site, x, 0), "stone_bricks");
    for (let x = -2; x <= 2; x++) {
      const position = offset(site, x, 0);
      put(offset(position, 0, -1), "dirt");
      if (mode === "unregistered" && x === 0) continue;
      state.repairs.push({
        position,
        item: "stone_bricks",
        dimension:
          mode === "another dimension" && x === 0 ? "the_nether" : c.dimension,
        evidence: "yard",
        at: Date.now() - 30000,
      });
    }
    if (mode === "duplicate") state.repairs.push(...state.repairs.slice());
    if (mode === "changed end") put(offset(site, -4, 0), "air");
    if (mode === "missing support") put(offset(site, 0, -1), "air");
    if (mode === "doorway") put(offset(site), "oak_door");
    if (mode === "reserved")
      state.zones.push({
        kind: "deny",
        dimension: c.dimension,
        a: site,
        b: site,
        id: 1,
      });
    Object.assign(stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      torch: 32,
      bread: 8,
      stick: 4,
      cobblestone: amount,
      stone_bricks: mode === "finished brick" ? 1 : 0,
    });
    state.smelting = {
      position: furnace,
      dimension: c.dimension,
      ore: "raw_iron",
      count: 6,
      check: Date.now() + 60000,
    };
    const eligible = state.repairs
      .filter((r) => canPatch(state, w, c, r))
      .map((r) => r.position.x);
    if (mode === "five missing") expect(eligible).toEqual([-2, 2]);
    // Until the next survey, an unregistered cell cannot be budgeted.
    const resurvey = mode === "unregistered" || mode === "another dimension";
    if (resurvey || mode === "duplicate")
      expect(pavingDemand(state, w, c, () => false)).toBe(resurvey ? 4 : 5);
    if (resurvey) {
      expect(surveyYard(state, w, c)).toBe(1);
      expect(pavingDemand(state, w, c, () => false)).toBe(5);
    }
    const step = new Provisioner().next(
      state,
      { ...w, exposedStone: () => [face] },
      c,
      view,
      new Stores(),
      () => false,
    );
    expect(step?.trace?.route.includes("舗装の石材を準備") ?? false).toBe(
      needsMore,
    );
  },
);

it.each([
  "short",
  "due",
  "enough",
  "stone",
  "bricks",
  "far",
  "risk",
  "locked",
  "missing",
  "other",
  "wrong-furnace",
  "protected",
  "five gaps",
  "four gaps",
  "blocked",
])("rechecks masonry demand while iron cooks (%s)", (mode) => {
  const { c, stock, state, store, put, w } = fixture();
  const position = offset(origin, -2, 0);
  const site = offset(origin, 0, -1, 4);
  const face = offset(origin, mode === "far" ? 26 : 3, 0);
  put(position, mode === "wrong-furnace" ? "blast_furnace" : "furnace");
  put(face, "stone");
  put(offset(site, 0, -1), "dirt");
  if (mode === "blocked") put(site, "stone_bricks");
  if (mode !== "missing")
    state.repairs.push({
      position: site,
      item: "stone_bricks",
      evidence: "blast",
      at: Date.now() - 20000,
      dimension: c.dimension,
    });
  if (mode === "protected")
    state.zones.push({
      id: 1,
      kind: "deny",
      dimension: c.dimension,
      a: face,
      b: face,
    });
  if (mode === "four gaps" || mode === "five gaps") {
    for (let x = 1; x < (mode === "four gaps" ? 4 : 5); x++) {
      const p = offset(site, x, 0);
      put(offset(p, 0, -1), "dirt");
      state.repairs.push({
        position: p,
        item: "stone_bricks",
        evidence: "blast",
        at: Date.now() - 20000,
        dimension: c.dimension,
      });
    }
  }
  state.smelting = {
    position,
    dimension: c.dimension,
    ore: mode === "other" ? "sand" : "raw_iron",
    count: 4,
    check: Date.now() + (mode === "due" ? 500 : 40000),
  };
  if (mode === "locked") state.locks.push("dig");
  Object.assign(stock, {
    stone_pickaxe: 1,
    stone_sword: 1,
    stick: 4,
    bread: 8,
    torch: 32,
    cobblestone: mode === "enough" || mode.endsWith("gaps") ? 4 : 3,
    stone: mode === "stone" ? 1 : 0,
    stone_bricks: mode === "bricks" ? 1 : 0,
  });
  store.writeRoom(state);
  const room = new ControlRoom(
    store,
    { ...w, ironSites: () => [position], exposedStone: () => [face] },
    { consult: vi.fn(), status: vi.fn() },
  );
  const a = room.provision(
    view,
    (p) => mode === "risk" && key(p) === key(face),
  );
  if (mode === "short" || mode === "five gaps") {
    expect(a?.op).toMatchObject({ kind: "equip", item: "stone_pickaxe" });
    expect(a?.trace?.route).toContain("舗装の石材を準備");
  } else {
    expect(a?.trace?.route).not.toEqual(
      expect.arrayContaining(["舗装の石材を準備"]),
    );
    expect(a?.op?.kind).not.toBe("dig");
  }
  expect(roomSchema.parse(store.readRoom()).smelting).toEqual(state.smelting);
});

it.each([
  ["glass", "sand", 1],
  ["smooth_stone", "cobblestone", 1],
  ["smooth_stone", "stone", 1],
  ["stone_bricks", "cobblestone", 4],
] as const)(
  "plans %s repairs from %s in an ordinary kiln",
  (item, ore, count) => {
    const { c, stock, state, store, put, w } = fixture();
    const furnace = offset(origin, 2, 0);
    const p = offset(origin, 4, 0);
    put(offset(p, 0, -1), "stone");
    state.repairs.push({
      position: p,
      item,
      evidence: "blast",
      at: Date.now() - 20000,
      dimension: c.dimension,
    });
    store.writeRoom(state);
    Object.assign(stock, {
      [ore]: count,
      stone_sword: 1,
      stone_pickaxe: 1,
      bread: 4,
      torch: 8,
    });
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const next = () =>
      new ControlRoom(
        store,
        {
          ...w,
          ironSites: () => [furnace],
          recipe: survey.recipe.bind(survey),
        },
        { consult: vi.fn(), status: vi.fn() },
      ).provision(view, () => false);
    put(furnace, "blast_furnace");
    expect(next()).not.toMatchObject({ input: { ore } });
    put(furnace, "furnace");
    expect(next()).toMatchObject({
      input: {
        ore,
        count,
        fuel: "birch_planks",
        units: Math.ceil(count / 1.5),
      },
    });
    state.locks.push("open_window");
    store.writeRoom(state);
    expect(next()).not.toMatchObject({ input: { ore } });
  },
);

it.each(["collect", "danger", "weak", "timeout", "bread"])(
  "keeps a kiln fuel trip beyond the furnace scan and rechecks %s",
  async (mode) => {
    vi.useFakeTimers();
    const { c, stock, state, store, w, put } = fixture();
    delete stock.birch_planks;
    Object.assign(stock, {
      stone: 1,
      stone_pickaxe: 1,
      stone_sword: 1,
      torch: 8,
      bread: 4,
    });
    const tree = offset(origin, 54, 0),
      kiln = offset(origin, 1, 0);
    for (let x = 0; x <= 56; x++) put(offset(origin, x, -1), "grass_block");
    put(tree, "oak_log");
    put(offset(tree), "oak_leaves");
    put(kiln, "furnace");
    state.repairs.push({
      item: "smooth_stone",
      position: wall,
      at: Date.now() - 25000,
      dimension: c.dimension,
      evidence: "blast",
    });
    put(floor, "stone");
    store.writeRoom(state);
    const room = new ControlRoom(
      store,
      {
        ...w,
        ironSites: () => (c.position.x < 32 ? [kiln] : []),
        trees: () => [tree],
        timberRoute: () =>
          c.position.x < 45
            ? { target: tree, via: offset(c.position, 13, 0) }
            : { target: tree },
      },
      { consult: vi.fn(), status: vi.fn() },
    );
    const next = () =>
      room.provision(
        view,
        (p) => mode === "danger" && c.position.x >= 39 && p.x >= 50,
      );
    for (const x of [13, 26, 39]) {
      const leg = next();
      expect(leg).toMatchObject({ timber: tree, op: { kind: "move_to" } });
      if (!leg) throw Error();
      await room.supply(
        leg,
        async () => view,
        () => true,
      );
      c.position = offset(origin, x, 0);
      vi.advanceTimersByTime(3000);
    }
    if (mode === "bread") {
      delete stock.bread;
      const seen = {
        ...view,
        perception: {
          ...view.perception,
          nearbyDroppedItems: {
            entities: [
              {
                id: 31,
                distance: 2,
                position: {
                  ...offset(c.position, 2, 0),
                  dimension: c.dimension,
                },
                droppedItem: { name: "bread", count: 1 },
              },
            ],
          },
        },
      } as unknown as PlayerBodyObservation;
      expect(room.provision(seen, () => false)?.op).toMatchObject({
        kind: "collect_item",
        entityId: 31,
      });
      return;
    }
    if (mode === "weak") c.health = 8;
    if (mode === "timeout") vi.advanceTimersByTime(180000);
    const onward = next();
    if (mode === "timeout" || mode === "weak") {
      expect(onward?.timber).toBeUndefined();
      return;
    }
    expect(onward).toMatchObject({
      timber: tree,
      op: { kind: "move_to", position: offset(tree, -1.5, 0, 0.5) },
    });
    if (!onward) throw Error();
    await room.supply(
      onward,
      async () => view,
      () => true,
    );
    c.position = offset(tree, -2, 0);
    vi.advanceTimersByTime(3000);
    const dig = next();
    expect(dig?.op).toMatchObject({ kind: "dig", position: tree });
    if (!dig) throw Error();
    await room.supply(
      dig,
      async () => view,
      () => true,
    );
    stock.oak_log = 1;
    vi.advanceTimersByTime(1000);
    expect(next()?.phase).toContain("拠点");
  },
);

it("harvests only a visible dry sand lip for outstanding glass, and rechecks before digging", async () => {
  const { c, stock, state, store, w, put } = fixture();
  const kiln = offset(origin, -2, 0),
    source = offset(origin, 12, 0);
  Object.assign(stock, {
    bread: 4,
    torch: 8,
    stone_pickaxe: 1,
    stone_sword: 1,
  });
  put(kiln, "furnace");
  put(floor, "stone");
  state.repairs.push({
    dimension: c.dimension,
    at: Date.now() - 30000,
    position: wall,
    item: "glass",
    evidence: "blast",
  });
  store.writeRoom(state);
  for (let x = -2; x <= 15; x++)
    for (let z = -3; z <= 3; z++) put(offset(origin, x, -1, z), "grass_block");
  put(floor, "stone");
  put(source, "sand");
  const rise = offset(source, 2, 0, -1);
  put(rise, "dirt");
  put(offset(rise), "grass_block");
  let visible = true;
  const room = new ControlRoom(
    store,
    { ...w, ironSites: () => [kiln], visibleFloor: () => visible },
    { consult: vi.fn(), status: vi.fn() },
  );
  const next = () => room.provision(view, () => false);
  expect(next()).toMatchObject({
    expectedBlock: "sand",
    op: { kind: "move_to" },
  });
  // Near the lip by foot distance, outside the interaction radius by eye.
  const slope = [
    [-3, 2],
    [-2, 1],
    [-2, 0],
    [-1, 0],
  ] as const;
  for (const [x, y] of slope) put(offset(source, x, y), "dirt");
  c.position = offset(source, -2.5, 3, 0.5);
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: offset(source, -0.5, 1, 0.5),
  });
  for (const [x, y] of slope) put(offset(source, x, y), "air");
  c.position = offset(source, -2, 0);
  const dig = next();
  expect(dig?.op).toMatchObject({ kind: "dig", position: source });
  if (!dig) throw Error();
  visible = false;
  expect(next()?.expectedBlock).not.toBe("sand");
  expect(room.decisions[0]?.checks).toContainEqual(
    expect.objectContaining({
      detail: "採砂・見通せる砂 0 件のうち安全な段差 0 件",
      blocked: true,
    }),
  );
  visible = true;
  const run = vi.fn(async () => view);
  for (const [q, name] of [
    [offset(rise, 0, 2), "water"],
    [offset(rise), "oak_planks"],
    [rise, "air"],
    [offset(source), "sand"],
    [offset(source, 0, -1), "air"],
    [offset(source, 1, 0), "furnace"],
    [offset(source, 2, 0), "water"],
    [offset(source, 1, 0), "lava"],
  ] as const) {
    const old = w.block(q);
    put(q, name);
    expect(next()?.expectedBlock).not.toBe("sand");
    await room.supply(dig, run, () => true);
    put(q, old);
  }
  expect(run).not.toHaveBeenCalled();
  c.position = offset(source);
  expect(next()?.expectedBlock).not.toBe("sand");
  c.position = offset(source, -2, 0);
  const neighbors = [
    [0, 1],
    [1, 0],
    [-1, 0],
    [0, -1],
  ] as const;
  for (const [x, z] of neighbors) put(offset(source, x, 0, z), "stone");
  expect(next()?.expectedBlock).not.toBe("sand");
  for (const [x, z] of neighbors) put(offset(source, x, 0, z), "air");
  const guard = vi.fn();
  await room.supply(
    dig,
    async (_op, _phase, _expected, confirmDig) => {
      if (!confirmDig) throw Error("missing final check");
      guard(confirmDig());
      const side = offset(source, 1, 0);
      put(side, "water");
      guard(confirmDig());
      put(side, "air");
      put(offset(source, 0, -1), "air");
      guard(confirmDig());
      put(offset(source, 0, -1), "grass_block");
      visible = false;
      guard(confirmDig());
      visible = true;
      guard(confirmDig());
      return null;
    },
    () => true,
  );
  expect(guard.mock.calls.flat()).toEqual([true, false, false, false, true]);
});
it("retains a preview and a risky selection in the same millisecond without claiming execution", () => {
  vi.useFakeTimers();
  const { open, w, event } = fixture();
  let safe = true;
  w.safeApproach = () => safe;
  const room = open();
  room.noteBlast(event);
  expect(room.provision(view, () => false, "preview")?.op?.kind).toBe("place");
  safe = false;
  room.provision(view, () => false, "selection");
  const [selection, preview] = room.decisions;
  expect(selection?.at).toBe(preview?.at);
  expect(selection?.stage).toBe("selection");
  expect(selection?.op).toBe("place");
  expect(preview).toMatchObject({
    stage: "preview",
    op: "place",
    shore: false,
  });
  expect(preview).not.toHaveProperty("position");
  expect(selection).not.toHaveProperty("result");
});
it("distinguishes a dry descending shore from a hole or water at the working level", () => {
  const { w } = fixture();
  const cols = new Map<string, string>();
  const put = (x: number, y: number, z: number, n: string) =>
    cols.set(key(offset(origin, x, y, z)), n);
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) put(x, -1, z, "sand");
  put(0, 0, 0, "sand");
  put(1, 0, 0, "sand");
  put(1, 1, 0, "grass_block");
  const check = (excluded?: Point) =>
    supportedLip(
      { ...w, block: (p) => cols.get(key(p)) ?? "air" },
      origin,
      (p) => !!excluded && key(excluded) === key(p),
    );
  expect(check()).toBe(true);
  for (let x = -2; x <= 2; x++) {
    put(x, -1, 2, "air");
    put(x, -2, 2, "sandstone");
  }
  put(1, -1, 1, "air");
  put(1, -2, 1, "sand");
  put(2, -2, 2, "water");
  expect(check()).toBe(true);
  expect(check(offset(origin, 1, -2, 1))).toBe(false);
  for (const [x, y, z, n] of [
    [0, -2, 2, "air"],
    [0, -2, 2, "lava"],
    [0, -2, 2, "oak_planks"],
    [0, -1, 2, "water"],
    [1, -2, 1, "water"],
    [1, -1, 0, "air"],
    [0, -1, 0, "air"],
    [0, -1, 1, "air"],
    [2, 0, 2, "sand"],
  ] as const) {
    const k = key(offset(origin, x, y, z)),
      old = cols.get(k);
    put(x, y, z, n);
    expect(check()).toBe(false);
    if (old) cols.set(k, old);
    else cols.delete(k);
  }
});

it("keeps a distant solid slope beside a dry lip but vetoes an unstable or protected rise", () => {
  const { w } = fixture();
  const slope = offset(origin, 2, 0, 2);
  const rows = new Map<string, string>();
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) {
      const p = offset(origin, x, 0, z);
      rows.set(key(offset(p, 0, -1)), "stone");
      if (x !== -1) rows.set(key(p), "dirt");
    }
  rows.set(key(origin), "sand");
  rows.set(key(offset(slope)), "dirt");
  rows.set(key(offset(slope, 0, 2)), "grass_block");
  const check = (protectedCell?: Point) =>
    supportedLip(
      { ...w, block: (p) => rows.get(key(p)) ?? "air" },
      origin,
      (p) => !!protectedCell && key(p) === key(protectedCell),
    );
  expect(check()).toBe(true);
  expect(check(offset(slope, 0, 3))).toBe(false);
  for (const [p, name] of [
    [offset(slope, 0, 2), "water"],
    [offset(slope, 0, 2), "sand"],
    [offset(slope, 0, 2), "oak_planks"],
    [offset(slope, 0, 3), "lava"],
    [offset(slope, 0, -1), "air"],
    [offset(slope), "gravel"],
  ] as const) {
    const old = rows.get(key(p));
    rows.set(key(p), name);
    expect(check()).toBe(false);
    if (old) rows.set(key(p), old);
    else rows.delete(key(p));
  }
  const near = offset(origin, 1, 0, 1);
  rows.set(key(offset(near)), "dirt");
  rows.set(key(offset(near, 0, 2)), "grass_block");
  expect(check()).toBe(false);
});

it.each([
  [-1, 0, "west"],
  [1, 0, "east"],
  [0, -1, "north"],
  [0, 1, "south"],
] as const)(
  "repairs three layers from a visible %s,%s lip only",
  (x, z, face) => {
    const { open, c, state, put, store, stock } = fixture();
    const bottom = offset(origin, 5, -3, 2);
    stock.dirt = 3;
    for (let i = -3; i <= 3; i++)
      for (let j = -3; j <= 3; j++) {
        put(offset(bottom, i, -1, j), "stone");
        if (i || j)
          for (let y = 0; y <= 2; y++) put(offset(bottom, i, y, j), "dirt");
      }
    for (let y = 2; y >= 0; y--)
      state.repairs.push({
        position: offset(bottom, 0, y),
        dimension: c.dimension,
        item: "dirt",
        evidence: "design",
        at: Date.now(),
      });
    store.writeRoom(state);
    const lip = offset(bottom, x + 0.5, 3, z + 0.5);
    c.position = offset(lip, x, 0, z);
    const plan = () => open().provision(view, () => false)?.op;
    expect(plan()).toMatchObject({ kind: "move_to", position: lip });
    c.position = lip;
    expect(plan()).toMatchObject({ kind: "place", position: bottom, face });
    c.position = offset(lip, x * 0.35, 0, z * 0.35);
    expect(plan()?.kind).not.toBe("place");
    c.position = lip;
    const support = offset(bottom, -x, 0, -z);
    put(support, "air");
    expect(plan()?.kind).not.toBe("place");
    put(support, "stone");
    put(offset(bottom, 0, 2), "stone");
    expect(plan()?.kind).not.toBe("place");
    put(offset(bottom, 0, 2), "air");
    put(bottom, "dirt");
    expect(plan()).toMatchObject({ kind: "place", position: offset(bottom) });
  },
);

it.each([false, true])(
  "filters a repair approach by the failed face until expiry (alternative %s)",
  async (alternative) => {
    vi.useFakeTimers();
    const { open, c, state, put, store, stock } = fixture();
    const bottom = offset(origin, 5, -3, 2);
    stock.dirt = 3;
    for (let i = -2; i <= 17; i++)
      for (let j = -3; j <= 3; j++) {
        put(offset(bottom, i, -1, j), "stone");
        if (i || j)
          for (let y = 0; y <= 2; y++) put(offset(bottom, i, y, j), "dirt");
      }
    for (const [dx, dz] of [
      [-1, 0],
      [0, -1],
      [0, 1],
    ] as const) {
      if (alternative && dz === 1) continue;
      put(offset(bottom, dx, 3, dz), "cobblestone_wall");
    }
    for (let y = 2; y >= 0; y--)
      state.repairs.push({
        position: offset(bottom, 0, y),
        dimension: c.dimension,
        item: "dirt",
        evidence: "design",
        at: Date.now(),
      });
    store.writeRoom(state);
    const lip = offset(bottom, 1.5, 3, 0.5);
    c.position = lip;
    const room = open();
    const plan = () => room.provision(view, () => false);
    const first = plan();
    expect(first?.op).toMatchObject({
      kind: "place",
      face: "east",
      position: bottom,
    });
    if (!first) throw Error();
    await room.supply(
      first,
      async () => view,
      () => true,
    );
    vi.advanceTimersByTime(800);
    c.position = offset(lip, 15, 0);
    const retry = plan();
    expect(retry?.op).not.toMatchObject({ kind: "move_to", position: lip });
    if (alternative)
      expect(retry?.op).toMatchObject({
        kind: "move_to",
        position: offset(bottom, 0.5, 3, 1.5),
      });
    expect(
      roomSchema
        .parse(store.readRoom())
        .repairs.some((q) => key(q.position) === key(bottom)),
    ).toBe(true);
    vi.advanceTimersByTime(61500);
    const nextLip = alternative ? offset(bottom, 0.5, 3, 1.5) : lip;
    expect(plan()?.op).toMatchObject({ kind: "move_to", position: nextLip });
    c.position = lip;
    if (alternative) {
      expect(plan()?.op).toMatchObject({ kind: "move_to", position: nextLip });
      c.position = nextLip;
      expect(plan()?.op).toMatchObject({
        kind: "place",
        position: bottom,
        face: "south",
      });
      vi.advanceTimersByTime(300000);
      c.position = lip;
    }
    expect(plan()?.op).toMatchObject({
      kind: "place",
      position: bottom,
      face: "east",
    });
  },
);
it.each([
  "open",
  "locked",
  "spent",
  "unknown",
  "zone",
  "unsafe",
  "hazard",
  "injury",
  "ceiling",
  "no bank",
  "lost air",
])("checks a real landing before crossing deep water (%s)", (mode) => {
  const { put, open, c, state, store, w } = fixture();
  for (let x = 0; x < 19; x++) {
    put(offset(origin, x, 0), "water");
    put(offset(origin, x, -1), "water");
  }
  const bank = offset(origin, 19, 0);
  if (mode !== "no bank") put(bank, "sand");
  if (mode === "locked") state.locks.push("move_to");
  if (mode === "injury") c.health = 10;
  if (mode === "ceiling") put(offset(origin, 14, 2), "stone");
  if (mode === "hazard") w.safeApproach = () => false;
  if (mode === "zone") {
    const a = offset(origin, 11, 0);
    state.zones.push({
      kind: "protect",
      dimension: c.dimension,
      id: 1,
      a,
      b: a,
    });
  }
  store.writeRoom(state);
  const room = open();
  const plan = () =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inWater: true,
          oxygen: mode === "unknown" ? null : mode === "spent" ? 5 : 20,
        },
      },
      (q) => mode === "unsafe" && q.x === 3,
    );
  const first = plan();
  if (
    [
      "open",
      "lost air",
      "unknown",
      "spent",
      "injury",
      "hazard",
      "unsafe",
    ].includes(mode)
  ) {
    expect(first?.op).toMatchObject({
      kind: "move_to",
      position: { x: 6.5, y: 64 },
    });
    c.position = offset(origin, 6, 0);
    if (mode === "lost air")
      expect(
        room.provision(
          { ...view, self: { ...view.self, inWater: true, oxygen: 3 } },
          () => false,
        ),
      ).toMatchObject({ op: { kind: "move_to" } });
    else {
      expect(plan()?.op).toMatchObject({ position: { x: 12.5 } });
      c.position = offset(origin, 15, 0);
      expect(plan()?.op).toMatchObject({ position: { x: 19.5, y: 65 } });
    }
  } else expect(first).toBeUndefined();
});

it.each(["seagrass", "kelp", "water"] as const)(
  "follows a continuous planted shelf through two legs (%s)",
  (start) => {
    const { put, open, c, store, state } = fixture();
    const water = (x: number, n: string) => put(offset(origin, x, 0), n);
    for (let x = 0; x < 10; x++) {
      water(x, x === 0 ? start : x === 3 ? "water" : "seagrass");
      put(offset(origin, x, -1), "dirt");
    }
    water(10, "grass_block");
    const wet = { ...view, self: { ...view.self, inWater: true, oxygen: 20 } };
    const step = () => open().provision(wet, () => false);
    const leg = step();
    expect(leg?.op).toMatchObject({ kind: "move_to", position: { x: 6.5 } });
    expect(leg?.guardSwim?.()).toBe(true);
    put(offset(origin, 2, -1), "water");
    expect(leg?.guardSwim?.()).toBe(false);
    expect(step()).toBeUndefined();
    put(offset(origin, 2, -1), "dirt");
    put(offset(origin, 7, 1), "stone");
    expect(step()).toBeUndefined();
    put(offset(origin, 7, 1), "air");
    water(8, "lava");
    expect(step()).toBeUndefined();
    water(8, "seagrass");
    c.position = offset(origin, 6, 0);
    expect(step()?.op).toMatchObject({
      kind: "move_to",
      position: { x: 10.5, y: 65 },
    });
    state.locks.push("move_to");
    store.writeRoom(state);
    expect(step()?.op?.kind).not.toBe("move_to");
  },
);

it.each([
  "land",
  "gap",
  "zone",
  "unsafe",
  "change",
  "initial",
  "oxygen",
  "ceiling",
  "danger",
])("rechecks the full shallow shelf before leaving a sand bar (%s)", (mode) => {
  const { put, open, state, store, c, w } = fixture();
  for (let x = 0; x < 10; x++) {
    put(offset(origin, x, 0), "water");
    put(offset(origin, x, -1), x < 4 ? "sand" : "dirt");
  }
  put(offset(origin, 10, 0), "grass_block");
  if (mode === "gap") put(offset(origin, 7, -1), "water");
  if (mode === "ceiling") put(offset(origin, 8, 2), "stone");
  if (mode === "danger") w.safeApproach = () => false;
  if (mode === "zone") {
    const a = offset(origin, 8, 1);
    state.zones.push({
      kind: "protect",
      dimension: c.dimension,
      id: 1,
      a,
      b: a,
    });
  }
  store.writeRoom(state);
  const plan = open().provision(
    {
      ...view,
      self: {
        ...view.self,
        inWater: true,
        oxygen: mode === "initial" ? null : mode === "oxygen" ? 4 : 20,
      },
    },
    (q) => mode === "unsafe" && q.x === 5,
  );
  if (
    ["land", "change", "initial", "danger", "unsafe", "oxygen"].includes(mode)
  ) {
    expect(plan?.op).toMatchObject({
      kind: "move_to",
      position: { x: 6.5, y: 64 },
    });
    expect(plan?.guardSwim?.()).toBe(true);
    if (mode === "change") {
      put(offset(origin, 3, -1), "water");
      expect(plan?.guardSwim?.()).toBe(false);
    }
  } else expect(plan).toBeUndefined();
});

it("changes footing for a faceless stone patch after the retry deadline", async () => {
  vi.useFakeTimers();
  const { open, c, state, put, store, stock } = fixture();
  const p = offset(origin, 6, -1, 2);
  stock.stone = 3;
  for (let x = -3; x <= 3; x++)
    for (let z = -3; z <= 3; z++)
      put(offset(p, x, x || z ? 0 : -1, z), "stone");
  state.repairs.push({
    position: p,
    dimension: c.dimension,
    item: "stone",
    evidence: "design",
    at: Date.now() - 25000,
  });
  store.writeRoom(state);
  c.position = offset(p, -0.4, 1, -0.5);
  const room = open();
  const plan = () => room.provision(view, () => false);
  const first = plan();
  expect(first?.op).toEqual({ kind: "place", position: p, item: "stone" });
  if (!first) throw Error();
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  vi.advanceTimersByTime(62000);
  const retry = plan();
  expect(retry?.op?.kind).toBe("move_to");
  if (retry?.op?.kind !== "move_to") throw Error();
  expect(retry.op.position).not.toEqual(offset(p, -0.5, 1, -0.5));
  c.position = retry.op.position;
  const second = plan();
  expect(second?.op).toEqual(first.op);
  if (!second) throw Error();
  await room.supply(
    second,
    async () => {
      put(p, "stone");
      return view;
    },
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(0);
});

it("yields after alternating failed repairs across restarts and retries when support changes", async () => {
  vi.useFakeTimers();
  const { open, c, state, put, store, stock } = fixture();
  stock.stone = 5;
  c.position = { x: 0.5, y: 64, z: 0.5 };
  const sites = [offset(origin, 1, -1), offset(origin, -1, -1)];
  for (const p of sites) {
    put(offset(p, 0, -1), "stone");
    state.repairs.push({
      position: p,
      dimension: c.dimension,
      item: "stone",
      evidence: "design",
      at: Date.now(),
    });
  }
  store.writeRoom(state);
  for (let pass = 0; pass < 2; pass++) {
    const room = open();
    for (const position of sites) {
      const a = room.provision(view, () => false);
      expect(a?.op).toMatchObject({ kind: "place", position });
      if (!a) throw Error();
      await room.supply(
        a,
        async () => null,
        () => true,
      );
      vi.advanceTimersByTime(1000);
    }
    vi.advanceTimersByTime(62000);
  }
  const room = open();
  const other = room.provision(view, () => false);
  expect(other && "repair" in other).toBeFalsy();
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(2);
  put(offset(origin, 2, -1), "stone");
  vi.advanceTimersByTime(15000);
  expect(room.provision(view, () => false)?.op).toMatchObject({
    kind: "place",
    position: sites[0],
  });
});

it("rejects a support hidden behind the tunnel wall before walking to the stance", () => {
  const support = new Vec3(2, 65, 0);
  let first = new Vec3(1, 65, 0);
  const survey = new Survey(
    () =>
      ({
        blockAt: (p: Vec3) => ({
          boundingBox: p.equals(support) ? "block" : "empty",
        }),
        world: {
          raycast: (_eye: Vec3, direction: Vec3, reach: number) => {
            expect(direction.norm()).toBeCloseTo(1);
            expect(reach).toBeCloseTo(Math.hypot(2, 1.62) + 0.02);
            return { position: first };
          },
        },
      }) as unknown as Bot,
    "test",
  );
  const feet = { x: 0.5, y: 64, z: 0.5 },
    target = { x: 2, y: 66, z: 0 };
  expect(survey.repairFace(feet, target)).toBe(false);
  first = support;
  expect(survey.repairFace(feet, target)).toBe(false);
  expect(survey.repairFace({ ...feet, y: 66 }, target)).toBe(true);
  first = new Vec3(1, 66, 0);
  expect(survey.repairFace({ ...feet, y: 66 }, target)).toBe(false);
});

it("sizes spare capacity from funded full loads and leaves small orders alone", () => {
  expect(
    furnaceDemand(24, "birch_planks", { birch_planks: 11 }),
  ).toBeUndefined();
  expect(furnaceDemand(17, "coal", { coal: 3 })).toEqual({
    active: 3,
    spare: 1,
  });
  expect(furnaceDemand(64, "coal", { coal: 1 })).toBeUndefined();
  expect(furnaceDemand(8, "coal", { coal: 64 })).toBeUndefined();
  expect(furnaceDemand(24, "birch_planks", { birch_planks: 12 })).toEqual({
    active: 2,
    spare: 1,
  });
  expect(furnaceDemand(128, "coal", { coal: 16 })).toEqual({
    active: 3,
    spare: 1,
  });
});

it.each([
  "logs",
  "small",
  "short logs",
  "coal",
  "craft locked",
  "single",
  "busy",
  "keep handle",
] as const)(
  "funds parallel iron furnaces during ordinary provisioning (%s)",
  async (mode) => {
    const { w, c, put, store, stock, state } = fixture();
    const sites = [offset(origin, -1, 0, 1), offset(origin, 1, 0, 1)];
    for (const p of sites) put(p, "furnace");
    delete stock.birch_planks;
    // The four missing pieces of armour require 24 ingots.
    Object.assign(stock, {
      bread: 12,
      torch: 128,
      iron_sword: 1,
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      shield: 1,
      raw_iron: mode === "small" ? 15 : 51,
      spruce_log: mode === "short logs" ? 1 : mode === "keep handle" ? 2 : 6,
      spruce_planks: mode === "logs" ? 0 : 4,
      coal: mode === "coal" ? 2 : 0,
    });
    if (mode === "craft locked") {
      state.locks.push("craft");
      store.writeRoom(state);
    }
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const room = new ControlRoom(
      store,
      {
        ...w,
        ironSites: () => (mode === "single" ? sites.slice(0, 1) : sites),
        recipe: survey.recipe.bind(survey),
      },
      { consult: vi.fn(), status: vi.fn() },
    );
    const equipped = {
      ...view,
      self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
    } as unknown as PlayerBodyObservation;
    const next = () => room.provision(equipped, () => false);
    if (mode === "small") {
      const action = next();
      expect(action?.op?.kind).not.toBe("craft");
      expect(action && "furnace" in action).not.toBe(true);
      return;
    }
    const makeFuel = () => {
      expect(next()?.op).toMatchObject({
        kind: "craft",
        item: "spruce_planks",
        count: 4,
      });
      stock.spruce_log = (stock.spruce_log ?? 0) - 1;
      stock.spruce_planks = (stock.spruce_planks ?? 0) + 4;
    };
    if (mode === "logs") {
      makeFuel();
    } else if (mode !== "coal" && mode !== "busy") {
      expect(next()).toMatchObject({
        input: { ore: "raw_iron", count: 6, fuel: "spruce_planks", units: 4 },
      });
      return;
    }
    const inspected = new Set<string>();
    for (const site of sites) {
      const check = next();
      if (!check || !("inspect" in check))
        throw Error("Expected a furnace inspection");
      expect(check.op?.kind).toBe("open_window");
      inspected.add(key(check.furnace));
      check.inspect(
        mode === "busy" && site === sites.at(-1) ? null : undefined,
      );
    }
    expect(inspected).toEqual(new Set(sites.map((p) => key(p))));
    if (mode === "busy") {
      expect(next()).toMatchObject({ input: { count: 6, units: 4 } });
      return;
    }
    if (mode === "logs") {
      makeFuel();
      makeFuel();
      expect(stock.spruce_planks).toBe(12);
    }
    const fuel = mode === "coal" ? "coal" : "spruce_planks";
    const input = {
      ore: "raw_iron",
      count: 8,
      fuel,
      units: mode === "coal" ? 1 : 6,
    };
    const first = next();
    expect(first).toMatchObject({ input, order: { outstanding: 16 } });
    if (!first || !("furnace" in first)) throw Error("Expected a load");
    const slots: ({ name: string; count: number } | null)[] = [
      null,
      null,
      null,
    ];
    expect(
      await smelt(
        state,
        w,
        first,
        async (op) => {
          if (op.kind === "window_transfer") {
            slots[op.item === fuel ? 1 : 0] = {
              name: op.item,
              count: op.count,
            };
            stock[op.item] = (stock[op.item] ?? 0) - op.count;
          }
          return {
            ...view,
            window: {
              id: 1,
              type: "minecraft:furnace",
              inventoryStart: 3,
              slots,
            },
          } as unknown as PlayerBodyObservation;
        },
        () => true,
      ),
    ).toBe(true);
    expect(nextLoad(state, w, c, stock, () => true)).toMatchObject({
      furnace: sites.find((p) => key(p) !== key(first.furnace)),
      input,
    });
  },
);

it.each([
  "home",
  "walk",
  "move locked",
  "underground",
  "no relay kiln",
] as const)(
  "uses local iron furnaces with a distant relay (%s)",
  async (mode) => {
    const { w, c, put, store, stock, state } = fixture();
    const work = offset(origin, 0, -54);
    const below = offset(work, 1, 0, 1);
    const relaySites = [below, offset(below)];
    const bottom = offset(origin, 1, 0, 1);
    const homeSites = [bottom, offset(bottom)];
    const reserved = offset(origin, 0, 0, 1);
    const inMine = mode === "underground" || mode === "no relay kiln";
    const hasRelayKiln = mode === "underground";
    const walk = mode === "walk" || mode === "move locked";
    c.position = inMine ? work : walk ? offset(origin, -5, 0) : origin;
    state.relay = {
      dimension: c.dimension,
      work,
      entry: offset(work, -1, 0),
      chest: offset(work, 0, 0, -1),
      crafting_table: offset(work, 0, 0, 1),
      placed: ["chest", "crafting_table"],
      visits: 1,
      ...(hasRelayKiln ? { furnace: below } : {}),
    };
    put(state.relay.chest, "chest");
    put(state.relay.crafting_table, "crafting_table");
    const sites = [reserved, ...homeSites, ...(hasRelayKiln ? relaySites : [])];
    for (const p of sites) put(p, "furnace");
    state.zones.push({
      id: 1,
      dimension: c.dimension,
      a: reserved,
      b: reserved,
      kind: "protect",
    });
    if (mode === "move locked") state.locks.push("move_to");
    store.writeRoom(state);
    Object.assign(stock, {
      bread: 12,
      torch: 128,
      iron_sword: 1,
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      shield: 1,
      raw_iron: 51,
      birch_planks: 12,
    });
    const room = new ControlRoom(
      store,
      { ...w, ironSites: () => sites, blockLight: () => 14 },
      { consult: vi.fn(), status: vi.fn() },
    );
    const equipped = {
      ...view,
      self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
    } as unknown as PlayerBodyObservation;
    const next = () => room.provision(equipped, () => false);
    if (mode === "no relay kiln") {
      const action = next();
      expect(action && "furnace" in action).not.toBe(true);
      if (action?.op?.kind === "move_to")
        expect(action.op.position.y).toBeLessThan(origin.y - 8);
      return;
    }
    if (walk) {
      const approach = next();
      if (mode === "move locked") {
        expect(approach?.op?.kind).not.toBe("move_to");
        expect(approach && "furnace" in approach).not.toBe(true);
        return;
      }
      expect(approach).toMatchObject({
        op: { kind: "move_to" },
        furnace: bottom,
      });
      expect(approach).toHaveProperty("inspect");
      if (!approach) throw Error("Expected a workshop approach");
      await room.supply(
        approach,
        async (op) => {
          if (op.kind !== "move_to") throw Error("Expected a walk");
          c.position = offset(bottom, 0.5, 0, -0.5);
          return equipped;
        },
        () => true,
      );
    }
    const local = inMine ? relaySites : homeSites;
    for (const furnace of local) {
      const check = next();
      expect(check).toMatchObject({
        furnace,
        op: { kind: "open_window" },
      });
      if (!check || !("inspect" in check)) throw Error("Expected inspection");
      check.inspect(undefined);
    }
    expect(next()).toMatchObject({
      furnace: local[0],
      input: { ore: "raw_iron", count: 8, fuel: "birch_planks", units: 6 },
      order: { sites: local, outstanding: 16 },
    });
  },
);

it.each(["alternative", "all reserved", "done", "walk"] as const)(
  "respects a single kiln reservation during iron provisioning (%s)",
  (mode) => {
    const { w, c, put, store, stock, state } = fixture();
    const first = offset(origin, 1, 0, 1);
    const second = offset(first, 1, 0);
    put(first, "furnace");
    put(second, "blast_furnace");
    if (mode === "walk") c.position = offset(origin, -4, 0);
    // The pending job holds the site but is not itself ready to run.
    state.jobs.push({
      id: ++state.seq,
      dimension: c.dimension,
      title: "Workshop clearance",
      goal: "Clear the marked area",
      intent: {
        kind: "clear",
        a: first,
        b: mode === "all reserved" ? second : first,
      },
      priority: 1,
      schedule: { when: "now" },
      deadline: null,
      status: mode === "done" ? "done" : "waiting",
      phase: "Workshop clearance",
      next: 0,
      cursor: 0,
      tries: 0,
      start: 0,
      urgent: false,
      approved: [],
      skipped: [],
      cycles: 0,
      matched: 0,
      triggered: false,
    });
    state.locks.push("place");
    store.writeRoom(state);
    Object.assign(stock, {
      bread: 12,
      torch: 128,
      iron_sword: 1,
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      shield: 1,
      raw_iron: 51,
      // Fund the bank only when every site will be rejected by it.
      birch_planks: mode === "all reserved" ? 12 : 4,
    });
    const room = new ControlRoom(
      store,
      { ...w, ironSites: () => [first, second] },
      { consult: vi.fn(), status: vi.fn() },
    );
    const equipped = {
      ...view,
      self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
    } as unknown as PlayerBodyObservation;
    const next = () => room.provision(equipped, () => false);
    const load = next();
    if (mode === "all reserved") {
      expect(load && "furnace" in load).not.toBe(true);
      expect(load?.op?.kind).not.toBe("open_window");
      return;
    }
    const furnace = mode === "done" ? first : second;
    const input = {
      ore: "raw_iron",
      count: 6,
      fuel: "birch_planks",
      units: 4,
    };
    if (mode === "walk") {
      expect(load).toMatchObject({
        furnace,
        input,
        op: { kind: "move_to", position: offset(furnace, 0.5, 0, 0.5) },
      });
      c.position = offset(furnace, 0.5, 0, -0.5);
    }
    expect(mode === "walk" ? next() : load).toMatchObject({
      furnace,
      input,
      op: {
        kind: "open_window",
        target: { kind: "block", position: furnace },
      },
    });
  },
);

it.each(["relay walk", "reserved", "different log"] as const)(
  "avoids extra preparation when the second furnace cannot be funded locally (%s)",
  (mode) => {
    const { w, c, state, stock, put } = fixture();
    const a = offset(origin, 1, 0, 0);
    const b = offset(origin, mode === "relay walk" ? 5 : -1, 0, 0);
    for (const p of [a, b]) put(p, "furnace");
    state.relay = {
      dimension: c.dimension,
      work: origin,
      entry: offset(origin, 0, 0, 1),
      chest: offset(origin, 0, 0, -1),
      crafting_table: offset(origin, 1, 0, -1),
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    if (mode === "reserved")
      state.zones.push({
        id: 1,
        dimension: c.dimension,
        a: b,
        b,
        kind: "protect",
      });
    Object.assign(stock, {
      birch_planks: 4,
      raw_iron: 51,
      [mode === "different log" ? "spruce_log" : "birch_log"]: 4,
    });
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const supply = vi.fn(() => undefined);
    const action = new FurnaceBank().plan(
      state,
      { ...w, ironSites: () => [a, b], recipe: survey.recipe.bind(survey) },
      c,
      origin,
      stock,
      { ore: "raw_iron", count: 6, fuel: "birch_planks", units: 4 },
      24,
      new DecisionChecks(),
      () => true,
      supply,
      1,
    );
    expect(action).toBeUndefined();
    expect(supply).not.toHaveBeenCalled();
  },
);

it("will not occupy a lane or remove a furnace to expand an obstructed workshop", () => {
  const { w, c, state, stock, put } = fixture();
  const a = offset(origin, 0, 0, 2);
  const b = offset(a, 1, 0);
  put(a, "furnace");
  put(b, "blast_furnace");
  const bank = new FurnaceBank();
  const supply = vi.fn(() => undefined);
  const checks = new DecisionChecks();
  const next = (now = 1) =>
    bank.plan(
      state,
      { ...w, ironSites: () => [a, b] },
      c,
      origin,
      stock,
      { ore: "sand", count: 8, fuel: "coal", units: 1 },
      24,
      checks,
      () => true,
      supply,
      now,
    );
  stock.coal = 3;
  const first = next();
  if (!first || !("inspect" in first)) throw Error();
  expect(first.furnace).toEqual(a);
  first.inspect(undefined);
  expect(next()).toMatchObject({ furnace: a, input: { ore: "sand" } });
  expect(supply).not.toHaveBeenCalled();
  expect(
    checks.rows.some((x) => x.blocked && x.detail.includes("増設場所なし")),
  ).toBe(true);
  expect(next(60001)).toHaveProperty("inspect");
});

it("respects a full row of busy sites, fuel conflicts and a separate reservation", () => {
  const { w, c, state, stock, put } = fixture();
  const row = Array.from({ length: 6 }, (_, i) => offset(origin, i - 3, 0, -2));
  for (const p of row) put(p, "furnace");
  const busy = offset(origin, -3, 0, -2);
  state.zones.push({
    id: 1,
    dimension: c.dimension,
    a: busy,
    b: busy,
    kind: "deny",
  });
  const bank = new FurnaceBank();
  const supply = vi.fn(() => undefined);
  const checks = new DecisionChecks();
  stock.coal = 3;
  const next = () =>
    bank.plan(
      state,
      { ...w, ironSites: () => row },
      c,
      origin,
      stock,
      { ore: "raw_iron", count: 8, fuel: "coal", units: 1 },
      24,
      checks,
      () => true,
      supply,
      1,
    );
  const seen = new Set<string>();
  for (let i = 0; i < 5; i++) {
    const a = next();
    if (!a || !("inspect" in a)) throw Error();
    expect(a.furnace).not.toEqual(busy);
    seen.add(key(a.furnace));
    a.inspect(i === 0 ? "charcoal" : null);
  }
  expect(seen.size).toBe(5);
  expect(next()).toBeUndefined();
  expect(supply).not.toHaveBeenCalled();
});

it("keeps the other furnace receipts across removal, restart and a supply interruption", () => {
  const { w, c, state, stock, put } = fixture();
  const a = offset(origin, 0, 0, 2),
    b = offset(a, 1, 0),
    spare = offset(a, -1, 0);
  const batch = {
    dimension: c.dimension,
    position: a,
    count: 8,
    ore: "raw_iron",
    check: 100,
  };
  state.smelting = batch;
  state.firing = {
    dimension: c.dimension,
    ore: batch.ore,
    fuel: "coal",
    sites: [a, b, spare],
    outstanding: 7,
    others: [{ ...batch, position: b, check: 50 }],
  };
  put(a, "blast_furnace");
  put(b, "furnace");
  put(spare, "smoker");
  stock.raw_iron = 8;
  stock.coal = 1;
  const active = roomSchema.parse(state);
  earliestReceipt(active, () => true);
  expect(active.smelting?.position).toEqual(b);
  const load = () => nextLoad(active, w, c, stock, () => true);
  expect(load()).toBeUndefined();
  put(spare, "furnace");
  stock.coal = 0;
  expect(load()).toBeUndefined();
  expect(active.firing?.outstanding).toBe(7);
  stock.coal = 1;
  expect(load()).toMatchObject({
    furnace: spare,
    input: { count: 7, units: 1 },
  });
  put(b, "air");
  settleBatch(active);
  expect(active.smelting?.position).toEqual(a);
  expect(active.firing?.outstanding).toBe(7);
  expect(load()?.furnace).toEqual(spare);
});

it("waits for confirmed lack of progress before replenishing a stalled furnace", async () => {
  vi.useFakeTimers();
  const { w, c, state, stock, put } = fixture();
  const p = offset(origin, 0, 0, 2);
  put(p, "furnace");
  stock.coal = 1;
  state.smelting = {
    dimension: c.dimension,
    position: p,
    count: 8,
    ore: "raw_iron",
    check: 0,
  };
  state.firing = {
    dimension: c.dimension,
    ore: "raw_iron",
    fuel: "coal",
    sites: [p],
    outstanding: 0,
    others: [],
  };
  const moved: string[] = [];
  let count = 8;
  const run = () =>
    smelt(
      state,
      w,
      heat(c, p),
      async (op) => {
        if (op.kind === "window_transfer") moved.push(op.item);
        return {
          ...view,
          window: {
            id: 9,
            type: "minecraft:furnace",
            inventoryStart: 3,
            slots: [
              { name: "raw_iron", count },
              op.kind === "window_transfer" ? { name: "coal", count: 1 } : null,
              count === 8 ? null : { name: "iron_ingot", count: 8 - count },
            ],
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
  await run();
  vi.advanceTimersByTime(16000);
  count--;
  await run();
  expect(moved).toEqual([]);
  vi.advanceTimersByTime(16000);
  stock.coal = 0;
  await run();
  expect(moved).toEqual([]);
  stock.coal = 1;
  vi.advanceTimersByTime(8000);
  await run();
  expect(moved).toEqual(["coal"]);
  expect(state.smelting.count).toBe(8);
});

it("does not debit a planned load if another player fills the chosen slot during the approach", async () => {
  const { c, w, stock, put, state } = fixture();
  const a = offset(origin, 0, 0, 2),
    b = offset(a, 1, 0);
  put(a, "furnace");
  put(b, "blast_furnace");
  state.smelting = {
    dimension: c.dimension,
    position: a,
    count: 8,
    ore: "raw_iron",
    check: 1000,
  };
  state.firing = {
    dimension: c.dimension,
    ore: "raw_iron",
    fuel: "coal",
    sites: [a, b],
    outstanding: 8,
    others: [],
  };
  stock.raw_iron = 8;
  stock.coal = 1;
  const next = nextLoad(state, w, c, stock, () => true);
  if (!next) throw Error();
  const before = roomSchema.parse(state);
  const ops: string[] = [];
  expect(
    await smelt(
      state,
      w,
      next,
      async (op) => {
        ops.push(op.kind);
        return {
          ...view,
          window: {
            id: 2,
            type: "minecraft:blast_furnace",
            inventoryStart: 3,
            slots: [{ name: "raw_gold", count: 5 }, null, null],
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    ),
  ).toBe(false);
  expect(ops).toEqual(["open_window", "window_close"]);
  expect(state).toEqual(before);
});

it("distinguishes a broken paved surface from holes in a natural bank and rechecks each end", () => {
  const { state, c, w, put } = fixture();
  for (const z of [2, 5, 8])
    for (let x = 1; x <= 8; x++) {
      put(offset(origin, x, -2, z), "stone");
      if (x <= 2 || x >= 7)
        put(
          offset(origin, x, -1, z),
          z === 2 ? "stone_bricks" : z === 5 ? "stone" : "grass_block",
        );
    }
  expect(surveyYard(state, w, c)).toBe(4);
  expect(state.repairs.map((r) => r.item)).toEqual(
    Array(4).fill("stone_bricks"),
  );
  const [first, middle] = state.repairs;
  if (!first || !middle) throw Error("Incomplete paving");
  expect(canPatch(state, w, c, middle)).toBe(false);
  expect(canPatch(state, w, c, first)).toBe(true);
  put(offset(origin, 7, -1, 2), "oak_fence_gate");
  expect(canPatch(state, w, c, first)).toBe(false);
});
