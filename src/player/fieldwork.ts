import { startTree, continueTree, afterTreeStep } from "../control/planning.js";
import {
  adjoinsConstruction,
  naturalRoot,
  treeSoil,
} from "../minecraft/timber.js";
import { z } from "zod";
import type {
  PlayerBodyObservation as View,
  PlayerOperation,
} from "../minecraft/player-body.js";
import type { Worksite } from "../minecraft/worksite.js";

const point = z
  .object({
    x: z.number(),
    y: z.number(),
    z: z.number(),
  })
  .strict();
type Point = z.infer<typeof point>;
export const activitySchema = z.enum(["camp", "timber", "explore"]);
export type Activity = z.infer<typeof activitySchema>;
const counter = z.number().int().nonnegative();
export const workSchema = z
  .object({
    activity: activitySchema,
    owner: z.boolean(),
    // Optional for activities saved before the owner dashboard tracked decisions.
    objective: z.string().max(160).optional(),
    stage: z.enum(["planks", "table", "stone", "build"]).optional(),
    resource: z.enum(["log", "stone"]).optional(),
    method: z.enum(["pickup", "extract", "search"]).optional(),
    needs: z
      .strictObject({
        walls: counter,
        table: z.boolean(),
        stone: z.boolean(),
        pick: z.boolean(),
        wood: counter,
      })
      .optional(),
    dimension: z.string().max(128),
    origin: point,
    // A project can survive retries and a store round trip. Older saves
    // have no identity and used site for a one-shot timber return.
    workId: z.uuid().optional(),
    site: point.nullable(),
    timberReturn: point.optional(),
    harvest: z
      .strictObject({
        root: point,
        dimension: z.string(),
        log: z.string(),
        logs: z.array(point),
        stump: z.boolean(),
        descending: z.boolean().optional(),
        scaffold: z.array(
          z.strictObject({ position: point, item: z.string() }),
        ),
      })
      .optional(),
    status: z.enum(["active", "complete", "blocked"]),
    phase: z.string().max(80),
    attempts: counter,
    replans: counter.optional(),
    idle: counter,
    changes: counter,
    looks: counter.default(0),
    direction: counter,
    rejected: z.array(z.string().max(128)).max(12),
    targetLogs: counter,
    lastLogs: counter.optional(),
    lastStone: counter.optional(),
    failedAttempts: counter.default(0),
    returning: z.boolean().default(false),
    discoveries: z.array(z.string().max(64)).max(6).default([]),
  })
  .strict();
export type Work = z.infer<typeof workSchema>;

export const title = {
  camp: "石と木の屋根付き作業場",
  timber: "原木を4個集める",
  explore: "周辺を探索する",
};
const success = {
  camp: "作業台、石の基礎、背面の壁、屋根を現地で確認",
  timber: "開始時から原木が4個増える",
  explore: "出発点から24ブロック以上探索し、出発地点の近くまで戻る",
};
export function goalFor(w: Work) {
  return {
    title: title[w.activity],
    source: w.owner ? ("owner" as const) : ("self" as const),
    successCondition: success[w.activity],
  };
}
export function workCommand(text: string): Activity | undefined {
  if (
    /^(?:小さな)?(?:拠点|作業場)(?:を)?(?:作って|建てて)[。！!]?$/u.test(text)
  )
    return "camp";
  if (/^(?:木材|原木|木)(?:を)?(?:4個|４個)?集めて[。！!]?$/u.test(text))
    return "timber";
  if (/^(?:周辺を)?探索して[。！!]?$/u.test(text)) return "explore";
  return undefined;
}

// Use observed needs when no higher-priority commitment is pending.
// Without a model, do one useful project, then survey the area and return.
export function initiative(
  v: View,
  previous: Work | null,
  map: Worksite,
): Activity | null {
  if (
    v.window ||
    v.self.sleeping ||
    v.self.mountedEntityId !== null ||
    !v.self.health
  )
    return null;
  if (previous)
    return previous.status === "complete" && previous.activity !== "explore"
      ? "explore"
      : null;
  const settled = v.perception.blocks.some(
    (b) =>
      b.name === "crafting_table" ||
      b.name.endsWith("_bed") ||
      b.name === "chest",
  );
  if (
    !settled &&
    v.self.inventory.length === 0 &&
    map.targets("log").length > 0
  )
    return map.targets("stone").length > 0 ? "camp" : "timber";
  return "explore";
}

// Preserve the original goal, inventory target and return point on a bounded retry.
export function recoverWork(work: Work, v: View) {
  if (
    work.status !== "blocked" ||
    work.dimension !== v.dimension ||
    (work.replans ?? 0) >= 2 ||
    v.window ||
    v.self.sleeping ||
    v.self.mountedEntityId !== null ||
    !v.self.health
  )
    return false;
  work.replans = (work.replans ?? 0) + 1;
  work.status = "active";
  work.direction++;
  work.attempts = 0;
  work.idle = 0;
  work.failedAttempts = 0;
  work.phase = "現地を再確認し別の経路を試す";
  return true;
}
function count(v: View, name: string) {
  return v.self.inventory.reduce(
    (n, i) => n + (i.name === name ? i.count : 0),
    0,
  );
}
function logs(v: View) {
  return v.self.inventory.reduce(
    (n, i) => n + (i.name.endsWith("_log") ? i.count : 0),
    0,
  );
}
function offset(p: Point, x: number, y: number, z: number): Point {
  return { x: p.x + x, y: p.y + y, z: p.z + z };
}
function floor(p: Point) {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}
function same(a: Point, b: Point) {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}
function horizontal(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
function key(p: Point) {
  return [p.x, p.y, p.z].join(",");
}

export function startWork(
  activity: Activity,
  v: View,
  owner: boolean,
  objective?: string,
): Work {
  return {
    activity,
    owner,
    ...(objective && objective !== title[activity] ? { objective } : {}),
    dimension: v.dimension,
    // Measure both legs from the same actual position. Flooring a fractional
    // start changes the turn distance and can put home outside the finish radius.
    origin:
      activity === "explore"
        ? offset(v.self.position, 0, 0, 0)
        : floor(v.self.position),
    workId: crypto.randomUUID(),
    site: null,
    status: "active",
    phase: "周辺を確認",
    attempts: 0,
    idle: 0,
    changes: 0,
    looks: 0,
    direction: 0,
    rejected: [],
    targetLogs: logs(v) + 4,
    lastLogs: logs(v),
    lastStone: count(v, "cobblestone"),
    failedAttempts: 0,
    returning: false,
    discoveries: [],
  };
}

export function blueprint(site: Point) {
  const cells = [
    {
      position: offset(site, -1, 0, 2),
      item: "crafting_table",
      face: "up" as const,
    },
  ];
  const wall = [0, 1].flatMap((x) =>
    [0, 1, 2].map((y) => ({
      position: offset(site, x, y, 3),
      item: x === 0 && y === 0 ? "cobblestone" : "planks",
      face: "up" as const,
    })),
  );
  return [
    ...cells,
    ...wall,
    ...[1, 0].map((x) => ({
      position: offset(site, x, 2, 2),
      item: "planks",
      face: "north" as const,
    })),
  ];
}
function matches(name: string | null, item: string) {
  return item === "planks" ? Boolean(name?.endsWith("_planks")) : name === item;
}
function siteNear(p: Point, map: Worksite) {
  for (const dx of [0, -1, 1, -2, 2])
    for (const dz of [0, -1, 1, -2, 2]) {
      const site = offset(floor(p), dx, 0, dz);
      if (
        !["stone", "grass_block", "dirt", "sand", "gravel", "podzol"].includes(
          map.cell(offset(site, 0, -1, 0)) ?? "",
        )
      )
        continue;
      if (
        blueprint(site).every(({ position }) => map.cell(position) === "air") &&
        [-1, 0, 1].every((x) =>
          [2, 3].every(
            (z) =>
              [
                "stone",
                "grass_block",
                "dirt",
                "sand",
                "gravel",
                "podzol",
              ].includes(map.cell(offset(site, x, -1, z)) ?? "") &&
              [0, 1].every((y) => map.cell(offset(site, x, y, z)) === "air"),
          ),
        ) &&
        [0, 1].every((y) => map.cell(offset(site, 0, y, 0)) === "air")
      )
        return site;
    }
  return null;
}

const air = (name: string | null) => name === "air" || name === "cave_air";
const walkable = (terrain: Worksite, feet: Point) =>
  air(terrain.cell(feet)) &&
  air(terrain.cell(offset(feet, 0, 1, 0))) &&
  /^(?:stone|deepslate|andesite|diorite|granite|tuff|dirt|grass_block|gravel|sand|sandstone|cobblestone|moss_block|calcite|netherrack)$/.test(
    terrain.cell(offset(feet, 0, -1, 0)) ?? "",
  );

// While a shooter is still nearby, favor another observed way out of cover.
// Do not count an unavailable optional walk as a failed attempt.
export function onwardHeading(
  w: Work,
  view: View,
  terrain: Worksite,
  from: Point,
) {
  const here = floor(view.self.position);
  for (let turn = 0; turn < 4; turn++) {
    const direction = (w.direction + turn) % 4;
    const [dx, dz] = heading(direction);
    if (dx * (from.x - here.x - 0.5) + dz * (from.z - here.z - 0.5) > 0.5)
      continue;
    let steps = 0;
    while (
      steps < 6 &&
      walkable(terrain, offset(here, (steps + 1) * dx, 0, (steps + 1) * dz))
    )
      steps++;
    if (steps === 6) return direction;
  }
}
function heading(direction: number) {
  const angle = ((direction % 4) * Math.PI) / 2;
  return [Math.round(Math.cos(angle)), Math.round(Math.sin(angle))] as const;
}
function walk(w: Work, v: View, terrain?: Worksite): PlayerOperation {
  const [dx, dz] = heading(w.direction);
  const here = floor(v.self.position);
  if (terrain) {
    // Use a nearby height only when we can see a supported two-block gap.
    // Pathfinder still decides reachability, detours and permissible drops.
    const ahead = offset(here, 6 * dx, 0, 6 * dz);
    for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
      const feet = offset(ahead, 0, dy, 0);
      if (walkable(terrain, feet))
        return dy === 0 ? go(offset(here, 8 * dx, 0, 8 * dz), 2) : go(feet, 1);
    }
    // A bend can be closer than the ordinary target's acceptance radius
    // allows. Aim at its center, only on a continuous observed approach.
    if (air(terrain.cell(offset(ahead, 0, -1, 0)))) {
      for (let i = 1; i < 6; i++) {
        const step = offset(here, i * dx, 0, i * dz);
        if (!walkable(terrain, step)) break;
        if (
          i >= 2 &&
          air(terrain.cell(offset(step, dx, -1, dz))) &&
          (walkable(terrain, offset(step, -dz, 0, dx)) ||
            walkable(terrain, offset(step, dz, 0, -dx)))
        )
          return go(step, 0.4);
      }
    }
  }
  return go(offset(here, 8 * dx, 0, 8 * dz), 2);
}
function go(p: Point, range = 1): PlayerOperation {
  return { kind: "move_to", position: offset(p, 0.5, 0, 0.5), range };
}
function block(w: Work, reason: string): null {
  w.status = "blocked";
  w.phase = reason;
  return null;
}
function finish(w: Work): null {
  w.status = "complete";
  w.phase = success[w.activity];
  return null;
}

function treeReader(map: Worksite) {
  return (p: Point) => (map.treeBlock ? map.treeBlock(p) : map.cell(p));
}

export function isHarvestLog(h: NonNullable<Work["harvest"]>, p: Point) {
  return h.logs.some((q) => same(p, q));
}

export function matchesHarvestLog(
  h: NonNullable<Work["harvest"]>,
  p: Point,
  map: Worksite,
) {
  const block = treeReader(map);
  return (
    block(p) === h.log &&
    !adjoinsConstruction((q) => {
      const actual = block(q);
      return h.scaffold.some((b) => same(b.position, q) && b.item === actual)
        ? "air"
        : actual;
    }, p)
  );
}

function harvest(
  w: Work,
  v: View,
  map: Worksite,
  kind: "stone" | "log",
): PlayerOperation {
  const self = v.self.position;
  const item = kind === "stone" ? "cobblestone" : "_log";
  const drops = (
    v.perception.nearbyDroppedItems?.entities ?? v.perception.entities
  ).filter((e) => e.droppedItem?.name.endsWith(item) && e.distance <= 12);
  const drop = drops.find((e) => !w.rejected.includes("drop" + String(e.id)));
  w.resource = kind;
  w.method = "pickup";
  if (drop) return { kind: "collect_item", entityId: drop.id };
  const target = map.targets(kind).find(({ position: p }) => {
    if (w.rejected.includes(key(p)) || p.y > self.y + 4) return false;
    if (kind === "stone") {
      if (p.y < self.y && horizontal(self, offset(p, 0.5, 0, 0.5)) < 1.45)
        return false;
      if (
        w.site &&
        p.y < w.site.y &&
        (same(p, offset(w.site, 0, -1, 0)) ||
          blueprint(w.site).some((c) => same(offset(c.position, 0, -1, 0), p)))
      )
        return false;
    }
    return true;
  });
  if (!target) {
    // A drop can still be falling during collect_item, or two stacks can
    // merge. Approach its freshly observed landing cell for automatic pickup.
    const loose = drops.find(
      (e) =>
        Math.abs(e.position.y - self.y) < 1.8 &&
        !w.rejected.includes(key(floor(e.position))),
    );
    if (loose) {
      w.phase = "落下した素材を回収";
      return go(floor(loose.position), 0.5);
    }
    w.method = "search";
    w.phase = kind === "log" ? "木を探す" : "露出した石を探す";
    return walk(w, v);
  }
  w.method = "extract";
  const p = target.position;
  if (
    Math.hypot(
      p.x + 0.5 - self.x,
      p.y + 0.5 - self.y - v.self.eyeHeight,
      p.z + 0.5 - self.z,
    ) > 4.35
  )
    return go({ ...p, y: Math.floor(self.y) }, 2);
  // If danger interrupts a dig, the tree can be out of observation range
  // after the encounter. Remember our footing, not permission to dig.
  if (w.activity === "timber") w.timberReturn = floor(self);
  if (kind === "log") {
    const block = treeReader(map);
    const root = naturalRoot(block, p, target.name);
    if (root) {
      // Several visible targets can resolve to the same rejected base.
      const h = startTree({ block }, root, target.name, v.dimension);
      const position = h.logs.find((q) => !w.rejected.includes(key(q)));
      if (position) {
        w.harvest = h;
        return { kind: "dig", position };
      }
    }
    delete w.timberReturn;
    w.method = "search";
    w.phase = "木を探す";
    return walk(w, v);
  }
  return { kind: "dig", position: p };
}

// Select exactly one operation from current observations. No stored operation
// is replayed after interruption. Completion always rechecks the end state.
export function nextWork(
  w: Work,
  v: View,
  map: Worksite,
): PlayerOperation | null {
  if (w.status !== "active") return null;
  if (v.dimension !== w.dimension) return block(w, "次元が変化");
  if (
    logs(v) > (w.lastLogs ?? logs(v)) ||
    count(v, "cobblestone") > (w.lastStone ?? count(v, "cobblestone"))
  ) {
    w.changes++;
    w.idle = 0;
    w.failedAttempts = 0;
  }
  w.lastLogs = logs(v);
  w.lastStone = count(v, "cobblestone");
  if (w.attempts >= 100 || w.idle >= 12 || w.failedAttempts >= 3)
    return block(w, "進展がなく作業を保留");
  if (v.self.health === 0 || v.self.sleeping || v.self.mountedEntityId !== null)
    return block(w, "作業できない身体状態");
  delete w.stage;
  delete w.method;
  delete w.resource;
  delete w.needs;
  if (v.window) return { kind: "window_close" };
  const pos = v.self.position;
  if (w.harvest && horizontal(pos, w.harvest.root) <= 12) {
    const h = w.harvest;
    const stock: Record<string, number> = {};
    for (const i of v.self.inventory)
      stock[i.name] = (stock[i.name] ?? 0) + i.count;
    const drop = (
      v.perception.nearbyDroppedItems?.entities ?? v.perception.entities
    ).find(
      (e) =>
        e.droppedItem?.name === h.log &&
        e.distance <= 4 &&
        !w.rejected.includes("drop" + String(e.id)),
    );
    if (drop && !h.scaffold.length) {
      w.phase = "原木を回収";
      w.resource = "log";
      w.method = "pickup";
      return { kind: "collect_item", entityId: drop.id };
    }
    const cut = continueTree(
      {
        block: treeReader(map),
        visibleFloor: (p) => map.treeVisible?.(offset(p, 0, -1, 0)) ?? true,
      },
      { position: pos, dimension: v.dimension, stock },
      h,
      (p) =>
        w.rejected.includes(key(p)) ||
        (isHarvestLog(h, p) && !matchesHarvestLog(h, p, map)),
    );
    if (cut?.op) {
      w.phase = cut.phase;
      w.resource = "log";
      w.method = "extract";
      return cut.op;
    }
    delete w.harvest;
  }
  if (w.activity === "explore") {
    for (const b of v.perception.blocks) {
      if (w.discoveries.length >= 6) break;
      if (
        /^(?:[a-z_]+_ore|[a-z_]+_log|water|lava|chest|crafting_table|[a-z_]+_bed)$/.test(
          b.name,
        ) &&
        b.name.length <= 64 &&
        !w.discoveries.includes(b.name)
      )
        w.discoveries.push(b.name);
    }
    if (horizontal(pos, w.origin) >= 24) w.returning = true;
    w.phase = w.returning ? "探索を終えて出発地点に戻る" : "周辺を探索";
    if (!w.returning) return walk(w, v, map);
    if (horizontal(pos, w.origin) <= 2.5 && Math.abs(pos.y - w.origin.y) <= 2)
      return finish(w);
    return go(floor(w.origin), 1);
  }
  if (w.activity === "timber") {
    w.phase = "原木を回収";
    const interruptedAt = w.timberReturn ?? w.site;
    delete w.timberReturn;
    w.site = null;
    if (logs(v) >= w.targetLogs) return finish(w);
    if (interruptedAt) {
      const distance = horizontal(pos, interruptedAt);
      // Try the last approach once through normal navigation. Re-observe
      // before selecting another block, even if the trip fails.
      if (
        distance > 12 &&
        distance <= 48 &&
        Math.abs(pos.y - interruptedAt.y) <= 4
      ) {
        w.phase = "中断した採木地点へ戻る";
        return go(interruptedAt, 2);
      }
    }
    return harvest(w, v, map, "log");
  }

  const table = count(v, "crafting_table") > 0;
  const pick = [
    "netherite_pickaxe",
    "diamond_pickaxe",
    "iron_pickaxe",
    "stone_pickaxe",
    "wooden_pickaxe",
  ]
    .map((name) =>
      v.self.inventory.find((i) => i.name === name && i.durability !== 0),
    )
    .find(Boolean);
  const planks = v.self.inventory.find((i) => i.name.endsWith("_planks"));
  const log = v.self.inventory.find((i) => i.name.endsWith("_log"));
  const stone = count(v, "cobblestone") > 0;
  const plankCount = v.self.inventory.reduce(
    (n, i) => n + (i.name.endsWith("_planks") ? i.count : 0),
    0,
  );
  if (!w.site) {
    const need =
      7 +
      (table ? 0 : 4) +
      (pick || stone ? 0 : 3 + (count(v, "stick") >= 2 ? 0 : 2));
    w.needs = {
      walls: 7,
      table: !table,
      stone: !stone,
      pick: !pick && !stone,
      wood: need,
    };
    if (plankCount + 4 * logs(v) < need) {
      w.phase = "作業場の木材を集める";
      return harvest(w, v, map, "log");
    }
    w.site = siteNear(pos, map);
    if (!w.site) {
      w.phase = "平らな建築場所を探す";
      return walk(w, v);
    }
  }
  const site = w.site;
  const atSite =
    horizontal(pos, offset(site, 0.5, 0, 0.5)) < 0.85 &&
    Math.abs(pos.y - site.y) < 0.6;
  const cells = blueprint(site);
  const missing = cells.filter((c) => !matches(map.cell(c.position), c.item));
  if (!missing.length) return finish(w);
  const needStone = missing.some((c) => c.item === "cobblestone") && !stone;
  const needTable = missing.some((c) => c.item === "crafting_table");
  const needPlanks =
    missing.filter((c) => c.item === "planks").length +
    (needTable && !table ? 4 : 0) +
    (needStone && !pick ? 3 + (count(v, "stick") >= 2 ? 0 : 2) : 0);
  w.needs = {
    walls: missing.filter((c) => c.item === "planks").length,
    table: needTable && !table,
    stone: needStone,
    pick: needStone && !pick,
    wood: needPlanks,
  };
  // An unknown remote site is not evidence that the table or wall vanished.
  if (!atSite && cells.some((c) => map.cell(c.position) === null)) {
    delete w.needs;
    w.phase = "作業場に戻って再確認";
    return go(site, 0.5);
  }
  if (plankCount < needPlanks && (atSite || !stone)) {
    w.stage = "planks";
    w.phase = "板材を用意";
    if (!log) return harvest(w, v, map, "log");
    return {
      kind: "craft",
      item: log.name.replace(/_log$/, "_planks"),
      count: 4,
    };
  }
  if (needTable && !table && atSite) {
    w.stage = "table";
    w.phase = "作業台を作る";
    return { kind: "craft", item: "crafting_table", count: 1 };
  }
  if (!needTable && needStone) {
    w.stage = "stone";
    w.phase = "丸石を入手";
    if (pick) {
      if (v.self.equipment.hand?.name !== pick.name)
        return { kind: "equip", destination: "hand", item: pick.name };
      return harvest(w, v, map, "stone");
    }
    if (atSite) {
      w.phase = "採掘道具を作る";
      return count(v, "stick") < 2
        ? { kind: "craft", item: "stick", count: 4 }
        : { kind: "craft", item: "wooden_pickaxe", count: 1 };
    }
  }
  if (!atSite) {
    w.phase = "作業場へ戻る";
    return go(site, 0.5);
  }
  const cell = missing[0];
  if (!cell) return finish(w);
  if (map.cell(cell.position) !== "air")
    return block(w, "建築場所に別のブロック");
  if (cell.item === "planks") w.stage = "build";
  w.phase =
    cell.item === "crafting_table"
      ? "作業台を設置"
      : `壁と屋根を造る（${cells.length - missing.length}/9）`;
  const support =
    cell.face === "up"
      ? offset(cell.position, 0, -1, 0)
      : offset(cell.position, 0, 0, 1);
  if (!v.perception.blocks.some((b) => same(b.position, support))) {
    if (w.looks >= 2)
      return block(
        w,
        `設置面を確認できない（${cells.length - missing.length}/9）`,
      );
    return {
      kind: "look",
      target:
        cell.face === "up" && support.y < site.y
          ? offset(support, w.looks ? 0.7 : 0.5, 0.99, w.looks ? 0.12 : 0.5)
          : offset(support, w.looks ? 0.7 : 0.5, 0.5, 0.01),
    };
  }
  const item = cell.item === "planks" ? planks?.name : cell.item;
  if (!item) return block(w, "板材が不足");
  return { kind: "place", position: cell.position, item, face: cell.face };
}

export function recordWork(
  w: Work,
  op: PlayerOperation,
  confirmed: boolean,
  before: View,
  after: View,
  map?: Worksite,
) {
  let cut: { dimension: string; root: Point; log: string } | undefined;
  if (confirmed && w.harvest && map) {
    const h = w.harvest;
    const block = treeReader(map);
    const beforeCut = h.logs.length;
    const finished = afterTreeStep({ block }, h, op);
    // Only naturalRoot starts a harvest. Crossing to zero verified logs
    // identifies its last cut even when the base was removed first.
    if (
      finished &&
      before.dimension === h.dimension &&
      after.dimension === h.dimension &&
      block(h.root) === "air" &&
      treeSoil.has(block(offset(h.root, 0, -1, 0)) ?? "") &&
      !adjoinsConstruction(block, h.root)
    )
      cut = { dimension: h.dimension, root: h.root, log: h.log };
    // Removing a segment can expose a previously occluded face. Keep
    // unrelated failures and never retry just because another tick elapsed.
    if (h.logs.length < beforeCut)
      w.rejected = w.rejected.filter(
        (id) => !h.logs.some((p) => key(p) === id),
      );
  }
  w.attempts++;
  w.lastLogs = logs(after);
  w.lastStone = count(after, "cobblestone");
  if (confirmed && w.activity === "timber" && op.kind === "dig") {
    delete w.timberReturn;
    w.site = null;
  }
  if (confirmed) w.failedAttempts = 0;
  w.looks = op.kind === "look" ? w.looks + 1 : 0;
  const material =
    confirmed && ["craft", "place", "collect_item"].includes(op.kind);
  const gained =
    logs(after) > logs(before) ||
    count(after, "cobblestone") > count(before, "cobblestone");
  const explored =
    confirmed &&
    w.activity === "explore" &&
    (w.returning
      ? horizontal(before.self.position, w.origin) -
        horizontal(after.self.position, w.origin)
      : horizontal(after.self.position, w.origin) -
        horizontal(before.self.position, w.origin)) > 1;
  if (material || gained || explored) {
    w.changes++;
    w.idle = 0;
  } else w.idle++;
  if (!confirmed) {
    if (op.kind === "move_to" || op.kind === "dig") {
      w.rejected.push(key(floor(op.position)));
      w.direction++;
    } else if (op.kind === "collect_item")
      w.rejected.push("drop" + String(op.entityId));
    w.rejected = w.rejected.slice(-12);
    if (op.kind === "craft" || op.kind === "place" || w.returning)
      w.failedAttempts++;
  }
  if (w.idle > 0 && w.idle % 4 === 0) w.direction++;
  return cut;
}
