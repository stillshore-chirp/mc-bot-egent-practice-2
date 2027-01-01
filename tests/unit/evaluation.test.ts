import {
  minimumObservedHealth,
  successfulRetreat,
} from "../e2e/pursuit-home.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  rmSync,
  appendFileSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { CompanionStore } from "../../src/player/store.js";
import { playerOperationSchema } from "../../src/minecraft/player-body-schema.js";
import { Run, runRoot } from "../../src/evaluation/run.js";
import { playRecording } from "../../src/evaluation/play.js";
import {
  line,
  observation,
  percentile,
  type Observation,
} from "../../src/evaluation/schema.js";
import { history, currentRecords } from "../../scripts/evaluation-history.js";
import {
  aggregate,
  publicResults,
  published,
  publish,
  readRun,
} from "../../scripts/evaluation-data.js";
import { confirmFirstLife } from "../e2e/respawn-trial.js";
import { chestCheck, trialRows } from "../e2e/evaluation.js";
import { coverage } from "../e2e/route-coverage.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "observation-tests-"));
  vi.stubEnv("COMPANION_EVAL_DIR", root);
  vi.stubEnv("COMPANION_EVAL_PLAY", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
function folders() {
  return readdirSync(runRoot()).map((k) => join(runRoot(), k));
}
function only() {
  const list = folders();
  expect(list).toHaveLength(1);
  return list[0] ?? "";
}
const row: Observation = {
  phase: "operation",
  subject: "dig",
  stage: "body_result",
  trial: 1,
  status: "unmet",
  reason: "no_path",
  values: { durationMs: 21 },
};
it("validates every published result and the reviewed cutoff, without local records", () => {
  const { book, active } = history();
  // Pin original source evidence. Later corrections must remain append-only.
  const get = (key: string) => {
    const row = book.pulls.flatMap((p) => p.records).find((r) => r.key === key);
    if (!row) throw Error("original source removed");
    return row;
  };
  expect(book.pulls.filter((r) => r.pr <= 351)).toHaveLength(154);
  expect(book.pulls[0]?.pr).toBe(2);
  expect(get("148.provider").values.after_chars).toEqual([88994]);
  expect(get("211.observation").values.before_p95_ms).toEqual([87.721]);
  expect(get("211.file").values.records_count).toEqual([50000]);
  expect(get("217.routes").values.unmet_count).toEqual([8, 14]);
  expect(get("219.terrain").values.returned_count).toEqual([8, 9]);
  expect(get("221.suite").values.passed_count).toEqual([27, 27]);
  expect(get("229.final")).toMatchObject({
    revision: "166b8cc7",
    values: { legs_count: [116, 116], median_seconds: [8.7] },
  });
  expect(
    active.filter((r) => r.key.startsWith("229.")).length,
  ).toBeGreaterThanOrEqual(4);
  expect(get("264.respawn").values.death_displays_count).toEqual([9]);
  expect(get("272.expedition").values.pick_after_items).toEqual([1]);
  expect(get("277.wheat").environment).toBe("normal");
  expect(get("277.repair-b").values.repaired_count).toEqual([17, 17]);
  expect(get("93.no-food").sources).toHaveLength(2);
  expect(active.some((r) => r.key.startsWith("97."))).toBe(false);
  expect(get("219.night").retestOf).toBe("217.night");
  expect(() => publicResults()).not.toThrow();
});
it("replaces corrected aggregates exactly once and leaves separate tests intact", () => {
  const { book, get } = history();
  const item = book.pulls.find((p) => p.pr === 229);
  if (!item) throw Error();
  const revised = {
    ...get("229.final"),
    key: "229.corrected",
    supersedes: get("229.final").key,
    values: { median_seconds: [9] as [number] },
  };
  item.records.push(revised);
  const next = currentRecords(book);
  expect(next.get("229.final").key).toBe("229.corrected");
  expect(next.active.some((r) => r.key === "229.final")).toBe(false);
  item.records.push(revised);
  expect(() => currentRecords(book)).toThrow();
});
it("preserves ordinal data, detects incomplete, corrupt and duplicate events and never overwrites concurrent runs", async () => {
  const a = Run.open("normal"),
    b = Run.open("normal");
  if (!a || !b) throw Error();
  a.record(row);
  b.record(row);
  b.record(row);
  expect(folders()).toHaveLength(2);
  expect(readRun(folders()[0] ?? "").problems).toContain("incomplete");
  await Promise.all([a.finish(true), b.finish(true)]);
  const list = folders()
    .map((folder) => ({ folder, s: readRun(folder) }))
    .sort((x, y) => x.s.rows.length - y.s.rows.length);
  expect(list[1]?.s.problems.join()).toContain("sequence");
  const file = list[0]?.folder ?? "";
  const original = readRun(file);
  expect(original.problems).toEqual([]);
  const doc = publish(original, 1);
  expect(JSON.stringify(doc)).not.toContain(original.info.id);
  expect(() => published.parse({ ...doc, credential: "test" })).toThrow();
  expect(() =>
    published.parse({
      ...doc,
      groups: [{ ...doc.groups[0], subject: "private" }],
    }),
  ).toThrow();
  expect(() =>
    published.parse({
      ...doc,
      groups: [{ ...doc.groups[0], denominator: 12 }],
    }),
  ).toThrow();
  appendFileSync(join(file, "observations.jsonl"), '{"broken":');
  const damaged = readRun(file);
  expect(damaged.problems).toContain("truncated");
  expect(damaged.rows).toHaveLength(1);
  expect(() => publish(damaged, 2)).toThrow();
});
it("collects committed rows only with no dashboard, past eviction and reopening, and keeps absent usage distinct from no calls", async () => {
  expect(playRecording({})).toBeUndefined();
  vi.stubEnv("COMPANION_EVAL_PLAY", "1");
  const play = playRecording({ model: "gpt-6-luna", effort: "medium" });
  if (!play) throw Error();
  const db = join(root, "state.sqlite");
  const store = CompanionStore.open(db, {
    maxJournalEntries: 2,
    evaluation: play.outcome,
  });
  const op = {
    operation: playerOperationSchema.parse({ kind: "look_sweep" }),
    status: "successful" as const,
    summary: "must never leak",
    operationId: "fixture-one",
  };
  expect(() => store.recordOutcome({ ...op, summary: "" })).toThrow();
  store.recordOutcome(op);
  store.recordOutcome(op);
  for (let i = 2; i <= 260; i++)
    store.recordOutcome({ ...op, operationId: "fixture-" + String(i) });
  store.close();
  play.inference("自律", "送信失敗", Date.now(), null, 1200);
  play.inference("応答", "判断", Date.now(), { input: 20, output: 0 }, 2048);
  await play.finish(true);
  const dir = only(),
    data = readRun(dir);
  expect(data.problems).toEqual([]);
  expect(data.rows.filter((r) => r.phase === "operation")).toHaveLength(260);
  expect(data.rows[0]?.values).toMatchObject({
    logsBefore: null,
    logsAfter: null,
  });
  expect(data.rows.at(-3)?.values.inputTokens).toBeNull();
  expect(data.rows.at(-2)?.values.outputTokens).toBe(0);
  expect(data.rows.at(-1)?.values.calls).toBe(2);
  expect(readFileSync(join(dir, "observations.jsonl"), "utf8")).not.toMatch(
    /must never leak|fixture-one/,
  );
  const next = playRecording({});
  if (!next) throw Error();
  const reopened = CompanionStore.open(db, { evaluation: next.outcome });
  reopened.close();
  await next.finish(true);
  const second = readRun(folders().find((f) => f !== dir) ?? "");
  expect(second.rows).toHaveLength(1);
  expect(second.rows[0]?.values.calls).toBe(0);
});
it("counts overflow, warns on failed writes and never faults the caller", async () => {
  const warn = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const r = Run.open("normal", {}, 1);
  if (!r) throw Error();
  const f = only();
  rmSync(f, { recursive: true });
  r.record(row);
  r.record(row);
  await r.finish(true);
  expect(warn).toHaveBeenCalled();
  writeFileSync(join(root, "not-a-dir"), "blocked");
  vi.stubEnv("COMPANION_EVAL_DIR", join(root, "not-a-dir"));
  expect(Run.open("normal")).toBeUndefined();
  expect(JSON.stringify(warn.mock.calls)).not.toContain(root);
});
it("separates stage failures, skipped routes, cleanup and each direction", () => {
  const routes = coverage(
    ["route-wood", "route-open"],
    new Map([["route-wood", { prepared: false, passed: false }]]),
  );
  expect(routes.map((x) => x.outcome)).toEqual(["fixture", "not-run"]);
  const cases = trialRows(
    "route-wood",
    { botConnected: false },
    { serverProcessExited: false },
    "CLEANUP_FAILED",
    routes[0],
  );
  expect(cases[0]).toMatchObject({
    stage: "fixture",
    reason: "CLEANUP_FAILED",
    values: { serverProcessExited: 0 },
  });
  const legs = trialRows(
    "amp-all",
    {
      botConnected: true,
      traversals: [{ name: "foothill", legs: [{ ms: 900, success: true }] }],
    },
    { bodyStopped: true },
    "JOURNEY_INCOMPLETE",
  );
  expect(legs.filter((r) => r.phase === "leg")).toHaveLength(116);
  expect(legs[1]).toMatchObject({
    stage: "out",
    status: "complete",
    values: { durationMs: 900 },
  });
  expect(legs[2]).toMatchObject({
    stage: "back",
    status: "not-run",
    values: { durationMs: null },
  });
  for (const l of legs) observation.parse(l);
  expect(() => line.parse({ ...row, position: [1, 2, 3] })).toThrow();
  expect(() => observation.parse({ ...row, values: { secret: 3 } })).toThrow();
});
it("does not pool legs with scenarios or impute missing samples", () => {
  const data = [8, 1, 3, 2];
  expect(percentile(data, 0.5)).toBe(2);
  expect(percentile(data, 0.95)).toBe(8);
  expect(data).toEqual([8, 1, 3, 2]);
  const groups = aggregate([
    row,
    { ...row, trial: 2, values: { durationMs: null } },
    { ...row, stage: "unknown" },
  ]);
  expect(groups).toHaveLength(2);
  expect(groups[0]?.metrics.durationMs).toMatchObject({
    n: 1,
    missing: 1,
    median: 21,
  });
  expect(groups[0]?.reasons.no_path).toBe(2);
});

it("withdraws completion if a cancelled provider replies after the recording drained", async () => {
  vi.stubEnv("COMPANION_EVAL_PLAY", "1");
  const warning = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  const recorder = playRecording({});
  if (!recorder) throw Error();
  const finish = recorder.finish(true);
  await finish;
  const original = readRun(only());
  expect(original.problems).toEqual([]);
  recorder.inference("応答", "中断", Date.now(), null, 100);
  recorder.inference("応答", "中断", Date.now(), null, 100);
  const late = readRun(only());
  expect(late.info).toMatchObject({ status: "incomplete", dropped: 2 });
  expect(late.rows).toEqual(original.rows);
  expect(late.problems).toContain("incomplete");
  expect(() => publish(late, 1)).toThrow();
  expect(warning).toHaveBeenCalled();
});

it("separates chest readback mismatch and interruption from a later cleanup failure", () => {
  const passed = { phase: "initial", bread: 7 };
  const mismatch = { phase: "partial", bread: 7 };
  const pending = { phase: "settled" };
  const unchanged = JSON.stringify([passed, mismatch]);
  expect(chestCheck(passed, true)).toBe(true);
  expect(chestCheck(mismatch, false)).toBe(false);
  const samples = trialRows(
    "chest",
    { botConnected: true, chest: [passed, mismatch] },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(samples.map((r) => r.status)).toEqual(["unmet", "complete", "unmet"]);
  expect(samples[2]?.reason).toBe("SERVER_READBACK_MISMATCH");
  expect(JSON.stringify([passed, mismatch])).toBe(unchanged);
  const aborted = trialRows(
    "chest",
    { chest: [passed, pending] },
    {},
    "UNEXPECTED_FAILURE",
  );
  expect(aborted[2]).toMatchObject({ status: "unknown", reason: "unobserved" });
  const teardown = trialRows(
    "chest",
    { chest: [passed] },
    {},
    "CLEANUP_FAILED",
  );
  expect(teardown[1]?.status).toBe("complete");
});

it("distinguishes unopened and opened gates when traversal fails", () => {
  const route = coverage(["route-wood"], new Map())[0];
  if (!route?.barriers[0]) throw Error();
  for (const openObserved of [true, false]) {
    const gate = {
      ...route.barriers[0],
      approached: true,
      crossed: false,
      openObserved,
    };
    const rows = trialRows(
      "route-wood",
      { botConnected: true },
      {},
      "JOURNEY_INCOMPLETE",
      { ...route, barriers: [gate] },
    );
    const barrier = observation.parse(rows[1]);
    expect(barrier.status).toBe("unmet");
    expect(aggregate([barrier])[0]?.metrics.openSeen?.median).toBe(
      Number(openObserved),
    );
  }
});

it("keeps a journey failure separate from its outer exit code and drops free text", () => {
  const rows = trialRows(
    "route-wood",
    { botConnected: true, journey: { failure: "project-changed" } },
    {},
    "JOURNEY_INCOMPLETE",
  );
  const [result] = aggregate(rows.map((r) => observation.parse(r)));
  expect(result).toMatchObject({
    denominator: 1,
    status: { unmet: 1 },
    reasons: { JOURNEY_INCOMPLETE: 1 },
    details: { "project-changed": 1 },
  });
  const unknown = trialRows(
    "route-wood",
    { journey: { failure: "private text omitted" } },
    {},
    "JOURNEY_INCOMPLETE",
  );
  expect(unknown[0]?.detail).toBe("other");
  expect(JSON.stringify(unknown)).not.toContain("private");
});

it("keeps unmeasured timber distinct from zero mined and does not expose work identity", () => {
  for (const [minedLogs, logs] of [
    [null, null],
    [null, 0],
    [null, 4],
    [0, 4],
    [4, null],
    [4, 0],
    [4, 4],
  ] as const) {
    const route = { config: { task: "timber" }, logs, minedLogs };
    const rows = trialRows(
      "route-wood",
      { journey: { route, workId: "private" } },
      {},
      minedLogs === 4 && logs === 4 ? undefined : "JOURNEY_INCOMPLETE",
    );
    expect(rows[0]?.values).toMatchObject({
      minedLogs,
      carriedLogs: logs,
    });
    expect(JSON.stringify(rows)).not.toContain("private");
  }
});

it.each([
  ["respawn", 3],
  ["respawn-mirror", 3],
  ["ordeal", 2],
] as const)(
  "identifies the food accounting protocol for %s",
  async (scenario, protocol) => {
    vi.stubEnv("COMPANION_SMOKE_SCENARIO", scenario);
    const run = Run.open("isolated");
    if (!run) throw Error();
    const values =
      protocol === 3 ? { storedBread: 4, carriedBread: 3, meals: 1 } : {};
    const sample = trialRows(scenario, { respawn: values }, {}, undefined)[0];
    if (!sample) throw Error();
    run.record(sample);
    await run.finish(true);
    const saved = readRun(only());
    expect(saved.info.context.protocol).toBe(protocol);
    expect(saved.rows[0]?.values).toMatchObject(values);
  },
);

it("keeps interrupted respawn measurements separate from zero and a later life", () => {
  const rows = trialRows(
    "respawn-mirror",
    {
      botConnected: true,
      respawn: {
        firstMoveMs: 0,
        safeGapMs: null,
        firstGap: 1.25,
        minHealth: 3.16,
        serverDeaths: 3,
        deaths: 3,
        respawns: 2,
        recoveredLogs: null,
        storedBread: null,
        carriedBread: null,
        resumedLife: false,
        position: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(rows[0])).toMatchObject({
    subject: "respawn-mirror",
    status: "unmet",
    values: {
      firstMoveMs: 0,
      safeGapMs: null,
      firstGap: 1.25,
      minHealth: 3.16,
      serverDeaths: 3,
      deaths: 3,
      respawns: 2,
      recoveredLogs: null,
      storedBread: null,
      carriedBread: null,
      resumedLife: 0,
    },
  });
  expect(JSON.stringify(rows)).not.toContain("private");
});

it("discards an in-flight server read if the first life ends before the reply", async () => {
  for (const interrupted of [false, true]) {
    let deaths = 1;
    const observed: number[] = [];
    const active = () => deaths === 1;
    const update = confirmFirstLife(
      active,
      () => Promise.resolve(7),
      (n) => observed.push(n),
    );
    if (interrupted) deaths++;
    // The reply resumes in the next microtask.
    await update;
    expect(observed).toEqual(interrupted ? [] : [7]);
  }
});

it("keeps missed patrol stops and unmeasured durations separate without exporting routes", () => {
  for (const holdMs of [null, 0, 2148]) {
    const complete = holdMs === 2148;
    const [row] = trialRows(
      "patrol",
      {
        botConnected: true,
        patrol: {
          patrolVisits: complete ? 2 : 0,
          patrolFinished: complete,
          blockedAttempts: Number(complete),
          patrolHeld: complete,
          holdMs,
          route: [1, 2],
          title: "private",
        },
      },
      {},
      complete ? undefined : "SERVER_READBACK_MISMATCH",
    );
    expect(observation.parse(row)).toMatchObject({
      subject: "patrol",
      status: complete ? "complete" : "unmet",
      values: {
        patrolVisits: complete ? 2 : 0,
        patrolFinished: Number(complete),
        blockedAttempts: Number(complete),
        patrolHeld: Number(complete),
        holdMs,
      },
    });
    expect(row?.values).not.toHaveProperty("route");
    expect(row?.values).not.toHaveProperty("title");
  }
});

it("retains wet contact and attack counts separately from dry survival", () => {
  for (const scenario of ["bank", "bank-air"]) {
    for (const landedMs of [null, 2188]) {
      const dryAfter = landedMs !== null;
      const bank = {
        wetContact: true,
        attacks: dryAfter ? 0 : 4,
        hits: dryAfter ? 1 : 4,
        minHealth: dryAfter ? 16 : 7,
        landedMs,
        dryAfter,
        position: "private",
      };
      const [row] = trialRows(
        scenario,
        { botConnected: true, bank },
        {},
        dryAfter ? undefined : "SERVER_READBACK_MISMATCH",
      );
      expect(observation.parse(row)).toMatchObject({
        subject: scenario,
        status: dryAfter ? "complete" : "unmet",
        values: {
          wetContact: 1,
          attacks: bank.attacks,
          hits: bank.hits,
          minHealth: bank.minHealth,
          landedMs,
          dryAfter: Number(dryAfter),
        },
      });
      expect(row?.values).not.toHaveProperty("position");
    }
  }
});

it("preserves a distant initial bed target even when the overnight trial fails", () => {
  const [row] = trialRows(
    "night-rest",
    {
      botConnected: true,
      nightRest: {
        firstBedDistance: 47,
        localSleep: false,
        occupiedReadback: false,
        beforeClearDistance: 25,
        sleepDelayMs: null,
        safeBedChoices: 2,
        location: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(row)).toMatchObject({
    subject: "night-rest",
    status: "unmet",
    values: {
      firstBedDistance: 47,
      localSleep: 0,
      occupiedReadback: 0,
      beforeClearDistance: 25,
      sleepDelayMs: null,
      safeBedChoices: 2,
    },
  });
  expect(row?.values).not.toHaveProperty("location");
});

it("retains a stationary missed night in the shelter comparison", () => {
  const [row] = trialRows(
    "sheltered-rest",
    {
      botConnected: true,
      nightRest: {
        firstBedDistance: null,
        localSleep: false,
        occupiedReadback: false,
        beforeClearDistance: 0,
        sleepDelayMs: null,
        safeBedChoices: 2,
        location: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(row)).toMatchObject({
    subject: "sheltered-rest",
    status: "unmet",
    values: {
      firstBedDistance: null,
      localSleep: 0,
      occupiedReadback: 0,
      beforeClearDistance: 0,
      sleepDelayMs: null,
      safeBedChoices: 2,
    },
  });
  expect(row?.values).not.toHaveProperty("location");
});

it("preserves a chest left open after a successful transfer", () => {
  const [row] = trialRows(
    "chest-release",
    {
      botConnected: true,
      release: {
        openedChest: true,
        helmetTransferred: true,
        inspectionClosed: false,
        helmetWorn: false,
        releaseMs: null,
        blockedDecisions: 1,
        contents: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(row)).toMatchObject({
    subject: "chest-release",
    status: "unmet",
    values: {
      openedChest: 1,
      helmetTransferred: 1,
      inspectionClosed: 0,
      helmetWorn: 0,
      releaseMs: null,
      blockedDecisions: 1,
    },
  });
  expect(row?.values).not.toHaveProperty("contents");
});

it("keeps a chase that ends outside the house even when movement succeeds", () => {
  const [row] = trialRows(
    "pursuit-home",
    {
      botConnected: true,
      pursuit: {
        enemyAdvanced: true,
        escapeMoves: 4,
        peakDistance: 51,
        escapeHomeDistance: 38,
        atHome: false,
        returnedMs: null,
        patrolFinished: false,
        minHealth: 19,
        deaths: 0,
        path: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(row)).toMatchObject({
    subject: "pursuit-home",
    status: "unmet",
    values: {
      enemyAdvanced: 1,
      escapeMoves: 4,
      peakDistance: 51,
      escapeHomeDistance: 38,
      atHome: 0,
      returnedMs: null,
      patrolFinished: 0,
      minHealth: 19,
      deaths: 0,
    },
  });
  expect(row?.values).not.toHaveProperty("path");
});

it("counts only completed pursuit escapes, including the blast response", () => {
  const move = { operation: { kind: "move_to" }, status: "successful" };
  const blast = {
    ...move,
    purpose: "クリーパーを視認して退避（視認時 5.0 ブロック）",
  };
  const pack = { ...move, purpose: "包囲・復活地点の危険から離脱" };
  expect(
    [
      move,
      blast,
      pack,
      { ...blast, status: "interrupted" },
      { ...pack, status: "failed" },
      { ...blast, operation: { kind: "look_at" } },
      { ...move, purpose: "溶岩を離れた位置と体力を再確認" },
    ].filter(successfulRetreat),
  ).toEqual([blast, pack]);
});

it("does not impute health when actions have no observation", () => {
  expect(minimumObservedHealth(null, null)).toBeNull();
  expect(minimumObservedHealth(null, undefined)).toBeNull();
  expect(
    [null, 14.5, null, 17].reduce<number | null>(minimumObservedHealth, null),
  ).toBe(14);
  expect(minimumObservedHealth(null, 0)).toBe(0);
});

it("records a failed escape even if a potion landed and the player survived", () => {
  const [row] = trialRows(
    "potion-exit",
    {
      botConnected: true,
      potion: {
        potionEffect: true,
        withdrewMs: null,
        clearOfWitch: false,
        patrolFinished: false,
        deaths: 0,
        minHealth: 8,
        effects: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(row)).toMatchObject({
    subject: "potion-exit",
    status: "unmet",
    values: {
      potionEffect: 1,
      withdrewMs: null,
      clearOfWitch: 0,
      patrolFinished: 0,
      deaths: 0,
      minHealth: 8,
    },
  });
  expect(row?.values).not.toHaveProperty("effects");
});

it("records a failed escape even if a crossbow hit and the player survived", () => {
  const [row] = trialRows(
    "bank-shots",
    {
      botConnected: true,
      bankShots: {
        actualHit: true,
        shelterMs: null,
        protectedAfter: false,
        patrolFinished: false,
        deaths: 0,
        minHealth: 8,
        effects: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(row)).toMatchObject({
    subject: "bank-shots",
    status: "unmet",
    values: {
      actualHit: 1,
      shelterMs: null,
      protectedAfter: 0,
      patrolFinished: 0,
      deaths: 0,
      minHealth: 8,
    },
  });
  expect(row?.values).not.toHaveProperty("effects");
});

it("keeps failed dawn attempts separate from sleep and equipment readback", () => {
  const [row] = trialRows(
    "dawn-rest",
    {
      botConnected: true,
      dawn: {
        localSleep: true,
        occupiedReadback: true,
        woke: true,
        fadingStorm: true,
        dawnAttempts: 2,
        dawnReady: true,
        note: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(row)).toMatchObject({
    subject: "dawn-rest",
    status: "unmet",
    values: {
      localSleep: 1,
      occupiedReadback: 1,
      woke: 1,
      fadingStorm: 1,
      dawnAttempts: 2,
      dawnReady: 1,
    },
  });
  expect(row?.values).not.toHaveProperty("note");
});

it("distinguishes a completed meal in the open from a safe recovery", () => {
  const [row] = trialRows(
    "safe-meal",
    {
      botConnected: true,
      safeMeal: {
        shotBeforeMeal: true,
        exposedMeal: true,
        coveredMeal: false,
        foodBefore: 17,
        foodAfter: 20,
        mealMs: 2500,
        minHealth: 11,
        patrolFinished: false,
        note: "private",
      },
    },
    {},
    "SERVER_READBACK_MISMATCH",
  );
  expect(observation.parse(row)).toMatchObject({
    subject: "safe-meal",
    status: "unmet",
    values: {
      shotBeforeMeal: 1,
      exposedMeal: 1,
      coveredMeal: 0,
      foodBefore: 17,
      foodAfter: 20,
      mealMs: 2500,
      minHealth: 11,
      patrolFinished: 0,
    },
  });
  expect(row?.values).not.toHaveProperty("note");
});

it("records a mattress start separately from reaching the covered floor", () => {
  for (const bedExitMs of [undefined, 930]) {
    const [row] = trialRows(
      "bed-meal",
      {
        botConnected: true,
        safeMeal: { bedStart: true, bedExitMs, shotBeforeMeal: true },
      },
      {},
      "SERVER_READBACK_MISMATCH",
    );
    expect(observation.parse(row)).toMatchObject({
      subject: "bed-meal",
      status: "unmet",
      values: { bedStart: 1, shotBeforeMeal: 1 },
    });
    expect(row?.values.bedExitMs).toBe(bedExitMs);
  }
});

it("records the exposed stop even when cover and patrol are never reached", () => {
  for (const coverMs of [null, 1089]) {
    const finished = coverMs !== null;
    const [row] = trialRows(
      "sentry",
      {
        botConnected: true,
        sentry: {
          atEdge: true,
          coverMs,
          patrolVisits: finished ? 2 : 0,
          patrolFinished: finished,
          entityId: "private",
        },
      },
      {},
      finished ? undefined : "SERVER_READBACK_MISMATCH",
    );
    expect(observation.parse(row)).toMatchObject({
      subject: "sentry",
      status: finished ? "complete" : "unmet",
      values: {
        atEdge: 1,
        coverMs,
        patrolVisits: finished ? 2 : 0,
        patrolFinished: Number(finished),
      },
    });
    expect(row?.values).not.toHaveProperty("entityId");
  }
});

it.each([
  "return-shots",
  "return-mirror",
  "return-resume",
  "return-quiet",
  "return-blocked",
  "return-clear",
])(
  "retains construction and later re-exposure as separate facts in %s",
  (scenario) => {
    const [row] = trialRows(
      scenario,
      {
        botConnected: true,
        shooterReturn: {
          healthAtReturn: 12.5,
          placements: 1,
          returnedMs: 10862,
          explorationMs: 11082,
          outsideMs: 12382,
          reexposureMs: 12382,
          reexposed: true,
          protectedAfter: false,
        },
      },
      {},
      "SERVER_READBACK_MISMATCH",
    );
    expect(observation.parse(row)).toMatchObject({
      subject: scenario,
      status: "unmet",
      values: {
        healthAtReturn: 12.5,
        placements: 1,
        returnedMs: 10862,
        explorationMs: 11082,
        outsideMs: 12382,
        reexposureMs: 12382,
        reexposed: 1,
        protectedAfter: 0,
      },
    });
  },
);
