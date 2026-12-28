import { expect, it } from "vitest";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { roomSchema, type Stock } from "../../src/control/model.js";
import { Stores } from "../../src/control/storage.js";
import type { World } from "../../src/control/planning.js";
import { breed, newborn, selectPair } from "../../src/control/breeding.js";
const p = { x: 1, y: 70, z: 1 };
function adult(id: number, name = "cow") {
  return {
    id,
    name,
    position: { ...p, x: id },
    uuid: "animal-" + String(id),
    height: 1.4,
    close: true,
    kept: false,
    age: "adult" as const,
    value: "",
  };
}
function calf(id: number) {
  return { ...adult(id), age: "young" as const };
}
function ranch(kind = "cow") {
  const s = roomSchema.parse({});
  const animals: (ReturnType<typeof adult> | ReturnType<typeof calf>)[] = [
    adult(1, kind),
    adult(2, kind),
  ];
  const herd = { danger: false, animals };
  const w: World = {
    block: (q) => (q.y === 69 ? "grass_block" : "air"),
    recipe: () => undefined,
    herd: () => herd,
    context: () => ({
      dimension: "overworld",
      stock: {},
      tick: 0,
      day: 0,
      rain: false,
      health: 20,
      food: 20,
      position: p,
      away: false,
    }),
  };
  const decide = (stock: Stock = { bread: 10, wheat: 8 }) => {
    const v = {
      self: {},
      perception: {
        entities: animals.map((a) => ({
          animal: a,
          name: a.name,
          distance: 2,
        })),
      },
    } as unknown as PlayerBodyObservation;
    return selectPair(s, w, w.context(), v, stock, new Stores(), Date.now())
      ?.pair;
  };
  return { s, w, animals, herd, decide };
}
it.each([
  ["cow", "wheat", 8],
  ["sheep", "wheat", 8],
  ["chicken", "wheat_seeds", 10],
  ["pig", "carrot", 5],
] as const)("feeds two %s adults only from a surplus", (name, item, count) => {
  const { decide } = ranch(name);
  expect(decide({ bread: 8, [item]: count })).toMatchObject({
    kind: name,
    item,
  });
  expect(decide({ bread: 8, [item]: count - 1 })).toBeUndefined();
  expect(decide({ [item]: count })).toBeUndefined();
});
it("rejects singles, mixed pairs, young, protected, crowded and threatened animals", () => {
  const { decide, animals, herd, w, s } = ranch();
  animals.pop();
  expect(decide()).toBeUndefined();
  animals.push(adult(2, "sheep"));
  expect(decide()).toBeUndefined();
  animals[1] = calf(2);
  expect(decide()).toBeUndefined();
  animals[1] = { ...adult(2), kept: true };
  expect(decide()).toBeUndefined();
  animals[1] = adult(2);
  herd.danger = true;
  expect(decide()).toBeUndefined();
  herd.danger = false;
  s.zones.push({ a: p, b: p, dimension: "overworld", kind: "protect", id: 1 });
  expect(decide()).toBeUndefined();
  s.zones = [];
  const before = w.block;
  w.block = (q) =>
    q.x >= 1 && q.x <= 2 && q.z === 1 ? before(q) : "oak_fence";
  expect(decide()).toBeUndefined();
  w.block = before;
  animals.push(...[3, 4, 5, 6].map(calf));
  expect(decide()).toBeUndefined();
});
it("does not count a known calf moving into range, multiple candidates or a missing parent", () => {
  const { herd, animals, decide } = ranch();
  const pair = decide();
  if (!pair) throw Error("Expected a pair");
  const known = new Set(["animal-3"]);
  animals.push(calf(3));
  expect(newborn(herd, pair, known)).toBe(false);
  animals.push({ ...calf(4), position: p });
  expect(newborn(herd, pair, known)).toBe(true);
  animals.push({ ...calf(5), position: p });
  expect(newborn(herd, pair, known)).toBe(false);
  animals.pop();
  animals.shift();
  expect(newborn(herd, pair, known)).toBe(false);
});
it("only resumes the same unfinished pair and defers new attempts after a missed or confirmed birth", () => {
  const { s, animals, decide } = ranch();
  const pair = decide();
  if (!pair) throw Error("Expected a pair");
  s.breeding = {
    ...pair,
    dimension: "overworld",
    fed: 1,
    result: "attempt",
    at: Date.now(),
  };
  expect(decide({ wheat: 7, bread: 8 })).toMatchObject(pair);
  animals[0] = adult(3);
  expect(decide()).toBeUndefined();
  animals[0] = adult(1);
  s.breeding.at -= 25000;
  expect(decide()).toBeUndefined();
  s.breeding.result = "unknown";
  expect(decide()).toBeUndefined();
  s.breeding.result = "born";
  expect(decide()).toBeUndefined();
});

it.each(["unchanged", "danger"])(
  "stops after one interaction when the result is %s",
  async (reason) => {
    const { s, w, herd, decide } = ranch();
    const pair = decide();
    if (!pair) throw Error("Expected pair");
    let used = 0;
    const stock = { bread: 10, wheat: 8 };
    const context = w.context();
    w.context = () => ({ ...context, stock });
    const result = await breed(
      s,
      w,
      new Stores(),
      pair,
      async (op) => {
        if (op.kind === "use") {
          used++;
          if (reason === "danger") {
            stock.wheat--;
            herd.danger = true;
          }
        }
        return {
          dimension: context.dimension,
          self: {
            equipment: { hand: { name: "wheat" } },
            inventory: [{ slot: 10, name: "wheat", count: stock.wheat }],
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
      () => stock,
    );
    expect(result).toBe(false);
    expect(used).toBe(1);
    expect(s.breeding?.result).toBe(
      reason === "danger" ? "attempt" : "unknown",
    );
    expect(s.breeding?.fed).toBe(reason === "danger" ? 1 : 0);
    expect(decide()).toBeUndefined();
  },
);
