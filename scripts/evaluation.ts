import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { format } from "prettier";
import { history } from "./evaluation-history.js";
import {
  aggregate,
  localRuns,
  publicResults,
  publish,
} from "./evaluation-data.js";

async function main() {
  const {
    values: v,
    positionals: [command],
  } = parseArgs({
    allowPositionals: true,
    options: {
      local: { type: "boolean" },
      run: { type: "string", multiple: true },
      series: { type: "string" },
      pr: { type: "string" },
      subject: { type: "string" },
      environment: { type: "string" },
      revision: { type: "string" },
      stage: { type: "string" },
      course: { type: "string" },
      protocol: { type: "string" },
    },
  });
  const { book, active } = history();
  const results = publicResults();
  const local = v.local || v.run ? localRuns(v.run ?? []) : [];
  const problematic = local.filter((s) => s.problems.length);
  for (const sample of problematic)
    console.error(
      "Incomplete run",
      sample.info.id,
      sample.problems.slice(0, 10),
      "dropped",
      sample.info.dropped,
      "readable",
      sample.rows.length,
    );
  if (problematic.length) process.exitCode = 1;
  if (command === "validate") {
    if (
      readdirSync("evaluation").some(
        (f) => !["history", "results", "README.md"].includes(f),
      )
    )
      throw Error();
    if (readdirSync("evaluation/history").some((f) => f !== "ledger.json"))
      throw Error();
    const count = (which: string) =>
      book.pulls.filter((p) => p.decision === which).length;
    console.log({
      total: book.total,
      cutoff: book.cutoff,
      included: count("included"),
      excluded: count("excluded"),
      review: count("review"),
      unavailable: count("unavailable"),
      active: active.length,
      public: results.length,
      runs: local.length,
    });
    return;
  }
  if (command === "export") {
    const sample = local[0];
    if (
      !sample ||
      local.length !== 1 ||
      !v.run ||
      !v.series ||
      !/^[1-9]\d*$/u.test(v.series)
    )
      throw Error();
    const doc = publish(sample, Number(v.series));
    mkdirSync("evaluation/results", { recursive: true });
    const file = "evaluation/results/result-" + v.series + ".json";
    writeFileSync(file, await format(JSON.stringify(doc), { parser: "json" }), {
      flag: "wx",
    });
    console.log("Review before staging:", file);
    return;
  }
  if (command !== "summary") throw Error();
  const match = (field: string | undefined, x: unknown) =>
    !field || field === String(x);
  function output(data: unknown) {
    console.log(JSON.stringify(data));
  }
  if (!v.local && !v.run && !v.series) {
    for (const r of active)
      if (
        match(v.pr, r.key.split(".")[0]) &&
        match(v.environment, r.environment) &&
        match(v.subject, r.key.split(".")[1]) &&
        match(v.revision, r.revision) &&
        match(v.protocol, r.protocol) &&
        !v.stage &&
        !v.course
      )
        output({ origin: "transcribed", pooling: "disabled", ...r });
  }
  if (!v.pr && !v.local && !v.run) {
    for (const r of results) {
      if (
        !match(v.series, r.series) ||
        !match(v.revision, r.context.revision) ||
        !match(v.environment, r.context.environment) ||
        !match(v.protocol, r.context.protocol)
      )
        continue;
      for (const g of r.groups)
        if (
          match(v.subject, g.subject) &&
          match(v.stage, g.stage) &&
          match(v.course, g.course)
        )
          output({
            series: r.series,
            origin: "published",
            runs: 1,
            context: r.context,
            ...g,
          });
    }
  }
  for (const { info, rows, problems } of local) {
    if (
      problems.length ||
      !match(v.pr, info.experiment.pr) ||
      !match(v.revision, info.context.revision) ||
      !match(v.environment, info.context.environment) ||
      !match(v.protocol, info.context.protocol)
    )
      continue;
    const selected = rows.filter(
      (r) =>
        match(v.subject, r.subject) &&
        match(v.stage, r.stage) &&
        match(v.course, r.course),
    );
    if (!selected.length) continue;
    output({
      origin: "direct",
      runs: 1,
      run: info.id,
      status: info.status,
      context: info.context,
      experiment: info.experiment,
      comparison:
        info.context.dirty !== false
          ? "working tree or unknown revision"
          : info.context.environment === "normal"
            ? "uncontrolled world"
            : "check environment, harness, methods and setup before comparing",
      groups: aggregate(selected),
    });
  }
}
main().catch(() => {
  console.error(
    "Evaluation check failed. Inspect input, coverage, schema and unique series locally.",
  );
  process.exitCode = 1;
});
