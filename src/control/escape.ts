import { failedAscent } from "./provision-policy.js";
import { surfaceRoutes } from "./prospect.js";
import {
  cell,
  standingCell,
  galleryFloor,
  passageLegLength,
  startsStair,
} from "./gallery.js";
import { distance, offset, reservedSite } from "./homestead.js";
import { move, type Context, type World, type Step } from "./planning.js";
import type { RoomState } from "./model.js";
import { key, type Point } from "../minecraft/survey.js";

const rock = /^(stone|diorite|andesite|granite|tuff|deepslate)$/u;
const air = /^(air|cave_air)$/u;
export function supportsPlayer(
  w: World,
  c: Context,
  s: RoomState,
  p: Point,
  overlap = 0.81,
) {
  const q = standingCell(w, c.position);
  if (p.y >= q.y) return false;
  // Protect the whole footprint, including the two cells while straddling an edge.
  if (
    Math.abs(c.position.x - p.x - 0.5) < overlap &&
    Math.abs(c.position.z - p.z - 0.5) < overlap
  )
    return true;
  const a = s.experience?.passage;
  if (a && s.experience?.dimension === c.dimension && p.y < a.origin.y) {
    const x = p.x - a.origin.x,
      z = p.z - a.origin.z;
    const along = x * a.dx + z * a.dz;
    // Only lower a single new tread immediately ahead of a confirmed
    // tip. Keep the conservative span for older or incomplete walks.
    const nextTread =
      s.experience.depart !== undefined &&
      a.at >= s.experience.depart &&
      a.at <= Date.now() &&
      a.walkedTo !== undefined &&
      !a.refill?.length &&
      !a.turns?.some((t) => t.x === p.x && t.z === p.z && t.y === p.y + 1) &&
      along === a.walkedTo + 1 &&
      q.x === a.origin.x + a.walkedTo * a.dx &&
      q.z === a.origin.z + a.walkedTo * a.dz &&
      q.y === a.origin.y &&
      p.y === q.y - 1 &&
      air.test(w.block(offset(p)) ?? "") &&
      air.test(w.block(offset(p, 0, 2)) ?? "");
    if (
      along >= 0 &&
      along <= Math.max(passageLegLength, a.walkedTo ?? 0) &&
      x * a.dz === z * a.dx &&
      !nextTread
    )
      return true;
  }
  // A vein below a ledge is not supporting the player when there
  // is an open approach beside it. Recheck the adjacent landing at dig time.
  if (!galleryFloor(w.block(offset(p, 0, -1)) ?? "") || startsStair(w, p))
    return true;
  if (q.y - p.y <= 1) return false;
  return ![
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ].some(([dx, dz]) => {
    const side = offset(p, dx, 0, dz);
    return (
      air.test(w.block(side) ?? "") &&
      air.test(w.block(offset(side)) ?? "") &&
      galleryFloor(w.block(offset(side, 0, -1)) ?? "")
    );
  });
}

// Climb out of a witnessed one-cell shaft using one lateral notch, never
// dig the support under the player. Unobserved material can only veto.
export function escapeStep(
  s: RoomState,
  w: World,
  c: Context,
  reject: (p: Point) => boolean,
  hand: string | undefined,
): Step | undefined {
  const e = s.experience,
    a = e?.passage;
  if (
    !e ||
    !a ||
    !e.depart ||
    a.at < e.depart ||
    a.at > Date.now() ||
    c.dimension !== e.dimension ||
    c.health <= 0 ||
    s.locks.includes("move_to")
  )
    return;
  const { origin, dx, dz } = a;
  const q = cell(c.position),
    depth = origin.y - q.y;
  const n = (q.x - origin.x) * dx + (q.z - origin.z) * dz;
  if (
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    n < 2 ||
    n > (a.walkedTo ?? passageLegLength) ||
    depth < 1 ||
    depth > 2 ||
    origin.x + n * dx !== q.x ||
    origin.z + n * dz !== q.z
  )
    return;
  const back = (i: number, y: number) => offset(q, -dx * i, y, -dz * i);
  const block = (p: Point) => w.block(p) ?? "";
  const ledge = back(1, 1),
    floor = back(1, 0);
  const forbidden = (p: Point) => reject(p) || reservedSite(s, c.dimension, p);
  const clear = (p: Point) => air.test(block(p)) || block(p) === "torch";
  for (let i = 0; i <= depth; i++) {
    const p = back(i, i);
    if ([p, offset(p), back(i, -1 + i)].some(forbidden)) return;
    if ((i !== 1 || depth !== 2) && !clear(p)) return;
    if (
      !clear(offset(p)) ||
      (!rock.test(block(back(i, i - 1))) &&
        block(back(i, i - 1)) !== "cobblestone")
    )
      return;
    if (i < depth && !clear(back(i, i + 2))) return;
  }

  if (depth === 2 && !clear(ledge)) {
    const wall = block(ledge);
    if (
      !rock.test(wall) ||
      !rock.test(block(floor)) ||
      !w.visibleFloor?.(offset(ledge)) ||
      ![back(2, 1), offset(ledge, dz, 0, -dx), offset(ledge, -dz, 0, dx)].every(
        (p) => rock.test(block(p)),
      )
    )
      return;
    const pick = [
      "stone_pickaxe",
      "iron_pickaxe",
      "diamond_pickaxe",
      "netherite_pickaxe",
    ].find((k) => c.stock[k]);
    if (!pick || s.locks.includes("dig")) return;
    return hand === pick
      ? {
          op: { kind: "dig", position: ledge },
          expectedBlock: wall,
          phase: "採掘跡の側面に一段の出口を作る",
        }
      : {
          op: { kind: "equip", item: pick, destination: "hand" },
          phase: "採掘跡からの脱出を準備",
        };
  }
  return move(ledge, "採掘跡から一段ずつ通路に戻る", 0.55);
}

// A cut in an old gallery may have disconnected the return stairs.
// Walk first. Consider lowering one lip only when that would reconnect
// several higher, observed treads. Never excavate towards unknown terrain.
export function reconnectAscent(
  s: RoomState,
  w: World,
  c: Context,
  reject: (p: Point) => boolean,
  free: Context["stock"],
  hand: string | undefined,
  home: Point,
  available: (step: Step) => boolean = () => true,
): Step | undefined {
  const e = s.experience,
    here = standingCell(w, c.position);
  if (
    !e?.passage ||
    e.depart !== undefined ||
    e.dimension !== c.dimension ||
    c.health <= 0 ||
    s.locks.includes("move_to") ||
    home.y - here.y < 8 ||
    !failedAscent(s, c.dimension, here.y, Date.now(), e.passage.at)
  )
    return;
  const blocked = (p: Point) => reject(p) || reservedSite(s, c.dimension, p);
  const terrain = (p: Point) => {
    const b = w.block(p);
    if (air.test(b ?? "")) return "air";
    return b;
  };
  const open = (p: Point) => /^(air|torch|wall_torch)$/u.test(terrain(p) ?? "");
  const safe = (p: Point) => w.safeApproach?.(p, "ascent") === true;
  const nearby = [here];
  const ascent = (cut?: Point) => {
    const block = (p: Point) =>
      cut && key(p) === key(cut) ? "air" : terrain(p);
    const targets: Point[] = [];
    const unsafe = new Set<Point>();
    surfaceRoutes(
      { block },
      cut ?? here,
      (p) =>
        blocked(p) ||
        /^(magma_block|fire|soul_fire|sweet_berry_bush|wither_rose)$/u.test(
          block(p) ?? "",
        ),
      14,
      (p, prev) => {
        if (unsafe.has(prev) || !safe(p)) {
          unsafe.add(p);
          return;
        }
        if (!cut && p.y === here.y && distance(p, here) <= 8) nearby.push(p);
        if (
          p.y >= here.y + 3 &&
          p.y <= home.y &&
          distance(p, home) < distance(here, home) - 0.5 &&
          (w.blockLight?.(p) ?? 0) >= 2
        )
          targets.push(p);
      },
      (b) => rock.test(b) || b === "cobbled_deepslate" || b.endsWith("_stairs"),
    )();
    return targets.sort((a, b) => distance(a, home) - distance(b, home));
  };
  const climb = (p: Point) => move(p, "接続した階段を上り帰路を進む", 0.5);
  const rise = ascent();
  // A failed upper landing must not suppress the steps below it. And a
  // cooldown alone never justifies cutting a second route to the same stairs.
  if (rise.length) return rise.map(climb).find(available);
  if (s.locks.includes("dig")) return;
  const pick = [hand, ...Object.keys(free)].find(
    (k) => k?.endsWith("_pickaxe") && (free[k] ?? 0) > 0,
  );
  if (!pick || (hand !== pick && s.locks.includes("equip"))) return;
  const sides = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (const p of nearby) {
    if (blocked(p) || !open(offset(p, 0, 2)) || !safe(p)) continue;
    for (const [dx, dz] of sides) {
      const lip = offset(p, dx, 1, dz),
        wall = terrain(lip);
      if (
        !wall ||
        !rock.test(wall) ||
        blocked(lip) ||
        !rock.test(terrain(offset(lip, 0, -1)) ?? "") ||
        blocked(offset(lip, 0, -1)) ||
        !open(offset(lip)) ||
        !open(offset(lip, 0, 2)) ||
        blocked(offset(lip)) ||
        blocked(offset(lip, 0, 2)) ||
        !sides.every(([x, z]) => {
          const q = offset(lip, x, 0, z);
          return rock.test(terrain(q) ?? "") || terrain(q) === "air";
        }) ||
        !ascent(lip).some((q) => available(climb(q)))
      )
        continue;
      if (p !== here) {
        const approach = move(p, "帰路の段差に近づき足元を再確認", 0.5);
        if (available(approach)) return approach;
        continue;
      }
      if (!w.visibleFloor?.(offset(lip))) continue;
      if (hand !== pick)
        return {
          op: { kind: "equip", item: pick, destination: "hand" },
          phase: "帰路の段差を整える準備",
        };
      return {
        op: { kind: "dig", position: lip },
        expectedBlock: wall,
        phase: "岩を一段下げて帰路の階段につなぐ",
      };
    }
  }
}
// A failed high destination can be separated from our last stair by one
// missing step. Work locally even if an interruption cleared the trip flags.
// Require a witnessed cut and an intact staircase beyond it. Only spend a
// block if it connects the two sides, never just to gain elevation.
export function rejoinStair(
  s: RoomState,
  w: World,
  c: Context,
  reject: (p: Point) => boolean,
  free: Context["stock"],
): Step | undefined {
  const e = s.experience,
    here = cell(c.position);
  if (
    e?.dimension !== c.dimension ||
    e.passage ||
    c.health <= 0 ||
    s.locks.includes("move_to") ||
    !s.workMisses?.length
  )
    return;
  // Retry limits belong to the destination, but an escape belongs to
  // this descent. A later expedition or a new cut starts a fresh approach.
  let since = e.depart ?? 0;
  for (const site of e.sites)
    if (site.result === "新しい岩面" && site.key.startsWith("probe/"))
      since = Math.max(since, site.at);
  if (!failedAscent(s, c.dimension, here.y, Date.now(), since)) return;
  const blocked = (p: Point) =>
    reject(p) ||
    reservedSite(s, c.dimension, p) ||
    /^(magma_block|fire|soul_fire|sweet_berry_bush|wither_rose)$/u.test(
      w.block(p) ?? "",
    );
  const terrain = (p: Point) => {
    const b = w.block(p);
    return b === "cave_air" ? "air" : b;
  };
  const solid = (p: Point) =>
    rock.test(terrain(p) ?? "") || terrain(p) === "cobblestone";
  const goals: Point[] = [];
  for (const site of e.sites) {
    if (site.result !== "新しい岩面" || !site.key.startsWith("probe/"))
      continue;
    const [, x, y, z] = site.key.split("/").map(Number);
    if (
      x === undefined ||
      y === undefined ||
      z === undefined ||
      ![x, y, z].every(Number.isSafeInteger) ||
      y < here.y ||
      y > here.y + 8 ||
      Math.hypot(x - here.x, z - here.z) > 8
    )
      continue;
    // The newly placed block and the lip also look like two stairs.
    // Release only on a tread of the recorded cut itself.
    if (
      here.x === x &&
      here.z === z &&
      y <= here.y + 2 &&
      startsStair(w, offset(here, 0, -1))
    )
      return;
    for (const depth of [1, 2, 3]) {
      const floor = { x, y: y - depth, z };
      if (
        floor.y < here.y ||
        !solid(floor) ||
        !startsStair(w, floor) ||
        blocked(floor)
      )
        continue;
      goals.push(offset(floor));
      break;
    }
  }
  if (!goals.length) return;
  goals.sort((a, b) => a.y - b.y);
  const extra = (n: string) =>
    n === "tuff" || n === "deepslate" || n === "cobbled_deepslate";
  const nearby = [here];
  const reachable = surfaceRoutes(
    { block: terrain },
    here,
    blocked,
    12,
    (p) => {
      if (p.y === here.y && Math.hypot(p.x - here.x, p.z - here.z) <= 3)
        nearby.push(p);
    },
    extra,
  );
  for (const goal of goals) {
    if (reachable(goal)) return move(goal, "試掘の階段に合流", 0.45);
  }
  if (s.locks.includes("place")) return;
  const item = [
    "cobblestone",
    "cobbled_deepslate",
    "stone",
    "andesite",
    "diorite",
    "granite",
  ].find((n) => (free[n] ?? 0) > 0);
  if (!item) return;
  const open = (p: Point) => terrain(p) === "air" && !blocked(p);
  const adjacent = (a: Point, b: Point) =>
    Math.abs(a.x - b.x) + Math.abs(a.z - b.z) === 1;
  let approach: Step | undefined;
  for (const p of nearby) {
    const floor = offset(p, 0, -1);
    if (
      !solid(floor) ||
      blocked(floor) ||
      ![p, offset(p), offset(p, 0, 2), offset(p, 0, 3)].every(open)
    )
      continue;
    const side = nearby.find(
      (q) =>
        adjacent(q, p) &&
        !blocked(q) &&
        !blocked(offset(q, 0, -1)) &&
        open(offset(q, 0, 2)),
    );
    if (!side) continue;
    const simulated = {
      block: (q: Point) =>
        q.x === p.x && q.y === p.y && q.z === p.z ? "cobblestone" : terrain(q),
    };
    const connects = surfaceRoutes(
      simulated,
      offset(p),
      blocked,
      12,
      undefined,
      extra,
    );
    if (!goals.some((goal) => connects(goal))) continue;
    if (
      !adjacent(here, p) ||
      (Math.abs(c.position.x - p.x - 0.5) < 0.81 &&
        Math.abs(c.position.z - p.z - 0.5) < 0.81)
    ) {
      approach ??= move(side, "足場の設置位置から離れる", 0.3);
      continue;
    }
    return {
      phase: "空洞から階段に戻る足場を置く",
      expectedBlock: w.block(p) ?? "air",
      op: { kind: "place", position: p, item, face: "up" },
    };
  }
  return approach;
}

// Repair a single missing tread only at our own recorded cut. The opening
// may be behind us when pathfinding first discovers the broken stair.
export function restoreTread(
  s: RoomState,
  w: World,
  c: Context,
  reject: (p: Point) => boolean,
  free: Context["stock"],
): Step | undefined {
  const e = s.experience;
  if (
    !e?.depart ||
    e.dimension !== c.dimension ||
    s.locks.includes("place") ||
    s.locks.includes("move_to")
  )
    return;
  const item = [
    "cobblestone",
    "cobbled_deepslate",
    "stone",
    "andesite",
    "diorite",
    "granite",
  ].find((n) => (free[n] ?? 0) > 0);
  if (!item) return;
  const here = cell(c.position);
  const blocked = (p: Point) => reject(p) || reservedSite(s, c.dimension, p);
  const support = (p: Point) =>
    /^(?:cobblestone|cobbled_deepslate|stone|tuff|deepslate|andesite|diorite|granite)$/u.test(
      w.block(p) ?? "",
    );
  for (const site of e.sites) {
    if (
      site.at < e.depart ||
      site.at > Date.now() ||
      site.result !== "新しい岩面" ||
      !site.key.startsWith("probe/")
    )
      continue;
    const [, x, y, z] = site.key.split("/").map(Number);
    if (
      x === undefined ||
      y === undefined ||
      z === undefined ||
      ![x, y, z].every(Number.isSafeInteger) ||
      y + 1 !== here.y ||
      Math.hypot(here.x - x, here.z - z) > 7
    )
      continue;
    const p = { x, y, z },
      below = offset(p, 0, -1);
    if (
      blocked(p) ||
      blocked(below) ||
      w.block(p) !== "air" ||
      !support(below) ||
      !startsStair(w, p)
    )
      continue;
    const connected = surfaceRoutes(
      w,
      here,
      blocked,
      9,
      undefined,
      (n) => n === "tuff" || n === "deepslate",
    );
    const adjacent = (
      [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const
    )
      .map(([dx, dz]) => offset(p, dx, 1, dz))
      .filter(
        (q) =>
          !blocked(q) &&
          !blocked(offset(q)) &&
          !blocked(offset(q, 0, -1)) &&
          support(offset(q, 0, -1)) &&
          connected(q),
      );
    if (adjacent.some((q) => q.x === here.x && q.z === here.z)) {
      if (
        Math.abs(c.position.x - x - 0.5) < 0.81 &&
        Math.abs(c.position.z - z - 0.5) < 0.81
      )
        continue;
      return {
        phase: "採掘で欠けた階段を一段補修",
        expectedBlock: "air",
        op: { kind: "place", item, position: p, face: "up" },
      };
    }
    if (adjacent[0])
      return move(adjacent[0], "階段補修のため欠損の横へ移動", 0.5);
  }
}

// At a cave waterline with just one air cell, expose a bank one cut at
// a time. Re-read the waterline, bank and overhead clearance after each cut.
export function caveBank(
  s: RoomState,
  w: World,
  c: Context,
  reject: (p: Point) => boolean,
  hand?: string,
): Step | undefined {
  const home = s.landmarks?.home ?? s.landmarks?.bed;
  const q = cell(c.position);
  if (
    !home ||
    home.y - q.y < 8 ||
    s.mode !== "auto" ||
    s.locks.includes("move_to") ||
    w.block(q) !== "water" ||
    !air.test(w.block(offset(q)) ?? "")
  )
    return;
  const ceiling = offset(q, 0, 2);
  const blocked = (p: Point) => reject(p) || reservedSite(s, c.dimension, p);
  const clear = (p: Point) =>
    air.test(w.block(p) ?? "") || w.block(p) === "torch";
  const stone = (p: Point) =>
    rock.test(w.block(p) ?? "") || w.block(p) === "cobblestone";
  if (blocked(ceiling)) return;
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const base = offset(q, dx, 0, dz),
      feet = offset(base),
      head = offset(feet);
    if (!stone(base) || [base, feet, head].some(blocked)) continue;
    const cuts = [ceiling, feet, head].filter((p) => !clear(p));
    if (!cuts.length)
      return move(feet, "地下水面から掘り開いた岸へ上がる", 0.6);
    const target = cuts[0];
    if (
      !target ||
      s.locks.includes("dig") ||
      !cuts.every(stone) ||
      !w.visibleFloor?.(offset(target))
    )
      continue;
    const pick = [
      "stone_pickaxe",
      "iron_pickaxe",
      "diamond_pickaxe",
      "netherite_pickaxe",
      "wooden_pickaxe",
    ].find((k) => c.stock[k]);
    if (!pick) return;
    if (hand !== pick)
      return {
        phase: "地下の岸を開く準備",
        op: { kind: "equip", item: pick, destination: "hand" },
      };
    return {
      phase: "地下の岸に出口を掘る",
      expectedBlock: w.block(target) ?? "",
      op: { kind: "dig", position: target },
    };
  }
}
