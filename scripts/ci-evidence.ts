// Even if the continuous run is pending, verify every updated local record.
import { readFileSync } from "node:fs";
import {
  git,
  componentHashes,
  sceneNames,
  localPath,
  verifyLocal,
} from "./behavior-scenes.js";
import { checksum, hash } from "./behavior-inputs.js";
import { z } from "zod";

try {
  const base = process.env.BEHAVIOR_BASE ?? "";
  if (!/^[a-f0-9]{40}$/u.test(base) || /^0+$/u.test(base)) {
    if (process.env.REUSE === "true") throw Error();
  } else {
    const changed = new Set(
      git("diff", "--no-renames", "--name-only", "-z", base, "HEAD").split(
        "\0",
      ),
    );
    const keys = componentHashes();
    let checked = 0;
    for (const name of sceneNames) {
      const path = localPath(name);
      if (!changed.has(path)) continue;
      const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
      const env = z.object({ meta: z.object({ environment: hash }) }).parse(raw)
        .meta.environment;
      const doc = verifyLocal(raw, name, env);
      if (
        doc.meta.core !== keys.core ||
        doc.meta.byScene[name] !== doc.inputs ||
        (process.env.REUSE === "true" &&
          checksum(doc.meta.byScene) !== checksum(keys.byScene))
      )
        throw Error();
      checked++;
    }
    if (process.env.REUSE === "true") {
      const parent = git("rev-parse", "HEAD^2^");
      const paths = git(
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        parent,
        "HEAD^2",
      )
        .split("\0")
        .filter(Boolean);
      if (!checked || !paths.length) throw Error();
      for (const path of paths) {
        const name = sceneNames.find((n) => localPath(n) === path);
        if (!name || !changed.has(path)) throw Error();
        const previous = z
          .object({ meta: z.object({ environment: hash }) })
          .parse(JSON.parse(git("show", parent + ":" + path)));
        const doc = verifyLocal(
          JSON.parse(readFileSync(path, "utf8")),
          name,
          previous.meta.environment,
        );
        if (doc.meta.revision !== parent) throw Error();
      }
    }
    console.log("Checked updated scene records: " + String(checked));
  }
} catch {
  console.error("Invalid or stale updated scene record");
  process.exitCode = 1;
}
