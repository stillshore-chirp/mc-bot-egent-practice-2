import type { BodyBlockCoordinates } from "../minecraft/player-body-observation.js";
import { routineFood } from "../minecraft/food.js";
import type {
  FieldActionChecks,
  PlayerBody,
  PlayerBodyObservation as View,
  PlayerOperation,
  PlayerOperationResult,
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
  /^(?:grass_block|magma_block|iron_block|stone|dirt|coarse_dirt|podzol|gravel|sand|sandstone|andesite|diorite|granite|tuff|deepslate|cobblestone|bricks|stone_bricks|moss_block|netherrack|[a-z_]+_planks)$/;

// A second falling block can close the hole faster than we can start
// another action. Only step directly out of the occupied column.
export function burialExit(
  view: View,
  head: BodyBlockCoordinates,
  map: Worksite,
  permitted: (p: BodyBlockCoordinates) => boolean,
  failed: readonly { x: number; z: number }[],
) {
  const p = view.self.position;
  const y = Math.floor(p.y);
  const x = Math.floor(p.x),
    z = Math.floor(p.z);
  return [
    { x: x - 1, y, z },
    { x: x + 1, y, z },
    { x, y, z: z - 1 },
    { x, y, z: z + 1 },
  ]
    .filter((q) => {
      const below = map.cell({ ...q, y: y - 1 });
      return (
        (q.x !== head.x || q.z !== head.z) &&
        !failed.some((f) => f.x === q.x && f.z === q.z) &&
        below !== "magma_block" &&
        usableFloor.test(below ?? "") &&
        clear(map.cell(q)) &&
        clear(map.cell({ ...q, y: y + 1 })) &&
        permitted(q)
      );
    })
    .sort(
      (a, b) =>
        Math.hypot(a.x + 0.5 - p.x, a.z + 0.5 - p.z) -
        Math.hypot(b.x + 0.5 - p.x, b.z + 0.5 - p.z),
    )[0];
}

// Estimate cover using two solid blocks between the candidate and the threat.
// Only the next observation determines whether visibility actually changed.
function behindCover(
  map: Worksite,
  mob: Pick<Mob, "position">,
  x: number,
  y: number,
  z: number,
) {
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

export function coveredFieldLeg(
  v: View,
  map: Worksite,
  sight: Pick<Mob, "position">,
  goal: BodyBlockCoordinates,
  permitted: (step: PlayerOperation) => boolean,
) {
  const p = v.self.position,
    y = Math.floor(p.y);
  const threat = sight.position;
  if (
    Math.abs(threat.y - y) > 1 ||
    (goal.x - p.x) * (threat.x - p.x) + (goal.z - p.z) * (threat.z - p.z) <= 0
  )
    return;
  let best: PlayerOperation | undefined;
  let distance = Math.hypot(goal.x - p.x, goal.z - p.z) - 1;
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    if ((goal.x - p.x) * dx + (goal.z - p.z) * dz <= 0) continue;
    for (let n = 1; n <= 6; n++) {
      const x = Math.floor(p.x) + dx * n,
        z = Math.floor(p.z) + dz * n;
      const position = { x: x + 0.5, y, z: z + 0.5 };
      const step = { kind: "move_to", position, range: 0.5 } as const;
      const ground = map.cell({ x, y: y - 1, z });
      if (
        !permitted(step) ||
        !clear(map.cell({ x, y, z })) ||
        !clear(map.cell({ x, y: y + 1, z })) ||
        !usableFloor.test(ground ?? "") ||
        ground === "magma_block" ||
        !behindCover(map, sight, position.x, y, position.z)
      )
        break;
      const remaining = Math.hypot(goal.x - position.x, goal.z - position.z);
      if (remaining < distance) {
        best = step;
        distance = remaining;
      }
    }
  }
  // Do not claim arrival at the crop. Recheck the contact after a short
  // interval, even when no covered advance is possible.
  if (best) return best;
  // A distant contact on open ground does not warrant waiting in place.
  if (behindCover(map, sight, p.x, y, p.z)) return "recheck";
}

// Only consider short, loaded, level corridors. A missing cell isn't a step.
export function retreat(
  view: View,
  map: Worksite,
  mobs: readonly Mob[],
  cover?: Mob,
  breakContact = false,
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
  const minimum =
    sidestep && !breakContact ? Math.max(2.7, initial - 1) : initial - 0.25;
  const required = sidestep || (breakContact && cover) ? minimum : initial + 1;
  let best = -Infinity;
  let choice: PlayerOperation | undefined;
  for (const [dx, dz] of [
    [0, -1],
    [1, 0],
    [-1, 0],
    [0, 1],
  ] as const) {
    let risk = 0;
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
      if (map.cell({ x, y: y - 1, z }) === "magma_block") risk += 8;
      if (cover && !behindCover(map, cover, x + 0.5, y, z + 0.5)) continue;
      // After the initial retreat, another exposed step is useful only
      // when it can clear the observation radius (including arrival slack).
      if (
        breakContact &&
        dist <= 16.5 &&
        (!cover ||
          mobs.some(
            (other) =>
              other !== cover &&
              Math.hypot(
                other.position.x - x - 0.5,
                other.position.z - z - 0.5,
              ) <= 16.5 &&
              !behindCover(map, other, x + 0.5, y, z + 0.5),
          ))
      )
        continue;
      if (dist > required && dist - risk > best) {
        best = dist - risk;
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

// Only use a confirmed trident for a pre-emptive escape. An unarmed
// drowned, or an incomplete equipment sample, is not a ranged contact.
function carriesTrident(mob: Mob) {
  return mob.name === "drowned" && mob.equipment?.mainHand === "trident";
}

export function canShoot(mob: Mob) {
  const held = mob.equipment?.mainHand;
  return (
    ranged.has(mob.name) &&
    (held === undefined || held === "bow" || held === "crossbow")
  );
}

function rangedMealThreat(m: Mob) {
  return (
    canShoot(m) ||
    (m.name === "witch" && m.distance <= 14) ||
    (m.name === "drowned" &&
      (m.equipment?.mainHand === undefined ||
        m.equipment.mainHand === "trident"))
  );
}

// The nearest mob alone does not tell us whether a stationary meal is
// safe. An archer behind a slower pursuer can still interrupt eating.
export function mealThreat(mobs: readonly Mob[]) {
  return (
    mobs.find(rangedMealThreat) ??
    mobs.find((m) => m.distance < (m.name === "creeper" ? 9 : 5))
  );
}

// A head-high block is enough to interrupt the approach through a narrow
// mine. Aim at a visible side support so the first placement breaks sight.
export function blastCover(
  v: View,
  map: Worksite,
  mobs: readonly Mob[],
  supplies: Parameters<typeof mealCover>[3],
) {
  const mob = blastThreat(mobs);
  const p = v.self.position;
  if (
    !mob ||
    mobs.length !== 1 ||
    mob.distance < 3.5 ||
    Math.abs(mob.position.y - p.y) > 0.5
  )
    return;
  const dx = mob.position.x - p.x,
    dz = mob.position.z - p.z;
  const d = Math.hypot(dx, dz);
  if (d < 3.5) return;
  const head = {
    x: Math.floor(p.x + (2 * dx) / d),
    y: Math.floor(p.y) + 1,
    z: Math.floor(p.z + (2 * dz) / d),
  };
  if (!clear(map.cell(head))) return;
  const base = { ...head, y: head.y - 1 };
  const acrossX = Math.abs(dx) > Math.abs(dz);
  let ledge = false;
  for (const sign of [-1, 1]) {
    const side = {
      ...head,
      x: head.x + (acrossX ? 0 : sign),
      z: head.z + (acrossX ? sign : 0),
    };
    if (usableFloor.test(map.cell(side) ?? "")) continue;
    // A sheer drop also confines the approach, but cannot support
    // a side placement. Reject shallow dips, open floors and unknown cells.
    if (![0, 1, 2, 3].every((d) => clear(map.cell({ ...side, y: side.y - d }))))
      return;
    ledge = true;
  }
  if (ledge) return floorScreen(map, base, supplies);
  if (!clear(map.cell(base))) return;
  const item = [
    "cobblestone",
    "cobbled_deepslate",
    "andesite",
    "diorite",
    "granite",
  ].find(
    (name) =>
      supplies.stock(name) > 0 &&
      supplies.equip(name) &&
      supplies.place(head, name),
  );
  if (item)
    return {
      kind: "place",
      position: head,
      item,
      face: acrossX ? "north" : "west",
    } as const;
}

// If the next meal would be exposed in a dead end, screen the observed
// line of fire. Build from the floor up and reconsider after each block.
export function mealCover(
  v: View,
  map: Worksite,
  mobs: readonly Mob[],
  supplies: {
    stock(item: string): number;
    equip(item: string): boolean;
    place(point: { x: number; y: number; z: number }, item: string): boolean;
  },
) {
  const p = v.self.position;
  const shooter = mealThreat(mobs);
  if (
    !shooter ||
    !canShoot(shooter) ||
    mobs.some((m) => m.distance < 4 || (m !== shooter && canShoot(m))) ||
    blastThreat(mobs) ||
    Math.abs(shooter.position.y - p.y) > 1
  )
    return;
  const dx = shooter.position.x - p.x,
    dz = shooter.position.z - p.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 4) return;
  const base = {
    x: Math.floor(p.x + (2 * dx) / distance),
    y: Math.floor(p.y),
    z: Math.floor(p.z + (2 * dz) / distance),
  };
  return floorScreen(map, base, supplies);
}

function floorScreen(
  map: Worksite,
  base: BodyBlockCoordinates,
  supplies: Parameters<typeof mealCover>[3],
) {
  const top = { ...base, y: base.y + 1 };
  const bottom = map.cell(base);
  if (
    !clear(map.cell(top)) ||
    !usableFloor.test(map.cell({ ...base, y: base.y - 1 }) ?? "")
  )
    return;
  const needBase = clear(bottom);
  if (!needBase && !usableFloor.test(bottom ?? "")) return;
  const item = [
    "cobblestone",
    "cobbled_deepslate",
    "andesite",
    "diorite",
    "granite",
  ].find(
    (name) =>
      supplies.stock(name) >= (needBase ? 2 : 1) &&
      supplies.equip(name) &&
      supplies.place(top, name) &&
      (!needBase || supplies.place(base, name)),
  );
  if (item)
    return {
      kind: "place",
      item,
      position: needBase ? base : top,
      face: "up",
    } as const;
}

// Search a small, loaded neighbourhood. A bed against a wall often requires
// a lateral step or a turn before separation improves. Never extrapolate
// from a missing floor. Keep a verified two-block descent in reserve
// if a blast threat would otherwise pin us to the same block.
export function escapeRoute(
  view: View,
  map: Worksite,
  hazards: readonly { x: number; z: number }[],
  allowed: (p: { x: number; y: number; z: number }) => boolean,
  avoid: readonly { x: number; z: number }[] = [],
  home?: { x: number; z: number },
  fatal?: { x: number; z: number },
  preserveClearance?: (gap: number) => void,
  spawnPursuit = false,
  underFire = false,
  previous?: { x: number; z: number },
  trail: readonly { x: number; y: number; z: number }[] = [],
  following = false,
): PlayerOperation | undefined {
  if (!hazards.length) return;
  const p = view.self.position;
  const nodes = [
    {
      x: Math.floor(p.x),
      y: Math.floor(p.y + 0.08),
      z: Math.floor(p.z),
      steps: 0,
      risk: 0,
      closest: Infinity,
      blastSafe: true,
      descended: false,
    },
  ];
  const separation = (x: number, z: number) =>
    Math.min(...hazards.map((m) => Math.hypot(m.x - x, m.z - z)));
  const start = separation(p.x, p.z);
  // A loop can span several successful legs. Discount the bearing, not
  // just a particular endpoint, so a shorter step is not a way around it.
  const recent = trail.flatMap((t) => {
    const dx = t.x - p.x,
      dz = t.z - p.z,
      d = Math.hypot(dx, dz);
    return d >= 3 && d <= 9 ? [{ x: dx / d, z: dz / d, y: t.y }] : [];
  });
  // A short hop can lead straight back into a pocket. Discount only
  // the recent landing itself, not a longer route through that cell.
  const last = trail.at(-1);
  const pocket =
    last && Math.hypot(last.x - p.x, last.z - p.z) < 3 ? last : undefined;
  const bedLevel = Math.floor(p.y);
  const onBed =
    Math.abs(p.y - bedLevel - 0.5625) < 0.08 &&
    map
      .cell({ x: Math.floor(p.x), y: bedLevel, z: Math.floor(p.z) })
      ?.endsWith("_bed");
  let offBed: PlayerOperation | undefined;
  let offScore = -Infinity;
  // Only a confirmed contact qualifies for trading distance for cover.
  const contacts = (view.perception.nearbyHostiles?.entities ?? []).filter(
    (m) =>
      !m.isPlayer &&
      m.kind !== "player" &&
      m.health !== 0 &&
      m.position.dimension === view.dimension &&
      hazards.some((h) => h.x === m.position.x && h.z === m.position.z),
  );
  const shooters = contacts.filter(
    (m) => ranged.has(m.name) || carriesTrident(m),
  );
  // A pursuer can cover about four blocks during a seven-step leg.
  // Budget that distance before turning home across a blast threat or
  // advancing melee contacts. Keep the ordinary exits available.
  const blastPursuit = !!home && contacts.some((m) => m.name === "creeper");
  const allowForAdvance =
    !!home &&
    (blastPursuit ||
      following ||
      (!shooters.length &&
        view.perception.nearbyHostiles?.source ===
          "client_received_unoccluded_nearby_hostiles" &&
        contacts.filter(
          (m) => meleeGroup.has(m.name) && Math.abs(m.position.y - p.y) <= 2,
        ).length >= 2 &&
        exposedToMelee(view)));
  // An exposed exit can increase distance for several legs without
  // creating time to eat. Trade that extra distance only against observed
  // shooters, never against another pursuer or an unknown source of damage.
  const rangedOnly =
    view.perception.nearbyHostiles?.source ===
      "client_received_unoccluded_nearby_hostiles" &&
    shooters.some((m) => canShoot(m) || carriesTrident(m)) &&
    hazards.every((h) =>
      shooters.some((m) => m.position.x === h.x && m.position.z === h.z),
    );
  // A potion is not an arrow. Only share the alternative to a short
  // hop, not bow defence, meal cover or the option to cross open ground.
  const single = contacts.length === 1 ? contacts[0] : undefined;
  const loneThrower =
    view.perception.nearbyHostiles?.source ===
      "client_received_unoccluded_nearby_hostiles" &&
    single &&
    potionThreat(single) &&
    hazards.every((h) => h.x === single.position.x && h.z === single.position.z)
      ? single
      : undefined;
  const avoidShortHop = rangedOnly || !!loneThrower;
  // A wounded forager cannot afford to wait for the first hit, even
  // when no food is in hand. Keep an open exit if cover is unavailable.
  const seekTridentCover =
    rangedOnly && badlyHurt(view) && shooters.some(carriesTrident);
  const seekMealCover =
    rangedOnly &&
    (view.self.health ?? 20) < 20 &&
    (view.self.food ?? 20) < 20 &&
    view.self.inventory.some((i) => i.count > 0 && routineFood(i.name));
  const minimumGap = Math.min(8, start - 0.25);
  // In a concave bank even the first sideways step can cost one block.
  // Only consider that trade after a hit with a visible ranged threat.
  // The same witch can occur in both the contact and hazard lists.
  const crossing =
    underFire &&
    view.perception.nearbyHostiles?.source ===
      "client_received_unoccluded_nearby_hostiles" &&
    start >= 6 &&
    start <= 12 &&
    contacts.find(
      (m) =>
        (canShoot(m) ||
          (m.name === "witch" &&
            contacts.length === 1 &&
            hazards.every(
              (h) => h.x === m.position.x && h.z === m.position.z,
            ))) &&
        Math.abs(m.position.y - p.y) <= 1 &&
        Math.hypot(m.position.x - p.x, m.position.z - p.z) <= start + 0.5,
    );
  const cornerGap = Math.max(5, start - 1.35);
  let turn: PlayerOperation | undefined;
  let turnScore = -Infinity;
  let shelter: PlayerOperation | undefined;
  let shelterScore = -Infinity;
  let shelterReverses = false;
  const seen = new Map<string, number>();
  const air = (name: string | null) =>
    clear(name) ||
    // Walking through ordinary crops needs no digging. Support, headroom
    // and permission are still checked for every step of the escape.
    /^(wheat|carrots|potatoes|beetroots)$/u.test(name ?? "") ||
    /^(short_grass|tall_grass|fern|wildflowers|leaf_litter|pink_petals|torch|wall_torch|snow|dandelion|poppy|[a-z_]+_torch)$/u.test(
      name ?? "",
    );
  let best = -Infinity;
  interface Route {
    step: PlayerOperation;
    blastSafe: boolean;
  }
  let result: Route | undefined;
  const blasts = contacts
    .filter((m) => m.name === "creeper" && m.distance <= blastWatchRadius)
    .map(({ position: h }) => ({
      ...h,
      gap: Math.hypot(h.x - p.x, h.z - p.z),
    }));
  let potionCover: PlayerOperation | undefined;
  let potionScore = -Infinity;
  let clearExit: PlayerOperation | undefined;
  let clearScore = -Infinity;
  let lowerExit: PlayerOperation | undefined;
  let lowerScore = -Infinity;
  // A succession of locally optimal exits can lead ever farther into the
  // wilderness. Keep the original exit as a fallback even during a chase.
  // Only an observed shooter already present in the caller's threat set
  // can favour cover. Unknown cells do not prove a wall.
  const distance = home ? Math.hypot(home.x - p.x, home.z - p.z) : 0;
  // A wounded runner must not lead a melee pursuit through the shelter.
  // Keep room to turn until contact breaks, then ordinary work takes over.
  // A runner can have ample clearance behind them and still draw a
  // creeper into a dead end at home. Prefer a wide arc outside the entrance.
  // Let the runner start a turn with a close enemy on the flank.
  // Once clear or coming from farther out, leave room for a full turn
  // and four blocks of pursuit beyond the contact radius.
  const buffer = blastPursuit
    ? start >= 9 || distance > 20
      ? 27
      : 20
    : spawnPursuit && !shooters.length && (view.self.health ?? 20) < 16
      ? 16
      : 0;
  let breakaway: Route | undefined;
  let breakawayScore = -Infinity;
  let returnExit: Route | undefined;
  let returnScore = -Infinity;
  let flank: Route | undefined;
  let flankScore = -Infinity;
  const exit = (x: number, y: number, z: number): PlayerOperation => ({
    kind: "move_to",
    position: { x: x + 0.5, y, z: z + 0.5 },
    range: 0.5,
  });
  for (const n of nodes) {
    if (n.steps >= 7) continue;
    for (const [dx, dz] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ] as const) {
      const x = n.x + dx,
        z = n.z + dz;
      const levels = [n.y, n.y + 1, n.y - 1];
      if (blasts.length && !n.descended) levels.push(n.y - 2);
      for (const y of levels) {
        const cell = (h: number) => map.cell({ x, y: h, z });
        const foot = cell(y);
        const head = cell(y + 1);
        const door =
          foot?.endsWith("_door") && foot !== "iron_door" && head === foot;
        // A mattress is a partial-height transit surface, never a landing.
        // Only traverse a row when already on it, with clearance above.
        const mattress =
          onBed &&
          y === bedLevel &&
          y === n.y &&
          foot?.endsWith("_bed") &&
          air(head) &&
          air(cell(y + 2));
        if (
          !(door || mattress || (air(foot) && air(head))) ||
          !allowed({ x, y, z })
        )
          continue;
        const base = cell(y - 1);
        if (
          !usableFloor.test(base ?? "") &&
          !/^(?:dirt_path|farmland|polished_andesite|[a-z_]+_(?:bricks|concrete|terracotta|wool|tiles)|smooth_stone|cobbled_deepslate)$/u.test(
            base ?? "",
          )
        )
          continue;
        const drop = n.y - y === 2;
        // NavigationMovements can descend two blocks onto a full floor.
        // Check clearance and permission throughout the descent.
        if (
          drop &&
          (base === "magma_block" ||
            base === "dirt_path" ||
            base === "farmland" ||
            !clear(foot) ||
            !clear(head) ||
            !clear(cell(n.y)) ||
            !clear(cell(n.y + 1)) ||
            ![y + 1, n.y, n.y + 1].every((h) => allowed({ x, y: h, z })))
        )
          continue;
        if (y > n.y && !air(map.cell({ x: n.x, y: y + 1, z: n.z }))) continue;
        if (y < n.y && !air(cell(n.y + 1))) continue;
        const gap = separation(x + 0.5, z + 0.5);
        const closest = Math.min(n.closest, gap);
        // A closer zombie can mask a shrinking gap to a creeper in
        // the shared minimum. Only promote exits clear of each blast.
        const blastSafe =
          n.blastSafe &&
          blasts.every(
            (h) => Math.hypot(x + 0.5 - h.x, z + 0.5 - h.z) >= h.gap,
          );
        const descended = n.descended || drop;
        if (descended && (!blastSafe || closest < minimumGap)) continue;
        const id = [
          descended,
          x,
          y,
          z,
          (!!home || shooters.length > 0 || !!loneThrower) &&
            closest >= minimumGap,
          !!crossing && closest >= cornerGap,
          blastSafe,
        ].join(",");
        const risk =
          n.risk +
          (base === "magma_block" ? 8 : 0) +
          Math.max(0, Math.min(2, start) - gap) * 2 +
          (door ? 0.3 : 0) +
          Math.abs(y - n.y) * 0.15;
        if ((seen.get(id) ?? Infinity) <= risk) break;
        seen.set(id, risk);
        nodes.push({
          x,
          y,
          z,
          risk,
          closest,
          blastSafe,
          descended,
          steps: n.steps + 1,
        });
        if (
          door ||
          mattress ||
          avoid.some((t) => Math.hypot(t.x - x - 0.5, t.z - z - 0.5) < 1.8)
        )
          break;
        // A small difference in endpoint still leads down the same corridor.
        // Discount that bearing on a rapid respawn; keep it as a last exit.
        const ux = x + 0.5 - p.x,
          uz = z + 0.5 - p.z;
        const repeats =
          fatal &&
          ux * (fatal.x - p.x) + uz * (fatal.z - p.z) >
            0.75 *
              Math.hypot(ux, uz) *
              Math.hypot(fatal.x - p.x, fatal.z - p.z);
        // A pursuer can disappear behind a corner for one observation.
        // Prefer a lateral escape to retracing the last leg, but retain
        // the reverse route if it is the only one that increases distance.
        const reversal =
          previous &&
          Math.hypot(ux, uz) > 0 &&
          ux * (previous.x - p.x) + uz * (previous.z - p.z) >
            0.75 *
              Math.hypot(ux, uz) *
              Math.hypot(previous.x - p.x, previous.z - p.z);
        const retracing = recent.some(
          (t) =>
            Math.abs(t.y - y) < 2 &&
            ux * t.x + uz * t.z > 0.9 * Math.hypot(ux, uz),
        );
        const backIntoPocket =
          pocket &&
          Math.abs(pocket.y - y) < 1.5 &&
          Math.hypot(x + 0.5 - pocket.x, z + 0.5 - pocket.z) < 0.75;
        const score =
          gap -
          risk -
          0.08 * n.steps -
          (repeats ? 4 : 0) -
          (reversal ? 4 : 0) -
          (retracing || backIntoPocket ? 1.5 : 0);
        if (descended) {
          if (
            gap > start + 0.4 &&
            Math.hypot(ux, uz) >= 1.5 &&
            risk <= 0.6 &&
            score > lowerScore
          ) {
            lowerScore = score;
            lowerExit = exit(x, y, z);
          }
          break;
        }
        if (
          crossing &&
          n.steps < 6 &&
          risk <= 0.45 &&
          closest >= cornerGap &&
          Math.hypot(ux, uz) >= 2 &&
          Math.abs(
            ux * (crossing.position.z - p.z) - uz * (crossing.position.x - p.x),
          ) >=
            1.8 *
              Math.hypot(crossing.position.x - p.x, crossing.position.z - p.z)
        ) {
          // A splash can land beside the player. Trade distance against a
          // lone witch only to get behind a solid wall, never in open air.
          const screened =
            crossing.name === "witch"
              ? behindCover(map, crossing, x + 0.5, y, z + 0.5)
              : shooters.every((m) => behindCover(map, m, x + 0.5, y, z + 0.5));
          // No prolonged exchange in the open. A single evasive crossing
          // is only an option during incoming fire, never for patrol.
          const value = score + (screened ? 8 : 0);
          if (
            (screened || (shooters.length === 1 && gap >= start - 1)) &&
            value > turnScore
          ) {
            turn = exit(x, y, z);
            turnScore = value;
          }
        }
        // When all exits cost a little distance, leave the exposed bed
        // via clear floor instead of repeating scans under incoming fire.
        if (
          onBed &&
          (spawnPursuit || underFire) &&
          y === bedLevel &&
          n.steps < 5 &&
          closest >= Math.max(2.6, start - 1.5) &&
          Math.hypot(ux, uz) >= 1.5 &&
          score > offScore
        ) {
          offBed = exit(x, y, z);
          offScore = score;
        }
        // Keep a covered exit even if a longer, exposed route is open.
        // An exposed short hop can also need it without food in hand.
        if (
          (rangedOnly || gap <= start + 0.4) &&
          shooters.length &&
          start >= 5 &&
          closest >= minimumGap &&
          gap >= start - 0.25 &&
          risk <= 0.6 &&
          Math.hypot(ux, uz) >= 1.5 &&
          (rangedOnly && !!reversal !== shelterReverses && shelter
            ? shelterReverses
            : score > shelterScore) &&
          shooters.every((m) => behindCover(map, m, x + 0.5, y, z + 0.5))
        ) {
          shelter = exit(x, y, z);
          shelterScore = score;
          shelterReverses = !!reversal;
        }
        if (gap > start + 0.4) {
          if (score > best) {
            best = score;
            result = { step: exit(x, y, z), blastSafe };
          }
          // At the edge of a block, centring in place can outscore a
          // side exit after a recent turn or a step up. Keep a real
          // escape that does not cut across another threat.
          if (
            (blasts.length || avoidShortHop) &&
            blastSafe &&
            Math.hypot(ux, uz) >= 1.5 &&
            closest >= minimumGap &&
            risk <= 0.6
          ) {
            if (score > clearScore) {
              clearScore = score;
              clearExit = exit(x, y, z);
            }
            if (
              loneThrower &&
              score > potionScore &&
              behindCover(map, loneThrower, x + 0.5, y, z + 0.5)
            ) {
              potionScore = score;
              potionCover = exit(x, y, z);
            }
          }
        }
        if (
          home &&
          !reversal &&
          // An arc around a pursuer can briefly increase the distance
          // home. A retreat that always widens both gaps cannot turn back.
          distance > (blastPursuit ? 6 : Math.max(6, buffer - 3)) &&
          gap >= Math.max(9, start - 1) &&
          closest >= minimumGap &&
          risk <= 0.6
        ) {
          const gain =
            Math.abs(distance - buffer) -
            Math.abs(Math.hypot(home.x - x - 0.5, home.z - z - 0.5) - buffer);
          // Taking shorter turns to hold the arc can keep renewing a
          // 15-block pursuit indefinitely. If four blocks of advance still
          // leave us clear, finish that leg before resuming the trip.
          if (
            blastPursuit &&
            // Farther out, take the same opportunity only when the turn
            // stays on the way home or adds at most one block to the arc.
            (distance <= buffer + 6 || gain >= -1) &&
            gap >= 15 + 4 &&
            Math.hypot(home.x - x - 0.5, home.z - z - 0.5) >= 12 &&
            score + gain > breakawayScore
          ) {
            breakaway = { step: exit(x, y, z), blastSafe };
            breakawayScore = score + gain;
          }
          const screened =
            shooters.length > 0 &&
            shooters.every((m) => behindCover(map, m, x + 0.5, y, z + 0.5));
          // A pursuit line can rule out every turn toward the shelter.
          // Break sideways before spending another full sprint away.
          if (
            (buffer || (allowForAdvance && distance > 13)) &&
            (blastPursuit || distance >= buffer + 6) &&
            gain >= -2 &&
            gap >= 10 &&
            Math.hypot(ux, uz) >= 5 &&
            score + gain > flankScore
          ) {
            flank = { step: exit(x, y, z), blastSafe };
            flankScore = score + gain;
          }
          const value = gain + score * 0.3 + (screened ? 4 : 0);
          if (
            (!blastPursuit || distance > buffer || gain >= 0) &&
            (!allowForAdvance || gap >= 13) &&
            (gain >= -0.5 || (gain >= -1.5 && gap >= start + 2)) &&
            (gain >= 2.5 || gap > start + 0.4) &&
            value > returnScore
          ) {
            returnScore = value;
            returnExit = { step: exit(x, y, z), blastSafe };
          }
        }
        break;
      }
    }
  }
  // The body replans with its own movement costs, including diagonal
  // moves. Carry the same constraint to every replan of the chosen exit.
  // A shorter side passage can break the shot and avoid the last
  // melee approach. Leave the original route available if it cannot.
  if (
    shelter &&
    (seekTridentCover ||
      seekMealCover ||
      (rangedOnly && previous && !shelterReverses))
  ) {
    preserveClearance?.(minimumGap);
    return shelter;
  }
  returnExit = breakaway ?? returnExit ?? flank;
  const preferred = returnExit ?? result;
  // A small gain toward home can win over every real exit and
  // repeatedly send the player straight back under the same bow.
  // A distant endpoint can also hide an approach to a creeper.
  if (!preferred && lowerExit && !shelter) {
    preserveClearance?.(minimumGap);
    return lowerExit;
  }
  if (preferred?.step.kind === "move_to") {
    const target = preferred.step.position;
    const short =
      Math.hypot(target.x - p.x, target.z - p.z) < (avoidShortHop ? 1.5 : 1);
    const alternative =
      (rangedOnly ? shelter : potionCover) ??
      clearExit ??
      (short ? lowerExit : undefined);
    if (alternative && (!preferred.blastSafe || short)) {
      preserveClearance?.(minimumGap);
      return alternative;
    }
  }
  if (
    returnExit ||
    (!result && shelter) ||
    (clearExit && blasts.length && hazards.length > 1)
  )
    preserveClearance?.(minimumGap);
  if (preferred || shelter) return preferred?.step ?? shelter;
  if (turn) preserveClearance?.(cornerGap);
  if (!turn && offBed) preserveClearance?.(Math.max(2.6, start - 1.5));
  return turn ?? offBed;
}

// When a dry bank is beyond local reach, break melee contact at the
// surface and observe again. A gap is not a landing.
export function swimClear(
  view: View,
  map: Worksite,
  hazards: readonly { x: number; z: number }[],
  allowed: (p: { x: number; y: number; z: number }) => boolean,
  avoid: readonly { x: number; z: number }[],
) {
  const s = view.self;
  if (!hazards.length || !s.inWater || (s.health ?? 0) <= 0) return;
  const { x, y, z } = s.position;
  const from = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
  if (
    map.cell({ ...from, y: from.y - 1 }) !== "water" ||
    map.cell(from) !== "water" ||
    !clear(map.cell({ ...from, y: from.y + 1 }))
  )
    return;
  const gap = (a: number, b: number) =>
    Math.min(...hazards.map((h) => Math.hypot(a - h.x, b - h.z)));
  const initial = gap(x, z);
  let best = initial + 2.5;
  let choice:
    | {
        op: Extract<PlayerOperation, { kind: "move_to" }>;
        guard: () => boolean;
      }
    | undefined;
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const cells: { x: number; y: number; z: number }[] = [];
    for (let i = 1; i <= 6; i++) {
      const q = { x: from.x + i * dx, y: from.y, z: from.z + i * dz };
      const a = q.x + 0.5,
        b = q.z + 0.5;
      const distance = gap(a, b);
      if (
        distance < initial - 0.1 ||
        map.cell(q) !== "water" ||
        !allowed(q) ||
        !allowed({ ...q, y: q.y + 1 }) ||
        !clear(map.cell({ ...q, y: q.y + 1 })) ||
        !clear(map.cell({ ...q, y: q.y + 2 }))
      )
        break;
      cells.push(q);
      if (
        i < 4 ||
        distance <= best ||
        avoid.some((t) => Math.hypot(t.x - a, t.z - b) < 1.8)
      )
        continue;
      const route = cells.slice();
      best = distance;
      choice = {
        op: { kind: "move_to", position: { x: a, y: q.y, z: b }, range: 0.65 },
        guard: () =>
          route.every(
            (c) =>
              allowed(c) &&
              allowed({ ...c, y: c.y + 1 }) &&
              map.cell(c) === "water" &&
              clear(map.cell({ ...c, y: c.y + 1 })) &&
              clear(map.cell({ ...c, y: c.y + 2 })),
          ),
      };
    }
  }
  return choice;
}

// Near the surface the player can breathe while still losing a melee.
// Keep low-air recovery in control below the surface. Only swim to a
// confirmed landing across a short, clear stretch of received water cells.
export function bankExit(
  view: View,
  map: Worksite,
  hazards: readonly { x: number; z: number }[],
  allowed: (p: { x: number; y: number; z: number }) => boolean,
  avoid: readonly { x: number; z: number }[],
): PlayerOperation | undefined {
  const s = view.self;
  if (!hazards.length || s.inWater !== true || (s.health ?? 0) <= 0) return;
  const read = (q: { x: number; y: number; z: number }) =>
    map.bankCell ? map.bankCell(q) : map.cell(q);
  const p = s.position;
  const ox = Math.floor(p.x),
    oz = Math.floor(p.z);
  const y = Math.floor(p.y);
  if (
    read({ x: ox, y, z: oz }) !== "water" ||
    !clear(read({ x: ox, y: y + 1, z: oz }))
  )
    return;
  const gap = (x: number, z: number) =>
    Math.min(...hazards.map((h) => Math.hypot(x - h.x, z - h.z)));
  const start = gap(p.x, p.z);
  let best = -Infinity;
  let choice: PlayerOperation | undefined;
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    // Look beyond the immediate bank only along an intact shelf.
    // Never use that extension to wade into an unobserved drop.
    let shelf = usableFloor.test(read({ x: ox, y: y - 1, z: oz }) ?? "");
    for (let i = 1; i <= (shelf ? 48 : 7); i++) {
      const x = ox + i * dx,
        z = oz + i * dz;
      const distance = gap(x + 0.5, z + 0.5);
      if (
        distance < start - 0.25 ||
        !clear(read({ x, y: y + 1, z })) ||
        !clear(read({ x, y: y + 2, z })) ||
        !allowed({ x, y, z }) ||
        !allowed({ x, y: y + 1, z })
      )
        break;
      const cell = read({ x, y, z });
      if (cell === "water") {
        if (!usableFloor.test(read({ x, y: y - 1, z }) ?? "")) shelf = false;
        continue;
      }
      const landing =
        usableFloor.test(cell ?? "") || cell === "clay"
          ? y + 1
          : clear(cell) && usableFloor.test(read({ x, y: y - 1, z }) ?? "")
            ? y
            : undefined;
      if (
        landing === undefined ||
        !allowed({ x, y: landing, z }) ||
        distance <= start + 0.4 ||
        avoid.some((t) => Math.hypot(t.x - x - 0.5, t.z - z - 0.5) < 1.8)
      )
        break;
      const next =
        i > 7
          ? { x: ox + dx * 6 + 0.5, y, z: oz + dz * 6 + 0.5 }
          : { x: x + 0.5, y: landing, z: z + 0.5 };
      if (
        i > 7 &&
        (gap(next.x, next.z) <= start + 0.4 ||
          avoid.some((t) => Math.hypot(t.x - next.x, t.z - next.z) < 1.8))
      )
        break;
      const score = Math.min(5, distance) - i * 0.55;
      if (score > best) {
        best = score;
        choice = {
          kind: "move_to",
          position: next,
          range: 0.5,
        };
      }
      break;
    }
  }
  return choice;
}

export function unarmed(v: View) {
  return !armedHand(v) && findRetaliationWeaponUpgrade(v) === null;
}

// A queued job (e.g. waiting for wheat) has no active fieldwork guard.
// On damage, use one checked exit without assuming who fired the projectile.
export function damageExit(
  view: View,
  map: Worksite,
  owner: string,
  melee: boolean,
) {
  const self = view.self;
  if (
    view.window ||
    self.sleeping ||
    self.mountedEntityId !== null ||
    (self.health ?? 0) <= 0
  )
    return;
  const threats = visibleThreats(view, owner);
  if (melee)
    return outmatched(view, threats) ? retreat(view, map, threats) : undefined;
  const shooter = threats.find(
    (m) => ranged.has(m.name) || m.name === "drowned",
  );
  if (!shooter) return;
  return retreat(view, map, threats, shooter) ?? retreat(view, map, threats);
}

// Splash potions do not share the bow/shield decision. Allow a
// margin beyond the observed 9–10 block exchange before resuming work.
const potionThreat = (m: Mob) => m.name === "witch" && m.distance <= 12;

export const blastWatchRadius = 8;
// A confirmed pursuit can outlast the initial work interruption. Keep
// the same range for its first observation around a blind turn.
export const blastPursuitRadius = 16;
// Navigation scores every segment again, independently of the local
// route search. Keep a nearer contact from lowering the blast clearance.
export function escapeHazards(v: View, mobs: readonly Mob[]) {
  const p = v.self.position;
  return mobs.map((m) =>
    m.name === "creeper" && m.distance <= blastWatchRadius
      ? {
          ...m.position,
          minimum: Math.hypot(p.x - m.position.x, p.z - m.position.z) - 0.25,
        }
      : m.position,
  );
}

export function blastThreat(mobs: readonly Mob[]) {
  return mobs.find(
    (m) => m.distance <= blastWatchRadius && m.name === "creeper",
  );
}

// A weapon cannot make a close approach safe at this health. Use the
// same decision before setting out and when a contact enters the route.
const badlyHurt = (v: View) => (v.self.health ?? 0) <= 10;

export function outmatched(v: View, mobs: readonly Mob[]) {
  return (
    mobs.some(potionThreat) ||
    !!blastThreat(mobs) ||
    mobs.filter((m) => m.distance <= 7).length >= 2 ||
    (badlyHurt(v) && mobs.some((m) => m.distance <= 12 || carriesTrident(m)))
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

// Advance only across known, level ground. Request another observation
// before walking beyond the portion checked in the local worksite.
export function approach(
  v: View,
  map: Worksite,
  mob: Mob,
): PlayerOperation | undefined {
  const p = v.self.position,
    t = mob.position,
    y = Math.floor(p.y);
  const dx = t.x - p.x,
    dz = t.z - p.z,
    d = Math.hypot(dx, dz);
  if (Math.abs(t.y - p.y) > 1 || d <= 1.6 || d > 14) return;
  const end = Math.min(6, d - 1.6);
  const steps = Math.ceil(Math.min(d, 6.5) * 3);
  for (let i = 1; i <= steps; i++) {
    const k = (i / steps) * Math.min(1, 6.5 / d);
    const x = Math.floor(p.x + k * dx),
      z = Math.floor(p.z + k * dz);
    if (
      !usableFloor.test(map.cell({ x, y: y - 1, z }) ?? "") ||
      !clear(map.cell({ x, y, z })) ||
      !clear(map.cell({ x, y: y + 1, z }))
    )
      return;
  }
  return {
    kind: "move_to",
    position: { x: p.x + (dx * end) / d, y, z: p.z + (dz * end) / d },
    range: 0.8,
  };
}
function protectedForContact(v: View) {
  return ["torso", "legs"].every((slot) => {
    const item = v.self.equipment[slot];
    return (
      item &&
      item.durability !== 0 &&
      /^(?:iron|diamond|netherite)_(?:chestplate|leggings)$/.test(item.name)
    );
  });
}
const meleeGroup = new Set([
  "zombie",
  "husk",
  "zombie_villager",
  "spider",
  "enderman",
]);

// Use the same seven-block group radius as outmatched. This exception
// is for ordinary melee mobs only, never shooters, blasts or teleporters.
function distantMelee(m: Mob) {
  return m.distance > 7 && meleeGroup.has(m.name) && m.name !== "enderman";
}

function solePursuer(mobs: readonly Mob[]) {
  if (mobs.length === 1) return mobs[0];
  const close = mobs.filter((m) => !distantMelee(m));
  return close.length === 1 && close[0]?.name !== "enderman"
    ? close[0]
    : undefined;
}

// Travel and excavation cannot maintain an active block. A shield in the
// off hand is available for a later guard, not passive protection now.
export function exposedToMelee(v: View) {
  return !protectedForContact(v);
}

// Do not perpetuate an escape solely because other contacts remain in
// sight. Healthy, equipped walkers still monitor their next route for
// blast threats. Shooters, unknown threats and close groups keep priority.
export function clearForTravel(v: View, mobs: readonly Mob[]) {
  return (
    (v.self.health ?? 0) >= 16 &&
    protectedForContact(v) &&
    !unarmed(v) &&
    mobs.every((m) =>
      m.name === "creeper"
        ? m.distance >= 13
        : meleeGroup.has(m.name) && m.distance > 7,
    )
  );
}

// A clear next step is not the same as losing a pursuer. Returning at
// 13 blocks can cross its path again before it drops the chase. Only
// extend an actual blast retreat, never initiate one for a distant mob.
export function continuingBlastPursuit(
  mobs: readonly Mob[],
  retreatActive: boolean,
) {
  return (
    retreatActive &&
    mobs.some((m) => m.name === "creeper" && m.distance <= blastPursuitRadius)
  );
}

// Once a blast threat leaves sight, avoid folding straight back across
// the last escape leg. Steer by our own footprint, not a hidden entity.
export function finishBlastTurn(
  v: View,
  home: { x: number; z: number } | undefined,
  from: { x: number; y: number; z: number; dimension: string } | undefined,
) {
  if (!home || from?.dimension !== v.dimension || (v.self.food ?? 0) <= 6)
    return;
  const p = v.self.position;
  const dx = from.x - p.x,
    dz = from.z - p.z;
  const distance = Math.hypot(home.x - p.x, home.z - p.z);
  if (
    distance > 8 &&
    distance <= 38 &&
    Math.hypot(dx, dz) <= 30 &&
    Math.hypot(dx, dz) >= 4 &&
    dx * (home.x - p.x) + dz * (home.z - p.z) > 0
  )
    return from;
}

// Do not drop to walking just as the pursuer falls out of view. Only
// carry sprint into a short return leg, never a new expedition.
export function sprintHome(
  v: View,
  goal: { x: number; y: number; z: number },
  home: { x: number; y: number; z: number } | undefined,
) {
  const p = v.self.position;
  return (
    !!home &&
    (v.dimension === "overworld" || v.dimension === "minecraft:overworld") &&
    !v.self.inWater &&
    !v.self.inLava &&
    (v.self.food ?? 0) > 6 &&
    Math.hypot(goal.x - home.x, goal.y - home.y, goal.z - home.z) <= 4 &&
    Math.hypot(goal.x - p.x, goal.y - p.y, goal.z - p.z) <= 38
  );
}

// Filter before the one-shot travel interrupt. Ignoring a familiar contact
// must not consume the monitor or hide another mob on the same route.
export function travelContact(v: View, owner: string, exitId?: number) {
  const exposed = exposedToMelee(v) || badlyHurt(v);
  const watchNew = !exposed && unarmed(v);
  // With a pick in hand the carried sword is not yet defending us.
  // Compare like-for-like horizontal distances on this walk only. A
  // stationary neighbour must not interrupt every restart of the walk.
  const mining = !exposed && v.self.equipment.hand?.name.endsWith("_pickaxe");
  const start = v.self.position;
  const known =
    watchNew || mining
      ? new Map(
          visibleThreats(v, owner).map((m) => [
            m.id,
            Math.hypot(m.position.x - start.x, m.position.z - start.z),
          ]),
        )
      : undefined;
  // Only the observed contact on an explicit escape leg may stay beside
  // us. A turn back towards it or an enemy catching up ends the exemption.
  const exit =
    exitId === undefined
      ? undefined
      : visibleThreats(v, owner).find((m) => m.id === exitId);
  let gap = exit
    ? Math.hypot(exit.position.x - start.x, exit.position.z - start.z)
    : 0;
  return (id: number, name: string, horizontal?: number, along?: number) => {
    if (
      id === exit?.id &&
      name === exit.name &&
      horizontal !== undefined &&
      along !== undefined
    ) {
      if (along > 0 || horizontal < gap - 0.1) return true;
      gap = Math.max(gap, horizontal);
      return false;
    }
    return (
      name === "creeper" ||
      name === "enderman" ||
      exposed ||
      (watchNew && !known?.has(id)) ||
      (!!mining &&
        meleeGroup.has(name) &&
        horizontal !== undefined &&
        horizontal <= 3.5 &&
        (known?.get(id) ?? Infinity) - horizontal >= 0.25)
    );
  };
}

function closeMeleeContact(name: string, distance: number, dy: number) {
  return meleeGroup.has(name) && distance <= 6 && Math.abs(dy) <= 2;
}

// Match the meal decision's proximity threshold so a deliberate meal
// under existing pressure is not cancelled on every attempt.
export function mealContact(name: string, distance: number, dy: number) {
  return (
    (name === "creeper" && distance < 9) ||
    (distance < 5 && closeMeleeContact(name, distance, dy))
  );
}

// Armor buys time to move, but cannot prevent a hit from cancelling food.
// Reserve the last chance to eat at low hunger, even under pressure.
export function meleeAtMeal(v: View, mobs: readonly Mob[], pursuer?: number) {
  const s = v.self;
  return (
    (s.food ?? 0) > 6 &&
    (s.food ?? 20) < 20 &&
    !s.inWater &&
    !s.inLava &&
    !s.onFire &&
    !s.suffocating &&
    mobs.some(
      (m) =>
        meleeGroup.has(m.name) &&
        Math.abs(m.position.y - s.position.y) <= 2 &&
        (m.distance < 5 ||
          (m.id === pursuer && m.name !== "enderman" && m.distance < 10)),
    )
  );
}

// A stationary miner has no direction of travel. Use the same ranges as
// the escape decision, including threats approaching from behind.
export function digContact(v: View) {
  const exposed = !v.self.inWater && exposedToMelee(v);
  return (name: string, distance: number, dy: number) =>
    (name === "creeper" && distance <= blastWatchRadius) ||
    ((exposed || (name === "enderman" && !v.self.inWater)) &&
      closeMeleeContact(name, distance, dy));
}

export function digThreat(v: View, owner: string) {
  const accept = digContact(v);
  return visibleThreats(v, owner).some((m) =>
    accept(m.name, m.distance, m.position.y - v.self.position.y),
  );
}

// Repeated homeward arcs can leave a runner circling at the pursuers'
// speed. Spend a short sprint opening the gap after three actual legs
// without radial progress. Reconsider from scratch outside the home area.
export function circlingPack(
  v: View,
  mobs: readonly Mob[],
  home: { x: number; z: number },
  trail: readonly { x: number; z: number; dimension: string; at: number }[],
  now: number,
) {
  const start = trail.at(-3);
  if (
    !start ||
    now - start.at > 10000 ||
    start.dimension !== v.dimension ||
    (v.self.food ?? 0) < 12 ||
    !exposedToMelee(v) ||
    mobs.length < 2 ||
    !mobs.every(
      (m) =>
        meleeGroup.has(m.name) &&
        Math.abs(m.position.y - v.self.position.y) <= 2,
    )
  )
    return false;
  const radius = (p: { x: number; z: number }) =>
    Math.hypot(p.x - home.x, p.z - home.z);
  const here = radius(v.self.position);
  return here <= 18 && Math.abs(here - radius(start)) < 3;
}

export function meleeInReach(v: View, mobs: readonly Mob[]) {
  return mobs.some((m) =>
    closeMeleeContact(m.name, m.distance, m.position.y - v.self.position.y),
  );
}

// Keep only the closest ranged threat at each observation. It need not
// be the same mob at both ends, and sight does not establish a hit.
function rangedSight(v: View, enemies: readonly Mob[]) {
  if (
    v.perception.nearbyHostiles?.source !==
    "client_received_unoccluded_nearby_hostiles"
  )
    return undefined;
  const m = enemies.find(rangedMealThreat);
  if (m)
    return { species: m.name, distance: Math.round(m.distance * 100) / 100 };
  const scan = v.perception.nearbyHostiles;
  return scan.candidateSearchMayBeTruncated || scan.omittedEntityCandidates > 0
    ? undefined
    : null;
}

export function contactEvidence(result: PlayerOperationResult, owner: string) {
  const { before, after } = result;
  if (
    !before ||
    !after ||
    result.sameLife !== true ||
    result.recoveryRequired ||
    before.dimension !== after.dimension
  )
    return;
  const nearby = (v: View) =>
    v.perception.nearbyHostiles?.entities.length
      ? visibleThreats(v, owner)
      : [];
  const left = nearby(before);
  const right = nearby(after);
  const melee = meleeEvidence(before, left, right, after);
  const first = rangedSight(before, left);
  const last = rangedSight(after, right);
  // Explicit null on a meal distinguishes an observed empty view from
  // a missing observation or an older episode without this comparison.
  const eating = result.operation.kind === "consume";
  const include =
    first ?? last ?? (eating && (first === null || last === null));
  return {
    ...(melee ? { melee } : {}),
    ...(include
      ? {
          ranged: {
            ...(first === undefined ? {} : { before: first }),
            ...(last === undefined ? {} : { after: last }),
          },
        }
      : {}),
  };
}

// Keep one close contact per action, never its identifier. Compare
// its final position with the player's original footing as well.
function meleeEvidence(
  before: View,
  left: readonly Mob[],
  right: readonly Mob[],
  after: View,
) {
  const close = (v: View, m: Mob) =>
    closeMeleeContact(m.name, m.distance, m.position.y - v.self.position.y);
  const contact =
    left.find((m) => close(before, m)) ?? right.find((m) => close(after, m));
  if (!contact) return;
  const matches = (m: Mob) => m.id === contact.id && m.name === contact.name;
  const first = left.find(matches);
  const last = right.find(matches);
  const start = before.self.position;
  const slots = ["head", "torso", "legs", "feet"].map(
    (k) => before.self.equipment[k],
  );
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    species: contact.name,
    armedBefore:
      before.self.equipment.hand === undefined ? null : armedHand(before),
    protectedBefore:
      before.self.equipment.torso === undefined ||
      before.self.equipment.legs === undefined
        ? null
        : protectedForContact(before),
    ...(left.length > 1
      ? {
          visibleBefore: left.length,
          distantMeleeBefore: left.filter(distantMelee).length,
        }
      : {}),
    armor: slots.includes(undefined) ? null : slots.filter(Boolean).length,
    before: first ? round(first.distance) : null,
    after: last ? round(last.distance) : null,
    toOrigin: last
      ? round(
          Math.hypot(
            last.position.x - start.x,
            last.position.y - start.y,
            last.position.z - start.z,
          ),
        )
      : null,
  };
}

export function closingMelee(v: View, mobs: readonly Mob[], hit = false) {
  return mobs.some(
    (m) =>
      (hit || exposedToMelee(v) || m.name === "enderman") &&
      closeMeleeContact(m.name, m.distance, m.position.y - v.self.position.y),
  );
}

// One decision per observation. No saved pursuit or test-only actions.
export class FieldDefense {
  private pursuer:
    (Contact & { holdUntil?: number; closeEscapes?: number }) | undefined;

  private approaching?: Contact & { closest: number };

  // With no exit, avoid switching back to a mining tool between drawing
  // a weapon and striking. Only a shrinking gap extends the short recheck.
  prepareContact(
    v: View,
    mob: Mob,
    body: PlayerBody,
    now: number,
    permitted: (op: PlayerOperation) => boolean,
    protectingMeal = false,
  ): Step | undefined {
    if (
      !body.trackContact ||
      (!exposedToMelee(v) && !protectingMeal) ||
      v.self.inWater ||
      v.self.inLava ||
      v.self.onFire ||
      (v.self.food ?? 0) <= 6 ||
      mob.distance <= 2.95 ||
      mob.distance > 6 ||
      !meleeGroup.has(mob.name) ||
      Math.abs(mob.position.y - v.self.position.y) > 1.5
    )
      return;
    const prior = this.approaching;
    if (prior?.id !== mob.id || !prior.live()) {
      const live = body.trackContact(mob.id, 6);
      if (!live()) return;
      this.approaching = {
        id: mob.id,
        live,
        closest: mob.distance,
        expires: now + 540,
      };
    } else if (mob.distance <= prior.closest - 0.25) {
      prior.closest = mob.distance;
      prior.expires = now + 540;
    } else if (now >= prior.expires || mob.distance > prior.closest + 0.5)
      return;
    if (!armedHand(v)) {
      const weapon = findRetaliationWeaponUpgrade(v);
      if (weapon && now >= this.checkedAt) {
        const operation = {
          kind: "equip",
          destination: "hand",
          item: weapon.item.name,
        } as const;
        if (permitted(operation)) {
          this.checkedAt = now + 1000;
          return { operation, wait: 180 };
        }
      }
    }
    return { wait: 180 };
  }

  // No approach and no new pursuit. Make space at arm’s length before
  // eating or when cornered. Choose the next exit from a fresh observation.
  pushContact(
    v: View,
    mobs: readonly Mob[],
    body: PlayerBody,
    now: number,
    permitted: (op: PlayerOperation) => boolean,
  ): Step | undefined {
    if (
      !body.trackContact ||
      v.self.inLava ||
      v.self.onFire ||
      v.self.inWater ||
      (v.self.food ?? 0) <= 6 ||
      blastThreat(mobs)
    )
      return;
    const mob = mobs.find(
      (m) =>
        meleeGroup.has(m.name) &&
        (m.name !== "enderman" || body.recentDamageFrom?.(m.id)) &&
        m.distance <= 2.95 &&
        Math.abs(m.position.y - v.self.position.y) <= 1.5,
    );
    if (!mob) return;
    const operation = { kind: "attack", entityId: mob.id } as const;
    if (!permitted(operation)) return;
    const sameContact = body.trackContact(mob.id, 2.95);
    if (!sameContact()) return;
    if (now < this.strikeAfter) return { wait: 150 };
    this.strikeAfter = now + 720;
    if (this.pursuer) delete this.pursuer.closeEscapes;
    // A push starts a new approach. The previous minimum distance is stale.
    if (this.approaching?.id === mob.id) delete this.approaching;
    return { operation, checks: { sameContact }, wait: 150 };
  }

  // Teleportation can erase an entire escape before the move completes.
  // Use a hit attributed to this individual, never anger at another player.
  noteAttacker(mobs: readonly Mob[], body: PlayerBody, now: number) {
    const mob = mobs[0];
    if (
      mobs.length !== 1 ||
      mob?.name !== "enderman" ||
      !body.trackContact ||
      !body.recentDamageFrom?.(mob.id)
    )
      return;
    if (
      this.pursuer?.id === mob.id &&
      this.pursuer.live() &&
      this.pursuer.expires > now
    )
      return;
    this.pursuer = {
      id: mob.id,
      live: body.trackContact(mob.id),
      expires: now + 10000,
    };
  }

  // Bind the entity before moving. Only a confirmed escape arms the response.
  trackRetreat(mobs: readonly Mob[], body: PlayerBody) {
    const mob = solePursuer(mobs);
    if (
      !mob ||
      !meleeGroup.has(mob.name) ||
      mob.name === "enderman" ||
      !body.trackContact
    )
      return;
    const live = body.trackContact(mob.id);
    const prior = this.pursuer;
    const close = mobs.length === 1 && mob.distance <= 2.95;
    return () => {
      const now = Date.now();
      const previous =
        prior?.id === mob.id && prior.expires > now && prior.live()
          ? (prior.closeEscapes ?? 0)
          : 0;
      this.pursuer = {
        id: mob.id,
        live,
        expires: now + 30000,
        closeEscapes: close && live() ? previous + 1 : 0,
      };
    };
  }

  // A walkable exit can keep leading back into striking range. Only
  // make room for another escape, never close the gap or wait to swing.
  repeatedContact(
    v: View,
    mobs: readonly Mob[],
    now: number,
    protectingMeal = false,
  ): boolean {
    // Two escapes have already failed to keep the pursuer away.
    // A wounded, lightly equipped player can also make room to eat.
    const health = v.self.health ?? 0;
    const needsRecovery = protectingMeal && health > 0 && health <= 10;
    const mob = mobs[0];
    const contact = this.pursuer;
    return (
      mobs.length === 1 &&
      !!mob &&
      meleeGroup.has(mob.name) &&
      mob.name !== "enderman" &&
      mob.distance <= 2.95 &&
      Math.abs(mob.position.y - v.self.position.y) <= 1.5 &&
      contact?.id === mob.id &&
      (contact.closeEscapes ?? 0) >= 2 &&
      contact.expires > now &&
      contact.live() &&
      now >= this.strikeAfter &&
      (protectedForContact(v) || needsRecovery) &&
      armedHand(v) &&
      !v.window &&
      !v.self.inWater &&
      !v.self.inLava &&
      !v.self.onFire
    );
  }

  counterPursuit(
    v: View,
    mobs: readonly Mob[],
    now: number,
  ): (Step & { confirmedHit?: () => void }) | undefined {
    const mob = solePursuer(mobs),
      contact = this.pursuer;
    if (
      !mob ||
      !meleeGroup.has(mob.name) ||
      mob.distance > 6 ||
      Math.abs(mob.position.y - v.self.position.y) > 1.5 ||
      (v.self.health ?? 0) < (mob.name === "enderman" ? 11 : 16) ||
      !protectedForContact(v) ||
      v.self.inWater ||
      v.self.onFire ||
      v.self.inLava ||
      v.window
    )
      return;
    const inReach = mob.distance <= 2.95;
    const confirmed =
      contact &&
      now < contact.expires &&
      mob.id === contact.id &&
      contact.live();
    // Draw before the first blow when a fast attacker is closing. A drawn
    // weapon does not grant permission to swing or to follow a teleport.
    if ((!confirmed || !inReach) && mob.name !== "enderman") return;
    if (!armedHand(v)) {
      if (mob.name === "enderman" && now < this.checkedAt) return;
      const weapon = findRetaliationWeaponUpgrade(v);
      if (!weapon) return;
      if (mob.name === "enderman") this.checkedAt = now + 1000;
      return {
        operation: {
          kind: "equip",
          destination: "hand",
          item: weapon.item.name,
        },
        wait: 150,
      };
    }
    if (!confirmed || !inReach) return;
    // A confirmed hit can leave this pursuer within reach. Reobserve
    // during this swing only, instead of starting a new escape on cooldown.
    if (now < this.strikeAfter)
      return now < (contact.holdUntil ?? 0) ? { wait: 150 } : undefined;
    const readyAt = now + 720;
    this.strikeAfter = readyAt;
    delete contact.closeEscapes;
    return {
      operation: { kind: "attack", entityId: mob.id },
      confirmedHit: () => {
        contact.holdUntil = readyAt;
      },
      checks: { sameContact: contact.live },
      wait: 150,
    };
  }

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
  private lastExit: View["self"]["position"] | undefined;
  private previous: Mob | undefined;
  private pursued = false;
  private guarding: Contact | undefined;
  private avoiding = false;
  private crowd = false;
  private engaged: Contact[] = [];
  private shots = 0;
  private shelterUntil = 0;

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
      self.sleeping ||
      self.mountedEntityId !== null ||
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
      this.engaged = [];
      this.shots = 0;
      this.lastExit = undefined;
      if (!this.recovery)
        return now < this.shelterUntil ? { wait: 750 } : undefined;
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
    this.engaged = this.engaged.filter(
      (c) => now < c.expires && c.live() && mobs.some((m) => m.id === c.id),
    );
    const equipped = armedHand(v);
    const preferred = findRetaliationWeaponUpgrade(v);
    const prepared = protectedForContact(v) && (equipped || preferred !== null);
    const supportedGroup =
      mobs.length === 2 &&
      (mobs.some((m) => m.distance <= 7) || this.engaged.length > 0) &&
      mobs.every(
        (m) =>
          m.name !== "enderman" &&
          meleeGroup.has(m.name) &&
          m.health !== null &&
          m.distance <= 12,
      );
    const singleCreeper = mobs.length === 1 && mob?.name === "creeper";
    const engaged = !!mob && this.engaged.some((c) => c.id === mob.id);
    const canKeepDistance =
      singleCreeper &&
      mob.health !== null &&
      (mob.distance <= 8 || this.avoiding || this.recovery || this.shots > 0) &&
      has("crossbow") &&
      has("arrow") &&
      this.shots < 7;
    const ready =
      !!mob &&
      !!body.trackContact &&
      self.health >= (engaged ? 11 : 16) &&
      (!this.recovery || self.health >= 16) &&
      (canKeepDistance ||
        (prepared && (supportedGroup || (mobs.length === 1 && engaged))));
    if (mob && !ready && outmatched(v, mobs)) {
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
      (m) => m.name === "creeper" && m.distance <= (this.avoiding ? 16 : 8),
    );
    // A moving pursuer can close the gap while eating. Keep moving
    // during natural regeneration, then reassess before turning around.
    const mealReady =
      self.food !== null && self.food < 20 && this.meals < 3 && food.some(has);
    const margin =
      !mealReady && mobs.length > 1 ? 11 : this.pursued && mealReady ? 9 : 5;
    const unsafe =
      (!ready &&
        (this.crowd || this.avoiding) &&
        mob !== undefined &&
        mob.distance < 9 &&
        (!this.recovery || self.health < 16)) ||
      (this.recovery &&
        self.health < 16 &&
        mob !== undefined &&
        mob.distance < margin);
    const withdraw = (cover?: Mob): Step => {
      // Rate-limit stalled attempts. A pursuer can still be closing after
      // multiple successful moves, especially while health is recovering.
      const from = this.lastExit;
      if (
        from &&
        Math.hypot(from.x - self.position.x, from.z - self.position.z) > 3
      )
        this.moves = 0;
      const limit = this.recovery && this.pursued ? 6 : 3;
      if (this.moves >= limit && now < this.nextRetreat) return { wait: 1500 };
      if (this.moves >= limit) this.moves = 0;
      // A visible stationary archer 13–16 blocks away can keep the
      // job suspended forever. Recheck the loaded corridor on each wake.
      const breakContact = !!cover && !!from && cover.distance > 13;
      const operation =
        (cover && retreat(v, map, mobs, cover, breakContact)) ??
        retreat(v, map, mobs, undefined, breakContact);
      if (!operation) {
        const blast = blastThreat(mobs);
        const shield = self.equipment["off-hand"];
        if (
          blast &&
          shield?.name === "shield" &&
          shield.durability !== 0 &&
          body.trackContact
        ) {
          return {
            operation: {
              kind: "use",
              target: { kind: "item", offHand: true, holdTicks: 34 },
            },
            checks: {
              guardAgainst: blast.id,
              sameContact: body.trackContact(blast.id),
            },
            wait: 150,
          };
        }
        return { wait: 800 };
      }
      this.lastExit = self.position;
      this.moves++;
      this.nextRetreat = now + 10000;
      return { operation, wait: 150 };
    };
    const witch = mobs.find(potionThreat);
    if (witch) {
      this.contact = undefined;
      return withdraw(witch);
    }
    if (this.crowd || this.avoiding || singleCreeper) this.contact = undefined;
    if (unsafe) {
      this.holdUntil = now + 4000;
      return withdraw();
    }
    if (this.recovery) {
      if (self.health < 16) {
        const item = food.find(has);
        if (item && self.food !== null && self.food < 20 && this.meals < 3) {
          const threat = mealThreat(mobs);
          if (threat) return withdraw(threat);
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
      this.moves = 0;
      this.holdUntil = 0;
    }
    if (!mob) return;
    if (!ready && now < this.holdUntil) return { wait: 350 };
    if (!ready && (this.crowd || this.avoiding)) return { wait: 750 };
    if (singleCreeper) {
      if (!canKeepDistance || !ready || !body.trackContact) {
        if (mob.distance < 9) return withdraw();
        return;
      }
      if (mob.distance < 8.5) return withdraw();
      if (self.equipment.hand?.name !== "crossbow")
        return {
          operation: { kind: "equip", destination: "hand", item: "crossbow" },
          wait: 150,
        };
      this.shots++;
      this.shelterUntil = now + 1500;
      return {
        operation: {
          kind: "use",
          target: { kind: "item", offHand: false, holdTicks: 28 },
        },
        checks: {
          rangedContact: mob.id,
          sameContact: body.trackContact(mob.id),
        },
        wait: 150,
      };
    }
    const shield = self.equipment["off-hand"];
    const far = mob.distance > 3 && canShoot(mob);
    const canGuard = shield?.name === "shield" && shield.durability !== 0;
    if (far && prepared && mob.distance <= 14 && !approach(v, map, mob)) {
      this.shelterUntil = now + 12000;
      return withdraw(mob);
    }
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
    const returningFire =
      mobs.length === 1 &&
      ranged.has(mob.name) &&
      canGuard &&
      this.guarding?.id === mob.id &&
      prepared &&
      self.health >= 16;
    const track = body.trackContact?.bind(body);
    if (
      (ready || returningFire) &&
      track &&
      mob.distance <= 14 &&
      mob.health !== null
    ) {
      const close = mob.distance <= 2.95;
      const step = close ? undefined : approach(v, map, mob);
      if ((!close && !step) || this.actions >= 12 || this.approaches >= 12) {
        this.shelterUntil = now + 12000;
        return withdraw(far ? mob : undefined);
      }
      if (!engaged) {
        this.engaged = mobs.map((m) => ({
          id: m.id,
          live: track(m.id),
          expires: now + 25000,
        }));
      }
      if (!equipped && preferred) {
        return {
          operation: {
            kind: "equip",
            destination: "hand",
            item: preferred.item.name,
          },
          wait: 150,
        };
      }
      if (!close && step) {
        this.approaches++;
        return { operation: step, wait: 150 };
      }
      if (now < this.strikeAfter) return { wait: 150 };
      const opponent = this.engaged.find((c) => c.id === mob.id);
      if (!opponent) return { wait: 200 };
      this.actions++;
      this.strikeAfter = now + 720;
      this.shelterUntil = now + 1600;
      return {
        operation: { kind: "attack", entityId: mob.id },
        checks: { sameContact: opponent.live },
        wait: 150,
      };
    }
    if (far && (!canGuard || this.guarding || this.guards >= 4)) {
      this.shelterUntil = now + 12000;
      return withdraw(mob);
    }
    if (!preparing && !this.contact) return;
    const upgrade = preferred;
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
  return (
    v.self.equipment.hand?.durability !== 0 &&
    /_(sword|axe)$/.test(v.self.equipment.hand?.name ?? "")
  );
}

// When pinned against a wall, replace only an adjacent inflow. Never
// spend the first escape tick placing a block across a walkable exit.
export function blockedInflow(v: View, map: Worksite) {
  const p = v.self.position;
  const x = Math.floor(p.x),
    y = Math.floor(p.y),
    z = Math.floor(p.z);
  const neighbors = [
    { x: x + 1, y, z },
    { x: x - 1, y, z },
    { x, y, z: z + 1 },
    { x, y, z: z - 1 },
  ];
  // A two-high cut can open the upper wall while the floor is still dry.
  // Keep the existing lower opening first when both layers are flooded.
  const source = [
    ...neighbors,
    ...neighbors.map((q) => ({ ...q, y: y + 1 })),
  ].find(
    (q) =>
      map.cell(q) === "lava" &&
      Math.max(Math.abs(q.x + 0.5 - p.x), Math.abs(q.z + 0.5 - p.z)) > 0.81,
  );
  if (
    !source ||
    v.self.inWater ||
    v.window ||
    map.cell({ x, y, z }) === "lava" ||
    neighbors.some(
      (q) =>
        clear(map.cell(q)) &&
        clear(map.cell({ ...q, y: y + 1 })) &&
        usableFloor.test(map.cell({ ...q, y: y - 1 }) ?? ""),
    )
  )
    return;
  return source;
}

// A wall opening can flood a two-high tunnel between dig and damage
// packets. Steer directly to a dry floor without waiting for pathfinding
// to plan a route from a cell it normally excludes.
export function lavaExit(
  v: View,
  map: Worksite,
  allowed: (p: { x: number; y: number; z: number }) => boolean,
  avoid: readonly { x: number; z: number }[],
  recentSpill = false,
) {
  const { x, y, z } = v.self.position;
  const from = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
  const directions = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const;
  const inside =
    v.self.inLava === true ||
    map.cell(from) === "lava" ||
    map.cell({ ...from, y: from.y + 1 }) === "lava";
  // The next flowing layer can catch up to a dry landing a second later.
  if (
    !inside &&
    !(
      recentSpill &&
      directions.some(([dx, dz]) =>
        [0, 1].some(
          (dy) =>
            map.cell({ x: from.x + dx, y: from.y + dy, z: from.z + dz }) ===
            "lava",
        ),
      )
    )
  )
    return;
  const passable = (p: typeof from, hot: boolean) => {
    const head = { ...p, y: p.y + 1 };
    const floor = map.cell({ ...p, y: p.y - 1 });
    const feet = map.cell(p);
    return (
      allowed(p) &&
      allowed(head) &&
      clear(map.cell(head)) &&
      (clear(feet) || (hot && feet === "lava")) &&
      floor !== "magma_block" &&
      usableFloor.test(floor ?? "")
    );
  };
  let best = -Infinity;
  let choice:
    | {
        op: Extract<PlayerOperation, { kind: "move_to" }>;
        guard: () => boolean;
        contact: boolean;
      }
    | undefined;
  // A one-block drop changes the occupied cell before damage arrives.
  // The direct swim already jumps. It needs clearance over the takeoff
  // cell as well as both clear cells above the lip.
  const overhead = { ...from, y: from.y + 2 };
  const canRise = () =>
    allowed(overhead) &&
    clear(map.cell(overhead)) &&
    clear(map.cell({ ...from, y: from.y + 1 }));
  for (const [dx, dz] of directions) {
    const raised =
      inside &&
      usableFloor.test(
        map.cell({ x: from.x + dx, y: from.y, z: from.z + dz }) ?? "",
      );
    if (raised && !canRise()) continue;
    const cells: (typeof from)[] = [];
    let hot = 0;
    for (let i = 1; i <= 6; i++) {
      const p = {
        x: from.x + i * dx,
        y: from.y + Number(raised),
        z: from.z + i * dz,
      };
      // Cross only an already flooded stretch. Never enter a new pool.
      if (!passable(p, inside && !raised && hot === cells.length)) break;
      cells.push(p);
      if (map.cell(p) === "lava") {
        hot++;
        continue;
      }
      const position = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
      const score =
        i -
        6 * hot -
        (avoid.some((q) => Math.hypot(q.x - position.x, q.z - position.z) < 1.5)
          ? 10
          : 0);
      if (score <= best) continue;
      const route = cells.slice();
      best = score;
      choice = {
        contact: inside,
        op: { kind: "move_to", position, range: 0.5 },
        guard: () => {
          // The spill can advance from behind during the swim. Do not
          // cancel a good exit for that, or cross a separate pool.
          if (raised && !canRise()) return false;
          let flooded = inside && !raised;
          for (const q of route) {
            if (!passable(q, flooded)) return false;
            if (map.cell(q) !== "lava") flooded = false;
          }
          return !flooded;
        },
      };
    }
  }
  return choice;
}

// A roof with one wall is not a closed building. When the last exposed
// footing is behind a solid screen, keep looking for nearby work on this
// side. Keep no position for a hidden mob.
export function screenedWork(
  v: View,
  map: Worksite,
  from: BodyBlockCoordinates,
) {
  const p = v.self.position;
  const last = { position: { ...from, dimension: v.dimension } };
  if (!behindCover(map, last, p.x, Math.floor(p.y), p.z)) return;
  // Do not send the navigator around the wall for an optional supply.
  // Validate the intervening line, including headroom and each foothold.
  return (q: BodyBlockCoordinates) => {
    const dx = q.x - p.x,
      dz = q.z - p.z,
      len = Math.hypot(dx, dz);
    const y = Math.floor(p.y);
    if (len > 5 || Math.floor(q.y) !== y) return false;
    const n = Math.max(1, Math.ceil(2 * len));
    for (let i = 1; i <= n; i++) {
      const x = p.x + (dx * i) / n,
        z = p.z + (dz * i) / n;
      const at = { x: Math.floor(x), y, z: Math.floor(z) };
      const floor = map.cell({ ...at, y: y - 1 });
      if (
        !clear(map.cell(at)) ||
        !clear(map.cell({ ...at, y: y + 1 })) ||
        floor === "magma_block" ||
        !usableFloor.test(floor ?? "") ||
        !behindCover(map, last, x, y, z)
      )
        return false;
    }
    return true;
  };
}
