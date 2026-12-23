import { expect, it } from "vitest";
import { supportsPlayer, escapeStep } from "../../src/control/escape.js";
import { roomSchema } from "../../src/control/model.js";
import { initial } from "../../src/control/outcomes.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { World, Context } from "../../src/control/planning.js";
function shaft() {
  const s = roomSchema.parse({}),
    dimension = "overworld",
    origin = { x: 0, y: 0, z: 0 };
  s.experience = initial(dimension, 1);
  s.experience.depart = 2;
  s.experience.passage = { origin, dx: 1, dz: 0, at: 3 };
  const c = {
    dimension,
    health: 20,
    position: { x: 6.5, y: -2, z: 0.5 },
    stock: { raw_iron: 2, stone_pickaxe: 1 },
  } as unknown as Context;
  const patches = new Map<string, string>();
  const w = {
    block: (q: Point) =>
      patches.get(key(q)) ??
      (q.z === 0 &&
      q.x <= 6 &&
      q.y < 2 &&
      (q.y >= 0 || (q.x === 6 && q.y >= -2))
        ? "air"
        : "stone"),
    visibleFloor: () => true,
    safeApproach: () => true,
    blockLight: () => 6,
  } as unknown as World;
  return { s, c, w, patches };
}
it("retains the supporting column and passage floor before and after walking", () => {
  const { s, c, w } = shaft();
  c.position = { x: 6.02, y: 0, z: 0.5 };
  for (const x of [1, 5, 6])
    expect(supportsPlayer(w, c, s, { x, y: -1, z: 0 })).toBe(true);
  expect(supportsPlayer(w, c, s, { x: 5, y: 0, z: 1 })).toBe(false);
});
it("protects a mined passage floor beyond the first return leg after reload", () => {
  const { s, c, w } = shaft();
  if (!s.experience?.passage) throw Error();
  s.experience.passage.walkedTo = 22;
  c.position = { x: 22.5, y: 0, z: 0.5 };
  const saved = roomSchema.parse(s);
  expect(supportsPlayer(w, c, saved, { x: 20, y: -1, z: 0 })).toBe(true);
  expect(supportsPlayer(w, c, saved, { x: 20, y: -1, z: 1 })).toBe(false);
});

it("uses a visible single notch and two uphill steps after reconnect", () => {
  const { s, c, w, patches } = shaft();
  const step = () =>
    escapeStep(roomSchema.parse(s), w, c, () => false, "stone_pickaxe");
  const notch = { x: 5, y: -1, z: 0 };
  expect(step()?.op).toEqual({ kind: "dig", position: notch });
  patches.set(key(notch), "air");
  expect(step()?.op).toMatchObject({
    kind: "move_to",
    position: { x: 5.5, y: -1, z: 0.5 },
  });
  c.position = notch;
  expect(step()?.op).toMatchObject({
    kind: "move_to",
    position: { x: 4.5, y: 0, z: 0.5 },
  });
});
it("refuses cavities, fluids, low headroom, darkness, threats, protection or loss of sight", () => {
  const { s, c, w, patches } = shaft();
  const step = () => escapeStep(s, w, c, () => false, "stone_pickaxe");
  for (const [p, b] of [
    ["5,-1,1", "lava"],
    ["5,-1,-1", "air"],
    ["6,0,0", "stone"],
    ["5,-2,0", "water"],
  ] as const) {
    patches.set(p, b);
    expect(step()).toBeUndefined();
    patches.clear();
  }
  expect(
    escapeStep(s, w, c, (p) => p.x === 5, "stone_pickaxe"),
  ).toBeUndefined();
  w.blockLight = () => 0;
  expect(step()?.op?.kind).toBe("dig");
  w.blockLight = () => 7;
  w.safeApproach = () => false;
  expect(step()?.op?.kind).toBe("dig");
  w.safeApproach = () => true;
  w.visibleFloor = () => false;
  expect(step()).toBeUndefined();
});
