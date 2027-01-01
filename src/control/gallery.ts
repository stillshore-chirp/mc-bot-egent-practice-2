import { oreTier } from "../minecraft/ore.js";
import { footingMaterials, walkingHeight } from "../minecraft/footing.js";
import type { Point } from "../minecraft/survey.js";
import { address, passageKey, type Experience } from "./outcomes.js";
import type { World, Context } from "./planning.js";

// A staircase aims for an absolute elevation. The original 54-block
// range still admits existing lower routes from low-lying workshops.
export const ironLevel = 16;
const workshopDepth = 54;
export const lowestIronLanding = (home: Point) =>
  Math.min(ironLevel, home.y - workshopDepth);

// Retain working staging areas on the way down from a high base, including
// their previous six-block tolerance, all the way to the target seam.
export const onIronLevel = (home: Point, y: number) =>
  y >= ironLevel - 6 && y <= Math.max(ironLevel, home.y - workshopDepth) + 6;

const natural =
  /^(stone|granite|diorite|andesite|tuff|deepslate|(?:deepslate_)?(?:coal|copper)_ore)$/u;
const sound = /^(stone|granite|diorite|andesite|tuff|deepslate|[a-z_]+_ore)$/u;
export const galleryFloor = (name: string) =>
  sound.test(name) || footingMaterials.includes(name);
const air = /^(air|cave_air)$/u;
export const cell = (p: Point) => ({
  x: Math.floor(p.x),
  y: Math.floor(p.y),
  z: Math.floor(p.z),
});
// The player stands 1/16 below an adjacent full block on tilled soil
// and paths. Keep voxel coordinates exact for blocks, drops and falls.
export function standingCell(w: World, position: Point) {
  const feet = cell(position);
  feet.y = walkingHeight(position.y, () => w.block(feet));
  return feet;
}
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

function same(a: Point, b: Point) {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

// Connect a turn only to the actual last step of this trip. Merely
// previewing another direction must never change the way home.
function atTip(e: Experience, branch: Branch, here: Point) {
  const n = confirmedLength(e, branch);
  if (n > 0)
    return same(shift(branch.origin, n * branch.dx, 0, n * branch.dz), here);
  // A descent records the landing as a new origin, not a horizontal step.
  const active = e.passage,
    top = active?.turns?.at(-1);
  return !!(
    active?.walked &&
    !active.walkedTo &&
    top &&
    e.depart &&
    active.at >= e.depart &&
    active.at <= Date.now() &&
    passageKey(active) === passageKey(branch) &&
    same(here, branch.origin) &&
    top.y === here.y + 1 &&
    Math.abs(top.x - here.x) + Math.abs(top.z - here.z) === 1
  );
}

function trail(e: Experience, branch: Branch) {
  const old = e.passage;
  if (!old || !e.depart || old.at < e.depart || old.at > Date.now()) return {};
  if (passageKey(old) === passageKey(branch))
    return old.turns ? { turns: old.turns } : {};
  if (
    !atTip(e, old, branch.origin) ||
    old.dx * branch.dx + old.dz * branch.dz !== 0
  )
    return {};
  // Turning on the landing itself adds no horizontal leg to retrace.
  if (same(old.origin, branch.origin)) return { turns: old.turns };
  return { turns: [...(old.turns ?? []), old.origin] };
}

export function recordPassageCut(e: Experience, branch: Branch) {
  const walkedTo = confirmedLength(e, branch);
  e.passage = {
    ...branch,
    ...trail(e, branch),
    at: Date.now(),
    ...(walkedTo ? { walkedTo, walked: true as const } : {}),
  };
}

// Two intact columns between parallel tunnels let each wall reveal
// a distinct column. Compare confirmed walks, never buried blocks.
export function overlap(e: Experience, here: Point, branch: Branch) {
  const alongX = branch.dx !== 0;
  const line = alongX ? here.z : here.x;
  const start = alongX ? here.x : here.z;
  const end = start + 2 * (branch.dx || branch.dz);
  let cost = 0;
  for (const run of e.galleries ?? []) {
    if (run.alongX !== alongX) continue;
    // A three-high heading shares two wall rows across a one-block rise,
    // one across a two-block rise. Keep the level score on its old scale.
    const rows = 3 - Math.abs(run.y - here.y);
    if (rows <= 0) continue;
    const gap = Math.abs(run.line - line);
    if (gap >= 3 || (gap === 0 && rows === 3)) continue;
    const shared =
      Math.min(run.high, Math.max(start, end)) -
      Math.max(run.low, Math.min(start, end));
    if (shared > 0) cost += ((3 - gap) * shared * rows) / 3;
  }
  return cost;
}

function rememberRun(e: Experience, from: Point, to: Point) {
  const alongX = from.x !== to.x;
  const line = alongX ? from.z : from.x;
  const a = alongX ? from.x : from.z,
    b = alongX ? to.x : to.z;
  const run = {
    y: from.y,
    alongX,
    line,
    low: Math.min(a, b),
    high: Math.max(a, b),
  };
  const others = (e.galleries ?? []).filter((old) => {
    if (
      old.y !== run.y ||
      old.alongX !== alongX ||
      old.line !== line ||
      old.low > run.high ||
      old.high < run.low
    )
      return true;
    run.low = Math.min(run.low, old.low);
    run.high = Math.max(run.high, old.high);
    return false;
  });
  e.galleries = [run, ...others.slice(0, 127)];
}

// When the straight face ends, try a visible crosscut. Stay away from
// the previous run instead of repeatedly folding back over the same rock.
export function crosscut(
  w: World,
  c: Context,
  branch: Branch,
  reject: (p: Point) => boolean,
  e: Experience,
  followOpenSide: boolean | "visibleFace" = false,
  canIlluminate = true,
) {
  const origin = cell(c.position);
  if (e.dimension !== c.dimension || !atTip(e, branch, origin)) return;
  const front = shift(origin, branch.dx, 0, branch.dz);
  if ([-1, 0, 1, 2].some((y) => reject(shift(front, 0, y, 0)))) return;
  const previous = e.passage?.turns?.at(-1);
  let open: ReturnType<typeof segment>;
  let best: ReturnType<typeof segment>;
  let score = Infinity;
  for (const sign of [1, -1]) {
    const dx = -branch.dz * sign,
      dz = branch.dx * sign;
    if (
      previous &&
      (origin.x - previous.x) * dx + (origin.z - previous.z) * dz < 0
    )
      continue;
    const next = { origin, dx, dz };
    if (
      e.dryPassages?.some(
        (d) => d.retry > Date.now() && d.key === passageKey(next),
      )
    )
      continue;
    const step = segment(w, c, next, reject, e, undefined, canIlluminate);
    // An already open side tunnel can lead past a blocked workshop exit.
    // Never divert from a usable straight cut just to follow empty space.
    if (
      followOpenSide &&
      (step?.kind === "walk" || step?.kind === "light") &&
      !e.passage?.turns?.some((p) => same(p, step.p))
    ) {
      // A single sidestep may expose the end of a short alcove. Preview
      // from the new footing but keep the current line-of-sight check.
      if (
        followOpenSide === true ||
        // Leave two columns between the workshop and a side gallery.
        (step.kind === "walk" &&
          confirmedLength(e, branch) >= 3 &&
          step.p.y === origin.y &&
          !overlap(e, origin, next) &&
          segment(w, { ...c, position: step.p }, next, reject, e)?.kind ===
            "dig")
      )
        open ??= step;
    }
    if (step?.kind === "dig") {
      const value = step.rock.endsWith("_ore") ? 0 : overlap(e, origin, next);
      if (!value) return step;
      if (value < score) {
        score = value;
        best = step;
      }
    }
  }
  return followOpenSide === "visibleFace" ? (open ?? best) : (best ?? open);
}

// A just-placed torch may arrive before the light array. Trace the shortest
// open path back from the floor, including corners, side passages and steps.
// A torch emits 14 and each face crossed costs one level. Never cache the
// result across decisions: the source or the passage may have changed.
const faces = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, 1, 0],
  [0, -1, 0],
] as const;

export function torchLightsFloor(w: World, target: Point, minimum: 5 | 8) {
  const radius = 14 - minimum;
  const width = radius * 2 + 1;
  const seen = new Set<number>([0]);
  const queue = [target];
  let start = 0;
  for (
    let distance = 0;
    distance <= radius && start < queue.length;
    distance++
  ) {
    const end = queue.length;
    for (; start < end; start++) {
      const p = queue[start];
      if (!p) continue;
      const name = w.block(p);
      if (name === "torch" || name === "wall_torch") return true;
      if (distance === radius || !air.test(name ?? "")) continue;
      for (const [dx, dy, dz] of faces) {
        const q = shift(p, dx, dy, dz);
        const id =
          q.x - target.x + width * (q.y - target.y + width * (q.z - target.z));
        if (seen.has(id)) continue;
        seen.add(id);
        queue.push(q);
      }
    }
  }
  return false;
}

// A loaded run of rising treads is useful infrastructure, even if its
// destination is unknown. Do not require proof of a safe exit to dig.
export function startsStair(w: World, p: Point) {
  const open = (q: Point) =>
    /^(air|cave_air|torch|wall_torch)$/u.test(w.block(q) ?? "");
  if (
    !open(shift(p, 0, 1, 0)) ||
    !open(shift(p, 0, 2, 0)) ||
    !open(shift(p, 0, 3, 0))
  )
    return false;
  return (
    [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const
  ).some(([dx, dz]) =>
    [1, 2].every((i) => {
      const tread = shift(p, i * dx, i, i * dz);
      const n = w.block(tread) ?? "";
      return (
        (sound.test(n) || n === "cobblestone" || n.endsWith("_stairs")) &&
        open(shift(tread, 0, 1, 0)) &&
        open(shift(tread, 0, 2, 0))
      );
    }),
  );
}

// Only consider this after opening a new column, before lowering its tread.
export function tunnelCrown(
  w: World,
  foot: Point,
  reject: (p: Point) => boolean,
  tier = 1,
) {
  const p = shift(foot, 0, 2, 0);
  const rock = w.block(p) ?? "";
  const required = oreTier(rock);
  if (
    reject(p) ||
    required > tier ||
    !(natural.test(rock) || rock === "gravel" || required > 0) ||
    !w.visibleFloor?.(shift(p, 0, 1, 0)) ||
    startsStair(w, p) ||
    faces.some(
      ([x, y, z]) =>
        y >= 0 &&
        /^(water|lava|magma_block)$/u.test(w.block(shift(p, x, y, z)) ?? ""),
    )
  )
    return;
  return { p, rock };
}

export const preservedTread = "上り階段の踏み面を残す";

export function segment(
  w: World,
  c: Context,
  branch: Branch,
  reject: (p: Point) => boolean,
  exp: Experience,
  explain?: (reason: string) => void,
  canIlluminate = true,
  canBridge = false,
  workshop = false,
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
  // An uncertain return route is not an obstruction at the working face.
  if ([q, shift(q, 0, 1, 0), shift(q, 0, -1, 0)].some(reject))
    return stop("通路が保護範囲");
  if (!open(q) || !air.test(block(shift(q, 0, 1, 0))))
    return stop("通路の足元または頭上に障害物");
  const foot = shift(q, dx, 0, dz),
    head = shift(foot, 0, 1, 0);
  if ([foot, head, shift(foot, 0, -1, 0), shift(head, 0, 1, 0)].some(reject))
    return stop("次の掘進区間が保護範囲");
  if (open(foot) && air.test(block(head))) {
    const lower = shift(foot, 0, -1, 0);
    const floor = block(lower);
    // Clear only a torch occupying the missing tread of a confirmed route.
    if (
      workshop &&
      n > 0 &&
      canBridge &&
      floor === "torch" &&
      air.test(block(foot)) &&
      w.visibleFloor?.(lower, true)
    )
      return { kind: "dig" as const, p: lower, rock: floor, branch };
    // After a dry run, change elevation only inside a freshly cut column.
    // Never mine the floor of an existing corridor or the player's support.
    const freshCut = (p: Point) =>
      !!exp.depart &&
      exp.dimension === c.dimension &&
      exp.sites.some(
        (s) =>
          s.key === address("probe", p) &&
          s.at >= (exp.depart ?? Infinity) &&
          s.at <= Date.now() &&
          s.result === "新しい岩面",
      );
    // Cut the crown before the floor. Both sides of a new step need
    // three shared cells above the higher of the two treads.
    const crown =
      galleryFloor(floor) &&
      (freshCut(foot) || freshCut(head)) &&
      tunnelCrown(w, foot, reject);
    if (
      crown &&
      !exp.sites.some(
        (s) => s.key === address("probe", crown.p) && s.retry > Date.now(),
      )
    )
      return { kind: "dig" as const, ...crown, branch };
    if (
      (exp.alarm || exp.descended) &&
      exp.probes > 0 &&
      q.y > ironLevel &&
      air.test(block(foot))
    ) {
      if (
        natural.test(floor) &&
        air.test(block(shift(head, 0, 1, 0))) &&
        // A player on the edge may still be standing on the proposed tread.
        (Math.abs(c.position.x - lower.x - 0.5) >= 0.81 ||
          Math.abs(c.position.z - lower.z - 0.5) >= 0.81) &&
        // Unknown or unsupported ground can veto lowering this tread.
        // Never use the identity of buried ore to pick a direction.
        !reject(shift(lower, 0, -1, 0)) &&
        galleryFloor(block(shift(lower, 0, -1, 0))) &&
        freshCut(foot) &&
        w.visibleFloor?.(foot, true) &&
        !startsStair(w, lower) &&
        !exp.sites.some(
          (s) => s.key === address("probe", lower) && s.retry > Date.now(),
        )
      )
        return { kind: "dig" as const, p: lower, rock: floor, branch };
      if ((air.test(floor) || floor === "torch") && freshCut(lower)) {
        // Returning to the top of the last step is not a fresh cut.
        // A new cut, a horizontal advance or a confirmed vein cut releases the
        // heading. Never suppress the ascent or a different descent.
        const last = exp.passage;
        const top = last?.turns?.at(-1);
        if (
          last &&
          top &&
          same(top, q) &&
          same(last.origin, lower) &&
          atTip(exp, last, lower) &&
          (exp.oreCutAt ?? 0) <= last.at &&
          Date.now() - last.at < 900000
        )
          return stop("直前に引き返した下り段を避けて別の岩面を探す");
        const support = shift(lower, 0, -1, 0);
        if (
          reject(support) ||
          !galleryFloor(block(support)) ||
          !w.visibleFloor?.(lower, true)
        )
          return stop("下り段の支持を再確認");
        if (
          canIlluminate &&
          air.test(floor) &&
          (w.blockLight?.(lower) ?? 0) < 5 &&
          !torchLightsFloor(w, lower, 5)
        )
          return { kind: "light" as const, p: lower, branch };
        return {
          kind: "walk" as const,
          p: lower,
          branch,
          evidence: "新しい岩面から採鉄高度へ一段下る",
        };
      }
    }
    // Request the next cell, never credit a placement as a step. The
    // movement planner checks reachable faces and confirms the actual edit.
    if (air.test(floor) && air.test(block(foot)) && canBridge)
      return { kind: "bridge" as const, p: foot, branch };
    if (!galleryFloor(floor)) return stop("開口部の床の支持を確認できない");
    if (!w.visibleFloor?.(foot, true)) return stop("開口部の床を視認できない");
    const illuminated =
      block(foot) === "torch" ||
      (w.blockLight?.(foot) ?? 0) >= 5 ||
      (canIlluminate && torchLightsFloor(w, foot, 5));
    if (!illuminated && canIlluminate && air.test(block(foot)))
      return { kind: "light" as const, p: foot, branch };
    return {
      kind: "walk" as const,
      p: foot,
      branch,
      evidence: !illuminated
        ? "照度不足・次の足場を再観測"
        : (w.blockLight?.(foot) ?? 0) >= 5
          ? "配信照度"
          : "周囲の松明から光が届く経路を確認",
    };
  }
  const p = air.test(block(head)) ? foot : head;
  // The block must actually be reachable and visible.
  if (!w.visibleFloor?.(shift(p, 0, 1, 0)))
    return stop("次の岩面を視認できない");
  const blockedHead =
    workshop &&
    n > 0 &&
    p === head &&
    open(foot) &&
    block(head) === "cobblestone";
  if (!blockedHead && !natural.test(block(p)))
    return stop("試掘対象の岩面なし");
  if (startsStair(w, p)) return stop(preservedTread);
  if (
    (exp.sites.find((s) => s.key === address("probe", p))?.retry ?? 0) >
    Date.now()
  )
    return stop("同じ岩面の再調査待ち");
  // No proof of hidden terrain is needed to dig a visible face. The next
  // observation decides where to stand, including after a cave opens.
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
    (to.y !== origin.y && to.y !== origin.y - 1) ||
    from.y !== origin.y ||
    to.x !== origin.x + n * dx ||
    to.z !== origin.z + n * dz ||
    to.x !== from.x + dx ||
    to.z !== from.z + dz ||
    address("walk", to) !== address("walk", target)
  )
    return false;
  if (to.y < from.y) {
    if (
      !e.sites.some(
        (s) =>
          s.key === address("probe", to) &&
          s.at >= (e.depart ?? Infinity) &&
          s.at <= Date.now() &&
          s.result === "新しい岩面",
      )
    )
      return false;
    const turns = [...(trail(e, branch).turns ?? []), origin];
    if (!same(from, origin)) turns.push(from);
    e.passage = { origin: to, dx, dz, turns, at: Date.now(), walked: true };
    return true;
  }
  rememberRun(e, from, to);
  e.passage = {
    ...branch,
    ...trail(e, branch),
    at: Date.now(),
    walked: true,
    walkedTo: n,
  };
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

// A pickup can move the player after its result was recorded. Reconcile
// only the cell immediately beyond the confirmed end on this trip.
// retrace checks the matching cut, loaded floor, clearance and permissions.
export function reconcilePassageStep(
  w: World,
  c: Context,
  e: Experience | undefined,
  reject: (p: Point) => boolean,
) {
  const branch = e?.passage;
  if (!e || !branch?.walkedTo || !confirmedLength(e, branch)) return false;
  const n = branch.walkedTo + 1;
  const q = cell(c.position);
  if (
    q.x !== branch.origin.x + n * branch.dx ||
    q.z !== branch.origin.z + n * branch.dz ||
    !retrace(w, c, e, reject)
  )
    return false;
  e.passage = { ...branch, at: Date.now(), walked: true, walkedTo: n };
  return true;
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
  const active =
    e.passage && e.passage.at >= e.depart && e.passage.at <= now
      ? e.passage
      : undefined;
  let branch: Branch | undefined = active ?? minedApproach(e, q, now);
  let walked = active?.walkedTo;
  // On the way back select the leg containing the player. At a corner
  // use the preceding leg. Recheck each loaded return window below.
  if (active?.turns) {
    let end = active.origin;
    for (let i = active.turns.length - 1; i >= 0; --i) {
      const start = active.turns[i];
      if (!start) return;
      if (start.y !== end.y) {
        if (
          start.y !== end.y + 1 ||
          Math.abs(start.x - end.x) + Math.abs(start.z - end.z) !== 1
        )
          return;
        if (same(q, end)) {
          for (const p of [start, end]) {
            const base = shift(p, 0, -1, 0);
            if (reject(base) || !galleryFloor(w.block(base) ?? "")) return;
            for (let y = p.y; y <= start.y + 1; y++) {
              const a = { ...p, y };
              if (
                reject(a) ||
                !/^(air|cave_air|torch)$/u.test(w.block(a) ?? "")
              )
                return;
            }
          }
          return start;
        }
        end = start;
        continue;
      }
      const dx = Math.sign(end.x - start.x),
        dz = Math.sign(end.z - start.z);
      if (Math.abs(dx) + Math.abs(dz) !== 1) return;
      const length = Math.abs(end.x - start.x) + Math.abs(end.z - start.z);
      const step = (q.x - start.x) * dx + (q.z - start.z) * dz;
      if (
        step > 0 &&
        step <= length &&
        same(q, shift(start, step * dx, 0, step * dz))
      ) {
        branch = { origin: start, dx, dz };
        walked = length;
        break;
      }
      end = start;
    }
  }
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
  if (n > (walked ?? passageLegLength)) {
    // Either half can already be open. Require a cut in this column,
    // then verify both halves and the supporting floor below.
    const footCut = address("probe", q);
    const headCut = address("probe", shift(q, 0, 1, 0));
    if (
      walked === undefined ||
      n !== walked + 1 ||
      !e.sites.some(
        (site) =>
          (site.key === footCut || site.key === headCut) &&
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
  for (let i = start; i <= n; i++) {
    const p = shift(origin, i * dx, 0, i * dz),
      head = shift(p, 0, 1, 0);
    if (
      [p, head, floor(p)].some(reject) ||
      (!air.test(block(p)) && block(p) !== "torch") ||
      !air.test(block(head)) ||
      (!galleryFloor(block(floor(p))) &&
        !(i === 0 && block(floor(p)).endsWith("_stairs")))
    )
      return;
  }
  return shift(origin, start * dx, 0, start * dz);
}

// Replay only the leg that was actually climbed for tool replacement.
// A changed floor, blocked return or a new expedition invalidates it.
export function refillTarget(
  w: World,
  c: Context,
  e: Experience,
  reject: (p: Point) => boolean,
  work: Point,
) {
  const path = e.passage;
  const to = path?.refill?.at(-1);
  if (
    !path ||
    !to ||
    !e.depart ||
    path.at < e.depart ||
    path.at > Date.now() ||
    c.dimension !== e.dimension ||
    same(cell(c.position), to)
  )
    return;
  const back = retrace(w, { ...c, position: to }, e, reject);
  if (!back) return;
  if (same(back, cell(c.position))) return { to, step: "out" as const };
  // The workshop can be off the axis of the last verified stair.
  const here = cell(c.position);
  if (
    Math.hypot(here.x - work.x, here.y - work.y, here.z - work.z) <= 1 &&
    Math.hypot(here.x - back.x, here.y - back.y, here.z - back.z) <= 16
  )
    return { to: back, step: "join" as const };
}

export function localPassageEnd(c: Context, e: Experience) {
  const b = e.passage;
  if (!b || c.dimension !== e.dimension) return;
  const n = confirmedLength(e, b);
  if (!n) return;
  const p = shift(b.origin, b.dx * n, 0, b.dz * n),
    here = cell(c.position);
  if (
    same(p, here) ||
    Math.abs(here.y - p.y) > 1 ||
    Math.hypot(here.x - p.x, here.z - p.z) > 4
  )
    return;
  return p;
}

// A pickup can move us off the last confirmed step. Resume there even
// when that position would be too recent for a new exploration target.
export function nearbyTip(
  w: World,
  c: Context,
  e: Experience,
  reject: (p: Point) => boolean,
) {
  const p = localPassageEnd(c, e);
  if (!p) return;
  // A deliberate return to the mouth is not a detour to collect ore.
  const b = e.passage;
  if (
    b &&
    same(cell(c.position), b.origin) &&
    e.dryPassages?.some((d) => d.retry > Date.now() && d.key === passageKey(b))
  )
    return;
  const head = shift(p, 0, 1, 0),
    floor = shift(p, 0, -1, 0);
  if (
    [p, head, floor].some(reject) ||
    !galleryFloor(w.block(floor) ?? "") ||
    !air.test(w.block(head) ?? "") ||
    !/^(air|cave_air|torch)$/u.test(w.block(p) ?? "") ||
    !w.visibleFloor?.(p, true)
  )
    return;
  return p;
}

// Expose four sides per cut without walking into the sampling holes.
// Stop at the first solid cell and require a fresh ray on every cut.
export function lateralSample(
  w: World,
  c: Context,
  b: Branch,
  e: Experience,
  reject: (p: Point) => boolean,
) {
  const here = cell(c.position);
  if (
    c.dimension !== e.dimension ||
    Math.abs(here.y - ironLevel) > 4 ||
    !atTip(e, b, here) ||
    confirmedLength(e, b) < 3 ||
    (b.dx ? here.x : here.z) % 3 !== 0
  )
    return;
  for (const sign of [-1, 1]) {
    for (let i = 1; i <= 4; i++) {
      const p = shift(here, sign * i * b.dz, 1, sign * i * b.dx);
      if (reject(p)) break;
      const rock = w.block(p) ?? "";
      if (air.test(rock)) continue;
      if (
        natural.test(rock) &&
        !rock.endsWith("_ore") &&
        w.visibleFloor?.(shift(p, 0, 1, 0)) &&
        !startsStair(w, p) &&
        !e.sites.some(
          (s) => s.key === address("probe", p) && s.retry > Date.now(),
        )
      )
        return {
          kind: "dig" as const,
          p,
          rock,
          branch: b,
          lateral: true as const,
        };
      break;
    }
  }
}
