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
    const shared = fingerprint("core", root);
    const escape = fingerprint("escape", root);
    appendFileSync(join(root, "tests/e2e/ordeal-escape.ts"), "\n// drift\n");
    expect(fingerprint("full", root)).not.toBe(initial);
    expect(fingerprint("core", root)).not.toBe(shared);
    expect(fingerprint("escape", root)).not.toBe(escape);
    const changed = fingerprint("core", root);
    appendFileSync(
      join(root, "tests/e2e/ordeal-new.ts"),
      "export function newTrial() {}",
    );
    expect(fingerprint("core", root)).not.toBe(changed);
    expect(fingerprint()).toBe(initial);
    dispose();
    expect(existsSync(root)).toBe(false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
