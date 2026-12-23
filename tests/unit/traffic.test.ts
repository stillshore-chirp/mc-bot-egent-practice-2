import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { expect, it, onTestFinished } from "vitest";
import {
  watchFootfalls,
  stepLimit,
  type Footfall,
  type Trail,
} from "../../src/minecraft/footfalls.js";
import { CompanionStore } from "../../src/player/store.js";

function observe(stair = false) {
  let now = 1000;
  const bot = Object.assign(new EventEmitter(), {
    game: { dimension: "overworld" },
    health: 20,
    entity: {
      position: new Vec3(0.5, 70, 0.5),
      onGround: true,
      isInWater: false,
    },
    blockAt: (p: Vec3) => ({
      boundingBox: "block",
      name: stair && Math.floor(p.x) === 1 ? "cobblestone_stairs" : "stone",
      position: p.floored(),
    }),
  });
  const end = watchFootfalls(bot as unknown as Bot, () => now);
  const tick = (x: number, y = 70, ms = 100) => {
    now += ms;
    bot.entity.position = new Vec3(x + 0.5, y, 0.5);
    bot.emit("physicsTick");
  };
  return { bot, end, tick };
}
function store() {
  const s = CompanionStore.open(":memory:");
  onTestFinished(() => s.close());
  return s.traffic;
}
const dim = "overworld";
const climb: Trail = {
  dimension: dim,
  gaps: 0,
  steps: [
    [0, 70, 0, 0],
    [1, 71, 0, 500],
  ],
};

it("uses actual landings, not time spent standing, jumping, swimming or missing samples", () => {
  const { bot, end, tick } = observe();
  tick(0);
  bot.entity.onGround = false;
  tick(1, 71);
  tick(1, 71);
  bot.entity.onGround = true;
  tick(1, 71);
  tick(2, 71, 400);
  tick(5, 71);
  bot.entity.isInWater = true;
  tick(6, 71);
  bot.entity.isInWater = false;
  tick(6, 71);
  for (let i = 0; i < 15; i++) tick(6, 71);
  tick(7, 71);
  tick(8, 71);
  expect(end()).toEqual({
    dimension: dim,
    gaps: 4,
    steps: [
      [0, 70, 0, 0],
      [1, 71, 0, 400],
      [2, 71, 0, 0],
      [5, 71, 0, 0],
      [6, 71, 0, 0],
      [7, 71, 0, 0],
      [8, 71, 0, 100],
    ],
  });
  expect(bot.eventNames()).toEqual([]);
});

it.each(["spawn", "death", "end", "forcedMove", "dimension", "damage"])(
  "discards an interrupted walk on %s",
  (reason) => {
    const { bot, end, tick } = observe();
    tick(1);
    tick(2);
    if (reason === "dimension") bot.game.dimension = "the_nether";
    else if (reason === "damage") bot.health--;
    else bot.emit(reason);
    tick(3);
    expect(end()).toBeUndefined();
    expect(bot.eventNames()).toEqual([]);
  },
);

it("does not combine failed observations, flat repeats, shuffling or a single climb", () => {
  const t = store();
  const steps: Footfall[] = [
    [0, 70, 0, 0],
    [1, 70, 0, 500],
    [2, 70, 0, 500],
    [3, 70, 0, 500],
  ];
  for (let i = 0; i < 4; i++) {
    t.record({ ...climb, steps });
    t.record({
      ...climb,
      steps: [
        [0, 70, 0, 0],
        [1, 71, 0, 0],
        [3, 72, 0, 800],
      ],
    });
  }
  t.record({
    ...climb,
    steps: [...climb.steps, [0, 70, 0, 300], [1, 71, 0, 550]],
  });
  t.record({ ...climb, dimension: "the_nether" });
  expect(t.read(dim).candidates).toEqual([]);
  t.record({
    ...climb,
    steps: [
      [1, 71, 0, 0],
      [0, 70, 0, 250],
    ],
  });
  expect(t.read(dim).candidates).toEqual([
    expect.objectContaining({
      kind: "step",
      forward: 1,
      reverse: 1,
      ms: 750,
      climbs: 1,
      blocks: 2,
    }),
  ]);
});

it("ranks a repeated detour by elapsed overhead without attributing it to an unvisited shortcut", () => {
  const t = store();
  const steps: Footfall[] = [
    [0, 70, 0, 0],
    [0, 70, 1, 220],
    [0, 70, 2, 260],
    [1, 70, 2, 300],
    [2, 70, 2, 250],
    [2, 70, 1, 250],
    [2, 70, 0, 240],
  ];
  t.record(climb);
  t.record(climb);
  t.record({ ...climb, steps });
  expect(t.read(dim).candidates).toHaveLength(1);
  t.record({
    ...climb,
    steps: steps
      .slice()
      .reverse()
      .map(([x, y, z], i) => [x, y, z, i ? 250 : 0]),
  });
  const report = t.read(dim);
  expect(report.overlap).toBeGreaterThan(0);
  const ranked = report.candidates;
  expect(ranked.filter((r) => r.kind === "detour")).toHaveLength(1);
  expect(ranked[0]).toMatchObject({
    kind: "detour",
    ms: 3020,
    blocks: 12,
    forward: 1,
    reverse: 1,
    from: { x: 0, z: 0 },
    to: { x: 2, z: 0 },
  });
  expect(ranked.at(-1)?.kind).toBe("step");
});

it("bounds retained walks, reopens observations and ages old candidates out", () => {
  const { end, tick } = observe();
  for (let x = 1; x <= stepLimit + 20; x++) tick(x);
  const captured = end();
  expect(captured?.steps).toHaveLength(stepLimit);
  expect(captured?.steps[0]?.[3]).toBe(0);
  const dir = mkdtempSync(join(tmpdir(), "travel-"));
  const path = join(dir, "history.sqlite");
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const s = CompanionStore.open(path);
  try {
    for (let i = 0; i < 400; i++)
      expect(s.traffic.record(climb, 1000 + i)).toBe(true);
  } finally {
    s.close();
  }
  const restored = CompanionStore.open(path);
  try {
    const snap = restored.traffic.read(dim, 1500);
    expect(snap.legs).toBe(384);
    expect(snap.candidates[0]?.forward).toBe(384);
    expect(snap.candidates[0]?.journeys).toHaveLength(2);
    expect(restored.traffic.read(dim, 1500 + 4 * 3600000).candidates).toEqual(
      [],
    );
    expect(restored.traffic.read(dim, 999).legs).toBe(0);
  } finally {
    restored.close();
  }
  expect(restored.traffic.record(climb)).toBe(false);
});

it.each([false, true])(
  "includes both halves of the same stair in elapsed time, descending %s",
  (reverse) => {
    const { end, tick } = observe(true);
    if (reverse) {
      tick(2, 71);
      tick(1, 71, 190);
      tick(1, 70.5, 135);
      tick(0, 70, 170);
    } else {
      tick(1, 70.5, 190);
      tick(1, 71, 135);
      tick(2, 71, 170);
    }
    const t = end();
    expect(t?.gaps).toBe(reverse ? 1 : 0);
    expect(t?.steps.slice(-3).map((p) => p[3])).toEqual([0, 190, 305]);
  },
);
it("does not bridge a missed tick, a different support or a different stair level", () => {
  for (const [stair, height, elapsed] of [
    [true, 71, 400],
    [false, 71, 150],
    [true, 72, 150],
  ] as const) {
    const { end, tick } = observe(stair);
    tick(1, 70.5);
    tick(1, height, elapsed);
    tick(2, height);
    expect(end()?.steps.map((p) => p[3])).toEqual([0, 100, 0, 100]);
  }
});

it("associates an observed rise with the endpoints of its journey without joining across a gap", () => {
  const t = store();
  const steps: Footfall[] = [
    [-4, 69, -3, 0],
    [0, 70, 0, 0],
    [1, 71, 0, 410],
    [2, 71, 0, 210],
  ];
  for (let n = 0; n < 2; n++) t.record({ ...climb, steps, gaps: 1 });
  t.record({
    ...climb,
    steps: [
      [1, 71, 0, 0],
      [0, 70, 0, 390],
    ],
  });
  const c = t.read(dim).candidates;
  expect(c).toHaveLength(1);
  const ends = { start: { x: -4, y: 69, z: -3 }, end: { x: 2, y: 71, z: 0 } };
  expect(c[0]).toMatchObject({
    forward: 2,
    reverse: 1,
    ms: 1210,
    journeys: [ends, ends],
  });
});

it("keeps a repeated uphill route among many other approaches to the same step", () => {
  const t = store();
  const ascend = (start: number) =>
    t.record({
      ...climb,
      gaps: 1,
      steps: [[start, 68, -4, 0], ...climb.steps, [2, 71, 0, 230]],
    });
  ascend(-9);
  for (let n = 0; n < 10; n++) ascend(n);
  ascend(-9);
  const step = t.read(dim).candidates[0];
  expect(step?.journeys?.filter((j) => j.start.x === -9)).toHaveLength(2);
  expect(step?.forward).toBe(12);
  expect(step?.ms).toBe(6000);
});
