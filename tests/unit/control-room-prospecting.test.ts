import {
  initial as initialExperience,
  address,
  record,
  observe,
} from "../../src/control/outcomes.js";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { Survey } from "../../src/minecraft/survey.js";
import { randomUUID } from "node:crypto";
import { it, expect, vi, onTestFinished } from "vitest";
import { workshopExit } from "../../src/control/workshop-access.js";
import { Prospect } from "../../src/control/prospect.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { origin, view, setup } from "./control-room-fixture.js";

it("bounds a resource search in any weather, evaluates each approach and returns to known storage", () => {
  const { world } = setup();
  const w = {
    ...world,
    block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
    safeApproach: (p: Point) => p.x <= 0,
  };
  const c = world.context();
  const trip = new Prospect();
  const next = () => trip.plan(w, c, origin, () => false);
  expect(trip.plan(w, c, undefined, () => false)).toBeUndefined();
  expect(trip.plan(w, c, origin, () => true)).toBeUndefined();
  expect(
    trip.plan(w, { ...c, tick: 14000, rain: true }, origin, () => false),
  ).toEqual(next());
  for (let i = 0; i < 3; i++) {
    const a = next();
    if (!a) throw Error("expected a bounded trip");
    expect(a.returning).toBe(false);
    expect(a.survey.x).toBeLessThanOrEqual(0);
    expect(next()?.survey).toEqual(a.survey);
    trip.recordResult(a, true);
    c.position = a.survey;
  }
  const home = next();
  if (!home) throw Error();
  expect(home.survey).toEqual(origin);
  expect(home.returning).toBe(true);
  trip.recordResult(home, true);
  expect(next()).toBeUndefined();
});

it("separates failed survey attempts from retained arrivals, even when a stale result is returned", async () => {
  const { world, store, agent } = setup();
  const c = world.context();
  const w = {
    ...world,
    context: () => c,
    block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
    safeApproach: () => true,
  };
  const trip = new Prospect();
  const first = trip.plan(w, c, origin, () => false);
  if (!first) throw Error();
  const room = new ControlRoom(store, w, agent);
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).prospect).toEqual([]);
  await room.supply(
    first,
    async () => view,
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).prospect).toEqual([]);
  c.position = {
    ...first.survey,
    x: first.survey.x - 1,
    z: first.survey.z - 1,
  };
  await room.supply(
    first,
    async () => view,
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).prospect).toEqual([first.survey]);
});

it("requires a connected alternative after a miss and caps even an empty trip", () => {
  const { world } = setup();
  const c = world.context();
  const w = {
    ...world,
    block: (p: Point) =>
      p.y === 69 ? (p.x === -3 ? "water" : "grass_block") : "air",
    safeApproach: () => true,
  };
  const recent: Point[] = [];
  const trip = new Prospect();
  const next = () => trip.plan(w, c, origin, () => false, recent);
  const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
  try {
    for (let i = 0; i < 3; i++) {
      const leg = next();
      if (!leg || leg.returning) throw Error();
      expect(leg.survey.x).toBeGreaterThan(-3);
      trip.recordResult(leg, false, recent);
    }
    expect(next()).toBeUndefined();
    expect(recent).toEqual([]);
    clock.mockReturnValue(69000);
    expect(next()).toBeUndefined();
    clock.mockReturnValue(70001);
    c.tick = 13000;
    expect(next()).toBeDefined();
    c.tick = 3000;
    expect(next()).toBeDefined();
  } finally {
    clock.mockRestore();
  }
});

it("retains explored ground across restarts and widens a dry search without using a buried ore map", () => {
  const { world } = setup();
  const map = {
    ...world,
    safeApproach: () => true,
    block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
  };
  const c = world.context();
  const recent = [20, 22, 24].map((x) => ({ ...origin, x }));
  const trip = new Prospect();
  const first = trip.plan(map, c, origin, () => false, recent);
  if (!first) throw Error("Expected a new bearing");
  expect(first.survey.z).not.toBe(0);
  trip.recordResult(first, true, recent);
  c.position = first.survey;
  const outer = trip.plan(map, c, origin, () => false, recent);
  if (!outer) throw Error("Expected a longer second leg");
  expect(Math.hypot(outer.survey.x, outer.survey.z)).toBeGreaterThan(40);
  const saved = roomSchema.parse({ prospect: recent });
  const other = new Prospect().plan(
    map,
    world.context(),
    origin,
    () => false,
    saved.prospect,
  );
  expect(other?.survey).not.toEqual(first.survey);
});

it("leaves repeated survey rings for a visible connected rock bench without following buried ore", () => {
  const { world } = setup(),
    c = world.context();
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -16 - i,
    y: 70,
    z: -14,
  }));
  let visible = true,
    cut = false;
  const map = {
    ...world,
    safeApproach: () => true,
    visibleFloor: () => visible,
    block: (p: Point) => {
      const rocky = p.x >= 10 && p.x <= 15 && p.z >= 4 && p.z <= 8;
      if (p.y === 69)
        return cut && p.x === 8 ? "water" : rocky ? "andesite" : "grass_block";
      return p.y < 69 ? "iron_ore" : "air";
    },
  };
  const trip = new Prospect();
  const next = (rain = false, blocked = false) =>
    trip.plan(
      map,
      { ...c, rain },
      origin,
      (p) => blocked && p.x >= 9,
      recent,
      undefined,
      true,
    );
  const first = next();
  expect(first?.survey.y).toBe(70);
  const onRock = (w: ReturnType<typeof next>) =>
    w && map.block({ ...w.survey, y: w.survey.y - 1 }) === "andesite";
  expect(onRock(first)).toBe(true);
  expect(recent).toHaveLength(12);
  expect(next()).toEqual(first);
  cut = true;
  expect(onRock(next())).not.toBe(true);
  cut = false;
  visible = false;
  expect(onRock(next())).not.toBe(true);
  visible = true;
  expect(onRock(next(false, true))).not.toBe(true);
  expect(onRock(next(true))).toBe(true);
  if (first) trip.recordResult(first, true, recent);
  expect(onRock(next())).not.toBe(true);
});

it("follows connected stone descents in low light without using a hidden resource as a beacon", () => {
  const { world } = setup();
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -18 - i,
    y: 70,
    z: 0,
  }));
  let torches = true,
    broken = false,
    buried = "iron_ore",
    exposed = false,
    covered = true,
    lit = true;
  const w = {
    ...world,
    blockLight: () => (lit ? 8 : 0),
    safeApproach: (p: Point, purpose?: string) =>
      covered && (purpose === "travel" ? p.x > 16 : !(exposed && p.x === 10)),
    visibleFloor: () => false,
    block: (p: Point) => {
      const floor = 69 - Math.min(12, Math.max(0, p.x - 10));
      if (p.z !== 0) return p.y === 69 ? "water" : "air";
      if (p.y < floor) return buried;
      if (p.y === floor) return broken && p.x === 13 ? "lava" : "stone";
      if (p.y === floor + 1 && p.x === 22 && torches) return "torch";
      return "air";
    },
  };
  const next = (rain = false, blocked = false) =>
    new Prospect().plan(
      w,
      { ...world.context(), rain },
      origin,
      (p) => blocked && p.x === 14,
      recent,
      undefined,
      true,
    );
  expect(next()?.survey).toEqual({ x: 22, y: 58, z: 0 });
  exposed = true;
  expect(next()?.survey.y).toBe(58);
  exposed = false;
  buried = "stone";
  expect(next()?.survey.y).toBe(58);
  expect(next(true)?.survey.y).toBe(58);
  expect(next(false, true)?.survey.y).not.toBe(58);
  covered = false;
  expect(next()?.survey.y).toBe(58);
  covered = true;
  lit = false;
  expect(next()?.survey.y).toBe(58);
  lit = true;
  broken = true;
  expect(next()?.survey.y).not.toBe(58);
  broken = false;
  torches = false;
  expect(next()?.survey.y).not.toBe(58);
});

it("climbs a lit return leg after restart and never records it as a survey or a completed return", () => {
  const { world } = setup();
  const low = { x: 58, y: 54, z: 0 };
  const history = [low];
  let gap = false,
    exposed = false,
    dark = false;
  const w = {
    ...world,
    blockLight: () => (dark ? 0 : 6),
    block: (p: Point) =>
      p.z !== 0 || (gap && p.x === 55)
        ? "air"
        : p.y === 69 - Math.min(16, Math.max(0, p.x - 42))
          ? "stone"
          : "air",
    safeApproach: (p: Point) => !(exposed && p.x === 54),
  };
  const trip = new Prospect();
  const next = () =>
    trip.plan(
      w,
      { ...world.context(), position: low },
      origin,
      () => false,
      history,
    );
  gap = true;
  expect(next()).toMatchObject({
    survey: origin,
    returning: true,
    op: { kind: "move_to" },
  });
  gap = false;
  dark = true;
  expect(next()?.returning).toBe(true);
  dark = false;
  exposed = true;
  expect(next()?.returning).toBe(true);
  exposed = false;
  const leg = next();
  if (!leg?.via) throw Error();
  expect(leg.returning).toBe(true);
  expect(leg.survey.y).toBeGreaterThan(60);
  expect(leg.phase).not.toContain("拠点に戻る");
  trip.recordResult(leg, true, history);
  expect(history).toEqual([low]);
  const home = trip.plan(
    { ...w, safeApproach: () => true },
    { ...world.context(), position: leg.survey },
    origin,
    () => false,
    history,
  );
  expect(home).toMatchObject({ returning: true, survey: origin });
  if (!home) throw Error();
  trip.recordResult(home, true, history);
  expect(history).toEqual([low]);
});

it("continues along lit steps from the third waypoint with a safe return route regardless of time", () => {
  const { world } = setup();
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -18 - i,
    y: 70,
    z: 0,
  }));

  const w = {
    ...world,
    blockLight: () => 8,
    safeApproach: () => true,
    block: (p: Point) => {
      const floor = 69 - Math.max(0, p.x - 38);
      if (p.z !== 0) return "air";
      if (p.y === floor) return "stone";
      if (p.y === floor + 1 && [55, 90].includes(p.x)) return "torch";
      return "air";
    },
  };
  const trip = new Prospect();
  const next = (position: Point, tick = 200) =>
    trip.plan(
      w,
      { ...world.context(), position, tick },
      origin,
      () => false,
      recent,
      undefined,
      true,
    );
  let deep: Point = origin;
  for (const x of [30, 55, 85]) {
    const leg = next(deep);
    expect(leg?.survey.x).toBe(x);
    if (!leg) throw Error();
    trip.recordResult(leg, true, recent);
    deep = leg.survey;
  }
  expect(next(deep, 16400)).toEqual(next(deep));
  const last = next(deep);
  expect(last?.survey).toEqual({ x: 90, y: 18, z: 0 });
  if (!last) throw Error();
  trip.recordResult(last, true, recent);
  expect(next(last.survey)?.via).toBe(true);
});

it("persists a stall detected without an action exactly once across reconnects", () => {
  const { store, world, agent, state } = setup();
  const clock = vi.spyOn(Date, "now").mockReturnValue(2_000_000);
  try {
    const exp = initialExperience("overworld", Date.now() - 900_000);
    exp.last = Date.now() - 5000;
    store.writeRoom({ ...state(), experience: exp });
    const room = new ControlRoom(store, world, agent);
    const write = vi.spyOn(store, "writeRoom");
    expect(room.provision(view, () => false, "preview")).toBeUndefined();
    expect(state().experience).toMatchObject({
      alarm: "鉄の工程が15分停滞",
      switched: 2_000_000,
    });
    expect(write).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(2_010_000);
    const reopened = new ControlRoom(store, world, agent);
    expect(reopened.provision(view, () => false, "preview")).toBeUndefined();
    expect(state().experience?.switched).toBe(2_000_000);
    expect(write).toHaveBeenCalledTimes(1);
    const stocked = {
      ...world,
      context: () => ({
        ...world.context(),
        stock: {
          iron_sword: 1,
          iron_pickaxe: 1,
          iron_axe: 1,
          iron_shovel: 1,
          iron_hoe: 1,
          iron_chestplate: 1,
          iron_helmet: 1,
          iron_leggings: 1,
          iron_boots: 1,
          bread: 8,
          torch: 12,
          shield: 1,
        },
      }),
    };
    clock.mockReturnValue(2_020_000);
    new ControlRoom(store, stocked, agent).provision(
      view,
      () => false,
      "preview",
    );
    expect(state().experience?.alarm).toBe("");
    expect(write).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(2_030_000);
    new ControlRoom(store, world, agent).provision(
      view,
      () => false,
      "preview",
    );
    expect(state().experience?.alarm).toBe("");
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});

it("retains confirmed local inspections through a reload without blacklisting changed ground", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { world } = setup();
    let ground = "andesite";
    const w = {
      ...world,
      safeApproach: () => true,
      block: (p: Point) =>
        p.y !== 69 ? "air" : p.x === 10 && p.z === 0 ? ground : "grass_block",
    };
    const c = w.context();
    const memory = initialExperience(c.dimension, Date.now());
    const pause = () => {
      const trip = new Prospect();
      const outbound = trip.plan(w, c, origin, () => false);
      if (!outbound) throw Error();
      trip.recordResult(outbound, true);
      const back = trip.plan(
        w,
        { ...c, position: outbound.survey, food: 13 },
        origin,
        () => false,
      );
      if (!back?.returning) throw Error();
      trip.recordResult(back, true);
      return trip;
    };
    const next = (trip: Prospect, e = memory) =>
      trip.inspect(
        w,
        c,
        origin,
        () => false,
        [],
        true,
        false,
        () => true,
        e,
      );
    const first = pause();
    const site = next(first);
    if (!site) throw Error();
    expect(next(first)).toEqual(site);
    first.recordInspection(site.inspection, false, w, memory);
    const retry = pause();
    expect(next(retry)).toEqual(site);
    retry.recordInspection(site.inspection, true, w, memory);
    const restored = roomSchema.parse(
      JSON.parse(JSON.stringify({ experience: memory })),
    ).experience;
    if (!restored) throw Error();
    expect(next(pause(), restored)).toBeUndefined();
    expect(next(pause(), { ...restored, dimension: "the_nether" })).toEqual(
      site,
    );
    ground = "granite";
    expect(next(pause(), restored)).toEqual(site);
    ground = "andesite";
    vi.advanceTimersByTime(900001);
    expect(next(pause(), restored)).toEqual(site);
  } finally {
    vi.useRealTimers();
  }
});

it("changes direction after a missed outcrop at the same footing without banning the only exit", () => {
  const { world } = setup();
  const w = {
    ...world,
    block: (p: Point) =>
      p.y !== 69
        ? "air"
        : p.z === 0 && [7, 16, -21].includes(p.x)
          ? "andesite"
          : "grass_block",
  };
  const c = w.context();
  const memory = initialExperience(c.dimension, Date.now());
  const trip = new Prospect();
  trip.plan(w, c, origin, () => false);
  trip.recordResult({ returning: true, survey: origin, phase: "return" }, true);
  const deadline = trip.resumeAt;
  const next = (position = origin, west = true) =>
    trip.inspect(
      w,
      { ...c, position },
      origin,
      () => false,
      [],
      true,
      false,
      (step) => west || (step.op?.kind === "move_to" && step.op.position.x > 0),
      memory,
    );
  const first = next();
  if (first?.inspection.x !== 7) throw Error();
  trip.recordInspection(first.inspection, false, w, memory);
  expect(memory.inspections ?? []).toHaveLength(0);
  expect(next(origin, false)?.inspection.x).toBe(16);
  expect(next({ ...origin, x: 3 })?.inspection.x).toBe(16);
  const other = next({ ...origin, z: 0.8 });
  expect(other?.inspection.x).toBe(-21);
  if (!other) throw Error();
  expect(next()).toEqual(other);
  trip.recordInspection(other.inspection, true, w, memory);
  expect(memory.inspections?.map((p) => p.x)).toEqual([-21]);
  expect(next()?.inspection.x).toBe(16);
  expect(trip.resumeAt).toBe(deadline);
});

it("keeps an interrupted return, failed inspection and real survey arrival distinct", () => {
  const { world } = setup();
  const w = {
    ...world,
    safeApproach: () => true,
    block: (p: Point) =>
      p.y !== 69 ? "air" : p.x === 10 && p.z === 0 ? "andesite" : "grass_block",
  };
  const c = w.context();
  const trip = new Prospect();
  const recent: Point[] = [];
  const outbound = trip.plan(w, c, origin, () => false, recent);
  if (!outbound) throw Error();
  trip.recordResult(outbound, true, recent);
  const back = trip.plan(
    w,
    { ...c, position: outbound.survey, food: 13 },
    origin,
    () => false,
    recent,
  );
  if (!back?.returning) throw Error();
  const inspect = (avoid = (p: Point) => p.x > 15) =>
    trip.inspect(
      w,
      c,
      origin,
      avoid,
      recent,
      true,
      false,
      () => true,
      undefined,
    );
  trip.recordResult(back, false, recent);
  expect(inspect()).toBeUndefined();
  trip.recordResult(back, true, recent);
  expect(inspect((p) => p.x === 4)).toBeUndefined();
  expect(inspect((p) => p.x === 10)).toBeUndefined();
  const site = inspect();
  expect(site?.inspection).toEqual({ ...origin, x: 10 });
  if (!site) throw Error();
  expect(inspect()).toEqual(site);
  trip.recordInspection(site.inspection, false, w, undefined);
  expect(inspect()).toBeUndefined();
  expect(recent).toEqual([outbound.survey]);
});

it.each([true, false])(
  "uses fresh sectors across stairs and commits only after arrival (%s)",
  (arrived) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { world } = setup();
      const c = world.context();
      const w = {
        ...world,
        block: (p: Point): string => (p.y === 69 ? "grass_block" : "air"),
        safeApproach: () => true,
      };
      const recent: Point[] = [];
      const trip = new Prospect();
      const start = trip.plan(w, c, origin, () => false, recent);
      if (!start) throw Error();
      trip.recordResult(start, true, recent);
      const back = trip.plan(
        w,
        { ...c, position: start.survey, food: 13 },
        origin,
        () => false,
        recent,
      );
      if (!back?.returning) throw Error();
      trip.recordResult(back, true, recent);
      const fresh = () =>
        trip.reconsider(
          w,
          c,
          origin,
          () => false,
          recent,
          () => true,
        );
      expect(fresh()).toBeUndefined();
      vi.advanceTimersByTime(22000);
      expect(
        trip.reconsider(
          w,
          c,
          origin,
          () => true,
          recent,
          () => true,
        ),
      ).toBeUndefined();
      expect(
        trip.reconsider(
          w,
          c,
          origin,
          () => false,
          recent,
          () => false,
        ),
      ).toBeUndefined();
      c.rain = true;
      expect(fresh()).toBeDefined();
      c.rain = false;
      const flat = w.block;
      const exit = (p: Point) => Math.abs(p.x) + Math.abs(p.z) === 1;
      w.block = (p) => (exit(p) && p.y === 69 ? "water" : flat(p));
      expect(fresh()).toBeUndefined();
      const stairs = (p: Point) =>
        exit(p) && p.y === 69 ? "birch_stairs" : flat(p);
      w.block = (p) => (exit(p) && p.y === 71 ? "stone" : stairs(p));
      expect(fresh()).toBeUndefined();
      w.block = stairs;
      w.safeApproach = () => false;
      expect(fresh()?.op?.kind).toBe("move_to");
      w.safeApproach = () => true;
      const blocked = fresh();
      if (!blocked) throw Error();
      trip.recordInspection(blocked.survey, false, w, undefined);
      const step = fresh();
      expect(step).toBeDefined();
      if (!step) throw Error();
      expect(
        Math.hypot(
          step.survey.x - blocked.survey.x,
          step.survey.z - blocked.survey.z,
        ),
      ).toBeGreaterThanOrEqual(10);
      expect(step.survey).not.toEqual(start.survey);
      expect(fresh()).toEqual(step);
      trip.recordResult(step, arrived, recent);
      if (arrived) {
        expect(recent).toEqual([start.survey, step.survey]);
        expect(trip.localWork(Date.now(), c.dimension)).toBe(false);
        return;
      }
      expect(recent).toEqual([start.survey]);
      expect(fresh()).toBeUndefined();
      expect(trip.localWork(Date.now(), c.dimension)).toBe(true);
      vi.advanceTimersByTime(160000);
      expect(trip.localWork(Date.now(), c.dimension)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("finds a connected surface spur between bearings during rest without spending it on preview", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { world } = setup();
    const c = world.context();
    let open = false,
      spur = false;
    const w = {
      ...world,
      block: (p: Point): string => {
        if (p.y !== 69) return "air";
        if (!spur) return "grass_block";
        if (p.x !== 0 || p.z > 0 || p.z < -26) return "air";
        return p.z === -26 ? (open ? "dirt" : "air") : "cobblestone";
      },
      safeApproach: () => true,
    };
    const trip = new Prospect();
    const recent: Point[] = [];
    const start = trip.plan(w, c, origin, () => false, recent);
    if (!start) throw Error();
    trip.recordResult(start, true, recent);
    const back = trip.plan(
      w,
      { ...c, position: start.survey, food: 13 },
      origin,
      () => false,
      recent,
    );
    if (!back?.returning) throw Error();
    trip.recordResult(back, true, recent);
    const pending = initialExperience(c.dimension, Date.now());
    pending.surfacePending = true;
    pending.until = trip.resumeAt;
    spur = true;
    const next = (avoid = (p: Point) => p.y < 0, eligible = () => true) =>
      trip.reconsider(
        w,
        c,
        origin,
        avoid,
        recent,
        eligible,
        true,
        undefined,
        false,
        pending,
      );
    open = true;
    expect(next()).toBeUndefined();
    vi.advanceTimersByTime(63000);
    open = false;
    expect(next()).toBeUndefined();
    open = true;
    expect(next((p) => p.z === -6)).toBeUndefined();
    expect(next(undefined, () => false)).toBeUndefined();
    const reserved = next();
    expect(reserved?.survey).toEqual({ x: 0, y: 70, z: -26 });
    // After an ordinary surface return the planner is resting without
    // an outstanding change of method from an underground trip.
    delete pending.surfacePending;
    pending.until = 0;
    expect(next()).toEqual(reserved);
    expect(next((p) => p.z === -6)).toBeUndefined();
    expect(next(undefined, () => false)).toBeUndefined();
    open = false;
    expect(next()).toBeUndefined();
    open = true;
    const site = next();
    expect(site?.survey).toEqual({ x: 0, y: 70, z: -26 });
    if (!site) throw Error();
    expect(next()).toEqual(site);
    expect(trip.localWork(Date.now(), c.dimension)).toBe(true);
    expect(recent).toEqual([start.survey]);
    trip.recordResult(site, true, recent);
    expect(recent.at(-1)).toEqual(site.survey);
    expect(trip.localWork(Date.now(), c.dimension)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  "dry",
  "old trip",
  "new cut",
  "new iron",
  "protected",
  "no tool",
] as const)(
  "reconsiders a horizontal gallery after returning to the relay (%s)",
  (mode) => {
    const { world } = setup();
    const work = { x: 0, y: 26, z: 0 };
    const dry = { ...work, x: 11 },
      other = { ...work, x: -9 },
      home = { ...work, y: 80 };
    const trip = new Prospect();
    const visits: Point[] = [];
    const now = Date.now();
    const c = { ...world.context(), position: { ...work, x: 0.5, z: 0.5 } };
    const w = {
      ...world,
      blockLight: () => 9,
      safeApproach: () => true,
      block: (p: Point) =>
        p.z !== 0
          ? "air"
          : p.y === 25
            ? "stone"
            : p.y === 26 && (p.x === dry.x || p.x === other.x)
              ? "torch"
              : "air",
    };
    const e = initialExperience(c.dimension, now - 60000);
    e.alarm = "無収穫の調査が継続";
    e.depart = now - 60000;
    for (const [i, point] of [dry, work].entries()) {
      const at = now - 6000 + i * 4000;
      trip.recordResult(
        {
          phase: "調査",
          survey: point,
          gallery: true,
          returning: false,
          ...(i ? { relayEntry: { ...work, x: 1 } } : { restartFrom: home }),
        },
        true,
        visits,
        c.dimension,
      );
      record(
        e,
        randomUUID(),
        address("gallery", point),
        "move_to",
        observe(c),
        observe(c),
        true,
        at - 1000,
        at,
      );
    }
    if (mode === "old trip") e.depart = now - 4500;
    if (mode === "new iron") {
      record(
        e,
        randomUUID(),
        "",
        "collect_item",
        observe(c),
        { ...observe(c), raw: observe(c).raw + 1 },
        true,
        now - 1500,
        now - 1000,
      );
      expect(e.loop).toEqual([]);
      e.alarm = "無収穫の調査が継続";
    }
    if (mode === "new cut")
      record(
        e,
        randomUUID(),
        address("probe", dry),
        "dig",
        observe(c),
        observe(c),
        true,
        now - 5000,
        now - 4100,
      );
    const out = trip.plan(
      w,
      c,
      home,
      (p) => mode === "protected" && p.x < 0,
      visits,
      undefined,
      mode !== "no tool",
      e,
    );
    if (mode === "no tool" || mode === "protected")
      expect(out?.gallery).not.toBe(true);
    else expect(out?.survey).toEqual(mode === "dry" ? other : dry);
    if (mode === "dry")
      expect(out?.op).toMatchObject({ kind: "move_to", range: 0.45 });
  },
);

it("checks the return stair before leaving a descent for a lit gallery and turns back after one stop", () => {
  const { world } = setup();
  for (const mode of [
    "open",
    "screened",
    "dark",
    "protected",
    "unsafe",
    "cut",
    "visited",
    "noClimb",
    "expired",
    "failed",
  ]) {
    const w = {
      ...world,
      blockLight: (p: Point) =>
        Number.isInteger(p.x) &&
        Number.isInteger(p.z) &&
        !(mode === "dark" && p.x === 30)
          ? 7
          : 0,
      safeApproach: (p: Point) => !(mode === "unsafe" && p.x === 29),
      block: (p: Point) => {
        if (p.z !== 0) return "air";
        const floor = 69 - Math.min(16, Math.max(0, p.x - 1));
        if (p.y < floor) return mode === "screened" ? "iron_ore" : "stone";
        if (p.y === floor)
          return mode === "cut" && p.x === 27 ? "lava" : "stone";
        return p.y === floor + 1 && [17, 26, 36].includes(p.x)
          ? "torch"
          : "air";
      },
    };
    const history = Array.from({ length: 12 }, (_, i) => ({
      x: -10 - i,
      y: 70,
      z: 0,
    }));
    const trip = new Prospect();
    const next = (position: Point, back = false) =>
      trip.plan(
        w,
        {
          ...world.context(),
          position,
          tick: mode === "expired" && position !== origin ? 7000 : 100,
        },
        origin,
        (p) =>
          position !== origin &&
          !back &&
          ((mode === "noClimb" && p.x === 15) ||
            (mode === "protected" && p.x === 31)),
        history,
        undefined,
        true,
      );
    const slope = next(origin);
    if (slope?.survey.x !== 17) throw Error(mode);
    trip.recordResult(slope, true, history);
    if (mode === "visited") history.unshift({ x: 36, y: 54, z: 0 });
    const stop = next({ x: 17.4, y: 54, z: 0.45 });
    if (
      ![
        "open",
        "screened",
        "failed",
        "expired",
        "dark",
        "unsafe",
        "noClimb",
      ].includes(mode)
    ) {
      expect(stop?.gallery, mode).toBeUndefined();
      continue;
    }
    expect(stop?.gallery, mode).toBe(true);
    if (!stop) throw Error();
    expect(stop.survey).toEqual({ x: 36, y: 54, z: 0 });
    trip.recordResult(stop, mode !== "failed", history);
    expect(history.includes(stop.survey)).toBe(mode !== "failed");
    const back = next(mode === "failed" ? slope.survey : stop.survey, true);
    expect(back?.returning).toBe(true);
    if (mode !== "failed") expect(back?.via).toBe(true);
  }
});

it.each([
  ["arrived", false],
  ["failed", false],
  ["arrived", true],
  ["failed", true],
  ["surface", false],
  ["gallery", false],
] as const)(
  "starts a rested iron trip along the lit stair with the original leg budget (%s, missed inspection %s)",
  (outcome, missed) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { world } = setup();
      const c = {
        ...world.context(),
        position: origin,
        tick: 100,
        health: 20,
        food: 20,
        rain: false,
      };
      const w = {
        ...world,
        safeApproach: () => true,
        blockLight: () => 9,
        block: (p: Point) => {
          if (p.z !== 0 && p.x > 45) return "air";
          const floor = 69 - Math.min(15, Math.max(0, p.x - 45));
          if (p.y <= floor) return "stone";
          return p.x === 60 && p.y === floor + 1 ? "torch" : "air";
        },
      };
      const trip = new Prospect();
      const history = Array.from({ length: 12 }, (_, i) => ({
        x: -25 - i,
        y: 70,
        z: 0,
      }));
      history[0] = { x: 55, y: 60, z: 0 };
      const start = trip.plan(w, c, origin, () => false, history);
      if (!start) throw Error();
      trip.recordResult(start, true, history);
      const back = trip.plan(
        w,
        { ...c, position: start.survey, food: 13 },
        origin,
        () => false,
        history,
      );
      if (!back?.returning) throw Error();
      trip.recordResult(back, true, history);
      const memory = initialExperience(c.dimension, Date.now());
      const fresh = (
        changes: Partial<typeof c> = {},
        worldChanges: Partial<typeof w> = {},
        iron = true,
        avoid = (p: Point) => p.x > 70,
        allowed = true,
      ) =>
        trip.reconsider(
          { ...w, ...worldChanges },
          { ...c, ...changes },
          origin,
          avoid,
          history,
          () => allowed,
          iron,
          undefined,
          false,
          memory,
        );
      if (missed)
        trip.recordInspection({ ...origin, z: 12 }, false, w, undefined);
      expect(fresh()).toBeUndefined();
      vi.advanceTimersByTime(20000);
      const step = fresh();
      expect(step?.phase).toContain("照明をたどる");
      if (!step) throw Error();
      expect(step.survey).toEqual({ x: 30, y: 70, z: 0 });
      expect(fresh()).toEqual(step);
      expect(history).toHaveLength(13);
      expect(fresh({ rain: true, tick: 15000 })).toEqual(step);
      for (const cond of [{ food: 15 }, { health: 17 }])
        expect(fresh(cond)).toEqual(step);
      expect(fresh({ tick: 6000 })?.phase).toContain("照明");
      expect(fresh({}, {}, false)?.phase).not.toContain("照明");
      expect(fresh({}, { blockLight: () => 0 })?.phase).toContain("照明");
      expect(fresh({}, { safeApproach: () => false })).toEqual(step);
      expect(fresh({}, {}, true, (p) => p.x === 46)?.phase).not.toContain(
        "照明",
      );
      expect(fresh({}, {}, true, undefined, false)).toBeUndefined();
      const nearby = { ...step.survey, z: 4 };
      trip.recordInspection(nearby, true, w, memory);
      expect(memory.inspections?.[0]).toMatchObject(nearby);
      expect(fresh()).toEqual(step);
      const surface = () => fresh({}, {}, false)?.survey;
      const previous = surface();
      if (!previous) throw Error();
      trip.recordInspection(previous, true, w, memory);
      const different = surface();
      if (!different) throw Error();
      expect(
        Math.hypot(different.x - previous.x, different.z - previous.z),
      ).toBeGreaterThanOrEqual(10);
      expect(fresh()).toEqual(step);
      const blocked = new Prospect();
      blocked.plan(w, c, origin, () => false);
      blocked.recordResult(back, true);
      blocked.recordInspection(nearby, false, w, undefined);
      vi.advanceTimersByTime(20000);
      expect(
        blocked.reconsider(
          w,
          c,
          origin,
          () => false,
          history,
          () => true,
          true,
        )?.stairStart,
      ).toBeFalsy();
      expect(fresh({}, {}, true, (p) => p.x === 46)?.stairStart).toBeFalsy();
      if (outcome === "surface" || outcome === "gallery") {
        // During the initial rest a temporary deferral can leave only
        // the surface branch. When that move fails the stair may be
        // usable again before the original pause ends.
        memory.until = Date.now() + 10000;
        const detour = fresh();
        expect(detour?.restartFrom).toEqual(origin);
        if (!detour || detour.stairStart) throw Error();
        if (outcome === "gallery") {
          trip.recordResult(
            { ...detour, gallery: true, resumeFace: true },
            false,
            history,
          );
          vi.advanceTimersByTime(20000);
          expect(fresh()).toBeUndefined();
          return;
        }
        trip.recordResult(detour, false, history);
        vi.advanceTimersByTime(19999);
        expect(fresh()).toBeUndefined();
        vi.advanceTimersByTime(1);
        expect(fresh({}, {}, false)).toBeUndefined();
        expect(fresh()?.stairStart).toBe(true);
        return;
      }
      history.push(step.survey);
      expect(fresh()?.phase).not.toContain("照明");
      history.pop();
      trip.recordResult(step, outcome === "arrived", history);
      expect(fresh()).toBeUndefined();
      if (outcome === "failed") {
        expect(history).toHaveLength(13);
        expect(trip.localWork(Date.now(), c.dimension)).toBe(true);
        // A failed restart stays excluded. A second lit stair can open
        // during the same pause, outside the old deep visit's search cone.
        const both = {
          block: (p: Point) =>
            Math.abs(p.z) > 5 ? "air" : w.block({ ...p, x: Math.abs(p.x) }),
        };
        vi.advanceTimersByTime(19999);
        expect(fresh({}, both)).toBeUndefined();
        vi.advanceTimersByTime(1);
        expect(fresh()).toBeUndefined();
        expect(fresh({}, both, false)).toBeUndefined();
        // Failing the first leg does not cancel useful local work.
        const inspection = trip.inspect(
          w,
          c,
          origin,
          () => false,
          history,
          true,
          false,
          () => true,
          memory,
        );
        expect(inspection?.op?.kind).toBe("move_to");
        if (!inspection) throw Error();
        trip.recordInspection(inspection.inspection, true, w, memory);
        expect(fresh()).toBeUndefined();
        expect(fresh({}, both, true, (p) => p.x === -46)).toBeUndefined();
        expect(fresh({}, both, true, undefined, false)).toBeUndefined();
        const alternate = fresh({}, both);
        expect(alternate?.survey).toEqual({ x: -30, y: 70, z: 0 });
        if (!alternate?.stairStart) throw Error();
        expect(history).toHaveLength(13);
        trip.recordResult(alternate, !missed, history);
        if (missed) {
          vi.advanceTimersByTime(21000);
          expect(fresh({}, both)).toBeUndefined();
          expect(trip.localWork(Date.now(), c.dimension)).toBe(true);
          expect(history).toHaveLength(13);
        } else {
          expect(trip.localWork(Date.now(), c.dimension)).toBe(false);
          expect(history).toHaveLength(14);
          const lower = trip.plan(
            { ...w, ...both },
            { ...c, position: alternate.survey },
            origin,
            () => false,
            history,
            undefined,
            true,
          );
          expect(lower?.survey).toEqual({ x: -60, y: 55, z: 0 });
        }
        return;
      }
      const lower = trip.plan(
        w,
        { ...c, position: step.survey },
        origin,
        () => false,
        history,
        undefined,
        true,
      );
      expect(lower?.survey).toEqual({ x: 60, y: 55, z: 0 });
    } finally {
      vi.useRealTimers();
    }
  },
);

function surfaceWorkshopWithRelay(mode: string) {
  const { world, blocks, state, agent, store } = setup();
  const home = { x: 0, y: 80, z: 6 };
  const work = { x: 0, y: 26, z: -55 };
  const chest = { ...work, x: 1 };
  const table = { ...work, x: -1 };
  blocks.set(key(chest), "chest");
  blocks.set(key(table), "crafting_table");
  const put = (z: number, y: number, name: string, x = 0) =>
    blocks.set(key({ x, y, z }), name);
  for (let z = -1; z <= 7; z++)
    for (let x = -2; x <= 2; x++) {
      put(z, 79, "oak_planks", x);
      if (z >= 0 && (z === 0 || z === 7 || Math.abs(x) === 2))
        for (const y of [80, 81]) put(z, y, "oak_planks", x);
    }
  put(6, 80, "chest");
  put(0, 80, "iron_door");
  put(0, 81, "iron_door");
  put(-1, 81, "stone_button", -1);
  if (mode !== "missing button") put(1, 81, "stone_button", 1);
  const history = Array.from({ length: 12 }, (_, x) => ({
    ...home,
    x: 20 + x,
  }));
  store.writeRoom({
    ...state(),
    landmarks: { home, respawn: home },
    prospect: history,
    experience: initialExperience(world.context().dimension, Date.now()),
    locks:
      mode === "use locked"
        ? ["use"]
        : mode === "move locked"
          ? ["move_to"]
          : mode === "dig locked"
            ? ["dig"]
            : [],
    relay: {
      dimension: world.context().dimension,
      work,
      entry: { ...work, z: -54 },
      chest,
      crafting_table: table,
      placed: ["chest", "crafting_table"],
      visits: 1,
    },
  });
  return { world, blocks, state, agent, store, put, home, work, history };
}

function supplyWalk(room: ControlRoom, c: { position: Point }) {
  const next = () => room.provision(view, () => false);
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
  return { next, walk };
}

function workshopWithTimber(mode: string) {
  const fixture = surfaceWorkshopWithRelay(mode);
  const { put } = fixture;
  const root = { x: 0, y: 80, z: -8 };
  for (let z = -2; z >= root.z; z--) put(z, 79, "grass_block");
  if (mode !== "no tree") {
    put(root.z, 80, "birch_log");
    put(root.z, 81, "birch_leaves");
  }
  return { ...fixture, root, trees: () => (mode === "no tree" ? [] : [root]) };
}

it.each([
  "fuel needed",
  "coal",
  "planks",
  "small batch",
  "enough iron",
  "no tree",
  "no furnace",
  "move locked",
  "dig locked",
  "use locked",
  "at relay",
])("leaves for fuel only for a usable iron batch (%s)", async (mode) => {
  const { world, state, agent, store, put, work, history, root, trees } =
    workshopWithTimber(mode);
  const furnace = { x: -1, y: 80, z: 5 };
  if (mode !== "no furnace") put(furnace.z, furnace.y, "furnace", furnace.x);
  const c = {
    ...world.context(),
    position: mode === "at relay" ? work : { x: 0.5, y: 80, z: 1.5 },
    stock: {
      raw_iron: mode === "small batch" ? 1 : 25,
      iron_ingot: mode === "enough iron" ? 3 : 1,
      coal: mode === "coal" ? 1 : 0,
      spruce_planks: mode === "planks" ? 2 : 0,
      iron_pickaxe: 1,
      stone_pickaxe: 2,
      iron_sword: 1,
      iron_axe: 1,
      iron_shovel: 1,
      iron_helmet: 1,
      iron_chestplate: 1,
      iron_leggings: 1,
      iron_boots: 1,
      stick: 1,
      bread: 12,
      torch: 148,
    },
  };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => c,
      safeApproach: () => true,
      ironSites: () => (mode === "no furnace" ? [] : [furnace]),
      trees,
      timberRoute: ([target]) =>
        target && c.position.z < 0 ? { target } : undefined,
    },
    agent,
  );
  const { next, walk } = supplyWalk(room, c);
  const gate = next();
  if (mode !== "fuel needed") {
    expect(gate?.leavingWorkshop).toBeUndefined();
    expect(gate?.workshopDoor).toBeUndefined();
    expect(gate?.timber).toBeUndefined();
    return;
  }
  expect(gate).toMatchObject({
    workshopDoor: { cross: true, door: { x: 0, y: 80, z: 0 } },
    op: { kind: "move_to", position: { x: 0.5, y: 80, z: -0.5 } },
  });
  if (!gate) throw Error("missing fuel trip");
  await walk(gate);
  expect(c.position).toEqual({ x: 0.5, y: 80, z: -0.5 });
  expect(next()).toMatchObject({
    timber: root,
    expectedBlock: "birch_log",
    op: { kind: "move_to", position: { x: 0.5, y: 80, z: -7.5 } },
  });
  expect(state().prospect).toEqual(history);
  expect(state().relay?.work).toEqual(work);
});

it.each([
  "blocked inside",
  "direct route",
  "missing button",
  "use locked",
  "move locked",
  "dig locked",
  "no tree",
  "at relay",
  "equipped outside",
])(
  "uses the workshop exit for replacement handles after a surface respawn (%s)",
  async (mode) => {
    const { world, state, agent, store, work, history, root, trees } =
      workshopWithTimber(mode);
    const equipped = mode === "equipped outside";
    const c = {
      ...world.context(),
      position: work,
      stock: { bread: 8, torch: 128, stone_pickaxe: equipped ? 2 : 0 },
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => c,
        safeApproach: () => true,
        recipe: (name) =>
          equipped && name === "wooden_sword"
            ? {
                count: 1,
                table: true,
                input: { oak_planks: 2, stick: 1 },
                missing: 3,
              }
            : undefined,
        trees,
        // The normal pathfinder can stop at a closed iron door.
        timberRoute: ([target]) =>
          target && (mode === "direct route" || c.position.z < 0)
            ? { target }
            : undefined,
      },
      agent,
    );
    room.life("死亡", true);
    const { next, walk } = supplyWalk(room, c);
    if (mode !== "at relay") c.position = { x: 0.5, y: 80, z: 4.5 };
    if (equipped) c.position = { x: 0.5, y: 80, z: -14.5 };
    const approach = next();
    if (mode !== "blocked inside" && mode !== "direct route") {
      expect(approach?.workshopDoor).toBeUndefined();
      expect(approach?.leavingWorkshop).toBeUndefined();
      if (mode !== "at relay") expect(approach?.timber).toBeUndefined();
      if (equipped)
        expect(room.decisions[0]?.checks).toContainEqual(
          expect.objectContaining({
            area: "帰路",
            detail: "前線で継続・本拠点固有の作業なし",
          }),
        );
      expect(state().prospect).toEqual(history);
      return;
    }
    expect(approach).toMatchObject({ workshopDoor: { cross: false } });
    if (!approach) throw Error("missing approach");
    await walk(approach);
    expect(c.position).toEqual({ x: 0.5, y: 80, z: 1.5 });
    const gate = next();
    expect(gate).toMatchObject({ workshopDoor: { cross: true } });
    if (!gate) throw Error("missing crossing");
    await walk(gate);
    expect(c.position).toEqual({ x: 0.5, y: 80, z: -0.5 });
    expect(next()).toMatchObject({ timber: root, op: { kind: "move_to" } });
    expect(state().prospect).toEqual(history);
    expect(state().relay?.work).toEqual(work);
  },
);

it.each([
  "inside",
  "at button",
  "near landing",
  "missing button",
  "use locked",
])(
  "leaves the surface workshop for the lit mine after death with a surviving relay (%s)",
  async (mode) => {
    const { world, blocks, state, agent, store, put, home, work, history } =
      surfaceWorkshopWithRelay(mode);
    // A short first leg still ends inside the 24-block home restriction.
    const steps = mode === "near landing" ? 10 : 18;
    const landing = { x: 0, y: home.y - steps, z: -1 - steps };
    for (let z = -2; z >= landing.z; z--) put(z, home.y + z, "stone");
    blocks.set(key(landing), "torch");
    const c = {
      ...world.context(),
      position: work,
      stock: {
        stone_pickaxe: 2,
        stone_sword: 1,
        bread: 8,
        torch: 128,
        stick: 8,
      },
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => c,
        safeApproach: () => true,
        blockLight: () => 10,
      },
      agent,
    );
    room.life("死亡", true);
    const { next, walk } = supplyWalk(room, c);
    // The inside button is five blocks from home, beyond the local supply radius.
    c.position = { x: 0.5, y: 80, z: 1.5 };
    if (mode === "inside") {
      c.position = { ...c.position, z: 4.5 };
      const approach = next();
      expect(approach).toMatchObject({ workshopDoor: { cross: false } });
      if (!approach) throw Error("missing approach");
      await walk(approach);
      expect(c.position).toEqual({ x: 0.5, y: 80, z: 1.5 });
    }
    const gate = next();
    if (mode === "missing button" || mode === "use locked") {
      expect(gate?.workshopDoor).toBeUndefined();
      expect(gate && "stairSteps" in gate).toBeFalsy();
      expect(state().prospect).toEqual(history);
      return;
    }
    expect(gate).toMatchObject({ workshopDoor: { cross: true } });
    if (!gate) throw Error("missing crossing");
    await walk(gate);
    expect(c.position).toEqual({ x: 0.5, y: 80, z: -0.5 });
    expect(state().prospect).toEqual(history);
    const descent = next();
    expect(descent).toMatchObject({
      survey: landing,
      returning: false,
      stairSteps: steps,
    });
    if (!descent) throw Error("missing descent");
    await walk(descent);
    expect(state().prospect).toEqual([...history, landing]);
    expect(state().relay?.work).toEqual(work);
  },
);

it.each([
  "level",
  "two steps up",
  "home inspection",
  "away from relay",
] as const)(
  "continues a lit descent within the home radius with a relay (%s)",
  async (mode) => {
    const { world, blocks, state, agent, store } = setup();
    const home = { x: -111, y: 80, z: -19 };
    const work = { x: mode === "away from relay" ? -72 : -145, y: 26, z: -16 };
    const first = { x: -93, y: 72, z: -29 };
    const rise = mode === "two steps up" ? 2 : 0;
    const turn = { x: -118, y: first.y + rise, z: -24 };
    const lower = { ...turn, x: turn.x - 30, y: turn.y - 20 };
    const s = state();
    s.landmarks = { home };
    s.relay = {
      dimension: "overworld",
      work,
      entry: { ...work, x: work.x - 1 },
      chest: { ...work, z: work.z - 1 },
      crafting_table: { ...work, z: work.z + 1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    s.experience = initialExperience("overworld", Date.now());
    s.prospect = Array.from({ length: 12 }, (_, i) => ({
      ...home,
      z: home.z + 20 + i,
    }));
    store.writeRoom(s);
    blocks.set(key(s.relay.chest), "chest");
    blocks.set(key(s.relay.crafting_table), "crafting_table");
    blocks.set(key(home), "chest");
    for (let i = 0; i <= 8; i++)
      blocks.set(
        key({ ...first, y: first.y + i - 1, z: first.z + i }),
        "stone",
      );
    blocks.set(key(first), "torch");
    const c = {
      ...world.context(),
      position: { x: first.x + 0.5, y: home.y, z: first.z + 8.5 },
      stock: {
        stone_pickaxe: 2,
        stone_sword: 1,
        bread: 8,
        torch: 128,
        stick: 8,
      },
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => c,
        safeApproach: () => true,
        blockLight: () => 10,
        // Storage retains the initial scan for 30 seconds across both legs.
        baseChests: () => (mode === "home inspection" ? [home] : []),
      },
      agent,
    );
    const { next, walk } = supplyWalk(room, c);
    const start = next();
    expect(start).toMatchObject({
      survey: first,
      stairSteps: 8,
      returning: false,
    });
    if (!start) throw Error("missing initial descent");
    await walk(start);
    expect(state().prospect.at(-1)).toEqual(first);
    if (mode === "home inspection") {
      const check = next();
      expect(check?.storage).toBeUndefined();
      expect(check?.op ?? {}).not.toMatchObject({
        kind: "move_to",
        position: { ...home, x: home.x + 0.5, z: home.z + 0.5 },
      });
      expect(room.decisions[0]?.checks).toContainEqual(
        expect.objectContaining({
          area: "帰路",
          detail: "前線で継続・本拠点固有の作業なし",
        }),
      );
      return;
    }
    // Reveal a connected 60-step descent. The first leg approaches both
    // home and the relay, but the only new marker is twenty steps below it.
    for (let i = 1; i <= 25; i++)
      blocks.set(
        key({ ...first, x: first.x - i, y: first.y - 1 + Math.min(i, rise) }),
        "stone",
      );
    for (let z = first.z + 1; z <= turn.z; z++)
      blocks.set(key({ ...turn, y: turn.y - 1, z }), "stone");
    for (let i = 1; i <= 30; i++)
      blocks.set(
        key({ ...turn, x: turn.x - i, y: turn.y - 1 - Math.max(0, i - 10) }),
        "stone",
      );
    blocks.set(key(lower), "torch");
    const across = next();
    if (mode === "away from relay") {
      expect(across?.survey).not.toEqual(turn);
      expect(room.decisions[0]?.checks).toContainEqual(
        expect.objectContaining({
          area: "帰路",
          detail: "前線で継続・本拠点固有の作業なし",
        }),
      );
      return;
    }
    expect(across).toMatchObject({
      survey: turn,
      stairSteps: 30,
      returning: false,
    });
    if (!across) throw Error("missing horizontal approach");
    await walk(across);
    const down = next();
    expect(down).toMatchObject({
      survey: lower,
      stairSteps: 30,
      returning: false,
    });
    if (!down) throw Error("missing lower landing");
    await walk(down);
    expect(state().prospect.slice(-3)).toEqual([first, turn, lower]);
    expect(state().relay?.work).toEqual(work);
  },
);

function interruptedDescent() {
  const { world, blocks, state } = setup();
  const trip = new Prospect();
  const home = { x: 0, y: 80, z: 4 };
  const room = { ...state(), landmarks: { home } };
  const c = {
    ...world.context(),
    stock: { stone_pickaxe: 1, bread: 8, torch: 40 },
    position: { x: 0.5, y: 80, z: -0.5 },
  };
  const w = { ...world, blockLight: () => 10, safeApproach: () => true };
  const put = (z: number, y: number, name: string, x = 0) =>
    blocks.set(key({ x, y, z }), name);
  for (let z = -1; z <= 4; z++) put(z, 79, "oak_planks");
  put(4, 80, "chest");
  put(0, 80, "iron_door");
  put(0, 81, "iron_door");
  put(1, 81, "stone_button", 1);
  put(-1, 81, "stone_button", -1);
  const memory = initialExperience(c.dimension, Date.now());
  memory.alarm = "無収穫の調査が継続";
  memory.depart = Date.now();
  const history = [{ ...home, x: 24 }];
  const plan = () =>
    trip.plan(
      w,
      c,
      home,
      () => false,
      history,
      undefined,
      true,
      memory,
      undefined,
      undefined,
      () => workshopExit(room, w, c),
    );

  // Each new section becomes visible only after reaching the previous one.
  let z = -1;
  let y = home.y;
  for (const level of [72, 69, 66]) {
    for (let i = 0; i < 2; i++) put(--z, y - 1, "stone");
    while (y > level) {
      y--;
      put(--z, y - 1, "stone");
    }
    put(z, y, "torch");
    const leg = plan();
    if (!leg || !("survey" in leg)) throw Error("missing stair approach");
    expect(leg.survey).toEqual({ x: 0, y: level, z });
    expect(leg.returning).toBe(false);
    trip.recordResult(leg, true, history);
    c.position = leg.survey;
  }
  const visits = history.map((p) => ({ ...p }));
  expect(visits.map((p) => p.y)).toEqual([80, 72, 69, 66]);
  expect(trip.onDescent).toBe(true);

  return { c, history, visits, plan, trip, blocks };
}

it("keeps the visited stair legs when another task ends partway back up the mine", () => {
  const { c, history, visits, plan, trip } = interruptedDescent();
  const middle = visits.at(-2);
  if (!middle) throw Error("missing middle landing");
  c.position = middle;
  expect(plan()).toMatchObject({ returning: true });
  expect(trip.onDescent).toBe(true);
  expect(history).toEqual(visits);
});

it.each(["outside", "missing inside button"])(
  "retains the current descent without a usable exit from inside the workshop (%s)",
  (mode) => {
    const { c, history, visits, plan, trip, blocks } = interruptedDescent();
    c.position = { x: 0.5, y: 80, z: mode === "outside" ? -0.5 : 1.5 };
    if (mode === "missing inside button")
      blocks.delete(key({ x: 1, y: 81, z: 1 }));
    expect(plan()).toBeUndefined();
    expect(trip.onDescent).toBe(true);
    expect(history).toEqual(visits);
  },
);

it("starts another lit descent after a supply trip home without recording a survey return", () => {
  const { c, history, visits, plan } = interruptedDescent();
  // A different task brought us inside. No survey return or restart occurred.
  c.position = { x: 0.5, y: 80, z: 2.5 };
  expect(plan()).toMatchObject({ workshopDoor: { cross: false } });
  c.position = { x: 0.5, y: 80, z: 1.5 };
  expect(plan()).toMatchObject({ workshopDoor: { cross: true } });
  expect(history).toEqual(visits);
  c.position = { x: 0.5, y: 80, z: -0.5 };
  const resumed = plan();
  expect(resumed).toMatchObject({ survey: visits.at(-1), returning: false });
  expect(resumed && "stairSteps" in resumed && resumed.stairSteps).toBeTypeOf(
    "number",
  );
  expect(history).toEqual(visits);
});

it.each([
  "lower",
  "failed",
  "blocked",
  "gap",
  "flat",
  "diverted",
  "not iron",
  "unconfirmed",
  "late",
  "spent",
])(
  "continues a witnessed descent instead of counting waypoints (%s)",
  (mode) => {
    const { world } = setup();
    const trip = new Prospect();
    const history = Array.from({ length: 12 }, (_, i) => ({
      ...origin,
      x: -20 - i,
    }));
    const at = (x: number) => ({ ...origin, x, y: origin.y - x });
    const w = {
      ...world,
      blockLight: () => 12,
      safeApproach: () => true,
      block: (p: Point) => {
        if (p.z !== 0 || p.x < 0 || p.x > 48 || (mode === "gap" && p.x === 32))
          return "air";
        const y = at(p.x).y;
        if (p.y < y) return "stone";
        return p.y === y && p.x % 6 === 0 ? "torch" : "air";
      },
    };
    const plan = (position: Point, stop?: Point) =>
      trip.plan(
        w,
        { ...world.context(), position, tick: mode === "late" ? 16000 : 100 },
        origin,
        (p) => mode === "blocked" && p.x === 34,
        history,
        undefined,
        mode !== "not iron",
        undefined,
        stop,
      );
    for (let x = 6; x <= 30; x += 6) {
      const survey = at(x);
      const leg = { survey, stairSteps: 6, phase: "survey", returning: false };
      if (x === 24 && mode === "flat") leg.survey = { ...survey, y: at(30).y };
      if (x === 30 && mode === "unconfirmed")
        Reflect.deleteProperty(leg, "stairSteps");
      if (x === 6)
        trip.plan(
          w,
          world.context(),
          origin,
          () => false,
          history,
          undefined,
          true,
        );
      trip.recordResult(leg, !(mode === "failed" && x === 24), history);
    }
    const leg = plan(
      mode === "diverted" ? at(20) : at(30),
      mode === "spent" ? undefined : at(36),
    );
    if (!["lower", "late", "spent"].includes(mode)) {
      expect(leg?.stairSteps).toBeUndefined();
      return;
    }
    expect(leg).toMatchObject({
      returning: false,
      survey: at(mode === "spent" ? 48 : 36),
    });
    if (!leg) throw Error();
    trip.recordResult(leg, true, history);
    if (mode === "spent") {
      expect(plan(leg.survey)?.stairSteps).toBeUndefined();
      return;
    }
    expect(plan(leg.survey)).toMatchObject({
      returning: false,
      survey: at(48),
    });
  },
);

it.each([
  "fit",
  "short",
  "failed",
  "unknown",
  "over",
  "dark",
  "late",
  "diverted",
])(
  "only spends verified spare stair steps once on a short gallery (%s)",
  (mode) => {
    const { world } = setup();
    const w = {
      ...world,
      blockLight: (p: Point) => (mode === "dark" && p.x === 23 ? 0 : 10),
      safeApproach: () => true,
      block: (p: Point) => {
        if (p.z !== 0) return "air";
        const floor = 69 - Math.min(16, Math.max(0, p.x - 1));
        if (p.y <= floor) return "stone";
        return p.y === floor + 1 && [17, 29, 38].includes(p.x)
          ? "torch"
          : "air";
      },
    };
    const trip = new Prospect();
    const history = Array.from({ length: 12 }, (_, i) => ({
      x: -10 - i,
      y: 70,
      z: 0,
    }));
    const plan = (position: Point) =>
      trip.plan(
        w,
        {
          ...world.context(),
          position,
          tick: mode === "late" && position !== origin ? 6000 : 100,
        },
        origin,
        () => false,
        history,
        undefined,
        true,
      );
    const descent = plan(origin);
    if (!descent) throw Error();
    for (let i = 0; i < 5; i++) {
      const leg = {
        ...descent,
        survey: i === 4 ? descent.survey : { x: -1 - i, y: 70, z: 0 },
        stairSteps:
          i < 4 ? 30 : mode === "short" ? 19 : mode === "over" ? 0 : 18,
      };
      if (mode === "unknown" && i === 3)
        Reflect.deleteProperty(leg, "stairSteps");
      trip.recordResult(leg, !(i === 3 && mode === "failed"), history);
    }
    const here =
      mode === "diverted" ? { ...descent.survey, x: 21 } : descent.survey;
    const next = plan(here);
    if (mode !== "fit" && mode !== "late" && mode !== "dark") {
      expect(next?.gallery).toBeUndefined();
      return;
    }
    expect(next?.gallery).toBe(true);
    if (!next) throw Error();
    expect(next.survey.x).toBe(29);
    trip.recordResult(next, true, history);
    expect(plan(next.survey)?.returning).toBe(true);
  },
);

it.each(["arrival", "short", "different"])(
  "matches covered approaches to the selected survey only (%s)",
  async (mode) => {
    const { world, store, agent } = setup();
    const c = world.context();
    Object.assign(c.stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      bread: 6,
      torch: 4,
    });
    const shooter = {
      name: "pillager",
      type: "hostile",
      height: 1.95,
      position: new Vec3(-8, 67, 0),
    };
    const survey = new Survey(
      () =>
        ({
          registry: { entitiesByName: {} },
          entity: { position: new Vec3(0.5, 70, 0.5) },
          entities: [shooter],
          world: { raycast: () => ({}) },
        }) as unknown as Bot,
      "test",
    );
    const w = {
      ...world,
      context: () => c,
      block: (p: Point) => (p.y < 70 ? "dirt" : "air"),
      safeApproach: (p: Point) =>
        survey.safeApproach(mode === "different" ? { ...p } : p),
      observeApproaches: survey.observeApproaches.bind(survey),
    };
    store.writeRoom(roomSchema.parse({ landmarks: { home: origin } }));
    const room = new ControlRoom(store, w, agent);
    const viewNow = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: { ...view.self, eyeHeight: 1.62 },
    };
    room.provision(viewNow, () => false, "preview");
    const action = room.provision(viewNow, () => false);
    if (!action || !("survey" in action)) throw Error("expected a prospect");
    const old = room.decisions[0]?.approach;
    expect(old?.covered).toBeGreaterThan(0);
    expect(old?.arrival).toBe(mode === "different" ? null : "pending");
    await room.supply(
      action,
      async (op) => {
        if (op.kind === "move_to" && mode !== "short") c.position = op.position;
        return view;
      },
      () => true,
    );
    expect(room.decisions[0]?.approach?.arrival).toBe(
      mode === "different" ? null : mode === "short" ? "missed" : "confirmed",
    );
    expect(old?.arrival).toBe(mode === "different" ? null : "pending");
    expect(room.decisions[1]?.approach?.arrival).toBeNull();
  },
);

it.each([
  "air",
  "lava",
  "dark",
  "protected",
  "exposed",
  "enemy",
  "no exit",
  "weather",
  "hunger",
  "injury",
  "late",
  "foreign",
  "short",
  "unseen",
  "chest",
  "failure",
  "limit",
  "restart",
])("samples only visible rock from a reached stair (%s)", (mode) => {
  const { world } = setup();
  const trip = new Prospect();
  const h = { x: 0, y: 70, z: 0 },
    p = { x: 41, y: 30, z: 0 };
  const history = Array.from({ length: 12 }, (_, i) => ({
    x: -10 - i,
    y: 70,
    z: 0,
  }));
  const mined = new Set<number>();
  let hidden = "stone",
    opened = false,
    arrived = false;
  const w = {
    ...world,
    blockLight: () => (arrived && mode === "dark" ? 1 : 12),
    safeApproach: (q: Point) => !(mode === "enemy" && q.z !== 0),
    visibleFloor: () => mode !== "unseen",
    block: (q: Point) => {
      if (q.z === 0) {
        if (arrived && mode === "no exit" && q.x === 37) return "lava";
        const floor = 69 - Math.min(40, Math.max(0, q.x - 1));
        return q.y < floor
          ? "stone"
          : q.y === floor
            ? "andesite"
            : q.y === floor + 1 && q.x === 41
              ? "torch"
              : "air";
      }
      if (mode === "limit" && q.x === 41 && q.y === 31 && mined.has(q.z))
        return "air";
      if (q.z < 0 && mode !== "limit") return "air";
      if (q.x === 41 && q.y === 31 && q.z === 1)
        return opened ? "air" : mode === "exposed" ? "iron_ore" : "stone";
      if (q.x === 41 && q.y === 31 && q.z === 2)
        return ["air", "lava", "chest"].includes(mode) ? mode : hidden;
      return "stone";
    },
  };
  const c = { ...world.context(), position: h, tick: 500 };
  const first = trip.plan(w, c, h, () => false, history, undefined, true);
  if (!first) throw Error("expected first approach");
  trip.recordResult(first, true, history);
  const last = trip.plan(
    w,
    { ...c, position: first.survey },
    h,
    () => false,
    history,
    undefined,
    true,
  );
  if (last?.survey.x !== 41) throw Error("expected wall approach");
  trip.recordResult(last, mode !== "short", history);
  arrived = true;
  const check = () =>
    (mode === "restart" ? new Prospect() : trip).sampleWall(
      w,
      {
        ...c,
        position: mode === "limit" ? { ...p, x: p.x + 0.5, z: p.z + 0.5 } : p,
        health: mode === "injury" ? 15 : 20,
        food: mode === "hunger" ? 12 : 20,
        tick: mode === "late" ? 18000 : 100,
        rain: mode === "weather",
        dimension: mode === "foreign" ? "the_end" : c.dimension,
      },
      (q) => mode === "protected" && q.z !== 0,
    );
  if (
    ["foreign", "short", "restart", "unseen", "protected", "exposed"].includes(
      mode,
    )
  ) {
    expect(check()).toBeUndefined();
    return;
  }
  const before = check();
  expect(before).toEqual({ position: { x: 41, y: 31, z: 1 }, rock: "stone" });
  hidden = "iron_ore";
  expect(check()).toEqual(before);
  if (mode === "failure") {
    trip.recordSample(false);
    expect(check()).toBeUndefined();
    return;
  }
  opened = true;
  trip.recordSample(true);
  if (mode === "air") {
    expect(check()?.position.z).toBe(3);
    return;
  }
  if (mode === "lava" || mode === "chest") {
    expect(check()).toBeUndefined();
    return;
  }
  if (mode === "limit") expect(check()?.position.z).toBe(-1);
  else expect(check()).toBeUndefined();
  hidden = "stone";
  if (mode === "limit") {
    for (const z of [-1, 2, -2, 3, -3, 4, -4]) {
      expect(check()?.position.z).toBe(z);
      mined.add(z);
      trip.recordSample(true);
    }
    expect(check()).toBeUndefined();
    return;
  }
  expect(check()?.position.z).toBe(2);
  hidden = "lava";
  expect(check()).toBeUndefined();
});

const sampleCases = [
  "arrive",
  "veto",
  "reserve",
  "exposure",
  "worn hand",
  "empty hand",
  "late equip",
];

it.each(sampleCases)(
  "rechecks a small sample before digging in the live supply path (%s)",
  async (mode) => {
    const { world, store, agent, operator } = setup();
    let blocked = false,
      opened = false;
    const c = {
      ...world.context(),
      stock: { stone_pickaxe: 1, bread: 5, stone_sword: 1, torch: 8 },
    };
    const w = {
      ...world,
      context: () => c,
      blockLight: () => 12,
      safeApproach: (q: Point) => !(blocked && q.z !== 0),
      visibleFloor: () => true,
      ironSites: () => (opened ? [{ x: 41, y: 31, z: 2 }] : []),
      block: (q: Point) => {
        if (q.z === 0) {
          const floor = 69 - Math.min(40, Math.max(0, q.x - 1));
          return q.y < floor
            ? "stone"
            : q.y === floor
              ? "andesite"
              : q.y === floor + 1 && q.x === 41
                ? "torch"
                : "air";
        }
        if (q.z < 0) return "air";
        if (q.x === 41 && q.y === 31 && q.z === 1)
          return opened ? "air" : "stone";
        if (q.x === 41 && q.y === 31 && q.z === 2) return "iron_ore";
        return "stone";
      },
    };
    const v = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: {
        ...view.self,
        inventory: [],
        equipment: {
          hand: {
            name: "stone_pickaxe",
            durability: mode === "reserve" ? 0 : 120,
          },
        },
      },
    } as unknown as PlayerBodyObservation;
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: origin },
        prospect: Array.from({ length: 12 }, (_, i) => ({
          x: -10 - i,
          y: 70,
          z: 0,
        })),
      }),
    );
    const room = new ControlRoom(store, w, agent);
    const next = () => room.provision(v, () => false);
    // A shortage informs preparation but cannot veto the first descent.
    expect(next()?.op?.kind).toBe("move_to");
    expect(c.position.y).toBe(70);
    c.stock.torch = 24;
    c.stock.bread = 8;
    for (let i = 0; i < 2; i++) {
      const step = next();
      if (!step || step.op?.kind !== "move_to") throw Error("approach");
      await room.supply(
        step,
        async (op) => {
          if (op.kind === "move_to") c.position = op.position;
          return v;
        },
        () => true,
      );
    }
    expect(c.position.y).toBe(30);
    if (
      mode === "worn hand" ||
      mode === "empty hand" ||
      mode === "late equip"
    ) {
      c.stock.stone_pickaxe = 3;
      const worn = { name: "stone_pickaxe", durability: 1 };
      const spare = { name: "stone_pickaxe", durability: 12 };
      const fresh = { name: "stone_pickaxe", durability: 131 };
      Object.assign(v.self, {
        inventory: [fresh, spare, worn],
        equipment: { hand: mode === "worn hand" ? worn : null },
      });
      if (mode !== "worn hand") {
        const equip = next();
        expect(equip).toMatchObject({
          op: { kind: "equip", item: "stone_pickaxe", destination: "hand" },
          probe: { pick: "stone_pickaxe", minimumDurability: 1 },
        });
        if (mode === "late equip") {
          if (!equip) throw Error("missing equip");
          await room.supply(
            equip,
            async () => null,
            () => true,
          );
          const clock = vi
            .spyOn(Date, "now")
            .mockReturnValue(Date.now() + 5000);
          onTestFinished(() => {
            clock.mockRestore();
          });
          // Past the dispatch delay, the unconfirmed operation is still suppressed.
          expect(next()?.op).not.toEqual(equip.op);
          expect(
            room.decisions[0]?.checks.some(
              (check) =>
                check.area === "再試行" && check.detail.includes("equip"),
            ),
          ).toBe(true);
          clock.mockReturnValue(Date.now() + 5000);
        }
        Object.assign(v.self.equipment, { hand: worn });
      }
      const last = next();
      expect(last).toMatchObject({
        op: { kind: "dig" },
        probe: { minimumDurability: 1 },
      });
      if (!last) throw Error("missing last cut");
      await room.supply(
        last,
        async () => {
          opened = true;
          Object.assign(v.self, {
            inventory: [fresh, spare],
            equipment: { hand: null },
          });
          c.stock.stone_pickaxe = 2;
          return v;
        },
        () => true,
      );
      expect(next()?.op).toMatchObject({
        kind: "equip",
        item: "stone_pickaxe",
        destination: "hand",
      });
      if (mode === "late equip") {
        await room.command(
          {
            command: { op: "mode", mode: "auto", locks: ["equip"] },
            request: randomUUID(),
            dimension: c.dimension,
          },
          operator,
        );
        expect(roomSchema.parse(store.readRoom()).locks).toEqual(["equip"]);
        expect(next()?.op?.kind).not.toBe("equip");
      }
      Object.assign(v.self.equipment, { hand: spare });
      expect(next()?.op).toMatchObject({
        kind: "dig",
        position: { x: 41, y: 31, z: 2 },
      });
      return;
    }
    const cut = next();
    if (mode === "reserve") {
      expect(cut?.op?.kind).not.toBe("dig");
      return;
    }
    if (!cut?.probe) throw Error("missing sample");
    expect(cut.op).toMatchObject({
      kind: "dig",
      position: { x: 41, y: 31, z: 1 },
    });
    let invoked = false;
    await room.supply(
      cut,
      async (_op, _phase, _expected, confirm) => {
        invoked = true;
        expect(confirm?.()).toBe(true);
        if (mode === "veto") blocked = true;
        if (mode === "exposure") opened = true;
        expect(confirm?.()).toBe(mode !== "exposure");
        if (mode !== "arrive") return null;
        opened = true;
        return v;
      },
      () => true,
    );
    expect(invoked).toBe(true);
    if (mode === "arrive")
      expect(next()?.op).toMatchObject({
        kind: "dig",
        position: { x: 41, y: 31, z: 2 },
      });
  },
);

it.each([
  { light: 22, bread: 12, target: "ore" },
  { light: 24, bread: 12, target: "ore" },
  { light: 24, bread: 7, target: "ore" },
  { light: 7, bread: 12, target: "return" },
  { light: 22, bread: 2, target: "return" },
  { light: 8, bread: 4, target: "ore" },
  { light: 22, bread: 12, target: "supplies" },
])(
  "does not reverse a lit approach solely for a travel margin ($light/$bread/$target)",
  ({ light, bread, target: goal }) => {
    const { store, world, agent, blocks, state } = setup();
    const home = { ...origin, x: -42 };
    const s = state();
    s.landmarks = { home };
    s.provisionUntil = Date.now() + 1800000;
    const chest = { ...origin, x: 2 };
    if (goal === "supplies") {
      blocks.set(key(chest), "chest");
      s.storageMemory = [
        {
          position: chest,
          dimension: "overworld",
          stock: { torch: 8 },
          space: {},
          at: Date.now(),
        },
      ];
    }
    store.writeRoom(s);
    const stock = {
      stone_pickaxe: 1,
      stone_sword: 1,
      bread,
      raw_iron: 23,
      torch: light,
    };
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock }),
      baseChests: () => (goal === "supplies" ? [chest] : []),
    };
    const room = new ControlRoom(store, w, agent);
    const position = { ...origin, x: 10, dimension: "overworld" };
    const observed = {
      ...view,
      perception: {
        ...view.perception,
        blocks: [],
        nearbyDroppedItems: {
          entities: [
            {
              id: 17,
              position,
              distance: 10,
              droppedItem: { name: "raw_iron", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const step = room.provision(observed, () => false);
    if (goal === "return")
      expect(step?.op).toMatchObject({
        kind: "move_to",
        position: { x: -41.5 },
      });
    else if (goal === "supplies") {
      expect(step).toMatchObject({
        op: { kind: "open_window" },
        take: { item: "torch", count: 2 },
      });
      stock.torch = 24;
      expect(room.provision(observed, () => false)?.op).toMatchObject({
        kind: "collect_item",
        entityId: 17,
      });
    } else
      expect(step?.op).toMatchObject({ kind: "collect_item", entityId: 17 });
  },
);
