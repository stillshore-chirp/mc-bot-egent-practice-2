import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { z } from "zod";

export const reportPath = "tests/e2e/behavior-result.json";
import { intact, metadata, project } from "./behavior-inputs.js";
function sourceFiles(root: string, runtime = false) {
  const files = [
    "package-lock.json",
    "package.json",
    "tsconfig.json",
    ".npmrc",
    ".nvmrc",
    "scripts/behavior-reuse.ts",
    "scripts/behavior_workflow.py",
    "scripts/behavior_ci.py",
    "scripts/behavior-proof.ts",
    "scripts/behavior-inputs.ts",
    "scripts/behavior-scenes.ts",
    "scripts/behavior-gate.ts",
    "scripts/run-behavior.ts",
    "scripts/patch-mineflayer-respawn-position-delay.ts",
  ];
  for (const dir of ["src", "tests/e2e", "config"]) {
    for (const file of readdirSync(join(root, dir), {
      recursive: true,
      encoding: "utf8",
    })) {
      const name = dir + "/" + file.replaceAll("\\", "/");
      if (
        (runtime || !name.startsWith("src/dashboard/")) &&
        /\.(?:[cm]?[jt]s|json|yaml|yml|toml)$/u.test(name) &&
        !/^tests\/e2e\/behavior-[a-z]+\.json$/u.test(name)
      )
        files.push(name);
    }
  }
  return files.sort();
}

export function freezeInputs(parent = "data/evaluation") {
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, "paper-input-"));
  const dispose = () => rmSync(root, { recursive: true, force: true });
  try {
    const initial = fingerprint();
    for (const file of sourceFiles(".", true)) {
      if (realpathSync(file) !== resolve(file))
        throw Error("Non-regular trial input");
      const dest = join(root, file);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(file, dest);
    }
    if (initial !== fingerprint("full", root))
      throw Error("Inputs changed during snapshot");
    return { root, initial, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function fingerprint(scope = "full", root = ".") {
  const hash = createHash("sha256");
  for (const file of sourceFiles(root)) {
    const data = Buffer.from(
      project(file, readFileSync(join(root, file), "utf8"), scope),
    );
    hash.update(JSON.stringify([file, data.length])).update(data);
  }
  return hash.digest("hex");
}

const yes = z.literal(true);
const measurements = z.object({
  kilnRepair: yes,
  lowerRepair: yes,
  rockSurvey: yes,
  rainyRepair: yes,
  repairEscape: yes,
  stumpPickup: yes,
  dryTimber: yes,
  escapeTurn: yes,
  stored: z.literal(16),
  fixed: z.literal(9),
  structure: yes,
  intact: yes,
  coveredThreats: z.int().min(2),
  dusk: yes,
  rested: yes,
  woke: yes,
  departureBeforeRest: z.int().min(0).max(6),
  failures: z.int().min(0).max(4),
  emptyVisits: z.int().min(1).max(3),
  beforeRestVisits: z.int().min(0).max(1),
  torchLight: z.literal(14),
  peakDistance: z.int().min(30),
  found: z.int().min(4),
  acquired: z.int().min(4),
  crafted: yes,
  worn: z.int().min(1).max(4),
  steps: z.int().positive(),
});
export const runResult = z.object({
  status: z.literal("pass"),
  scope: z.literal("isolated-local-minecraft-no-provider"),
  actions: z.tuple([z.literal("ordeal")]),
  evidence: z.object({
    serverReady: yes,
    botConnected: yes,
    providerCalls: z.literal(0),
    ordeal: measurements,
  }),
  cleanup: z.object({
    recordingClosed: yes,
    bodyStopped: yes,
    clientDisconnected: yes,
    serverProcessExited: yes,
    ownedProcessGroupGone: yes,
    minecraftListenerClosed: yes,
    rconListenerClosed: yes,
    temporaryWorldRemoved: yes,
    privateLogClosed: yes,
  }),
});
// The baseline used by plan() is the last saved run before morning work
// was observed. Allow that exact record for historical comparison only.
const priorRestRecord =
  "d5a3600cdbe82e8bf29a2f878ec62775ac493065492f61da9f22f87ea3ccd706";
export const proof = z
  .strictObject({
    checksum: z.string(),
    inputs: z.string().regex(/^[0-9a-f]{64}$/u),
    meta: metadata,
    completed: z.iso.datetime(),
    result: runResult.strict().extend({
      evidence: runResult.shape.evidence
        .strict()
        // Historical records predate the observation of morning work.
        // Never accept a missing observation from a new run.
        .extend({ ordeal: measurements.partial({ woke: true }).strict() }),
      cleanup: runResult.shape.cleanup.strict(),
    }),
  })
  .refine(intact)
  .refine(
    (record) =>
      record.result.evidence.ordeal.woke === true ||
      record.checksum === priorRestRecord,
  );
export function verifyProof(data: unknown, inputs: string) {
  const checked = proof.safeParse(data);
  if (!checked.success || checked.data.inputs !== inputs)
    throw Error(
      "Missing or stale Paper acceptance. Run npm run test:behavior.",
    );
}
