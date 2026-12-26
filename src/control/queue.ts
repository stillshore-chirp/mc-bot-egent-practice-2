import type { RoomState, Job, Plan } from "./model.js";
import { volume } from "./model.js";
import { furnaceInputs, materialQuestion, order } from "./planning.js";
import type { command } from "./model.js";
import type { z } from "zod";
export type Change = Extract<
  z.output<typeof command>,
  { op: "arrange" | "job" }
>;
export const unfinished = (j: Job) => !["done", "cancelled"].includes(j.status);
export function recordChange(s: RoomState, text: string) {
  s.changes.unshift({ at: Date.now(), text });
  s.changes.length = Math.min(60, s.changes.length);
}
export function rememberPlan(s: RoomState, j: Job, reason: string) {
  j.reason = reason;
  recordChange(s, "#" + String(j.id) + " " + reason);
}
// IDs of jobs and questions share one monotonic sequence. A child already
// present when a question was asked is not a response to that question.
export function reconcileMaterialQuestion(s: RoomState, child: Job) {
  const input = child.intent;
  if (
    !child.parent ||
    input.kind !== "supply" ||
    !unfinished(child) ||
    child.cycles
  )
    return false;
  const parent = s.jobs.find((j) => j.id === child.parent);
  if (
    parent?.status !== "waiting" ||
    parent.dimension !== child.dimension ||
    parent.intent.kind !== "supply" ||
    parent.intent.count !== input.count
  )
    return false;
  const product = parent.intent.item;
  if (
    parent.phase !== materialQuestion(product) ||
    !(
      input.item === product ||
      furnaceInputs[product] === input.item ||
      (product === "iron_ingot" &&
        ["iron_ore", "deepslate_iron_ore"].includes(input.item))
    )
  )
    return false;
  const open = s.messages.filter(
    (m) => m.job === parent.id && m.topic === "question" && !m.resolved,
  );
  const [q] = open;
  if (
    open.length !== 1 ||
    q?.from !== "system" ||
    q.approval !== null ||
    q.proposal ||
    q.id >= child.id ||
    q.text !== parent.title + " ・ " + parent.phase
  )
    return false;
  // This only answers the sourcing question. due() still requires the child
  // to finish, then the parent has to check the physical inventory again.
  q.resolved = q.read = true;
  parent.status = "queued";
  parent.phase = "挿入した工程の完了待ち";
  parent.next = 0;
  parent.tries = 0;
  parent.skipped = [];
  delete parent.stall;
  rememberPlan(
    s,
    parent,
    "調達方法の確認を終了 ・ 工程 #" + String(child.id) + " を先に実行",
  );
  return true;
}

function validateGraph(jobs: Job[]) {
  const edges = new Map(jobs.map((j) => [j.id, new Set<number>()]));
  for (const j of jobs) {
    if (j.parent !== undefined) edges.get(j.parent)?.add(j.id);
    if (j.schedule.when === "after") edges.get(j.id)?.add(j.schedule.id);
  }
  const done = new Set<number>(),
    path = new Set<number>();
  function visit(id: number) {
    if (path.has(id)) throw Error("循環する工程");
    if (done.has(id)) return;
    path.add(id);
    for (const next of edges.get(id) ?? []) visit(next);
    path.delete(id);
    done.add(id);
  }
  for (const j of jobs) visit(j.id);
}
export function startAt(t: Plan["schedule"], c: { day: number; tick: number }) {
  return t.when === "game"
    ? c.day * 24000 + t.tick + (t.tick < c.tick ? 24000 : 0)
    : 0;
}
function describe(j: Job) {
  return (
    "#" +
    String(j.id) +
    " " +
    j.title +
    " (" +
    j.status +
    " / 優先" +
    String(j.priority) +
    (j.parent ? " / #" + String(j.parent) + "内" : "") +
    (j.schedule.when === "after"
      ? " / #" + String(j.schedule.id) + "後"
      : " / " + j.schedule.when) +
    ")"
  );
}
export function revise(
  s: RoomState,
  cmd: Change,
  c: { day: number; tick: number },
  by: string,
) {
  // Validate on copies before publishing a change. A pending Body operation holds the original object.
  const jobs = s.jobs.map((j) => ({ ...j }));
  const j = jobs.find((j) => j.id === cmd.id);
  if (!j || !unfinished(j)) throw Error("変更できない作業");
  const before = describe(j);
  const dismiss = new Set<number>();
  let reason = "";
  if (cmd.op === "job") {
    if (cmd.action === "edit") {
      j.priority = cmd.priority;
      j.deadline = cmd.deadline;
      delete j.rank;
      j.urgent = false;
      reason = "優先度・期限を更新";
    } else if (cmd.action === "pause" || cmd.action === "cancel") {
      const cancel = cmd.action === "cancel";
      if (!cancel && j.status === "waiting") throw Error("要回答");
      j.status = cancel ? "cancelled" : "paused";
      reason = cancel ? "取消" : "保留";
      if (cancel) {
        delete j.sourcingDiamond;
        delete j.miningFace;
        dismiss.add(j.id);
        while (dismiss.size < jobs.length) {
          const children = jobs.filter(
            (x) => unfinished(x) && x.parent && dismiss.has(x.parent),
          );
          if (!children.length) break;
          for (const x of children) {
            x.status = "cancelled";
            delete x.sourcingDiamond;
            delete x.miningFace;
            dismiss.add(x.id);
          }
        }
      }
    } else {
      if (j.status === "waiting") throw Error("要回答");
      j.status = "queued";
      j.urgent = cmd.action === "interrupt";
      if (j.urgent) {
        if (
          j.schedule.when === "after" &&
          !jobs.some(
            (x) =>
              j.schedule.when === "after" &&
              x.id === j.schedule.id &&
              (x.cycles || x.status === "done"),
          )
        )
          throw Error("前提作業が未完了");
        j.priority = 100;
        j.next = 0;
        j.rank = 0;
        for (const x of jobs) if (x.id !== j.id) x.urgent = false;
      }
      reason = j.urgent ? "即時割り込み" : "再開";
    }
  } else {
    const other = jobs.find((x) => x.id === cmd.other);
    switch (cmd.action) {
      case "before": {
        if (!other || other === j || !unfinished(other)) throw Error();
        const sorted = jobs.filter((x) => unfinished(x) && x !== j).sort(order);
        if (other.urgent && !j.urgent) throw Error("割込中");
        j.priority = other.priority;
        j.urgent = other.urgent;
        sorted.splice(sorted.indexOf(other), 0, j);
        sorted.forEach((x, i) => (x.rank = i + 1));
        reason = "#" + String(other.id) + "の直前へ移動";
        break;
      }
      case "insert":
        if (
          !other ||
          other === j ||
          !unfinished(other) ||
          other.dimension !== j.dimension
        )
          throw Error();
        if (other.status === "working") {
          other.status = "queued";
          other.phase = "挿入した工程の完了待ち";
        }
        j.parent = other.id;
        j.priority = Math.max(j.priority, other.priority);
        reason = "#" + String(other.id) + "へ工程を挿入";
        break;
      case "detach":
        delete j.parent;
        reason = "独立した作業へ分割";
        break;
      case "after":
      case "schedule": {
        const t =
          cmd.action === "after" && other
            ? { when: "after" as const, id: other.id }
            : cmd.schedule;
        if (
          !t ||
          (cmd.action === "after" && !other) ||
          (t.when === "after" &&
            !jobs.some((x) => x.id === t.id && x.status !== "cancelled"))
        )
          throw Error();
        j.schedule = t;
        j.start = startAt(t, c);
        j.triggered = false;
        j.next = 0;
        j.urgent = false;
        reason = "開始条件を変更";
        break;
      }
      case "replace": {
        if (!cmd.intent) throw Error();
        if (
          cmd.intent.kind === "farm" &&
          cmd.intent.store &&
          ["sow", "mature"].includes(cmd.intent.finish)
        )
          throw Error();
        const i = cmd.intent;
        if (
          i.kind === "build" &&
          !s.versions.some(
            (x) => x.id === i.version && x.dimension === j.dimension,
          )
        )
          throw Error();
        if ("a" in i && volume(i) > 4096) throw Error();
        delete j.field;
        delete j.stall;
        delete j.sourcingDiamond;
        delete j.miningFace;
        j.intent = i;
        j.title = cmd.title ?? i.kind;
        j.goal = "";
        j.phase = "変更後の現地を再確認";
        j.matched = j.cycles = j.tries = j.cursor = j.next = 0;
        j.approved = [];
        j.skipped = [];
        if (j.status !== "paused") j.status = "queued";
        dismiss.add(j.id);
        reason = "実行内容を変更";
        break;
      }
    }
  }
  validateGraph(jobs);
  jobs.forEach((x, i) => {
    const current = s.jobs[i];
    if (!current) throw Error();
    if (x.parent === undefined) delete current.parent;
    if (x.rank === undefined) delete current.rank;
    if (!x.field) delete current.field;
    if (!x.stall) delete current.stall;
    if (!x.sourcingDiamond) delete current.sourcingDiamond;
    if (x.miningFace === undefined) delete current.miningFace;
    Object.assign(current, x);
  });
  for (const m of s.messages)
    if (m.job && dismiss.has(m.job)) m.resolved = true;
  const edited = s.jobs.find((x) => x.id === j.id);
  if (!edited) throw Error();
  rememberPlan(
    s,
    edited,
    by + "・" + reason + " " + before + " → " + describe(j),
  );
  if (cmd.op === "arrange" && cmd.action === "insert")
    reconcileMaterialQuestion(s, edited);
  return reason;
}
