import { cell, passageLegLength } from "./gallery.js";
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
    if (
      [p, offset(p), back(i, -1 + i)].some(forbidden) ||
      !w.safeApproach?.(p, "supply")
    )
      return;
    if ((i !== 1 || depth !== 2) && !clear(p)) return;
    if (
      !clear(offset(p)) ||
      (!rock.test(block(back(i, i - 1))) &&
        block(back(i, i - 1)) !== "cobblestone")
    )
      return;
    if (i < depth && !clear(back(i, i + 2))) return;
  }
  if ((w.blockLight?.(back(depth, depth)) ?? 0) < 3) return;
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
