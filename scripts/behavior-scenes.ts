import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { z } from "zod";
import { runResult, fingerprint, proof, reportPath } from "./behavior-proof.js";

// A named selection always includes its counterexamples and prerequisite
// state. Homestead has no independent entry point.
export const scenes = {
  kiln: ["kilnRepair"],
  lower: ["lowerRepair"],
  rock: ["rockSurvey"],
  timber: ["dryTimber", "stumpPickup"],
  repairs: ["repairEscape", "rainyRepair"],
  storage: ["stored"],
  escape: ["escapeTurn"],
} as const;
export type Scene = keyof typeof scenes;
export const sceneNames = Object.keys(scenes) as Scene[];
const yard = "src/control/yard.ts";
const timber = "tests/e2e/timber-trial.ts";
export const digest = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
import { metadata, intact, hash } from "./behavior-inputs.js";
export const localPath = (scene: Scene) =>
  "tests/e2e/behavior-" + scene + ".json";
const observed = z.record(
  z.string(),
  z.union([z.literal(true), z.literal(16)]),
);
const local = z.strictObject({
  checksum: hash,
  inputs: hash,
  completed: z.iso.datetime(),
  meta: metadata,
  result: runResult.strict().extend({
    evidence: runResult.shape.evidence
      .omit({ ordeal: true })
      .strict()
      .extend({
        localOrdeal: z.strictObject({ selected: z.enum(sceneNames), observed }),
      }),
    cleanup: runResult.shape.cleanup.strict(),
  }),
});

export function verifyLocal(
  value: unknown,
  name: Scene,
  environment: string,
  inputs = fingerprint(name),
) {
  const doc = local.parse(value);
  const result = doc.result.evidence.localOrdeal;
  const expected = scenes[name];
  if (
    !intact(doc) ||
    Date.now() - Date.parse(doc.completed) > 7 * 86400000 ||
    doc.inputs !== inputs ||
    doc.meta.environment !== environment ||
    result.selected !== name ||
    Object.keys(result.observed).length !== expected.length ||
    !expected.every(
      (k) => result.observed[k] === (k === "stored" ? 16 : true),
    ) ||
    Date.parse(doc.completed) > Date.now() + 60000 ||
    Math.abs(
      Date.parse(doc.completed) -
        Date.parse(doc.meta.started) -
        doc.meta.elapsedMs,
    ) > 2000
  )
    throw Error("Invalid scene evidence");
  return doc;
}

// Keep the shared prefix of yard.ts in every key. Only two function
// bodies are local. A new dependency, initializer, changed signature or
// additional caller invalidates the narrow boundary.
export function componentHashes() {
  return {
    core: fingerprint("core"),
    sand: digest(readFileSync(yard)),
    timber: digest(readFileSync(timber)),
  };
}
export function choose(
  files: string[],
  before: ReturnType<typeof componentHashes>,
  now: ReturnType<typeof componentHashes>,
  force = false,
) {
  const full = (reason: string) => ({
    required: ["full"],
    reason,
    excluded: [] as string[],
  });
  if (force) return full("integration or periodic");
  if (before.core !== now.core)
    return full("shared input or dependency changed");
  if (
    files.some(
      (f) =>
        f !== yard &&
        f !== timber &&
        !/^tests\/e2e\/behavior-[a-z]+\.json$/u.test(f) &&
        !/^(?:docs\/.*\.md|tests\/unit\/.*\.test\.ts|README\.md)$/u.test(f),
    )
  )
    return full("unknown, shared or deleted input");
  const required: Scene[] = [];
  if (before.sand !== now.sand) required.push("kiln");
  if (before.timber !== now.timber) required.push("timber");
  return {
    required,
    reason: required.length
      ? "reviewed scene boundary; other inputs unchanged"
      : "unchanged inputs",
    excluded: sceneNames.filter((s) => !required.includes(s)),
  };
}

export function git(...args: string[]) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}
export function plan(base: string, force = false) {
  if (!/^[0-9a-f]{40}$/u.test(base) || /^0+$/u.test(base))
    throw Error("Missing base");
  const prev = proof.parse(JSON.parse(git("show", base + ":" + reportPath)));
  const files = git("diff", "--name-only", "--no-renames", "-z", base, "--")
    .split("\0")
    .filter(Boolean);
  const changed = git("ls-files", "--others", "--exclude-standard", "-z")
    .split("\0")
    .filter(Boolean);
  return {
    ...choose([...files, ...changed], prev.meta, componentHashes(), force),
    prev,
  };
}

export function verifyRequired(base: string, force = false) {
  const report = proof.parse(JSON.parse(readFileSync(reportPath, "utf8")));
  if (report.inputs === fingerprint()) {
    const keys = componentHashes();
    if (
      Object.entries(keys).some(
        ([k, v]) => report.meta[k as keyof typeof keys] !== v,
      )
    )
      throw Error("Invalid component keys");
    return {
      required: ["full"],
      reason: "verified continuous run",
      excluded: [],
    };
  }
  const { prev, required, reason, excluded } = plan(base, force);
  if (
    required.includes("full") ||
    JSON.stringify(prev) !== JSON.stringify(report)
  )
    throw Error("Full run required");
  // Carry outstanding scoped differences across consecutive PRs. The
  // anchor is the last continuous run, not the previous PR's file list.
  if (!required.length) throw Error("Unexplained stale proof");
  for (const name of required as Scene[]) {
    verifyLocal(
      JSON.parse(readFileSync(localPath(name), "utf8")),
      name,
      prev.meta.environment,
    );
  }
  return { required, reason, excluded };
}
