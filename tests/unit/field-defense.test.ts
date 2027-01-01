import { isBurialBlock } from "../../src/minecraft/player-body-observation.js";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { observeWorksite } from "../../src/minecraft/worksite.js";
import { describe, expect, it } from "vitest";
import type {
  PlayerBody,
  PlayerBodyObservation as View,
  PlayerOperationResult,
} from "../../src/minecraft/player-body.js";
import type { BodyVisibleEntity as Mob } from "../../src/minecraft/player-body-observation.js";
import type { Worksite } from "../../src/minecraft/worksite.js";
import {
  contactEvidence,
  closingMelee,
  screenedWork,
  circlingPack,
  digContact,
  mealContact,
  travelContact,
  clearForTravel,
  continuingBlastPursuit,
  sprintHome,
  finishBlastTurn,
  blastCover,
  blastThreat,
  burialExit,
  bankExit,
  swimClear,
  lavaExit,
  blockedInflow,
  escapeRoute,
  mealCover,
  FieldDefense,
  retreat,
  shouldInterruptWork,
  visibleThreats,
} from "../../src/player/field-defense.js";

const floor: Worksite = {
  cell: ({ y }) => (y === 69 ? "stone" : "air"),
  targets: () => [],
};
const body = {
  recentDamageFrom: () => true,
  trackContact: () => () => true,
} as unknown as PlayerBody;
function enemy(name: string, distance: number, more: Partial<Mob> = {}): Mob {
  return {
    id: 2,
    name,
    kind: "mob",
    isPlayer: false,
    category: "Hostile mobs",
    distance,
    health: 20,
    position: { x: 0.5, y: 70, z: distance + 0.5, dimension: "overworld" },
    ...more,
  };
}
function view(
  mobs: Mob[],
  health = 20,
  off: string | null = null,
  items: string[] = [],
): View {
  function stack(name: string, slot: number) {
    return {
      slot,
      name,
      count: 6,
      durability: 50,
      maxDurability: 100,
      customName: null,
      enchantments: [],
    };
  }
  return {
    dimension: "overworld",
    self: {
      position: { x: 0.5, y: 70, z: 0.5 },
      health,
      food: 16,
      mountedEntityId: null,
      inventory: items.map((n, i) => stack(n, 9 + i)),
      equipment: { hand: null, "off-hand": off ? stack(off, 45) : null },
    },
    perception: {
      nearbyHostiles: {
        source: "client_received_unoccluded_nearby_hostiles",
        entities: mobs,
      },
    },
  } as unknown as View;
}
describe("burial exit", () => {
  const head = { x: 0, y: 71, z: 0 };
  const west = { x: -1, y: 70, z: 0 };
  function tunnel(
    above: string | null = "gravel",
    support = "stone",
    ceiling: string | null = "air",
  ): Worksite {
    return {
      ...floor,
      cell: ({ x, y, z }) => {
        if (!x && !z) return y === 72 ? above : "gravel";
        if (x !== -1 || z) return "stone";
        if (y === 69) return support;
        return y === 71 ? ceiling : "air";
      },
    };
  }
  it("uses a permitted level opening before the next falling block", () => {
    for (const name of ["sand", "red_sand", "gravel", "blue_concrete_powder"]) {
      expect(isBurialBlock(name)).toBe(true);
      expect(burialExit(view([]), head, tunnel(name), () => true, [])).toEqual(
        west,
      );
    }
  });
  it("keeps digging for a single block, a closed shaft or a failed step", () => {
    expect(isBurialBlock("air")).toBe(false);
    expect(isBurialBlock(null)).toBe(false);
    for (const map of [
      tunnel("sand", "lava"),
      tunnel("sand", "magma_block"),
      tunnel("gravel", "air"),
      tunnel("gravel", "stone", null),
      tunnel("gravel", "stone", "stone"),
    ])
      expect(burialExit(view([]), head, map, () => true, [])).toBeUndefined();
    expect(
      burialExit(view([]), head, tunnel(), () => false, []),
    ).toBeUndefined();
    expect(
      burialExit(view([]), head, tunnel(), () => true, [west]),
    ).toBeUndefined();
  });
});

function sightResult(before: View, after: View): PlayerOperationResult {
  return {
    before,
    after,
    sameLife: true,
    recoveryRequired: false,
    status: "interrupted",
    operationId: "approach",
    operation: { kind: "look_sweep" },
    startedAt: "",
    completedAt: "",
  };
}

it("distinguishes missing armor readings, non-iron equipment and first sight at the end of an action", () => {
  const seen = view([enemy("zombie", 5)]);
  const empty = view([]);
  const compare = (before: View, after: View) =>
    contactEvidence(sightResult(before, after), "Builder")?.melee;
  expect(compare(empty, seen)).toEqual({
    species: "zombie",
    armor: null,
    armedBefore: false,
    protectedBefore: null,
    before: null,
    after: 5,
    toOrigin: 5,
  });
  const crowd = view([
    enemy("zombie", 2),
    enemy("spider", 8, { id: 3 }),
    enemy("creeper", 12, { id: 4 }),
  ]);
  expect(compare(crowd, empty)).toEqual({
    species: "zombie",
    armor: null,
    armedBefore: false,
    protectedBefore: null,
    before: 2,
    after: null,
    toOrigin: null,
    visibleBefore: 3,
    distantMeleeBefore: 1,
  });
  const gear = view([], 20, null, ["leather_helmet"]).self.inventory[0];
  if (!gear) throw Error();
  const dressed = {
    ...seen,
    self: {
      ...seen.self,
      equipment: { head: gear, torso: null, legs: null, feet: null },
    },
  };
  expect(compare(dressed, empty)).toEqual({
    species: "zombie",
    armor: 1,
    armedBefore: null,
    protectedBefore: false,
    before: 5,
    after: null,
    toOrigin: null,
  });
  for (const excluded of [
    enemy("zombie", 8),
    enemy("skeleton", 2),
    enemy("zombie", 3, { isPlayer: true }),
    enemy("zombie", 3, { username: "Builder" }),
    enemy("zombie", 3, { health: 0 }),
  ])
    expect(compare(view([excluded]), empty)).toBeUndefined();
});

it("records the weapon and both protective slots at first sight, independent of carried gear", () => {
  const before = view([enemy("zombie", 2)], 8, null, [
    "iron_chestplate",
    "iron_leggings",
    "wooden_sword",
  ]);
  const [torso, legs, hand] = before.self.inventory;
  const read = () =>
    contactEvidence(sightResult(before, view([])), "Builder")?.melee;
  Object.assign(before.self.equipment, { torso });
  expect(read()).toMatchObject({ armedBefore: false, protectedBefore: null });
  Object.assign(before.self.equipment, { torso: undefined, legs, hand });
  expect(read()).toMatchObject({ armedBefore: true, protectedBefore: null });
  Object.assign(before.self.equipment, { torso });
  expect(read()).toMatchObject({ armedBefore: true, protectedBefore: true });
  Object.assign(before.self.equipment, { torso: null });
  expect(read()).toMatchObject({ armedBefore: true, protectedBefore: false });
});

describe("ranged sight during an action", () => {
  const shooter = enemy("pillager", 6, {
    id: 3,
    equipment: { mainHand: "crossbow" },
  });
  const melee = enemy("zombie", 1);
  const read = (before: Mob[], after: Mob[]) =>
    contactEvidence(sightResult(view(before), view(after)), "Builder")?.ranged;

  it("records the nearest shooter in sight independently of melee and later replacements", () => {
    const before = [enemy("skeleton", 9, { id: 4 }), melee, shooter];
    const first = { species: "pillager", distance: 6 };
    expect(read(before, [melee])).toEqual({ before: first, after: null });
    expect(read(before, [shooter, enemy("stray", 4, { id: 5 })])).toEqual({
      before: first,
      after: { species: "stray", distance: 4 },
    });
  });

  it.each([
    enemy("witch", 14),
    enemy("drowned", 9, { equipment: { mainHand: "trident" } }),
    enemy("drowned", 8),
    enemy("skeleton", 7),
    enemy("bogged", 10, { equipment: { mainHand: "bow" } }),
  ])("records a new $name in sight after the action", (mob) => {
    expect(read([], [mob])).toEqual({
      before: null,
      after: { species: mob.name, distance: mob.distance },
    });
  });

  it("omits close non-shooters and invalid sight readings at both endpoints", () => {
    expect(read([], [])).toBeUndefined();
    for (const mob of [
      melee,
      enemy("creeper", 2),
      enemy("witch", 14.01),
      enemy("skeleton", 2, { equipment: { mainHand: null } }),
      enemy("pillager", 3, { equipment: { mainHand: "iron_axe" } }),
      enemy("drowned", 2, { equipment: { mainHand: null } }),
      enemy("skeleton", 5, { health: 0 }),
      enemy("pillager", 4, { isPlayer: true }),
      enemy("skeleton", 4, { username: "Builder" }),
    ])
      expect(read([mob], [mob])).toBeUndefined();
  });

  it("distinguishes no shooter in sight during a meal from a missing reading", () => {
    const v = view([]);
    const meal = {
      ...sightResult(v, v),
      operation: { kind: "consume", item: "bread" } as const,
    };
    expect(contactEvidence(meal, "Builder")?.ranged).toEqual({
      before: null,
      after: null,
    });
    for (const partial of [
      { omittedEntityCandidates: 1 },
      { candidateSearchMayBeTruncated: true },
    ]) {
      const clipped = view([]);
      if (!clipped.perception.nearbyHostiles) throw Error();
      Object.assign(clipped.perception.nearbyHostiles, partial);
      expect(
        contactEvidence({ ...meal, after: clipped }, "Builder")?.ranged,
      ).toStrictEqual({ before: null });
    }
    const missing = { ...v, perception: { ...v.perception } };
    Reflect.deleteProperty(missing.perception, "nearbyHostiles");
    expect(
      contactEvidence({ ...meal, before: missing }, "Builder")?.ranged,
    ).toStrictEqual({ after: null });
    expect(
      contactEvidence({ ...meal, before: missing, after: missing }, "Builder")
        ?.ranged,
    ).toBeUndefined();
  });

  it("requires sight from the same confirmed life and dimension", () => {
    const result = sightResult(view([shooter]), view([]));
    for (const change of [
      { sameLife: false, after: view([], 0) },
      { sameLife: null },
      { recoveryRequired: true },
      { before: null },
      { after: null },
      { after: { ...view([]), dimension: "the_nether" } },
    ])
      expect(
        contactEvidence({ ...result, ...change }, "Builder")?.ranged,
      ).toBeUndefined();
  });
});

describe("escape across planted rows", () => {
  const mob = enemy("creeper", 1.9);
  const start = view([mob], 14);
  const v = {
    ...start,
    self: {
      ...start.self,
      position: { ...start.self.position, y: 69 + 15 / 16 },
    },
  };
  function row(crop: string, soil = "farmland", roof = "air"): Worksite {
    return {
      ...floor,
      cell: ({ x, y, z }) => {
        if (x !== 0 || z > 0) return y === 69 ? "water" : "air";
        if (y === 69) return z <= -4 ? "stone" : soil;
        if (y === 70 && z > -4) return crop;
        return y === 71 && z === -2 ? roof : "air";
      },
    };
  }
  it.each(["wheat", "carrots", "potatoes", "beetroots"])(
    "leaves a row of %s for solid ground",
    (crop) => {
      expect(
        escapeRoute(v, row(crop), [mob.position], () => true),
      ).toMatchObject({
        kind: "move_to",
        position: { x: 0.5, y: 70, z: -6.5 },
      });
    },
  );
  it("keeps crop hazards, gaps, headroom and excluded cells out of the route", () => {
    for (const map of [
      row("sweet_berry_bush"),
      row("wheat", "water"),
      row("wheat", "farmland", "stone"),
    ]) {
      const op = escapeRoute(v, map, [mob.position], () => true);
      if (op?.kind === "move_to") expect(op.position.z).toBeGreaterThan(-1.5);
    }
    expect(
      escapeRoute(v, row("wheat"), [mob.position], (p) => p.z !== -1),
    ).toBeUndefined();
  });
});

describe("escape direction under sustained pursuit", () => {
  const home = { x: -107, z: 85 };
  const hazards = [
    { x: -11.5, z: 1.5 },
    { x: -11.5, z: -0.5 },
  ];
  const allowed = () => true;
  it.each([-1, 1])(
    "keeps space for two melee pursuers to advance before turning back (%i)",
    (side) => {
      const pair = [
        enemy("zombie", 8),
        enemy("zombie", 8, {
          id: 3,
          position: { x: side + 0.5, y: 70, z: 8.5, dimension: "overworld" },
        }),
      ];
      const home = { x: side * 11 + 0.5, z: 6.5 };
      const choose = (
        v: View,
        permit = allowed as (p: { x: number; y: number; z: number }) => boolean,
      ) => {
        const op = escapeRoute(
          v,
          floor,
          pair.map((m) => m.position),
          permit,
          [],
          home,
        );
        if (op?.kind !== "move_to") throw Error("No escape");
        return Math.min(
          ...pair.map((m) =>
            Math.hypot(
              op.position.x - m.position.x,
              op.position.z - m.position.z,
            ),
          ),
        );
      };
      expect(choose(view(pair))).toBeGreaterThanOrEqual(13);
      expect(
        choose(view(pair), (p) => p.z === 0 && p.x * side >= 0),
      ).toBeLessThan(13);
      expect(choose(view(pair.slice(0, 1)))).toBeLessThan(13);
    },
  );
  it("breaks a repeated arc only while a visible pack still follows near home", () => {
    const pair = [enemy("zombie", 10), enemy("zombie", 11, { id: 3 })];
    const v = view(pair);
    const home = { x: 0.5, z: 16.5 };
    const trail = [
      { x: -15, z: 16 },
      { x: -12, z: 9 },
      { x: -6, z: 3 },
    ].map((p) => ({ ...p, dimension: v.dimension, at: 5000 }));
    expect(circlingPack(v, pair, home, trail, 11000)).toBe(true);
    expect(circlingPack(v, pair, home, trail.slice(1), 11000)).toBe(false);
    expect(circlingPack(v, pair, home, trail, 17000)).toBe(false);
    expect(circlingPack(v, pair.slice(1), home, trail, 11000)).toBe(false);
    expect(
      circlingPack(v, [...pair, enemy("skeleton", 9)], home, trail, 11000),
    ).toBe(false);
    expect(
      circlingPack(
        v,
        pair,
        home,
        [
          { x: -21, z: 16, dimension: v.dimension, at: 5000 },
          ...trail.slice(1),
        ],
        11000,
      ),
    ).toBe(false);
    expect(circlingPack(v, pair, { ...home, z: 26 }, trail, 11000)).toBe(false);
  });
  it.each([5, 8])(
    "keeps away from a creeper standing at home (%i)",
    (distance) => {
      const mob = enemy("creeper", distance);
      const home = { x: mob.position.x, z: mob.position.z };
      const op = escapeRoute(
        view([mob]),
        floor,
        [mob.position],
        allowed,
        [],
        home,
      );
      if (op?.kind !== "move_to") throw Error("No retreat");
      expect(
        Math.hypot(op.position.x - home.x, op.position.z - home.z),
      ).toBeGreaterThan(distance);
    },
  );

  it("breaks sideways when the creeper is between the retreat and home", () => {
    const mob = enemy("creeper", 8);
    const op = escapeRoute(view([mob]), floor, [mob.position], allowed, [], {
      x: 0.5,
      z: 27.5,
    });
    if (op?.kind !== "move_to") throw Error();
    expect(Math.abs(op.position.x - 0.5)).toBeGreaterThanOrEqual(5);
    expect(
      Math.hypot(op.position.x - 0.5, op.position.z - 8.5),
    ).toBeGreaterThanOrEqual(10);
  });
  it.each([-1, 1])(
    "gives a pursuing creeper room to move during the next turn home (%i)",
    (side) => {
      const threat = enemy("creeper", 8);
      const home = { x: side * 20 + 0.5, z: 0.5 };
      const step = (
        mob: Mob,
        permit: (p: { x: number; y: number; z: number }) => boolean = allowed,
      ) => {
        const op = escapeRoute(
          view([mob]),
          floor,
          [mob.position],
          permit,
          [],
          home,
        );
        if (op?.kind !== "move_to") throw Error("No exit");
        expect((op.position.x - 0.5) * side).toBeGreaterThan(0);
        return Math.hypot(
          op.position.x - mob.position.x,
          op.position.z - mob.position.z,
        );
      };
      expect(step(threat)).toBeGreaterThanOrEqual(13);
      expect(step(enemy("zombie", 8))).toBeLessThan(13);
      expect(step(threat, (p) => p.z === 0 && p.x * side >= 0)).toBeLessThan(
        13,
      );
    },
  );
  it.each([-1, 1])(
    "keeps a blast pursuit outside the shelter while a side exit is open (%i)",
    (side) => {
      const home = { x: 0.5, z: 0.5 - side * 12 };
      const exit = (name: string, corridor = false) => {
        const mob = enemy(name, 10, {
          position: { ...enemy(name, 10).position, z: 0.5 + side * 10 },
        });
        const op = escapeRoute(
          view([mob]),
          floor,
          [mob.position],
          (p) => !corridor || p.x === 0,
          [],
          home,
        );
        if (op?.kind !== "move_to") throw Error("No exit");
        return Math.hypot(op.position.x - home.x, op.position.z - home.z);
      };
      expect(exit("creeper")).toBeGreaterThanOrEqual(12);
      expect(exit("creeper", true)).toBeLessThan(12);
      expect(exit("zombie")).toBeLessThan(12);
    },
  );
  it.each([-1, 1])(
    "opens a decisive gap even far from home without extending the chase outward (%i)",
    (side) => {
      const mob = enemy("creeper", 12);
      const home = { x: 0.5 + 44 * side, z: 0.5 };
      const choose = (permit: (p: { x: number; z: number }) => boolean) => {
        const op = escapeRoute(
          view([mob], 9),
          floor,
          [mob.position],
          permit,
          [],
          home,
        );
        if (op?.kind !== "move_to") throw Error("No retreat");
        return op.position;
      };
      const exit = choose(allowed);
      expect(
        Math.hypot(exit.x - mob.position.x, exit.z - mob.position.z) - 4,
      ).toBeGreaterThanOrEqual(15);
      expect(Math.hypot(exit.x - home.x, exit.z - home.z)).toBeLessThan(45);
      const corridor = choose((p) => p.z === 0);
      expect((corridor.x - 0.5) * side).toBeGreaterThan(0);
      // If making the gap would lead straight away from home, keep the
      // lateral exit instead of spending another leg heading out.
      const arc = escapeRoute(
        view([mob], 9),
        floor,
        [mob.position],
        allowed,
        [],
        { x: 0.5, z: 44.5 },
      );
      if (arc?.kind !== "move_to") throw Error("No turn");
      expect(arc.position.z).toBeGreaterThanOrEqual(-1.5);
    },
  );

  it("uses the full open leg to break pursuit instead of circling the entrance", () => {
    const mob = enemy("creeper", 12);
    const op = escapeRoute(view([mob]), floor, [mob.position], allowed, [], {
      x: 16.5,
      z: 0.5,
    });
    if (op?.kind !== "move_to") throw Error("No exit");
    // Leave enough separation even if the pursuer advances four blocks.
    expect(
      Math.hypot(op.position.x - 0.5, op.position.z - 12.5),
    ).toBeGreaterThanOrEqual(19);
  });
  it.each([-1, 1])(
    "keeps a wounded runner out of the spawn enclosure during pursuit (%i)",
    (side) => {
      const v = view([], 7);
      const goal = { x: 0.5, z: 0.5 };
      const threat = { x: 0.5 + side * 23, z: 0.5 };
      Object.assign(v.self.position, { x: 0.5 + side * 16, z: 0.5 });
      const choice = (spawn: boolean) => {
        const op = escapeRoute(
          v,
          floor,
          [threat],
          allowed,
          [],
          goal,
          undefined,
          undefined,
          spawn,
        );
        if (op?.kind !== "move_to") throw Error("Missing retreat");
        expect(
          Math.hypot(op.position.x - threat.x, op.position.z - threat.z),
        ).toBeGreaterThanOrEqual(9);
        return Math.hypot(op.position.x - goal.x, op.position.z - goal.z);
      };
      expect(choice(true)).toBeGreaterThan(14);
      expect(choice(false)).toBeLessThan(12);
    },
  );

  it.each([-1, 1])(
    "arcs around a pursuit line rather than fleeing farther from the shelter (%i)",
    (side) => {
      const v = view([], 14);
      const home = { x: 0.5, z: 0.5 };
      Object.assign(v.self.position, { x: 0.5 + side * 23, z: 0.5 });
      const line = [-4, 0, 4].map((z) => ({ x: 0.5 + side * 12, z: z + 0.5 }));
      const op = escapeRoute(
        v,
        floor,
        line,
        allowed,
        [],
        home,
        undefined,
        undefined,
        true,
      );
      if (op?.kind !== "move_to") throw Error();
      expect(
        Math.hypot(op.position.x - home.x, op.position.z - home.z),
      ).toBeLessThan(25);
      expect(Math.abs(op.position.z - home.z)).toBeGreaterThanOrEqual(5);
      for (const enemy of line)
        expect(
          Math.hypot(op.position.x - enemy.x, op.position.z - enemy.z),
        ).toBeGreaterThanOrEqual(10);
    },
  );

  it.each([-1, 1])(
    "takes a clear blast exit along an earlier leg instead of centring in place (%i)",
    (side) => {
      const mob = enemy("creeper", 5.52, {
        position: { x: -5.5, y: 70, z: 0.5, dimension: "overworld" },
      });
      const v = view([mob]);
      Object.assign(v.self.position, { x: 0.02 });
      // The search can revisit the starting cell. Its centre gains 0.48
      // blocks of clearance but is already within the move's 0.5 range.
      const op = escapeRoute(
        v,
        floor,
        [mob.position],
        (p) => p.x === 0 && side * p.z >= 0 && side * p.z <= 3,
        [],
        home,
        undefined,
        undefined,
        false,
        false,
        undefined,
        [{ x: 0.5, y: 70, z: 0.5 + side * 3 }],
      );
      if (op?.kind !== "move_to") throw Error("missing lateral escape");
      expect(op.position.x).toBe(0.5);
      expect(side * (op.position.z - 0.5)).toBeGreaterThanOrEqual(2);
      expect(side * (op.position.z - 0.5)).toBeLessThanOrEqual(3);
    },
  );

  it.each([-1, 1])(
    "escapes down a clear two-block drop instead of centring under pursuit (%i)",
    (side) => {
      const mob = enemy("creeper", 5.52, {
        position: { x: -5.5, y: 70, z: 0.5, dimension: "overworld" },
      });
      const v = view([mob]);
      const edge = {
        ...v,
        self: { ...v.self, position: { ...v.self.position, x: 0.02 } },
      };
      const run = (
        support: string | null = "stone",
        block?: number,
        forbidden?: number,
        flatExit = false,
        start = edge,
      ) => {
        const map: Worksite = {
          ...floor,
          cell: ({ y, z }) => {
            if (!z || (flatExit && z * side < 0))
              return y === 69 ? "stone" : "air";
            if (z === side && y === block) return "stone";
            if (y === 67) return support;
            return y === 66 ? "stone" : "air";
          },
        };
        const op = escapeRoute(
          start,
          map,
          [mob.position],
          (p) =>
            p.x <= 0 &&
            p.x >= -2 &&
            (!p.z ||
              (flatExit && p.x === 0 && p.z * side < 0 && p.z * side >= -2) ||
              (p.x === 0 &&
                p.z * side > 0 &&
                p.z * side <= 3 &&
                !(p.z === side && p.y === forbidden))),
          [],
          undefined,
          undefined,
          undefined,
          false,
          false,
          undefined,
          [{ x: 0.5, y: 68, z: 0.5 + side * 3 }],
        );
        return op?.kind === "move_to" ? op.position : undefined;
      };
      expect(run()).toMatchObject({ x: 0.5, y: 68, z: 0.5 + side * 3 });
      for (const support of [
        null,
        "air",
        "lava",
        "magma_block",
        "farmland",
        "water",
      ])
        expect(run(support)?.y).not.toBe(68);
      for (const y of [70, 71]) {
        expect(run("stone", y)?.y).not.toBe(68);
        expect(run("stone", undefined, y)?.y).not.toBe(68);
      }
      expect(run("stone", undefined, 68)?.y).not.toBe(68);
      expect(run("stone", undefined, undefined, true)).toMatchObject({
        y: 70,
        z: 0.5 - side * 2,
      });
      // Once centred there is no improving ordinary step at all.
      expect(run("stone", undefined, undefined, false, v)?.y).toBe(68);
      expect(run(null, undefined, undefined, false, v)).toBeUndefined();
    },
  );

  it.each([-1, 1])(
    "avoids a longer retreat toward a creeper when another lane opens (%i)",
    (side) => {
      const zombie = enemy("zombie", 3, {
        position: { x: -2.5, y: 70, z: 0.5, dimension: "overworld" },
      });
      const creeper = enemy("creeper", 7, {
        id: 3,
        position: { x: 0.5, y: 70, z: 0.5 - side * 7, dimension: "overworld" },
      });
      const mobs = [zombie, creeper];
      const run = (
        limit: number,
        base?: { x: number; z: number },
        elbow = false,
      ) => {
        const op = escapeRoute(
          view(mobs, 7),
          floor,
          mobs.map((m) => m.position),
          (p) =>
            (p.x === 0 && p.z * side <= limit) ||
            (elbow && p.x >= 1 && p.z * side === -1),
          [],
          base,
        );
        if (op?.kind !== "move_to") throw Error("no exit");
        return side * (op.position.z - 0.5);
      };
      expect(run(2)).toBe(2);
      expect(run(2, { x: -30, z: 30 })).toBe(2);
      // Turning after one step toward the creeper gives a distant
      // endpoint, but the approach narrows the gap from seven to six.
      expect(run(2, undefined, true)).toBe(2);
      expect(run(2, { x: 30, z: 0 }, true)).toBe(2);
      // With the side branch prohibited the only way out still increases
      // separation from the closest contact.
      expect(run(0)).toBeLessThan(0);
      expect(run(0, undefined, true)).toBe(-1);
    },
  );
  it("does not trade a short retreat from a zombie for a step into blast range", () => {
    const zombie = enemy("zombie", 2, {
      position: { x: -1.98, y: 70, z: 0.5, dimension: "overworld" },
    });
    const creeper = enemy("creeper", Math.hypot(0.48, 4.5), {
      id: 3,
      position: { x: 0.5, y: 70, z: 5, dimension: "overworld" },
    });
    const v = view([zombie, creeper]);
    Object.assign(v.self.position, { x: 0.02 });
    const op = escapeRoute(
      v,
      floor,
      [zombie.position, creeper.position],
      (p) => p.x === 0 && p.z >= 0 && p.z <= 2,
      [],
      home,
      undefined,
      undefined,
      false,
      false,
      undefined,
      [{ x: 0.5, y: 70, z: 3.5 }],
    );
    expect(op).toMatchObject({ kind: "move_to", position: { x: 0.5, z: 0.5 } });
  });

  it("takes a permitted step up even without a retreat history", () => {
    const mob = enemy("creeper", Math.hypot(5.52, 1.16), {
      position: { x: -5.5, y: 70, z: 1.66, dimension: "overworld" },
    });
    const v = view([mob]);
    Object.assign(v.self.position, { x: 0.02 });
    const ledge: Worksite = {
      ...floor,
      cell: (p) => (p.z === 2 && p.y === 70 ? "stone" : floor.cell(p)),
    };
    const pick = (limit: number) =>
      escapeRoute(
        v,
        ledge,
        [mob.position],
        (p) => p.x === 0 && p.z >= 0 && p.z <= limit,
        [],
        home,
      );
    expect(pick(2)).toMatchObject({
      kind: "move_to",
      position: { x: 0.5, y: 71, z: 2.5 },
    });
    // No exit when even the first sideways step is forbidden.
    expect(pick(0)).toBeUndefined();
  });

  it("prefers a clear side step to hopping back into a dead end beside a creeper", () => {
    const mob = enemy("creeper", 6);
    const pick = (alternate: boolean, level = 70) => {
      const step = escapeRoute(
        view([mob]),
        floor,
        [mob.position],
        (p) =>
          (p.x === 0 && p.z >= -1 && p.z <= 0) ||
          (alternate && p.z === 0 && p.x >= 1 && p.x <= 3),
        [],
        undefined,
        undefined,
        undefined,
        false,
        false,
        undefined,
        [{ x: 0.5, y: level, z: -0.5 }],
      );
      if (step?.kind !== "move_to") throw Error("missing blast exit");
      return step.position;
    };
    expect(pick(true)).toMatchObject({ x: 3.5, z: 0.5 });
    expect(pick(false)).toMatchObject({ x: 0.5, z: -0.5 });
    expect(pick(true, 74)).toMatchObject({ x: 0.5, z: -0.5 });
  });
  it("turns away from an earlier chase leg without discarding a sole exit or another floor", () => {
    const choose = (y: number, both = true, returning = true) =>
      escapeRoute(
        view([], 6),
        floor,
        [{ x: -10.5, z: 0.5 }],
        (p) => p.x === 0 && (both || p.z <= 0),
        [],
        returning ? { x: 150, z: 0.5 } : undefined,
        undefined,
        undefined,
        false,
        true,
        undefined,
        [{ x: 0.5, y, z: -5.5 }],
      );
    // Both branches gain identical distance. The north branch was just used.
    expect(choose(70)).toMatchObject({ position: { z: 7.5 } });
    expect(choose(70, true, false)).toMatchObject({ position: { z: 7.5 } });
    expect(choose(74)).toMatchObject({ position: { z: -6.5 } });
    expect(choose(70, false)).toMatchObject({ position: { z: -6.5 } });
  });

  it("retains a single usable corridor after dying on the same bearing", () => {
    const passage = (p: { x: number; z: number }) => p.z === 0 && p.x >= 0;
    const move = escapeRoute(
      view([], 20),
      floor,
      hazards,
      passage,
      [],
      undefined,
      { x: 6.5, z: 0.5 },
    );
    expect(move).toMatchObject({
      kind: "move_to",
      position: { x: 7.5, z: 0.5 },
    });
    expect(
      escapeRoute(view([], 20), floor, hazards, () => false, [], undefined, {
        x: 6.5,
        z: 0.5,
      }),
    ).toBeUndefined();
  });
  it("keeps a safe approach to the same cell when another approach passes too close", () => {
    expect(
      escapeRoute(view([]), floor, [{ x: 3, z: -7 }], allowed, [], {
        x: 25.5,
        z: -24.5,
      }),
    ).toMatchObject({ kind: "move_to", position: { x: 6.5, z: 1.5 } });
  });
  it.each([1, -1])(
    "turns back toward the house under a moving pursuit (side %i)",
    (side) => {
      const v = view([], 13);
      const goal = { x: -35.5, z: 0.5 };
      const pursuer = { x: -5.5, z: 0.5 };
      const houseDistance = () =>
        Math.hypot(v.self.position.x - goal.x, v.self.position.z - goal.z);
      let peak = houseDistance();
      for (let leg = 0; leg < 14 && houseDistance() > 8; leg++) {
        const op = escapeRoute(
          v,
          floor,
          [pursuer],
          (p) => side * p.z >= 0,
          [],
          goal,
        );
        if (op?.kind !== "move_to") throw Error("Stopped under pursuit");
        const x = op.position.x - pursuer.x,
          z = op.position.z - pursuer.z;
        const gap = Math.hypot(x, z);
        expect(gap).toBeGreaterThanOrEqual(9);
        const advance =
          0.45 *
          (Math.abs(op.position.x - v.self.position.x) +
            Math.abs(op.position.z - v.self.position.z));
        pursuer.x += (x * advance) / gap;
        pursuer.z += (z * advance) / gap;
        Object.assign(v.self.position, op.position);
        peak = Math.max(peak, houseDistance());
      }
      expect(peak).toBeLessThan(39);
      expect(houseDistance()).toBeLessThanOrEqual(8);
    },
  );

  it.each(["skeleton", "witch"])(
    "leaves the exposed edge over iron paving without cutting through a restriction (%s)",
    (name) => {
      const mob = enemy(name, 8.67, {
        position: { x: -9, y: 70, z: 0.5, dimension: "overworld" },
      });
      const v = view([mob], 9);
      Object.assign(v.self.position, { x: -0.33 });
      const lane: Worksite = {
        ...floor,
        cell: ({ x, y, z }) => {
          if (y === 69) return x > 0 ? "iron_block" : "stone";
          return (z === 0 && x <= 4) || (x === 4 && z > 0) ? "air" : "stone";
        },
      };
      const home = name === "witch" ? { x: -6, z: 10 } : { x: 2, z: 14 };
      const exit = escapeRoute(v, lane, [mob.position], allowed, [], home);
      expect(exit).toMatchObject({ position: { x: 4.5, z: 2.5 } });
      const closed = {
        ...lane,
        cell: (p: Parameters<Worksite["cell"]>[0]) =>
          p.x === 1 ? "stone" : lane.cell(p),
      };
      // The last available foothold remains a fallback when the paving
      // is excluded. A second hostile can also close the route.
      for (const blocked of [
        escapeRoute(v, closed, [mob.position], allowed, [], home),
        escapeRoute(v, lane, [mob.position], (p) => p.x !== 1, [], home),
        escapeRoute(
          v,
          lane,
          [mob.position, { x: 10, z: 0.5 }],
          allowed,
          [],
          home,
        ),
      ])
        expect(blocked).toMatchObject({ position: { x: 0.5, z: 0.5 } });
    },
  );

  it.each(["skeleton", "witch"])(
    "continues out of an exposed homeward hop with and without a screen (%s)",
    (name) => {
      const mob = enemy(name, 8.67, {
        position: { x: -9, y: 70, z: 0.5, dimension: "overworld" },
      });
      const v = view([mob], 9);
      Object.assign(v.self.position, { x: -0.33 });
      const home = { x: -6.5, z: 9.5 };
      for (const screen of [false, true]) {
        const lane: Worksite = {
          ...floor,
          cell: ({ x, y, z }) => {
            if (y === 69)
              return z === 0 || (x === 4 && z > 0) ? "stone" : "air";
            return screen && z === 1 && x === 0 ? "stone" : "air";
          },
        };
        const op = escapeRoute(v, lane, [mob.position], allowed, [], home);
        if (op?.kind !== "move_to") throw Error("no exit");
        expect(op.position.x).toBe(screen ? 4.5 : 6.5);
        expect(op.position.z).toBe(screen ? 2.5 : 0.5);
      }
    },
  );

  it("takes cover before a visible trident can end a wounded food search", () => {
    const shooter = enemy("drowned", 14, {
      equipment: { mainHand: "trident" },
    });
    const exposed = view([shooter], 1);
    const hungry = { ...exposed, self: { ...exposed.self, food: 0 } };
    const wall: Worksite = {
      ...floor,
      cell: (p) =>
        p.z === 2 && p.x >= 1 && p.y >= 70 && p.y <= 71
          ? "stone"
          : floor.cell(p),
    };
    const run = (v: View, permit: (p: { x: number }) => boolean = allowed) =>
      escapeRoute(v, wall, [shooter.position], permit);
    expect(shouldInterruptWork(hungry, "Builder")).toBe(true);
    const covered = run(hungry);
    if (covered?.kind !== "move_to") throw Error("missing cover");
    expect(covered.position.x).toBeGreaterThan(1.5);
    expect(run(hungry, (p) => p.x === 0)).toMatchObject({
      position: { z: -6.5 },
    });
    for (const other of [
      view([], 1),
      view([enemy("drowned", 14)], 1),
      view([enemy("drowned", 14, { equipment: { mainHand: null } })], 1),
      view([shooter], 20),
    ]) {
      expect(shouldInterruptWork(other, "Builder")).toBe(false);
      expect(run(other)).toMatchObject({ position: { z: -6.5 } });
    }
  });

  it("breaks line of fire before a meal even when the open corridor is longer", () => {
    const archer = enemy("skeleton", 6);
    const v = view([archer], 13, null, ["bread"]);
    const wall: Worksite = {
      ...floor,
      cell: ({ x, y, z }) => {
        if (y === 69)
          return (x === 0 && z >= -7 && z <= 0) ||
            (x >= 0 && x <= 5 && (z === 0 || z === -1))
            ? "stone"
            : "air";
        return x >= 2 && x <= 5 && z === 1 && (y === 70 || y === 71)
          ? "stone_bricks"
          : "air";
      },
    };
    const flee = (map: Worksite) =>
      escapeRoute(v, map, [archer.position], allowed);
    const step = flee(wall);
    if (step?.kind !== "move_to") throw Error("no retreat");
    expect(step.position.x).toBeGreaterThanOrEqual(3.5);
    const outside = { position: { z: -6.5 } };
    for (const idle of [
      view([archer], 20, null, ["bread"]),
      view([archer], 13),
      { ...v, self: { ...v.self, food: 20 } },
      view([{ ...archer, equipment: { mainHand: "iron_sword" } }], 13, null, [
        "bread",
      ]),
    ])
      expect(escapeRoute(idle, wall, [archer.position], allowed)).toMatchObject(
        outside,
      );
    expect(
      escapeRoute(v, wall, [archer.position, { x: 5.5, z: 6.5 }], allowed),
    ).toMatchObject(outside);
    const second = enemy("skeleton", 6, {
      id: 17,
      position: { ...archer.position, x: 6.5, z: 0.5 },
    });
    expect(
      escapeRoute(
        view([archer, second], 13, null, ["bread"]),
        wall,
        [archer.position, second.position],
        allowed,
      ),
    ).toMatchObject(outside);
    // Missing cover, a single low block and an excluded side route
    // cannot justify stopping in the shooter's line of fire.
    for (const head of [null, "air"]) {
      expect(
        flee({
          ...wall,
          cell: (p) => (p.z === 1 && p.y === 71 ? head : wall.cell(p)),
        }),
      ).toMatchObject(outside);
    }
    expect(
      escapeRoute(v, wall, [archer.position], (p) => p.x === 0),
    ).toMatchObject(outside);
  });

  it("uses a screened landing near home during a pursuit rather than restarting a flight", () => {
    const v = view([enemy("skeleton", 11)], 12);
    const house = { x: 10.5, z: 0.5 };
    const wall: Worksite = {
      ...floor,
      cell: (p) =>
        p.z === 2 && p.x >= 2 && p.x <= 7 && p.y <= 71
          ? "stone"
          : floor.cell(p),
    };
    const op = escapeRoute(v, wall, [{ x: 0.5, z: 11.5 }], allowed, [], house);
    expect(op).toMatchObject({ kind: "move_to", position: { x: 7.5, z: 0.5 } });
  });

  it("accepts a shorter advance to break a visible archer's line of fire", () => {
    const v = view([enemy("skeleton", 11)], 12);
    const house = { x: 20.5, z: 0.5 };
    const opening: Worksite = {
      ...floor,
      cell: (p) =>
        p.z === 2 && p.x >= 2 && p.x <= 4 && p.y <= 71
          ? "stone"
          : floor.cell(p),
    };
    const mob = { x: 0.5, z: 11.5 };
    const op = escapeRoute(v, opening, [mob], allowed, [], house);
    if (op?.kind !== "move_to") throw Error("missing exit");
    // The ray through the opening from x=7.5 passes to the right of the screen.
    expect(op.position.x).toBeGreaterThan(3);
    expect(op.position.x).toBeLessThan(7);
    expect(escapeRoute(v, floor, [mob], allowed, [], house)).toMatchObject({
      position: { x: 7.5 },
    });
  });

  it("turns across the chase once a safe lateral exit is available", () => {
    const v = view([], 8);
    const first = escapeRoute(v, floor, hazards, allowed);
    expect(first).toMatchObject({
      kind: "move_to",
      position: { x: 7.5, z: 0.5 },
    });
    const second = escapeRoute(v, floor, hazards, allowed, [], home);
    expect(second).toMatchObject({
      kind: "move_to",
      position: { x: 0.5, z: 7.5 },
    });
    // Repeatedly replace contacts while the player moves. A straight
    // retreat would gain about 90 blocks of distance from the base.
    for (let i = 0; i < 16; i++) {
      const { x, z } = v.self.position;
      const op = escapeRoute(
        v,
        floor,
        hazards.map((h) => ({ x: h.x + x - 0.5, z: h.z + z - 0.5 })),
        allowed,
        [],
        home,
      );
      if (op?.kind !== "move_to") throw Error("No escape");
      expect(
        Math.hypot(op.position.x - home.x, op.position.z - home.z),
      ).toBeLessThanOrEqual(Math.hypot(x - home.x, z - home.z) + 0.5);
      Object.assign(v.self.position, op.position);
    }
    expect(
      Math.hypot(v.self.position.x - home.x, v.self.position.z - home.z),
    ).toBeLessThan(115);
  });
  it("does not turn toward danger, an unobserved floor, a failed exit or a forbidden zone", () => {
    const v = view([], 4);
    const close = [{ x: -1.5, z: 0.5 }];
    expect(escapeRoute(v, floor, close, allowed, [], home)).toEqual(
      escapeRoute(v, floor, close, allowed),
    );
    const straight = escapeRoute(v, floor, hazards, allowed);
    expect(escapeRoute(v, floor, hazards, (p) => p.z <= 0, [], home)).toEqual(
      straight,
    );
    const edge: Worksite = {
      ...floor,
      cell: (p) => (p.z > 0 ? null : floor.cell(p)),
    };
    expect(escapeRoute(v, edge, hazards, allowed, [], home)).toEqual(straight);
    const alternate = escapeRoute(
      v,
      floor,
      hazards,
      allowed,
      [{ x: 0.5, z: 7.5 }],
      home,
    );
    expect(alternate).not.toMatchObject({ position: { x: 0.5, z: 7.5 } });
    expect(
      escapeRoute(v, floor, hazards, () => false, [], home),
    ).toBeUndefined();
    const surround = [...hazards, { x: 0.5, z: 7.5 }];
    const choice = escapeRoute(v, floor, surround, allowed, [], home);
    if (choice?.kind !== "move_to") throw Error("No escape");
    expect(choice.position.z).toBeLessThanOrEqual(0.5);
    for (const h of surround)
      expect(
        Math.hypot(h.x - choice.position.x, h.z - choice.position.z),
      ).toBeGreaterThanOrEqual(9);
  });
});

describe("defense decisions during ordinary fieldwork", () => {
  function arm(v: View) {
    const sample = view([], 20, null, [
      "iron_chestplate",
      "iron_leggings",
      "diamond_sword",
    ]);
    const [torso, legs, hand] = sample.self.inventory;
    Object.assign(v.self.equipment, { torso, legs, hand });
    return v;
  }
  it("allows a defensive push only after two confirmed close escapes without starting a counterattack", () => {
    const d = new FieldDefense();
    const mob = enemy("zombie", 2.95);
    const v = arm(view([mob], 12));
    const caught = () => d.repeatedContact(v, [mob], Date.now());
    expect(caught()).toBe(false);
    d.trackRetreat([mob], body)?.();
    const finish = d.trackRetreat([mob], body);
    expect(caught()).toBe(false);
    finish?.();
    expect(caught()).toBe(true);
    const now = Date.now();
    expect(d.counterPursuit(v, [mob], now)).toBeUndefined();
    expect(d.pushContact(v, [mob], body, now, () => false)).toBeUndefined();
    expect(caught()).toBe(true);
    expect(d.pushContact(v, [mob], body, now, () => true)?.operation).toEqual({
      kind: "attack",
      entityId: mob.id,
    });
    // Even after the strike cooldown, another push requires two new escapes.
    const afterCooldown = () => d.repeatedContact(v, [mob], Date.now() + 1000);
    expect(afterCooldown()).toBe(false);
    d.trackRetreat([mob], body)?.();
    expect(afterCooldown()).toBe(false);
    d.trackRetreat([mob], body)?.();
    expect(afterCooldown()).toBe(true);
  });

  it.each([
    "hurt",
    "health limit",
    "above limit",
    "ordinary retreat",
    "unarmed",
    "group",
    "replacement",
  ])("light meal push protects a retreat only once (%s)", (mode) => {
    const d = new FieldDefense();
    const mob = enemy("zombie", 2);
    const other = enemy("zombie", 2, { id: 3 });
    const mobs = mode === "replacement" ? [other] : [mob];
    if (mode === "group") mobs.push(other);
    const health =
      mode === "health limit" ? 10 : mode === "above limit" ? 11 : 8;
    const v = view(mobs, health, null, ["wooden_sword", "cooked_beef"]);
    if (mode !== "unarmed")
      Object.assign(v.self.equipment, { hand: v.self.inventory[0] });
    const caught = (now: number) =>
      d.repeatedContact(v, mobs, now, mode !== "ordinary retreat");
    d.trackRetreat([mob], body)?.();
    const finish = d.trackRetreat([mob], body);
    expect(caught(Date.now())).toBe(false);
    finish?.();
    const now = Date.now();
    if (mode !== "hurt" && mode !== "health limit") {
      expect(caught(now)).toBe(false);
      return;
    }
    expect(d.repeatedContact(v, mobs, now)).toBe(false);
    expect(caught(now)).toBe(true);
    expect(d.counterPursuit(v, mobs, now)).toBeUndefined();
    expect(d.pushContact(v, mobs, body, now, () => true)?.operation).toEqual({
      kind: "attack",
      entityId: mob.id,
    });
    expect(caught(now + 1000)).toBe(false);
    expect(d.counterPursuit(v, mobs, now + 1000)).toBeUndefined();
  });

  it.each([
    "different first pursuer",
    "distant first escape",
    "distant second escape",
    "lost between escapes",
    "lost after escape",
    "expired",
    "replacement",
    "group",
    "out of reach",
    "missing armor",
    "underwater",
    "empty hand",
  ])("rejects a repeated defensive push after two escapes (%s)", (mode) => {
    const d = new FieldDefense();
    const close = enemy("zombie", 2.43);
    const other = enemy("zombie", 2.43, { id: 3 });
    const far = enemy("zombie", 2.96);
    const first =
      mode === "different first pursuer"
        ? other
        : mode === "distant first escape"
          ? far
          : close;
    let live = true;
    const tracked = {
      trackContact: () => () => live,
    } as unknown as PlayerBody;
    d.trackRetreat([first], tracked)?.();
    if (mode === "lost between escapes") live = false;
    const second = mode === "distant second escape" ? far : close;
    d.trackRetreat([second], live ? tracked : body)?.();
    if (mode === "lost after escape") live = false;
    const mobs = [close];
    if (mode === "replacement") mobs[0] = other;
    if (mode === "out of reach") mobs[0] = far;
    if (mode === "group") mobs.push(other);
    const v = arm(view(mobs, 12));
    if (mode === "missing armor")
      Object.assign(v.self.equipment, { legs: null });
    if (mode === "empty hand") Object.assign(v.self.equipment, { hand: null });
    if (mode === "underwater") Object.assign(v.self, { inWater: true });
    const now = Date.now() + (mode === "expired" ? 31000 : 0);
    expect(d.repeatedContact(v, mobs, now)).toBe(false);
  });

  it("interrupts work but counters only the enderman that actually hit us", () => {
    const mob = enemy("enderman", 2),
      v = arm(view([mob], 14)),
      d = new FieldDefense();
    let hit = false,
      live = true;
    const body = {
      trackContact: () => () => live,
      recentDamageFrom: (id: number) => hit && id === mob.id,
    } as unknown as PlayerBody;
    expect(digContact(v)(mob.name, 4, 0)).toBe(true);
    expect(travelContact(v, "Other")(mob.id, mob.name)).toBe(true);
    expect(closingMelee(v, [mob])).toBe(true);
    expect(d.trackRetreat([mob], body)).toBeUndefined();
    d.noteAttacker([mob], body, 100);
    expect(d.counterPursuit(v, [mob], 100)).toBeUndefined();
    expect(d.pushContact(v, [mob], body, 100, () => true)).toBeUndefined();
    hit = true;
    d.noteAttacker([mob], body, 200);
    expect(d.counterPursuit(v, [{ ...mob, distance: 4 }], 200)).toBeUndefined();
    expect(d.counterPursuit(v, [{ ...mob, id: 3 }], 200)).toBeUndefined();
    expect(d.counterPursuit(arm(view([mob], 10)), [mob], 200)).toBeUndefined();
    const miner = arm(view([mob], 20, null, ["iron_sword"]));
    Object.assign(miner.self.equipment, { hand: null });
    // Keep the weapon out of the armor slots in this synthetic view.
    for (const item of miner.self.inventory)
      Object.assign(item, {
        slot: 12,
        count: 1,
        metadata: 0,
      });
    expect(
      new FieldDefense().counterPursuit(miner, [{ ...mob, distance: 5 }], 100)
        ?.operation,
    ).toMatchObject({ kind: "equip", item: "iron_sword" });
    const attack = d.counterPursuit(v, [mob], 200);
    expect(attack?.operation).toEqual({ kind: "attack", entityId: mob.id });
    live = false;
    expect(attack?.checks?.sameContact?.()).toBe(false);
    expect(d.counterPursuit(v, [mob], 1000)).toBeUndefined();
  });
  it("clears a turn after losing sight without circling or continuing away from home", () => {
    const v = view([]);
    const from = { x: 0.5, y: 70, z: -6.5, dimension: v.dimension };
    const home = { x: -13, z: -15 };
    expect(finishBlastTurn(v, home, from)).toBe(from);
    expect(finishBlastTurn(v, { ...home, z: 15 }, from)).toBeUndefined();
    expect(finishBlastTurn(v, { x: 2, z: -2 }, from)).toBeUndefined();
    expect(finishBlastTurn(v, { x: 2, z: -32 }, from)).toBe(from);
    expect(finishBlastTurn(v, { x: 2, z: -40 }, from)).toBeUndefined();
    expect(
      finishBlastTurn(v, home, { ...from, dimension: "the_nether" }),
    ).toBeUndefined();
    const exit = escapeRoute(v, floor, [from], () => true, [], home);
    if (exit?.kind !== "move_to") throw Error("No exit");
    expect(exit.position.x).toBeLessThan(-4);
    expect(exit.position.z).toBeGreaterThanOrEqual(0.5);
  });
  it("carries a sprint into a short return but not a new trip", () => {
    const home = { x: -13, y: 70, z: -15 };
    const v = view([]);
    expect(sprintHome(v, home, home)).toBe(true);
    expect(sprintHome(v, home, undefined)).toBe(false);
    expect(sprintHome(v, { ...home, z: 0 }, home)).toBe(false);
    const far = { ...home, x: -40 };
    expect(sprintHome(v, far, far)).toBe(false);
    Object.assign(v.self, { food: 6 });
    expect(sprintHome(v, home, home)).toBe(false);
    Object.assign(v.self, { food: 15, inWater: true });
    expect(sprintHome(v, home, home)).toBe(false);
  });
  it("does not turn back into a creeper at the edge of sight during a blast escape", () => {
    for (const gap of [8.6, 13, 14.4, 15.1, 16]) {
      const group = [enemy("spider", 9), enemy("creeper", gap)];
      expect(blastThreat(group)).toBeUndefined();
      expect(continuingBlastPursuit(group, true)).toBe(true);
      expect(continuingBlastPursuit(group, false)).toBe(false);
    }
    expect(continuingBlastPursuit([enemy("zombie", 12)], true)).toBe(false);
    expect(continuingBlastPursuit([], true)).toBe(false);
  });
  it("ends a healthy armored escape once the pursuing group is separated", () => {
    const pack = [
      enemy("creeper", 14),
      enemy("spider", 8),
      enemy("spider", 11),
    ];
    const v = arm(view(pack));
    expect(clearForTravel(v, pack)).toBe(true);
    expect(clearForTravel(v, pack.slice(1))).toBe(true);
    expect(clearForTravel(view(pack), pack)).toBe(false);
    expect(clearForTravel(arm(view(pack, 10)), pack)).toBe(false);
    for (const mob of [
      enemy("spider", 7),
      enemy("skeleton", 14),
      enemy("creeper", 12.9),
    ]) {
      expect(clearForTravel(v, [...pack, mob])).toBe(false);
    }
    expect(travelContact(v, "Other")(2, "creeper")).toBe(true);
  });
  it("checks approaching melee before impact when armored but too injured to fight", () => {
    const zombie = enemy("zombie", 7);
    for (const health of [7, 10, 11, 20]) {
      const v = arm(view([zombie]));
      Object.assign(v.self, { health });
      const watch = travelContact(v, "Other");
      expect(watch(zombie.id, "zombie")).toBe(health <= 10);
      expect(watch(zombie.id + 1, "husk")).toBe(health <= 10);
      expect(watch(zombie.id + 2, "spider")).toBe(health <= 10);
      expect(watch(zombie.id + 3, "creeper")).toBe(true);
    }
  });
  it("rechecks a closing zombie during armored mining travel", () => {
    const watch = (initial: number, swordInHand = false) => {
      const zombie = enemy("zombie", initial);
      const v = arm(
        view([zombie], 20, "shield", ["iron_pickaxe", "iron_sword"]),
      );
      const [head, feet] = view([], 20, null, ["iron_helmet", "iron_boots"])
        .self.inventory;
      for (const [i, item] of v.self.inventory.entries())
        Object.assign(item, { slot: 36 + i, count: 1, metadata: 0 });
      Object.assign(v.self.equipment, {
        head,
        feet,
        hand: v.self.inventory[swordInHand ? 1 : 0],
      });
      const contact = travelContact(v, "Other");
      return (distance?: number) => contact(zombie.id, zombie.name, distance);
    };
    const approaching = watch(5.89);
    expect(approaching()).toBe(false);
    expect(approaching(3.51)).toBe(false);
    expect(approaching(3.5)).toBe(true);
    expect(watch(5.89)(1.37)).toBe(true);
    expect(watch(2.5)(2.5)).toBe(false);
    expect(watch(2.5)(3)).toBe(false);
    expect(watch(5.89, true)(1.37)).toBe(false);
  });
  it("watches for a creeper on an armored route even when other contacts are ignored", () => {
    const zombie = enemy("zombie", 7);
    const geared = travelContact(arm(view([zombie])), "Other");
    expect(geared(zombie.id, "zombie")).toBe(false);
    expect(geared(zombie.id + 1, "creeper")).toBe(true);
    const protectedView = arm(view([zombie], 20, "shield"));
    Object.assign(protectedView.self.equipment, { hand: null });
    const shield = travelContact(protectedView, "Other");
    expect(shield(zombie.id, "zombie")).toBe(false);
    expect(shield(zombie.id + 1, "zombie")).toBe(true);
    expect(shield(zombie.id, "creeper")).toBe(true);
    expect(travelContact(view([zombie]), "Other")(zombie.id, "zombie")).toBe(
      true,
    );
  });
  it("interrupts a meal at the close contact threshold, not for a mob on another floor", () => {
    expect(mealContact("zombie", 4.9, 2)).toBe(true);
    expect(mealContact("zombie", 5, 0)).toBe(false);
    expect(mealContact("husk", 2, 3)).toBe(false);
    expect(mealContact("creeper", 8, 0)).toBe(true);
    expect(mealContact("creeper", 9, 0)).toBe(false);
    expect(mealContact("cow", 1, 0)).toBe(false);
  });

  it("does not count an idle shield as armor while walking to ore or cutting it", () => {
    const mob = enemy("zombie", 5.3);
    const v = view([mob], 20, "shield", ["iron_sword", "iron_pickaxe"]);
    Object.assign(v.self.equipment, { hand: v.self.inventory[1] });
    const watch = travelContact(v, "Other");
    expect(watch(mob.id, "zombie")).toBe(true);
    expect(watch(mob.id + 1, "zombie")).toBe(true);
    expect(digContact(v)("zombie", 5.3, 0)).toBe(true);
    expect(closingMelee(v, visibleThreats(v, "Other"))).toBe(true);
    expect(digContact(v)("zombie", 5.3, 3)).toBe(false);
    expect(closingMelee(v, [])).toBe(false);
  });
  it("interrupts exposed digs only for reachable melee or blast threats", () => {
    const check = digContact(view([]));
    expect(check("zombie", 6, 2)).toBe(true);
    expect(check("husk", 6.1, 0)).toBe(false);
    expect(check("zombie", 5, -3)).toBe(false);
    expect(check("skeleton", 4, 0)).toBe(false);
    for (const v of [arm(view([])), arm(view([], 20, "shield"))]) {
      expect(digContact(v)("zombie", 5, 0)).toBe(false);
      expect(digContact(v)("creeper", 8, 0)).toBe(true);
    }
  });
  it("keeps a miner with only a spare sword out of reach before the first hit", () => {
    const check = (v: View) => closingMelee(v, visibleThreats(v, "Other"));
    const mob = enemy("zombie", 5.3);
    expect(check(view([mob], 20, null, ["stone_sword"]))).toBe(true);
    expect(check(arm(view([mob])))).toBe(false);
    expect(closingMelee(arm(view([mob])), [mob], true)).toBe(true);
    expect(closingMelee(view([mob], 19, "shield"), [mob], true)).toBe(true);
    expect(closingMelee(arm(view([])), [], true)).toBe(false);
    expect(check(view([mob], 20, "shield"))).toBe(true);
    expect(check(view([]))).toBe(false);
    expect(check(view([enemy("zombie", 9)]))).toBe(false);
    expect(check(view([enemy("skeleton", 4)]))).toBe(false);
    expect(
      check(view([{ ...mob, position: { ...mob.position, y: 74 } }])),
    ).toBe(false);
  });
  it("faces a live creeper with a shield if the tunnel has no exit", () => {
    const m = enemy("creeper", 4.46);
    const v = view([m], 20, "shield");
    expect(blastThreat(visibleThreats(v, "Other"))).toBe(m);
    expect(
      blastThreat(visibleThreats(view([{ ...m, health: 0 }]), "Other")),
    ).toBeUndefined();
    expect(blastThreat([enemy("creeper", 9)])).toBeUndefined();
    const blocked = { ...floor, cell: () => "stone" };
    expect(
      new FieldDefense().next(v, blocked, body, "Other", false),
    ).toMatchObject({
      operation: { kind: "use", target: { offHand: true } },
      checks: { guardAgainst: m.id },
    });
    expect(
      new FieldDefense().next(v, floor, body, "Other", false)?.operation?.kind,
    ).toBe("move_to");
  });
  it("commits to both nearby contacts only while they remain identifiable and manageable", () => {
    const first = enemy("zombie", 2),
      second = enemy("husk", 2.5, { id: 3 });
    const both = [first, second];
    const d = new FieldDefense();
    expect(
      d.next(arm(view(both)), floor, body, "Other", false, 100)?.operation,
    ).toEqual({ kind: "attack", entityId: 2 });
    expect(
      d.next(arm(view([second])), floor, body, "Other", false, 1100)?.operation,
    ).toEqual({ kind: "attack", entityId: 3 });
    for (const v of [
      view(both),
      arm(view(both, 9)),
      arm(view([...both, enemy("zombie", 4, { id: 4 })])),
      arm(view([first, enemy("creeper", 4, { id: 5 })])),
    ])
      expect(
        new FieldDefense().next(v, floor, body, "Other", false)?.operation
          ?.kind,
      ).toBe("move_to");
    let current = true;
    const tracked = {
      trackContact: () => () => current,
    } as unknown as PlayerBody;
    const lost = new FieldDefense();
    const step = lost.next(
      arm(view(both)),
      floor,
      tracked,
      "Other",
      false,
      200,
    );
    current = false;
    expect(step?.checks?.sameContact?.()).toBe(false);
    expect(
      lost.next(arm(view([second])), floor, tracked, "Other", false, 1500)
        ?.operation?.kind,
    ).not.toBe("attack");
  });
  it("does not cross a gap or immediately resume on losing sight behind a wall", () => {
    const d = new FieldDefense();
    const v = arm(view([enemy("stray", 9)], 20, "shield"));
    const gap = {
      ...floor,
      cell: (p: Parameters<Worksite["cell"]>[0]) =>
        p.z === 3 ? null : floor.cell(p),
    };
    expect(d.next(v, gap, body, "Other", false, 100)?.operation).toMatchObject({
      kind: "move_to",
      position: { z: -6.5 },
    });
    expect(d.next(view([]), gap, body, "Other", false, 5000)).toEqual({
      wait: 750,
    });
    expect(d.next(view([]), gap, body, "Other", false, 14000)).toBeUndefined();
  });
  it("backs off stalled attempts but keeps moving when a pursuer is still following", () => {
    for (const progressed of [false, true]) {
      const d = new FieldDefense();
      for (let i = 0; i < 5; i++) {
        const z = progressed ? 0.5 - 7 * i : 0.5;
        const v = view([
          enemy("creeper", 5, {
            position: { x: 0.5, y: 70, z: z + 5, dimension: "overworld" },
          }),
        ]);
        Object.assign(v.self.position, { z });
        const step = d.next(v, floor, body, "Other", false, 100 + i * 1600);
        expect(step?.operation?.kind).toBe(
          progressed || i < 3 ? "move_to" : undefined,
        );
      }
    }
  });
  it("rechecks supplies, proximity, health and competing threats before using a ranged item", () => {
    const attempt = (
      distance: number,
      health: number,
      items: string[],
      extra: Mob[] = [],
    ) => {
      const v = view(
        [enemy("creeper", distance), ...extra],
        health,
        null,
        items,
      );
      Object.assign(v.self.equipment, { hand: v.self.inventory[0] });
      const d = new FieldDefense();
      expect(
        d.next(v, floor, body, "Other", false, 100)?.checks?.rangedContact,
      ).toBeUndefined();
      d.next(
        view([enemy("creeper", 6)], health, null, items),
        floor,
        body,
        "Other",
        false,
        200,
      );
      return d.next(v, floor, body, "Other", false, 1000)?.checks
        ?.rangedContact;
    };
    const kit = ["crossbow", "arrow"];
    expect(attempt(10, 20, kit)).toBe(2);
    expect(attempt(6, 20, kit)).toBeUndefined();
    expect(attempt(10, 9, kit)).toBeUndefined();
    expect(attempt(10, 20, ["crossbow"])).toBeUndefined();
    expect(
      attempt(10, 20, kit, [enemy("zombie", 4, { id: 3 })]),
    ).toBeUndefined();
  });
  it("uses the draw animation, waits between guards and requires a confirmed result before seeking cover", () => {
    const d = new FieldDefense();
    const archer = (usingItem: boolean) =>
      view([enemy("skeleton", 10, { usingItem })], 20, "shield");
    expect(
      d.next(archer(false), floor, body, "Other", false, 100)?.operation,
    ).toBeUndefined();
    const raised = d.next(archer(true), floor, body, "Other", false, 350);
    expect(raised?.operation).toMatchObject({
      kind: "use",
      target: { offHand: true },
    });
    expect(raised?.checks?.guardAgainst).toBe(2);
    expect(
      d.next(archer(true), floor, body, "Other", false, 600)?.operation,
    ).toBeUndefined();
    d.confirmedGuard(2, () => true);
    const cover: Worksite = {
      ...floor,
      cell: (p) => (p.x >= 2 && p.z === 2 ? "stone" : floor.cell(p)),
    };
    expect(
      d.next(archer(false), cover, body, "Other", false)?.operation,
    ).toMatchObject({ kind: "move_to", position: { x: 7.5, z: 0.5 } });
  });
  it("steps sideways behind cover when a ranged mob moves across the line of sight", () => {
    const mob = enemy("skeleton", 3.25, {
      position: { x: 1.95, y: 70, z: 3.4, dimension: "overworld" },
    });
    const cover: Worksite = {
      ...floor,
      cell: (p) => (p.x >= 2 && p.z === 2 ? "stone" : floor.cell(p)),
    };
    expect(retreat(view([mob]), cover, [mob], mob)).toMatchObject({
      kind: "move_to",
      position: { x: 7.5, z: 0.5 },
    });
  });
  it("crafts only with supplies, keeps the other item and limits failed retries", () => {
    const d = new FieldDefense();
    const supplies = ["oak_planks", "iron_ingot"];
    const mob = enemy("stray", 10);
    const decide = (gear: string | null, list: string[]) =>
      d.next(view([mob], 20, gear, list), floor, body, "Other", false, 100)
        ?.operation?.kind;
    expect(decide("totem_of_undying", supplies)).toBe("move_to");
    expect(decide(null, ["oak_planks"])).toBe("move_to");
    expect(decide(null, supplies)).toBe("craft");
    expect(decide(null, supplies)).toBe("move_to");
  });
  it("does not infer a ranged threat from a mob carrying a different item", () => {
    expect(
      new FieldDefense().next(
        view([enemy("skeleton", 10, { equipment: { mainHand: null } })]),
        floor,
        body,
        "Other",
        false,
      ),
    ).toBeUndefined();
  });
  it("excludes players, the owner, different dimensions and dead entities", () => {
    const far = enemy("husk", 2);
    const v = view([
      enemy("zombie", 1, { isPlayer: true }),
      enemy("zombie", 1, { username: "Other" }),
      enemy("husk", 1, { health: 0 }),
      { ...far, position: { ...far.position, dimension: "the_end" } },
    ]);
    expect(visibleThreats(v, "Other")).toEqual([]);
    expect(shouldInterruptWork(v, "Other")).toBe(false);
    expect(shouldInterruptWork(view([enemy("creeper", 6)]), "Other")).toBe(
      true,
    );
    expect(
      shouldInterruptWork(
        view([enemy("skeleton", 10, { usingItem: true })]),
        "Other",
      ),
    ).toBe(true);
  });
  it.each([null, "lava", "air", "magma_block"])(
    "prefers ordinary footing over missing or dangerous floor (%s)",
    (bad) => {
      const mob = enemy("creeper", 4);
      const edge: Worksite = {
        ...floor,
        cell: (p) => (p.y === 69 && (p.z < 0 || p.x < 0) ? bad : floor.cell(p)),
      };
      expect(retreat(view([mob]), edge, [mob])).toMatchObject({
        kind: "move_to",
        position: { x: 7.5 },
      });
      expect(
        retreat(view([mob]), { ...floor, cell: () => bad }, [mob]),
      ).toBeUndefined();
    },
  );
  it("uses a magma floor when it is the only supported exit", () => {
    const mob = enemy("creeper", 4);
    const edge: Worksite = {
      ...floor,
      cell: (p) => (p.y === 69 ? "magma_block" : floor.cell(p)),
    };
    expect(retreat(view([mob]), edge, [mob])?.kind).toBe("move_to");
  });
  it("does not resume into a group when only one pursuer crosses the initial threshold", () => {
    const d = new FieldDefense();
    for (const distance of [6, 8]) {
      const v = view([enemy("zombie", 5), enemy("husk", distance, { id: 3 })]);
      expect(d.next(v, floor, body, "Other", false)?.operation?.kind).toBe(
        "move_to",
      );
    }
  });
  it.each([
    "same",
    "replaced",
    "lost",
    "expired",
    "unattributed",
    "second",
  ] as const)("rechecks contact after eating (%s)", (kind) => {
    const d = new FieldDefense();
    let live = true;
    const tracked = {
      recentDamageFrom: () => kind !== "unattributed",
      trackContact: () => () => live,
    } as unknown as PlayerBody;
    const near = enemy("husk", 2),
      far = enemy("husk", 7, { position: near.position });
    const decide = (v: View, time: number) =>
      d.next(v, floor, tracked, "Other", false, time)?.operation?.kind;
    expect(decide(view([near], 9), 100)).toBe("move_to");
    expect(decide(view([far], 9, null, ["rotten_flesh", "bread"]), 2000)).toBe(
      "consume",
    );
    expect(decide(view([far], 15), 4000)).toBeUndefined();
    if (kind === "lost") decide(view([], 15), 4200);
    if (kind === "replaced") live = false;
    if (kind === "second")
      decide(view([far, enemy("zombie", 13, { id: 3 })], 15), 4200);
    const next = decide(view([far], 16), kind === "expired" ? 32000 : 5000);
    expect(next).toBe(kind === "same" ? "move_to" : undefined);
  });
  it("widens the gap before eating when a pursuer has advanced", () => {
    const d = new FieldDefense();
    const next = (distance: number, z: number) =>
      d.next(
        view(
          [
            enemy("husk", distance, {
              position: { x: 0.5, y: 70, z, dimension: "overworld" },
            }),
          ],
          9,
          null,
          ["bread"],
        ),
        floor,
        body,
        "Other",
        false,
      )?.operation?.kind;
    expect(next(2, 2.5)).toBe("move_to");
    expect(next(6, -1)).toBe("move_to");
    expect(next(10, -5)).toBe("consume");
  });
  it("resumes work once a threat has gone if there is no way to replenish hunger", () => {
    const d = new FieldDefense();
    d.next(view([enemy("husk", 2)], 8), floor, body, "Other", true, 2000);
    expect(
      d.next(view([], 8), floor, body, "Other", false, 7500),
    ).toBeUndefined();
  });
});

describe("shoreline during combat", () => {
  const state = view([enemy("drowned", 2)], 6);
  const wet = { ...state, self: { ...state.self, inWater: true, oxygen: 20 } };
  const hazards = [{ x: 0.5, z: 2.5 }];
  const pond: Worksite = {
    ...floor,
    cell: ({ x, y, z }) =>
      y > 70 ? "air" : Math.abs(z) < 4 && x < 3 ? "water" : "stone",
  };
  const open = () => true;
  it("avoids a hostile at the landing and remembers failed exits", () => {
    const second = { x: 0.5, z: -3.5 };
    for (const choice of [
      bankExit(wet, pond, hazards, open, [second]),
      bankExit(wet, pond, [...hazards, second], open, []),
      bankExit(wet, pond, hazards, (p) => p.z !== -2, []),
    ])
      expect(choice).toMatchObject({
        kind: "move_to",
        position: { x: 3.5, y: 71, z: 0.5 },
      });
  });
  it("keeps a reachable bank at low or unknown oxygen and rejects blocked crossings", () => {
    const eyes = (eyeHeight: number) => ({
      ...wet,
      self: { ...wet.self, eyeHeight, oxygen: null },
    });
    expect(bankExit(eyes(1.62), pond, hazards, open, [])).toMatchObject({
      kind: "move_to",
    });
    expect(bankExit(eyes(0.4), pond, hazards, open, [])?.kind).toBe("move_to");
    for (const oxygen of [null, 0, 5])
      expect(
        bankExit(
          { ...wet, self: { ...wet.self, oxygen } },
          pond,
          hazards,
          open,
          [],
        ),
      ).toMatchObject({ kind: "move_to" });
    for (const ceiling of [null, "lava", "stone"]) {
      const blocked = {
        ...pond,
        cell: (p: Parameters<Worksite["cell"]>[0]) =>
          p.y === 72 && (p.x === 1 || p.z === -1) ? ceiling : pond.cell(p),
      };
      expect(bankExit(wet, blocked, hazards, open, [])).toBeUndefined();
    }
  });
});
describe("witch potion range", () => {
  it.each([20, 9, 5])(
    "leaves before another potion at health %s with food and a shield",
    (health) => {
      const v = view([enemy("witch", 9.5)], health, "shield", ["bread"]);
      expect(shouldInterruptWork(v, "Other")).toBe(true);
      const exit = new FieldDefense().next(
        v,
        floor,
        body,
        "Other",
        false,
      )?.operation;
      expect(exit?.kind).toBe("move_to");
      if (exit?.kind === "move_to") expect(exit.position.z).toBeLessThan(0);
    },
  );
  it("does not walk over an unknown edge to leave a witch", () => {
    const v = view([enemy("witch", 9.5)], 8, null, ["bread"]);
    expect(
      new FieldDefense().next(
        v,
        { ...floor, cell: () => null },
        body,
        "Other",
        false,
      ),
    ).toEqual({ wait: 800 });
  });
  it("does not interrupt work for hidden or distant witches or player names", () => {
    for (const mobs of [
      [],
      [enemy("witch", 15)],
      [enemy("witch", 4, { isPlayer: true })],
    ]) {
      const v = view(mobs);
      expect(shouldInterruptWork(v, "Other")).toBe(false);
    }
  });
});

describe("incoming shots on a broken bank", () => {
  const shooter = enemy("pillager", 8.1, {
    position: { x: 1.5, y: 70, z: 8.5, dimension: "overworld" },
  });
  // A short crossing around a fence and turn behind the bank. The near
  // edges are a drop of at least two blocks, never a usable lower floor.
  function bank(flower: string, wall: boolean): Worksite {
    return {
      targets: () => [],
      cell({ x, y, z }) {
        if (y === 69)
          return z === 0 && x >= 0 && x <= 3 ? "grass_block" : "air";
        if (y === 67) return "grass_block";
        if (y === 70 && x === 1 && z === 0) return flower;
        if (y === 70 && x === 1 && z === -1) return "oak_fence";
        if (wall && x === 3 && z === 2 && y >= 70 && y <= 71) return "stone";
        return "air";
      },
    };
  }
  function escape(
    flower: string,
    covered = true,
    allowed = (_: { x: number }) => true,
  ) {
    return escapeRoute(
      view([shooter], 7),
      bank(flower, covered),
      [shooter.position],
      allowed,
    );
  }
  it.each(["wildflowers", "leaf_litter", "pink_petals", "air"])(
    "uses a protected lateral exit across %s even at comparable distance",
    (flower) => {
      expect(escape(flower)).toMatchObject({
        kind: "move_to",
        position: { x: 3.5, y: 70, z: 0.5 },
      });
    },
  );
  it("propagates the route safety margin to execution only for a checked exit", () => {
    const gaps: number[] = [];
    for (const wall of [false, true])
      escapeRoute(
        view([shooter], 7),
        bank("air", wall),
        [shooter.position],
        () => true,
        [],
        undefined,
        undefined,
        (gap) => gaps.push(gap),
      );
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toBeCloseTo(Math.hypot(1, 8) - 0.25);
  });
  it("rejects an exposed move without a distance gain", () =>
    expect(escape("wildflowers", false)).toBeUndefined());
  it("respects exclusions on the way to cover", () =>
    expect(escape("air", true, (p) => p.x !== 2)).toBeUndefined());
  it.each(["sweet_berry_bush", "fire", "cactus", "oak_fence", "powder_snow"])(
    "does not walk through %s",
    (block) => expect(escape(block)).toBeUndefined(),
  );
  it("can cross ground cover on a direct retreat", () => {
    const archer = enemy("pillager", 8, {
      position: { x: -7.5, y: 70, z: 0.5, dimension: "overworld" },
    });
    expect(
      escapeRoute(
        view([archer], 7),
        bank("wildflowers", false),
        [archer.position],
        () => true,
      ),
    ).toMatchObject({ position: { x: 3.5, y: 70, z: 0.5 } });
  });
});

describe("eating while exposed", () => {
  it.each(["skeleton", "pillager", "bogged", "stray", "witch", "drowned"])(
    "keeps away from a %s even when a closer melee contact seems far enough",
    (name) => {
      const d = new FieldDefense();
      const exposed = view(
        [enemy("zombie", 9), enemy(name, 13, { id: 3 })],
        7.3,
        null,
        ["bread"],
      );
      expect(
        d.next(exposed, floor, body, "Other", false)?.operation?.kind,
      ).toBe("move_to");
      const hidden = view([], 7.3, null, ["bread"]);
      expect(
        d.next(hidden, floor, body, "Other", false)?.operation,
      ).toMatchObject({ kind: "consume", item: "bread" });
    },
  );
  it.each([
    ["skeleton", null],
    ["pillager", "iron_axe"],
  ] as const)(
    "can eat outside melee range of an unarmed %s",
    (name, mainHand) => {
      const v = view([enemy(name, 10, { equipment: { mainHand } })], 7, null, [
        "bread",
      ]);
      expect(
        new FieldDefense().next(
          v,
          { ...floor, cell: () => null },
          body,
          "Other",
          false,
        )?.operation,
      ).toMatchObject({ kind: "consume" });
    },
  );
  it("does not eat in front of a shooter even if the ground beyond the ledge is unknown", () => {
    const v = view([enemy("skeleton", 10)], 7, null, ["bread"]);
    const response = new FieldDefense().next(
      v,
      { ...floor, cell: () => null },
      body,
      "Other",
      false,
    );
    expect(response?.operation).toBeUndefined();
    expect(response?.wait).toBeGreaterThan(0);
  });
});

describe("ranged contact at the edge of perception", () => {
  const cover: Worksite = {
    ...floor,
    cell: (p) =>
      p.z === -8
        ? null
        : p.x >= 2 && p.z === -5 && p.y >= 70
          ? "stone"
          : floor.cell(p),
  };
  const edge = () => {
    const v = view([
      enemy("pillager", 14, {
        position: { x: 0.5, y: 70, z: 7.5, dimension: "overworld" },
      }),
    ]);
    Object.assign(v.self.position, { z: -6.5 });
    return v;
  };
  const first = () => {
    const d = new FieldDefense();
    const step = d.next(
      view([enemy("pillager", 7)]),
      floor,
      body,
      "Other",
      false,
      100,
    );
    expect(step?.operation).toMatchObject({
      kind: "move_to",
      position: { z: -6.5 },
    });
    return d;
  };
  it("steps behind a wall even when a stationary shooter is now over 13 blocks away", () => {
    const d = first();
    expect(
      d.next(edge(), cover, body, "Other", false, 4100)?.operation,
    ).toMatchObject({
      kind: "move_to",
      position: { x: 7.5, z: -6.5 },
    });
    expect(d.next(view([]), floor, body, "Other", false, 8000)).toEqual({
      wait: 750,
    });
    expect(
      d.next(view([]), floor, body, "Other", false, 17000),
    ).toBeUndefined();
  });
  it("uses a clear exit beyond all contacts when no cover exists", () => {
    const d = first();
    expect(
      d.next(edge(), floor, body, "Other", false, 4100)?.operation,
    ).toMatchObject({
      kind: "move_to",
      position: { z: -13.5 },
    });
  });
  it("does not cross an unknown floor, then rechecks after the path opens", () => {
    const d = first();
    const blocked = { ...floor, cell: () => null };
    const wait = d.next(edge(), blocked, body, "Other", false, 4100);
    expect(wait?.operation).toBeUndefined();
    expect(wait?.wait).toBeGreaterThan(0);
    expect(
      d.next(edge(), cover, body, "Other", false, 9100)?.operation?.kind,
    ).toBe("move_to");
  });
  it("keeps waiting when a sidestep leaves the same stationary shooter in view", () => {
    const exposed: Worksite = {
      ...floor,
      cell: (p) => (p.z === -8 ? null : floor.cell(p)),
    };
    const d = first();
    for (const t of [4100, 6000, 20000]) {
      const step = d.next(edge(), exposed, body, "Other", false, t);
      expect(step?.operation).toBeUndefined();
      expect(step?.wait).toBeGreaterThan(0);
    }
  });
  it("does not accept cover from just one shooter", () => {
    const v = edge();
    const mob = v.perception.nearbyHostiles?.entities[0];
    if (!mob) throw Error();
    const other = enemy("skeleton", 15, {
      id: 3,
      position: { x: 0.5, y: 70, z: -21.5, dimension: "overworld" },
    });
    const corridor: Worksite = {
      ...cover,
      cell: (p) => (p.x < 0 || p.x > 5 ? null : cover.cell(p)),
    };
    expect(retreat(v, corridor, [mob, other], mob, true)).toBeUndefined();
  });
});
describe("screening a pinned miner from a creeper", () => {
  const mob = enemy("creeper", 7);
  const v = view([mob]);
  const wall: Worksite = {
    ...floor,
    cell: (p) => (Math.abs(p.x) === 1 ? "stone" : floor.cell(p)),
  };
  const stone = {
    stock: (item: string) => Number(item === "cobblestone"),
    equip: () => true,
    place: () => true,
  };
  it("screens a narrow bridge from the floor and checks each placement", () => {
    const bridge: Worksite = {
      ...floor,
      cell: (p) => (p.x === 0 ? floor.cell(p) : "air"),
    };
    const stack = {
      ...stone,
      stock: (name: string) => (name === "cobblestone" ? 2 : 0),
    };
    const base = { x: 0, y: 70, z: 2 },
      top = { ...base, y: 71 };
    const screen = (
      map: Worksite,
      supplies: Parameters<typeof blastCover>[3] = stack,
    ) => blastCover(v, map, [mob], supplies);
    expect(screen(bridge)).toEqual({
      kind: "place",
      face: "up",
      item: "cobblestone",
      position: base,
    });
    const raised: Worksite = {
      ...bridge,
      cell: (p) =>
        p.x === 0 && p.z === 2 && p.y === 70 ? "cobblestone" : bridge.cell(p),
    };
    expect(screen(raised, stone)).toMatchObject({ face: "up", position: top });
    expect(screen(bridge, stone)).toBeUndefined();
    for (const y of [70, 71])
      expect(
        screen(bridge, { ...stack, place: (p) => p.y !== y }),
      ).toBeUndefined();
    expect(screen(bridge, { ...stack, equip: () => false })).toBeUndefined();
    for (const [x, y, cell] of [
      [1, 69, "stone"],
      [-1, 68, "stone"],
      [1, 70, null],
      [0, 69, null],
      [0, 69, "air"],
      [0, 70, "chest"],
      [0, 71, "lava"],
    ] as const) {
      expect(
        screen({
          ...bridge,
          cell: (p) => (p.x === x && p.y === y ? cell : bridge.cell(p)),
        }),
      ).toBeUndefined();
    }
    const step = escapeRoute(v, bridge, [mob.position], () => true, []);
    expect(step).toMatchObject({ kind: "move_to", position: { z: -6.5 } });
  });
  it("blocks head height before the pursuer can reach the miner", () => {
    expect(blastCover(v, wall, [mob], stone)).toEqual({
      kind: "place",
      face: "west",
      item: "cobblestone",
      position: { x: 0, y: 71, z: 2 },
    });
    expect(blastCover(v, floor, [mob], stone)).toBeUndefined();
    for (const mobs of [
      [],
      [enemy("creeper", 9)],
      [enemy("creeper", 2)],
      [enemy("zombie", 6)],
      [mob, enemy("zombie", 3)],
    ])
      expect(blastCover(v, wall, mobs, stone)).toBeUndefined();
  });
  it("does not replace an occupied, unknown or restricted cell", () => {
    for (const b of ["chest", "stone", "lava", null])
      expect(
        blastCover(
          v,
          {
            ...wall,
            cell: (p) => (p.y === 71 && p.x === 0 ? b : wall.cell(p)),
          },
          [mob],
          stone,
        ),
      ).toBeUndefined();
    for (const denied of [
      { stock: () => 0 },
      { place: () => false },
      { equip: () => false },
    ])
      expect(
        blastCover(v, wall, [mob], { ...stone, ...denied }),
      ).toBeUndefined();
  });
});
describe("cover before eating in a dead end", () => {
  const supplies = {
    stock: (item: string) => (item === "cobblestone" ? 2 : 0),
    equip: () => true,
    place: () => true,
  };
  const shooter = enemy("skeleton", 7);
  const v = view([shooter], 8, null, ["bread"]);
  it("rechecks the base before placing the upper block", () => {
    const at = (bottom: string) => ({
      ...floor,
      cell: (p: { x: number; y: number; z: number }) =>
        p.z === 2 && p.y === 70 ? bottom : floor.cell(p),
    });
    expect(mealCover(v, floor, [shooter], supplies)).toEqual({
      kind: "place",
      item: "cobblestone",
      position: { x: 0, y: 70, z: 2 },
      face: "up",
    });
    const one = { ...supplies, stock: () => 1 };
    expect(mealCover(v, floor, [shooter], one)).toBeUndefined();
    expect(mealCover(v, at("cobblestone"), [shooter], one)?.position.y).toBe(
      71,
    );
    expect(mealCover(v, at("chest"), [shooter], supplies)).toBeUndefined();
  });
  it("does not begin a wall if permission or footing is missing", () => {
    for (const denied of [
      { place: ({ y }: { y: number }) => y === 70 },
      { place: ({ y }: { y: number }) => y === 71 },
      { equip: () => false },
    ])
      expect(
        mealCover(v, floor, [shooter], { ...supplies, ...denied }),
      ).toBeUndefined();
    for (const cell of [null, "lava", "air"])
      expect(
        mealCover(v, { ...floor, cell: () => cell }, [shooter], supplies),
      ).toBeUndefined();
  });
  it("does not build against stale, close or competing contacts", () => {
    for (const mobs of [
      [],
      [enemy("zombie", 5)],
      [enemy("skeleton", 2)],
      [shooter, enemy("zombie", 2)],
      [shooter, enemy("pillager", 9)],
      [enemy("skeleton", 7, { equipment: { mainHand: null } })],
    ])
      expect(mealCover(v, floor, mobs, supplies)).toBeUndefined();
  });
});

it.each([
  "right",
  "left",
  "unknown wall",
  "low wall",
  "no hit",
  "second hazard",
  "unseen thrower",
  "overlapping contact",
  "duplicate sighting",
  "blocked passage",
  "close",
  "too far forward",
  "open retreat",
])("witch corner escape under fire (%s)", (mode) => {
  const witch = enemy("witch", mode === "close" ? 5 : 8);
  const mobs = [witch];
  if (mode === "second hazard") mobs.push(enemy("zombie", 7, { id: 3 }));
  if (mode === "overlapping contact") mobs.push(enemy("zombie", 8, { id: 3 }));
  const hazards = mobs.map((m) => m.position);
  if (mode === "duplicate sighting") hazards.push({ ...witch.position });
  const side = mode === "left" ? -1 : 1;
  const bend = mode === "too far forward" ? 2 : 1;
  const passage: Worksite = {
    targets: () => [],
    cell({ x, y, z }) {
      if (y !== 70 && y !== 71) return "stone";
      if (x === 0 && z >= (mode === "open retreat" ? -7 : 0) && z <= 8)
        return "air";
      if (z === bend && x * side >= 1 && x * side <= 3) return "air";
      if (x !== 0 && z > bend && y === 71) {
        if (mode === "unknown wall") return null;
        if (mode === "low wall") return "air";
      }
      return "stone";
    },
  };
  const clearance: number[] = [];
  const exit = escapeRoute(
    view(mode === "unseen thrower" ? [] : mobs, 11, null, ["bread"]),
    passage,
    hazards,
    (q) => mode !== "blocked passage" || q.x !== 1,
    [],
    undefined,
    undefined,
    (gap) => clearance.push(gap),
    false,
    mode !== "no hit",
  );
  if (mode === "right" || mode === "left" || mode === "duplicate sighting") {
    expect(exit).toMatchObject({
      kind: "move_to",
      position: { x: 0.5 + 3 * side, y: 70, z: 1.5 },
    });
    // The only way around the corner first narrows the gap from 8 to 7.
    expect(clearance).toHaveLength(1);
    expect(clearance[0]).toBeCloseTo(8 - 1.35);
  } else if (mode === "open retreat") {
    expect(exit).toMatchObject({
      kind: "move_to",
      position: { x: 0.5, y: 70, z: -6.5 },
    });
    expect(clearance).toEqual([]);
  } else {
    expect(exit).toBeUndefined();
    expect(clearance).toEqual([]);
  }
});

describe("blocked retreat under crossbow fire", () => {
  it.each([
    "turn",
    "open",
    "fence",
    "protected",
    "no hit",
    "unseen",
    "close",
    "player",
    "hazard",
    "no floor",
    "other shooter",
  ])("enforces a short guarded crossing (%s)", (mode) => {
    const shooter = enemy("pillager", 7.1, {
      position: {
        x: 1.5,
        y: 70,
        z: mode === "close" ? 5 : 7.5,
        dimension: "overworld",
      },
      isPlayer: mode === "player",
    });
    const seen = mode === "unseen" ? [] : [shooter];
    if (mode === "other shooter")
      seen.push(
        enemy("skeleton", 7, {
          position: { x: -6.5, y: 70, z: 1.5, dimension: "overworld" },
        }),
      );
    const bank: Worksite = {
      targets: () => [],
      cell({ x, y, z }) {
        if (z === 1 && x >= 0 && x <= 3) {
          if (y === 69) return mode === "no floor" && x === 1 ? "air" : "stone";
          if (y === 70 && x === 1)
            return mode === "fence"
              ? "oak_fence"
              : mode === "hazard"
                ? "fire"
                : "wildflowers";
        }
        if (x === 0 && z === 0 && y === 69) return "grass_block";
        if (
          y >= 70 &&
          y <= 71 &&
          x >= 2 &&
          x <= 3 &&
          z === 3 &&
          mode !== "open"
        )
          return "stone";
        return "air";
      },
    };
    let min = 0;
    const exit = escapeRoute(
      view(seen, 11),
      bank,
      [shooter.position, ...seen.map((m) => m.position)],
      (q) => !(q.x === 1 && mode === "protected"),
      [],
      undefined,
      undefined,
      (g) => (min = g),
      false,
      mode !== "no hit",
    );
    if (mode === "turn" || mode === "open") {
      expect(exit).toMatchObject({
        kind: "move_to",
        position: { x: 3.5, z: 1.5 },
      });
      expect(min).toBeCloseTo(Math.sqrt(50) - 1.35);
    } else expect(exit).toBeUndefined();
  });
});
describe("melee far from a bank", () => {
  it.each([
    "swim",
    "oxygen",
    "head",
    "ground",
    "no room",
    "denied",
    "turned",
    "air pocket",
    "void",
    "flanked",
  ])("only uses an observed gap on open water (%s)", (mode) => {
    const v = view([enemy("drowned", 1)], 7);
    const wet = {
      ...v,
      self: { ...v.self, inWater: true, oxygen: mode === "oxygen" ? 5 : 20 },
    };
    let changed = false;
    const water: Worksite = {
      ...floor,
      cell: ({ x, y, z }) => {
        if (y === 69 && mode === "ground") return "sand";
        if (y >= 71)
          return (changed || mode === "head") && z === -2 ? "stone" : "air";
        if (x !== 0 || z > 0) return "stone";
        if (z === -3 && mode === "no room") return "lava";
        if (z === -2 && mode === "air pocket") return "air";
        if (z === -1 && mode === "void") return null;
        return "water";
      },
    };
    const exit = swimClear(
      wet,
      water,
      mode === "flanked"
        ? [
            { x: 0.5, z: 1.5 },
            { x: 0.5, z: -2.5 },
          ]
        : [{ x: 0.5, z: 1.5 }],
      (p) => mode !== "denied" || p.z !== -2,
      mode === "turned" ? [{ x: 0.5, z: -4.5 }] : [],
    );
    if (mode !== "swim" && mode !== "oxygen") {
      expect(exit).toBeUndefined();
      return;
    }
    expect(exit?.op.position).toEqual({ x: 0.5, y: 70, z: -5.5 });
    expect(exit?.guard()).toBe(true);
    changed = true;
    expect(exit?.guard()).toBe(false);
  });
});

it.each(["shelf", "gap", "head", "no bank", "unsafe", "avoid", "air"])(
  "uses distant exits in melee only along a verified shelf (%s)",
  (mode) => {
    const state = view([enemy("drowned", 2)], 7);
    const wet = {
      ...state,
      self: {
        ...state.self,
        inWater: true,
        eyeHeight: 1.62,
        oxygen: mode === "air" ? 4 : null,
      },
    };
    const pond: Worksite = {
      ...floor,
      cell: ({ x, y, z }) => {
        if (x !== 0 || z > 0) return "stone";
        if (y > 70) return mode === "head" && z === -9 ? "stone" : "air";
        if (y < 70) return mode === "gap" && z === -8 ? "water" : "sand";
        return z === -10 && mode !== "no bank" ? "grass_block" : "water";
      },
    };
    const step = bankExit(
      wet,
      pond,
      [{ x: 0.5, z: 2.5 }],
      (p) => mode !== "unsafe" || p.z !== -9,
      mode === "avoid" ? [{ x: 0.5, z: -5.5 }] : [],
    );
    if (mode === "shelf" || mode === "air")
      expect(step).toMatchObject({
        kind: "move_to",
        position: { x: 0.5, y: 70, z: -5.5 },
      });
    else expect(step).toBeUndefined();
  },
);

it("reaches a ten block bank through the real worksite without widening general access", () => {
  const v = view([enemy("drowned", 2)], 7);
  const wet = {
    ...v,
    self: { ...v.self, inWater: true, eyeHeight: 1.62, oxygen: null },
  };
  let loaded = true;
  const site = observeWorksite({
    entity: { position: new Vec3(0.5, 70, 0.5) },
    blockAt: ({ x, y, z }: Vec3) => {
      if (!loaded && z === -9) return null;
      return {
        name:
          x !== 0 || z > 0
            ? "stone"
            : y > 70
              ? "air"
              : y < 70
                ? "sand"
                : z === -10
                  ? "grass_block"
                  : "water",
      };
    },
  } as unknown as Bot);
  const exit = () => bankExit(wet, site, [{ x: 0.5, z: 2.5 }], () => true, []);
  expect(site.cell({ x: 0, y: 70, z: -10 })).toBeNull();
  expect(exit()).toMatchObject({
    kind: "move_to",
    position: { x: 0.5, y: 70, z: -5.5 },
  });
  loaded = false;
  expect(exit()).toBeUndefined();
});

it("escapes across a row of beds during a pillager volley without using a blocked head space", () => {
  const mob = enemy("pillager", 5);
  const v = view([mob], 11);
  const live = {
    ...v,
    self: { ...v.self, position: { ...v.self.position, y: 70.5625 } },
  };
  let blocked = false;
  let loaded = true;
  const map: Worksite = {
    ...floor,
    cell: ({ x, y, z }) => {
      if (!loaded && x === -1 && y === 72) return null;
      if (y === 69) return "stone_bricks";
      if (x > 0 || x < -5 || Math.abs(z) > 1) return "birch_planks";
      if (y === 70 && x >= -1) return "white_bed";
      if (y === 72 && x === -1 && blocked) return "glass";
      return "air";
    },
  };
  const next = (deny = false) =>
    escapeRoute(
      live,
      map,
      [mob.position],
      (q) => !deny || q.x !== -1,
      [],
      undefined,
      undefined,
      undefined,
      true,
      true,
    );
  const op = next();
  if (op?.kind !== "move_to") throw Error("no escape");
  expect(op.position.x).toBeLessThan(-1);
  expect(next(true)).toBeUndefined();
  loaded = false;
  expect(next()).toBeUndefined();
  loaded = true;
  blocked = true;
  expect(next()).toBeUndefined();
});

it("uses a dry landing through an existing spill and rechecks the entire exit", () => {
  let pool = true,
    blocked = false,
    deny = false;
  const map: Worksite = {
    ...floor,
    cell: ({ x, y, z }) => {
      if (z !== 0 || x < 0 || x > 5 || y > 71) return "stone";
      if (y < 70) return x === 4 ? "magma_block" : "stone";
      if (blocked && x === 2 && y === 71) return null;
      return pool && y === 70 && (x <= 1 || x === 3) ? "lava" : "air";
    },
  };
  const next = () => lavaExit(view([]), map, (p) => !deny || p.x !== 1, []);
  const plan = next();
  expect(plan?.op.position).toEqual({ x: 2.5, y: 70, z: 0.5 });
  expect(plan?.guard()).toBe(true);
  deny = true;
  expect(plan?.guard()).toBe(false);
  expect(next()).toBeUndefined();
  deny = false;
  blocked = true;
  expect(plan?.guard()).toBe(false);
  expect(next()).toBeUndefined();
  blocked = false;
  pool = false;
  expect(next()).toBeUndefined();
});

it("climbs a dry lip out of a lava pocket and rechecks headroom and permissions", () => {
  const cells = new Map<string, string | null>();
  let blocked = "";
  const map: Worksite = {
    ...floor,
    cell: ({ x, y, z }) => {
      const id = [x, y, z].join(",");
      if (cells.has(id)) return cells.get(id) ?? null;
      if (z !== 0 || x < 0 || x > 5) return "stone";
      if (x === 0 && y === 70) return "lava";
      return y === 71 || y === 72 ? "air" : "stone";
    },
  };
  const v = view([]);
  const exit = () =>
    lavaExit(v, map, (p) => [p.x, p.y, p.z].join(",") !== blocked, []);
  const plan = exit();
  expect(plan?.op.position).toEqual({ x: 5.5, y: 71, z: 0.5 });
  expect(plan?.guard()).toBe(true);
  for (const p of ["0,72,0", "1,71,0", "1,72,0"]) {
    blocked = p;
    expect(exit()).toBeUndefined();
    expect(plan?.guard()).toBe(false);
  }
  blocked = "";
  for (const [k, b] of [
    ["0,72,0", "stone"],
    ["1,72,0", null],
    ["1,70,0", "magma_block"],
    ["1,71,0", "lava"],
    ["1,70,0", null],
  ] as const) {
    cells.set(k, b);
    expect(exit()).toBeUndefined();
    expect(plan?.guard()).toBe(false);
    cells.clear();
  }
  cells.set("3,71,0", "lava");
  expect(plan?.guard()).toBe(false);
  expect(exit()?.op.position.x).toBe(2.5);
  cells.set("0,70,0", "air");
  expect(exit()).toBeUndefined();
});

it("continues beyond the spreading edge after contact without crossing it on dry ground", () => {
  const map: Worksite = {
    ...floor,
    cell: ({ x, y, z }) =>
      y === 69 || z !== 0 || x > 3
        ? "stone"
        : y === 70 && x === -1
          ? "lava"
          : "air",
  };
  const run = (recent: boolean) =>
    lavaExit(view([]), map, () => true, [], recent);
  expect(run(false)).toBeUndefined();
  expect(run(true)).toMatchObject({
    contact: false,
    op: { position: { x: 3.5, y: 70, z: 0.5 } },
  });
});

it("continues out of a spreading spill but rejects a separate pool and a flooded landing", () => {
  let hot = [0];
  const map: Worksite = {
    ...floor,
    cell: ({ x, y, z }) =>
      z !== 0 || x < 0 || x > 6 || y < 70
        ? "stone"
        : y === 70 && hot.includes(x)
          ? "lava"
          : "air",
  };
  const exit = lavaExit(view([]), map, () => true, []);
  expect(exit?.op.position.x).toBe(6.5);
  hot = [0, 1, 2];
  expect(exit?.guard()).toBe(true);
  hot = [0, 1, 3];
  expect(exit?.guard()).toBe(false);
  hot = [0, 1, 2, 3, 4, 5, 6];
  expect(exit?.guard()).toBe(false);
});

it("turns across a pursuit instead of retracing the last leg, retaining a sole exit", () => {
  const enemyAt = enemy("zombie", 3);
  const escape = (allowed: (p: { x: number; z: number }) => boolean) =>
    escapeRoute(
      view([enemyAt], 9),
      floor,
      [enemyAt.position],
      allowed,
      [],
      undefined,
      undefined,
      undefined,
      false,
      true,
      { x: 0.5, z: -5.5 },
    );
  const across = escape(() => true);
  if (across?.kind !== "move_to") throw Error();
  expect(Math.abs(across.position.x - 0.5)).toBeGreaterThan(3);
  const only = escape((p) => p.x === 0);
  if (only?.kind !== "move_to") throw Error();
  expect(only.position.z).toBeLessThan(0);
});

describe("countering pursuit", () => {
  function counterWith(defense: FieldDefense, mobs: Mob[]) {
    const v = view(mobs, 19);
    Object.assign(v.self.equipment, {
      head: { name: "iron_helmet" },
      torso: { name: "iron_chestplate" },
      legs: { name: "iron_leggings" },
      feet: { name: "iron_boots" },
      hand: { name: "netherite_sword" },
    });
    return defense.counterPursuit(v, mobs, Date.now());
  }

  it.each(["zombie", "husk", "zombie_villager", "spider"])(
    "counters the same returning zombie with a distant %s visible throughout",
    (name) => {
      const defense = new FieldDefense();
      const distant = enemy(name, 7.01, { id: 3 });
      const finish = defense.trackRetreat([enemy("zombie", 3), distant], body);
      const close = enemy("zombie", 2.43);
      expect(counterWith(defense, [close, distant])).toBeUndefined();
      finish?.();
      // The second contact can close the gap while we are retreating.
      expect(
        counterWith(defense, [close, enemy(name, 7, { id: 3 })]),
      ).toBeUndefined();
      expect(counterWith(defense, [close, distant])?.operation).toEqual({
        kind: "attack",
        entityId: close.id,
      });
    },
  );

  it.each([
    ["zombie", 7],
    ["husk", 4],
    ["skeleton", 13],
    ["pillager", 13],
    ["creeper", 13],
    ["witch", 13],
    ["enderman", 13],
    ["unknown", 13],
  ] as const)(
    "rejects a second %s at %i both when tracking and when countering",
    (name, distance) => {
      const defense = new FieldDefense();
      const close = enemy("zombie", 2);
      const both = [close, enemy(name, distance, { id: 3 })];
      expect(defense.trackRetreat(both, body)).toBeUndefined();
      defense.trackRetreat([close], body)?.();
      expect(counterWith(defense, both)).toBeUndefined();
    },
  );

  it("keeps teleporting attackers subject to the single-enemy rule", () => {
    const d = new FieldDefense();
    const attacker = enemy("enderman", 2);
    d.noteAttacker([attacker], body, Date.now());
    expect(
      counterWith(d, [attacker, enemy("zombie", 12, { id: 3 })]),
    ).toBeUndefined();
    expect(counterWith(d, [attacker])?.operation?.kind).toBe("attack");
  });

  it("requires the same live pursuer after a confirmed retreat and never advances", () => {
    const defense = new FieldDefense(),
      mob = enemy("zombie", 2);
    const v = view([mob], 20, null, ["iron_sword"]);
    for (const item of v.self.inventory)
      Object.assign(item, { count: 1, metadata: 0 });
    const now = Date.now();
    let visible = true;
    const finish = defense.trackRetreat([mob], {
      trackContact: () => () => visible,
    } as unknown as PlayerBody);
    const decide = (mobs = [mob]) =>
      defense.counterPursuit(v, mobs, now)?.operation;
    const armor = {
      torso: { name: "iron_chestplate" },
      legs: { name: "iron_leggings" },
    };
    Object.assign(v.self.equipment, armor);
    expect(decide()).toBeUndefined();
    finish?.();
    expect(decide()).toMatchObject({ kind: "equip", item: "iron_sword" });
    Object.assign(v.self.equipment, {
      hand: { name: "iron_sword" },
      legs: null,
    });
    expect(decide()).toBeUndefined();
    Object.assign(v.self.equipment, armor);
    expect(defense.counterPursuit(v, [mob], now + 31000)).toBeUndefined();
    Object.assign(v.self, { health: 12 });
    expect(decide()).toBeUndefined();
    Object.assign(v.self, { health: 20 });
    expect(decide([enemy("creeper", 2)])).toBeUndefined();
    expect(decide([mob, enemy("husk", 4)])).toBeUndefined();
    expect(decide([{ ...mob, id: 4 }])).toBeUndefined();
    expect(decide([{ ...mob, distance: 4 }])).toBeUndefined();
    visible = false;
    expect(decide()).toBeUndefined();
    visible = true;
    const first = defense.counterPursuit(v, [mob], now);
    expect(first?.operation).toEqual({ kind: "attack", entityId: 2 });
    const recheck = (mobs = [mob], elapsed = 500) =>
      defense.counterPursuit(v, mobs, now + elapsed);
    expect(recheck()).toBeUndefined();
    first?.confirmedHit?.();
    expect(recheck()).toEqual({ wait: 150 });
    expect(recheck([{ ...mob, id: 4 }])).toBeUndefined();
    expect(recheck([{ ...mob, distance: 3.5 }])).toBeUndefined();
    expect(recheck([mob, enemy("husk", 4)])).toBeUndefined();
    visible = false;
    expect(recheck()).toBeUndefined();
    visible = true;
    Object.assign(v.self, { health: 15 });
    expect(recheck()).toBeUndefined();
    Object.assign(v.self, { health: 20 });
    Object.assign(v.self.equipment, { legs: null });
    expect(recheck()).toBeUndefined();
    Object.assign(v.self.equipment, armor);
    expect(recheck([mob], 720)?.operation).toEqual({
      kind: "attack",
      entityId: 2,
    });
    expect(recheck([mob], 810)).toBeUndefined();
  });
});

it.each([70, 71])(
  "seals the inflow at y=%i only when pinned, never a dry exit or the player's own cell",
  (level) => {
    const v = view([]);
    let open = false,
      hot = true;
    const site: Worksite = {
      ...floor,
      cell: ({ x, y, z }) =>
        z || y < 70
          ? "stone"
          : x === 1 && y === level && hot
            ? "lava"
            : x === 0 || (x === -1 && open)
              ? "air"
              : "stone",
    };
    expect(blockedInflow(v, site)).toEqual({ x: 1, y: level, z: 0 });
    open = true;
    expect(blockedInflow(v, site)).toBeUndefined();
    open = false;
    Object.assign(v.self.position, { x: 0.9 });
    expect(blockedInflow(v, site)).toBeUndefined();
    Object.assign(v.self.position, { x: 0.5 });
    hot = false;
    expect(blockedInflow(v, site)).toBeUndefined();
  },
);

it("keeps the meal response in reach and respects permissions, contact loss and attack timing", () => {
  const d = new FieldDefense(),
    z = enemy("zombie", 1.8),
    v = view([z], 9);
  const test = (m: Mob, allowed = true, live = true) =>
    d.pushContact(
      v,
      [m],
      { ...body, trackContact: () => () => live },
      1000,
      () => allowed,
    );
  expect(test(z, false)).toBeUndefined();
  expect(test(z, true, false)).toBeUndefined();
  expect(test(enemy("zombie", 3))).toBeUndefined();
  expect(test(enemy("creeper", 2))).toBeUndefined();
  expect(test(z)?.operation?.kind).toBe("attack");
  expect(test(z)?.operation).toBeUndefined();
});

it("rechecks a new approach after pushing a pursuer back before a meal", () => {
  const d = new FieldDefense();
  const v = view([], 7.4, null, [
    "iron_chestplate",
    "iron_leggings",
    "iron_sword",
  ]);
  Object.assign(v.self.equipment, {
    torso: v.self.inventory[0],
    legs: v.self.inventory[1],
    hand: v.self.inventory[2],
  });
  const check = (gap: number, now: number, eating = true) =>
    d.prepareContact(v, enemy("zombie", gap), body, now, () => true, eating);
  expect(check(3.1, 0, false)).toBeUndefined();
  expect(check(3.1, 0)).toEqual({ wait: 180 });
  expect(
    d.pushContact(v, [enemy("zombie", 1.32)], body, 200, () => true)?.operation
      ?.kind,
  ).toBe("attack");
  expect(check(4.73, 400)).toEqual({ wait: 180 });
  expect(check(4.73, 1000)).toBeUndefined();
});

it("keeps a cornered miner ready only while the same melee enemy closes", () => {
  const d = new FieldDefense();
  const observe = (
    distance: number,
    now: number,
    armed = true,
    allowed = true,
  ) => {
    const z = enemy("zombie", distance);
    const v = view([z], 20, null, ["stone_pickaxe", "stone_sword"]);
    for (const item of v.self.inventory)
      Object.assign(item, { count: 1, metadata: 0 });
    Object.assign(v.self.equipment, { hand: v.self.inventory[armed ? 1 : 0] });
    return d.prepareContact(v, z, body, now, () => allowed);
  };
  expect(observe(5.8, 0, false, false)?.operation).toBeUndefined();
  expect(observe(5.8, 10, false)?.operation).toMatchObject({
    kind: "equip",
    item: "stone_sword",
  });
  expect(observe(5.6, 180)).toEqual({ wait: 180 });
  expect(observe(4.7, 540)).toEqual({ wait: 180 });
  expect(observe(4.0, 900)).toEqual({ wait: 180 });
  expect(observe(4.0, 1800)).toBeUndefined();
  expect(observe(4.0, 8000)).toBeUndefined();
  expect(observe(2.8, 8100)).toBeUndefined();
  expect(observe(6.1, 8200)).toBeUndefined();
});

it("tracks the interrupted contact only while a retreat keeps opening the gap", () => {
  const v = view([enemy("creeper", 4)]);
  expect(travelContact(v, "Other")(2, "creeper", 4, -4)).toBe(true);
  const leaving = travelContact(v, "Other", 2);
  expect(leaving(2, "creeper", 4, -4)).toBe(false);
  expect(leaving(2, "creeper", 5, 0)).toBe(false);
  expect(leaving(2, "creeper", 4.7, -1)).toBe(true);
  expect(leaving(2, "creeper", 5, 1)).toBe(true);
  expect(leaving(3, "creeper", 5, -1)).toBe(true);
  expect(leaving(2, "creeper", 5)).toBe(true);
  expect(travelContact(view([]), "Other", 2)(2, "creeper", 4, -4)).toBe(true);
});

describe("work on the sheltered side of a wall", () => {
  const v = view([]);
  const origin = { x: 9, y: 70, z: 0.5 };
  function ground(side: number, material = "oak_planks", hole = false) {
    return {
      ...floor,
      cell: (p: { x: number; y: number; z: number }) =>
        p.y === 69
          ? hole && p.z === -1
            ? "magma_block"
            : "stone"
          : p.x === 3 * side && p.z >= -4 && p.z <= 1
            ? material
            : "air",
    };
  }
  it.each([-1, 1])("allows covered work, not another exit (%s)", (side) => {
    const from = { ...origin, x: 9 * side };
    const permits = screenedWork(v, ground(side), from);
    expect(permits?.({ x: 0.5, y: 70, z: -2.5 })).toBe(true);
    expect(permits?.({ x: 0.5, y: 70, z: 4.5 })).toBe(false);
    expect(permits?.({ x: 0.5, y: 70, z: -5.5 })).toBe(false);
    expect(permits?.({ x: 4 * side + 0.5, y: 70, z: 0.5 })).toBe(false);
  });
  it("does not assume shelter in open terrain or allow crossing a hazard", () => {
    expect(
      screenedWork(
        v,
        ground(1, "stone", true),
        origin,
      )?.({ x: 0.5, y: 70, z: -2.5 }),
    ).toBe(false);
    expect(screenedWork(v, ground(1, "air"), origin)).toBeUndefined();
    expect(screenedWork(v, ground(1), { ...origin, y: 75 })).toBeUndefined();
    expect(screenedWork(v, ground(-1), origin)).toBeUndefined();
  });
});
