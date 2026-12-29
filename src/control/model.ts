import { z } from "zod";
import { openAIReasoningEfforts } from "../config/schema.js";
import { expedition } from "./expedition.js";
import { experience } from "./outcomes.js";
import { key, type Point } from "../minecraft/survey.js";

const axis = z.int().min(-30000000).max(30000000);
export const position = z.strictObject({
  x: axis,
  y: z.int().min(-2048).max(2048),
  z: axis,
});
export const itemName = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,78}$/u)
  .refine((n) => n !== "constructor");
const id = z.int().positive();
const title = z.string().trim().min(1).max(96);
const priority = z.int().min(0).max(100);
const range = z.strictObject({ a: position, b: position });
export const zone = range.extend({
  kind: z.enum([
    "protect",
    "deny",
    "source",
    "supply",
    "retreat",
    "facility",
    "noUse",
  ]),
});
export const cell = position.extend({
  item: itemName,
  stage: z.enum(["base", "shell", "inside", "support"]),
});
const design = z
  .strictObject({ title, cells: z.array(cell).min(1).max(4096) })
  .refine((d) => new Set(d.cells.map(key)).size === d.cells.length);
export const blueprint = z.strictObject({
  id,
  dimension: z.string(),
  at: z.number(),
  design,
});
export const schedule = z.discriminatedUnion("when", [
  z.strictObject({ when: z.literal("now") }),
  z.strictObject({ when: z.literal("after"), id }),
  z.strictObject({ when: z.literal("at"), time: z.int().nonnegative() }),
  z.strictObject({ when: z.literal("game"), tick: z.int().min(0).max(23999) }),
  z.strictObject({
    when: z.literal("stock"),
    item: itemName,
    count: id.max(100000),
  }),
  z.strictObject({
    when: z.literal("event"),
    event: z.enum(["away", "return", "rain", "lowHealth"]),
  }),
  z.strictObject({
    when: z.enum(["repeat", "theme"]),
    seconds: id.min(15).max(31536000),
  }),
]);
export const intent = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("sleep") }),
  z.strictObject({
    kind: z.enum(["move", "look", "explore"]),
    target: position,
  }),
  z.strictObject({
    kind: z.literal("patrol"),
    route: z.array(position).min(2).max(64),
  }),
  range.extend({ kind: z.enum(["clear", "dig", "timber"]) }),
  z.strictObject({ kind: z.literal("build"), version: id }),
  z.strictObject({
    kind: z.literal("farm"),
    crop: z.enum(["wheat", "carrots", "potatoes", "beetroots"]),
    target: position.nullable(),
    count: id.max(64),
    finish: z.enum(["sow", "mature", "harvest", "replant"]),
    store: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("supply"),
    item: itemName,
    count: id.max(1024),
  }),
  z.strictObject({
    kind: z.literal("equip"),
    item: itemName,
    slot: z.enum(["head", "torso", "legs", "feet", "hand", "off-hand"]),
  }),
  z.strictObject({
    kind: z.literal("control"),
    key: z.enum([
      "forward",
      "back",
      "left",
      "right",
      "jump",
      "sneak",
      "sprint",
    ]),
  }),
]);
export const plan = z.strictObject({
  title,
  priority,
  schedule,
  intent,
  deadline: z.int().nonnegative().nullable(),
  goal: z.string().max(180),
});
const numbers = z.record(itemName, z.int().nonnegative());
export const rearrange = z.strictObject({
  op: z.literal("arrange"),
  id,
  action: z.enum([
    "before",
    "after",
    "insert",
    "detach",
    "schedule",
    "replace",
  ]),
  other: id.optional(),
  schedule: schedule.optional(),
  intent: intent.optional(),
  title: title.optional(),
});
const job = plan.extend({
  sourcingDiamond: z.literal(true).optional(),
  // Older orders may have no stance or a null after a missed direct walk.
  miningFace: z
    .strictObject({
      stance: position,
      waypoint: position.optional(),
      route: z.enum(["via", "spent"]).optional(),
      remaining: z.number().nonnegative().optional(),
    })
    .nullish(),
  field: z
    .strictObject({
      plots: z.array(position).max(64),
      harvested: z.array(z.int()),
      sown: z.array(z.int()),
      stage: z.enum(["prepare", "grow", "harvest", "replant", "store"]),
      baseline: z.int(),
      ageSum: z.int().optional(),
      unchanged: z.int().optional(),
      deposited: z.int().optional(),
      yieldCount: z.int().optional(),
      failedGather: z.int().optional(),
      check: z.int().default(0),
    })
    .optional(),
  parent: id.optional(),
  rank: z.int().optional(),
  reason: z.string().optional(),
  id,
  dimension: z.string(),
  status: z.enum([
    "queued",
    "working",
    "waiting",
    "paused",
    "done",
    "cancelled",
  ]),
  next: z.number(),
  cursor: z.int(),
  tries: z.int(),
  sleptDay: z.int().optional(),
  stall: z.strictObject({ key: z.string(), count: z.int() }).optional(),
  phase: z.string(),
  approved: z.array(z.string()),
  cycles: z.int(),
  matched: z.int(),
  start: z.int(),
  urgent: z.boolean(),
  triggered: z.boolean(),
  skipped: z.array(z.string()),
});
export const topic = z.enum([
  "general",
  "design",
  "explore",
  "supply",
  "mission",
  "question",
  "urgent",
]);
const mode = z.enum(["auto", "queue", "manual", "pause"]);
const restrictions = z
  .array(
    z.enum([
      "dig",
      "place",
      "use",
      "equip",
      "craft",
      "open_window",
      "attack",
      "move_to",
      "control",
    ]),
  )
  .max(12);
const message = z.strictObject({
  channel: z.enum(["dashboard", "game", "note"]).optional(),
  draft: z.boolean().optional(),
  id,
  at: z.number(),
  topic,
  thread: id.nullable(),
  from: z.enum(["bot", "system", "owner"]),
  text: z.string(),
  important: z.boolean(),
  read: z.boolean(),
  resolved: z.boolean(),
  recheckedAt: z.number().optional(),
  job: id.nullable(),
  approval: z.string().nullable(),
  proposal: intent.nullable(),
  proposalDimension: z.string().nullable().default(null),
  version: id.nullable(),
});
const event = z.strictObject({ at: z.number(), text: z.string() });
const batch = z.strictObject({
  position,
  dimension: z.string(),
  ore: itemName,
  count: z.int().min(1).max(8),
  check: z.number(),
  stalled: z
    .strictObject({ count: z.int().min(1).max(8), since: z.number() })
    .optional(),
});
const fieldHut = z.strictObject({
  dimension: z.string(),
  work: position,
  door: position,
  inside: position,
  outside: position,
});
export const roomSchema = z.strictObject({
  hut: fieldHut.optional(),
  mineHut: fieldHut.optional(),
  breeding: z
    .strictObject({
      dimension: z.string(),
      site: position,
      kind: z.string(),
      item: itemName,
      parents: z.tuple([z.uuid(), z.uuid()]),
      keep: z.int().min(0).max(8),
      fed: z.int().min(0).max(2),
      at: z.number(),
      result: z.enum(["attempt", "unknown", "born"]),
    })
    .optional(),
  launchedBoats: z.array(z.uuid()).max(8).optional(),
  stumps: z
    .array(
      z.strictObject({
        dimension: z.string(),
        root: position,
        sapling: itemName,
        collected: z.boolean().optional(),
        steppedAside: z.boolean().optional(),
      }),
    )
    .max(24)
    .optional(),
  woodcut: z
    .strictObject({
      dimension: z.string(),
      root: position,
      repeated: z.boolean(),
      until: z.number(),
    })
    .optional(),
  forest: z
    .strictObject({
      dimension: z.string(),
      work: position,
      chest: position,
      furnace: position,
      crafting_table: position,
    })
    .optional(),
  relay: z
    .strictObject({
      dimension: z.string(),
      work: position,
      entry: position,
      chest: position,
      crafting_table: position,
      furnace: position.optional(),
      placed: z.array(z.enum(["chest", "crafting_table"])).max(2),
      visits: z.int().nonnegative(),
      lastVisit: z.number().optional(),
      detour: z.number().optional(),
      stay: z.strictObject({ depart: z.number(), probes: z.int() }).optional(),
      returning: z.boolean().optional(),
      cache: z.strictObject({ at: z.number(), stock: numbers }).optional(),
    })
    .optional(),
  expedition: expedition.optional(),
  provisionUntil: z.number().optional(),
  experience: experience.optional(),
  workMisses: z
    .array(
      z.strictObject({
        target: z.string().max(256),
        context: z.string().max(1024),
        count: z.int().positive().max(5),
        at: z.number(),
      }),
    )
    .max(128)
    .optional(),
  extraChests: z
    .array(
      z.strictObject({
        dimension: z.string(),
        anchor: position,
        position,
      }),
    )
    .max(12)
    .optional(),
  garden: z
    .strictObject({
      dimension: z.string(),
      anchor: position,
      plots: z.array(position).min(4).max(24),
      starting: z.literal(true).optional(),
    })
    .optional(),
  prospect: z.array(position).max(18).default([]),
  lastSoilRepair: z
    .strictObject({
      dimension: z.string(),
      position,
      from: position,
      at: z.number(),
      opened: z.boolean(),
    })
    .optional(),
  repairs: z
    .array(
      z.strictObject({
        position,
        item: itemName,
        at: z.number(),
        dimension: z.string(),
        evidence: z.enum(["blast", "breach", "yard", "design"]),
      }),
    )
    .max(128)
    .default([]),
  landmarks: z
    .object({
      home: position.optional(),
      bed: position.optional(),
      respawn: position.optional(),
    })
    .optional(),
  seq: z.int().default(0),
  mode: mode.default("auto"),
  locks: restrictions.default([]),
  jobs: z.array(job).default([]),
  versions: z.array(blueprint).default([]),
  zones: z.array(zone.extend({ id, dimension: z.string() })).default([]),
  messages: z.array(message).default([]),
  events: z.array(event).default([]),
  losses: z
    .array(
      z.strictObject({
        dimension: z.string(),
        at: z.number(),
        site: position,
        carried: z.array(itemName).max(48).optional(),
        contested: z.boolean().optional(),
        failed: z.boolean(),
      }),
    )
    .max(8)
    .default([]),
  rested: z.int().optional(),
  replant: z.strictObject({ position, dimension: z.string() }).optional(),
  // Harvesting seed for an interrupted sowing can leave a second hole.
  seedPlot: z.strictObject({ position, dimension: z.string() }).optional(),
  smelting: batch.optional(),
  deferredBatch: batch.optional(),
  firing: z
    .strictObject({
      dimension: z.string(),
      ore: itemName,
      fuel: itemName,
      sites: z.array(position).min(1).max(4),
      outstanding: z.int().min(0).max(24),
      others: z.array(batch).max(2),
    })
    .optional(),
  stock: numbers.default({}),
  health: z.number().nullable().default(null),
  seen: z.number().default(0),
  storageMemory: z
    .array(
      z.strictObject({
        dimension: z.string(),
        position,
        mate: position.optional(),
        at: z.int().nonnegative(),
        stock: numbers,
        space: numbers,
      }),
    )
    .max(20)
    .optional(),
  chests: z
    .array(z.strictObject({ at: z.number(), zone: id, stock: numbers }))
    .default([]),
  visited: z.array(z.string()).default([]),
  changes: z.array(event).default([]),
  requests: z.array(z.string()).default([]),
});
export const command = z.discriminatedUnion("op", [
  rearrange,
  z.strictObject({ op: z.enum(["stop", "resume", "retreat", "seen"]) }),
  z.strictObject({ op: z.literal("mode"), mode, locks: restrictions }),
  z.strictObject({
    op: z.literal("post"),
    topic,
    thread: id.nullable(),
    text: z.string().trim().min(1).max(1600),
    important: z.boolean(),
    consult: z.boolean(),
    effort: z.enum(openAIReasoningEfforts).optional(),
    version: id.nullable(),
  }),
  z.strictObject({
    op: z.literal("message"),
    id,
    action: z.enum(["read", "resolve", "accept", "reject", "retry"]),
  }),
  z.strictObject({ op: z.literal("zone"), zone }),
  z.strictObject({ op: z.literal("remove"), id }),
  z.strictObject({ op: z.literal("save"), design }),
  z.strictObject({ op: z.literal("discard"), id }),
  z.strictObject({
    op: z.literal("reserve"),
    id,
    schedule,
    priority,
    deadline: plan.shape.deadline,
  }),
  z.strictObject({ op: z.literal("add"), plan, urgent: z.boolean() }),
  z.strictObject({
    op: z.literal("job"),
    id,
    action: z.enum(["pause", "resume", "cancel", "interrupt", "edit"]),
    priority,
    deadline: z.int().nonnegative().nullable(),
  }),
]);
export const envelope = z.strictObject({
  request: z.uuid(),
  dimension: z.string().max(96).optional(),
  command,
});
export type RoomState = z.output<typeof roomSchema>;
export type Job = z.output<typeof job>;
export type Intent = z.output<typeof intent>;
export type Plan = z.output<typeof plan>;
export type Zone = RoomState["zones"][number];
export type Message = RoomState["messages"][number];
export type Cell = z.output<typeof cell>;
export type Design = z.output<typeof design>;
export type Stock = Record<string, number>;

export function inside(p: Point, r: { a: Point; b: Point }) {
  return (["x", "y", "z"] as const).every(
    (k) => p[k] >= Math.min(r.a[k], r.b[k]) && p[k] <= Math.max(r.a[k], r.b[k]),
  );
}
export function volume({ a, b }: { a: Point; b: Point }) {
  return (
    (Math.abs(a.x - b.x) + 1) *
    (Math.abs(a.y - b.y) + 1) *
    (Math.abs(a.z - b.z) + 1)
  );
}
export function* box({ a, b }: { a: Point; b: Point }) {
  if (volume({ a, b }) > 4096) throw Error("Area exceeds 4096 blocks");
  for (let y = Math.max(a.y, b.y); y >= Math.min(a.y, b.y); y--)
    for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++)
      for (let z = Math.min(a.z, b.z); z <= Math.max(a.z, b.z); z++)
        yield { x, y, z };
}
