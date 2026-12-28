import { it, expect, vi } from "vitest";
import {
  boatTimber,
  crossing,
  moored,
  RiverTravel,
} from "../../src/control/river.js";
import { roomSchema } from "../../src/control/model.js";
import type { World } from "../../src/control/planning.js";
import { Stores } from "../../src/control/storage.js";
import type { Point } from "../../src/minecraft/survey.js";

const start = { x: 0.5, y: 70, z: 0.5 };
const op = {
  kind: "move_to" as const,
  position: { ...start, x: 24.5 },
  range: 1,
};
const state = () => roomSchema.parse({});
function reach(
  width = 20,
  change?: (p: Point) => "rough" | "bank" | "blocked" | undefined,
): World {
  const wet = (p: Point) => p.x >= 1 && p.x <= width;
  return {
    block: (p) => (p.y === 69 ? (wet(p) ? "water" : "stone") : "air"),
    riverCell: (p) => change?.(p) ?? (wet(p) ? "water" : "bank"),
    context: () => ({
      position: start,
      dimension: "overworld",
      stock: { oak_boat: 1 },
      tick: 0,
      day: 0,
      away: false,
      health: 20,
      food: 20,
      rain: false,
    }),
    boats: () => ({ riding: undefined, nearby: [] }),
    recipe: () => undefined,
  };
}
it("counts consecutive surface cells only through the observed far shore", () => {
  for (const [width, kind] of [
    [4, undefined],
    [11, undefined],
    [12, "boat"],
    [20, "boat"],
    [28, undefined],
  ] as const) {
    const w = reach(width);
    expect(crossing(w, w.context(), op, state())?.kind).toBe(kind);
  }
  const w = reach();
  expect(
    crossing(w, w.context(), { ...op, position: { ...start, z: 17 } }, state()),
  ).toBeUndefined();
});
it("checks the whole bridge, flow, headroom, prohibited water and dismount", () => {
  const plan = (w: World, s = state()) => crossing(w, w.context(), op, s)?.kind;
  expect(plan(reach(20, (p) => (p.z === -4 ? "bank" : undefined)))).toBe(
    "walk",
  );
  expect(
    plan(reach(20, (p) => (p.z === -4 && p.x !== 19 ? "bank" : undefined))),
  ).toBe("boat");
  expect(
    plan(reach(20, (p) => (p.z === 1 && p.x === 14 ? "rough" : undefined))),
  ).toBe("blocked");
  expect(plan(reach(20, (p) => (p.x === 21 ? "blocked" : undefined)))).toBe(
    "blocked",
  );
  const s = state(),
    a = { x: 7, y: 69, z: 0 };
  s.zones.push({ id: 1, dimension: "overworld", a, b: a, kind: "deny" });
  expect(plan(reach(), s)).toBe("blocked");
});
it("never adopts an unknown, distant or occupied boat", () => {
  const w = reach(),
    r = crossing(w, w.context(), op, state());
  if (r?.kind !== "boat") throw Error("Expected crossing");
  const boat = {
    id: 7,
    name: "oak_boat",
    position: { ...start, x: 2.4, y: 69.6 },
    uuid: "known",
    occupied: false,
  };
  expect(moored(r, [boat], [])).toBeUndefined();
  expect(moored(r, [{ ...boat, occupied: true }], ["known"])).toBeUndefined();
  expect(
    moored(r, [{ ...boat, position: { ...start, x: 8 } }], ["known"]),
  ).toBeUndefined();
  expect(moored(r, [boat], ["known"])).toBe(boat);
});
it("respects cancellation and locks before launching or entering water", async () => {
  const exec = vi.fn(async () => null),
    w = reach();
  for (const lock of ["use", "control", "move_to"] as const) {
    const s = state();
    s.locks.push(lock);
    expect(
      await new RiverTravel().prepare(
        s,
        w,
        new Stores(),
        op,
        exec,
        () => true,
        vi.fn(),
        () => w.context().stock,
      ),
    ).toBe(false);
  }
  expect(
    await new RiverTravel().prepare(
      state(),
      w,
      new Stores(),
      op,
      exec,
      () => false,
      vi.fn(),
      () => w.context().stock,
    ),
  ).toBe(false);
  expect(exec).not.toHaveBeenCalled();
});

it("prepares only the missing planks of one species from free materials", () => {
  const w = reach();
  w.recipe = (name, stock) => {
    if (name !== "oak_boat" && name !== "oak_planks") return;
    const hull = name === "oak_boat",
      item = hull ? "oak_planks" : "oak_log",
      count = hull ? 5 : 1;
    return {
      count: hull ? 1 : 4,
      table: hull,
      input: { [item]: count },
      missing: Math.max(0, count - (stock[item] ?? 0)),
    };
  };
  expect(boatTimber(w, { oak_log: 1, birch_planks: 4 })).toBeUndefined();
  expect(boatTimber(w, { oak_log: 1, oak_planks: 2 })).toEqual({
    item: "oak_planks",
    count: 3,
  });
});
