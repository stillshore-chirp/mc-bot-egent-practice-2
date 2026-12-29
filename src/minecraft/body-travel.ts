import { navigate, type Access } from "./terrain-route.js";
import { findBlocksByName } from "./block-search.js";
import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import type { goals as GoalTypes } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { sameMinecraftIdentity } from "../domain/minecraft-identity.js";
import type { PlayerOperation } from "./player-body-schema.js";
import {
  entityEyeHeight,
  visibleIronFace,
  oreAim,
  travelThreat,
  type BodyBlockCoordinates,
  type PlayerBodyObservation,
} from "./player-body-observation.js";
import { occupied } from "./indoor-doors.js";
import { doorState, openPassage } from "./door-passage.js";
import { NavigationMovements } from "./navigation-movements.js";
import {
  type PacketClient,
  throwIfAborted,
  waitTicks,
  performRouteEdit,
  type ActionHooks,
  type ActiveOperation,
  goals,
  abortError,
  interactRange,
  waitForPhysicsTick,
  activateBlockCancellable,
  isAbortSignalAborted,
  requireVisibleEntity,
  waitForAction,
} from "./body-action.js";

const bodyControls = [
  "forward",
  "back",
  "left",
  "right",
  "jump",
  "sprint",
  "sneak",
] as const;

// Mineflayer suspends pedestrian physics while mounted. The controlling
// passenger supplies the boat's water motion; player input alone does not
// integrate a boat on a Java server. Stop at the first non-water footprint.
async function paddle(
  bot: Bot,
  boat: Entity,
  ticks: number,
  signal: AbortSignal,
  course?: BodyBlockCoordinates,
) {
  const client = bot._client as unknown as PacketClient;
  const heading = course ? Math.atan2(-course.x, -course.z) : boat.yaw;
  let yaw = boat.yaw;
  const dx = -Math.sin(heading),
    dz = -Math.cos(heading);
  let speed = 0;
  const wet = (p: Vec3) => {
    for (const x of [-0.688, 0.688])
      for (const z of [-0.688, 0.688]) {
        const water = p.offset(x, 0, z).floored();
        if (
          bot.blockAt(water)?.name !== "water" ||
          bot.blockAt(water.offset(0, 1, 0))?.boundingBox !== "empty" ||
          bot.blockAt(water.offset(0, 2, 0))?.boundingBox !== "empty"
        )
          return false;
      }
    return true;
  };
  const corrected = () => {
    state.stop = true;
  };
  const state = { stop: false };
  client.on("vehicle_move", corrected);
  try {
    for (let i = 0; i < ticks; i++) {
      throwIfAborted(signal);
      if (
        state.stop ||
        bot.entity.vehicle !== boat ||
        boat.passengers[0] !== bot.entity ||
        !boat.isValid
      )
        break;
      const turn = Math.atan2(Math.sin(heading - yaw), Math.cos(heading - yaw));
      const turning = Math.abs(turn) > 0.001;
      yaw += Math.max(-0.15, Math.min(0.15, turn));
      speed = turning ? 0 : 0.9 * speed + 0.04;
      let next = boat.position.offset(dx * speed, 0, dz * speed);
      // Complete the fractional final stroke close enough to step ashore.
      if (!wet(next)) {
        if (!wet(boat.position)) break;
        let low = 0,
          high = speed;
        for (let n = 0; n < 7; n++) {
          const half = (low + high) / 2;
          if (wet(boat.position.offset(dx * half, 0, dz * half))) low = half;
          else high = half;
        }
        if (low < 0.005) break;
        next = boat.position.offset(dx * low, 0, dz * low);
      }
      bot.moveVehicle(turning ? Math.sign(turn) : 0, turning ? 0 : 1);
      client.write("steer_boat", {
        leftPaddle: !turning || turn < 0,
        rightPaddle: !turning || turn > 0,
      });
      // The server uses the rider's heading, not the hull, to choose
      // a dismount point. Keep the driver facing the new bank on return.
      if (course && (turning || i === 0 || i % 10 === 0)) {
        await bot.look(yaw, 0, true);
        client.write("look", {
          yaw: ((Math.PI - yaw) * 180) / Math.PI,
          pitch: 0,
          onGround: false,
          flags: { onGround: false, hasHorizontalCollision: false },
        });
      }
      client.write("vehicle_move", {
        x: next.x,
        y: next.y,
        z: next.z,
        yaw: ((Math.PI - yaw) * 180) / Math.PI,
        pitch: 0,
        onGround: false,
      });
      boat.yaw = yaw;
      boat.position.set(next.x, next.y, next.z);
      await waitTicks(1, signal);
    }
  } finally {
    client.removeListener("vehicle_move", corrected);
    client.write("steer_boat", { leftPaddle: false, rightPaddle: false });
    bot.moveVehicle(0, 0);
  }
}

// A lighting stop belongs to this move. Losing a placement never queues a
// separate trip or restarts the move timeout. Avoid retrying a failed stop.
function routeLighting(
  bot: Bot,
  access: Access,
  signal: AbortSignal,
  target: { x: number; z: number },
) {
  const dimension = bot.game.dimension;
  const hp = bot.health;
  let failed = false;
  const attempted = new Set<string>();
  const current = () =>
    !signal.aborted &&
    bot.game.dimension === dimension &&
    bot.health >= hp &&
    !bot.currentWindow
      ? access()
      : undefined;
  // A threat can appear after dispatch, including on legs that have
  // no separate contact monitor. Recheck before interrupting and placing.
  const clear = () => {
    try {
      return travelThreat(bot, target) === undefined;
    } catch {
      return false;
    }
  };
  return (feet: Vec3) => {
    if (
      failed ||
      !bot.entity.onGround ||
      attempted.has(feet.toString()) ||
      !bot.inventory.items().some((i) => i.name === "torch") ||
      bot.pathfinder.isMining() ||
      bot.pathfinder.isBuilding()
    )
      return;
    const policy = current();
    if (!policy?.canLight || !policy.lit || policy.stock("torch") <= 4) return;
    const at = [
      feet.offset(0, 0, 1),
      feet.offset(0, 0, -1),
      feet.offset(1, 0, 0),
      feet.offset(-1, 0, 0),
    ].find((q) => policy.canLight?.(q) && !occupied(bot, q, 1));
    if (!at || !clear()) return;
    attempted.add(feet.toString());
    return async () => {
      const before = current();
      const target = bot.blockAt(at, false);
      if (
        !before?.canLight?.(at) ||
        !target ||
        !bot.entity.position.floored().equals(feet)
      )
        return;
      const held = bot.heldItem;
      const slot = held?.slot;
      failed = true;
      try {
        await performRouteEdit(
          bot,
          {
            kind: "place",
            at,
            from: feet,
            state: target.stateId,
            item: "torch",
            face: new Vec3(0, 1, 0),
          },
          () => (clear() ? current() : undefined),
          signal,
        );
        if (bot.blockAt(at, false)?.name === "torch" && current()) {
          await before.lit?.(at, () => !!current());
          failed = false;
        }
      } catch {
        signal.throwIfAborted();
      } finally {
        if (
          held &&
          held.name !== "torch" &&
          slot !== undefined &&
          current()?.equip(held.name) &&
          bot.heldItem?.name === "torch"
        ) {
          const prior = bot.inventory.slots[slot];
          if (prior?.name === held.name)
            await bot.equip(prior, "hand").catch(() => signal.throwIfAborted());
        }
      }
    };
  };
}

type TravelHooks = Pick<
  ActionHooks,
  | "doors"
  | "emit"
  | "isCurrentAction"
  | "ownerUsername"
  | "tryMoveRelativeLeadInput"
>;

// A hop can leave the pathfinder's current node. Finish the checked
// straight segment before handing the final approach back to it.
async function runStraight(
  hooks: TravelHooks,
  bot: Bot,
  target: BodyBlockCoordinates,
  active: ActiveOperation,
  signal: AbortSignal,
  allowed: (p: BodyBlockCoordinates) => boolean,
) {
  const start = bot.entity.position.floored();
  const dx = Math.sign(Math.floor(target.x) - start.x),
    dz = Math.sign(Math.floor(target.z) - start.z);
  if (Math.abs(dx) + Math.abs(dz) !== 1 || target.y !== start.y) return;
  const floor = (p: Vec3) => {
    const b = bot.blockAt(p.offset(0, -1, 0), false);
    return (
      b?.boundingBox === "block" &&
      b.name !== "magma_block" &&
      allowed(p) &&
      [0, 1].every(
        (h) => bot.blockAt(p.offset(0, h, 0), false)?.name === "air",
      )
    );
  };
  let started = false;
  let jump = false;
  try {
    for (let tick = 0; tick < 90; tick++) {
      if (!hooks.isCurrentAction(bot, signal, active)) throw abortError(signal);
      const p = bot.entity.position,
        feet = p.floored();
      const gap = (target.x - p.x) * dx + (target.z - p.z) * dz;
      if (
        gap < 0.9 ||
        Math.abs((target.x - p.x) * dz + (target.z - p.z) * dx) > 0.5 ||
        p.y < start.y - 0.1 ||
        p.y > start.y + 1.5
      )
        break;
      if (bot.entity.onGround) {
        const remaining =
          (Math.floor(target.x) - feet.x) * dx +
          (Math.floor(target.z) - feet.z) * dz;
        if (
          feet.y !== start.y ||
          ![0, 1, 2, 3, 4, 5].every(
            (i) => i > remaining || floor(feet.offset(i * dx, 0, i * dz)),
          )
        )
          break;
        // Sprint under the overhang. Only jump once the entire arc clears it.
        jump =
          gap >= 5 &&
          [0, 1, 2, 3, 4, 5].every((i) =>
            [2, 3].every(
              (h) =>
                bot.blockAt(feet.offset(i * dx, h, i * dz), false)?.name ===
                "air",
            ),
          );
        // Approach the centreline before leaving the ground. Check
        // the extra strip when the player overlaps the adjacent cell.
        const side = (target.x - p.x) * dz + (target.z - p.z) * dx;
        if (Math.abs(side) > 0.19) {
          const n = -Math.sign(side);
          if (
            ![0, 1, 2, 3].every(
              (i) =>
                i > remaining ||
                floor(feet.offset(i * dx + n * dz, 0, i * dz + n * dx)),
            )
          )
            break;
          jump = false;
        }
        await bot.look(
          Math.atan2(-dx - (side * dz) / 2, -dz - (side * dx) / 2),
          0,
          true,
        );
        if (!hooks.isCurrentAction(bot, signal, active))
          throw abortError(signal);
        started = true;
        bot.setControlState("forward", true);
        bot.setControlState("sprint", true);
      }
      if (!started) return;
      bot.setControlState("jump", jump && tick > 1 && bot.entity.onGround);
      await waitForPhysicsTick(bot, signal);
    }
  } finally {
    if (started && hooks.isCurrentAction(bot, signal, active)) {
      bot.setControlState("jump", false);
      bot.setControlState("sprint", false);
      bot.setControlState("forward", false);
    }
  }
}

export async function dispatchTravel(
  hooks: TravelHooks,
  bot: Bot,
  operation: Extract<
    PlayerOperation,
    {
      kind:
        | "move_to"
        | "move_relative"
        | "follow_owner"
        | "control"
        | "mount"
        | "dismount"
        | "move_vehicle"
        | "elytra_fly";
    }
  >,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  switch (operation.kind) {
    case "move_to":
    case "move_relative": {
      const target =
        operation.kind === "move_to"
          ? operation.position
          : active.resolvedMoveTarget;
      if (target === undefined)
        throw new Error("Relative movement target was not initialized");
      const goal = new goals.GoalNear(
        target.x,
        target.y,
        target.z,
        operation.range,
      );
      if (operation.kind === "move_relative") {
        await hooks.tryMoveRelativeLeadInput(bot, target, signal, active);
        if (!hooks.isCurrentAction(bot, signal, active)) {
          if (signal.aborted) throw abortError(signal);
          throw new Error(
            "The Minecraft life or connection changed before relative pathfinding started.",
          );
        }
      }
      let latestPathUpdateStatus: string | undefined;
      let observingPathUpdates = true;
      const capturePathUpdate = (results: {
        readonly status: string;
        readonly path?: readonly unknown[];
      }) => {
        latestPathUpdateStatus = results.status;
        if (
          results.status === "noPath" ||
          results.status === "timeout" ||
          results.status === "success" ||
          results.status === "partial"
        ) {
          hooks.emit({
            type: "operation_path_updated",
            at: new Date().toISOString(),
            operationId: active.id,
            operation: operation.kind,
            status: results.status,
            pathLength: Array.isArray(results.path) ? results.path.length : 0,
          });
        }
      };
      const stopObservingPathUpdates = () => {
        if (!observingPathUpdates) return;
        observingPathUpdates = false;
        bot.removeListener("path_update", capturePathUpdate);
        signal.removeEventListener("abort", stopObservingPathUpdates);
      };
      const gap = active.checks?.escapeGap;
      const moves = bot.pathfinder.movements;
      const crossing = active.checks?.timberWater;
      if ((gap || crossing) && !(moves instanceof NavigationMovements))
        throw new Error("Missing protected escape navigation");
      const releaseWater =
        crossing && moves instanceof NavigationMovements
          ? moves.limitWater(crossing)
          : undefined;
      const release =
        gap && moves instanceof NavigationMovements
          ? moves.maintainGap(gap)
          : undefined;
      bot.on("path_update", capturePathUpdate);
      if (signal.aborted) stopObservingPathUpdates();
      else
        signal.addEventListener("abort", stopObservingPathUpdates, {
          once: true,
        });
      // Only this short local escape can sprint. Keep the navigation
      // exclusions and restore the same movement policy on every exit.
      const policy =
        active.checks?.escapeSprint && operation.kind === "move_to"
          ? bot.pathfinder.movements
          : undefined;
      const sprint = policy?.allowSprinting;
      const ore = active.checks?.onReachableIron;
      let lastScan: Vec3 | undefined;
      const ironMonitor =
        ore && operation.kind === "move_to"
          ? setInterval(() => {
              if (
                !hooks.isCurrentAction(bot, signal, active) ||
                (bot.entity as { isInWater?: boolean }).isInWater
              )
                return;
              const pos = bot.entity.position;
              if (lastScan && pos.distanceTo(lastScan) < 0.5) return;
              lastScan = pos.clone();
              const eye = pos.offset(0, entityEyeHeight(bot.entity), 0);
              let target;
              try {
                [target] = findBlocksByName(bot, {
                  maxDistance: 6,
                  count: 1,
                  spherical: true,
                  matchesName: (n) =>
                    n === "iron_ore" || n === "deepslate_iron_ore",
                  matchesBlock: (b) =>
                    eye.distanceTo(oreAim(b.position)) <= interactRange &&
                    !b.position.equals(pos.floored().offset(0, -1, 0)) &&
                    (bot.canSeeBlock(b) || !!visibleIronFace(bot, b)),
                });
              } catch {
                return;
              }
              if (!target) return;
              clearInterval(ironMonitor);
              ore({ x: target.x, y: target.y, z: target.z });
            }, 150)
          : undefined;
      const interrupt = active.checks?.onTravelThreat;
      const monitor =
        interrupt && operation.kind === "move_to"
          ? setInterval(() => {
              if (!hooks.isCurrentAction(bot, signal, active)) return;
              let id;
              try {
                id = travelThreat(
                  bot,
                  operation.position,
                  active.checks?.travelContact,
                active.checks?.watchThrower,
                );
              } catch {
                return;
              } // The chunk or entity may have unloaded mid-step.
              if (id === undefined) return;
              clearInterval(monitor);
              interrupt(id);
            }, 100)
          : undefined;
      try {
        if (signal.aborted) return;
        if (policy) policy.allowSprinting = true;
        if (
          policy &&
          active.checks?.runningJump &&
          operation.kind === "move_to"
        ) {
          await runStraight(
            hooks,
            bot,
            target,
            active,
            signal,
            active.checks.runningJump,
          );
          if (!hooks.isCurrentAction(bot, signal, active))
            throw abortError(signal);
        }
        if (active.checks?.surfaceSwim && operation.kind === "move_to") {
          const valid = active.checks.surfaceSwim;
          const start = bot.entity.position.clone();
          if (
            Math.hypot(target.x - start.x, target.z - start.z) > 7 ||
            !valid()
          )
            throw new Error("Unsafe surface leg");
          // Pull clear of the corner before jumping onto an adjacent
          // lip. At the edge of a narrow opening the player's shoulder
          // can overlap the wall beside the target.
          const center = start.floored().offset(0.5, 0, 0.5);
          const landing = target.y === center.y + 1;
          let align =
            landing &&
            Math.abs(target.x - center.x) + Math.abs(target.z - center.z) === 1;
          try {
            for (let tick = 0; tick < 110; tick++) {
              if (!hooks.isCurrentAction(bot, signal, active))
                throw abortError(signal);
              const pos = bot.entity.position;
              if (
                align &&
                (Math.hypot(center.x - pos.x, center.z - pos.z) < 0.14 ||
                  tick >= 12)
              )
                align = false;
              const aim = align ? center : target;
              const dx = aim.x - pos.x,
                dz = aim.z - pos.z;
              const distance = Math.hypot(dx, dz);
              // Match the block used by post-action verification. A bob
              // just below the surface still occupies the lower cell.
              if (
                !align &&
                distance < 0.38 &&
                Math.abs(target.y - pos.y) < 0.45 &&
                Math.floor(pos.y) === Math.floor(target.y)
              ) {
                if (!landing) return;
                if (!valid()) throw new Error("Shore blocked");
                if (
                  bot.entity.onGround &&
                  !(bot.entity as { isInWater?: boolean }).isInWater
                )
                  return;
                bot.setControlState("forward", false);
                bot.setControlState("jump", false);
                await waitForPhysicsTick(bot, signal);
                continue;
              }
              // The swim already steers up to breathe. Yield to an actual
              // recovery interrupt or a lost surface, not a health estimate.
              if (!valid() || pos.y < start.y - 1.25)
                throw new Error("Surface leg interrupted");
              if (align || distance > 0.25)
                await bot.look(Math.atan2(-dx, -dz), 0, true);
              if (!hooks.isCurrentAction(bot, signal, active))
                throw abortError(signal);
              // Walk off the lip. Jumping from a dry shoreline makes the
              // initial plunge too deep to keep surface control.
              bot.setControlState(
                "jump",
                !align &&
                  (active.checks.homeSurface === undefined ||
                    (bot.entity as { isInWater?: boolean }).isInWater ===
                      true ||
                    pos.y < active.checks.homeSurface - 0.1),
              );
              bot.setControlState("forward", align || distance > 0.25);
              await waitForPhysicsTick(bot, signal);
            }
            throw new Error("Surface leg stalled");
          } finally {
            if (hooks.isCurrentAction(bot, signal, active)) {
              bot.setControlState("forward", false);
              bot.setControlState("jump", false);
            }
          }
        }
        try {
          const current = () => hooks.isCurrentAction(bot, signal, active);
          const access = () =>
            current() ? active.checks?.terrain?.() : undefined;
          const light =
            active.checks?.routeLighting &&
            !gap &&
            !crossing &&
            !policy &&
            !active.checks.workshopDoor
              ? routeLighting(bot, access, signal, target)
              : undefined;
          const walk = (leg: GoalTypes.Goal) =>
            hooks
              .doors()
              .travel(
                bot,
                leg,
                signal,
                active.checks?.securePassage,
                (block, valid) =>
                  activateBlockCancellable(
                    bot,
                    block,
                    signal,
                    undefined,
                    1,
                    valid,
                  ),
                current,
                light,
              );
          const gate = active.checks?.workshopDoor;
          if (gate && !gate.cross && active.checks?.terrain) {
            // The workshop waypoint can itself be behind a fenced yard.
            // Preserve its walk-only contract except for permitted gates.
            const permit = active.checks.securePassage;
            if (!permit?.(gate.door)) throw Error("Workshop route changed");
            await navigate(
              bot,
              goal,
              signal,
              () => {
                const policy = access();
                if (!policy || !permit(gate.door)) return;
                return {
                  ...policy,
                  stock: () => 0,
                  dig: () => false,
                  place: () => false,
                  use: (p) => permit(p) && !!policy.use?.(p),
                };
              },
              walk,
              (edit, current) => performRouteEdit(bot, edit, current, signal),
            );
          } else if (gate) {
            const permit = active.checks?.securePassage;
            if (!permit?.(gate.door)) throw Error("Workshop route changed");
            const open = () =>
              openPassage(
                bot,
                target,
                signal,
                (block, face, check) =>
                  activateBlockCancellable(
                    bot,
                    block,
                    signal,
                    undefined,
                    face,
                    check,
                  ),
                { door: gate.door, permit },
              );
            if (gate.cross && !(await open()))
              throw Error("Workshop gate unavailable");
            if (gate.cross && gate.clearDirt) {
              const from = bot.entity.position.floored();
              const door = new Vec3(gate.door.x, gate.door.y, gate.door.z);
              const at = door.plus(door.minus(from));
              const obstruction = bot.blockAt(at, false);
              if (
                from.y !== door.y ||
                from.distanceTo(door) !== 1 ||
                !at.equals(new Vec3(target.x, target.y, target.z).floored()) ||
                obstruction?.name !== "dirt" ||
                bot.blockAt(at.offset(0, -1, 0), false)?.boundingBox !==
                  "block" ||
                bot.blockAt(at.offset(0, 1, 0), false)?.boundingBox !== "empty"
              )
                throw Error("Workshop landing changed");
              const current = () =>
                hooks.isCurrentAction(bot, signal, active) &&
                permit(door) &&
                permit(door.offset(0, 1, 0)) &&
                permit(at)
                  ? active.checks?.terrain?.()
                  : undefined;
              active.routeEditStarted = true;
              await performRouteEdit(
                bot,
                { kind: "dig", at, from, state: obstruction.stateId },
                current,
                signal,
              );
              if (bot.blockAt(at, false)?.name !== "air" || !current())
                throw Error("Workshop landing still blocked");
              // A slow dig can outlast the button pulse.
              if (
                !doorState((p) => bot.blockAt(p, false), door, true) &&
                !(await open())
              )
                throw Error("Workshop gate closed");
            }
            await walk(goal);
          } else if (active.checks?.terrain) {
            await navigate(bot, goal, signal, access, walk, (edit, current) => {
              active.routeEditStarted = true;
              return performRouteEdit(bot, edit, current, signal);
            });
          } else await walk(goal);
        } catch (error) {
          if (
            !isAbortSignalAborted(signal) &&
            latestPathUpdateStatus === "noPath"
          ) {
            if (
              operation.kind === "move_to" &&
              active.checks?.allowDoorControls &&
              (await openPassage(bot, target, signal, (block, face, check) =>
                activateBlockCancellable(
                  bot,
                  block,
                  signal,
                  undefined,
                  face,
                  check,
                ),
              ))
            ) {
              throwIfAborted(signal);
              latestPathUpdateStatus = undefined;
              await hooks
                .doors()
                .travel(
                  bot,
                  goal,
                  signal,
                  active.checks.securePassage,
                  (block, valid) =>
                    activateBlockCancellable(
                      bot,
                      block,
                      signal,
                      undefined,
                      1,
                      valid,
                    ),
                );
              return;
            }
            const noPath = new Error("No path to the goal!");
            if (operation.kind === "move_relative") noPath.name = "NoPath";
            throw noPath;
          }
          if (
            !isAbortSignalAborted(signal) &&
            latestPathUpdateStatus === "timeout"
          ) {
            const timeout = new Error(
              "Pathfinder timed out before confirming the requested goal.",
            );
            timeout.name = "Timeout";
            throw timeout;
          }
          throw error;
        }
        if (latestPathUpdateStatus === "noPath") {
          const error = new Error("No path to the goal!");
          if (operation.kind === "move_relative") error.name = "NoPath";
          throw error;
        }
        if (latestPathUpdateStatus === "timeout") {
          const error = new Error(
            "Pathfinder timed out before confirming the requested goal.",
          );
          error.name = "Timeout";
          throw error;
        }
      } finally {
        clearInterval(ironMonitor);
        clearInterval(monitor);
        if (policy && sprint !== undefined) policy.allowSprinting = sprint;
        releaseWater?.();
        release?.();
        stopObservingPathUpdates();
      }
      return;
    }
    case "follow_owner":
      await followOwner(hooks, bot, signal, active);
      return;
    case "control":
      for (const control of bodyControls)
        bot.setControlState(control, operation.controls[control] ?? false);
      await waitTicks(operation.ticks, signal);
      return;
    case "mount": {
      const entity = requireVisibleEntity(
        bot,
        operation.entityId,
        interactRange,
      );
      if (entity.name?.endsWith("_boat")) {
        if (entity.passengers.length) throw Error("Boat occupied");
        await waitForAction(
          bot.activateEntityAt(entity, entity.position.offset(0, 0.25, 0)),
          signal,
        );
        await waitTicks(5, signal);
        if (bot.entity.vehicle === entity) return;
      }
      bot.mount(entity);
      await waitTicks(4, signal);
      return;
    }
    case "dismount":
      if ((bot.entity.vehicle as Entity | null)?.name?.endsWith("_boat")) {
        const client = bot._client as unknown as PacketClient;
        const boat = bot.entity.vehicle;
        const leave = (packet: unknown) => {
          const data = packet as { entityId: number; passengers: number[] };
          if (
            data.entityId !== boat.id ||
            data.passengers.includes(bot.entity.id) ||
            bot.entity.vehicle !== boat
          )
            return;
          Reflect.deleteProperty(bot.entity, "vehicle");
          Reflect.set(bot, "vehicle", null);
          boat.passengers = boat.passengers.filter((e) => e !== bot.entity);
          bot.emit("dismount", boat);
        };
        client.on("set_passengers", leave);
        try {
          client.write("player_input", { inputs: { shift: true } });
          await waitTicks(5, signal);
        } finally {
          client.write("player_input", { inputs: {} });
          client.removeListener("set_passengers", leave);
        }
        return;
      }
      bot.dismount();
      await waitTicks(2, signal);
      return;
    case "move_vehicle":
      if (
        (bot.entity.vehicle as Entity | null)?.name?.endsWith("_boat") &&
        operation.left === 0 &&
        operation.forward === 1
      ) {
        return paddle(
          bot,
          bot.entity.vehicle,
          operation.ticks,
          signal,
          active.checks?.boatCourse,
        );
      }
      for (let tick = 0; tick < operation.ticks; tick += 1) {
        if (signal.aborted) throw abortError(signal);
        bot.moveVehicle(operation.left, operation.forward);
        await waitTicks(1, signal);
      }
      bot.moveVehicle(0, 0);
      return;
    case "elytra_fly":
      await bot.elytraFly();
      return;
  }
  operation satisfies never;
}

export function confirmTravel(
  operation: Extract<
    PlayerOperation,
    {
      kind:
        | "move_to"
        | "move_relative"
        | "control"
        | "mount"
        | "dismount"
        | "move_vehicle"
        | "elytra_fly";
    }
  >,
  before: PlayerBodyObservation,
  after: PlayerBodyObservation,
): boolean {
  const beforePos = before.self.position;
  const afterPos = after.self.position;
  const moved =
    Math.hypot(
      afterPos.x - beforePos.x,
      afterPos.y - beforePos.y,
      afterPos.z - beforePos.z,
    ) > 0.15;
  switch (operation.kind) {
    case "move_to":
    case "move_relative": {
      const target =
        operation.kind === "move_to"
          ? operation.position
          : {
              x: beforePos.x + operation.offset.x,
              y: beforePos.y + operation.offset.y,
              z: beforePos.z + operation.offset.z,
            };
      const dx = Math.floor(afterPos.x) - Math.floor(target.x);
      const dy = Math.floor(afterPos.y) - Math.floor(target.y);
      const dz = Math.floor(afterPos.z) - Math.floor(target.z);
      const arrived =
        dx * dx + dy * dy + dz * dz <= operation.range * operation.range;
      return operation.kind === "move_relative" ? arrived && moved : arrived;
    }
    case "control":
    case "move_vehicle":
    case "elytra_fly":
      return (
        moved ||
        Math.hypot(
          after.self.velocity.x,
          after.self.velocity.y,
          after.self.velocity.z,
        ) > 0.1
      );
    case "mount":
      return after.self.mountedEntityId === operation.entityId;
    case "dismount":
      return (
        before.self.mountedEntityId !== null &&
        after.self.mountedEntityId === null
      );
  }
}

async function followOwner(
  hooks: TravelHooks,
  bot: Bot,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  const ownerUsername = hooks.ownerUsername();
  if (ownerUsername === undefined)
    throw new Error("Owner identity is not configured for following.");

  const findOwnerEntity = (): Entity | undefined => {
    const player = Object.entries(bot.players).find(([username]) =>
      sameMinecraftIdentity(username, ownerUsername),
    )?.[1];
    const entity = player?.entity;
    return entity !== undefined && bot.entities[entity.id] === entity
      ? entity
      : undefined;
  };

  let owner = findOwnerEntity();
  if (owner === undefined)
    throw new Error("Configured owner is not currently tracked by Mineflayer.");
  const path = { blocked: false };
  const onPath = ({ status }: { status: string }) => {
    path.blocked = status === "noPath" || status === "timeout";
  };
  const access = active.checks?.terrain;
  if (access) bot.on("path_update", onPath);
  try {
    bot.pathfinder.setGoal(new goals.GoalFollow(owner, 3), true);
    while (!signal.aborted) {
      const currentOwner = findOwnerEntity();
      if (currentOwner === undefined)
        throw new Error("Configured owner is no longer tracked by Mineflayer.");
      if (currentOwner !== owner) {
        owner = currentOwner;
        bot.pathfinder.setGoal(new goals.GoalFollow(owner, 3), true);
      }
      if (
        path.blocked &&
        access &&
        bot.pathfinder.movements instanceof NavigationMovements
      ) {
        path.blocked = false;
        const destination = owner.position.floored();
        const same = () =>
          hooks.isCurrentAction(bot, signal, active) &&
          findOwnerEntity() === owner &&
          currentOwner.position.floored().equals(destination);
        bot.pathfinder.setGoal(null);
        try {
          const goal = new goals.GoalNear(
            destination.x,
            destination.y,
            destination.z,
            3,
          );
          await navigate(
            bot,
            goal,
            signal,
            () => (same() ? access() : undefined),
            (leg) => bot.pathfinder.goto(leg),
            (edit, current) => performRouteEdit(bot, edit, current, signal),
          );
        } catch (error) {
          if (same()) throw error;
        }
        if (!hooks.isCurrentAction(bot, signal, active)) break;
        bot.pathfinder.setGoal(new goals.GoalFollow(owner, 3), true);
      }
      await bot.lookAt(
        owner.position.offset(0, Math.max(0.1, owner.height * 0.55), 0),
        true,
      );
      await waitTicks(4, signal);
    }
    throwIfAborted(signal);
  } finally {
    if (access) bot.removeListener("path_update", onPath);
  }
}
