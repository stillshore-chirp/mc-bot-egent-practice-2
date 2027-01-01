import type { Point } from "../minecraft/survey.js";
import { offset } from "./homestead.js";
import type { World } from "./planning.js";

const normals = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const cap = (w: World, p: Point) =>
  /^(?:grass_block|dirt)$/u.test(w.block(offset(p)) ?? "");
const open = (w: World, p: Point) =>
  w.block(p) === "air" && w.block(offset(p)) === "air";
const footing = (w: World, p: Point) =>
  /^(?:grass_block|dirt|stone|gravel|andesite|granite|diorite|podzol)$/u.test(
    w.block(offset(p, 0, -1)) ?? "",
  );

// An item two cells under a low roof cannot be picked up from the lip.
// Keep the survey as evidence for scouting, without cutting this face.
export function recessedStone(w: World, p: Point) {
  if (!cap(w, p)) return false;
  const sides = normals.map(([x, z]) => offset(p, x, 0, z));
  return (
    sides.some((q) => w.block(q) === "air" && cap(w, q)) &&
    !sides.some((q) => open(w, q) && footing(w, q))
  );
}

// Follow the edge of the visible overhang to its end. Only plan a
// viewpoint; the next survey must discover its own collectible stone.
export function quarryCorners(
  w: World,
  p: Point,
  from: Point,
  blocked: (p: Point) => boolean,
) {
  const corners: Point[] = [];
  for (const [dx, dz] of normals) {
    const x = from.x - p.x - 0.5,
      z = from.z - p.z - 0.5;
    if (dx * x + dz * z < Math.abs(dz * x - dx * z)) continue;
    const lip = offset(p, dx, 0, dz);
    corners.push(...aroundLip(w, lip, dx, dz, blocked));
  }
  return corners;
}

function aroundLip(
  w: World,
  lip: Point,
  dx: number,
  dz: number,
  blocked: (p: Point) => boolean,
) {
  const corners: Point[] = [];
  if (w.block(lip) !== "air" || !cap(w, lip) || blocked(lip)) return [];
  for (const sign of [-1, 1]) {
    for (let n = 1; n <= 8; n++) {
      const edge = offset(lip, sign * n * dz, 0, sign * n * dx);
      if (blocked(edge)) break;
      if (cap(w, edge)) continue;
      const view = offset(edge, sign * dz - dx * 2, 0, sign * dx - dz * 2);
      if (open(w, edge) && open(w, view) && footing(w, view) && !blocked(view))
        corners.push(view);
      break;
    }
  }
  return corners;
}

// At a surveyed side, only the open edge of the overhang is visible.
// Follow it away from the approach. Never infer a stone behind it.
export function quarryBeyond(
  w: World,
  side: Point,
  from: Point,
  blocked: (p: Point) => boolean,
) {
  return normals.flatMap(([dx, dz]) => {
    const lip = offset(side, -2 * dx, 0, -2 * dz);
    const front = offset(side, -dx, 0, -dz);
    if (!open(w, front) || blocked(front)) return [];
    return aroundLip(w, lip, dx, dz, blocked).filter((p) =>
      dx === 0
        ? (p.x - side.x) * (side.x - from.x) > 0
        : (p.z - side.z) * (side.z - from.z) > 0,
    );
  });
}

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
  for (const [dx, dz] of normals) {
    const front = offset(stone, dx, 0, dz);
    const feet = offset(stone, dx * 2, 0, dz * 2);
    if (!open(w, front) || !open(w, feet) || !footing(w, feet)) continue;
    if (blocked(feet)) continue;
    cells.push(feet);
  }
  const distance = (p: Point) =>
    Math.hypot(p.x + 0.5 - from.x, p.z + 0.5 - from.z);
  return cells.sort((a, b) => distance(a) - distance(b));
}
