import { galleryFloor, standingCell } from "./gallery.js";
import { closerLeg } from "./prospect.js";
import { recoveryHealth } from "../minecraft/food.js";
import { key, type Point } from "../minecraft/survey.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import type { RoomState, Stock } from "./model.js";
import { distance, offset, reservedSite } from "./homestead.js";
import {
  approach,
  move,
  type Context,
  type World,
  type Step,
} from "./planning.js";

type Bed = NonNullable<RoomState["garden"]>;
export function plotsWashedOut(w: World, plan: Bed) {
  return (
    plan.plots.length > 0 &&
    plan.plots.every((p) => {
      const block = w.block(p);
      return block === "water" || block === "air";
    })
  );
}

// The marker can be replaced by a building, not just washed away.
// Keep existing soil and any surviving row. An unloaded plot or an
// unseen plant is not evidence of loss. Do not clear or dig the old site.
export function gardenLost(w: World, plan: Bed) {
  if (!plan.plots.length) return false;
  const anchor = w.block(plan.anchor);
  if (!anchor || isSoil(anchor)) return false;
  return [plan.anchor, ...plan.plots].every((p) => {
    const soil = w.block(p);
    if (!soil || soil === "farmland") return false;
    const crop = w.block(offset(p));
    return !!crop && crop !== "wheat";
  });
}

export interface GardenWork extends Step {
  garden: Point;
  firstField?: Bed;
}
export const hoes = [
  "netherite_hoe",
  "diamond_hoe",
  "iron_hoe",
  "stone_hoe",
  "wooden_hoe",
];

// A nearby plot may still be screened by a bank or a placed block.
// Use the same approach for a new row and for sowing after a harvest.
export function sowFromBank(
  w: World,
  c: Context,
  p: Point,
  plant: Step,
  restricted: (p: Point) => boolean,
  eligible: (a: Step) => boolean,
): Step | undefined {
  const here = standingCell(w, c.position);
  if (
    distance(c.position, offset(p, 0.5, 0, 0.5)) <= 3.2 &&
    here.y >= p.y - 1 &&
    w.visibleFloor?.(p) !== false
  )
    return plant;
  // A broad radius can end two blocks below the tilled surface.
  // Prefer walking onto the bank, not jumping onto the crop.
  const bank = [
    offset(p, 1, 0),
    offset(p, -1, 0),
    offset(p, 0, 0, 1),
    offset(p, 0, 0, -1),
  ]
    .filter((q) => {
      const floor = w.block(offset(q, 0, -1));
      return (
        (floor === "grass_block" ||
          floor === "dirt_path" ||
          galleryFloor(floor ?? "")) &&
        w.block(q) === "air" &&
        w.block(offset(q)) === "air" &&
        !restricted(q)
      );
    })
    .sort((a, b) => distance(c.position, a) - distance(c.position, b));
  // If the bank still has no sight line, finish on the plot.
  // Never alternate between banks that hide the same soil.
  if (key(here) === key(p)) return;
  const onBank = bank.some((q) => key(here) === key(q));
  for (const q of onBank ? [p] : [...bank, p]) {
    const leg = move(q, "移動・" + plant.phase, 0.65);
    if (eligible(leg)) return leg;
  }
}

const isSoil = (n: string | null) =>
  n === "farmland" || n === "grass_block" || n === "dirt";

// Farmland is hydrated in a square, including diagonal water one level up.
function wet(p: Point, read: World["block"]) {
  for (let x = -4; x <= 4; x++)
    for (let z = -4; z <= 4; z++)
      if (
        read(offset(p, x, 0, z)) === "water" ||
        read(offset(p, x, 1, z)) === "water"
      )
        return true;
  return false;
}
function usable(s: RoomState, d: string, p: Point, read: World["block"]) {
  const soil = read(p),
    plant = read(offset(p));
  return (
    isSoil(soil) &&
    (plant === "air" || (plant === "wheat" && soil === "farmland")) &&
    read(offset(p, 0, 2)) === "air" &&
    !reservedSite(s, d, p) &&
    !reservedSite(s, d, offset(p)) &&
    wet(p, read)
  );
}

// Keep the original patch as the anchor. Never shift that anchor to the
// newest plant, otherwise each pass could extend a field indefinitely.
export function designGarden(
  s: RoomState,
  w: World,
  d: string,
  anchor: Point,
): Bed | undefined {
  const limit = s.expedition?.frequent ? 40 : 24;
  const cache = new Map<string, string | null>();
  const read = (p: Point) => {
    const id = key(p);
    const found = cache.get(id);
    if (found !== undefined) return found;
    const b = w.block(p);
    cache.set(id, b);
    return b;
  };
  if (read(anchor) !== "farmland") return;
  const ground = new Map<number, Point>();
  const id = (x: number, z: number) => x * 32 + z;
  let existing = 0;
  for (let x = -7; x <= 7; x++)
    for (let z = -7; z <= 7; z++) {
      const p = offset(anchor, x, 0, z);
      if (read(offset(p)) === "wheat") existing++;
      if (usable(s, d, p, read)) ground.set(id(x, z), p);
    }
  if (existing >= limit) return;
  let best: Bed | undefined;
  let score = 0;
  // Anchor on an existing plot or along its edge if it is dry. A narrow
  // side of at most four keeps the middle accessible from the perimeter.
  for (let width = 2; width <= 8; width++)
    for (let depth = 2; depth <= 8; depth++) {
      if (width * depth > 24 || Math.min(width, depth) > 4) continue;
      for (let x = -width; x <= 1; x++)
        for (let z = -depth; z <= 1; z++) {
          if (Math.max(x, 1 - x - width, 0) + Math.max(z, 1 - z - depth, 0) > 1)
            continue;
          const plots: Point[] = [];
          let reuse = 0,
            planted = 0;
          for (let i = 0; i < width * depth; i++) {
            const row = Math.floor(i / width),
              col = i % width;
            const p = ground.get(
              id(x + (row % 2 ? width - 1 - col : col), z + row),
            );
            if (!p) break;
            plots.push(p);
            if (read(p) === "farmland") reuse++;
            if (read(offset(p)) === "wheat") planted++;
          }
          if (
            plots.length !== width * depth ||
            plots.length === planted ||
            plots.length - planted + existing > limit
          )
            continue;
          const value =
            plots.length * 10 +
            planted * 8 +
            reuse * 3 -
            Math.abs(width - depth);
          if (value > score) {
            best = { dimension: d, anchor, plots };
            score = value;
          }
        }
    }
  return best;
}

export function canCultivate(
  s: RoomState,
  w: World,
  c: Context,
  p: Point,
  plan = s.garden,
) {
  return (
    plan?.dimension === c.dimension &&
    w.block(offset(p)) === "air" &&
    usable(s, c.dimension, p, (q) => w.block(q))
  );
}

// Limit the first pass to four adjacent natural blocks next to surface
// water. Avoid foundations and paths, even if a hoe could be used there.
function firstField(
  w: World,
  c: Context,
  home: Point,
  suitable: (p: Point) => boolean,
  rebuild: boolean,
): Bed | undefined {
  const water = (w.fieldWater?.() ?? []).filter(
    (p) => w.block(p) === "water" && distance(p, home) <= (rebuild ? 56 : 44),
  );
  // Prefer the original compact patch. A narrow riverbank can also
  // support a full starting row when the old field has washed away.
  const shapes = rebuild
    ? ([
        [2, 2],
        [4, 1],
        [1, 4],
      ] as const)
    : ([[2, 2]] as const);
  const ground = new Map<string, boolean>();
  const usableSoil = (p: Point) => {
    const id = key(p);
    if (!ground.has(id))
      ground.set(
        id,
        distance(home, p) > 4 &&
          (!rebuild || distance(home, p) <= 56) &&
          ["grass_block", "dirt"].includes(w.block(p) ?? "") &&
          suitable(p),
      );
    return ground.get(id);
  };
  for (const [width, depth] of shapes) {
    const checked = new Set<string>();
    for (const source of water)
      for (let x = -4; x <= 5 - width; x++)
        for (let z = -4; z <= 5 - depth; z++) {
          const p = offset(source, x, 0, z);
          if (checked.has(key(p))) continue;
          checked.add(key(p));
          if (!usableSoil(p)) continue;
          const plots = Array.from({ length: 4 }, (_, i) =>
            offset(p, i % width, 0, Math.floor(i / width)),
          );
          if (!plots.every(usableSoil)) continue;
          plots.sort(
            (a, b) => distance(a, c.position) - distance(b, c.position),
          );
          return {
            dimension: c.dimension,
            anchor: plots[0] ?? p,
            plots,
            starting: true,
          };
        }
  }
}

export class Garden {
  private initial: Bed | undefined;
  private retry?: { until: number; dimension: string; origin: Point };

  // The previous garden remains authoritative until the first till
  // succeeds. The new bank may be outside the old marker's search area.
  atCandidate(c: Context) {
    return (
      this.initial?.dimension === c.dimension &&
      this.initial.plots.some((p) => distance(c.position, offset(p)) <= 3)
    );
  }

  private defer(c: Context, ms: number) {
    this.retry = {
      until: Date.now() + ms,
      dimension: c.dimension,
      origin: { ...c.position },
    };
  }

  // The first field only needs enough plants for one loaf. Discover the
  // plot before cutting grass, and never wait for the crop to mature.
  start(
    s: RoomState,
    w: World,
    c: Context,
    v: View,
    free: Stock,
    home: Point,
    unsafe: (p: Point) => boolean,
    eligible: (a: Step) => boolean,
    fallen: Step | undefined,
    rebuild?: {
      prepareHoe: () => Step | undefined;
      reject: (reason: string) => void;
    },
  ): Step | GardenWork | undefined {
    const existing =
      rebuild && s.garden && gardenLost(w, s.garden) ? undefined : s.garden;
    if (
      // A failed survey covers the current neighbourhood. A preview
      // on the approach must not suppress the first survey at the field.
      (this.retry?.dimension === c.dimension &&
        Date.now() < this.retry.until &&
        distance(this.retry.origin, c.position) < 8) ||
      (existing && !existing.starting) ||
      s.locks.includes("place") ||
      s.locks.includes("use") ||
      (!rebuild && !hoes.some((h) => free[h])) ||
      distance(home, c.position) > 56
    )
      return;
    const avoid = (p: Point) =>
      unsafe(p) ||
      s.repairs.some(
        (r) => r.dimension === c.dimension && distance(p, r.position) < 2,
      );
    const suitable = (p: Point) =>
      !avoid(p) &&
      !avoid(offset(p)) &&
      usable(s, c.dimension, p, (q) => w.block(q));
    if (!existing) {
      if (
        s.jobs.some(
          (j) =>
            j.dimension === c.dimension &&
            j.intent.kind === "farm" &&
            j.intent.crop === "wheat" &&
            j.field?.plots.length &&
            j.status === "done",
        ) ||
        w.foodCrops?.().some((p) => distance(p, home) <= 56)
      )
        return;
      if (
        this.initial?.dimension !== c.dimension ||
        !this.initial.plots.every(
          (p) => distance(home, p) <= (rebuild ? 56 : 48) && suitable(p),
        )
      ) {
        this.initial = firstField(w, c, home, suitable, !!rebuild);
      }
      if (!this.initial) {
        rebuild?.reject("再建できる水辺の四区画なし");
        this.defer(c, 30000);
        return;
      }
    }
    const plan = existing ?? this.initial;
    if (
      plan?.dimension !== c.dimension ||
      distance(plan.anchor, c.position) > 48
    )
      return;
    const plants = plan.plots.filter(
      (p) => w.block(offset(p)) === "wheat",
    ).length;
    if (plants >= 3) return;
    if (!plan.plots.some(suitable)) return;
    if (rebuild && !hoes.some((h) => free[h])) {
      const task = rebuild.prepareHoe();
      if (!task) rebuild.reject("作付け候補あり・クワの調達先なし");
      return task;
    }
    if (!free.wheat_seeds) {
      if (fallen && eligible(fallen)) return fallen;
      if (s.locks.includes("dig") || s.locks.includes("move_to")) return;
      for (const p of w.seedGrass?.() ?? []) {
        const name = w.block(p);
        const floor = offset(p, 0, -1);
        if (
          !name ||
          !["short_grass", "fern"].includes(name) ||
          w.block(floor) !== "grass_block" ||
          distance(p, plan.anchor) > 32 ||
          unsafe(p) ||
          unsafe(floor) ||
          reservedSite(s, c.dimension, p) ||
          reservedSite(s, c.dimension, floor)
        )
          continue;
        const op = { kind: "dig", position: p } as const;
        const phase = "草から小麦の種を集める";
        const step = { ...approach(c, p, op, phase), expectedBlock: name };
        if (eligible({ op, phase }) && eligible(step)) return step;
      }
      rebuild?.reject("作付け候補あり・種の調達先なし");
      this.defer(c, 30000);
      return;
    }
    const step = this.next(s, w, c, v, free, avoid, eligible, false, plan);
    if (step) return { ...step, firstField: plan };
    this.defer(c, 10000);
  }

  // A planned extension may have been washed away while the original
  // row survived. Use a local view without discarding unobserved plots
  // or moving the anchor each time a seed is planted.
  recover(
    s: RoomState,
    w: World,
    c: Context,
    v: View,
    free: Stock,
    unsafe: (p: Point) => boolean,
    eligible: (a: Step) => boolean,
  ) {
    const plan = s.garden;
    if (
      plan?.dimension !== c.dimension ||
      (free.wheat_seeds ?? 0) < 2 ||
      distance(plan.anchor, c.position) > 6
    )
      return;
    const anchor = w.block(plan.anchor);
    // A washout can take the marker as well as the planned row. In
    // that case look for surviving farmland in the original patch.
    // A marker alone is insufficient. Confirm the entire planned row
    // has disappeared before considering a fresh bank.
    const washedOut = anchor === "water" || anchor === "air";
    if (!washedOut && !isSoil(anchor)) return;
    const erased = plotsWashedOut(w, plan);
    const radius = washedOut && erased ? 4 : 2;
    const plots: Point[] = washedOut ? [] : [...plan.plots];
    const bank: Point[] = [];
    for (let x = -radius; x <= radius; x++)
      for (let z = -radius; z <= radius; z++) {
        const p = offset(plan.anchor, x, 0, z);
        if (plots.some((q) => key(q) === key(p))) continue;
        const soil = w.block(p);
        if (soil === "farmland") plots.push(p);
        else if (
          (soil === "grass_block" || soil === "dirt") &&
          !s.repairs.some(
            (r) => r.dimension === c.dimension && distance(r.position, p) < 4,
          )
        )
          bank.push(p);
      }
    // Count the surviving row again after each seed, including after
    // a reload. Never shift the anchor to the newest plant.
    const growing = plots.filter(
      (p) =>
        w.block(offset(p)) === "wheat" &&
        !unsafe(p) &&
        !unsafe(offset(p)) &&
        !reservedSite(s, c.dimension, p) &&
        !reservedSite(s, c.dimension, offset(p)),
    );
    const supply = growing.length + (free.wheat ?? 0);
    // While injured, restore only the first meal, never expedition reserves.
    if (c.health < recoveryHealth && supply >= 3) return;
    // A first loaf can justify working a new bank at a known soil
    // marker. For frequent trips, replace lost capacity only beside
    // an observed row. Unknown blocks do not establish a washout.
    const replace =
      s.expedition?.frequent &&
      growing.length >= 3 &&
      supply < plan.plots.length &&
      erased;
    // Restart only a viable row for the first loaf. A three-cell row
    // has a centre with two neighbours; do not till scattered dirt.
    // Recompute after each action, keeping the original anchor fixed.
    const rebuild = washedOut && erased && supply < 3;
    if (rebuild) {
      const soil = bank.filter(
        (p) =>
          !unsafe(p) &&
          !unsafe(offset(p)) &&
          canCultivate(s, w, c, p) &&
          w.safeApproach?.(offset(p), "supply") !== false,
      );
      const row = [
        ...soil,
        ...growing,
        ...plots.filter(
          (p) => !unsafe(p) && !unsafe(offset(p)) && canCultivate(s, w, c, p),
        ),
      ];
      const viable = new Set<string>();
      for (const centre of row) {
        const adjacent = row.filter((p) => distance(centre, p) === 1);
        if (adjacent.length < 2) continue;
        viable.add(key(centre));
        for (const p of adjacent) viable.add(key(p));
      }
      plots.push(
        ...soil
          .filter((p) => viable.has(key(p)))
          .sort((a, b) => distance(c.position, a) - distance(c.position, b)),
      );
    }
    if (replace || (!washedOut && supply < 3))
      plots.push(
        ...bank
          .filter((p) => !replace || growing.some((q) => distance(p, q) === 1))
          .sort((a, b) => distance(a, c.position) - distance(b, c.position)),
      );
    return this.next(s, w, c, v, free, unsafe, eligible, !rebuild, {
      ...plan,
      plots,
    });
  }

  private check = 0;
  next(
    s: RoomState,
    w: World,
    c: Context,
    v: View,
    free: Stock,
    unsafe: (p: Point) => boolean,
    eligible: (a: Step) => boolean,
    local: boolean,
    starter?: Bed,
    deferTravel?: (p: Point) => boolean,
  ): GardenWork | undefined {
    if (
      (!starter && this.check > Date.now()) ||
      s.locks.includes("place") ||
      s.replant
    )
      return;
    if (
      !starter &&
      s.expedition?.frequent &&
      s.garden?.dimension === c.dimension &&
      !local &&
      (free.bread ?? 0) < 12 &&
      (free.wheat_seeds ?? 0) > 1 &&
      s.garden.plots.every((p) => w.block(offset(p)) === "wheat")
    ) {
      const extension = designGarden(s, w, c.dimension, s.garden.anchor);
      if (extension) s.garden = extension;
    }
    if (!starter && !s.garden) {
      const remembered = s.jobs.flatMap((j) =>
        j.dimension === c.dimension &&
        j.status === "done" &&
        j.intent.kind === "farm" &&
        j.intent.crop === "wheat"
          ? (j.field?.plots ?? [])
          : [],
      );
      const home = s.landmarks?.home ?? s.landmarks?.bed;
      if (!remembered.length && home)
        for (const crop of w.foodCrops?.() ?? [])
          if (distance(crop, home) <= 56) remembered.push(offset(crop, 0, -1));
      for (const p of remembered
        .sort((a, b) => distance(a, c.position) - distance(b, c.position))
        .slice(0, 4)) {
        if (
          distance(p, c.position) > 56 ||
          (home && distance(home, p) > 64) ||
          unsafe(p) ||
          reservedSite(s, c.dimension, p)
        )
          continue;
        const plan = designGarden(s, w, c.dimension, p);
        if (plan) {
          s.garden = plan;
          break;
        }
      }
      if (!s.garden) {
        this.check = Date.now() + 60000;
        return;
      }
    }
    if ((free.wheat_seeds ?? 0) < (starter ? 1 : 2)) return;
    const plan = starter ?? s.garden;
    if (
      plan?.dimension !== c.dimension ||
      (!starter && w.block(plan.anchor) !== "farmland") ||
      distance(c.position, plan.anchor) > 56
    )
      return;
    const planted = plan.plots.filter((p) => w.block(offset(p)) === "wheat");
    const label =
      " ・ 小麦 " +
      String(planted.length) +
      " / " +
      String(plan.plots.length) +
      " 株";
    const hoe = hoes.find((h) => free[h]);
    const hand = v.self.equipment.hand?.name;
    const order = plan.plots
      .map((p) => ({
        p,
        links: planted.filter((q) => distance(q, p) === 1).length,
        tilled: w.block(p) === "farmland",
      }))
      .sort((a, b) => Number(b.tilled) - Number(a.tilled) || b.links - a.links);
    let deferred = false;
    for (const { p, tilled } of order) {
      const up = offset(p),
        d = distance(c.position, offset(p, 0.5, 1, 0.5));
      if (
        (local && d > 3.2) ||
        unsafe(p) ||
        unsafe(up) ||
        !canCultivate(s, w, c, p, plan)
      )
        continue;
      if (!tilled && (!hoe || s.locks.includes("use"))) continue;
      const soil = w.block(p);
      if (soil === null) continue;
      const action: Step = tilled
        ? {
            op: {
              kind: "place",
              item: "wheat_seeds",
              position: up,
              face: "up",
            },
            expectedBlock: "air",
            phase: "空いた列に小麦をまく" + label,
          }
        : {
            op: { kind: "use", target: { kind: "block", position: p } },
            expectedBlock: soil,
            phase: "水辺の列を耕す" + label,
          };
      if (!eligible(action)) continue;
      // An unworked bank can still have grass between us and the soil.
      // Stand next to the first plots before using the hoe through it.
      const close = starter && !tilled;
      const step: Step | undefined =
        d > (close ? 1.8 : 3.2)
          ? move(up, "次の列へ移動" + label, close ? 1 : 2)
          : tilled
            ? sowFromBank(w, c, up, action, unsafe, eligible)
            : hoe && hand !== hoe
              ? {
                  phase: "畑を広げるクワを準備" + label,
                  op: { kind: "equip", item: hoe, destination: "hand" },
                }
              : action;
      if (!step || !eligible(step)) continue;
      // A valid distant plot can wait for recovery. Keep looking for
      // local work without marking the whole field unavailable for a minute.
      if (step.op?.kind === "move_to" && deferTravel?.(step.op.position)) {
        deferred = true;
        continue;
      }
      return { ...step, garden: p };
    }
    if (!local && !starter && !deferred) this.check = Date.now() + 60000;
    return;
  }
}

// A field may be just outside the local survey radius. Return on connected
// ground without enlarging the search area or counting a survey visit.
export function fieldExit(
  s: RoomState,
  w: World,
  c: Context,
  home: Point,
  reject: (p: Point) => boolean,
) {
  const farm = s.garden;
  if (
    farm?.dimension !== c.dimension ||
    s.experience?.side?.reason !== "探索休止" ||
    distance(farm.anchor, c.position) > 12 ||
    distance(home, c.position) <= 40 ||
    home.y - c.position.y >= 8 ||
    s.replant ||
    s.seedPlot ||
    s.smelting ||
    s.locks.includes("move_to")
  )
    return;
  return closerLeg(
    w,
    standingCell(w, c.position),
    home,
    (p) =>
      reject(p) ||
      /^(?:magma_block|fire|soul_fire|sweet_berry_bush|wither_rose)$/u.test(
        w.block(p) ?? "",
      ),
    true,
  );
}
