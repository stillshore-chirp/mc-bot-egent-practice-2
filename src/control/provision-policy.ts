import type { Point } from "../minecraft/survey.js";
import type { DecisionChecks } from "./decision.js";
import type { RoomState } from "./model.js";
import { allowed, type Context, type Step } from "./planning.js";

export const range = (p: Point, q: Point) =>
  Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);

// The caller expires failures and owns dispatch. This check only records why
// a candidate lost, in priority order, without dispatching it or changing stock.
export function candidatePolicy<Action extends Pick<Step, "op">>(
  s: Pick<RoomState, "locks" | "zones">,
  c: Pick<Context, "dimension">,
  unsafe: (p: Point) => boolean,
  failures: ReadonlyMap<string, number>,
  checks: DecisionChecks,
) {
  const overworld = ["overworld", "minecraft:overworld"].includes(c.dimension);
  const eligible = (a: Action | undefined): a is Action => {
    if (!a?.op) return false;
    const until = failures.get(JSON.stringify(a.op));
    if (until !== undefined)
      return checks.reject("再試行", a.op.kind + " ・ 直近の失敗", until);
    if (!allowed(a.op, s, c.dimension))
      return checks.reject(
        "操作制限",
        a.op.kind + " ・ 禁止操作または保護範囲",
      );
    if (a.op.kind === "move_to" && unsafe(a.op.position))
      return checks.reject("移動", "危険地点または直近の死亡地点付近");
    return true;
  };

  return { overworld, eligible };
}
