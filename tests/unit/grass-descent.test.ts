import { it, expect } from "vitest";
import { leaveContestedStair } from "../../src/control/prospect.js";
import { grassDescent } from "../../src/control/grass-descent.js";
import type { Context, World } from "../../src/control/planning.js";
import { key, type Point } from "../../src/minecraft/survey.js";

const home = { x: 0, y: 70, z: 0 };
const origin = { ...home, x: 20 };
const axis = { origin, dx: 1, dz: 0 };
function fixture() {
  const cells = new Map<string, string>();
  const w = {
    block: (p: Point) =>
      cells.get(key(p)) ??
      (p.y > 69
        ? "air"
        : p.y === 69
          ? "grass_block"
          : p.y === 68
            ? "dirt"
            : "stone"),
  } as World;
  const c = { position: { x: 20.5, y: 70, z: 0.5 } } as Context;
  const cut = (start = false, reject: (p: Point) => boolean = () => false) =>
    grassDescent(w, c, home, origin, reject, start ? axis : undefined);
  return { cut, c, cells };
}
it("opens each tread from the side, clears return headroom and never digs the player's support", () => {
  const { cut, c, cells } = fixture();
  let started = false;
  const depths = [];
  for (let i = 0; i < 24; i++) {
    const action = cut(started);
    if (!action) throw Error("lost stair");
    started = true;
    expect(action.axis).toEqual(axis);
    expect(action.p.x).toBe(Math.floor(c.position.x) + 1);
    if (action.kind === "dig") {
      cells.set(key(action.p), "air");
    } else {
      expect(action.p.y).toBe(c.position.y - 1);
      for (let h = 0; h < 3; h++)
        expect(
          cells.get(key({ ...action.p, y: action.p.y + h })) ?? "air",
        ).toBe("air");
      depths.push(action.p.y);
      Object.assign(c.position, { x: action.p.x + 0.5, y: action.p.y });
      if (depths.length === 5) break;
    }
  }
  expect(depths).toEqual([69, 68, 67, 66, 65]);
});
it("requires a remote visited surface and a permitted intact landing", () => {
  const { cut, c, cells } = fixture();
  expect(cut(false, () => true)).toBeUndefined();
  expect(cut(false, (p) => p.x === 21)?.p.x).not.toBe(21);
  expect(cut(true, (p) => p.y === 68)).toBeUndefined();
  for (const name of [
    "farmland",
    "iron_block",
    "dirt_path",
    "water",
    "oak_planks",
  ]) {
    cells.set(key({ x: 21, y: 69, z: 0 }), name);
    expect(cut(true)).toBeUndefined();
  }
  cells.clear();
  cells.set(key({ x: 21, y: 68, z: 0 }), "air");
  expect(cut(true)).toBeUndefined();
  cells.clear();
  cells.set(key({ x: 21, y: 70, z: 0 }), "wheat");
  expect(cut(true)).toBeUndefined();
  cells.clear();
  Object.assign(c.position, { x: 20.7 });
  expect(cut(true)).toMatchObject({ kind: "dig", p: { x: 21, y: 69, z: 0 } });
  Object.assign(c.position, { x: 20.701 });
  expect(cut(true)).toBeUndefined();
  Object.assign(c.position, { x: 20.9 });
  expect(cut(true)).toBeUndefined();
  Object.assign(c.position, { x: 4.5 });
  expect(cut()).toBeUndefined();
  expect(cut(true)).toBeUndefined();
});

it("reconstructs an ascent away from the contact without cutting through the steps", () => {
  const { cells, cut, c } = fixture();
  for (let i = 0; i < 24 && c.position.y > 65; i++) {
    const a = cut(i > 0);
    if (!a) throw Error("lost stair");
    if (a.kind === "dig") cells.set(key(a.p), "air");
    else Object.assign(c.position, { x: a.p.x + 0.5, y: a.p.y });
  }
  const w = {
    block: (p: Point) => cells.get(key(p)) ?? (p.y >= 70 ? "air" : "stone"),
  };
  const spider = { x: 29.5, y: 65, z: 0.5 };
  const exit = (threats: Point[], blocked = (p: Point) => p.y < 0) =>
    leaveContestedStair(w, c.position, threats, blocked);
  const result = exit([spider]);
  expect(result?.y).toBe(70);
  expect(result?.x).toBeLessThanOrEqual(16);
  expect(exit([])).toBeUndefined();
  expect(exit([spider, origin])).toBeUndefined();
  expect(exit([spider], (p) => p.x === 24)).toBeUndefined();
  for (const obstacle of ["stone", "fire", "lava"]) {
    cells.set(key({ x: 24, y: 67, z: 0 }), obstacle);
    expect(exit([spider])).toBeUndefined();
  }
});
