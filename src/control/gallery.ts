import type { Point } from "../minecraft/survey.js";
import { address, passageKey, type Experience } from "./outcomes.js";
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
// This is the size of a single checked leg, never the length of a trip.
// Older saves recorded only the entrance and could cover at most one leg.
export const passageLegLength = 9;

function confirmedLength(e: Experience, branch: Branch) {
  const active = e.passage;
  return active &&
    e.depart &&
    active.at >= e.depart &&
    active.at <= Date.now() &&
    passageKey(active) === passageKey(branch)
    ? (active.walkedTo ?? 0)
    : 0;
}

export function recordPassageCut(e: Experience, branch: Branch) {
  const walkedTo = confirmedLength(e, branch);
  e.passage = {
    ...branch,
    at: Date.now(),
    ...(walkedTo ? { walkedTo, walked: true as const } : {}),
  };
}

// A moving window can start just past a torch. Re-establish the light
// from actual blocks, never from inventory or the last observation.
function incomingLight(w: World, b: Branch, start: number) {
  for (let gap = 1; gap <= Math.min(11, start); gap++) {
    const p = shift(b.origin, (start - gap) * b.dx, 0, (start - gap) * b.dz);
    const name = w.block(p) ?? "";
    if (name === "torch") return 15 - gap;
    if (!air.test(name)) break;
  }
  return 0;
}

export function segment(
  w: World,
  c: Context,
  branch: Branch,
  reject: (p: Point) => boolean,
  exp: Experience,
  explain?: (reason: string) => void,
) {
  const stop = (reason: string) => {
    explain?.(reason);
    return undefined;
  };
  const q = cell(c.position),
    { origin, dx, dz } = branch;
  const n = (q.x - origin.x) * dx + (q.z - origin.z) * dz;
  if (
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    n < 0 ||
    origin.y !== q.y ||
    q.x !== origin.x + n * dx ||
    q.z !== origin.z + n * dz
  )
    return stop("現在地と坑道の軸が不一致");
  if (
    n > passageLegLength &&
    (exp.dimension !== c.dimension || n > confirmedLength(exp, branch))
  )
    return stop("現在の行程で歩いた通路を確認できない");
  const block = (p: Point) => w.block(p) ?? "";
  const open = (p: Point) => air.test(block(p)) || block(p) === "torch";
  // Light packets need not follow a local block update. Bound the light
  // along this one unobstructed line only. No inference from inventory,
  // an earlier placement, a hidden neighbour or an unobserved span.
  const start = Math.max(0, n - passageLegLength);
  let direct = incomingLight(w, branch, start);
  function lit(p: Point, minimum: number) {
    direct = block(p) === "torch" ? 14 : Math.max(0, direct - 1);
    const observed = w.blockLight?.(p);
    if (observed != null && observed >= minimum) return true;
    return direct >= minimum;
  }
  // Recheck the return leg at each advance. Distant legs are rechecked
  // again as they come into range on the return journey.
  for (let i = start; i <= n; i++) {
    const at = shift(origin, i * dx, 0, i * dz);
    if ([at, shift(at, 0, 1, 0), shift(at, 0, -1, 0)].some(reject))
      return stop("通路が保護範囲または危険箇所");
    if (!open(at) || !air.test(block(shift(at, 0, 1, 0))))
      return stop("通路の足元または頭上に障害物");
    if (!w.safeApproach?.(at, "supply"))
      return stop("通路への安全な接近を確認できない");
    if (!lit(at, 3)) return stop("通路の照度を確認できない");
    if (i > 0 && !sound.test(block(shift(at, 0, -1, 0))))
      return stop("通路の床の支持を確認できない");
  }
  const foot = shift(q, dx, 0, dz),
    head = shift(foot, 0, 1, 0);
  if ([foot, head, shift(foot, 0, -1, 0), shift(head, 0, 1, 0)].some(reject))
    return stop("次の掘進区間が保護範囲または危険箇所");
  if (!w.safeApproach?.(foot, "supply"))
    return stop("次の足場への安全な接近を確認できない");
  if (open(foot) && air.test(block(head))) {
    if (!sound.test(block(shift(foot, 0, -1, 0))))
      return stop("開口部の床の支持を確認できない");
    if (!w.visibleFloor?.(foot, true)) return stop("開口部の床を視認できない");
    if (!lit(foot, 5))
      return air.test(block(foot))
        ? { kind: "light" as const, p: foot, branch }
        : stop("次の足場の照度を確認できない");
    return {
      kind: "walk" as const,
      p: foot,
      branch,
      evidence:
        (w.blockLight?.(foot) ?? 0) >= 5
          ? "配信照度"
          : "実在する松明から直線の通路で照度を推定",
    };
  }
  const p = air.test(block(head)) ? foot : head;
  // Select by visible rock alone. Hidden neighbours supply a binary safety veto.
  if (!w.visibleFloor?.(shift(p, 0, 1, 0)))
    return stop("次の岩面を視認できない");
  if (!natural.test(block(p))) return stop("試掘対象の岩面なし");
  if (
    (exp.sites.find((s) => s.key === address("probe", p))?.retry ?? 0) >
    Date.now()
  )
    return stop("同じ岩面の再調査待ち");
  if (
    !sound.test(block(shift(foot, 0, -1, 0))) ||
    !sound.test(block(shift(head, 0, 1, 0)))
  )
    return stop("床または天井の支持なし");
  for (const v of [head, foot]) {
    if (v === head && air.test(block(v))) continue;
    if (
      !sound.test(block(v)) ||
      [shift(v, dx, 0, dz), shift(v, dz, 0, -dx), shift(v, -dz, 0, dx)].some(
        (t) => !sound.test(block(t)),
      )
    )
      return stop("側面または奥の安全を確認できない");
  }
  return { kind: "dig" as const, p, rock: block(p), branch };
}

// Re-entering a dug passage can involve no digging at all. Replace the
// old return anchor only on a confirmed one-cell advance on this axis.
export function recordPassageWalk(
  e: Experience,
  branch: Branch,
  before: Context,
  after: Context,
  target: Point,
) {
  const { origin, dx, dz } = branch;
  const from = cell(before.position);
  const to = cell(after.position);
  const n = (to.x - origin.x) * dx + (to.z - origin.z) * dz;
  if (
    !e.depart ||
    e.dimension !== before.dimension ||
    e.dimension !== after.dimension ||
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    n < 1 ||
    (n > passageLegLength && confirmedLength(e, branch) < n - 1) ||
    to.y !== origin.y ||
    from.y !== origin.y ||
    to.x !== origin.x + n * dx ||
    to.z !== origin.z + n * dz ||
    to.x !== from.x + dx ||
    to.z !== from.z + dz ||
    address("walk", to) !== address("walk", target)
  )
    return false;
  e.passage = { ...branch, at: Date.now(), walked: true, walkedTo: n };
  return true;
}

// Walking directly to exposed ore bypasses recordPassageWalk. Recover only
// the most recent arrival of this trip, never an old or unvisited staircase.
// This is a candidate for the same live checks below, not a new dig target.
function minedApproach(
  e: Experience,
  q: Point,
  now: number,
): Branch | undefined {
  const landing = e.sites.find((s) => /^(stairs|gallery)\//u.test(s.key));
  if (
    !landing ||
    !e.depart ||
    landing.at < e.depart ||
    landing.at > now ||
    !["初回到達", "再訪・目標差分なし"].includes(landing.result) ||
    !e.sites.some(
      (s) => s.key.startsWith("dig/") && s.at >= landing.at && s.at <= now,
    )
  )
    return;
  const [, x = NaN, y = NaN, z = NaN] = landing.key.split("/").map(Number);
  if (![x, y, z].every(Number.isSafeInteger)) return;
  return {
    origin: { x, y, z },
    dx: Math.sign(q.x - x),
    dz: Math.sign(q.z - z),
  };
}

// Ascending is a second leg. A horizontal tunnel may use up the entire
// stair search budget even if the same stairs are reachable from its mouth.
export function retrace(
  w: World,
  c: Context,
  e: Experience | undefined,
  reject: (p: Point) => boolean,
) {
  if (!e?.depart || e.dimension !== c.dimension) return;
  const q = cell(c.position);
  const now = Date.now();
  const branch =
    e.passage && e.passage.at >= e.depart && e.passage.at <= now
      ? e.passage
      : minedApproach(e, q, now);
  if (!branch) return;
  const { origin, dx, dz } = branch;
  const n = (q.x - origin.x) * dx + (q.z - origin.z) * dz;
  if (
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    n < 1 ||
    origin.y !== q.y ||
    origin.x + n * dx !== q.x ||
    origin.z + n * dz !== q.z
  )
    return;
  const departed = e.depart;
  const walked = branch === e.passage ? e.passage.walkedTo : undefined;
  if (n > (walked ?? passageLegLength)) {
    // A pickup can finish just before momentum carries us into the
    // cell we opened. This proves only the present cell for retracing.
    if (
      walked === undefined ||
      n !== walked + 1 ||
      !e.sites.some(
        (site) =>
          site.key === address("probe", q) &&
          site.result === "新しい岩面" &&
          site.at >= departed &&
          site.at <= now,
      )
    )
      return;
  }
  const block = (p: Point) => w.block(p) ?? "";
  const floor = (p: Point) => shift(p, 0, -1, 0);
  const start = Math.max(0, n - passageLegLength);
  let direct = incomingLight(w, branch, start);
  for (let i = start; i <= n; i++) {
    const p = shift(origin, i * dx, 0, i * dz),
      head = shift(p, 0, 1, 0);
    direct = block(p) === "torch" ? 14 : Math.max(0, direct - 1);
    if (
      [p, head, floor(p)].some(reject) ||
      !w.safeApproach?.(p, "supply") ||
      (!air.test(block(p)) && block(p) !== "torch") ||
      !air.test(block(head)) ||
      (!sound.test(block(floor(p))) &&
        !(i === 0 && block(floor(p)).endsWith("_stairs"))) ||
      Math.max(w.blockLight?.(p) ?? 0, direct) < 3
    )
      return;
  }
  return shift(origin, start * dx, 0, start * dz);
}
