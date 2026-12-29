import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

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

it("resolves decision sites in the provisioner and its supporting modules", () => {
  const report = execFileSync(
    "python3",
    [
      "-c",
      "from scripts.evaluation_source import decisions, provision_calls; import sys; print(decisions(provision_calls(sys.argv[1])))",
      "src/control/provision.ts",
    ],
    { encoding: "utf8" },
  );
  expect(report).toMatch(
    /^帰宅 retreat@src\/control\/provision[^:]*\.ts:\d+.*retrace@.*shelterLeg@/mu,
  );
  expect(report).toContain("ripeBerries@src/control/provision-food.ts:");
  expect(report).toMatch(/oreTier@.*provision-ore\.ts:\d+/u);
  expect(report).toContain("repairStep@src/control/provision-repair.ts:");
});

it("follows only connected value imports and re-exports once, without running them", () => {
  const root = mkdtempSync(join(tmpdir(), "provision-index-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "src/control");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "provision.ts"),
    `
    import { pick } from "./provision-pick.js";
    import type { Plan } from "./provision-types.js";
    import "./other.js";
    pick();
  `,
  );
  writeFileSync(
    join(dir, "provision-pick.ts"),
    'export { pick } from "./provision-route.js";',
  );
  writeFileSync(
    join(dir, "provision-route.ts"),
    `import "./provision-pick.js";
    export function pick() { retreat(); }
    throw 1;`,
  );
  for (const name of ["provision-types", "provision-unused", "other"])
    writeFileSync(join(dir, name + ".ts"), "execute();");
  const calls = execFileSync(
    "python3",
    [
      "-c",
      'from scripts.evaluation_source import provision_calls; import json, os, sys; os.chdir(sys.argv[1]); print(json.dumps(provision_calls("src/control/provision.ts")))',
      root,
    ],
    { encoding: "utf8" },
  );
  expect(JSON.parse(calls)).toEqual([
    ["<module>", "pick", "src/control/provision.ts:5"],
    ["pick", "retreat", "src/control/provision-route.ts:2"],
  ]);
});
