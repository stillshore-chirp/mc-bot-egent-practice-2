import { runResult } from "./behavior-proof.js";
import { spawnSync } from "node:child_process";
import { z } from "zod";
const cases = [
  "diamond",
  "traffic",
  "gallery",
  "cover",
  "stairs",
  "timber",
  "stump",
  "hollow",
  "rain",
  "lava",
  "chase",
  "creeper",
  "husk",
];
const args = process.argv.slice(2);
const id = args[0];
if (!id || args.length !== 1 || !cases.includes(id)) {
  console.error("Choose one action: " + cases.join(", "));
  process.exitCode = 2;
} else {
  const selected = "probe/" + id;
  const start = performance.now();
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "tests/e2e/companion-smoke.ts"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        ...process.env,
        COMPANION_SMOKE_SCENARIO: "ordeal",
        COMPANION_ORDEAL_SCENE: selected,
        COMPANION_SMOKE_PROGRESS: "0",
        COMPANION_SMOKE_RECORD: "0",
      },
    },
  );
  let passed = false;
  let code = "incomplete";
  try {
    const rows = run.stdout.split("\n").filter((line) => line.startsWith("{"));
    if (rows.length !== 1 || !rows[0]) throw Error();
    const raw: unknown = JSON.parse(rows[0]);
    const failure = z
      .object({ code: z.string().regex(/^[A-Z_]{1,50}$/u) })
      .safeParse(raw);
    if (failure.success) code = failure.data.code;
    const result = runResult
      .extend({
        evidence: runResult.shape.evidence
          .omit({ ordeal: true })
          .extend({
            localOrdeal: z.object({
              selected: z.literal(selected),
              observed: z.object({ [id]: z.literal(true) }),
            }),
          }),
      })
      .safeParse(raw);
    passed = run.status === 0 && result.success;
    if (passed) code = "ok";
  } catch {
    /* Never forward raw smoke output. */
  }
  console.log(
    JSON.stringify({
      kind: "diagnostic",
      id,
      passed,
      code,
      elapsedMs: Math.round(performance.now() - start),
    }),
  );
  if (!passed) process.exitCode = 1;
}
