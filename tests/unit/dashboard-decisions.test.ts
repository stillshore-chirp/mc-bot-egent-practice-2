import { Script } from "node:vm";
import { expect, it } from "vitest";
import { decisionModel } from "../../src/dashboard/decisions.js";
import { DecisionChecks } from "../../src/control/decision.js";

const frame = new Script(decisionModel + "\ndecisionFrame(r,pin)");
const at = 90000;
const entry = (at: number, dimension = "overworld") => ({ at, dimension });
const status = {
  running: true,
  mode: "auto",
  decisions: [
    entry(at + 1),
    entry(at, "nether"),
    entry(at - 100),
    entry(at - 400),
  ],
};
const read = (changes: object = {}, pin: object | null = null, gap = false) =>
  frame.runInNewContext({
    r: {
      at,
      gap,
      sample: {
        status: { ...status, ...changes },
        view: { dimension: "overworld" },
      },
    },
    pin,
  }) as { row: { at: number }; mode: string; rows: object[] } | null;
it("uses the observation clock, clears gaps and separates pinned decisions from actual execution", () => {
  expect(read()?.rows).toEqual([entry(at - 100), entry(at - 400)]);
  expect(
    read({ currentOperation: { kind: "move_to" } }, entry(at - 400)),
  ).toMatchObject({ mode: "操作中", row: entry(at - 400) });
  expect(read({ stopped: true }, entry(at + 1))).toMatchObject({
    mode: "停止中",
    row: entry(at - 100),
  });
  expect(read({ mode: "manual" }, entry(at - 100, "nether"))?.mode).toBe(
    "手動運転",
  );
  expect(read({}, entry(at - 400), true)).toBeNull();
  expect(read({ decisions: undefined }, entry(at - 400))).toBeNull();
});
it("counts repeated constraints without confusing different retry dates or growing without bound", () => {
  const log = new DecisionChecks();
  for (let i = 0; i < 128; i++) log.reject("修繕", "経路", at);
  log.reject("修繕", "経路", at + 1);
  for (let i = 0; i < 30; i++) log.add("試験", String(i));
  expect(log.rows).toHaveLength(24);
  expect(log.rows[0]).toMatchObject({ count: 128, until: at, blocked: true });
  expect(log.rows[1]).toMatchObject({ count: 1, until: at + 1 });
  expect(log.omitted).toBe(8);
});

it("keeps evaluations within the same second individually inspectable", () => {
  const a = entry(at - 191),
    b = entry(at - 180);
  const decisions = [b, a];
  expect(read({ decisions })?.row).toEqual(b);
  expect(read({ decisions }, a)?.row).toEqual(a);
  const format = new Script(
    decisionModel + "\n[decisionTime(a),decisionTime(b)]",
  );
  expect(
    format.runInNewContext({ a: a.at, b: b.at, clockLabel: () => "00:01:29" }),
  ).toEqual(["00:01:29.809", "00:01:29.820"]);
});

it("shows the recorded question counts without requiring a provision decision or leaking across gaps", () => {
  const display = new Script(decisionModel + "\nquestionSummary(r)");
  const sample = {
    status: { questionHealth: { stale: 2, repeated: 1, broken: 0 } },
  };
  expect(display.runInNewContext({ r: { sample } })).toBe(
    "ミッション　15分以上の回答待ち 2件 ・ 直近1時間の再質問 1件",
  );
  expect(display.runInNewContext({ r: { sample, gap: true } })).toBe("");
  expect(display.runInNewContext({ r: {} })).toBe("");
});
