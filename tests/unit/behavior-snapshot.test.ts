import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import {
  freezeInputs,
  fingerprint,
  reportPath,
} from "../../scripts/behavior-proof.js";
it("freezes only input files and detects a changed copy without touching the source", () => {
  const parent = mkdtempSync(join(tmpdir(), "paper-test-"));
  try {
    const { initial, root, dispose } = freezeInputs(parent);
    expect(existsSync(join(root, reportPath))).toBe(false);
    expect(existsSync(join(root, ".env"))).toBe(false);
    expect(fingerprint("full", root)).toBe(initial);
    appendFileSync(join(root, "tests/e2e/ordeal.ts"), "\n// drift\n");
    expect(fingerprint("full", root)).not.toBe(initial);
    expect(fingerprint()).toBe(initial);
    dispose();
    expect(existsSync(root)).toBe(false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
