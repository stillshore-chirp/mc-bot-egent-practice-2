import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import type { Point } from "../minecraft/survey.js";
import type { RoomState } from "./model.js";
import {
  allowed,
  move,
  offLimits,
  type Context,
  type World,
} from "./planning.js";
import { surfaceRoutes } from "./prospect.js";
import type { Action } from "./provision-action.js";

export interface RouteContact {
  id: number;
  at: Point;
  dimension: string;
  until: number;
}

export function routineWalk(a: Action) {
  return (
    a.op?.kind === "move_to" &&
    !a.retreat &&
    !a.swim &&
    !a.passage &&
    !a.exitGuard &&
    !a.miningJob &&
    !("loss" in a) &&
    !a.timberWater &&
    !a.visitField &&
    !a.fieldDestination
  );
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
// Clearance along the proposed segment, not just at its destination.
function clearance(a: Point, b: Point, p: Point) {
  const x = b.x - a.x,
    z = b.z - a.z;
  const t = Math.min(
    1,
    Math.max(0, ((p.x - a.x) * x + (p.z - a.z) * z) / (x * x + z * z || 1)),
  );
  return Math.hypot(a.x + t * x - p.x, a.z + t * z - p.z);
}

// A fresh defense action always wins. If routine planning picks the same
// exposed corridor again, take one connected side leg and then replan.
// No arrival, harvest or survey credit belongs to that leg.
export function avoidContact(
  last: RouteContact,
  a: Action,
  w: World,
  s: RoomState,
  c: Context,
  v: View,
  failed: (a: Action) => boolean,
) {
  if (
    !routineWalk(a) ||
    a.op?.kind !== "move_to" ||
    s.mode !== "auto" ||
    v.self.inWater ||
    c.dimension !== last.dimension ||
    v.dimension !== last.dimension
  )
    return a;
  const from = c.position,
    goal = a.op.position;
  if (distance(from, last.at) > 18 || Math.abs(from.y - last.at.y) > 5)
    return a;
  const seen = v.perception.nearbyHostiles;
  const mobs =
    seen?.source === "client_received_unoccluded_nearby_hostiles"
      ? seen.entities.filter(
          (m) =>
            !m.isPlayer &&
            m.kind !== "player" &&
            m.health !== 0 &&
            m.position.dimension === c.dimension &&
            m.distance <= 16,
        )
      : [];
  const enemy = mobs.find((m) => m.id === last.id);
  if (!enemy) return a;
  const threat = enemy.position;
  const gap = distance(from, threat);
  if (clearance(from, goal, threat) >= Math.min(6, gap) - 0.05) return a;
  const zones = s.zones.filter((z) => z.dimension === c.dimension);
  let best = a,
    score = -Infinity;
  const center = (p: Point) => ({ ...p, x: p.x + 0.5, z: p.z + 0.5 });
  surfaceRoutes(
    w,
    from,
    (p) => {
      const q = center(p);
      return (
        offLimits(p, zones) ||
        /^(?:fire|soul_fire|magma_block|sweet_berry_bush|wither_rose)$/u.test(
          w.block(p) ?? "",
        ) ||
        mobs.some(
          (m) =>
            distance(q, m.position) <
            Math.min(9, distance(from, m.position)) - 0.1,
        )
      );
    },
    12,
    (p) => {
      const q = center(p);
      if (distance(q, threat) < gap + 1.5 || distance(from, q) < 2) return;
      if (
        (q.x - from.x) * (threat.x - from.x) +
          (q.z - from.z) * (threat.z - from.z) >
        0
      )
        return;
      // Prefer a leg that clears the onward path too, over backing straight
      // down a corridor and immediately returning along the same line.
      const rank =
        Math.min(10, clearance(q, goal, threat)) * 3 +
        Math.min(10, distance(q, threat)) -
        distance(q, goal) * 0.25;
      if (rank <= score) return;
      const step: Action = {
        ...move(p, "接敵地点を避けて帰路を取り直す", 0.65),
        contactExit: last.id,
        retreat: true,
      };
      if (!step.op || !allowed(step.op, s, c.dimension) || failed(step)) return;
      best = step;
      score = rank;
    },
    (b) => b === "deepslate" || b === "tuff",
  )();
  return best;
}
