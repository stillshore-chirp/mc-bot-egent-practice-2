import { forestWork, noteCut } from "../../src/control/forest.js";
import { expect, it } from "vitest";
import {
  forestSite,
  forestValid,
  type ForestSite,
} from "../../src/control/forest-site.js";
import { offset } from "../../src/control/homestead.js";
import { roomSchema } from "../../src/control/model.js";
import type { World, Context } from "../../src/control/planning.js";
import { key, type Point } from "../../src/minecraft/survey.js";

function grove() {
  const work = { x: 48, y: 70, z: 0 },
    home = { ...work, x: 0 };
  const dimension = "overworld";
  const c = { dimension, position: work } as Context;
  const s = roomSchema.parse({ landmarks: { home } });
  const roots: Point[] = [];
  const blocks = new Map<string, string | null>();
  function tree(x: number, z: number) {
    const root = offset(work, x, 0, z);
    roots.push(root);
    for (let dy = 0; dy < 3; dy++)
      blocks.set(key(offset(root, 0, dy)), "oak_log");
    blocks.set(key(offset(root, 0, 3)), "oak_leaves");
    return root;
  }
  const w: World = {
    context: () => c,
    block: (p) =>
      blocks.has(key(p))
        ? (blocks.get(key(p)) ?? null)
        : p.y === 69
          ? "grass_block"
          : "air",
    recipe: () => undefined,
    trees: () => roots,
    safeApproach: () => true,
  };
  const site: ForestSite = {
    dimension,
    work,
    chest: offset(work, -1, 0, 1),
    furnace: offset(work, 0, 0, 1),
    crafting_table: offset(work, 1, 0, 1),
  };
  const choose = () => forestSite(s, w, c, home);
  const valid = () => forestValid(s, w, c, site);
  function woods() {
    tree(-5, 5);
    tree(5, 5);
    tree(0, -6);
  }
  return { s, c, w, home, blocks, tree, woods, site, choose, valid };
}

it("only starts at a distant stand of distinct natural trunks", () => {
  const { s, c, w, tree, blocks, site, choose } = grove();
  for (const x of [4, 5]) for (const z of [4, 5]) tree(x, z);
  expect(choose()).toBeUndefined();
  tree(-5, 5);
  const post = tree(0, -6);
  blocks.set(key(offset(post, 1, 0)), "oak_planks");
  expect(choose()).toBeUndefined();
  blocks.delete(key(offset(post, 1, 0)));
  expect(choose()).toEqual(site);
  expect(forestSite(s, w, c, { x: 16, y: 20, z: 0 })).toBeUndefined();
  c.dimension = "the_nether";
  expect(choose()).toBeUndefined();
});

it("prefers a complete existing row even if another row or a free clearing is closer", () => {
  const { woods, blocks, choose, site } = grove();
  woods();
  blocks.set(key(site.furnace), "furnace");
  expect(choose()).toEqual(site);
  const chest = offset(site.work, 4, 0, -1),
    furnace = offset(chest, 0, 0, 2),
    table = offset(chest, 0, 0, 1);
  blocks.set(key(chest), "chest");
  blocks.set(key(furnace), "furnace");
  blocks.set(key(table), "crafting_table");
  expect(choose()).toEqual({
    ...site,
    work: offset(site.work, 3, 0, 0),
    chest,
    furnace,
    crafting_table: table,
  });
});

it("rechecks incomplete and harvested sites without requiring any remaining trees", () => {
  const { blocks, valid, site, c } = grove();
  expect(valid()).toBe(true);
  for (const item of ["chest", "crafting_table", "furnace"] as const) {
    blocks.set(key(site[item]), item);
    expect(valid()).toBe(true);
  }
  c.dimension = "the_end";
  expect(valid()).toBe(false);
});

it("keeps the aisle, supporting ground, adjacent storage and workstation access clear", () => {
  const { blocks, site, valid } = grove();
  for (const [p, name] of [
    [site.work, "water"],
    [offset(site.work, 0, 0, -1), "stone"],
    [offset(site.work, 1, 0), "lava"],
    [offset(site.chest, 0, -1), "dirt_path"],
    [offset(site.chest), "stone"],
    [offset(site.chest, -1, 0), "chest"],
    [offset(site.furnace, 0, 0, 1), "oak_door"],
    [site.furnace, "blast_furnace"],
    [site.crafting_table, null],
    [offset(site.work, 0, -1), "sand"],
  ] as const) {
    blocks.set(key(p), name);
    expect(valid()).toBe(false);
    blocks.clear();
  }
  site.furnace = site.chest;
  expect(valid()).toBe(false);
});

it("rejects threats, protected ground and the mine relay", () => {
  const { w, s, site, woods, choose, valid } = grove();
  woods();
  const checked: string[] = [];
  w.safeApproach = (p) => {
    checked.push(key(p));
    return false;
  };
  expect(choose()).toBeUndefined();
  expect(checked.length).toBeGreaterThan(0);
  expect(new Set(checked).size).toBe(checked.length);
  w.safeApproach = () => true;
  const floor = offset(site.chest, 0, -1);
  s.zones.push({
    id: 1,
    dimension: site.dimension,
    a: floor,
    b: floor,
    kind: "protect",
  });
  expect(valid()).toBe(false);
  s.zones = [];
  s.relay = {
    ...site,
    entry: offset(site.work, 0, 0, -1),
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  expect(choose()).toBeUndefined();
  expect(valid()).toBe(false);
});

it("starts at a different cut in the same stand, keeping both bases and job stock intact", () => {
  const { s, c, w, site, home, woods, blocks } = grove();
  woods();
  c.position = offset(site.work, 0.5, 0, 0.5);
  const free = {
    oak_log: 10,
    oak_planks: 16,
    crafting_table: 1,
    chest: 1,
    furnace: 1,
  };
  const plan = () => forestWork(s, w, c, home, free, 1000);
  noteCut(s, c.dimension, offset(site.work, -3, 0), 100);
  noteCut(s, c.dimension, offset(site.work, -3, 0), 200);
  expect(plan()).toBeUndefined();
  noteCut(s, c.dimension, offset(site.work, 4, 0), 300);
  expect(plan()?.op).toMatchObject({ kind: "place", item: "crafting_table" });
  for (const kind of ["open_window", "place", "craft", "equip"] as const) {
    s.locks = [kind];
    expect(plan()).toBeUndefined();
  }
  s.locks = [];
  s.forest = site;
  for (const k of ["chest", "crafting_table", "furnace"] as const)
    blocks.set(key(site[k]), k);
  expect(plan()?.deposit).toEqual({ item: "oak_log", count: 6 });
  free.oak_log = 4;
  expect(plan()).toMatchObject({
    furnace: site.furnace,
    input: { ore: "oak_log", count: 1, fuel: "oak_planks", units: 1 },
  });
  s.smelting = {
    dimension: c.dimension,
    position: site.furnace,
    ore: "oak_log",
    count: 1,
    check: 999,
  };
  free.oak_log = 3;
  expect(plan()).toMatchObject({
    furnace: site.furnace,
    op: { kind: "open_window" },
  });
  s.smelting.ore = "raw_iron";
  expect(plan()).toBeUndefined();
  expect(s.landmarks?.home).toEqual(home);
  expect(s.relay).toBeUndefined();
  expect(roomSchema.parse(s).forest).toEqual(site);
});

it("does not establish a camp from a single tree, a depleted kit or a stale visit", () => {
  const { c, w, home, site, woods, s } = grove();
  woods();
  noteCut(s, c.dimension, home, 10);
  noteCut(s, c.dimension, site.work, 50);
  expect(s.woodcut?.repeated).toBe(false);
  noteCut(s, c.dimension, offset(site.work, 2, 0), 100);
  expect(forestWork(s, w, c, home, { oak_log: 12 }, 200)).toBeUndefined();
  expect(
    forestWork(s, w, c, home, { oak_log: 12, furnace: 1 }, 130000),
  ).toBeUndefined();
  expect(
    forestWork(s, w, c, home, { oak_log: 5, furnace: 1, torch: 64 }, 200),
  ).toBeUndefined();
  expect(s.forest).toBeUndefined();
});

it("uses only a known local reserve for the shortfall when lighting runs low", () => {
  const { s, site, c, home, w, blocks } = grove();
  c.position = offset(site.work, 0.5, 0, 0.5);
  s.forest = site;
  for (const item of ["chest", "furnace", "crafting_table"] as const)
    blocks.set(key(site[item]), item);
  noteCut(s, c.dimension, offset(site.work, -3, 0), 100);
  noteCut(s, c.dimension, offset(site.work, 4, 0), 300);
  const plan = () =>
    forestWork(s, w, c, home, { oak_log: 3, oak_planks: 4 }, 500);
  expect(plan()).toBeUndefined();
  s.storageMemory = [
    {
      position: site.chest,
      dimension: c.dimension,
      stock: { oak_log: 64 },
      space: {},
      at: 250,
    },
  ];
  expect(plan()).toMatchObject({
    take: { item: "oak_log", count: 1 },
    storage: { position: site.chest },
  });
  s.locks.push("open_window");
  expect(plan()).toBeUndefined();
});
