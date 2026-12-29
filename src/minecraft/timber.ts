import { Vec3 } from "vec3";
import { isGate, NavigationMovements } from "./navigation-movements.js";
import type { Bot } from "mineflayer";
import pathfinder, { type Move } from "mineflayer-pathfinder";
import { visibleWorkBlockCenter } from "./player-body-observation.js";
import type { Point } from "./survey.js";

export const timberRadius = 200;
const legLength = 14;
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
  for (let y = p.y; y <= top; y++)
    if (adjoinsConstruction(block, { ...p, y })) return;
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

type BlockAt = (p: Point) => string | null | undefined;
// Worksite observations may be of a visible segment above the ground.
export function naturalRoot(block: BlockAt, p: Point, name: string) {
  if (block(p) !== name) return;
  let root = p;
  while (block({ ...root, y: root.y - 1 }) === name)
    root = { ...root, y: root.y - 1 };
  if (naturalTrunk(block, root) === name) return root;
}

export function adjoinsConstruction(block: BlockAt, p: Point) {
  // Logs on grass can be corner posts. Check for adjoining construction
  // before accepting even an intact canopy.

  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const side = block({ x: p.x + dx, y: p.y, z: p.z + dz });
    if (
      side &&
      /_planks$|_stairs$|_slab$|_door$|glass|bricks|_fence$|cobblestone|_wall$|stripped_|_wood$/u.test(
        side,
      )
    )
      return true;
  }
  return false;
}

// Snapshot the connected crown while the ground still identifies the tree.
// A second soil-supported column belongs to another tree, even under shared leaves.
export function treeLogs(block: BlockAt, root: Point, log: string) {
  const logs: Point[] = [];
  for (let y = root.y; block({ ...root, y }) === log; y++)
    logs.push({ ...root, y });
  const leaves = log.slice(0, -4) + "_leaves";
  const seen = new Set(logs.map((p) => [p.x, p.y, p.z].join(",")));
  for (const p of logs) {
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (let dy = -1; dy <= 1; dy++) {
          const q = { x: p.x + dx, y: p.y + dy, z: p.z + dz };
          if (q.y < root.y + 2) continue;
          const id = [q.x, q.y, q.z].join(",");
          if (seen.has(id)) continue;
          seen.add(id);
          if (block(q) !== log || adjoinsConstruction(block, q)) continue;
          let y = q.y - 1;
          while (block({ ...q, y }) === log) y--;
          const base = block({ ...q, y });
          if (!base || treeSoil.has(base)) continue;
          if (
            ![
              block({ ...q, y: q.y + 1 }),
              base,
              block({ ...q, x: q.x - 1 }),
              block({ ...q, x: q.x + 1 }),
              block({ ...q, z: q.z - 1 }),
              block({ ...q, z: q.z + 1 }),
            ].includes(leaves)
          )
            continue;
          logs.push(q);
        }
  }
  return logs;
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

export type TimberReport = (
  detail: string,
  blocked: boolean,
  bank?: Point,
) => void;
export interface TimberRoute {
  target: Point;
  via?: Point;
  precise?: boolean;
  crossing?: Point[];
}

// Pathfinder marks water plants as passable, but they still submerge
// the player. Match the shallow-water escape decision at every landing.
function submerged(block: { name: string }) {
  return ["water", "seagrass", "tall_seagrass", "kelp", "kelp_plant"].includes(
    block.name,
  );
}

function wet(block: { name: string; liquid: boolean }) {
  return block.liquid || submerged(block);
}

// A partial A* may stop on dry ground long before a lake. Estimate
// water cost before pruning the goal list, leaving the actual crossing
// and every edge to the normal planner. A bridge replaces the water
// immediately, and a lone candidate remains available.
function distantWater(bot: Bot, from: Point, target: Point) {
  const dx = target.x - from.x,
    dz = target.z - from.z;
  const distance = Math.max(Math.abs(dx), Math.abs(dz));
  if (distance <= legLength) return 0;
  const stride = 4;
  let run = 0,
    longest = 0;
  for (let d = stride; d < distance; d += stride) {
    const x = Math.floor(from.x + ((dx + 0.5) * d) / distance),
      z = Math.floor(from.z + ((dz + 0.5) * d) / distance);
    let water = false;
    for (
      let y = Math.floor(Math.min(from.y, target.y)) - 1, depth = 0;
      depth < 8;
      depth++, y--
    ) {
      const block = bot.blockAt(new Vec3(x, y, z), false);
      if (!block) break;
      if (block.name === "air") continue;
      water = submerged(block);
      break;
    }
    run = water ? run + stride : 0;
    longest = Math.max(longest, run);
  }
  return longest > legLength ? longest : 0;
}

export function timberRoute(
  bot: Bot,
  trees: Point[],
  home?: Point,
  report?: TimberReport,
  firstCut: (root: Point) => Point = (root) => root,
  canUseGate?: (at: Point) => boolean,
): TimberRoute | undefined {
  if (!trees.length) return;
  const from = bot.entity.position;
  const distance = (a: Point, b: Point) =>
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const options = trees
    .map(
      (p) =>
        new TrunkGoal(
          p,
          (home ? distance(p, home) * 0.35 : 0) +
            (trees.length > 1 ? distantWater(bot, from, p) : 0),
        ),
    )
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
    const { x, y, z } = firstCut(g.trunk);
    const block = bot.blockAt(new Vec3(x, y, z));
    if (
      block?.name.endsWith("_log") &&
      (bot.canSeeBlock(block) || visibleWorkBlockCenter(bot, block))
    )
      return { target: g.trunk };
  }
  // Gate interaction is planned here, but dispatched by normal movement.
  // A timber search never assumes cuts or temporary supports.
  const live = bot.pathfinder.movements;
  const moves =
    canUseGate && live instanceof NavigationMovements
      ? live.routePlanner(canUseGate)
      : live;
  if (moves !== live) {
    moves.canDig = false;
    moves.countScaffoldingItems = () => 0;
    // Pathfinder counts opening a gate as a placement and may decrement
    // zero to -1. Explicitly exclude building even beyond that edge.
    moves.exclusionAreasPlace.push(() => 100);
  }
  // The next log above a stump hides its centre from a close or uphill
  // eye. Walk out to a dry sightline and reobserve before digging.
  if (close.length) {
    const route = sightline(bot, close, firstCut, moves);
    if (route) return route;
  }
  const distant = options.filter((g) => !close.includes(g));
  if (!distant.length) return;
  const goal = new pathfinder.goals.GoalCompositeAny(distant);
  const planner = bot.pathfinder;
  // The generator owns its search and does not replace the active goal.
  const step = planner
    .getPathFromTo(moves, from, goal, {
      timeout: 45,
      tickTimeout: 40,
      optimizePath: false,
      searchRadius: 240,
    })
    .next();
  if (step.done) return;
  const { path, status, cost } = step.value.result;
  const inWater = (p: Point) =>
    wet(planner.movements.getBlock(new Vec3(p.x, p.y, p.z), 0, 0, 0));
  const leg = path.slice(0, legLength);
  const first = leg.findIndex(inWater);
  const note = (reason: string, blocked = false, alt?: number, bank?: Point) =>
    report?.(
      "候補" +
        String(options.length) +
        " ・ " +
        (status === "success"
          ? "探索完了"
          : status === "noPath"
            ? "経路なし"
            : "途中結果") +
        " ・ 費用" +
        String(Math.round(cost * 10) / 10) +
        " ・ 水中" +
        String(leg.filter(inWater).length) +
        (alt === undefined
          ? ""
          : " ・ 陸路費用" + String(Math.round(alt * 10) / 10)) +
        " ・ " +
        reason,
      blocked,
      ...(bank ? [bank] : []),
    );
  const crossing = first >= 0 ? bankCrossing(bot, path, first) : undefined;
  if (status !== "success" || first >= 0) {
    const dry = directDryGoal(bot, distant);
    if (dry && (status !== "success" || !crossing || dry.cost <= cost + 5)) {
      note("陸路確認", false, dry.cost);
      return { target: dry.goal.trunk };
    }
  }
  const end = path.at(-1);
  if (!end || status === "noPath") {
    note("到達先なし", true);
    return;
  }
  const hit = distant.find((g) => g.isEnd(end));
  const candidate =
    hit ??
    distant.slice().sort((a, b) => a.heuristic(end) - b.heuristic(end))[0];
  if (!candidate) return;
  const target = candidate.trunk;
  if (first >= 0) {
    // A route may be interrupted midstream. Authorize only the first
    // short crossing with a known standing cell on the far bank.

    if (crossing) {
      note("対岸確認");
      return { target, ...crossing, precise: true };
    }
    note("渡水先未確認", true, undefined, leg[first]);
    return;
  }
  if (status === "success" && hit && path.length <= legLength) {
    note("陸路到達圏");
    return { target };
  }
  // Never end the leg on a closed gate. A radius-one arrival on the
  // approach side would report progress without crossing the threshold.
  const last = leg.at(-1);
  if (
    last?.toPlace.length &&
    isGate(bot.blockAt(new Vec3(last.x, last.y, last.z), false)?.name)
  ) {
    const past = path[leg.length];
    const stop =
      past && !inWater(past) && !past.toPlace.length ? past : leg.at(-2);
    if (!stop || distance(stop, from) < 2) return;
    note("柵門を経由");
    return { target, via: { x: stop.x, y: stop.y, z: stop.z }, precise: true };
  }
  if (!last || distance(last, from) < 2) {
    note("移動余地なし", true);
    return;
  }
  note("陸路中継");
  return { target, via: { x: last.x, y: last.y, z: last.z } };
}

function bankCrossing(bot: Bot, path: Move[], first: number) {
  const moves = bot.pathfinder.movements;
  const crossing: Point[] = [];
  const entry = path[first],
    from = path[first - 1] ?? bot.entity.position.floored();
  if (!entry) return;
  // Use the normal leg as the search horizon. A partial path may
  // suggest a direction, but each missing edge needs a real neighbor
  // and the final target must be a supported landing, never water.
  let previous: Point = from;
  const seen = new Set<string>([[from.x, from.z].join(",")]);
  let current = entry;
  for (let i = first; i < legLength; i++) {
    const dx = current.x - previous.x,
      dz = current.z - previous.z;
    const id = [current.x, current.z].join(",");
    if (
      Math.max(Math.abs(dx), Math.abs(dz)) !== 1 ||
      seen.has(id) ||
      Math.abs(current.y - previous.y) > 1
    )
      return;
    seen.add(id);
    const p = new Vec3(current.x, current.y, current.z);
    const feet = moves.getBlock(p, 0, 0, 0),
      head = moves.getBlock(p, 0, 1, 0);
    if (
      !feet.safe ||
      !head.safe ||
      wet(head) ||
      current.toBreak.length ||
      current.toPlace.length ||
      current.parkour
    )
      return;
    if (!submerged(feet)) {
      if (feet.liquid) return;
      if (!moves.getBlock(p, 0, -1, 0).physical) return;
      return { via: { x: p.x, y: p.y, z: p.z }, crossing };
    }
    crossing.push({ x: p.x, y: p.y, z: p.z });
    const next: Move | undefined =
      path[i + 1] ??
      moves
        .getNeighbors(current)
        .find(
          (q) =>
            q.x === p.x + dx &&
            q.z === p.z + dz &&
            q.y >= p.y &&
            q.y <= p.y + 1,
        );
    if (!next) return;
    previous = current;
    current = next;
  }
}

// The frontier of an interrupted A* is chosen by remaining distance,
// which ignores the cost already spent swimming. Check a few nearby
// alternatives with the same movement rules before following that leg.
// Only accept a complete level walk, never extrapolate across gaps.
function directDryGoal(bot: Bot, options: TrunkGoal[]) {
  const start = bot.entity.position.floored();
  const movements = bot.pathfinder.movements;
  let best: { goal: TrunkGoal; cost: number } | undefined;
  for (const goal of options.slice(0, 4)) {
    let cost = 0;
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
            !wet(movements.getBlock(new Vec3(p.x, p.y, p.z), 0, 0, 0)) &&
            movements.getBlock(new Vec3(p.x, p.y, p.z), 0, -1, 0).physical,
        );
      if (!next) break;
      cost += next.cost;
      if (goal.isEnd(next)) {
        if (!best || cost + goal.homeCost < best.cost + best.goal.homeCost)
          best = { goal, cost };
        break;
      }
      at = next;
    }
  }
  return best;
}

function sightline(
  bot: Bot,
  close: TrunkGoal[],
  firstCut: (root: Point) => Point,
  moves: Bot["pathfinder"]["movements"],
) {
  const planner = bot.pathfinder;
  const goals: {
    goal: InstanceType<typeof pathfinder.goals.GoalBlock>;
    target: Point;
    via: Point;
  }[] = [];
  for (const { trunk } of close.slice(0, 4)) {
    const cut = firstCut(trunk);
    const center = new Vec3(cut.x + 0.5, cut.y + 0.5, cut.z + 0.5);
    for (const dy of [0, -1, 1])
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
        const foot = new Vec3(trunk.x + x, trunk.y + dy, trunk.z + z);
        if (
          foot.equals(bot.entity.position.floored()) ||
          !/^(grass_block|dirt|stone|podzol|rooted_dirt|coarse_dirt|andesite|granite|diorite|moss_block|snow_block)$/u.test(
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
      moves,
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
