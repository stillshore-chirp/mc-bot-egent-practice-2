import { expect, it } from "vitest";
import { key } from "../../src/minecraft/survey.js";
import { kilnPlacementStage } from "../e2e/ordeal-kiln.js";

const sites = Array.from({ length: 5 }, (_, x) => ({
  position: { x, y: 70, z: 0 },
}));
const placements = sites.map((q) => key(q.position));

it("identifies the missing site when the final step was travel", () => {
  const partial = new Set(placements.slice(0, 4));
  partial.add(key({ x: 4, y: 71, z: 0 }));
  expect(kilnPlacementStage(sites, partial, true)).toBe(
    "kiln-limit-before-placement",
  );
  expect(kilnPlacementStage(sites, partial, false)).toBe("kiln-early-readback");
});

it("distinguishes a failed readback after placing at the last site on step 36", () => {
  expect(kilnPlacementStage(sites, new Set(placements), true)).toBe(
    "kiln-after-placement",
  );
});
