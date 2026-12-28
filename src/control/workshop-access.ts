import type { Point } from "../minecraft/survey.js";
import { key } from "../minecraft/survey.js";
import { distance, offset, overworld } from "./homestead.js";
import type { RoomState } from "./model.js";
import {
  move,
  offLimits,
  type Step,
  type Context,
  type World,
} from "./planning.js";

const sides = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
] as const;
const air = /^(?:air|cave_air|torch|wall_torch|[a-z_]+_button)$/u;
const floor =
  /^(?:[a-z_]+_planks|stone|stone_bricks|cobblestone|grass_block|dirt|bricks|polished_andesite)$/u;
function cell(p: Point) {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}

// Follow the walkable interior from the work surface. A nearby exterior
// wall, the underside of a raised floor and the roof are not service cells.
export function workshopAccess(
  s: RoomState,
  w: World,
  c: Context,
  op: Step["op"],
) {
  const home = s.landmarks?.home;
  if (
    !home ||
    (s.relay && key(s.relay.chest) === key(home)) ||
    !overworld(c.dimension) ||
    s.locks.includes("use") ||
    s.locks.includes("move_to")
  )
    return;
  const target =
    op?.kind === "open_window" && op.target.kind === "block"
      ? op.target.position
      : op?.kind === "move_to"
        ? cell(op.position)
        : undefined;
  if (!target) return;
  const zones = s.zones.filter((z) => z.dimension === c.dimension);
  const clear = (p: Point) =>
    air.test(w.block(p) ?? "") &&
    air.test(w.block(offset(p)) ?? "") &&
    floor.test(w.block(offset(p, 0, -1)) ?? "");
  const allowed = (p: Point) =>
    !offLimits(p, zones) && !offLimits(offset(p), zones);
  const here = cell(c.position);
  const equipment = /^(?:chest|barrel|furnace|blast_furnace|crafting_table)$/u;
  // A return can start well beyond the workshop. Require loaded equipment
  // and a complete walkable entry, irrespective of the trip distance.
  const inward =
    distance(home, target) <= 12 && equipment.test(w.block(target) ?? "");
  if (!inward && (here.y !== home.y || distance(here, home) > 12)) return;
  // A stack of chests can be approached only from the bottom storey.
  const base = { ...(inward ? target : home) };
  if (w.block(base) === "chest" && w.block(offset(base, 0, -1)) === "chest")
    base.y--;
  const cells = new Set<string>(),
    queue: Point[] = [];
  const add = (p: Point) => {
    if (!cells.has(key(p)) && clear(p)) {
      cells.add(key(p));
      queue.push(p);
    }
  };
  for (const [x, z] of sides) add(offset(base, x, 0, z));
  const gates = new Map<
    string,
    { door: Point; inside: Point; outside: Point }
  >();
  for (const p of queue) {
    // An open yard is not an enclosed workroom.
    if (cells.size > 144 || distance(p, base) > 14) return;
    for (const [x, z] of sides) {
      const q = offset(p, x, 0, z);
      if (w.block(q) !== "iron_door") {
        add(q);
        continue;
      }
      if (w.block(offset(q)) !== "iron_door") continue;
      const outside = offset(q, x, 0, z);
      if (!clear(outside) || ![q, p, outside].every(allowed)) continue;
      const hasButton = (at: Point) => {
        const controls = [-1, 1]
          .flatMap((sign) =>
            [0, 1].map((dy) => offset(at, z * sign, dy, -x * sign)),
          )
          .filter((t) => /^(?:lever|[a-z_]+_button)$/u.test(w.block(t) ?? ""));
        return (
          controls.length === 1 &&
          controls[0] &&
          w.block(controls[0])?.endsWith("_button") &&
          !offLimits(controls[0], zones)
        );
      };
      if (hasButton(p) && hasButton(outside))
        gates.set(key(q), { door: q, inside: p, outside });
    }
  }
  const [gate] = gates.values();
  if (
    gates.size !== 1 ||
    !gate ||
    cells.has(key(gate.outside)) ||
    cells.has(key(here)) === inward ||
    (!inward && (cells.has(key(target)) || distance(target, home) < 10))
  )
    return;
  const near = inward ? gate.outside : gate.inside,
    far = inward ? gate.inside : gate.outside;
  const cross = key(here) === key(near);
  return {
    ...move(
      cross ? far : near,
      cross ? "ボタンで鉄扉を通る" : "作業場の入口へ移動",
      0.65,
    ),
    workshopDoor: { door: gate.door, cross },
  };
}
