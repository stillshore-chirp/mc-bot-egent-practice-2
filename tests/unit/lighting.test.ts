import { expect, it } from "vitest";
import { key, type Point } from "../../src/minecraft/survey.js";
import { offset } from "../../src/control/homestead.js";
import { canLight, lightStep } from "../../src/control/lighting.js";
import { roomSchema } from "../../src/control/model.js";

const home = { x: 0, y: 64, z: 0 };
const spot = offset(home, 2, 0);
const under = offset(spot, 0, -1);
function site() {
  const s = roomSchema.parse({ landmarks: { home } });
  const c = {
    position: home,
    dimension: "overworld" as const,
    food: 20,
    health: 20,
    tick: 6000,
    day: 1,
    away: true,
    stock: { torch: 7 },
    rain: false,
  };
  const terrain = new Map([[key(under), "oak_planks"]]);
  const w = {
    block: (p: Point) => terrain.get(key(p)) ?? "air",
    blockLight: (_: Point): number | null => 0,
    visibleFloor: () => true,
    recipe: () => undefined,
    context: () => c,
    safeApproach: () => true,
  };
  return { s, w, c, terrain };
}

it.each([
  "air",
  "farmland",
  "dirt_path",
  "oak_slab",
  "oak_stairs",
  "glass",
  "water",
  "oak_leaves",
])("does not assume %s is an exposed solid floor", (n) => {
  const { s, w, c, terrain } = site();
  terrain.set(key(under), n);
  expect(canLight(s, w, c, spot)).toBe(false);
});
it("respects visibility, light updates, exits, headroom, queued repairs and both levels of a protected floor", () => {
  const { s, w, c, terrain } = site();
  const check = () => canLight(s, w, c, spot);
  expect(check()).toBe(true);
  for (const light of [null, 1, 14])
    expect(canLight(s, { ...w, blockLight: () => light }, c, spot)).toBe(false);
  expect(canLight(s, { ...w, visibleFloor: () => false }, c, spot)).toBe(false);
  for (const [p, n] of [
    [offset(spot, 1, 0), "oak_door"],
    [offset(spot), "stone"],
    [offset(under, 1, 0), "farmland"],
    [spot, "poppy"],
  ] as const) {
    terrain.set(key(p), n);
    expect(check()).toBe(false);
    terrain.delete(key(p));
  }
  for (const p of [under, spot]) {
    s.zones = [{ id: 1, kind: "protect", dimension: c.dimension, a: p, b: p }];
    expect(check()).toBe(false);
  }
  s.zones = [];
  s.repairs = [
    {
      position: under,
      evidence: "yard",
      dimension: c.dimension,
      item: "dirt",
      at: 1,
    },
  ];
  expect(check()).toBe(false);
});
it("prefers a sheltered floor, leaves lit floors alone and rechecks safety after dusk", () => {
  const { s, w, c, terrain } = site();
  const plan = (local = false) =>
    lightStep(
      s,
      w,
      c,
      () => false,
      () => true,
      local,
    );
  const inside = offset(home, -3, 0);
  const far = offset(home, 5, 0);
  for (const p of [far, inside])
    terrain.set(key(offset(p, 0, -1)), "grass_block");
  terrain.set(key(offset(inside, 0, 3)), "oak_planks");
  expect(plan()?.op).toEqual({
    kind: "place",
    position: inside,
    face: "up",
    item: "torch",
  });
  w.blockLight = (p) => (p.x === 5 ? 0 : 10);
  expect(plan(true)).toBeUndefined();
  expect(plan()?.op?.kind).toBe("move_to");
  c.tick = 11700;
  expect(plan()?.op?.kind).toBe("move_to");
  c.tick = 200;
  s.locks = ["move_to"];
  expect(plan()).toBeUndefined();
  s.locks = [];
  w.safeApproach = () => false;
  expect(plan()?.op?.kind).toBe("move_to");
});
