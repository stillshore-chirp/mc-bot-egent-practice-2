import { visibleWorkBlockCenter } from "../../src/minecraft/player-body-observation.js";
import { pickupEdge } from "../../src/minecraft/player-body.js";
import {
  quarryStands,
  quarryCorners,
  recessedStone,
} from "../../src/control/quarry.js";
import pathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { expect, it, vi } from "vitest";
import { addEmptyColumn, loadedWorld } from "../support/loaded-world.js";
import { NavigationMovements } from "../../src/minecraft/navigation-movements.js";
import { naturalTrunk, timberRoute } from "../../src/minecraft/timber.js";
import { Survey, key } from "../../src/minecraft/survey.js";
import { timberStep } from "../../src/control/planning.js";

it("includes complete diagonal sections and the 200 block boundary after filtering posts", () => {
  const bot = loadedWorld(0);
  const survey = new Survey(() => bot, "test");
  bot.entity.position = new Vec3(0, 64, 0);
  Object.assign(bot.inventory, { items: () => [] });
  const points = [
    new Vec3(200, 64, 0),
    new Vec3(201, 64, 0),
    new Vec3(-141, 64, -141),
  ];
  for (const p of points) {
    addEmptyColumn(bot, p);
    for (const [dy, n] of [
      [-1, "dirt"],
      [0, "oak_log"],
      [1, "oak_leaves"],
    ] as const) {
      const id = bot.registry.blocksByName[n]?.defaultState;
      if (id === undefined) throw Error("missing state");
      bot.world.setBlockStateId(p.offset(0, dy, 0), id);
    }
  }
  const candidates = () =>
    survey.trees(
      (p) => !!naturalTrunk((q) => survey.block(q), p) && Math.abs(p.x) > 100,
    );
  expect(candidates().map(key)).toEqual(["-141,64,-141", "200,64,0"]);
  bot.entity.position = new Vec3(1, 64, 0);
  expect(candidates().map(key)).toContain("201,64,0");
});

it("requires matching foliage at the top and excludes built corners even under leaves", () => {
  const p = { x: 0, y: 0, z: 0 };
  const cells = new Map([
    ["0,-1,0", "dirt"],
    ["0,0,0", "birch_log"],
    ["0,1,0", "birch_log"],
    ["0,2,0", "birch_log"],
  ]);
  const inspect = () => naturalTrunk((q) => cells.get(key(q)) ?? "air", p);
  expect(inspect()).toBeUndefined();
  for (const type of ["oak", "birch"]) {
    for (let x = -1; x <= 1; x++)
      for (let z = -1; z <= 1; z++)
        if (x || z) cells.set([x, 2, z].join(), type + "_leaves");
    expect(inspect()).toEqual(type === "oak" ? undefined : "birch_log");
  }
  cells.set("0,3,0", "birch_leaves");
  cells.set("0,-1,0", "stone");
  expect(inspect()).toBeUndefined();
  cells.set("0,-1,0", "dirt");
  expect(inspect()).toBe("birch_log");
  cells.set("0,1,1", "oak_planks");
  expect(inspect()).toBeUndefined();
});

function banks() {
  const bot = loadedWorld();
  Object.assign(bot, { clearControlStates: vi.fn() });
  Object.assign(bot.inventory, { items: () => [] });
  pathfinder.pathfinder(bot);
  bot.pathfinder.setMovements(new NavigationMovements(bot));
  const start = bot.entity.position;
  const near = new Vec3(16, 64, 7),
    dry = new Vec3(7, 64, 20);
  const line = (z: number, name: string) => {
    const id = bot.registry.blocksByName[name]?.defaultState;
    if (id === undefined) throw Error();
    for (let x = 11; x <= 13; x++)
      bot.world.setBlockStateId(new Vec3(x, 63, z), id);
  };
  for (let z = -16; z < 32; z++) line(z, "water");
  const path = () => {
    const step = bot.pathfinder
      .getPathFromTo(
        bot.pathfinder.movements,
        start,
        new pathfinder.goals.GoalNear(near.x, near.y, near.z, 2.8),
        { timeout: 500, tickTimeout: 500, optimizePath: false },
      )
      .next();
    if (step.done) throw Error("no result");
    return step.value.result;
  };
  return { bot, near, dry, line, path };
}

function timberYard(steps: number) {
  const bot = loadedWorld();
  Object.assign(bot, { clearControlStates: vi.fn() });
  Object.assign(bot.inventory, { items: () => [] });
  pathfinder.pathfinder(bot);
  const live = new NavigationMovements(bot);
  bot.pathfinder.setMovements(live);
  const openable = new Set(live.openable);
  const {
    bamboo_fence: fence,
    bamboo_fence_gate: gate,
    oak_log: log,
  } = bot.registry.blocksByName;
  if (!fence || !gate || !log) throw Error("missing yard blocks");
  const exit = new Vec3(7, 64, 7 + steps);
  const target = exit.offset(0, 0, 5);
  bot.world.setBlockStateId(target, log.defaultState);
  for (let x = 5; x <= 9; x++)
    for (let z = 5; z <= exit.z; z++)
      if (
        (x === 5 || x === 9 || z === 5 || z === exit.z) &&
        !(x === exit.x && z === exit.z)
      )
        for (const y of [64, 65])
          bot.world.setBlockStateId(new Vec3(x, y, z), fence.defaultState);
  bot.world.setBlockStateId(exit, gate.defaultState);
  expect(bot.blockAt(exit)?.getProperties().open).toBe(false);
  const route = (permit: boolean) =>
    timberRoute(
      bot,
      [target],
      undefined,
      undefined,
      undefined,
      (p) => permit && key(p) === key(exit),
    );
  return { bot, live, openable, fence, exit, target, route };
}

it("does not assume a bridge after opening a timber yard gate", () => {
  const { bot, exit, route } = timberYard(2);
  const air = bot.registry.blocksByName.air;
  if (!air) throw Error("missing air");
  for (let x = -16; x < 32; x++)
    for (let y = 59; y < 64; y++)
      bot.world.setBlockStateId(new Vec3(x, y, exit.z + 1), air.defaultState);
  expect(route(true)).toBeUndefined();
});

it("passes the timber yard gate on step 14 and stops precisely on dry ground beyond it", () => {
  const { exit, target, route } = timberYard(14);
  expect(route(true)).toEqual({
    target,
    via: { x: exit.x, y: exit.y, z: exit.z + 1 },
    precise: true,
  });
});

it("leaves a timber yard only through a permitted gate without changing live movements", () => {
  const { bot, live, openable, fence, exit, target, route } = timberYard(2);
  expect(timberRoute(bot, [target])).toBeUndefined();
  expect(route(true)?.target).toEqual(target);
  expect(bot.pathfinder.movements).toBe(live);
  expect(live.canDig).toBe(false);
  expect(live.openable).toEqual(openable);
  expect(bot.blockAt(exit)?.getProperties().open).toBe(false);
  expect(route(false)).toBeUndefined();
  for (const y of [0, 1])
    bot.world.setBlockStateId(exit.offset(0, y, 0), fence.defaultState);
  expect(route(true)).toBeUndefined();
});

it("chooses the same bank over the nearer swim, but crosses on a bridge", () => {
  const { bot, near, dry, line } = banks();
  expect(timberRoute(bot, [near, dry])?.target).toEqual(dry);
  line(7, "oak_planks");
  expect(timberRoute(bot, [dry, near])?.target).toEqual(near);
  expect(bot.pathfinder.goal).toBeFalsy();
});

it("takes a modest dry detour and still permits swimming when there is no alternative", () => {
  const { bot, near, line, path } = banks();
  const wet = () => {
    const plan = path();
    expect(plan.status).toBe("success");
    return plan.path.some((p: { y: number }) => p.y < 64);
  };
  expect(wet()).toBe(true);
  expect(timberRoute(bot, [near])?.target).toEqual(near);
  line(10, "grass_block");
  expect(wet()).toBe(false);
});

it("prefers safer logs and excludes denied ones", () => {
  const { bot } = banks();
  const w = new Survey(() => bot, "test");
  const points = [4, 7, 11].map((x) => ({ x, y: 64, z: 5 }));
  vi.spyOn(w, "trees").mockReturnValue(points);
  vi.spyOn(w, "block").mockImplementation((p) =>
    p.y === 63
      ? "dirt"
      : p.y === 65
        ? "oak_leaves"
        : p.z === 5
          ? "oak_log"
          : "air",
  );
  vi.spyOn(w, "safeApproach").mockImplementation((p) => p.x !== 7);
  const score = vi.spyOn(w, "timberRoute");
  const plan = timberStep(w, w.context(), "test", (p) => p.x !== 4);
  expect(score.mock.calls[0]?.[0]).toEqual([points[2]]);
  expect(plan?.timber).toEqual(points[2]);
});

it("rechecks a capped stone face from a dry stand instead of hugging the overhang", () => {
  const bot = loadedWorld();
  const set = (x: number, y: number, z: number, name: string) => {
    const id = bot.registry.blocksByName[name]?.defaultState;
    if (id === undefined) throw Error();
    bot.world.setBlockStateId(new Vec3(x, y, z), id);
  };
  const p = new Vec3(8, 64, 8);
  set(8, 63, 8, "stone");
  set(8, 64, 8, "stone");
  set(8, 65, 8, "grass_block");
  set(6, 63, 8, "water");
  const survey = new Survey(() => bot, "test");
  bot.entity.position = new Vec3(9.5, 64, 8.5);
  expect(survey.exposedStone()).not.toContainEqual({ x: 8, y: 64, z: 8 });
  const stands = quarryStands(
    survey,
    bot.entity.position,
    p,
    (q) => q.z === 10,
  );
  expect(stands).not.toContainEqual({ x: 6, y: 64, z: 8 });
  expect(stands).not.toContainEqual({ x: 8, y: 64, z: 10 });
  expect(stands[0]).toEqual({ x: 10, y: 64, z: 8 });
  bot.entity.position = new Vec3(10.5, 64, 8.5);
  expect(survey.exposedStone()).toContainEqual({ x: 8, y: 64, z: 8 });
});

it("turns around a recessed seam before selecting the next visible stone", () => {
  const bot = loadedWorld();
  const set = (x: number, y: number, z: number, name: string) => {
    const id = bot.registry.blocksByName[name]?.defaultState;
    if (id === undefined) throw Error();
    bot.world.setBlockStateId(new Vec3(x, y, z), id);
  };
  for (let x = 5; x <= 8; x++) {
    for (let z = 9; z <= 10; z++) {
      set(x, 63, z, "stone");
      set(x, 65, z, "grass_block");
    }
  }
  for (let x = 6; x <= 7; x++)
    for (let z = 10; z <= 11; z++) {
      set(x, 63, z, "stone");
      set(x, 64, z, "stone");
      set(x, 65, z, "grass_block");
    }
  const survey = new Survey(() => bot, "test");
  const from = new Vec3(6.5, 64, 1.5);
  bot.entity.position = from;
  const front = { x: 6, y: 64, z: 10 };
  const side = { x: 6, y: 64, z: 11 };
  expect(survey.exposedStone()).toContainEqual(front);
  expect(survey.exposedStone()).not.toContainEqual(side);
  expect(recessedStone(survey, front)).toBe(true);
  expect(quarryStands(survey, from, front, () => false)).toEqual([]);
  const corners = () => quarryCorners(survey, front, from, (p) => p.x > 8);
  expect(corners()).toEqual([{ x: 3, y: 64, z: 11 }]);
  set(3, 63, 11, "water");
  expect(corners()).toEqual([]);
  set(3, 63, 11, "grass_block");
  set(3, 65, 11, "dirt");
  expect(corners()).toEqual([]);
  set(3, 65, 11, "air");
  bot.entity.position = new Vec3(3.5, 64, 11.5);
  expect(survey.exposedStone()).toContainEqual(side);
  expect(recessedStone(survey, side)).toBe(false);
});

it.each([
  [-1.5, 1, -0.34],
  [-0.52, 0, -0.52],
])(
  "repositions when the next trunk segment occludes the stump from %s,%s,%s",
  (dx, dy, dz) => {
    const { bot } = banks();
    const target = new Vec3(6, 64, 7);
    const log = bot.registry.blocksByName.birch_log;
    if (!log) throw Error();
    for (let i = 0; i < 4; i++)
      bot.world.setBlockStateId(target.offset(0, i, 0), log.defaultState);
    bot.entity.position = target.offset(dx, dy, dz);
    const grass = bot.registry.blocksByName.grass_block;
    if (!grass) throw Error();
    if (dy)
      bot.world.setBlockStateId(
        bot.entity.position.floored().offset(0, -1, 0),
        grass.defaultState,
      );
    const stump = bot.blockAt(target);
    if (!stump) throw Error();
    expect(bot.canSeeBlock(stump)).toBe(false);
    const route = timberRoute(bot, [target]);
    if (!route?.via) throw Error("no stand");
    const { x, y, z } = route.via;
    bot.entity.position = new Vec3(x + 0.5, y, z + 0.5);
    expect(bot.canSeeBlock(stump)).toBe(true);
    expect(timberRoute(bot, [target])).toEqual({ target });
  },
);

it("approaches the first cut above a retained stump on a snowy slope", () => {
  const { bot } = banks();
  const survey = new Survey(() => bot, "test");
  const root = new Vec3(6, 65, 7);
  const set = (p: Vec3, name: string) => {
    const b = bot.registry.blocksByName[name];
    if (!b) throw Error();
    bot.world.setBlockStateId(p, b.defaultState);
  };
  set(root.offset(0, -1, 0), "dirt");
  for (let i = 0; i < 7; i++) set(root.offset(0, i, 0), "spruce_log");
  set(root.offset(0, 7, 0), "spruce_leaves");
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++)
      if (x || z) set(root.offset(x, -2, z), "snow_block");
  set(root.offset(-1, 1, 0), "spruce_leaves");
  bot.entity.position = root.offset(-1.5, -1, 0.5);
  const cut = root.offset(0, 1, 0);
  const first = bot.blockAt(cut),
    base = bot.blockAt(root);
  if (!first || !base) throw Error();
  expect(bot.canSeeBlock(base)).toBe(true);
  expect(visibleWorkBlockCenter(bot, first)).toBe(false);
  const plan = (allow = true) =>
    timberStep(
      survey,
      survey.context(),
      "tree",
      (p) => allow || key(p) !== key(cut),
    );
  expect(plan(false)).toBeUndefined();
  const move = plan()?.op;
  expect(move?.kind).toBe("move_to");
  if (move?.kind !== "move_to") throw Error();
  const { x, y, z } = move.position;
  bot.entity.position = new Vec3(x, y, z);
  expect(visibleWorkBlockCenter(bot, first)).toBe(true);
  expect(plan()?.op).toMatchObject({
    kind: "dig",
    position: { x: 6, y: 66, z: 7 },
  });
});

it("compares dry approaches when a truncated search points into water", () => {
  const { bot, near, dry, line } = banks();
  const planner = bot.pathfinder;
  const first = planner
    .getPathFromTo(
      planner.movements,
      bot.entity.position,
      new pathfinder.goals.GoalNear(near.x, near.y, near.z, 2),
      { timeout: 500, tickTimeout: 500, optimizePath: false },
    )
    .next();
  if (first.done) throw Error("no path");
  const partial = first.value.result.path.slice(0, 5);
  expect(partial.some((p) => p.y < 64)).toBe(true);
  const interrupted = vi
    .spyOn(planner, "getPathFromTo")
    .mockImplementation(function* () {
      yield {
        ...first.value,
        result: {
          ...first.value.result,
          path: partial,
          status: "timeout" as const,
        },
      };
    });
  try {
    expect(timberRoute(bot, [near, dry])).toEqual({ target: dry });
    expect(timberRoute(bot, [near])?.target).toEqual(near);
    line(7, "oak_planks");
    expect(timberRoute(bot, [near, dry])).toEqual({ target: near });
  } finally {
    interrupted.mockRestore();
  }
});

it.each(["partial", "success", "timeout"] as const)(
  "does not use the middle of a lake as a timber leg (%s)",
  (status) => {
    const { bot, near, dry, path } = banks();
    const first = path(),
      planner = bot.pathfinder;
    const wet = first.path.filter((p) => p.y === 63);
    expect(wet.length).toBeGreaterThan(0);
    const water = bot.registry.blocksByName.water?.defaultState;
    if (water === undefined) throw Error();
    for (let x = 11; x < 25; x++)
      for (let z = -10; z < 24; z++)
        bot.world.setBlockStateId(new Vec3(x, 63, z), water);
    const original = planner
      .getPathFromTo(
        planner.movements,
        bot.entity.position,
        new pathfinder.goals.GoalNear(near.x, near.y, near.z, 2),
        { timeout: 400, tickTimeout: 400, optimizePath: false },
      )
      .next();
    if (original.done) throw Error();
    const partial = first.path.slice(0, 5);
    const mock = vi
      .spyOn(planner, "getPathFromTo")
      .mockImplementation(function* () {
        yield {
          ...original.value,
          // The generator also yields partial paths before the typed final result.
          result: {
            ...first,
            status: status as typeof first.status,
            path: partial,
          },
        };
      });
    try {
      const report = vi.fn();
      expect(timberRoute(bot, [near], undefined, report)).toBeUndefined();
      expect(report).toHaveBeenCalledWith(
        expect.stringContaining("渡水先未確認"),
        true,
        expect.objectContaining({ y: 63 }),
      );
      expect(timberRoute(bot, [near, dry])?.target).toEqual(dry);
    } finally {
      mock.mockRestore();
    }
  },
);

it("interrupts on the near bank or targets the far bank, never water", () => {
  const { bot, near, path } = banks();
  const wet = path().path.filter((q) => q.y < 64);
  expect(wet.length).toBeGreaterThan(0);
  const route = timberRoute(bot, [near]);
  expect(route?.target).toEqual(near);
  expect(route?.via?.y).toBe(64);
  expect(route?.via?.x).toBeGreaterThanOrEqual(14);
});

it("detours around magma when possible and crosses it when it is the only floor", () => {
  const { line, path } = banks();
  for (let z = -16; z < 32; z++) line(z, "magma_block");
  const required = path();
  expect(required.status).toBe("success");
  expect(required.path.some((q) => q.x === 12)).toBe(true);
  line(10, "stone");
  const detour = path();
  expect(detour.status).toBe("success");
  expect(detour.path.find((q) => q.x === 12)?.z).toBe(10);
  expect(detour.cost).toBeLessThan(required.cost);
});
it("prefers the selected bank but keeps the only crossing and releases it after the operation", () => {
  const { bot, path, near } = banks();
  const moves = bot.pathfinder.movements;
  if (!(moves instanceof NavigationMovements)) throw Error();
  const route = timberRoute(bot, [near]);
  const observation = () =>
    path()
      .path.filter((p) => p.y < 64)
      .map((p) => ({ x: p.x, y: p.y, z: p.z }));
  const original = observation();
  expect(original).toHaveLength(3);
  const normalCost = path().cost;
  const dry = moves.limitWater([]);
  try {
    expect(observation()).toHaveLength(3);
    expect(path().cost).toBeGreaterThan(normalCost);
  } finally {
    dry();
  }
  const permitted = moves.limitWater(route?.crossing ?? []);
  try {
    expect(observation()).toEqual(original);
    expect(path().cost).toEqual(normalCost);
  } finally {
    permitted();
  }
  expect(observation()).toEqual(original);
});
it("reports the checked bank instead of an assumed full route", () => {
  const { bot, near, dry } = banks();
  const report = vi.fn();
  const plan = timberRoute(bot, [near, dry], undefined, report);
  expect(plan?.target).toEqual(dry);
  expect(report).toHaveBeenCalledWith(
    expect.stringMatching(/^候補2 .*費用[\d.]+ .*水中\d+ .*陸路/u),
    false,
  );
});

it.each(["oak_log", "birch_leaves", "grass_block", "dirt"] as const)(
  "permits one supported step below %s only inside an allowed corridor",
  (cover) => {
    const bot = loadedWorld(0);
    const overhead = bot.registry.blocksByName[cover],
      stone = bot.registry.blocksByName.stone,
      water = bot.registry.blocksByName.water;
    if (!overhead || !water || !stone) throw Error();
    const p = new Vec3(8, 64, 7);
    bot.entity.onGround = true;
    bot.entity.position = new Vec3(7.33, 64, 7.7);
    bot.world.setBlockStateId(p.offset(0, 1, 0), overhead.defaultState);
    const target = p.offset(0.84, 0, 0.56);
    if (cover === "grass_block" || cover === "dirt") {
      bot.world.setBlockStateId(p.offset(0, -1, 0), overhead.defaultState);
      expect(pickupEdge(bot, target)).toBeUndefined();
      bot.world.setBlockStateId(p.offset(0, -1, 0), stone.defaultState);
    }
    expect(pickupEdge(bot, target, () => true)).toBeDefined();
    for (const x of [7, 8])
      for (const y of [63, 64, 65])
        expect(
          pickupEdge(bot, target, (q) => q.x !== x || q.y !== y),
        ).toBeUndefined();
    bot.world.setBlockStateId(p.offset(0, 1, 0), stone.defaultState);
    expect(pickupEdge(bot, target)).toBeUndefined();
    bot.world.setBlockStateId(p.offset(0, 1, 0), overhead.defaultState);
    bot.entity.position = new Vec3(7.33, 64, 7.71);
    expect(pickupEdge(bot, target)).toBeUndefined();
    bot.entity.position = new Vec3(7.33, 64, 7.5);
    bot.world.setBlockStateId(p.offset(0, -1, 0), water.defaultState);
    expect(pickupEdge(bot, target)).toBeUndefined();
    bot.world.setBlockStateId(p.offset(0, -1, 0), 0);
    expect(pickupEdge(bot, target)).toBeUndefined();
  },
);

it("follows a longer observed crossing to a firm landing and reconsiders a new bridge", () => {
  const { bot, line } = banks();
  const water = bot.registry.blocksByName.water?.defaultState;
  if (water === undefined) throw Error("missing water");
  for (let x = 14; x < 18; x++)
    for (let z = -16; z < 32; z++)
      bot.world.setBlockStateId(new Vec3(x, 63, z), water);
  const tree = new Vec3(20, 64, 7);
  const wet = timberRoute(bot, [tree]);
  expect(wet?.via).toMatchObject({ x: 18, y: 64 });
  expect(wet?.crossing).toHaveLength(7);
  const plank = bot.registry.blocksByName.oak_planks?.defaultState;
  if (plank === undefined) throw Error("missing bridge");
  line(7, "oak_planks");
  for (let x = 14; x < 18; x++)
    bot.world.setBlockStateId(new Vec3(x, 63, 7), plank);
  expect(timberRoute(bot, [tree])?.crossing).toBeUndefined();
});

it("crosses submerged grass instead of treating it as a bank after a retreat", () => {
  const { bot, near, dry, line } = banks();
  const id = bot.registry.blocksByName.seagrass?.defaultState;
  if (id === undefined) throw Error("missing seagrass");
  for (let z = -16; z < 32; z++)
    bot.world.setBlockStateId(new Vec3(12, 63, z), id);
  const plan = () => timberRoute(bot, [near]);
  for (let attempt = 0; attempt < 2; attempt++) {
    const crossing = plan();
    expect(crossing?.via).toMatchObject({ x: 14, y: 64 });
    expect(crossing?.crossing?.map((cell) => cell.x)).toEqual([11, 12, 13]);
  }
  expect(timberRoute(bot, [near, dry])?.target).toEqual(dry);
  line(7, "oak_planks");
  expect(plan()?.crossing).toBeUndefined();
});

it("compares a broad lake beyond the first relay before trimming the tree list", () => {
  const bot = loadedWorld(3);
  Object.assign(bot, { clearControlStates: vi.fn() });
  Object.assign(bot.inventory, { items: () => [] });
  pathfinder.pathfinder(bot);
  bot.pathfinder.setMovements(new NavigationMovements(bot));
  const lake = bot.registry.blocksByName.water?.defaultState;
  const plank = bot.registry.blocksByName.oak_planks?.defaultState;
  if (lake === undefined || plank === undefined) throw Error("missing blocks");
  for (let x = 22; x <= 39; x++)
    for (let z = -32; z < 48; z++)
      bot.world.setBlockStateId(new Vec3(x, 63, z), lake);
  const forest = Array.from(
    { length: 32 },
    (_, i) => new Vec3(42 + (i % 4), 64, 4 + Math.floor(i / 4)),
  );
  const dry = new Vec3(-34, 64, 7);
  const choose = () => timberRoute(bot, [...forest, dry], bot.entity.position);
  expect(choose()?.target).toEqual(dry);
  expect(timberRoute(bot, forest)?.via?.x).toBeLessThan(22);
  for (let x = 22; x <= 39; x++)
    bot.world.setBlockStateId(new Vec3(x, 63, 7), plank);
  expect(choose()?.target.x).toBe(42);
});

it("replans around a held timber waypoint without repeating a blocked approach or scanning the forest twice", () => {
  const { bot } = banks();
  const w = new Survey(() => bot, "test");
  const trunks = [12, 16, 20].map((x) => ({ x, y: 64, z: 5 }));
  const first = { x: 6, y: 64, z: 5 },
    second = { ...first, z: 9 };
  const trees = vi.spyOn(w, "trees").mockReturnValue(trunks);
  vi.spyOn(w, "block").mockImplementation((p) =>
    p.y === 63
      ? "dirt"
      : p.y === 65
        ? "oak_leaves"
        : p.z === 5
          ? "oak_log"
          : "air",
  );
  vi.spyOn(w, "safeApproach").mockReturnValue(true);
  let shared = false;
  const score = vi.spyOn(w, "timberRoute").mockImplementation((options) => {
    const target = options[0];
    if (!target) return;
    return { target, via: target.x === 12 || shared ? first : second };
  });
  const plan = (held: boolean) =>
    timberStep(
      w,
      w.context(),
      "test",
      (p) => p.x !== 16,
      undefined,
      [],
      undefined,
      (p) => !held || key(p) !== key(first),
    );
  expect(plan(true)).toMatchObject({
    timber: trunks[2],
    op: { kind: "move_to", position: { z: 9.5 } },
  });
  expect(trees).toHaveBeenCalledTimes(1);
  expect(score.mock.calls.map(([o]) => o.map((p) => p.x))).toEqual([
    [12, 20],
    [20],
  ]);
  shared = true;
  expect(plan(true)).toBeUndefined();
  expect(plan(false)?.timber).toEqual(trunks[0]);
});
