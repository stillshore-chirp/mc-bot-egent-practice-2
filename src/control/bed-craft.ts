import type { Point } from "../minecraft/survey.js";
import { distance, offset } from "./homestead.js";
import {
  move,
  offLimits,
  type Context,
  type Step,
  type World,
} from "./planning.js";
import type { Zone } from "./model.js";

// Get close enough for the workbench interaction before spending the boards.
// A failed craft can be reconsidered from a new stance, never with an
// unchanged recipe and position on the same failure cooldown.
export function bedCraft(
  w: World,
  c: Context,
  table: Point,
  item: string,
  zones: Zone[],
  eligible: (a: Step | undefined) => boolean,
): Step | undefined {
  const craft: Step = {
    phase: "拠点のベッドを製作",
    op: { kind: "craft", item, count: 1 },
  };
  const center = (p: Point) => offset(p, 0.5, 0, 0.5);
  if (
    distance(c.position, center(table)) <= 2.4 &&
    w.visibleFloor?.(offset(table)) !== false &&
    eligible(craft)
  )
    return craft;
  const cells = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const;
  const positions = cells
    .map(([x, z]) => offset(table, x, 0, z))
    .sort(
      (a, b) =>
        distance(center(a), c.position) - distance(center(b), c.position),
    );
  for (const p of positions) {
    if (
      Math.floor(c.position.x) === p.x &&
      Math.floor(c.position.z) === p.z &&
      Math.floor(c.position.y) === p.y
    )
      continue;
    if (
      offLimits(p, zones) ||
      offLimits(offset(p), zones) ||
      w.block(p) !== "air" ||
      w.block(offset(p)) !== "air" ||
      !/^(?:iron_block|stone|stone_bricks|dirt|grass_block|cobblestone|[a-z_]+_planks|andesite|granite|diorite|bricks)$/u.test(
        w.block(offset(p, 0, -1)) ?? "",
      )
    )
      continue;
    const step = move(p, "寝床用の作業台の横へ移動", 0.65);
    if (eligible(step)) return step;
  }
}
