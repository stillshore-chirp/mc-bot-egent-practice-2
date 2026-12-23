import { expect, it, vi } from "vitest";
import { compareRoad } from "../../src/control/road-review.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import { Roadwork } from "../../src/control/roadwork.js";
import { roomSchema } from "../../src/control/model.js";
import type { World } from "../../src/control/planning.js";
import type { Execute } from "../../src/control/room.js";
import type { Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";

function fixture(extend = false) {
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
  const map = {
    top: "grass_block",
    edge: "air",
    landing: "grass_block",
    over: "air",
    outside: "dirt",
  };
  function block({ x, y, z }: Point) {
    if (x === 1 && y === 70 && z === 0) return map.top;
    if (extend) {
      if (x === 2 && y === 71 && z === 0) return "cobblestone_stairs";
      if (x === 1 && z === -1 && y === 71) return map.landing;
      if (x === 1 && z === -1 && y === 72) return map.over;
      if (x === 1 && z === -2 && y === 71) return map.outside;
      if (x === 1 && z === -1 && y === 70) return "dirt";
      if (x === 2 && z === -1 && y === 71) return "grass_block";
    }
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
  const provision = new Provisioner();
  const roads = provision.roads;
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
      {
        block,
        stair: () => site,
        forbidden: () => false,
        reserved: () => false,
      },
    );
  const stock = () => c.stock;
  roads.consider(dimension, [inspect()]);
  const next = () => roads.next(state, w, view, stock(), Date.now());
  const action = next();
  if (!action) throw Error("no road");
  const execute: Execute = vi.fn<Execute>(
    async (op, _phase, _expected, guard) => {
      if (!guard?.()) return null;
      if (op.kind === "dig") {
        if (op.position.z === -1) map.landing = "air";
        else map.top = "air";
      }
      if (op.kind === "place") {
        map.top = op.item;
        c.stock.cobblestone_stairs--;
      }
      return view;
    },
  );
  const run = (dispatch = execute, current = () => true) =>
    roads.run(action, state, w, stock, dispatch, current);
  return {
    c,
    map,
    view,
    state,
    site,
    execute,
    run,
    inspect,
    next,
    action,
    w,
    roads,
    provision,
    stock,
  };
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

function journey(extend = false) {
  const a = fixture(extend);
  let needed = true,
    active = true;
  const goal = {
    kind: "move_to" as const,
    position: { x: 6.5, y: 71, z: 0.5 },
    range: 1,
  };
  const start = () =>
    a.roads.trip(
      a.state,
      a.w,
      a.view,
      a.stock(),
      Date.now(),
      goal,
      () => needed,
    );
  const run = async (
    effect: (kind: string) => void = () => undefined,
    arrive = true,
  ) => {
    const maintenance = start();
    if (!maintenance) throw Error("missing trip");
    const moves: string[] = [];
    const ok = await a.provision.run(
      {
        op: goal,
        phase: "帰宅",
        survey: { x: 6, y: 71, z: 0 },
        returning: true,
        maintenance,
      },
      a.state,
      a.w,
      new Stores(),
      async (...args) => {
        const [op] = args;
        moves.push(op === goal ? "original" : op.kind);
        if (op.kind === "move_to") {
          if (op !== goal || arrive) a.c.position = { ...op.position };
          effect(op.kind);
          return a.view;
        }
        const observed = await a.execute(...args);
        effect(op.kind);
        return observed;
      },
      () => active,
    );
    return { moves, ok, report: maintenance.report };
  };
  return {
    ...a,
    goal,
    start,
    travel: run,
    stop: () => {
      active = false;
    },
    cancel: () => {
      needed = false;
    },
  };
}
it("preserves the original destination across an approach and a new survey, and observes arrival separately", async () => {
  const a = journey();
  a.c.position.x -= 3;
  const t = await a.travel((kind) => {
    if (kind === "move_to") a.roads.consider(a.c.dimension, []);
  });
  expect(t.moves).toEqual(["move_to", "dig", "place", "original"]);
  expect(t.report).toMatchObject({
    built: true,
    result: "arrived",
    destination: a.goal.position,
  });
  expect(t.ok).toBe(true);
  expect(a.start()).toBeUndefined();
  const b = journey();
  const miss = await b.travel(undefined, false);
  expect(miss.ok).toBe(false);
  expect(miss.report).toMatchObject({ built: true, result: "missed" });
});
it("drops stale intentions, aborts interrupted construction and never replays roadwork on boot", async () => {
  for (const effect of [
    "stop",
    "new goal",
    "busy",
    "mode",
    "dimension",
    "damaged",
    "placement",
    "lock",
    "changed",
  ]) {
    const a = journey();
    const result = await a.travel((kind) => {
      if (kind !== "dig") return;
      switch (effect) {
        case "stop":
          a.stop();
          break;
        case "new goal":
          a.cancel();
          break;
        case "busy":
          a.site.busy = true;
          break;
        case "mode":
          a.state.mode = "pause";
          break;
        case "dimension":
          a.c.dimension = "the_end";
          break;
        case "damaged":
          a.c.health = 5;
          break;
        case "placement":
          a.map.top = "water";
          break;
        case "lock":
          a.state.locks.push("move_to");
          break;
        case "changed":
          a.goal.position.x += 1;
          break;
      }
    });
    expect(result.moves, effect).toEqual(["dig"]);
    expect(result.ok).toBeFalsy();
    expect(a.start()).toBeUndefined();
    expect(
      new Roadwork().next(a.state, a.w, a.view, a.stock(), Date.now()),
    ).toBeUndefined();
  }
});
it("does not resume after danger arrives during placement or when the saved intention expires", async () => {
  const a = journey();
  const t = await a.travel((k) => {
    if (k === "place") a.c.food = 1;
  });
  expect(t.moves).toEqual(["dig", "place"]);
  expect(t.report.result).toBe("danger");
  const b = journey();
  const trip = b.start();
  if (!trip) throw Error("missing trip");
  trip.until = Date.now() - 1;
  expect(
    await b.roads.interrupt(
      trip,
      b.goal,
      b.state,
      b.w,
      b.stock,
      b.execute,
      () => true,
    ),
  ).toBe(false);
  expect(trip.report.result).toBe("expired");
  expect(b.execute).not.toHaveBeenCalled();
});
it("ignores construction behind us, off the route, at the destination or on a retreat downhill", () => {
  for (const [x, y, z] of [
    [-1, 70, 0],
    [0, 70, 1],
    [1, 71, 0],
    [6, 70, 0],
  ] as const) {
    const a = journey();
    Object.assign(a.goal.position, { x: x + 0.5, y, z: z + 0.5 });
    expect(a.start()).toBeUndefined();
  }
  const a = journey();
  a.c.position.z += 7;
  expect(a.start()).toBeUndefined();
});

it("opens the escape before the lower tread, and checks neighbors and orientation again at dispatch", async () => {
  const a = fixture(true);
  expect(a.inspect().proposal?.costMs).toBe(2350);
  expect(await a.run()).toBe(true);
  expect(a.map).toMatchObject({ landing: "air", top: "cobblestone_stairs" });
  expect(a.execute).toHaveBeenCalledTimes(3);
  for (const obstruction of ["water", "torch", "barrel", "sand"]) {
    const b = fixture(true);
    b.map.over = obstruction;
    expect(b.inspect().proposal).toBeNull();
    expect(await b.run()).toBe(false);
    expect(b.execute).not.toHaveBeenCalled();
  }
  const changed = fixture(true);
  changed.site.facing = "south";
  expect(changed.inspect().proposal).toBeNull();
  const water = fixture(true);
  water.map.outside = "water";
  expect(water.inspect().proposal).toBeNull();
  const c = fixture(true);
  expect(
    await c.run(async (...args) => {
      const result = await c.execute(...args);
      c.map.landing = "grass_block";
      return result;
    }),
  ).toBe(false);
  expect(c.execute).toHaveBeenCalledTimes(1);
  expect(c.map.top).toBe("grass_block");
});

it("approaches before clearing the escape and validates it before cutting the tread", async () => {
  const a = journey(true);
  a.c.position.x -= 3;
  const t = await a.travel();
  expect(t.moves).toEqual(["move_to", "dig", "dig", "place", "original"]);
  expect(t.report).toMatchObject({ built: true, result: "arrived" });
});
it("waits for a real landing after an early move acknowledgement, with no second approach", async () => {
  const a = journey(true);
  a.c.position.x -= 2;
  let lifted = false;
  const result = await a.travel((kind) => {
    if (kind !== "move_to" || lifted) return;
    lifted = true;
    a.c.position.y += 0.24;
    setTimeout(() => {
      a.c.position.y = 70;
    }, 70);
  });
  expect(result.moves).toEqual(["move_to", "dig", "dig", "place", "original"]);
  expect(result.ok).toBe(true);
});
it("recognizes a bent return only after repeated uphill passages between the same endpoints", () => {
  const a = journey();
  a.c.position = { x: -3.5, y: 67, z: -8.5 };
  const witness = {
    start: { x: -4, y: 67, z: -9 },
    end: { x: 5, y: 71, z: 0 },
  };
  const other = { ...witness, end: { x: 5, y: 71, z: -8 } };
  const review = a.inspect();
  for (const journeys of [[], [witness], [witness, other], [other, other]]) {
    a.roads.consider(a.c.dimension, [{ ...review, journeys }]);
    expect(a.start()).toBeUndefined();
  }
  a.roads.consider(a.c.dimension, [
    { ...review, journeys: [witness, witness] },
  ]);
  expect(a.start()?.step.op.kind).toBe("move_to");
  a.c.position.z += 3;
  expect(a.start()).toBeUndefined();
});

it("uses the visible side of the crest and keeps the original exit intact if neither side works", async () => {
  for (const blocked of ["clear", "hidden", "water", "occupied"]) {
    const a = fixture(true);
    const original = a.w.block;
    let side = "grass_block";
    a.w.block = (p) => {
      if (p.z === 1 && p.x === 1 && p.y === 71) return side;
      if (p.z === 1 && p.x === 1 && p.y === 70)
        return blocked === "water" ? "water" : "dirt";
      if (p.z === 1 && p.x === 2 && p.y === 71) return "grass_block";
      return original(p);
    };
    a.w.visibleFloor = (p) => p.z === 1 && p.y === 72 && blocked !== "hidden";
    a.w.roadSite = (p) => ({
      ...a.site,
      busy: blocked === "occupied" && p.z === 1,
    });
    const ok = await a.run(async (...args) => {
      const [op, , , check] = args;
      if (op.kind === "dig" && op.position.z !== 0) {
        expect(op.position.z).toBe(1);
        expect(check?.()).toBe(true);
        side = "air";
        return a.view;
      }
      return a.execute(...args);
    });
    expect(ok).toBe(blocked === "clear");
    expect(a.map.landing).toBe("grass_block");
    expect(a.map.top).toBe(ok ? "cobblestone_stairs" : "grass_block");
    expect(side).toBe(ok ? "air" : "grass_block");
  }
});
