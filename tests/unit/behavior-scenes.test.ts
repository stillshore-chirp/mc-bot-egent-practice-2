import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { checksum, project } from "../../scripts/behavior-inputs.js";
import { choose, scenes, verifyLocal } from "../../scripts/behavior-scenes.js";
import { verifyProof, runResult } from "../../scripts/behavior-proof.js";

const keys = {
  core: "shared",
  byScene: Object.fromEntries(Object.keys(scenes).map((name) => [name, "old"])),
};
const sandBoundary = (text: string) =>
  project("src/control/yard.ts", text, "core");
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
    choose(["src/control/yard.ts"], keys, {
      ...keys,
      byScene: { ...keys.byScene, kiln: "new" },
    }).required,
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
  // No on-disk evidence is required at the development stage.
  const inputs = "1".repeat(64);
  const completed = new Date().toISOString();
  const meta = {
    environment: "2".repeat(64),
    core: inputs,
    byScene: { timber: inputs },
    revision: "a".repeat(40),
    elapsedMs: 100,
    started: new Date(Date.parse(completed) - 100).toISOString(),
  };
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
    cleanup: Object.fromEntries(
      Object.keys(runResult.shape.cleanup.shape).map((k) => [k, true]),
    ),
  };
  const record = { inputs, meta, completed, result };
  const local = () => ({ ...record, checksum: checksum(record) });
  expect(
    verifyLocal(local(), "timber", meta.environment, inputs).inputs,
  ).toEqual(inputs);
  result.evidence.localOrdeal.selected = "probe/timber";
  expect(() =>
    verifyLocal(local(), "timber", meta.environment, inputs),
  ).toThrow();
  result.evidence.localOrdeal.selected = "timber";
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
  const stale = {
    ...record,
    completed: new Date(Date.now() - 8 * 86400000).toISOString(),
    meta: {
      ...meta,
      started: new Date(Date.now() - 8 * 86400000 - 100).toISOString(),
    },
  };
  expect(() =>
    verifyLocal(
      { ...stale, checksum: checksum(stale) },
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

it("keeps the real competing scenes and escalates shared setup", () => {
  for (const [file, fn, expected] of [
    ["src/control/storehouse.ts", "storageSite", ["storage"]],
    ["src/control/prospect.ts", "rockBench", ["rock"]],
    ["src/minecraft/timber.ts", "naturalTrunk", ["kiln", "timber"]],
    ["src/control/yard.ts", "soilBanks", ["kiln", "lower", "repairs"]],
    ["tests/e2e/ordeal-kiln.ts", "kilnTrial", ["kiln"]],
    ["tests/e2e/ordeal-lower.ts", "lowerTrial", ["lower"]],
    ["tests/e2e/ordeal-rock.ts", "rockTrial", ["rock"]],
    ["tests/e2e/ordeal-rock.ts", "coverTrial", ["rock"]],
    ["tests/e2e/ordeal-gallery.ts", "bankTrial", ["rock"]],
    ["tests/e2e/ordeal-gallery.ts", "galleryTrial", ["rock"]],
    ["tests/e2e/ordeal-stairs.ts", "longStairTrial", ["rock"]],
    ["tests/e2e/ordeal-stairs.ts", "restedDescent", ["rock"]],
    ["tests/e2e/ordeal-repairs.ts", "rainyTrial", ["repairs"]],
    ["tests/e2e/ordeal-repairs.ts", "hollowTrial", ["repairs"]],
    ["tests/e2e/ordeal-storage.ts", "storageTrial", ["storage"]],
    ["tests/e2e/ordeal-storage.ts", "stockFloorTrial", ["storage"]],
    ["tests/e2e/ordeal-storage.ts", "litApproachTrial", ["storage"]],
    ["tests/e2e/ordeal-escape.ts", "chaseTrial", ["escape"]],
    ["tests/e2e/ordeal-escape.ts", "lavaTrial", ["escape"]],
    ["tests/e2e/ordeal-shared.ts", "makeRoom", ["full"]],
    ["tests/e2e/ordeal.ts", "prepareOrdeal", ["full"]],
  ] as const) {
    const source = readFileSync(file, "utf8");
    const start = source.indexOf("function " + fn + "(");
    expect(start).toBeGreaterThanOrEqual(0);
    const brace = source.indexOf("{", source.indexOf(")", start));
    const broken =
      source.slice(0, brace + 1) +
      ' throw Error("regression");' +
      source.slice(brace + 1);
    const hashes = (code: string) => ({
      core: checksum(project(file, code, "core")),
      byScene: Object.fromEntries(
        Object.keys(scenes).map((name) => [
          name,
          checksum(project(file, code, name)),
        ]),
      ),
    });
    const before = hashes(source),
      after = hashes(broken);
    expect(choose([file], before, after).required, fn).toEqual(expected);
    expect(choose([], before, after, true).required).toEqual(["full"]);
  }
});

it("requires a new continuous run when the local Paper configuration changes", () => {
  const before = { ...keys, environment: "previous" };
  const after = { ...keys, byScene: { ...keys.byScene, storage: "new" } };
  const files = ["src/control/storehouse.ts"];
  expect(choose(files, before, after, false, "previous").required).toEqual([
    "storage",
  ]);
  expect(choose(files, before, after, false, "changed").required).toEqual([
    "full",
  ]);
  expect(choose([], before, keys, false, "changed").required).toEqual(["full"]);
});
