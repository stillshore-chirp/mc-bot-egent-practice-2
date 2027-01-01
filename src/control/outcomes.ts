import { z } from "zod";
import type {
  PassivePickup,
  PlayerBodyObservation,
  PlayerOperationResult,
} from "../minecraft/player-body.js";
import type { Context } from "./planning.js";
import type { Point } from "../minecraft/survey.js";

const siteLimit = 128;
const supplyWindow = 4;
const timberHistory = 16;
const siteReviewMs = 900000;
const site = z.object({
  key: z.string().max(160),
  at: z.number(),
  visits: z.int(),
  dry: z.int(),
  cost: z.number(),
  food: z.number(),
  wear: z.number(),
  gained: z.number(),
  retry: z.number(),
  result: z.string().max(60),
});
export const experience = z.object({
  dimension: z.string(),
  since: z.number(),
  progress: z.number(),
  // The vein was worked. This does not identify the source of later drops.
  oreCutAt: z.number().optional(),
  incidental: z
    .object({
      at: z.number(),
      item: z.string().max(64),
      before: z.int(),
      after: z.int(),
    })
    .optional(),
  last: z.number(),
  sites: z.array(site).max(siteLimit),
  inspections: z
    .array(
      z.object({
        x: z.int(),
        y: z.int(),
        z: z.int(),
        ground: z.string().max(128),
        at: z.number(),
      }),
    )
    .max(32)
    .optional(),
  misses: z.int(),
  probes: z.int(),
  idle: z.number(),
  repeats: z.int(),
  reason: z.string(),
  alarm: z.string(),
  switched: z.number(),
  until: z.number(),
  banks: z
    .array(
      z.object({
        x: z.number(),
        y: z.number(),
        z: z.number(),
        until: z.number(),
      }),
    )
    .max(6)
    .optional(),
  supply: z
    .object({
      // Keep the four most recent moves readable by earlier builds.
      moves: z.array(z.string().max(160)).max(supplyWindow),
      earlier: z
        .array(z.string().max(160))
        .max(timberHistory - supplyWindow)
        .optional(),
      last: z.number(),
      hold: z.string().max(160),
      previous: z
        .array(z.object({ key: z.string().max(160), until: z.number() }))
        .max(8)
        .optional(),
      until: z.number(),
    })
    .optional(),
  // Recent level runs, independent of the current return route.
  galleries: z
    .array(
      z.object({
        y: z.int(),
        alongX: z.boolean(),
        line: z.int(),
        low: z.int(),
        high: z.int(),
      }),
    )
    .max(128)
    .optional(),
  passage: z
    .object({
      origin: z.object({ x: z.int(), y: z.int(), z: z.int() }),
      dx: z.int(),
      dz: z.int(),
      at: z.number(),
      walked: z.literal(true).optional(),
      walkedTo: z.int().positive().optional(),
      // Confirmed steps back to the workshop, consumed in reverse.
      refill: z
        .array(z.object({ x: z.int(), y: z.int(), z: z.int() }))
        .optional(),
      // Starting points of completed straight legs, in walking order.
      turns: z
        .array(z.object({ x: z.int(), y: z.int(), z: z.int() }))
        .optional(),
    })
    .optional(),
  loop: z.array(z.string()).max(6),
  side: z
    .object({
      since: z.number(),
      until: z.number(),
      reason: z.string(),
      steps: z.int(),
    })
    .optional(),
  depart: z.number().optional(),
  descended: z.boolean().optional(),
  emptyTrips: z.int().optional(),
  surfacePending: z.boolean().optional(),
  dryPassages: z
    .array(z.object({ key: z.string().max(160), retry: z.number() }))
    .max(8)
    .optional(),
  checked: z.int().optional(),
  result: z.string(),
  method: z.string(),
  lastId: z.string().optional(),
  recentIds: z.array(z.string()).max(128).optional(),
});
export type Experience = z.infer<typeof experience>;
export const initial = (dimension: string, now: number): Experience => ({
  dimension,
  since: now,
  progress: now,
  last: now,
  sites: [],
  misses: 0,
  probes: 0,
  idle: 0,
  repeats: 0,
  reason: "",
  alarm: "",
  switched: 0,
  until: 0,
  loop: [],
  result: "観測開始",
  method: "地表調査",
});
export function address(kind: string, p: Point) {
  return [kind, Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)].join("/");
}
export function passageKey({
  origin,
  dx,
  dz,
}: {
  origin: Point;
  dx: number;
  dz: number;
}) {
  return address("branch", origin) + "/" + String(dx) + "/" + String(dz);
}
export function isIronDrop(name: string) {
  return /^(raw_iron|iron_ore|deepslate_iron_ore)$/u.test(name);
}

export function observe(
  c: Pick<Context, "stock" | "health" | "food">,
  v?: PlayerBodyObservation,
) {
  const entries = Object.entries(c.stock);
  const logs = entries.reduce(
    (n, [item, count]) => (item.endsWith("_log") ? n + count : n),
    0,
  );
  const worn = v
    ? Object.entries(v.self.equipment).filter(
        ([slot, item]) =>
          !slot.includes("hand") &&
          item &&
          /^iron_(helmet|chestplate|leggings|boots)$/u.test(item.name) &&
          item.durability !== 0,
      ).length
    : null;
  return {
    health: c.health,
    food: c.food,
    raw: entries.reduce((n, [k, x]) => n + (isIronDrop(k) ? x : 0), 0),
    ingots: c.stock.iron_ingot ?? 0,
    diamond: c.stock.diamond ?? 0,
    armor: entries.reduce(
      (n, [k, x]) =>
        n + (/^iron_(helmet|chestplate|leggings|boots)$/u.test(k) ? x : 0),
      0,
    ),
    worn,
    ...(logs ? { logs } : {}),
    torches: c.stock.torch ?? 0,
    bread: c.stock.bread ?? 0,
    tool: v?.self.equipment.hand?.durability ?? null,
  };
}
function pickupReading(view: PlayerBodyObservation) {
  const { health, food, inventory } = view.self;
  if (health === null || health <= 0 || food === null) return;
  const stock: Record<string, number> = {};
  for (const item of inventory) {
    if (item.slot >= 9 && item.slot < 45)
      stock[item.name] = (stock[item.name] ?? 0) + item.count;
  }
  return { stock, reading: observe({ health, food, stock }, view) };
}

// Automatic pickup has no provision choice. Only the body's own observation
// pair can attribute a gain to this operation, not the next planning tick.
export function recordAutomaticPickup(
  previous: Experience | undefined,
  id: string,
  result: PlayerOperationResult,
) {
  const { operation, observedEffect, before, after } = result;
  if (
    operation.kind !== "collect_item" ||
    result.status !== "successful" ||
    result.sameLife !== true ||
    result.recoveryRequired ||
    result.itemCollectionOutcome !== "collected" ||
    observedEffect?.type !== "item_collected" ||
    observedEffect.entityId !== operation.entityId ||
    !before ||
    after?.dimension !== before.dimension ||
    (previous && previous.dimension !== before.dimension) ||
    (previous && recorded(previous, id))
  )
    return;
  const target = before.perception.nearbyDroppedItems?.entities.find(
    (d) => d.id === operation.entityId,
  )?.droppedItem;
  if (!target || !isIronDrop(target.name)) return;
  const b = pickupReading(before),
    a = pickupReading(after);
  if (
    !b ||
    !a ||
    a.reading.raw <= b.reading.raw ||
    (a.stock[target.name] ?? 0) <= (b.stock[target.name] ?? 0)
  )
    return;
  const start = Date.parse(result.startedAt),
    end = Date.parse(result.completedAt);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end < start ||
    (previous && end < Math.max(previous.last, previous.progress))
  )
    return;
  const e = previous ?? initial(before.dimension, start);
  record(
    e,
    id,
    address("pickup", after.self.position),
    "collect_item",
    b.reading,
    a.reading,
    true,
    start,
    end,
  );
  return e;
}

export type Reading = ReturnType<typeof observe>;
export function assess(
  before: Reading,
  after: Reading | undefined,
  op: string,
  ok: boolean,
  fresh: boolean,
) {
  if (!after && ok) return "未確認";
  if (after && after.health <= 0) return "死亡・再照合";
  if (!ok)
    return op === "collect_item"
      ? "回収失敗"
      : op === "move_to"
        ? "未到達"
        : op === "dig"
          ? "採掘失敗"
          : "未確認";
  if (!after) return "未確認";
  if (
    after.worn !== null &&
    before.worn !== null &&
    after.worn > before.worn &&
    op === "equip"
  )
    return "鉄防具を装着";
  if (
    after.armor > before.armor &&
    after.ingots < before.ingots &&
    op === "craft"
  )
    return "鉄防具を製作";
  if (after.ingots > before.ingots && op === "smelt") return "鉄を製錬";
  if (after.raw > before.raw && (op === "collect_item" || op === "dig"))
    return "鉄を取得";
  if (op === "dig" && fresh) return "新しい岩面";
  if (
    after.food > before.food ||
    after.health > before.health ||
    after.bread > before.bread ||
    after.torches > before.torches ||
    op === "sleep" ||
    op === "place"
  )
    return "生活維持";
  if (
    after.raw < before.raw ||
    after.ingots < before.ingots ||
    after.health < before.health
  )
    return "消費・再照合";
  return "目標差分なし";
}
export function deferPassage(
  e: Experience,
  passage: NonNullable<Experience["passage"]>,
  now: number,
) {
  const key = passageKey(passage);
  e.dryPassages = [
    { key, retry: now + 900000 },
    ...(e.dryPassages ?? []).filter((d) => d.key !== key && d.retry > now),
  ].slice(0, 8);
}
function creditIron(e: Experience, now: number) {
  e.progress = now;
  e.alarm = "";
  e.misses = 0;
  delete e.surfacePending;
  e.loop = [];
  e.probes = 0;
  e.until = 0;
}

// No collection command was issued. Preserve the last operation, its
// retry delay and its yield, even when a later stock increase is certain.
export function recordPassiveIron(e: Experience, pickup: PassivePickup) {
  const { item, dimension, before, after } = pickup;
  const at = Date.parse(pickup.at);
  if (
    !isIronDrop(item) ||
    e.dimension !== dimension ||
    after <= before ||
    !Number.isFinite(at) ||
    at < e.progress ||
    (e.incidental && at <= e.incidental.at)
  )
    return false;
  e.incidental = { at, item, before, after };
  creditIron(e, at);
  e.method = "製錬準備";
  return true;
}

function recorded(e: Experience, id: string) {
  return e.lastId === id || e.recentIds?.includes(id);
}
// Two complete laps identify the next unproductive waypoint. Ordinary
// two-stop shuttles may involve a failed climb or a different supply task.
// Only extend the comparison to longer routes for uninterrupted timber runs.
function repeatedTimberStop(moves: readonly string[]) {
  for (let size = 2; size * 2 <= moves.length; size++) {
    const lap = moves.slice(-size);
    if (size > 2 && lap.some((stop) => !stop.startsWith("timber/"))) break;
    if (new Set(lap).size < 2) continue;
    if (lap.every((stop, i) => stop === moves[moves.length - 2 * size + i]))
      return lap.find((stop) => stop.startsWith("timber/"));
  }
}

export function record(
  e: Experience,
  id: string,
  k: string,
  op: string,
  b: Reading,
  a: Reading | undefined,
  ok: boolean,
  start: number,
  now: number,
  settledIronMiss = false,
  witnessedOreCut = false,
) {
  if (recorded(e, id)) return;
  e.recentIds = [id, ...(e.recentIds ?? (e.lastId ? [e.lastId] : []))].slice(
    0,
    128,
  );
  e.lastId = id;
  const previous = e.sites.find((x) => x.key === k);
  const first =
    !previous || (previous.result === "未到達" && previous.dry === 0);
  // A failed route does not prove collection of the targeted entity.
  // Keep the retry delay, but account for the observed stock change.
  const balance =
    settledIronMiss &&
    !ok &&
    op === "collect_item" &&
    a !== undefined &&
    a.health > 0 &&
    a.raw > b.raw;
  const assessed = balance
    ? "鉄の在庫増加"
    : assess(
        b,
        a,
        op,
        ok,
        k.startsWith("probe/") && (!previous || previous.result === "採掘失敗"),
      );
  const result =
    assessed === "目標差分なし" &&
    op === "move_to" &&
    /^(surface|stairs|gallery)\//u.test(k)
      ? first
        ? "初回到達"
        : "再訪・目標差分なし"
      : assessed;
  // An interrupted climb can move the miner away from the timber waypoint
  // even without a final reading. Keep that leg in the alternation history,
  // without counting it as an arrival or suppressing the return itself.
  const missedClimb =
    !ok && result === "未到達" && /^(gallery|timber-relay)\//u.test(k);
  if (a && a.health > 0 && (a.logs ?? 0) > (b.logs ?? 0)) {
    // Pickup, including incidental pickup on the way, ends this search.
    delete e.supply;
  } else if (
    op === "move_to" &&
    (missedClimb ||
      (ok && a && a.health > 0 && /^(storage|timber|kiln)\//u.test(k)))
  ) {
    const state = (e.supply ??= { moves: [], last: 0, hold: "", until: 0 });
    // A failed approach blocks that move for a minute. The wait can
    // fall on either side of the timber waypoint. Keep ordinary trips short.
    const last = state.moves.at(-1) ?? "";
    const relayPair =
      (last.startsWith("timber-relay/") && k.startsWith("timber/")) ||
      (last.startsWith("timber/") && k.startsWith("timber-relay/"));
    const reset =
      start < state.last || start - state.last > (relayPair ? 90000 : 30000);
    state.last = now;
    const moves = reset
      ? [k]
      : [...(state.earlier ?? []), ...state.moves, k].slice(-timberHistory);
    const outbound = repeatedTimberStop(moves);
    if (outbound) {
      // Two interleaved shuttles must not reactivate one another.
      // Preserve the original expiry rather than extending every hold.
      if (state.hold && state.hold !== outbound && state.until > now) {
        state.previous = [
          { key: state.hold, until: state.until },
          ...(state.previous ?? []).filter(
            (h) => h.until > now && h.key !== outbound && h.key !== state.hold,
          ),
        ].slice(0, 8);
      }
      state.hold = outbound;
      state.until = now + 120000;
      state.moves = [];
      delete state.earlier;
    } else {
      state.moves = moves.slice(-supplyWindow);
      if (moves.length > supplyWindow)
        state.earlier = moves.slice(0, -supplyWindow);
      else delete state.earlier;
    }
  } else if (e.supply) {
    e.supply.moves = [];
    delete e.supply.earlier;
  }
  const productive = result.startsWith("鉄");
  const moved = op === "move_to";
  if (
    witnessedOreCut &&
    op === "dig" &&
    ok &&
    a &&
    a.health > 0 &&
    now >= start &&
    now >= (e.oreCutAt ?? 0)
  ) {
    e.oreCutAt = now;
    e.emptyTrips = 0;
  }
  if (productive) {
    creditIron(e, now);
    e.method =
      result === "鉄を取得" || balance
        ? "製錬準備"
        : result === "鉄を製錬"
          ? "装備の製作"
          : result === "鉄防具を製作"
            ? "着用確認"
            : "残りの装備を再確認";
  } else if (result === "新しい岩面") e.probes++;
  const arrived = moved && ok && !!a && a.health > 0;
  const changed =
    arrived &&
    k.startsWith("surface/") &&
    !e.depart &&
    e.surfacePending &&
    start < e.until;
  if (changed) {
    e.method = "地表の調査を開始";
    delete e.surfacePending;
  } else if (arrived && e.surfacePending && start >= e.until) {
    delete e.surfacePending;
    e.method = "探索先を再評価";
  }
  if (arrived && /^(surface|gallery)\//u.test(k)) {
    e.loop = [...e.loop, k].slice(-6);
    if (k.startsWith("surface/") || !first) e.misses++;
  }
  if (arrived && /^(surface|stairs|gallery)\//u.test(k) && !e.depart) {
    e.depart = start;
    e.checked = e.probes;
  }
  if (arrived && /^(stairs|gallery)\//u.test(k)) e.descended = true;
  if (k === "home/return" && arrived && e.depart) {
    if ((e.oreCutAt ?? 0) < e.depart) {
      if (e.progress < e.depart) e.misses++;
      // New rock is exploration evidence, not iron. Count completed
      // underground trips only, even if a surface visit intervened.
      if (e.descended) {
        e.emptyTrips = (e.emptyTrips ?? 0) + 1;
        const dug = e.probes > (e.checked ?? e.probes);
        if (dug) e.method = "試掘したが鉄鉱石の掘削未確認";
        // Re-entering an old corridor may yield no new cuts. A relay
        // detour can also set a return anchor, but does not confirm a
        // prospecting walk. Keep the anchor for safe retracing either way.
        if (
          e.passage &&
          (dug || e.passage.walked) &&
          e.passage.at >= e.depart &&
          e.passage.at <= now
        ) {
          if (!dug) e.method = "既設坑道を再訪したが鉄鉱石の掘削未確認";
          deferPassage(e, e.passage, now);
        }
        if (e.alarm && e.emptyTrips >= 2) {
          e.emptyTrips = 0;
          e.until = now + 180000;
          e.surfacePending = true;
          e.method = "別の地表を調査";
        }
      }
    }
    delete e.descended;
    delete e.depart;
    delete e.checked;
  }
  e.result = result;
  if (!k) return;
  const missed =
    balance ||
    ["未到達", "回収失敗", "採掘失敗", "未確認", "死亡・再照合"].includes(
      result,
    );
  const dry =
    productive || result === "新しい岩面"
      ? 0
      : (previous?.dry ?? 0) + (missed ? 0 : 1);
  const sites = [
    {
      key: k,
      at: now,
      result,
      visits: (previous?.visits ?? 0) + 1,
      dry,
      cost: (previous?.cost ?? 0) + Math.max(0, now - start),
      food: (previous?.food ?? 0) + Math.max(0, b.food - (a?.food ?? b.food)),
      wear:
        (previous?.wear ?? 0) +
        (a?.tool != null && b.tool !== null && op === "dig"
          ? Math.max(0, b.tool - a.tool)
          : 0),
      gained:
        (previous?.gained ?? 0) +
        ((result === "鉄を取得" || balance) && a ? a.raw - b.raw : 0),
      retry: now + (missed ? 60000 : dry >= 3 ? siteReviewMs : 0),
    },
    ...e.sites.filter((x) => x.key !== k),
  ];
  // A single gallery can generate more cuts than the entire site log.
  // Preserve recent stair comparisons and pending retries within the
  // oldest quarter only. The newest observations keep their ordering.
  if (sites.length > siteLimit) {
    const oldestRecent = siteLimit - siteLimit / 4;
    const victim = sites.findLastIndex(
      (s, i) =>
        i >= oldestRecent &&
        s.retry <= now &&
        !(
          s.key.startsWith("stairs/") &&
          s.at <= now &&
          now - s.at < siteReviewMs
        ),
    );
    if (victim === -1) sites.pop();
    else sites.splice(victim, 1);
  }
  e.sites = sites;
  if (changed) return "地下から地表へ" as const;
}
export function detect(
  e: Experience,
  now: number,
  wait: string,
  guard: string,
  needsIron: boolean,
) {
  const gap = now - e.last > 60000 || now < e.last;
  e.last = now;
  if (guard || gap || !needsIron) {
    e.idle = 0;
    e.repeats = 0;
    e.reason = "";
    if (!needsIron) {
      e.alarm = "";
      e.progress = now;
      e.loop = [];
      e.misses = 0;
      e.until = 0;
      delete e.depart;
      delete e.checked;
      delete e.descended;
      delete e.emptyTrips;
      // Even a temporary surplus can end the current order. Keep the
      // bounded, expiring observations for later orders.
      delete e.oreCutAt;
      delete e.surfacePending;
      delete e.side;
    }
    return guard || (gap ? "観測間隔超過" : "");
  }
  if (wait) {
    if (wait !== e.reason || !e.idle) {
      e.idle = now;
      e.repeats = 0;
    }
    e.repeats++;
  } else {
    e.idle = 0;
    e.repeats = 0;
  }
  e.reason = wait;
  const repeated =
    e.loop.length >= 4 &&
    e.loop.slice(-2).every((k, i) => e.loop.at(i - 4) === k);
  const reason = repeated
    ? "同区間の反復"
    : e.misses >= 3
      ? "無収穫の調査が継続"
      : e.repeats >= 10
        ? "同じ見送りが反復"
        : e.idle && now - e.idle >= 60000
          ? "日中の待機超過"
          : now - e.progress >= 900000
            ? "鉄の工程が15分停滞"
            : "";
  if (reason && !e.alarm) {
    e.alarm = reason;
    e.switched = now;
    e.method = "照明路から水平掘進";
  }
  return e.alarm;
}

// A failed crossing is a temporary route cost, not evidence about a tree.
// Only discourage the outward fan behind the water, keeping nearby trees
// and other banks available. Drop it as soon as a dry crossing is observed.
export function rememberBank(e: Experience, p: Point, now: number) {
  const others = (e.banks ?? []).filter(
    (b) => b.until > now && Math.hypot(p.x - b.x, p.z - b.z) > 5,
  );
  e.banks = [
    ...others.slice(-5),
    { x: p.x, y: p.y, z: p.z, until: now + 300000 },
  ];
}
export function beyondBank(
  e: Experience,
  home: Point,
  target: Point,
  now: number,
  block: (p: Point) => string | null | undefined,
) {
  return (
    e.banks?.some((b) => {
      if (b.until <= now) return false;
      const dx = b.x - home.x,
        dz = b.z - home.z,
        len = Math.hypot(dx, dz);
      if (len < 3) return false;
      const x = target.x - b.x,
        z = target.z - b.z;
      if ((x * dx + z * dz) / len < -1 || Math.abs(x * dz - z * dx) / len > 18)
        return false;
      const name = block(b);
      return name == null || name === "water" || name === "bubble_column";
    }) ?? false
  );
}
