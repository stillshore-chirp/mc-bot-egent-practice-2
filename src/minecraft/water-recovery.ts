import type { Bot } from "mineflayer";
import type { Vec3 } from "vec3";

const directions = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const footing = new Set([
  "grass_block",
  "dirt",
  "stone",
  "sand",
  "gravel",
  "clay",
  "cobblestone",
  "deepslate",
  "sandstone",
]);
const clear = new Set(["air", "cave_air", "short_grass"]);

function waterAt(bot: Bot, p: Vec3) {
  const b = bot.blockAt(p, false);
  return (
    b?.name === "water" || (b?.isWaterlogged === true && b.shapes.length === 0)
  );
}

// In a roofed gallery holding jump can pin the player under stone.
// Search only connected, loaded spaces large enough to swim upright.
// Return the next cell, not a straight line through a bend or a ledge.
function airStep(bot: Bot, feet: Vec3): Vec3 | undefined {
  const start = feet.floored();
  if (!waterAt(bot, start.offset(0, 1, 0))) return;
  // Keep a clear vertical ascent ahead of a lateral detour.
  for (let i = 2; i <= 8; i++) {
    const q = start.offset(0, i, 0);
    if (clear.has(bot.blockAt(q, false)?.name ?? "")) return;
    if (!waterAt(bot, q)) break;
  }
  const queue: { at: Vec3; first?: Vec3; steps: number }[] = [
    { at: start, steps: 0 },
  ];
  const seen = new Set([start.toString()]);
  for (const { at, first, steps } of queue) {
    if (steps >= 8) continue;
    for (const [dx, dy, dz] of swimSteps) {
      const q = at.offset(dx, dy, dz);
      const key = q.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      if (!waterAt(bot, q)) continue;
      const below = bot.blockAt(q.offset(0, -1, 0), false);
      if (!below || below.name === "magma_block" || below.name === "lava")
        continue;
      const head = q.offset(0, 1, 0);
      const next = first ?? q;
      if (clear.has(bot.blockAt(head, false)?.name ?? "")) return next;
      if (waterAt(bot, head))
        queue.push({ at: q, first: next, steps: steps + 1 });
    }
  }
}
const swimSteps: readonly (readonly [number, number, number])[] = [
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, -1, 0],
];

// A straight, loaded stretch of open water with a dry landing at water level.
// Do not tunnel, assume unknown air, or try to jump over walls.
function nearestBank(bot: Bot, feet: Vec3): Vec3 | undefined {
  const at = (p: Vec3) => bot.blockAt(p, false)?.name ?? "";
  const water = feet.floored();
  if (at(water) !== "water" || !clear.has(at(water.offset(0, 1, 0)))) return;
  let best: Vec3 | undefined;
  let limit = 8;
  for (const [dx, dz] of directions) {
    for (let step = 1; step <= limit; step++) {
      const p = water.offset(dx * step, 0, dz * step);
      if (
        !clear.has(at(p.offset(0, 1, 0))) ||
        !clear.has(at(p.offset(0, 2, 0)))
      )
        break;
      if (at(p) === "water") continue;
      if (footing.has(at(p))) {
        best = p.offset(0.5, 1, 0.5);
        limit = step - 1;
      }
      break;
    }
  }
  return best;
}

function canSwim(bot: Bot) {
  const entity = bot.entity as Bot["entity"] & { isInLava?: boolean };
  const mounted = Boolean(entity.vehicle);
  return (
    bot.health > 0 &&
    bot.game.gameMode === "survival" &&
    !entity.isInLava &&
    !bot.isSleeping &&
    !mounted
  );
}

function needsAir(bot: Bot, oxygen: number | null) {
  // A flooded shaft can take several seconds to ascend. Start while
  // there is still air for the climb, without interrupting surface hops.
  return (
    (bot.entity as Bot["entity"] & { isInWater?: boolean }).isInWater ===
      true &&
    oxygen !== null &&
    Number.isFinite(oxygen) &&
    (oxygen <= 5 ||
      (oxygen <= 14 &&
        waterAt(bot, bot.entity.position.floored().offset(0, 1, 0))))
  );
}

const steeringTicks = 160;

// A runtime-owned low-air input, independent of LLM latency and wake timers.
// Only the on-ground transition ends passive flotation. Restored oxygen alone
// does not mean the player can safely release jump.
export class WaterRecovery {
  private ticks = 0;
  private passive = false;
  private target: Vec3 | undefined;
  private dryTicks = 0;
  private swim: Vec3 | undefined;

  public get active(): boolean {
    return this.ticks > 0;
  }

  // Routine actions can clear swim controls or turn the player away
  // from a bank. Cover the first observation before the first physics tick
  // as well. Hand back to the planner if steering could not find an exit.
  public recoveringBreath(bot: Bot, oxygen: number | null): boolean {
    return (
      canSwim(bot) &&
      (this.passive || this.ticks <= steeringTicks) &&
      (needsAir(bot, oxygen) ||
        // Steering still changes the aim and stance even after breathing
        // resumes. Finish this short bank approach before placing blocks.
        (this.active &&
          !this.passive &&
          // Briefly leaving water on a jump is not a landing.
          (!bot.entity.onGround ||
            !!(bot.entity as Bot["entity"] & { isInWater?: boolean })
              .isInWater) &&
          ((oxygen !== null && oxygen < 20) || !!this.target)))
    );
  }

  public release(bot: Bot): void {
    if (!this.active) return;
    this.ticks = 0;
    this.passive = false;
    this.target = undefined;
    this.swim = undefined;
    this.dryTicks = 0;
    for (const key of ["jump", "forward", "back", "left", "right"] as const)
      bot.setControlState(key, false);
  }

  public tick(
    bot: Bot,
    oxygen: number | null,
    interruptTravel: () => void,
    idle = false,
  ): void {
    const entity = bot.entity as Bot["entity"] & {
      isInWater?: boolean;
    };
    const wet = entity.isInWater === true;
    const emergency = needsAir(bot, oxygen);
    if (!this.active && (!wet || !emergency)) {
      // Hold buoyancy between surface hops. Do not take over a path or
      // steer toward a bank without the provisioner's route checks.
      if (
        !wet ||
        !idle ||
        oxygen === null ||
        !Number.isFinite(oxygen) ||
        oxygen < 16
      )
        return;
      const foot = entity.position.floored();
      if (
        bot.blockAt(foot, false)?.name !== "water" ||
        bot.blockAt(foot.offset(0, -1, 0), false)?.name !== "water" ||
        !(
          clear.has(bot.blockAt(foot.offset(0, 1, 0), false)?.name ?? "") ||
          (bot.blockAt(foot.offset(0, 1, 0), false)?.name === "water" &&
            clear.has(bot.blockAt(foot.offset(0, 2, 0), false)?.name ?? ""))
        )
      )
        return;
      this.passive = true;
    }
    if (emergency && this.passive) {
      // Time spent floating between hops is not time spent seeking air.
      this.ticks = 0;
      this.passive = false;
    }
    if (!canSwim(bot)) {
      this.release(bot);
      return;
    }
    if (!this.active && !this.passive) interruptTravel();
    this.ticks++;
    this.dryTicks = wet ? 0 : this.dryTicks + 1;
    if (!wet && (entity.onGround || this.dryTicks >= 12)) {
      this.release(bot);
      return;
    }
    const p = entity.position;
    // Limit steering, even if flow or collisions prevent progress. When
    // stranded, just float. Recheck the route as the terrain changes.
    if (this.passive || this.ticks > steeringTicks) {
      this.target = undefined;
      this.swim = undefined;
    } else if (wet && this.ticks % 5 === 1) {
      this.target = nearestBank(bot, p);
      this.swim =
        !this.target && oxygen !== null && oxygen < 16
          ? airStep(bot, p)
          : undefined;
    }
    const step = this.swim;
    const level = step?.y === Math.floor(p.y);
    const lip =
      level &&
      p.y - step.y > 0.18 &&
      bot.blockAt(step.offset(0, 2, 0), false)?.boundingBox === "block";
    const target = level && !lip ? step.offset(0.5, 0, 0.5) : this.target;
    const dx = (target?.x ?? p.x) - p.x;
    const dz = (target?.z ?? p.z) - p.z;
    const length = Math.hypot(dx, dz);
    const sin = Math.sin(entity.yaw),
      cos = Math.cos(entity.yaw);
    const forward = -dx * sin - dz * cos;
    const right = dx * cos - dz * sin;
    const threshold = Math.max(0.15, length * 0.38);
    // Releasing too late repeatedly launches the player out of the water.
    // Keep the eyes above the surface while the feet remain immersed. At a
    // bank the extra impulse is needed to climb the lip.
    const above = bot.blockAt(p.floored().offset(0, 1, 0), false);
    const nearSurface = above && clear.has(above.name);
    // Sink first to clear a low overhang. Ascend only after crossing
    // the lip. Lateral pressure against a wall can also force a jump.
    const rise = step
      ? step.y > Math.floor(p.y)
      : this.target !== undefined ||
        !nearSurface ||
        p.y + 3 * entity.velocity.y < Math.floor(p.y) + 0.1;
    bot.setControlState("jump", wet && rise);
    bot.setControlState("forward", forward > threshold);
    bot.setControlState("back", forward < -threshold);
    bot.setControlState("right", right > threshold);
    bot.setControlState("left", right < -threshold);
  }
}
