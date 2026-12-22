import { z } from "zod";
import type { RoomState, Stock } from "./model.js";
import type { Context } from "./planning.js";

export const expedition = z.strictObject({
  started: z.number(),
  initial: z.int().nonnegative(),
  made: z.int().nonnegative(),
  withdrawn: z.int().nonnegative(),
  used: z.int().nonnegative(),
  uncertain: z.int().nonnegative().default(0),
  deposited: z.int().nonnegative(),
  returned: z.int().nonnegative(),
  finished: z.number().optional(),
  frequent: z.boolean(),
});
export function prepare(s: RoomState, c: Context, now: number) {
  if (
    s.mode !== "auto" ||
    c.health <= 0 ||
    !/^(minecraft:)?overworld$/u.test(c.dimension)
  )
    return;
  const count = c.stock.torch ?? 0;
  const frequent =
    s.experience?.sites.some(
      (p) => p.key.startsWith("stairs/") && p.visits >= 2,
    ) ?? false;
  if ((!s.expedition || s.expedition.finished !== undefined) && count <= 30)
    s.expedition = {
      started: now,
      initial: count,
      made: 0,
      withdrawn: 0,
      used: 0,
      uncertain: 0,
      deposited: 0,
      returned: 0,
      frequent,
    };
  if (s.expedition && frequent) s.expedition.frequent = true;
}
export function remaining(s: RoomState) {
  const b = s.expedition;
  return b ? Math.max(0, 128 - b.made - b.withdrawn) : 0;
}
// Observe the inventory delta of this completed operation only. Re-reading
// a snapshot, respawning or withdrawing a cache cannot manufacture progress.
export function account(
  s: RoomState,
  kind: "made" | "withdrawn" | "used" | "deposited" | "returned",
  before: Stock,
  after: Stock,
  max: number,
  now: number,
) {
  const b = s.expedition;
  if (!b || b.finished !== undefined) return;
  const change =
    ((after.torch ?? 0) - (before.torch ?? 0)) *
    (kind === "used" || kind === "deposited" ? -1 : 1);
  if (change <= 0 || change > max) return;
  b[kind] += change;
  if (!remaining(s)) b.finished = now;
}
export function supplies(free: Stock, frequent: boolean) {
  const meals = Object.entries(free).reduce(
    (n, [k, q]) =>
      n +
      q *
        (/^(bread|baked_potato|golden_carrot|pumpkin_pie|cooked_(beef|porkchop|mutton|chicken|salmon|cod|rabbit))$/u.test(
          k,
        )
          ? 1
          : /^(apple|carrot|beetroot|sweet_berries|melon_slice|cookie|glow_berries)$/u.test(
                k,
              )
            ? 0.4
            : 0),
    0,
  );
  const light = free.torch ?? 0;
  const minMeals = frequent ? 8 : 4;
  const minLight = frequent ? 24 : 8;
  return {
    meals,
    light,
    minMeals,
    minLight,
    ready: meals >= minMeals && light >= minLight,
  };
}

// Placement and inventory use separate network updates. Only reconcile
// during this operation; do not attribute a later trip or death to it.
export async function observeUse(
  before: Context,
  read: () => Context,
  placed: () => boolean,
  current: () => boolean,
  wait = () => new Promise<void>((resolve) => setTimeout(resolve, 100)),
) {
  for (let i = 0; i <= 10; i++) {
    if (!current()) return;
    const after = read();
    if (
      before.dimension !== after.dimension ||
      after.health <= 0 ||
      after.health < before.health
    )
      return;
    const delta = (before.stock.torch ?? 0) - (after.stock.torch ?? 0);
    if (delta > 1 || delta < 0) return;
    if (delta === 1 && placed()) return after.stock;
    if (i < 10) await wait();
  }
}

// A descent can be risky on the very first trip, before the site has
// enough visits to justify a permanent logistics route.
export function remoteSurvey(
  s: RoomState,
  c: Context,
  step: {
    survey: Context["position"];
    returning: boolean;
    stairStart?: true;
    stairSteps?: number;
  },
) {
  const home = s.landmarks?.home ?? s.landmarks?.bed;
  if (!home || step.returning || home.y - c.position.y >= 8) return false;
  return (
    !!step.stairStart ||
    !!step.stairSteps ||
    home.y - step.survey.y >= 8 ||
    Math.hypot(step.survey.x - home.x, step.survey.z - home.z) >= 48
  );
}
