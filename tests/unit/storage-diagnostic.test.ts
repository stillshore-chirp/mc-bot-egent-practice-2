import { expect, it } from "vitest";
import { storageStage } from "../e2e/storage-diagnostic.js";
it("distinguishes delayed storage from placement, transfer and readback without printing a decision", () => {
  const d = {
    health: 20,
    food: 20,
    op: "private",
    checks: [{ area: "private", blocked: true }],
  };
  const stage = (decision: typeof d) =>
    storageStage(0, 0, false, false, false, decision);
  expect(storageStage(0, 0, false, false, false)).toBe("no-decision");
  expect(stage(d)).toBe("before-craft");
  expect(stage({ ...d, food: 11 })).toBe("hunger");
  expect(stage({ ...d, health: 13 })).toBe("health");
  expect(stage({ ...d, checks: [{ area: "安全", blocked: true }] })).toBe(
    "unsafe",
  );
  expect(stage({ ...d, op: "" })).toBe("deferred");
  expect(stage({ ...d, op: "craft" })).toBe("craft");
  expect(storageStage(0, 0, true, false, false)).toBe("inventory");
  expect(storageStage(0, 1, true, false, false)).toBe("placement");
  expect(storageStage(0, 0, true, true, false)).toBe("registration");
  expect(storageStage(1, 0, true, true, false)).toBe("transfer");
  expect(storageStage(1, 0, true, true, true)).toBe("readback");
  expect(storageStage(2, 0, true, true, true)).toBe("duplicate");
});
