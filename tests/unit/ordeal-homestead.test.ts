import { directTorches, confirmDarkTorch } from "../e2e/ordeal-shared.js";
import { expect, it, vi } from "vitest";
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

it("verifies a successful direct placement and ignores other operations", async () => {
  const p = { x: 14, y: 71, z: -1 };
  const place = { kind: "place", item: "torch", position: p } as const;
  const points = directTorches([
    { operation: place, status: "failed" },
    { operation: { ...place, item: "stone" }, status: "successful" },
    { operation: place, status: "successful" },
  ]);
  expect(points).toEqual([p]);
  const read = vi.fn(async () => 14);
  expect(
    await confirmDarkTorch(
      new Set(["14,71,-1"]),
      points,
      async () => true,
      read,
    ),
  ).toBe(14);
  expect(read).toHaveBeenCalledWith(p);
});

it("requires a newly lit dark site, confirmed at the same coordinate", async () => {
  const p = { x: 14, y: 71, z: -1 };
  const dark = new Set(["14,71,-1"]);
  const present = vi.fn(async () => false);
  const read = vi.fn(async () => 14);
  expect(await confirmDarkTorch(dark, [], present, read)).toBe(0);
  expect(await confirmDarkTorch(dark, [{ ...p, x: 3 }, p], present, read)).toBe(
    0,
  );
  expect(present).toHaveBeenCalledExactlyOnceWith(p);
  expect(read).not.toHaveBeenCalled();
  for (const level of [0, 13, 15])
    await expect(
      confirmDarkTorch(
        dark,
        [p],
        async () => true,
        async () => level,
      ),
    ).rejects.toThrow("SERVER_READBACK_MISMATCH");
  await expect(
    confirmDarkTorch(
      dark,
      [p],
      async () => true,
      async () => {
        throw new Error("missing region");
      },
    ),
  ).rejects.toThrow("missing region");
});
