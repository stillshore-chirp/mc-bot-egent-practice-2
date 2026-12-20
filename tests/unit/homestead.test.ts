import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { afterEach, expect, it, vi } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { roomSchema, type Stock } from "../../src/control/model.js";
import { findBreach } from "../../src/control/repair.js";
import { offset } from "../../src/control/homestead.js";
import { CompanionStore } from "../../src/player/store.js";
import type { CompanionAgent } from "../../src/player/agent.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import { watchBlasts, type Blast } from "../../src/minecraft/blast-observer.js";
import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";

const origin = { x: 0, y: 64, z: 0 };
const floor = offset(origin, 2, -1);
const wall = offset(floor);
const view = {
  dimension: "overworld",
  self: { equipment: {}, inventory: [] },
  perception: { entities: [], blocks: [], placementCandidates: [] },
} as unknown as PlayerBodyObservation;
const visible = (p: Point) =>
  ({
    ...view,
    perception: {
      ...view.perception,
      blocks: [{ name: "birch_planks", position: p, distance: 3 }],
    },
  }) as unknown as PlayerBodyObservation;
const stores: CompanionStore[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const s of stores.splice(0)) s.close();
});
function fixture() {
  const store = CompanionStore.open(":memory:");
  stores.push(store);
  const state = roomSchema.parse({ landmarks: { home: origin } });
  store.writeRoom(state);
  const blocks = new Map<string, string>();
  const put = (p: Point, n: string) => blocks.set(key(p), n);
  const stock: Stock = { dirt: 2, birch_planks: 3 };
  const c = {
    dimension: "overworld" as const,
    day: 1,
    tick: 200,
    food: 20,
    health: 20,
    away: true,
    position: origin,
    rain: false,
    stock,
  };
  const w = {
    block: (p: Point) => blocks.get(key(p)) ?? "air",
    context: () => c,
    safeApproach: () => true,
    recipe: () => undefined,
  };
  const agent = {
    consult: vi.fn<CompanionAgent["consult"]>(),
    status: vi.fn<CompanionAgent["status"]>(),
  };
  const open = (chests?: Point[]) =>
    new ControlRoom(
      store,
      chests ? { ...w, baseChests: () => chests } : w,
      agent,
    );
  const event: Blast = {
    center: floor,
    at: Date.now() - 15000,
    dimension: c.dimension,
    cells: [
      { position: wall, item: "birch_planks" },
      { position: floor, item: "grass_block" },
    ],
  };
  put(offset(floor, 0, -1), "dirt");
  return { open, store, c, stock, state, w, event, put, blocks };
}

it.each([true, false])(
  "correlates a nearby creeper with a blast and losses in either packet order (%s)",
  (before) => {
    vi.useFakeTimers();
    const bot = Object.assign(new EventEmitter(), {
      _client: new EventEmitter(),
      game: { dimension: "overworld" },
      entities: {},
    });
    const report = vi.fn();
    watchBlasts(bot as unknown as Bot, report);
    const gone = (name: string) =>
      bot.emit("entityGone", { name, position: new Vec3(2, 64, 0) });
    const change = () =>
      bot.emit(
        "blockUpdate",
        { position: new Vec3(2, 63, 0), name: "dirt", boundingBox: "block" },
        { name: "air" },
      );
    const explosion = () => bot._client.emit("explosion", { center: wall });
    change();
    explosion();
    vi.advanceTimersByTime(2000);
    expect(report).not.toHaveBeenCalled();
    if (before) {
      gone("creeper");
      change();
    }
    explosion();
    if (!before) {
      gone("creeper");
      change();
    }
    vi.advanceTimersByTime(2000);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ cells: [{ position: floor, item: "dirt" }] }),
    );
    gone("tnt");
    gone("creeper");
    change();
    explosion();
    vi.advanceTimersByTime(2000);
    gone("creeper");
    change();
    explosion();
    bot.emit("respawn");
    vi.advanceTimersByTime(2000);
    expect(report).toHaveBeenCalledTimes(1);
  },
);

it("repairs actual losses bottom-up across restart, but never counts a packet alone as a repair", async () => {
  const { open, event, put, store } = fixture();
  const room = open();
  room.noteBlast(event);
  room.noteBlast(event);
  const saved = () => roomSchema.parse(store.readRoom()).repairs;
  expect(saved()).toHaveLength(2);
  const attempt = async (change: boolean) => {
    const r = open();
    const a = r.provision(view, () => false);
    if (!a) throw Error();
    await r.supply(
      a,
      async (op) => {
        if (change && op.kind === "place") put(op.position, op.item);
        return view;
      },
      () => true,
    );
    return a.op;
  };
  expect(await attempt(false)).toMatchObject({
    kind: "place",
    position: floor,
    item: "dirt",
  });
  expect(saved()).toHaveLength(2);
  expect(await attempt(true)).toMatchObject({ position: floor });
  expect(saved()).toHaveLength(1);
  expect(await attempt(true)).toMatchObject({
    position: wall,
    item: "birch_planks",
  });
  expect(saved()).toHaveLength(0);
});
it("checks risk, occupation, changed blocks, disabled controls and reservations before a repair", async () => {
  const { open, event, put, store, state, w } = fixture();
  const r = open();
  r.noteBlast({
    ...event,
    cells: [
      ...event.cells,
      { position: offset(origin, 90), item: "dirt" },
      { position: offset(origin, 3), item: "chest" },
    ],
  });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(2);
  const next = (room = r) => room.provision(view, () => false);
  const pending = next();
  if (!pending) throw Error();
  put(floor, "water");
  const execute = vi.fn();
  await r.supply(pending, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  put(floor, "air");
  expect(open().provision(view, () => true)?.op?.kind).not.toBe("place");
  const occupied = {
    ...view,
    perception: { ...view.perception, entities: [{ position: floor }] },
  } as unknown as PlayerBodyObservation;
  expect(open().provision(occupied, () => false)?.op?.kind).not.toBe("place");
  const plan = roomSchema.parse(store.readRoom());
  w.safeApproach = () => false;
  expect(next(open())?.op?.kind).not.toBe("place");
  w.safeApproach = () => true;
  plan.locks = ["place"];
  store.writeRoom(plan);
  expect(next(open())?.op?.kind).not.toBe("place");
  plan.locks = [];
  plan.zones = [
    { kind: "protect", a: floor, b: wall, dimension: "overworld", id: 1 },
  ];
  store.writeRoom(plan);
  expect(next(open())?.op?.kind).not.toBe("place");
  store.writeRoom(state);
  const clean = open();
  clean.noteBlast({ ...event, dimension: "the_nether" });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(0);
  store.stop();
  clean.noteBlast(event);
  expect(next(clean)).toBeUndefined();
});
it("does not fill a path, an isolated hole or a doorway, and recognises a collapsed sill with a damaged rim", () => {
  const { state, c, w, put } = fixture();
  const cap = offset(floor, 0, 3);
  put(cap, "birch_planks");
  const test = () => findBreach(state, w, c, visible(cap));
  expect(test()).toBe(0);
  for (const side of [-1, 1]) {
    put(offset(floor, side, 0), "grass_block");
    for (const y of [1, 2]) put(offset(floor, side, y), "birch_planks");
    put(offset(floor, side, 0, 1), "dirt");
  }
  put(offset(floor, 0, -1, 1), "dirt");
  put(offset(floor, 0, 0, 2), "dirt");
  put(floor, "dirt_path");
  expect(test()).toBe(0);
  put(floor, "air");
  expect(test()).toBe(4);
  expect(test()).toBe(0);
  expect(state.repairs.map((r) => r.item)).toEqual([
    "dirt",
    "dirt",
    "birch_planks",
    "birch_planks",
  ]);
});
it("inspects storage for the exact missing material and withdraws only the repair quantity", async () => {
  const { open, event, put, stock } = fixture();
  const chest = offset(origin, -2, 0);
  put(chest, "chest");
  stock.dirt = 0;
  const room = open([chest]);
  room.noteBlast(event);
  const next = () => room.provision(view, () => false);
  const ops: PlayerOperation[] = [];
  let stored = 18;
  for (let i = 0; i < 2; i++) {
    const a = next();
    if (!a) throw Error();
    await room.supply(
      a,
      async (op) => {
        ops.push(op);
        if (op.kind === "window_transfer") {
          stock.dirt = op.count;
          stored -= op.count;
        }
        return {
          ...view,
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            slots: Array.from({ length: 63 }, (_, i) =>
              i === 0 ? { name: "dirt", count: stored } : null,
            ),
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
  }
  expect(ops).toContainEqual(
    expect.objectContaining({
      kind: "window_transfer",
      item: "dirt",
      count: 1,
    }),
  );
  expect(next()?.op).toMatchObject({
    kind: "place",
    position: floor,
    item: "dirt",
  });
});
