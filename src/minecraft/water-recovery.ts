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
        bot.blockAt(bot.entity.position.floored().offset(0, 2, 0), false)
          ?.name === "water"))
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
    if (this.passive || this.ticks > steeringTicks) this.target = undefined;
    else if (wet && this.ticks % 5 === 1) this.target = nearestBank(bot, p);
    const dx = (this.target?.x ?? p.x) - p.x;
    const dz = (this.target?.z ?? p.z) - p.z;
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
    const rise =
      this.target !== undefined ||
      !nearSurface ||
      p.y + 3 * entity.velocity.y < Math.floor(p.y) + 0.1;
    bot.setControlState("jump", wet && rise);
    bot.setControlState("forward", forward > threshold);
    bot.setControlState("back", forward < -threshold);
    bot.setControlState("right", right > threshold);
    bot.setControlState("left", right < -threshold);
  }
}
