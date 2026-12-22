import type { Point } from "../minecraft/survey.js";
import { address, type Experience } from "./outcomes.js";
import type { World, Context } from "./planning.js";

const natural = /^(stone|granite|diorite|andesite|tuff)$/u;
const sound = /^(stone|granite|diorite|andesite|tuff|deepslate|[a-z_]+_ore)$/u;
const air = /^(air|cave_air)$/u;
export const cell = (p: Point) => ({
  x: Math.floor(p.x),
  y: Math.floor(p.y),
  z: Math.floor(p.z),
});
const shift = (p: Point, x: number, y: number, z: number) => ({
  x: p.x + x,
  y: p.y + y,
  z: p.z + z,
});
export interface Branch {
  origin: Point;
  dx: number;
  dz: number;
}
export function segment(
  w: World,
  c: Context,
  branch: Branch,
  reject: (p: Point) => boolean,
  exp: Experience,
) {
  const q = cell(c.position),
    { origin, dx, dz } = branch;
  const n = (q.x - origin.x) * dx + (q.z - origin.z) * dz;
  if (
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    n < 0 ||
    n >= 9 ||
    origin.y !== q.y ||
    q.x !== origin.x + n * dx ||
    q.z !== origin.z + n * dz
  )
    return;
  const block = (p: Point) => w.block(p) ?? "";
  const open = (p: Point) => air.test(block(p)) || block(p) === "torch";
  // Revalidate every cell back to the marked descent. Do not follow cave air into a void.
  for (let i = 0; i <= n; i++) {
    const at = shift(origin, i * dx, 0, i * dz);
    if (
      reject(at) ||
      !open(at) ||
      !air.test(block(shift(at, 0, 1, 0))) ||
      !w.safeApproach?.(at, "supply") ||
      (w.blockLight?.(at) ?? 0) < 3
    )
      return;
    if (i > 0 && !sound.test(block(shift(at, 0, -1, 0)))) return;
  }
  const foot = shift(q, dx, 0, dz),
    head = shift(foot, 0, 1, 0);
  if (
    [foot, head, shift(foot, 0, -1, 0), shift(head, 0, 1, 0)].some(reject) ||
    !w.safeApproach?.(foot, "supply")
  )
    return;
  if (open(foot) && air.test(block(head))) {
    if (
      !sound.test(block(shift(foot, 0, -1, 0))) ||
      !w.visibleFloor?.(foot, true)
    )
      return;
    if ((w.blockLight?.(foot) ?? 0) < 5)
      return air.test(block(foot))
        ? { kind: "light" as const, p: foot, branch }
        : undefined;
    return { kind: "walk" as const, p: foot, branch };
  }
  const p = air.test(block(head)) ? foot : head;
  // Select by visible rock alone. Hidden neighbours supply a binary safety veto.
  if (
    !w.visibleFloor?.(shift(p, 0, 1, 0)) ||
    !natural.test(block(p)) ||
    (exp.sites.find((s) => s.key === address("probe", p))?.retry ?? 0) >
      Date.now()
  )
    return;
  if (
    !sound.test(block(shift(foot, 0, -1, 0))) ||
    !sound.test(block(shift(head, 0, 1, 0)))
  )
    return;
  for (const v of [head, foot]) {
    if (v === head && air.test(block(v))) continue;
    if (
      !sound.test(block(v)) ||
      [shift(v, dx, 0, dz), shift(v, dz, 0, -dx), shift(v, -dz, 0, dx)].some(
        (t) => !sound.test(block(t)),
      )
    )
      return;
  }
  return { kind: "dig" as const, p, rock: block(p), branch };
}
