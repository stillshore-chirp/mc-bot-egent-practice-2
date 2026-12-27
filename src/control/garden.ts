import { standingCell } from "./gallery.js";
import { closerLeg } from "./prospect.js";
import { key, type Point } from "../minecraft/survey.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import type { RoomState, Stock } from "./model.js";
import { distance, offset, reservedSite } from "./homestead.js";
import { move, type Context, type World, type Step } from "./planning.js";

type Bed = NonNullable<RoomState["garden"]>;
export interface GardenWork extends Step {
  garden: Point;
}
export const hoes = [
  "netherite_hoe",
  "diamond_hoe",
  "iron_hoe",
  "stone_hoe",
  "wooden_hoe",
];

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

export function canCultivate(s: RoomState, w: World, c: Context, p: Point) {
  return (
    s.garden?.dimension === c.dimension &&
    w.block(offset(p)) === "air" &&
    usable(s, c.dimension, p, (q) => w.block(q))
  );
}

export class Garden {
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
  ): GardenWork | undefined {
    if (this.check > Date.now() || s.locks.includes("place") || s.replant)
      return;
    if (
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
    if (!s.garden) {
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
    if ((free.wheat_seeds ?? 0) <= 1) return;
    const plan = s.garden;
    if (
      plan.dimension !== c.dimension ||
      w.block(plan.anchor) !== "farmland" ||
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
    for (const { p, tilled } of order) {
      const up = offset(p),
        d = distance(c.position, offset(p, 0.5, 1, 0.5));
      if (
        (local && d > 3.2) ||
        unsafe(p) ||
        unsafe(up) ||
        !canCultivate(s, w, c, p)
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
      const step: Step =
        d > 3.2
          ? move(up, "次の列へ移動" + label, 2)
          : !tilled && hoe && hand !== hoe
            ? {
                phase: "畑を広げるクワを準備" + label,
                op: { kind: "equip", item: hoe, destination: "hand" },
              }
            : action;
      if (eligible(step)) return { ...step, garden: p };
    }
    if (!local) this.check = Date.now() + 60000;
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
