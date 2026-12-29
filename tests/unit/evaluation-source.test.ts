import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("indexes TypeScript calls without executing the reviewed source", () => {
  const result = execFileSync(
    "python3",
    [
      "-c",
      "from scripts.evaluation_source import index; import json,sys; print(json.dumps(index(sys.stdin.read(),'.ts')))",
    ],
    {
      input: "const go = () => obj.visit();\ngo();\nthrow Error();",
      encoding: "utf8",
    },
  );
  expect(JSON.parse(result)).toEqual([
    [["go", 1, 1]],
    [
      ["go", "visit", 1],
      ["<module>", "go", 2],
      ["<module>", "Error", 3],
    ],
  ]);
});

it("resolves decision sites against the current provisioner", () => {
  const report = execFileSync(
    "python3",
    [
      "-c",
      "from scripts.evaluation_source import decisions, index; import sys; print(decisions(index(sys.stdin.read(), '.ts')[1]))",
    ],
    {
      input: readFileSync("src/control/provision.ts", "utf8"),
      encoding: "utf8",
    },
  );
  expect(report).toMatch(/^帰宅 retreat@\d+.*retrace@\d+.*shelterLeg@\d+/mu);
});
