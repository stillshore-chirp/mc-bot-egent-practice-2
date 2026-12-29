import { key, type Point } from "../minecraft/survey.js";
import { adjoinsConstruction, treeSoil } from "../minecraft/timber.js";
import { distance, offset, overworld, reservedSite } from "./homestead.js";
import type { RoomState } from "./model.js";
import { move, type Step, type Context, type World } from "./planning.js";

export type Stump = NonNullable<RoomState["stumps"]>[number];

// One verified trunk removal gives us one planting spot. Never leave a
// single dark/pale oak on its own: these need a complete 2x2 footprint.
export function rememberStump(
  s: RoomState,
  dimension: string,
  root: Point,
  log: string,
) {
  if (
    !overworld(dimension) ||
    !/^(?:oak|birch|spruce|jungle|cherry|acacia|mangrove)_log$/u.test(log)
  )
    return false;
  const sapling =
    log === "mangrove_log"
      ? "mangrove_propagule"
      : log.slice(0, -4) + "_sapling";
  s.stumps = [
    { dimension, root, sapling },
    ...(s.stumps ?? []).filter(
      (t) => t.dimension !== dimension || key(t.root) !== key(root),
    ),
  ].slice(0, 24);
  return true;
}

export function canPlant(s: RoomState, w: World, c: Context, t: Stump) {
  const { dimension, root } = t;
  const soil = offset(root, 0, -1);
  if (
    c.dimension !== dimension ||
    distance(c.position, offset(root, 0.5, 0, 0.5)) > 4 ||
    w.block(root) !== "air" ||
    !treeSoil.has(w.block(soil) ?? "") ||
    reservedSite(s, dimension, root) ||
    reservedSite(s, dimension, soil) ||
    s.repairs.some(
      (r) => r.dimension === dimension && distance(r.position, root) <= 2,
    ) ||
    (s.forest?.dimension === dimension && distance(s.forest.work, root) <= 2) ||
    adjoinsConstruction((p) => w.block(p), root) ||
    (!onStump(c, t) && w.visibleFloor?.(root, true) === false)
  )
    return false;
  // Keep entrances, service aisles and farm edges clear even outside zones.
  for (let x = -1; x <= 1; x++)
    for (let z = -1; z <= 1; z++) {
      const near = offset(root, x, 0, z);
      if (
        /(?:dirt_path|farmland|_planks|_slab|_stairs|bricks|cobblestone)$/u.test(
          w.block(offset(near, 0, -1)) ?? "",
        ) ||
        /(?:chest|barrel|furnace|crafting_table|_door|_gate|_bed|rail|pressure_plate|ladder|_sapling|propagule)$/u.test(
          w.block(near) ?? "",
        )
      )
        return false;
    }
  // Allow the original canopy to decay. A new roof, wall or uncleared
  // trunk prevents growth, as does an unknown cell in the growth volume.
  for (let y = 1; y <= 8; y++) {
    const radius = y < 3 ? 0 : 1;
    for (let x = -radius; x <= radius; x++)
      for (let z = -radius; z <= radius; z++) {
        const p = offset(root, x, y, z);
        const block = w.block(p);
        if (
          (block !== "air" && !block?.endsWith("_leaves")) ||
          reservedSite(s, dimension, p)
        )
          return false;
      }
  }
  return true;
}

function onStump(c: Context, t: Stump) {
  const { x, z } = c.position;
  return (
    Math.abs(x - t.root.x - 0.5) < 0.81 && Math.abs(z - t.root.z - 0.5) < 0.81
  );
}

// Picking up the final log often leaves the player standing on the stump.
// Only take one step, on level open soil, with a free sapling already held.
export function plantStep(
  s: RoomState,
  w: World,
  c: Context,
  t: Stump,
  prefer?: Point,
): Step | undefined {
  const { root, sapling } = t;
  if (!onStump(c, t))
    return {
      phase: "伐採跡に苗木を植える",
      op: { kind: "place", item: sapling, position: root, face: "up" },
      expectedBlock: "air",
    };
  if (t.steppedAside || Math.abs(c.position.y - root.y) > 0.5) return;
  const options: Point[] = [];
  for (const [x, z] of [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const) {
    const p = offset(root, x, 0, z);
    const base = offset(p, 0, -1);
    if (
      w.block(p) === "air" &&
      w.block(offset(p)) === "air" &&
      treeSoil.has(w.block(base) ?? "") &&
      !reservedSite(s, t.dimension, p) &&
      !reservedSite(s, t.dimension, base)
    )
      options.push(p);
  }
  if (prefer)
    options.sort(
      (a, b) =>
        distance(offset(a, 0.5, 0, 0.5), prefer) -
        distance(offset(b, 0.5, 0, 0.5), prefer),
    );
  if (options[0]) return move(options[0], "苗木を植える足元を空ける", 0.25);
}
