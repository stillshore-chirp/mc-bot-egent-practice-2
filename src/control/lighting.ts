import type { Point } from "../minecraft/survey.js";
import { distance, offset, overworld, reservedSite } from "./homestead.js";
import type { RoomState } from "./model.js";
import type { Context, Step, World } from "./planning.js";
import { move } from "./planning.js";

const floor =
  /^(?:grass_block|dirt|stone|andesite|granite|diorite|cobblestone|stone_bricks|bricks|polished_deepslate|deepslate_tiles|[a-z_]+_planks)$/u;
const keepClear =
  /(?:_door|_gate|trapdoor|_bed|chest|barrel|furnace|crafting_table|rail|ladder|pressure_plate|torch|lantern|redstone_wire|wheat|carrots|potatoes|beetroots|water|lava)$/u;
const sides = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
export interface LightWork extends Step {
  lighting: Point;
}

// Some servers send the new torch block without a replacement light array.
// A clear shortest path of 13 steps still has at least one level of light.
// Never infer that light travels through an unknown cell or a solid wall.
export function torchReaches(w: World, source: Point, target: Point) {
  const steps =
    Math.abs(source.x - target.x) +
    Math.abs(source.y - target.y) +
    Math.abs(source.z - target.z);
  if (steps >= 14 || w.block(source) !== "torch") return false;
  const seen = new Set<string>();
  function clear(p: Point): boolean {
    if (p.x === target.x && p.y === target.y && p.z === target.z) return true;
    for (const axis of ["x", "y", "z"] as const) {
      if (p[axis] === target[axis]) continue;
      const q = { ...p };
      q[axis] += Math.sign(target[axis] - p[axis]);
      const id = [q.x, q.y, q.z].join(",");
      if (seen.has(id)) continue;
      seen.add(id);
      const block = w.block(q);
      if (
        (block === "air" || block === "cave_air" || block === "torch") &&
        clear(q)
      )
        return true;
    }
    return false;
  }
  return clear(source);
}

export function canLight(
  s: RoomState,
  w: World,
  c: Context,
  p: Point,
  route = false,
) {
  const base = s.landmarks?.home ?? s.landmarks?.bed ?? s.landmarks?.respawn;
  const under = offset(p, 0, -1);
  const clear = (b: string | null | undefined) =>
    b === "air" || (route && b === "cave_air");
  const surface = w.block(under) ?? "";
  if (
    !overworld(c.dimension) ||
    (!route &&
      (!base || distance(base, p) > 28 || Math.abs(p.y - base.y) > 4)) ||
    Math.abs(c.position.y - p.y) > 1.5 ||
    s.mode !== "auto" ||
    s.locks.includes("place") ||
    !(
      floor.test(surface) ||
      (route &&
        /^(deepslate|cobbled_deepslate|tuff|gravel|sand|sandstone|moss_block|podzol|coarse_dirt)$/u.test(
          surface,
        ))
    ) ||
    !clear(w.block(p)) ||
    !clear(w.block(offset(p))) ||
    w.blockLight?.(p) !== 0 ||
    !w.visibleFloor?.(p, route) ||
    reservedSite(s, c.dimension, p) ||
    reservedSite(s, c.dimension, under) ||
    s.repairs.some(
      (r) => r.dimension === c.dimension && distance(r.position, p) < 2,
    ) ||
    (s.garden?.dimension === c.dimension &&
      s.garden.plots.some((q) => distance(q, p) < 2))
  )
    return false;
  for (const [dx, dz] of sides) {
    const q = offset(p, dx, 0, dz);
    const n = w.block(q);
    const b = w.block(offset(q, 0, -1));
    if (
      !n ||
      !b ||
      keepClear.test(n) ||
      b === "farmland" ||
      (!route && b === "dirt_path")
    )
      return false;
  }
  return true;
}

// Inspect only the walking surface visible from the current stop. No trip
// into caves, behind walls, onto roofs, or outside the observed home area.
export function lightStep(
  s: RoomState,
  w: World,
  c: Context,
  unsafe: (p: Point) => boolean,
  eligible: (a: Step) => boolean,
  local: boolean,
): LightWork | undefined {
  const base = s.landmarks?.home ?? s.landmarks?.bed ?? s.landmarks?.respawn;
  if (
    !base ||
    !w.blockLight ||
    !w.visibleFloor ||
    distance(base, c.position) > 30 ||
    s.locks.includes("place")
  )
    return;
  const feet = {
    x: Math.floor(c.position.x),
    y: Math.floor(c.position.y),
    z: Math.floor(c.position.z),
  };
  const choices: { step: LightWork; score: number }[] = [];
  for (let dx = -6; dx <= 6; dx++)
    for (let dz = -6; dz <= 6; dz++) {
      if (Math.hypot(dx, dz) > 6 || Math.hypot(dx, dz) < 1.5) continue;
      for (const dy of [0, 1, -1]) {
        const p = offset(feet, dx, dy, dz);
        const d = distance(offset(c.position, 0, 1.62), offset(p, 0.5, 0, 0.5));
        const reach = d <= 3.9;
        if (!reach && (local || s.locks.includes("move_to"))) continue;
        if (!canLight(s, w, c, p) || unsafe(p)) continue;
        const place: LightWork = {
          lighting: p,
          phase: "拠点の暗所に松明を設置",
          expectedBlock: "air",
          op: { kind: "place", position: p, item: "torch", face: "up" },
        };
        if (!eligible(place)) continue;
        const step = reach
          ? place
          : { ...move(p, "拠点の暗い床に近づく", 2.4), lighting: p };
        if (!eligible(step)) continue;
        const dark = sides.filter(([i, j]) => {
          const q = offset(p, i, 0, j);
          return (
            w.block(q) === "air" &&
            w.blockLight?.(q) === 0 &&
            floor.test(w.block(offset(q, 0, -1)) ?? "")
          );
        }).length;
        const covered = [2, 3, 4].some((y) =>
          floor.test(w.block(offset(p, 0, y)) ?? ""),
        );
        choices.push({
          step,
          score:
            (reach ? 40 : 0) +
            (covered ? 10 : 0) +
            dark * 2 -
            d -
            distance(p, base) / 5,
        });
      }
    }
  return choices.sort((a, b) => b.score - a.score)[0]?.step;
}
