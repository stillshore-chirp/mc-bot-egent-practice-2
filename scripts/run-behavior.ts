import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { z } from "zod";
import { checksum, environmentKey } from "./behavior-inputs.js";
import {
  componentHashes,
  git,
  localPath,
  sceneNames,
  verifyLocal,
  type Scene,
} from "./behavior-scenes.js";
import { format } from "prettier";
import { writeFileSync, renameSync, unlinkSync } from "node:fs";
import {
  fingerprint,
  runResult,
  reportPath,
  verifyProof,
} from "./behavior-proof.js";

if (
  process.env.COMPANION_SMOKE_TIMBER_CAPTURE === "1" ||
  process.env.COMPANION_SMOKE_RECORD === "1"
)
  throw Error("Recording is not supported in acceptance runs");
const name = process.argv[2] ?? "full";
if (name !== "full" && !sceneNames.includes(name as Scene))
  throw Error("Unknown scene");
const scene = name === "full" ? undefined : (name as Scene);
const destination = scene ? localPath(scene) : reportPath;
const inputs = fingerprint(name);
const meta = {
  started: new Date().toISOString(),
  elapsedMs: 0,
  revision: git("rev-parse", "HEAD"),
  environment: environmentKey(),
  ...componentHashes(),
};
const environment = {
  ...process.env,
  COMPANION_SMOKE_SCENARIO: "ordeal",
  COMPANION_ORDEAL_SCENE: scene,
};
meta.started = new Date().toISOString();
const started = performance.now();

// A terminated process must invalidate an earlier success even if its
// finalizer never runs. A single pending file avoids doubling attempt counts.
mkdirSync("data/evaluation", { recursive: true });
const pending = "data/evaluation/paper-" + name + "-" + inputs + ".pending";
writeFileSync(pending, meta.started);
const run = spawn(
  process.execPath,
  ["--import", "tsx", "tests/e2e/companion-smoke.ts"],
  {
    stdio: ["ignore", "pipe", "ignore"],
    env: environment,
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
let phase = "process";
try {
  const rows = output.split("\n").filter((line) => line.startsWith("{"));
  if ((await done) !== 0 || rows.length !== 1 || !rows[0]) throw Error();
  meta.elapsedMs = Math.round(performance.now() - started);
  const completed = new Date().toISOString();
  phase = "readback";
  const raw = z
    .object({
      status: z.literal("pass"),
      scope: runResult.shape.scope,
      actions: runResult.shape.actions,
      evidence: runResult.shape.evidence.omit({ ordeal: true }).extend({
        localOrdeal: z
          .object({
            selected: z.string(),
            observed: z.record(
              z.string(),
              z.union([z.literal(true), z.literal(16)]),
            ),
          })
          .optional(),
        ordeal: runResult.shape.evidence.shape.ordeal.optional(),
      }),
      cleanup: runResult.shape.cleanup,
    })
    .parse(JSON.parse(rows[0]));
  const result = scene
    ? {
        status: raw.status,
        scope: raw.scope,
        actions: raw.actions,
        evidence: {
          serverReady: raw.evidence.serverReady,
          botConnected: raw.evidence.botConnected,
          providerCalls: raw.evidence.providerCalls,
          localOrdeal: raw.evidence.localOrdeal,
        },
        cleanup: raw.cleanup,
      }
    : runResult.parse(raw);
  const record = { inputs, meta, completed, result };
  const json = await format(
    JSON.stringify({ checksum: checksum(record), ...record }),
    { parser: "json" },
  );
  phase = "proof";
  if (scene) verifyLocal(JSON.parse(json), scene, meta.environment);
  else verifyProof(JSON.parse(json), fingerprint());
  if (meta.environment !== environmentKey() || fingerprint(name) !== inputs)
    throw Error("Inputs changed");
  phase = "write";
  writeFileSync(destination + ".tmp", json);
  renameSync(destination + ".tmp", destination);
  phase = "complete";
  console.log(JSON.stringify({ name, elapsedMs: meta.elapsedMs, inputs }));
} catch {
  if (process.env.COMPANION_SMOKE_PROGRESS !== "1") {
    for (const line of output.split("\n")) {
      // Never forward the server stream. Only allow the fixture's fixed labels.
      if (
        /^exit mismatch (?:position|opening|wall|dirt|grass|memory)(?:,(?:position|opening|wall|dirt|grass|memory)){0,5}$/u.test(
          line,
        ) ||
        /^rainy bank (?:other|dirt|grass|unknown) (?:dirt|grass|unloaded|other) (?:ready|(?:rain|calm|empty|arrived|protectedBank|interior|hole|bank)(?:,(?:rain|calm|empty|arrived|protectedBank|interior|hole|bank)){0,7})$/u.test(
          line,
        )
      )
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
} finally {
  mkdirSync("data/evaluation", { recursive: true });
  const stages = output.matchAll(/^ordeal-stage ([a-zA-Z-]{1,36})$/gmu);
  appendFileSync(
    "data/evaluation/behavior-attempts.jsonl",
    JSON.stringify({
      scene: name,
      inputs,
      revision: meta.revision,
      started: meta.started,
      elapsedMs: Math.round(performance.now() - started),
      phase,
      stage: Array.from(stages).at(-1)?.[1] ?? "startup",
      passed: process.exitCode !== 1,
    }) + "\n",
    { mode: 0o600 },
  );
  unlinkSync(pending);
}
