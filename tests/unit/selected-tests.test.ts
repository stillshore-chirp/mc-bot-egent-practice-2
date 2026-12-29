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

it("keeps risk and mixed inputs broad even alongside a candidate builder", () => {
  for (const input of [
    "src/control/provision.ts",
    "src/control/provision-policy.ts",
    "src/control/provision-needs.ts",
    "src/control/provision-context.ts",
    "src/control/provision-selection.ts",
    "src/player/upkeep-observation.ts",
    "src/minecraft/body-action.ts",
    "src/player/stop-command.ts",
    "src/player/runtime.ts",
    "src/control/provision-unknown.ts",
    "scripts/selected-tests.ts",
  ]) {
    expect(
      selectTests(["src/control/provision-ore.ts", input]).full,
      input,
    ).toBe(true);
  }
});

it("keeps competition checks alongside all import consumers of local decisions", () => {
  const size = selectTests([], true).tests.length;
  for (const input of [
    "src/control/provision-ore.ts",
    "src/control/provision-food.ts",
    "src/player/meal-upkeep.ts",
    "src/player/escape-policy.ts",
    "src/player/equipment-search.ts",
  ]) {
    const result = selectTests([input]);
    if (result.full || !("required" in result)) throw new Error(input);
    expect(result.excluded).toBe(size - result.tests.length);
    expect(result.excluded).toBeGreaterThan(0);
    expect(result.required).toEqual(
      expect.arrayContaining(
        [
          "field-defense",
          "runtime-upkeep",
          "runtime-gear-interruption",
          "runtime-danger-interruption",
          "runtime-meal-interruption",
          "provision-policy",
        ].map((n) => "tests/unit/" + n + ".test.ts"),
      ),
    );
    expect(result.tests).toEqual(expect.arrayContaining(result.required));
    expect(result.inputs).toContain(input);
    if (input.startsWith("src/control/"))
      expect(result.tests).toEqual(
        expect.arrayContaining(
          globSync("tests/unit/control-room{,-*}.test.ts"),
        ),
      );
  }
});

it("retains the original body suite and the document checks on a mixed edit", () => {
  const plan = selectTests([
    "src/minecraft/body-pickup.ts",
    "docs/player-body.md",
  ]);
  expect(plan.full).toBe(false);
  expect(plan.tests).toContain("tests/unit/player-body.test.ts");
  expect(plan.tests).toContain("tests/unit/architecture-docs.test.ts");
  expect(plan).toHaveProperty(
    "inputs",
    expect.arrayContaining([
      "src/minecraft/body-action.ts",
      "src/minecraft/player-body.ts",
    ]),
  );
});

it("includes inspected candidate builders in the isolated policy test cache", () => {
  const plan = selectTests(["tests/unit/provision-policy.test.ts"]);
  expect(plan.tests).toEqual(["tests/unit/provision-policy.test.ts"]);
  expect(plan).toHaveProperty(
    "inputs",
    expect.arrayContaining([
      "src/control/provision-ore.ts",
      "src/control/provision-food.ts",
      "src/control/provision-recovery.ts",
    ]),
  );
});
