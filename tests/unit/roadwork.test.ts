import { expect, it, vi } from "vitest";
import { compareRoad } from "../../src/control/road-review.js";
import { Roadwork } from "../../src/control/roadwork.js";
import { roomSchema } from "../../src/control/model.js";
import type { World } from "../../src/control/planning.js";
import type { Execute } from "../../src/control/room.js";
import type { Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";

function fixture() {
  const now = Date.now();
  const from = { x: 0, y: 70, z: 0 },
    to = { x: 1, y: 71, z: 0 },
    dimension = "overworld";
  const state = roomSchema.parse({});
  const c = {
    position: { x: 0.5, y: 70, z: 0.5 },
    health: 20,
    food: 20,
    stock: { cobblestone_stairs: 4 },
    dimension,
  };
  const view = { dimension, self: {}, perception: {} } as PlayerBodyObservation;
  const site = {
    busy: false,
    facing: "east",
    half: "bottom",
    shape: "straight",
  };
  const map = { top: "grass_block", edge: "air" };
  function block({ x, y, z }: Point) {
    if (x === 1 && y === 70 && z === 0) return map.top;
    if (x === 1 && y === 70 && z === 1) return map.edge;
    return y < 69 || (y === 69 && x >= 0) || (y === 70 && x >= 2)
      ? "dirt"
      : "air";
  }
  const w = {
    block,
    context: () => ({ ...c, stock: { ...c.stock } }),
    roadSite: () => site,
    recipe: () => undefined,
  } as unknown as World;
  const roads = new Roadwork();
  const inspect = () =>
    compareRoad(
      {
        from,
        to,
        forward: 10,
        reverse: 4,
        ms: 6450,
        blocks: 14,
        last: now,
        excessMs: 3200,
        kind: "step",
        witness: [],
        climbs: 10,
      },
      { block, forbidden: () => false, reserved: () => false },
    );
  const stock = () => c.stock;
  roads.consider(dimension, [inspect()]);
  const next = () => roads.next(state, w, view, stock(), Date.now());
  const action = next();
  if (!action) throw Error("no road");
  const execute: Execute = vi.fn<Execute>(
    async (op, _phase, _expected, guard) => {
      if (!guard?.()) return null;
      if (op.kind === "dig") map.top = "air";
      if (op.kind === "place") {
        map.top = op.item;
        c.stock.cobblestone_stairs--;
      }
      return view;
    },
  );
  const run = (dispatch = execute, current = () => true) =>
    roads.run(action, state, w, stock, dispatch, current);
  return { c, map, view, state, site, execute, run, inspect, next, action };
}
it("recesses a stair at the crest, charges one item and never repeats the cut", async () => {
  const a = fixture();
  expect(a.action.road.work.kind).toBe("crest");
  expect(await a.run()).toBe(true);
  expect(a.execute).toHaveBeenCalledTimes(2);
  expect(a.c.stock.cobblestone_stairs).toBe(3);
  expect(a.inspect().proposal).toBeNull();
  expect(a.next()).toBeUndefined();
});
it("rejects a changed site, occupancy, a protected area, a spent reserve and a changed stance before the first cut", async () => {
  for (const change of [
    (a: ReturnType<typeof fixture>) => {
      a.site.busy = true;
    },
    (a: ReturnType<typeof fixture>) => {
      a.c.position.z += 0.8;
    },
    (a: ReturnType<typeof fixture>) => {
      a.map.edge = "farmland";
    },
    (a: ReturnType<typeof fixture>) => {
      a.map.edge = "chest";
    },
    (a: ReturnType<typeof fixture>) => {
      a.map.edge = "water";
    },
    (a: ReturnType<typeof fixture>) => {
      a.c.stock.cobblestone_stairs = 0;
    },
    (a: ReturnType<typeof fixture>) => {
      a.state.locks.push("place");
    },
    (a: ReturnType<typeof fixture>) => {
      a.state.mode = "pause";
    },
  ]) {
    const a = fixture();
    change(a);
    expect(await a.run()).toBe(false);
    expect(a.execute).not.toHaveBeenCalled();
  }
});
it("stops after the first cut when a threat enters or the session changes and leaves a supported passage", async () => {
  for (const attack of [true, false]) {
    const a = fixture();
    let current = true;
    expect(
      await a.run(
        async (...args) => {
          const view = await a.execute(...args);
          if (attack) a.site.busy = true;
          else current = false;
          return view;
        },
        () => current,
      ),
    ).toBe(false);
    expect(a.execute).toHaveBeenCalledTimes(1);
    expect(a.map.top).toBe("air");
    expect(a.inspect().present).toBeNull();
    expect(a.next()).toBeUndefined();
  }
});
it("requires the actual direction, shape and inventory change before reporting construction", async () => {
  for (const fault of ["facing", "half", "shape", "item"]) {
    const a = fixture();
    if (fault === "facing") a.site.facing = "north";
    if (fault === "shape") a.site.shape = "outer_left";
    if (fault === "half") a.site.half = "top";
    expect(
      await a.run(async (...args) => {
        const view = await a.execute(...args);
        if (args[0].kind === "place" && fault === "item")
          a.c.stock.cobblestone_stairs++;
        return view;
      }),
    ).toBe(false);
  }
});

it("waits for the slot update after the block without placing twice", async () => {
  const a = fixture();
  expect(
    await a.run(async (...args) => {
      const view = await a.execute(...args);
      if (args[0].kind === "place") {
        a.c.stock.cobblestone_stairs++;
        setTimeout(() => {
          a.c.stock.cobblestone_stairs--;
        }, 60);
      }
      return view;
    }),
  ).toBe(true);
  expect(a.execute).toHaveBeenCalledTimes(2);
});
