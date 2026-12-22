import type { Reporter, TestModule } from "vitest/node";

// Stable prefixes identify the saved scenarios without exporting test messages.
export const cases = {
  dryTrip: "changes course after dry digs",
  revisit: "passes over a repeatedly dry alternative",
  wall: "prefers a workable visible wall",
  retry: "respects a failed surface approach",
  passage: "returns through a revisited passage",
  pause: "detects the 26-decision pause",
  hold: "does not reuse a marked descent",
  deadline: "cannot renew a dry descent",
  light: "uses a lit intermediate face",
} as const;

interface Observation {
  name: string;
  state: string;
  stack?: string | undefined;
}

function firstLine(stack?: string) {
  // Only the numeric frame in the fixture may leave the reporter.
  return (
    stack?.match(
      /[/\\]tests[/\\]unit[/\\]life-outcomes\.test\.ts:(\d+):\d+/u,
    )?.[1] ?? "?"
  );
}

export function compare(rows: Observation[], moduleErrors = 0) {
  const seen = new Map<string, number>();
  const failures: string[] = [];
  let passed = 0;
  for (const row of rows) {
    const tag = Object.entries(cases).find(([, name]) =>
      row.name.startsWith(name),
    )?.[0];
    if (tag) seen.set(tag, (seen.get(tag) ?? 0) + 1);
    if (row.state === "passed") passed++;
    if (row.state === "failed")
      failures.push((tag ?? "other") + "@" + firstLine(row.stack));
  }
  const unresolved = Object.keys(cases).filter((tag) => seen.get(tag) !== 1);
  const skipped = rows.length - passed - failures.length;
  const incomplete =
    !!moduleErrors ||
    !!unresolved.length ||
    !!skipped ||
    failures.some((x) => x.endsWith("@?"));
  const status = incomplete
    ? "incomplete"
    : failures.length
      ? "failed"
      : "passed";
  return {
    status,
    moduleErrors,
    passed,
    skipped,
    failed: failures.length,
    first: failures[0] ?? null,
    failures,
    unresolved,
  };
}

export default class DecisionReport implements Reporter {
  onTestModuleEnd(module: TestModule) {
    if (
      !module.moduleId
        .replaceAll("\\", "/")
        .endsWith("/tests/unit/life-outcomes.test.ts")
    )
      return;
    const rows = Array.from(module.children.allTests(), (test) => {
      const result = test.result();
      return {
        name: test.name,
        state: result.state,
        stack: result.state === "failed" ? result.errors[0]?.stack : undefined,
      };
    });
    console.log(
      "decisions " + JSON.stringify(compare(rows, module.errors().length)),
    );
  }
}
