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
  ]) {
    const result = selectTests(["src/dashboard/decisions.ts", path]);
    expect(result.full).toBe(true);
    expect(result.tests).toContain("tests/unit/companion-runtime.test.ts");
  }
});
