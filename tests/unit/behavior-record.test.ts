import { checksum } from "../../scripts/behavior-inputs.js";
import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import {
  reportPath,
  verifyProof,
  proof,
  runResult,
} from "../../scripts/behavior-proof.js";

it("checks historical Paper observations independently of their applicability", () => {
  const data: unknown = JSON.parse(readFileSync(reportPath, "utf8"));

  // The unmodified full anchor may be older than a narrowly scoped PR.
  // Its individual checks must still hold. Never synthesize an integrated run.
  const anchor = proof.parse(data).inputs;
  verifyProof(data, anchor);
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
    { woke: false },
    { crafted: false },
  ]) {
    const result = proof.parse(data);
    Object.assign(result.result.evidence.ordeal, edit);
    expect(() => verifyProof(result, anchor)).toThrow();
  }
  const incomplete = proof.parse(data);
  Object.assign(incomplete.result.cleanup, { temporaryWorldRemoved: false });
  expect(() => verifyProof(incomplete, anchor)).toThrow();
});

it("requires the wake observation for new records even if the checksum is valid", () => {
  const saved = proof.parse(JSON.parse(readFileSync(reportPath, "utf8")));
  const { result } = saved;
  const inputs = "a".repeat(64);
  const completed = new Date().toISOString();
  const meta = {
    ...saved.meta,
    started: new Date(
      Date.parse(completed) - saved.meta.elapsedMs,
    ).toISOString(),
  };
  const verify = () => {
    const record = { inputs, completed, meta, result };
    verifyProof({ ...record, checksum: checksum(record) }, inputs);
  };
  delete result.evidence.ordeal.woke;
  expect(() => runResult.parse(result)).toThrow();
  expect(verify).toThrow();
  result.evidence.ordeal.woke = true;
  expect(verify).not.toThrow();
  Object.assign(result.evidence.ordeal, { departureBeforeRest: 7 });
  expect(verify).toThrow();
});
