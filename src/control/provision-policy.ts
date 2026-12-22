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
  c: Pick<Context, "tick" | "position" | "dimension">,
  unsafe: (p: Point) => boolean,
  failures: ReadonlyMap<string, number>,
  checks: DecisionChecks,
) {
  const overworld = ["overworld", "minecraft:overworld"].includes(c.dimension);
  const evening = overworld && c.tick >= 10500 && c.tick <= 23458;
  // Budget both legs, not just the outbound leg. At 20 ticks/sec allow
  // 1.6 blocks/sec on uneven ground, plus 30 seconds at the destination.
  const daylight = (distance: number) =>
    !overworld ||
    distance <= 4 ||
    (!evening && c.tick + 25 * distance + 600 < 11500);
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
    if (a.op.kind === "move_to") {
      if (unsafe(a.op.position))
        return checks.reject("移動", "危険地点または直近の死亡地点付近");
      if (
        !("bed" in a) &&
        !("retrace" in a) &&
        !daylight(range(c.position, a.op.position))
      )
        return checks.reject("移動", "帰路を含めると日照時間が不足");
    }
    return true;
  };

  return { overworld, evening, daylight, eligible };
}
