import { quickPickup } from "./provision-context.js";
import { recoveryHealth } from "../minecraft/food.js";
import { canReceive } from "../minecraft/pickup-space.js";
import type { DecisionChecks } from "./decision.js";
import { cell, galleryFloor } from "./gallery.js";
import { isAir, key, type Point } from "../minecraft/survey.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import type { RoomState } from "./model.js";
import {
  move,
  offLimits,
  type Context,
  type Step,
  type World,
} from "./planning.js";

export type Loss = RoomState["losses"][number];
const distance = (p: Point, q: Point) =>
  Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
export function nearLoss(s: RoomState, p: Point, dimension: string) {
  return s.losses.some(
    (x) =>
      x.dimension === dimension &&
      Date.now() - x.at < 300000 &&
      distance(p, x.site) <= 16,
  );
}

// The same pile is visible to the death, supply and automatic pickup
// planners. Track a stalled approach by water position, not by item id.
const wetMisses = new WeakMap<Loss, Point[]>();
function atWater(w: World, p: Point) {
  const q = cell(p);
  return w.block(q) === "water" || w.block({ ...q, y: q.y - 1 }) === "water";
}
export function noteWetMiss(
  s: RoomState,
  w: World,
  dimension: string,
  from: Point,
  end: Point,
  target: Point,
) {
  const loss = s.losses.find(
    (l) =>
      l.dimension === dimension &&
      Date.now() - l.at < 300000 &&
      distance(l.site, target) <= 8,
  );
  if (
    !loss ||
    distance(from, target) - distance(end, target) > 1 ||
    !atWater(w, target)
  )
    return;
  const misses = wetMisses.get(loss) ?? [];
  if (!misses.some((p) => distance(target, p) <= 1))
    wetMisses.set(loss, [...misses, { ...target }]);
}

export function stalledWetPickup(
  s: RoomState,
  w: World,
  dimension: string,
  from: Point,
  p: Point,
) {
  if (distance(from, p) <= 1.5 && !atWater(w, from)) return false;
  return s.losses.some(
    (loss) =>
      loss.dimension === dimension &&
      Date.now() - loss.at < 300000 &&
      wetMisses.get(loss)?.some((q) => distance(p, q) <= 3) &&
      atWater(w, p),
  );
}

// A submerged item can float at the ceiling of a flooded gallery.
// Check both the item and the column below it before committing a trip.
export function submergedLoss(
  s: RoomState,
  w: World,
  p: Point,
  dimension: string,
  from: Point,
) {
  if (!nearLoss(s, p, dimension)) return false;
  const wet = (dy: number) =>
    w.block({
      x: Math.floor(p.x),
      y: Math.floor(p.y) + dy,
      z: Math.floor(p.z),
    }) === "water";
  if ((wet(0) && (wet(1) || wet(-1))) || (wet(-1) && wet(-2))) return true;
  // Floating drops can move to a shallow edge of the same flooded pit.
  // Keep reachable bank pickups, but do not descend again by changing item.
  if (from.y - p.y <= 1.5 || distance(from, p) <= 2) return false;
  const recent = s.losses.filter(
    (l) => l.dimension === dimension && Date.now() - l.at < 300000,
  );
  return recent.some((loss) => {
    const { site, failed } = loss;
    if (distance(site, p) > 8) return false;
    const repeated = recent.some(
      (other) => other !== loss && distance(other.site, site) <= 16,
    );
    if (!failed && !repeated) return false;
    return (
      wet(0) ||
      wet(-1) ||
      w.block(site) === "water" ||
      w.block({ ...site, y: site.y - 1 }) === "water"
    );
  });
}

// Keep the last approach direction only during the current escape.
// A new observation without a hostile must not extend the timer.
const pursuit = new WeakMap<Loss, number>();
export const lossThreatRange = 12;
function threatened(v: View, p: Point) {
  return !!v.perception.nearbyHostiles?.entities.some(
    (m) =>
      m.health !== 0 &&
      m.position.dimension === v.dimension &&
      (m.distance <= lossThreatRange || distance(m.position, p) <= 8),
  );
}
export function observeLossThreat(s: RoomState, v: View) {
  const now = Date.now();
  for (const loss of s.losses) {
    if (
      loss.dimension !== v.dimension ||
      now - loss.at >= 300000 ||
      distance(v.self.position, loss.site) > 16 ||
      !threatened(v, loss.site)
    )
      continue;
    if ((v.self.health ?? 0) > 0) pursuit.set(loss, now + 6500);
    // The whole pile shares the approach, including food and tools.
    if (loss === s.losses[0]) loss.contested = true;
  }
}

// Reclaiming a stack does not end a pursuit. A new vein can be outside
// the pickup radius while the route to it still crosses the same cave.
export function leavingContestedLoss(s: RoomState, v: View, c: Context) {
  const now = Date.now();
  return s.losses.find(
    (loss) =>
      loss.dimension === v.dimension &&
      now - loss.at < 300000 &&
      loss.carried?.some(
        (name) =>
          ((c.stock[name] ?? 0) > 0 ||
            Object.values(v.self.equipment).some(
              (item) => item?.name === name,
            )) &&
          /^(?:raw_iron|iron_ingot|(?:iron|diamond|netherite)_(?:sword|pickaxe|axe|helmet|chestplate|leggings|boots))$/.test(
            name,
          ),
      ) &&
      distance(c.position, loss.site) <= 24 &&
      ((pursuit.get(loss) ?? 0) > now ||
        (distance(c.position, loss.site) <= 16 && threatened(v, loss.site))),
  );
}

// The approach can take longer than the short pursuit timer. Remember
// only the place we actually chose to leave, not a hidden enemy's location.
// Like pursuit, this belongs to the specific loss, not the entire base.
const departures = new WeakMap<Loss, { from: Point; until: number }>();
export function deferContestedWork(loss: Loss, from: Point, now: number) {
  departures.set(loss, {
    from: { ...from },
    until: Math.min(loss.at + 300000, now + 30000),
  });
}

export function recentlyContestedWork(
  s: RoomState,
  dimension: string,
  p: Point,
  now: number,
) {
  return s.losses.some((loss) => {
    if (loss.dimension !== dimension) return false;
    const departure = departures.get(loss);
    return (
      departure && now < departure.until && distance(p, departure.from) <= 6
    );
  });
}

const recoveryGear =
  /(?:_(?:pickaxe|shovel|axe|sword|hoe|helmet|chestplate|leggings|boots)|^shield|^elytra)$/u;

export function contestedLoss(
  s: RoomState,
  v: View,
  p: Point,
  here: Point = v.self.position,
  health = v.self.health,
  observedItem?: string,
) {
  const now = Date.now();
  // A supply or equipment upgrade can lead back into danger even when
  // the item is unrelated to a recorded death. Keep local gear in reach.
  if (
    health != null &&
    health <= 4 &&
    observedItem &&
    recoveryGear.test(observedItem) &&
    !quickPickup(here, p)
  )
    return true;
  // A confirmed piece of equipment can outlast the five-minute search.
  // Keep the injury check for that trip, without renewing the search or
  // treating a remembered site as evidence of an active threat.
  if (
    health != null &&
    health < recoveryHealth &&
    s.losses.some(
      (loss) =>
        loss.dimension === v.dimension &&
        (health <= 4 || loss.contested === true) &&
        distance(p, loss.site) <= 8 &&
        (now - loss.at < 300000 ||
          (observedItem && recoveryGear.test(observedItem))),
    ) &&
    distance(here, p) > 8
  )
    return true;
  if (!nearLoss(s, p, v.dimension)) return false;
  if (threatened(v, p)) return true;
  return s.losses.some(
    (loss) =>
      loss.dimension === v.dimension &&
      now - loss.at < 300000 &&
      distance(p, loss.site) <= 16 &&
      // A tracked drop below a fought-over ledge does not establish a
      // walkable descent. Reconsider it once within a non-damaging drop.
      // A failed descent applies to the pile, even when another planner
      // wants a different item. Allow recovery once on the lower level.
      ((loss.failed && distance(p, loss.site) <= 8 && here.y - p.y > 1.5) ||
        (loss.contested === true && Math.floor(here.y) - Math.floor(p.y) > 3) ||
        ((pursuit.get(loss) ?? 0) > now &&
          distance(here, p) > 2 &&
          distance(p, loss.site) < distance(here, loss.site))),
  );
}

// Filter once for autonomous work, including repair materials and furnace
// readiness. Other callers still see the original observations.
export function recoveryView(
  s: RoomState,
  w: World,
  c: Context,
  v: View,
  checks: DecisionChecks,
): View {
  const drops = v.perception.nearbyDroppedItems;
  if (!drops?.entities.length) return v;
  const recent = s.losses.some(
    (l) => l.dimension === c.dimension && Date.now() - l.at < 300000,
  );
  const entities = drops.entities.filter((d) => {
    if (!d.droppedItem || d.position.dimension !== c.dimension) return true;
    if (!canReceive(v.self.inventory, d.droppedItem.name)) {
      checks.add("収納", "拾得に必要な空き枠なし");
      return false;
    }
    if (!recent && c.health >= recoveryHealth) return true;
    if (recent && stalledWetPickup(s, w, c.dimension, c.position, d.position)) {
      checks.add("回収", "同じ水際で拾得も接近も進まず別の場所を優先");
      return false;
    }
    if (recent && submergedLoss(s, w, d.position, c.dimension, c.position)) {
      checks.add("回収", "死亡地点の水没品を見送り");
      return false;
    }
    if (
      contestedLoss(s, v, d.position, c.position, c.health, d.droppedItem.name)
    ) {
      checks.add(
        "回収",
        "敵・追跡・接近失敗・高低差・負傷時の距離を考慮して拾得を見送り",
      );
      return false;
    }
    return true;
  });
  return entities.length === drops.entities.length
    ? v
    : {
        ...v,
        perception: {
          ...v.perception,
          nearbyDroppedItems: { ...drops, entities },
        },
      };
}

// Drops near a death are candidates, not proof of ownership. Compare replacement
// cost and current shortages against the exposure of a return trip.
function value(
  name: string,
  count: number,
  owned: string[],
  food: readonly string[],
  stock: Context["stock"],
) {
  const gear =
    /^(netherite|diamond|iron)_(pickaxe|axe|sword|shovel|hoe|helmet|chestplate|leggings|boots)$/u.exec(
      name,
    );
  if (gear?.[1] && gear[2]) {
    const tiers = ["iron", "diamond", "netherite"];
    const rank = tiers.indexOf(gear[1]);
    const duplicate = tiers
      .slice(rank)
      .some((t) => owned.includes(`${t}_${gear[2]}`));
    return duplicate ? (rank ? 24 : 5) : ([35, 52, 64][rank] ?? 0);
  }
  if (
    /^(elytra|totem_of_undying|diamond|netherite_ingot|ancient_debris|shulker_box|[a-z_]+_shulker_box)$/u.test(
      name,
    )
  )
    return 60;
  if (name === "shield" && !owned.includes(name)) return 22;
  if (name === "iron_ingot" || name === "raw_iron")
    return Math.min(44, 8 + count * 5);
  if (food.includes(name) && !food.some((n) => owned.includes(n)))
    return Math.min(22, 7 + count * 3);
  if (name.endsWith("_log") && !stock[name]) return Math.min(8, count * 2);
  return 0;
}
// Use a short run of connected treads, not a projection through the floor.
// The body still decides the actual route. Reobserve after every leg.
function descent(
  w: World,
  from: Point,
  target: Point,
  zones: RoomState["zones"],
) {
  const start = cell(from);
  if (start.y - Math.floor(target.y) < 2 || distance(from, target) > 16) return;
  const open = (p: Point) => isAir(w.block(p) ?? "") && !offLimits(p, zones);
  let frontier = [start],
    best: Point | undefined,
    remaining = distance(start, target);
  for (
    let depth = 1;
    depth <= 3 && frontier.length && start.y - depth >= Math.floor(target.y);
    depth++
  ) {
    const next = new Map<string, Point>();
    for (const at of frontier) {
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const tread = { x: at.x + dx, y: at.y - 1, z: at.z + dz };
        const support = w.block({ ...tread, y: tread.y - 1 });
        if (
          !support ||
          !(galleryFloor(support) || support === "bedrock") ||
          !open(tread) ||
          !open({ ...tread, y: at.y }) ||
          !open({ ...tread, y: at.y + 1 })
        )
          continue;
        next.set(key(tread), tread);
        const left = distance(tread, target);
        if (left < remaining) {
          remaining = left;
          best = tread;
        }
      }
    }
    frontier = [...next.values()];
  }
  return best;
}

export interface Recovery extends Step {
  loss: Loss;
  pickupAt?: Point;
  pickupName?: string;
}

// A failed trip still rules out walking back to the death site. Only a
// player who actually reached the pile can check the remaining gear locally.
// Entity ids are valid only in this connection.
const reached = new WeakMap<Loss, { from: Point; missed: number }>();
export function failedRecoveryPickup(
  loss: Loss,
  c: Context,
  target: Point,
  id: number,
) {
  if (
    !loss.failed &&
    loss.dimension === c.dimension &&
    c.health > 0 &&
    distance(c.position, target) <= 3 &&
    distance(c.position, loss.site) <= 5 &&
    Math.floor(c.position.y) === Math.floor(target.y)
  )
    reached.set(loss, { from: { ...c.position }, missed: id });
  else reached.delete(loss);
}

function reachableGear(
  w: World,
  c: Context,
  p: Point,
  zones: RoomState["zones"],
) {
  if (
    distance(c.position, p) > 4 ||
    Math.floor(p.y) !== Math.floor(c.position.y) ||
    w.safeApproach?.(p) === false
  )
    return false;
  const steps = Math.ceil(distance(c.position, p) * 4);
  for (let i = 0; i <= steps; i++) {
    const ratio = steps ? i / steps : 0;
    const q = cell({
      x: c.position.x + (p.x - c.position.x) * ratio,
      y: p.y,
      z: c.position.z + (p.z - c.position.z) * ratio,
    });
    const head = { ...q, y: q.y + 1 };
    const below = w.block({ ...q, y: q.y - 1 }) ?? "";
    if (
      offLimits(q, zones) ||
      offLimits(head, zones) ||
      !isAir(w.block(q) ?? "") ||
      !isAir(w.block(head) ?? "") ||
      (!galleryFloor(below) &&
        !/^(grass_block|dirt|bedrock|iron_block|[a-z_]+_planks)$/u.test(below))
    )
      return false;
  }
  return true;
}
export function recovery(
  s: RoomState,
  w: World,
  c: Context,
  v: View,
  food: readonly string[],
  unsafe: (p: Point) => boolean,
): Recovery | undefined {
  if (c.health <= 0 || !s.losses.length) return;
  const now = Date.now(),
    zones = s.zones.filter((z) => z.dimension === c.dimension);
  const owned = [
    ...Object.keys(c.stock).filter((k) => c.stock[k]),
    ...Object.values(v.self.equipment).flatMap((i) => (i ? [i.name] : [])),
  ];
  for (const loss of s.losses) {
    const arrival = reached.get(loss);
    if (
      arrival &&
      (loss.dimension !== c.dimension ||
        distance(c.position, arrival.from) > 4 ||
        threatened(v, loss.site) ||
        (pursuit.get(loss) ?? 0) > now ||
        c.health < recoveryHealth ||
        v.self.inWater ||
        v.self.inLava ||
        v.self.onFire)
    )
      reached.delete(loss);
  }
  let best: Recovery | undefined,
    high = -Infinity;
  for (const e of v.perception.nearbyDroppedItems?.entities ?? []) {
    const item = e.droppedItem,
      p = e.position;
    if (
      !item ||
      p.dimension !== c.dimension ||
      !Number.isFinite(e.distance) ||
      e.distance > 64
    )
      continue;
    const losses = s.losses.filter(
      (x) =>
        x.dimension === c.dimension &&
        now - x.at < 300000 &&
        distance(p, x.site) <= 16,
    );
    const loss = losses[0];
    if (!loss || distance(p, loss.site) > 8) continue;
    if (loss.failed) {
      const arrival = reached.get(loss);
      if (
        !arrival ||
        e.id === arrival.missed ||
        distance(arrival.from, p) > 4 ||
        !loss.carried?.includes(item.name) ||
        owned.includes(item.name) ||
        !recoveryGear.test(item.name) ||
        !reachableGear(w, c, p, zones)
      )
        continue;
    }
    const age = now - loss.at;
    if (age < 8000 || age > 270000 || age + e.distance * 550 > 280000) continue;
    const worth = value(item.name, item.count, owned, food, c.stock);
    // Do not walk to a blind coordinate. Only extend the pickup radius
    // for a valuable missing item observed alive AND after respawn.
    const personal =
      worth >= 52 &&
      loss.carried?.includes(item.name) &&
      !owned.includes(item.name);
    if (e.distance > 48 && (!personal || age > 225000)) continue;
    if (worth + (personal ? 28 : 0) <= e.distance) continue;
    const score =
      worth +
      (personal ? 28 : 0) -
      e.distance -
      ((20 - c.health) * e.distance) / 32 -
      (losses.length > 1 ? 16 : 0) -
      (unsafe(p) || w.safeApproach?.(p) === false ? 12 : 0);
    if (
      score <= high ||
      offLimits(
        { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) },
        zones,
      )
    )
      continue;
    high = score;
    const landing = descent(w, c.position, p, zones);
    const phase = "死亡地点から回収・" + item.name;
    best = landing
      ? { ...move(landing, phase, 0.65), loss }
      : {
          loss,
          phase,
          pickupAt: { ...p },
          pickupName: item.name,
          op: { kind: "collect_item", entityId: e.id },
        };
  }
  if (best) return best;
  // Revisit a recent iron haul even when respawn is outside entity
  // tracking range. Only a live drop can authorize an actual pickup.
  const loss = s.losses[0];
  if (
    !loss ||
    loss.failed ||
    loss.contested ||
    c.health <= 10 ||
    contestedLoss(s, v, loss.site, c.position, c.health) ||
    s.losses.some(
      (other) =>
        other !== loss &&
        other.dimension === loss.dimension &&
        now - other.at < 300000 &&
        distance(other.site, loss.site) <= 16,
    ) ||
    loss.dimension !== c.dimension ||
    !loss.carried?.includes("raw_iron") ||
    c.stock.raw_iron ||
    now - loss.at < 8000 ||
    now - loss.at > 260000 ||
    distance(c.position, loss.site) <= 5 ||
    offLimits(loss.site, zones) ||
    submergedLoss(s, w, loss.site, c.dimension, c.position) ||
    w.block(loss.site) === "lava"
  )
    return;
  return { ...move(loss.site, "採鉄中に失った原石を探しに戻る", 4), loss };
}
