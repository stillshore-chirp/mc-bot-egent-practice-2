import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  line,
  manifest,
  benchmarks,
  subject,
  stage,
  context,
  phase,
  reason,
  journeyFailure,
  states,
  keys,
  percentile,
  observation,
  type Observation,
  type Manifest,
} from "../src/evaluation/schema.js";
import { runRoot } from "../src/evaluation/run.js";

const json = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
export interface Sample {
  info: Manifest;
  rows: Observation[];
  problems: string[];
}
export function readRun(folder: string): Sample {
  const info = manifest.parse(json(join(folder, "manifest.json")));
  const text = readFileSync(join(folder, "observations.jsonl"), "utf8");
  const rows: Observation[] = [],
    problems: string[] = [];
  const seen = new Set<string>();
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  else problems.push("truncated");
  for (const [i, s] of lines.entries()) {
    try {
      const { version: _, seq, id, ...row } = line.parse(JSON.parse(s));
      const key = JSON.stringify([
        row.phase,
        row.subject,
        row.stage,
        row.course,
        row.trial,
      ]);
      if (seen.has(key) || seq !== i + 1 || id !== info.id)
        problems.push("identity/sequence:" + String(i + 1));
      seen.add(key);
      rows.push(row);
    } catch {
      problems.push("invalid:" + String(i + 1));
    }
  }
  if (
    !info.end ||
    info.status === "running" ||
    info.status === "incomplete" ||
    info.dropped ||
    info.written !== rows.length ||
    !rows.length
  )
    problems.push("incomplete");
  if (info.checksum !== createHash("sha256").update(text).digest("hex"))
    problems.push("checksum");
  if (info.context.environment === "synthetic" && info.status === "finished") {
    for (const name of benchmarks) {
      const samples = rows.filter(
        (r) => r.phase === "sample" && r.subject === name,
      );
      const n = name === "snapshot" || name === "journal insert" ? 100 : 25;
      if (
        samples.length !== n ||
        samples.some(
          (r, i) =>
            r.trial !== i + 1 ||
            r.status !== "complete" ||
            r.values.durationMs == null ||
            r.values.durationMs < 0,
        )
      )
        problems.push("sample count/order");
    }
  }
  if (info.context.environment === "isolated") {
    const plan = rows.find((r) => r.phase === "coverage")?.values;
    const trials = rows.filter((r) => r.phase === "scenario");
    if (
      plan?.planned !== trials.length ||
      plan.executed !== trials.filter((r) => r.status !== "not-run").length
    )
      problems.push("coverage");
  }
  return { info, rows, problems };
}
export function localRuns(ids: string[]) {
  const root = runRoot();
  const folders = ids.length ? ids : readdirSync(root).sort();
  const seen = new Set<string>();
  return folders.map((name) => {
    if (!z.uuid().safeParse(name).success) throw Error("invalid directory");
    const run = readRun(join(root, name));
    if (seen.has(run.info.id) || name !== run.info.id)
      throw Error("duplicate run");
    seen.add(name);
    return run;
  });
}
const tally = z.int().nonnegative();
const distribution = z.strictObject({
  n: tally,
  missing: tally,
  median: z.number().nullable(),
  p95: z.number().nullable(),
  min: z.number().nullable(),
  max: z.number().nullable(),
});
const group = z.strictObject({
  phase,
  subject,
  stage,
  course: observation.shape.course,
  denominator: tally,
  status: z.record(states, tally),
  reasons: z.partialRecord(reason, tally),
  details: z.partialRecord(journeyFailure, tally).optional(),
  metrics: z.partialRecord(z.enum(keys), distribution),
});
export type Group = z.infer<typeof group>;
export function aggregate(rows: Observation[]) {
  const buckets = new Map<string, { group: Group; rows: Observation[] }>();
  for (const r of rows) {
    const dims = {
      phase: r.phase,
      subject: r.subject,
      stage: r.stage,
      ...(r.course ? { course: r.course } : {}),
    };
    const key = JSON.stringify(dims);
    const bucket = buckets.get(key) ?? {
      group: {
        ...dims,
        denominator: 0,
        status: { complete: 0, unmet: 0, aborted: 0, unknown: 0, "not-run": 0 },
        reasons: {},
        metrics: {},
      },
      rows: [] as Observation[],
    };
    const g: Group = bucket.group;
    g.denominator++;
    g.status[r.status]++;
    if (r.reason) g.reasons[r.reason] = (g.reasons[r.reason] ?? 0) + 1;
    if (r.detail) {
      g.details ??= {};
      g.details[r.detail] = (g.details[r.detail] ?? 0) + 1;
    }
    bucket.rows.push(r);
    buckets.set(key, bucket);
  }
  return [...buckets.values()].map(({ group: g, rows }) => {
    for (const key of keys) {
      if (!rows.some((r) => Object.hasOwn(r.values, key))) continue;
      const nums = rows.flatMap((r) => {
        const v = r.values[key];
        return v == null ? [] : [v];
      });
      g.metrics[key] = {
        n: nums.length,
        missing: rows.length - nums.length,
        median: percentile(nums, 0.5),
        p95: percentile(nums, 0.95),
        min: nums.length ? nums.reduce((a, b) => Math.min(a, b)) : null,
        max: percentile(nums, 1),
      };
    }
    return g;
  });
}
// One published series = one reviewed run. Only controlled fields survive.
// Keep local hashes, prompts, trial IDs, timestamps and settings off the public path.
const publicContext = context.omit({
  implementation: true,
  harness: true,
  dependencies: true,
});
export const published = z
  .strictObject({
    version: z.literal(1),
    series: z.int().positive(),
    context: publicContext,
    status: z.enum(["finished", "failed"]),
    groups: z.array(group).min(1),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    function invalid() {
      ctx.addIssue({
        code: "custom",
        message: "inconsistent public aggregate",
      });
    }
    const synthetic = doc.context.environment === "synthetic";
    if (
      synthetic &&
      doc.status === "finished" &&
      doc.groups.length !== benchmarks.length
    )
      invalid();
    for (const g of doc.groups) {
      if (synthetic) {
        if (
          g.phase !== "sample" ||
          g.stage !== "sample" ||
          !benchmarks.some((b) => b === g.subject) ||
          g.course ||
          Object.keys(g.metrics).length !== 1 ||
          g.metrics.durationMs?.n !== g.denominator ||
          g.status.complete !== g.denominator ||
          g.denominator !==
            (g.subject === "snapshot" || g.subject === "journal insert"
              ? 100
              : 25)
        )
          invalid();
      }
      if (
        doc.context.environment === "normal" &&
        !["operation", "stop", "inference", "coverage"].includes(g.phase)
      )
        invalid();
      if (
        doc.context.environment === "isolated" &&
        !["scenario", "leg", "coverage", "barrier", "milestone"].includes(
          g.phase,
        )
      )
        invalid();
      if ((g.phase === "leg") !== !!g.course) invalid();
      if (g.phase === "leg" && g.stage !== "out" && g.stage !== "back")
        invalid();
      const code = JSON.stringify([g.phase, g.subject, g.stage, g.course]);
      if (
        seen.has(code) ||
        !g.denominator ||
        Object.values(g.status).reduce((x, y) => x + y, 0) !== g.denominator
      )
        invalid();
      seen.add(code);
      if (Object.values(g.reasons).reduce((x, y) => x + y, 0) > g.denominator)
        invalid();
      if (
        g.details &&
        (g.phase !== "scenario" ||
          Object.values(g.details).reduce((a, b) => a + b, 0) >
            g.denominator - g.status.complete)
      )
        invalid();
      for (const m of Object.values(g.metrics)) {
        const { n, missing, min, max, median, p95 } = m;
        if (n + missing !== g.denominator) invalid();
        if (n === 0) {
          if ([min, max, median, p95].some((v) => v !== null)) invalid();
        } else if (
          min === null ||
          median === null ||
          p95 === null ||
          max === null ||
          min < 0 ||
          min > median ||
          median > p95 ||
          p95 > max ||
          max > 1e12
        )
          invalid();
      }
    }
  });
export function publish(sample: Sample, series: number) {
  if (sample.problems.length) throw Error("broken input");
  const info = manifest.parse(sample.info);
  const {
    implementation: _,
    harness: _h,
    dependencies: _d,
    ...context
  } = info.context;
  return published.parse({
    version: 1,
    series,
    context,
    status: info.status,
    groups: aggregate(sample.rows.map((r) => observation.parse(r))),
  });
}
export function publicResults(dir = "evaluation/results") {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .map((file) => {
      if (!/^result-[1-9]\d*\.json$/u.test(file))
        throw Error("unreviewed file");
      const result = published.parse(json(join(dir, file)));
      if (file !== "result-" + String(result.series) + ".json")
        throw Error("name mismatch");
      return result;
    });
}
