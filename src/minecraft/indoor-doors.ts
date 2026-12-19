import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import { isHandOperableDoor } from "./navigation-movements.js";
import {
  entityEyeHeight,
  type BodyBlockCoordinates,
} from "./player-body-observation.js";

type Permit = (position: BodyBlockCoordinates) => boolean;
export interface DoorClosure {
  readonly position: BodyBlockCoordinates;
  canClose(bot: Bot): boolean;
  closed(bot: Bot): boolean;
}

const axes = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
function solid(b: Block | null) {
  return b?.boundingBox === "block" && !b.name.endsWith("_leaves");
}

// A small, loaded enclosure is sufficient; no bed, remembered home or
// player-built material is required. Never search or walk to a distant door.
function indoors(bot: Bot) {
  const p = bot.entity.position.floored();
  let roof = false;
  for (let y = 2; y <= 8; y++) {
    const block = bot.blockAt(p.offset(0, y, 0), false);
    if (!block) return false;
    if (solid(block)) {
      roof = true;
      break;
    }
  }
  if (!roof) return false;
  let walls = 0;
  for (const [dx, dz] of axes) {
    for (let i = 1; i <= 8; i++) {
      const b = bot.blockAt(p.offset(i * dx, 1, i * dz), false);
      if (!b) break;
      if (solid(b)) {
        walls++;
        break;
      }
    }
  }
  return walls >= 3;
}

function parts(bot: Bot, block: Block) {
  const state = block.getProperties();
  if (state.open !== true || state.powered !== false) return;
  const p = block.position;
  // Using an axe or honeycomb on copper can change the surface instead.
  if (
    block.name.includes("copper_") &&
    (bot.heldItem?.name.endsWith("_axe") || bot.heldItem?.name === "honeycomb")
  )
    return;
  if (isHandOperableDoor(block.name)) {
    if (state.half !== "lower") return;
    const upper = bot.blockAt(p.offset(0, 1, 0), false);
    if (upper?.name !== block.name) return;
    const other = upper.getProperties();
    if (
      other.half !== "upper" ||
      other.facing !== state.facing ||
      other.hinge !== state.hinge ||
      other.open !== true ||
      other.powered !== false
    )
      return;
    return [block, upper];
  }
  if (block.name.endsWith("_fence_gate")) return [block];
  // A vertical decorative trapdoor or a water barrier is not an entrance.
  if (
    block.name.endsWith("_trapdoor") &&
    block.name !== "iron_trapdoor" &&
    state.waterlogged === false &&
    ["ladder", "scaffolding"].includes(
      bot.blockAt(p.offset(0, -1, 0), false)?.name ?? "",
    )
  )
    return [block];
}

function occupied(bot: Bot, p: Vec3, height: number) {
  for (const e of [bot.entity, ...Object.values(bot.entities)]) {
    if (
      !e.isValid ||
      e.name === "item" ||
      e.type === "projectile" ||
      e.height <= 0
    )
      continue;
    const margin =
      (e.width > 0 ? e.width : 0.6) / 2 +
      (e === bot.entity ? 0.12 : e.type === "player" ? 1 : 0.35);
    if (
      Math.abs(e.position.x - p.x - 0.5) < 0.5 + margin &&
      Math.abs(e.position.z - p.z - 0.5) < 0.5 + margin &&
      e.position.y < p.y + height + 0.25 &&
      e.position.y + e.height > p.y - 0.25
    )
      return true;
  }
  return false;
}

function available(bot: Bot) {
  const physics = bot.entity as Bot["entity"] & {
    isInWater?: boolean;
    isInLava?: boolean;
  };
  return (
    bot.entity.onGround &&
    !bot.currentWindow &&
    !bot.isSleeping &&
    !bot.pathfinder.isMoving() &&
    !bot.getControlState("sneak") &&
    !physics.isInWater &&
    !physics.isInLava &&
    bot.health > 0
  );
}
function reachable(bot: Bot, b: Block) {
  const eye = bot.entity.position.offset(0, entityEyeHeight(bot.entity), 0);
  return (
    eye.distanceTo(b.position.offset(0.5, 0.5, 0.5)) <= 4.5 &&
    bot.canSeeBlock(b)
  );
}

export class IndoorDoors {
  private nextScan = 0;
  private readonly cooldown = new Map<string, number>();

  next(bot: Bot, permit: Permit, now = Date.now()): DoorClosure | undefined {
    if (now < this.nextScan) return;
    this.nextScan = now + 1000;
    if (!available(bot) || !indoors(bot)) return;
    for (const [key, until] of this.cooldown)
      if (now >= until) this.cooldown.delete(key);
    const dimension = bot.game.dimension;
    const p = bot.entity.position.floored();
    const nearby: Block[] = [];
    for (let x = -4; x <= 4; x++)
      for (let z = -4; z <= 4; z++)
        for (let y = -1; y <= 1; y++) {
          const b = bot.blockAt(p.offset(x, y, z), false);
          if (b && /_(?:door|fence_gate|trapdoor)$/u.test(b.name))
            nearby.push(b);
        }
    const distance = (b: Block) =>
      b.position.offset(0.5, 0, 0.5).distanceTo(bot.entity.position);
    for (const b of nearby.sort((a, b) => distance(a) - distance(b))) {
      const key = dimension + "/" + b.position.toString();
      if (this.cooldown.has(key)) continue;
      const cells = parts(bot, b);
      if (
        !cells ||
        !cells.every((c) => permit(c.position)) ||
        occupied(bot, b.position, cells.length)
      )
        continue;
      const target = cells.find((c) => reachable(bot, c));
      if (!target) continue;
      const { x, y, z } = target.position;
      // A rejected interaction or another player's reopening must not cause
      // a rapid stream of toggle packets.
      this.cooldown.set(key, now + 30000);
      const current = (other: Bot) =>
        other === bot && other.game.dimension === dimension;
      return {
        position: { x, y, z },
        canClose(other) {
          return (
            current(other) &&
            available(bot) &&
            indoors(bot) &&
            parts(bot, b) !== undefined &&
            cells.every(
              (c) =>
                permit(c.position) &&
                bot.blockAt(c.position, false)?.stateId === c.stateId,
            ) &&
            !occupied(bot, b.position, cells.length) &&
            reachable(bot, target)
          );
        },
        closed(other) {
          return (
            current(other) &&
            cells.every((c) => {
              const after = bot.blockAt(c.position, false);
              if (after?.name !== c.name) return false;
              const state = after.getProperties(),
                before = c.getProperties();
              return (
                state.open === false &&
                state.powered === false &&
                state.half === before.half &&
                state.facing === before.facing &&
                state.hinge === before.hinge
              );
            })
          );
        },
      };
    }
  }
}
