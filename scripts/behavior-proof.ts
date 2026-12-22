import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { z } from "zod";

export const reportPath = "tests/e2e/behavior-result.json";
import { intact, metadata, project } from "./behavior-inputs.js";
export function fingerprint(scope = "full") {
  const hash = createHash("sha256");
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
    for (const file of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      const name = dir + "/" + file.replaceAll("\\", "/");
      if (
        !name.startsWith("src/dashboard/") &&
        /\.(?:[cm]?[jt]s|json|yaml|yml|toml)$/u.test(name) &&
        !/^tests\/e2e\/behavior-[a-z]+\.json$/u.test(name)
      )
        files.push(name);
    }
  }
  for (const file of files.sort()) {
    const data = Buffer.from(project(file, readFileSync(file, "utf8"), scope));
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
export const proof = z
  .strictObject({
    checksum: z.string(),
    inputs: z.string().regex(/^[0-9a-f]{64}$/u),
    meta: metadata,
    completed: z.iso.datetime(),
    result: runResult.strict().extend({
      evidence: runResult.shape.evidence
        .strict()
        .extend({ ordeal: measurements.strict() }),
      cleanup: runResult.shape.cleanup.strict(),
    }),
  })
  .refine(intact);
export function verifyProof(data: unknown, inputs: string) {
  const checked = proof.safeParse(data);
  if (!checked.success || checked.data.inputs !== inputs)
    throw Error(
      "Missing or stale Paper acceptance. Run npm run test:behavior.",
    );
}
