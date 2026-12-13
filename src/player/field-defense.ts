import type {
  FieldActionChecks,
  PlayerBody,
  PlayerBodyObservation as View,
  PlayerOperation,
} from "../minecraft/player-body.js";
import type { BodyVisibleEntity as Mob } from "../minecraft/player-body-observation.js";
import type { Worksite } from "../minecraft/worksite.js";
import { sameMinecraftIdentity } from "../domain/minecraft-identity.js";
import { findRetaliationWeaponUpgrade } from "./equipment-upkeep.js";

interface Step {
  operation?: PlayerOperation;
  checks?: FieldActionChecks;
  wait: number;
}
interface Contact {
  id: number;
  live: () => boolean;
  expires: number;
}
const ranged = new Set(["skeleton", "stray", "bogged", "pillager"]);
const food = [
  "cooked_beef",
  "cooked_porkchop",
  "golden_carrot",
  "cooked_mutton",
  "cooked_chicken",
  "bread",
  "baked_potato",
  "cooked_salmon",
  "cooked_cod",
  "apple",
  "carrot",
];
const clear = (cell: string | null) => cell === "air" || cell === "cave_air";
const usableFloor =
  /^(?:grass_block|stone|dirt|coarse_dirt|podzol|gravel|sand|sandstone|andesite|diorite|granite|tuff|deepslate|cobblestone|bricks|stone_bricks|moss_block|netherrack|[a-z_]+_planks)$/;

// Estimate cover using two solid blocks between the candidate and the threat.
// Only the next observation determines whether visibility actually changed.
function behindCover(map: Worksite, mob: Mob, x: number, y: number, z: number) {
  if (Math.abs(mob.position.y - y) > 1) return false;
  const dx = mob.position.x - x,
    dz = mob.position.z - z,
    len = Math.hypot(dx, dz);
  for (let i = 1; i < Math.min(len - 1, 7); i += 0.5) {
    const cx = Math.floor(x + (dx * i) / len),
      cz = Math.floor(z + (dz * i) / len);
    if (
      [y, y + 1].every((h) =>
        usableFloor.test(map.cell({ x: cx, y: h, z: cz }) ?? ""),
      )
    )
      return true;
  }
  return false;
}

// Only consider short, loaded, level corridors. A missing cell isn't a step.
export function retreat(
  view: View,
  map: Worksite,
  mobs: readonly Mob[],
  cover?: Mob,
): PlayerOperation | undefined {
  const p = view.self.position;
  const y = Math.floor(p.y);
  const separation = (x: number, z: number) =>
    Math.min(
      ...mobs.map((m) => Math.hypot(m.position.x - x, m.position.z - z)),
    );
  const initial = separation(p.x, p.z);
  // A short sidestep to cover can be safer than a longer exposed retreat.
  // Keep other contacts and close-range approaches out of this exception.
  const sidestep = cover !== undefined && mobs.length === 1 && initial > 3;
  const minimum = sidestep ? Math.max(2.7, initial - 1) : initial - 0.25;
  let best = sidestep ? minimum : initial + 1;
  let choice: PlayerOperation | undefined;
  for (const [dx, dz] of [
    [0, -1],
    [1, 0],
    [-1, 0],
    [0, 1],
  ] as const) {
    for (let i = 1; i <= 7; i++) {
      const x = Math.floor(p.x) + i * dx,
        z = Math.floor(p.z) + i * dz;
      if (
        !clear(map.cell({ x, y, z })) ||
        !clear(map.cell({ x, y: y + 1, z })) ||
        !usableFloor.test(map.cell({ x, y: y - 1, z }) ?? "")
      )
        break;
      const dist = separation(x + 0.5, z + 0.5);
      if (dist < minimum) break;
      if (cover && !behindCover(map, cover, x + 0.5, y, z + 0.5)) continue;
      if (dist > best) {
        best = dist;
        choice = {
          kind: "move_to",
          position: { x: x + 0.5, y, z: z + 0.5 },
          range: 0.5,
        };
      }
    }
  }
  return choice;
}

export function visibleThreats(v: View, owner: string) {
  const seen = v.perception.nearbyHostiles;
  if (seen?.source !== "client_received_unoccluded_nearby_hostiles") return [];
  return seen.entities
    .filter(
      (m) =>
        !m.isPlayer &&
        m.kind !== "player" &&
        !sameMinecraftIdentity(m.username ?? m.name, owner) &&
        m.position.dimension === v.dimension &&
        m.distance >= 0 &&
        m.distance <= 16 &&
        m.health !== 0,
    )
    .sort((a, b) => a.distance - b.distance);
}

export function outmatched(v: View, mobs: readonly Mob[]) {
  return (
    mobs.some((m) => m.distance <= 8 && m.name === "creeper") ||
    mobs.filter((m) => m.distance <= 7).length >= 2 ||
    ((v.self.health ?? 0) <= 10 && mobs.some((m) => m.distance <= 12))
  );
}

export function shouldInterruptWork(v: View, owner: string) {
  const mobs = visibleThreats(v, owner);
  return (
    outmatched(v, mobs) ||
    mobs.some(
      (m) =>
        (ranged.has(m.name) && m.usingItem === true) ||
        (m.distance <= 4.5 && v.self.equipment["off-hand"]?.name === "shield"),
    )
  );
}

// One decision per observation. No saved pursuit or test-only actions.
export class FieldDefense {
  private recovery = false;
  private recoverUntil = 0;
  private contact: Contact | undefined;
  private moves = 0;
  private craftAfter = 0;
  private guardAfter = 0;
  private strikeAfter = 0;
  private holdUntil = 0;
  private meals = 0;
  private checkedAt = 0;
  private actions = 0;
  private approaches = 0;
  private started = 0;
  private guards = 0;
  private nextRetreat = 0;
  private previous: Mob | undefined;
  private pursued = false;
  private guarding: Contact | undefined;
  private avoiding = false;
  private crowd = false;

  confirmedGuard(id: number, live: () => boolean) {
    this.guarding = { id, live, expires: Date.now() + 6000 };
  }

  next(
    v: View,
    map: Worksite,
    body: PlayerBody,
    owner: string,
    hurt: boolean,
    now = Date.now(),
  ): Step | undefined {
    const { self } = v;
    if (
      self.health === null ||
      self.health <= 0 ||
      self.inLava ||
      self.onFire ||
      self.suffocating ||
      self.sleeping ||
      self.mountedEntityId !== null ||
      self.inWater ||
      v.window
    )
      return;
    const mobs = visibleThreats(v, owner);
    const mob = mobs[0];
    const prior = this.previous;
    this.previous = mob;
    if (!mob || prior?.id !== mob.id) this.pursued = false;
    else if (
      this.recovery &&
      Math.hypot(
        mob.position.x - prior.position.x,
        mob.position.z - prior.position.z,
      ) > 1
    )
      this.pursued = true;
    if (!mob) {
      this.contact = undefined;
      this.guarding = undefined;
      this.actions = 0;
      this.moves = 0;
      this.approaches = 0;
      this.crowd = false;
      this.avoiding = false;
      this.started = 0;
      this.guards = 0;
      if (!this.recovery) return;
    } else if (!this.started) this.started = now;
    const items = self.inventory.filter((i) => i.slot >= 9 && i.slot < 45);
    const has = (name: string) =>
      items.some((i) => i.name === name && i.count > 0 && i.durability !== 0);
    if (
      this.contact &&
      (!this.contact.live() ||
        now > this.contact.expires ||
        mob?.id !== this.contact.id ||
        mobs.length !== 1)
    )
      this.contact = undefined;
    if (
      this.guarding &&
      (!this.guarding.live() ||
        now > this.guarding.expires ||
        mob?.id !== this.guarding.id)
    )
      this.guarding = undefined;
    if (mob && outmatched(v, mobs)) {
      if (self.health <= 10) {
        if (!this.recovery) this.recoverUntil = now + 30000;
        this.recovery = true;
        if (
          !this.contact &&
          mobs.length === 1 &&
          mob.name !== "creeper" &&
          mob.health !== null &&
          body.recentDamageFrom?.(mob.id) &&
          body.trackContact
        ) {
          this.contact = {
            id: mob.id,
            live: body.trackContact(mob.id),
            expires: now + 30000,
          };
        }
      }
      this.holdUntil = now + 1500;
    }
    // Don't turn back to the worksite as soon as the second mob leaves
    // the entry radius. Check separation from every visible pursuer.
    this.crowd =
      mobs.filter((m) => m.distance <= (this.crowd ? 12 : 7)).length >= 2;
    this.avoiding = mobs.some(
      (m) => m.name === "creeper" && m.distance <= (this.avoiding ? 12 : 8),
    );
    // A moving pursuer can close the gap while eating. Keep moving
    // during natural regeneration, then reassess before turning around.
    const mealReady =
      self.food !== null && self.food < 20 && this.meals < 3 && food.some(has);
    const margin = this.pursued && mealReady ? 9 : 5;
    const unsafe =
      ((this.crowd || this.avoiding) &&
        mob !== undefined &&
        mob.distance < 9) ||
      (this.recovery &&
        self.health < 16 &&
        mob !== undefined &&
        mob.distance < margin);
    const withdraw = (cover?: Mob): Step => {
      const limit = this.recovery && this.pursued ? 6 : 3;
      if (this.moves >= limit && now < this.nextRetreat) return { wait: 1500 };
      if (this.moves >= limit) this.moves = 0;
      const operation =
        (cover && retreat(v, map, mobs, cover)) ?? retreat(v, map, mobs);
      if (!operation) return { wait: 800 };
      this.moves++;
      this.nextRetreat = now + 10000;
      return { operation, wait: 150 };
    };
    if (this.crowd || this.avoiding) this.contact = undefined;
    if (unsafe) {
      this.holdUntil = now + 4000;
      return withdraw();
    }
    if (this.recovery) {
      if (self.health < 16) {
        const item = food.find(has);
        if (item && self.food !== null && self.food < 20 && this.meals < 3) {
          this.meals++;
          return { operation: { kind: "consume", item }, wait: 250 };
        }
        if (
          !mob &&
          now > this.holdUntil &&
          (now >= this.recoverUntil ||
            ((!item || this.meals >= 3) && (self.food ?? 0) < 18))
        ) {
          this.recovery = false;
          this.meals = 0;
          return;
        }
        return { wait: 750 };
      }
      this.recovery = false;
      this.meals = 0;
      this.holdUntil = 0;
    }
    if (!mob) return;
    if (this.holdUntil > now) return { wait: 350 };
    if (this.crowd || this.avoiding) return { wait: 750 };
    const shield = self.equipment["off-hand"];
    const held = mob.equipment?.mainHand;
    const far =
      ranged.has(mob.name) &&
      mob.distance > 3 &&
      (held === undefined || held === "bow" || held === "crossbow");
    const canGuard = shield?.name === "shield" && shield.durability !== 0;
    const preparing = far || mob.distance <= 6;
    if (
      preparing &&
      shield === null &&
      has("shield") &&
      now >= this.checkedAt
    ) {
      this.checkedAt = now + 200;
      return {
        operation: { kind: "equip", destination: "off-hand", item: "shield" },
        wait: 150,
      };
    }
    if (
      far &&
      mob.distance > 6 &&
      shield === null &&
      !has("shield") &&
      now >= this.craftAfter &&
      has("iron_ingot") &&
      items.some((i) => i.name.endsWith("_planks") && i.count >= 6)
    ) {
      this.craftAfter = now + 30000;
      return {
        operation: { kind: "craft", item: "shield", count: 1 },
        wait: 150,
      };
    }
    if (far && (!canGuard || this.guarding || this.guards >= 4)) {
      if (this.moves >= 1 && mob.distance > 13) return { wait: 1200 };
      return withdraw(mob);
    }
    if (!preparing && !this.contact) return;
    const upgrade = findRetaliationWeaponUpgrade(v);
    if (!far && upgrade && now >= this.checkedAt) {
      this.checkedAt = now + 1000;
      return {
        operation: {
          kind: "equip",
          destination: "hand",
          item: upgrade.item.name,
        },
        wait: 150,
      };
    }
    const contact = this.contact;
    if (contact && !far && mob.distance > 2.85) {
      if (
        mob.distance > 10 ||
        this.approaches >= 5 ||
        Math.abs(self.position.y - mob.position.y) > 1
      ) {
        this.contact = undefined;
        return { wait: 500 };
      }
      this.approaches++;
      const { x, y, z } = mob.position;
      return {
        operation: { kind: "move_to", position: { x, y, z }, range: 2 },
        wait: 150,
      };
    }
    const close = mob.distance <= 2.95;
    const confirmed = contact ?? this.guarding;
    if (close && confirmed && mob.health !== null && this.actions < 10) {
      if (now < this.strikeAfter) return { wait: 180 };
      this.actions++;
      this.strikeAfter = now + 750;
      return {
        operation: { kind: "attack", entityId: mob.id },
        checks: { sameContact: confirmed.live },
        wait: 400,
      };
    }
    if (
      canGuard &&
      body.trackContact &&
      this.guards < 4 &&
      now >= this.guardAfter &&
      (far ? mob.usingItem !== false || hurt : mob.distance <= 4.5)
    ) {
      this.guards++;
      const ticks = far ? 29 : 26;
      this.guardAfter = now + ticks * 50 + 250;
      return {
        operation: {
          kind: "use",
          target: { kind: "item", offHand: true, holdTicks: ticks },
        },
        checks: {
          guardAgainst: mob.id,
          sameContact: body.trackContact(mob.id),
        },
        wait: 150,
      };
    }
    if (hurt) return;
    if (far && now - this.started > 9500) return withdraw(mob);
    if (
      now - this.started < 9500 &&
      (far || canGuard || upgrade || armedHand(v))
    )
      return { wait: 180 };
    return;
  }
}
function armedHand(v: View) {
  return /_(sword|axe)$/.test(v.self.equipment.hand?.name ?? "");
}
