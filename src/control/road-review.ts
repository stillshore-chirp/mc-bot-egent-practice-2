import { key, isAir, type Point } from "../minecraft/survey.js";
import { offset } from "./homestead.js";
import type { Crossing } from "./traffic.js";

export interface RoadMap {
  block: (p: Point) => string | null;
  forbidden: (p: Point) => boolean;
  reserved: (p: Point) => boolean;
}
export type Work =
  | { kind: "stairs" | "crest"; at: Point; up: Point }
  | { kind: "fill"; at: Point }
  | { kind: "cut"; at: Point };

interface Route {
  path: Point[];
  blocks: number;
  rises: number;
  drops: number;
}
const floor =
  /^(?:grass_block|stone|dirt|podzol|cobblestone|andesite|granite|diorite|deepslate|smooth_stone|bricks|stone_bricks|iron_block|[a-z_]+_planks)$/u;
const natural =
  /^(?:grass_block|dirt|stone|andesite|granite|diorite|deepslate)$/u;
const clear = (s: string) =>
  isAir(s) || /^(?:torch|wall_torch|fern|short_grass)$/u.test(s);
const horizontal = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);
const sides = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;
const around = [...sides, [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
const below = (p: Point) => offset(p, 0, -1);
const interrupted = new Error("Road search budget");

// A* on supported two-block passages. A diagonal may not cross the
// corner of a wall. The octile distance is a lower bound even on slopes.
function search(
  start: Point,
  end: Point,
  read: (p: Point) => string,
  budget: number,
): Route | null {
  const open = (p: Point) => clear(read(p));
  const stand = (p: Point) =>
    floor.test(read(below(p))) && open(p) && open(offset(p));
  if (!stand(start) || !stand(end)) return null;
  const target = key(end);
  const estimate = (p: Point) => {
    const x = Math.abs(p.x - end.x),
      z = Math.abs(p.z - end.z);
    return Math.max(x, z) + (Math.SQRT2 - 1) * Math.min(x, z);
  };
  interface Node {
    p: Point;
    cost: number;
    priority: number;
    hops: number;
    parent?: Node;
  }
  const root: Node = { p: start, cost: 0, priority: estimate(start), hops: 0 };
  const queue = [root];
  const best = new Map<string, Node>([[key(start), root]]);
  while (queue.length) {
    if (budget-- <= 0) throw interrupted;
    const node = queue.reduce((a, b) =>
      a.priority < b.priority || (a.priority === b.priority && a.hops < b.hops)
        ? a
        : b,
    );
    queue.splice(queue.indexOf(node), 1);
    const p = node.p;
    if (best.get(key(p)) !== node) continue;
    if (key(p) === target) {
      const path: Point[] = [];
      for (let n: Node | undefined = node; n; n = n.parent) path.push(n.p);
      const rises = (node.hops + end.y - start.y) / 2;
      return {
        path: path.reverse(),
        blocks: node.cost,
        rises,
        drops: node.hops - rises,
      };
    }
    for (const [x, z] of around) {
      const diagonal = x !== 0 && z !== 0;
      if (
        diagonal &&
        (!stand(offset(p, x, 0, 0)) || !stand(offset(p, 0, 0, z)))
      )
        continue;
      for (const y of diagonal ? [0] : [0, 1, -1]) {
        const q = offset(p, x, y, z),
          k = key(q);
        const cost = node.cost + (diagonal ? Math.SQRT2 : 1),
          hops = node.hops + Math.abs(y);
        const prev = best.get(k);
        if (
          prev &&
          (prev.cost < cost - 1e-8 ||
            (Math.abs(prev.cost - cost) < 1e-8 && prev.hops <= hops))
        )
          continue;
        if (!stand(q) || (y !== 0 && !open(offset(y > 0 ? p : q, 0, 2))))
          continue;
        const next = {
          p: q,
          cost,
          hops,
          parent: node,
          priority: cost + estimate(q),
        };
        queue.push(next);
        best.set(k, next);
        break;
      }
    }
  }
  return null;
}

// Only evaluate reversible, one-cell changes. No edit is sent to the
// survey. Recheck the entire site and the live player before construction.
export function feasible(work: Work, map: RoadMap) {
  const p = work.at;
  const read = (q: Point) =>
    map.forbidden(q) || map.reserved(q) ? "" : (map.block(q) ?? "");
  for (const [x, z] of [[0, 0], ...around] as const) {
    for (let y = -1; y <= 2; y++) {
      const name = read(offset(p, x, y, z));
      if (!name || (!natural.test(name) && !clear(name))) return false;
    }
  }
  if (
    !natural.test(read(below(p))) ||
    !clear(read(offset(p))) ||
    !clear(read(offset(p, 0, 2)))
  )
    return false;
  if (work.kind === "cut")
    return (
      /^(?:dirt|grass_block)$/u.test(read(p)) &&
      isAir(read(offset(p))) &&
      sides.every(([x, z]) => !read(offset(p, x, 0, z)).endsWith("torch"))
    );
  if (work.kind === "crest") {
    // Recess a stair into the very last turf block. If work stops
    // after the cut, the new landing still has a full supporting block
    // and the last jump just moves one cell forward.
    const h = work.up,
      front = offset(p, p.x - h.x, 0, p.z - h.z);
    return (
      horizontal(p, h) === 1 &&
      p.y === h.y &&
      /^(?:grass_block|dirt)$/u.test(read(p)) &&
      natural.test(read(below(front))) &&
      clear(read(front)) &&
      clear(read(offset(front))) &&
      clear(read(offset(front, 0, 2))) &&
      isAir(read(offset(p))) &&
      natural.test(read(h)) &&
      clear(read(offset(h))) &&
      clear(read(offset(h, 0, 2))) &&
      sides.every(([x, z]) => !read(offset(p, x, 0, z)).endsWith("torch"))
    );
  }
  if (!isAir(read(p))) return false;
  if (work.kind === "fill") return true;
  const h = work.up;
  const back = offset(p, p.x - h.x, 0, p.z - h.z);
  return (
    h.y === p.y + 1 &&
    horizontal(p, h) === 1 &&
    natural.test(read(below(h))) &&
    clear(read(h)) &&
    clear(read(offset(h))) &&
    natural.test(read(below(back))) &&
    clear(read(back)) &&
    clear(read(offset(back))) &&
    clear(read(offset(back, 0, 2)))
  );
}

function alternatives(a: Point, b: Point, read: (p: Point) => string): Work[] {
  if (horizontal(a, b) === 1 && Math.abs(a.y - b.y) === 1) {
    const low = a.y < b.y ? a : b,
      high = a.y < b.y ? b : a;
    const at = below(high);
    return [
      { kind: "stairs", at: low, up: high },
      { kind: "crest", at, up: offset(at, at.x - low.x, 0, at.z - low.z) },
    ];
  }
  if (a.y !== b.y) return [];
  // Test a single notch or a single dip along the chord. The actual route
  // must still exist after the edit, including its approaches.
  const n = Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));
  const works: Work[] = [];
  for (let i = 1; i < n && works.length < 3; i++) {
    const p = {
      x: Math.round(a.x + ((b.x - a.x) * i) / n),
      z: Math.round(a.z + ((b.z - a.z) * i) / n),
      y: a.y,
    };
    if (/^(?:dirt|grass_block)$/u.test(read(p)))
      works.push({ kind: "cut", at: p });
    else if (isAir(read(below(p)))) works.push({ kind: "fill", at: below(p) });
  }
  return works;
}

// All estimates use the same observed mix of travel directions. We charge
// only the extra jump/landing effort on top of level walking (4.3 m/s).
function effort(r: Route, c: Crossing, stairs = false) {
  const count = c.forward + c.reverse;
  return Math.round(
    (1000 * r.blocks * count) / 4.3 +
      (stairs
        ? 0
        : (r.rises * c.forward + r.drops * c.reverse) * 230 +
          (r.drops * c.forward + r.rises * c.reverse) * 80),
  );
}
interface Proposal {
  work: Work;
  route: Route;
  travelMs: number;
  costMs: number;
  netMs: number;
}
export function compareRoad(c: Crossing, map: RoadMap, budget = 320) {
  const { from, to, forward, reverse, blocks, ms, climbs, last, kind } = c;
  const observed = {
    from,
    to,
    forward,
    reverse,
    blocks,
    ms,
    climbs,
    last,
    kind,
    direct: horizontal(from, to),
  };
  const unknown = new Set<string>();
  const cache = new Map<string, string>();
  const read = (p: Point) => {
    const id = key(p),
      prior = cache.get(id);
    if (prior !== undefined) return prior;
    const v = map.forbidden(p) ? "" : map.block(p);
    if (v === null) unknown.add(id);
    cache.set(id, v ?? "");
    return v ?? "";
  };
  let present: Route | null = null;
  let proposal: Proposal | null = null;
  let currentMs: number | null = null;
  function result(
    decision:
      | "unknown"
      | "limit"
      | "blocked"
      | "keep"
      | "existing"
      | "cost"
      | "improve",
  ) {
    return {
      ...observed,
      present,
      currentMs,
      proposal,
      decision,
      partial: unknown.size > 0 || decision === "limit",
    };
  }
  try {
    present = search(from, to, read, budget);
    if (!present) return result(unknown.size > 0 ? "unknown" : "blocked");
    currentMs = effort(present, c);
    const current = present;
    for (const work of alternatives(from, to, read)) {
      if (!feasible(work, { ...map, block: read })) continue;
      const stairs = work.kind === "stairs" || work.kind === "crest";
      // A stair replaces one jump with two half-steps, not a change
      // to the elevation of either end.
      const route = stairs
        ? current
        : search(
            from,
            to,
            (q) =>
              key(q) === key(work.at)
                ? work.kind === "cut"
                  ? "air"
                  : "dirt"
                : read(q),
            budget,
          );
      if (
        !route?.path.some(
          (p) =>
            key(
              work.kind === "fill" || work.kind === "crest" ? below(p) : p,
            ) === key(work.at),
        )
      )
        continue;
      const travelMs = effort(route, c, stairs);
      // Local action and material time allowance, not an observed duration.
      const costMs =
        work.kind === "crest"
          ? 1450
          : stairs
            ? 850
            : work.kind === "cut"
              ? 1100
              : 650;
      const netMs = Math.min(currentMs, ms) - travelMs - costMs;
      if (!proposal || netMs > proposal.netMs)
        proposal = { work, route, travelMs, costMs, netMs };
    }
    if (unknown.size) return result("unknown");
    if (proposal && proposal.netMs > 0) return result("improve");
    if (current.blocks * (forward + reverse) + 1 < blocks && currentMs < ms)
      return result("existing");
    return result(proposal ? "cost" : "keep");
  } catch (e) {
    if (e !== interrupted) throw e;
    return result("limit");
  }
}
export type Comparison = ReturnType<typeof compareRoad>;
