import { expect, it, vi } from "vitest";
import { roomSchema } from "../../src/control/model.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import { canStore, storageSite } from "../../src/control/storehouse.js";
import { offset } from "../../src/control/homestead.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";

const home = { x: 0, y: 70, z: 0 };
const p = offset(home, 2, 0);
const view = {
  dimension: "overworld",
  perception: { entities: [], blocks: [], placementCandidates: [] },
  self: {
    equipment: {},
    inventory: Array.from({ length: 34 }, (_, i) => ({
      slot: 9 + i,
      name: "stone",
      count: 64,
    })),
  },
} as unknown as PlayerBodyObservation;
function fixture() {
  const s = roomSchema.parse({ landmarks: { home } });
  const map = new Map<string, string>();
  const stores = new Stores();
  const planner = new Provisioner();
  const c = {
    position: home,
    dimension: "overworld" as const,
    food: 20,
    health: 20,
    tick: 500,
    day: 1,
    away: true,
    rain: false,
    stock: { cobblestone: 48, chest: 1 },
  };
  const w = {
    context: () => c,
    block: (q: Point) =>
      map.get(key(q)) ??
      (q.y === 69 || (q.x === 3 && q.z === 0 && (q.y === 70 || q.y === 71))
        ? "stone"
        : "air"),
    safeApproach: () => true,
    baseChests: (): Point[] => [],
    recipe: () => undefined,
  };
  const next = () => planner.next(s, w, c, view, stores, () => false);
  return { c, w, s, map, stores, planner, next };
}
it.each([
  "oak_door",
  "chest",
  "white_bed",
  "barrel",
  "crafting_table",
  "ladder",
  "oak_fence_gate",
  "furnace",
])("avoids blocking %s", (name) => {
  const { w, c, s, map } = fixture();
  expect(storageSite(s, w, c, home, () => false)).toEqual(p);
  map.set(key(offset(p, 0, 0, -1)), name);
  expect(canStore(s, w, c, p)).toBe(false);
});
it.each([
  "ceiling",
  "path",
  "water",
  "lock",
  "protected",
  "risk",
  "reserved",
  "stopped",
])("rechecks %s after choosing the site", async (change) => {
  const { w, c, s, map, next, planner, stores } = fixture();
  const action = next();
  if (!action) throw Error("missing plan");
  expect(action.op).toMatchObject({
    kind: "place",
    item: "chest",
    position: p,
  });
  if (change === "ceiling") map.set(key(offset(p)), "oak_planks");
  if (change === "path") map.set(key(offset(p, 0, -1)), "dirt_path");
  if (change === "water") map.set(key(offset(p, -1, -1)), "water");
  if (change === "lock") s.locks = ["place"];
  if (change === "protected")
    s.zones = [{ id: 1, dimension: c.dimension, kind: "protect", a: p, b: p }];
  if (change === "risk") w.safeApproach = () => false;
  if (change === "reserved") c.stock.cobblestone = 32;
  const execute = vi.fn(async () => view);
  await planner.run(action, s, w, stores, execute, () => change !== "stopped");
  expect(execute).toHaveBeenCalledTimes(change === "risk" ? 1 : 0);
  expect(s.extraChests).toBeUndefined();
});
it("dispatches a safe placement after nightfall and rain begin", async () => {
  const { w, c, s, next, planner, stores } = fixture();
  const action = next();
  if (!action) throw Error("missing plan");
  c.tick = 16000;
  c.rain = true;
  const execute = vi.fn(async () => view);
  await planner.run(action, s, w, stores, execute, () => true);
  expect(execute).toHaveBeenCalledTimes(1);
});
it("keeps the new container discoverable after reopening the room and does not place another while unverified", async () => {
  const { w, c, s, map, next, planner, stores } = fixture();
  const plan = next();
  if (!plan) throw Error("missing plan");
  await planner.run(
    plan,
    s,
    w,
    stores,
    async () => {
      map.set(key(p), "chest");
      return view;
    },
    () => true,
  );
  expect(next()?.op).toMatchObject({
    kind: "open_window",
    target: { position: p },
  });
  const saved = roomSchema.parse(JSON.parse(JSON.stringify(s)));
  const fresh = new Stores();
  fresh.refresh(saved, w, c);
  expect(fresh.inspect(c)?.storage.position).toEqual(p);
  expect(fresh.shortage(saved, w, c, c.stock)).toBeUndefined();
});
it("does not record a phantom chest and backs off when the target is still air", async () => {
  const { w, s, next, planner, stores } = fixture();
  const action = next();
  if (!action) throw Error("missing plan");
  await planner.run(
    action,
    s,
    w,
    stores,
    async () => view,
    () => true,
  );
  expect(s.extraChests).toBeUndefined();
  expect(next()?.op).not.toMatchObject({ kind: "place", item: "chest" });
});
it.each([
  ["ready", "craft"],
  ["near table", "move_to"],
  ["unsafe table", "move_to"],
  ["far table", "collect_item"],
  ["move disabled", "blocked"],
  ["missing plank", "collect_item"],
  ["full stock reserved", "collect_item"],
  ["craft disabled", "collect_item"],
  ["unsafe site", "craft"],
  ["low health", "craft"],
  ["no table", "collect_item"],
])(
  "orders storage and a distant torch after a full inspection (%s)",
  async (change, expected) => {
    const { c, s, w, map, stores, planner } = fixture();
    const old = offset(home, -2, 0, 0);
    map.set(key(old), "chest");
    const table = offset(
      home,
      0,
      0,
      change === "far table"
        ? 8
        : ["near table", "unsafe table", "move disabled"].includes(change)
          ? 3
          : 2,
    );
    if (change !== "no table") map.set(key(table), "crafting_table");
    if (change === "move disabled") s.locks = ["move_to"];
    const planks = change === "missing plank" ? 7 : 8;
    const ctx = {
      ...c,
      stock: {
        cobblestone: change === "full stock reserved" ? 32 : 48,
        oak_planks: planks,
      },
    };
    if (change === "craft disabled") s.locks = ["craft"];
    if (change === "low health") ctx.health = 13;
    const world = {
      ...w,
      context: () => ctx,
      baseChests: () => [old],
      safeApproach: (q: Point) =>
        (change !== "unsafe site" || key(q) === key(old)) &&
        (change !== "unsafe table" || q.z < 3),
      recipe: (name: string) =>
        name === "chest"
          ? {
              input: { oak_planks: 8 },
              count: 1,
              missing: 8 - planks,
              table: true,
            }
          : undefined,
    };
    const seen = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 33,
              position: { ...home, x: 12, dimension: c.dimension },
              distance: 12,
              droppedItem: { name: "torch", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    stores.refresh(s, world, ctx);
    const visit = stores.inspect(ctx);
    if (!visit) throw Error("no inspection");
    await stores.run(
      s,
      world,
      visit,
      async () =>
        ({
          ...view,
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            inventoryStart: 27,
            inventoryEnd: 63,
            selectedItem: null,
            slots: Array.from({ length: 63 }, (_, i) =>
              i < 27 ? { name: "stone", count: 64 } : null,
            ),
          },
        }) as unknown as PlayerBodyObservation,
      () => true,
    );
    const choice = planner.next(s, world, ctx, seen, stores, () => false);
    if (expected === "blocked") {
      expect(choice?.op).toBeUndefined();
      return;
    }
    expect(choice?.op).toMatchObject(
      expected === "craft"
        ? { kind: "craft", item: "chest" }
        : expected === "move_to"
          ? { kind: "move_to", position: { x: 0.5, y: 70, z: 3.5 } }
          : { kind: "collect_item", entityId: 33 },
    );
  },
);

it("uses a clear home wall beyond the full chest's immediate neighbourhood", () => {
  const { s, w, c, map } = fixture();
  const anchor = offset(home, -6, 0, 0);
  map.set(key(anchor), "chest");
  expect(storageSite(s, w, c, anchor, () => false)).toEqual(p);
  expect(storageSite(s, w, c, anchor, () => true)).toBeUndefined();
  map.set(key(offset(p, 0, 0, -1)), "oak_door");
  expect(storageSite(s, w, c, anchor, () => false)).not.toEqual(p);
});

it.each([-1, 0, 1])("finds another wall on a terrace at height %+i", (dy) => {
  const { s, w, c } = fixture();
  const floor = home.y + dy;
  const terrain = {
    ...w,
    block: (q: Point) =>
      q.y === floor - 1 ||
      (q.x === 14 && q.z === 0 && (q.y === floor || q.y === floor + 1))
        ? "stone"
        : "air",
  };
  const wall = offset(home, 13, dy, 0);
  expect(storageSite(s, terrain, c, home, () => false)).toEqual(wall);
  expect(canStore(s, terrain, c, offset(home, 25, dy, 0))).toBe(false);
});

it("tries another wall while the failed chest position is cooling down", async () => {
  const clock = vi.spyOn(Date, "now");
  try {
    const { w, s, map, next, planner, stores } = fixture();
    const first = next();
    if (!first) throw Error("missing plan");
    await planner.run(
      first,
      s,
      w,
      stores,
      async () => view,
      () => true,
    );
    expect(next()?.op?.kind).not.toBe("place");
    map.set(key(offset(home, -3, 0)), "stone");
    map.set(key(offset(home, -3, 1)), "stone");
    clock.mockReturnValue(Date.now() + 6000);
    const second = next();
    expect(second?.op?.kind).toBe("place");
    if (second?.op?.kind !== "place") throw Error("missing alternative");
    const dest = second.op.position;
    expect(dest).not.toEqual(p);
    await planner.run(
      second,
      s,
      w,
      stores,
      async () => {
        map.set(key(dest), "chest");
        return view;
      },
      () => true,
    );
    expect(s.extraChests?.map((x) => x.position)).toEqual([dest]);
  } finally {
    clock.mockRestore();
  }
});

it("walks to the open aisle when the supporting face is hidden at close range", () => {
  const { s, w, c, planner, stores } = fixture();
  const world = { ...w, visibleFloor: () => false };
  const action = planner.next(s, world, c, view, stores, () => false);
  expect(action?.op).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 70, z: 0.5 },
    range: 0.45,
  });
  c.position = { x: 1.5, y: 70, z: 0.5 };
  expect(
    planner.next(
      s,
      { ...world, visibleFloor: () => true },
      c,
      view,
      stores,
      () => false,
    )?.op,
  ).toMatchObject({ kind: "place", item: "chest", position: p });
});

it("uses the full 24-block home radius for placement and revalidation", () => {
  const { s, w, c } = fixture();
  const terrain = {
    ...w,
    block: (q: Point) =>
      q.y === 69 || (q.x === 25 && q.z === 0 && (q.y === 70 || q.y === 71))
        ? "stone"
        : "air",
  };
  expect(storageSite(s, terrain, c, home, () => false)).toEqual(
    offset(home, 24, 0),
  );
  expect(canStore(s, terrain, c, offset(home, 24, 0))).toBe(true);
  const beyond = {
    ...terrain,
    block: (q: Point) => terrain.block(offset(q, -1, 0)),
  };
  expect(canStore(s, beyond, c, offset(home, 25, 0))).toBe(false);
  expect(storageSite(s, beyond, c, home, () => false)).toBeUndefined();
});
