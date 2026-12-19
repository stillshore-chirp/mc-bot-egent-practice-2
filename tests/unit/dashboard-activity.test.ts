import { Script } from "node:vm";
import { expect, it } from "vitest";
import { activityModel } from "../../src/dashboard/activity.js";

const at = Date.UTC(2026, 0, 1);
const currentOperation = {
  kind: "dig",
  startedAt: new Date(at - 7500).toISOString(),
};
const step = (x: number) => ({
  operation: { kind: "dig", position: { x, y: 64, z: 2 } },
});
const plan = { purpose: "整地", steps: [step(1), step(2)] };
const goal = { title: "作業場を建てる" };
const script = new Script(activityModel + "\nactivityAt(s,at,1,results)");
function read(input: object, statuses: string[] = []) {
  return script.runInNewContext({
    at,
    s: { running: true, ...input },
    results: statuses.map((status) => ({ kind: "dig", status })),
    operationLabels: { dig: "採掘" },
    outcomeLabels: {
      successful: "確認済み",
      failed: "失敗",
      unverified: "未確認",
    },
  }) as {
    verb: string;
    target: string;
    goal: string;
    phase: string;
    intention: string;
    elapsed: string;
    judgment: string[];
    recent: string;
    route: string[][];
    progress: string;
    goalLabel: string;
  };
}

it("distinguishes a saved candidate, a dispatched step and another step of the same kind", () => {
  const saved = read({ plan, goal });
  expect(saved.verb).toBe("待機中");
  expect(saved.intention).toContain("1, 64, 2");
  const live = read({
    plan,
    goal,
    currentOperation,
    executingHead: true,
    targetName: "oak_log",
    thinking: true,
    mission: { status: "done", title: "古い作業" },
  });
  expect(live).toMatchObject({
    goal: goal.title,
    phase: plan.purpose,
    elapsed: "7秒 経過",
    verb: "オークの原木を採掘",
  });
  expect(live.target).toContain("1, 64, 2");
  expect(live.intention).toContain("2, 64, 2");
  expect(live.route.map((step) => step[1])).toEqual(["running", "upcoming"]);
  const stale = read({ plan, currentOperation, executingHead: false });
  expect(stale.target).not.toContain("64");
  expect(stale.intention).not.toContain("64");
  const interrupted = read({
    plan,
    currentOperation,
    executingHead: true,
    interrupting: true,
  });
  expect(interrupted.intention).toContain("中断");
  expect(interrupted.route).toHaveLength(1);
});

it("separates mission and field progress from raw operation success", () => {
  const mission = {
    status: "working",
    title: "橋の架設",
    phase: "橋脚",
    tries: 2,
    matched: 3,
    total: 15,
  };
  const work = { status: "active", idle: 4, phase: "原木を回収", changes: 2 };
  const good = Array<string>(3).fill("successful");
  expect(read({ goal, work, mission }, good)).toMatchObject({
    goal: mission.title,
    phase: "橋脚",
    progress: "設計一致 3 / 15",
    judgment: ["苦戦中", "2 回連続で再試行", "bad"],
  });
  expect(read({ goal, work }, good).judgment[0]).toBe("進展が停滞");
  expect(read({ goal, work: { ...work, idle: 0 } }).judgment[0]).toBe("順調");
  expect(read({ goal }, good).judgment[0]).toBe("操作は順調");
  expect(read({}, ["failed", "failed"]).judgment[0]).toBe("操作に苦戦");
  expect(read({}, ["unverified", "unverified"]).judgment[0]).toBe("判定保留");
  expect(read({}).judgment[0]).toBe("判定保留");
});

it("does not promote a saved success condition over a pending question or a live step", () => {
  const saved = {
    title: "夜の休息",
    successCondition: "入眠の確認",
    source: "self",
  };
  expect(read({ goal: saved })).toMatchObject({
    goal: saved.title,
    phase: "次の行動は未決定",
  });
  const mission = { title: "畑の整備", status: "waiting", phase: "範囲を確認" };
  expect(read({ goal: saved, mission })).toMatchObject({
    goal: mission.title,
    phase: mission.phase,
    verb: "確認待ち",
    goalLabel: "回答待ちの目標",
  });
  expect(read({ goal: saved, mission, currentOperation })).toMatchObject({
    phase: "採掘",
  });
  expect(
    read({
      goal: saved,
      mission,
      plan,
      dailyTask: { title: "生活物資の調達", phase: "在庫を確認" },
    }),
  ).toMatchObject({ goal: "生活物資の調達", phase: "在庫を確認" });
  expect(read({ goal: { ...saved, source: "owner" }, mission }).goal).toBe(
    saved.title,
  );
});

it("explains idle and paused states without presenting old work as running", () => {
  const idle = read({
    workGoal: goal,
    work: { status: "blocked", phase: "資材不足", changes: 0 },
    lastOutcome: {
      operationKind: "dig",
      status: "failed",
      observedAt: new Date(at - 61000).toISOString(),
    },
    lastReason: "no_path",
  });
  expect(idle).toMatchObject({
    verb: "待機中",
    goalLabel: "前の作業",
    goal: goal.title,
    judgment: ["作業を保留", "資材不足", "warn"],
  });
  expect(idle.recent).toContain("経路が見つからない");
  expect(idle.recent).toContain("1分1秒前");
  expect(
    read({ mission: { status: "waiting", title: "整地", phase: "範囲の承認" } })
      .verb,
  ).toBe("確認待ち");
  expect(read({ mode: "manual" }).verb).toBe("手動入力待ち");
  expect(read({ mode: "pause", currentOperation }).verb).toBe("一時停止中");
  expect(read({ thinking: true }).verb).toContain("判断中");
  expect(read({ plan, currentOperation, stopped: true })).toMatchObject({
    verb: "永続停止中",
    elapsed: "",
    intention: "再開後に再判断",
  });
});

it("shows the selected interaction as a candidate during the preparatory look", () => {
  const look = { kind: "look", target: { x: 1, y: 65, z: 2 } };
  const status = {
    currentOperation: { kind: "look", startedAt: currentOperation.startedAt },
    executingHead: true,
    plan: { steps: [{ operation: look }] },
    mission: {
      title: "施工",
      goal: "門を建築",
      status: "working",
      phase: "基礎",
      selected: step(1).operation,
    },
  };
  const a = read(status);
  expect(a.goal).toBe("門を建築");
  expect(a.intention).toContain("採掘");
  expect(a.route).toHaveLength(2);
  expect(read({ ...status, interrupting: true }).route).toHaveLength(1);
  expect(status.plan.steps).toHaveLength(1);
});
