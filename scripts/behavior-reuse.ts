import { environmentKey } from "./behavior-inputs.js";
// Reuse only a verified local result from the same Paper configuration.
// The CI gate independently verifies its inputs against the full baseline.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import {
  localPath,
  sceneNames,
  verifyLocal,
  type Scene,
} from "./behavior-scenes.js";
import { fingerprint, proof, reportPath } from "./behavior-proof.js";
import { z } from "zod";
const scene = process.argv[2] as Scene | "full";
try {
  if (scene !== "full" && !sceneNames.includes(scene)) throw Error();
  const env = environmentKey();
  const inputs = fingerprint(scene);
  if (existsSync("data/evaluation/paper-" + scene + "-" + inputs + ".pending"))
    throw Error();
  const attempts = readFileSync(
    "data/evaluation/behavior-attempts.jsonl",
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) =>
      z
        .object({
          scene: z.string(),
          inputs: z.string(),
          started: z.string(),
          passed: z.boolean(),
          phase: z.string().optional(),
        })
        .parse(JSON.parse(line)),
    );
  const recent = attempts.findLast(
    (a) => a.scene === scene && a.inputs === inputs,
  );
  if (!recent?.passed) throw Error();
  const target = scene === "full" ? reportPath : localPath(scene);
  const held = recent.phase === "held" && !process.argv.includes("--read-only");
  const raw = readFileSync(
    held ? "data/evaluation/held-" + scene + "-" + inputs + ".json" : target,
    "utf8",
  );
  const doc =
    scene === "full"
      ? proof.parse(JSON.parse(raw))
      : verifyLocal(JSON.parse(raw), scene, env);
  if (Date.now() - Date.parse(doc.completed) > 7 * 86400000) throw Error();
  if (
    doc.inputs !== inputs ||
    doc.meta.environment !== env ||
    Date.parse(doc.completed) > Date.now() ||
    recent.started !== doc.meta.started
  )
    throw Error();
  if (held) {
    if (fingerprint(scene) !== inputs) throw Error();
    writeFileSync(target + ".tmp", raw);
    renameSync(target + ".tmp", target);
  }
  console.log(JSON.stringify({ scene, inputs, completed: doc.completed }));
} catch {
  process.exitCode = 1;
}
