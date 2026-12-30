import type { Point } from "../minecraft/survey.js";
import type { DecisionChecks } from "./decision.js";
import type { RoomState } from "./model.js";
import { allowed, type Context, type Step, type World } from "./planning.js";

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
      checks.add("移動", "危険地点または直近の死亡地点付近・移動後に再評価");
    return true;
  };

  return { overworld, eligible };
}

// Keep independent setbacks across interleaved tasks and short restarts.
// Observe only facts relevant to this operation, never the entire inventory.
type Work = Pick<RoomState, "workMisses">;
type Operation = NonNullable<Step["op"]>;
function observation(
  w: World,
  c: Context,
  op: Operation,
  match?: Work["workMisses"],
) {
  if (op.kind === "craft") {
    const target = JSON.stringify([c.dimension, op.kind, op.item]);
    if (match && !match.some((m) => m.target === target)) return;
    const recipe = w.recipe(op.item, c.stock);
    if (!recipe) return;
    return {
      target,
      context: JSON.stringify([
        Math.floor(c.position.x),
        Math.floor(c.position.y),
        Math.floor(c.position.z),
        Object.keys(recipe.input)
          .sort()
          .map((k) => [k, c.stock[k] ?? 0]),
      ]),
    };
  }
  if (op.kind !== "place" && op.kind !== "dig" && op.kind !== "move_to") return;
  const x = Math.floor(op.position.x),
    y = Math.floor(op.position.y),
    z = Math.floor(op.position.z);
  const target = JSON.stringify([
    c.dimension,
    op.kind,
    x,
    y,
    z,
    ...(op.kind === "place" ? [op.item, op.face] : []),
  ]);
  if (match && !match.some((m) => m.target === target)) return;
  const context = JSON.stringify([
    w.block({ x, y, z }),
    w.block({ x: x + 1, y, z }),
    w.block({ x: x - 1, y, z }),
    w.block({ x, y: y + 1, z }),
    w.block({ x, y: y - 1, z }),
    w.block({ x, y, z: z + 1 }),
    w.block({ x, y, z: z - 1 }),
  ]);
  return { target, context };
}
const lifetime = 3600000;
export function failedAscent(
  s: Work,
  dimension: string,
  y: number,
  now: number,
  since: number,
) {
  return s.workMisses?.some((m) => {
    if (m.count < 2 || m.at < since || m.at > now || now - m.at >= lifetime)
      return false;
    try {
      const a: unknown = JSON.parse(m.target);
      return (
        Array.isArray(a) &&
        a[0] === dimension &&
        a[1] === "move_to" &&
        typeof a[3] === "number" &&
        a[3] > y + 1
      );
    } catch {
      return false;
    }
  });
}
export function workRetry(
  s: Work,
  w: World,
  c: Context,
  op: Operation,
  now: number,
) {
  if (!s.workMisses?.length) return;
  const mark = observation(w, c, op, s.workMisses);
  if (!mark) return;
  const miss = s.workMisses.find(
    (m) => m.target === mark.target && m.context === mark.context,
  );
  if (!miss || miss.count < 2) return;
  const until = miss.at + Math.min(1800000, 300000 * 2 ** (miss.count - 2));
  if (until > now) return until;
}
// A new approach permits one fresh attempt. Keep one miss so a
// failed attempt from the new position immediately restores the delay.
export function reopenApproach(s: Work, w: World, c: Context, op: Operation) {
  if (op.kind !== "move_to" || !s.workMisses?.length) return false;
  const mark = observation(w, c, op, s.workMisses);
  const miss = s.workMisses.find(
    (m) => m.target === mark?.target && m.context === mark.context,
  );
  if (!miss || miss.count < 2) return false;
  miss.count = 1;
  return true;
}
export function recordWork(
  s: Work,
  w: World,
  c: Context,
  op: Operation,
  ok: boolean,
  now: number,
) {
  if (ok && !s.workMisses?.length) return;
  const mark = observation(w, c, op, ok ? s.workMisses : undefined);
  if (!mark || mark.context.length > 1024 || mark.target.length > 256) return;
  const recent = (s.workMisses ?? []).filter((m) => now - m.at < lifetime);
  const previous = recent.find(
    (m) => m.target === mark.target && m.context === mark.context,
  );
  const others = recent.filter((m) => m.target !== mark.target);
  if (!ok)
    others.unshift({
      ...mark,
      count: Math.min(5, (previous?.count ?? 0) + 1),
      at: now,
    });
  s.workMisses = others.slice(0, 128);
}
