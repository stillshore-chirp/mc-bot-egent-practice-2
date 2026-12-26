import { expect, it } from "vitest";
import { parseProbe, runProbe, cases } from "../e2e/probe-cases.js";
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
