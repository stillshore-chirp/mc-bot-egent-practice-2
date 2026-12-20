import type { Bot } from "mineflayer";
import pathfinder, { type Move } from "mineflayer-pathfinder";
import type { Point } from "./survey.js";

export const timberRadius = 168;
export const treeSoil = new Set([
  "grass_block",
  "dirt",
  "podzol",
  "rooted_dirt",
  "coarse_dirt",
  "mycelium",
  "mud",
]);

export function naturalTrunk(
  block: (p: Point) => string | null | undefined,
  p: Point,
) {
  const log = block(p);
  if (
    !log?.endsWith("_log") ||
    log.startsWith("stripped_") ||
    !treeSoil.has(block({ ...p, y: p.y - 1 }) ?? "")
  )
    return;
  const leaves = log.slice(0, -4) + "_leaves";
  let top = p.y;
  while (top < p.y + 12 && block({ ...p, y: top + 1 }) === log) top++;
  // Logs on grass can be corner posts. Check for adjoining construction
  // before accepting even an intact canopy.
  for (let y = p.y; y <= top; y++)
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const side = block({ x: p.x + dx, y, z: p.z + dz });
      if (
        side &&
        /_planks$|_stairs$|_slab$|_door$|glass|bricks|_fence$|cobblestone|_wall$|stripped_|_wood$/u.test(
          side,
        )
      )
        return;
    }
  const cap = block({ ...p, y: top + 1 });
  if (cap === leaves) return log;
  if (top - p.y < 2 || cap !== "air") return;
  let nearby = 0,
    touching = false;
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++)
      for (let y = -1; y <= 1; y++) {
        if (block({ x: p.x + x, y: top + y, z: p.z + z }) !== leaves) continue;
        if (Math.abs(x) + Math.abs(z) + Math.abs(y) === 1) touching = true;
        nearby++;
      }
  return touching && nearby >= 8 ? log : undefined;
}

// Bias the last few blocks of a tie toward home. A tree on the opposite
// bank still has to pay the movement cost of every swim step.
class TrunkGoal extends pathfinder.goals.GoalNear {
  constructor(
    readonly trunk: Point,
    readonly homeCost: number,
  ) {
    super(trunk.x, trunk.y, trunk.z, 2);
  }
  override heuristic(node: Move) {
    return super.heuristic(node) + this.homeCost;
  }
}

export function timberRoute(bot: Bot, trees: Point[], home?: Point) {
  if (!trees.length) return;
  const from = bot.entity.position;
  const distance = (a: Point, b: Point) =>
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const options = trees
    .map((p) => new TrunkGoal(p, home ? distance(p, home) * 0.35 : 0))
    .sort(
      (a, b) =>
        distance(a.trunk, from) +
        a.homeCost -
        distance(b.trunk, from) -
        b.homeCost,
    )
    .slice(0, 32);
  const close = options.find((g) => distance(g.trunk, from) <= 4);
  if (close) return { target: close.trunk };
  const goal = new pathfinder.goals.GoalCompositeAny(options);
  const planner = bot.pathfinder;
  // The generator owns its search and does not replace the active goal.
  const step = planner
    .getPathFromTo(planner.movements, from, goal, {
      timeout: 45,
      tickTimeout: 40,
      optimizePath: false,
      searchRadius: 240,
    })
    .next();
  if (step.done || step.value.result.status === "noPath") return;
  const { path, status } = step.value.result;
  const end = path.at(-1);
  if (!end) return;
  const hit = options.find((g) => g.isEnd(end));
  if (status === "success" && hit && path.length <= 16)
    return { target: hit.trunk };
  // A partial search may authorize a short observed leg, never a guess
  // that the whole trip is walkable. Replan after reaching that leg.
  const next = path[Math.min(13, path.length - 1)];
  if (!next || distance(next, from) < 2) return;
  const candidate =
    hit ?? options.sort((a, b) => a.heuristic(end) - b.heuristic(end))[0];
  if (candidate)
    return {
      target: candidate.trunk,
      via: { x: next.x, y: next.y, z: next.z },
    };
}
