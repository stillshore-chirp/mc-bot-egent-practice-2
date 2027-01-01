import type Database from "better-sqlite3";
import { z } from "zod";
import { damageKinds } from "../minecraft/starvation-observer.js";
import type {
  PlayerBodyEvent,
  PlayerBodyDeathCause,
  PlayerBodyObservation as View,
  PlayerOperation,
} from "../minecraft/player-body.js";
import type { BodyVisibleEntity as Mob } from "../minecraft/player-body-observation.js";
import { playerOperationNames } from "../minecraft/player-body-schema.js";

// Diagnostic data only. No raw packets, message text, stable entity ids,
// username, memory content or action arguments other than movement targets.
const species = z.enum([
  "drowned",
  "skeleton",
  "stray",
  "bogged",
  "pillager",
  "witch",
  "creeper",
  "zombie",
  "husk",
  "spider",
  "enderman",
  "other",
]);
const kind = (name: string) =>
  species.options.find((s) => s === name) ?? "other";
const weapon = z.enum(["bow", "crossbow", "trident", "other", "unknown"]);
const point = z.tuple([z.number(), z.number(), z.number()]);
interface Point {
  x: number;
  y: number;
  z: number;
}
const xyz = ({ x, y, z }: Point): z.infer<typeof point> => [x, y, z];
const time = z.int().nonnegative();
const op = z.enum(playerOperationNames);
const mob = z.object({
  ref: time.nullable(),
  kind: species,
  hand: weapon,
  distance: z.number(),
  position: point,
});
const frame = z.object({
  at: time,
  observed: time,
  position: point,
  health: z.number().nullable(),
  food: z.number().nullable(),
  water: z.boolean().nullable(),
  lava: z.boolean().nullable(),
  fire: z.boolean().nullable(),
  oxygen: z.number().nullable(),
  dimension: z.enum(["overworld", "the_nether", "the_end", "other"]),
  scan: z.enum(["absent", "partial", "complete"]),
  radius: z.number().nullable(),
  received: time.nullable(),
  checked: time.nullable(),
  occluded: time.nullable(),
  unchecked: time.nullable(),
  visible: time.nullable(),
  eligible: time,
  nearest: mob.nullable(),
  ranged: mob.nullable(),
  hurt: z.boolean(),
  travelInterrupted: z.boolean(),
  type: z.literal("assess"),
});
const entry = z.discriminatedUnion("type", [
  frame,
  z.object({
    at: time,
    type: z.literal("sample"),
    reason: z.enum(["vitals", "entities"]),
    position: point,
    health: z.number().nullable(),
    food: z.number().nullable(),
    visible: time.nullable(),
    partial: z.boolean(),
    trident: z.boolean().nullable(),
  }),
  z.object({
    at: time,
    type: z.literal("escape"),
    triggered: z.boolean(),
    protectingMeal: z.boolean().nullable(),
  }),
  z.object({
    at: time,
    type: z.literal("risk"),
    rangedDanger: z.boolean(),
    unseen: z.boolean(),
    intercepted: z.boolean(),
    repeated: z.boolean(),
    consideredHazards: time.nullable(),
  }),
  z.object({ at: time, type: z.literal("exit"), target: point.nullable() }),
  z.object({
    at: time,
    type: z.literal("supply"),
    decision: time.nullable(),
    action: op.nullable(),
    stage: z.enum(["preview", "selection"]),
    health: z.number().nullable(),
    food: z.number().nullable(),
    retry: time.nullable(),
    target: point.nullable(),
    field: z.enum(["visit", "waypoint", "other"]),
    awaitingHarvest: z.boolean(),
  }),
  z.object({
    at: time,
    type: z.literal("operation"),
    target: point.optional(),
    ref: time,
    action: op,
    stage: z.enum([
      "started",
      "dispatched",
      "failed",
      "successful",
      "interrupted",
      "unverified",
    ]),
  }),
  z.object({
    at: time,
    type: z.literal("projectile"),
    ref: time.nullable(),
    kind: z.enum(["arrow", "spectral_arrow", "trident"]),
    position: point,
    range: z.number(),
  }),
  z.object({
    at: time,
    type: z.literal("damage"),
    hit: z
      .object({
        method: z.enum(damageKinds).nullable(),
        cause: time.nullable(),
        direct: time.nullable(),
      })
      .nullable(),
    source: species.nullable(),
    starvation: z.boolean(),
    during: time.nullable(),
  }),
  z.object({
    at: time,
    type: z.literal("reaction"),
    step: z.enum(["starvation", "deferred", "wake"]),
  }),
]);
const cause = z.object({
  evidence: z.enum(["damage_event", "death_notification"]),
  confidence: z.enum(["observed", "unknown"]),
  source: species.nullable(),
  method: z
    .enum([
      "trident",
      "arrow",
      "mob",
      "fall",
      "drown",
      "starve",
      "lava",
      "inFire",
      "onFire",
      "explosion",
      "other",
    ])
    .nullable(),
});
export const deathRecord = z.object({
  version: z.literal(1),
  at: time,
  position: point.nullable(),
  during: time.nullable(),
  initial: cause.nullable(),
  active: z.object({ action: op, started: time }).nullable(),
  incomplete: z.boolean(),
  entries: z.array(entry).max(192),
});
export const notice = z.object({ at: time, cause });
function summarize(c: PlayerBodyDeathCause) {
  const method = c.causeKey?.split(".")[2];
  return {
    evidence: c.provenance,
    confidence: c.confidence,
    source: c.source ? kind(c.source.name) : null,
    method: method
      ? (cause.shape.method.safeParse(method).data ?? "other")
      : null,
  };
}
type Entry = z.infer<typeof entry>;
const windowMs = 30000;

// A single writer per runtime. Only persist on death, correction or respawn.
// Observation failures must never change the wake, escape or stop paths.
export class DeathEvidence {
  private rows: Entry[] = [];
  private entities = new Map<number, number>();
  private nextRef = 0;
  private active:
    | {
        id: string;
        ref: number;
        action: PlayerOperation["kind"];
        started: number;
      }
    | undefined;
  private serial = 0;
  private lastLostAt = -Infinity;
  private last: number | undefined;
  private awaiting = false;
  private failed = 0;
  constructor(private db: Database.Database) {}
  get writeFailures() {
    return this.failed;
  }
  begin() {
    this.reset();
    this.awaiting = false;
    this.last = undefined;
  }
  private reset() {
    this.rows = [];
    this.entities.clear();
    this.nextRef = 0;
    this.active = undefined;
    this.lastLostAt = -Infinity;
    this.serial = 0;
  }
  private ref(id: number | null) {
    if (id === null || !Number.isSafeInteger(id)) return null;
    const known = this.entities.get(id);
    if (known !== undefined) return known;
    if (this.entities.size === 128) {
      const oldest = this.entities.keys().next();
      if (!oldest.done) this.entities.delete(oldest.value);
    }
    this.entities.set(id, ++this.nextRef);
    return this.nextRef;
  }
  private contact(m: Mob | undefined) {
    if (!m) return null;
    const held = m.equipment?.mainHand;
    return {
      ref: this.ref(m.id),
      kind: kind(m.name),
      position: xyz(m.position),
      distance: m.distance,
      hand:
        held === undefined
          ? ("unknown" as const)
          : (weapon.options.find((s) => s === held) ?? ("other" as const)),
    };
  }
  assess(v: View, mobs: readonly Mob[], hurt: boolean, interrupted: boolean) {
    try {
      if (this.awaiting) return;
      const scan = v.perception.nearbyHostiles;
      const agg = scan?.aggregate;
      const s = v.self;
      this.add({
        at: Date.now(),
        type: "assess",
        observed: Date.parse(v.observedAt),
        dimension: frame.shape.dimension.safeParse(v.dimension).data ?? "other",
        position: xyz(s.position),
        health: s.health,
        food: s.food,
        oxygen: s.oxygen,
        water: s.inWater,
        lava: s.inLava,
        fire: s.onFire,
        scan: !scan
          ? "absent"
          : scan.candidateSearchMayBeTruncated ||
              scan.omittedEntityCandidates > 0 ||
              (agg?.occlusionCheck.uncheckedCandidates ?? 0) > 0 ||
              (agg?.occlusionCheck.omittedUnoccludedDetails ?? 0) > 0
            ? "partial"
            : "complete",
        radius: scan?.maxDistance ?? null,
        received: agg?.clientReceivedHostileCount ?? null,
        checked: agg?.occlusionCheck.candidatesChecked ?? null,
        occluded: agg?.occlusionCheck.occludedCandidates ?? null,
        unchecked: agg?.occlusionCheck.uncheckedCandidates ?? null,
        visible: scan?.entities.length ?? null,
        eligible: mobs.length,
        nearest: this.contact(mobs[0]),
        ranged: this.contact(
          mobs.find((m) =>
            /^(drowned|skeleton|bogged|stray|pillager|witch)$/u.test(m.name),
          ),
        ),
        hurt,
        travelInterrupted: interrupted,
      });
    } catch {
      this.lastLostAt = Date.now();
    }
  }
  supply(
    row: {
      at: number;
      stage: "preview" | "selection";
      health: number | null;
      food: number | null;
      retry?: number | undefined;
    },
    id: number | undefined,
    awaitingHarvest: boolean,
    action?: {
      op?: PlayerOperation | undefined;
      fieldDestination?: Point;
      visitField?: boolean;
    },
  ) {
    if (this.awaiting) return;
    this.add({
      at: row.at,
      type: "supply",
      stage: row.stage,
      awaitingHarvest,
      health: row.health,
      food: row.food,
      decision: id ?? null,
      action: action?.op?.kind ?? null,
      target: action?.op?.kind === "move_to" ? xyz(action.op.position) : null,
      retry: row.retry ?? null,
      field: action?.fieldDestination
        ? "waypoint"
        : action?.visitField
          ? "visit"
          : "other",
    });
  }
  add(row: Entry) {
    if (this.awaiting) return;
    // Eviction by age is normal. Count capacity loss separately.
    while (this.rows[0] && this.rows[0].at < row.at - windowMs)
      this.rows.shift();
    if (this.rows.length === 192) {
      this.lastLostAt = this.rows.shift()?.at ?? row.at;
    }
    this.rows.push(row);
  }
  body(e: PlayerBodyEvent, position?: Point) {
    try {
      const at = Date.parse(e.at);
      switch (e.type) {
        case "disconnected":
        case "reconnected":
          this.begin();
          return;
        case "bot_death_cause_updated":
          if (Date.parse(e.deathAt) === this.last)
            this.db
              .prepare(
                "UPDATE death_evidence SET notice=? WHERE at=? AND notice IS NULL",
              )
              .run(
                JSON.stringify(notice.parse({ at, cause: summarize(e.cause) })),
                this.last,
              );
          return;
        case "bot_respawn":
          if (this.last !== undefined && Date.parse(e.deathAt) !== this.last)
            return;
          this.reset();
          this.awaiting = false;
          if (Date.parse(e.deathAt) === this.last)
            this.db
              .prepare(
                "UPDATE death_evidence SET respawn=? WHERE at=? AND respawn IS NULL",
              )
              .run(at, this.last);
          return;
        case "bot_death": {
          if (this.last === at) return;
          const rows = this.rows;
          const active = this.active
            ? { action: this.active.action, started: this.active.started }
            : null;
          const during = this.active?.ref ?? null,
            lost = this.lastLostAt >= at - windowMs;
          this.reset();
          this.awaiting = true;
          this.last = undefined;
          const entries: Entry[] = [];
          let incomplete = lost;
          for (const row of rows) {
            if (row.at < at - windowMs) continue;
            const value = entry.safeParse(row);
            if (row.at > at || !value.success) {
              incomplete = true;
              continue;
            }
            entries.push(value.data);
          }
          const payload = JSON.stringify(
            deathRecord.parse({
              version: 1,
              at,
              during,
              active,
              position: position ? xyz(position) : null,
              initial: e.cause ? summarize(e.cause) : null,
              entries,
              incomplete,
            }),
          );
          this.db.transaction(() => {
            this.db
              .prepare("INSERT INTO death_evidence(at,payload) VALUES(?,?)")
              .run(at, payload);
            this.db
              .prepare(
                "DELETE FROM death_evidence WHERE seq <= (SELECT max(seq)-64 FROM death_evidence)",
              )
              .run();
          })();
          this.last = at;
          return;
        }
        case "state_changed":
          if (e.sample && (e.reason === "vitals" || e.reason === "entities"))
            this.add({
              type: "sample",
              at,
              reason: e.reason,
              ...e.sample,
              position: xyz(e.sample.position),
            });
          return;
        case "projectile_received":
          this.add({
            type: "projectile",
            ref: this.ref(e.id),
            at,
            kind: e.kind,
            position: xyz(e.position),
            range: e.range,
          });
          return;
        case "bot_damaged":
          this.add({
            type: "damage",
            hit: e.hit
              ? {
                  method: e.hit.method,
                  cause: this.ref(e.hit.cause),
                  direct: this.ref(e.hit.direct),
                }
              : null,
            at,
            source: e.source ? kind(e.source.name) : null,
            starvation: !!e.starvation,
            during: this.active?.ref ?? null,
          });
          return;
        case "operation_started":
          if (this.awaiting) return;
          this.active = {
            id: e.operationId,
            ref: ++this.serial,
            action: e.operation,
            started: at,
          };
          this.add({
            type: "operation",
            at,
            ref: this.serial,
            action: e.operation,
            stage: "started",
            ...(e.target ? { target: xyz(e.target) } : {}),
          });
          return;
        case "operation_dispatched":
        case "operation_completed":
        case "operation_failed":
          if (this.active?.id !== e.operationId) return;
          this.add({
            type: "operation",
            at,
            ref: this.active.ref,
            action: e.operation,
            stage:
              e.type === "operation_completed"
                ? e.status
                : e.type === "operation_failed"
                  ? "failed"
                  : "dispatched",
          });
          if (e.type !== "operation_dispatched") this.active = undefined;
      }
    } catch {
      this.failed++;
    }
  }
}
