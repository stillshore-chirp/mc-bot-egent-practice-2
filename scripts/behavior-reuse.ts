// Reuse only a verified local result from the same Paper configuration.
// The CI gate independently verifies its inputs against the full baseline.
import { readFileSync } from "node:fs";
import {
  digest,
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
  if (process.argv[3] === "ci") {
    if (scene === "full") throw Error();
    const anchor = proof.parse(JSON.parse(readFileSync(reportPath, "utf8")));
    verifyLocal(
      JSON.parse(readFileSync(localPath(scene), "utf8")),
      scene,
      anchor.meta.environment,
    );
    process.exit(0);
  }
  const env = digest(
    JSON.stringify([
      "paper-v1",
      process.versions.node,
      ...[
        "COMPANION_SMOKE_SERVER_JAR",
        "COMPANION_SMOKE_MOJANG_JAR",
        "COMPANION_SMOKE_VIAVERSION_JAR",
        "COMPANION_SMOKE_VIABACKWARDS_JAR",
      ].map((k) =>
        process.env[k] ? digest(readFileSync(process.env[k])) : null,
      ),
    ]),
  );
  const doc =
    scene === "full"
      ? proof.parse(JSON.parse(readFileSync(reportPath, "utf8")))
      : verifyLocal(
          JSON.parse(readFileSync(localPath(scene), "utf8")),
          scene,
          env,
        );
  if (Date.now() - Date.parse(doc.completed) > 7 * 86400000) throw Error();
  const inputs = fingerprint(scene);
  if (
    doc.inputs !== inputs ||
    doc.meta.environment !== env ||
    Date.parse(doc.completed) > Date.now()
  )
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
        })
        .parse(JSON.parse(line)),
    );
  const recent = attempts.findLast(
    (a) => a.scene === scene && a.inputs === inputs,
  );
  if (!recent?.passed || recent.started !== doc.meta.started) throw Error();
  console.log(JSON.stringify({ scene, inputs, completed: doc.completed }));
} catch {
  process.exitCode = 1;
}
