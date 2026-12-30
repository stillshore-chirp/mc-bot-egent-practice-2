import type { Point } from "../minecraft/survey.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import type { RoomState } from "./model.js";
import { routineWalk } from "./provision-contact.js";
import type { Action } from "./provision-action.js";
import {
  allowed,
  bedDistance,
  bedReach,
  inBedRange,
  move,
  nightStart,
  offLimits,
  type Context,
  type World,
} from "./planning.js";

// Estimate a round trip with the same allowance for walking, gathering
// and returning as pavingSupply. Only postpone a new resource trip if
// already beside a usable indoor bed. Never limit travel by time alone.
export class EveningDeparture {
  private planned?: {
    day: number;
    tick: number;
    changed: number;
    until: number;
  };
  choose(
    a: Action,
    s: RoomState,
    w: World,
    c: Context,
    v: View,
    now: number,
    avoid: (p: Point) => boolean,
  ): Action | "bedside" {
    const left = (nightStart - c.tick) * 50;
    if (
      left <= 0 ||
      left > 45000 ||
      a.op?.kind !== "move_to" ||
      !routineWalk(a) ||
      !a.expectedBlock ||
      a.expectedBlock === "air" ||
      a.expectedBlock === "wheat" ||
      a.fieldTimber ||
      a.bedding ||
      a.hutStep ||
      a.workshopDoor ||
      a.timberReturn ||
      s.mode !== "auto" ||
      s.rested === c.day ||
      s.smelting ||
      s.locks.includes("use") ||
      s.jobs.some(
        (j) =>
          j.intent.kind === "sleep" &&
          !["done", "cancelled"].includes(j.status),
      ) ||
      !["overworld", "minecraft:overworld"].includes(c.dimension) ||
      c.food < 16 ||
      c.health < 14 ||
      v.self.inWater ||
      v.self.inLava ||
      v.self.onFire ||
      v.self.suffocating ||
      v.perception.nearbyHostiles?.entities.some(
        (m) => m.health !== 0 && m.distance < 12,
      )
    )
      return a;
    const from = c.position;
    const distance = (q: Point) =>
      Math.hypot(from.x - q.x, from.y - q.y, from.z - q.z);
    const outbound = distance(a.op.position);
    if (outbound <= 8 || 12000 + 2000 * outbound < left) return a;
    const zones = s.zones.filter((z) => z.dimension === c.dimension);
    // Compare to the same block centre used for movement and interaction.
    // Measuring to a corner drops a nearby bed after a short storage errand.
    const toHead = (p: Point) => bedDistance(from, p);
    const beds = w
      .beds?.()
      .filter(
        (b) =>
          b.indoor &&
          !b.unsafe &&
          !b.occupied &&
          !avoid(b.head) &&
          !offLimits(b.head, zones) &&
          !offLimits(b.foot, zones) &&
          toHead(b.head) <= 4.5 &&
          Math.abs(b.head.y - from.y) <= 1,
      )
      .sort((a, b) => toHead(a.head) - toHead(b.head));
    const bed = beds?.[0]?.head;
    if (!bed) return a;
    // A stopped clock or repeatedly deferred sleep must release the trip,
    // including when the server has multiple beds to choose from.
    if (this.planned?.day !== c.day)
      this.planned = {
        day: c.day,
        tick: c.tick,
        changed: now,
        until: now + left + 2000,
      };
    const plan = this.planned;
    if (now >= plan.until) return a;
    if (c.tick !== plan.tick) {
      plan.changed = now;
      plan.tick = c.tick;
    } else if (now - plan.changed >= 5000) {
      plan.until = now;
      return a;
    }
    if (inBedRange(from, bed)) return "bedside";
    const step = move(bed, "遠出の前に近くの寝床へ移動", bedReach);
    if (
      !step.op ||
      !allowed(step.op, s, c.dimension) ||
      w.safeApproach?.(bed, "supply") === false
    )
      return a;
    return { ...step, bed, voluntaryRest: true };
  }
}
