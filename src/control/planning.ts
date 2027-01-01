import { canReceive } from "../minecraft/pickup-space.js";
import { footingMaterials } from "../minecraft/footing.js";
import {
  naturalTrunk,
  treeLogs,
  timberRadius,
  type TimberReport,
} from "../minecraft/timber.js";
import { farmStep } from "./farm.js";
import type { Survey, Point } from "../minecraft/survey.js";
import { key, isAir } from "../minecraft/survey.js";
import type { Job, RoomState, Stock, Cell, Zone } from "./model.js";
import { inside, box } from "./model.js";
import type {
  PlayerOperation,
  PlayerBodyObservation,
} from "../minecraft/player-body.js";

export type World = Pick<Survey, "block" | "context" | "recipe"> &
  Partial<
    Pick<
      Survey,
      | "herd"
      | "boats"
      | "riverCell"
      | "wornArmor"
      | "hutDoor"
      | "roadSite"
      | "watchFootfalls"
      | "cropAge"
      | "trees"
      | "timberRoute"
      | "beds"
      | "thunderstorm"
      | "baseChests"
      | "chestMate"
      | "chestDisplay"
      | "foodCrops"
      | "seedGrass"
      | "fieldWater"
      | "ripeBerries"
      | "safeApproach"
      | "observeApproaches"
      | "craftingTables"
      | "ironSites"
      | "oreVisibleFrom"
      | "diamondSites"
      | "exposedStone"
      | "blockLight"
      | "repairFace"
      | "onGround"
      | "visibleFloor"
    >
  >;
export type Context = ReturnType<World["context"]>;
const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export function atWaypoint(position: Point | undefined, p: Point) {
  return (
    !!position &&
    distance(position, { ...p, x: p.x + 0.5, z: p.z + 0.5 }) <= 1.45
  );
}
export function due(job: Job, state: RoomState, c: Context, now: number) {
  if (
    job.dimension !== c.dimension ||
    job.next > now ||
    !["queued", "working"].includes(job.status)
  )
    return false;
  if (state.mode === "pause" || (state.mode === "manual" && !job.urgent))
    return false;
  if (
    state.jobs.some(
      (ch) =>
        ch.parent === job.id &&
        ch.status !== "done" &&
        ch.status !== "cancelled" &&
        !ch.cycles,
    )
  )
    return false;
  let parent = job.parent;
  for (let depth = 0; parent !== undefined; depth++) {
    const p = state.jobs.find((x) => x.id === parent);
    if (
      !p ||
      depth >= state.jobs.length ||
      p.status === "paused" ||
      p.status === "cancelled"
    )
      return false;
    parent = p.parent;
  }
  if (job.intent.kind === "sleep" && job.sleptDay === c.day) return false;
  if (job.triggered) return true;
  const s = job.schedule;
  switch (s.when) {
    case "after":
      return state.jobs.some(
        (j) => j.id === s.id && (j.status === "done" || j.cycles > 0),
      );
    case "at":
      return now >= s.time;
    case "game":
      return c.day * 24000 + c.tick >= job.start;
    case "stock":
      return (c.stock[s.item] ?? 0) >= s.count;
    case "event":
      return {
        away: c.away,
        return: !c.away,
        rain: c.rain,
        lowHealth: c.health <= 10,
      }[s.event];
    default:
      return true;
  }
}
export function order(a: Job, b: Job) {
  return (
    Number(b.urgent) - Number(a.urgent) ||
    b.priority - a.priority ||
    (a.rank ?? Infinity) - (b.rank ?? Infinity) ||
    (a.deadline ?? Infinity) - (b.deadline ?? Infinity) ||
    a.id - b.id
  );
}
const stages = ["support", "base", "shell", "inside"];
export function compare(cells: Cell[], world: World) {
  const missing: Cell[] = [],
    conflicts: Cell[] = [],
    unknown: Cell[] = [];
  const bill: Stock = {},
    needed: Stock = {};
  for (const cell of cells) {
    const actual = world.block(cell);
    bill[cell.item] = (bill[cell.item] ?? 0) + 1;
    if (actual === cell.item) continue;
    needed[cell.item] = (needed[cell.item] ?? 0) + 1;
    if (actual === null) unknown.push(cell);
    else if (!isAir(actual)) conflicts.push(cell);
    else missing.push(cell);
  }
  missing.sort(
    (a, b) => stages.indexOf(a.stage) - stages.indexOf(b.stage) || a.y - b.y,
  );
  return {
    bill,
    needed,
    missing,
    conflicts,
    unknown,
    matched: cells.length - missing.length - conflicts.length - unknown.length,
  };
}
export function version(state: RoomState, job: Job) {
  const i = job.intent;
  return i.kind === "build"
    ? state.versions.find(
        (v) => v.id === i.version && v.dimension === job.dimension,
      )?.design
    : undefined;
}
export const furnaceInputs: Readonly<Record<string, string>> = {
  glass: "sand",
  stone: "cobblestone",
  smooth_stone: "stone",
  brick: "clay_ball",
  terracotta: "clay",
  deepslate: "cobbled_deepslate",
  iron_ingot: "raw_iron",
  gold_ingot: "raw_gold",
  copper_ingot: "raw_copper",
};
export function estimate(cells: Cell[], world: World, stock: Stock) {
  const site = compare(cells, world);
  const free = { ...stock },
    raw: Stock = {},
    craft: Stock = {},
    tools = new Set<string>();
  let smelts = 0;
  function consume(item: string, n: number, ancestors: string[]) {
    const taken = Math.min(free[item] ?? 0, n);
    free[item] = (free[item] ?? 0) - taken;
    n -= taken;
    if (!n) return;
    const heat = furnaceInputs[item];
    const recipe =
      ancestors.length < 5 && !ancestors.includes(item)
        ? world.recipe(item, free)
        : undefined;
    if (heat && !ancestors.includes(item)) {
      smelts += n;
      tools.add("furnace");
      consume(heat, n, [...ancestors, item]);
      return;
    }
    if (!recipe) {
      raw[item] = (raw[item] ?? 0) + n;
      if (/stone|ore|deepslate|brick/u.test(item)) tools.add("pickaxe");
      return;
    }
    const times = Math.ceil(n / recipe.count);
    craft[item] = (craft[item] ?? 0) + times;
    if (recipe.table) tools.add("crafting_table");
    for (const [name, count] of Object.entries(recipe.input))
      consume(name, count * times, [...ancestors, item]);
    free[item] = (free[item] ?? 0) + times * recipe.count - n;
  }
  for (const [name, n] of Object.entries(site.needed)) consume(name, n, []);
  const outstanding = new Set([
    ...site.missing,
    ...site.unknown,
    ...site.conflicts,
  ]);
  const phases = stages.map((stage) => {
    const total: Stock = {},
      remaining: Stock = {};
    for (const cell of cells)
      if (cell.stage === stage) {
        total[cell.item] = (total[cell.item] ?? 0) + 1;
        if (outstanding.has(cell))
          remaining[cell.item] = (remaining[cell.item] ?? 0) + 1;
      }
    return { stage, total, remaining };
  });
  return {
    phases,
    total: cells.length,
    matched: site.matched,
    unknown: site.unknown.length,
    conflicts: site.conflicts.length,
    needed: site.needed,
    raw,
    craft,
    coal: Math.ceil(smelts / 8),
    smelts,
    tools: [...tools],
    support: cells.filter((p) => p.stage === "support").length,
  };
}

// A material question prevents both the sourcing job and the supply
// orders waiting on its first cycle from using stock. Keep the requests
// intact and compute their shares afresh as soon as they can resume.
function waitingForMaterials(state: RoomState) {
  const blocked = new Set<number>();
  const jobs = new Map(state.jobs.map((job) => [job.id, job]));
  for (const job of state.jobs) {
    if (
      job.status !== "waiting" ||
      job.intent.kind !== "supply" ||
      !job.phase.endsWith(materialQuestion(""))
    )
      continue;
    let current: Job | undefined = job;
    while (!blocked.has(current.id)) {
      blocked.add(current.id);
      if (current.cycles || current.parent === undefined) break;
      current = jobs.get(current.parent);
      if (
        current?.intent.kind !== "supply" ||
        (current.status !== "queued" && current.status !== "working")
      )
        break;
    }
  }
  return blocked;
}

export function availableStock(s: RoomState, c: Context, w: World) {
  const free = { ...c.stock };
  for (const job of allocate(s, c, w))
    for (const [item, n] of Object.entries(job.reserved))
      free[item] = Math.max(0, (free[item] ?? 0) - n);
  return free;
}

export function allocate(state: RoomState, c: Context, world: World) {
  const free = { ...c.stock };
  const terrain = new Map<number, Stock>();
  const blocked = waitingForMaterials(state);
  return state.jobs
    .filter(
      (j) =>
        j.dimension === c.dimension &&
        j.status !== "done" &&
        j.status !== "cancelled",
    )
    .sort(
      (a, b) =>
        Number(due(b, state, c, Date.now())) -
          Number(due(a, state, c, Date.now())) || order(a, b),
    )
    .map((job) => {
      const cells = version(state, job)?.cells;
      const need =
        cells && job.intent.kind === "build"
          ? (terrain.get(job.intent.version) ?? compare(cells, world).needed)
          : job.intent.kind === "supply"
            ? { [job.intent.item]: job.intent.count }
            : {};
      if (job.intent.kind === "build") terrain.set(job.intent.version, need);
      const reserved: Stock = {},
        short: Stock = {},
        ingredients: Stock = {};
      if (blocked.has(job.id))
        return { id: job.id, need, reserved, short: { ...need }, ingredients };
      for (const [item, count] of Object.entries(need)) {
        const n = (reserved[item] = Math.min(free[item] ?? 0, count));
        free[item] = (free[item] ?? 0) - n;
        if (n < count) short[item] = count - n;
      }
      for (const [item, count] of Object.entries(short)) {
        const recipe = world.recipe(item, free);
        const batch = Math.ceil(count / (recipe?.count ?? 1));
        for (const [part, n] of Object.entries(recipe?.input ?? {})) {
          ingredients[part] = (ingredients[part] ?? 0) + n * batch;
          const held = Math.min(free[part] ?? 0, n * batch);
          free[part] = (free[part] ?? 0) - held;
          reserved[part] = (reserved[part] ?? 0) + held;
        }
      }
      return { id: job.id, need, reserved, short, ingredients };
    });
}
export function allowed(
  op: PlayerOperation,
  state: Pick<RoomState, "locks" | "zones">,
  dimension: string,
) {
  if (
    state.locks.some(
      (kind) =>
        kind === op.kind ||
        (kind === "move_to" &&
          ["move_relative", "follow_owner", "collect_item", "control"].includes(
            op.kind,
          )),
    )
  )
    return false;
  const p =
    op.kind === "move_to" ||
    op.kind === "place" ||
    op.kind === "dig" ||
    op.kind === "sleep"
      ? op.position
      : (op.kind === "use" || op.kind === "open_window") &&
          op.target.kind === "block"
        ? op.target.position
        : null;
  return (
    !p ||
    !state.zones.some(
      (z) =>
        z.dimension === dimension &&
        inside(
          { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) },
          z,
        ) &&
        (z.kind === "deny" ||
          (z.kind === "protect" &&
            ["place", "dig", "use", "sleep"].includes(op.kind)) ||
          (z.kind === "noUse" &&
            ["open_window", "use", "dig", "place", "sleep"].includes(op.kind))),
    )
  );
}
export interface Harvest {
  dimension: string;
  root: Point;
  log: string;
  logs: Point[];
  stump: boolean;
  descending?: boolean | undefined;
  scaffold: { position: Point; item: string }[];
}

export interface Step {
  shear?: { uuid: string; item: string };
  workbench?: true;
  harvest?: Harvest;
  openingLog?: Point;
  timber?: Point;
  timberWater?: Point[];
  delay?: number;
  growing?: { plant: Point; age: number };
  deposit?: { item: string; count: number };
  phase: string;
  op?: PlayerOperation;
  ask?: string;
  approval?: string;
  done?: true;
  advance?: true;
  chest?: { zone: number; item: string };
  expectedBlock?: string;
}
export const move = (p: Point, phase: string, range = 2.8): Step => ({
  phase,
  op: {
    kind: "move_to",
    position: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 },
    range,
  },
});
const blockAt = (p: Point): Point => ({ x: p.x, y: p.y, z: p.z });
export function approach(
  c: Context,
  p: Point,
  op: PlayerOperation,
  phase: string,
): Step {
  return distance(c.position, p) > 4
    ? move(p, "移動・" + phase)
    : { phase, op };
}
// Only use unreserved wood, and leave the rest of the haul intact.
export function fieldPlanks(
  w: Pick<World, "recipe">,
  free: Stock,
  minimum = 1,
): Step | undefined {
  if (
    Object.keys(free).some(
      (k) => k.endsWith("_planks") && (free[k] ?? 0) >= minimum,
    )
  )
    return;
  for (const log of Object.keys(free)) {
    if (!log.endsWith("_log") || !free[log]) continue;
    const item = log.replace(/_log$/u, "_planks");
    const recipe = w.recipe(item, free);
    if (recipe?.input[log] && !recipe.missing)
      return {
        phase:
          minimum === 1
            ? "帰路の確保に備えて現地で板材を加工"
            : "現地の原木を板材に加工",
        op: { kind: "craft", item, count: recipe.count },
      };
  }
}

type TreeWorld = Pick<World, "block" | "visibleFloor">;
interface TreeContext {
  position: Point;
  dimension: string;
  stock: Stock;
}
export function startTree(
  w: TreeWorld,
  target: Point,
  log: string,
  dimension: string,
): Harvest {
  const logs = treeLogs((q) => w.block(q), target, log);
  // Keep a step underfoot when the crown is beyond standing reach.
  const stump = logs.some((p) => p.y - target.y >= 6) && logs.length > 1;
  if (stump) {
    logs.shift();
    logs.push(target);
  }
  const harvest: Harvest = {
    scaffold: [],
    root: target,
    dimension: dimension,
    log,
    logs,
    stump,
  };
  return harvest;
}

// Keep the stump as the first step. For taller crowns alternate between the
// trunk and an adjacent column. Only dismantle blocks we confirmed placing.
function climb(
  w: TreeWorld,
  c: TreeContext,
  h: Harvest,
  blocked: (p: Point) => boolean,
): Step | undefined {
  const feet = {
    x: Math.floor(c.position.x),
    y: Math.floor(c.position.y),
    z: Math.floor(c.position.z),
  };
  const top = h.scaffold.reduce(
    (best, b) => (b.position.y > best.y ? b.position : best),
    h.root,
  );
  const landing = { ...top, y: top.y + 1 };
  if (key(feet) !== key(landing)) {
    if (
      !blocked(landing) &&
      w.block(landing) === "air" &&
      w.block({ ...landing, y: landing.y + 1 }) === "air"
    )
      return { ...move(landing, "移動・原木の上に立つ", 0.55), harvest: h };
    return;
  }
  const item = footingMaterials.find((n) => c.stock[n]);
  if (!item) return;
  const options =
    top.x === h.root.x && top.z === h.root.z
      ? ([
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const)
      : [[h.root.x - top.x, h.root.z - top.z] as const];
  for (const [dx, dz] of options) {
    const side = { x: top.x + dx, z: top.z + dz, y: feet.y };
    if (
      [0, 1, 2].some(
        (dy) =>
          blocked({ ...side, y: side.y + dy }) ||
          w.block({ ...side, y: side.y + dy }) !== "air",
      )
    )
      continue;
    let y = side.y;
    while (y > h.root.y && w.block({ ...side, y: y - 1 }) === "air") y--;
    const position = { ...side, y };
    if (blocked(position) || !w.visibleFloor?.(position)) continue;
    return {
      phase: "伐採の足場を組む",
      harvest: h,
      op: { kind: "place", position, item, face: "up" },
    };
  }
}

export function afterTreeStep(w: TreeWorld, h: Harvest, op: PlayerOperation) {
  const remaining = h.logs.length;
  if (op.kind === "place" && w.block(op.position) === op.item)
    h.scaffold.push({ position: op.position, item: op.item });
  if (op.kind === "dig" && w.block(op.position) === "air") {
    h.logs = h.logs.filter((p) => key(p) !== key(op.position));
    if (h.scaffold.some((b) => key(b.position) === key(op.position)))
      h.descending = true;
    h.scaffold = h.scaffold.filter((b) => key(b.position) !== key(op.position));
  }
  return remaining > 0 && !h.logs.length;
}

function firstFoliage(
  w: TreeWorld,
  eye: Point,
  p: Point,
  reach: number,
  leaves: string,
) {
  const steps = Math.ceil(reach * 4);
  for (let i = 1; i < steps; i++) {
    const q = {
      x: Math.floor(eye.x + ((p.x + 0.5 - eye.x) * i) / steps),
      y: Math.floor(eye.y + ((p.y + 0.5 - eye.y) * i) / steps),
      z: Math.floor(eye.z + ((p.z + 0.5 - eye.z) * i) / steps),
    };
    const block = w.block(q);
    if (block === "air") continue;
    return block === leaves ? q : undefined;
  }
}

export function continueTree(
  w: TreeWorld,
  c: TreeContext,
  h: Harvest,
  blocked: (p: Point) => boolean,
  accept: (a: Step) => boolean = () => true,
  mode: "harvest" | "descend" = "harvest",
): Step | undefined {
  if (h.dimension !== c.dimension || distance(c.position, h.root) > 24) return;
  const pending =
    mode === "descend"
      ? []
      : h.logs.filter((p) => w.block(p) === h.log && !blocked(p));
  const eye = { ...c.position, y: c.position.y + 1.62 };
  const reach = (p: Point) =>
    distance(eye, { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 });
  const cut = (
    position: Point,
    expectedBlock: string,
    phase: string,
  ): Step | undefined => {
    if (
      reach(position) > 4.65 ||
      blocked(position) ||
      w.visibleFloor?.({ ...position, y: position.y + 1 }) === false
    )
      return;
    const a: Step = {
      phase,
      op: { kind: "dig", position },
      expectedBlock,
      timber: h.root,
      harvest: h,
    };
    if (accept(a)) return a;
  };
  const crown = pending.filter((p) => !h.stump || key(p) !== key(h.root));
  for (const p of crown) {
    const a = cut(p, h.log, "同じ天然木から続けて採取");
    if (a) return a;
  }
  if (crown.length && !h.descending) {
    // Remove only matching foliage on the sightline to a known log.
    const leaves = h.log.slice(0, -4) + "_leaves";
    for (const p of crown) {
      const q = firstFoliage(w, eye, p, reach(p), leaves);
      if (q) {
        const a = cut(q, leaves, "伐採の視界を確保");
        if (a) return a;
      }
    }
    if (h.stump && w.block(h.root) === h.log) {
      const a = climb(w, c, h, blocked);
      if (a && accept(a)) return a;
    } else if (
      distance(c.position, {
        ...h.root,
        x: h.root.x + 0.5,
        z: h.root.z + 0.5,
      }) > 0.55 &&
      !blocked(h.root)
    ) {
      const a = { ...move(h.root, "移動・原木の下に立つ", 0.55), harvest: h };
      if (accept(a)) return a;
    }
  }
  for (const b of h.scaffold.slice().reverse()) {
    if (w.block(b.position) === b.item)
      return cut(b.position, b.item, "伐採の足場を回収");
  }
  if (!crown.length && pending.length)
    return cut(h.root, h.log, "切り株を採取");
}

export function timberStep(
  w: World,
  c: Context,
  phase: string,
  accept: (p: Point, log: string) => boolean,
  home?: Point,
  fallback: Iterable<Point> = [],
  report?: TimberReport,
  allowMove?: (p: Point) => boolean,
  departure?: () => Step | undefined,
  canClear?: (a: Step) => boolean,
  canUseGate?: (at: Point) => boolean,
) {
  const logs = new Map<string, string>();
  const nearbyCuts = new Map<string, Harvest>();
  const include = (p: Point) => {
    if (distance(c.position, p) > timberRadius) return false;
    const log = naturalTrunk((q) => w.block(q), p);
    if (!log || !accept(p, log)) return false;
    // Only inspect crowns within reach. A tall tree is first cut above
    // the stump, so both eligibility and line of sight must use that log.
    if (distance(c.position, p) <= 4) {
      const tree = startTree(w, p, log, c.dimension);
      const first = tree.logs[0];
      if (first && key(first) !== key(p) && !accept(first, log)) return false;
      nearbyCuts.set(key(p), tree);
    }
    logs.set(key(p), log);
    return true;
  };
  const trees = Array.from(w.trees?.(include) ?? fallback).filter(
    (p) => logs.has(key(p)) || include(p),
  );
  // A closed iron door can leave the pathfinder with no first waypoint.
  // Leave only for a confirmed trunk, then plan again from the landing.
  const exit = trees.length ? departure?.() : undefined;
  if (exit) return exit;
  const preferred: Point[] = [],
    exposed: Point[] = [];
  for (const tree of trees)
    (w.safeApproach?.(tree, "supply") === false ? exposed : preferred).push(
      tree,
    );
  const routeTo = (options: Point[]) => {
    const first = options[0];
    if (!first) return;
    return w.timberRoute
      ? w.timberRoute(
          options,
          home,
          report,
          (p) => nearbyCuts.get(key(p))?.logs[0] ?? p,
          canUseGate,
        )
      : { target: first, via: undefined };
  };
  // A failed intermediate stop is not a depleted forest. Reuse the
  // filtered trunks and make one more path query, never one per tree.
  const choose = (options: Point[]) => {
    const route = routeTo(options);
    if (!route || !allowMove) return route;
    const usable = (r: typeof route) =>
      (!r.via && distance(c.position, r.target) <= 4) ||
      allowMove(r.via ?? r.target);
    if (usable(route)) return route;
    const alternative = routeTo(
      options.filter((p) => key(p) !== key(route.target)),
    );
    return alternative && usable(alternative) ? alternative : undefined;
  };
  const route = choose(preferred) ?? choose(exposed);
  // Keep a direct cut or a sightline onto a local tree. Before leaving
  // for another grove, check the first cut, including a reserved stump.
  if (canClear && (!route || !nearbyCuts.has(key(route.target)))) {
    const eye = { ...c.position, y: c.position.y + 1.62 };
    const reach = (p: Point) =>
      distance(eye, { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 });
    for (const tree of [...preferred, ...exposed]) {
      const h = nearbyCuts.get(key(tree));
      const first = h?.logs[0];
      if (
        !h ||
        !first ||
        w.block(first) !== h.log ||
        reach(first) > 4.65 ||
        w.visibleFloor?.({ ...first, y: first.y + 1 }) !== false
      )
        continue;
      const leaves = h.log.slice(0, -4) + "_leaves";
      const position = firstFoliage(w, eye, first, reach(first), leaves);
      if (
        !position ||
        reach(position) > 4.65 ||
        !w.visibleFloor({ ...position, y: position.y + 1 })
      )
        continue;
      const step: Step = {
        phase: "伐採の視界を確保",
        op: { kind: "dig", position },
        expectedBlock: leaves,
        timber: h.root,
        harvest: h,
        openingLog: first,
      };
      if (canClear(step)) return step;
    }
  }
  if (!route) return;
  const { target, via } = route;
  const log = logs.get(key(target));
  if (!log) return;

  const step = via
    ? move(
        via,
        "移動・" + phase,
        "precise" in route && route.precise ? 0.65 : 1,
      )
    : distance(c.position, target) > 4
      ? move(target, "移動・" + phase, 2)
      : approach(c, target, { kind: "dig", position: target }, phase);
  if (step.op?.kind === "dig") {
    const harvest =
      nearbyCuts.get(key(target)) ?? startTree(w, target, log, c.dimension);
    return {
      ...step,
      op: { kind: "dig" as const, position: harvest.logs[0] ?? target },
      expectedBlock: log,
      timber: target,
      harvest,
    };
  }
  return {
    ...step,
    expectedBlock: log,
    timber: target,
    ...(step.op?.kind === "move_to"
      ? {
          timberWater: ("crossing" in route ? route.crossing : undefined) ?? [],
        }
      : {}),
  };
}
function* nearby(c: Context, range: number) {
  const base = {
    x: Math.floor(c.position.x),
    y: Math.floor(c.position.y),
    z: Math.floor(c.position.z),
  };
  for (let r = 0; r <= range; r++)
    for (let dx = -r; dx <= r; dx++)
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const dy of [0, 1, -1, 2, -2])
          yield { x: base.x + dx, y: base.y + dy, z: base.z + dz };
      }
}
export function offLimits(p: Point, zones: Zone[]) {
  return zones.some(
    (z) => ["deny", "protect", "noUse"].includes(z.kind) && inside(p, z),
  );
}
export function supportTable(
  c: Context,
  world: World,
  zones: Zone[],
  supply = false,
): Step | undefined {
  for (const p of nearby(c, 10)) {
    if (world.block(p) !== "crafting_table" || offLimits(p, zones)) continue;
    if (distance({ ...p, x: p.x + 0.5, z: p.z + 0.5 }, c.position) > 3.1)
      return move(p, "観測した作業台へ", 1.5);
    return;
  }
  if (!c.stock.crafting_table) {
    // A supply order can return to a surveyed workshop. Do not send
    // incidental field crafts away from the work site.
    if (supply) {
      const table = world
        .craftingTables?.()
        .find(
          (p) => !offLimits(p, zones) && world.block(p) === "crafting_table",
        );
      if (table) return move(table, "観測した作業台へ", 1.5);
    }
    return { phase: "作業台を準備", ask: "作業台がありません" };
  }
  return placeStation(c, world, zones, "crafting_table");
}
export function placeStation(
  c: Context,
  world: World,
  zones: Zone[],
  item: "furnace" | "crafting_table",
  available?: (step: Step) => boolean,
): Step {
  const station = item === "furnace" ? "かまど" : "作業台";
  for (const p of nearby(c, 2)) {
    const below = world.block({ ...p, y: p.y - 1 });
    if (
      !below ||
      ![
        "dirt",
        "grass_block",
        "stone",
        "gravel",
        "cobblestone",
        "deepslate",
        "cobbled_deepslate",
        "tuff",
        "andesite",
        "granite",
        "diorite",
      ].includes(below) ||
      offLimits(p, zones) ||
      distance(c.position, p) < 1.3 ||
      !isAir(world.block(p) ?? "")
    )
      continue;
    const step: Step = {
      phase: station + "を設置",
      op: { kind: "place", item, position: p, face: "up" },
    };
    // Failure belongs to a particular site, not the entire appliance.
    if (!available || available(step)) return step;
  }
  return {
    phase: station + "の置き場所を確認",
    ask: station + "を置ける平らな場所が必要です",
  };
}
// Check the selected recipe even when all its ingredients are in hand.
// Depth limits alone cannot stop a reversible craft across separate turns.
export function consumedGoal(input: Stock, ancestors: readonly string[]) {
  return ancestors.find((name) => (input[name] ?? 0) > 0);
}

export function shearable(w: World, zones: Zone[], item: string) {
  return (
    w.herd?.().animals.filter(
      (e) =>
        e.name === "sheep" &&
        e.age === "adult" &&
        !e.kept &&
        e.fleece?.item === item &&
        !e.fleece.sheared &&
        !offLimits(
          {
            x: Math.floor(e.position.x),
            y: Math.floor(e.position.y),
            z: Math.floor(e.position.z),
          },
          zones,
        ),
    ) ?? []
  );
}

export function shearStep(
  sheep: ReturnType<typeof shearable>[number],
  item: string,
  view: PlayerBodyObservation,
): Step {
  if (!canReceive(view.self.inventory, item, 3))
    return { phase: "調達・" + item, ask: "羊毛を回収する空きが必要です" };
  if (!sheep.close)
    return {
      phase: "毛のある羊に近づく",
      op: { kind: "move_to", position: sheep.position, range: 1.8 },
    };
  if (view.self.equipment.hand?.name !== "shears")
    return {
      phase: "毛刈り用のハサミを持つ",
      op: { kind: "equip", item: "shears", destination: "hand" },
    };
  if (!view.perception.entities.some((e) => e.id === sheep.id))
    return {
      phase: "毛刈りの対象を確認",
      op: {
        kind: "look",
        target: {
          ...sheep.position,
          y: sheep.position.y + sheep.height * 0.55,
        },
      },
    };
  return {
    phase: "ハサミで羊毛を刈る",
    shear: { uuid: sheep.uuid, item },
    op: { kind: "use", target: { kind: "entity", entityId: sheep.id } },
  };
}

function gather(
  item: string,
  count: number,
  job: Job,
  c: Context,
  world: World,
  zones: Zone[],
  view: PlayerBodyObservation,
  ancestors: string[] = [],
): Step {
  const phase = "調達・" + item;
  const drop = view.perception.nearbyDroppedItems?.entities.find(
    (e) => e.droppedItem?.name === item,
  );
  if (drop) return { phase, op: { kind: "collect_item", entityId: drop.id } };
  const chest = zones.find(
    (z) =>
      z.kind === "supply" && !job.skipped.includes(String(z.id) + "/" + item),
  );
  if (chest) {
    const p = chest.a;
    if (distance(c.position, p) > 4) return move(p, "保管庫へ");
    if (!/^(chest|barrel|trapped_chest)$/u.test(world.block(p) ?? ""))
      return { phase, ask: "指定保管庫を確認できません" };
    return {
      phase,
      op: { kind: "open_window", target: { kind: "block", position: p } },
      chest: { zone: chest.id, item },
    };
  }
  if (item.endsWith("_wool")) {
    const sheep = shearable(world, zones, item).sort(
      (a, b) =>
        Number(b.close) - Number(a.close) ||
        distance(a.position, c.position) - distance(b.position, c.position),
    )[0];
    if (sheep) {
      if (!c.stock.shears && view.self.equipment.hand?.name !== "shears")
        return gather("shears", 1, job, c, world, zones, view, [
          ...ancestors,
          item,
        ]);
      return shearStep(sheep, item, view);
    }
  }
  const recipe = world.recipe(item, c.stock);
  const cycle = recipe && consumedGoal(recipe.input, ancestors);
  if (!cycle && recipe?.missing === 0) {
    const table = zones.find(
      (z) => z.kind === "facility" && world.block(z.a) === "crafting_table",
    );
    if (recipe.table && table && distance(table.a, c.position) > 4)
      return { ...move(table.a, "作業台へ"), workbench: true };
    if (recipe.table && !table) {
      const prep = supportTable(c, world, zones, job.intent.kind === "supply");
      if (
        prep?.ask &&
        !c.stock.crafting_table &&
        ancestors.length < 4 &&
        item !== "crafting_table"
      )
        return gather("crafting_table", 1, job, c, world, zones, view, [
          ...ancestors,
          item,
        ]);
      if (prep)
        return prep.op?.kind === "move_to" && ancestors.length === 0
          ? { ...prep, workbench: true }
          : prep;
    }
    return {
      phase: "加工・" + item,
      op: { kind: "craft", item, count: Math.min(count, recipe.count) },
    };
  }

  const sources = zones.filter((z) => z.kind === "source");
  // A source is permission to gather, not evidence of an ore location.
  // Refresh the visible set on every decision (including after movement).
  const visible =
    sources.length && /^(?:deepslate_)?iron_ore$/u.test(item)
      ? (world.ironSites?.(
          (p, name) =>
            name === item &&
            sources.some((area) => inside(p, area)) &&
            !offLimits(p, zones),
        ) ?? [])
      : undefined;
  for (const area of sources) {
    const candidates = visible
      ? visible.filter((p) => inside(p, area) && !offLimits(p, zones))
      : box(area);
    for (const p of candidates) {
      const actual = world.block(p);
      if (actual !== item && !(actual === "stone" && item === "cobblestone"))
        continue;
      if (
        actual === "stone" &&
        !view.self.equipment.hand?.name.endsWith("_pickaxe")
      ) {
        const tool = view.self.inventory.find((i) =>
          i.name.endsWith("_pickaxe"),
        );
        if (!tool) return { phase, ask: "石の採取にはツルハシが必要です" };
        return {
          phase,
          op: { kind: "equip", item: tool.name, destination: "hand" },
        };
      }
      return {
        ...approach(c, p, { kind: "dig", position: p }, phase),
        expectedBlock: actual,
      };
    }
  }
  if (item.endsWith("_log") && job.intent.kind === "farm") {
    // The first recipe can require a wood species which does not grow here.
    // Use a single species the registry can actually turn into planks.
    const planksFor = (name: string) => name.replace(/_log$/u, "_planks");
    const logs = Object.keys(c.stock).filter(
      (k) => k.endsWith("_log") && c.stock[k],
    );
    for (const log of logs) {
      const planks = planksFor(log);
      const r = world.recipe(planks, c.stock);
      if (r?.missing === 0 && r.input[log])
        return {
          phase: "農具用の板材を加工",
          op: { kind: "craft", item: planks, count: r.count },
        };
    }
    const fallen = view.perception.nearbyDroppedItems?.entities.find((e) =>
      e.droppedItem?.name.endsWith("_log"),
    );
    if (fallen)
      return {
        phase: "農具用の原木を回収",
        op: { kind: "collect_item", entityId: fallen.id },
      };
    const tree = timberStep(
      world,
      c,
      "農具用に立木を採取",
      (p, species) =>
        !offLimits(p, zones) &&
        !job.skipped.includes(key(p)) &&
        !!world.recipe(planksFor(species), c.stock)?.input[species],
      undefined,
      nearby(c, 12),
    );
    if (tree) return tree;
  }
  if (
    job.intent.kind === "supply" &&
    (item === "stick" || item === "crafting_table") &&
    world.recipe(job.intent.item, c.stock)?.input.diamond
  ) {
    const planks = fieldPlanks(world, c.stock, item === "stick" ? 2 : 4);
    if (planks) return planks;
  }
  // A drop, chest or independent source can still supply this intermediate.
  if (cycle) return { phase: "調達・" + cycle, ask: materialQuestion(cycle) };
  if (recipe && ancestors.length < 4) {
    const entry = Object.entries(recipe.input).find(
      ([name, n]) => (c.stock[name] ?? 0) < n,
    );
    if (entry)
      return gather(
        entry[0],
        entry[1] - (c.stock[entry[0]] ?? 0),
        job,
        c,
        world,
        zones,
        view,
        [...ancestors, item],
      );
  }
  return { phase, ask: materialQuestion(item) };
}

export function materialQuestion(item: string) {
  return (
    item +
    " が不足。保管庫・採取範囲を指定するか、代替材を使った版を保存してください"
  );
}
export const bedReach = 2.4;
export function bedDistance(position: Point, head: Point) {
  return distance(position, { ...head, x: head.x + 0.5, z: head.z + 0.5 });
}
export function inBedRange(position: Point, head: Point) {
  return bedDistance(position, head) <= bedReach;
}

export const nightStart = 12541;

export function sleepPlan(
  state: RoomState,
  world: World,
  c: Context,
  job?: Job,
  accept?: (head: Point, indoor: boolean, unsafe: boolean) => boolean,
): Step {
  const zones = state.zones.filter((z) => z.dimension === c.dimension);
  const phase = "ベッドを確認";
  if (!["overworld", "minecraft:overworld"].includes(c.dimension))
    return {
      phase,
      ask: "この次元では安全に就寝できません。地上世界で指示してください",
    };

  if (!(c.tick >= nightStart && c.tick <= 23458) && !world.thunderstorm?.())
    return { phase: "夜か雷雨を待って就寝", delay: 8000 };
  const beds = world.beds?.() ?? [];
  if (!beds.length)
    return {
      phase,
      ask: "読み込み済みの96ブロック以内に使用可能な形のベッドを確認できません。寝具の近くで再試行してください",
    };
  const usable = beds.filter(
    (b) => !offLimits(b.head, zones) && !offLimits(b.foot, zones),
  );
  if (!usable.length)
    return { phase, ask: "確認したベッドはすべて保護・使用禁止区域です" };
  const free = usable.filter((b) => !b.occupied);
  const candidates = free.filter(
    (b) => !accept || accept(b.head, b.indoor, b.unsafe),
  );
  if (!candidates.length) {
    const why = free.length
      ? "今回は到達できる寝床がありません"
      : "確認したベッドは使用中です";
    if (!job || job.cursor++ < 3)
      return { phase: why + "。再確認待ち", delay: 10000 };
    return {
      phase,
      ask: why + "。安全な空きベッドを用意して再試行してください",
    };
  }
  candidates.sort(
    (a, b) =>
      Number(a.unsafe) - Number(b.unsafe) ||
      Number(b.indoor) - Number(a.indoor) ||
      distance(c.position, a.head) - distance(c.position, b.head),
  );
  const bed = candidates.find((b) => !job?.skipped.includes(key(b.head)));
  if (!bed)
    return {
      phase,
      ask: "ベッドまでの経路か就寝結果を確認できません。入口や寝具周囲の空間を確認してください",
    };
  const head = bed.head;
  if (!inBedRange(c.position, head))
    return move(head, "空いているベッドへ移動", 1.5);
  return {
    phase: "ベッドで就寝を試行",
    op: { kind: "sleep", position: head },
  };
}
export function step(
  state: RoomState,
  job: Job,
  view: PlayerBodyObservation,
  world: World,
  c: Context,
): Step {
  const i = job.intent,
    phase = job.title,
    zones = state.zones.filter((z) => z.dimension === c.dimension);
  if (i.kind === "sleep") {
    if (view.self.sleeping) return { phase: "就寝を確認", done: true };
    return sleepPlan(state, world, c, job);
  }
  if (i.kind === "farm")
    return farmStep(i, job, c, world, state, view, (item, count) =>
      gather(item, count, job, c, world, zones, view),
    );
  if (i.kind === "control")
    return {
      phase,
      op: { kind: "control", controls: { [i.key]: true }, ticks: 6 },
    };
  if (i.kind === "look")
    return { phase, op: { kind: "look", target: i.target } };
  if (i.kind === "equip")
    return { phase, op: { kind: "equip", item: i.item, destination: i.slot } };
  if (i.kind === "move" || i.kind === "patrol" || i.kind === "explore") {
    const p = i.kind === "patrol" ? i.route[job.cursor] : i.target;
    if (!p) return { phase, done: true };
    if (!atWaypoint(c.position, p)) return move(p, phase, 1);
    if (i.kind === "patrol") return { phase, advance: true };
    if (i.kind === "explore") return { phase, op: { kind: "look_sweep" } };
    return { phase, done: true };
  }
  if ("a" in i) {
    for (const p of box(i)) {
      const actual = world.block(p);
      if (actual === null)
        return distance(c.position, p) > 6
          ? move(p, "現地確認")
          : { phase, ask: "現地未読込" };
      if (
        isAir(actual) ||
        (i.kind === "timber" && !/_(log|stem)$/u.test(actual))
      )
        continue;
      if (i.kind === "clear" && /^(water|lava|bedrock)$/u.test(actual))
        return { phase, ask: "整地できない地形です" };
      if (
        !job.approved.includes("area") &&
        !(
          i.kind === "clear" &&
          /^(?:dirt|grass_block|short_grass|tall_grass|fern)$/u.test(actual) &&
          p.y >= Math.floor(c.position.y)
        )
      )
        return {
          phase,
          ask: "範囲内の対象ブロックを撤去します。範囲を再確認してください",
          approval: "area",
        };
      return {
        ...approach(c, p, { kind: "dig", position: p }, phase),
        expectedBlock: actual,
      };
    }
    return { phase, done: true };
  }
  if (i.kind === "supply") {
    const missing = i.count - (c.stock[i.item] ?? 0);
    return missing > 0
      ? gather(i.item, missing, job, c, world, zones, view)
      : { phase, done: true };
  }
  const design = version(state, job);
  if (!design) return { phase, ask: "設計版を確認してください" };
  const site = compare(design.cells, world);
  job.matched = site.matched;
  const unseen = site.unknown[0];
  if (unseen)
    return distance(c.position, unseen) > 8
      ? move(blockAt(unseen), "施工場所へ")
      : { phase, ask: "未読込部分があります" };
  const conflict = site.conflicts[0];
  if (conflict) {
    const p = blockAt(conflict),
      existing = world.block(p);
    const approval = key(p) + "/" + (existing ?? "?");
    if (!existing || !job.approved.includes(approval))
      return {
        phase: "整地",
        approval,
        ask: approval + " を撤去して " + conflict.item + " に交換しますか",
      };
    return {
      ...approach(c, p, { kind: "dig", position: p }, "整地"),
      expectedBlock: existing,
    };
  }
  const first = site.missing[0];
  if (!first) return { phase: "全ブロック照合済み", done: true };
  const held = allocate(state, c, world).find((a) => a.id === job.id);
  const short = Object.entries(held?.short ?? {})[0];
  if (
    (short && Object.values(site.needed).reduce((a, b) => a + b, 0) <= 256) ||
    (short && !(held?.reserved[first.item] ?? 0))
  ) {
    return gather(short[0], short[1], job, c, world, zones, view);
  }
  const same = site.missing.filter(
    (p) =>
      p.stage === first.stage &&
      p.y === first.y &&
      (held?.reserved[p.item] ?? 0) > 0,
  );
  const visible = new Set(
    view.perception.placementCandidates.map((p) => key(p.position)),
  );
  const target = same.find((p) => visible.has(key(p))) ?? same[0] ?? first;
  const p = blockAt(target);
  if (
    Math.floor(c.position.x) === p.x &&
    Math.floor(c.position.z) === p.z &&
    Math.abs(c.position.y - p.y) < 2
  ) {
    // Leave the occupied design cell on either axis. Prefer the side
    // with room to walk away after the newly placed block closes the gap.
    const stand = (t: Point) => {
      const floor = world.block({ ...t, y: t.y - 1 });
      return (
        !!floor &&
        !isAir(floor) &&
        !/^(?:water|lava|magma_block|fire|soul_fire|powder_snow|cactus|torch|wall_torch|short_grass)$/u.test(
          floor,
        ) &&
        isAir(world.block(t) ?? "") &&
        isAir(world.block({ ...t, y: t.y + 1 }) ?? "") &&
        allowed(
          { kind: "move_to", position: t, range: 0.5 },
          state,
          c.dimension,
        )
      );
    };
    const y = Math.floor(c.position.y);
    for (const stride of [1, 2]) {
      let fallback: Point | undefined;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const at = (n: number) => ({ x: p.x + n * dx, y, z: p.z + n * dz });
        const t = at(stride);
        if (!stand(t)) continue;
        if (stand(at(stride + 1))) return move(t, "作業位置を調整", 0.5);
        fallback ??= t;
      }
      if (fallback) return move(fallback, "作業位置を調整", 0.5);
    }
    return {
      phase,
      ask: "設置位置から離れる足場がありません。隣の足場と移動できる範囲を確認してください",
    };
  }
  return approach(
    c,
    p,
    { kind: "place", position: p, item: target.item },
    "施工・" +
      { base: "基礎", shell: "躯体", inside: "内装", support: "足場" }[
        target.stage
      ],
  );
}
