import { cell, galleryFloor, torchLightsFloor } from "./gallery.js";
import { distance, offset, reservedSite } from "./homestead.js";
import { key, type Point } from "../minecraft/survey.js";
import type { RoomState, Stock } from "./model.js";
import type { Context, World, Step } from "./planning.js";
import type { Trip } from "./storage.js";
import { supplies } from "./expedition.js";

type Site = NonNullable<RoomState["relay"]>;
export type RelayWork = (Step | Trip) & { relay: Site };
const stone = /^(stone|andesite|diorite|granite|deepslate|tuff)$/u;
const empty = /^(air|cave_air)$/u;
const sides = ["crafting_table", "chest"] as const;
const here = (q: Point, r: Point) => key(q) === key(r);

export function candidate(s: RoomState, c: Context): Site | undefined {
  const path = s.experience?.passage;
  const home = surfaceBase(s);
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
    path.at < s.experience.depart ||
    path.at > Date.now() ||
    Date.now() - path.at > 3600000
  )
    return;
  const { origin, dx, dz } = path;
  if (
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    ![1, 2, 3, 4, 5, 6, 7, 8].some((i) =>
      here(q, offset(origin, dx * i, 0, dz * i)),
    )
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

// Respawning at the mine changes both bed and spawn height. The
// workshop is still the same visited site, with the same equipment.
function settled(s: RoomState, w: World, r: Site) {
  return !!(
    r.visits &&
    r.furnace &&
    s.landmarks?.home &&
    here(s.landmarks.home, r.chest) &&
    sides.every((k) => r.placed.includes(k) && (w.block(r[k]) ?? k) === k) &&
    (w.block(r.furnace) ?? "furnace") === "furnace"
  );
}
// Keep a remote camp in memory. Only a witnessed change invalidates a
// return; the next observation can restore it without a new expedition.
export function relayDisrupted(w: World, site: Site) {
  if (
    sides.some((k) => site.placed.includes(k) && (w.block(site[k]) ?? k) !== k)
  )
    return true;
  const hazard =
    /^(?:lava|water|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow|bubble_column)$/u;
  const { work, entry } = site;
  const dx = Math.sign(entry.x - work.x),
    dz = Math.sign(entry.z - work.z);
  // Sites occupy at most eight steps along a straight tunnel.
  for (let i = 0; i <= Math.min(8, distance(entry, work)); i++) {
    for (const dy of [-1, 0, 1]) {
      if (hazard.test(w.block(offset(work, i * dx, dy, i * dz)) ?? ""))
        return true;
    }
  }
  return false;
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
  report?: (reason: string) => void,
  fromEntry: boolean | "approach" = false,
) {
  const home = surfaceBase(s);
  const stop = (reason: string) => {
    report?.(reason);
    return false;
  };
  if (
    !home ||
    c.dimension !== r.dimension ||
    (fromEntry !== "approach" &&
      !here(cell(c.position), fromEntry ? r.entry : r.work)) ||
    (home.y - r.work.y < 8 && !settled(s, w, r))
  )
    return stop("次元・作業位置の不一致");
  if (relayDisrupted(w, r)) return stop("中継設備の撤去・足場の変化");
  if (!exit(r.entry)) report?.("上り経路は未確定");
  const dx = Math.sign(r.work.x - r.entry.x),
    dz = Math.sign(r.work.z - r.entry.z);
  const d = distance(r.entry, r.work);
  if (
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    d < 1 ||
    d > 8 ||
    r.work.y !== r.entry.y ||
    !here(r.chest, offset(r.work, dz, 0, -dx)) ||
    !here(r.crafting_table, offset(r.work, -dz, 0, dx))
  )
    return false;
  const veto = (p: Point) => reject(p) || reservedSite(s, c.dimension, p);
  const block = (p: Point) => w.block(p) ?? "";
  const safe = (p: Point) =>
    ![offset(p, 0, -1), p, offset(p), offset(p, 0, 2)].some(veto);
  // A player already standing between the fixtures need not traverse
  // the old corridor again. Keep the reservation and hazard checks.
  const onSite =
    fromEntry === "approach" &&
    r.visits > 0 &&
    here(cell(c.position), r.work) &&
    relayStand(w, r.work);
  let direct = 0;
  let workLight = 0;
  for (let i = 0; i <= d; i++) {
    const p = offset(r.entry, i * dx, 0, i * dz);
    direct = block(p) === "torch" ? 14 : Math.max(0, direct - 1);
    workLight = Math.max(direct, w.blockLight?.(p) ?? 0);
    if (workLight < 3) report?.("退路の光量不足");
    if (!safe(p)) return stop("通路の障害・保護");
    if (fromEntry === "approach" && (i === d || onSite)) continue;
    if (
      !(empty.test(block(p)) || block(p) === "torch") ||
      !empty.test(block(offset(p))) ||
      (i > 0 && !stone.test(block(offset(p, 0, -1))))
    )
      return stop("通路の障害・保護");
  }

  for (const name of sides) {
    const p = r[name];
    const upper = offset(p);
    const stacked =
      name === "chest" &&
      r.placed.includes(name) &&
      block(upper) === "chest" &&
      empty.test(block(offset(upper))) &&
      s.extraChests?.some(
        (q) =>
          q.dimension === c.dimension &&
          here(q.anchor, p) &&
          here(q.position, upper),
      );
    // Existing fixtures remain usable after excavation below them.
    if (fromEntry === "approach") {
      if (!safe(p) || block(p) !== name) return false;
      const lid = block(offset(p));
      if (
        name === "chest" &&
        !stacked &&
        !empty.test(lid) &&
        lid !== "cobblestone"
      )
        return false;
      continue;
    }
    if (!safe(p) || !stone.test(block(offset(p, 0, -1))))
      return stop("作業場の支持・保護");
    if (stacked && block(p) === name) continue;
    for (const a of [p, offset(p)]) {
      if (here(a, p) && r.placed.includes(name)) {
        if (block(p) !== name || !empty.test(block(offset(p))))
          return stop("設置済み設備の変化");
      } else if (!stone.test(block(a)) && !empty.test(block(a)))
        return stop("側壁の占有");
    }
  }
  if (workLight < 8 && !torchLightsFloor(w, r.work, 8))
    report?.("作業床の光量不足");
  return true;
}
// Add light on the already traversed cell. It must stay walkable; never
// dig or install equipment on the route, or consume the exit reserve.
export function lightBehind(w: World, r: Site, free: Stock): Step | undefined {
  const back = offset(
    r.work,
    Math.sign(r.entry.x - r.work.x),
    0,
    Math.sign(r.entry.z - r.work.z),
  );
  if (
    (free.torch ?? 0) <= 8 ||
    here(back, r.entry) ||
    !empty.test(w.block(back) ?? "") ||
    !w.visibleFloor?.(back, true) ||
    (w.blockLight?.(r.work) ?? 0) >= 8 ||
    torchLightsFloor(w, r.work, 8)
  )
    return;
  return {
    phase: "地下作業場の手前を照らす",
    op: { kind: "place", item: "torch", position: back, face: "up" },
  };
}
export const processingMinimum = 24;
export const workshopCargo = [
  "raw_copper",
  "andesite",
  "granite",
  "diorite",
  "tuff",
  "gravel",
  "flint",
  "rotten_flesh",
  "leaf_litter",
  "wildflowers",
  "glass",
  "cobblestone_stairs",
  "birch_stairs",
];

export function freesSlot(total: number, count: number) {
  return count > 0 && Math.ceil((total - count) / 64) < Math.ceil(total / 64);
}

export function stowCargo(
  r: Site,
  free: Stock,
  stock = free,
  space?: Stock,
  sorting = false,
): RelayWork | undefined {
  const amount = (name: string) =>
    Math.min(free[name] ?? 0, 64, space?.[name] ?? 64);
  const item = workshopCargo.find(
    (name) =>
      (free[name] ?? 0) >= (name === "raw_copper" ? processingMinimum : 1) &&
      freesSlot(stock[name] ?? 0, amount(name)),
  );
  // Only continue an existing visit. Stone is a building reserve, not
  // ordinary cargo: never add it to the zero-reserve workshopCargo list.
  const stone =
    !item && sorting ? unloadStone(stock, free, space?.cobblestone ?? 0) : 0;
  if (!item && !stone) return;
  return {
    relay: r,
    storage: { position: r.chest },
    deposit: item
      ? { item, count: amount(item) }
      : { item: "cobblestone", count: stone },
    phase: item
      ? "前線の箱に副産物を預けて採掘枠を確保"
      : "地下備蓄に余剰丸石を預ける",
    op: { kind: "open_window", target: { kind: "block", position: r.chest } },
  };
}
export function reserve(item: string, free: Stock) {
  if (workshopCargo.includes(item)) return 0;
  if (item === "torch") return 24;
  if (item === "bread") return 8;
  if (item === "stick") return 4;
  if (item === "cobblestone") return 6;
  if (item === "charcoal" || item === "coal") return 2;
  return free[item] ?? 0;
}
// Simulate only the two personal-grid steps. Re-evaluate actual stock
// after each craft, including any job reservations.
export function prepareHandles(w: World, free: Stock) {
  const stock = { ...free };
  let first: string | undefined;
  for (const item of [
    "stick",
    ...Object.keys(free)
      .filter((k) => k.endsWith("_log") && free[k])
      .map((k) => k.replace(/_log$/u, "_planks")),
    "stick",
  ]) {
    if (first && item !== "stick") continue;
    const r = w.recipe(item, stock);
    if (
      !r ||
      r.missing ||
      r.table ||
      !Object.keys(r.input).length ||
      Object.entries(r.input).some(([k, n]) => (stock[k] ?? 0) < n)
    )
      continue;
    for (const [k, n] of Object.entries(r.input))
      stock[k] = (stock[k] ?? 0) - n;
    stock[item] = (stock[item] ?? 0) + r.count;
    first ??= item;
    if (item === "stick") return { first, stock };
  }
}
export function spareMaterials(w: World, free: Stock) {
  return (
    (free.cobblestone ?? 0) >= 3 &&
    ((free.stick ?? 0) >= 2 || !!prepareHandles(w, free))
  );
}
function withSupplies(free: Stock, stored: Stock) {
  const stock = { ...free };
  for (const [item, count] of Object.entries(stored))
    stock[item] = (stock[item] ?? 0) + count;
  return stock;
}
// Cached amounts can justify a trip, not a withdrawal or a craft.
export function canResupplyPick(
  w: World,
  site: Site,
  free: Stock,
  stored = site.cache?.stock,
) {
  const stock = withSupplies(free, stored ?? {});
  if ((stock.stick ?? 0) < 2) {
    const prep = prepareHandles(w, free);
    if (prep)
      stock.stick =
        (stock.stick ?? 0) + (prep.stock.stick ?? 0) - (free.stick ?? 0);
  }
  const recipe = w.recipe("stone_pickaxe", stock);
  return (
    !!recipe &&
    !recipe.missing &&
    Object.keys(recipe.input).length > 0 &&
    Object.entries(recipe.input).every(([k, n]) => (stock[k] ?? 0) >= n)
  );
}

// A partial transfer only helps a crowded bag if a stack disappears.
// Reserved blocks still occupy inventory but cannot be transferred.
export function unloadStone(stock: Stock, free: Stock, space = 64) {
  const total = stock.cobblestone ?? 0;
  const amount = Math.min(64, space, (free.cobblestone ?? 0) - 32);
  return freesSlot(total, amount) ? amount : 0;
}

export const relaySupplies = [
  ["bread", 4],
  ["torch", 16],
  ["stick", 4],
  ["cobblestone", 6],
  ["charcoal", 4],
  ["coal", 4],
] as const;

export function relayStep(
  w: World,
  c: Context,
  r: Site,
  free: Stock,
  hand: string | undefined,
  stock: Stock | undefined,
  usablePicks = free.stone_pickaxe ?? 0,
  space?: Stock,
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
  // Clear a blocked lid from the adjacent landing. Never dig the storage
  // itself or trust an old inventory when the lid cannot be reached.
  const lid = offset(r.chest);
  if (w.block(lid) === "cobblestone") {
    const target = [lid, offset(r.work)].find(
      (p) => w.block(p) === "cobblestone" && w.visibleFloor?.(offset(p)),
    );
    const pick = [
      "stone_pickaxe",
      "iron_pickaxe",
      "diamond_pickaxe",
      "netherite_pickaxe",
    ].find((k) => free[k]);
    if (!target || !pick) return;
    return hand === pick
      ? {
          relay: r,
          phase: "地下備蓄の上の丸石を除く",
          expectedBlock: "cobblestone",
          op: { kind: "dig", position: target },
        }
      : {
          relay: r,
          phase: "地下備蓄の開口準備",
          op: { kind: "equip", item: pick, destination: "hand" },
        };
  }
  const trip: Trip & { relay: Site } = {
    relay: r,
    storage: { position: r.chest },
    op: { kind: "open_window", target: { kind: "block", position: r.chest } },
    phase: "地下備蓄を照合",
  };
  if (!stock) return trip;
  // Keep a bridge and tool reserve. Stock alone never proves free slots.
  const surplus = unloadStone(c.stock, free, space?.cobblestone ?? 0);
  if (surplus > 0)
    return {
      ...trip,
      phase: "地下備蓄に余剰丸石を預ける",
      deposit: { item: "cobblestone", count: surplus },
    };
  const kit = supplies(free, true);
  const metal =
    (free.iron_pickaxe ?? 0) +
    (free.diamond_pickaxe ?? 0) +
    (free.netherite_pickaxe ?? 0);
  // A torch top-up can require coal from the very tunnel that
  // cannot be worked until the first usable pick is ready.
  const needPick = usablePicks + metal < 2 && (free.stone_pickaxe ?? 0) < 3;
  const ready =
    usablePicks + metal === 0 || (needPick && spareMaterials(w, free));
  const wanted =
    kit.light < 20 && !(kit.light >= 8 && needPick && ready)
      ? "torch"
      : needPick
        ? "stone_pickaxe"
        : undefined;
  if (wanted) {
    const heldRecipe = w.recipe(wanted, free);
    // With no stone in hand, the first recipe may use deepslate even
    // when the nearby chest has cobblestone. Select the variant using
    // both stocks, but require every ingredient in hand before crafting.
    const recipe =
      wanted === "stone_pickaxe" && heldRecipe?.missing
        ? (w.recipe(wanted, withSupplies(free, stock)) ?? heldRecipe)
        : heldRecipe;
    if (recipe && Object.keys(recipe.input).length) {
      const missing = Object.entries(recipe.input).find(
        ([k, n]) => (free[k] ?? 0) < n,
      );
      if (!missing && heldRecipe && !heldRecipe.missing)
        return {
          relay: r,
          phase: "地下作業場で製作・" + wanted,
          op: { kind: "craft", item: wanted, count: recipe.count },
        };
      if (
        missing?.[0] === "stick" &&
        (stock.stick ?? 0) < missing[1] - (free.stick ?? 0) &&
        (wanted === "torch" || (free.cobblestone ?? 0) >= 3)
      ) {
        const prep = prepareHandles(w, free);
        if (prep)
          return {
            relay: r,
            phase: "地下作業場で棒の材料を準備",
            op: { kind: "craft", item: prep.first, count: 1 },
          };
      }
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
  // Top up on a stop we already made. A shortfall here must not cause
  // a visit, a material run, or use the last fuel for a pending smelt.
  if (here(cell(c.position), r.work)) {
    const pending = ["raw_iron", "iron_ore", "deepslate_iron_ore"].some(
      (k) => (free[k] ?? 0) >= processingMinimum,
    );
    const spareFuel =
      (free.coal ?? 0) + (free.charcoal ?? 0) > (pending ? 1 : 0);
    for (const item of ["torch", "bread"] as const) {
      if (
        item === "torch"
          ? kit.light < 20 ||
            kit.light >= kit.minLight ||
            stock.torch ||
            !spareFuel
          : kit.meals >= kit.minMeals || stock.bread || (free.wheat ?? 0) < 3
      )
        continue;
      const recipe = w.recipe(item, free);
      if (
        !recipe ||
        recipe.missing ||
        !Object.keys(recipe.input).length ||
        Object.entries(recipe.input).some(([k, n]) => (free[k] ?? 0) < n)
      )
        continue;
      return {
        relay: r,
        phase: "地下作業場で製作・" + item,
        op: { kind: "craft", item, count: recipe.count },
      };
    }
  }
  let delivery: RelayWork | undefined;
  for (const [item, amount] of relaySupplies) {
    const held = free[item] ?? 0,
      stored = stock[item] ?? 0,
      keep = reserve(item, free);
    if (held < keep && stored && (item !== "bread" || kit.meals < 8))
      return {
        ...trip,
        phase: "地下備蓄から補給・" + item,
        take: { item, count: Math.min(keep - held, stored) },
      };
    // Legacy snapshots lack supply capacities. The transfer still checks
    // the live window and reservations before moving a single item.
    const count = Math.min(held - keep, amount - stored, space?.[item] ?? 64);
    if (count > 0)
      delivery ??= {
        ...trip,
        phase: "地下備蓄へ搬入・" + item,
        deposit: { item, count },
      };
  }
  return delivery;
}

// A previous count can justify the short walk, never a transfer. Once on
// site open the real chest before taking any action, even on a fast return.
export function visitNeeded(
  s: RoomState,
  w: World,
  c: Context,
  free: Stock,
  usable: number,
  passing = false,
  crowded = false,
  space?: Stock,
) {
  const r = s.relay,
    e = s.experience;
  if (
    !r ||
    !e ||
    (!passing && !e.depart) ||
    e.dimension !== c.dimension ||
    r.dimension !== c.dimension ||
    (e.depart !== undefined &&
      (r.lastVisit === e.depart || r.detour === e.depart)) ||
    (!passing && !here(cell(c.position), r.entry)) ||
    !r.placed.includes("chest") ||
    !r.placed.includes("crafting_table") ||
    s.locks.includes("open_window") ||
    s.locks.includes("move_to") ||
    (free.torch ?? 0) <= 4
  )
    return;
  if (relayDisrupted(w, r)) return;
  const cache = r.cache;
  const fresh =
    cache && Date.now() >= cache.at && Date.now() - cache.at < 1800000;
  if (crowded && unloadStone(c.stock, free, space?.cobblestone)) return r;
  if (!fresh) return r;
  const step = relayStep(
    w,
    c,
    r,
    free,
    undefined,
    cache.stock,
    usable,
    crowded ? space : undefined,
  );
  if (step && (crowded || !step.deposit)) return r;
}

// A remembered workshop is a destination, never a replacement for home.
// Verify the actual work floor and both fixtures before moving or resuming.
type VisitPurpose = "shelter" | "unload";
export function miningShelter(
  s: RoomState,
  c: Context,
  atFront = false,
  purpose: VisitPurpose = "shelter",
) {
  const r = s.relay,
    e = s.experience,
    home = surfaceBase(s);
  if (
    !r ||
    !home ||
    !e?.depart ||
    !e.descended ||
    (purpose === "shelter" && !e.alarm && !r.furnace) ||
    r.dimension !== c.dimension ||
    e.dimension !== c.dimension ||
    (!atFront && home.y - c.position.y < 8) ||
    !sides.every((k) => r.placed.includes(k)) ||
    s.smelting ||
    s.replant ||
    (purpose === "shelter" &&
      !r.furnace &&
      [c.stock.raw_iron, c.stock.iron_ore, c.stock.deepslate_iron_ore].some(
        (n) => (n ?? 0) >= processingMinimum,
      )) ||
    s.locks.includes("dig") ||
    s.locks.includes("open_window") ||
    s.locks.includes("move_to")
  )
    return;
  return r;
}

export function relayLanding(
  s: RoomState,
  w: World,
  c: Context,
  site: Site,
  reject: (p: Point) => boolean,
  purpose: VisitPurpose = "shelter",
) {
  if (
    miningShelter(
      s,
      c,
      here(cell(c.position), site.work) && settled(s, w, site),
      purpose,
    ) !== site ||
    !inspectRelay(s, w, c, site, () => true, reject, undefined, "approach")
  )
    return;
  const back = offset(
    site.work,
    Math.sign(site.entry.x - site.work.x),
    0,
    Math.sign(site.entry.z - site.work.z),
  );
  return [site.work, back].find((p) => relayStand(w, p));
}

export function relayStand(w: World, p: Point) {
  return (
    /^(air|cave_air|torch)$/u.test(w.block(p) ?? "") &&
    empty.test(w.block(offset(p)) ?? "") &&
    galleryFloor(w.block(offset(p, 0, -1)) ?? "")
  );
}

export function relayDestination(
  s: RoomState,
  w: World,
  c: Context,
  site: Site,
  reject: (p: Point) => boolean,
  purpose: VisitPurpose = "shelter",
) {
  const e = s.experience;
  if (!e || here(cell(c.position), site.work)) return;
  // A fruitless visit must fall through to the regular return instead
  // of shuttling between the workshop and the same blocked heading.
  if (
    site.stay?.depart === e.depart &&
    site.stay &&
    e.probes <= site.stay.probes
  )
    return;
  const stand = relayLanding(s, w, c, site, reject, purpose);
  if (stand && !here(cell(c.position), stand)) return stand;
}

// Never measure depth from the underground supply chest itself.
export function surfaceBase(s: RoomState) {
  const { home, bed, respawn } = s.landmarks ?? {};
  if (!s.relay || !home || !here(home, s.relay.chest)) return home ?? bed;
  return bed && bed.y >= s.relay.work.y + 8 ? bed : (respawn ?? bed);
}

function furnaceSites(r: Site, reject: (p: Point) => boolean) {
  const dx = Math.sign(r.work.x - r.entry.x),
    dz = Math.sign(r.work.z - r.entry.z);
  const bays = [1, -1].flatMap((i) =>
    [1, -1].map((j) => offset(r.work, dx * i + dz * j, 0, dz * i - dx * j)),
  );
  return bays.filter(
    (p) => !reject(p) && !reject(offset(p)) && !reject(offset(p, 0, -1)),
  );
}

// Look for a usable furnace first, even when a closer bay is empty.
// Side bays only: never occupy the passage, chest lid or table.
export function furnaceBay(
  w: World,
  r: Site,
  reject: (p: Point) => boolean,
  scouting = false,
) {
  const free = furnaceSites(r, reject);
  return (
    free.find((p) => w.block(p) === "furnace") ??
    free.find(
      (p) =>
        empty.test(w.block(p) ?? "") &&
        galleryFloor(w.block(offset(p, 0, -1)) ?? "") &&
        (scouting || w.visibleFloor?.(p, true)),
    )
  );
}

// One block recessed into the rock opposite the entry. The side walls
// already hold the chest and bench. Leave their lids, the floor and the
// entire route over the original kiln untouched.
export function furnaceRecess(
  s: RoomState,
  w: World,
  c: Context,
  workshop: Point,
  stock: Stock,
): (Step & { workshop: Point; furnaceRecess: true }) | undefined {
  const r = s.relay;
  if (
    !r?.furnace ||
    r.dimension !== c.dimension ||
    !here(workshop, r.work) ||
    !here(cell(c.position), r.work) ||
    s.mode !== "auto" ||
    s.locks.includes("place") ||
    s.locks.includes("open_window") ||
    w.block(r.chest) !== "chest" ||
    w.block(r.crafting_table) !== "crafting_table" ||
    w.block(r.furnace) !== "furnace"
  )
    return;
  const dx = Math.sign(r.work.x - r.entry.x),
    dz = Math.sign(r.work.z - r.entry.z);
  if (Math.abs(dx) + Math.abs(dz) !== 1 || r.work.y !== r.entry.y) return;
  const p = offset(workshop, dx, 1, dz);
  const shell = [
    offset(p),
    offset(p, 0, -1),
    offset(p, dx, 0, dz),
    offset(p, dz, 0, -dx),
    offset(p, -dz, 0, dx),
  ];
  if (
    shell.some((q) => !stone.test(w.block(q) ?? "")) ||
    [p, ...shell].some((q) => reservedSite(s, c.dimension, q)) ||
    s.repairs.some(
      (a) => a.dimension === c.dimension && distance(a.position, p) < 4,
    )
  )
    return;
  const name = w.block(p) ?? "";
  if (empty.test(name) && w.visibleFloor?.(p, true))
    return {
      workshop,
      furnaceRecess: true,
      expectedBlock: "air",
      phase: "前線の岩壁にかまどを増設",
      op: { kind: "place", position: p, item: "furnace", face: "up" },
    };
  if (
    stone.test(name) &&
    !s.locks.includes("dig") &&
    Object.entries(stock).some(([k, n]) => k.endsWith("_pickaxe") && n > 0) &&
    w.visibleFloor?.(offset(p))
  )
    return {
      workshop,
      furnaceRecess: true,
      expectedBlock: name,
      phase: "前線の追加炉のくぼみを掘る",
      op: { kind: "dig", position: p },
    };
}

export function fitFurnace(
  w: World,
  c: Context,
  r: Site,
  free: Stock,
  reject: (p: Point) => boolean,
): RelayWork | undefined {
  if (
    !here(cell(c.position), r.work) ||
    w.block(r.crafting_table) !== "crafting_table" ||
    w.block(r.chest) !== "chest"
  )
    return;
  const bay = furnaceBay(w, r, reject);
  if (bay && w.block(bay) === "furnace") return;
  if (!bay) {
    // A screened opening can be the spot we just dug. Never clear
    // another while trying to place the furnace.
    if (
      furnaceBay(w, r, reject, true) ||
      !Object.keys(free).some((k) => k.endsWith("_pickaxe") && free[k])
    )
      return;
    const opening = furnaceSites(r, reject)
      .map((position) => ({ position, block: w.block(position) ?? "" }))
      .find(
        ({ position: p, block }) =>
          stone.test(block) &&
          empty.test(w.block(offset(p)) ?? "") &&
          stone.test(w.block(offset(p, 0, -1)) ?? "") &&
          w.visibleFloor?.(offset(p)),
      );
    if (!opening) return;
    // Make the furnace before changing the wall.
    if (free.furnace)
      return {
        relay: r,
        phase: "前線の炉の設置場所を掘る",
        expectedBlock: opening.block,
        op: { kind: "dig", position: opening.position },
      };
  } else if (free.furnace)
    return {
      relay: r,
      phase: "地下作業場に炉を設置",
      op: { kind: "place", item: "furnace", position: bay, face: "up" },
    };
  const recipe = w.recipe("furnace", free);
  if (
    recipe &&
    !recipe.missing &&
    Object.values(recipe.input).reduce((n, v) => n + v, 0) === 8
  )
    return {
      relay: r,
      phase: "地下作業場で炉を製作",
      op: { kind: "craft", item: "furnace", count: 1 },
    };
  const missing = 8 - (free.cobblestone ?? 0);
  if (missing > 0 && (r.cache?.stock.cobblestone ?? 0) >= missing)
    return {
      relay: r,
      phase: "前線の炉に使う丸石を補給",
      storage: { position: r.chest },
      take: { item: "cobblestone", count: missing },
      op: { kind: "open_window", target: { kind: "block", position: r.chest } },
    };
}

// The workshop remains a destination across restarts and unsuccessful trips.
// An unloaded fixture is unknown. A witnessed removal invalidates the site.
export function residence(s: RoomState, w: World, c: Context) {
  const site = s.relay,
    base = surfaceBase(s);
  if (
    !site ||
    !base ||
    site.dimension !== c.dimension ||
    (base.y - site.work.y < 8 && !settled(s, w, site)) ||
    !sides.every((k) => site.placed.includes(k)) ||
    relayDisrupted(w, site)
  )
    return;
  return site;
}
