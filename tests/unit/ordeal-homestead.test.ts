import { expect, it } from "vitest";
import {
  observeRest,
  homesteadOreProblem,
  homesteadVein,
} from "../e2e/ordeal.js";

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

it("counts only actual sleep followed by successful work on the next day", () => {
  const sample = (
    kind: string,
    sleeping: boolean | null,
    status = "successful",
    sameLife = true,
  ) => ({
    operation: { kind },
    status,
    bodyEvidence: { sameLife, after: { sleeping } },
  });
  const state = { rested: false, woke: false };
  const dig = sample("dig", false);
  const sleep = sample("sleep", true);
  observeRest(
    state,
    [
      dig,
      sample("sleep", true, "failed"),
      sample("sleep", null),
      sample("sleep", true, "successful", false),
    ],
    false,
    true,
  );
  expect(state).toEqual({ rested: false, woke: false });
  observeRest(state, [sleep, dig], false, true);
  expect(state).toEqual({ rested: true, woke: false });
  observeRest(
    state,
    [
      sample("look", false),
      sample("dig", true),
      sample("dig", null),
      sample("dig", false, "failed"),
    ],
    true,
    true,
  );
  expect(state.woke).toBe(false);
  observeRest(state, [dig], true, true);
  expect(state.woke).toBe(true);
  observeRest(state, [dig], true, false);
  expect(state.woke).toBe(false);
});

it("does not pair work before sleep with a later sleep in the same journal window", () => {
  const state = { rested: false, woke: false };
  observeRest(
    state,
    ["place", "sleep"].map((kind) => ({
      operation: { kind },
      status: "successful",
      bodyEvidence: { sameLife: true, after: { sleeping: kind === "sleep" } },
    })),
    true,
    true,
  );
  expect(state).toEqual({ rested: true, woke: false });
});
