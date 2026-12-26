import { expect, it } from "vitest";
import {
  diamondMismatch,
  parseProbe,
  runProbe,
  cases,
} from "../e2e/probe-cases.js";
it("only repeats resettable diagnostics within a bounded server lifetime", async () => {
  for (const args of [
    ["lava", "--repeat", "2"],
    ["diamond", "--repeat", "0"],
    ["diamond", "--repeat", "9"],
    ["other"],
  ])
    expect(parseProbe(args)).toBeUndefined();
  const steps: string[] = [];
  const reset = async () => {
    steps.push("reset");
    await Promise.resolve();
  };
  const trial = async () => {
    steps.push("trial");
    return Promise.resolve(steps.length < 4);
  };
  const actions = Object.fromEntries(
    cases.map((k) => [k, trial]),
  ) as Parameters<typeof runProbe>[1];
  await expect(runProbe("probe/diamond/3", actions, reset)).rejects.toThrow();
  expect(steps).toEqual(["reset", "trial", "reset", "trial"]);
  steps.length = 0;
  await expect(runProbe("probe/diamond/2/3", actions, reset)).rejects.toThrow();
  await expect(
    runProbe("probe/diamond/2", actions, () => Promise.reject(Error("dirty"))),
  ).rejects.toThrow();
  expect(steps).toEqual([]);
});

it("distinguishes readback failures without imposing the detour on a straight tunnel", () => {
  const ok = {
    route: true,
    collected: true,
    sword: true,
    job: true,
    answers: true,
    server: true,
  };
  for (const junction of [true, false]) {
    expect(diamondMismatch(junction, ok)).toBeUndefined();
    for (const key of Object.keys(ok)) {
      const stage = diamondMismatch(junction, { ...ok, [key]: false });
      if (!junction && key === "route") expect(stage).toBeUndefined();
      else {
        expect(stage).toBe((junction ? "junction-" : "diamond-") + key);
        expect(stage).toMatch(/^[a-zA-Z-]{1,24}$/u);
      }
    }
  }
  expect(diamondMismatch(true, { ...ok, job: false, server: false })).toBe(
    "junction-job",
  );
});
