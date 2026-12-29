import { expect, it, vi, afterEach, onTestFinished } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { prepare } from "../../src/control/expedition.js";
import type { CompanionAgent } from "../../src/player/agent.js";
import { CompanionStore } from "../../src/player/store.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import { offset } from "../../src/control/homestead.js";
import { torchReaches } from "../../src/control/lighting.js";

const origin = { x: 0, y: 70, z: 0 };
const p = offset(origin, 2, 0);
const view = {
  dimension: "overworld",
  self: { equipment: {}, inventory: [] },
  perception: { entities: [], blocks: [], placementCandidates: [] },
} as unknown as PlayerBodyObservation;
afterEach(() => vi.useRealTimers());
function fixture() {
  const s = roomSchema.parse({ landmarks: { home: origin } });
  const stores = new Stores();
  const planner = new Provisioner();
  const c = {
    position: origin,
    dimension: "overworld" as const,
    food: 20,
    health: 20,
    tick: 500,
    day: 1,
    away: true,
    rain: false,
    stock: { torch: 5, bread: 4 },
  };
  const map = new Map([[key(offset(p, 0, -1)), "grass_block"]]);
  const w = {
    block: (q: Point) => map.get(key(q)) ?? "air",
    context: () => c,
    recipe: () => undefined,
    visibleFloor: () => true,
    blockLight: () => 0,
    safeApproach: () => true,
  };
  const next = () => planner.next(s, w, c, view, stores, () => false);
  return { s, stores, planner, c, map, w, next };
}
it("respects reserves and locks but allows lighting during hunger, injury and storms", () => {
  for (const change of ["low", "hungry", "storm", "lock", "reserve"]) {
    const { s, c, w, next } = fixture();
    if (change === "low") c.health = 8;
    if (change === "hungry") c.food = 6;
    if (change === "storm") Object.assign(w, { thunderstorm: () => true });
    if (change === "lock") s.locks = ["place"];
    if (change === "reserve") c.stock.torch = 4;
    if (change === "lock" || change === "reserve")
      expect(next()?.op).not.toMatchObject({ kind: "place", item: "torch" });
    else expect(next()?.op).toMatchObject({ kind: "place", item: "torch" });
  }
});
it("lights a safe dark spot on a rainy night", () => {
  const { c, next } = fixture();
  c.tick = 13500;
  c.rain = true;
  expect(next()?.op).toMatchObject({ kind: "place", item: "torch" });
});
it("rechecks stock, visibility and light just before dispatch", async () => {
  for (const change of ["reserved", "bright", "wall", "cancel"]) {
    const { s, c, w, next, planner, stores } = fixture();
    const plan = next();
    if (!plan) throw Error("expected light plan");
    expect(plan.op).toMatchObject({
      kind: "place",
      item: "torch",
      position: p,
      face: "up",
    });
    if (change === "reserved") c.stock.torch = 4;
    if (change === "bright") w.blockLight = () => 10;
    if (change === "wall") w.visibleFloor = () => false;
    const execute = vi.fn(async () => view);
    await planner.run(plan, s, w, stores, execute, () => change !== "cancel");
    expect(execute).not.toHaveBeenCalled();
  }
});
it.each([false, true])(
  "waits for the actual torch and backs off on a false placement confirmation (%s)",
  async (changed) => {
    vi.useFakeTimers();
    const { s, w, next, planner, stores, map } = fixture();
    const plan = next();
    if (!plan) throw Error("expected light plan");
    const task = planner.run(
      plan,
      s,
      w,
      stores,
      async () => {
        if (changed) {
          setTimeout(() => {
            map.set(key(p), "torch");
          }, 200);
        }
        return view;
      },
      () => true,
    );
    // Inventory reconciliation (1 s) and the block recheck (0.8 s)
    // both run on this fake clock when no inventory packet arrives.
    await vi.advanceTimersByTimeAsync(1900);
    await task;
    // Simulate a new hole in coverage. A failed attempt has a longer delay.
    map.delete(key(p));
    w.blockLight = () => 0;
    await vi.advanceTimersByTimeAsync(21000);
    const op = next()?.op;
    expect(op?.kind === "place" && op.item === "torch").toBe(changed);
  },
);
it("does not duplicate a torch on stale light and rechecks walls and removal", async () => {
  vi.useFakeTimers();
  const { s, w, next, planner, stores, map, c } = fixture();
  const plan = next();
  if (!plan) throw Error("expected light plan");
  const placing = planner.run(
    plan,
    s,
    w,
    stores,
    async () => {
      map.set(key(p), "torch");
      return view;
    },
    () => true,
  );
  await vi.advanceTimersByTimeAsync(1000);
  await placing;
  expect(s.expedition?.uncertain).toBe(1);
  const q = offset(p, 7, 0);
  map.set(key(offset(q, 0, -1)), "grass_block");
  c.position = offset(q, -2, 0);
  await vi.advanceTimersByTimeAsync(21000);
  expect(next()?.op).not.toMatchObject({ item: "torch" });
  expect(torchReaches(w, p, offset(p, 13, 0))).toBe(true);
  expect(torchReaches(w, p, offset(p, 14, 0))).toBe(false);
  const wall = key(offset(p, 3, 0));
  map.set(wall, "stone");
  expect(torchReaches(w, p, q)).toBe(false);
  expect(torchReaches(w, p, offset(q, 0, 0, 1))).toBe(true);
  await vi.advanceTimersByTimeAsync(21000);
  expect(next()?.op).toMatchObject({ item: "torch", position: q });
  map.delete(wall);
  map.delete(key(p));
  expect(torchReaches(w, p, q)).toBe(false);
});

it("does not consume a light placement during the maintenance preview", () => {
  const { next } = fixture();
  for (let pass = 0; pass < 2; pass++)
    expect(next()?.op).toMatchObject({
      kind: "place",
      item: "torch",
      position: p,
    });
});

function routeFixture() {
  const { c, w, map } = fixture();
  const s = roomSchema.parse({});
  const store = CompanionStore.open(":memory:");
  onTestFinished(() => store.close());
  const light = new Map<string, number | null>();
  const world = {
    ...w,
    context: () => ({ ...c, stock: { ...c.stock } }),
    blockLight: (q: Point) => {
      const value = light.get(key(q));
      return value === undefined ? 0 : value;
    },
  };
  map.set(key(offset(origin, 0, -1)), "stone");
  map.set(key(offset(p, 0, -1)), "stone");
  const start = () => {
    store.writeRoom(s);
    const room = new ControlRoom(store, world, {
      consult: vi.fn<CompanionAgent["consult"]>(),
      status: vi.fn<CompanionAgent["status"]>(),
    });
    return () => {
      const nav = room.navigation(c.dimension);
      if (!nav) throw Error("missing navigation policy");
      return nav;
    };
  };
  const state = () => roomSchema.parse(store.readRoom());
  return { c, s, map, w: world, light, start, state };
}

it("lights a dark route without a home and requires two known dark cells", () => {
  const { c, map, w, light, start } = routeFixture();
  const nav = start();
  for (const floor of ["stone", "deepslate"]) {
    map.set(key(offset(p, 0, -1)), floor);
    expect(nav().canLight(p)).toBe(true);
  }
  for (const q of [origin, p]) {
    for (const value of [1, null]) {
      light.set(key(q), value);
      expect(nav().canLight(p)).toBe(false);
    }
    light.delete(key(q));
  }
  expect(nav().canLight(p)).toBe(true);
  c.stock.torch = 4;
  expect(nav().canLight(p)).toBe(false);
  c.stock.torch = 5;
  w.visibleFloor = () => false;
  expect(nav().canLight(p)).toBe(false);
  w.visibleFloor = () => true;
  map.set(key(p), "chest");
  expect(nav().canLight(p)).toBe(false);
});

it.each(["place", "equip", "zone", "floor", "repair"] as const)(
  "leaves a restricted route alone (%s)",
  (restriction) => {
    const { s, c, start } = routeFixture();
    const { dimension } = c;
    if (restriction === "place" || restriction === "equip")
      s.locks = [restriction];
    else if (restriction === "repair")
      s.repairs.push({
        position: offset(p, 1, 0),
        dimension,
        item: "stone_bricks",
        evidence: "design",
        at: Date.now(),
      });
    else {
      const q = restriction === "floor" ? offset(p, 0, -1) : p;
      s.zones.push({ id: 1, dimension, kind: "facility", a: q, b: q });
    }
    const nav = start();
    expect(nav().canLight(p)).toBe(false);
  },
);

it("keeps four unreserved torches in addition to a supply order", () => {
  const { s, c, start } = routeFixture();
  s.jobs.push({
    id: 1,
    dimension: c.dimension,
    title: "supply",
    priority: 50,
    schedule: { when: "now" },
    intent: { kind: "supply", item: "torch", count: 1 },
    deadline: null,
    goal: "",
    status: "queued",
    next: 0,
    cursor: 0,
    tries: 0,
    phase: "",
    approved: [],
    cycles: 0,
    matched: 0,
    start: 0,
    urgent: false,
    triggered: false,
    skipped: [],
  });
  const nav = start();
  expect(nav().stock("torch")).toBe(4);
  expect(nav().canLight(p)).toBe(false);
  c.stock.torch++;
  expect(nav().canLight(p)).toBe(true);
});

it("counts a delayed inventory update once and checks real torch coverage on the next leg", async () => {
  vi.useFakeTimers();
  const { s, c, map, start, state } = routeFixture();
  c.stock.torch = 12;
  prepare(s, c, Date.now());
  const nav = start();
  const policy = nav();
  expect(policy.canLight(p)).toBe(true);
  map.set(key(p), "torch");
  const placed = policy.lit(p, () => true);
  setTimeout(() => {
    c.stock.torch--;
  }, 200);
  await vi.advanceTimersByTimeAsync(1200);
  await placed;
  expect(state().expedition).toMatchObject({ used: 1, uncertain: 0 });

  // The light map stays at zero, including after walking to another cell.
  const q = offset(p, 8, 0);
  c.position = offset(q, -2, 0);
  for (const at of [q, c.position])
    map.set(key(offset(at, 0, -1)), "deepslate");
  expect(nav().canLight(q)).toBe(false);
  const wall = key(offset(p, 3, 0));
  map.set(wall, "stone");
  expect(nav().canLight(q)).toBe(true);
  map.delete(wall);
  expect(nav().canLight(q)).toBe(false);
  map.delete(key(p));
  expect(nav().canLight(q)).toBe(true);
  expect(state().expedition?.used).toBe(1);
});
