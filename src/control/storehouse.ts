import type { Point } from "../minecraft/survey.js";
import { distance, offset, overworld, reservedSite } from "./homestead.js";
import type { RoomState } from "./model.js";
import type { Context, World } from "./planning.js";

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
  const home = s.landmarks?.home ?? s.landmarks?.bed;
  const free = (q: Point) =>
    w.block(q) === "air" &&
    w.block(offset(q)) === "air" &&
    solid.test(w.block(offset(q, 0, -1)) ?? "") &&
    ![q, offset(q), offset(q, 0, -1)].some((t) =>
      reservedSite(s, c.dimension, t),
    );
  if (
    !home ||
    distance(p, home) > 10 ||
    !overworld(c.dimension) ||
    s.mode !== "auto" ||
    c.health < 14 ||
    c.food < 12 ||
    (c.tick >= 10500 && c.tick <= 23458) ||
    w.thunderstorm?.() ||
    s.locks.includes("place") ||
    s.locks.includes("open_window") ||
    !free(p) ||
    !w.safeApproach?.(p, "supply") ||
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
        fixture.test(name) ||
        fixture.test(w.block(offset(q)) ?? "") ||
        /^(?:farmland|dirt_path|water|lava)$/u.test(
          w.block(offset(q, 0, -1)) ?? "",
        )
      )
        return false;
    }
  return sides.some(([x, z]) => {
    const back = offset(p, -x, 0, -z);
    const front = offset(p, x, 0, z);
    return (
      solid.test(w.block(back) ?? "") &&
      solid.test(w.block(offset(back)) ?? "") &&
      free(front) &&
      free(offset(front, z, 0, -x)) &&
      free(offset(front, -z, 0, x)) &&
      free(offset(front, x, 0, z))
    );
  });
}
export function storageSite(
  s: RoomState,
  w: World,
  c: Context,
  anchor: Point,
  unsafe: (q: Point) => boolean,
) {
  const sites: Point[] = [];
  for (let dx = -5; dx <= 5; dx++)
    for (let dz = -5; dz <= 5; dz++) {
      const p = offset(anchor, dx, 0, dz);
      if (
        distance(c.position, offset(p, 0.5, 0, 0.5)) >= 1 &&
        !unsafe(p) &&
        canStore(s, w, c, p)
      )
        sites.push(p);
    }
  return sites.sort(
    (p, q) =>
      distance(p, c.position) - distance(q, c.position) ||
      distance(anchor, p) - distance(anchor, q),
  )[0];
}
