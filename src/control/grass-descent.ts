import type { Point } from "../minecraft/survey.js";
import { cell, type Branch } from "./gallery.js";
import { offset, distance } from "./homestead.js";
import type { Context, World } from "./planning.js";

const earth = /^(grass_block|dirt|coarse_dirt|podzol)$/u;
const natural = /^(stone|andesite|diorite|granite|tuff|deepslate)$/u;
const air = /^(air|cave_air)$/u;

// Choose the heading on the surface, never by looking for buried ore.
// Only advance a stair after seeing the new floor and three clear cells.
export function grassDescent(
  w: World,
  c: Context,
  home: Point,
  arrival: Point,
  reject: (p: Point) => boolean,
  started?: Branch,
) {
  const q = cell(c.position);
  const block = (p: Point) => w.block(p) ?? "";
  const ground = (p: Point) => earth.test(block(p)) || natural.test(block(p));
  if (
    reject(q) ||
    !ground(offset(q, 0, -1)) ||
    !air.test(block(q)) ||
    !air.test(block(offset(q))) ||
    q.y <= Math.max(16, home.y - 54)
  )
    return;
  if (
    !started &&
    (distance(q, arrival) > 2 ||
      distance(q, home) < 12 ||
      !earth.test(block(offset(q, 0, -1))))
  )
    return;
  const headings = started
    ? [started]
    : (
        [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const
      )
        .map(([dx, dz]) => ({ origin: q, dx, dz }))
        .sort(
          (a, b) =>
            distance(offset(q, b.dx, 0, b.dz), home) -
            distance(offset(q, a.dx, 0, a.dz), home),
        );
  for (const axis of headings) {
    const { origin, dx, dz } = axis;
    const n = origin.y - q.y;
    if (n < 0 || q.x !== origin.x + dx * n || q.z !== origin.z + dz * n)
      continue;
    const tread = offset(q, dx, -1, dz);
    const floor = offset(tread, 0, -1);
    const clearance = [offset(tread, 0, 2), offset(tread), tread];
    if ([floor, ...clearance].some(reject) || !ground(floor)) continue;
    // Do not cut support beneath a building, crop, tree or falling column.
    if (!air.test(block(offset(tread, 0, 3))) && !ground(offset(tread, 0, 3)))
      continue;
    if (
      !started &&
      (!earth.test(block(tread)) ||
        !air.test(block(offset(tread))) ||
        !air.test(block(offset(tread, 0, 2))))
    )
      continue;
    if (!clearance.every((p) => air.test(block(p)) || ground(p))) continue;
    const target = clearance.find((p) => !air.test(block(p)));
    if (!target) return { kind: "walk" as const, axis, p: tread };
    // A 0.6-wide player stopped against a full block has its centre
    // exactly 0.8 from the adjacent cell centre. Touching that face still
    // leaves the entire footprint on the current tread.
    const overlap = 0.8 - 1e-7;
    if (
      target.y < q.y &&
      Math.abs(c.position.x - target.x - 0.5) < overlap &&
      Math.abs(c.position.z - target.z - 0.5) < overlap
    )
      continue;
    return { kind: "dig" as const, axis, p: target, rock: block(target) };
  }
}
