import { bedCraft } from "./bed-craft.js";
import type { PlayerBodyObservation } from "../minecraft/player-body.js";
import { key, type Point } from "../minecraft/survey.js";
import { distance, offset, overworld, reservedSite } from "./homestead.js";
import type { RoomState, Stock } from "./model.js";
import {
  fieldPlanks,
  move,
  offLimits,
  shearable,
  shearStep,
  type World,
  type Context,
  type Step,
} from "./planning.js";
import type { Stores, Trip } from "./storage.js";
import { workshopAccess } from "./workshop-access.js";

const floor =
  /^(?:[a-z_]+_planks|stone|stone_bricks|bricks|cobblestone|grass_block|dirt|andesite|polished_andesite|deepslate_tiles)$/u;
const sides = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

export function hasBed(s: RoomState, w: World, home: Point) {
  const bed = s.landmarks?.bed;
  if (bed && distance(home, bed) <= 24) {
    const block = w.block(bed);
    if (block == null || block.endsWith("_bed")) return true;
  }
  return w.beds?.().some((b) => distance(home, b.head) <= 24);
}

// The player looks at the top face of the support before placing. The head
// extends one block in the resulting facing direction. Avoid diagonal ties.
export function bedHead(s: RoomState, w: World, c: Context, foot: Point) {
  const dx = foot.x + 0.5 - c.position.x,
    dz = foot.z + 0.5 - c.position.z;
  if (
    Math.abs(Math.abs(dx) - Math.abs(dz)) < 0.25 ||
    Math.hypot(dx, dz) < 1 ||
    Math.hypot(dx, dz) > 3.4
  )
    return;
  const head =
    Math.abs(dx) > Math.abs(dz)
      ? offset(foot, Math.sign(dx), 0, 0)
      : offset(foot, 0, 0, Math.sign(dz));
  const vacant = (p: Point) =>
    w.block(p) === "air" &&
    w.block(offset(p)) === "air" &&
    floor.test(w.block(offset(p, 0, -1)) ?? "") &&
    !reservedSite(s, c.dimension, p);
  for (const p of [foot, head]) {
    if (!vacant(p)) return;
    const adjacent = sides.map(([x, z]) => offset(p, x, 0, z));
    if (
      adjacent.some((q) =>
        /(?:_door|_gate|_bed|ladder|trapdoor|pressure_plate)$/u.test(
          w.block(q) ?? "",
        ),
      )
    )
      return;
    if (
      !adjacent.some(
        (q) => key(q) !== key(head) && key(q) !== key(foot) && vacant(q),
      )
    )
      return;
  }
  return w.visibleFloor?.(foot, true) ? head : undefined;
}

export function prepareBed(
  s: RoomState,
  w: World,
  c: Context,
  v: PlayerBodyObservation,
  free: Stock,
  stores: Stores,
  drop: (items: string[]) => Step | undefined,
  eligible: (a: Step | undefined) => boolean,
): (Step & { bedHead?: Point }) | Trip | undefined {
  const home = s.landmarks?.home;
  if (
    !home ||
    !overworld(c.dimension) ||
    !w.beds ||
    s.locks.includes("place") ||
    s.locks.includes("use") ||
    Math.abs(c.position.y - home.y) > 6 ||
    distance(c.position, home) > 96
  )
    return;
  const zones = s.zones.filter((z) => z.dimension === c.dimension);
  const restricted = (p: Point) => offLimits(p, zones);
  const near = distance(c.position, home) <= 16;
  // Avoid scanning for a bed and refreshing all stores on every unrelated
  // supply decision when there is no material to start with.
  const relevant = (stock: Stock) =>
    Object.keys(stock).some(
      (k) => stock[k] && /(?:_bed|_wool|^shears|^iron_ingot)$/u.test(k),
    );
  if (
    !relevant(free) &&
    !v.perception.nearbyDroppedItems?.entities.some((e) =>
      e.droppedItem?.name.endsWith("_wool"),
    ) &&
    !(
      near &&
      s.storageMemory?.some(
        (m) => m.dimension === c.dimension && relevant(m.stock),
      )
    )
  )
    return;
  if (!["chest", "barrel"].includes(w.block(home) ?? "") || hasBed(s, w, home))
    return;
  if (near) stores.refresh(s, w, c, restricted);
  const stored = near && !s.locks.includes("open_window") ? stores.stock() : {};
  const take = (item: string, n: number) =>
    stored[item] ? stores.fetch(c, [item], n) : undefined;
  const items = Array.from(
    new Set([...Object.keys(free), ...Object.keys(stored)]),
  );
  const bed = items.find((k) => k.endsWith("_bed") && free[k]);
  const returnToRoom = () =>
    workshopAccess(s, w, c, move(home, "寝床を用意").op) ??
    (!near ? move(home, "寝床を用意するため拠点に戻る") : undefined);
  if (bed) {
    const enter = returnToRoom();
    if (enter) return enter;
    const sites: Point[] = [];
    for (let x = -3; x <= 3; x++)
      for (let z = -3; z <= 3; z++)
        sites.push({
          x: Math.floor(c.position.x) + x,
          y: Math.floor(c.position.y),
          z: Math.floor(c.position.z) + z,
        });
    for (const p of sites.sort(
      (a, b) => distance(c.position, a) - distance(c.position, b),
    )) {
      if (Math.abs(p.y - home.y) > 1 || distance(p, home) > 10) continue;
      const head = bedHead(s, w, c, p);
      if (!head) continue;
      const place: Step = {
        phase: "拠点に寝床を設置",
        expectedBlock: "air",
        op: { kind: "place", item: bed, position: p, face: "up" },
      };
      if (eligible(place)) return { ...place, bedHead: head };
    }
    return;
  }
  const spare = items.find((k) => stored[k] && k.endsWith("_bed"));
  if (spare) return take(spare, 1);
  if (s.locks.includes("craft")) return;
  const group = w.herd?.().animals ?? [];
  const colors = Array.from(
    new Set([
      ...items.filter((k) => k.endsWith("_wool")),
      ...(v.perception.nearbyDroppedItems?.entities.flatMap((e) =>
        e.droppedItem?.name.endsWith("_wool") ? [e.droppedItem.name] : [],
      ) ?? []),
      ...group.flatMap((e) => (e.fleece ? [e.fleece.item] : [])),
    ]),
  );
  const total = (k: string) => (free[k] ?? 0) + (stored[k] ?? 0);
  colors.sort((a, b) => Math.min(3, total(b)) - Math.min(3, total(a)));
  for (const wool of colors) {
    const held = free[wool] ?? 0;
    if (held >= 3) {
      const enter = returnToRoom();
      if (enter) return enter;
      const item = wool.replace(/_wool$/u, "_bed");
      const recipe = w.recipe(item, free);
      if (recipe?.input[wool] !== 3) continue;
      if (recipe.missing) {
        const planks = items.find(
          (k) => k.endsWith("_planks") && total(k) >= 3,
        );
        if (planks) return take(planks, 3 - (free[planks] ?? 0));
        const boards = fieldPlanks(w, free, 3);
        if (boards) return boards;
        const log = items.find((k) => k.endsWith("_log") && stored[k]);
        if (log) return take(log, 1);
        return;
      }
      const table = w
        .craftingTables?.()
        .find((p) => distance(home, p) < 16 && !restricted(p));
      if (!table) return;
      return bedCraft(w, c, table, item, zones, eligible);
    }
    if (stored[wool]) return take(wool, 3 - held);
    const loose = drop([wool]);
    if (loose) return loose;
    const sheep = shearable(w, zones, wool).sort(
      (a, b) =>
        distance(a.position, c.position) - distance(b.position, c.position),
    )[0];
    if (!sheep || s.locks.includes("equip")) continue;
    if (free.shears) {
      const action = shearStep(sheep, wool, v);
      if (action.op)
        return {
          ...action,
          ...(action.shear ? { expectedBlock: "shears" } : {}),
        };
    }
    if (free.shears) continue;
    if (stored.shears) return take("shears", 1);
    if (total("iron_ingot") < 2) continue;
    if ((free.iron_ingot ?? 0) < 2)
      return take("iron_ingot", 2 - (free.iron_ingot ?? 0));
    if (w.recipe("shears", free)?.missing === 0)
      return {
        phase: "寝床の羊毛を集めるためハサミを製作",
        op: { kind: "craft", item: "shears", count: 1 },
      };
  }
}
