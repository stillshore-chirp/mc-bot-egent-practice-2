import { describe, expect, it } from "vitest";
import type {
  PlayerBody,
  PlayerBodyObservation as View,
} from "../../src/minecraft/player-body.js";
import type { BodyVisibleEntity as Mob } from "../../src/minecraft/player-body-observation.js";
import type { Worksite } from "../../src/minecraft/worksite.js";
import {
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
describe("defense decisions during ordinary fieldwork", () => {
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
    "will not cross missing or dangerous floor (%s)",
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
