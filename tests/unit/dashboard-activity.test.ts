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
    saved: string;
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

it("keeps a saved request out of the live route and the current success condition", () => {
  const savedGoal = {
    title: "合流場所に向かう",
    successCondition: "待ち合わせ場所で合流",
  };
  const local = {
    goal: null,
    savedGoal,
    currentOperation,
    plan,
    executingHead: true,
  };
  const activity = read(local);
  expect(activity).toMatchObject({
    goal: "整地",
    goalLabel: "現在の作業",
    phase: "採掘",
    condition: undefined,
  });
  expect(activity.saved).toContain(savedGoal.title);
  expect(read({ ...local, stopped: true, plan: null })).toMatchObject({
    goal: "未設定",
    verb: "永続停止中",
  });
  expect(read({ ...local, goal: savedGoal, savedGoal: null })).toMatchObject({
    goal: savedGoal.title,
    condition: savedGoal.successCondition,
    saved: "",
  });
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

const graphScript = new Script(
  activityModel + "\ngoalDiagram(s, activityAt(s,at,1,[]), replay)",
);
interface Network {
  nodes: { label: string; parents: number[]; state: string; detail: string }[];
  live: boolean;
  current: number;
}
function diagram(status: object, replay = false): Network {
  return graphScript.runInNewContext({
    at,
    s: { running: true, ...status },
    replay,
    operationLabels: { dig: "採掘", look_sweep: "見回す" },
    outcomeLabels: {},
  }) as Network;
}
const harvest = {
  workGoal: { title: "作業場を建てる", successCondition: "建築を確認" },
  work: {
    activity: "camp",
    status: "active",
    phase: "木を探す",
    resource: "log",
    method: "search",
    needs: { walls: 7, stone: true, table: true, pick: true, wood: 16 },
  },
  currentOperation: {
    kind: "look_sweep",
    startedAt: currentOperation.startedAt,
  },
};
it("joins three needs at a single observed material and lights only the chosen method", () => {
  const { nodes, live, current } = diagram(harvest);
  expect(live).toBe(true);
  const joint = nodes.find((n) => n.label === "板材 16 枚");
  expect(joint?.parents.map((id) => nodes[id]?.label)).toEqual([
    "壁と屋根",
    "作業台",
    "採掘道具",
  ]);
  expect(
    nodes.filter((n) => n.state === "alternative").map((n) => n.label),
  ).toEqual(["拾う", "伐採する"]);
  expect(nodes[current]).toMatchObject({ state: "current", label: "見回す" });
  expect(nodes[nodes[current]?.parents[0] ?? -1]?.label).toBe("木を探す");
  for (const [id, n] of nodes.entries())
    expect(n.parents.every((p) => p >= 0 && p < id)).toBe(true);
});
it("uses a recorded objective only and updates the selected path after a new observation", () => {
  const work = {
    ...harvest.work,
    activity: "timber",
    needs: undefined,
    method: "extract",
  };
  const record = {
    work,
    workGoal: { title: "原木を4個集める" },
    currentOperation,
  };
  expect(diagram(record).nodes[0]?.label).toBe("原木を4個集める");
  const { nodes } = diagram({
    ...record,
    work: { ...work, objective: "建築資材の調達" },
  });
  expect(nodes[0]?.label).toBe("建築資材の調達");
  expect(nodes.at(-1)?.label).toBe("原木を切る");
  expect(nodes.find((n) => n.label === "伐採する")?.state).toBe("path");
  expect(nodes.find((n) => n.label === "木を探す")?.state).toBe("alternative");
});
it("never pulses a saved candidate, interruption, replay, pause or expired job", () => {
  for (const state of [
    { plan },
    { ...harvest, mode: "pause" },
    { ...harvest, stopped: true },
    { ...harvest, interrupting: true },
    { ...harvest, currentOperation: null },
  ]) {
    const g = diagram(state);
    expect(g.live).toBe(false);
    expect(
      g.nodes.some((n) => n.state === "path" || n.state === "current"),
    ).toBe(false);
  }
  const replay = diagram(harvest, true);
  expect(replay.live).toBe(false);
  expect(replay.nodes).toEqual(diagram(harvest).nodes);
  const diverted = diagram({ ...harvest, workInterrupted: true });
  expect(diverted.nodes.find((n) => n.label === "木を探す")?.state).toBe(
    "paused",
  );
  expect(diverted.nodes[0]?.state).not.toBe("path");
  const newer = diagram({
    ...harvest,
    work: { ...harvest.work, status: "complete" },
    goal: { title: "次の作業" },
  });
  expect(newer.nodes[0]?.label).toBe("次の作業");
  expect(newer.nodes.some((n) => n.label === "木を探す")).toBe(false);
});
it("links only related missions, preserves waiting branches and lights selected prerequisites", () => {
  const mission = {
    title: "播種",
    goal: "畑作り",
    status: "working",
    parentTitle: "畑作り",
    phase: "農地を検査",
    family: [
      { title: "区画整理", status: "done" },
      { title: "拡張", status: "waiting" },
    ],
    cultivation: {
      stage: "grow",
      finish: "harvest",
      sown: 4,
      count: 4,
      harvested: 0,
    },
  };
  const { nodes } = diagram({ mission, currentOperation });
  expect(nodes.find((n) => n.label === "区画整理")).toMatchObject({
    parents: [0],
    state: "done",
  });
  expect(nodes.find((n) => n.label === "拡張")?.state).toBe("waiting");
  expect(nodes.find((n) => n.label === "生育の確認")?.state).toBe("path");
  const g = diagram({
    currentOperation,
    dailyTask: {
      title: "生活物資の調達",
      phase: "露出した石を採取",
      trace: {
        iron: [
          { item: "iron_pickaxe", n: 3 },
          { item: "iron_boots", n: 4 },
        ],
        route: ["鉄の確保", "採掘の準備", "stone_pickaxe", "cobblestone"],
      },
    },
  });
  expect(g.nodes.find((n) => n.label === "鉄の確保")?.parents).toHaveLength(2);
  expect(g.nodes.map((n) => n.label)).toContain("石のツルハシ");
});

it("connects the actual expedition branches, live pickups and final return", () => {
  const status = {
    dailyTask: { title: "ダイヤ採掘と帰宅", phase: "掘削" },
    expedition: {
      phase: "ダイヤ採掘",
      sticks: 4,
      stone: 2,
      iron: 3,
      ingots: 0,
      tool: true,
      diamond: 1,
    },
    currentOperation: { kind: "dig", startedAt: new Date(at).toISOString() },
  };
  const g = diagram(status);
  expect(
    g.nodes.filter((n) => n.parents.length === 2).length,
  ).toBeGreaterThanOrEqual(3);
  expect(g.nodes.find((n) => n.label === "ダイヤ 1 / 3")?.state).toBe("path");
  expect(g.nodes[g.current]?.label).toBe("掘削");
  expect(diagram(status, true).live).toBe(false);
  expect(diagram({ ...status, stopped: true }).live).toBe(false);
  const done = diagram({
    ...status,
    expedition: {
      ...status.expedition,
      phase: "完了",
      crafted: true,
      home: true,
    },
  });
  expect(done.nodes[done.current]?.state).toBe("done");
  expect(done.live).toBe(false);
});

it("preserves the supply route without claiming a live action while wheat grows", () => {
  const g = diagram({
    dailyTask: { title: "ダイヤ採掘と帰宅", phase: "小麦の生育待ち" },
    expedition: {
      phase: "補給",
      health: 8,
      food: 17,
      wheat: 1,
      active: true,
      sticks: 11,
      stone: 1,
      iron: 0,
      diamond: 0,
    },
    currentOperation: null,
  });
  expect(g.nodes.find((n) => n.label === "小麦 1 / 3")?.state).toBe("path");
  expect(g.nodes[g.current]?.state).toBe("waiting");
  expect(g.live).toBe(false);
});

it("connects composting and recovery to the pending diamond trip after smelting", () => {
  const g = diagram({
    dailyTask: { title: "遠征", phase: "堆肥化" },
    expedition: {
      phase: "補給",
      health: 8,
      food: 13,
      active: true,
      tool: true,
      iron: 5,
      stone: 3,
      sticks: 5,
      wheat: 2,
      greens: 21,
      meal: 1,
      composting: true,
      converting: true,
      diamond: 0,
    },
  });
  const input = g.nodes.findIndex((n) => n.label.startsWith("体力回復"));
  expect(input).toBeGreaterThan(0);
  expect(
    g.nodes.find((n) => n.label.startsWith("鉄の原石"))?.parents,
  ).not.toContain(input);
  expect(
    g.nodes.find((n) => n.label.startsWith("ダイヤ 0"))?.parents,
  ).toContain(input);
  expect(g.nodes.find((n) => n.label === "骨粉 1 個")?.state).toBe("path");
  expect(g.nodes.find((n) => n.label === "草と葉 21 個")?.state).toBe("path");
});

const idleFrame = {
  running: true,
  mode: "auto",
  mission: { title: "過去の予約", phase: "古い完了", status: "done" },
  workGoal: { title: "過去の探索" },
  work: { phase: "探索終了", status: "complete" },
  nextWakeAt: new Date(at + 164000).toISOString(),
  wakeReason: "autonomous budget check",
};
const frameScript = new Script(
  activityModel +
    "\nconst a=activityAt(s,at,0,results);({a,g:goalDiagram(s,a,replay)})",
);
function frame(s: object, results: object[], replay = false) {
  return frameScript.runInNewContext({
    s,
    at,
    results,
    replay,
    operationLabels: {
      place: "設置",
      dig: "採掘",
      look: "注視",
      look_sweep: "周囲を見回す",
      craft: "製作",
      equip: "装備",
    },
    outcomeLabels: {
      successful: "確認済み",
      failed: "失敗",
      unverified: "未確認",
      interrupted: "中断",
    },
  }) as { a: ReturnType<typeof read>; g: Network };
}
const repairResults = Array.from({ length: 4 }, (_, i) => ({
  kind: "place",
  at: at - 23000 + i * 500,
  status: "successful",
  task: { title: "拠点の修繕", phase: "地面の補修・残り" + String(10 - i) },
}));
it("keeps finished reservations and completed fieldwork out of repeated idle frames", () => {
  const results = [
    ...repairResults.flatMap((r) => [
      { kind: "look", status: "successful", at: r.at - 1 },
      r,
    ]),
    { kind: "equip", status: "successful", at: at - 21000 },
    {
      kind: "craft",
      status: "successful",
      at: at - 20500,
      task: { title: "資材調達", phase: "松明を作る" },
    },
    { kind: "look_sweep", status: "successful", at: at - 20000 },
  ];
  const { a, g } = frame(idleFrame, results);
  expect(a).toMatchObject({
    verb: "待機中",
    goal: "資材調達",
    phase: "松明を作る",
    target: "2分44秒後に自律判断の利用枠を再確認",
    intention: "再確認後に判断",
  });
  expect(g.live).toBe(false);
  expect(g.nodes).toHaveLength(3);
  expect(g.nodes[0]?.label).toContain("拠点の修繕 ・ 設置 ×4");
  expect(g.nodes.every((n) => n.state === "recorded")).toBe(true);
  expect(JSON.stringify({ a, g })).not.toMatch(/過去の|古い完了|探索終了/);
  const active = frame(
    {
      ...idleFrame,
      dailyTask: { title: "農地の拡張", phase: "耕す" },
      currentOperation,
    },
    results,
  );
  expect(active.g.live).toBe(true);
  expect(active.a.goal).toBe("農地の拡張");
  expect(frame(idleFrame, results, true).g.nodes).toEqual(g.nodes);
  expect(frame(idleFrame, results).g.nodes).toEqual(g.nodes);
});
it("shows no invented context on expiry, first sample, future results or other timers", () => {
  const unused = { ...repairResults[0], at: at - 60001 };
  const { a, g } = frame({ ...idleFrame, wakeReason: "other" }, [
    unused,
    { ...unused, at: at + 1 },
  ]);
  expect(g.nodes.map((n) => n.label)).toEqual(["待機中"]);
  expect(a.goal).toBe("未設定");
  expect(a.target).toBe("次の確認まで 2分44秒");
  expect(a.intention).toBe("未決定");
  expect(frame({ ...idleFrame, wakeReason: "other" }, []).g.nodes).toEqual(
    g.nodes,
  );
  expect(frame({ ...idleFrame, nextWakeAt: null }, []).a.target).toBe(
    "実行中の操作なし",
  );
});
it.each(["failed", "interrupted", "unverified"])(
  "shows a %s result independently from the task and its earlier successes",
  (status) => {
    const { a, g } = frame(idleFrame, [
      ...repairResults,
      { ...repairResults[3], at: at - 20000, status },
    ]);
    expect(g.nodes).toHaveLength(2);
    expect(g.nodes[1]?.label).not.toContain("確認済み");
    expect(a.judgment[0]).not.toMatch(/完了|確認済み/);
    expect(g.live).toBe(false);
  },
);
it.each(["waiting", "queued", "paused", "working"])(
  "honors a %s mission over recorded idle history",
  (status) => {
    const { a, g } = frame(
      {
        ...idleFrame,
        mode: status === "waiting" ? "queue" : "auto",
        mission: { status, title: "新しい依頼", phase: "作業の範囲" },
      },
      repairResults,
    );
    expect(a.goal).toBe("新しい依頼");
    expect(g.nodes.some((n) => n.state === "recorded")).toBe(false);
  },
);
it.each([
  { mode: "manual" },
  { mode: "pause" },
  { stopped: true },
  { thinking: true },
  { work: { status: "blocked", phase: "保留" } },
  { plan, goal },
])("never replaces a non-idle state with recorded tasks (%j)", (state) => {
  const { g } = frame({ ...idleFrame, ...state }, repairResults);
  expect(g.nodes.some((n) => n.state === "recorded")).toBe(false);
});

it("distinguishes current local blockers from the inference timer, even in replay", () => {
  const upkeep = {
    at: at - 500,
    reason: "補修用の土の採取先なし",
    needs: ["修繕候補 105", "防具"],
    dimension: "overworld",
  };
  const state = { ...idleFrame, upkeep };
  expect(frame(state, [], true).a.target).toContain(upkeep.reason);
  expect(frame(state, []).a.intention).toContain("自律判断");
  for (const t of [at - 31000, at + 1])
    expect(
      frame({ ...state, upkeep: { ...upkeep, at: t } }, []).a.target,
    ).not.toContain(upkeep.reason);
  expect(frame({ ...state, currentOperation }, []).a.target).not.toContain(
    upkeep.reason,
  );
});

it("shows the last local decision through its own budget wait and expires it on replay boundaries", () => {
  const upkeep = {
    at: at - 91000,
    reason: "畑までの安全な経路を再確認",
    needs: ["食料"],
  };
  const state = {
    ...idleFrame,
    upkeep,
    nextWakeAt: new Date(at + 89000).toISOString(),
  };
  for (const replay of [true, false]) {
    const { a, g } = frame(state, [], replay);
    expect(a.phase).toBe(upkeep.reason);
    expect(a.target).toContain("前回の判断");
    expect(a.intention).toContain("1分29秒");
    expect(g.live).toBe(false);
  }
  for (const change of [
    { stopped: true },
    { mode: "manual" },
    { currentOperation },
    { interrupting: true },
    { wakeReason: "other" },
    { nextWakeAt: new Date(at).toISOString() },
    { lastOutcome: { observedAt: new Date(at - 1000).toISOString() } },
  ])
    expect(frame({ ...state, ...change }, []).a.phase).not.toBe(upkeep.reason);
  expect(frame(idleFrame, []).a.phase).toBe("自律判断の利用枠を再確認");
});

it("keeps a saved self goal during the budget wait without hiding the local decision", () => {
  const state = {
    ...idleFrame,
    mission: { status: "cancelled" },
    goal: { title: "自給の準備", source: "self" },
    upkeep: { at: at - 16000, reason: "失敗した操作を除いて再探索" },
  };
  for (const replay of [false, true]) {
    const { a, g } = frame(state, [], replay);
    expect(a.goal).toBe(state.goal.title);
    expect(a.phase).toBe(state.upkeep.reason);
    expect(a.intention).toContain("2分44秒");
    expect(g.live).toBe(false);
  }
  for (const change of [
    { goal: { ...state.goal, source: "owner" } },
    { mode: "queue", mission: { status: "waiting", phase: "回答待ち" } },
    { currentOperation },
    { stopped: true },
  ])
    expect(frame({ ...state, ...change }, []).a.phase).not.toBe(
      state.upkeep.reason,
    );
});

it("does not present background supply questions as the current action during autonomous work", () => {
  const mission = {
    status: "waiting",
    supply: { item: "iron_ingot", count: 3 },
    title: "製錬",
    phase: "材料の確認",
  };
  for (const replay of [true, false]) {
    const { a, g } = frame({ ...idleFrame, mission }, repairResults, replay);
    expect(a.verb).not.toBe("確認待ち");
    expect(JSON.stringify(g)).not.toContain(mission.title);
    expect(
      frame({ ...idleFrame, mission, mode: "queue" }, [], replay).a.verb,
    ).toBe("確認待ち");
  }
});

it("labels inventory, equipment and ores and retains unmapped IDs", () => {
  const labels = new Script(activityModel + "\nids.map(itemLabel)");
  expect(
    labels.runInNewContext({
      ids: [
        "stone_hoe",
        "minecraft:raw_iron",
        "trapped_chest",
        "leaf_litter",
        "wildflowers",
        "iron_chestplate",
        "deepslate_diamond_ore",
        "dark_oak_log",
        "mod:custom",
        "constructor",
        null,
      ],
    }),
  ).toEqual([
    "石のクワ",
    "鉄の原石",
    "トラップチェスト",
    "落ち葉",
    "野花",
    "鉄のチェストプレート",
    "深層ダイヤモンド鉱石",
    "ダークオークの原木",
    "mod:custom",
    "constructor",
    null,
  ]);
});
