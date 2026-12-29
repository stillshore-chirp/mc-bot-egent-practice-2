import { globSync } from "node:fs";
import { expect, it } from "vitest";
import { selectTests } from "../../scripts/selected-tests.js";

it("includes transitive consumers, regressions and newly discovered tests", () => {
  for (const [file, target] of [
    ["src/dashboard/decisions.ts", "dashboard-decisions"],
    ["src/minecraft/connection-manager.ts", "companion-connection"],
    ["src/control/quarry.ts", "homestead"],
    ["tests/unit/selected-tests.test.ts", "selected-tests"],
  ] as const) {
    const result = selectTests([file]);
    expect(result.full, file).toBe(false);
    expect(result.tests).toContain("tests/unit/" + target + ".test.ts");
    expect(result.tests).not.toContain("tests/unit/behavior-proof.test.ts");
  }
});
it("widens even mixed changes on unknown, shared, deleted or security inputs", () => {
  for (const path of [
    "src/player/store.ts",
    "src/control/room.ts",
    "src/player/stop-command.ts",
    "new.xyz",
    "package-lock.json",
    "src/dashboard/deleted.ts",
    "tests/unit/control-room-deleted.test.ts",
  ]) {
    const result = selectTests(["src/dashboard/decisions.ts", path]);
    expect(result.full).toBe(true);
    expect(result.tests).toContain("tests/unit/companion-runtime.test.ts");
  }
});

it("tracks helpers, including all runtime suites using one fixture", () => {
  const result = selectTests(["tests/unit/runtime-fixture.ts"]);
  expect(result.full).toBe(false);
  expect(result.tests).toEqual(
    expect.arrayContaining(
      [
        "companion-runtime",
        "runtime-recovery",
        "runtime-fieldwork",
        "runtime-upkeep",
      ].map((name) => "tests/unit/" + name + ".test.ts"),
    ),
  );
  expect(result).toHaveProperty(
    "inputs",
    expect.arrayContaining([
      "src/player/runtime.ts",
      "tests/unit/runtime-fixture.ts",
    ]),
  );
});

it("includes source-reading regressions and all their file inputs for cache invalidation", () => {
  const display = selectTests(["src/dashboard/decisions.ts"]);
  expect(display.tests).not.toContain("tests/unit/node-version.test.ts");
  expect(display).not.toHaveProperty(
    "inputs",
    expect.arrayContaining(["src/index.ts"]),
  );
  const inspected = [
    "src/control/yard.ts",
    "src/control/storehouse.ts",
    "src/control/prospect.ts",
    "src/minecraft/timber.ts",
  ];
  for (const path of inspected) {
    const selection = selectTests([path]);
    expect(selection.full, path).toBe(false);
    expect(selection.tests).toContain("tests/unit/behavior-scenes.test.ts");
    expect(selection).toHaveProperty(
      "inputs",
      expect.arrayContaining(inspected),
    );
  }
});

it("checks the architecture guide even alongside an unrelated local edit", () => {
  const file = "src/dashboard/creatures.ts";
  const guide = "tests/unit/architecture-docs.test.ts";
  const matrix = "tests/unit/companion-dashboard.test.ts";
  expect(selectTests([file]).tests).not.toContain(guide);
  for (const doc of ["README.md", "docs/architecture.md"]) {
    const plan = selectTests([file, doc]);
    expect(plan.full).toBe(false);
    expect(plan.tests).toContain(guide);
    if (doc === "docs/architecture.md") expect(plan.tests).toContain(matrix);
  }
});

it("keeps split room regressions for production edits and isolates individual tests", () => {
  const room = globSync("tests/unit/control-room{,-*}.test.ts").sort();
  const fixture = "tests/unit/control-room-fixture.ts";
  expect(room).toContain("tests/unit/control-room.test.ts");
  expect(room.length).toBeGreaterThan(1);
  const sharedPlan = selectTests([fixture]);
  expect(sharedPlan.full).toBe(false);
  expect(sharedPlan.tests).toEqual(expect.arrayContaining(room));
  const local = room.find((f) => f.startsWith("tests/unit/control-room-"));
  if (!local) throw new Error("Missing room regression");
  expect(selectTests([local]).tests).toEqual([local]);
  for (const source of ["src/control/quarry.ts", "src/minecraft/timber.ts"]) {
    const plan = selectTests([source]);
    expect(plan.full).toBe(false);
    expect(plan.tests).toEqual(expect.arrayContaining(room));
  }
});
