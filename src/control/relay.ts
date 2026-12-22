import { cell } from "./gallery.js";
import { distance, offset, reservedSite } from "./homestead.js";
import { key, type Point } from "../minecraft/survey.js";
import type { RoomState, Stock } from "./model.js";
import type { Context, World, Step } from "./planning.js";
import type { Trip } from "./storage.js";
import { supplies } from "./expedition.js";
import { nearLoss } from "./recovery.js";
type Site = NonNullable<RoomState["relay"]>;
export type RelayWork = (Step | Trip) & { relay: Site };
const stone = /^(stone|andesite|diorite|granite|deepslate|tuff)$/u;
const empty = /^(air|cave_air)$/u;
const sides = ["crafting_table", "chest"] as const;
const here = (q: Point, r: Point) => key(q) === key(r);

export function candidate(s: RoomState, c: Context): Site | undefined {
  const path = s.experience?.passage;
  const home = s.landmarks?.home ?? s.landmarks?.bed;
  const q = cell(c.position);
  if (!home || !s.expedition?.frequent || home.y - q.y < 8) return;
  if (s.relay)
    return s.relay.dimension === c.dimension && here(q, s.relay.work)
      ? s.relay
      : undefined;
  if (
    !path ||
    s.experience?.dimension !== c.dimension ||
    !s.experience.depart ||
    !path.at ||
    Date.now() - path.at > 3600000
  )
    return;
  const { origin, dx, dz } = path;
  if (
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    ![1, 2, 3].some((i) => here(q, offset(origin, dx * i, 0, dz * i)))
  )
    return;
  return {
    work: q,
    entry: origin,
    chest: offset(q, dz, 0, -dx),
    crafting_table: offset(q, -dz, 0, dx),
    dimension: c.dimension,
    placed: [],
    visits: 0,
  };
}

// Only two one-cell recesses on opposite sides of a witnessed corridor.
// The working tile and every tile back to the stairs must remain open.
export function inspectRelay(
  s: RoomState,
  w: World,
  c: Context,
  r: Site,
  exit: (p: Point) => boolean,
  reject: (p: Point) => boolean,
) {
  const home = s.landmarks?.home ?? s.landmarks?.bed;
  if (
    !home ||
    c.dimension !== r.dimension ||
    c.health < 18 ||
    c.food < 16 ||
    c.rain ||
    c.tick >= 6800 ||
    w.thunderstorm?.() ||
    !here(cell(c.position), r.work) ||
    home.y - r.work.y < 8 ||
    !exit(r.entry)
  )
    return false;
  const dx = Math.sign(r.work.x - r.entry.x),
    dz = Math.sign(r.work.z - r.entry.z);
  const d = distance(r.entry, r.work);
  if (
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    d < 1 ||
    d > 3 ||
    r.work.y !== r.entry.y ||
    !here(r.chest, offset(r.work, dz, 0, -dx)) ||
    !here(r.crafting_table, offset(r.work, -dz, 0, dx))
  )
    return false;
  const veto = (p: Point) =>
    reject(p) || reservedSite(s, c.dimension, p) || nearLoss(s, p, c.dimension);
  const block = (p: Point) => w.block(p) ?? "";
  const safe = (p: Point) =>
    ![offset(p, 0, -1), p, offset(p), offset(p, 0, 2)].some(veto) &&
    w.safeApproach?.(p, "supply") === true;
  for (let i = 0; i <= d; i++) {
    const p = offset(r.entry, i * dx, 0, i * dz);
    if (
      !safe(p) ||
      !(empty.test(block(p)) || block(p) === "torch") ||
      !empty.test(block(offset(p))) ||
      (w.blockLight?.(p) ?? 0) < (i === d ? 8 : 4) ||
      (i > 0 && !stone.test(block(offset(p, 0, -1))))
    )
      return false;
  }
  if (!stone.test(block(offset(r.work, 0, 2)))) return false;
  for (const name of sides) {
    const p = r[name];
    if (
      !safe(p) ||
      !stone.test(block(offset(p, 0, -1))) ||
      !stone.test(block(offset(p, 0, 2)))
    )
      return false;
    for (const a of [p, offset(p)]) {
      if (
        [
          offset(a, dx, 0, dz),
          offset(a, -dx, 0, -dz),
          offset(a, p.x - r.work.x, 0, p.z - r.work.z),
        ].some((q) => !stone.test(block(q)))
      )
        return false;
      if (here(a, p) && r.placed.includes(name)) {
        if (block(p) !== name || !empty.test(block(offset(p)))) return false;
      } else if (!stone.test(block(a)) && !empty.test(block(a))) return false;
    }
  }
  return true;
}
export function reserve(item: string, free: Stock) {
  if (item === "torch") return 24;
  if (item === "bread") return 8;
  if (item === "stick") return 4;
  if (item === "cobblestone") return 6;
  if (item === "charcoal" || item === "coal") return 2;
  return free[item] ?? 0;
}
export function relayStep(
  w: World,
  c: Context,
  r: Site,
  free: Stock,
  hand: string | undefined,
  stock: Stock | undefined,
): RelayWork | undefined {
  for (const name of sides) {
    if (r.placed.includes(name)) continue;
    if (!free[name]) return;
    for (const target of [offset(r[name]), r[name]]) {
      const rock = w.block(target) ?? "";
      if (empty.test(rock)) continue;
      if (!stone.test(rock) || !w.visibleFloor?.(offset(target))) return;
      const pick = [
        "diamond_pickaxe",
        "iron_pickaxe",
        "stone_pickaxe",
        "netherite_pickaxe",
      ].find((k) => free[k]);
      if (!pick) return;
      return hand === pick
        ? {
            relay: r,
            phase: "地下作業場の側壁を整える",
            expectedBlock: rock,
            op: { kind: "dig", position: target },
          }
        : {
            relay: r,
            phase: "地下作業場の設営準備",
            op: { kind: "equip", item: pick, destination: "hand" },
          };
    }
    if (!w.visibleFloor?.(r[name], true)) return;
    return {
      relay: r,
      phase: "地下作業場を設営・" + name,
      op: { kind: "place", position: r[name], item: name, face: "up" },
    };
  }
  const trip: Trip & { relay: Site } = {
    relay: r,
    storage: { position: r.chest },
    op: { kind: "open_window", target: { kind: "block", position: r.chest } },
    phase: "地下備蓄を照合",
  };
  if (!stock) return trip;
  const kit = supplies(free, true);
  const wanted =
    kit.light < 20
      ? "torch"
      : (free.stone_pickaxe ?? 0) < 2 &&
          !free.diamond_pickaxe &&
          !free.iron_pickaxe
        ? "stone_pickaxe"
        : undefined;
  if (wanted) {
    const recipe = w.recipe(wanted, free);
    if (recipe && Object.keys(recipe.input).length) {
      const missing = Object.entries(recipe.input).find(
        ([k, n]) => (free[k] ?? 0) < n,
      );
      if (!missing && !recipe.missing)
        return {
          relay: r,
          phase: "地下作業場で製作・" + wanted,
          op: { kind: "craft", item: wanted, count: recipe.count },
        };
      if (missing && stock[missing[0]])
        return {
          ...trip,
          phase: "地下備蓄から材料を補給",
          take: {
            item: missing[0],
            count: missing[1] - (free[missing[0]] ?? 0),
          },
        };
    }
  }
  for (const [item, amount] of [
    ["bread", 4],
    ["torch", 16],
    ["stick", 4],
    ["cobblestone", 6],
    ["charcoal", 4],
  ] as const) {
    const held = free[item] ?? 0,
      stored = stock[item] ?? 0,
      keep = reserve(item, free);
    if (held < keep && stored && (item !== "bread" || kit.meals < 8))
      return {
        ...trip,
        phase: "地下備蓄から補給・" + item,
        take: { item, count: Math.min(keep - held, stored) },
      };
    if (held > keep && stored < amount)
      return {
        ...trip,
        phase: "地下備蓄へ搬入・" + item,
        deposit: { item, count: Math.min(held - keep, amount - stored) },
      };
  }
}
