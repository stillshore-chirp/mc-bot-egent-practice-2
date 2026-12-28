import { key, type Point } from "../minecraft/survey.js";
import { cell } from "./gallery.js";
import { distance, offset, reservedSite } from "./homestead.js";
import { move, type World, type Context, type Step } from "./planning.js";
import type { RoomState, Stock } from "./model.js";

type Hut = NonNullable<RoomState["hut"]>;
type Slot = "hut" | "mineHut";
export type HutStep = Step & {
  hut: Hut;
  slot: Slot;
  entering?: boolean;
  closed?: true;
  ceiling?: boolean;
};
const stone = /^(?:stone|andesite|diorite|granite|tuff|deepslate)$/u;
const solid =
  /^(?:stone|andesite|diorite|granite|tuff|deepslate|cobbled_deepslate|cobblestone|grass_block|dirt|podzol|coarse_dirt|rooted_dirt|mycelium|[a-z_]+_planks)$/u;
const empty = (b: string | null) => b === "air" || b === "cave_air";
const directions = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const center = (p: Point) => offset(p, 0.5, 0, 0.5);
const same = (a: Point, b: Point) => key(a) === key(b);

// Stand on the workshop side of the door. In a tunnel the recess is
// perpendicular to the through route, never across the entrance or bench.
function* sites(work: Point, dimension: string, entry?: Point): Generator<Hut> {
  for (const [dx, dz] of directions) {
    if (entry && dx * (entry.x - work.x) + dz * (entry.z - work.z) !== 0)
      continue;
    for (const i of entry ? [2, 3, 4, 5, 6, 7] : [1, 2, 3]) {
      if (entry && distance(work, entry) <= i) continue;
      const outside = entry
        ? offset(
            work,
            i * Math.sign(entry.x - work.x),
            0,
            i * Math.sign(entry.z - work.z),
          )
        : offset(work, dx * i, 0, dz * i);
      yield {
        dimension,
        work,
        outside,
        door: offset(outside, dx, 0, dz),
        inside: offset(outside, 2 * dx, 0, 2 * dz),
      };
    }
  }
}
const materials = [
  "cobblestone",
  "cobbled_deepslate",
  "stone",
  "andesite",
  "granite",
  "diorite",
  "tuff",
];

function inspect(s: RoomState, w: World, h: Hut, mine: boolean) {
  const { inside, door, outside, dimension, work } = h;
  const dx = inside.x - door.x,
    dz = inside.z - door.z;
  const at = (i: number, j: number, y = 0) =>
    offset(inside, i * dx + j * dz, y, i * dz - j * dx);
  const free = (p: Point) =>
    !reservedSite(s, dimension, p) &&
    !s.repairs.some((r) => r.dimension === dimension && same(r.position, p));
  const air = (p: Point) => empty(w.block(p));
  const floor = (p: Point) => solid.test(w.block(offset(p, 0, -1)) ?? "");
  if (
    !floor(outside) ||
    !free(outside) ||
    !free(offset(outside)) ||
    !(air(outside) || w.block(outside) === "torch") ||
    !air(offset(outside))
  )
    return;
  // Keep a walkable strip right up to the threshold and clear of the fixtures.
  const len = distance(work, outside);
  for (let i = 0; i < len; i++) {
    const p = offset(
      work,
      i * Math.sign(outside.x - work.x),
      0,
      i * Math.sign(outside.z - work.z),
    );
    if (!floor(p) || !(air(p) || w.block(p) === "torch") || !air(offset(p)))
      return;
  }
  const holes: Point[] = [],
    cuts: Point[] = [];
  const panel = w.hutDoor?.(door);
  if (
    panel &&
    !(dx ? ["east", "west"] : ["north", "south"]).includes(panel.facing)
  )
    return;
  for (const [i, j] of [
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1],
    [1, 0],
    [0, -1],
    [0, 1],
    [-1, 0],
    [0, 0],
  ] as const) {
    const p = at(i, j);
    if (!floor(p) || !free(offset(p, 0, -1))) return;
    for (let y = 0; y <= 2; y++) {
      const q = at(i, j, y);
      if (!free(q)) return;
      if (y < 2 && (same(p, door) || same(p, inside))) {
        if ((same(p, door) && panel) || air(q)) continue;
        if (!mine || !stone.test(w.block(q) ?? "") || panel) return;
        cuts.push(q);
      } else if (air(q)) holes.push(q);
      else if (!solid.test(w.block(q) ?? "")) return;
    }
  }
  // Do not breach a thin tunnel wall and then try to patch the far side.
  if (cuts.length && holes.length) return;
  // The eye is above the bottom cell. Remove the lintel-side rock
  // before targeting the rock below it from the adjacent passage.
  cuts.sort((a, b) => b.y - a.y);
  // Work from the corners inward, leaving the ceiling centre and lintel
  // until last. No digging above, below or behind the four passage cells.
  return { holes, cuts, panel };
}

export function fieldHut(
  s: RoomState,
  w: World,
  c: Context,
  free: Stock,
  danger: boolean,
  build: boolean,
): HutStep | "wait" | undefined {
  if (!w.hutDoor || s.locks.includes("use") || s.locks.includes("move_to"))
    return;
  const here = cell(c.position);
  for (const slot of ["hut", "mineHut"] as const) {
    const mine = slot === "mineHut";
    const site = mine ? s.relay : s.forest;
    if (site?.dimension !== c.dimension || distance(site.work, c.position) > 12)
      continue;
    const { work, dimension, crafting_table: table } = site;
    const saved = s[slot];
    const remembered =
      saved?.dimension === dimension && same(saved.work, work)
        ? saved
        : undefined;
    if (!remembered && (!build || danger || distance(c.position, work) > 6))
      continue;
    for (const hut of sites(
      work,
      dimension,
      mine ? s.relay?.entry : undefined,
    )) {
      const { door, inside, outside } = hut;
      if (
        remembered &&
        (!same(remembered.door, door) ||
          !same(remembered.inside, inside) ||
          !same(remembered.outside, outside))
      )
        continue;
      const info = inspect(s, w, hut, mine);
      if (!info) continue;
      const { holes, cuts, panel } = info;
      const step = (a: Step): HutStep => ({ ...a, hut, slot });
      const walk = (p: Point, phase: string) => step(move(p, phase, 0.41));
      const indoors = same(here, inside);
      if (panel && !holes.length && !cuts.length) {
        const inDoor = same(here, door);
        if (indoors === danger && !inDoor) {
          if (panel.open && !panel.occupied && (indoors || same(here, outside)))
            return {
              ...step({
                phase: "前線小屋の扉を閉める",
                op: { kind: "use", target: { kind: "block", position: door } },
              }),
              closed: true,
            };
          if (indoors && !panel.open) return "wait";
          return;
        }
        if (danger && !inDoor && !same(here, outside))
          return walk(outside, "前線小屋の入口へ退避");
        return {
          ...walk(
            danger ? inside : outside,
            danger ? "前線小屋へ退避" : "前線小屋から作業場へ戻る",
          ),
          entering: danger,
        };
      }
      if (
        !build ||
        danger ||
        s.locks.includes("place") ||
        s.locks.includes("equip") ||
        w.block(table) !== "crafting_table" ||
        w.block(site.chest) !== "chest" ||
        !site.furnace ||
        w.block(site.furnace) !== "furnace"
      )
        continue;
      if (
        cuts.length &&
        (s.locks.includes("dig") ||
          !Object.keys(free).some((k) => k.endsWith("_pickaxe") && free[k]))
      )
        continue;
      const stock = Object.keys(free).filter((k) => free[k]);
      const doorItem = stock.find((k) =>
        /^(?:oak|dark_oak|pale_oak|mangrove|bamboo|birch|jungle|acacia|spruce|cherry|warped|crimson)_door$/u.test(
          k,
        ),
      );
      const boards = stock.find(
        (k) => k.endsWith("_planks") && (free[k] ?? 0) >= 6,
      );
      const recipe = boards?.replace(/_planks$/u, "_door");
      const wall = [
        ...materials,
        ...stock.filter((k) => k.endsWith("_planks")),
      ].find(
        (k) =>
          (free[k] ?? 0) >=
          holes.length + (k === boards && !doorItem && !panel ? 6 : 0),
      );
      // A forestry site may have only logs left after making the workshop.
      // Check the entire bill before committing, and leave the trip reserve.
      if ((holes.length && !wall) || (!panel && !doorItem && !boards)) {
        if (s.locks.includes("craft")) continue;
        const log = stock.find((k) => {
          if (!k.endsWith("_log")) return false;
          const item = k.replace(/_log$/u, "_planks");
          const needed =
            (holes.length && !wall ? holes.length : 0) +
            (!panel && !doorItem && (!boards || boards === item) ? 6 : 0);
          return (
            (free[k] ?? 0) > 3 &&
            ((free[k] ?? 0) - 3) * 4 + (free[item] ?? 0) >= needed &&
            w.recipe(item, free)?.missing === 0
          );
        });
        if (!log) continue;
        return step({
          phase: "前線小屋の板材を準備",
          op: {
            kind: "craft",
            item: log.replace(/_log$/u, "_planks"),
            count: 4,
          },
        });
      }
      if (!panel && !doorItem) {
        if (
          !recipe ||
          s.locks.includes("craft") ||
          w.recipe(recipe, free)?.missing !== 0
        )
          continue;
        if (distance(c.position, center(work)) > 0.7)
          return walk(work, "前線小屋の建具を作業台で準備");
        return step({
          phase: "前線小屋の木戸を製作",
          op: { kind: "craft", item: recipe, count: 1 },
        });
      }
      const cut = cuts[0];
      if (cut) {
        if (distance(c.position, center(outside)) > 0.47)
          return walk(outside, "坑道の側面へ移動");
        return step({
          phase: "前線小屋の入口と室内を掘る",
          op: { kind: "dig", position: cut },
          expectedBlock: w.block(cut) ?? "",
        });
      }
      const next = holes[0];
      if (next && wall) {
        if (distance(c.position, center(inside)) > 0.47)
          return walk(inside, "前線小屋の施工位置へ");
        return {
          hut,
          slot,
          ceiling: same(next, offset(inside, 0, 2)),
          phase: "前線小屋の壁と屋根を施工",
          expectedBlock: w.block(next) ?? "air",
          op: { kind: "place", item: wall, position: next },
        };
      }
      if (!panel && doorItem) {
        if (distance(c.position, center(outside)) > 0.47)
          return walk(outside, "戸口の外に移動");
        return step({
          phase: "前線小屋に木戸を設置",
          expectedBlock: w.block(door) ?? "air",
          op: { kind: "place", item: doorItem, position: door, face: "up" },
        });
      }
    }
  }
}
