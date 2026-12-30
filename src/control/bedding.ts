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
import { heat, type Heat } from "./smelting.js";
import type { Stores, Trip } from "./storage.js";
import { workshopAccess } from "./workshop-access.js";

const floor =
  /^(?:[a-z_]+_planks|iron_block|stone|granite|diorite|deepslate|cobbled_deepslate|tuff|podzol|coarse_dirt|rooted_dirt|mycelium|stone_bricks|bricks|cobblestone|grass_block|dirt|andesite|polished_andesite|deepslate_tiles)$/u;
const sides = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

type Camp = NonNullable<RoomState["forest"] | RoomState["relay"]>;

// A remembered outpost alone is not a reason to leave a job. Only furnish
// a workshop we can see and are already using, on the current floor.
export function workCamp(s: RoomState, w: World, c: Context) {
  return [s.relay, s.forest].find(
    (site): site is Camp =>
      !!site &&
      site.dimension === c.dimension &&
      Math.abs(c.position.y - site.work.y) <= 3 &&
      distance(c.position, site.work) <= 10 &&
      w.block(site.chest) === "chest" &&
      w.block(site.crafting_table) === "crafting_table" &&
      ("entry" in site
        ? site.placed.length === 2
        : w.block(site.furnace) === "furnace"),
  );
}

export const sameBedroom = (home: Point, p: Point) =>
  Math.abs(home.y - p.y) <= 5 && distance(home, p) <= 24;

export function hasBed(s: RoomState, w: World, home: Point) {
  const bed = s.landmarks?.bed;
  if (bed && sameBedroom(home, bed)) {
    const block = w.block(bed);
    if (block == null || block.endsWith("_bed")) return true;
  }
  return w.beds?.().some((b) => sameBedroom(home, b.head));
}

function bedSpace(s: RoomState, w: World, c: Context, cells: Point[]) {
  const vacant = (p: Point) =>
    ["air", "cave_air"].includes(w.block(p) ?? "") &&
    ["air", "cave_air"].includes(w.block(offset(p)) ?? "") &&
    floor.test(w.block(offset(p, 0, -1)) ?? "") &&
    !reservedSite(s, c.dimension, p);
  for (const p of cells) {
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
        (q) => !cells.some((cell) => key(q) === key(cell)) && vacant(q),
      )
    )
      return;
  }
  return true;
}

export function tableSpace(s: RoomState, w: World, c: Context, p: Point) {
  const home = s.landmarks?.home;
  const d = distance(c.position, offset(p, 0.5, 0, 0.5));
  return (
    !!home &&
    Math.abs(p.y - home.y) <= 1 &&
    distance(home, p) <= 10 &&
    d >= 1.3 &&
    d <= 2.4 &&
    bedSpace(s, w, c, [p]) &&
    w.visibleFloor?.(p, true)
  );
}

function sites(c: Context) {
  const sites: Point[] = [];
  for (let x = -3; x <= 3; x++)
    for (let z = -3; z <= 3; z++)
      sites.push({
        x: Math.floor(c.position.x) + x,
        y: Math.floor(c.position.y),
        z: Math.floor(c.position.z) + z,
      });
  return sites.sort(
    (a, b) =>
      distance(c.position, offset(a, 0.5, 0, 0.5)) -
      distance(c.position, offset(b, 0.5, 0, 0.5)),
  );
}

// The player looks at the top face of the support before placing. The head
// extends one block in the resulting facing direction. Avoid diagonal ties.
export function bedHead(
  s: RoomState,
  w: World,
  c: Context,
  foot: Point,
  camp?: Camp,
) {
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
  if (camp) {
    const { work } = camp;
    const hut = "entry" in camp ? s.mineHut : s.hut;
    for (const p of [foot, head]) {
      if (p.y !== work.y || distance(p, work) > 6 || distance(p, work) <= 1)
        return;
      // Preserve the tunnel axis, the access strip to the door and
      // the clear apron that makes an existing forestry site usable.
      if ("entry" in camp) {
        if (camp.entry.x === work.x ? p.x === work.x : p.z === work.z) return;
      } else if (
        [camp.chest, camp.furnace, camp.crafting_table].some(
          (q) => distance(p, q) <= 1,
        )
      )
        return;
      if (
        hut?.dimension === c.dimension &&
        key(hut.work) === key(work) &&
        (distance(p, hut.inside) <= 1.5 ||
          distance(p, work) + distance(p, hut.outside) ===
            distance(work, hut.outside))
      )
        return;
    }
  }
  if (!bedSpace(s, w, c, [foot, head])) return;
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
  camp?: Camp,
):
  | (Step & { bedHead?: Point })
  | Trip
  | Heat
  | { shearsIron: number }
  | { bedTimber: true }
  | undefined {
  const home = camp?.chest ?? s.landmarks?.home;
  if (
    !home ||
    !overworld(c.dimension) ||
    !w.beds ||
    s.locks.includes("place") ||
    s.locks.includes("use")
  )
    return;
  const zones = s.zones.filter((z) => z.dimension === c.dimension);
  const restricted = (p: Point) => offLimits(p, zones);
  const range = distance(c.position, home);
  const near = range <= 16;
  const remote = range > 96 || Math.abs(c.position.y - home.y) > 6;
  // A flock may cross the workshop survey boundary. Continue a wool trip
  // from live observations even when the home chunk has unloaded.
  const woolTrip =
    !!free.shears ||
    Object.keys(free).some((k) => k.endsWith("_wool") && free[k]) ||
    v.perception.nearbyDroppedItems?.entities.some((e) =>
      e.droppedItem?.name.endsWith("_wool"),
    );
  if (remote && !woolTrip) return;
  // Only start the tool supply run at home. Away from home follow
  // actual material or animal observations, never an empty-handed errand.
  if (
    !near &&
    !woolTrip &&
    !free.iron_ingot &&
    !Object.keys(free).some((k) => k.endsWith("_bed") && free[k])
  )
    return;
  const base = w.block(home);
  if (
    (base == null ? !woolTrip || near : !["chest", "barrel"].includes(base)) ||
    hasBed(s, w, home)
  )
    return;
  if (near) stores.refresh(s, w, c, restricted);
  const stored =
    !near || s.locks.includes("open_window")
      ? {}
      : camp
        ? (stores.cacheAt(home, c.dimension) ?? {})
        : stores.stock();
  const take = (item: string, n: number) =>
    stored[item]
      ? camp
        ? stores.takeAtCamp(s, w, c, home, item, n)
        : stores.fetch(c, [item], n)
      : undefined;
  const items = Array.from(
    new Set([...Object.keys(free), ...Object.keys(stored)]),
  );
  const bed = items.find((k) => k.endsWith("_bed") && free[k]);
  const returnToRoom = () =>
    camp
      ? undefined
      : (workshopAccess(s, w, c, move(home, "寝床を用意").op) ??
        (!near ? move(home, "寝床を用意するため拠点に戻る") : undefined));
  if (bed) {
    const enter = returnToRoom();
    if (enter) return enter;
    for (const p of sites(c)) {
      if (Math.abs(p.y - home.y) > 1 || distance(p, home) > 10) continue;
      const head = bedHead(s, w, c, p, camp);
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
  const local = (p: Point) =>
    !camp || (Math.abs(p.y - camp.work.y) <= 3 && distance(camp.work, p) <= 10);
  const group = (w.herd?.().animals ?? []).filter((a) => local(a.position));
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
      const item = wool.replace(/_wool$/u, "_bed");
      const recipe = w.recipe(item, free);
      // With no boards the recipe picker can rank dyeing a different bed
      // (two missing ingredients) ahead of making one (three missing boards).
      if (!recipe) return returnToRoom();
      const ready = recipe.input[wool] === 3 && !recipe.missing;
      const table = camp
        ? restricted(camp.crafting_table)
          ? undefined
          : camp.crafting_table
        : w
            .craftingTables?.()
            .find((p) => distance(home, p) < 16 && !restricted(p));
      if (camp && !table) return;
      const makeTable =
        !table && !free.crafting_table && !stored.crafting_table;
      // Once we have checked the workshop supplies, follow the tree leg
      // instead of re-entering the workshop empty-handed after every step.
      if (
        near &&
        (makeTable || !ready) &&
        !s.locks.includes("dig") &&
        !items.some(
          (k) =>
            (k.endsWith("_log") && total(k) > 0) ||
            (k.endsWith("_planks") && total(k) >= (makeTable ? 4 : 3)),
        )
      )
        return camp ? undefined : { bedTimber: true };
      // Walk to the actual workbench before returning to the sleeping
      // room. A bench in the yard may be on the other side of the gate.
      const enter =
        table && ready
          ? workshopAccess(s, w, c, move(table, "寝床用の作業台へ").op)
          : returnToRoom();
      if (enter) return enter;
      if (!table && free.crafting_table) {
        for (const position of sites(c)) {
          if (!tableSpace(s, w, c, position)) continue;
          const step: Step = {
            phase: "寝床用の作業台を設置",
            expectedBlock: "air",
            op: { kind: "place", item: "crafting_table", position, face: "up" },
          };
          if (eligible(step)) return step;
        }
        return;
      }
      if (!table && stored.crafting_table) return take("crafting_table", 1);
      if (makeTable && w.recipe("crafting_table", free)?.missing === 0)
        return {
          phase: "寝床用の作業台を製作",
          op: { kind: "craft", item: "crafting_table", count: 1 },
        };
      if (makeTable || !ready) {
        const count = makeTable ? 4 : 3;
        const planks = items.find(
          (k) =>
            k.endsWith("_planks") &&
            total(k) >= count &&
            (free[k] ?? 0) < count,
        );
        if (planks) return take(planks, count - (free[planks] ?? 0));
        const boards = fieldPlanks(w, free, count);
        if (boards) return boards;
        const log = items.find((k) => k.endsWith("_log") && stored[k]);
        if (log) return take(log, 1);
        return;
      }
      if (!table) return;
      return bedCraft(w, c, table, item, zones, eligible);
    }
    if (stored[wool]) return take(wool, 3 - held);
    const loose = drop([wool]);
    if (
      loose &&
      (!camp ||
        loose.op?.kind === "collect_item" ||
        (loose.op?.kind === "move_to" && local(loose.op.position)))
    )
      return loose;
    const sheep = shearable(w, zones, wool)
      .filter((a) => local(a.position))
      .sort(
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
  }
  if (free.shears || s.locks.includes("equip")) return;
  // A mine without a flock must not consume its iron reserve or start a
  // surface expedition just to prepare a second pair of shears.
  if (camp && !group.some((a) => a.fleece && !a.fleece.sheared)) return;
  if (stored.shears) return take("shears", 1);
  const missing = 2 - (free.iron_ingot ?? 0);
  if (missing <= 0) {
    if (w.recipe("shears", free)?.missing === 0)
      return {
        phase: "寝床の羊毛を集めるためハサミを製作",
        op: { kind: "craft", item: "shears", count: 1 },
      };
    return;
  }
  if (!near || s.locks.includes("open_window")) return;
  if (stored.iron_ingot)
    return take("iron_ingot", Math.min(missing, stored.iron_ingot));
  const ores = ["raw_iron", "iron_ore", "deepslate_iron_ore"];
  const ore =
    ores.find((k) => total(k) >= missing) ?? ores.find((k) => total(k) > 0);
  if (!ore || ores.reduce((n, k) => n + total(k), 0) < missing)
    return camp ? undefined : { shearsIron: missing };
  // Make a single small batch for the first shears. Keep normal production
  // thresholds unchanged and use the ordinary furnace receipt for recovery.
  const count = Math.min(missing, total(ore));
  const short = count - (free[ore] ?? 0);
  if (short > 0) return take(ore, short);
  const fuels = [
    "coal",
    "charcoal",
    ...items.filter((k) => k.endsWith("_planks")),
  ];
  for (const fuel of fuels) {
    const units = fuel.endsWith("_planks") ? Math.ceil(count / 1.5) : 1;
    if (total(fuel) < units) continue;
    const need = units - (free[fuel] ?? 0);
    if (need > 0) return take(fuel, need);
    for (const p of w.ironSites?.() ?? []) {
      if (
        !local(p) ||
        restricted(p) ||
        reservedSite(s, c.dimension, p) ||
        distance(p, home) > 16 ||
        !["furnace", "blast_furnace"].includes(w.block(p) ?? "")
      )
        continue;
      const step = heat(c, p, { ore, count, fuel, units });
      if (eligible(step)) return step;
    }
    return;
  }
  return fieldPlanks(w, free, 2);
}
