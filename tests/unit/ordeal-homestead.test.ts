import { expect, it } from "vitest";
import { homesteadOreProblem, homesteadVein } from "../e2e/ordeal.js";

it("accepts a distant view of the target seam, with no starting iron", () => {
  const vein = Array.from({ length: 12 }, (_, i) => ({
    x: 40,
    y: 70,
    z: i - 6,
  }));
  expect(homesteadOreProblem(0, [])).toBeUndefined();
  expect(homesteadOreProblem(0, vein)).toBeUndefined();
  expect(homesteadOreProblem(1, vein)).toBe("homestead-carried-iron");
  expect(homesteadVein({ x: 40, y: 72, z: 6 })).toBe(true);
});

it.each([
  [11, 71, 0],
  [39, 70, 0],
  [40, 69, 0],
  [40, 73, 0],
  [40, 70, -7],
  [40, 70, 7],
])("rejects stray ore at %i %i %i in setup and extraction", (x, y, z) => {
  const stray = { x, y, z };
  expect(homesteadOreProblem(0, [{ x: 40, y: 70, z: 0 }, stray])).toBe(
    "homestead-stray-ore",
  );
  expect(homesteadVein(stray)).toBe(false);
});
