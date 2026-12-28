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
import {
  feasible,
  straightStair,
  type Comparison,
  type Work,
} from "./road-review.js";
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

type Journey = Extract<PlayerOperation, { kind: "move_to" }>;
export interface RoadTrip {
  step: RoadStep;
  goal: Journey;
  until: number;
  needed: (view: View) => boolean;
  report: {
    destination: Point;
    range: number;
    site: Point;
    built: boolean;
    result:
      | "interrupted"
      | "changed"
      | "danger"
      | "expired"
      | "missed"
      | "resuming"
      | "arrived";
  };
}

function danger(v: View) {
  return (
    v.self.inWater === true ||
    v.self.onFire === true ||
    v.self.inLava === true ||
    v.self.suffocating === true ||
    v.self.sleeping ||
    v.perception.nearbyHostiles?.entities.some(
      (e) => e.distance < 10 && e.health !== 0,
    )
  );
}

function onWay(start: Point, plan: Plan, goal: Journey) {
  const { work, stand } = plan;
  const via = center(stand),
    end = goal.position;
  const dx = end.x - start.x,
    dz = end.z - start.z;
  const along = (via.x - start.x) * dx + (via.z - start.z) * dz;
  if (along < 0 && distance(start, via) > 0.6) return false;
  // Finish beyond the improvement. Never walk back to it, or leave the
  // original corridor just to use a proposal from an earlier journey.
  if (
    distance(end, center(work.at)) <= goal.range ||
    (end.x - work.at.x - 0.5) * dx + (end.z - work.at.z - 0.5) * dz <= 0
  )
    return false;
  if (
    "up" in work &&
    (dx * (work.up.x - work.at.x) + dz * (work.up.z - work.at.z) <= 0 ||
      start.y > stand.y + 0.5 ||
      end.y < stand.y + 1)
  )
    return false;
  // A bend in an underground passage can be far from the chord, even
  // when this is exactly the staircase used to reach this destination.
  if (
    "up" in work &&
    plan.journeys &&
    plan.journeys.filter(
      (j) =>
        distance(j.start, cell(start)) <= 1 &&
        distance(j.end, cell(end)) <= goal.range,
    ).length >= 2
  )
    return true;
  // Charge lateral detours on the ground plane. The rise on a staircase
  // is already part of the trip, not an extra excursion from a 3-D chord.
  const horizontal = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
  return (
    horizontal(start, via) + horizontal(via, end) - horizontal(start, end) <=
      1.5 &&
    Math.abs((via.x - start.x) * dz - (via.z - start.z) * dx) <=
      3 * Math.hypot(dx, dz)
  );
}

interface Plan {
  dimension: string;
  work: Work;
  stand: Point;
  expected: string;
  journeys?: Comparison["journeys"];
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
    stair: (p) => w.roadSite?.(p),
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
  get pending() {
    return this.plans.length > 0 && Date.now() >= this.until;
  }
  consider(dimension: string, reviews: Comparison[]) {
    if (!overworld(dimension)) return;
    this.plans = [];
    for (const r of reviews) {
      if (r.decision !== "improve" || !r.proposal || r.partial) continue;
      const { work, route } = r.proposal;
      // Frequent passage alone does not make exposed soil a paved road.
      if (work.kind === "fill") continue;
      const stand = approach(work, route.path);
      if (!stand) continue;
      this.plans.push({
        dimension,
        work,
        stand,
        last: r.last,
        ...(r.journeys ? { journeys: r.journeys } : {}),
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
    goal?: Journey,
  ): RoadStep | undefined {
    if (now < this.until || !this.plans.length || danger(v)) return;
    const c = w.context();
    for (const plan of this.plans) {
      const { work, stand, dimension } = plan;
      if (c.dimension !== dimension || now - plan.last > 30 * 60 * 1000)
        continue;
      const d = distance(c.position, center(stand));
      if (d > 60 || (goal && !onWay(c.position, plan, goal))) continue;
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
        if (table || goal) continue;
        return {
          road,
          phase: "往来する坂の階段を加工",
          op: { kind: "craft", item: stair, count: r.count },
        };
      }
      if (
        Math.hypot(c.position.x - stand.x - 0.5, c.position.z - stand.z - 0.5) >
          14 ||
        d > 20 ||
        (work.kind === "fill" && (free.dirt ?? 0) < 2)
      )
        continue;
      if (!aligned(work, c.position, stand)) {
        const step = move(stand, "頻用する段差の手前へ", 0.4);
        if (step.op) return { road, phase: step.phase, op: step.op };
        continue;
      }
      return this.build(road);
    }
  }
  private build(road: Plan): RoadStep {
    const { work, expected } = road;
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
  trip(
    s: RoomState,
    w: World,
    v: View,
    free: Stock,
    now: number,
    goal: Journey,
    needed: RoadTrip["needed"],
  ): RoadTrip | undefined {
    const step = this.next(s, w, v, free, now, goal);
    if (
      !step ||
      !allowed(step.op, s, step.road.dimension) ||
      !needed(v) ||
      w.safeApproach?.(goal.position, "supply") === false
    )
      return;
    return {
      step,
      goal: { ...goal, position: { ...goal.position } },
      until: now + 30000,
      needed,
      report: {
        destination: { ...goal.position },
        range: goal.range,
        site: step.road.work.at,
        built: false,
        result: "interrupted",
      },
    };
  }
  async interrupt(
    trip: RoadTrip,
    goal: Journey,
    s: RoomState,
    w: World,
    stock: () => Stock,
    execute: Execute,
    current: () => boolean,
  ) {
    const { step, report } = trip;
    const dimension = step.road.dimension;
    let latest: View | null | undefined;
    const validTrip = () => {
      if (!current() || s.mode !== "auto") return false;
      const c = w.context();
      if (Date.now() > trip.until) {
        report.result = "expired";
        return false;
      }
      if (
        c.food < 10 ||
        c.health < 14 ||
        (latest && danger(latest)) ||
        w.roadSite?.(step.road.work.at).busy ||
        w.safeApproach?.(goal.position, "supply") === false
      ) {
        report.result = "danger";
        return false;
      }
      if (
        c.dimension !== dimension ||
        latest === null ||
        (latest && latest.dimension !== dimension) ||
        !allowed(goal, s, dimension) ||
        goal.range !== trip.goal.range ||
        distance(goal.position, trip.goal.position) !== 0 ||
        (latest && !trip.needed(latest))
      ) {
        report.result = "changed";
        return false;
      }
      return true;
    };
    const observe: Execute = async (...args) => {
      latest = await execute(...args);
      return latest;
    };
    if (Date.now() < this.until || !validTrip()) return false;
    report.built = await this.run(step, s, w, stock, observe, validTrip, true);
    // A failed edit may have left a different foothold. Let ordinary
    // selection inspect it again. Never charge a failed trip to the goal.
    if (!report.built || !validTrip()) return false;
    report.result = "resuming";
    return true;
  }
  async run(
    a: RoadStep,
    s: RoomState,
    w: World,
    stock: () => Stock,
    execute: Execute,
    current: () => boolean,
    buildOnArrival = false,
  ): Promise<boolean> {
    const { op } = a;
    let road = a.road;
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
    if (op.kind === "dig" && work.kind === "crest" && work.landing) {
      // A small offset at the end of the approach can hide the diagonal
      // behind the adjacent bank. Compare the opposite exit before any
      // cut, then validate that same exit throughout the operation.
      const visible = (p: Point) => w.visibleFloor?.(offset(p)) !== false;
      let landing = work.landing;
      if (w.block(landing) === "grass_block" && !visible(landing)) {
        landing = offset(
          work.at,
          work.at.x - landing.x,
          1,
          work.at.z - landing.z,
        );
        road = { ...road, work: { ...work, landing } };
      }
      const clear = { kind: "dig", position: landing } as const;
      const sideReady = () =>
        guard() &&
        allowed(clear, s, dimension) &&
        w.roadSite?.(landing).busy === false;
      if (w.block(landing) === "grass_block") {
        const check = () =>
          sideReady() && w.block(landing) === "grass_block" && visible(landing);
        if (
          !check() ||
          !(await execute(clear, "階段の横に退路を確保", "grass_block", check))
        )
          return false;
      }
      if (!sideReady() || w.block(landing) !== "air") return false;
    }
    const check = () =>
      guard() &&
      (op.kind !== "dig" ||
        road.work.kind !== "crest" ||
        !road.work.landing ||
        (w.block(road.work.landing) === "air" &&
          w.roadSite?.(road.work.landing).busy === false));
    if (!check()) return false;
    const view = await execute(op, a.phase, a.expectedBlock, check);
    if (!view || !current() || view.dimension !== dimension) return false;
    if (op.kind === "craft" || op.kind === "move_to") {
      const ok =
        op.kind === "craft"
          ? (w.context().stock[stair] ?? 0) > (before[stair] ?? 0)
          : distance(w.context().position, op.position) <= op.range + 0.1;
      if (buildOnArrival && op.kind === "move_to") {
        // Body confirms entry into the goal cell, sometimes mid-jump.
        // Observe the landing without issuing another movement.
        for (let tick = 0; tick <= 12; tick++) {
          if (!guard()) return false;
          if (aligned(work, w.context().position, stand))
            return this.run(this.build(road), s, w, stock, execute, current);
          if (tick < 12) await delay(50);
        }
        return false;
      }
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
    return straightStair(at, up, w.roadSite?.(at));
  }
}
