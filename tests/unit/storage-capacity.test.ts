import { it, expect, vi, afterEach } from "vitest";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import type { Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import { Stores } from "../../src/control/storage.js";

afterEach(() => vi.useRealTimers());
const home = { x: 0, y: 70, z: 0 };
const box = { ...home, x: 2 };
const other = { ...home, x: 5 };
const now = () => true;
const stock = { cobblestone: 48 };
function fixture() {
  const s = roomSchema.parse({ landmarks: { home } });
  const c = {
    position: home,
    dimension: "overworld" as const,
    food: 20,
    health: 20,
    tick: 1000,
    day: 1,
    away: true,
    rain: false,
    stock,
  };
  const w = {
    context: () => c,
    block: (p: Point) => (p.x === box.x || p.x === other.x ? "chest" : "air"),
    baseChests: () => [box, other],
    recipe: () => undefined,
  };
  const stores = new Stores();
  stores.refresh(s, w, c);
  const scan = async (
    cell: { name: string; count: number } | null = { name: "stone", count: 64 },
  ) => {
    const trip = stores.inspect(c);
    if (!trip) throw Error("no trip");
    const window = {
      id: 1,
      type: "minecraft:generic_9x3",
      inventoryStart: 27,
      inventoryEnd: 63,
      selectedItem: null,
      slots: Array.from({ length: 63 }, (_, i) =>
        i === 0 ? cell : i < 27 ? { name: "stone", count: 64 } : null,
      ),
    };
    c.position = trip.storage.position;
    const actual = stores.inspect(c);
    if (!actual) throw Error("no scan");
    return stores.run(
      s,
      w,
      actual,
      async () =>
        ({
          dimension: c.dimension,
          window,
        }) as unknown as PlayerBodyObservation,
      now,
    );
  };
  return { s, w, c, scan, stores };
}
it("does not treat unknown, blocked, stale or inaccessible containers as overflow", async () => {
  vi.useFakeTimers();
  const { s, w, c, scan, stores } = fixture();
  const need = () => stores.shortage(s, w, c, stock);
  expect(need()).toBeUndefined();
  await scan();
  expect(need()).toBeUndefined();
  stores.refresh(s, w, c, (p) => p.x === other.x);
  expect(need()).toBeUndefined();
  stores.refresh(s, w, c);
  await scan();
  expect(need()).toEqual(box);
  expect(stores.shortage(s, w, c, { cobblestone: 32 })).toBeUndefined();
  s.locks = ["open_window"];
  expect(need()).toBeUndefined();
  s.locks = [];
  vi.advanceTimersByTime(120001);
  expect(need()).toBeUndefined();
  expect(stores.inspect(c)).toBeDefined();
});
it.each([null, { name: "cobblestone", count: 61 }])(
  "fills existing capacity first (%j)",
  async (cell) => {
    const { s, w, c, scan, stores } = fixture();
    await scan();
    await scan(cell);
    expect(stores.shortage(s, w, c, stock)).toBeUndefined();
    expect(stores.unload(c, stock)).toMatchObject({
      storage: { position: other },
      deposit: { item: "cobblestone", count: cell ? 3 : 16 },
    });
  },
);
it("does not turn an open failure into evidence of insufficient space", async () => {
  const { s, w, c, scan, stores } = fixture();
  await scan();
  c.position = other;
  const trip = stores.inspect(c);
  if (!trip) throw Error();
  await stores.run(s, w, trip, async () => null, now);
  stores.refresh(s, w, c);
  expect(stores.shortage(s, w, c, stock)).toBeUndefined();
});
