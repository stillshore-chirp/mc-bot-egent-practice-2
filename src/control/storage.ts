import { reserve } from "./relay.js";
import type { Point } from "../minecraft/survey.js";
import { expansionRadius } from "./storehouse.js";
import { key, storageRadius } from "../minecraft/survey.js";
import type { RoomState, Stock } from "./model.js";
import {
  allocate,
  move,
  offLimits,
  type World,
  type Context,
  type Step,
} from "./planning.js";
import type { Execute } from "./room.js";
import type { BodyWindowSnapshot } from "../minecraft/player-body-observation.js";
import { isChestEquipmentWindow } from "../player/equipment-upkeep.js";

interface Request {
  item: string;
  count: number;
}
// Only common excavation by-products stack to 64 here. Never unload ore,
// equipment, crafted blocks, or material reserved by a scheduled job.
export const stoneReserve: Readonly<Record<string, number>> = {
  cobblestone: 32,
  // An alternative input for tools and furnaces. Keep a full recipe in
  // hand even across restarts; otherwise unloading cancels every withdrawal.
  cobbled_deepslate: 8,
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
function capacity(w: BodyWindowSnapshot, item: string) {
  return w.slots
    .slice(0, w.inventoryStart)
    .reduce(
      (n, s) => n + (!s ? 64 : s.name === item ? Math.max(0, 64 - s.count) : 0),
      0,
    );
}
interface Stockroom {
  position: Point;
  zone?: number;
}
export interface Trip extends Step {
  storage: Stockroom;
  take?: Request;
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

// A short-lived inventory index, never proof of a successful withdrawal.
// Explicit supply locations take precedence over inferred base storage.
export class Stores {
  private dimension = "";
  private locations: Stockroom[] = [];
  private searchAfter = 0;
  private expandAfter = 0;
  private known = new Map<
    string,
    { stock: Stock; space: Stock; expires: number }
  >();
  private visits = new Map<string, { signature: string; delay: number }>();
  private blocked = new Map<string, number>();
  private accessible: Stockroom[] = [];
  private home: Point | undefined;
  private setup = "";
  refresh(
    s: RoomState,
    w: World,
    c: Context,
    unsafe: (p: Point) => boolean = () => false,
  ) {
    const now = Date.now();
    this.home = s.landmarks?.home ?? s.landmarks?.bed;
    const zones = s.zones.filter((z) => z.dimension === c.dimension);
    const setup = JSON.stringify(zones);
    if (this.dimension !== c.dimension || setup !== this.setup) {
      this.dimension = c.dimension;
      this.setup = setup;
      this.searchAfter = 0;
      this.known.clear();
      this.visits.clear();
      this.blocked.clear();
    }
    if (now >= this.searchAfter) {
      this.searchAfter = now + 30000;
      const configured = zones
        .filter((z) => z.kind === "supply")
        .map((z) => ({ position: z.a, zone: z.id }));
      this.locations = configured.length
        ? configured
        : (w.baseChests?.() ?? []).map((position) => ({ position }));
      for (const box of s.extraChests ?? []) {
        if (
          box.dimension !== c.dimension ||
          (configured.length &&
            !configured.some((q) => key(q.position) === key(box.anchor))) ||
          this.locations.some((q) => key(q.position) === key(box.position)) ||
          w.block(box.position) !== "chest"
        )
          continue;
        this.locations.push({ position: box.position });
      }
      const present = new Set(
        this.locations.map((store) => key(store.position)),
      );
      for (const k of this.visits.keys())
        if (!present.has(k) && this.visits.size > 48) {
          this.visits.delete(k);
          this.known.delete(k);
        }
      // Losing sight of the base on a long trip is not a change in inventory.
      for (const [k, v] of this.known)
        if (v.expires <= now) this.known.delete(k);
      for (const [k, v] of this.blocked) if (v <= now) this.blocked.delete(k);
    }
    this.accessible = s.locks.includes("open_window")
      ? []
      : this.locations
          .filter(
            ({ position: p }) =>
              !(
                s.relay?.dimension === c.dimension &&
                key(s.relay.chest) === key(p)
              ) &&
              (this.blocked.get(key(p)) ?? 0) <= now &&
              !unsafe(p) &&
              !offLimits(p, zones) &&
              distance(p, c.position) <= storageRadius &&
              ["chest", "barrel"].includes(w.block(p) ?? ""),
          )
          .sort(
            (a, b) =>
              distance(a.position, c.position) -
              distance(b.position, c.position),
          )
          .slice(0, 12);
  }
  private trip(c: Context, storage: Stockroom, take?: Request): Trip {
    const p = storage.position;
    const phase = take ? "拠点から補充・" + take.item : "拠点の在庫を確認";
    return {
      storage,
      ...(take ? { take } : {}),
      ...(distance(c.position, p) > 3.7
        ? move(p, phase + "へ")
        : {
            phase,
            op: { kind: "open_window", target: { kind: "block", position: p } },
          }),
    };
  }
  private read(p: Point) {
    const entry = this.known.get(key(p));
    return entry && entry.expires > Date.now() ? entry.stock : undefined;
  }
  cacheAt(p: Point, dimension: string) {
    return dimension === this.dimension ? this.read(p) : undefined;
  }
  cobbleSpace(p: Point, dimension: string) {
    return this.cacheAt(p, dimension)
      ? (this.known.get(key(p))?.space.cobblestone ?? 0)
      : 0;
  }
  observedEmpty(p: Point, dimension: string) {
    const stock = this.dimension === dimension ? this.read(p) : undefined;
    return stock !== undefined && Object.keys(stock).length === 0;
  }
  private remember(k: string, win: BodyWindowSnapshot, passive: boolean) {
    const stock = contents(win);
    const space = Object.fromEntries(
      Object.keys(homeReserve).map((name) => [name, capacity(win, name)]),
    );
    // Only repeated passive reads of the same inventory back off.
    // A transfer or changed contents restores the short refresh window.
    const signature = JSON.stringify(
      Object.entries(stock).sort(([a], [b]) => a.localeCompare(b)),
    );
    const last = this.visits.get(k);
    const delay =
      passive && last?.signature === signature
        ? Math.min(1800000, last.delay * 4)
        : 120000;
    this.visits.set(k, { signature, delay });
    this.known.set(k, { stock, space, expires: Date.now() + delay });
    return stock;
  }
  noteInspection(p: Point, dimension: string, win: BodyWindowSnapshot) {
    if (
      dimension !== this.dimension ||
      !isChestEquipmentWindow(win) ||
      !this.locations.some((l) => key(l.position) === key(p))
    )
      return;
    const k = key(p);
    if (win.slots.slice(0, win.inventoryStart).some(Boolean)) {
      // An equipment transfer may have changed this window. Let the
      // stock planner count it afresh, especially if it used to be empty.
      if (this.observedEmpty(p, dimension)) this.known.delete(k);
      return;
    }
    this.remember(k, win, true);
  }
  base() {
    return this.accessible.find((x) => this.read(x.position))?.position;
  }
  inspect(c: Context) {
    const next = this.accessible.find((x) => !this.read(x.position));
    if (next) return this.trip(c, next);
  }
  // An inaccessible, unchecked or stale chest is not a full chest.
  // Include a partially filled stack in the available space before building.
  shortage(s: RoomState, w: World, c: Context, free: Stock) {
    const home = s.landmarks?.home ?? s.landmarks?.bed;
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
          !this.accessible.includes(q) ||
          !this.read(q.position) ||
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
    this.known.delete(key(p));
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
  unload(c: Context, surplus: Stock, mining = false) {
    for (const storage of this.accessible) {
      if (
        !this.canStow(c, storage.position, mining) ||
        !this.read(storage.position)
      )
        continue;
      const room = this.known.get(key(storage.position))?.space;
      for (const [item, reserve] of Object.entries(homeReserve)) {
        const count = Math.min(
          64,
          (surplus[item] ?? 0) - reserve,
          room?.[item] ?? 0,
        );
        if (count <= 0) continue;
        const trip = this.trip(c, storage);
        return {
          ...trip,
          phase:
            (Object.hasOwn(stoneReserve, item)
              ? "余剰石材を収納・"
              : "余剰品を収納・") + item,
          deposit: { item, count },
        };
      }
    }
  }
  stock() {
    const total: Stock = {};
    for (const { position } of this.accessible)
      for (const [name, n] of Object.entries(this.read(position) ?? {}))
        total[name] = (total[name] ?? 0) + n;
    return total;
  }
  fetch(c: Context, items: readonly string[], count: number) {
    for (const item of items) {
      const next = this.accessible.find((x) => this.read(x.position)?.[item]);
      if (next) return this.trip(c, next, { item, count });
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
    const after = await openContainer(s, w, p, t, execute, current);
    if (!current()) return false;
    if (!after) {
      this.blocked.set(k, Date.now() + 60000);
      return false;
    }
    if (op.kind === "move_to") return true;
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
        const stock = this.remember(k, win, !take && !deposit);
        if (zone !== undefined)
          s.chests = [
            { zone, at: Date.now(), stock },
            ...s.chests.filter((v) => v.zone !== zone),
          ];
      };
      const before = contents(window);
      update(window);
      if (deposit && take) return false;
      if (!deposit && (!take || !before[take.item])) return true;
      if ("relay" in t && t.relayGuard && !t.relayGuard()) return false;
      const request = deposit ?? take;
      if (!request || window.selectedItem || s.locks.includes("open_window"))
        return false;
      const { item } = request;
      const count = Math.min(
        request.count,
        64,
        deposit ? capacity(window, item) : (before[item] ?? 0),
      );
      if (deposit) {
        const relay =
          "relay" in t &&
          t.relay === s.relay &&
          s.relay?.dimension === after.dimension &&
          key(p) === key(s.relay.chest);
        const ctx = w.context();
        const reserved = allocate(s, ctx, w).reduce(
          (sum, a) => sum + (a.reserved[item] ?? 0),
          0,
        );
        if (
          (!relay && !Object.hasOwn(homeReserve, item)) ||
          ctx.dimension !== this.dimension ||
          (ctx.stock[item] ?? 0) - reserved - count <
            (relay ? reserve(item, ctx.stock) : (homeReserve[item] ?? 0))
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
        this.known.delete(k);
        return false;
      }
      const remaining = contents(moved.window);
      update(moved.window);
      return (
        (remaining[item] ?? 0) ===
        (before[item] ?? 0) + (deposit ? count : -count)
      );
    } finally {
      if (current()) await execute({ kind: "window_close" }, "保管庫を閉じる");
    }
  }
}

export async function openContainer(
  s: RoomState,
  w: World,
  p: Point,
  t: Step,
  execute: Execute,
  current: () => boolean,
) {
  const { op } = t;
  if (!op || !current()) return null;
  const expected = w.block(p);
  let after = await execute(op, t.phase);
  if (!current()) return null;
  if (!after) {
    // The centre ray is often occluded by a workstation between us and the
    // container. Try one adjacent standing cell before marking it unavailable.
    if (op.kind === "open_window") {
      const ctx = w.context();
      const zones = s.zones.filter((x) => x.dimension === ctx.dimension);
      const candidates = [
        { ...p, x: p.x + 1 },
        { ...p, x: p.x - 1 },
        { ...p, z: p.z + 1 },
        { ...p, z: p.z - 1 },
      ].filter(
        (q) =>
          !offLimits(q, zones) &&
          ["air", "cave_air"].includes(w.block(q) ?? "") &&
          ["air", "cave_air"].includes(w.block({ ...q, y: q.y + 1 }) ?? "") &&
          /^(?:grass_block|dirt|stone|cobblestone|stone_bricks|[a-z_]+_planks)$/u.test(
            w.block({ ...q, y: q.y - 1 }) ?? "",
          ) &&
          Math.hypot(ctx.position.x - q.x - 0.5, ctx.position.z - q.z - 0.5) >
            0.9,
      );
      const spot = candidates.sort(
        (a, b) => distance(a, ctx.position) - distance(b, ctx.position),
      )[0];
      if (spot && !s.locks.includes("move_to")) {
        const moved = await execute(
          {
            kind: "move_to",
            position: { x: spot.x + 0.5, y: spot.y, z: spot.z + 0.5 },
            range: 0.5,
          },
          "設備の脇へ回り込む",
        );
        if (!current()) return null;
        if (moved && w.block(p) === expected)
          after = await execute(op, t.phase);
      }
    }
  }

  return after;
}
