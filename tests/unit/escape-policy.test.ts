import { it, expect } from "vitest";
import { EscapePolicy } from "../../src/player/escape-policy.js";
import {
  hostileEntity,
  makeNearbyHostiles,
  makeObservation,
} from "./runtime-fixture.js";

it("retains three failed exits and only extends the pursuit for interruption", () => {
  const policy = new EscapePolicy();
  for (const x of [1, 2, 3, 4]) policy.noteFailedExit({ x, z: 2 });
  expect(policy.failedExits.map((p) => p.x)).toEqual([2, 3, 4]);
  expect(policy.active(100)).toBe(false);
  policy.noteFailedExit({ x: 5, z: 2 }, 100);
  expect(policy.active(6599)).toBe(true);
  expect(policy.active(6600)).toBe(false);
  policy.newLife(7000);
  expect(policy.failedExits).toEqual([]);
});
it("continues blast avoidance through sixteen blocks, and drops pursuit on the next life", () => {
  const v = makeObservation();
  const policy = new EscapePolicy();
  policy.begin(100, false);
  policy.blastTurn(v, 100);
  const chased = (distance: number) =>
    policy.isPursued(
      v,
      [{ ...hostileEntity(1, distance), name: "creeper", distance }],
      200,
      false,
      false,
    );
  expect(chased(16)).toBe(true);
  expect(chased(16.1)).toBe(false);
  policy.newLife(200);
  expect(chased(4)).toBe(false);
  expect(policy.avoidingBlast(200)).toBe(false);
});

function blindBend(track: (() => boolean) | undefined, position = 3.5) {
  const policy = new EscapePolicy();
  const start = makeObservation();
  Object.assign(start.self.position, { x: 0.5, z: 0.5 });
  policy.begin(100, false);
  policy.blastTurn(start, 100, track);
  policy.recordStep(start, 100);
  const v = makeObservation();
  Object.assign(v.self.position, { x: position, z: 0.5 });
  const context = {
    v,
    mobs: [],
    room: undefined,
    now: 400,
    hurt: false,
    freshLife: false,
    chase: false,
    lava: undefined,
    travelThreat: undefined,
    permitted: () => true,
    map: {
      cell: ({ y }: { y: number }) => (y === 63 ? "stone" : "air"),
      targets: () => [],
    },
  };
  const next = () => {
    const danger = policy.assess(
      context,
      { knownFoodInventory: () => [], isRoutineFood: () => false },
      false,
      () => undefined,
    );
    return danger && policy.route(context, danger).exit();
  };
  return { policy, context, next };
}

it.each([
  "step",
  "home",
  "forbidden",
  "lost",
  "expired",
  "gap",
  "flat",
  "no return",
] as const)(
  "clears a short step when the older approach gives no exit (%s)",
  (mode) => {
    const { policy, context, next } = blindBend(() => true);
    policy.newLife(500);
    const walk = (x: number, z: number, y: number) => {
      const v = makeObservation();
      Object.assign(v.self.position, { x, z, y });
      policy.begin(600, false);
      return v;
    };
    policy.recordStep(walk(-9.5, 0.5, 65), 600);
    policy.recordStep(walk(-4.5, 0.5, 65), 700);
    const top = walk(0.5, 0.5, mode === "flat" ? 64 : 65);
    policy.blastTurn(top, 800, () => mode !== "lost");
    policy.recordStep(top, 800);
    context.now = mode === "expired" ? 7200 : 1000;
    Object.assign(context.v.self.position, { x: 0.5, y: 64.23, z: 1.5 });
    if (mode === "home")
      Object.assign(context, {
        room: {
          landmarks: { home: { x: -24, y: 75, z: 0 } },
          excludes: () => false,
        },
      });
    context.permitted = (({ z }: { z: number }) =>
      mode !== "forbidden" || z !== 2) as typeof context.permitted;
    context.map.cell = (({ x, y, z }: { x: number; y: number; z: number }) => {
      if (z === 0 && x <= 0 && x >= -10 && y >= 65) return "air";
      if (z === 1 && x === 0 && y >= 64) return "air";
      if (
        mode !== "no return" &&
        z === 2 &&
        x <= 0 &&
        x >= -3 &&
        (y >= 64 || mode === "gap")
      )
        return "air";
      return "stone";
    }) as typeof context.map.cell;
    const result = next();
    if (mode === "step" || mode === "home") {
      expect(result?.sprint).toBe(true);
      expect(result?.op).toMatchObject({
        kind: "move_to",
        position: { x: -2.5, y: 64, z: 2.5 },
      });
      expect(next()?.op).toBeUndefined();
    } else expect(result?.op).toBeUndefined();
  },
);

it("clears a blind corner once using the last footing away from home", () => {
  const { next } = blindBend(() => true);
  const exit = next();
  expect(exit?.sprint).toBe(true);
  expect(exit?.op).toMatchObject({
    kind: "move_to",
    position: { x: 10.5, z: 0.5 },
  });
  expect(next()).toBeUndefined();
});

it("does not cross a forbidden cell to continue an unseen pursuit", () => {
  const { context, next } = blindBend(() => true);
  context.permitted = () => false;
  expect(next()?.op).toBeUndefined();
  expect(next()).toBeUndefined();
});

it("requires fresh contact, displacement and a fit runner in the same life and dimension", () => {
  expect(blindBend(undefined).next()).toBeUndefined();
  expect(blindBend(() => false).next()).toBeUndefined();
  expect(blindBend(() => true, 0.6).next()).toBeUndefined();
  const expired = blindBend(() => true);
  expired.context.now = 6600;
  expect(expired.next()).toBeUndefined();
  const dead = blindBend(() => true);
  dead.policy.newLife(300);
  expect(dead.next()).toBeUndefined();
  for (const change of [
    { food: 6 },
    { inWater: true },
    { onFire: true },
    { suffocating: true },
  ]) {
    const { context, next } = blindBend(() => true);
    Object.assign(context.v.self, change);
    expect(next()).toBeUndefined();
  }
  const away = blindBend(() => true);
  Object.assign(away.context.v, { dimension: "the_nether" });
  expect(away.next()).toBeUndefined();
});

it.each([
  "crossfire",
  "short cover",
  "no side",
  "forbidden",
  "expired",
  "changed world",
  "new life",
  "no chase",
])("retreats from an archer after losing sight of melee (%s)", (mode) => {
  const policy = new EscapePolicy();
  const start = makeObservation();
  Object.assign(start.self.position, { x: 12.5, z: 0.5 });
  if (mode === "changed world") {
    Object.assign(start, { dimension: "the_nether" });
    Object.assign(start.self.position, { dimension: "the_nether" });
  }
  policy.begin(100, false);
  policy.recordStep(start, 100);
  if (mode !== "no chase") policy.recordContact(start, undefined, 100);
  const middle = makeObservation();
  Object.assign(middle.self.position, { x: 7.5, z: 0.5 });
  policy.recordStep(middle, 1800);
  if (mode === "new life") policy.newLife(1900);
  const archer = {
    ...hostileEntity(2, -7),
    name: "skeleton",
    distance: 7.5,
    position: { x: -7, y: 64, z: 0.5, dimension: "overworld" },
  };
  const v = makeObservation({
    health: 4,
    food: 14,
    nearbyHostiles: makeNearbyHostiles([archer]),
  });
  Object.assign(v.self.position, { x: 0.5, z: 0.5 });
  const map = {
    cell: ({ x, y, z }: { x: number; y: number; z: number }) =>
      y === 63
        ? "stone"
        : z === 0 ||
            (mode !== "no side" &&
              x === 0 &&
              z > 0 &&
              (mode !== "short cover" || z <= 3))
          ? "air"
          : "stone",
    targets: () => [],
  };
  const context = {
    v,
    mobs: [archer],
    room: undefined,
    map,
    permitted: () => true,
    hurt: true,
    chase: true,
    freshLife: false,
    lava: undefined,
    travelThreat: undefined,
    now: mode === "expired" ? 6700 : 3500,
  };
  const danger = policy.assess(
    context,
    { knownFoodInventory: () => [], isRoutineFood: () => false },
    false,
    () => undefined,
  );
  if (!danger) throw Error();
  const step = policy
    .route(
      {
        ...context,
        room:
          mode === "forbidden"
            ? ({
                excludes: (p: { z: number }) => p.z > 0,
              } as unknown as NonNullable<
                Parameters<EscapePolicy["route"]>[0]["room"]
              >)
            : undefined,
      },
      danger,
    )
    .exit();
  if (step.op?.kind !== "move_to") throw Error();
  if (mode === "crossfire" || mode === "short cover") {
    expect(step.op.position.z).toBeGreaterThan(2);
    expect(step.op.position.x).toBe(0.5);
  } else expect(step.op.position.x).toBeGreaterThan(4);
});

it.each([
  "switch",
  "only",
  "expired",
  "new life",
  "different dimension",
  "no history",
  "later leg",
])(
  "compares exits when a creeper appears just after a short melee retreat (%s)",
  (mode) => {
    const policy = new EscapePolicy();
    const origin = makeObservation();
    Object.assign(origin.self.position, { x: 0.5, z: -2.5, y: 63 });
    if (mode === "different dimension") {
      Object.assign(origin, { dimension: "the_nether" });
      Object.assign(origin.self.position, { dimension: "the_nether" });
    }
    const now = 40000;
    policy.begin(now, false);
    if (mode !== "no history") {
      policy.recordStep(origin, now);
      policy.recordContact(origin, undefined, now);
    }
    if (mode === "new life") policy.newLife(now + 200);
    if (mode === "later leg") policy.recordStep(makeObservation(), now + 200);
    const mob = {
      ...hostileEntity(2, 6),
      name: "creeper",
      distance: 6,
      position: { x: 0.5, y: 64, z: 6.5, dimension: "overworld" },
    };
    const v = makeObservation({
      health: 12,
      food: 13,
      nearbyHostiles: makeNearbyHostiles([mob]),
    });
    Object.assign(v.self.position, { x: 0.5, y: 64, z: 0.5 });
    const map = {
      cell: ({ x, y, z }: { x: number; y: number; z: number }) => {
        const side = mode !== "only" && z === 0 && x >= 1 && x <= 5;
        if (!side && !(x === 0 && z >= -3 && z <= 7)) return "stone";
        return y < (z < 0 ? 63 : 64) ? "stone" : "air";
      },
      targets: () => [],
    };
    const ctx = {
      v,
      mobs: [mob],
      room: undefined,
      map,
      permitted: () => true,
      hurt: false,
      chase: true,
      freshLife: false,
      lava: undefined,
      travelThreat: undefined,
      now: now + (mode === "expired" ? 7000 : 1000),
    };
    const danger = policy.assess(
      ctx,
      { knownFoodInventory: () => [], isRoutineFood: () => false },
      false,
      () => undefined,
    );
    if (!danger) throw Error();
    const op = policy.route(ctx, danger).exit().op;
    if (op?.kind !== "move_to") throw Error();
    if (mode === "switch") expect(op.position.x).toBeGreaterThan(4);
    else expect(op.position.z).toBeLessThan(-2);
  },
);

it.each([
  "follow",
  "stationary",
  "new attacker",
  "hungry",
  "expired",
  "new life",
  "next turn",
  "forbidden",
  "no chase",
] as const)(
  "keeps sprinting on the turn only for the current closing pursuer (%s)",
  (mode) => {
    const policy = new EscapePolicy();
    const initial = makeObservation();
    Object.assign(initial.self.position, { x: 15.5, y: 64, z: -15.5 });
    policy.begin(100, false);
    policy.recordStep(initial, 100);
    policy.recordContact(initial, undefined, 100, {
      ...hostileEntity(1, 11.75),
      distance: 3.75,
    });
    if (mode === "new life") policy.newLife(500);
    const x = mode === "stationary" ? 11.75 : 14.41;
    const attacker = {
      ...hostileEntity(mode === "new attacker" ? 2 : 1, x),
      distance: 22.5 - x,
      position: { x, y: 64, z: -15.5, dimension: "overworld" },
    };
    const v = makeObservation({
      food: mode === "hungry" ? 6 : 17,
      nearbyHostiles: makeNearbyHostiles([attacker]),
    });
    Object.assign(v.self.position, { x: 22.5, y: 64, z: -15.5 });
    if (mode === "next turn") policy.recordStep(v, 1200);
    const context = {
      v,
      mobs: [attacker],
      room: undefined,
      now: mode === "expired" ? 7000 : 1800,
      hurt: false,
      freshLife: false,
      chase: mode !== "no chase",
      lava: undefined,
      travelThreat: undefined,
      permitted: () => true,
      map: {
        cell: ({ y }: { y: number }) => (y === 63 ? "stone" : "air"),
        targets: () => [],
      },
    };
    const danger = policy.assess(
      context,
      { knownFoodInventory: () => [], isRoutineFood: () => false },
      false,
      () => undefined,
    );
    if (!danger) {
      expect(mode).toBe("no chase");
      return;
    }
    const room = {
      excludes: () => mode === "forbidden",
      landmarks: { home: { x: -2, y: 64, z: 3 } },
    } as unknown as NonNullable<Parameters<EscapePolicy["route"]>[0]["room"]>;
    const result = policy.route({ ...context, room }, danger).exit();
    if (mode === "forbidden") expect(result.op).toBeUndefined();
    else expect(result.op?.kind).toBe("move_to");
    if (mode === "follow" && result.op?.kind === "move_to") {
      const { x, z } = result.op.position;
      expect(
        Math.hypot(x - attacker.position.x, z - attacker.position.z),
      ).toBeGreaterThanOrEqual(10);
      expect(Math.hypot(x + 2, z - 3)).toBeLessThan(Math.hypot(24.5, 18.5));
    }
    expect(result.sprint).toBe(mode === "follow");
  },
);

it.each([
  "same",
  "different",
  "expired",
  "new life",
  "closed",
  "unseen",
  "not displaced",
  "no chase",
])(
  "compares a covered side leg with another open sprint under the same bow (%s)",
  (mode) => {
    const policy = new EscapePolicy();
    const shooter = {
      ...hostileEntity(2, -7),
      name: "pillager",
      distance: 7.5,
      position: { x: -7, y: 64, z: 0.5, dimension: "overworld" },
    };
    const previous = makeObservation({
      nearbyHostiles: makeNearbyHostiles(
        mode === "unseen"
          ? []
          : [
              {
                ...shooter,
                id: mode === "different" ? 3 : 2,
                distance: mode === "not displaced" ? 7.5 : 4.5,
              },
            ],
      ),
    });
    Object.assign(previous.self.position, {
      x: mode === "not displaced" ? 0.5 : -2.5,
      z: 0.5,
    });
    policy.begin(10000, false);
    policy.recordStep(
      previous,
      10000,
      previous.perception.nearbyHostiles?.entities[0],
    );
    if (mode === "new life") policy.newLife(10100);
    const v = makeObservation({
      health: 14,
      food: 20,
      nearbyHostiles: makeNearbyHostiles([shooter]),
    });
    Object.assign(v.self.position, { x: 0.5, z: 0.5 });
    const context = {
      v,
      mobs: [shooter],
      room: undefined,
      map: {
        cell: ({ x, y, z }: { x: number; y: number; z: number }) =>
          y === 63
            ? "stone"
            : z === 0 || (mode !== "closed" && x === 0 && z > 0 && z <= 4)
              ? "air"
              : "stone",
        targets: () => [],
      },
      permitted: () => true,
      hurt: true,
      freshLife: false,
      chase: mode !== "no chase",
      lava: undefined,
      travelThreat: undefined,
      now: mode === "expired" ? 16500 : 11200,
    };
    const danger = policy.assess(
      context,
      { knownFoodInventory: () => [], isRoutineFood: () => false },
      false,
      () => undefined,
    );
    if (mode === "no chase") {
      expect(danger).toBeUndefined();
      return;
    }
    if (!danger) throw Error("expected retreat");
    policy.begin(context.now, false);
    const step = policy.route(context, danger).exit();
    if (step.op?.kind !== "move_to") throw Error("expected a passable exit");
    if (mode === "same") {
      expect(step.op.position.z).toBeGreaterThan(2);
      expect(step.op.position.x).toBe(0.5);
      expect(step.clearance).toBeDefined();
    } else expect(step.op.position.x).toBeGreaterThan(4);
  },
);

it("remembers our exposed footing across hunger changes only while the same threat is near", () => {
  const rest = (near = () => true) => {
    const policy = new EscapePolicy();
    policy.recordStep(
      makeObservation({ health: 9 }),
      100,
      { ...hostileEntity(3, 7), name: "pillager" },
      near,
    );
    return policy;
  };
  const view = (health = 10) =>
    makeObservation({ health, nearbyHostiles: makeNearbyHostiles([]) });
  const policy = rest();
  const from = { x: 0, y: 64, z: 0 };
  expect(policy.exposedApproach(view(), 1000)).toEqual(from);
  const hungry = { ...view(), self: { ...view().self, food: 17 } };
  expect(policy.exposedApproach(hungry, 14000)).toEqual(from);
  const outside = makeObservation({
    health: 13,
    nearbyHostiles: makeNearbyHostiles([
      { ...hostileEntity(3, 20), name: "pillager", distance: 20 },
    ]),
  });
  expect(policy.exposedApproach(outside, 15000)).toEqual(from);
  expect(policy.exposedApproach(view(17), 30100)).toBeUndefined();
  let near = true;
  const lost = rest(() => near);
  near = false;
  expect(lost.exposedApproach(view(), 1100)).toBeUndefined();
  near = true;
  expect(lost.exposedApproach(view(), 1200)).toBeUndefined();
  const nextLife = rest();
  nextLife.newLife(200);
  expect(nextLife.exposedApproach(view(), 300)).toBeUndefined();
  for (const other of [
    view(20),
    { ...view(), dimension: "the_nether" },
    makeObservation({ health: 9 }),
    makeObservation({
      health: 10,
      nearbyHostiles: makeNearbyHostiles([hostileEntity(4, 3)]),
    }),
    { ...view(), self: { ...view().self, food: 11 } },
    { ...view(), self: { ...view().self, inWater: true } },
    { ...view(), self: { ...view().self, onFire: true } },
    { ...view(), self: { ...view().self, suffocating: true } },
    {
      ...view(),
      perception: {
        ...view().perception,
        nearbyHostiles: {
          ...makeNearbyHostiles([]),
          candidateSearchMayBeTruncated: true,
        },
      },
    },
  ])
    expect(rest().exposedApproach(other, 1100)).toBeUndefined();
});
it("limits both farm destinations to the covered part of the crossing", () => {
  const setup = () => {
    const policy = new EscapePolicy();
    const shooter = {
      ...hostileEntity(2, 10.5),
      name: "skeleton",
      position: { x: 10.5, y: 64, z: 0.5, dimension: "overworld" },
    };
    let near = true;
    policy.recordStep(makeObservation({ health: 9 }), 100, shooter, () => near);
    // No further position updates may enter the crossing decision.
    shooter.position.x = -10;
    const check = (
      goal = 17.5,
      now = 1500,
      food = 16,
      allow = () => true,
      wall = true,
    ) => {
      const v = makeObservation({
        health: 9,
        food,
        nearbyHostiles: makeNearbyHostiles([]),
      });
      Object.assign(v.self.position, { x: 0.5, z: 4.5 });
      return policy.fieldDeparture(
        v,
        {
          cell: ({ x, y, z }) =>
            y === 63 || (wall && x >= 5 && x <= 6 && z === 2) ? "stone" : "air",
          targets: () => [],
        },
        now,
        { x: goal, y: 64, z: 4.5 },
        allow,
      );
    };
    return {
      check,
      policy,
      leave: () => {
        near = false;
      },
    };
  };
  const { check, leave } = setup();
  for (const dest of [17.5, 36.5]) {
    const step = check(dest);
    if (!step || step === "recheck" || step.kind !== "move_to")
      throw Error("expected covered progress");
    expect(step.position.x).toBeGreaterThan(1.5);
    expect(step.position.x).toBeLessThan(5);
    expect(step.position.z).toBe(4.5);
  }
  expect(check(17, 1500, 16, () => false)).toBe("recheck");
  expect(check(17, 1500, 16, () => true, false)).toBeUndefined();
  expect(check(-6)).toBeUndefined();
  expect(check(17, 6600)).toBeUndefined();
  leave();
  expect(check()).toBeUndefined();
  expect(setup().check(17, 1500, 0)).toBeUndefined();
  const reset = setup();
  reset.policy.newLife(300);
  expect(reset.check()).toBeUndefined();
});
