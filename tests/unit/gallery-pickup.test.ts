import { expect, it } from "vitest";
import { roomSchema } from "../../src/control/model.js";
import { initial } from "../../src/control/outcomes.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import type { Point } from "../../src/minecraft/survey.js";

function choose(
  material: string,
  face: string,
  below = false,
  cobblestone = 32,
  alarm = true,
) {
  const home = { x: 0, y: 70, z: 0 };
  const state = roomSchema.parse({ landmarks: { home } });
  const e = initial("overworld", Date.now());
  if (alarm) e.alarm = "無収穫の調査が継続";
  e.depart = Date.now();
  e.result = "新しい岩面";
  state.experience = e;
  const c = {
    position: home,
    dimension: "overworld" as const,
    day: 1,
    tick: 500,
    food: 20,
    health: 20,
    away: true,
    rain: false,
    stock: { bread: 12, torch: 48, stone_pickaxe: 1, cobblestone },
  };
  const w = {
    context: () => c,
    recipe: () => undefined,
    safeApproach: () => true,
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: Point) => {
      const height = 70 - Math.max(0, Math.min(p.x, 32));
      if (p.y < height) return "stone";
      if (p.z === 0)
        return p.y === height && [17, 30].includes(p.x) ? "torch" : "air";
      if (p.z === 3) return face;
      return p.z > 0 && p.z < 3 ? "air" : "stone";
    },
  };
  const provision = new Provisioner();
  // Start on the second step of a confirmed horizontal passage.
  // eslint-disable-next-line @typescript-eslint/dot-notation
  const trip = provision["prospect"];
  const step = trip.plan(w, c, home, () => false, [], undefined, true, e);
  if (!step) throw Error("no landing");
  trip.recordResult(step, true);
  const branch = { origin: step.survey, dx: 0, dz: 1 };
  trip.rememberBranch(branch, true);
  e.passage = { ...branch, walked: true, walkedTo: 2, at: Date.now() };
  c.position = { ...step.survey, z: 2 };
  const pick = { name: "stone_pickaxe", count: 1, durability: 90 };
  const view = {
    dimension: c.dimension,
    perception: {
      blocks: [],
      entities: [],
      placementCandidates: [],
      nearbyDroppedItems: {
        entities: [
          {
            id: 8,
            distance: 1,
            droppedItem: { name: material, count: 1 },
            position: {
              ...c.position,
              x: c.position.x - 1,
              y: c.position.y - (below ? 1 : 0),
              dimension: c.dimension,
            },
          },
        ],
      },
    },
    self: { equipment: { hand: pick }, inventory: [pick] },
  } as unknown as PlayerBodyObservation;
  return provision.next(state, w, c, view, new Stores(), () => false)?.op;
}

it.each([
  ["diorite", "stone", "dig"],
  ["cobblestone", "air", "move_to"],
  ["diorite", "bedrock", "collect_item"],
  ["cobblestone", "bedrock", "collect_item"],
  ["raw_iron", "stone", "collect_item"],
])(
  "selects the right work with a nearby %s and %s ahead",
  (item, face, kind) => {
    expect(choose(item, face)).toMatchObject(
      kind === "collect_item"
        ? { kind, entityId: 8 }
        : { kind, position: { z: kind === "dig" ? 3 : 3.5 } },
    );
  },
);

it("does not chase stone below a broken tread", () => {
  expect(choose("cobblestone", "bedrock", true)?.kind).not.toBe("collect_item");
});

it.each([true, false])(
  "leaves surplus stone for automatic pickup after an ore find (alarm %s)",
  (alarm) => {
    expect(choose("cobblestone", "stone", false, 144, alarm)?.kind).not.toBe(
      "collect_item",
    );
    expect(choose("raw_iron", "stone", false, 144, alarm)?.kind).toBe(
      "collect_item",
    );
  },
);
