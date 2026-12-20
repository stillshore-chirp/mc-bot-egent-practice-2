import type { CompanionOutcome } from "../player/contracts.js";
import type { PlayerOperationResult } from "../minecraft/player-body.js";
import { Run } from "./run.js";
import {
  classify,
  type modes,
  type inferenceResults,
  type Observation,
} from "./schema.js";
type Mode = (typeof modes)[number];
type Label = (typeof inferenceResults)[number];
export type OutcomeSink = (
  o: CompanionOutcome,
  result?: PlayerOperationResult,
  stop?: boolean,
) => void;
export type InferenceSink = (
  mode: Mode,
  label: Label,
  start: number,
  usage: unknown,
  maxOutput: number,
) => void;

export function playRecording(options: Parameters<typeof Run.open>[1]) {
  if (process.env.COMPANION_EVAL_PLAY !== "1") return;
  const run = Run.open("normal", options);
  if (!run) return;
  let operations = 0,
    requests = 0;
  function safe(make: () => Observation) {
    try {
      run?.record(make());
    } catch {
      run?.drop();
    }
  }
  const outcome: OutcomeSink = (o, result, stop = false) =>
    safe(() => {
      const body = o.bodyEvidence;
      const a = body?.before,
        b = body?.after;
      const from = a?.position,
        to = b?.position;
      const started = body?.startedAt ?? null,
        ended = body?.completedAt ?? o.observedAt;
      const items = (x: PlayerOperationResult["before"] | undefined) =>
        x?.self.inventory.reduce((sum, i) => sum + i.count, 0) ?? null;
      const logs = (x: PlayerOperationResult["before"] | undefined) =>
        x?.self.inventory.reduce(
          (sum, i) => (i.name.endsWith("_log") ? sum + i.count : sum),
          0,
        ) ?? null;
      const status = {
        successful: "complete",
        failed: "unmet",
        unverified: "unknown",
        interrupted: "aborted",
        cancelled: "aborted",
      } as const;
      return {
        phase: stop ? "stop" : "operation",
        subject: o.operation.kind,
        stage: body?.source ?? "unknown",
        trial: ++operations,
        status: status[o.status],
        started,
        ended,
        reason:
          body?.reasonCode ?? (o.status === "successful" ? null : "unobserved"),
        values: {
          durationMs: started
            ? Date.parse(ended) >= Date.parse(started)
              ? Date.parse(ended) - Date.parse(started)
              : null
            : null,
          distance:
            from &&
            to &&
            a.dimension &&
            a.dimension === b.dimension &&
            body?.sameLife === true
              ? Math.hypot(from.x - to.x, from.y - to.y, from.z - to.z)
              : null,
          hpBefore: a?.health ?? null,
          hpAfter: b?.health ?? null,
          foodBefore: a?.food ?? null,
          foodAfter: b?.food ?? null,
          logsBefore: logs(result?.before),
          logsAfter: logs(result?.after),
          itemsBefore: items(result?.before),
          itemsAfter: items(result?.after),
          sameLife: body?.sameLife == null ? null : Number(body.sameLife),
        },
      };
    });
  const inference: InferenceSink = (mode, label, start, usage, maxOutput) =>
    safe(() => {
      const end = Date.now();
      const count = (key: string) => {
        const x: unknown =
          usage && typeof usage === "object" ? Reflect.get(usage, key) : null;
        return typeof x === "number" && Number.isSafeInteger(x) && x >= 0
          ? x
          : null;
      };
      return {
        phase: "inference",
        subject: mode,
        stage: label,
        status:
          label === "判断"
            ? "complete"
            : label === "中断"
              ? "aborted"
              : "unmet",
        reason: label === "判断" ? null : classify(label),
        trial: ++requests,
        started: new Date(start).toISOString(),
        ended: new Date(end).toISOString(),
        values: {
          durationMs: end - start,
          inputTokens: count("input"),
          outputTokens: count("output"),
          cachedTokens: count("cached"),
          maxOutput,
        },
      };
    });
  return {
    outcome,
    inference,
    finish: (ok: boolean) => {
      run.record({
        phase: "coverage",
        subject: "自律",
        stage: "coverage",
        status: ok ? "complete" : "aborted",
        trial: 1,
        reason: null,
        values: { calls: requests, executed: operations },
      });
      return run.finish(ok);
    },
  };
}
