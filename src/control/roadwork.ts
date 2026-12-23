import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../minecraft/survey.js";
import type {
  PlayerBodyObservation as View,
  PlayerOperation,
} from "../minecraft/player-body.js";
import { cell } from "./gallery.js";
import { distance, offset, overworld, reservedSite } from "./homestead.js";
import type { RoomState, Stock } from "./model.js";
import {
  allowed,
  move,
  offLimits,
  supportTable,
  type Step,
  type World,
} from "./planning.js";
import { feasible, type Comparison, type Work } from "./road-review.js";
import type { Execute } from "./room.js";

const stair = "cobblestone_stairs";
const center = (p: Point) => offset(p, 0.5, 0, 0.5);
function approach(work: Work, path: Point[]) {
  const p = work.at;
  if ("up" in work) return offset(p, p.x - work.up.x, 0, p.z - work.up.z);
  const i = path.findIndex(
    (q) =>
      q.x === p.x &&
      q.z === p.z &&
      q.y === p.y + (work.kind === "fill" ? 1 : 0),
  );
  return path[i - 1];
}
function aligned(work: Work, position: Point, stand: Point) {
  if (
    key(cell(position)) !== key(stand) ||
    Math.abs(position.y - stand.y) > 0.15
  )
    return false;
  if (!("up" in work)) return true;
  const dx = work.at.x + 0.5 - position.x,
    dz = work.at.z + 0.5 - position.z;
  return (
    (work.up.x - work.at.x) * dx + (work.up.z - work.at.z) * dz >
    Math.hypot(dx, dz) * 0.76
  );
}

interface Plan {
  dimension: string;
  work: Work;
  stand: Point;
  expected: string;
  last: number;
}
export interface RoadStep extends Step {
  road: Plan;
  op: PlayerOperation;
}
function valid(s: RoomState, w: World, p: Plan, cut = false) {
  const { dimension, work, expected } = p;
  const c = w.context();
  const zones = s.zones.filter((z) => z.dimension === dimension);
  if (
    s.mode !== "auto" ||
    c.dimension !== dimension ||
    c.health < 14 ||
    c.food < 10 ||
    s.locks.includes("equip") ||
    s.locks.includes("place") ||
    ((work.kind === "crest" || work.kind === "cut") &&
      s.locks.includes("dig")) ||
    w.roadSite?.(work.at).busy !== false ||
    w.block(work.at) !== (cut ? "air" : expected)
  )
    return false;
  return feasible(work, {
    block: (q) => (cut && key(q) === key(work.at) ? expected : w.block(q)),
    forbidden: (q) => offLimits(q, zones),
    reserved: (q) =>
      reservedSite(s, dimension, q) ||
      s.repairs.some(
        (r) => r.dimension === dimension && distance(r.position, q) < 4,
      ),
  });
}

// Store only proposals from a fresh survey. No persisted instruction is
// replayed on boot. The next successful trip triggers a fresh comparison.
export class Roadwork {
  private plans: Plan[] = [];
  private until = 0;
  consider(dimension: string, reviews: Comparison[]) {
    if (!overworld(dimension)) return;
    this.plans = [];
    for (const r of reviews) {
      if (r.decision !== "improve" || !r.proposal || r.partial) continue;
      const { work, route } = r.proposal;
      const stand = approach(work, route.path);
      if (!stand) continue;
      this.plans.push({
        dimension,
        work,
        stand,
        last: r.last,
        expected:
          work.kind === "cut" || work.kind === "crest" ? "grass_block" : "air",
      });
    }
  }
  next(
    s: RoomState,
    w: World,
    v: View,
    free: Stock,
    now: number,
  ): RoadStep | undefined {
    if (
      now < this.until ||
      !this.plans.length ||
      v.self.inWater ||
      v.self.onFire ||
      v.self.inLava ||
      v.self.suffocating ||
      v.perception.nearbyHostiles?.entities.some(
        (e) => e.distance < 10 && e.health !== 0,
      )
    )
      return;
    const c = w.context();
    for (const plan of this.plans) {
      const { work, stand, dimension } = plan;
      if (c.dimension !== dimension || now - plan.last > 30 * 60 * 1000)
        continue;
      const d = distance(c.position, center(stand));
      if (d > 60) continue;
      const expected = w.block(work.at);
      if (!expected) continue;
      const road = { ...plan, expected };
      if (!valid(s, w, road)) continue;
      if ("up" in work && !free[stair]) {
        if ((free.cobblestone ?? 0) < 14 || s.locks.includes("craft")) continue;
        const r = w.recipe(stair, free);
        if (
          !r ||
          r.missing ||
          r.input.cobblestone !== 6 ||
          Object.keys(r.input).length !== 1
        )
          continue;
        const table = supportTable(
          c,
          w,
          s.zones.filter((z) => z.dimension === dimension),
        );
        if (table) {
          if (
            table.op?.kind === "move_to" &&
            distance(table.op.position, c.position) < 7
          )
            return {
              road,
              phase: "往来する坂の階段を作るため作業台へ",
              op: table.op,
            };
          continue;
        }
        return {
          road,
          phase: "往来する坂の階段を加工",
          op: { kind: "craft", item: stair, count: r.count },
        };
      }
      if (d > 14 || (work.kind === "fill" && (free.dirt ?? 0) < 2)) continue;
      if (!aligned(work, c.position, stand)) {
        const step = move(stand, "頻用する段差の手前へ", 0.4);
        if (step.op) return { road, phase: step.phase, op: step.op };
        continue;
      }
      const op: PlayerOperation =
        work.kind === "cut" || work.kind === "crest"
          ? { kind: "dig", position: work.at }
          : {
              kind: "place",
              position: work.at,
              item: work.kind === "fill" ? "dirt" : stair,
              face: "up",
            };
      return {
        op,
        road,
        expectedBlock: expected,
        phase:
          work.kind === "crest"
            ? "坂の上端に階段をはめる"
            : "反復通路の段差を整える",
      };
    }
  }
  async run(
    a: RoadStep,
    s: RoomState,
    w: World,
    stock: () => Stock,
    execute: Execute,
    current: () => boolean,
  ) {
    const { road, op } = a;
    const { dimension, work, stand } = road;
    const guard = (cut = false) => {
      if (!current() || !valid(s, w, road, cut) || !allowed(op, s, dimension))
        return false;
      const free = stock();
      if (op.kind === "craft")
        return (
          (free.cobblestone ?? 0) >= 14 &&
          !supportTable(
            w.context(),
            w,
            s.zones.filter((z) => z.dimension === dimension),
          )
        );
      if (op.kind === "move_to") return true;
      if (
        ("up" in work && !free[stair]) ||
        (work.kind === "fill" && (free.dirt ?? 0) < 2)
      )
        return false;
      return aligned(work, w.context().position, stand);
    };
    // Cool down before dispatch, including a disconnect or a missed stance.
    this.until = Date.now() + 90000;
    if (!guard()) return false;
    const before = w.context().stock;
    const view = await execute(op, a.phase, a.expectedBlock, () => guard());
    if (!view || !current() || view.dimension !== dimension) return false;
    if (op.kind === "craft" || op.kind === "move_to") {
      const ok =
        op.kind === "craft"
          ? (w.context().stock[stair] ?? 0) > (before[stair] ?? 0)
          : distance(w.context().position, op.position) <= op.range + 0.1;
      if (ok) this.until = 0;
      return ok;
    }
    if (work.kind === "cut") return w.block(work.at) === "air";
    if (work.kind === "crest") {
      const place = {
        kind: "place",
        item: stair,
        face: "up",
        position: work.at,
      } as const;
      const recheck = () => guard(true) && allowed(place, s, dimension);
      if (
        !recheck() ||
        !(await execute(place, "坂の上端に階段を設置", "air", recheck)) ||
        !current()
      )
        return false;
    }
    const item = work.kind === "fill" ? "dirt" : stair;
    // Paper can acknowledge the block before the inventory slot. Wait
    // for that same debit only, never send a second placement.
    for (let tick = 0; ; tick++) {
      if (!current() || s.mode !== "auto") return false;
      const c = w.context();
      if (c.dimension !== dimension || w.block(work.at) !== item) return false;
      const debit = (before[item] ?? 0) - (c.stock[item] ?? 0);
      if (debit === 1) break;
      if (debit !== 0 || tick >= 12) return false;
      await delay(50);
    }
    if (!("up" in work)) return true;
    const { at, up } = work;
    const facing =
      up.x > at.x
        ? "east"
        : up.x < at.x
          ? "west"
          : up.z > at.z
            ? "south"
            : "north";
    const state = w.roadSite?.(at);
    return (
      state?.facing === facing &&
      state.half === "bottom" &&
      state.shape === "straight"
    );
  }
}
