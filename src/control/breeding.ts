import { setTimeout as delay } from "node:timers/promises";
import type { PlayerBodyObservation } from "../minecraft/player-body.js";
import { key, type Point, isAir } from "../minecraft/survey.js";
import type { RoomState, Stock } from "./model.js";
import type { Execute } from "./room.js";
import { type World, type Context, type Step, offLimits } from "./planning.js";
import { cell } from "./gallery.js";
import { distance, offset } from "./homestead.js";
import type { Stores } from "./storage.js";
import { food } from "./provision-needs.js";

type Herd = ReturnType<NonNullable<World["herd"]>>;
type Animal = Herd["animals"][number];
type Attempt = NonNullable<RoomState["breeding"]>;
export interface Pair {
  parents: [string, string];
  kind: string;
  site: Point;
  item: string;
  keep: number;
}
const feeds: Record<string, string[]> = {
  cow: ["wheat"],
  sheep: ["wheat"],
  pig: ["carrot", "potato", "beetroot"],
  chicken: ["wheat_seeds", "beetroot_seeds", "pumpkin_seeds", "melon_seeds"],
};
const reserve = (item: string) =>
  item.endsWith("_seeds") ? 8 : item === "wheat" ? 6 : 3;
function nourished(c: Context, stock: Stock, item: string) {
  return (
    c.health >= 16 &&
    c.food >= 16 &&
    food.some((k) => k !== item && (stock[k] ?? 0) >= 3)
  );
}
function available(s: RoomState, c: Context) {
  return (
    s.mode === "auto" &&
    !s.replant &&
    c.health >= 16 &&
    c.food >= 16 &&
    !s.locks.includes("use") &&
    !s.locks.includes("equip")
  );
}

// Count connected grazing space, not the outside of a small pen.
function roomForCalf(
  s: RoomState,
  w: World,
  c: Context,
  herd: Herd,
  first: Animal,
  second: Animal,
) {
  const origin = cell(first.position);
  const zones = s.zones.filter((z) => z.dimension === c.dimension);
  const seen = new Set<string>();
  const queue = [origin];
  const space = new Set<string>();
  for (const p of queue) {
    if (seen.has(key(p)) || distance(p, origin) > 4) continue;
    seen.add(key(p));
    if (
      offLimits(p, zones) ||
      offLimits(offset(p, 0, -1, 0), zones) ||
      !isAir(w.block(p) ?? "") ||
      !isAir(w.block(offset(p)) ?? "") ||
      !/^(grass_block|dirt|stone|coarse_dirt|podzol|moss_block|[a-z_]+_planks)$/u.test(
        w.block(offset(p, 0, -1, 0)) ?? "",
      )
    )
      continue;
    space.add(key(p));
    for (const sign of [-1, 1])
      queue.push(offset(p, sign, 0, 0), offset(p, 0, 0, sign));
  }
  const local = herd.animals.filter(
    (e) => distance(e.position, first.position) <= 5,
  );
  return (
    space.has(key(origin)) &&
    space.has(key(cell(second.position))) &&
    local.length < 6 &&
    space.size >= (local.length + 1) * 3
  );
}

function pairAllowed(
  s: RoomState,
  w: World,
  c: Context,
  herd: Herd,
  a: Animal,
  b: Animal,
) {
  return (
    !herd.danger &&
    a.name === b.name &&
    a.uuid !== b.uuid &&
    [a, b].every((e) => e.close && !e.kept && e.age === "adult") &&
    distance(a.position, b.position) <= 3 &&
    roomForCalf(s, w, c, herd, a, b)
  );
}
export function selectPair(
  s: RoomState,
  w: World,
  c: Context,
  v: PlayerBodyObservation,
  stock: Stock,
  stores: Stores,
  now: number,
): (Step & { pair: Pair }) | undefined {
  if (
    !w.herd ||
    !available(s, c) ||
    v.self.inWater ||
    v.self.inLava ||
    v.self.onFire
  )
    return;
  const prev = s.breeding;
  const resume =
    prev?.dimension === c.dimension &&
    prev.fed === 1 &&
    prev.result === "attempt" &&
    now - prev.at < 20000;
  if (prev && !resume && now - prev.at < 300000) return;
  if (
    !resume &&
    !v.perception.entities.some(
      (e) => e.animal?.age === "adult" && feeds[e.name] && e.distance <= 3.1,
    )
  )
    return;
  const herd = w.herd();
  if (herd.danger) return;
  const around = herd.animals.filter(
    (e) => e.close && e.age === "adult" && !e.kept,
  );
  if (around.length >= 6) return;
  for (const a of around)
    for (const b of around) {
      if (resume && (a.uuid !== prev.parents[0] || b.uuid !== prev.parents[1]))
        continue;
      if (!pairAllowed(s, w, c, herd, a, b)) continue;
      for (const item of feeds[a.name] ?? []) {
        if ((resume && prev.item !== item) || !nourished(c, stock, item))
          continue;
        const keep = resume
          ? prev.keep
          : Math.min(reserve(item), stock[item] ?? 0);
        const needed = keep + (resume ? 1 : 2) - (stock[item] ?? 0);
        if (needed > 0) {
          if (s.locks.includes("open_window")) continue;
          stores.refresh(s, w, c);
          const trip = stores.fetch(c, [item], needed);
          if (
            trip?.op?.kind !== "open_window" ||
            (stores.cacheAt(trip.storage.position, c.dimension)?.[item] ?? 0) <
              needed + reserve(item) - keep
          )
            continue;
        }
        return {
          phase: resume
            ? "親を再確認して残る一頭に給餌"
            : "群れの維持・餌と親を確認",
          op: { kind: "equip", item, destination: "hand" },
          pair: {
            parents: [a.uuid, b.uuid],
            site: cell(a.position),
            kind: a.name,
            item,
            keep,
          },
        };
      }
    }
}

export function newborn(herd: Herd, pair: Pair, existing: Set<string>) {
  const parents = pair.parents.map((id) =>
    herd.animals.find((e) => e.uuid === id),
  );
  const young = herd.animals.filter(
    (e) =>
      e.name === pair.kind &&
      e.age === "young" &&
      !existing.has(e.uuid) &&
      parents.every(
        (a) => a?.age === "adult" && distance(e.position, a.position) <= 2.5,
      ),
  );
  return young.length === 1;
}
export async function breed(
  s: RoomState,
  w: World,
  stores: Stores,
  pair: Pair,
  run: Execute,
  current: () => boolean,
  free: () => Stock,
) {
  if (!w.herd) return false;
  const herd = w.herd.bind(w);
  const { kind, item, parents, site, keep } = pair;
  const { dimension } = w.context();
  const prior = s.breeding;
  const resume =
    prior?.dimension === dimension &&
    prior.result === "attempt" &&
    prior.fed === 1 &&
    prior.parents.every((id, i) => id === parents[i]) &&
    prior.item === item &&
    Date.now() - prior.at < 20000;
  if (prior && !resume && Date.now() - prior.at < 300000) return false;
  const live = () =>
    current() &&
    w.context().dimension === dimension &&
    available(s, w.context());
  const inspect = () => {
    if (!live()) return;
    const group = herd(),
      a = group.animals.find((e) => e.uuid === parents[0]),
      b = group.animals.find((e) => e.uuid === parents[1]);
    if (
      a &&
      b &&
      a.name === kind &&
      pairAllowed(s, w, w.context(), group, a, b)
    )
      return [a, b];
  };
  if (!inspect() || !nourished(w.context(), free(), item)) return false;
  const attempt: Attempt = resume
    ? prior
    : {
        dimension,
        kind,
        item,
        parents,
        site,
        keep,
        at: Date.now(),
        fed: 0,
        result: "attempt",
      };
  const enough = () =>
    nourished(w.context(), free(), item) &&
    (free()[item] ?? 0) >= keep + 2 - attempt.fed;
  if (!enough()) {
    const trip = stores.fetch(
      w.context(),
      [item],
      keep + 2 - attempt.fed - (free()[item] ?? 0),
    );
    if (
      s.locks.includes("open_window") ||
      trip?.op?.kind !== "open_window" ||
      !trip.take
    )
      return false;
    trip.take.leave = reserve(item) - keep;
    if (!(await stores.run(s, w, trip, run, live)) || !live() || !enough())
      return false;
  }
  if (
    !inspect() ||
    !(await run(
      { kind: "equip", item, destination: "hand" },
      "群れに与える餌を持つ",
    ))
  )
    return false;
  if (!live()) return false;
  s.breeding = attempt;
  const known = new Set(herd().animals.map((e) => e.uuid));
  const note = (text: string) => {
    s.events.unshift({ at: Date.now(), text });
    s.events.length = Math.min(s.events.length, 400);
  };
  while (attempt.fed < 2) {
    const target = inspect()?.[attempt.fed];
    if (!target || !enough()) return false;
    const look = await run(
      {
        kind: "look",
        target: offset(target.position, 0, target.height * 0.55, 0),
      },
      "給餌する成体を確認",
    );
    const guard = () =>
      live() && inspect()?.[attempt.fed]?.id === target.id && enough();
    if (!look || look.self.equipment.hand?.name !== item || !guard())
      return false;
    if (attempt.fed === 1) for (const e of herd().animals) known.add(e.uuid);
    const before = w.context().stock[item] ?? 0;
    const after = await run(
      { kind: "use", target: { kind: "entity", entityId: target.id } },
      "選んだ親に餌を一つ与える",
      item,
      guard,
    );
    if (
      after?.dimension !== dimension ||
      after.self.inventory
        .filter((i) => i.name === item && i.slot >= 9 && i.slot < 45)
        .reduce((n, i) => n + i.count, 0) !==
        before - 1
    ) {
      attempt.result = "unknown";
      note("繁殖・給餌の成立を確認できず再試行を保留");
      return false;
    }
    attempt.fed++;
    note("繁殖・給餌 " + String(attempt.fed) + "/2");
    if (!current()) {
      if (attempt.fed === 2) attempt.result = "unknown";
      return false;
    }
  }
  attempt.at = Date.now();
  for (let i = 0; i < 24 && live(); i++) {
    await delay(250);
    if (!live()) break;
    const group = herd();
    if (group.danger) break;
    if (newborn(group, pair, known)) {
      attempt.at = Date.now();
      attempt.result = "born";
      note("繁殖・両親の近くで新しい幼体を確認");
      return true;
    }
    // A calf first seen elsewhere cannot become a birth by walking closer.
    for (const e of group.animals) if (e.age === "young") known.add(e.uuid);
  }
  attempt.result = "unknown";
  note("繁殖・給餌後の出生は不明");
  return false;
}
