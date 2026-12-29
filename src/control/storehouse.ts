import type { Point } from "../minecraft/survey.js";
import { distance, offset, overworld, reservedSite } from "./homestead.js";
import type { RoomState } from "./model.js";
import type { Context, World } from "./planning.js";

export const expansionRadius = 24;
const solid =
  /^(?:grass_block|dirt|stone|andesite|granite|diorite|cobblestone|stone_bricks|bricks|polished_deepslate|deepslate_tiles|[a-z_]+_(?:planks|log))$/u;
const fixture =
  /(?:door|gate|_bed|chest|barrel|furnace|crafting_table|ladder|rail|pressure_plate|torch|lever|button|water|lava|redstone_wire|_stairs)$/u;
const sides = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;

export function canStore(s: RoomState, w: World, c: Context, p: Point) {
  return !!storageFront(s, w, c, p);
}
export function storageFront(
  s: RoomState,
  w: World,
  c: Context,
  p: Point,
  workshop?: Point,
) {
  const home = workshop ?? s.landmarks?.home ?? s.landmarks?.bed;
  const empty = (name: string | null) =>
    name === "air" || (!!workshop && name === "cave_air");
  const free = (q: Point) =>
    empty(w.block(q)) &&
    empty(w.block(offset(q))) &&
    solid.test(w.block(offset(q, 0, -1)) ?? "") &&
    ![q, offset(q), offset(q, 0, -1)].some((t) =>
      reservedSite(s, c.dimension, t),
    );
  if (
    !home ||
    distance(p, home) > expansionRadius ||
    !overworld(c.dimension) ||
    s.mode !== "auto" ||
    s.locks.includes("place") ||
    s.locks.includes("open_window") ||
    !free(p) ||
    s.repairs.some(
      (r) => r.dimension === c.dimension && distance(p, r.position) < 2,
    ) ||
    (s.garden?.dimension === c.dimension &&
      s.garden.plots.some((q) => distance(q, p) < 2.5))
  )
    return false;
  // Keep a continuous aisle. Never turn two single chests into a double
  // chest or use the block directly in front of an existing workstation.
  for (let dx = -1; dx <= 1; dx++)
    for (let dz = -1; dz <= 1; dz++) {
      const q = offset(p, dx, 0, dz);
      const name = w.block(q);
      if (
        !name ||
        (fixture.test(name) &&
          !(workshop && /^(blast_)?furnace$/u.test(name))) ||
        fixture.test(w.block(offset(q)) ?? "") ||
        /^(?:farmland|dirt_path|water|lava)$/u.test(
          w.block(offset(q, 0, -1)) ?? "",
        )
      )
        return false;
    }
  const aisle = sides.find(([x, z]) => {
    const back = offset(p, -x, 0, -z);
    const front = offset(p, x, 0, z);
    return (
      // Furnaces may line the same wall, never cover an adjacent work face.
      (!workshop ||
        sides.every(([dx, dz]) => {
          const near = offset(p, dx, 0, dz);
          return (
            !/^(blast_)?furnace$/u.test(w.block(near) ?? "") ||
            (dx * x + dz * z === 0 &&
              solid.test(w.block(offset(near, -x, 0, -z)) ?? "") &&
              free(offset(near, x, 0, z)))
          );
        })) &&
      solid.test(w.block(back) ?? "") &&
      solid.test(w.block(offset(back)) ?? "") &&
      free(front) &&
      free(offset(front, z, 0, -x)) &&
      free(offset(front, -z, 0, x)) &&
      free(offset(front, x, 0, z))
    );
  });
  return aisle && offset(p, aisle[0], 0, aisle[1]);
}
export function storageSite(
  s: RoomState,
  w: World,
  c: Context,
  anchor: Point,
  unsafe: (q: Point) => boolean,
) {
  const home = s.landmarks?.home ?? s.landmarks?.bed;
  const sites: Point[] = [];
  const search = (center: Point, radius: number) => {
    for (let dx = -radius; dx <= radius; dx++)
      for (let dz = -radius; dz <= radius; dz++) {
        const p = offset(center, dx, 0, dz);
        if (
          home &&
          distance(p, home) <= expansionRadius &&
          w.block(p) === "air" &&
          sides.some(([x, z]) =>
            solid.test(w.block(offset(p, x, 0, z)) ?? ""),
          ) &&
          distance(c.position, offset(p, 0.5, 0, 0.5)) >= 1 &&
          !unsafe(p) &&
          canStore(s, w, c, p)
        )
          sites.push(p);
      }
  };
  search(anchor, 5);
  // A full chest may be on the opposite side of a crowded base.
  // Only widen the search when the original neighbourhood has no usable wall.
  if (home && !sites.length) {
    search(home, expansionRadius);
    if (!sites.length) {
      search(offset(home, 0, 1), expansionRadius);
      search(offset(home, 0, -1), expansionRadius);
    }
  }
  return sites.sort(
    (p, q) =>
      distance(p, c.position) - distance(q, c.position) ||
      distance(anchor, p) - distance(anchor, q),
  )[0];
}

// The first outdoor workshop has no storage wall yet. Only use a level,
// reachable cell next to the bench, with a clear lid and the aisle intact.
export function firstChestSite(
  s: RoomState,
  w: World,
  c: Context,
  table: Point,
  avoid: (p: Point) => boolean,
) {
  if (
    s.mode !== "auto" ||
    s.locks.includes("open_window") ||
    s.locks.includes("place") ||
    w.block(table) !== "crafting_table" ||
    reservedSite(s, c.dimension, table)
  )
    return;
  for (const [dx, dz] of sides) {
    const p = offset(table, dx, 0, dz);
    const d = distance(c.position, offset(p, 0.5, 0, 0.5));
    if (
      d < 1 ||
      d > 3.4 ||
      !solid.test(w.block(offset(p, 0, -1)) ?? "") ||
      w.block(p) !== "air" ||
      w.block(offset(p)) !== "air" ||
      [p, offset(p), offset(p, 0, -1)].some((q) =>
        reservedSite(s, c.dimension, q),
      ) ||
      sides.some(([x, z]) => {
        const q = offset(p, x, 0, z);
        return (x !== -dx || z !== -dz) && fixture.test(w.block(q) ?? "");
      }) ||
      s.repairs.some(
        (r) => r.dimension === c.dimension && distance(p, r.position) < 2,
      ) ||
      w.visibleFloor?.(p, true) === false ||
      avoid(p)
    )
      continue;
    return p;
  }
}
