import { spawn } from "node:child_process";
import { format } from "prettier";
import { writeFileSync, renameSync } from "node:fs";
import {
  fingerprint,
  runResult,
  reportPath,
  verifyProof,
} from "./behavior-proof.js";

const inputs = fingerprint();
const run = spawn(
  process.execPath,
  ["--import", "tsx", "tests/e2e/companion-smoke.ts"],
  {
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, COMPANION_SMOKE_SCENARIO: "ordeal" },
  },
);
const done = new Promise<number | null>((resolve) => {
  run.once("error", () => resolve(null));
  run.once("close", resolve);
});
let output = "";
for await (const chunk of run.stdout.setEncoding("utf8")) {
  const s = String(chunk);
  output += s;
  if (process.env.COMPANION_SMOKE_PROGRESS === "1") process.stdout.write(s);
}
try {
  const rows = output.split("\n").filter((line) => line.startsWith("{"));
  if ((await done) !== 0 || rows.length !== 1 || !rows[0]) throw Error();
  const result = runResult.parse(JSON.parse(rows[0]));
  const summary = { inputs, completed: new Date().toISOString(), result };
  verifyProof(summary, fingerprint());
  const json = await format(JSON.stringify(summary), { parser: "json" });
  verifyProof(JSON.parse(json), fingerprint());
  writeFileSync(reportPath + ".tmp", json);
  renameSync(reportPath + ".tmp", reportPath);
  console.log(JSON.stringify(result.evidence.ordeal));
} catch {
  if (process.env.COMPANION_SMOKE_PROGRESS !== "1") {
    for (const line of output.split("\n")) {
      // Never forward the server stream. Only allow the fixture's fixed labels.
      if (/^exit mismatch (?:position|opening|wall|dirt|grass|memory)(?:,(?:position|opening|wall|dirt|grass|memory)){0,5}$/u.test(line) ||
          /^rainy bank (?:other|dirt|grass|unknown) (?:dirt|grass|unloaded|other) (?:ready|(?:rain|calm|empty|arrived|protectedBank|interior|hole|bank)(?:,(?:rain|calm|empty|arrived|protectedBank|interior|hole|bank)){0,7})$/u.test(line))
        console.error(line);
    }
  }
  const last = output
    .split("\n")
    .filter((line) => /^ordeal-stage [a-zA-Z-]{1,24}$/u.test(line))
    .at(-1);
  if (last) console.error(last);
  const code = /"code":"([A-Z_]+)"/u.exec(output)?.[1];
  console.error("Paper acceptance failed", code ?? "CHECK_INPUTS_AND_RESULT");
  process.exitCode = 1;
}
