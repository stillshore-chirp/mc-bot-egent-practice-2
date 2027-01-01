import { readFileSync } from "node:fs";
import { probeIndex } from "../../scripts/ordeal-index.js";
import { expect, it } from "vitest";
import {
  bridgeMismatch,
  routeStopFailure,
  routeFailureStage,
  diamondMismatch,
  diamondStages,
  junctionProgress,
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

it("identifies the first missing junction leg without accepting fragments or coordinate suffixes", () => {
  const path = ["3,-29", "4,-29", "3,-29", "3,-28"];
  for (const [length, name] of [
    "fork-entry",
    "fork-end",
    "fork-return",
    "fork-turn",
    "fork-complete",
  ].entries()) {
    expect(junctionProgress(path.slice(0, length))).toBe(name);
  }
  expect(junctionProgress(["13,-29", ...path.slice(1)])).toBe("fork-end");
  expect(
    junctionProgress([...path.slice(0, 2), "5,-29", ...path.slice(2)]),
  ).toBe("fork-return");
  expect(junctionProgress(["3,-29", ...path])).toBe("fork-complete");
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
  for (const junction of [true, false]) {
    const checks = { ...ok, route: false, collected: false, job: false };
    const stages = diamondStages(junction, checks);
    const prefix = junction ? "junction-" : "diamond-";
    expect(stages).toEqual(
      [
        ...(junction ? ["route-miss"] : []),
        "collected-miss",
        "sword-ok",
        "job-miss",
        "answers-ok",
        "server-ok",
      ].map((s) => prefix + s),
    );
    for (const label of stages) expect(label).toMatch(/^[a-zA-Z-]{1,24}$/u);
    expect(diamondMismatch(junction, checks)).toBe(
      junction ? "junction-route" : "diamond-collected",
    );
  }
  expect(diamondMismatch(true, { ...ok, job: false, server: false })).toBe(
    "junction-job",
  );
});

it("requires both placements even when a ceiling drop cancels the inventory change", () => {
  const landing = { held: 1, used: 1, picked: 0 };
  const crossing = { held: 1, used: 2, picked: 1 };
  const ok = { moved: true, arrived: true, floor: true };
  expect(bridgeMismatch(2, landing, crossing, ok)).toBeUndefined();
  expect(
    bridgeMismatch(2, { ...landing, held: 2, picked: 1 }, crossing, ok),
  ).toBeUndefined();
  expect(
    bridgeMismatch(2, landing, { ...crossing, picked: 0, held: 0 }, ok),
  ).toBeUndefined();
  for (const [k, stage] of [
    ["moved", "bridge-move"],
    ["arrived", "bridge-arrival"],
    ["floor", "bridge-floor"],
  ] as const)
    expect(bridgeMismatch(2, landing, crossing, { ...ok, [k]: false })).toBe(
      stage,
    );
  for (const [input, stage] of [
    [{ used: 1 }, "bridge-placed"],
    [{ picked: 2, held: 2 }, "bridge-pickup"],
    [{ picked: 0 }, "bridge-stock"],
    [{ held: 0 }, "bridge-stock"],
  ] as const)
    expect(bridgeMismatch(2, landing, { ...crossing, ...input }, ok)).toBe(
      stage,
    );
  expect(
    bridgeMismatch(
      2,
      { ...landing, picked: 1, held: 2 },
      { ...crossing, picked: 0, held: 0 },
      ok,
    ),
  ).toBe("bridge-pickup");
  expect(bridgeMismatch(2, { ...landing, held: 2 }, crossing, ok)).toBe(
    "bridge-stock",
  );
});

it("maps each registered probe to a trial and rejects missing or duplicate dispatch", () => {
  const source = readFileSync("tests/e2e/ordeal.ts", "utf8");
  const entries = probeIndex(source);
  expect([...entries.keys()].sort()).toEqual([...cases].sort());
  expect(entries.get("table-grid")).toEqual(["ordeal-workshop.ts#tableTrial"]);
  for (const name of ["potion-wall", "potion-turn"])
    expect(entries.get(name)).toEqual(["ordeal-pursuit.ts#openWallTrial"]);
  const key = '"table-grid":';
  expect(() => probeIndex(source.replace(key, '"unregistered":'))).toThrow(
    /differ/u,
  );
  expect(() => probeIndex(source.replace(key, '"diamond":'))).toThrow(
    /duplicate/u,
  );
  expect(() =>
    probeIndex(source.replace("() => tableTrial(", "() => unknownTrial(")),
  ).toThrow(/target/u);
});

it("keeps both server samples within the existing endpoint tolerance", () => {
  expect(routeStopFailure(0.5, 0)).toBeUndefined();
  expect(routeStopFailure(0, 0.5)).toBeUndefined();
  expect(routeStopFailure(0.501, 0.1)).toBe("route-late");
  expect(routeStopFailure(0.3, 0.501)).toBe("route-drift");
  expect(routeStopFailure(1, 1)).toBe("route-missed");
  expect(routeStopFailure(NaN, 0)).toBe("route-unreadable");
  expect(routeFailureStage("ordeal-stage route-late extra")).toBeUndefined();
  expect(
    routeFailureStage("ordeal-stage route-out\nordeal-stage route-drift\n"),
  ).toBe("route-drift");
});
