import { it, expect } from "vitest";
import { leaveContestedStair } from "../../src/control/prospect.js";
import { stairPick } from "../../src/control/provision.js";
import { supportsPlayer } from "../../src/control/escape.js";
import { roomSchema } from "../../src/control/model.js";
import { grassDescent, treadOverlap } from "../../src/control/grass-descent.js";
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
  return { cut, c, cells, w };
}
it("keeps lowering the same exposed staircase below a high base until the iron level", () => {
  const { cells, w, c } = fixture();
  const high = { ...home, y: 80 };
  for (const y of [26, 25, 17, 16]) {
    const x = 20 + origin.y - y;
    c.position = { x: x + 0.5, y, z: 0.5 };
    for (let dy = 0; dy < 4; dy++)
      cells.set(key({ x, y: y + dy, z: 0 }), "air");
    const step = grassDescent(w, c, high, origin, () => false, axis);
    if (y === 16) expect(step).toBeUndefined();
    else expect(step).toMatchObject({ kind: "dig" });
  }
});

it("opens each tread from the side, clears return headroom and never digs the player's support", () => {
  const { cut, c, cells, w } = fixture();
  let started = false;
  const depths = [];
  for (let i = 0; i < 24; i++) {
    const action = cut(started);
    if (!action) throw Error("lost stair");
    started = true;
    expect(action.axis).toEqual(axis);
    expect(action.p.x).toBe(Math.floor(c.position.x) + 1);
    if (action.kind === "dig") {
      if (action.p.y === c.position.y + 2)
        expect(w.block({ ...action.p, y: action.p.y - 1 })).toBe("air");
      cells.set(key(action.p), "air");
    } else {
      expect(action.p.y).toBe(c.position.y - 1);
      const upper = { x: Math.floor(c.position.x), y: c.position.y, z: 0 };
      for (const column of [upper, action.p]) {
        for (let y = upper.y; y <= upper.y + 2; y++)
          expect(w.block({ ...column, y })).toBe("air");
        expect(w.block({ ...column, y: column.y - 1 })).toMatch(
          /^(grass_block|dirt|stone)$/u,
        );
      }
      expect(w.block(action.p)).toBe("air");
      depths.push(action.p.y);
      Object.assign(c.position, { x: action.p.x + 0.5, y: action.p.y });
      if (depths.length === 5) break;
    }
  }
  expect(depths).toEqual([69, 68, 67, 66, 65]);
});

it("keeps an adequate held pick, switches for harder ores and skips unavailable tools", () => {
  const available = (n: string) =>
    ["stone_pickaxe", "iron_pickaxe"].includes(n);
  expect(
    stairPick("copper_ore", "stone_pickaxe", "iron_pickaxe", available),
  ).toBe("iron_pickaxe");
  expect(
    stairPick(
      "deepslate_emerald_ore",
      "stone_pickaxe",
      "stone_pickaxe",
      available,
    ),
  ).toBe("iron_pickaxe");
  expect(
    stairPick(
      "gold_ore",
      "stone_pickaxe",
      "stone_pickaxe",
      (n) => n === "stone_pickaxe",
    ),
  ).toBeUndefined();
  expect(
    stairPick("iron_ore", "stone_pickaxe", "iron_pickaxe", () => false),
  ).toBeUndefined();
  expect(stairPick("stone", "stone_pickaxe", "iron_pickaxe", available)).toBe(
    "stone_pickaxe",
  );
});

function oreStep() {
  const f = fixture();
  Object.assign(f.c.position, { x: 30.5, y: 60 });
  const at = (y: number) => ({ x: 31, y, z: 0 });
  for (let y = 60; y <= 63; y++) f.cells.set(key({ x: 30, y, z: 0 }), "air");
  f.cells.set(key(at(58)), "iron_ore");
  f.cells.set(key(at(63)), "coal_ore");
  return { ...f, at };
}

it("distinguishes touching the last ore face from standing over it at the final check", () => {
  const { cut, cells, c, w, at } = oreStep();
  for (const y of [60, 61, 62]) cells.set(key(at(y)), "air");
  const ore = at(59);
  cells.set(key(ore), "copper_ore");
  const state = roomSchema.parse({});
  Object.assign(c.position, { x: 30.7 });
  expect(cut(true)).toMatchObject({ kind: "dig", p: ore });
  expect(supportsPlayer(w, c, state, ore, treadOverlap)).toBe(false);
  expect(supportsPlayer(w, c, state, ore)).toBe(true);
  Object.assign(c.position, { x: 30.701 });
  expect(cut(true)).toBeUndefined();
  expect(supportsPlayer(w, c, state, ore, treadOverlap)).toBe(true);
});

it.each([59, 60, 61, 62])(
  "cuts copper at y=%i, leaves the ore floor and ceiling, then continues downhill",
  (y) => {
    const { cut, cells, c, w, at } = oreStep();
    cells.set(key(at(y)), "copper_ore");
    for (const level of [61, 62, 60, 59]) {
      expect(cut(true)).toMatchObject({
        kind: "dig",
        p: at(level),
        rock: level === y ? "copper_ore" : "stone",
      });
      cells.set(key(at(level)), "air");
    }
    expect(cut(true)).toMatchObject({ kind: "walk", p: at(59), axis });
    Object.assign(c.position, { x: 31.5, y: 59 });
    expect(cut(true)).toMatchObject({
      kind: "dig",
      p: { x: 32, y: 60, z: 0 },
      rock: "stone",
    });
    expect(w.block(at(58))).toBe("iron_ore");
    expect(w.block(at(63))).toBe("coal_ore");
  },
);

it("checks protected ore and support before the first cut", () => {
  const { cut, cells, at } = oreStep();
  cells.set(key(at(59)), "copper_ore");
  expect(cut(true)).toMatchObject({ kind: "dig", p: at(61) });
  for (const y of [58, 59])
    expect(cut(true, (p) => key(p) === key(at(y)))).toBeUndefined();
});

it.each(["lava", "gravel", "iron_block", "copper_block"])(
  "rejects %s in the support, cut or overhead cell",
  (block) => {
    for (const y of [58, 59, 63]) {
      const { cut, cells, at } = oreStep();
      cells.set(key(at(y)), block);
      expect(cut(true)).toBeUndefined();
    }
  },
);

it("does not lower the next tread under a protected or unsafe crown", () => {
  const { cut, c, cells } = fixture();
  Object.assign(c.position, { x: 24.5, y: 66 });
  for (let y = 66; y <= 69; y++) cells.set(key({ x: 24, y, z: 0 }), "air");
  for (const y of [66, 67]) cells.set(key({ x: 25, y, z: 0 }), "air");
  const crown = { x: 25, y: 68, z: 0 };
  expect(cut(true)).toMatchObject({ kind: "dig", p: crown });
  expect(cut(true, (p) => key(p) === key(crown))).toBeUndefined();
  for (const name of ["chest", "lava", "water"]) {
    cells.set(key(crown), name);
    expect(cut(true)).toBeUndefined();
  }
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

it.each(["short_grass", "fern", "tall_grass", "large_fern"])(
  "cuts the supporting turf, then checks clearance again under %s",
  (name) => {
    const { cut, c, cells } = fixture();
    const tall = name === "tall_grass" || name === "large_fern";
    for (const x of [20, 21, 22, 23]) {
      cells.set(key({ x, y: 70, z: 0 }), name);
      if (tall) cells.set(key({ x, y: 71, z: 0 }), name);
    }
    for (const x of [21, 22, 23]) {
      const turf = { x, y: 69, z: 0 };
      const action = cut(x > 21);
      expect(action).toMatchObject({
        kind: "dig",
        rock: "grass_block",
        p: turf,
      });
      cells.set(key(turf), "air");
      // The block update for the plant can arrive after the ground.
      if (x < 23) expect(cut(true)).toBeUndefined();
      cells.set(key({ ...turf, y: 70 }), "air");
      cells.set(key({ ...turf, y: 71 }), "air");
      for (let y = 68; y >= 69 - (x - 21); y--) {
        expect(cut(true)).toMatchObject({ kind: "dig", p: { x, y, z: 0 } });
        cells.set(key({ x, y, z: 0 }), "air");
      }
      expect(cut(true)).toMatchObject({
        kind: "walk",
        p: { x, y: 69 - (x - 21), z: 0 },
      });
      Object.assign(c.position, { x: x + 0.5, y: 69 - (x - 21) });
    }
  },
);
it("does not remove protected vegetation or undermine crops, saplings or fixtures", () => {
  const { cut, c, cells } = fixture();
  Object.assign(c.position, { x: 22.5, y: 68 });
  for (const y of [68, 69]) cells.set(key({ x: 22, y, z: 0 }), "air");
  const plant = { x: 23, y: 70, z: 0 };
  for (const name of [
    "oak_sapling",
    "wheat",
    "torch",
    "oak_door",
    "gravel",
    "rose_bush",
  ]) {
    cells.set(key(plant), name);
    expect(cut(true)).toBeUndefined();
  }
  cells.set(key(plant), "short_grass");
  expect(cut(true, (p) => key(p) === key(plant))).toBeUndefined();
  for (const y of [70, 71]) cells.set(key({ ...plant, y }), "tall_grass");
  expect(cut(true, (p) => p.y === 71)).toBeUndefined();
});

it("rejoins the confirmed tread once after a pickup and checks the next cut again", () => {
  const { cells, c } = fixture();
  const w = { block: (p: Point) => cells.get(key(p)) ?? "stone" } as World;
  const tread = { x: 24, y: 66, z: 0 };
  for (let y = 66; y <= 69; y++) cells.set(key({ ...tread, y }), "air");
  cells.set("25,67,0", "air");
  cells.set("25,68,0", "air");
  cells.set("25,69,0", "air");
  cells.set("30,67,0", "air");
  cells.set("30,68,0", "air");
  Object.assign(c.position, { x: 25.5, y: 67, z: 0.5 });
  const cut = (reject: (p: Point) => boolean = () => false) =>
    grassDescent(w, c, home, origin, reject, { ...axis, pickupFrom: tread });
  expect(grassDescent(w, c, home, origin, () => false, axis)).toBeUndefined();
  expect(cut()).toMatchObject({ kind: "walk", p: tread, rejoin: true });
  expect(cut((p) => p.x === 24)).toBeUndefined();
  cells.set("24,65,0", "air");
  expect(cut()).toBeUndefined();
  cells.set("24,65,0", "stone");
  cells.set("24,67,0", "lava");
  expect(cut()).toBeUndefined();
  cells.set("24,67,0", "air");
  Object.assign(c.position, { x: 30.5 });
  expect(cut()).toBeUndefined();
  Object.assign(c.position, { x: 24.5, y: 66 });
  expect(cut()).toMatchObject({ kind: "dig", p: { x: 25, y: 66, z: 0 } });
});
