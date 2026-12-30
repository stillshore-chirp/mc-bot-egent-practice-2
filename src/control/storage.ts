import { canReceiveCraft } from "../minecraft/pickup-space.js";
import { cell } from "./gallery.js";
import { tool } from "./provision-needs.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import { workshopAccess } from "./workshop-access.js";
import { reservedSite } from "./homestead.js";
import { footingMaterials } from "../minecraft/footing.js";
import {
  category,
  displayNames,
  isSign,
  isFrame,
  type Category,
} from "../minecraft/chest-display.js";
import {
  freesSlot,
  unloadStone,
  workshopCargo,
  relaySupplies,
  reserve,
  surfaceBase,
  processingMinimum,
} from "./relay.js";
import type { Point } from "../minecraft/survey.js";
import { expansionRadius } from "./storehouse.js";
import { key, storageRadius } from "../minecraft/survey.js";
import type { RoomState, Stock } from "./model.js";
import {
  availableStock,
  move,
  offLimits,
  type World,
  type Context,
  type Step,
} from "./planning.js";
import type { Execute } from "./room.js";
import type { BodyWindowSnapshot } from "../minecraft/player-body-observation.js";
import { isChestEquipmentWindow } from "../player/equipment-upkeep.js";

export const storageReach = 3.7;
const drops = [
  "egg",
  "blue_egg",
  "brown_egg",
  "string",
  "feather",
  "spider_eye",
  "gunpowder",
];
const stackLimit = (item: string) =>
  /^(?:(?:(?:brown|blue)_)?egg|snowball)$/u.test(item) ? 16 : 64;

const treeSeed = (item: string) =>
  item.endsWith("_sapling") || item === "mangrove_propagule";

export function passingCargo(
  s: RoomState,
  c: Context,
  free: Stock,
  v: View,
  cutting = false,
) {
  const { stock } = c;
  const requests: Request[] = [];
  // Keep half a stack of dirt for access, in addition to reservations.
  // Small drops must be entirely free. Move a full stack or the last pile.
  if ((free.dirt ?? 0) >= 64 + 32) requests.push({ item: "dirt", count: 64 });
  // The transfer takes from the first matching inventory slot. A partial
  // transfer from a full stack can leave two partial stacks and no free slot.
  const copper = free.raw_copper ?? 0;
  if (copper >= processingMinimum) {
    const count = Math.min(64, copper);
    const first = v.self.inventory
      .filter((i) => i.slot >= 9 && i.slot < 45 && i.name === "raw_copper")
      .sort((a, b) => a.slot - b.slot)[0];
    if (
      first &&
      first.count <= count &&
      freesSlot(stock.raw_copper ?? 0, count)
    )
      requests.push({ item: "raw_copper", count });
  }
  for (const item of drops) {
    const n = stock[item];
    if (n && n === free[item])
      requests.push({ item, count: Math.min(n, stackLimit(item)) });
  }
  // A stump can be outside planting range. Its seed must still travel
  // with us. While cutting, the next stump may not have been recorded yet.
  if (
    !cutting &&
    !(s.woodcut?.dimension === c.dimension && s.woodcut.until > Date.now())
  ) {
    for (const [item, n] of Object.entries(stock)) {
      if (
        !treeSeed(item) ||
        !n ||
        free[item] !== n ||
        s.stumps?.some((t) => t.sapling === item)
      )
        continue;
      requests.push({ item, count: Math.min(n, 64) });
    }
  }
  return requests;
}

// Older observations record empty slots via bow capacity, but do not
// include the merge space of every loose drop.
export function fitsCargo(space: Stock, { item, count }: Request) {
  return (space[item] ?? (space.bow ?? 0) * stackLimit(item)) >= count;
}

function replacementRecipe(w: World, c: Context, free: Stock) {
  if ([...tool("pickaxe"), "stone_pickaxe"].some((k) => c.stock[k])) return;
  const item = (free.iron_ingot ?? 0) >= 3 ? "iron_pickaxe" : "stone_pickaxe";
  const recipe = w.recipe(item, free);
  return recipe && !recipe.missing ? { item, recipe } : undefined;
}

// Even with all ingredients, the tool may not fit after the craft.
export function needsPickSpace(w: World, c: Context, free: Stock, v: View) {
  const next = replacementRecipe(w, c, free);
  return !!next && !canReceiveCraft(v.self.inventory, next.item, next.recipe);
}

// At a packed bench, spend only the excess of a single stick recipe.
// Torches merge into existing stacks; the next pick uses the last sticks
// and takes their slot. Never start a sequence that cannot finish.
export function packedTorches(w: World, c: Context, free: Stock) {
  const sticks = c.stock.stick ?? 0;
  if (sticks !== free.stick || sticks > 4) return;
  const pick = replacementRecipe(w, c, free)?.recipe;
  const torch = w.recipe("torch", free);
  if (
    !pick ||
    !torch ||
    torch.missing ||
    !pick.input.stick ||
    torch.input.stick !== 1 ||
    torch.table
  )
    return;
  const batches = sticks - pick.input.stick;
  if (batches <= 0) return;
  // Mineflayer selects its own fuel recipe from the physical inventory.
  const fuels = ["coal", "charcoal"].filter((k) => c.stock[k]);
  if (
    !fuels.some((k) => torch.input[k] === 1) ||
    fuels.some((k) => (free[k] ?? 0) < Math.min(batches, c.stock[k] ?? 0)) ||
    !fuels.some((k) => (free[k] ?? 0) >= batches)
  )
    return;
  return batches * torch.count;
}

// Only release whole stacks of unallocated incidental drops, never
// ore, food, tools or building stock.
function pickSpaceCargo(c: Context, free: Stock, v: View): Request[] {
  const bag = v.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45);
  if (bag.length !== 36) return [];
  return ["snowball", ...drops, "rotten_flesh", "flint"].flatMap((name) => {
    const n = c.stock[name];
    return n && free[name] === n && bag.some((i) => i.name === name)
      ? [{ item: name, count: Math.min(n, stackLimit(name)) }]
      : [];
  });
}

interface Request {
  leave?: number;
  item: string;
  count: number;
}
// Only common excavation by-products stack to 64 here. Never unload ore,
// equipment, crafted blocks, or material reserved by a scheduled job.
export const stoneReserve: Readonly<Record<string, number>> = {
  cobblestone: 32,
  // An alternative input for tools and furnaces. Keep a full recipe in
  // hand even across restarts; otherwise unloading cancels every withdrawal.
  cobbled_deepslate: processingMinimum - 1,
  andesite: 0,
  granite: 0,
  diorite: 0,
  gravel: 0,
  tuff: 0,
};
// Keep home deposits separate from items worth pursuing on the mine floor.
// Seeds cover a full sixteen-plot replant in addition to job reservations.
export const homeReserve: Readonly<Record<string, number>> = {
  wheat_seeds: 16,
  rotten_flesh: 0,
  flint: 0,
  lead: 0,
  ...stoneReserve,
};
// Leave a ranged kit and the bridge reserve in hand. Never discard drops.
const mineReserve: Readonly<Record<string, number>> = {
  ...homeReserve,
  arrow: 64,
  bow: 1,
  trapped_chest: 0,
  lapis_lazuli: 0,
  redstone: 0,
  dirt: 0,
  wheat_seeds: 0,
  amethyst_shard: 0,
  calcite: 0,
  moss_block: 0,
};
function family(item: string) {
  return category(item) ?? item;
}

// Sum the contents of the whole container, not just the first stack.
// Ties use a stable order so slot shuffling cannot change a label.
export function representative(stock: Stock) {
  const totals = new Map<Category, number>();
  for (const [name, n] of Object.entries(stock)) {
    const group = category(name);
    if (group && n > 0) totals.set(group, (totals.get(group) ?? 0) + n);
  }
  const group = [...totals.keys()].sort(
    (a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0) || a.localeCompare(b),
  )[0];
  if (!group) return;
  const names = Object.keys(stock)
    .filter((k) => category(k) === group && stock[k])
    .sort((a, b) => (stock[b] ?? 0) - (stock[a] ?? 0) || a.localeCompare(b));
  return { group, names };
}

function canSpare(stock: Stock, item: string, group: Category) {
  const count = stock[item] ?? 0;
  return (
    count > 2 &&
    representative(stock)?.group === group &&
    representative({ ...stock, [item]: count - 1 })?.group === group
  );
}
function affinity(stock: Stock, item: string) {
  if (stock[item]) return 0;
  const names = Object.keys(stock);
  if (names.some((name) => family(name) === family(item))) return 1;
  return names.length ? 3 : 2;
}
const spareGear = (item: string) =>
  /^(?:(?:netherite|diamond|iron|golden|chainmail|leather|copper)_(?:helmet|chestplate|leggings|boots|sword|axe|pickaxe|hoe|shovel)|mace|shield|bow|crossbow)$/u.test(
    item,
  );
const woodenTool = /^wooden_(axe|pickaxe|shovel|hoe|sword)$/u;

// Retire the starter tool only while passing storage under pressure.
// Reuse the normal kit tiers and spare-pick durability margin.
function redundantTool(item: string, v: View, free: Stock) {
  const role = woodenTool.exec(item)?.[1];
  if (!role || !free[item] || v.self.equipment.hand?.name === item)
    return false;
  const bag = v.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45);
  if (bag.length < 35 || !bag.some((i) => i.name === item)) return false;
  const alternatives = tool(role);
  return bag.some(
    (i) =>
      alternatives.includes(i.name) && free[i.name] && (i.durability ?? 0) > 16,
  );
}
function capacity(w: BodyWindowSnapshot, item: string) {
  const single = spareGear(item) || woodenTool.test(item);
  const max = single ? 1 : stackLimit(item);
  return w.slots
    .slice(0, w.inventoryStart)
    .reduce(
      (n, s) =>
        n +
        (!s
          ? max
          : s.name === item && !single
            ? Math.max(0, max - s.count)
            : 0),
      0,
    );
}
interface Stockroom {
  position: Point;
  zone?: number;
}
interface Visit extends Omit<Step, "deposit"> {
  storage: Stockroom;
  reposition?: true;
  displayUse?: "marker" | Category;
  mineStore?: Point;
  forestStore?: true;
  passingStore?: true;
  pickSpace?: true;
  spareGear?: "passing" | "local" | "output";
}
// A trip either inspects, withdraws or deposits. A single window request
// cannot reserve the same capacity for both directions.
export type Trip = Visit &
  (
    | { take: Request; deposit?: never }
    | { take?: never; deposit?: NonNullable<Step["deposit"]> }
  );

// Untrusted or untyped callers must not turn a conflicting request into
// a deposit just because TypeScript only constructs one direction.
function conflictingTransfer(
  deposit: Step["deposit"],
  take: Request | undefined,
) {
  return !!deposit && !!take;
}

function contents(w: BodyWindowSnapshot) {
  const stock: Stock = {};
  for (const slot of w.slots.slice(0, w.inventoryStart)) {
    if (slot && slot.durability !== 0)
      stock[slot.name] = (stock[slot.name] ?? 0) + slot.count;
  }
  return stock;
}
const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Last observations guide planning. Only the live window proves a transfer.
// Explicit supply locations take precedence over inferred base storage.
export class Stores {
  private dimension = "";
  private locations: Stockroom[] = [];
  private searchAfter = 0;
  private expandAfter = 0;
  private state?: RoomState;
  private world?: World;
  bind(s: RoomState, w: World) {
    this.world = w;
    this.state = s;
  }
  private snapshot(p: Point, dimension = this.dimension) {
    return this.state?.storageMemory?.find(
      (m) =>
        m.dimension === dimension &&
        (key(m.position) === key(p) || (m.mate && key(m.mate) === key(p))),
    );
  }
  private forget(k: string) {
    if (this.state?.storageMemory)
      this.state.storageMemory = this.state.storageMemory.filter(
        (m) =>
          m.dimension !== this.dimension ||
          (key(m.position) !== k && (!m.mate || key(m.mate) !== k)),
      );
  }
  // Stale capacity cannot justify constructing another chest.
  private fresh(p: Point) {
    const entry = this.snapshot(p);
    return entry && entry.at <= Date.now() && Date.now() - entry.at < 120000;
  }
  // An evicted snapshot is not a new discovery. Keep no item data here.
  private checked = new Set<string>();
  private blocked = new Map<string, number>();
  // A stalled ascent says nothing about the contents or usability of a box.
  private missedChecks: {
    from: Point;
    target: Point;
    until: number;
    pending: boolean;
  }[] = [];
  private accessible: Stockroom[] = [];
  private home: Point | undefined;
  private setup = "";
  private recoveryAnchor: string | undefined;
  refresh(
    s: RoomState,
    w: World,
    c: Context,
    unsafe: (p: Point) => boolean = () => false,
    recoveryHome?: Point,
  ) {
    const now = Date.now();
    this.bind(s, w);
    this.home = surfaceBase(s);
    if (w.chestMate && s.storageMemory) {
      const seen = new Set<string>();
      const retained = s.storageMemory.filter((m) => {
        if (m.dimension !== c.dimension || !w.block(m.position)) return true;
        const peer = w.chestMate?.(m.position);
        if (m.mate && (!peer || key(peer) !== key(m.mate))) {
          this.checked.delete(key(m.position));
          this.checked.delete(key(m.mate));
          return false;
        }
        if (seen.has(key(m.position))) return false;
        seen.add(key(m.position));
        if (peer) {
          m.mate = peer;
          seen.add(key(peer));
        }
        return true;
      });
      if (retained.length !== s.storageMemory.length)
        s.storageMemory = retained;
    }
    const zones = s.zones.filter((z) => z.dimension === c.dimension);
    const setup = JSON.stringify(zones);
    const anchor = recoveryHome && key(recoveryHome);
    if (anchor !== this.recoveryAnchor) {
      this.searchAfter = 0;
      this.recoveryAnchor = anchor;
    }
    if (this.dimension !== c.dimension || setup !== this.setup) {
      this.dimension = c.dimension;
      this.setup = setup;
      this.searchAfter = 0;
      this.blocked.clear();
      this.missedChecks = [];
      this.checked.clear();
      for (const m of s.storageMemory ?? [])
        if (m.dimension === c.dimension) {
          this.checked.add(key(m.position));
          if (m.mate) this.checked.add(key(m.mate));
        }
    }
    if (now >= this.searchAfter) {
      this.searchAfter = now + 30000;
      const configured = zones
        .filter((z) => z.kind === "supply")
        .map((z) => ({ position: z.a, zone: z.id }));
      this.locations = configured.length
        ? configured
        : (w.baseChests?.(recoveryHome) ?? []).map((position) => ({
            position,
          }));
      // Losing the bed or crafting table removes the local search
      // landmark, not the boxes we personally opened at this home.
      if (
        !configured.length &&
        this.home &&
        distance(c.position, this.home) <= 16
      ) {
        for (const entry of s.storageMemory ?? []) {
          if (
            entry.dimension !== c.dimension ||
            distance(entry.position, this.home) > 8
          )
            continue;
          for (const position of [entry.position, entry.mate]) {
            if (
              position &&
              !this.locations.some((q) => key(q.position) === key(position)) &&
              ["chest", "barrel"].includes(w.block(position) ?? "")
            )
              this.locations.push({ position });
          }
        }
      }
      for (const box of s.extraChests ?? []) {
        if (
          box.dimension !== c.dimension ||
          (configured.length &&
            !(
              s.relay?.dimension === c.dimension &&
              key(s.relay.chest) === key(box.anchor)
            ) &&
            !configured.some((q) => key(q.position) === key(box.anchor))) ||
          this.locations.some((q) => key(q.position) === key(box.position)) ||
          w.block(box.position) !== "chest"
        )
          continue;
        this.locations.push({ position: box.position });
      }
      const present = new Set(this.locations.map((x) => key(x.position)));
      for (const k of this.checked) if (!present.has(k)) this.checked.delete(k);
      for (const [k, v] of this.blocked) if (v <= now) this.blocked.delete(k);
    }
    for (const { position } of this.locations) {
      const block = w.block(position);
      if (block && !["chest", "barrel"].includes(block)) {
        if (this.snapshot(position)) this.forget(key(position));
        this.checked.delete(key(position));
      }
    }
    // A failed move can finish mid-jump. Compare at the next decision:
    // progress defers only the failed box, a stall defers nearby blind checks.
    this.missedChecks = this.missedChecks.filter((miss) => {
      if (miss.until <= now) return false;
      if (distance(miss.from, c.position) >= 1) {
        if (miss.pending) this.blocked.set(key(miss.target), miss.until);
        return false;
      }
      miss.pending = false;
      return true;
    });
    const included = new Set<string>();
    const usable = (p: Point) =>
      !(
        s.forest?.dimension === c.dimension && key(s.forest.chest) === key(p)
      ) &&
      !(s.relay?.dimension === c.dimension && key(s.relay.chest) === key(p)) &&
      (this.blocked.get(key(p)) ?? 0) <= now &&
      !unsafe(p) &&
      !offLimits(p, zones);
    this.accessible = s.locks.includes("open_window")
      ? []
      : this.locations
          .filter(
            ({ position: p }) =>
              usable(p) &&
              distance(p, c.position) <= storageRadius &&
              ["chest", "barrel"].includes(w.block(p) ?? ""),
          )
          .sort(
            (a, b) =>
              distance(a.position, c.position) -
              distance(b.position, c.position),
          )
          .filter(({ position: p }) => {
            if (included.has(key(p))) return false;
            const mate = w.chestMate?.(p);
            if (mate && !usable(mate)) return false;
            included.add(key(p));
            if (mate) included.add(key(mate));
            return true;
          })
          .slice(0, 20);
  }
  // A fresh inspection replaces the snapshot and its failed stands. Both
  // halves share one snapshot. Never suppress a supply trip for a label.
  private readonly displayMisses = new WeakMap<
    NonNullable<RoomState["storageMemory"]>[number],
    Set<string>
  >();
  private sampleAfter = 0;
  private markerAfter = 0;
  display(
    s: RoomState,
    w: World,
    c: Context,
    free: Stock,
    commit: boolean,
    tight = false,
  ): Step | Trip | undefined {
    if (
      !w.chestDisplay ||
      s.locks.some((k) => k === "place" || k === "equip" || k === "use")
    )
      return;
    const frame = free.item_frame
      ? "item_frame"
      : free.glow_item_frame
        ? "glow_item_frame"
        : undefined;
    const sign = Object.keys(free).find((n) => free[n] && isSign(n));
    const zones = s.zones.filter((z) => z.dimension === c.dimension);
    const nearby = (s.storageMemory ?? []).filter((m) => {
      if (
        m.dimension !== c.dimension ||
        distance(c.position, m.position) > 5 ||
        w.block(m.position) !== "chest" ||
        offLimits(m.position, zones)
      )
        return false;
      const peer = w.chestMate?.(m.position);
      return (
        !(peer && offLimits(peer, zones)) &&
        (peer && key(peer)) === (m.mate && key(m.mate))
      );
    });
    const stand = key(cell(c.position));
    const displaySource = (box: (typeof nearby)[number]) => {
      if (this.displayMisses.get(box)?.has(stand)) return;
      return [box.position, box.mate].find(
        (q) =>
          q &&
          distance(c.position, q) <= storageReach &&
          (this.blocked.get(key(q)) ?? 0) <= Date.now() &&
          w.visibleFloor?.({ ...q, y: q.y + 1 }) !== false,
      );
    };
    const supply = (test: (n: string) => boolean) => {
      if (
        tight ||
        s.locks.includes("open_window") ||
        Date.now() < this.markerAfter
      )
        return;
      for (const box of nearby) {
        const item = Object.keys(box.stock).find(
          (n) => box.stock[n] && test(n) && !c.stock[n],
        );
        if (!item) continue;
        const p = displaySource(box);
        if (p) return { position: p, item };
      }
    };
    const spareFrame = !frame && !sign && supply(isFrame);
    const spareSign = !sign && supply(isSign);

    for (const m of nearby) {
      const rep = representative(m.stock);
      if (!rep) continue;
      const site = w.chestDisplay(m.position);
      if (!site || offLimits(site.position, zones)) continue;
      const { group, names } = rep;
      const phase = displayNames[group] + "の収納に目印を付ける";
      // Reserve mission supplies and never sacrifice tools or armour.
      const samples =
        group === "tool" || group === "gear"
          ? []
          : names.filter(
              (n) =>
                ![
                  "diamond",
                  "emerald",
                  "netherite_ingot",
                  "ancient_debris",
                  "raw_iron",
                  "iron_ingot",
                  "gold_ingot",
                ].includes(n),
            );
      const carried = samples.find(
        (n) =>
          (free[n] ?? 0) >
          (homeReserve[n] ??
            (group === "food" ? 8 : group === "light" ? 24 : 0)),
      );
      const sampleBox =
        !tight && !s.locks.includes("open_window") && displaySource(m);
      const sample =
        sampleBox &&
        samples.find(
          (n) =>
            !c.stock[n] &&
            !(homeReserve[n] ?? 0) &&
            group !== "food" &&
            group !== "light" &&
            canSpare(m.stock, n, group),
        );
      const holder = site.emptyFrame?.item ?? frame;
      const item =
        holder && carried ? holder : site.emptyFrame ? undefined : sign;
      const chestSample = carried ?? names[0];
      if (item && chestSample)
        return {
          phase,
          expectedBlock: "air",
          op: {
            kind: "place",
            item,
            position: site.position,
            face: site.face,
            chestSample,
            ...(site.emptyFrame ? { emptyFrameId: site.emptyFrame.id } : {}),
          },
        };
      const source = site.emptyFrame
        ? undefined
        : spareFrame && (carried || sample)
          ? spareFrame
          : !frame || !sample
            ? spareSign
            : undefined;
      if (source) {
        if (commit) this.markerAfter = Date.now() + 15000;
        return {
          ...this.trip(
            c,
            { position: source.position },
            { item: source.item, count: 1 },
          ),
          displayUse: "marker",
          phase: "近くの収納から目印を1個取り出す",
        };
      }
      if (!holder || !sampleBox || !sample || Date.now() < this.sampleAfter)
        continue;
      if (commit) this.sampleAfter = Date.now() + 60000;
      return {
        ...this.trip(c, { position: sampleBox }, { item: sample, count: 1 }),
        displayUse: group,
        phase: "額縁用に" + displayNames[group] + "の見本を取り出す",
      };
    }
  }
  private trip(c: Context, storage: Stockroom): Visit;
  private trip(
    c: Context,
    storage: Stockroom,
    take: Request,
  ): Trip & { take: Request };
  private trip(c: Context, storage: Stockroom, take?: Request): Trip {
    const p = storage.position;
    const phase = take ? "拠点から補充・" + take.item : "拠点の在庫を確認";
    const step: Pick<Step, "phase" | "op"> =
      distance(c.position, p) > storageReach
        ? move(p, phase + "へ")
        : {
            phase,
            op: { kind: "open_window", target: { kind: "block", position: p } },
          };
    return take ? { storage, take, ...step } : { storage, ...step };
  }
  private read(p: Point) {
    return this.snapshot(p)?.stock;
  }
  // Outpost chests are deliberately excluded from the general supply
  // search. Draw only a known recipe ingredient from the current site.
  takeAtCamp(
    s: RoomState,
    w: World,
    c: Context,
    p: Point,
    item: string,
    count: number,
  ) {
    if (
      s.locks.includes("open_window") ||
      reservedSite(s, c.dimension, p) ||
      w.chestMate?.(p) ||
      (this.blocked.get(key(p)) ?? 0) > Date.now() ||
      !this.cacheAt(p, c.dimension)?.[item]
    )
      return;
    return this.trip(c, { position: p }, { item, count });
  }
  cacheAt(p: Point, dimension: string) {
    return dimension === this.dimension ? this.read(p) : undefined;
  }
  cargoSpace(p: Point, dimension: string) {
    return this.snapshot(p, dimension)?.space;
  }
  recentSpace(p: Point, dimension: string) {
    if (dimension === this.dimension && this.fresh(p))
      return this.cargoSpace(p, dimension);
  }
  observedEmpty(p: Point, dimension: string) {
    return this.observedMissing(p, dimension, () => true);
  }
  observedMissing(
    p: Point,
    dimension: string,
    matches: (name: string) => boolean,
  ) {
    const prior = this.snapshot(p, dimension);
    return !!prior && !Object.keys(prior.stock).some(matches);
  }
  private remember(p: Point, dimension: string, win: BodyWindowSnapshot) {
    const stock = contents(win);
    const space = Object.fromEntries(
      [
        ...new Set([
          ...Object.keys(mineReserve),
          ...drops,
          "snowball",
          ...Object.keys(stock).filter(treeSeed),
          ...workshopCargo,
          ...relaySupplies.map(([item]) => item),
        ]),
      ].map((name) => [name, capacity(win, name)]),
    );
    if (this.state) {
      if (dimension === this.dimension) this.checked.add(key(p));
      const position = { x: p.x, y: p.y, z: p.z };
      const mate =
        win.inventoryStart === 54 ? this.world?.chestMate?.(p) : undefined;
      const keys = new Set([key(p)]);
      if (mate) {
        keys.add(key(mate));
        if (dimension === this.dimension) this.checked.add(key(mate));
      }
      const rest = (this.state.storageMemory ?? []).filter(
        (m) =>
          m.dimension !== dimension ||
          (!keys.has(key(m.position)) && (!m.mate || !keys.has(key(m.mate)))),
      );
      this.state.storageMemory = [
        {
          position,
          ...(mate ? { mate } : {}),
          dimension,
          stock,
          space,
          at: Date.now(),
        },
        ...rest,
      ].slice(0, 20);
    }
    return stock;
  }
  noteInspection(p: Point, dimension: string, win: BodyWindowSnapshot) {
    if (!this.state || !isChestEquipmentWindow(win)) return false;
    this.remember(p, dimension, win);
    return true;
  }
  base() {
    return this.accessible.find((x) => this.read(x.position))?.position;
  }
  inspectAt(c: Context, at: Point) {
    if (distance(c.position, at) > storageReach) return;
    const box = this.accessible.find((q) => key(q.position) === key(at));
    if (box && !this.read(box.position) && !this.checked.has(key(box.position)))
      return this.trip(c, box);
  }
  private remoteCheck(from: Point, target: Point) {
    return Math.abs(target.y - from.y) >= 8 && distance(from, target) > 16;
  }
  private stalledCheck(c: Context, p: Point) {
    return (
      this.remoteCheck(c.position, p) &&
      this.missedChecks.some(
        ({ target }) =>
          Math.abs(target.y - p.y) <= 3 && distance(target, p) <= 16,
      )
    );
  }
  // An empty supply box can be refilled by another player. Check it
  // locally on demand, without invalidating what we know about other boxes.
  restocked(c: Context) {
    const home = this.home;
    if (!home || distance(home, c.position) > 16) return;
    const next = this.accessible.find(({ position }) => {
      const record = this.snapshot(position);
      return (
        record &&
        Date.now() - record.at >= 10 * 60_000 &&
        !Object.keys(record.stock).length &&
        distance(position, home) <= 16 &&
        distance(position, c.position) <= 16 &&
        !this.stalledCheck(c, position)
      );
    });
    if (next) return this.trip(c, next);
  }
  inspect(c: Context, forExpansion = false) {
    const full = this.state?.storageMemory?.length === 20;
    const next = this.accessible.find(
      (x) =>
        !this.read(x.position) &&
        !this.checked.has(key(x.position)) &&
        !this.stalledCheck(c, x.position) &&
        (!full ||
          x.zone !== undefined ||
          forExpansion ||
          c.food < 14 ||
          ![
            "stone_pickaxe",
            "iron_pickaxe",
            "diamond_pickaxe",
            "netherite_pickaxe",
          ].some((k) => c.stock[k])),
    );
    if (next) return this.trip(c, next);
    if (
      forExpansion &&
      this.home &&
      distance(this.home, c.position) <= expansionRadius
    ) {
      const home = this.home;
      const stale = this.accessible.find(
        (x) =>
          distance(x.position, home) <= expansionRadius &&
          !!this.read(x.position) &&
          !this.fresh(x.position),
      );
      if (stale) return this.trip(c, stale);
    }
  }
  // Never infer a full workshop from a remote or evicted snapshot.
  // Check a newly placed upper box before considering another build.
  relayCapacity(
    c: Context,
    site: NonNullable<RoomState["relay"]>,
    free: Stock,
  ) {
    const loads = Object.entries(stoneReserve).filter(
      ([item, reserve]) => (free[item] ?? 0) - reserve >= 64,
    );
    if (!loads.length) return;
    const nearby = this.accessible.filter(
      (q) => distance(q.position, site.work) <= 16,
    );
    // A full memory cannot prove the capacity of more boxes than it can retain.
    if (nearby.length >= 20) return;
    const unseen = nearby.find((q) => !this.fresh(q.position));
    if (unseen) return this.trip(c, unseen);
    if (!this.fresh(site.chest)) return this.trip(c, { position: site.chest });
    const space = this.cargoSpace(site.chest, c.dimension);
    if (
      !space ||
      loads.some(
        ([name]) =>
          space[name] === undefined ||
          freesSlot(c.stock[name] ?? 0, Math.min(64, space[name] ?? 0)),
      ) ||
      Date.now() < this.expandAfter ||
      (this.state?.extraChests?.length ?? 0) >= 12 ||
      this.locations.some(
        (q) =>
          distance(q.position, site.work) <= 16 &&
          key(q.position) !== key(site.chest) &&
          !nearby.some(
            (a) =>
              a === q ||
              this.snapshot(a.position) === this.snapshot(q.position),
          ),
      )
    )
      return;
    return "full" as const;
  }
  // An inaccessible, unchecked or stale chest is not a full chest.
  // Include a partially filled stack in the available space before building.
  shortage(s: RoomState, w: World, c: Context, free: Stock) {
    const home = surfaceBase(s);
    if (
      !home ||
      this.dimension !== c.dimension ||
      Date.now() < this.expandAfter ||
      distance(home, c.position) > expansionRadius ||
      s.locks.some((k) => k === "place" || k === "open_window") ||
      (s.extraChests?.length ?? 0) >= 12 ||
      !Object.entries(homeReserve).some(([id, n]) => (free[id] ?? 0) > n) ||
      this.unload(c, free)
    )
      return;
    const nearby = this.locations.filter(
      (q) => distance(q.position, home) <= expansionRadius,
    );
    if (
      nearby.some(
        (q) =>
          !this.accessible.some(
            (a) =>
              a === q ||
              this.snapshot(a.position) === this.snapshot(q.position),
          ) ||
          !this.fresh(q.position) ||
          !["chest", "barrel"].includes(w.block(q.position) ?? ""),
      )
    )
      return;
    if (
      !nearby.length &&
      (!w.baseChests ||
        this.locations.length ||
        s.zones.some((z) => z.kind === "supply" && z.dimension === c.dimension))
    )
      return;
    return (
      nearby.find((q) => q.zone !== undefined)?.position ??
      nearby[0]?.position ??
      home
    );
  }
  placed(
    s: RoomState,
    c: Context,
    anchor: Point,
    p: Point,
    confirmed: boolean,
  ) {
    this.searchAfter = 0;
    // Allow a different wall after a failed attempt while the failed
    // position itself is still excluded by the planner.
    this.expandAfter = Date.now() + (confirmed ? 120000 : 5000);
    if (!confirmed) return;
    this.forget(key(p));
    this.checked.delete(key(p));
    this.blocked.delete(key(p));
    s.extraChests = [
      { position: p, anchor, dimension: c.dimension },
      ...(s.extraChests ?? []).filter(
        (q) => q.dimension !== c.dimension || key(q.position) !== key(p),
      ),
    ].slice(0, 12);
  }
  // Discovery and fetching use the full survey. Incidental deposits stay
  // local, including two chests at opposite edges of the same home.
  canStow(c: Context, p: Point, mining: boolean) {
    const distanceToStore = distance(c.position, p);
    if (mining) return distanceToStore <= 16;
    return (
      distanceToStore <= expansionRadius ||
      (!!this.home &&
        distance(this.home, c.position) <= expansionRadius &&
        distance(this.home, p) <= expansionRadius)
    );
  }
  stowPassing(c: Context, cargo: readonly Request[]): Trip | undefined {
    // An incidental deposit cannot justify entering a building. Check the
    // chest itself (the survey reads the block one below the supplied point).
    const inReach = (p: Point) =>
      distance(c.position, p) <= storageReach &&
      this.world?.visibleFloor?.({ ...p, y: p.y + 1 }) !== false;
    for (const request of cargo) {
      let best: Stockroom | undefined,
        rank = Infinity;
      for (const box of this.accessible) {
        const position = inReach(box.position)
          ? box.position
          : this.world?.chestMate?.(box.position);
        if (!position || (position !== box.position && !inReach(position)))
          continue;
        const snapshot = this.snapshot(box.position);
        if (!snapshot || !fitsCargo(snapshot.space, request)) continue;
        const priority = affinity(snapshot.stock, request.item);
        if (priority < rank) {
          best = { ...box, position };
          rank = priority;
        }
        if (priority === 0) break;
      }
      if (best)
        return {
          ...this.trip(c, best),
          passingStore: true,
          phase:
            request.item === "dirt"
              ? "余分な土を近くの収納に預ける"
              : "副産物を近くの収納に預ける",
          deposit: request,
        };
    }
  }
  pickSpace(
    c: Context,
    free: Stock,
    v: View,
    usable: (p: Point) => boolean,
  ): Trip | undefined {
    for (const request of pickSpaceCargo(c, free, v)) {
      const box = this.accessible.find(({ position }) => {
        const snapshot = this.snapshot(position);
        return (
          snapshot && fitsCargo(snapshot.space, request) && usable(position)
        );
      });
      if (box)
        return {
          ...this.trip(c, box),
          phase: "採掘具の製作枠を空ける・" + request.item,
          deposit: request,
          pickSpace: true,
        };
    }
  }
  // A partial seed deposit never creates a new slot for the crop.
  // Keep a spare beyond equipped items and all material reservations.
  makeRoom(
    c: Context,
    free: Stock,
    slots: number,
    purpose: NonNullable<Trip["spareGear"]> = "local",
    view?: View,
  ) {
    const local = this.accessible.filter((x) =>
      purpose === "passing"
        ? distance(c.position, x.position) <= storageReach
        : this.canStow(c, x.position, false),
    );
    const starter =
      purpose === "passing" && view
        ? Object.keys(free).find((item) => redundantTool(item, view, free))
        : undefined;
    const gear =
      starter ??
      Object.keys(free)
        .filter((k) => spareGear(k) && (free[k] ?? 0) > 1)
        .sort((a, b) => (free[b] ?? 0) - (free[a] ?? 0))[0];
    if (gear) {
      let best: Stockroom | undefined,
        rank = Infinity;
      // A completed recipe can need a new slot even after consuming
      // ingredients. Allow a known box on that trip, never a blind search.
      for (const box of purpose === "output" && !local.length
        ? this.accessible
        : local) {
        const snapshot = this.snapshot(box.position);
        // The existing bow capacity equals the number of empty slots.
        if (!snapshot || !(snapshot.space.bow ?? 0)) continue;
        const affinityRank = affinity(snapshot.stock, gear);
        if (affinityRank < rank) {
          best = box;
          rank = affinityRank;
        }
      }
      if (best)
        return {
          ...this.trip(c, best),
          spareGear: purpose,
          phase: "受け取り枠を空ける・" + gear,
          deposit: {
            item: gear,
            count: starter ? 1 : Math.min(slots, (free[gear] ?? 0) - 1),
          },
        };
    }
    if (purpose === "passing") return;
    const ordinary = this.unload(c, free, false, undefined, true);
    if (ordinary) return ordinary;
    const unknown = local.find(
      (x) => !this.snapshot(x.position) && !this.checked.has(key(x.position)),
    );
    if (unknown) return this.trip(c, unknown);
  }
  unload(
    c: Context,
    surplus: Stock,
    mining = false,
    workshop?: Point,
    requireSlot = false,
  ) {
    // refresh orders logical containers by distance. Preserve it on ties.
    for (const [item, reserve] of Object.entries(
      workshop ? mineReserve : homeReserve,
    )) {
      const surplusCount = (surplus[item] ?? 0) - reserve;
      if (surplusCount <= 0) continue;
      let best: { rank: number; storage: Stockroom; count: number } | undefined;
      for (const storage of this.accessible) {
        if (!this.canStow(c, storage.position, mining)) continue;
        if (workshop && distance(workshop, storage.position) > 16) continue;
        const snapshot = this.snapshot(storage.position);
        if (!snapshot) continue;
        const count = Math.min(
          item === "bow" ? 1 : 64,
          surplusCount,
          snapshot.space[item] ?? 0,
        );
        if (
          count <= 0 ||
          ((workshop || requireSlot) &&
            item !== "bow" &&
            !freesSlot(c.stock[item] ?? 0, count))
        )
          continue;
        const rank = affinity(snapshot.stock, item);
        if (!best || rank < best.rank) best = { rank, storage, count };
        if (rank === 0) break;
      }
      if (best)
        return {
          ...this.trip(c, best.storage),
          ...(workshop ? { mineStore: workshop } : {}),
          phase:
            (Object.hasOwn(stoneReserve, item)
              ? "余剰石材を収納・"
              : "余剰品を収納・") + item,
          deposit: { item, count: best.count },
        };
    }
  }
  stock() {
    const total: Stock = {};
    for (const { position } of this.accessible)
      for (const [name, n] of Object.entries(this.read(position) ?? {}))
        total[name] = (total[name] ?? 0) + n;
    return total;
  }
  sameContainer(a: Point, b: Point) {
    const mate = this.world?.chestMate?.(a);
    return key(a) === key(b) || (!!mate && key(mate) === key(b));
  }
  fetch(c: Context, items: readonly string[], count: number): Trip | undefined {
    for (const item of items) {
      for (const next of this.accessible) {
        const p = next.position;
        if (!this.read(p)?.[item]) continue;
        const request = { item, count };
        const trip = this.trip(c, next, request);
        const w = this.world,
          s = this.state;
        if (
          !w?.visibleFloor ||
          !s ||
          trip.op?.kind !== "open_window" ||
          w.visibleFloor({ ...p, y: p.y + 1 })
        )
          return trip;
        // Both halves share the same window and have already passed the
        // zone and failure checks in refresh. Opening either needs no walk.
        const mate = w.chestMate?.(p);
        if (
          mate &&
          distance(c.position, mate) <= storageReach &&
          w.visibleFloor({ ...mate, y: mate.y + 1 })
        )
          return this.trip(c, { ...next, position: mate }, request);
        if (s.locks.includes("move_to")) continue;
        // Leave the original target for the planner to route through its door.
        if (workshopAccess(s, w, c, trip.op)) return trip;
        for (const target of mate ? [p, mate] : [p]) {
          const stand = containerStand(s, w, c, target);
          if (stand)
            return {
              ...trip,
              storage: { ...next, position: target },
              reposition: true,
              phase: "補充する収納の脇へ移動",
              op: { kind: "move_to" as const, position: stand, range: 0.5 },
            };
        }
      }
    }
  }
  async run(
    s: RoomState,
    w: World,
    t: Trip & { relayGuard?: () => boolean },
    execute: Execute,
    current: () => boolean,
  ) {
    const {
      storage: { position: p, zone },
      op,
      take,
      deposit,
    } = t;
    const k = key(p);
    if (!op || !current() || (deposit && s.locks.includes("open_window")))
      return false;
    const from =
      op.kind === "move_to" &&
      !take &&
      !deposit &&
      !t.displayUse &&
      !this.read(p)
        ? { ...w.context().position }
        : undefined;
    const dimension = this.dimension;
    const stand =
      t.displayUse && op.kind === "open_window"
        ? key(cell(w.context().position))
        : undefined;
    // A marker or incidental deposit never justifies a detour.
    const after =
      t.displayUse || t.passingStore || t.spareGear === "passing"
        ? await execute(op, t.phase)
        : await openContainer(s, w, p, t, execute, current, () => {
            // The first open already failed. Losing control on the sidestep
            // must not restart the same sequence on the next defense wake.
            // Keep the contents and allow another chest immediately.
            if (this.state === s && this.dimension === dimension)
              this.blocked.set(
                k,
                Math.max(this.blocked.get(k) ?? 0, Date.now() + 4000),
              );
          });
    if (!current()) return false;
    if (stand && !after?.window) {
      const box = this.snapshot(p, dimension);
      if (box) {
        const missed = this.displayMisses.get(box) ?? new Set<string>();
        missed.add(stand);
        this.displayMisses.set(box, missed);
        if (t.displayUse === "marker") this.markerAfter = 0;
        else this.sampleAfter = 0;
      }
      return false;
    }
    if (!after) {
      const until = Date.now() + 60000;
      if (from && this.remoteCheck(from, p)) {
        this.missedChecks.push({ from, target: p, until, pending: true });
      } else {
        this.blocked.set(k, until);
      }
      return false;
    }
    if (op.kind === "move_to") {
      // A clear aisle is a prediction. Do not alternate between two blind
      // spots if the actual position still does not allow a withdrawal.
      if (t.reposition && w.visibleFloor) {
        const ctx = w.context();
        if (ctx.dimension !== dimension) return false;
        const mate = w.chestMate?.(p);
        const reachable = (q: Point) =>
          distance(ctx.position, q) <= storageReach &&
          w.visibleFloor?.({ ...q, y: q.y + 1 });
        if (!reachable(p) && !(mate && reachable(mate))) {
          this.blocked.set(k, Date.now() + 60000);
          return false;
        }
      }
      return true;
    }
    const window = after.window;
    if (!window) return false;
    try {
      if (
        !isChestEquipmentWindow(window) ||
        after.dimension !== this.dimension ||
        !["chest", "barrel"].includes(w.block(p) ?? "")
      ) {
        this.blocked.set(k, Date.now() + 60000);
        return false;
      }
      const update = (win: BodyWindowSnapshot) => {
        const stock = this.remember(p, after.dimension, win);
        if (zone !== undefined)
          s.chests = [
            { zone, at: Date.now(), stock },
            ...s.chests.filter((v) => v.zone !== zone),
          ];
      };
      const before = contents(window);
      update(window);
      if (
        t.displayUse &&
        (!take ||
          !before[take.item] ||
          (t.displayUse !== "marker" &&
            !canSpare(before, take.item, t.displayUse)))
      )
        return false;
      if (
        t.forestStore &&
        (s.forest?.dimension !== after.dimension ||
          key(s.forest.chest) !== k ||
          w.chestMate?.(p) ||
          reservedSite(s, after.dimension, p) ||
          !(deposit ?? take)?.item.endsWith("_log"))
      )
        return false;
      if (conflictingTransfer(deposit, take)) return false;
      if (!deposit && (!take || !before[take.item])) return true;
      if ("relay" in t && t.relayGuard && !t.relayGuard()) return false;
      const request = deposit ?? take;
      if (!request || window.selectedItem || s.locks.includes("open_window"))
        return false;
      const { item } = request;
      if (
        take?.leave !== undefined &&
        (before[item] ?? 0) < take.count + take.leave
      )
        return false;
      const count = Math.min(
        request.count,
        64,
        deposit ? capacity(window, item) : (before[item] ?? 0),
      );
      const sortingStone =
        deposit &&
        item === "cobblestone" &&
        "relay" in t &&
        "sortingAt" in t &&
        !!t.sortingAt;
      if (deposit) {
        const forest = t.forestStore;
        const relay =
          "relay" in t &&
          t.relay === s.relay &&
          s.relay?.dimension === after.dimension &&
          key(p) === key(s.relay.chest);
        const ctx = w.context();
        const limits =
          t.mineStore &&
          s.relay?.dimension === ctx.dimension &&
          key(s.relay.work) === key(t.mineStore) &&
          distance(p, t.mineStore) <= 16
            ? mineReserve
            : homeReserve;
        const free = availableStock(s, ctx, w);
        // The box or a reservation may have changed since planning.
        if (
          sortingStone &&
          (!relay || unloadStone(ctx.stock, free, count) !== count)
        )
          return false;
        const starter =
          t.spareGear === "passing" &&
          count === 1 &&
          redundantTool(item, after, free);
        if (
          (t.pickSpace
            ? count !== deposit.count ||
              !needsPickSpace(w, ctx, free, after) ||
              !pickSpaceCargo(ctx, free, after).some(
                (q) => q.item === item && q.count === count,
              )
            : t.passingStore
              ? count !== deposit.count ||
                !passingCargo(s, ctx, free, after).some(
                  (r) => r.item === item && r.count === count,
                ) ||
                after.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45)
                  .length < 34 ||
                distance(ctx.position, p) > storageReach
              : t.spareGear
                ? !spareGear(item) && !starter
                : !forest && !relay && !Object.hasOwn(limits, item)) ||
          ctx.dimension !== this.dimension ||
          (free[item] ?? 0) - count <
            (starter
              ? 0
              : t.spareGear
                ? 1
                : forest
                  ? 3
                  : relay
                    ? reserve(item, ctx.stock)
                    : (limits[item] ?? 0))
        )
          return false;
      }
      if (count <= 0) return false;
      const moved = await execute(
        {
          kind: "window_transfer",
          direction: deposit ? "inventory_to_window" : "window_to_inventory",
          item,
          count,
        },
        t.phase,
      );
      if (
        !current() ||
        moved?.window?.id !== window.id ||
        moved.dimension !== this.dimension
      ) {
        this.blocked.set(k, Date.now() + 60000);
        this.forget(k);
        this.checked.delete(k);
        return false;
      }
      const remaining = contents(moved.window);
      update(moved.window);
      if (
        sortingStone ||
        t.pickSpace ||
        (t.passingStore && (item === "raw_copper" || treeSeed(item)))
      ) {
        const used = (v: View) =>
          v.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45).length;
        if (used(moved) >= used(after)) return false;
      }
      return (
        (remaining[item] ?? 0) ===
        (before[item] ?? 0) + (deposit ? count : -count)
      );
    } finally {
      if (current()) await execute({ kind: "window_close" }, "保管庫を閉じる");
    }
  }
}

// Check the entire aisle, including the head space over the approach.
// A second chest above the target can obscure its centre at one block.
function containerStand(s: RoomState, w: World, ctx: Context, p: Point) {
  const zones = s.zones.filter((x) => x.dimension === ctx.dimension);
  const clear = (q: Point) =>
    /^(air|cave_air|torch|wall_torch)$/u.test(w.block(q) ?? "");
  const feet = Math.floor(ctx.position.y);
  const y = p.y === feet + 1 ? feet : p.y;
  const stacked = y === p.y && !clear({ ...p, y: p.y + 1 });
  const candidates: Point[] = [];
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    for (const n of [1, 2]) {
      const q = { x: p.x + n * dx, y, z: p.z + n * dz };
      const head = { ...q, y: q.y + 1 };
      if (
        !clear(q) ||
        !clear(head) ||
        offLimits(q, zones) ||
        offLimits(head, zones)
      )
        break;
      if (stacked && n === 1) continue;
      const floor = w.block({ ...q, y: q.y - 1 }) ?? "";
      if (
        !footingMaterials.includes(floor) &&
        !/^(?:grass_block|iron_block|stone_bricks|smooth_stone|deepslate|tuff|[a-z_]+_planks)$/u.test(
          floor,
        )
      )
        continue;
      const stand = { ...q, x: q.x + 0.5, z: q.z + 0.5 };
      if (distance(stand, ctx.position) > 0.9) candidates.push(stand);
    }
  }
  return candidates.sort(
    (a, b) => distance(a, ctx.position) - distance(b, ctx.position),
  )[0];
}

export async function openContainer(
  s: RoomState,
  w: World,
  p: Point,
  t: Step,
  execute: Execute,
  current: () => boolean,
  interruptedApproach?: () => void,
) {
  const { op } = t;
  if (!op || !current()) return null;
  const expected = w.block(p);
  let after = await execute(op, t.phase);
  if (!current()) return null;
  if (!after) {
    // Looking at the lower centre from the adjacent cell crosses the
    // upper block (eye 1.62 -> 1.06 at the near face). Step back along
    // a clear aisle instead. Keep the ordinary adjacent option for a
    // single chest or furnace, and attempt at most one reposition.
    if (op.kind === "open_window" && !s.locks.includes("move_to")) {
      const ctx = w.context();
      const spot = containerStand(s, w, ctx, p);
      if (spot) {
        const moved = await execute(
          { kind: "move_to", position: spot, range: 0.5 },
          "設備の脇へ回り込む",
        );
        if (!current()) {
          if (!moved) interruptedApproach?.();
          return null;
        }
        if (
          moved &&
          w.context().dimension === ctx.dimension &&
          w.block(p) === expected
        )
          after = await execute(op, t.phase);
      }
    }
  }

  return after;
}
