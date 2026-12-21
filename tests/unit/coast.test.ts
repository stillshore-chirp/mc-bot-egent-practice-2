import { expect, it } from "vitest";
import type { Point } from "../../src/minecraft/survey.js";
import type { World } from "../../src/control/planning.js";
import { coastLeg, diagonalExit, passageLeg } from "../../src/control/coast.js";

const from = { x: 0, y: 70, z: 0 };
const home = { x: 49, y: 75, z: 94 };
const land = { x: 33, y: 70, z: 33 };
const allowed = () => false;
function shore(extra: (q: Point) => string | undefined = () => undefined) {
  return {
    safeApproach: () => true,
    block: (q: Point) =>
      extra(q) ??
      (q.y !== 69
        ? "air"
        : (q.x === 0 && q.z === 0) || (q.x === 33 && q.z === 33)
          ? "sand"
          : "water"),
  } as Pick<World, "block" | "safeApproach">;
}
it("returns along a connected dry detour before considering a diagonal crossing", () => {
  const step = coastLeg(
    shore((q) =>
      q.y === 69 && q.x === 0 && q.z >= 0 && q.z <= 21
        ? "grass_block"
        : undefined,
    ),
    from,
    home,
    allowed,
  );
  expect(step?.phase).toContain("陸路");
  expect(step).toMatchObject({ timberWater: [] });
});
it("divides the confirmed diagonal into short surface legs and stops on land", () => {
  const w = shore(),
    line = { start: from, land };
  expect(coastLeg(w, from, home, allowed)).toMatchObject({ passage: line });
  let pos = from;
  for (let i = 0; i < 9; i++) {
    const next = passageLeg(w, pos, line, allowed);
    expect(next?.guardSwim()).toBe(true);
    if (!next) throw Error("missing segment");
    expect(Math.hypot(next.swim.x - pos.x, next.swim.z - pos.z)).toBeLessThan(
      6,
    );
    pos = next.swim;
  }
  expect(pos).toEqual(land);
  expect(passageLeg(w, pos, line, allowed)).toBeUndefined();
});
it("rejects missing cells, a protected last corner, a changed bank or a displaced swimmer", () => {
  const w = shore(),
    line = { start: from, land };
  expect(
    coastLeg(w, from, home, (q) => q.x === 32 && q.z === 33),
  ).toBeUndefined();
  expect(passageLeg(w, { ...from, x: 2 }, line, allowed)).toBeUndefined();
  const leg = passageLeg(w, from, line, allowed);
  const known = w.block;
  w.block = (q) => (q.x === 18 && q.z === 18 ? null : known(q));
  expect(leg?.guardSwim()).toBe(false);
  expect(coastLeg(w, from, home, allowed)).toBeUndefined();
  w.block = (q) => (q.x === 33 && q.y === 69 ? "lava" : known(q));
  expect(leg?.guardSwim()).toBe(false);
  w.block = known;
  w.safeApproach = () => false;
  expect(leg?.guardSwim()).toBe(false);
});

it("checks the flanks as well as the far corner of a diagonal escape", () => {
  const w = shore((q) =>
    q.x === 0 && q.z === 0 && q.y === 69 ? "water" : undefined,
  );
  const wet = { ...from, y: 69.2 };
  expect(diagonalExit(w, wet, allowed)?.swim).toEqual({ x: 4, y: 69, z: 4 });
  expect(diagonalExit(w, wet, (q) => q.x === 1 && q.z === 2)).toBeUndefined();
  expect(diagonalExit(w, wet, (q) => q.x === 5 && q.z === 5)).toBeUndefined();
});
