import { expect, it, vi, afterEach } from "vitest";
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
