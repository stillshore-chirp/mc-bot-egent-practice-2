import type { Point } from "../minecraft/survey.js";
import { move, type World } from "./planning.js";
import { surfaceRoutes } from "./prospect.js";

// Emergency return from an isolated shore. Never used to choose a tree.
// A short connected detour is preferable to entering the water.
export interface Passage {
  exit?: boolean;
  start: Point;
  land: Point;
}
type CoastWorld = Pick<World, "block" | "safeApproach">;
type Blocked = (p: Point) => boolean;
const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const above = (q: Point, n: number) => ({ ...q, y: q.y + n });
const shore = (w: CoastWorld, p: Point) =>
  /^(grass_block|dirt|sand|gravel|stone|clay|sandstone)$/.test(
    w.block(above(p, -1)) ?? "",
  ) &&
  w.block(p) === "air" &&
  w.block(above(p, 1)) === "air";
function course({ start, land }: Passage) {
  const dx = Math.sign(land.x - start.x),
    dz = Math.sign(land.z - start.z);
  const n = Math.max(Math.abs(land.x - start.x), Math.abs(land.z - start.z));
  return {
    n,
    at: (i: number) => ({
      x: start.x + dx * i,
      y: start.y,
      z: start.z + dz * i,
    }),
  };
}
function clear(w: CoastWorld, blocked: Blocked, p: Point) {
  return (
    w.block(p) === "air" &&
    w.block(above(p, 1)) === "air" &&
    !blocked(p) &&
    !blocked(above(p, -1)) &&
    !blocked(above(p, 1))
  );
}
function open(w: CoastWorld, blocked: Blocked, p: Point) {
  return clear(w, blocked, p) && w.block(above(p, -1)) === "water";
}
export function coastLeg(
  w: CoastWorld,
  from: Point,
  home: Point,
  blocked: Blocked,
) {
  const d = distance(from, home);
  if (d < 35 || Math.abs(from.y - home.y) > 8 || !w.safeApproach) return;
  const ground: Point[] = [
    { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) },
  ];
  surfaceRoutes(
    w,
    from,
    blocked,
    28,
    (p) => ground.push(p),
    (n) => n === "sand" || n === "sandstone",
  )();
  const options = ground.map((p) => ({
    p,
    left: distance(p, home),
    walk: distance(p, from),
  }));
  const dry = options
    .filter((g) => g.left <= d - 10)
    .sort((a, b) => a.left - b.left)
    .slice(0, 8)
    .find((g) => w.safeApproach?.(g.p, "supply"));
  if (dry)
    return { ...move(dry.p, "陸路を迂回して拠点に戻る", 1), timberWater: [] };
  const dirs = [-1, 0, 1]
    .flatMap((x) => [-1, 0, 1].map((z) => ({ x, z })))
    .filter((v) => v.x || v.z);
  const crossings: { line: Passage; cost: number }[] = [];
  const starts = options
    .filter((o) => o.walk <= 10 && shore(w, o.p))
    .sort((a, b) => a.walk - b.walk);
  for (const { p, walk } of starts) {
    if (!clear(w, blocked, p)) continue;
    for (const { x, z } of dirs) {
      if (x * (home.x - p.x) + z * (home.z - p.z) <= 0) continue;
      const max = Math.floor(48 / Math.hypot(x, z));
      for (let i = 1; i <= max; i++) {
        const q = { x: p.x + i * x, y: p.y, z: p.z + i * z };
        if (!clear(w, blocked, q)) break;
        if (
          x &&
          z &&
          (!clear(w, blocked, { ...q, x: q.x - x }) ||
            !clear(w, blocked, { ...q, z: q.z - z }))
        )
          break;
        if (w.block(above(q, -1)) === "water") continue;
        const left = distance(q, home);
        if (i >= 2 && left < d - 12 && shore(w, q))
          crossings.push({
            line: { start: p, land: q },
            cost: walk + left + 2.5 * distance(p, q),
          });
        break;
      }
    }
  }
  for (const { line } of crossings
    .sort((a, b) => a.cost - b.cost)
    .slice(0, 12)) {
    if (
      !w.safeApproach(line.land, "supply") ||
      !w.safeApproach(line.start, "supply")
    )
      continue;
    if (
      ground[0]?.x !== line.start.x ||
      ground[0].z !== line.start.z ||
      ground[0].y !== line.start.y
    )
      return {
        ...move(line.start, "拠点側の岸を確認して水際へ移動", 0.65),
        timberWater: [],
        passage: line,
      };
    return passageLeg(w, from, line, blocked);
  }
}
export function passageLeg(
  w: CoastWorld,
  from: Point,
  line: Passage,
  blocked: Blocked,
) {
  const { at, n } = course(line);
  const i = Math.max(
    Math.abs(Math.floor(from.x) - line.start.x),
    Math.abs(Math.floor(from.z) - line.start.z),
  );
  const point = at(i);
  if (
    i >= n ||
    point.x !== Math.floor(from.x) ||
    point.z !== Math.floor(from.z) ||
    Math.abs(from.y - line.start.y) > 1.05
  )
    return;
  const next = Math.min(i + 4, n);
  const swim = above(at(next), next === n ? 0 : -1);
  const guardSwim = () => {
    if (
      !w.safeApproach?.(line.land, "supply") ||
      !w.safeApproach(swim, "supply") ||
      !shore(w, line.land) ||
      !clear(w, blocked, line.land)
    )
      return false;
    for (let j = i + 1; j <= n; j++) {
      const q = at(j),
        prev = at(j - 1);
      if (j < n && !open(w, blocked, q)) return false;
      if (
        q.x !== prev.x &&
        q.z !== prev.z &&
        (!clear(w, blocked, { ...q, x: prev.x }) ||
          !clear(w, blocked, { ...q, z: prev.z }))
      )
        return false;
    }
    return true;
  };
  if (!guardSwim()) return;
  return {
    ...move(
      swim,
      line.exit ? "水面から斜めの岸へ上がる" : "水面を渡り拠点側の岸に戻る",
      0.65,
    ),
    swim,
    guardSwim,
    passage: line,
  };
}

// A swimmer can be close to a corner while all four axis scans miss
// the landing. Only try this after the existing straight exits fail.
export function diagonalExit(w: CoastWorld, from: Point, blocked: Blocked) {
  const start = {
    x: Math.floor(from.x),
    y: Math.floor(from.y) + 1,
    z: Math.floor(from.z),
  };
  if (!open(w, blocked, start)) return;
  const signs = [-1, 1];
  for (let d = 1; d <= 33; d++) {
    for (const x of signs)
      for (const z of signs) {
        const land = { ...start, x: start.x + x * d, z: start.z + z * d };
        if (!shore(w, land)) continue;
        const action = passageLeg(
          w,
          from,
          { start, land, exit: true },
          blocked,
        );
        if (action) return action;
      }
  }
}
