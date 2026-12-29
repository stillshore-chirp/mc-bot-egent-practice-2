import type { DecisionChecks } from "./decision.js";
import type { RoomState } from "./model.js";
import type { Experience } from "./outcomes.js";
import type { Prospect } from "./prospect.js";
import { kindOf, type Action, type SupplyKind } from "./provision-action.js";

// Other kinds can still advance an expedition via an iron route or a
// furnace receipt. Adding a new kind requires an explicit decision here.
const expeditionWork = {
  ordinary: false,
  probe: true,
  survey: true,
  storage: false,
} satisfies Record<SupplyKind, boolean>;

// Selection records an interruption, never the outcome of the operation.
// Observation and alarm updates stay in next(), including during preview.
export function recordSelection(
  result: Action,
  s: RoomState,
  exp: Experience,
  dimension: string,
  now: number,
  prospect: Pick<Prospect, "localWork" | "resumeAt">,
  checks: DecisionChecks,
) {
  const nowWaiting =
    prospect.localWork(now, dimension) ||
    !!s.smelting ||
    s.jobs.some((j) => j.field?.stage === "grow" && j.next > now);
  const primary =
    expeditionWork[kindOf(result)] ||
    !!result.trace?.iron ||
    ("furnace" in result && !("input" in result));
  if (exp.side && primary) {
    checks.add("復帰", exp.side.reason + "から元工程を再評価");
    delete exp.side;
  } else if (!primary && nowWaiting && !("bed" in result)) {
    const side = (exp.side ??= {
      since: now,
      until:
        s.smelting?.check ??
        (prospect.resumeAt > now ? prospect.resumeAt : now + 60000),
      steps: 0,
      reason: s.smelting
        ? "製錬待ち"
        : prospect.localWork(now, dimension)
          ? "探索休止"
          : "生育待ち",
    });
    side.steps++;
    checks.add("割り込み", side.reason + "に別工程を実行", false, side.until);
  }
}
