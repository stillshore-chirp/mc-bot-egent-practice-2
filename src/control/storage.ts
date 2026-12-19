import type { Point } from "../minecraft/survey.js";
import { key } from "../minecraft/survey.js";
import type { RoomState, Stock } from "./model.js";
import {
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
  private known = new Map<string, { stock: Stock; expires: number }>();
  private blocked = new Map<string, number>();
  private accessible: Stockroom[] = [];
  private setup = "";
  refresh(
    s: RoomState,
    w: World,
    c: Context,
    unsafe: (p: Point) => boolean = () => false,
  ) {
    const now = Date.now();
    const zones = s.zones.filter((z) => z.dimension === c.dimension);
    const setup = JSON.stringify(zones);
    if (this.dimension !== c.dimension || setup !== this.setup) {
      this.dimension = c.dimension;
      this.setup = setup;
      this.searchAfter = 0;
      this.known.clear();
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
      for (const [k, v] of this.known)
        if (v.expires <= now) this.known.delete(k);
      for (const [k, v] of this.blocked) if (v <= now) this.blocked.delete(k);
    }
    this.accessible = s.locks.includes("open_window")
      ? []
      : this.locations
          .filter(
            ({ position: p }) =>
              (this.blocked.get(key(p)) ?? 0) <= now &&
              !unsafe(p) &&
              !offLimits(p, zones) &&
              distance(p, c.position) <= 64 &&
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
  base() {
    return this.accessible.find((x) => this.read(x.position))?.position;
  }
  inspect(c: Context) {
    const next = this.accessible.find((x) => !this.read(x.position));
    if (next) return this.trip(c, next);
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
    t: Trip,
    execute: Execute,
    current: () => boolean,
  ) {
    const {
      storage: { position: p, zone },
      op,
      take,
    } = t;
    const k = key(p);
    if (!op || !current()) return false;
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
      const update = (stock: Stock) => {
        this.known.set(k, { stock, expires: Date.now() + 120000 });
        if (zone !== undefined)
          s.chests = [
            { zone, at: Date.now(), stock },
            ...s.chests.filter((v) => v.zone !== zone),
          ];
      };
      const before = contents(window);
      update(before);
      if (!take || !before[take.item]) return true;
      const item = take.item,
        count = Math.min(before[item] ?? 0, take.count, 64);
      const moved = await execute(
        {
          kind: "window_transfer",
          direction: "window_to_inventory",
          item,
          count,
        },
        t.phase,
      );
      if (!current() || moved?.window?.id !== window.id) {
        this.blocked.set(k, Date.now() + 60000);
        this.known.delete(k);
        return false;
      }
      const remaining = contents(moved.window);
      update(remaining);
      return (remaining[item] ?? 0) === (before[item] ?? 0) - count;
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
