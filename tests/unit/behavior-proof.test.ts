import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import {
  fingerprint,
  reportPath,
  verifyProof,
  proof,
} from "../../scripts/behavior-proof.js";

it("requires actual server readback for this behavior implementation", () => {
  const data: unknown = JSON.parse(readFileSync(reportPath, "utf8"));
  const current = fingerprint();
  verifyProof(data, current);
  expect(() => verifyProof(data, "other")).toThrow();
  for (const edit of [
    { kilnRepair: false },
    { lowerRepair: false },
    { rockSurvey: false },
    { rainyRepair: false },
    { repairEscape: false },
    { stumpPickup: false },
    { dryTimber: false },
    { escapeTurn: false },
    { stored: 0 },
    { fixed: 8 },
    { structure: false },
    { emptyVisits: 4 },
    { beforeRestVisits: 2 },
    { torchLight: 0 },
    { torchLight: 13 },
    { intact: false },
    { acquired: 0 },
    { worn: 0 },
    { rested: false },
    { crafted: false },
  ]) {
    const result = proof.parse(data);
    Object.assign(result.result.evidence.ordeal, edit);
    expect(() => verifyProof(result, current)).toThrow();
  }
  const incomplete = proof.parse(data);
  Object.assign(incomplete.result.cleanup, { temporaryWorldRemoved: false });
  expect(() => verifyProof(incomplete, current)).toThrow();
});
