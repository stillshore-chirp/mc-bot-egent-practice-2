import type { Bot } from "mineflayer";

// Only retain cell changes. Zero elapsed time starts a new, unconnected run.
export type Footfall = [x: number, y: number, z: number, ms: number];
export interface Trail {
  dimension: string;
  steps: Footfall[];
  gaps: number;
}
export const stepLimit = 128;

export function watchFootfalls(bot: Bot, clock = Date.now) {
  const dimension = bot.game.dimension;
  const entity = bot.entity;
  const health = bot.health;
  const steps: Footfall[] = [];
  const mounted = () => !!(bot as Bot & { vehicle?: unknown }).vehicle;
  let valid = health >= 14 && !mounted();
  let lastTick = 0;
  let entered = 0;
  let stairY: number | undefined;
  let gaps = 0;
  let cut = false;
  const invalidate = () => {
    valid = false;
  };
  const sample = () => {
    if (!valid) return;
    try {
      if (
        bot.game.dimension !== dimension ||
        entity !== bot.entity ||
        bot.health < health ||
        mounted()
      )
        return invalidate();
      const now = clock();
      if (lastTick && (now < lastTick || now - lastTick > 250)) cut = true;
      lastTick = now;
      const physics = entity as Bot["entity"] & {
        isInWater?: boolean;
        isInLava?: boolean;
      };
      if (physics.isInWater || physics.isInLava) {
        cut = true;
        return;
      }
      if (!entity.onGround) return;
      const p = entity.position;
      const x = Math.floor(p.x),
        y = Math.floor(p.y + 0.001),
        z = Math.floor(p.z);
      const prev = steps.at(-1);
      if (!cut && prev?.[0] === x && prev[1] === y && prev[2] === z) return;
      // A player can overhang a ledge while still onGround. Never infer a
      // bearing block from the position or from the pathfinder's proposal.
      const below = bot.blockAt(p.offset(0, -0.01, 0), false);
      if (below?.boundingBox !== "block") {
        if (!below) cut = true;
        return;
      }
      // Both halves of the same stair are one horizontal cell. Keep
      // the first entry time, including the half-step in the next edge.
      const stair = below.name.endsWith("_stairs")
        ? below.position.y
        : undefined;
      if (
        !cut &&
        stair !== undefined &&
        stairY === stair &&
        prev?.[0] === x &&
        prev[2] === z &&
        Math.abs(prev[1] - y) === 1
      )
        return;
      stairY = stair;
      const elapsed = now - entered;
      const next =
        prev &&
        !cut &&
        elapsed > 0 &&
        elapsed <= 1200 &&
        Math.max(Math.abs(prev[0] - x), Math.abs(prev[2] - z)) === 1 &&
        Math.abs(prev[1] - y) <= 1;
      if (prev && !next) gaps++;
      if (steps.length === stepLimit) {
        steps.shift();
        if (steps[0]) steps[0][3] = 0;
      }
      steps.push([x, y, z, next ? elapsed : 0]);
      entered = now;
      cut = false;
    } catch {
      // Losing an observation must not interrupt movement.
      invalidate();
    }
  };
  const breaks = ["death", "spawn", "end", "forcedMove"] as const;
  for (const event of breaks) bot.on(event, invalidate);
  bot.on("physicsTick", sample);
  sample();
  return (): Trail | undefined => {
    bot.off("physicsTick", sample);
    for (const event of breaks) bot.off(event, invalidate);
    sample();
    if (valid && steps.some((p) => p[3] > 0)) return { dimension, steps, gaps };
  };
}
