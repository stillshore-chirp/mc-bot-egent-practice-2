import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { proof, reportPath } from "../../scripts/behavior-proof.js";
import {
  verifyRequired,
  verifySubmission,
} from "../../scripts/behavior-scenes.js";

const state = vi.hoisted<{
  base: string;
  record: string;
  inputs: Record<string, string>;
}>(() => ({
  base: "a".repeat(40),
  record: "",
  inputs: {},
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<object>()),
  execFileSync: (_: string, [command]: string[]) => {
    if (command === "merge-base") return state.base;
    if (command === "show") return state.record;
    if (command === "diff" || command === "ls-files") return "";
    throw Error("unexpected command");
  },
}));
vi.mock("../../scripts/behavior-proof.js", async (original) => ({
  ...(await original<object>()),
  fingerprint: (scope = "full") => state.inputs[scope],
}));
afterEach(() => vi.useRealTimers());

it("reports only continuous runs as pending and keeps acceptance strict", () => {
  state.record = readFileSync(reportPath, "utf8");
  const doc = proof.parse(JSON.parse(state.record));
  const at = Date.parse(doc.completed);
  vi.setSystemTime(at);
  state.inputs = { full: doc.inputs, core: doc.meta.core, ...doc.meta.byScene };
  expect(verifySubmission(state.base).reason).toBe("verified continuous run");
  vi.setSystemTime(at + 8 * 86400000);
  expect(verifySubmission(state.base)).toMatchObject({ continuous: "pending" });
  expect(() => verifyRequired(state.base)).toThrow("Stale");
  vi.setSystemTime(at);
  state.inputs.full = "changed";
  state.inputs.core = "changed";
  expect(verifySubmission(state.base)).toMatchObject({
    required: ["full"],
    continuous: "pending",
  });
  expect(() => verifyRequired(state.base, true)).toThrow("Full run required");
  state.inputs.core = doc.meta.core;
  state.inputs.kiln = "changed";
  expect(() => verifySubmission(state.base)).toThrow();
  state.record = "{}";
  expect(() => verifySubmission(state.base)).toThrow();
});
