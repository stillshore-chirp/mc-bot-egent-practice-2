import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Vec3 } from "vec3";
import pathfinder, {
  type Move,
  type PartiallyComputedPath,
} from "mineflayer-pathfinder";
import { isHandOperableDoor, isWoodenDoor } from "./navigation-movements.js";
import {
  entityEyeHeight,
  type BodyBlockCoordinates,
} from "./player-body-observation.js";

type Permit = (position: BodyBlockCoordinates) => boolean;
export type DoorSkip = "権限外" | "通行中" | "手が届かない";
export interface DoorClosure {
  readonly approach?: BodyBlockCoordinates;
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

function covered(bot: Bot, p: Vec3) {
  for (let y = 2; y <= 8; y++) {
    const block = bot.blockAt(p.offset(0, y, 0), false);
    if (!block) return false;
    if (solid(block)) return true;
  }
  return false;
}

export function indoors(bot: Bot, p = bot.entity.position.floored()) {
  if (!covered(bot, p)) return false;
  let walls = 0;
  for (const [dx, dz] of axes) {
    for (let i = 1; i <= 16; i++) {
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

function parts(bot: Bot, block: Block, open = true) {
  const state = block.getProperties();
  if (state.open !== open || state.powered !== false) return;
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
      other.open !== open ||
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

// An incomplete, powered or misaligned pair cannot secure a shelter.
export function hutDoor(bot: Bot, p: Vec3) {
  const lower = bot.blockAt(p, false);
  if (!lower || !isWoodenDoor(lower.name)) return;
  const props = lower.getProperties();
  const open = props.open === true;
  if (!parts(bot, lower, open)) return;
  return { open, facing: String(props.facing), occupied: occupied(bot, p, 2) };
}

export function occupied(bot: Bot, p: Vec3, height: number) {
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

// Search the connected indoor floor, never target the threshold itself.
// Return only the first straight leg. The next observation must validate
// the room and the door again after each move.
function indoorApproach(
  bot: Bot,
  permit: Permit,
  blocked: (p: Vec3) => boolean,
) {
  const origin = bot.entity.position.floored();
  // A player can wake up standing on a bed in a row of beds. Allow
  // descending from that platform, never climb onto beds from the floor.
  const onBed = bot.blockAt(origin, false)?.name.endsWith("_bed") === true;
  const queue = [{ p: origin, route: [] as Vec3[], bed: onBed }];
  const seen = new Set([origin.toString()]);
  for (const { p, route, bed } of queue) {
    if (route.length >= 24) continue;
    for (const [dx, dz] of axes) {
      const q = p.offset(dx, 0, dz);
      if (seen.has(q.toString())) continue;
      seen.add(q.toString());
      const foot = bot.blockAt(q, false);
      if (!foot) continue;
      if (isHandOperableDoor(foot.name) || foot.name.endsWith("_fence_gate")) {
        if (route.length < 3 || blocked(q)) continue;
        const cells = parts(bot, foot);
        if (
          !cells ||
          !cells.every((c) => permit(c.position)) ||
          occupied(bot, q, cells.length)
        )
          continue;
        const first = route[0];
        if (!first) continue;
        let goal = first;
        const leavingBed =
          onBed && bot.blockAt(first, false)?.name.endsWith("_bed");
        for (const step of route.slice(1, Math.min(route.length - 1, 10))) {
          if (leavingBed) {
            goal = step;
            if (!bot.blockAt(goal, false)?.name.endsWith("_bed")) break;
            continue;
          }
          if (
            (first.x === origin.x && step.x !== origin.x) ||
            (first.z === origin.z && step.z !== origin.z)
          )
            break;
          goal = step;
        }
        if (bot.blockAt(goal, false)?.name.endsWith("_bed")) continue;
        return { position: q, approach: goal.offset(0.5, 0, 0.5) };
      }
      const nextBed =
        bed &&
        foot.name.endsWith("_bed") &&
        foot.getProperties().occupied === false;
      if (
        (!nextBed && !/^(?:cave_)?air$/.test(foot.name)) ||
        (nextBed && bot.blockAt(q.offset(0, 2, 0), false)?.name !== "air") ||
        !/^(?:cave_)?air$/.test(
          bot.blockAt(q.offset(0, 1, 0), false)?.name ?? "",
        )
      )
        continue;
      const floor = bot.blockAt(q.offset(0, -1, 0), false);
      if (
        !floor ||
        !solid(floor) ||
        floor.name.endsWith("_trapdoor") ||
        !covered(bot, q) ||
        !permit(q)
      )
        continue;
      queue.push({ p: q, route: [...route, q], bed: nextBed });
    }
  }
}

// Pathfinder only interacts with a door when entering its cell. If it
// closes around us, a new route starts inside the collision plane's cell.
function blockedExit(
  bot: Bot,
  goal: Parameters<Bot["pathfinder"]["goto"]>[0],
  permit: Permit,
) {
  if (
    !bot.entity.onGround ||
    bot.currentWindow ||
    !(
      goal instanceof pathfinder.goals.GoalNear ||
      goal instanceof pathfinder.goals.GoalBlock
    )
  )
    return;
  const p = bot.entity.position.floored();
  const lower = bot.blockAt(p, false);
  if (!lower || !isWoodenDoor(lower.name)) return;
  const dx = goal.x - p.x,
    dz = goal.z - p.z;
  if (
    goal instanceof pathfinder.goals.GoalNear &&
    dx * dx + dz * dz + (goal.y - p.y) ** 2 <= goal.rangeSq
  )
    return;
  const { facing } = lower.getProperties();
  if (!(
    (facing === "east" && dx < 0) ||
    (facing === "west" && dx > 0) ||
    (facing === "north" && dz > 0) ||
    (facing === "south" && dz < 0)
  ))
    return;
  const halves = parts(bot, lower, false);
  if (halves?.every((b) => permit(b.position))) return halves;
}

// Pathfinder only invalidates blocks near its *current* path. Once a
// blockage sends it out through another exit, reopening the original
// passage can otherwise go unnoticed until the far door. Give the same
// goal one fresh search, never steer back to an assumed safe waypoint.
function watchReopenedPath(
  bot: Bot,
  goal: Parameters<Bot["pathfinder"]["goto"]>[0],
  current: () => boolean,
) {
  let remaining: readonly Move[] = [];
  let obstruction: Block | undefined;
  const plan = (result: PartiallyComputedPath) => {
    // The follower consumes this array as it passes each node.
    remaining = result.path;
  };
  const changed = (before: Block | null, after: Block | null) => {
    if (!before || !after || bot.pathfinder.goal !== goal) return;
    if (obstruction) {
      if (
        !after.position.equals(obstruction.position) ||
        after.stateId !== obstruction.stateId
      )
        return;
      release();
      if (
        current() &&
        !bot.pathfinder.isMining() &&
        !bot.pathfinder.isBuilding()
      )
        bot.pathfinder.setGoal(goal);
      return;
    }
    if (before.boundingBox !== "empty" || after.boundingBox !== "block") return;
    const p = after.position;
    if (
      remaining.some(
        (node) =>
          Math.floor(node.x) === p.x &&
          Math.floor(node.z) === p.z &&
          (Math.floor(node.y) === p.y || Math.floor(node.y) === p.y - 1),
      )
    )
      obstruction = before;
  };
  const release = () => {
    bot.removeListener("path_update", plan);
    bot.removeListener("blockUpdate", changed);
  };
  bot.on("path_update", plan);
  bot.on("blockUpdate", changed);
  return release;
}

export class IndoorDoors {
  private nextScan = 0;
  private nextWalk = 0;
  private waypoint: { dimension: string; position: Vec3 } | undefined;
  private readonly cooldown = new Map<string, number>();

  next(
    bot: Bot,
    permit: Permit,
    now = Date.now(),
    walk = false,
    skipped?: (reason: DoorSkip) => void,
  ): DoorClosure | undefined {
    return this.select(bot, permit, now, walk, skipped);
  }
  private select(
    bot: Bot,
    permit: Permit,
    now: number,
    walk: boolean,
    skipped?: (reason: DoorSkip) => void,
    passed?: Block,
  ): DoorClosure | undefined {
    if (!passed) {
      if (now < this.nextScan) return;
      this.nextScan = now + 1000;
    }
    if (!available(bot) || (!passed && !indoors(bot))) return;
    for (const [key, until] of this.cooldown)
      if (now >= until) this.cooldown.delete(key);
    const dimension = bot.game.dimension;
    const p = bot.entity.position.floored();
    const nearby: Block[] = [];
    if (passed) nearby.push(passed);
    else
      for (let x = -4; x <= 4; x++)
        for (let z = -4; z <= 4; z++)
          for (let y = -1; y <= 1; y++) {
            const b = bot.blockAt(p.offset(x, y, z), false);
            if (b && /_(?:door|fence_gate|trapdoor)$/u.test(b.name))
              nearby.push(b);
          }
    const distance = (b: Block) =>
      b.position.offset(0.5, 0, 0.5).distanceTo(bot.entity.position);
    let reason: DoorSkip | undefined;
    for (const b of nearby.sort((a, b) => distance(a) - distance(b))) {
      const key = dimension + "/" + b.position.toString();
      if (!passed && this.cooldown.has(key)) continue;
      const cells = parts(bot, b);
      if (!cells) continue;
      if (!cells.every((c) => permit(c.position))) {
        reason ??= "権限外";
        continue;
      }
      if (occupied(bot, b.position, cells.length)) {
        reason ??= "通行中";
        continue;
      }
      const target = cells.find((c) => reachable(bot, c));
      if (!target) {
        reason ??= "手が届かない";
        continue;
      }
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
            (passed !== undefined || indoors(bot)) &&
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
    // An indoor route may take several straight legs (e.g. stepping off
    // beds). A confirmed arrival should not yield to a new supply trip.
    const arrived =
      this.waypoint?.dimension === dimension &&
      bot.entity.position.distanceTo(this.waypoint.position) <= 0.65;
    if (!walk || (now < this.nextWalk && !arrived)) {
      if (reason) skipped?.(reason);
      return;
    }
    this.nextWalk = now + 4000;
    this.waypoint = undefined;
    const target = indoorApproach(bot, permit, (q) =>
      this.cooldown.has(dimension + "/" + q.toString()),
    );
    if (!target) {
      if (reason) skipped?.(reason);
      return;
    }
    this.waypoint = { dimension, position: target.approach };
    return { ...target, canClose: () => false, closed: () => false };
  }

  // Suspend only our own route, once clear of a threshold actually traversed.
  // Never turn around during escape, or click a door alongside the pathfinder.
  async travel(
    bot: Bot,
    goal: Parameters<Bot["pathfinder"]["goto"]>[0],
    signal: AbortSignal,
    access: Permit | undefined,
    activate: (block: Block, valid: () => boolean) => Promise<void>,
    current: () => boolean = () => true,
    light?: (at: Vec3) => (() => Promise<void>) | undefined,
  ) {
    if (!access && !light) return bot.pathfinder.goto(goal);
    const permit = access ?? (() => false);
    const dimension = bot.game.dimension;
    const stillCurrent = () =>
      !signal.aborted &&
      current() &&
      bot.game.dimension === dimension &&
      bot.health > 0;
    signal.throwIfAborted();
    const initial = access && stillCurrent() && blockedExit(bot, goal, permit);
    let opened: Block | undefined;
    if (initial && initial[0]) {
      const door = initial[0];
      await activate(door, () => {
        if (!stillCurrent()) return false;
        const live = blockedExit(bot, goal, permit);
        return (
          !!live &&
          initial.every((b, i) => {
            const half = live[i];
            return (
              half?.stateId === b.stateId && b.position.equals(half.position)
            );
          })
        );
      });
      // Wait for both server updates, including on a slow tick.
      // A second click here could close the door again.
      const deadline = Date.now() + 1500;
      for (;;) {
        if (!stillCurrent()) throw Error("route superseded");
        const live = bot.blockAt(door.position, false);
        if (
          live?.name !== door.name ||
          !initial.every((b) => permit(b.position))
        )
          throw Error("door changed");
        if (parts(bot, live)) {
          opened = live;
          break;
        }
        if (Date.now() >= deadline) throw Error("door did not open");
        await delay(50, undefined, { signal });
      }
    }
    if (light && !opened && stillCurrent())
      await light(bot.entity.position.floored())?.();
    const seen = new Set<string>();
    for (;;) {
      signal.throwIfAborted();
      if (!current()) throw Error("route superseded");
      let crossed = opened;
      opened = undefined;
      let leftRoom = !!crossed && indoors(bot);
      const transit: { pause: boolean; place?: () => Promise<void> } = {
        pause: false,
      };
      let previous = bot.entity.position.floored();
      const track = () => {
        if (
          transit.pause ||
          signal.aborted ||
          !current() ||
          (!light && seen.size >= 4)
        )
          return;
        const here = bot.entity.position.floored();
        const changed = !here.equals(previous);
        // We can land or clear the jamb while still in the same block.
        if (!changed && !crossed) return;
        const from = previous;
        previous = here;
        if (from.distanceTo(here) > 2) {
          crossed = undefined;
          return;
        }
        const block = changed ? bot.blockAt(here, false) : null;
        if (
          block &&
          (isHandOperableDoor(block.name) ||
            block.name.endsWith("_fence_gate")) &&
          seen.size < 4 &&
          !seen.has(here.toString()) &&
          parts(bot, block) &&
          permit(here)
        ) {
          crossed = block;
          leftRoom = indoors(bot, from);
          return;
        }
        if (!crossed) {
          const place = light?.(here);
          if (place) {
            transit.place = place;
            transit.pause = true;
            bot.pathfinder.setGoal(null);
          }
          return;
        }
        const range = bot.entity.position.distanceTo(
          crossed.position.offset(0.5, 0, 0.5),
        );
        if (range < 1.45) return;
        if (range > 3.6) {
          crossed = undefined;
          return;
        }
        if (
          !bot.entity.onGround ||
          (!crossed.name.endsWith("_fence_gate") &&
            !leftRoom &&
            !indoors(bot, here)) ||
          !stillCurrent() ||
          occupied(bot, crossed.position, 2)
        )
          return;
        seen.add(crossed.position.toString());
        transit.pause = true;
        bot.pathfinder.setGoal(null);
      };
      const stopWatching = watchReopenedPath(bot, goal, stillCurrent);
      bot.on("move", track);
      try {
        await bot.pathfinder.goto(goal);
      } catch (error) {
        if (
          !transit.pause ||
          !(error instanceof Error) ||
          error.name !== "GoalChanged"
        )
          throw error;
      } finally {
        stopWatching();
        bot.removeListener("move", track);
      }
      if (transit.place && stillCurrent()) {
        await transit.place();
        continue;
      }
      if (!transit.pause || !crossed) return;
      const door = this.select(
        bot,
        permit,
        Date.now(),
        false,
        undefined,
        crossed,
      );
      if (!door) continue;
      const valid = () => stillCurrent() && door.canClose(bot);
      if (!valid()) continue;
      const target = bot.blockAt(
        crossed.position.offset(0, door.position.y - crossed.position.y, 0),
      );
      if (!target) continue;
      await activate(target, valid);
      for (let i = 0; i < 6 && !door.closed(bot); i++)
        await delay(50, undefined, { signal });
    }
  }
}
