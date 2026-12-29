import { isBurialBlock } from "../../src/minecraft/player-body-observation.js";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { observeWorksite } from "../../src/minecraft/worksite.js";
import { describe, expect, it } from "vitest";
import type {
  PlayerBody,
  PlayerBodyObservation as View,
} from "../../src/minecraft/player-body.js";
import type { BodyVisibleEntity as Mob } from "../../src/minecraft/player-body-observation.js";
import type { Worksite } from "../../src/minecraft/worksite.js";
import {
  meleeEvidence,
  closingMelee,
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
  behindCover,
  patrolExit,
  screenedTurn,
  leaveScreen,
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

it("distinguishes missing armor readings, non-iron equipment and first sight at the end of an action", () => {
  const seen = view([enemy("zombie", 5)]);
  const empty = view([]);
  const compare = (before: View, after: View) =>
    meleeEvidence(
      {
        before,
        after,
        sameLife: true,
        recoveryRequired: false,
        status: "interrupted",
        operationId: "approach",
        operation: { kind: "look_sweep" },
        startedAt: "",
        completedAt: "",
      },
      "Builder",
    );
  expect(compare(empty, seen)).toEqual({
    species: "zombie",
    armor: null,
    before: null,
    after: 5,
    toOrigin: 5,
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

  it.each([-1, 1])(
    "uses a continuous sheltered start and rejects a blocked straight exit (%i)",
    (side) => {
      const witch = enemy("witch", 4, {
        position: { x: -side * 3 + 0.5, y: 70, z: 2.5, dimension: "overworld" },
      });
      const v = view([]);
      const site: Worksite = {
        ...floor,
        cell: (p) =>
          p.x === -side && p.y >= 70 && p.y <= 71
            ? "oak_planks"
            : floor.cell(p),
        bankCell: (p) => floor.cell(p),
      };
      const go = (map: Worksite) =>
        leaveScreen(v, map, witch.position, allowed);
      expect(go(site)).toMatchObject({
        kind: "move_to",
        position: { x: side * 20 + 0.5, z: 0.5 },
      });
      const open = {
        ...site,
        cell: (p: Parameters<Worksite["cell"]>[0]) => floor.cell(p),
      };
      expect(leaveScreen(v, open, witch.position, allowed, true)).toMatchObject(
        { position: { x: side * 23 + 0.5 } },
      );
      expect(go({ ...site, sheltered: () => true })).toBeUndefined();
      expect(go({ ...site, cell: (p) => floor.cell(p) })).toBeUndefined();
      expect(
        go({
          ...site,
          bankCell: (p) => (p.x === side * 9 ? null : floor.cell(p)),
        }),
      ).toBeUndefined();
      expect(
        leaveScreen(v, site, witch.position, (p) => p.x !== side * 7),
      ).toBeUndefined();
      expect(
        go({
          ...site,
          bankCell: (p) =>
            p.x === side * 15 && p.y === 69 ? "magma_block" : floor.cell(p),
        }),
      ).toMatchObject({ position: { x: side * 14 + 0.5 } });
      expect(
        leaveScreen(v, site, { ...witch.position, x: side * 2 + 0.5 }, allowed),
      ).toBeUndefined();
    },
  );

  it.each([-1, 1])(
    "can reposition behind a wall without leaving for a long trip before patrol (%i)",
    (side) => {
      const w = enemy("witch", 16, {
        position: {
          x: -side * 16 + 0.5,
          y: 70,
          z: 0.5,
          dimension: "overworld",
        },
      });
      const v = view([]);
      const map: Worksite = {
        ...floor,
        cell: (p) =>
          p.x === -side * 3 && p.z >= -5 && p.z <= 1 && p.y >= 70 && p.y <= 71
            ? "oak_planks"
            : floor.cell(p),
        bankCell: (p) => floor.cell(p),
      };
      expect(
        leaveScreen(v, map, w.position, allowed, false, true),
      ).toMatchObject({ position: { x: 0.5, z: -1.5 } });
      expect(
        leaveScreen(v, map, w.position, (p) => p.z !== -1, false, true),
      ).toBeUndefined();
      expect(
        leaveScreen(v, map, w.position, allowed, true, true),
      ).toBeUndefined();
      expect(leaveScreen(v, map, w.position, allowed)).toMatchObject({
        position: { x: side * 20 + 0.5 },
      });
    },
  );

  it("ignores only the same thrower while already moving away on a checked patrol leg", () => {
    const witch = enemy("witch", 5);
    const v = view([witch]);
    const check = travelContact(v, "Other", witch.id);
    expect(check(witch.id, "witch")).toBe(false);
    expect(check(witch.id + 1, "witch")).toBe(true);
    expect(check(witch.id, "creeper")).toBe(true);
    expect(check(witch.id, "zombie")).toBe(true);
    expect(travelContact(v, "Other")(witch.id, "witch")).toBe(true);
  });
  it.each([-1, 1])(
    "turns away around the open end of a screen on the way back to work (%i)",
    (side) => {
      const witch = enemy("witch", -4, { distance: 4 });
      const v = view([witch]);
      const point = { x: side * 5, y: 70, z: 0 };
      const screen: Worksite = {
        ...floor,
        cell: (p) =>
          p.x === side && p.z >= -4 && p.z < 2 && p.y >= 70
            ? "stone"
            : floor.cell(p),
      };
      expect(screenedTurn(v, screen, witch, point, allowed)).toMatchObject({
        position: { x: 0.5, z: 2.5 },
      });
      expect(
        screenedTurn(v, screen, witch, point, (p) => p.z !== 2),
      ).toBeUndefined();
      expect(screenedTurn(v, floor, witch, point, allowed)).toBeUndefined();
      for (const ground of [null, "magma_block", "air"]) {
        const gap: Worksite = {
          ...screen,
          cell: (p) => (p.z === 2 && p.y === 69 ? ground : screen.cell(p)),
        };
        expect(screenedTurn(v, gap, witch, point, allowed)).toBeUndefined();
      }
    },
  );
  it.each([-1, 1])(
    "can reach the screened edge of a waypoint when the centre is beyond seven blocks (%i)",
    (side) => {
      const witch = enemy("witch", -3.4, { distance: 3.4 });
      const v = view([witch]);
      const point = { x: side * 7, y: 70, z: 1 };
      const screen: Worksite = {
        ...floor,
        cell: (p) =>
          Math.hypot(p.x - 0.5, p.y - 70, p.z - 0.5) > 8
            ? null
            : p.x === side && p.z >= -2 && p.z < 4 && p.y >= 70
              ? "stone"
              : floor.cell(p),
      };
      expect(screenedTurn(v, screen, witch, point, allowed)).toMatchObject({
        position: { x: 0.5, z: 4.5 },
      });
    },
  );
  it("allows a brief lateral return when healthy but does not rush a thrower head-on", () => {
    const witch = enemy("witch", 5, {
      position: { x: 4.5, y: 70, z: 3.5, dimension: "overworld" },
    });
    const point = { x: 3, y: 70, z: 0 };
    expect(patrolExit(view([witch]), floor, witch, point, allowed)).toBe(false);
    const side = { ...witch, position: { ...witch.position, x: 3.5, z: 4.5 } };
    expect(patrolExit(view([side]), floor, side, point, allowed)).toBe(true);
    expect(patrolExit(view([side], 14), floor, side, point, allowed)).toBe(
      false,
    );
  });
  it.each([-1, 1])(
    "uses a short retreating patrol leg only over clear permitted ground (%i)",
    (side) => {
      const witch = enemy("witch", 6);
      const v = view([witch]);
      const point = { x: side * 4, y: 70, z: -1 };
      expect(patrolExit(v, floor, witch, point, allowed)).toBe(true);
      expect(patrolExit(v, floor, witch, { ...point, z: 3 }, allowed)).toBe(
        false,
      );
      expect(
        patrolExit(v, floor, witch, { ...point, x: side * 8 }, allowed),
      ).toBe(false);
      expect(patrolExit(v, floor, witch, point, (p) => p.x !== side * 2)).toBe(
        false,
      );
      for (const obstacle of [null, "magma_block", "air"]) {
        const gap = {
          ...floor,
          cell: (p: Parameters<Worksite["cell"]>[0]) =>
            p.x === side * 2 && p.y === 69 ? obstacle : floor.cell(p),
        };
        expect(patrolExit(v, gap, witch, point, allowed)).toBe(false);
      }
    },
  );

  it.each([-1, 1])(
    "widens the gap before turning for home under potion pursuit (%i)",
    (side) => {
      const mob = enemy("witch", 9 * side, { distance: 9 });
      const home = { x: 10.5, z: 0.5 };
      const run = (
        v: View,
        allowed: (p: { x: number; y: number; z: number }) => boolean,
      ) => escapeRoute(v, floor, [mob.position], allowed, [], home);
      expect(run(view([mob]), allowed)).toMatchObject({
        kind: "move_to",
        position: { z: 0.5 - 7 * side },
      });
      expect(run(view([]), allowed)).toMatchObject({
        kind: "move_to",
        position: { x: 7.5 },
      });
      expect(run(view([mob]), (p) => p.z === 0 && p.x >= 0)).toMatchObject({
        kind: "move_to",
        position: { x: 7.5 },
      });
    },
  );
  it.each([-1, 1])(
    "moves around the other end of a wall after a flanking throw (%i)",
    (side) => {
      const witch = enemy("witch", 4.25, {
        position: { x: side + 0.5, y: 70, z: -3.5, dimension: "overworld" },
      });
      const wall: Worksite = {
        ...floor,
        cell: (p) =>
          p.x === 2 * side && p.z >= -4 && p.z < 2 && p.y >= 70 && p.y <= 72
            ? "oak_planks"
            : floor.cell(p),
      };
      const op = escapeRoute(view([witch]), wall, [witch.position], allowed);
      if (op?.kind !== "move_to") throw Error("No exit");
      expect((op.position.x - 0.5) * side).toBeGreaterThan(2);
      expect(behindCover(wall, witch, op.position.x, 70, op.position.z)).toBe(
        true,
      );
      const repeat = escapeRoute(
        view([witch]),
        wall,
        [witch.position],
        allowed,
        [],
        undefined,
        undefined,
        undefined,
        false,
        false,
        undefined,
        [op.position, op.position],
      );
      if (repeat?.kind !== "move_to") throw Error("No exit away from wall");
      expect(
        Math.hypot(
          repeat.position.x - op.position.x,
          repeat.position.z - op.position.z,
        ),
      ).toBeGreaterThanOrEqual(3);
      const locked = escapeRoute(
        view([witch]),
        wall,
        [witch.position],
        (p) => p.x * side < 2,
      );
      if (locked?.kind !== "move_to") throw Error("No alternative");
      expect((locked.position.x - 0.5) * side).toBeLessThan(2);
    },
  );
  it.each([-1, 1])(
    "rounds the long side of a close wall without using unknown terrain (%i)",
    (side) => {
      const witch = enemy("witch", 2.25, {
        position: { x: side + 0.5, y: 70, z: 2.5, dimension: "overworld" },
      });
      const wall: Worksite = {
        ...floor,
        cell: (p) =>
          Math.hypot(p.x - 0.5, p.z - 0.5, p.y - 70) > 8
            ? null
            : p.x === 2 * side && p.z >= -4 && p.z < 2 && p.y >= 70 && p.y <= 72
              ? "oak_planks"
              : floor.cell(p),
      };
      const op = escapeRoute(view([witch]), wall, [witch.position], allowed);
      if (op?.kind !== "move_to") throw Error("No exit");
      expect((op.position.x - 0.5) * side).toBeGreaterThan(2);
      expect(behindCover(wall, witch, op.position.x, 70, op.position.z)).toBe(
        true,
      );
    },
  );
  it("keeps a route around the wall from a more distant turn without cutting through another mob", () => {
    const witch = enemy("witch", 7, {
      position: { x: 6.5, y: 70, z: 4.5, dimension: "overworld" },
    });
    const wall: Worksite = {
      ...floor,
      cell: (p) =>
        p.x === 6 && p.z >= -3 && p.z < 3 && p.y >= 70 && p.y <= 72
          ? "oak_planks"
          : floor.cell(p),
    };
    let gap = 0;
    const op = escapeRoute(
      view([witch]),
      wall,
      [witch.position],
      allowed,
      [],
      undefined,
      undefined,
      (n) => {
        gap = n;
      },
    );
    if (op?.kind !== "move_to") throw Error("No screen");
    expect(gap).toBe(3.5);
    expect(behindCover(wall, witch, op.position.x, 70, op.position.z)).toBe(
      true,
    );
    const crowded = escapeRoute(
      view([witch]),
      wall,
      [witch.position, { x: 7.5, z: 0.5 }],
      allowed,
    );
    expect(crowded).not.toEqual(op);
  });
  it("only treats known full height cover toward the last sighting as shelter", () => {
    const threat = enemy("witch", 10);
    for (const gap of [null, "air", "stone"]) {
      const wall: Worksite = {
        ...floor,
        cell: (p) =>
          p.z === 2 && p.x === 0 ? (p.y === 70 ? "stone" : gap) : floor.cell(p),
      };
      expect(behindCover(wall, threat, 0.5, 70, 0.5)).toBe(gap === "stone");
      expect(behindCover(wall, threat, 0.5, 70, 3.5)).toBe(false);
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
    for (const gap of [13, 14.4, 15.1, 16]) {
      const group = [enemy("spider", 9), enemy("creeper", gap)];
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
