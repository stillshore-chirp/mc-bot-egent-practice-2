import { Vec3 } from "vec3";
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
  const close = options.filter((g) => distance(g.trunk, from) <= 4);
  for (const g of close) {
    const { x, y, z } = g.trunk;
    const block = bot.blockAt(new Vec3(x, y, z));
    if (block?.name.endsWith("_log") && bot.canSeeBlock(block))
      return { target: g.trunk };
  }
  // The next log above a stump hides its centre from a close or uphill
  // eye. Walk out to a dry sightline and reobserve before digging.
  if (close.length) {
    const route = sightline(bot, close);
    if (route) return route;
  }
  const distant = options.filter((g) => !close.includes(g));
  if (!distant.length) return;
  const goal = new pathfinder.goals.GoalCompositeAny(distant);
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
  if (status !== "success" && distant.length > 1) {
    const dry = directDryGoal(bot, distant);
    if (dry) return { target: dry.trunk };
  }
  const end = path.at(-1);
  if (!end) return;
  const hit = distant.find((g) => g.isEnd(end));
  if (status === "success" && hit && path.length <= 16)
    return { target: hit.trunk };
  // A partial search may authorize a short observed leg, never a guess
  // that the whole trip is walkable. Replan after reaching that leg.
  const next = path[Math.min(13, path.length - 1)];
  if (!next || distance(next, from) < 2) return;
  const candidate =
    hit ?? distant.sort((a, b) => a.heuristic(end) - b.heuristic(end))[0];
  if (candidate)
    return {
      target: candidate.trunk,
      via: { x: next.x, y: next.y, z: next.z },
    };
}

// The frontier of an interrupted A* is chosen by remaining distance,
// which ignores the cost already spent swimming. Check a few nearby
// alternatives with the same movement rules before following that leg.
// Only accept a complete level walk, never extrapolate across gaps.
function directDryGoal(bot: Bot, options: TrunkGoal[]) {
  const start = bot.entity.position.floored();
  const movements = bot.pathfinder.movements;
  for (const goal of options.slice(0, 4)) {
    if (
      goal.trunk.y !== start.y ||
      start.distanceTo(new Vec3(goal.trunk.x, goal.trunk.y, goal.trunk.z)) > 16
    )
      continue;
    let at: Move = {
      x: start.x,
      y: start.y,
      z: start.z,
      remainingBlocks: 0,
      cost: 0,
      toBreak: [],
      toPlace: [],
      parkour: false,
      hash: [start.x, start.y, start.z].join(","),
    };
    for (let i = 0; i < 16; i++) {
      const dx = Math.sign(goal.trunk.x - at.x);
      const dz = Math.sign(goal.trunk.z - at.z);
      const next = movements
        .getNeighbors(at)
        .find(
          (p) =>
            p.y === start.y &&
            p.x === at.x + dx &&
            p.z === at.z + dz &&
            !p.toPlace.length &&
            !p.toBreak.length &&
            !p.parkour &&
            p.cost <= Math.SQRT2 &&
            !movements.getBlock(new Vec3(p.x, p.y, p.z), 0, 0, 0).liquid &&
            movements.getBlock(new Vec3(p.x, p.y, p.z), 0, -1, 0).physical,
        );
      if (!next) break;
      if (goal.isEnd(next)) return goal;
      at = next;
    }
  }
}

function sightline(bot: Bot, close: TrunkGoal[]) {
  const planner = bot.pathfinder;
  const goals: {
    goal: InstanceType<typeof pathfinder.goals.GoalBlock>;
    target: Point;
    via: Point;
  }[] = [];
  for (const { trunk } of close.slice(0, 4)) {
    const center = new Vec3(trunk.x + 0.5, trunk.y + 0.5, trunk.z + 0.5);
    for (const [x, z] of [
      [2, 0],
      [-2, 0],
      [0, 2],
      [0, -2],
      [2, 1],
      [2, -1],
      [-2, 1],
      [-2, -1],
      [1, 2],
      [-1, 2],
      [1, -2],
      [-1, -2],
    ] as const) {
      const foot = new Vec3(trunk.x + x, trunk.y, trunk.z + z);
      if (
        foot.equals(bot.entity.position.floored()) ||
        !/^(grass_block|dirt|stone|podzol|rooted_dirt|coarse_dirt|andesite|granite|diorite|moss_block)$/u.test(
          bot.blockAt(foot.offset(0, -1, 0))?.name ?? "",
        ) ||
        !["air", "short_grass"].includes(bot.blockAt(foot)?.name ?? "") ||
        bot.blockAt(foot.offset(0, 1, 0))?.name !== "air"
      )
        continue;
      const eye = foot.offset(0.5, 1.62, 0.5);
      const ray = center.minus(eye);
      const block = bot.world.raycast(eye, ray.unit(), ray.norm());
      if (
        !block ||
        !("position" in block) ||
        !(block.position instanceof Vec3) ||
        !block.position.equals(center.floored())
      )
        continue;
      goals.push({
        goal: new pathfinder.goals.GoalBlock(foot.x, foot.y, foot.z),
        target: trunk,
        via: { x: foot.x, y: foot.y, z: foot.z },
      });
    }
  }
  if (!goals.length) return;
  const step = planner
    .getPathFromTo(
      planner.movements,
      bot.entity.position,
      new pathfinder.goals.GoalCompositeAny(goals.map((g) => g.goal)),
      { timeout: 35, tickTimeout: 30, searchRadius: 10, optimizePath: false },
    )
    .next();
  if (step.done || step.value.result.status !== "success") return;
  const last = step.value.result.path.at(-1);
  if (!last) return;
  const hit = goals.find((g) => g.goal.isEnd(last));
  if (hit) return { target: hit.target, via: hit.via, precise: true };
}
