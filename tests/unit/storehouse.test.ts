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
  self: { equipment: {}, inventory: [] },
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
  "night",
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
  if (change === "night") c.tick = 12550;
  if (change === "reserved") c.stock.cobblestone = 32;
  const execute = vi.fn(async () => view);
  await planner.run(action, s, w, stores, execute, () => change !== "stopped");
  expect(execute).not.toHaveBeenCalled();
  expect(s.extraChests).toBeUndefined();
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
