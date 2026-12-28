import { it, expect } from "vitest";
import { fieldHut } from "../../src/control/field-hut.js";
import { roomSchema, type Stock } from "../../src/control/model.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import { cell } from "../../src/control/gallery.js";

function fixture(mine = false) {
  const p = (x: number, z: number, y = 70) => ({ x, y, z });
  const dimension = "overworld" as const;
  const site = {
    work: p(0, 0),
    chest: p(-1, mine ? 0 : -1),
    crafting_table: p(1, mine ? 0 : -1),
    furnace: p(0, -1),
    dimension,
  };
  const s = roomSchema.parse(
    mine
      ? {
          relay: {
            ...site,
            entry: p(0, 5),
            placed: ["chest", "crafting_table"],
            visits: 1,
          },
        }
      : { forest: site },
  );
  const blocks = new Map<string, string>();
  for (const name of ["chest", "crafting_table", "furnace"] as const)
    blocks.set(key(site[name]), name);
  const stock: Stock = { oak_door: 1, cobblestone: 23, stone_pickaxe: 1 };
  const c = {
    position: { x: 0.5, y: 70, z: 0.5 },
    dimension,
    day: 1,
    tick: 300,
    away: true,
    health: 20,
    food: 20,
    rain: false,
    stock,
  };
  const panel = { open: false, occupied: false, facing: "east" };
  const w = {
    context: () => c,
    recipe: (item: string) =>
      item === "oak_planks"
        ? { input: { oak_log: 1 }, count: 4, missing: 0, table: false }
        : undefined,
    block: (q: Point) =>
      blocks.get(key(q)) ??
      (q.y === 69 || (mine && (q.x !== 0 || q.y === 72)) ? "stone" : "air"),
    hutDoor: (q: Point) =>
      blocks.get(key(q)) === "oak_door" ? panel : undefined,
  };
  function next(danger = false) {
    const a = fieldHut(s, w, c, stock, danger, true);
    if (a && a !== "wait") s[a.slot] = a.hut;
    return a;
  }
  function act() {
    const a = next();
    if (!a || a === "wait" || !a.op) return;
    const op = a.op;
    if (op.kind === "move_to") c.position = op.position;
    else if (op.kind === "dig") blocks.set(key(op.position), "air");
    else if (op.kind === "place") {
      blocks.set(key(op.position), op.item);
      stock[op.item] = (stock[op.item] ?? 0) - 1;
      if (op.item === "oak_door")
        blocks.set(key({ ...op.position, y: 71 }), op.item);
    }
    return op;
  }
  return { p, site, s, c, stock, blocks, panel, next, act };
}
it("finishes the enclosure before fitting a door, then reuses it", () => {
  const { act, next, s, c, blocks, stock, panel } = fixture();
  const ops = Array.from({ length: 32 }, () => act()).filter(Boolean);
  expect(ops.filter((o) => o?.kind === "place")).toHaveLength(24);
  expect(stock.cobblestone).toBe(0);
  expect(next()).toBeUndefined();
  const h = s.hut;
  if (!h) throw new Error("Shelter was not recorded");
  expect(cell(c.position)).toEqual(h.outside);
  expect(next(true)).toMatchObject({ entering: true });
  c.position = { ...h.inside, x: h.inside.x + 0.5, z: h.inside.z + 0.5 };
  panel.open = true;
  expect(next(true)).toMatchObject({ closed: true });
  panel.open = false;
  expect(next(true)).toBe("wait");
  expect(next()).toMatchObject({ entering: false });
  blocks.set(key({ ...h.inside, y: 72 }), "air");
  expect(next(true)).toBeUndefined();
});
it("uses the rock beside the relay without narrowing the passage", () => {
  const { act, s, stock } = fixture(true);
  stock.cobblestone = 0;
  const ops = Array.from({ length: 14 }, () => act());
  const cuts = ops.flatMap((o) => (o?.kind === "dig" ? [o.position] : []));
  expect(cuts.map((q) => q.y)).toEqual([71, 71, 70, 70]);
  expect(cuts.every((q) => q.x !== 0 && q.z >= 2 && q.y !== 72)).toBe(true);
  expect(s.mineHut?.outside.x).toBe(0);
  expect(stock.oak_door).toBe(0);
});
it("does not begin when short of materials or when protected", () => {
  const { next, s, stock, p } = fixture();
  stock.cobblestone = 22;
  expect(next()).toBeUndefined();
  stock.cobblestone = 23;
  s.zones.push({
    id: 1,
    dimension: "overworld",
    kind: "protect",
    a: p(-8, -8, 68),
    b: p(8, 8, 80),
  });
  expect(next()).toBeUndefined();
});
it("leaves an occupied doorway open and never treats half a door as shelter", () => {
  const { act, next, s, panel, blocks } = fixture();
  for (let i = 0; i < 30; i++) act();
  const h = s.hut;
  if (!h) throw new Error("Shelter was not recorded");
  panel.open = true;
  panel.occupied = true;
  expect(next()).toBeUndefined();
  panel.occupied = false;
  expect(next()).toMatchObject({ closed: true });
  panel.facing = "north";
  expect(next(true)).toBeUndefined();
  blocks.delete(key(h.door));
  expect(next(true)).toBeUndefined();
});
it("leaves the furnace and the protected side of a mineshaft intact", () => {
  const { p, act, stock, s, blocks } = fixture(true);
  stock.cobblestone = 0;
  s.zones.push({
    id: 1,
    dimension: "overworld",
    kind: "protect",
    a: p(1, 0),
    b: p(5, 7, 73),
  });
  for (let i = 0; i < 10; i++) act();
  expect(s.mineHut?.inside.x).toBe(-2);
  expect(blocks.get(key(p(0, -1)))).toBe("furnace");
  expect(blocks.get(key(p(-1, 0)))).toBe("chest");
  expect(blocks.get(key(p(1, 0)))).toBe("crafting_table");
});

it("keeps three logs for work and requires enough planks for both walls and a door", () => {
  const { next, stock } = fixture();
  stock.cobblestone = 0;
  stock.oak_door = 0;
  stock.oak_log = 10;
  expect(next()).toBeUndefined();
  stock.oak_log = 11;
  expect(next()).toMatchObject({
    op: { kind: "craft", item: "oak_planks", count: 4 },
  });
});
