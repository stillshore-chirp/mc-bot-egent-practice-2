import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { checksum, sandBoundary } from "../../scripts/behavior-inputs.js";
import { choose, scenes, verifyLocal } from "../../scripts/behavior-scenes.js";
import { verifyProof, reportPath } from "../../scripts/behavior-proof.js";

const keys = { core: "shared", sand: "s", timber: "t" };
it("normalizes object order while detecting changed measurements", () => {
  expect(checksum({ revision: "a", environment: "b" })).toBe(
    checksum({ environment: "b", revision: "a" }),
  );
  expect(checksum([1, 2])).not.toBe(checksum([2, 1]));
  expect(checksum({ n: 1 })).not.toBe(checksum({ n: 2 }));
});

it("isolates the sand body and invalidates an unclassified site, rename or shared dependency", () => {
  const code = readFileSync("src/control/yard.ts", "utf8");
  const core = sandBoundary(code);
  expect(core).not.toEqual(code);
  const local = code.replace(
    'w.block(p) !== "sand"',
    'w.block(p) !== "sandstone"',
  );
  const safety = code.replace("lateral <= 2", "lateral <= 3");
  expect(local).not.toEqual(code);
  expect(safety).not.toEqual(code);
  expect(sandBoundary(local)).toEqual(core);
  expect(sandBoundary(safety)).not.toEqual(core);
  expect(sandBoundary(code + "\nexport const other = 1;")).not.toEqual(core);
  expect(sandBoundary('import "unexpected";\n' + code)).not.toEqual(core);
  expect(
    choose(["src/control/yard.ts"], keys, { ...keys, sand: "new" }).required,
  ).toEqual(["kiln"]);
  expect(choose([], keys, keys).required).toEqual([]);
  for (const path of [
    "src/control/provision.ts",
    "src/control/room.ts",
    "tests/e2e/ordeal.ts",
    "package-lock.json",
    "src/control/moved.ts",
    "new.file",
    "scripts/behavior-workflow.ts",
  ]) {
    expect(choose([path], keys, keys).required).toEqual(["full"]);
  }
  expect(
    choose(["src/control/yard.ts"], keys, { ...keys, core: "new" }).required,
  ).toEqual(["full"]);
  expect(choose([], keys, keys, true).required).toEqual(["full"]);
});

it("rejects insufficient predecessor evidence, failure, teardown, stale conditions, and a local union", () => {
  const base = JSON.parse(readFileSync(reportPath, "utf8")) as {
    inputs: string;
    meta: { environment: string; elapsedMs: number };
    completed: string;
    result: { cleanup: Record<string, boolean> };
  };
  // This synthetic local case must not age with the checked-in full report.
  const { inputs, meta } = base;
  const completed = new Date().toISOString();
  Object.assign(meta, {
    started: new Date(Date.parse(completed) - meta.elapsedMs).toISOString(),
  });
  const result = {
    status: "pass",
    scope: "isolated-local-minecraft-no-provider",
    actions: ["ordeal"],
    evidence: {
      serverReady: true,
      botConnected: true,
      providerCalls: 0,
      localOrdeal: {
        selected: "timber",
        observed: { dryTimber: true, stumpPickup: true },
      },
    },
    cleanup: base.result.cleanup,
  };
  const record = { inputs, meta, completed, result };
  const local = () => ({ ...record, checksum: checksum(record) });
  expect(
    verifyLocal(local(), "timber", meta.environment, inputs).inputs,
  ).toEqual(inputs);
  expect(() =>
    verifyLocal(local(), "kiln", meta.environment, inputs),
  ).toThrow();
  expect(() => verifyLocal(local(), "timber", "other", inputs)).toThrow();
  expect(() =>
    verifyLocal(local(), "timber", meta.environment, "old"),
  ).toThrow();
  expect(() =>
    verifyLocal(
      { ...local(), checksum: "0".repeat(64) },
      "timber",
      meta.environment,
      inputs,
    ),
  ).toThrow();
  result.status = "incomplete";
  expect(() =>
    verifyLocal(local(), "timber", meta.environment, inputs),
  ).toThrow();
  result.status = "pass";
  result.cleanup.temporaryWorldRemoved = false;
  expect(() =>
    verifyLocal(local(), "timber", meta.environment, inputs),
  ).toThrow();
  result.cleanup.temporaryWorldRemoved = true;
  Reflect.deleteProperty(result.evidence.localOrdeal.observed, "dryTimber");
  expect(() =>
    verifyLocal(local(), "timber", meta.environment, inputs),
  ).toThrow();
  Object.assign(
    result.evidence.localOrdeal.observed,
    Object.fromEntries(
      Object.values(scenes)
        .flat()
        .map((key) => [key, key === "stored" ? 16 : true]),
    ),
  );
  expect(() => verifyProof(local(), inputs)).toThrow();
});
