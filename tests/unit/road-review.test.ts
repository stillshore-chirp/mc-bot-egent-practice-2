import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, onTestFinished, vi } from "vitest";
import { compareRoad, type RoadMap } from "../../src/control/road-review.js";
import type { Crossing } from "../../src/control/traffic.js";
import { CompanionStore } from "../../src/player/store.js";
import type { Point } from "../../src/minecraft/survey.js";

const from = { x: 0, y: 70, z: 0 },
  to = { x: 4, y: 70, z: 0 };
const walk: Crossing = {
  kind: "detour",
  last: 999,
  from,
  to,
  blocks: 64,
  ms: 16000,
  climbs: 0,
  forward: 4,
  reverse: 4,
  witness: [],
  excessMs: 8600,
};
const slope: Crossing = {
  ...walk,
  kind: "step",
  to: { x: 1, y: 71, z: 0 },
  blocks: 8,
  ms: 3550,
  climbs: 4,
};
const flat = (p: Point) => (p.y < 70 ? "stone" : "air");
function terrain(block: RoadMap["block"] = flat): RoadMap {
  return { block, reserved: () => false, forbidden: () => false };
}
const hill = terrain((p) => (p.x > 0 && p.y === 70 ? "stone" : flat(p)));
it("separates a cheaper known passage from the straight-line bound and construction", () => {
  const clear = compareRoad(walk, terrain());
  expect(clear).toMatchObject({
    direct: 4,
    present: { blocks: 4, rises: 0, drops: 0 },
    proposal: null,
    decision: "existing",
  });
  const wall = compareRoad(
    walk,
    terrain((p) => (p.x === 2 && p.z === 0 ? "bricks" : flat(p))),
  );
  expect(wall.present?.blocks).toBeCloseTo(2 + 2 * Math.SQRT2);
  expect(wall.present?.path.some((p) => p.x === 2 && p.z === 0)).toBe(false);
  expect(wall.proposal).toBeNull();
  const pond = compareRoad(
    walk,
    terrain((p) => (p.x === 2 && p.z === 0 && p.y === 69 ? "water" : flat(p))),
  );
  expect(pond.present?.blocks).toBeCloseTo(wall.present?.blocks ?? 0);
  expect(pond.proposal).toBeNull();
  const keep = compareRoad({ ...walk, blocks: 32, ms: 7430 }, terrain());
  expect(keep.decision).toBe("keep");
});
it("compares a reversible dip and a bump without putting the fiction into the world", () => {
  for (const kind of ["cut", "fill"]) {
    const map = terrain((p) =>
      p.x === 2 && p.z === 0 && p.y === (kind === "fill" ? 69 : 70)
        ? kind === "fill"
          ? "air"
          : "grass_block"
        : flat(p),
    );
    const a = compareRoad(walk, map);
    expect(a).toMatchObject({
      present: { blocks: 4, rises: 1, drops: 1 },
      proposal: { work: { kind }, route: { blocks: 4, rises: 0, drops: 0 } },
      decision: "improve",
    });
    expect(a.proposal?.netMs).toBeGreaterThan(0);
    expect(compareRoad(walk, map)).toEqual(a);
    expect(
      compareRoad(walk, { ...map, reserved: (p) => p.x === 2 }).proposal,
    ).toBeNull();
  }
});
it("charges material once and counts observed uphill and downhill directions separately", () => {
  const a = compareRoad(slope, hill);
  expect(a).toMatchObject({
    decision: "improve",
    proposal: { work: { kind: "stairs", at: from, up: slope.to }, netMs: 390 },
  });
  const reverse = compareRoad({ ...slope, from: slope.to, to: from }, hill);
  expect(reverse.proposal).toEqual({
    ...a.proposal,
    route: { blocks: 1, rises: 0, drops: 1, path: [slope.to, from] },
  });
  expect(compareRoad({ ...slope, forward: 0, reverse: 8 }, hill).decision).toBe(
    "cost",
  );
  expect(compareRoad({ ...slope, ms: 1980 }, hill).decision).toBe("cost");
  expect(
    compareRoad(
      { ...slope, forward: 1, reverse: 1, blocks: 2, ms: 887, climbs: 1 },
      hill,
    ).decision,
  ).toBe("cost");
});
it("does not price construction across a protected path, water, farms or an unusable approach", () => {
  const veto = compareRoad(slope, { ...hill, forbidden: (p) => p.x === 1 });
  expect(veto).toMatchObject({
    decision: "blocked",
    present: null,
    proposal: null,
  });
  for (const name of [
    "water",
    "chest",
    "farmland",
    "oak_planks",
    "wheat",
    "lava",
    "stone_bricks",
    "cobblestone_stairs",
  ]) {
    expect(
      compareRoad(
        slope,
        terrain((p) => (p.z === 1 && p.y === 70 ? name : hill.block(p))),
      ).proposal,
    ).toBeNull();
  }
  expect(
    compareRoad(
      slope,
      terrain((p) => (p.x === -1 && p.y === 69 ? "air" : hill.block(p))),
    ).proposal,
  ).toBeNull();
  expect(
    compareRoad(
      slope,
      terrain((p) => (p.x === 0 && p.y === 72 ? "stone" : hill.block(p))),
    ).present,
  ).toBeNull();
});
it("reports limits and unloaded terrain without asserting optimality", () => {
  expect(compareRoad(walk, terrain(), 1)).toMatchObject({
    decision: "limit",
    partial: true,
  });
  expect(
    compareRoad(
      walk,
      terrain((p) => (p.x === 2 && p.z === 0 ? null : flat(p))),
    ),
  ).toMatchObject({ decision: "unknown", partial: true });
  expect(
    compareRoad(
      walk,
      terrain(() => null),
    ),
  ).toMatchObject({ decision: "unknown", present: null });
});

it("reopens the inspection interval, requires a new walk, and reassesses the live terrain", () => {
  const dir = mkdtempSync(join(tmpdir(), "road-")),
    path = join(dir, "road.sqlite");
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const a = CompanionStore.open(path);
  const record = (s: CompanionStore, t: number, dimension = "overworld") =>
    s.traffic.record(
      {
        dimension,
        gaps: 0,
        steps: [
          [0, 70, 0, 0],
          [1, 71, 0, 500],
        ],
      },
      t,
    );
  const block = vi.fn(hill.block);
  try {
    record(a, 10);
    record(a, 20);
    expect(
      a.traffic.review("overworld", { ...hill, block }, 40)?.[0]?.decision,
    ).toBe("cost");
    block.mockClear();
    for (let t = 60; t < 120; t += 10) record(a, t);
    expect(
      a.traffic.review("overworld", { ...hill, block }, 200),
    ).toBeUndefined();
    expect(block).not.toHaveBeenCalled();
  } finally {
    a.close();
  }
  const b = CompanionStore.open(path);
  try {
    expect(b.traffic.review("overworld", hill, 45039)).toBeUndefined();
    record(b, 300, "the_nether");
    expect(b.traffic.review("the_nether", hill, 400)).toEqual([]);
    expect(b.traffic.review("overworld", hill, 45040)?.[0]).toMatchObject({
      forward: 8,
      decision: "improve",
    });
    expect(b.traffic.review("overworld", hill, 91000)).toBeUndefined();
    record(b, 92000);
    expect(b.traffic.review("overworld", terrain(), 92001)?.[0]?.decision).toBe(
      "blocked",
    );
  } finally {
    b.close();
  }
  expect(b.traffic.review("overworld", hill, 200000)).toBeUndefined();
});
