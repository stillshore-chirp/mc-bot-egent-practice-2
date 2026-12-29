import { oreTier } from "../minecraft/ore.js";
import { key, type Point } from "../minecraft/survey.js";
import { supportsPlayer } from "./escape.js";
import { cell } from "./gallery.js";
import { offset } from "./homestead.js";
import {
  allowed,
  move,
  type Context,
  type Step,
  type World,
} from "./planning.js";
import type { Action } from "./provision-action.js";
import type { FindDrop } from "./provision-context.js";
import {
  equipPick,
  harvestPicks,
  minerals,
  protectedWall,
  type OreOutcome,
  type SupplyContext,
} from "./provision-context.js";
import { surfaceRoutes } from "./prospect.js";
import { range } from "./provision-policy.js";
import type { leavingContestedLoss } from "./recovery.js";

// Local line-of-sight check, not permission to travel to a remembered block.
export const oreRecheckRange = 6;

export interface OreArrival {
  target: Point;
  until: number;
  dimension: string;
  recheck?: string;
  surveyed?: string;
  remainingScreen?: number;
}

const axes = ["x", "y", "z"] as const;

// Inspect each cell between the eye and the near face of the ore. Sampling
// only at fixed intervals can skip a second rock at a corner.
function screens(w: World, eye: Point, face: Point) {
  const cuts = [0, 1];
  for (const axis of axes) {
    const a = eye[axis],
      b = face[axis];
    for (let n = Math.floor(Math.min(a, b)) + 1; n < Math.max(a, b); n++)
      cuts.push((n - a) / (b - a));
  }
  cuts.sort((a, b) => a - b);
  const rocks: Point[] = [];
  cuts.forEach((t, i) => {
    const next = cuts[i + 1];
    if (next === undefined || t === next) return;
    const mid = (t + next) / 2;
    const at = (axis: keyof Point) =>
      Math.floor(eye[axis] + (face[axis] - eye[axis]) * mid);
    const p = { x: at("x"), y: at("y"), z: at("z") };
    if (!/^(air|cave_air|void_air)$/u.test(w.block(p) ?? "")) rocks.push(p);
  });
  return rocks;
}

function safeScreen(w: World, s: SupplyContext["s"], c: Context, rock: Point) {
  if (
    !/^(stone|granite|andesite|diorite|deepslate|tuff)$/u.test(
      w.block(rock) ?? "",
    ) ||
    !allowed({ kind: "dig", position: rock }, s, c.dimension) ||
    protectedWall(s, c.dimension, rock) ||
    supportsPlayer(w, c, s, rock)
  )
    return false;
  for (const side of axes)
    for (const d of [-1, 1]) {
      const block = w.block({ ...rock, [side]: rock[side] + d });
      if (
        !block ||
        /^(lava|water|bubble_column)$/u.test(block) ||
        (side === "y" &&
          d === 1 &&
          /^(gravel|sand|red_sand|.*_concrete_powder|suspicious_gravel|suspicious_sand)$/u.test(
            block,
          ))
      )
        return false;
    }
  return true;
}

function uncoverIron(
  { w, c, s, eligible, v, threatened }: SupplyContext,
  arrival: OreArrival,
  ore: Point,
): Action | undefined {
  const pick = v.self.equipment.hand;
  if (threatened || !pick?.durability || (harvestPicks[pick.name] ?? 0) < 2)
    return;
  const center = offset(ore, 0.5, 0.5, 0.5);
  const eye = offset(c.position, 0, 1.62, 0);
  let best: Action | undefined;
  let limit = arrival.remainingScreen ?? Infinity;
  for (const axis of axes) {
    const sign = Math.sign(eye[axis] - center[axis]);
    if (!sign) continue;
    const face = { ...center, [axis]: center[axis] + sign * 0.5 };
    if ((eye[axis] - face[axis]) * sign <= 0 || range(eye, face) > 4.5)
      continue;
    const path = screens(w, eye, face);
    const rock = path[0];
    const last = path.at(-1);
    if (
      !rock ||
      !last ||
      path.length > limit ||
      key(last) !== key({ ...ore, [axis]: ore[axis] + sign })
    )
      continue;
    const name = w.block(rock);
    if (!name) continue;
    const oreScreen = () => {
      const fresh = w.context();
      const from = offset(fresh.position, 0, 1.62, 0);
      if (
        !arrival.surveyed ||
        Date.now() >= arrival.until ||
        fresh.dimension !== arrival.dimension ||
        !fresh.stock[pick.name] ||
        (from[axis] - face[axis]) * sign <= 0 ||
        range(from, face) > 4.5 ||
        w.block(ore) !== arrival.surveyed ||
        w.block(rock) !== name ||
        !allowed({ kind: "dig", position: ore }, s, fresh.dimension) ||
        protectedWall(s, fresh.dimension, ore) ||
        supportsPlayer(w, fresh, s, ore) ||
        !w.visibleFloor?.(offset(rock))
      )
        return false;
      const current = screens(w, from, face);
      return (
        current.length === path.length &&
        current.every(
          (p, i) =>
            path[i] !== undefined &&
            key(p) === key(path[i]) &&
            safeScreen(w, s, fresh, p),
        )
      );
    };
    const step = {
      phase: "鉄鉱石の手前の岩を取り除く",
      op: { kind: "dig", position: rock } as const,
      expectedBlock: name,
      oreScreen,
      remainingScreen: path.length - 1,
    };
    if (oreScreen() && eligible(step)) {
      best = step;
      // Prefer the shortest viable ray. Each cut must shorten it.
      limit = path.length - 1;
      if (!limit) break;
    }
  }
  return best;
}

// The last approach stopped in reach but lost the iron behind a corner.
// Only move to a connected stand with a clear ray to that exact block.
// A plain move consumes the arrival; it cannot queue a second detour.
export function surveyStand(context: SupplyContext, arrival: OreArrival) {
  const { w, v, c, s, now, eligible, restricted } = context;
  if (
    !arrival.surveyed ||
    !w.oreVisibleFrom ||
    arrival.dimension !== c.dimension ||
    now >= arrival.until ||
    v.self.inWater ||
    range(c.position, arrival.target) > oreRecheckRange
  )
    return;
  const p = cell(arrival.target);
  if (
    w.block(p) !== arrival.surveyed ||
    restricted(p) ||
    protectedWall(s, c.dimension, p) ||
    supportsPlayer(w, c, s, p) ||
    !eligible({ phase: "鉄鉱石を採掘", op: { kind: "dig", position: p } })
  )
    return;
  let leg: Step | undefined;
  let fallback: Step | undefined;
  const exposed = new Set<Point>();
  surfaceRoutes(
    {
      block: (q) => {
        const b = w.block(q);
        return b === "cave_air" ? "air" : b;
      },
    },
    c.position,
    restricted,
    4,
    (q, from) => {
      if (leg) return;
      // Prefer a clear path over a shorter one across a hot floor.
      if (
        exposed.has(from) ||
        [-1, 0, 1].some((dy) =>
          /^(magma_block|fire|soul_fire|sweet_berry_bush|wither_rose)$/u.test(
            w.block({ ...q, y: q.y + dy }) ?? "",
          ),
        )
      )
        exposed.add(q);
      if (
        range(q, p) > 3 ||
        key({ ...q, y: q.y - 1 }) === key(p) ||
        !w.oreVisibleFrom?.(q, p)
      )
        return;
      const walk = move(q, "鉄鉱石を見直せる足場へ移動", 0.45);
      if (!eligible(walk)) return;
      if (exposed.has(q)) fallback ??= walk;
      else leg = walk;
    },
    (name) => name === "deepslate" || name === "tuff",
  )();
  return leg ?? fallback ?? uncoverIron(context, arrival, p);
}

export function visibleMinerals(
  {
    checks,
    s,
    c,
    v,
    commit,
    now,
    eligible,
    choose,
    restricted,
    w,
  }: SupplyContext,
  {
    breakingOff,
    canCarryIron,
    sow,
    free,
    tight,
    drop,
    isIron,
    fitsOre,
    oreStep,
    deferredOres,
    oreArrival,
  }: {
    breakingOff: ReturnType<typeof leavingContestedLoss>;
    canCarryIron: boolean;
    sow: Action | undefined;
    free: Context["stock"];
    tight: boolean;
    drop: FindDrop;
    isIron: (name: string) => boolean;
    fitsOre: (name: string) => boolean;
    oreStep: (
      p: Point,
      name: string,
      phase: string,
      sight: "camera",
    ) => Action | undefined;
    deferredOres: Map<
      string,
      { p: Point; name: string; dimension: string; until: number }
    >;
    oreArrival: OreArrival | undefined;
  },
): Action | undefined {
  // Use current line of sight before spending another cut on plain rock.
  if (breakingOff) checks.orePass = "retreat";
  else if (!canCarryIron) checks.orePass = "capacity";
  else if (s.smelting) checks.orePass = "smelting";
  else if (sow || (s.replant && !free.wheat_seeds)) checks.orePass = "replant";
  // A repair at another site must not suppress the current mining face.
  else if (
    s.repairs.some(
      (r) => r.dimension === c.dimension && range(c.position, r.position) <= 6,
    )
  )
    checks.orePass = "repair";
  else if (v.self.inWater) checks.orePass = "water";
  else {
    checks.orePass = "evaluated";
    // Hold only witnessed blocks. A later visit can trigger one camera
    // turn in reach, never a trip or a dig from remembered coordinates.
    const remember = (name: string, p: Point) => {
      if (!commit || range(c.position, p) > 6) return;
      const id = c.dimension + "/" + key(p);
      deferredOres.delete(id);
      deferredOres.set(id, {
        name,
        p,
        dimension: c.dimension,
        until: now + 30 * 60_000,
      });
      if (deferredOres.size > 24) {
        const oldest = deferredOres.keys().next();
        if (!oldest.done) deferredOres.delete(oldest.value);
      }
    };
    const loose =
      (tight ? drop(["raw_iron"], true) : undefined) ?? drop(minerals, true);
    if (eligible(loose)) {
      checks.orePass = "pickup";
      for (const b of v.perception.blocks)
        if (b.position.dimension === c.dimension && oreTier(b.name) > 0)
          remember(b.name, b.position);
      return choose(loose, "露出鉱物", "鉱物を回収");
    }
    const hand = v.self.equipment.hand;
    const visible = tight
      ? v.perception.blocks
          .filter((b) => oreTier(b.name) > 0)
          .sort((a, b) => Number(isIron(b.name)) - Number(isIron(a.name)))
      : v.perception.blocks;
    for (const b of visible) {
      const tier = oreTier(b.name);
      if (!tier || b.position.dimension !== c.dimension) continue;
      if (!fitsOre(b.name)) {
        checks.count(b.name, "capacity");
        continue;
      }
      const { x, y, z } = b.position,
        p = { x, y, z };
      const op = { kind: "dig", position: p } as const,
        phase = "露出鉱物を採掘";
      // Collect what is in reach without adding a detour before repairs.
      let reject: OreOutcome | undefined;
      if (s.repairs.length && range(c.position, p) > 4) reject = "repair";
      else if (restricted(p) || protectedWall(s, c.dimension, p))
        reject = "protected";
      else if (w.block(p) !== b.name) reject = "changed";
      else if (supportsPlayer(w, c, s, p)) reject = "support";
      else if (!eligible({ op, phase })) reject = "ineligible";
      if (reject) {
        checks.count(b.name, reject);
        continue;
      }
      const usable = (name: string) =>
        free[name] && (harvestPicks[name] ?? 0) >= tier;
      const ready = hand && usable(hand.name) && hand.durability !== 0;
      const pick = ready
        ? hand.name
        : Object.keys(harvestPicks).find(
            (name) =>
              usable(name) &&
              v.self.inventory.some(
                (i) => i.name === name && i.durability !== 0,
              ),
          );
      if (!pick) {
        remember(b.name, p);
        checks.count(b.name, "tool");
        continue;
      }
      const action = ready
        ? oreStep(p, b.name, phase, "camera")
        : { op: equipPick(pick), phase: "露出鉱物の採掘準備" };
      if (eligible(action)) {
        checks.count(b.name, "selected");
        return choose(action, "露出鉱物", phase);
      }
      checks.count(b.name, "approach");
    }
    // Pathfinding can turn the camera away from the vein. A prior
    // sighting only authorizes a look, never a dig.
    const arrival = oreArrival;
    if (
      arrival?.recheck &&
      fitsOre(arrival.recheck) &&
      arrival.dimension === c.dimension &&
      now < arrival.until &&
      range(c.position, arrival.target) <= oreRecheckRange
    ) {
      const p = cell(arrival.target);
      if (
        !restricted(p) &&
        !protectedWall(s, c.dimension, p) &&
        !supportsPlayer(w, c, s, p) &&
        w.block(p) === arrival.recheck &&
        !v.perception.blocks.some(
          (b) =>
            b.position.dimension === c.dimension && key(b.position) === key(p),
        )
      ) {
        const look: Step = {
          phase: "接近した鉱物を再確認",
          op: { kind: "look", target: { ...arrival.target, y: p.y + 0.5 } },
        };
        if (eligible(look))
          return choose(look, "露出鉱物", "接近後の視線を戻す");
      }
    }
    for (const [id, entry] of deferredOres) {
      const { p, name } = entry;
      if (now >= entry.until) {
        if (commit) deferredOres.delete(id);
        continue;
      }
      if (
        !fitsOre(name) ||
        entry.dimension !== c.dimension ||
        range(c.position, p) > 4
      )
        continue;
      if (w.block(p) !== name) {
        if (commit) deferredOres.delete(id);
        continue;
      }
      if (
        !v.self.inventory.some(
          (i) =>
            free[i.name] &&
            i.durability !== 0 &&
            (harvestPicks[i.name] ?? 0) >= oreTier(name),
        ) ||
        restricted(p) ||
        protectedWall(s, c.dimension, p) ||
        supportsPlayer(w, c, s, p) ||
        v.perception.blocks.some(
          (b) =>
            b.position.dimension === c.dimension && key(b.position) === key(p),
        )
      )
        continue;
      const look: Step = {
        phase: "見送った鉱物を再確認",
        op: {
          kind: "look",
          target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
        },
      };
      if (eligible(look)) {
        if (commit) deferredOres.delete(id);
        return choose(look, "露出鉱物", "回収後に視線を戻す");
      }
    }
  }
}
