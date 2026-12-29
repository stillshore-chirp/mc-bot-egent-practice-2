import type { Point } from "../minecraft/survey.js";
import { key } from "../minecraft/survey.js";
import { inside, type RoomState } from "./model.js";
import { version } from "./planning.js";

export const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const offset = (p: Point, x = 0, y = 1, z = 0): Point => ({
  x: p.x + x,
  y: p.y + y,
  z: p.z + z,
});
export const withinYard = (anchor: Point, p: Point) =>
  distance(anchor, p) <= 40 && Math.abs(p.y - anchor.y) <= 10;
export const overworld = (name: string) =>
  name === "overworld" || name === "minecraft:overworld";

// Idle changes cannot claim a site being worked on, including pending
// approvals, other crops and paused or scheduled construction.
export function reservedSite(s: RoomState, dimension: string, p: Point) {
  if (s.zones.some((z) => z.dimension === dimension && inside(p, z)))
    return true;
  return reservedByJob(s, dimension, p, "construction");
}

// Using an existing kiln does not occupy a whole potential farm search
// area. Only actual plots, job bounds and planned build cells reserve it.
export function reservedByJob(
  s: RoomState,
  dimension: string,
  p: Point,
  use: "construction" | "kiln",
) {
  return s.jobs.some((job) => {
    if (
      job.dimension !== dimension ||
      job.status === "cancelled" ||
      job.status === "done"
    )
      return false;
    const i = job.intent;
    if ("a" in i) return inside(p, i);
    if (i.kind === "build")
      return version(s, job)?.cells.some((q) => key(q) === key(p));
    if (i.kind === "farm")
      return (
        job.field?.plots.some(
          (q) => q.x === p.x && q.z === p.z && Math.abs(q.y - p.y) <= 1,
        ) ??
        (use === "construction" && (!i.target || distance(i.target, p) <= 12))
      );
    return false;
  });
}
