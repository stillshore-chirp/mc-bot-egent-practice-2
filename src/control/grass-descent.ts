import { oreTier } from "../minecraft/ore.js";
import type { Point } from "../minecraft/survey.js";
import { cell, type Branch } from "./gallery.js";
import { offset, distance } from "./homestead.js";
import type { Context, World } from "./planning.js";

const earth = /^(grass_block|dirt|coarse_dirt|podzol)$/u;
const natural = /^(stone|andesite|diorite|granite|tuff|deepslate)$/u;
const tuft = /^(short_grass|tall_grass|fern|large_fern)$/u;
const air = /^(air|cave_air)$/u;

// A 0.6-wide player stopped against a full block has its centre
// exactly 0.8 from the adjacent cell centre. Touching that face still
// leaves the entire footprint on the current tread.
export const treadOverlap = 0.8 - 1e-7;

// Choose the heading on the surface, never by looking for buried ore.
// Only advance a stair after seeing the new floor and three clear cells above the upper floor.
export function grassDescent(
  w: World,
  c: Context,
  home: Point,
  arrival: Point,
  reject: (p: Point) => boolean,
  started?: Branch & { pickupFrom?: Point },
) {
  const q = cell(c.position);
  const block = (p: Point) => w.block(p) ?? "";
  const passable = (p: Point) => air.test(block(p)) || tuft.test(block(p));
  // A seam can be a sound support without being the next block to cut.
  // Tool and capacity checks apply only to the actual target.
  const ground = (p: Point) => {
    const name = block(p);
    return earth.test(name) || natural.test(name) || oreTier(name) > 0;
  };
  if (
    reject(q) ||
    !ground(offset(q, 0, -1)) ||
    !passable(q) ||
    !passable(offset(q)) ||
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
  // A pickup can climb onto a ledge beyond the last cut. Retrace only
  // the short walk to a confirmed step, never dig from the ledge itself.
  if (started?.pickupFrom) {
    const { origin, dx, dz, pickupFrom: p } = started;
    const n = origin.y - p.y;
    if (
      n >= 0 &&
      p.x === origin.x + n * dx &&
      p.z === origin.z + n * dz &&
      distance(q, p) > 0
    ) {
      const support = offset(p, 0, -1);
      if (
        Math.hypot(q.x - p.x, q.z - p.z) > 3 ||
        Math.abs(q.y - p.y) > 1 ||
        reject(support) ||
        !ground(support) ||
        [p, offset(p), offset(p, 0, 2)].some(
          (v) => reject(v) || !air.test(block(v)),
        )
      )
        return;
      return { kind: "walk" as const, axis: started, p, rejoin: true };
    }
  }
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
    // The bottom cell is below the previous floor. It does not count
    // toward the three cells shared by the two sides of a step.
    const clearance = [
      // Expose the underside of the crown before aiming above eye level.
      offset(tread, 0, 2),
      offset(tread, 0, 3),
      offset(tread),
      tread,
    ];
    if ([floor, ...clearance].some(reject) || !ground(floor)) continue;
    // Only ordinary grass and ferns may fall with their supporting soil.
    // Never aim at the plant. Wait for clear space before stepping down.
    const above = offset(tread, 0, 4);
    if (!passable(above) && !ground(above)) continue;
    if (
      !started &&
      (!earth.test(block(tread)) ||
        !passable(offset(tread)) ||
        !passable(offset(tread, 0, 2)))
    )
      continue;
    if (!clearance.every((p) => passable(p) || ground(p))) continue;
    const target = clearance.find(ground);
    const plant = offset(target ?? tread);
    if (target && tuft.test(block(plant))) {
      if (!earth.test(block(target)) || reject(plant)) continue;
      if (
        /^(tall_grass|large_fern)$/u.test(block(plant)) &&
        (block(offset(plant)) !== block(plant) || reject(offset(plant)))
      )
        continue;
    } else if (clearance.some((p) => tuft.test(block(p)))) continue;
    if (!target) return { kind: "walk" as const, axis, p: tread };
    if (
      target.y < q.y &&
      Math.abs(c.position.x - target.x - 0.5) < treadOverlap &&
      Math.abs(c.position.z - target.z - 0.5) < treadOverlap
    )
      continue;
    return { kind: "dig" as const, axis, p: target, rock: block(target) };
  }
}
