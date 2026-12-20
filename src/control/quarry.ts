import type { Point } from "../minecraft/survey.js";
import { offset } from "./homestead.js";
import type { World } from "./planning.js";

// On a capped outcrop, standing flush against the stone puts the eye
// above the exposed face. Aim through two open cells along the normal.
// The target must still be seen by the next survey after the walk.
export function quarryStands(
  w: World,
  from: Point,
  stone: Point,
  blocked: (q: Point) => boolean,
) {
  const cells: Point[] = [];
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const front = offset(stone, dx, 0, dz);
    const feet = offset(stone, dx * 2, 0, dz * 2);
    if (
      ![front, feet].every(
        (p) => w.block(p) === "air" && w.block(offset(p)) === "air",
      )
    )
      continue;
    if (
      !/^(?:grass_block|dirt|stone|gravel|andesite|granite|diorite|podzol)$/u.test(
        w.block(offset(feet, 0, -1)) ?? "",
      )
    )
      continue;
    if (blocked(feet) || w.safeApproach?.(feet, "supply") === false) continue;
    cells.push(feet);
  }
  const distance = (p: Point) =>
    Math.hypot(p.x + 0.5 - from.x, p.z + 0.5 - from.z);
  return cells.sort((a, b) => distance(a) - distance(b));
}
