import { it, expect, vi, afterEach } from "vitest";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import type { Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import { Stores } from "../../src/control/storage.js";

afterEach(() => vi.useRealTimers());
const home = { x: 0, y: 70, z: 0 };
const box = { ...home, x: 2 };
const other = { ...home, x: 5 };
const now = () => true;
const stock = { cobblestone: 48 };
function fixture() {
  const s = roomSchema.parse({ landmarks: { home } });
  const c = {
    position: home,
    dimension: "overworld" as const,
    food: 20,
    health: 20,
    tick: 1000,
    day: 1,
    away: true,
    rain: false,
    stock,
  };
  const w = {
    context: () => c,
    block: (p: Point) => (p.x === box.x || p.x === other.x ? "chest" : "air"),
    baseChests: () => [box, other],
    recipe: () => undefined,
  };
  const stores = new Stores();
  stores.refresh(s, w, c);
  const scan = async (
    cell: { name: string; count: number } | null = { name: "stone", count: 64 },
  ) => {
    const trip = stores.inspect(c);
    if (!trip) throw Error("no trip");
    const window = {
      id: 1,
      type: "minecraft:generic_9x3",
      inventoryStart: 27,
      inventoryEnd: 63,
      selectedItem: null,
      slots: Array.from({ length: 63 }, (_, i) =>
        i === 0 ? cell : i < 27 ? { name: "stone", count: 64 } : null,
      ),
    };
    c.position = trip.storage.position;
    const actual = stores.inspect(c);
    if (!actual) throw Error("no scan");
    return stores.run(
      s,
      w,
      actual,
      async () =>
        ({
          dimension: c.dimension,
          window,
        }) as unknown as PlayerBodyObservation,
      now,
    );
  };
  return { s, w, c, scan, stores };
}
it.each(["approach", "initial open", "other dimension"])(
  "remembers the failed open when its retry is interrupted (%s)",
  async (stage) => {
    vi.useFakeTimers();
    const { s, w, c, stores, scan } = fixture();
    const item = "netherite_chestplate";
    await scan({ name: item, count: 1 });
    c.position = home;
    const world = {
      ...w,
      block: (p: Point) =>
        p.y === 69
          ? "stone"
          : p.y === 70 && p.x === box.x && p.z === box.z
            ? "chest"
            : "air",
    };
    const plan = () => {
      stores.refresh(s, world, c);
      return stores.fetch(c, [item], 1);
    };
    const first = plan();
    if (!first || first.op?.kind !== "open_window") throw Error();
    let current = true;
    const calls: string[] = [];
    await stores.run(
      s,
      world,
      first,
      async (op) => {
        calls.push(op.kind);
        if (stage === "initial open" || op.kind === "move_to") current = false;
        return null;
      },
      () => current,
    );
    expect(calls).toEqual(
      stage === "initial open" ? ["open_window"] : ["open_window", "move_to"],
    );
    if (stage === "other dimension") {
      stores.refresh(s, world, { ...c, dimension: "the_nether" });
    }
    if (stage !== "approach") {
      expect(plan()?.take?.item).toBe(item);
      return;
    }
    expect(plan()).toBeUndefined();
    expect(stores.cacheAt(box, c.dimension)?.[item]).toBe(1);
    vi.advanceTimersByTime(5000);
    expect(plan()?.take?.item).toBe(item);
  },
);
it("does not treat unknown, blocked, stale or inaccessible containers as overflow", async () => {
  vi.useFakeTimers();
  const { s, w, c, scan, stores } = fixture();
  const need = () => stores.shortage(s, w, c, stock);
  expect(need()).toBeUndefined();
  await scan();
  expect(need()).toBeUndefined();
  stores.refresh(s, w, c, (p) => p.x === other.x);
  expect(need()).toBeUndefined();
  stores.refresh(s, w, c);
  await scan();
  expect(need()).toEqual(box);
  expect(stores.shortage(s, w, c, { cobblestone: 32 })).toBeUndefined();
  s.locks = ["open_window"];
  expect(need()).toBeUndefined();
  s.locks = [];
  vi.advanceTimersByTime(120001);
  expect(need()).toBeUndefined();
  expect(stores.inspect(c)).toBeUndefined();
  expect(stores.inspect(c, true)).toBeDefined();
});
it.each([null, { name: "cobblestone", count: 61 }])(
  "fills existing capacity first (%j)",
  async (cell) => {
    const { s, w, c, scan, stores } = fixture();
    await scan();
    await scan(cell);
    expect(stores.shortage(s, w, c, stock)).toBeUndefined();
    expect(stores.unload(c, stock)).toMatchObject({
      storage: { position: other },
      deposit: { item: "cobblestone", count: cell ? 3 : 16 },
    });
  },
);
it("does not turn an open failure into evidence of insufficient space", async () => {
  const { s, w, c, scan, stores } = fixture();
  await scan();
  c.position = other;
  const trip = stores.inspect(c);
  if (!trip) throw Error();
  await stores.run(s, w, trip, async () => null, now);
  stores.refresh(s, w, c);
  expect(stores.shortage(s, w, c, stock)).toBeUndefined();
});

it("stows extra seeds and incidental drops while keeping replant stock", async () => {
  const { stores, c, scan } = fixture();
  await scan(null);
  const free = {
    wheat_seeds: 272,
    rotten_flesh: 9,
    flint: 1,
    lead: 2,
    raw_iron: 2,
    iron_sword: 1,
    bread: 12,
    torch: 32,
  };
  const next = () => stores.unload(c, free)?.deposit;
  for (let i = 0; i < 4; i++) {
    expect(next()).toEqual({ item: "wheat_seeds", count: 64 });
    free.wheat_seeds -= 64;
  }
  expect(free.wheat_seeds).toBe(16);
  for (const item of ["rotten_flesh", "flint", "lead"] as const) {
    expect(next()).toEqual({ item, count: free[item] });
    free[item] = 0;
  }
  expect(next()).toBeUndefined();
  expect(stores.unload(c, { wheat_seeds: 17 })?.deposit).toEqual({
    item: "wheat_seeds",
    count: 1,
  });
});
it("fills only the space left in a partial seed stack", async () => {
  const { stores, c, scan } = fixture();
  await scan({ name: "wheat_seeds", count: 61 });
  expect(stores.unload(c, { wheat_seeds: 80 })?.deposit).toEqual({
    item: "wheat_seeds",
    count: 3,
  });
  expect(stores.unload(c, { wheat_seeds: 16 })).toBeUndefined();
});
it("rechecks seeds in hand and confirms the actual chest delta", async () => {
  const { s, w, c, stores, scan } = fixture();
  await scan(null);
  const trip = stores.unload(c, { wheat_seeds: 80 });
  if (!trip) throw Error("no deposit");
  const transfer = vi.fn();
  const run = () =>
    stores.run(
      s,
      w,
      trip,
      async (op) => {
        if (op.kind === "window_transfer") transfer(op.item, op.count);
        const window = {
          id: 1,
          type: "minecraft:generic_9x3",
          inventoryStart: 27,
          inventoryEnd: 63,
          selectedItem: null,
          slots: Array.from({ length: 63 }, (_, i) =>
            i === 0 && op.kind === "window_transfer"
              ? { name: "wheat_seeds", count: 64 }
              : null,
          ),
        };
        return {
          dimension: c.dimension,
          window,
        } as unknown as PlayerBodyObservation;
      },
      now,
    );
  c.stock = { ...stock, ...{ wheat_seeds: 79 } };
  expect(await run()).toBe(false);
  expect(transfer).not.toHaveBeenCalled();
  c.stock = { ...stock, ...{ wheat_seeds: 80 } };
  expect(await run()).toBe(true);
  expect(transfer).toHaveBeenCalledWith("wheat_seeds", 64);
  expect(stores.stock().wheat_seeds).toBe(64);
});

it("retains detected storage through 96 blocks and excludes 97", () => {
  const { s, c, w } = fixture();
  const stores = new Stores();
  const far = { ...home, x: 96 };
  const world = { ...w, baseChests: () => [far], block: () => "chest" };
  stores.refresh(s, world, c);
  expect(stores.inspect(c)?.storage.position).toEqual(far);
  c.position = { ...home, x: -1 };
  stores.refresh(s, world, c);
  expect(stores.inspect(c)).toBeUndefined();
});

it("uses opposite sides of the expanded home without interrupting mining", () => {
  const { c, stores } = fixture();
  c.position = { ...home, x: -24 };
  expect(stores.canStow(c, { ...home, x: 24 }, false)).toBe(true);
  expect(stores.canStow(c, { ...home, x: 25 }, false)).toBe(false);
  expect(stores.canStow(c, home, true)).toBe(false);
});

it("retains the last 20 distinct openings across reloads and corrects stale contents on use", async () => {
  vi.useFakeTimers();
  const { stores, s, w, c } = fixture();
  const window = (n: number) =>
    ({
      id: 1,
      title: "Chest",
      type: "generic_9x3",
      inventoryStart: 27,
      inventoryEnd: 63,
      selectedItem: null,
      slots: Array.from({ length: 63 }, (_, i) =>
        i === 0 && n ? { name: "bread", count: n } : null,
      ),
    }) as unknown as NonNullable<PlayerBodyObservation["window"]>;
  for (let i = 0; i < 20; i++)
    stores.noteInspection({ ...box, x: 2 + i }, c.dimension, window(i));
  expect(s.storageMemory).toHaveLength(20);
  expect(stores.observedEmpty(box, c.dimension)).toBe(true);
  stores.noteInspection(box, c.dimension, window(4));
  stores.noteInspection(box, "the_nether", window(0));
  expect(s.storageMemory).toHaveLength(20);
  expect(s.storageMemory?.some((m) => m.position.x === 3)).toBe(false);
  expect(stores.observedEmpty(box, "the_nether")).toBe(true);
  expect(
    stores.observedMissing(box, c.dimension, (name) => name === "bread"),
  ).toBe(false);
  const saved = roomSchema.parse(JSON.parse(JSON.stringify(s)));
  const reloaded = new Stores();
  vi.advanceTimersByTime(86400000);
  reloaded.refresh(saved, w, c);
  expect(reloaded.inspect(c)).toBeUndefined();
  expect(reloaded.cacheAt(box, c.dimension)).toEqual({ bread: 4 });
  const trip = reloaded.fetch(c, ["bread"], 3);
  if (!trip) throw Error();
  const calls: string[] = [];
  await reloaded.run(
    saved,
    w,
    trip,
    async (op) => {
      calls.push(op.kind);
      return {
        dimension: c.dimension,
        window: window(0),
      } as unknown as PlayerBodyObservation;
    },
    now,
  );
  expect(calls).toEqual(["open_window", "window_close"]);
  expect(reloaded.observedEmpty(box, c.dimension)).toBe(true);
  expect(reloaded.fetch(c, ["bread"], 3)?.storage.position).toEqual(other);
  reloaded.refresh(saved, { ...w, block: () => "air" }, c);
  expect(reloaded.cacheAt(box, c.dimension)).toBeUndefined();
});

it("does not patrol evicted boxes among 24 locations, but can still search for food", () => {
  const { s, c, stores } = fixture();
  const boxes = Array.from({ length: 24 }, (_, i) => ({ ...home, x: i + 1 }));
  const w = {
    block: () => "chest",
    baseChests: () => boxes,
    context: () => c,
    recipe: () => undefined,
  };
  const win = {
    id: 1,
    title: "Chest",
    type: "generic_9x3",
    inventoryStart: 27,
    inventoryEnd: 63,
    selectedItem: null,
    slots: Array.from({ length: 63 }, () => null),
  };
  for (const p of boxes) stores.noteInspection(p, c.dimension, win);
  const reloaded = new Stores();
  Object.assign(c.stock, { stone_pickaxe: 1 });
  reloaded.refresh(s, w, c);
  expect(reloaded.inspect(c)).toBeUndefined();
  c.food = 10;
  for (const p of boxes.slice(0, 4)) {
    expect(reloaded.inspect(c)?.storage.position).toEqual(p);
    reloaded.noteInspection(p, c.dimension, win);
  }
  expect(reloaded.inspect(c)).toBeUndefined();
  expect(s.storageMemory).toHaveLength(20);
});

it.each([
  "direct",
  "far half",
  "iron aisle",
  "locked",
  "no floor",
  "upper",
  "still hidden",
])(
  "fetches food from a known double chest using a visible half (%s)",
  async (mode) => {
    const { s, w, c } = fixture();
    const box = { ...home, x: 2, y: home.y + (mode === "upper" ? 1 : 0) };
    const mate = { ...box, z: 1 };
    s.storageMemory = [
      {
        dimension: c.dimension,
        position: box,
        mate,
        at: Date.now(),
        stock: { bread: 12 },
        space: {},
      },
    ];
    if (mode === "locked") s.locks = ["move_to"];
    const half = (p: Point) =>
      p.x === box.x && p.y === box.y && (p.z === box.z || p.z === mate.z);
    const world = {
      ...w,
      baseChests: () => [box, mate],
      chestMate: (p: Point) =>
        half(p) ? (p.z === box.z ? mate : box) : undefined,
      block: (p: Point) => {
        if (half(p)) return "chest";
        if (p.y === home.y - 1) {
          const aisle = p.x >= 0 && p.x <= 2 && p.z >= 1 && p.z <= 2;
          return (p.x === 0 && p.z === 0) || (mode !== "no floor" && aisle)
            ? "iron_block"
            : "air";
        }
        if (mode !== "direct" && p.x === 1 && p.z === 0 && p.y <= 71)
          return "iron_block";
        return "air";
      },
      visibleFloor: (p: Point) =>
        half({ ...p, y: p.y - 1 }) &&
        (mode === "direct" ||
          (p.z === mate.z &&
            (mode === "far half" ||
              (mode !== "still hidden" && c.position.z >= 1)))),
    };
    const stores = new Stores();
    const plan = () => {
      stores.refresh(s, world, c);
      return stores.fetch(c, ["bread"], 3);
    };
    let trip = plan();
    if (mode === "locked" || mode === "no floor") {
      expect(trip).toBeUndefined();
      return;
    }
    if (["iron aisle", "upper", "still hidden"].includes(mode)) {
      expect(trip?.op?.kind).toBe("move_to");
      if (trip?.op?.kind !== "move_to") throw Error("missing approach");
      const p = trip.op.position;
      const feet = {
        x: Math.floor(p.x),
        y: Math.floor(p.y),
        z: Math.floor(p.z),
      };
      expect(feet.y).toBe(home.y);
      expect(world.block({ ...feet, y: feet.y - 1 })).toBe("iron_block");
      expect(world.block(feet)).toBe("air");
      expect(world.block({ ...feet, y: feet.y + 1 })).toBe("air");
      const moved = await stores.run(
        s,
        world,
        trip,
        async () => {
          c.position = p;
          return { dimension: c.dimension } as PlayerBodyObservation;
        },
        now,
      );
      expect(moved).toBe(mode !== "still hidden");
      trip = plan();
      if (mode === "still hidden") {
        expect(trip).toBeUndefined();
        expect(stores.cacheAt(box, c.dimension)).toEqual({ bread: 12 });
        return;
      }
      expect(stores.sameContainer(box, mate)).toBe(true);
      expect(stores.sameContainer(box, other)).toBe(false);
    }
    const position = mode === "direct" ? box : mate;
    expect(trip).toMatchObject({
      storage: { position },
      take: { item: "bread", count: 3 },
      op: { kind: "open_window", target: { kind: "block", position } },
    });
    expect(stores.stock()).toEqual({ bread: 12 });
  },
);

it("counts a paired chest once from either side, including after reload and split", () => {
  const { s, w, c } = fixture();
  const left = box,
    right = { ...box, x: box.x + 1 };
  const world = {
    ...w,
    baseChests: () => [left, right, other],
    block: () => "chest",
    chestMate: (p: Point) =>
      p.x === left.x ? right : p.x === right.x ? left : undefined,
  };
  const stores = new Stores();
  stores.refresh(s, world, c);
  const win = (n: number) =>
    ({
      id: 1,
      title: "Chest",
      type: "generic_9x6",
      inventoryStart: 54,
      inventoryEnd: 90,
      selectedItem: null,
      slots: Array.from({ length: 90 }, (_, i) =>
        i === 50 ? { name: "bread", count: n } : null,
      ),
    }) as unknown as NonNullable<PlayerBodyObservation["window"]>;
  stores.noteInspection(left, c.dimension, win(7));
  expect(stores.stock()).toEqual({ bread: 7 });
  expect(stores.inspect(c)?.storage.position).toEqual(other);
  stores.noteInspection(right, c.dimension, win(5));
  expect(s.storageMemory).toHaveLength(1);
  const again = new Stores();
  again.refresh(s, world, c);
  expect(again.cacheAt(left, c.dimension)).toEqual({ bread: 5 });
  expect(again.stock()).toEqual({ bread: 5 });
  again.refresh(s, { ...world, chestMate: () => undefined }, c);
  expect(again.cacheAt(left, c.dimension)).toBeUndefined();
  expect(again.inspect(c)?.storage.position).toEqual(left);
});

it.each([
  ["stone", "cobblestone", "cobblestone", false, other],
  ["wheat", "granite", "cobblestone", false, other],
  ["stone", "wheat", "wheat_seeds", false, other],
  ["bread", "bone", "rotten_flesh", false, other],
  ["diorite", "granite", "cobblestone", false, box],
  ["wheat", "cobblestone", "cobblestone", true, box],
  ["wheat", "bread", "cobblestone", false, box],
  ["wheat", "", "cobblestone", false, other],
] as const)(
  "chooses between %s and %s for %s (second full %s)",
  (first, second, item, full, expected) => {
    const { stores, c } = fixture();
    for (const [position, name] of [
      [box, first],
      [other, second],
    ] as const) {
      stores.noteInspection(position, c.dimension, {
        id: 1,
        type: "generic_9x3",
        inventoryStart: 27,
        inventoryEnd: 63,
        selectedItem: null,
        slots: Array.from({ length: 63 }, (_, i) =>
          name && i < (position === other && full ? 27 : 1)
            ? { name, count: 64 }
            : null,
        ),
      } as unknown as NonNullable<PlayerBodyObservation["window"]>);
    }
    expect(stores.unload(c, { [item]: 50 })).toMatchObject({
      storage: { position: expected },
      deposit: { item },
    });
  },
);

it("uses a nearby stack that actually frees a mining slot", async () => {
  const { stores, c, scan } = fixture();
  await scan({ name: "cobblestone", count: 50 });
  await scan(null);
  const bag = { ...c, stock: { cobblestone: 119, gravel: 1 } };
  const plan = () => stores.unload(bag, bag.stock, true, home);
  expect(plan()).toMatchObject({
    storage: { position: other },
    deposit: { item: "cobblestone", count: 64 },
  });
  bag.stock.cobblestone = 55;
  expect(plan()?.deposit).toEqual({ item: "gravel", count: 1 });
  expect(
    stores.unload(bag, bag.stock, true, { ...home, x: 30 }),
  ).toBeUndefined();
});

it("clears spare stacks at a mine while keeping one bow and arrows, tools and ore", async () => {
  const { stores, c, scan } = fixture();
  await scan(null);
  const bag = {
    ...c,
    stock: { arrow: 192, bow: 3, raw_iron: 51, stone_pickaxe: 2 },
  };
  const plan = () => stores.unload(bag, bag.stock, true, home)?.deposit;
  expect(stores.unload(bag, bag.stock, true)).toBeUndefined();
  expect(plan()).toEqual({ item: "arrow", count: 64 });
  bag.stock.arrow = 64;
  expect(plan()).toEqual({ item: "bow", count: 1 });
  bag.stock.bow = 1;
  expect(plan()).toBeUndefined();
});

it.each([
  "stationary",
  "bob",
  "land",
  "timeout",
  "progress",
  "other floor",
  "other group",
  "near",
  "cancelled",
  "take",
  "same level",
  "known",
])(
  "shares failed approaches only between nearby blind checks from the same landing (%s)",
  async (mode) => {
    vi.useFakeTimers();
    const { s, c, w, stores } = fixture();
    const start = { ...home, y: mode === "same level" ? 70 : 18, x: -25 };
    c.position = start;
    const inspection = stores.inspect(c);
    if (!inspection || inspection.op?.kind !== "move_to") throw Error();
    const trip =
      mode === "take"
        ? { ...inspection, take: { item: "iron_pickaxe", count: 1 } }
        : inspection;
    let active = true;
    await stores.run(
      s,
      w,
      trip,
      async () => {
        if (mode === "bob" || mode === "land")
          c.position = { ...start, y: start.y + 1.2, z: start.z + 0.5 };
        if (mode === "progress") c.position = { ...start, y: 22 };
        if (mode === "cancelled") active = false;
        return null;
      },
      () => active,
    );
    if (mode === "bob") c.position = { ...start, z: start.z + 0.1 };
    const extra = {
      ...other,
      ...(mode === "near"
        ? { ...start, x: start.x + 2 }
        : mode === "other floor"
          ? { y: 60 }
          : mode === "other group"
            ? { x: 30 }
            : { y: 71 }),
    };
    w.baseChests = () => [box, extra];
    w.block = () => "chest";
    vi.advanceTimersByTime(30001);
    stores.refresh(s, w, c);
    if (mode === "known") {
      s.storageMemory = [
        {
          position: box,
          dimension: c.dimension,
          stock: { iron_pickaxe: 1 },
          space: {},
          at: Date.now(),
        },
      ];
      expect(stores.fetch(c, ["iron_pickaxe"], 1)?.storage.position).toEqual(
        box,
      );
    } else if (mode === "timeout") {
      expect(stores.inspect(c)).toBeUndefined();
      vi.advanceTimersByTime(30000);
      stores.refresh(s, w, c);
      expect(stores.inspect(c)?.storage.position).toEqual(box);
    } else if (mode === "stationary" || mode === "bob") {
      expect(stores.inspect(c)).toBeUndefined();
      c.position = { ...start, x: start.x + 3 };
      stores.refresh(s, w, c);
      expect(stores.inspect(c)?.storage.position).toEqual(box);
      vi.advanceTimersByTime(30000);
      c.position = start;
      stores.refresh(s, w, c);
      expect(stores.inspect(c)?.storage.position).toEqual(box);
    } else {
      expect(stores.inspect(c)?.storage.position).toEqual(
        mode === "cancelled" ? box : extra,
      );
    }
  },
);
