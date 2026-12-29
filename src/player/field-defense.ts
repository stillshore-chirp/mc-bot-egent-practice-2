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
  /^(?:grass_block|magma_block|stone|dirt|coarse_dirt|podzol|gravel|sand|sandstone|andesite|diorite|granite|tuff|deepslate|cobblestone|bricks|stone_bricks|moss_block|netherrack|[a-z_]+_planks)$/;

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
export function behindCover(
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

// After a flanking throw, spend the time the pursuer needs to round the
// wall opening a real gap. Use only a straight, loaded runway behind us.
export function leaveScreen(
  view: View,
  map: Worksite,
  from: View["self"]["position"],
  allowed: (p: { x: number; y: number; z: number }) => boolean,
  visible = false,
  scheduled = false,
): PlayerOperation | undefined {
  if (!map.bankCell || map.sheltered?.()) return;
  const p = view.self.position;
  const x = Math.floor(p.x),
    y = Math.floor(p.y),
    z = Math.floor(p.z);
  const gap = Math.hypot(p.x - from.x, p.z - from.z);
  if (gap > (visible ? 16 : 32)) return;
  let best = 0,
    exit: PlayerOperation | undefined;
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    // A wall can still screen a player a few steps behind it. A
    // sighting through an opening is never inferred from proximity alone.
    const wall = [1, 2, 3, 4].some((d) =>
      [y, y + 1].every((h) =>
        usableFloor.test(
          map.cell({ x: x - d * dx, y: h, z: z - d * dz }) ?? "",
        ),
      ),
    );
    const away = (p.x - from.x) * dx + (p.z - from.z) * dz;
    if (visible ? away < gap * 0.55 : away < -0.5 || !wall) continue;
    let n = 0;
    for (let j = 1; j <= (visible ? 23 : 20); j++) {
      const t = { x: x + dx * j, y, z: z + dz * j };
      const ground = map.bankCell({ ...t, y: y - 1 });
      if (
        !allowed(t) ||
        ground === "magma_block" ||
        !usableFloor.test(ground ?? "") ||
        !clear(map.bankCell(t)) ||
        !clear(map.bankCell({ ...t, y: y + 1 }))
      )
        break;
      n = j;
    }
    // With a nearby job due, move along cover away from the closest
    // exposed end, rather than abandoning the screen into open ground.
    if (scheduled) {
      if (visible || !wall) continue;
      const span = (side: number) => {
        let reach = 0;
        for (let k = 1; k <= 6; k++) {
          const a = x + side * k * dz,
            b = z - side * k * dx;
          if (
            !allowed({ x: a, y, z: b }) ||
            !clear(map.cell({ x: a, y, z: b })) ||
            !clear(map.cell({ x: a, y: y + 1, z: b })) ||
            map.cell({ x: a, y: y - 1, z: b }) === "magma_block" ||
            !usableFloor.test(map.cell({ x: a, y: y - 1, z: b }) ?? "") ||
            ![1, 2, 3, 4].some((d) =>
              [y, y + 1].every((h) =>
                usableFloor.test(
                  map.cell({ x: a - d * dx, y: h, z: b - d * dz }) ?? "",
                ),
              ),
            )
          )
            break;
          reach = k;
        }
        return reach;
      };
      const delta = span(1) - span(-1);
      const along = Math.sign(delta) * Math.round(Math.abs(delta) / 2);
      if (Math.abs(along) < 2) continue;
      return {
        kind: "move_to",
        position: { x: x + along * dz + 0.5, y, z: z - along * dx + 0.5 },
        range: 0.45,
      };
    }
    if (n >= 12 && n + away > best) {
      best = n + away;
      exit = {
        kind: "move_to",
        position: { x: x + dx * n + 0.5, y, z: z + dz * n + 0.5 },
        range: 0.5,
      };
    }
  }
  return exit;
}

// If a pursuit cuts off the direct patrol leg, find a short route to
// the screened destination. Commit only to the first straight stretch,
// then reconsider the moving thrower from the new position.
export function screenedTurn(
  view: View,
  map: Worksite,
  witch: Mob,
  target: BodyBlockCoordinates,
  allowed: (p: BodyBlockCoordinates) => boolean,
): PlayerOperation | undefined {
  const p = view.self.position;
  const y = Math.floor(p.y);
  if (
    target.y !== y ||
    witch.distance < 3 ||
    Math.hypot(target.x + 0.5 - p.x, target.z + 0.5 - p.z) > 8 ||
    !behindCover(map, witch, target.x + 0.5, y, target.z + 0.5)
  )
    return;
  const origin = { x: Math.floor(p.x), y, z: Math.floor(p.z) };
  const queue = [[origin]];
  const visited = new Set([[origin.x, origin.z].join(",")]);
  const minimum = Math.min(4, witch.distance - 0.25);
  for (const path of queue) {
    const last = path.at(-1);
    if (!last) continue;
    if (
      Math.hypot(last.x - target.x, last.z - target.z) <= 1.45 &&
      behindCover(map, witch, last.x + 0.5, y, last.z + 0.5)
    ) {
      let end = path[1];
      if (!end) return;
      for (const step of path.slice(2)) {
        if (step.x !== origin.x && step.z !== origin.z) break;
        end = step;
      }
      return {
        kind: "move_to",
        position: { x: end.x + 0.5, y, z: end.z + 0.5 },
        range: 0.45,
      };
    }
    if (path.length > 16) continue;
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const x = last.x + dx,
        z = last.z + dz;
      const key = [x, z].join(",");
      if (visited.has(key)) continue;
      visited.add(key);
      const cell = { x, y, z };
      const floor = map.cell({ x, y: y - 1, z });
      if (
        Math.hypot(x + 0.5 - witch.position.x, z + 0.5 - witch.position.z) <
          minimum ||
        !allowed(cell) ||
        !clear(map.cell(cell)) ||
        !clear(map.cell({ x, y: y + 1, z })) ||
        floor === "magma_block" ||
        !usableFloor.test(floor ?? "")
      )
        continue;
      queue.push([...path, cell]);
    }
  }
}

// The destination of a short patrol may itself be a useful exit. Never
// run directly at the thrower. A short lateral crossing can still take
// us back toward cover before the thrower rounds the corner.
export function patrolExit(
  view: View,
  map: Worksite,
  witch: Mob,
  point: { x: number; y: number; z: number },
  allowed: (p: { x: number; y: number; z: number }) => boolean,
) {
  const p = view.self.position,
    x = point.x + 0.5,
    z = point.z + 0.5;
  const distance = Math.hypot(x - p.x, z - p.z);
  if (distance > 7 || point.y !== Math.floor(p.y) || witch.distance < 3)
    return false;
  const gap = Math.hypot(x - witch.position.x, z - witch.position.z);
  const lateral =
    distance <= 4.5 &&
    (view.self.health ?? 0) >= 16 &&
    gap >= 2.5 &&
    (witch.position.x - p.x) * (x - p.x) +
      (witch.position.z - p.z) * (z - p.z) <
      Math.SQRT1_2 * distance * witch.distance;
  if (
    !lateral &&
    (gap < 4 ||
      (gap < witch.distance + 1 && !behindCover(map, witch, x, point.y, z)))
  )
    return false;
  const steps = Math.ceil(distance * 4);
  for (let i = 1; i <= steps; i++) {
    const px = p.x + ((x - p.x) * i) / steps,
      pz = p.z + ((z - p.z) * i) / steps;
    const cell = { x: Math.floor(px), y: point.y, z: Math.floor(pz) };
    const floor = map.cell({ ...cell, y: point.y - 1 });
    if (
      !allowed(cell) ||
      !clear(map.cell(cell)) ||
      !clear(map.cell({ ...cell, y: point.y + 1 })) ||
      floor === "magma_block" ||
      !usableFloor.test(floor ?? "") ||
      Math.hypot(px - witch.position.x, pz - witch.position.z) <
        Math.min(lateral ? 2.5 : 4, witch.distance - 0.25)
    )
      return false;
  }
  return true;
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

function canShoot(mob: Mob) {
  const held = mob.equipment?.mainHand;
  return (
    ranged.has(mob.name) &&
    (held === undefined || held === "bow" || held === "crossbow")
  );
}

// The nearest mob alone does not tell us whether a stationary meal is
// safe. An archer behind a slower pursuer can still interrupt eating.
export function mealThreat(mobs: readonly Mob[]) {
  return (
    mobs.find(
      (m) =>
        canShoot(m) ||
        (m.name === "witch" && m.distance <= 14) ||
        (m.name === "drowned" &&
          (m.equipment?.mainHand === undefined ||
            m.equipment.mainHand === "trident")),
    ) ?? mobs.find((m) => m.distance < (m.name === "creeper" ? 9 : 5))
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
  if (map.cell(head) !== "air" || !clear(map.cell({ ...head, y: head.y - 1 })))
    return;
  const acrossX = Math.abs(dx) > Math.abs(dz);
  for (const sign of [-1, 1]) {
    const side = {
      ...head,
      x: head.x + (acrossX ? 0 : sign),
      z: head.z + (acrossX ? sign : 0),
    };
    if (!usableFloor.test(map.cell(side) ?? "")) return;
  }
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
  const top = { ...base, y: base.y + 1 };
  const bottom = map.cell(base);
  if (
    map.cell(top) !== "air" ||
    !usableFloor.test(map.cell({ ...base, y: base.y - 1 }) ?? "")
  )
    return;
  const needBase = bottom === "air";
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
// from a missing floor, or accept a drop larger than one block.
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
  // Only a confirmed shooter qualifies for trading distance for cover.
  const contacts = (view.perception.nearbyHostiles?.entities ?? []).filter(
    (m) =>
      !m.isPlayer &&
      m.kind !== "player" &&
      m.health !== 0 &&
      m.position.dimension === view.dimension &&
      hazards.some((h) => h.x === m.position.x && h.z === m.position.z),
  );
  let screen: PlayerOperation | undefined;
  let screenScore = -Infinity;
  let flankedScreen = false;
  const pursuedByWitch = contacts.find((m) => m.name === "witch");
  const shooters = contacts.filter((m) => ranged.has(m.name));
  // A pursuer can cover about four blocks during a seven-step leg.
  // Budget that distance before turning home across a blast threat or
  // multiple advancing melee contacts. Keep the ordinary exits available.
  const blastPursuit = !!home && contacts.some((m) => m.name === "creeper");
  const allowForAdvance =
    !!home &&
    (blastPursuit ||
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
  const seekMealCover =
    (view.self.health ?? 20) < 20 &&
    (view.self.food ?? 20) < 20 &&
    view.perception.nearbyHostiles?.source ===
      "client_received_unoccluded_nearby_hostiles" &&
    shooters.some(canShoot) &&
    hazards.every((h) =>
      shooters.some((m) => m.position.x === h.x && m.position.z === h.z),
    ) &&
    view.self.inventory.some((i) => i.count > 0 && routineFood(i.name));
  const minimumGap = Math.min(8, start - 0.25);
  // Only a lone, close thrower can justify trading distance for an
  // actual wall. Carry this gap through the body's diagonal replans.
  const screenGap =
    pursuedByWitch &&
    start < 9 &&
    hazards.every(
      (h) =>
        h.x === pursuedByWitch.position.x && h.z === pursuedByWitch.position.z,
    )
      ? Math.min(minimumGap, 3.5)
      : minimumGap;
  // In a concave bank even the first sideways step can cost one block.
  // Only consider that trade after a hit with a visible ranged threat.
  const archer =
    underFire &&
    view.perception.nearbyHostiles?.source ===
      "client_received_unoccluded_nearby_hostiles" &&
    start >= 6 &&
    start <= 12 &&
    shooters.find(
      (m) =>
        canShoot(m) &&
        Math.abs(m.position.y - p.y) <= 1 &&
        Math.hypot(m.position.x - p.x, m.position.z - p.z) <= start + 0.5,
    );
  const cornerGap = Math.max(5, start - 1.35);
  let turn: PlayerOperation | undefined;
  let turnScore = -Infinity;
  let shelter: PlayerOperation | undefined;
  let shelterScore = -Infinity;
  const seen = new Map<string, number>();
  const air = (name: string | null) =>
    clear(name) ||
    /^(short_grass|tall_grass|fern|wildflowers|leaf_litter|pink_petals|torch|wall_torch|snow|dandelion|poppy|[a-z_]+_torch)$/u.test(
      name ?? "",
    );
  let best = -Infinity;
  let result: PlayerOperation | undefined;
  const blasts = contacts
    .filter((m) => m.name === "creeper" && m.distance <= blastWatchRadius)
    .map(({ position: h }) => ({
      ...h,
      gap: Math.hypot(h.x - p.x, h.z - p.z),
    }));
  let blastExit: PlayerOperation | undefined;
  let blastScore = -Infinity;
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
  let breakaway: PlayerOperation | undefined;
  let breakawayScore = -Infinity;
  let returnExit: PlayerOperation | undefined;
  let returnScore = -Infinity;
  let flank: PlayerOperation | undefined;
  let flankScore = -Infinity;
  const exit = (x: number, y: number, z: number): PlayerOperation => ({
    kind: "move_to",
    position: { x: x + 0.5, y, z: z + 0.5 },
    range: 0.5,
  });
  for (const n of nodes) {
    // A six-block wall can take more than seven steps to round even
    // when both corners are inside the same observed neighbourhood.
    if (n.steps >= (pursuedByWitch ? 13 : 7)) continue;
    for (const [dx, dz] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ] as const) {
      const x = n.x + dx,
        z = n.z + dz;
      for (const y of [n.y, n.y + 1, n.y - 1]) {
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
        if (y > n.y && !air(map.cell({ x: n.x, y: y + 1, z: n.z }))) continue;
        if (y < n.y && !air(cell(n.y + 1))) continue;
        const gap = separation(x + 0.5, z + 0.5);
        const closest = Math.min(n.closest, gap);
        const id = [
          x,
          y,
          z,
          (!!home || shooters.length > 0) && closest >= minimumGap,
          !!archer && closest >= cornerGap,
          !!pursuedByWitch && closest >= screenGap,
        ].join(",");
        const risk =
          n.risk +
          (base === "magma_block" ? 8 : 0) +
          Math.max(0, Math.min(2, start) - gap) * 2 +
          (door ? 0.3 : 0) +
          Math.abs(y - n.y) * 0.15;
        if ((seen.get(id) ?? Infinity) <= risk) break;
        seen.set(id, risk);
        // A closer zombie can mask a shrinking gap to a creeper in
        // the shared minimum. Only promote exits clear of each blast.
        const blastSafe =
          n.blastSafe &&
          blasts.every(
            (h) => Math.hypot(x + 0.5 - h.x, z + 0.5 - h.z) >= h.gap,
          );
        nodes.push({ x, y, z, risk, closest, blastSafe, steps: n.steps + 1 });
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
        if (
          archer &&
          n.steps < 6 &&
          risk <= 0.45 &&
          closest >= cornerGap &&
          Math.hypot(ux, uz) >= 2 &&
          Math.abs(
            ux * (archer.position.z - p.z) - uz * (archer.position.x - p.x),
          ) >=
            1.8 * Math.hypot(archer.position.x - p.x, archer.position.z - p.z)
        ) {
          const screened = shooters.every((m) =>
            behindCover(map, m, x + 0.5, y, z + 0.5),
          );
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
        // A pursuer moves while the runner turns. Prefer the middle of a
        // continuous wall to a distant spot screened only by its end.
        if (
          pursuedByWitch &&
          closest >= screenGap &&
          gap >= Math.max(3, screenGap) &&
          risk <= 0.6
        ) {
          const towardX = Math.sign(pursuedByWitch.position.x - x - 0.5);
          const towardZ = Math.sign(pursuedByWitch.position.z - z - 0.5);
          const span = (a: number, b: number) => {
            if (!a && !b) return 0;
            const solid = (k: number) =>
              [y, y + 1].every((h) =>
                usableFloor.test(
                  map.cell({ x: x + a + k * b, y: h, z: z + b - k * a }) ?? "",
                ),
              );
            if (!solid(0) || !solid(-1) || !solid(1)) return 0;
            return solid(-2) && solid(2) ? 2 : 1;
          };
          const protectedLanding = behindCover(
            map,
            pursuedByWitch,
            x + 0.5,
            y,
            z + 0.5,
          );
          // At the exact end of a wall the attacker can be aligned with
          // both faces. Keep moving along the wall until it can screen us.
          const depth = protectedLanding
            ? Math.max(span(towardX, 0), span(0, towardZ))
            : start < 6 && gap > start + 1.5 && n.steps < 6
              ? Math.max(span(1, 0), span(-1, 0), span(0, 1), span(0, -1))
              : 0;
          const value =
            (protectedLanding ? 10 : 0) +
            depth * 3 -
            0.4 * n.steps -
            risk +
            Math.min(gap, 8) * 0.15;
          // A spot we just fled has already been flanked. Switching
          // between the two faces repeatedly keeps us in splash range.
          const flanked =
            trail.filter(
              (t) =>
                Math.abs(t.y - y) < 2 &&
                Math.hypot(t.x - x - 0.5, t.z - z - 0.5) < 3,
            ).length >= 2;
          if (depth && value - (flanked ? 12 : 0) > screenScore) {
            flankedScreen = flanked;
            screen = exit(x, y, z);
            screenScore = value - (flanked ? 12 : 0);
          }
        }
        if (n.steps >= 7) break;
        // Keep a covered exit even if a longer, exposed route is open.
        // Without a meal to protect, retain the ordinary lateral fallback.
        if (
          (seekMealCover || gap <= start + 0.4) &&
          shooters.length &&
          start >= 5 &&
          closest >= minimumGap &&
          gap >= start - 0.25 &&
          risk <= 0.6 &&
          Math.hypot(ux, uz) >= 1.5 &&
          score > shelterScore &&
          shooters.every((m) => behindCover(map, m, x + 0.5, y, z + 0.5))
        ) {
          shelter = exit(x, y, z);
          shelterScore = score;
        }
        if (gap > start + 0.4) {
          if (score > best) {
            best = score;
            result = exit(x, y, z);
          }
          // At the edge of a block, centring in place can outscore a
          // side exit after a recent turn or a step up. Keep a real
          // escape that does not cut across another threat.
          if (
            blasts.length &&
            blastSafe &&
            Math.hypot(ux, uz) >= 1.5 &&
            closest >= minimumGap &&
            risk <= 0.6 &&
            score > blastScore
          ) {
            blastScore = score;
            blastExit = exit(x, y, z);
          }
        }
        if (
          home &&
          !reversal &&
          // An arc around a pursuer can briefly increase the distance
          // home. A retreat that always widens both gaps cannot turn back.
          distance > (blastPursuit ? 6 : Math.max(6, buffer - 3)) &&
          // A thrower keeps pace with a walk. A short turn toward home
          // inside its pursuit range can lead straight into another splash.
          gap >=
            (pursuedByWitch && distance < 32
              ? Math.max(16, start + 4)
              : Math.max(9, start - 1)) &&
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
            breakaway = exit(x, y, z);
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
            flank = exit(x, y, z);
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
            returnExit = exit(x, y, z);
          }
        }
        break;
      }
    }
  }
  // The body replans with its own movement costs, including diagonal
  // moves. Carry the same constraint to every replan of the chosen exit.
  if (screen && !(flankedScreen && result)) {
    preserveClearance?.(screenGap);
    return screen;
  }
  if (seekMealCover && shelter) {
    preserveClearance?.(minimumGap);
    return shelter;
  }
  if (
    blastExit &&
    result?.kind === "move_to" &&
    Math.hypot(result.position.x - p.x, result.position.z - p.z) < 1
  ) {
    preserveClearance?.(minimumGap);
    return blastExit;
  }
  returnExit = breakaway ?? returnExit ?? flank;
  if (returnExit || (!result && shelter)) preserveClearance?.(minimumGap);
  if (returnExit || result || shelter) return returnExit ?? result ?? shelter;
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
    (badlyHurt(v) && mobs.some((m) => m.distance <= 12))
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
    retreatActive && mobs.some((m) => m.name === "creeper" && m.distance <= 16)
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
export function travelContact(v: View, owner: string, evading?: number) {
  const exposed = exposedToMelee(v) || badlyHurt(v);
  const watchNew = !exposed && unarmed(v);
  const known = watchNew
    ? new Set(visibleThreats(v, owner).map((m) => m.id))
    : undefined;
  return (id: number, name: string) =>
    !(name === "witch" && id === evading) &&
    (name === "creeper" ||
      name === "enderman" ||
      exposed ||
      (watchNew && !known?.has(id)));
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

// Retain one observed contact per action, never its identifier. A larger
// gap can reflect the player running faster than a pursuing mob. Compare
// the mob's final position with the player's original footing as well.
export function meleeEvidence(result: PlayerOperationResult, owner: string) {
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
  private pursuer: (Contact & { holdUntil?: number }) | undefined;

  private approaching?: Contact & { closest: number };

  // With no exit, avoid switching back to a mining tool between drawing
  // a weapon and striking. Only a shrinking gap extends the short recheck.
  prepareContact(
    v: View,
    mob: Mob,
    body: PlayerBody,
    now: number,
    permitted: (op: PlayerOperation) => boolean,
  ): Step | undefined {
    if (
      !body.trackContact ||
      !exposedToMelee(v) ||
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
    const mob = mobs[0];
    if (
      !mob ||
      mobs.length !== 1 ||
      !meleeGroup.has(mob.name) ||
      mob.name === "enderman" ||
      !body.trackContact
    )
      return;
    const live = body.trackContact(mob.id);
    return () => {
      this.pursuer = { id: mob.id, live, expires: Date.now() + 30000 };
    };
  }

  counterPursuit(
    v: View,
    mobs: readonly Mob[],
    now: number,
  ): (Step & { confirmedHit?: () => void }) | undefined {
    const mob = mobs[0],
      contact = this.pursuer;
    if (
      !mob ||
      mobs.length !== 1 ||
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
