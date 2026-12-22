import { expect, it } from "vitest";

import { cases, compare } from "../../scripts/decision-report.js";
import { selectTests } from "../../scripts/selected-tests.js";

const passed = Object.values(cases).map((name) => ({ name, state: "passed" }));

it("keeps the earliest failure in fixture order and other failing counterexamples", () => {
  const report = compare(
    passed.map((row, i) =>
      i === 1 || i === 6
        ? {
            ...row,
            state: "failed",
            stack:
              "private\n at /example/tests/unit/life-outcomes.test.ts:" +
              String(40 - i) +
              ":9\n at /example/tests/unit/life-outcomes.test.ts:55:1",
          }
        : row,
    ),
  );
  expect(report).toMatchObject({
    status: "failed",
    first: "revisit@39",
    failures: ["revisit@39", "hold@34"],
    passed: 7,
  });
  expect(JSON.stringify(report)).not.toContain("private");
  expect(compare(passed)).toMatchObject({
    status: "passed",
    failed: 0,
    first: null,
  });
});

it("separates an unavailable outcome from legitimate waiting", () => {
  expect(compare(passed.slice(1)).unresolved).toEqual(["dryTrip"]);
  expect(
    compare([...passed, { name: cases.dryTrip, state: "passed" }]).unresolved,
  ).toEqual(["dryTrip"]);
  expect(compare(passed, 1).status).toBe("incomplete");
  expect(compare([...passed, { name: "other", state: "skipped" }]).status).toBe(
    "incomplete",
  );
  expect(
    compare([...passed, { name: "unknown", state: "failed" }]),
  ).toMatchObject({ status: "incomplete", first: "other@?" });
});

it("selects saved controls when exploration or failure assessment changes", () => {
  for (const file of [
    "src/control/outcomes.ts",
    "src/control/gallery.ts",
    "src/control/prospect.ts",
  ])
    expect(selectTests([file]).tests).toContain(
      "tests/unit/life-outcomes.test.ts",
    );
});
