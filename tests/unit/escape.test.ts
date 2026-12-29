import { expect, it } from "vitest";
import {
  supportsPlayer,
  escapeStep,
  caveBank,
  restoreTread,
  rejoinStair,
  reconnectAscent,
} from "../../src/control/escape.js";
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

it("replaces only a witnessed missing stair on the current trip, from beside the gap", () => {
  const { s, c, w } = shaft();
  c.position = { x: 0.5, y: 10, z: 4.5 };
  const hole = { x: 0, y: 9, z: 0 };
  let fill = "air";
  w.block = (p) =>
    p.x === 0 && p.z === 0 && p.y === 9
      ? fill
      : p.y <= 9 + (p.z === 0 ? p.x : 0)
        ? "stone"
        : "air";
  const e = s.experience;
  if (!e) throw Error();
  const step = (deny = false) =>
    restoreTread(s, w, c, () => deny, { cobblestone: 1 });
  expect(step()).toBeUndefined();
  e.sites.push({
    key: "probe/0/9/0",
    at: 5,
    result: "新しい岩面",
    visits: 1,
    cost: 0,
    food: 0,
    wear: 1,
    gained: 0,
    dry: 0,
    retry: 0,
  });
  expect(step()?.op).toMatchObject({ kind: "move_to" });
  c.position = { x: 0.5, y: 10, z: 1.5 };
  expect(step()?.op).toMatchObject({
    kind: "place",
    item: "cobblestone",
    position: hole,
  });
  expect(step(true)).toBeUndefined();
  expect(restoreTread(s, w, c, () => false, {})).toBeUndefined();
  s.locks.push("place");
  expect(step()).toBeUndefined();
  s.locks.pop();
  fill = "cobblestone";
  expect(step()).toBeUndefined();
  fill = "air";
  e.depart = 6;
  expect(step()).toBeUndefined();
});

it("cuts headroom and a two-block bank before climbing out of a flooded gallery", () => {
  const { s, c, w, patches } = shaft();
  s.landmarks = { home: { x: 0, y: 24, z: 0 } };
  patches.set(key({ x: 6, y: -2, z: 0 }), "water");
  patches.set(key({ x: 6, y: 0, z: 0 }), "stone");
  const next = () => caveBank(s, w, c, () => false, "stone_pickaxe")?.op;
  expect(caveBank(s, w, c, () => true)).toBeUndefined();
  for (let i = 0; i < 3; i++) {
    const op = next();
    if (op?.kind !== "dig") throw Error("missing bank");
    patches.set(key(op.position), "air");
  }
  expect(next()?.kind).toBe("move_to");
});

it("works lower ore from an open ledge without undercutting the route", () => {
  const { s, c, w, patches } = shaft();
  c.position = { x: 6.5, y: 0, z: 0.5 };
  const ore = { x: 5, y: -2, z: 2 };
  const side = { ...ore, z: 1 };
  expect(supportsPlayer(w, c, s, ore)).toBe(true);
  patches.set(key(side), "air");
  patches.set(key({ ...side, y: -1 }), "cave_air");
  expect(supportsPlayer(w, c, s, ore)).toBe(false);
  expect(supportsPlayer(w, c, s, { ...ore, z: 0 })).toBe(true);
  patches.set(key({ ...side, y: -3 }), "water");
  expect(supportsPlayer(w, c, s, ore)).toBe(true);
});

it("uses solid vein and placed footing below exposed ore without losing the return floor", () => {
  const { s, c, w, patches } = shaft();
  c.position = { x: 5.5, y: 0, z: 0.5 };
  const ore = { x: 5, y: -1, z: 1 };
  const below = { ...ore, y: -2 };
  for (const name of [
    "iron_ore",
    "deepslate_copper_ore",
    "cobblestone",
    "dirt",
  ]) {
    patches.set(key(below), name);
    expect(supportsPlayer(w, c, s, ore)).toBe(false);
  }
  for (const name of ["air", "water", "lava", "gravel", "sand", "unknown"]) {
    patches.set(key(below), name);
    expect(supportsPlayer(w, c, s, ore)).toBe(true);
  }
  patches.set(key(below), "iron_ore");
  c.position.z = 0.95;
  expect(supportsPlayer(w, c, s, ore)).toBe(true);
});

it("distinguishes the next unwalked ore tread from the actual return route", () => {
  const { s, c, w, patches } = shaft();
  if (!s.experience?.passage) throw Error();
  const branch = s.experience.passage;
  branch.walkedTo = 5;
  c.position = { x: 5.5, y: 0, z: 0.5 };
  const next = { x: 6, y: -1, z: 0 };
  patches.set(key(next), "iron_ore");
  patches.set(key({ ...next, y: -2 }), "stone");
  expect(supportsPlayer(w, c, s, next)).toBe(false);
  branch.refill = [{ x: 6, y: 0, z: 0 }];
  expect(supportsPlayer(w, c, s, next)).toBe(true);
  delete branch.refill;
  branch.at = 1;
  expect(supportsPlayer(w, c, s, next)).toBe(true);
  branch.at = 3;
  branch.walkedTo = 6;
  expect(supportsPlayer(w, c, s, next)).toBe(true);
  branch.walkedTo = 5;
  c.position.x = 5.91;
  expect(supportsPlayer(w, c, s, next)).toBe(true);
});

function pocket() {
  const { s, c, w, patches } = shaft(),
    e = s.experience;
  if (!e) throw Error();
  delete e.depart;
  delete e.passage;
  c.position = { x: 0.5, y: 0, z: 0.5 };
  e.sites.push({
    key: "probe/0/5/3",
    result: "新しい岩面",
    at: 1,
    visits: 1,
    dry: 0,
    cost: 0,
    food: 0,
    wear: 1,
    gained: 0,
    retry: 0,
  });
  s.workMisses = [
    {
      target: JSON.stringify([c.dimension, "move_to", 9, 10, 3]),
      at: Date.now(),
      context: "[]",
      count: 2,
    },
  ];
  for (let z = -1; z <= 3; z++) {
    const y = z < 1 ? 0 : z < 3 ? 2 : 3;
    for (let i = 0; i < 4; i++)
      patches.set(key({ x: 0, y: y + i, z }), "cave_air");
  }
  for (const x of [1, 2])
    for (let i = 3; i <= 5; i++) patches.set(key({ x, y: i + x, z: 3 }), "air");
  w.block = (q) => patches.get(key(q)) ?? "stone";
  const step = (reject: (p: Point) => boolean = () => false, n = 1) =>
    rejoinStair(s, w, c, reject, { cobblestone: n })?.op;
  return { s, c, e, step, patches };
}
it("steps aside once, fills a missing step and then walks back onto the recorded stair", () => {
  const { s, c, step, patches } = pocket();
  expect(step()).toMatchObject({
    kind: "move_to",
    position: { x: 0.5, y: 0, z: -0.5 },
  });
  c.position.z = -0.5;
  expect(step()).toMatchObject({
    kind: "place",
    position: { x: 0, y: 0, z: 0 },
    item: "cobblestone",
  });
  patches.set("0,0,0", "cobblestone");
  s.locks.push("place");
  expect(step(undefined, 0)).toMatchObject({
    kind: "move_to",
    position: { x: 0.5, y: 3, z: 3.5 },
  });
  c.position = { x: 0.5, y: 3, z: 3.5 };
  expect(step()).toBeUndefined();
});
it("requires an evidenced failed ascent, free stock and an allowed connection to the stair", () => {
  const { s, e, step, patches } = pocket();
  expect(step((p) => p.z === 0)).toBeUndefined();
  expect(step((p) => p.z === 2)).toBeUndefined();
  expect(step(undefined, 0)).toBeUndefined();
  for (const block of ["lava", "magma_block", "air"]) {
    patches.set("0,1,2", block);
    expect(step()).toBeUndefined();
  }
  patches.delete("0,1,2");
  s.locks = ["move_to"];
  expect(step()).toBeUndefined();
  s.locks = ["place"];
  expect(step()).toBeUndefined();
  s.locks = [];
  const miss = s.workMisses?.[0];
  if (!miss) throw Error();
  miss.count = 1;
  expect(step()).toBeUndefined();
  miss.count = 2;
  expect(step()).toBeDefined();
  e.sites = [];
  expect(step()).toBeUndefined();
});

it("releases the existing stairs and ignores a failure from before a new descent", () => {
  const { s, c, e, step, patches } = pocket();
  const site = e.sites[0],
    miss = s.workMisses?.[0];
  if (!site || !miss) throw Error();
  miss.at -= 5000;
  for (let i = 3; i <= 5; i++)
    patches.set(key({ x: 3, y: i + 3, z: 3 }), "air");
  e.sites.push({ ...site, key: "probe/1/6/3" });
  expect(step()).toBeDefined();
  c.position = { x: 0.5, y: 3, z: 3.5 };
  expect(step()).toBeUndefined();
  c.position = { x: 0.5, y: 0, z: 0.5 };
  e.depart = miss.at + 1;
  expect(step()).toBeUndefined();
  delete e.depart;
  site.at = miss.at + 1;
  expect(step()).toBeUndefined();
  expect(s.workMisses?.[0]?.count).toBe(2);
  miss.at += 2;
  expect(step()).toBeDefined();
});

function brokenAscent() {
  const { s, c, w, patches } = shaft();
  if (!s.experience) throw Error();
  delete s.experience.depart;
  s.experience.passage = {
    origin: { x: 0, y: 27, z: 0 },
    dx: -1,
    dz: 0,
    at: 3,
  };
  const home = { x: 35, y: 64, z: 0 };
  const miss = {
    target: JSON.stringify([c.dimension, "move_to", 12, 35, 0]),
    at: Date.now(),
    context: "[]",
    count: 2,
  };
  s.workMisses = [miss];
  const approach = { x: 4.5, y: 27, z: 0.5 };
  const notch = { x: 5, y: 28, z: 0 };
  c.position = { x: 0.5, y: 27, z: 0.5 };
  const heights = [27, 26, 26, 26, 27, 29, 29, 30, 31, 32, 33, 34, 35];
  heights.forEach((y, x) => {
    for (let i = 0; i < 4; i++)
      patches.set(key({ x, y: y + i, z: 0 }), "cave_air");
  });
  patches.set("4,26,0", "cobblestone");
  w.block = (p) => patches.get(key(p)) ?? "stone";
  const step = (hand?: string, reject: (p: Point) => boolean = () => false) =>
    reconnectAscent(s, w, c, reject, c.stock, hand, home);
  return { s, c, w, patches, approach, notch, step, miss, home };
}

it("crosses a dip, lowers one stone beside the cobblestone and resumes the lit ascent", () => {
  const { c, patches, approach, notch, step } = brokenAscent();
  expect(step()?.op).toMatchObject({ kind: "move_to", position: approach });
  c.position = approach;
  expect(step()?.op).toEqual({
    kind: "equip",
    item: "stone_pickaxe",
    destination: "hand",
  });
  expect(step("stone_pickaxe")).toMatchObject({
    expectedBlock: "stone",
    op: { kind: "dig", position: notch },
  });
  patches.set(key(notch), "air");
  const climb = step("stone_pickaxe")?.op;
  if (climb?.kind !== "move_to") throw Error("missing ascent");
  expect(climb.position.y).toBeGreaterThan(approach.y);
});

it("preserves a protected, hazardous or unobserved ledge and refuses a dead end", () => {
  const { c, w, patches, approach, notch, step } = brokenAscent();
  c.position = approach;
  const next = () => step("stone_pickaxe")?.op?.kind;
  expect(next()).toBe("dig");
  expect(
    step("stone_pickaxe", (p) => key(p) === key(notch))?.op?.kind,
  ).not.toBe("dig");
  const side = "5,28,1";
  for (const b of ["water", "lava", "magma_block", "oak_planks"]) {
    patches.set(side, b);
    expect(next(), b).not.toBe("dig");
  }
  patches.delete(side);
  const block = w.block;
  w.block = (p) => (key(p) === side ? null : block(p));
  expect(next()).not.toBe("dig");
  w.block = block;
  expect(next()).toBe("dig");
  for (let y = 30; y <= 33; y++) patches.set(key({ x: 7, y, z: 0 }), "stone");
  expect(next()).not.toBe("dig");
});

it("requires unlocked movement and digging, a pick and recent repeated ascent failures", () => {
  const { s, c, approach, step, miss } = brokenAscent();
  c.position = approach;
  const next = () => step("stone_pickaxe")?.op?.kind;
  for (const lock of ["move_to", "dig"] as const) {
    s.locks = [lock];
    expect(next(), lock).not.toBe("dig");
  }
  s.locks = [];
  miss.count = 1;
  expect(next()).not.toBe("dig");
  miss.count = 2;
  miss.at -= 3600001;
  expect(next()).not.toBe("dig");
  miss.at = Date.now();
  expect(next()).toBe("dig");
  c.stock = {};
  expect(step()).toBeUndefined();
});

it("keeps a connected stair intact when the best landing is on cooldown", () => {
  const { s, c, w, patches, notch, home, approach } = brokenAscent();
  c.position = approach;
  patches.set(key(notch), "air");
  const choose = (limit: number) =>
    reconnectAscent(
      s,
      w,
      c,
      () => false,
      c.stock,
      "stone_pickaxe",
      home,
      (step) => step.op?.kind !== "move_to" || step.op.position.y < limit,
    )?.op;
  expect(choose(35)).toMatchObject({ kind: "move_to", position: { y: 34 } });
  expect(choose(30)).toBeUndefined();
  w.safeApproach = (p) => p.x !== 7;
  expect(choose(40)).toBeUndefined();
});
