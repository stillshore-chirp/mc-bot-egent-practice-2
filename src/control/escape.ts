import { surfaceRoutes } from "./prospect.js";
import { cell, passageLegLength, startsStair } from "./gallery.js";
import { offset, reservedSite } from "./homestead.js";
import { move, type Context, type World, type Step } from "./planning.js";
import type { RoomState } from "./model.js";
import type { Point } from "../minecraft/survey.js";

const rock = /^(stone|diorite|andesite|granite|tuff|deepslate)$/u;
const air = /^(air|cave_air)$/u;
export function supportsPlayer(w: World, c: Context, s: RoomState, p: Point) {
  const q = cell(c.position);
  if (p.y >= q.y) return false;
  // Protect the whole footprint, including the two cells while straddling an edge.
  if (
    Math.abs(c.position.x - p.x - 0.5) < 0.81 &&
    Math.abs(c.position.z - p.z - 0.5) < 0.81
  )
    return true;
  const a = s.experience?.passage;
  if (a && s.experience?.dimension === c.dimension && p.y < a.origin.y) {
    const x = p.x - a.origin.x,
      z = p.z - a.origin.z;
    const along = x * a.dx + z * a.dz;
    if (
      along >= 0 &&
      along <= Math.max(passageLegLength, a.walkedTo ?? 0) &&
      x * a.dz === z * a.dx
    )
      return true;
  }
  // Outside the return lane, keep a firm landing under any shallow cut.
  return q.y - p.y > 1 || !rock.test(w.block(offset(p, 0, -1)) ?? "");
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
