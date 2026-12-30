import {
  workshopAccess,
  workshopButton,
  workshopExit,
} from "../../src/control/workshop-access.js";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { randomUUID } from "node:crypto";
import { it, expect, vi } from "vitest";
import { recordWork } from "../../src/control/provision-policy.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { step as missionStep } from "../../src/control/planning.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

it("checks protected zones, nearby pens and uninspected storage before treating animals as wild", async () => {
  const { room, send, blocks } = setup();
  const inspect = () => room.animalContext(origin, "overworld");
  expect(inspect()).toEqual({ managed: false, stores: "empty" });
  blocks.set(key(target), "oak_fence_gate");
  expect(inspect().managed).toBe(true);
  blocks.clear();
  blocks.set(key({ ...origin, x: 8 }), "chest");
  await send({
    op: "zone",
    zone: { kind: "supply", a: { ...origin, x: 8 }, b: { ...origin, x: 8 } },
  });
  expect(inspect().stores).toBe("unchecked");
  await send({ op: "zone", zone: { kind: "protect", a: origin, b: target } });
  expect(inspect().managed).toBe(true);
});

it("establishes the first workshop after crafting wooden tools without a chest or bed", () => {
  const { store, world, agent, state, blocks } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const stock: Record<string, number> = {
    wooden_pickaxe: 1,
    wooden_axe: 1,
    wooden_hoe: 1,
    wooden_shovel: 1,
    wooden_sword: 1,
    oak_log: 2,
    oak_planks: 3,
    stick: 3,
  };
  const w = {
    ...world,
    block: (p: Point) => (p.y === 69 ? "grass_block" : world.block(p)),
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
    safeApproach: () => true,
    craftingTables: () => [target],
    baseChests: () => [] as Point[],
  };
  blocks.set(key(target), "crafting_table");
  const s = state();
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false)?.op;
  };
  expect(next()).toMatchObject({ kind: "craft", item: "oak_planks" });
  stock.oak_log = 0;
  stock.oak_planks = 11;
  expect(next()).toMatchObject({ kind: "craft", item: "chest" });
  stock.oak_planks = 3;
  stock.chest = 1;
  const chest = next();
  expect(chest).toMatchObject({ kind: "place", item: "chest" });
  if (chest?.kind !== "place") throw Error();
  expect(chest.position).not.toEqual(target);
  for (const z of [-1, 0, 1])
    for (const x of [1, 2, 3])
      blocks.set(key({ ...target, x, z, y: 71 }), "stone");
  expect(next()?.kind).toBe("move_to");
  blocks.clear();
  blocks.set(key(target), "crafting_table");
  s.locks = ["place"];
  expect(next()?.kind).toBe("move_to");
  s.locks.push("move_to");
  expect(next()).toBeUndefined();
  s.locks = [];
  s.landmarks = { bed: { ...origin, z: 3 } };
  expect(next()?.kind).toBe("move_to");
  delete s.landmarks;
  stock.chest = 0;
  expect(next()?.kind).toBe("move_to");
  expect(state().landmarks?.home).toBeUndefined();
});

it("uses shears for missing bed wool and requires an actual pickup", async () => {
  const { world, add, room, state, blocks } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const stock: Record<string, number> = {
    oak_planks: 3,
    white_wool: 2,
    iron_ingot: 2,
  };
  const sheep = {
    id: 17,
    uuid: "sheep-a",
    name: "sheep",
    height: 1.4,
    age: "adult" as const,
    kept: false,
    close: true,
    value: "",
    position: target,
    fleece: { item: "white_wool", sheared: false },
  };
  const animals = [
    { ...sheep, id: 13, age: "young" as const },
    { ...sheep, id: 14, fleece: { item: "red_wool", sheared: false } },
    { ...sheep, id: 15, fleece: { item: "white_wool", sheared: true } },
    { ...sheep, id: 16, kept: true },
    sheep,
  ];
  const w = {
    ...world,
    herd: () => ({ animals, danger: false }),
    recipe: survey.recipe.bind(survey),
  };
  await add({ kind: "supply", item: "white_bed", count: 1 });
  const job = room.ready();
  if (!job) throw Error();
  const next = (v = view) =>
    missionStep(state(), job, v, w, { ...world.context(), stock });
  expect(next().op).toMatchObject({ kind: "craft", item: "shears" });
  stock.shears = 1;
  delete stock.iron_ingot;
  sheep.close = false;
  expect(next().op).toMatchObject({ kind: "move_to" });
  sheep.close = true;
  expect(next().op).toMatchObject({ kind: "equip", item: "shears" });
  const held = {
    ...view,
    self: { ...view.self, equipment: { hand: { name: "shears" } } },
  } as unknown as PlayerBodyObservation;
  expect(next(held).op?.kind).toBe("look");
  const seen = {
    ...held,
    perception: { ...held.perception, entities: [sheep] },
  } as unknown as PlayerBodyObservation;
  expect(next(seen).op).toMatchObject({
    kind: "use",
    target: { kind: "entity", entityId: 17 },
  });
  sheep.fleece.sheared = true;
  expect(next(seen).op).toBeUndefined();
  expect(next(seen).done).not.toBe(true);
  const nearbyDroppedItems = {
    entities: [{ id: 31, droppedItem: { name: "white_wool" } }],
  };
  expect(
    next({
      ...seen,
      perception: { ...seen.perception, nearbyDroppedItems },
    } as unknown as PlayerBodyObservation).op,
  ).toEqual({ kind: "collect_item", entityId: 31 });
  stock.white_wool = 3;
  blocks.set(key(target), "crafting_table");
  expect(next(seen).op).toMatchObject({ kind: "craft", item: "white_bed" });
});

it.each([
  ["oak_wall_sign", "air", true],
  ["air", "spruce_wall_sign", true],
  ["pale_oak_wall_sign", "dark_oak_wall_sign", true],
  ["stone", "oak_wall_sign", false],
  ["oak_wall_sign", "chest", false],
  ["air", "oak_wall_hanging_sign", false],
] as const)(
  "checks a labelled store approach in both directions (%s, %s)",
  (feet, head, passable) => {
    const { world, blocks, state } = setup();
    const s = state();
    const home = { x: 0, y: 70, z: 4 };
    s.landmarks = { home };
    const put = (x: number, y: number, z: number, name: string) =>
      blocks.set(key({ x, y, z }), name);
    for (let z = -1; z <= 4; z++) put(0, 69, z, "iron_block");
    for (const y of [70, 71]) {
      put(0, y, 4, "chest");
      put(0, y, 0, "iron_door");
    }
    put(0, 70, 3, feet);
    put(0, 71, 3, head);
    put(-1, 71, -1, "stone_button");
    put(1, 71, 1, "stone_button");
    const exit = () =>
      workshopExit(s, world, {
        ...world.context(),
        position: { x: 0, y: 70, z: 2 },
      });
    const enter = () =>
      workshopAccess(
        s,
        world,
        { ...world.context(), position: { x: 0, y: 70, z: -1 } },
        { kind: "open_window", target: { kind: "block", position: home } },
      );
    expect(!!exit()).toBe(passable);
    expect(!!enter()).toBe(passable);
    s.locks = ["use"];
    expect(exit()).toBeUndefined();
    expect(enter()).toBeUndefined();
    s.locks = [];
    put(0, 69, 3, "air");
    expect(exit()).toBeUndefined();
  },
);

it("continues a survey return across the entrance even if the outside wall is within range", async () => {
  const { world, blocks, state, agent, store } = setup();
  const s = state();
  const chest = { x: -1, y: 70, z: 1 };
  const put = (x: number, y: number, z: number, name: string) =>
    blocks.set(key({ x, y, z }), name);
  s.landmarks = { home: { x: 0, y: 70, z: 5 } };
  for (let x = -3; x <= 3; x++)
    for (let z = -1; z <= 6; z++) {
      put(x, 69, z, "iron_block");
      if (z >= 0 && (z === 0 || z === 6 || Math.abs(x) === 3))
        for (const y of [70, 71]) put(x, y, z, "iron_block");
    }
  put(-1, 70, 1, "chest");
  put(-1, 71, 1, "hopper");
  put(0, 70, 5, "chest");
  put(0, 70, 0, "iron_door");
  put(0, 71, 0, "iron_door");
  put(-1, 71, -1, "stone_button");
  put(1, 71, 1, "stone_button");
  let position = { x: 40.5, y: 67, z: -20.5 };
  const live = { ...world, context: () => ({ ...world.context(), position }) };
  store.writeRoom(s);
  const room = new ControlRoom(store, live, agent);
  const arrive = async (
    step: Parameters<ControlRoom["supply"]>[0],
    x: number,
    z: number,
  ) => {
    await room.supply(
      step,
      async () => {
        position = { x: x + 0.5, y: 70, z: z + 0.5 };
        return view;
      },
      () => true,
    );
  };
  const step = {
    survey: chest,
    returning: true,
    phase: "return",
    op: {
      kind: "move_to" as const,
      position: { x: -0.5, y: 70, z: 1.5 },
      range: 2.8,
    },
  };
  await arrive(step, -2, -1);
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(700);
    const near = room.provision(view, () => false);
    expect(near).toMatchObject({
      workshopDoor: { cross: false },
      via: true,
      returning: true,
    });
    if (!near) throw Error();
    await arrive(near, 0, -1);
    const cross = room.provision(view, () => false);
    expect(cross).toMatchObject({
      workshopDoor: { cross: true },
      returning: true,
    });
    if (!cross) throw Error();
    await arrive(cross, 0, 1);
    expect(room.provision(view, () => false)?.workshopDoor?.cross).not.toBe(
      true,
    );
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  "open route",
  "no landing",
  "missing button",
  "locked",
  "changed outside",
])(
  "checks the mine beyond a workshop before starting a surface trip (%s)",
  async (mode) => {
    const { world, blocks, state, agent, store } = setup();
    const home = { x: 0, y: 70, z: 5 };
    const history = Array.from({ length: 12 }, (_, x) => ({
      x: x + 20,
      y: 70,
      z: 8,
    }));
    const put = (x: number, y: number, z: number, name: string) =>
      blocks.set(key({ x, y, z }), name);
    for (let x = -3; x <= 3; x++)
      for (let z = -1; z <= 6; z++) {
        put(x, 69, z, "oak_planks");
        if (z >= 0 && (z === 0 || z === 6 || Math.abs(x) === 3))
          for (const y of [70, 71]) put(x, y, z, "oak_planks");
      }
    put(0, 70, 5, "chest");
    put(0, 70, 0, "iron_door");
    put(0, 71, 0, "iron_door");
    put(-1, 71, -1, "stone_button");
    put(1, 71, 1, "stone_button");
    for (let z = -2; z >= -7; z--) put(0, 70 + z, z, "oak_planks");
    if (mode !== "no landing")
      for (let z = -8; z >= -19; z--) put(0, 70 + z, z, "stone");
    put(0, 52, -19, "torch");
    if (mode === "missing button") blocks.delete(key({ x: 1, y: 71, z: 1 }));
    const c = world.context();
    Object.assign(c.stock, {
      stone_pickaxe: 2,
      stone_sword: 1,
      bread: 8,
      torch: 12,
      stick: 8,
    });
    store.writeRoom({
      ...state(),
      landmarks: { home },
      prospect: history,
      locks: mode === "locked" ? ["use"] : [],
    });
    c.position = { x: 0.5, y: 70, z: 1.5 };
    const room = new ControlRoom(
      store,
      { ...world, context: () => c, safeApproach: () => true },
      agent,
    );
    const walk = (a: Parameters<ControlRoom["supply"]>[0]) =>
      room.supply(
        a,
        async (op) => {
          if (op.kind !== "move_to") throw Error("expected a walk");
          c.position = op.position;
          return view;
        },
        () => true,
      );
    const next = () => room.provision(view, () => false);
    const gate = next();
    if (mode !== "open route" && mode !== "changed outside") {
      expect(gate?.workshopDoor).toBeUndefined();
      expect(gate && "stairSteps" in gate).toBeFalsy();
      expect(state().prospect).toEqual(history);
      return;
    }
    expect(gate?.workshopDoor?.cross).toBe(true);
    if (!gate) throw Error("expected gate");
    await walk(gate);
    expect(state().prospect).toEqual(history);
    if (mode === "changed outside") put(0, 60, -10, "water");
    const landing = next();
    if (mode === "changed outside") {
      expect(landing && "stairSteps" in landing).toBeFalsy();
      expect(state().prospect).toEqual(history);
      return;
    }
    expect(landing).toMatchObject({
      returning: false,
      stairSteps: 18,
      survey: { x: 0, y: 52, z: -19 },
    });
    if (!landing) throw Error("expected stairs");
    await walk(landing);
    expect(state().prospect.at(-1)).toEqual({ x: 0, y: 52, z: -19 });
  },
);

it.each(["open route", "locked", "missing button", "no landing", "outside"])(
  "restarts an iron survey during a raised workshop pause (%s)",
  async (mode) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { world, blocks, state, agent, store, operator } = setup();
      const home = { x: 0, y: 70, z: 5 };
      const visited = { x: 26, y: 64, z: -8 };
      const put = (x: number, y: number, z: number, name: string) =>
        blocks.set(key({ x, y, z }), name);
      for (let x = -3; x <= 3; x++)
        for (let z = -1; z <= 6; z++) {
          put(x, 69, z, "oak_planks");
          if (z >= 0 && (z === 0 || z === 6 || Math.abs(x) === 3))
            for (const y of [70, 71]) put(x, y, z, "oak_planks");
        }
      put(0, 70, 5, "chest");
      put(0, 70, 0, "iron_door");
      put(0, 71, 0, "iron_door");
      put(-1, 71, -1, "stone_button");
      put(1, 71, 1, "stone_button");
      for (let z = -2; z >= -7; z--) put(0, 70 + z, z, "oak_planks");
      if (mode !== "no landing")
        for (let z = -8; z >= -32; z--) put(0, 63, z, "grass_block");
      const c = world.context();
      Object.assign(c.stock, {
        stone_pickaxe: 2,
        stone_sword: 1,
        bread: 8,
        torch: 12,
        stick: 8,
      });
      store.writeRoom({ ...state(), landmarks: { home } });
      const room = new ControlRoom(
        store,
        { ...world, context: () => c, safeApproach: () => true },
        agent,
      );
      const walk = (a: Parameters<ControlRoom["supply"]>[0]) =>
        room.supply(
          a,
          async (op) => {
            if (op.kind !== "move_to") throw Error("expected a walk");
            c.position = op.position;
            return view;
          },
          () => true,
        );
      const next = () => room.provision(view, () => false);
      // Establish a real visit and return on the same prospect clock.
      await walk({
        phase: "survey",
        survey: visited,
        restartFrom: home,
        returning: false,
        op: { kind: "move_to", position: visited, range: 1.5 },
      });
      await walk({
        phase: "return",
        survey: home,
        returning: true,
        op: {
          kind: "move_to",
          position: { x: 0.5, y: 70, z: 1.5 },
          range: 0.65,
        },
      });
      if (mode === "locked") {
        await room.command(
          {
            command: { op: "mode", mode: "auto", locks: ["use"] },
            request: randomUUID(),
            dimension: c.dimension,
          },
          operator,
        );
        expect(state().locks).toContain("use");
      }
      if (mode === "missing button") blocks.delete(key({ x: 1, y: 71, z: 1 }));
      if (mode === "outside") c.position = { x: 0.5, y: 70, z: -0.5 };
      expect(state().prospect).toEqual([visited]);
      vi.advanceTimersByTime(1000);
      expect(next()?.op).toBeUndefined();
      vi.advanceTimersByTime(20000);
      if (mode !== "open route" && mode !== "outside") {
        expect(next()?.op).toBeUndefined();
        return;
      }
      if (mode === "open route") {
        const exit = next();
        expect(exit).toMatchObject({
          workshopDoor: { cross: true },
          op: { kind: "move_to", position: { x: 0.5, y: 70, z: -0.5 } },
        });
        if (!exit) throw Error("missing exit");
        await walk(exit);
        expect(state().prospect).toEqual([visited]);
      }
      const fresh = next();
      expect(fresh).toMatchObject({
        restartFrom: home,
        returning: false,
        survey: { x: 0, y: 64 },
      });
      if (!fresh || !("survey" in fresh) || fresh.op?.kind !== "move_to")
        throw Error("missing survey");
      expect(fresh.op.position.z).toBeLessThan(-7);
      expect(state().prospect).toEqual([visited]);
      await walk(fresh);
      expect(state().prospect).toEqual([visited, fresh.survey]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("approaches the controlled workshop from below, crosses and leaves without bypassing a lock", () => {
  const { world, blocks, state, agent, store } = setup();
  const s = state();
  const chest = { x: 2, y: 70, z: 5 };
  const put = (x: number, y: number, z: number, name: string) =>
    blocks.set(key({ x, y, z }), name);
  s.landmarks = { home: chest };
  for (let x = -3; x <= 3; x++)
    for (let z = -1; z <= 6; z++) {
      put(x, 69, z, "oak_planks");
      if (z >= 0 && (z === 0 || z === 6 || Math.abs(x) === 3))
        for (const y of [70, 71]) put(x, y, z, "oak_planks");
    }
  put(2, 70, 5, "chest");
  put(0, 70, 0, "iron_door");
  put(0, 71, 0, "iron_door");
  put(-1, 71, -1, "stone_button");
  put(1, 71, 1, "stone_button");
  const leg = (x: number, y: number, z: number, leave = false) =>
    workshopAccess(
      s,
      world,
      { ...world.context(), position: { x: x + 0.5, y, z: z + 0.5 } },
      leave
        ? { kind: "move_to", position: { x: 18, y: 70, z: -5 }, range: 2 }
        : { kind: "open_window", target: { kind: "block", position: chest } },
    );
  expect(leg(2, 64, 5)?.op).toMatchObject({
    kind: "move_to",
    position: { x: 0.5, y: 70, z: -0.5 },
  });
  for (let x = -2; x <= 2; x++) put(x, 69, 3, "iron_block");
  expect(leg(2, 64, 5)?.workshopDoor.cross).toBe(false);
  expect(leg(4, 70, 5)?.workshopDoor.cross).toBe(false);
  expect(leg(2, 70, -42)?.op).toMatchObject({ position: { z: -0.5 } });
  expect(
    workshopAccess(
      s,
      world,
      { ...world.context(), position: { x: 34, y: 70, z: -29 } },
      { kind: "move_to", position: { x: 2.5, y: 70, z: 5.5 }, range: 2.8 },
    )?.op,
  ).toMatchObject({ position: { z: -0.5 } });
  expect(leg(0, 70, -1)?.op).toMatchObject({ position: { z: 1.5 } });
  expect(leg(0, 70, 1)).toBeUndefined();
  expect(leg(1, 70, 3, true)?.op).toMatchObject({ position: { z: 1.5 } });
  expect(leg(0, 70, 1, true)?.op).toMatchObject({ position: { z: -0.5 } });
  const yardTable = { x: -2, y: 64, z: -8 };
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  put(-2, 64, -8, "crafting_table");
  put(-1, 63, -8, "grass_block");
  const work = (position: Point, stock: Record<string, number>) => {
    store.writeRoom(s);
    return new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock, position }),
        recipe: survey.recipe.bind(survey),
        beds: () => [],
        craftingTables: () => [yardTable],
        visibleFloor: () => true,
      },
      agent,
    ).provision(view, () => false);
  };
  const boards = { light_gray_wool: 4, oak_planks: 4 };
  const outside = { x: 0.5, y: 70, z: -0.5 };
  const go = work(outside, boards);
  expect(go?.workshopDoor).toBeUndefined();
  expect(go?.op).toMatchObject({ kind: "move_to", position: { y: 64 } });
  expect(work({ x: -0.5, y: 64, z: -7.5 }, boards)?.op).toMatchObject({
    kind: "craft",
    item: "light_gray_bed",
  });
  expect(work(outside, { light_gray_bed: 1 })?.workshopDoor?.cross).toBe(true);
  blocks.delete(key(yardTable));
  const under = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { x: 2.5, y: 64, z: 5.5 },
      stock: {
        cooked_beef: 3,
        netherite_sword: 1,
        netherite_pickaxe: 1,
        torch: 64,
      },
    }),
    baseChests: () => [chest],
  };
  s.storageMemory = [
    {
      dimension: "overworld",
      position: chest,
      at: Date.now(),
      stock: {},
      space: {},
    },
  ];
  const failedReturn = {
    kind: "move_to" as const,
    position: { x: 2.5, y: 70, z: 5.5 },
    range: 2.8,
  };
  for (let i = 0; i < 2; i++)
    recordWork(s, under, under.context(), failedReturn, false, Date.now());
  store.writeRoom(s);
  expect(
    new ControlRoom(store, under, agent).provision(view, () => false)
      ?.workshopDoor,
  ).toMatchObject({ cross: false });
  s.locks = ["use"];
  expect(leg(0, 70, -1)).toBeUndefined();
  s.locks = ["move_to"];
  expect(leg(2, 64, 5)).toBeUndefined();
  s.locks = [];
  put(1, 71, -1, "stone_button");
  expect(leg(0, 70, -1)).toBeUndefined();
  put(1, 71, -1, "air");
  put(1, 71, 1, "air");
  expect(leg(0, 70, -1)).toBeUndefined();
  const repair = (
    z: number,
    stock: Record<string, number> = { oak_button: 1 },
  ) =>
    workshopButton(
      s,
      world,
      { ...world.context(), position: { x: 0.5, y: 70, z: z + 0.5 } },
      stock,
    );
  // Workshop food may be the only way to end a shortage.
  for (const health of [20, 9]) {
    const hungry = {
      ...under,
      context: () => ({
        ...under.context(),
        food: 5,
        health,
        stock: { oak_button: 1, wooden_sword: 1, wooden_pickaxe: 1 },
      }),
    };
    store.writeRoom(s);
    expect(
      new ControlRoom(store, hungry, agent).provision(view, () => false)
        ?.workshopDoor,
    ).toMatchObject({ cross: false });
  }
  // A repair loop can cross the yard without a decision near its centre.
  for (const [x, y, z] of [
    [-16, 68, 0],
    [12, 66, -11],
  ] as const) {
    const yard = {
      ...under,
      context: () => ({
        ...under.context(),
        food: 10,
        position: { x, y, z },
        stock: { oak_button: 1 },
      }),
    };
    store.writeRoom(s);
    expect(
      new ControlRoom(store, yard, agent).provision(view, () => false)
        ?.workshopDoor,
    ).toMatchObject({ cross: false });
  }
  expect(repair(-42)).toBeUndefined();
  // Equipping a button can move it behind the spare in inventory order.
  expect(repair(1, { oak_button: 1, stone_button: 1 })?.op).toEqual(
    repair(1, { stone_button: 1, oak_button: 1 })?.op,
  );
  expect(repair(-1, {})).toBeUndefined();
  expect(repair(-1)?.op).toMatchObject({
    kind: "move_to",
    position: { z: 1.5 },
  });
  expect(repair(1)?.op).toEqual({
    kind: "place",
    item: "oak_button",
    position: { x: 1, y: 71, z: 1 },
    face: "south",
  });
  for (const lock of ["place", "use", "move_to", "equip"] as const) {
    s.locks = [lock];
    expect(repair(-1)).toBeUndefined();
    expect(repair(1)).toBeUndefined();
  }
  s.locks = [];
  for (const item of ["lever", "redstone_wire", "stone_button"]) {
    put(1, 71, 1, item);
    expect(repair(-1)).toBeUndefined();
    expect(repair(1)).toBeUndefined();
  }
  put(1, 71, 1, "air");
  put(-1, 71, -1, "air");
  expect(repair(-1)).toBeUndefined();
});

it("requests natural timber when a first bed still needs boards after making the bench", () => {
  const { world, blocks, state, agent, store } = setup();
  const s = state(),
    home = { x: -2, y: 70, z: 1 },
    log = { x: 3, y: 70, z: 0 };
  s.landmarks = { home };
  blocks.set(key(home), "chest");
  blocks.set(key({ ...log, y: 69 }), "grass_block");
  blocks.set(key(log), "oak_log");
  blocks.set(key({ ...log, y: 71 }), "oak_leaves");
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const w = {
    ...world,
    beds: () => [],
    craftingTables: () => [home],
    trees: () => [log],
    recipe: survey.recipe.bind(survey),
    context: () => ({
      ...world.context(),
      stock: {
        netherite_axe: 1,
        light_gray_wool: 4,
        birch_planks: 1,
        torch: 128,
        cooked_beef: 12,
      },
    }),
  };
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()).toMatchObject({
    bedding: true,
    op: { kind: "dig", position: log },
  });
  s.locks = ["dig"];
  expect(next()?.bedding).not.toBe(true);
  s.locks = [];
  blocks.set(key({ ...log, y: 69 }), "oak_planks");
  expect(next()?.bedding).not.toBe(true);
  blocks.set(key({ ...log, y: 69 }), "grass_block");
  s.landmarks.bed = target;
  blocks.set(key(target), "white_bed");
  expect(next()?.bedding).not.toBe(true);
});

it("finishes a fleece trip across the survey boundary even when home unloads", () => {
  const { world, store, state, agent } = setup();
  const home = { x: -103, y: 62, z: 1 },
    s = state();
  s.landmarks = { home };
  const stock: Record<string, number> = { shears: 1, white_wool: 2 };
  const sheep = {
    id: 18,
    uuid: "outside",
    name: "sheep",
    age: "adult" as const,
    height: 1.4,
    kept: false,
    close: true,
    value: "",
    position: target,
    fleece: { item: "white_wool", sheared: false },
  };
  const w = {
    ...world,
    block: (p: Point) => (p.x === home.x ? null : world.block(p)),
    beds: () => [],
    herd: () => ({ animals: [sheep], danger: false }),
    context: () => ({ ...world.context(), stock }),
  };
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()?.op).toMatchObject({ kind: "equip", item: "shears" });
  s.locks = ["use"];
  expect(next()?.bedding).not.toBe(true);
  s.locks = [];
  stock.white_wool = 3;
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { x: home.x + 0.5 },
  });
  delete stock.shears;
  delete stock.white_wool;
  expect(next()?.bedding).not.toBe(true);
});

it("funds the first shears before seeing sheep and limits the furnace exception to the deficit", () => {
  const { world, blocks, store, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const home = { x: -2, y: 70, z: 1 },
    furnace = { x: 0, y: 70, z: -2 },
    s = state();
  s.landmarks = { home };
  const stock: Record<string, number> = {
    netherite_pickaxe: 1,
    netherite_sword: 1,
    coal: 1,
    raw_iron: 5,
  };
  const w = {
    ...world,
    beds: () => [],
    ironSites: () => [furnace],
    herd: () => ({ animals: [], danger: false }),
    recipe: survey.recipe.bind(survey),
    context: () => ({
      ...world.context(),
      stock,
      position: { x: 0.5, y: 70, z: 0.5 },
    }),
  };
  blocks.set(key(home), "chest");
  blocks.set(key(furnace), "furnace");
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()).toMatchObject({
    bedding: true,
    furnace,
    input: { ore: "raw_iron", count: 2, fuel: "coal", units: 1 },
  });
  stock.iron_ingot = 1;
  expect(next()).toMatchObject({ bedding: true, input: { count: 1 } });
  for (const lock of [
    "use",
    "equip",
    "place",
    "open_window",
    "craft",
  ] as const) {
    s.locks = [lock];
    expect(next()?.bedding).not.toBe(true);
  }
  s.locks = [];
  stock.iron_ingot = 2;
  expect(next()).toMatchObject({
    bedding: true,
    op: { kind: "craft", item: "shears", count: 1 },
  });
  stock.shears = 1;
  expect(next()?.bedding).not.toBe(true);
  delete stock.shears;
  stock.white_wool = 3;
  expect(next()?.op).not.toMatchObject({ kind: "craft", item: "shears" });
  delete stock.white_wool;
  blocks.set(key(target), "white_bed");
  s.landmarks.bed = target;
  expect(next()?.bedding).not.toBe(true);
});

it("furnishes a bare iron floor for a first bed and keeps the door clear", () => {
  const { world, blocks, store, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const home = { x: -2, y: 70, z: 1 },
    s = state();
  s.landmarks = { home };
  const stock: Record<string, number> = { white_wool: 3, oak_log: 2 };
  const tables: Point[] = [];
  const w = {
    ...world,
    craftingTables: () => tables,
    recipe: survey.recipe.bind(survey),
    context: () => ({
      ...world.context(),
      position: { x: 0.5, y: 70, z: 0.5 },
      stock,
    }),
    visibleFloor: () => true,
    beds: () => [],
  };
  for (let x = -5; x < 6; x++)
    for (let z = -5; z < 6; z++) blocks.set(key({ x, y: 69, z }), "iron_block");
  blocks.set(key(home), "chest");
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()).toMatchObject({
    bedding: true,
    op: { kind: "craft", item: "oak_planks" },
  });
  stock.oak_log = 1;
  stock.oak_planks = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "crafting_table" });
  delete stock.oak_planks;
  stock.crafting_table = 1;
  const first = next()?.op;

  if (first?.kind !== "place" || first.item !== "crafting_table")
    throw Error("expected a workbench");
  const door = {
    ...first.position,
    x: first.position.x + Math.sign(first.position.x || 1),
  };
  blocks.set(key(door), "iron_door");
  const second = next()?.op;
  if (second?.kind !== "place" || second.item !== "crafting_table")
    throw Error("expected an alternate site");
  expect(second.position).not.toEqual(first.position);
  s.locks = ["place"];
  expect(next()?.bedding).not.toBe(true);
  s.locks = [];
  tables.push(second.position);
  blocks.set(key(second.position), "crafting_table");
  delete stock.crafting_table;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "oak_planks" });
  delete stock.oak_log;
  stock.oak_planks = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "white_bed" });
  delete stock.white_wool;
  stock.white_bed = 1;
  const place = next();
  expect(place?.op).toMatchObject({ kind: "place", item: "white_bed" });
  expect(place?.bedHead).toBeDefined();
  expect(place?.bedHead).not.toEqual(first.position);
  expect(place?.op).not.toMatchObject({ position: first.position });
});

it("prepares one sleeping place without an order and leaves missing materials to other work", () => {
  const { world, blocks, store, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const home = { x: -2, y: 70, z: 1 };
  const s = state();
  s.landmarks = { home };
  const stock: Record<string, number> = {
    white_wool: 2,
    iron_ingot: 2,
    oak_planks: 3,
  };
  const sheep = {
    id: 17,
    uuid: "first-sheep",
    name: "sheep",
    age: "adult" as const,
    height: 1.4,
    kept: false,
    close: true,
    value: "",
    position: target,
    fleece: { item: "white_wool", sheared: false },
  };
  const w = {
    ...world,
    herd: () => ({ animals: [sheep], danger: false }),
    craftingTables: () => [origin],
    recipe: survey.recipe.bind(survey),
    context: () => ({
      ...world.context(),
      position: { x: 0.5, y: 70, z: 0.5 },
      stock,
    }),
    visibleFloor: () => true,
    beds: () => [],
  };
  for (let x = -5; x < 6; x++)
    for (let z = -5; z < 6; z++) blocks.set(key({ x, y: 69, z }), "oak_planks");
  blocks.set(key(home), "chest");
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()?.op).toMatchObject({ kind: "craft", item: "shears" });
  delete stock.iron_ingot;
  const alternative = next();
  expect(alternative?.bedding).not.toBe(true);
  expect(alternative?.op?.kind).toBeDefined();
  stock.shears = 1;
  expect(next()?.op).toMatchObject({ kind: "equip", item: "shears" });
  sheep.fleece.sheared = true;
  expect(next()?.bedding).not.toBe(true);
  stock.white_wool = 3;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "white_bed" });
  delete stock.white_wool;
  stock.white_bed = 1;
  const place = next();
  expect(place?.op).toMatchObject({ kind: "place", item: "white_bed" });
  const head = place?.bedHead;
  if (!head) throw Error();
  blocks.set(key(head), "oak_door");
  expect(next()?.bedHead).not.toEqual(head);
  blocks.delete(key(head));
  s.locks = ["place"];
  expect(next()?.bedding).not.toBe(true);
  s.locks = [];
  const existing = {
    head,
    foot: target,
    occupied: false,
    unsafe: false,
    indoor: true,
  };
  Object.assign(w, { beds: () => [existing] });
  expect(next()?.bedding).not.toBe(true);
  delete stock.white_bed;
  stock.white_wool = 3;
  expect(next()?.bedding).not.toBe(true);
});

it.each(["relay", "forest"] as const)(
  "equips a %s work camp without replacing the home bed",
  async (kind) => {
    const { world, blocks, store, state, agent } = setup();
    const s = state();
    const survey = new Survey(
      () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
      "test",
    );
    const home =
      kind === "relay" ? { ...origin, y: 88 } : { ...origin, x: -70 };
    const bed = { ...home, z: 2 };
    s.landmarks = { home, bed };
    const camp = {
      dimension: "overworld",
      work: origin,
      chest: { ...origin, z: 1 },
      crafting_table: { ...origin, z: -1 },
    };
    if (kind === "relay")
      s.relay = {
        ...camp,
        entry: { ...origin, x: 5 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      };
    else
      s.forest = {
        ...camp,
        chest: { ...origin, x: -1, z: 1 },
        crafting_table: { ...origin, x: -1, z: -1 },
        furnace: { ...origin, x: -1 },
      };
    const site = s.relay ?? s.forest;
    if (!site) throw Error("missing site");
    const stock: Record<string, number> = { white_wool: 3, oak_planks: 3 };
    const beds = [
      {
        head: bed,
        foot: { ...bed, z: 3 },
        indoor: true,
        occupied: false,
        unsafe: false,
      },
    ];
    let tick = 14000;
    const w = {
      ...world,
      craftingTables: () => [site.crafting_table],
      recipe: survey.recipe.bind(survey),
      context: () => ({
        ...world.context(),
        position: { ...origin, x: 0.5, z: 0.5 },
        stock,
        tick,
      }),
      visibleFloor: () => true,
      beds: () => beds,
    };
    for (let x = -5; x <= 5; x++)
      for (let z = -5; z <= 5; z++)
        blocks.set(
          key({ x, y: 69, z }),
          kind === "relay" ? "deepslate" : "grass_block",
        );
    blocks.set(key(home), "chest");
    blocks.set(key(bed), "red_bed");
    blocks.set(key(site.chest), "chest");
    blocks.set(key(site.crafting_table), "crafting_table");
    if (s.forest) blocks.set(key(s.forest.furnace), "furnace");
    const make = () => {
      store.writeRoom(s);
      return new ControlRoom(store, w, agent);
    };
    const next = () => make().provision(view, () => false);
    expect(next()).toMatchObject({
      bedding: true,
      op: { kind: "craft", item: "white_bed" },
    });
    delete stock.white_wool;
    s.storageMemory = [home, site.chest].map((position) => ({
      position,
      at: Date.now(),
      dimension: "overworld",
      stock: { white_wool: 8 },
      space: {},
    }));
    expect(next()).toMatchObject({
      bedding: true,
      storage: { position: site.chest },
      take: { item: "white_wool", count: 3 },
    });
    s.storageMemory.pop();
    stock.iron_ingot = 2;
    expect(next()?.bedding).not.toBe(true);
    delete stock.iron_ingot;
    delete stock.oak_planks;
    stock.white_bed = 1;
    s.locks = ["place"];
    expect(next()?.bedding).not.toBe(true);
    s.locks = [];
    const room = make();
    const place = room.provision(view, () => false);
    if (place?.op?.kind !== "place" || !place.bedHead)
      throw Error("missing camp bed");
    const foot = place.op.position,
      head = place.bedHead;
    for (const p of [foot, head]) {
      expect(p.y).toBe(origin.y);
      expect(p.z === 0 && p.x >= 0).toBe(false);
      expect(key(p)).not.toBe(key(site.chest));
    }
    const confirm = vi.fn();
    await room.supply(
      place,
      async (op, _phase, _item, guard) => {
        if (op.kind !== "place") return null;
        confirm(guard?.());
        beds.push({
          head,
          foot,
          indoor: false,
          occupied: false,
          unsafe: false,
        });
        confirm(guard?.());
        return null;
      },
      () => true,
    );
    expect(confirm.mock.calls).toEqual([[true], [false]]);
    blocks.set(key(head), "white_bed");
    blocks.set(key(foot), "white_bed");
    expect(next()).toMatchObject({ bed: head });
    tick = 2000;
    expect(next()?.bedding).not.toBe(true);
    expect(state().landmarks?.home).toEqual(home);
    beds.pop();
    for (const [k, v] of blocks)
      if (v === "deepslate" || v === "grass_block") blocks.delete(k);
    expect(next()?.bedding).not.toBe(true);
  },
);
