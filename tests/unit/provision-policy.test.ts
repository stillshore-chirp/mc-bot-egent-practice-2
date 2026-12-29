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

it("keeps failure, prohibition and danger in order even at dusk", () => {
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
  expect(policy.eligible(step)).toBe(true);
  expect(checks.rows[2]?.blocked).toBe(false);
  unsafe.mockReturnValue(false);
  expect(policy.eligible(step)).toBe(true);
  expect(checks.rows.map((r) => r.area)).toEqual([
    "再試行",
    "操作制限",
    "移動",
  ]);
  expect(checks.rows[2]?.detail).toContain("危険");
});

it.each([10400, 10500, 14000, 23000])(
  "uses the same safety checks for work, rest and return at %i",
  (tick) => {
    const unsafe = vi.fn(() => false);
    const c = { ...now, tick };
    const policy = candidatePolicy<Step>(
      { locks: [], zones: [] },
      c,
      unsafe,
      new Map(),
      new DecisionChecks(),
    );
    for (const action of [
      step,
      { ...step, bed: position },
      { ...step, retrace: true },
    ]) {
      expect(policy.eligible(action)).toBe(true);
      unsafe.mockReturnValueOnce(true);
      expect(policy.eligible(action)).toBe(true);
    }
  },
);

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
    "src/control/provision-equipment.ts",
    "src/control/provision-escape.ts",
    "src/control/provision-food.ts",
    "src/control/provision-furnace.ts",
    "src/control/provision-materials.ts",
    "src/control/provision-ore.ts",
    "src/control/provision-pickup.ts",
    "src/control/provision-probe.ts",
    "src/control/provision-recovery.ts",
    "src/control/provision-repair.ts",
    "src/control/provision-return.ts",
    "src/control/provision-storage.ts",
    "src/control/provision-timber.ts",
    "src/control/provision-workshop.ts",
    "src/control/roadwork.ts",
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
        ? ["run.execute", "run.recordResult", "run.run", "run.run"]
        : file.endsWith("/roadwork.ts")
          ? [
              "interrupt.execute",
              "interrupt.run",
              "run.execute",
              "run.execute",
              "run.execute",
              "run.run",
            ]
          : [],
    );
  }
});

import { recordWork, workRetry } from "../../src/control/provision-policy.js";
import { roomSchema } from "../../src/control/model.js";
import type { Context, World } from "../../src/control/planning.js";

it("tracks failures per goal until a relevant change, confirmed progress or expiry", () => {
  const s = roomSchema.parse({});
  const c = { ...now, stock: { oak_log: 1, stone: 0 } } as unknown as Context;
  const w: World = {
    context: () => c,
    block: () => "stone",
    recipe: () => ({
      count: 4,
      input: { oak_log: 1 },
      table: false,
      missing: 0,
    }),
  };
  const dig = { kind: "dig", position: { x: 1, y: 64, z: 1 } } as const;
  const craft = { kind: "craft", item: "oak_planks", count: 4 } as const;
  if (!step.op) throw Error();
  const targets = [dig, craft, step.op];
  for (const t of [0, 62000])
    for (const op of targets) recordWork(s, w, c, op, false, t);
  c.stock.stone = 20;
  for (const op of targets) expect(workRetry(s, w, c, op, 125000)).toBe(362000);
  c.stock.oak_log = 2;
  expect(workRetry(s, w, c, craft, 125000)).toBeUndefined();
  recordWork(s, w, c, dig, true, 130000);
  expect(workRetry(s, w, c, dig, 130100)).toBeUndefined();
  expect(workRetry(s, w, c, step.op, 362001)).toBeUndefined();
});
