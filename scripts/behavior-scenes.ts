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
import { boundaries, checksum } from "./behavior-inputs.js";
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
    Date.parse(doc.completed) > Date.now() ||
    Math.abs(
      Date.parse(doc.completed) -
        Date.parse(doc.meta.started) -
        doc.meta.elapsedMs,
    ) > 2000
  )
    throw Error("Invalid scene evidence");
  return doc;
}

export function componentHashes(root = ".") {
  return {
    core: fingerprint("core", root),
    byScene: Object.fromEntries(
      sceneNames.map((name) => [name, fingerprint(name, root)]),
    ),
  };
}
export function choose(
  files: string[],
  before: ReturnType<typeof componentHashes> & { environment?: string },
  now: ReturnType<typeof componentHashes>,
  force = false,
  environment?: string,
) {
  const full = (reason: string) => ({
    required: ["full"],
    reason,
    excluded: [] as string[],
  });
  if (force) return full("integration or periodic");
  if (environment !== undefined && environment !== before.environment)
    return full("continuous run environment changed");
  if (before.core !== now.core)
    return full("shared input or dependency changed");
  if (
    files.some(
      (f) =>
        !Object.hasOwn(boundaries, f) &&
        !/^(?:tests\/e2e\/behavior-[a-z]+\.json|docs\/.*|tests\/.*\.test\.ts|src\/dashboard\/.*|README\.md|AGENTS\.md)$/u.test(
          f,
        ),
    )
  )
    return full("unknown, shared or deleted input");
  const required = sceneNames.filter(
    (name) => before.byScene[name] !== now.byScene[name],
  );
  if (!required.length && files.some((f) => Object.hasOwn(boundaries, f)))
    return full("unexplained difference");
  if (required.length === sceneNames.length) return full("all scenes changed");
  return {
    required,
    reason: required.length
      ? "scene inputs changed since continuous run"
      : "unchanged inputs",
    excluded: sceneNames.filter((n) => !required.includes(n)),
  };
}

export function git(...args: string[]) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}
export function plan(base: string, force = false, environment?: string) {
  if (!/^[0-9a-f]{40}$/u.test(base) || /^0+$/u.test(base))
    throw Error("Missing base");
  if (git("merge-base", base, "HEAD") !== base) throw Error("Invalid base");
  const prev = proof.parse(JSON.parse(git("show", base + ":" + reportPath)));
  const expired = Date.now() - Date.parse(prev.completed) > 7 * 86400000;
  const files = git("diff", "--name-only", "--no-renames", "-z", base, "--")
    .split("\0")
    .filter(Boolean);
  const changed = git("ls-files", "--others", "--exclude-standard", "-z")
    .split("\0")
    .filter(Boolean);
  return {
    ...choose(
      [...files, ...changed],
      prev.meta,
      componentHashes(),
      force || expired,
      environment,
    ),
    prev,
  };
}

// Submission may defer a continuous run, never an individual scene or a
// corrupt record. Acceptance and weekly checks use verifyRequired directly.
export function verifySubmission(base: string) {
  const report = proof.parse(JSON.parse(readFileSync(reportPath, "utf8")));
  const age = Date.now() - Date.parse(report.completed);
  if (age < 0) throw Error("Future continuous evidence");
  if (age > 7 * 86400000 || report.inputs !== fingerprint()) {
    const { required, excluded, reason } = plan(
      base || git("merge-base", "origin/main", "HEAD"),
    );
    if (required.includes("full"))
      return { required, excluded, reason, continuous: "pending" };
  }
  return verifyRequired(base);
}

export function verifyRequired(base: string, force = false) {
  const report = proof.parse(JSON.parse(readFileSync(reportPath, "utf8")));
  const age = Date.now() - Date.parse(report.completed);
  if (age < 0 || age > 7 * 86400000) throw Error("Stale continuous evidence");
  if (report.inputs === fingerprint()) {
    const keys = componentHashes();
    if (
      report.meta.core !== keys.core ||
      checksum(report.meta.byScene) !== checksum(keys.byScene)
    )
      throw Error("Invalid component keys");
    return {
      required: ["full"],
      reason: "verified continuous run",
      excluded: [],
    };
  }
  const { prev, required, reason, excluded } = plan(
    base || git("merge-base", "origin/main", "HEAD"),
    force,
  );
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
