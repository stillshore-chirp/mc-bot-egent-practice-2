import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createHash } from "node:crypto";
import ts from "typescript";
import { z } from "zod";

export const hash = z.string().regex(/^[0-9a-f]{64}$/u);
export const metadata = z.strictObject({
  started: z.iso.datetime(),
  elapsedMs: z.int().positive(),
  environment: hash,
  revision: z.string().regex(/^[0-9a-f]{40}$/u),
  core: hash,
  byScene: z.record(z.string(), hash),
});
// Only the bodies of independently replayable operations may be projected
// out. Signatures, imports, callers, shared setup and the continuous tail
// stay in every fingerprint. List all consumers, including competing scenes.
export const boundaries: Record<string, Record<string, string[]>> = {
  "src/control/yard.ts": {
    drySandEdge: ["kiln"],
    sandEdges: ["kiln"],
    soilBanks: ["lower", "repairs", "kiln"],
    yardDamage: ["lower", "repairs", "kiln"],
  },
  "src/control/storehouse.ts": { storageSite: ["storage"] },
  "src/control/prospect.ts": {
    rockBench: ["rock"],
    markedDescent: ["rock"],
    litGallery: ["rock"],
  },
  "src/minecraft/timber.ts": {
    naturalTrunk: ["timber", "kiln"],
    directDryGoal: ["timber", "kiln"],
    sightline: ["timber", "kiln"],
  },
  "tests/e2e/storage-diagnostic.ts": { storageStage: ["storage"] },
  "tests/e2e/timber-trial.ts": {
    timberTrial: ["timber"],
    harvest: ["timber"],
    edgeTrial: ["timber"],
    pickupAtEdge: ["timber"],
  },
  "tests/e2e/ordeal-kiln.ts": {
    kilnTrial: ["kiln"],
  },
  "tests/e2e/ordeal-lower.ts": {
    lowerTrial: ["lower"],
  },
  "tests/e2e/ordeal-rock.ts": {
    rockTrial: ["rock"],
    coverTrial: ["rock"],
  },
  "tests/e2e/ordeal-gallery.ts": {
    bankTrial: ["rock"],
    galleryTrial: ["rock"],
  },
  "tests/e2e/ordeal-stairs.ts": {
    longStairTrial: ["rock"],
    restedDescent: ["rock"],
  },
  "tests/e2e/ordeal-repairs.ts": {
    rainyTrial: ["repairs"],
    hollowTrial: ["repairs"],
  },
  "tests/e2e/ordeal-storage.ts": {
    storageTrial: ["storage"],
    stockFloorTrial: ["storage"],
    litApproachTrial: ["storage"],
  },
  "tests/e2e/ordeal-escape.ts": {
    chaseTrial: ["escape"],
    lavaTrial: ["escape"],
  },
};

export function project(file: string, source: string, scope: string) {
  const rules = boundaries[file];
  if (
    !rules ||
    scope === "full" ||
    /\b(import|require|eval)\s*\(/u.test(source)
  )
    return source;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  let out = source;
  for (const node of [...tree.statements].reverse()) {
    if (!ts.isFunctionDeclaration(node) || !node.name || !node.body) continue;
    const consumers = rules[node.name.text];
    if (Array.isArray(consumers) && !consumers.includes(scope))
      out = out.slice(0, node.body.pos) + "{}" + out.slice(node.body.end);
  }
  return out;
}
export function checksum(value: unknown) {
  // JSON objects are unordered. Retain array order and every scalar.
  const canonical = JSON.stringify(value, (_key, v: unknown): unknown =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
  return createHash("sha256").update(canonical).digest("hex");
}
export function intact(doc: {
  checksum: string;
  completed: string;
  meta: z.output<typeof metadata>;
}) {
  const { checksum: expected, ...record } = doc;
  const time = Date.parse(doc.completed);
  return (
    expected === checksum(record) &&
    time <= Date.now() + 60000 &&
    Math.abs(time - Date.parse(doc.meta.started) - doc.meta.elapsedMs) < 2000
  );
}

// Bind local reuse to the actual runtime and artifacts, not their paths.
export function environmentKey() {
  const java = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, "bin", "java")
    : "java";
  const runtime = execFileSync(
    java,
    ["-Djava.awt.headless=true", "--version"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (
    !/^eula=true\s*$/mu.test(
      readFileSync(process.env.COMPANION_SMOKE_EULA_FILE ?? "", "utf8"),
    ) ||
    !process.env.COMPANION_SMOKE_SERVER_JAR
  )
    throw Error("Missing setup");
  return checksum([
    "paper-v2",
    process.versions.node,
    process.platform,
    process.arch,
    runtime,
    ...["FIELDWORK", "BIRCH", "RESTART", "RECORD", "TIMBER_CAPTURE"].map(
      (k) => process.env["COMPANION_SMOKE_" + k] ?? null,
    ),
    ...["SERVER", "MOJANG", "VIAVERSION", "VIABACKWARDS"].map((k) => {
      const path = process.env["COMPANION_SMOKE_" + k + "_JAR"];
      return path
        ? createHash("sha256").update(readFileSync(path)).digest("hex")
        : null;
    }),
  ]);
}
