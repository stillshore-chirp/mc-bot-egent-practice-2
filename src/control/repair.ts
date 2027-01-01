import type { DecisionChecks } from "./decision.js";
import type { Blast, LostBlock } from "../minecraft/blast-observer.js";
import { key, type Point } from "../minecraft/survey.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import type { RoomState, Stock } from "./model.js";
import {
  move,
  version,
  type World,
  type Context,
  type Step,
} from "./planning.js";
import {
  distance,
  offset,
  overworld,
  reservedSite,
  withinYard,
} from "./homestead.js";
import { boundary, pavedGap, span, walkableGap, yardDamage } from "./yard.js";
import { shelterLeg, surfaceRoutes } from "./prospect.js";
import type { Stores, Trip } from "./storage.js";

type Repair = RoomState["repairs"][number];
export interface RepairWork extends Step {
  repair: Repair;
  stance?: Point;
}

// The centre used to plan an approach and the actual stopping point can
// expose different faces. A successful walk buys one fresh placement
// check, not another trip to the same cell for the same unfilled hole.
const visited = new WeakMap<Repair, Map<string, number>>();
export function noteRepairArrival(work: RepairWork) {
  if (!work.stance) return;
  const cells = visited.get(work.repair) ?? new Map<string, number>();
  cells.set(key(work.stance), Date.now() + 30000);
  visited.set(work.repair, cells);
}

const wall =
  /^(?:[a-z_]+_planks|cobblestone|mossy_cobblestone|bricks|stone_bricks|glass|[a-z_]+_stained_glass|[a-z_]+_concrete|[a-z_]+_terracotta|deepslate_bricks|smooth_stone|sandstone|polished_andesite)$/u;
const terrain =
  /^(?:dirt|grass_block|stone|andesite|diorite|granite|cobbled_deepslate)$/u;
const ordinary = (name: string) => wall.test(name) || terrain.test(name);
// Existing structural blocks can support a repair without becoming
// materials we would collect or replace after a blast.
const structuralSupport = (name: string) =>
  ordinary(name) || name === "iron_block";
const adjacent = (p: Point) => [
  offset(p, 0, -1),
  offset(p, -1, 0),
  offset(p, 1, 0),
  offset(p, 0, 0, 1),
  offset(p, 0, 0, -1),
  offset(p),
];
const inBase = (s: RoomState, p: Point) =>
  [s.landmarks?.home, s.landmarks?.bed].some(
    (anchor) => anchor && withinYard(anchor, p),
  );
const clear = (w: World, p: Point) => w.block(p) === "air";
// A blast confirms what was removed, not whether natural material was
// part of a building. Persist the match before completed jobs are pruned.
function repairEvidence(
  s: RoomState,
  r: Repair,
): Repair["evidence"] | undefined {
  if (
    boundary(r.item) ||
    (wall.test(r.item) && r.item !== "sandstone") ||
    r.item === "cobbled_deepslate"
  )
    return r.evidence;
  if (!ordinary(r.item)) return;
  if (r.evidence === "design") return "design";
  if (r.evidence === "breach" && wall.test(r.item)) return "breach";
  if (
    r.evidence === "blast" &&
    s.jobs.some(
      (j) =>
        j.status === "done" &&
        j.dimension === r.dimension &&
        version(s, j)?.cells.some(
          (cell) => cell.item === r.item && key(cell) === key(r.position),
        ),
    )
  )
    return "design";
}

export function reconcileRepairs(s: RoomState) {
  let changed = false;
  s.repairs = s.repairs.filter((r) => {
    const evidence = repairEvidence(s, r);
    if (evidence !== r.evidence) changed = true;
    if (!evidence) return false;
    r.evidence = evidence;
    return true;
  });
  return changed;
}

function remember(
  s: RoomState,
  w: World,
  dimension: string,
  at: number,
  blocks: LostBlock[],
  evidence: Repair["evidence"],
) {
  const start = s.repairs.length;
  if (!overworld(dimension)) return 0;
  const seen = new Set(
    s.repairs
      .filter((r) => r.dimension === dimension)
      .map((r) => key(r.position)),
  );
  for (const { position, item } of blocks) {
    if (s.repairs.length >= 128) break;
    if (
      (!ordinary(item) && !boundary(item)) ||
      !inBase(s, position) ||
      seen.has(key(position)) ||
      !clear(w, position) ||
      reservedSite(s, dimension, position)
    )
      continue;
    const r = {
      dimension,
      at,
      position,
      item: item === "grass_block" ? "dirt" : item,
      evidence,
    };
    const source = repairEvidence(s, r);
    if (!source) continue;
    seen.add(key(position));
    s.repairs.push({ ...r, evidence: source });
  }
  return s.repairs.length - start;
}
export function recordBlast(s: RoomState, w: World, event: Blast) {
  if (!inBase(s, event.center) || !overworld(event.dimension)) return 0;
  return remember(s, w, event.dimension, event.at, event.cells, "blast");
}

// A pre-existing pit alone is ambiguous. Require a broken wall with
// matching jambs, a lintel and a collapsed ground surface beside it.
export function findBreach(s: RoomState, w: World, c: Context, v: View) {
  if (!overworld(c.dimension) || !inBase(s, c.position)) return 0;
  for (const b of v.perception.blocks) {
    if (!wall.test(b.name) || b.distance > 7) continue;
    const top = b.position;
    for (const [dx, dz] of [
      [1, 0],
      [0, 1],
    ] as const) {
      const base = offset(top, 0, -3);
      const gap = [offset(base), offset(base, 0, 2)];
      if (
        !clear(w, base) ||
        !gap.every(
          (p) =>
            clear(w, p) &&
            w.block(offset(p, dx, 0, dz)) === b.name &&
            w.block(offset(p, -dx, 0, -dz)) === b.name,
        )
      )
        continue;
      const soil = (p: Point) =>
        ["grass_block", "dirt"].includes(w.block(p) ?? "");
      if (
        !soil(offset(base, 0, -1)) ||
        !soil(offset(base, dx, 0, dz)) ||
        !soil(offset(base, -dx, 0, -dz))
      )
        continue;
      for (const sign of [-1, 1]) {
        const pit = offset(base, dz * sign, 0, dx * sign);
        if (
          !clear(w, pit) ||
          !soil(offset(pit, 0, -1)) ||
          !soil(offset(pit, dx, 0, dz)) ||
          !soil(offset(pit, -dx, 0, -dz)) ||
          !soil(offset(pit, dz * sign, 0, dx * sign)) ||
          !clear(w, offset(pit))
        )
          continue;
        const cells = gap.map((position) => ({ position, item: b.name }));
        if (cells.some((cell) => reservedSite(s, c.dimension, cell.position)))
          continue;
        return remember(s, w, c.dimension, Date.now(), cells, "breach");
      }
    }
  }
  return 0;
}

export function surveyYard(s: RoomState, w: World, c: Context) {
  const home = s.landmarks?.home ?? s.landmarks?.bed;
  if (
    !home ||
    !overworld(c.dimension) ||
    distance(home, c.position) > 42 ||
    s.repairs.length >= 128
  )
    return 0;
  const cells = yardDamage(w, home, (p) => reservedSite(s, c.dimension, p));
  return remember(s, w, c.dimension, Date.now(), cells, "yard");
}

export function canPatch(s: RoomState, w: World, c: Context, r: Repair) {
  return patchBlocker(s, w, c, r) === null;
}

// Placement is restricted to the ends of an inferred road. For supply,
// count every confirmed gap reachable by extending either intact end.
// Stop at an unregistered, obstructed or protected cell in either direction.
export function pavingDemand(
  s: RoomState,
  w: World,
  c: Context,
  excluded: (p: Point) => boolean,
) {
  const gaps = new Set<string>();
  const yard = new Set<string>();
  const starts: Point[] = [];
  for (const r of s.repairs) {
    if (
      r.item !== "stone_bricks" ||
      r.dimension !== c.dimension ||
      excluded(r.position)
    )
      continue;
    if (r.evidence !== "yard") {
      if (canPatch(s, w, c, r)) gaps.add(key(r.position));
      continue;
    }
    if (walkableGap(w, r.position) && !patchBlocker(s, w, c, r, "estimate")) {
      yard.add(key(r.position));
      if (pavedGap(w, r.position, r.item)) starts.push(r.position);
    }
  }
  for (const p of starts) {
    const line = span(w, p, "stone_bricks");
    if (!line?.[0]) continue;
    if (key(line[0]) !== key(p)) line.reverse();
    for (const q of line) {
      if (!yard.has(key(q))) break;
      gaps.add(key(q));
    }
  }
  return gaps.size;
}

// Report only the first failed prerequisite, in the same order as placement.
// A second pass over the world could return a different observation.
function patchBlocker(
  s: RoomState,
  w: World,
  c: Context,
  r: Repair,
  mode: "place" | "estimate" = "place",
) {
  const p = r.position;
  if (!overworld(c.dimension) || r.dimension !== c.dimension)
    return "修繕対象の次元外";
  if (!repairEvidence(s, r)) return "対象外の建材";
  if (
    mode === "place" &&
    r.evidence === "yard" &&
    !boundary(r.item) &&
    !pavedGap(w, p, r.item)
  )
    return "舗装の連続性を確認できない";
  if (boundary(r.item)) {
    if (!structuralSupport(w.block(offset(p, 0, -1)) ?? ""))
      return "柵・壁の直下に支持ブロックなし";
    if (r.evidence === "yard" && !span(w, p, r.item))
      return "柵・壁のつながりを確認できない";
  }
  if (!inBase(s, p)) return "拠点から40ブロック・高低差10の範囲外";
  if (reservedSite(s, c.dimension, p)) return "指定区域または他の作業と重複";
  if (!clear(w, p)) return "空き区画を確認できない";
  const around = adjacent(p).map((q) => w.block(q));
  if (!around.some((n) => structuralSupport(n ?? "")))
    return "隣接する支持ブロックなし";
  if (
    s.repairs.some(
      (q) =>
        q.dimension === r.dimension &&
        q.position.x === p.x &&
        q.position.z === p.z &&
        q.position.y < p.y &&
        clear(w, q.position),
    )
  )
    return "同じ列の下段を先に修繕";
  return null;
}

const sides = (p: Point) => [
  offset(p, 1, 0),
  offset(p, -1, 0),
  offset(p, 0, 0, 1),
  offset(p, 0, 0, -1),
];
const cell = (p: Point) => ({
  x: Math.floor(p.x),
  y: Math.floor(p.y),
  z: Math.floor(p.z),
});

// Simulate the solid cell before placement. With only two blocks of
// headroom even a one-block jump out of a depression is impossible.
export function keepsExit(w: World, position: Point, fill: Point) {
  const here = cell(position);
  const dy = fill.y - here.y;
  const horizontal = Math.abs(fill.x - here.x) + Math.abs(fill.z - here.z);
  if (horizontal > 1 || dy < 0 || dy > 2) return true;
  if (horizontal === 0 && dy < 2) return false;
  const open = (p: Point) => key(p) !== key(fill) && clear(w, p);
  if (open(offset(here, 0, 2))) return true;
  return sides(here).some(
    (q) =>
      open(q) &&
      open(offset(q)) &&
      structuralSupport(w.block(offset(q, 0, -1)) ?? ""),
  );
}

export function rememberSoil(s: RoomState, c: Context, p: Point) {
  const from = cell(c.position);
  if (!sides(from).some((q) => key(q) === key(p))) return;
  s.lastSoilRepair = {
    from,
    position: p,
    dimension: c.dimension,
    at: Date.now(),
    opened: false,
  };
}

// Only undo the most recent confirmed dirt placement from this very cell.
// The repair is restored to the queue once the opening actually exists.
export function repairExit(s: RoomState, w: World, c: Context) {
  const last = s.lastSoilRepair;
  if (
    last?.dimension !== c.dimension ||
    !overworld(c.dimension) ||
    Date.now() < last.at ||
    Date.now() - last.at > 600000 ||
    key(cell(c.position)) !== key(last.from) ||
    s.locks.includes("move_to")
  )
    return;
  const p = last.position,
    here = last.from;
  const neighbors = sides(here);
  if (
    !neighbors.some((q) => key(q) === key(p)) ||
    !inBase(s, p) ||
    reservedSite(s, c.dimension, p) ||
    !ordinary(w.block(offset(p, 0, -1)) ?? "") ||
    !clear(w, offset(p)) ||
    !clear(w, offset(p, 0, 2)) ||
    sides(p).some((q) =>
      /^(?:water|lava|fire|powder_snow|cactus|unknown)$/u.test(
        w.block(q) ?? "unknown",
      ),
    )
  )
    return;
  if (last.opened)
    return clear(w, p) ? move(p, "修繕した段差から外へ移る", 0.65) : undefined;
  const roof = w.block(offset(here, 0, 2));
  const block = w.block(p);
  if (
    !roof ||
    !(ordinary(roof) || boundary(roof)) ||
    !neighbors.every((q) => ordinary(w.block(q) ?? "")) ||
    (block !== "dirt" && block !== "grass_block") ||
    s.repairs.length >= 128 ||
    s.locks.includes("place")
  )
    return;
  return {
    phase: "直前の補修を一か所戻して退路を開く",
    op: { kind: "dig", position: p } as const,
    expectedBlock: block,
  };
}

// At depth three the floor is beyond reach. Aim at the opposite wall,
// and check where the eye-to-face segment crosses the near edge.
function shaftFace(w: World, feet: Point, p: Point) {
  const depth = feet.y - p.y;
  const lip = cell(feet);
  const dx = lip.x - p.x,
    dz = lip.z - p.z;
  if (
    (depth !== 3 && depth !== 2) ||
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    !ordinary(w.block(offset(lip, 0, -1)) ?? "") ||
    !ordinary(w.block(offset(p, -dx, 0, -dz)) ?? "") ||
    ![1, 2, 3].every((y) => y > depth || clear(w, offset(p, 0, y)))
  )
    return;
  const eye = offset(feet, 0, 1.62);
  const face = offset(p, 0.5 - dx * 0.5, 0.5, 0.5 - dz * 0.5);
  const run = (eye.x - face.x) * dx + (eye.z - face.z) * dz;
  if (
    distance(eye, face) > 4.5 ||
    face.y + (eye.y - face.y) / run <= lip.y + 0.01
  )
    return;
  if (dx) return dx > 0 ? "east" : "west";
  return dz > 0 ? "south" : "north";
}

// Reach a void from solid ground beside it. A path to its centre can
// end inside the hole or under a wall and cannot establish placement.
function nearSite(w: World, feet: Point, p: Point) {
  if (Math.floor(feet.y) - p.y >= 3) return !!shaftFace(w, feet, p);
  // Reach alone is insufficient for the bottom of a narrow hole.
  // Stand on a cardinal lip so the opposite support face is exposed.
  if (
    Math.floor(feet.y) - p.y >= 2 &&
    sides(offset(p)).every((q) => ordinary(w.block(q) ?? ""))
  ) {
    const here = cell(feet);
    if (Math.abs(here.x - p.x) + Math.abs(here.z - p.z) !== 1) return false;
  }
  const center = offset(p, 0.5, 0.5, 0.5);
  return (
    distance(offset(feet, 0, 1.62), center) <= 4 &&
    (p.y >= Math.floor(feet.y) || distance(feet, center) <= 2.9) &&
    w.repairFace?.(feet, p) !== false
  );
}
// Construct exactly the same operation at planning and dispatch time.
// Retry suppression includes the face. A remote, faceless placement must
// never send us back to a lip where we already know we cannot work.
function placement(
  w: World,
  feet: Point,
  repair: Repair,
): Extract<Step["op"], { kind: "place" }> {
  const face = shaftFace(w, feet, repair.position);
  return {
    kind: "place" as const,
    item: repair.item,
    position: repair.position,
    ...(face ? { face } : {}),
  };
}

// A detour can change connectivity, but it cannot create a support face.
// Recheck the terrain on every decision, including ground three blocks
// below a high window whose side is reachable from the ground.
function* workSpots(s: RoomState, w: World, c: Context, p: Point) {
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) {
      if (!x && !z) continue;
      for (let y = -3; y <= 3; y++) {
        const feet = offset(p, x, y, z);
        const support = offset(feet, 0, -1);
        const floor = w.block(support);
        if (floor === null) {
          // An unloaded column can still reveal a usable stance on approach.
          yield null;
          continue;
        }
        if (
          !structuralSupport(floor) ||
          !clear(w, feet) ||
          !clear(w, offset(feet)) ||
          !clear(w, offset(feet, 0, 2)) ||
          !keepsExit(w, feet, p) ||
          [feet, support, offset(feet)].some((q) =>
            reservedSite(s, c.dimension, q),
          ) ||
          !nearSite(w, offset(feet, 0.5, 0, 0.5), p)
        )
          continue;
        yield feet;
      }
    }
}

function stance(
  s: RoomState,
  w: World,
  c: Context,
  repair: Repair,
  unsafe: (q: Point) => boolean,
  eligible: (a: Step) => boolean,
  connected: (q: Point) => boolean,
  lastMiss: (q: Point) => number,
) {
  const p = repair.position;
  const options: Point[] = [];
  const tried = visited.get(repair);
  const now = Date.now();
  let unloaded = false;
  for (const feet of workSpots(s, w, c, p)) {
    if (!feet) {
      unloaded = true;
      continue;
    }
    if ((tried?.get(key(feet)) ?? 0) > now) continue;
    if (distance(offset(feet, 0.5, 0, 0.5), c.position) > 0.9 && !unsafe(feet))
      options.push(feet);
  }
  let disconnected = false;
  const cost = (q: Point) => distance(q, c.position) + 1.5 * distance(q, p);
  for (const q of options.sort(
    (a, b) => lastMiss(a) - lastMiss(b) || cost(a) - cost(b),
  )) {
    const step = move(q, "修繕箇所の脇に足場を確保", 0.65);
    if (
      !eligible(step) ||
      !eligible({
        phase: step.phase,
        op: placement(w, offset(q, 0.5, 0, 0.5), repair),
      })
    )
      continue;
    // Equal endpoint heights do not rule out a sealed chamber under a hill.
    if (connected(q))
      return { step: { ...step, stance: q }, disconnected, unloaded };
    disconnected = true;
  }
  return { step: undefined, disconnected, unloaded };
}
export function repairStep(
  s: RoomState,
  w: World,
  c: Context,
  v: View,
  stores: Stores,
  free: Stock,
  unsafe: (p: Point) => boolean,
  eligible: (a: Step) => boolean,
  local: boolean,
  checks?: DecisionChecks,
  misses?: ReadonlyMap<string, ReadonlyMap<string, number>>,
  exit?: () => { outside: Point; step: Step } | undefined,
): RepairWork | Trip | Step | undefined {
  if (s.locks.includes("place")) {
    checks?.reject("修繕", "設置の禁止設定");
    return;
  }
  const now = Date.now();
  s.repairs = s.repairs.filter((r) => {
    if (now - r.at > 7 * 86400000) return false;
    if (r.dimension !== c.dimension) return true;
    const current = w.block(r.position);
    return current === null || current === "air";
  });
  const candidates = s.repairs
    .filter((r) => r.dimension === c.dimension)
    .sort(
      (a, b) =>
        // canPatch already enforces bottom-up support within a column.
        // Finish the nearby site before crossing the base for a deeper one.
        Math.floor(distance(a.position, c.position) / 5) -
          Math.floor(distance(b.position, c.position) / 5) ||
        a.position.y - b.position.y ||
        distance(a.position, c.position) - distance(b.position, c.position),
    );
  checks?.add("修繕", "照合対象 " + String(candidates.length) + " 地点");
  let material: Step | Trip | undefined;
  // A clear cell may be inside a cavity below the pathfinder's stopping
  // point. Share one lazy surface search across sites, never across ticks.
  const avoid = (q: Point) => unsafe(q) || reservedSite(s, c.dimension, q);
  const routes = (from: Point) =>
    surfaceRoutes(
      w,
      from,
      avoid,
      undefined,
      undefined,
      (name) => ordinary(name) || name.endsWith("_stairs"),
    );
  const reachable = routes(c.position);
  // Only use the door if a viable stance exists beyond it. Never report
  // the gate itself as a repair arrival or bypass an indoor placement.
  let outside:
    { reachable: ReturnType<typeof routes>; step: Step } | null | undefined;
  let exitLeg: Step | undefined;
  let walk: RepairWork | undefined;
  const detours: Repair[] = [];
  for (const r of candidates) {
    const p = r.position;
    const excluded =
      distance(c.position, p) > (local ? 3.3 : 48)
        ? local
          ? "近場の範囲外（3.3超）"
          : "48ブロック超"
        : unsafe(p)
          ? "保護または再試行の制限範囲"
          : patchBlocker(s, w, c, r);
    if (excluded) {
      checks?.reject("修繕", excluded);
      continue;
    }
    if (!free[r.item]) {
      checks?.reject("修繕", "使用可能な補修材なし ・ " + r.item);
      if (local || material) continue;
      const drop = v.perception.nearbyDroppedItems?.entities.find(
        (e) =>
          e.droppedItem?.name === r.item &&
          e.distance < 12 &&
          e.position.dimension === c.dimension &&
          !reservedSite(s, c.dimension, e.position) &&
          !unsafe(e.position),
      );
      if (drop)
        material = {
          phase: "修繕用の落下物を回収",
          op: { kind: "collect_item", entityId: drop.id },
        };
      else if (!s.locks.includes("open_window"))
        material =
          stores.fetch(
            c,
            [r.item],
            candidates.filter((b) => b.item === r.item).length,
          ) ?? stores.inspect(c);
      continue;
    }
    const center = offset(p, 0.5, 0.5, 0.5);
    const occupies = (q: Point) =>
      Math.abs(center.x - q.x) < 0.95 &&
      Math.abs(center.z - q.z) < 0.95 &&
      q.y < p.y + 1 &&
      q.y + 2 > p.y;
    if (
      v.perception.entities.some(
        (e) =>
          !e.droppedItem &&
          e.name !== "item" &&
          e.name !== "experience_orb" &&
          occupies(e.position),
      )
    ) {
      checks?.reject("修繕", "設置位置に他の個体");
      continue;
    }
    const action: RepairWork = {
      expectedBlock: "air",
      op: placement(w, c.position, r),
      phase:
        (wall.test(r.item) || boundary(r.item)
          ? "拠点の壁と床を修繕"
          : "拠点の地面を修復") +
        "・残り" +
        String(candidates.length),
      repair: r,
    };
    const failures = misses?.get(c.dimension + ":" + key(p));
    const lastMiss = (feet: Point) =>
      Math.max(0, (failures?.get(key(cell(feet))) ?? 0) - now);
    const here = lastMiss(c.position);
    const direct =
      !occupies(c.position) &&
      nearSite(w, c.position, p) &&
      keepsExit(w, c.position, p) &&
      eligible(action);
    if (direct && !here) return action;
    // Prefer a reachable untried cell, but keep the only usable lip.
    if (direct && !local && s.locks.includes("move_to")) return action;
    if (!walk && !local && !s.locks.includes("move_to")) {
      const { step, disconnected, unloaded } = stance(
        s,
        w,
        c,
        r,
        unsafe,
        eligible,
        reachable,
        lastMiss,
      );
      if (
        direct &&
        (!step ||
          (step.op?.kind === "move_to" && lastMiss(step.op.position) >= here))
      )
        return action;
      if (step) walk = { ...step, repair: r };
      else {
        if (disconnected && exit && !exitLeg) {
          if (outside === undefined) {
            const gate = exit();
            outside =
              gate && !avoid(gate.outside) && eligible(gate.step)
                ? { reachable: routes(gate.outside), step: gate.step }
                : null;
          }
          if (
            outside &&
            stance(s, w, c, r, unsafe, eligible, outside.reachable, lastMiss)
              .step
          ) {
            exitLeg = outside.step;
            continue;
          }
        }
        // A waypoint can reveal terrain or connect a usable stance. It
        // cannot fix a rejected placement, restore stock or free a site.
        if (
          !s.smelting &&
          p.y >= c.position.y + 3 &&
          distance(c.position, p) >= 18 &&
          (disconnected || (unloaded && eligible(action)))
        )
          detours.push(r);
        checks?.reject(
          "修繕",
          disconnected
            ? "足場まで歩ける経路を確認できない"
            : "使える足場を選べない",
        );
      }
    }
  }
  if (walk || exitLeg || material) return walk ?? exitLeg ?? material;
  for (const repair of detours) {
    if (w.safeApproach?.(repair.position, "supply") !== false) continue;
    const via = shelterLeg(
      w,
      c.position,
      repair.position,
      (q) => unsafe(q) || reservedSite(s, c.dimension, q),
    );
    if (!via || via.y < c.position.y) continue;
    const step = move(via, "修繕箇所の手前まで移動", 1.5);
    // A waypoint alone does not justify leaving the mining relay.
    if (eligible(step)) return { ...step, repair };
  }
}
