import { Run } from "../../src/evaluation/run.js";
import {
  classify,
  journeyFailure,
  stage,
  metrics,
  subject,
  type Observation,
} from "../../src/evaluation/schema.js";
import { projectInterruptions } from "./journey.js";
import { isRoute, type RouteName } from "./routes.js";
import { coverage, type TrialResult } from "./route-coverage.js";
import { courseNames, type Traversal } from "./amplified.js";
import type { SmokeCode } from "./server-checks.js";

type Data = Record<string, unknown>;
function fields(data: unknown): Data {
  return data && typeof data === "object" ? (data as Data) : {};
}
// Keep the original smoke result JSON unchanged. A sample can be collected
// before the body readback fails or is interrupted.
const verifiedChest = new WeakMap<object, boolean>();
export function chestCheck(sample: object, matched: boolean) {
  verifiedChest.set(sample, matched);
  return matched;
}

export function trialRows(
  name: string | undefined,
  evidence: unknown,
  cleanup: unknown,
  failure: SmokeCode | undefined,
  route?: ReturnType<typeof coverage>[number],
) {
  const e = fields(evidence);
  const trial = 1,
    scenario =
      subject.safeParse(
        name ??
          (process.env.COMPANION_SMOKE_FIELDWORK === "1"
            ? "fieldwork"
            : "smoke"),
      ).data ?? "invalid";
  const values = metrics(e);
  const calls = e.providerCalls;
  if (typeof calls === "number") values.calls = calls;
  for (const key of [
    "journey",
    "water",
    "mob",
    "work",
    "homestead",
    "ordeal",
    "respawn",
    "transfer",
    "room",
    "release",
    "dawn",
    "safeMeal",
    "bank",
    "nightRest",
    "pursuit",
    "potion",
    "bankShots",
    "shooterReturn",
    "sentry",
    "patrol",
    "doors",
  ])
    Object.assign(values, metrics(e[key]));
  Object.assign(values, metrics(cleanup));
  const journey = fields(e.journey);
  Object.assign(values, metrics(projectInterruptions.get(journey)));
  const path = fields(journey.route);
  if (fields(path.config).task === "timber") {
    values.minedLogs =
      typeof path.minedLogs === "number" ? path.minedLogs : null;
    // Inventory is read before the body and the mined statistic. A later
    // read failure must not erase this independent observation.
    values.carriedLogs = typeof path.logs === "number" ? path.logs : null;
  }
  const rows: Observation[] = [
    {
      phase: "scenario",
      subject: scenario,
      trial,
      status: failure ? (e.botConnected ? "unmet" : "aborted") : "complete",
      stage: stage.parse(route?.outcome ?? "scenario"),
      reason: failure ?? null,
      ...(failure && journey.failure !== undefined
        ? { detail: journeyFailure.safeParse(journey.failure).data ?? "other" }
        : {}),
      values,
    },
  ];
  if (route) {
    Object.assign(values, metrics(route));
    for (const [i, b] of route.barriers.entries())
      rows.push({
        phase: "barrier",
        subject: scenario,
        trial: i + 1,
        stage: "barrier",
        reason: !b.approached ? "unobserved" : null,
        status: b.crossed ? "complete" : b.approached ? "unmet" : "unknown",
        values: metrics({ ...b, openSeen: b.openObserved }),
      });
  }
  if (Array.isArray(e.chest))
    for (const [i, item] of e.chest.entries()) {
      const sample = fields(item);
      const matched = verifiedChest.get(sample);
      rows.push({
        phase: "milestone",
        subject: scenario,
        stage: stage.parse(sample.phase),
        trial: i + 1,
        status:
          matched === undefined ? "unknown" : matched ? "complete" : "unmet",
        reason:
          matched === undefined
            ? "unobserved"
            : matched
              ? null
              : "SERVER_READBACK_MISMATCH",
        values: metrics(sample),
      });
    }
  const marks = fields(e.journey).milestones;
  if (Array.isArray(marks))
    for (const [i, m] of marks.entries()) {
      const mark = fields(m);
      if (typeof mark.ms === "number")
        rows.push({
          phase: "milestone",
          subject: scenario,
          trial: i + 1,
          stage: mark.stage as Observation["stage"],
          status: "complete",
          reason: null,
          values: { durationMs: mark.ms },
        });
    }
  const trips = (e.traversals ?? []) as Traversal[];
  for (const course of courseNames(name ?? "")) {
    const trip = trips.find((t) => t.name === course);
    for (const [i, direction] of (["out", "back"] as const).entries()) {
      const leg = trip?.legs[i];
      rows.push({
        phase: "leg",
        course: course as NonNullable<Observation["course"]>,
        subject: scenario,
        trial,
        stage: direction,
        status: leg ? (leg.success ? "complete" : "unmet") : "not-run",
        reason: leg
          ? leg.success
            ? null
            : classify(leg.failure)
          : (failure ?? "prior-failure"),
        values: leg
          ? { ...metrics(leg), durationMs: leg.ms }
          : { durationMs: null },
      });
    }
  }
  return rows;
}
export class SmokeEvaluation {
  private readonly run = Run.open("isolated", {
    game: process.env.COMPANION_SMOKE_VIAVERSION_JAR ? "26.3" : "1.21.11",
  });
  private readonly recorded = new Set<string>();
  leg(name: string, trip: Traversal) {
    if (!this.run) return;
    try {
      const leg = trialRows(name, { traversals: [trip] }, {}, undefined).find(
        (row) =>
          row.course === trip.name &&
          row.stage === (trip.legs.length === 1 ? "out" : "back"),
      );
      if (!leg) throw Error();
      this.run.record(leg);
      this.recorded.add(JSON.stringify([leg.subject, leg.course, leg.stage]));
    } catch {
      this.run.drop();
    }
  }
  private executed = 0;
  private failed = false;
  constructor(private readonly plan: readonly (string | undefined)[]) {}
  record(
    name: string | undefined,
    evidence: unknown,
    cleanup: unknown,
    code: SmokeCode | undefined,
    results: Map<RouteName, TrialResult>,
  ) {
    this.executed++;
    this.failed ||= code !== undefined;
    if (!this.run) return;
    try {
      const route = isRoute(name) ? coverage([name], results)[0] : undefined;
      for (const row of trialRows(name, evidence, cleanup, code, route)) {
        if (
          row.phase === "leg" &&
          this.recorded.has(
            JSON.stringify([row.subject, row.course, row.stage]),
          )
        )
          continue;
        this.run.record(row);
      }
    } catch {
      this.run.drop();
    }
  }
  async finish() {
    if (!this.run) return;
    for (const name of this.plan.slice(this.executed)) {
      this.run.record({
        phase: "scenario",
        subject: subject.safeParse(name).data ?? "invalid",
        stage: "not-run",
        trial: 1,
        status: "not-run",
        reason: "prior-failure",
        values: {},
      });
    }
    const ok = !this.failed && this.executed === this.plan.length;
    this.run.record({
      phase: "coverage",
      subject: subject.safeParse(this.plan[0] ?? "smoke").data ?? "invalid",
      stage: "coverage",
      trial: 1,
      status: ok ? "complete" : "aborted",
      reason: ok ? null : "prior-failure",
      values: { planned: this.plan.length, executed: this.executed },
    });
    await this.run.finish(ok);
  }
}
