import { expect, it, vi, afterEach } from "vitest";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import { offset } from "../../src/control/homestead.js";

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
it("keeps four torches and skips lighting under low health, hunger, storm or a placement lock", () => {
  for (const change of ["low", "hungry", "storm", "lock", "reserve", "night"]) {
    const { s, c, w, next } = fixture();
    if (change === "low") c.health = 8;
    if (change === "hungry") c.food = 6;
    if (change === "storm") Object.assign(w, { thunderstorm: () => true });
    if (change === "lock") s.locks = ["place"];
    if (change === "reserve") c.stock.torch = 4;
    if (change === "night") c.tick = 13500;
    expect(next()?.op).not.toMatchObject({ kind: "place", item: "torch" });
  }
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
  "waits for delayed light and backs off on a false placement confirmation (%s)",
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
          map.set(key(p), "torch");
          setTimeout(() => {
            w.blockLight = () => 14;
          }, 200);
        }
        return view;
      },
      () => true,
    );
    await vi.advanceTimersByTimeAsync(1000);
    await task;
    // Simulate a new hole in coverage. A failed attempt has a longer delay.
    map.delete(key(p));
    w.blockLight = () => 0;
    await vi.advanceTimersByTimeAsync(21000);
    const op = next()?.op;
    expect(op?.kind === "place" && op.item === "torch").toBe(changed);
  },
);
