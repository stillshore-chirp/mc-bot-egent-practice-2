import type { ControlRoom } from "../control/room.js";
import type { HutStep } from "../control/field-hut.js";
import type {
  BodyBlockCoordinates,
  BodyVisibleEntity,
} from "../minecraft/player-body-observation.js";
import type {
  PlayerOperation,
  PlayerBodyObservation,
} from "../minecraft/player-body.js";
import type { Worksite } from "../minecraft/worksite.js";
import { type MealUpkeep, canUseRottenFleshLastResort } from "./meal-upkeep.js";
import {
  canShoot,
  coveredFieldLeg,
  clearForTravel,
  continuingBlastPursuit,
  finishBlastTurn,
  closingMelee,
  circlingPack,
  meleeInReach,
  meleeAtMeal,
  blastThreat,
  escapeHazards,
  escapeRoute,
  bankExit,
  swimClear,
  unarmed,
  mealThreat,
  outmatched,
  type lavaExit,
} from "./field-defense.js";
export const damageReflexAttackRange = 3.2;
const escapeDuration = 6500;
interface Encounter {
  readonly v: PlayerBodyObservation;
  readonly mobs: readonly BodyVisibleEntity[];
  readonly map: Worksite;
  readonly room: ControlRoom | undefined;
  readonly now: number;
  readonly hurt: boolean;
  readonly freshLife: boolean;
  readonly chase: boolean;
  readonly lava: ReturnType<typeof lavaExit>;
  readonly travelThreat: number | undefined;
  readonly permitted: (position: BodyBlockCoordinates) => boolean;
}

// Only observations and short-lived pursuit history. No timers, body
// dispatch, persistence or generation changes belong in the policy.
export class EscapePolicy {
  respawnAt = 0;
  #mealContact:
    | { id: number; dimension: string; live: () => boolean; until: number }
    | undefined;

  noteMealContact(
    id: number,
    dimension: string,
    live: () => boolean,
    now: number,
  ) {
    this.#mealContact = { id, dimension, live, until: now + escapeDuration };
  }
  clearMealContact() {
    this.#mealContact = undefined;
  }
  atMeal(
    v: PlayerBodyObservation,
    mobs: readonly BodyVisibleEntity[],
    now: number,
  ) {
    const last = this.#mealContact;
    if (
      last &&
      (now >= last.until ||
        last.dimension !== v.dimension ||
        !mobs.some((m) => m.id === last.id) ||
        !last.live())
    )
      this.clearMealContact();
    return meleeAtMeal(v, mobs, this.#mealContact?.id);
  }
  #escapeUntil = 0;
  #blastExitUntil = 0;
  #blastOrigin: PlayerBodyObservation["self"]["position"] | undefined;
  #recentBlast: (() => boolean) | undefined;
  #recentMelee: (() => boolean) | undefined;
  #lastRetreat:
    | (PlayerBodyObservation["self"]["position"] & {
        at: number;
        contact?: Pick<BodyVisibleEntity, "id" | "distance">;
      })
    | undefined;
  #retreatTrail: {
    x: number;
    y: number;
    z: number;
    dimension: string;
    at: number;
    shooter?: number;
  }[] = [];
  #recovery:
    | {
        dimension: string;
        inRange: () => boolean;
        from: BodyBlockCoordinates;
        sight: Pick<BodyVisibleEntity, "position">;
        crossingUntil: number;
        until: number;
      }
    | undefined;
  #spawnPursuit = false;
  fatalExit:
    | undefined
    | {
        from: PlayerBodyObservation["self"]["position"];
        to: BodyBlockCoordinates;
        until: number;
      };
  #projectileUntil = 0;
  #lastWound = 0;
  #failedExits: { x: number; z: number }[] = [];

  active(now: number) {
    return now < this.#escapeUntil || this.avoidingBlast(now);
  }
  avoidingBlast(now: number) {
    return now < this.#blastExitUntil;
  }
  noteProjectile(now: number) {
    this.#projectileUntil = now + 18000;
  }
  get failedExits(): readonly { x: number; z: number }[] {
    return this.#failedExits;
  }
  clearFailures() {
    this.#failedExits = [];
  }
  noteFailedExit(exit: { x: number; z: number }, interruptedAt?: number) {
    this.#failedExits = [...this.#failedExits.slice(-2), exit];
    if (interruptedAt !== undefined)
      this.#escapeUntil = interruptedAt + escapeDuration;
  }
  newLife(now: number) {
    this.clearMealContact();
    this.#recovery = undefined;
    this.#recentMelee = undefined;
    this.#recentBlast = undefined;
    this.respawnAt = now;
    this.#escapeUntil = 0;
    this.#blastExitUntil = 0;
    this.#blastOrigin = undefined;
    this.#lastRetreat = undefined;
    this.#retreatTrail = [];
    this.#lastWound = 0;
    this.#spawnPursuit = false;
    this.#failedExits = [];
  }
  isPursued(
    v: PlayerBodyObservation,
    mobs: readonly BodyVisibleEntity[],
    now: number,
    freshLife: boolean,
    hurt: boolean,
  ) {
    const near = mobs[0],
      s = v.self;
    const chase =
      now < this.#escapeUntil &&
      !!near &&
      (continuingBlastPursuit(mobs, now < this.#blastExitUntil) ||
        (near.distance < (s.inWater ? 16 : 15) &&
          (freshLife ||
            hurt ||
            s.inWater === true ||
            !clearForTravel(v, mobs))));
    // Loss of contact ends the spawn-specific tactics even when this
    // observation needs no action. Keep the ordinary escape timer intact.
    if (!chase) this.#spawnPursuit = false;

    return chase;
  }
  assess(
    {
      v,
      mobs,
      map,
      room,
      now,
      hurt,
      freshLife,
      chase,
      lava,
      travelThreat,
    }: Encounter,
    meals: Pick<MealUpkeep, "knownFoodInventory" | "isRoutineFood">,
    interruptedMeal: boolean,
    shelter: () => HutStep | undefined,
    observeRisk?: (value: {
      consideredHazards: number | null;
      rangedDanger: boolean;
      unseen: boolean;
      intercepted: boolean;
      repeated: boolean;
    }) => void,
  ) {
    const near = mobs[0],
      s = v.self;
    const repeated = hurt && !lava && now - this.#lastWound < 6000;
    if (hurt && !lava) this.#lastWound = now;
    // A hit during a stationary meal is enough to try a different footing.
    // Only this damage wake can request the move. With no usable exit the
    // normal damage response still runs and eating can resume.
    const mealHit =
      interruptedMeal &&
      !s.inWater &&
      !s.onFire &&
      !s.suffocating &&
      (s.food ?? 0) > 6;
    const unseen =
      hurt && !lava && !near && (mealHit || repeated || (s.health ?? 20) <= 12);
    if (unseen) this.#projectileUntil = now + 6000;
    const candidates =
      now < this.#projectileUntil || hurt || freshLife
        ? map.rangedHazards?.()
        : undefined;
    const missiles = candidates ?? [];
    // A nearby drowned also appears in rangedHazards without a trident.
    // In water use the contact assessment to decide, and the full set of
    // hazards for the direction of the swim.
    const rangedDanger =
      !s.inWater &&
      missiles.length > 0 &&
      (hurt || now < this.#projectileUntil);
    const throwing = mobs.find((m) => m.name === "witch" && m.distance <= 12);
    // A navigation interrupt is not damage. Reacquire the same visible
    // contact before committing to an escape, even when still at full health.
    const intercepted =
      travelThreat !== undefined &&
      mobs.some((m) => m.id === travelThreat && m.distance <= 10);
    observeRisk?.({
      consideredHazards: candidates?.length ?? null,
      rangedDanger,
      unseen,
      intercepted,
      repeated,
    });
    // A bend can hide a close pursuer for the first observation after
    // escape. Clear the bend once before eating or turning back for
    // supplies while wounded. The tracker proves proximity in this life,
    // never a direction: steer away from our own previous footing.
    const recentMelee = this.#recentMelee;
    this.#recentMelee = undefined;
    const recentBlast = this.#recentBlast;
    this.#recentBlast = undefined;
    const origin = this.#blastOrigin;
    const clearing =
      !near &&
      !lava &&
      !hurt &&
      !s.inWater &&
      !v.window &&
      now < this.#blastExitUntil &&
      origin?.dimension === v.dimension;
    const arc =
      clearing &&
      (v.dimension === "overworld" || v.dimension === "minecraft:overworld")
        ? finishBlastTurn(v, room?.landmarks?.home, origin)
        : undefined;
    // Outside the home arc, extend a confirmed escape by just one leg.
    // A lost or distant contact cannot keep renewing this turn.
    const last = this.#retreatTrail.at(-1);
    const step =
      last?.dimension === v.dimension &&
      now - last.at < escapeDuration &&
      Math.floor(last.y) === Math.floor(s.position.y) + 1 &&
      Math.abs(Math.floor(last.x) - Math.floor(s.position.x)) +
        Math.abs(Math.floor(last.z) - Math.floor(s.position.z)) ===
        1
        ? last
        : undefined;
    const tracked =
      clearing &&
      !s.inLava &&
      !s.onFire &&
      !s.suffocating &&
      !missiles.length &&
      (s.food ?? 0) > 6 &&
      (!arc || step) &&
      recentBlast?.();
    const blindTurn =
      !arc &&
      tracked &&
      (step ||
        Math.hypot(origin.x - s.position.x, origin.z - s.position.z) >= 1)
        ? origin
        : undefined;
    if (!arc) this.#blastOrigin = undefined;
    const bend =
      arc ??
      blindTurn ??
      (!near &&
      !lava &&
      !s.inWater &&
      !v.window &&
      now < this.#escapeUntil &&
      this.#lastRetreat?.dimension === v.dimension &&
      recentMelee?.() &&
      (freshLife ||
        ((s.food ?? 20) < 20 &&
          ((s.health ?? 20) < 16 ||
            s.inventory.some(
              (i) => i.count > 0 && meals.isRoutineFood(i.name),
            ))))
        ? this.#lastRetreat
        : undefined);
    // A closed refuge is a better escape than an open-field turn when the
    // whole crossing leads directly away from the single pursuer. Leave the
    // damage reflex, new threats and hazardous terrain in control.
    if (
      room &&
      !hurt &&
      !intercepted &&
      !lava &&
      !freshLife &&
      !chase &&
      !bend &&
      !s.inWater &&
      !s.onFire &&
      !s.suffocating &&
      !rangedDanger &&
      mobs.length === 1 &&
      near &&
      !outmatched(v, mobs)
    ) {
      const cover = shelter();
      if (cover?.closed) return undefined;
      if (cover?.entering) {
        const { inside } = cover.hut;
        const dx = inside.x + 0.5 - s.position.x,
          dz = inside.z + 0.5 - s.position.z;
        if (
          dx * (near.position.x - s.position.x) +
            dz * (near.position.z - s.position.z) <
          0
        )
          return undefined;
      }
    }
    // A clear shot prevents using the reserve. Decide whether to seek
    // cover without requiring the meal to be safe already.
    const mealToProtect = () =>
      (s.food ?? 20) < 20 &&
      meals
        .knownFoodInventory(v)
        .some(
          (item) =>
            item.name !== "rotten_flesh" ||
            (canUseRottenFleshLastResort(v) &&
              room?.permits(
                { kind: "consume", item: "rotten_flesh" },
                v.dimension,
              )),
        );
    const protectingMeal =
      !!room &&
      this.atMeal(v, mobs, now) &&
      room.permits({ kind: "consume" }, v.dimension) &&
      mealToProtect();
    // Allow one more sprint after the normal five-block gap. Even
    // a blocked route must not keep postponing the next meal.
    const widenGap = protectingMeal && !meleeAtMeal(v, mobs);
    if (widenGap) this.clearMealContact();
    const crisis =
      protectingMeal ||
      intercepted ||
      (!!room &&
        !s.inWater &&
        closingMelee(v, mobs, hurt || now - this.#lastWound < 2500)) ||
      (!!room &&
        !!mealThreat(mobs) &&
        (s.health ?? 20) < 16 &&
        mealToProtect()) ||
      (outmatched(v, mobs) && (hurt || !!room || mobs.length > 1)) ||
      (hurt &&
        near &&
        near.distance <= damageReflexAttackRange &&
        (s.inWater === true || (s.health ?? 20) <= 17 || repeated) &&
        unarmed(v));
    if (
      !lava &&
      !chase &&
      !bend &&
      !crisis &&
      !(freshLife && near && near.distance <= 12) &&
      !unseen &&
      !rangedDanger
    )
      return undefined;

    return {
      intercepted,
      arc,
      blindTurn,
      lastTread: tracked ? step : undefined,
      bend,
      missiles,
      rangedDanger,
      throwing,
      protectingMeal,
      widenGap,
      mealToProtect,
    };
  }
  begin(now: number, freshLife: boolean) {
    const starting = now >= this.#escapeUntil;
    if (starting) {
      this.#lastRetreat = undefined;
      this.#retreatTrail = [];
      this.#failedExits = [];
    }
    if (freshLife) this.#spawnPursuit = true;
    this.#escapeUntil = now + escapeDuration;

    return starting;
  }
  route(
    {
      v,
      mobs,
      map,
      room,
      now,
      hurt,
      freshLife,
      chase,
      lava,
      travelThreat,
      permitted,
    }: Encounter,
    danger: NonNullable<ReturnType<EscapePolicy["assess"]>>,
  ) {
    const { intercepted, arc, bend, missiles, throwing } = danger;
    const near = mobs[0],
      s = v.self;
    const hazards = [...escapeHazards(v, mobs), ...missiles];
    // If no source can be seen, leave the location of the repeated hit.
    // This never supplies a target for an attack.
    if (!hazards.length) hazards.push(bend ?? s.position);
    const fatal = this.fatalExit;
    const sameSpawn =
      freshLife &&
      fatal &&
      now < fatal.until &&
      fatal.from.dimension === v.dimension &&
      Math.hypot(
        fatal.from.x - s.position.x,
        fatal.from.y - s.position.y,
        fatal.from.z - s.position.z,
      ) < 1.5;
    // The first turn must clear the spawn enclosure. Once outside, do
    // not spend the entire spawn grace period running away from home.
    const home =
      (intercepted || chase || arc) &&
      ["overworld", "minecraft:overworld"].includes(v.dimension)
        ? room?.landmarks?.home
        : undefined;
    const breakArc =
      !!home &&
      chase &&
      !freshLife &&
      !s.inWater &&
      !lava &&
      !missiles.length &&
      circlingPack(v, mobs, home, this.#retreatTrail, now);
    const clearOfSpawn =
      home &&
      now - this.respawnAt >= 4000 &&
      Math.hypot(s.position.x - home.x, s.position.z - home.z) >= 14;
    const bank = s.inWater
      ? bankExit(
          v,
          map,
          hazards,
          (p) => !room?.excludes(p, v.dimension),
          this.#failedExits,
        )
      : undefined;
    const deep =
      s.inWater &&
      map.cell({
        x: Math.floor(s.position.x),
        y: Math.floor(s.position.y) - 1,
        z: Math.floor(s.position.z),
      }) === "water";
    // Escape is a move, not an expedition. Unrelated inventory locks
    // do not veto it. Check the destination and each intermediate cell.
    const safeBank = () =>
      bankExit(v, map, hazards, permitted, this.#failedExits);
    const wading =
      bank?.kind === "move_to" &&
      bank.position.y === Math.floor(s.position.y) &&
      map.cell({
        x: Math.floor(bank.position.x),
        y: bank.position.y,
        z: Math.floor(bank.position.z),
      }) === "water";
    const swim =
      lava ??
      (!v.window &&
      room &&
      bank?.kind === "move_to" &&
      (wading || (deep && bank.position.y === Math.floor(s.position.y) + 1))
        ? {
            op: bank,
            guard: () => {
              const fresh = safeBank();
              return (
                fresh?.kind === "move_to" &&
                fresh.position.x === bank.position.x &&
                fresh.position.z === bank.position.z &&
                fresh.position.y === bank.position.y
              );
            },
          }
        : s.inWater && !bank && !v.window && (hurt || chase) && near && room
          ? swimClear(v, map, hazards, permitted, this.#failedExits)
          : undefined);
    // New lives still need to recognise pursuit, even though melee
    // counterattacks are deferred until the spawn escape is over.
    const pursuer =
      room && !s.inWater && !lava
        ? mobs.find((m) => meleeInReach(v, [m]))
        : undefined;
    const melee = !!pursuer && !freshLife;
    // A shooter or a newly visible creeper can take over the pursuit.
    // For a blast, penalize turning back only on the next leg after
    // melee contact. The sole way out must still be available.
    const last = this.#lastRetreat;
    // A successful sprint may still leave the same bow in sight. Use
    // our own last footing for the next turn, never a hidden target.
    const leg = this.#retreatTrail.at(-1);
    const exposed =
      chase &&
      leg?.dimension === v.dimension &&
      leg.shooter !== undefined &&
      now - leg.at < escapeDuration &&
      mobs.length === 1 &&
      near?.id === leg.shooter &&
      canShoot(near) &&
      Math.hypot(leg.x - s.position.x, leg.z - s.position.z) >= 1;
    const previous = exposed
      ? leg
      : last?.dimension === v.dimension &&
          (melee ||
            (now - last.at < escapeDuration &&
              (mobs.some(canShoot) ||
                (last.at === this.#retreatTrail.at(-1)?.at &&
                  blastThreat(mobs)))))
        ? last
        : undefined;

    // Search only if the immediate counterattack was declined or failed.
    const exit = () => {
      // The first sprint can put a closing attacker outside melee range.
      // Keep pace on the turn only if the same attacker advanced on the
      // previous leg. Never use a hidden contact to steer.
      const following =
        chase &&
        !s.inWater &&
        !lava &&
        last?.dimension === v.dimension &&
        last.at === this.#retreatTrail.at(-1)?.at &&
        now - last.at < escapeDuration &&
        !!last.contact &&
        near?.id === last.contact.id &&
        near.distance <= 10 &&
        Math.hypot(
          near.position.x - last.x,
          near.position.y - last.y,
          near.position.z - last.z,
        ) <
          last.contact.distance - 0.5;
      let clearance: number | undefined;
      let op: PlayerOperation | undefined = v.window
        ? { kind: "window_close" }
        : lava
          ? lava.op
          : s.inWater
            ? (bank ?? swim?.op)
            : escapeRoute(
                v,
                map,
                hazards,
                danger.blindTurn
                  ? permitted
                  : (p) => !room?.excludes(p, v.dimension),
                this.#failedExits,
                !breakArc && (!freshLife || clearOfSpawn) ? home : undefined,
                sameSpawn ? fatal.to : undefined,
                (gap) => {
                  clearance = gap;
                },
                this.#spawnPursuit,
                hurt,
                previous,
                now - this.#lastWound < 10000
                  ? this.#retreatTrail.filter(
                      (t) => t.dimension === v.dimension && now - t.at < 30000,
                    )
                  : now < this.#blastExitUntil
                    ? this.#retreatTrail
                        .slice(-1)
                        .filter(
                          (t) =>
                            t.dimension === v.dimension &&
                            now - t.at < escapeDuration,
                        )
                    : [],
                following,
              );
      // A switchback can run parallel to the upper approach. Distances
      // from the older origin then shrink on every useful lower step.
      // Only after that search fails, clear the lip we just descended.
      const tread = danger.lastTread;
      if (!op && tread) {
        const side = escapeRoute(
          v,
          map,
          [tread],
          (p) =>
            (p.x !== Math.floor(tread.x) || p.z !== Math.floor(tread.z)) &&
            permitted(p),
          this.#failedExits,
        );
        if (
          side?.kind === "move_to" &&
          Math.hypot(
            side.position.x - s.position.x,
            side.position.z - s.position.z,
          ) >= 1.5
        ) {
          op = side;
          this.#blastOrigin = undefined;
        }
      }
      const blast = blastThreat(mobs);
      const creeper =
        blast ??
        (chase || intercepted
          ? mobs.find(
              (m) => m.name === "creeper" && (chase || m.id === travelThreat),
            )
          : undefined);
      const stillInReach =
        op?.kind === "move_to" &&
        near &&
        op.position.y === Math.floor(s.position.y) &&
        Math.hypot(op.position.x - s.position.x, op.position.z - s.position.z) <
          1.5 &&
        Math.hypot(
          op.position.x - near.position.x,
          op.position.z - near.position.z,
          op.position.y - near.position.y,
        ) <= 2.95;
      const sprint =
        (s.food ?? 0) > 6 &&
        op?.kind === "move_to" &&
        !!(
          breakArc ||
          following ||
          danger.widenGap ||
          bend !== undefined ||
          !!creeper ||
          !!throwing ||
          (melee &&
            (chase ||
              now - this.#lastWound < 2500 ||
              (near?.distance ?? Infinity) <= 4)) ||
          (near &&
            ((freshLife && near.distance <= 8) ||
              (this.#spawnPursuit &&
                chase &&
                near.distance <= 6 &&
                (s.health ?? 20) < 16 &&
                (s.food ?? 0) >= 12)))
        );

      return { op, clearance, blast, creeper, stillInReach, sprint };
    };
    return { swim, pursuer, melee, hazards, exit };
  }
  blastTurn(v: PlayerBodyObservation, now: number, contact?: () => boolean) {
    this.#recentBlast = contact;
    const s = v.self;
    this.#blastExitUntil = this.#escapeUntil;
    // Keep the recent stretch of our own path as the inside
    // of the turn. A single step can already point away from
    // the approach while the route still cuts back across it.
    const trail = this.#retreatTrail;
    const from = trail.at(-2) ?? trail.at(-1);
    this.#blastOrigin =
      from?.dimension === v.dimension && now - from.at < escapeDuration
        ? { x: from.x, y: from.y, z: from.z, dimension: from.dimension }
        : { ...s.position };
  }
  // Losing the ability to regenerate does not mean the firing lane is
  // clear. Exploration uses only our exposed footing. The connection-bound
  // contact confirms proximity without disclosing a hidden target.
  exposedApproach(v: PlayerBodyObservation, now: number) {
    const rest = this.#recovery;
    if (!rest) return;
    const s = v.self,
      seen = v.perception.nearbyHostiles;
    if (
      rest.dimension !== v.dimension ||
      now >= rest.until ||
      !s.health ||
      s.health >= 20 ||
      (s.food ?? 0) < 12 ||
      !rest.inRange()
    ) {
      this.#recovery = undefined;
      return;
    }
    if (
      s.onFire ||
      s.inWater ||
      s.inLava ||
      s.suffocating ||
      v.window ||
      seen?.source !== "client_received_unoccluded_nearby_hostiles" ||
      seen.entities.some((entity) => entity.distance <= 16) ||
      seen.candidateSearchMayBeTruncated ||
      seen.omittedEntityCandidates
    )
      return;
    return rest.from;
  }
  // On the next farm leg, test the crossing against the last visible
  // firing position, never an updated location behind a wall. A different
  // waypoint can still cut through the very same firing lane.
  fieldDeparture(
    v: PlayerBodyObservation,
    map: Worksite,
    now: number,
    goal: BodyBlockCoordinates,
    permitted: (step: PlayerOperation) => boolean,
  ) {
    const rest = this.#recovery;
    if (!rest || now >= rest.crossingUntil || !this.exposedApproach(v, now))
      return;
    return coveredFieldLeg(v, map, rest.sight, goal, permitted);
  }
  recordStep(
    v: PlayerBodyObservation,
    now: number,
    shooter?: BodyVisibleEntity,
    inRange?: () => boolean,
  ) {
    const s = v.self;
    this.#recovery =
      shooter && inRange && s.health && s.health < 20
        ? {
            dimension: v.dimension,
            inRange,
            from: { x: s.position.x, y: s.position.y, z: s.position.z },
            sight: { position: { ...shooter.position } },
            crossingUntil: now + escapeDuration,
            until: now + 30000,
          }
        : undefined;
    this.#retreatTrail.push({
      ...s.position,
      dimension: v.dimension,
      at: now,
      ...(shooter ? { shooter: shooter.id } : {}),
    });
    if (this.#retreatTrail.length > 16) this.#retreatTrail.shift();
  }
  recordContact(
    v: PlayerBodyObservation,
    stillClose: (() => boolean) | undefined,
    now: number,
    pursuer?: BodyVisibleEntity,
  ) {
    const s = v.self;
    this.#lastRetreat = {
      ...s.position,
      at: now,
      ...(pursuer
        ? { contact: { id: pursuer.id, distance: pursuer.distance } }
        : {}),
    };
    this.#recentMelee = stillClose;
  }
}
