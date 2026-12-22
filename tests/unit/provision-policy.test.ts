import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";

import { DecisionChecks } from "../../src/control/decision.js";
import { move, type Step } from "../../src/control/planning.js";
import { food, shortages } from "../../src/control/provision-needs.js";
import { candidatePolicy } from "../../src/control/provision-policy.js";

const position = { x: 0.5, y: 64, z: 0.5 };
const now = { tick: 10500, dimension: "overworld" as const, position };
const step = move({ x: 9, y: 64, z: 0 }, "example");

it("keeps failure, prohibition, danger and return daylight in order", () => {
  const checks = new DecisionChecks();
  const failures = new Map([[JSON.stringify(step.op), 20]]);
  const unsafe = vi.fn(() => true);
  const locks: "move_to"[] = ["move_to"];
  const policy = candidatePolicy<Step>(
    { locks, zones: [] },
    now,
    unsafe,
    failures,
    checks,
  );
  expect(policy.eligible(undefined)).toBe(false);
  expect(policy.eligible(step)).toBe(false);
  expect(checks.rows[0]).toMatchObject({ area: "再試行", until: 20 });
  expect(failures.size).toBe(1);
  failures.clear();
  expect(policy.eligible(step)).toBe(false);
  expect(unsafe).not.toHaveBeenCalled();
  locks.pop();
  expect(policy.eligible(step)).toBe(false);
  unsafe.mockReturnValue(false);
  expect(policy.eligible(step)).toBe(false);
  expect(checks.rows.map((r) => r.area)).toEqual([
    "再試行",
    "操作制限",
    "移動",
    "移動",
  ]);
  expect(checks.rows[2]?.detail).toContain("危険");
  expect(checks.rows[3]?.detail).toContain("日照");
});

it("exempts rest and retracing from daylight only, including the exact range boundary", () => {
  const unsafe = vi.fn(() => false);
  const policy = candidatePolicy<Step>(
    { locks: [], zones: [] },
    now,
    unsafe,
    new Map(),
    new DecisionChecks(),
  );
  expect(policy.daylight(4)).toBe(true);
  expect(policy.daylight(4.01)).toBe(false);
  for (const exception of [{ bed: position }, { retrace: true }]) {
    const action = { ...step, ...exception };
    expect(policy.eligible(action)).toBe(true);
    unsafe.mockReturnValueOnce(true);
    expect(policy.eligible(action)).toBe(false);
  }
  const day = candidatePolicy(
    { locks: [], zones: [] },
    { ...now, tick: 10400 },
    unsafe,
    new Map(),
    new DecisionChecks(),
  );
  expect(day.daylight(19.99)).toBe(true);
  expect(day.daylight(20)).toBe(false);
});

it("counts food together and preserves separate tool and light targets without consuming stock", () => {
  const stock = Object.freeze({
    bread: 1,
    apple: 2,
    torch: 7,
    iron_pickaxe: 1,
  });
  const needs = shortages({ stock }, { self: { equipment: {} } });
  expect(needs.find((n) => n.items === food)?.count).toBe(1);
  expect(needs.find((n) => n.items.includes("torch"))?.count).toBe(1);
  expect(needs.some((n) => n.items.includes("iron_pickaxe"))).toBe(false);
});

it("keeps candidate selection independent of dispatch and result recording", () => {
  for (const file of [
    "src/control/provision.ts",
    "src/control/provision-needs.ts",
    "src/control/provision-policy.ts",
  ]) {
    const tree = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const effects: string[] = [];
    function visit(node: ts.Node, owner: string) {
      if (ts.isMethodDeclaration(node)) owner = node.name.getText(tree);
      if (ts.isCallExpression(node)) {
        const name = ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.getText(tree)
          : node.expression.getText(tree);
        if (["execute", "run", "recordResult"].includes(name))
          effects.push(owner + "." + name);
      }
      ts.forEachChild(node, (child) => visit(child, owner));
    }
    visit(tree, "module");
    expect(effects.sort()).toEqual(
      file.endsWith("/provision.ts")
        ? ["run.execute", "run.recordResult", "run.run"]
        : [],
    );
  }
});
