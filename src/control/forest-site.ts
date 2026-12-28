import { key, type Point } from "../minecraft/survey.js";
import { naturalTrunk } from "../minecraft/timber.js";
import { cell } from "./gallery.js";
import { distance, offset, overworld, reservedSite } from "./homestead.js";
import type { RoomState } from "./model.js";
import type { Context, World } from "./planning.js";

export interface ForestSite {
  dimension: string;
  work: Point;
  chest: Point;
  furnace: Point;
  crafting_table: Point;
}

const fixtures = ["chest", "furnace", "crafting_table"] as const;
const directions = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
] as const;
const ground =
  /^(grass_block|dirt|podzol|rooted_dirt|coarse_dirt|mycelium|stone|andesite|granite|diorite|cobblestone)$/u;
const obstacle =
  /(?:chest|barrel|door|gate|_bed|rail|ladder|pressure_plate|lever|button|redstone_wire|water|lava|fire|cactus|sweet_berry_bush|powder_snow|_stairs)$/u;
const horizontal = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

function row(work: Point, x: number, z: number) {
  const middle = offset(work, x, 0, z);
  return [offset(middle, -z, 0, x), middle, offset(middle, z, 0, -x)];
}

// Recheck the actual footprint, even for an unfinished or remembered camp.
// Cutting down the stand must not invalidate the equipment left behind.
function fits(s: RoomState, w: World, c: Context, site: ForestSite): boolean {
  const { dimension, work } = site;
  if (
    !overworld(dimension) ||
    dimension !== c.dimension ||
    (s.relay?.dimension === dimension && distance(work, s.relay.work) <= 12)
  )
    return false;
  const equipment = new Set(fixtures.map((name) => key(site[name])));
  const front = directions.find(([x, z]) =>
    row(work, x, z).every((p) => equipment.has(key(p))),
  );
  if (!front) return false;
  const [x, z] = front;
  const safe = (p: Point, item?: string) => {
    const floor = offset(p, 0, -1),
      head = offset(p);
    const block = w.block(p);
    return (
      (block === "air" || (!!item && block === item)) &&
      w.block(head) === "air" &&
      ground.test(w.block(floor) ?? "") &&
      ![floor, p, head].some((q) => reservedSite(s, dimension, q)) &&
      !s.repairs.some(
        (r) => r.dimension === dimension && distance(p, r.position) < 4,
      ) &&
      !(
        s.garden?.dimension === dimension &&
        s.garden.plots.some((q) => distance(q, p) < 2.5)
      )
    );
  };
  if (
    ![
      work,
      offset(work, -x, 0, -z),
      offset(work, z, 0, -x),
      offset(work, -z, 0, x),
    ].every((p) => safe(p))
  )
    return false;
  for (const name of fixtures) {
    const p = site[name];
    if (!safe(p, name)) return false;
    // Keep access to neighbouring doors and storage. Never join another chest.
    for (const [dx, dz] of directions) {
      const q = offset(p, dx, 0, dz);
      if (equipment.has(key(q))) continue;
      const neighbor = w.block(q);
      const floor = w.block(offset(q, 0, -1));
      if (
        !neighbor ||
        !floor ||
        obstacle.test(neighbor) ||
        /^(dirt_path|farmland|water|lava|magma_block)$/u.test(floor)
      )
        return false;
    }
  }
  return true;
}

export function forestValid(
  s: RoomState,
  w: World,
  c: Context,
  site: ForestSite,
): boolean {
  return fits(s, w, c, site) && w.safeApproach?.(site.work, "supply") !== false;
}

export function forestSite(
  s: RoomState,
  w: World,
  c: Context,
  home: Point,
): ForestSite | undefined {
  const here = cell(c.position);
  if (!overworld(c.dimension) || horizontal(here, home) <= 32) return;
  const roots: Point[] = [];
  for (const p of w.trees?.() ?? []) {
    // The four soil-supported columns of a giant trunk count only once.
    if (
      horizontal(here, p) > 18 ||
      Math.abs(here.y - p.y) > 4 ||
      roots.some((q) => Math.abs(q.x - p.x) <= 1 && Math.abs(q.z - p.z) <= 1) ||
      reservedSite(s, c.dimension, p) ||
      !naturalTrunk((q) => w.block(q), p)
    )
      continue;
    roots.push(p);
  }
  if (roots.length < 3) return;
  const stands: Point[] = [];
  for (let dx = -6; dx <= 6; dx++)
    for (let dz = -6; dz <= 6; dz++) {
      const work = offset(here, dx, 0, dz);
      if (
        Math.hypot(dx, dz) <= 6 &&
        horizontal(work, home) > 32 &&
        roots.filter((p) => horizontal(work, p) <= 12).length >= 3
      )
        stands.push(work);
    }
  // Keep the closest tie. Match existing blocks in any order before
  // assigning the empty cells, so a partial row can be completed in place.
  let best: ForestSite | undefined;
  let reused = -1;
  for (const work of stands.sort(
    (a, b) => distance(a, here) - distance(b, here),
  )) {
    for (const [x, z] of directions) {
      const positions = row(work, x, z);
      const blocks = positions.map((p) => w.block(p));
      const count = blocks.filter((n) => n !== "air").length;
      if (
        count <= reused ||
        blocks.some((n) => n !== "air" && !fixtures.some((name) => name === n))
      )
        continue;
      const assign = (name: string) => {
        const index = blocks.includes(name)
          ? blocks.indexOf(name)
          : blocks.indexOf("air");
        if (index < 0) return;
        blocks[index] = null;
        return positions[index];
      };
      const chest = assign("chest"),
        furnace = assign("furnace"),
        table = assign("crafting_table");
      if (!chest || !furnace || !table) continue;
      const site = {
        dimension: c.dimension,
        work,
        chest,
        furnace,
        crafting_table: table,
      };
      if (!fits(s, w, c, site)) continue;
      // All four orientations share one approach and one threat assessment.
      if (best?.work !== work && w.safeApproach?.(work, "supply") === false)
        break;
      if (count === 3) return site;
      best = site;
      reused = count;
    }
  }
  return best;
}
