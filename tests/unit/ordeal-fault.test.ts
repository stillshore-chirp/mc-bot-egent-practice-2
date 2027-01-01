import { LocalRcon } from "../e2e/local-rcon.js";
import { expect, it } from "vitest";
import { diagnose, readFailure } from "../e2e/ordeal-fault.js";
import { readScore, SmokeError } from "../e2e/server-checks.js";

function report(fault: unknown, code = "UNEXPECTED_FAILURE") {
  return (
    "ordeal-stage homestead-start\n" +
    JSON.stringify({ status: "incomplete", code, fault }) +
    "\n"
  );
}
it("keeps the last checkpoint separate from a compact exception diagnostic without progress output", () => {
  const e = new TypeError("private detail");
  e.stack = [
    "TypeError: private detail",
    "    at run (/other/tests/e2e/ordeal.ts:5:1)",
    "    at library (" + process.cwd() + "/node_modules/private/index.ts:7:1)",
    "    at step (" + process.cwd() + "/tests/e2e/ordeal.ts:1322:4)",
  ].join("\n");
  const d = diagnose(e);
  expect(d).toEqual({ kind: "type", sites: ["tests/e2e/ordeal.ts:1322"] });
  expect(readFailure(report(d))).toEqual(d);
});
it("does not copy exception text", () => {
  const d = diagnose(new RangeError("private detail"));
  expect(d?.kind).toBe("range");
  expect(JSON.stringify(d)).not.toContain("private");
  const message = new Error(
    "test\n    at " + process.cwd() + "/tests/e2e/ordeal.ts:1:1",
  );
  expect(diagnose(message)?.sites).toEqual([]);
  const e = new Error("RCON_TIMEOUT");
  delete e.stack;
  expect(diagnose(e)).toEqual({ kind: "rcon-timeout", sites: [] });
  expect(diagnose("unavailable")).toEqual({ kind: "other", sites: [] });
  expect(diagnose(new SmokeError("WORLD_FIXTURE_FAILED"))).toBeUndefined();
});
it("ignores success, expected failures, ambiguous JSON and arbitrary diagnostic fields", () => {
  const d = { kind: "schema", sites: [] };
  for (const bad of [
    report(d, "SERVER_READBACK_MISMATCH"),
    report(d).replace("incomplete", "pass"),
    report(d) + report(d),
    "{",
    report({ ...d, message: "private" }),
    report({ ...d, kind: "private" }),
    report({ ...d, sites: ["/outside/name.ts:1"] }),
    report({ ...d, sites: ["tests/e2e/fake-name-not-a-source.ts:5"] }),
    report({ ...d, sites: ["src/../secret.ts:1"] }),
  ])
    expect(readFailure(bad)).toBeUndefined();
});

it("finds a real TypeScript call site for a failed server read", async () => {
  const connection = new LocalRcon(0, "");
  await connection.close();
  const problem = await readScore(connection, "x", "test").catch(
    (error: unknown) => diagnose(error),
  );
  expect(readFailure(report(problem))).toEqual({
    kind: "rcon",
    sites: [
      expect.stringMatching(/^tests\/e2e\/local-rcon\.ts:\d+$/u),
      expect.stringMatching(/^tests\/e2e\/server-checks\.ts:\d+$/u),
    ],
  });
});
