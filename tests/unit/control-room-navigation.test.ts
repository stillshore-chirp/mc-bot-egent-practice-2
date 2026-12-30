import { EventEmitter } from "node:events";
import { watchFootfalls } from "../../src/minecraft/footfalls.js";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { Survey } from "../../src/minecraft/survey.js";
import { it, expect, vi } from "vitest";
import { Prospect } from "../../src/control/prospect.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

it("only ranks the confirmed routine crossing in a mixed sequence of supply moves", async () => {
  const { room, store, world } = setup();
  const bot = Object.assign(new EventEmitter(), {
    health: 20,
    game: { dimension: "overworld" },
    entity: { onGround: true, position: new Vec3(0.5, 70, 0.5) },
    blockAt: () => ({ boundingBox: "block", name: "stone" }),
  });
  let now = 100;
  Object.assign(world, {
    watchFootfalls: () => watchFootfalls(bot as unknown as Bot, () => now),
  });
  let far = false;
  const move = async (
    kind: "flat" | "retreat" | "gap" | "normal" | "cancel",
  ) => {
    bot.entity.position = new Vec3(0.5, 70, 0.5);
    far = !far;
    const y = kind === "flat" ? 70 : 71;
    await room.supply(
      {
        phase: "通行確認",
        op: {
          kind: "move_to",
          position: { x: far ? 3.5 : 2.5, y, z: 0.5 },
          range: 0.5,
        },
        ...(kind === "retreat" ? { retreat: true as const } : {}),
      },
      async () => {
        const tick = (ms: number) => {
          now += ms;
          bot.emit("physicsTick");
        };
        for (let i = 0; i < 4; i++) tick(100);
        bot.entity.position = new Vec3(1.5, y, 0.5);
        tick(kind === "gap" ? 500 : 100);
        bot.entity.position = new Vec3(2.5, y, 0.5);
        tick(200);
        if (far) {
          bot.entity.position = new Vec3(3.5, y, 0.5);
          tick(200);
        }
        return kind === "cancel" ? null : view;
      },
      () => true,
    );
    expect(bot.eventNames()).toEqual([]);
  };
  await move("flat");
  await move("flat");
  await move("retreat");
  await move("gap");
  await move("cancel");
  await move("normal");
  expect(store.traffic.read(view.dimension)).toMatchObject({
    legs: 4,
    gaps: 1,
    candidates: [],
  });
  await move("normal");
  expect(store.traffic.read(view.dimension)).toMatchObject({
    legs: 5,
    gaps: 1,
    candidates: [{ kind: "step", forward: 2, reverse: 0, ms: 1000 }],
  });
});

it("bounds false successes with no movement and exposes an actionable wait", async () => {
  const { add, run, state, room } = setup();
  await add({ kind: "move", target });
  for (let n = 0; n < 5; n++) await run();
  expect(state().jobs[0]?.phase).toContain("経路");
  expect(room.ready()).toBeUndefined();
});

it.each(["clear", "flat", "closed", "locked", "seagrass"])(
  "rechecks the raised lip of a short wading exit (%s)",
  async (mode) => {
    const { world, blocks, room, send } = setup();
    const ctx = world.context();
    const position = { x: 0.774, y: 70.062, z: 0.7 };
    Object.assign(world, { context: () => ({ ...ctx, position }) });
    const wet = {
      ...view,
      self: { ...view.self, inWater: true, oxygen: null },
    };
    for (const z of [0, -1, 1]) {
      blocks.set(key({ ...origin, z, y: 69 }), "stone");
      blocks.set(
        key({ ...origin, z }),
        z === 1 && mode === "flat"
          ? "air"
          : z === 0
            ? mode === "seagrass"
              ? "seagrass"
              : "water"
            : "stone",
      );
    }
    const lip = { ...origin, z: 1 };
    if (mode === "locked")
      await send({ op: "mode", mode: "auto", locks: ["move_to"] });
    if (mode === "closed")
      await send({
        op: "zone",
        zone: { kind: "deny", a: lip, b: { ...lip, y: 72 } },
      });
    const first = room.provision(wet, () => false);
    if (mode === "locked") {
      expect(first?.op?.kind).not.toBe("move_to");
      return;
    }
    if (mode === "flat") {
      expect(first?.op).toMatchObject({
        kind: "move_to",
        position: { y: 70, z: 1.5 },
      });
      expect(first?.swim).toBeUndefined();
      return;
    }
    if (mode === "closed") {
      expect(first?.swim).toEqual({ ...origin, z: -1, y: 71 });
      return;
    }
    expect(first?.swim).toEqual({ ...lip, y: 71 });
    expect(first?.guardSwim?.()).toBe(true);
    blocks.set(key({ ...lip, y: 72 }), "stone");
    expect(first?.guardSwim?.()).toBe(false);
    if (!first) throw Error();
    await room.supply(
      first,
      async () => null,
      () => true,
    );
    blocks.delete(key({ ...lip, y: 72 }));
    expect(room.provision(wet, () => false)?.swim).toEqual({
      ...origin,
      z: -1,
      y: 71,
    });
  },
);

it.each(["arrival", "short", "elsewhere", "interrupted"] as const)(
  "saves a witnessed patrol visit before retreat (%s)",
  async (condition) => {
    const { room, add, state } = setup();
    const end = { ...origin, x: 12 };
    await add({ kind: "patrol", route: [end, { ...origin, x: 5 }] });
    const job = room.ready();
    if (!job) throw Error();
    const captured: Point[] = [];
    const run = () =>
      room.run(
        job,
        view,
        async (op) => {
          if (op.kind !== "move_to") throw Error();
          captured.push(op.position);
          const dimension =
            condition === "elsewhere" ? "the_nether" : "overworld";
          return condition === "interrupted"
            ? null
            : {
                ...view,
                dimension,
                self: {
                  ...view.self,
                  position: {
                    ...op.position,
                    dimension,
                    x: condition === "short" ? 10 : op.position.x,
                  },
                },
              };
        },
        () => true,
      );
    await run();
    expect(state().jobs[0]?.cursor).toBe(condition === "arrival" ? 1 : 0);
    // The next observation already puts the player back at the origin.
    if (condition === "arrival") {
      await run();
      expect(captured.map((p) => p.x)).toEqual([12.5, 5.5]);
      expect(state().jobs[0]?.cursor).toBe(2);
    }
  },
);

it("preserves a patrol through repeated defensive interruptions without hiding a real stall", async () => {
  const { room, add, state } = setup();
  await add({ kind: "patrol", route: [{ ...origin, x: 12 }, target] });
  const j = room.ready();
  if (!j) throw Error();
  for (let i = 0; i < 6; i++) {
    let current = true;
    await room.run(
      j,
      view,
      async () => {
        current = false;
        return null;
      },
      () => current,
    );
  }
  expect(state().jobs[0]).toMatchObject({
    cursor: 0,
    tries: 0,
    status: "working",
  });
  // A move that completes without making any progress still counts.
  const stationary = vi.fn(async () => view);
  for (let i = 0; i < 4; i++) await room.run(j, view, stationary, () => true);
  expect(state().jobs[0]?.status).toBe("working");
  await room.run(j, view, stationary, () => true);
  expect(stationary).toHaveBeenCalledTimes(4);
  expect(state().jobs[0]).toMatchObject({ cursor: 0, status: "waiting" });
});

it("pauses at the exact unvisited patrol point when a fence cuts off the route", async () => {
  const { room, add, state, blocks } = setup();
  for (let x = 0; x <= 46; x++)
    blocks.set(key({ x, y: 69, z: 0 }), "grass_block");
  blocks.set(key({ ...origin, x: 1 }), "oak_fence");
  await add({ kind: "patrol", route: [origin, { ...origin, x: 45 }] });
  const job = room.ready();
  if (!job) throw Error();
  const execute = vi.fn(async () => null);
  for (let i = 0; i < 3; i++) await room.run(job, view, execute, () => true);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(state().jobs[0]).toMatchObject({ cursor: 1, status: "waiting" });
  expect(state().jobs[0]?.phase).toContain("2地点目");
  expect(room.ready()).toBeUndefined();
});

it.each(["clear", "blocked", "denied", "hazard"] as const)(
  "checks a bounded patrol detour and preserves the route order (%s)",
  async (condition) => {
    const { room, add, state, blocks, world, send } = setup();
    const end = { ...origin, x: 12 };
    for (let x = 0; x <= 12; x++)
      for (let z = 0; z <= 2; z++)
        blocks.set(key({ x, y: 69, z }), "grass_block");
    for (let z = 0; z <= 1; z++)
      blocks.set(key({ x: 1, y: 70, z }), "cobblestone_wall");
    if (condition === "denied")
      await send({
        op: "zone",
        zone: {
          kind: "deny",
          a: { ...origin, x: 1, z: 2 },
          b: { ...origin, x: 1, z: 2 },
        },
      });
    Object.assign(world, { safeApproach: () => condition !== "hazard" });
    await add({ kind: "patrol", route: [end, target] });
    const j = room.ready();
    if (!j) throw Error();
    const calls: Point[] = [];
    const execute = async (op: PlayerOperation) => {
      if (op.kind !== "move_to") throw Error();
      calls.push(op.position);
      if (calls.length === 1 || condition === "blocked") return null;
      const ctx = world.context();
      world.context = () => ({ ...ctx, position: op.position });
      return view;
    };
    const run = () => room.run(j, view, execute, () => true);
    await run();
    await run();
    expect(state().jobs[0]?.cursor).toBe(0);
    if (condition === "denied") {
      expect(calls).toHaveLength(1);
      expect(state().jobs[0]?.status).toBe("waiting");
      return;
    }
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toEqual(calls[0]);
    if (condition === "blocked") {
      expect(state().jobs[0]?.status).toBe("waiting");
      return;
    }
    await run();
    expect(calls[2]).toEqual(calls[0]);
    await run();
    expect(state().jobs[0]).toMatchObject({ cursor: 1, tries: 0 });
    await run();
    await run();
    await run();
    expect(state().jobs[0]?.status).toBe("done");
  },
);

it("keeps the actual range of a ray across level ground and checks the first hit", () => {
  const p = new Vec3(18, 69, 0);
  let first = p;
  const ray = vi.fn((_origin: Vec3, _direction: Vec3, distance: number) =>
    distance >= 18 ? { position: first } : null,
  );
  const bot = {
    entity: { position: new Vec3(0.5, 70, 0.5), eyeHeight: 1.62 },
    blockAt: () => ({ position: p, boundingBox: "block" }),
    canSeeBlock: () => false,
    world: { raycast: ray },
  } as unknown as Bot;
  const w = new Survey(() => bot, "test");
  const feet = p.offset(0, 1, 0);
  expect(w.visibleFloor(feet)).toBe(false);
  expect(w.visibleFloor(feet, true)).toBe(true);
  expect(ray.mock.calls[0]?.[1].norm()).toBeCloseTo(1);
  first = new Vec3(9, 70, 0);
  expect(w.visibleFloor(feet, true)).toBe(false);
});

it("reaches a dry step by walking around a pond and ignores a nearer flat beach", () => {
  const { world, store, agent } = setup();
  const s = roomSchema.parse({
    landmarks: { home: origin },
    repairs: [
      {
        position: { ...origin, x: -1 },
        item: "glass",
        dimension: "overworld",
        evidence: "blast",
        at: Date.now() - 20000,
      },
    ],
  });
  store.writeRoom(s);
  const stock = { torch: 8, bread: 4, stone_pickaxe: 1, stone_sword: 1 };
  let bridge = true;
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    safeApproach: () => true,
    visibleFloor: () => false,
    ironSites: () => [target],
    block: (p: Point) => {
      if (key(p) === key(target)) return "furnace";
      if (p.y < 69) return "stone";
      if (p.y > 69) return "air";
      if (p.x === 14) return bridge && p.z === 16 ? "birch_stairs" : "water";
      if (p.x === 35) return "air";
      return (p.x === 10 || p.x === 34) && p.z === 0 ? "sand" : "grass_block";
    },
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(
      { ...view, perception: { ...view.perception, entities: [], blocks: [] } },
      () => false,
    );
  const approach = next();
  expect(approach?.shore?.x).toBeGreaterThan(30);
  expect(approach?.op?.kind).toBe("move_to");
  bridge = false;
  expect(next()?.shore).toBeUndefined();
});

it("prefers cover on a revisited route and uses other valid routes without it", () => {
  const { world } = setup();
  const recent = [
    { ...origin, x: 18 },
    ...Array.from({ length: 8 }, (_, i) => ({ ...origin, x: -35, z: i })),
  ];
  let cover = true,
    water = false;
  const w = {
    ...world,
    block: (p: Point) =>
      p.y === 69 ? (water && p.x === 8 ? "water" : "grass_block") : "air",
    safeApproach: (p: Point, purpose?: string) =>
      purpose !== "travel" ||
      (cover && p.x > 14 && p.x <= 21 && Math.abs(p.z) < 2),
  };
  const next = (trip = new Prospect(), blocked = false) =>
    trip.plan(w, world.context(), origin, (p) => blocked && p.x > 10, recent);
  expect(next()?.survey).toEqual({ x: 18, y: 70, z: 0 });
  expect(next(new Prospect(), true)?.survey.x ?? 0).toBeLessThanOrEqual(10);
  cover = false;
  expect(next()?.survey).toBeDefined();
  cover = true;
  water = true;
  expect(next()?.survey).not.toEqual({ x: 18, y: 70, z: 0 });
  water = false;
  const trip = new Prospect();
  const first = next(trip);
  if (!first) throw Error();
  trip.recordResult(first, false, recent);
  expect(next(trip)?.survey).not.toEqual(first.survey);
  expect(recent).toHaveLength(9);
});

it("requires an actual ray to the supporting floor beside the torch", () => {
  const p = new Vec3(1, 69, 0),
    t = p.offset(0, 1, 0);
  let covered = false;
  const bot = {
    entity: { position: new Vec3(0.5, 70, 0.5), eyeHeight: 1.62 },
    blockAt: (v: Vec3) =>
      v.equals(t) ? { name: "torch" } : { position: p, boundingBox: "block" },
    world: {
      raycast: (_eye: Vec3, d: Vec3) => ({
        position: covered || Math.abs(d.z) < 0.05 ? t : p,
      }),
    },
  } as unknown as Bot;
  const survey = new Survey(() => bot, "test");
  expect(survey.visibleFloor(t, true)).toBe(true);
  covered = true;
  expect(survey.visibleFloor(t, true)).toBe(false);
});

it("dispatches a newly reachable supply route from unchanged feet after repeated cooldowns", async () => {
  const { room, world } = setup();
  const now = vi.spyOn(Date, "now");
  try {
    let at = Date.now();
    now.mockImplementation(() => at);
    const back = {
      phase: "return",
      op: { kind: "move_to" as const, position: target, range: 0.5 },
      survey: target,
      returning: true,
    };
    const execute = vi.fn(async () => null as PlayerBodyObservation | null);
    for (let n = 0; n < 4; n++) {
      await room.supply(back, execute, () => true);
      at += 60001;
    }
    expect(execute).toHaveBeenCalledTimes(4);
    const state = world.context();
    execute.mockImplementation(async () => {
      world.context = () => ({ ...state, position: target });
      return view;
    });
    await room.supply(back, execute, () => false);
    expect(execute).toHaveBeenCalledTimes(4);
    await room.supply(back, execute, () => true);
    expect(execute).toHaveBeenCalledTimes(5);
    expect(world.context().position).toEqual(target);
  } finally {
    now.mockRestore();
  }
});

it("keeps rapid repeated movement bounded until the failure deadline", async () => {
  const { room } = setup();
  const step = {
    phase: "approach",
    op: { kind: "move_to" as const, position: target, range: 0.5 },
  };
  const execute = vi.fn(async () => null);
  for (let n = 0; n < 6; n++) await room.supply(step, execute, () => true);
  expect(execute).toHaveBeenCalledTimes(3);
});

it.each([
  "granite",
  "andesite",
  "diorite",
  "tuff",
  "deepslate",
  "cobbled_deepslate",
  "magma_block",
  "lava",
  "air",
  "blocked",
  "protected",
])(
  "walks to a flat bank over a continuous cave floor (%s)",
  async (material) => {
    const { world, blocks, room, send } = setup();
    const position = { x: 0.66, y: 70, z: 0.7 };
    const ctx = world.context();
    Object.assign(world, { context: () => ({ ...ctx, position }) });
    for (const x of [0, -1, -2]) {
      blocks.set(
        key({ ...origin, x, y: 69 }),
        x === 0
          ? "granite"
          : x === -2
            ? "stone"
            : material === "protected" || material === "blocked"
              ? "granite"
              : material,
      );
      if (x !== -2) blocks.set(key({ ...origin, x }), "water");
      blocks.set(key({ ...origin, x, y: 72 }), "cobblestone");
    }
    if (material === "blocked")
      blocks.set(key({ ...origin, x: -1, y: 71 }), "stone");
    if (material === "protected") {
      const p = { ...origin, x: -1 };
      await send({
        op: "zone",
        zone: { kind: "deny", a: p, b: { ...p, y: 71 } },
      });
    }
    const wet = { ...view, self: { ...view.self, inWater: true, oxygen: 20 } };
    const step = room.provision(wet, () => false);
    if (
      ["air", "magma_block", "lava", "blocked", "protected"].includes(material)
    )
      expect(step?.op?.kind).not.toBe("move_to");
    else
      expect(step?.op).toMatchObject({
        kind: "move_to",
        position: { x: -1.5, y: 70, z: 0.5 },
      });
  },
);
