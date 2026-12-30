import type { Point } from "../minecraft/survey.js";
import { key } from "../minecraft/survey.js";
import {
  distance,
  offset,
  overworld,
  reservedSite,
  withinYard,
} from "./homestead.js";
import type { RoomState, Stock } from "./model.js";
import {
  fieldPlanks,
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
// A chest label occupies a block but leaves the walking space clear.
// Placement and excavation still require their own exact block checks.
const walkThrough =
  /^(?:air|cave_air|torch|wall_torch|[a-z_]+_(?:button|wall_sign))$/u;
const floor =
  /^(?:[a-z_]+_planks|iron_block|stone|stone_bricks|cobblestone|grass_block|dirt|bricks|polished_andesite)$/u;
function cell(p: Point) {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}

// Follow the walkable interior from the work surface. A nearby exterior
// wall, the underside of a raised floor and the roof are not service cells.
function workshopGate(
  s: RoomState,
  w: World,
  c: Context,
  op: Step["op"] | "exit",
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
    op === "exit"
      ? home
      : op?.kind === "open_window" && op.target.kind === "block"
        ? op.target.position
        : op?.kind === "move_to"
          ? cell(op.position)
          : undefined;
  if (!target) return;
  const zones = s.zones.filter((z) => z.dimension === c.dimension);
  const clear = (p: Point) =>
    walkThrough.test(w.block(p) ?? "") &&
    walkThrough.test(w.block(offset(p)) ?? "") &&
    floor.test(w.block(offset(p, 0, -1)) ?? "");
  const allowed = (p: Point) =>
    !offLimits(p, zones) && !offLimits(offset(p), zones);
  const here = cell(c.position);
  const equipment =
    /^(?:chest|barrel|furnace|blast_furnace|crafting_table|[a-z_]+_bed)$/u;
  // A return can start well beyond the workshop. Require loaded equipment
  // and a complete walkable entry, irrespective of the trip distance.
  const inward =
    op !== "exit" &&
    distance(home, target) <= 12 &&
    equipment.test(w.block(target) ?? "");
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
    { door: Point; inside: Point; outside: Point; clearDirt: boolean }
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
      if (![q, p, outside].every(allowed)) continue;
      // An exit plan can clear a single obstruction on an intact landing.
      // Never infer permission to dig a floor or a wall from a blocked path.
      const clearDirt =
        op === "exit" &&
        w.block(outside) === "dirt" &&
        !s.locks.includes("dig") &&
        !reservedSite(s, c.dimension, outside) &&
        w.block(offset(outside)) === "air" &&
        floor.test(w.block(offset(outside, 0, -1)) ?? "");
      if (!clearDirt && !clear(outside)) continue;
      gates.set(key(q), { door: q, inside: p, outside, clearDirt });
    }
  }
  const [gate] = gates.values();
  if (gates.size !== 1 || !gate || cells.has(key(gate.outside))) return;
  const dx = gate.inside.x - gate.door.x,
    dz = gate.inside.z - gate.door.z;
  const flanks = (at: Point) =>
    [-1, 1].flatMap((sign) =>
      [1, 0].map((dy) => offset(at, dz * sign, dy, -dx * sign)),
    );
  const controls = (at: Point) =>
    flanks(at).filter((t) =>
      /^(?:lever|[a-z_]+_button)$/u.test(w.block(t) ?? ""),
    );
  const button = (parts: Point[]) =>
    parts.length === 1 &&
    parts[0] &&
    w.block(parts[0])?.endsWith("_button") &&
    !offLimits(parts[0], zones);
  const outer = controls(gate.outside);
  if (!button(outer)) return;
  const inner = controls(gate.inside);
  return {
    gate,
    here,
    inward,
    // Waking up can leave the player on top of a bed rather than
    // standing in an air cell. Do not flood through the bed as a route.
    inside:
      cells.has(key(here)) ||
      (w.block(here)?.endsWith("_bed") === true &&
        allowed(here) &&
        walkThrough.test(w.block(offset(here)) ?? "") &&
        sides.some(([x, z]) => cells.has(key(offset(here, x, 0, z))))),
    ready: !!button(inner),
    local: cells.has(key(target)) || distance(target, home) < 10,
    inner,
    outer,
    flanks,
    dx,
    dz,
  };
}

export function workshopAccess(
  s: RoomState,
  w: World,
  c: Context,
  op: Step["op"],
) {
  const entry = workshopGate(s, w, c, op);
  if (
    !entry?.ready ||
    entry.inside === entry.inward ||
    (!entry.inward && entry.local)
  )
    return;
  return passage(entry);
}

// Plan the survey from the landing without treating the door itself as
// walkable. The caller still needs a concrete reason to leave.
export function workshopExit(s: RoomState, w: World, c: Context) {
  const entry = workshopGate(s, w, c, "exit");
  if (entry?.ready && entry.inside)
    return { outside: entry.gate.outside, step: passage(entry) };
}

function passage(entry: NonNullable<ReturnType<typeof workshopGate>>) {
  const { gate, here, inward } = entry;
  const near = inward ? gate.outside : gate.inside,
    far = inward ? gate.inside : gate.outside;
  const cross = key(here) === key(near);
  return {
    ...move(
      cross ? far : near,
      cross ? "ボタンで鉄扉を通る" : "作業場の入口へ移動",
      0.65,
    ),
    workshopDoor: {
      door: gate.door,
      cross,
      ...(cross && gate.clearDirt ? { clearDirt: true as const } : {}),
    },
  };
}

// Carry the replacement before entering. Reconstruct the site from the
// loaded room every turn, including after reconnecting on the inside.
export function workshopButton(
  s: RoomState,
  w: World,
  c: Context,
  free: Stock,
) {
  const home = s.landmarks?.home;
  if (
    !home ||
    !withinYard(home, c.position) ||
    s.locks.includes("place") ||
    s.locks.includes("equip")
  )
    return;
  const entry = workshopGate(s, w, c, move(home, "").op);
  if (!entry?.inward || entry.inner.length) return;
  const { gate, inside, here, flanks, dx, dz } = entry;
  const outer = entry.outer[0];
  if (!outer) return;
  const jamb = offset(outer, dx, 0, dz);
  const building =
    /^(?:[a-z_]+_planks|iron_block|stone|stone_bricks|cobblestone|bricks|polished_andesite)$/u;
  if (!building.test(w.block(jamb) ?? "")) return;
  // Prefer the opposite jamb so the new control does not share the
  // outside button's supporting block.
  const side = flanks(gate.inside).sort(
    (a, b) => distance(b, outer) - distance(a, outer),
  );
  const circuit = (q: Point) => {
    const name = w.block(q);
    return (
      !name ||
      /redstone|pressure_plate|tripwire|repeater|comparator|observer|lever|_button$/u.test(
        name,
      )
    );
  };
  if (side.some((t) => circuit(t) || circuit(offset(t, dx, 0, dz)))) return;
  const position = side.find((t) => {
    const wall = offset(t, -dx, 0, -dz);
    return (
      t.y === gate.door.y + 1 &&
      w.block(t) === "air" &&
      building.test(w.block(wall) ?? "") &&
      ![t, wall].some(
        (p) =>
          reservedSite(s, c.dimension, p) ||
          s.repairs.some(
            (r) => r.dimension === c.dimension && key(r.position) === key(p),
          ),
      )
    );
  });
  if (!position) return;
  const items = Object.keys(free).filter((k) => free[k]);
  // Equipping the chosen item changes slot order before the placement
  // guard runs. Select the same type while both buttons remain available.
  const item = items.filter((k) => k.endsWith("_button")).sort()[0];
  if (!item) {
    if (s.locks.includes("craft")) return;
    for (const source of items) {
      if (!source.endsWith("_planks") && source !== "stone") continue;
      const button = source.replace(/_planks$/u, "") + "_button";
      const recipe = w.recipe(button, free);
      if (recipe?.input[source] && !recipe.missing && !recipe.table)
        return {
          phase: "退出用のボタンを作る",
          op: { kind: "craft" as const, item: button, count: recipe.count },
        };
    }
    return fieldPlanks(w, free);
  }
  if (inside && key(here) === key(gate.inside)) {
    const face =
      dx === 1 ? "east" : dx === -1 ? "west" : dz === 1 ? "south" : "north";
    return {
      phase: "作業場の退出用ボタンを復旧",
      expectedBlock: "air",
      op: { kind: "place", item, position, face },
    } satisfies Step;
  }
  const cross = !inside && key(here) === key(gate.outside);
  return {
    ...move(
      inside || cross ? gate.inside : gate.outside,
      "退出用ボタンの復旧へ移動",
      0.65,
    ),
    workshopDoor: { door: gate.door, cross },
  };
}
