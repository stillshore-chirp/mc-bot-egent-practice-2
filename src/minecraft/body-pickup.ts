import { travelThreat } from "./player-body-observation.js";
import { walkingHeight } from "./footing.js";
import { navigate } from "./terrain-route.js";
import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import type { goals as GoalTypes } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import type { PlayerOperation } from "./player-body-schema.js";
import type {
  BodyBlockCoordinates,
  PlayerBodyObservation,
} from "./player-body-observation.js";
import type {
  PlayerItemCollectionPathFailureReason,
  FieldActionChecks,
} from "./player-body.js";
import {
  blockPosition,
  type ActionHooks,
  type ActiveOperation,
  countNamedItem,
  ItemCollectionError,
  throwIfAborted,
  waitForAction,
  waitForPhysicsTick,
  waitForItemCollectionPoll,
  blockKey,
  goals,
  activateBlockCancellable,
  performRouteEdit,
} from "./body-action.js";

const itemCollectionVisibilityGraceMs = 1_000;

// GoalNear evaluates floored block nodes; radius one includes adjacent nodes as goals.
const itemCollectionGoalRange = 1;

const itemCollectionPickupDistance = 1.25;

// Allow a bobbing item a short observation window after a path goal is reached.
const itemCollectionPickupGraceMs = 2_500;

function classifyItemCollectionPathFailure(
  error: unknown,
): PlayerItemCollectionPathFailureReason {
  if (!(error instanceof Error)) return "unknown";
  if (error.name === "NoPath") return "no_path";
  if (error.name === "Timeout") return "path_timeout";
  return "goto_rejected";
}

// GoalNear floors its arguments. A pickup on a partial floor must
// target the cell above the supporting block, even on an exact retry.
function pickupCell(bot: Bot, position: BodyBlockCoordinates) {
  const cell = blockPosition(position);
  cell.y = walkingHeight(position.y, () => bot.blockAt(cell)?.name);
  return cell;
}

// A drop may rest under a trunk, leaves or the soil capping a rock face.
// A one-block gap is too low to enter. Approach the edge of the current
// supported cell once, with the overhead block acting as the stop.
export function pickupEdge(
  bot: Bot,
  target: BodyBlockCoordinates,
  permits?: FieldActionChecks["securePassage"],
) {
  const feet = bot.entity.position;
  const here = feet.floored();
  const next = new Vec3(target.x, target.y, target.z).floored();
  const cover = bot.blockAt(next.offset(0, 1, 0))?.name ?? "";
  const quarry =
    (cover === "grass_block" || cover === "dirt") &&
    bot.blockAt(next.offset(0, -1, 0))?.name === "stone";
  const dx = next.x - here.x,
    dz = next.z - here.z;
  if (
    !bot.entity.onGround ||
    Math.abs(feet.y - target.y) > 0.1 ||
    next.y !== here.y ||
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    (!quarry && !/_(?:log|leaves)$/u.test(cover)) ||
    ![here, next].every(
      (q) =>
        (!permits || [-1, 0, 1].every((dy) => permits(q.offset(0, dy, 0)))) &&
        bot.blockAt(q)?.name === "air" &&
        /^(?:grass_block|dirt|podzol|coarse_dirt|rooted_dirt|stone)$/u.test(
          bot.blockAt(q.offset(0, -1, 0))?.name ?? "",
        ),
    )
  )
    return;
  const side = dx ? feet.z - here.z : feet.x - here.x;
  // Integral world offsets introduce roundoff at the 0.3 collision edge.
  if (side < 0.3 - 1e-9 || side > 0.7 + 1e-9) return;
  return feet.offset(dx, 0, dz);
}

type PickupHooks = Pick<
  ActionHooks,
  | "doors"
  | "boundBot"
  | "boundBotEnded"
  | "disconnectedSinceBind"
  | "getBot"
  | "isCurrentAction"
  | "lifeGeneration"
  | "safeObserve"
  | "tryMoveRelativeLeadInput"
>;

export async function dispatchPickup(
  hooks: PickupHooks,
  bot: Bot,
  operation: Extract<PlayerOperation, { kind: "collect_item" }>,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  await collectItem(hooks, bot, operation.entityId, signal, active);
  return;
}

export function confirmPickup(
  active: ActiveOperation,
  before: PlayerBodyObservation | null,
  after: PlayerBodyObservation | null,
): boolean {
  const collectedItem = active.itemCollectionItem;
  return (
    active.itemCollectionOutcome === "collected" &&
    collectedItem !== undefined &&
    before !== null &&
    after !== null &&
    countNamedItem(after, collectedItem.name) >
      countNamedItem(before, collectedItem.name)
  );
}

async function collectItem(
  hooks: PickupHooks,
  bot: Bot,
  entityId: number,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  let interrupt = active.checks?.onTravelThreat;
  let pathPromise: Promise<void> | undefined;
  let pathTargetKey: string | undefined;
  let settledTargetKey: string | undefined;
  let exactPickup = false;
  let nearSince: number | undefined;
  let triedEdge = false;
  let settledTargetSince: number | undefined;
  let pathFailurePromise: Promise<never> | undefined;
  let rejectPathFailure: ((error: ItemCollectionError) => void) | undefined;
  let lastObservedTarget: Entity | undefined;
  let lastObservedAimPoint: Vec3 | undefined;
  const onPathUpdate = (results: {
    readonly status: string;
    readonly path?: readonly unknown[];
  }): void => {
    if (results.status === "noPath" || results.status === "timeout")
      rejectPathFailure?.(
        new ItemCollectionError(
          "path_failed",
          "The normal pathfinder could not reach the observed item target.",
          results.status === "noPath" ? "no_path" : "path_timeout",
        ),
      );
  };
  bot.on("path_update", onPathUpdate);

  const stopPath = async (): Promise<void> => {
    const pendingPath = pathPromise;
    if (pendingPath === undefined) return;
    pathPromise = undefined;
    pathTargetKey = undefined;
    pathFailurePromise = undefined;
    rejectPathFailure = undefined;
    try {
      bot.pathfinder.setGoal(null);
    } catch {
      // A disconnect can make the pathfinder unavailable during cleanup.
    }
    await pendingPath.catch(() => undefined);
  };

  const pickupObserved = (): boolean =>
    active.itemCollectionOutcome === "collected";
  const observeDroppedItemTarget = async (
    firstObservation: PlayerBodyObservation | null,
    deadline = Date.now() + itemCollectionVisibilityGraceMs,
    attemptedViewRecovery = false,
  ): Promise<
    | {
        readonly observation: PlayerBodyObservation;
        readonly target: PlayerBodyObservation["perception"]["entities"][number];
      }
    | undefined
  > => {
    throwIfAborted(signal);
    if (pickupObserved()) return undefined;

    if (firstObservation !== null) {
      const maxDistance =
        firstObservation.perception.nearbyDroppedItems?.maxDistance ??
        firstObservation.perception.maxDistance;
      const target =
        firstObservation.perception.nearbyDroppedItems?.entities.find(
          (entity) =>
            entity.id === entityId &&
            entity.droppedItem !== undefined &&
            Number.isFinite(entity.distance) &&
            entity.distance <= maxDistance,
        ) ??
        firstObservation.perception.entities.find(
          (entity) =>
            entity.id === entityId &&
            Number.isFinite(entity.distance) &&
            entity.distance <= maxDistance,
        );
      if (target !== undefined) {
        if (target.name !== "item")
          throw new ItemCollectionError(
            "invalid_target",
            "The requested observed entity is not an item entity.",
          );
        const currentTarget = bot.entities[entityId];
        if (currentTarget === undefined)
          throw new ItemCollectionError(
            "entity_removed",
            "The requested item entity left the client entity table.",
          );
        if (
          lastObservedTarget !== undefined &&
          currentTarget !== lastObservedTarget
        )
          throw new ItemCollectionError(
            "entity_removed",
            "The requested item entity changed while it was being collected.",
          );
        lastObservedTarget = currentTarget;
        if (Number.isFinite(currentTarget.height) && currentTarget.height > 0)
          lastObservedAimPoint = new Vec3(
            target.position.x,
            target.position.y + Math.max(0.1, currentTarget.height * 0.55),
            target.position.z,
          );
        return { observation: firstObservation, target };
      }
    }

    if (pathPromise !== undefined) await stopPath();
    if (pickupObserved()) return undefined;
    const currentTarget = bot.entities[entityId];
    if (
      currentTarget === undefined ||
      (lastObservedTarget !== undefined && currentTarget !== lastObservedTarget)
    )
      throw new ItemCollectionError(
        "entity_removed",
        "The requested item entity has left the current client entity table.",
      );
    if (currentTarget.name !== "item")
      throw new ItemCollectionError(
        "invalid_target",
        "The requested observed entity is not an item entity.",
      );
    if (Date.now() >= deadline)
      throw new ItemCollectionError(
        "target_unobservable",
        "The requested item did not return to the current client observation.",
      );

    if (!attemptedViewRecovery && lastObservedAimPoint !== undefined) {
      const recoveryEntity = bot.entity;
      const recoveryLifeGeneration = hooks.lifeGeneration();
      attemptedViewRecovery = true;
      const isCurrentLife = (): boolean => {
        if (
          hooks.boundBot() !== bot ||
          hooks.boundBotEnded() ||
          hooks.disconnectedSinceBind() ||
          hooks.lifeGeneration() !== recoveryLifeGeneration ||
          bot.entity !== recoveryEntity ||
          bot.entities[entityId] !== lastObservedTarget
        )
          return false;
        try {
          return hooks.getBot() === bot;
        } catch {
          return false;
        }
      };
      try {
        throwIfAborted(signal);
        if (!isCurrentLife()) return undefined;
        await waitForAction(bot.lookAt(lastObservedAimPoint, true), signal);
        if (pickupObserved()) return undefined;
        if (!isCurrentLife()) return undefined;
        await waitForPhysicsTick(bot, signal);
        if (pickupObserved()) return undefined;
        if (!isCurrentLife()) return undefined;
        return await observeDroppedItemTarget(
          hooks.safeObserve(bot),
          deadline,
          true,
        );
      } catch (error) {
        if (signal.aborted) throw error;
        // Keep the existing visibility deadline if the bounded view turn fails.
      }
    }

    await waitForItemCollectionPoll(signal);
    if (pickupObserved()) return undefined;
    return observeDroppedItemTarget(
      hooks.safeObserve(bot),
      deadline,
      attemptedViewRecovery,
    );
  };

  try {
    const initialTarget = await observeDroppedItemTarget(
      hooks.safeObserve(bot),
    );
    if (initialTarget === undefined || pickupObserved()) return;

    while (active.itemCollectionOutcome !== "collected") {
      throwIfAborted(signal);

      const observedTarget = await observeDroppedItemTarget(
        hooks.safeObserve(bot),
      );
      if (observedTarget === undefined || pickupObserved()) break;
      const { observation, target } = observedTarget;

      const playerPosition = observation.self.position;
      const targetPosition = target.position;
      const distance = new Vec3(
        playerPosition.x,
        playerPosition.y,
        playerPosition.z,
      ).distanceTo(
        new Vec3(targetPosition.x, targetPosition.y, targetPosition.z),
      );
      // Recheck on the same poll that tracks the moving drop, before
      // starting or continuing a walk. Passive pickups need no detour.
      if (
        interrupt &&
        distance > itemCollectionPickupDistance &&
        hooks.isCurrentAction(bot, signal, active)
      ) {
        const threat = travelThreat(
          bot,
          targetPosition,
          active.checks?.travelContact,
        );
        if (threat !== undefined) {
          interrupt(threat);
          interrupt = undefined;
          throwIfAborted(signal);
        }
      }
      const goal = pickupCell(bot, targetPosition);
      const targetKey = blockKey(goal);
      // Euclidean proximity does not guarantee that the pickup boxes overlap.
      // Allow the server pickup delay, then try the actual cell exactly once.
      if (distance <= itemCollectionPickupDistance) {
        nearSince ??= Date.now();
        const elapsed = Date.now() - nearSince;
        if (elapsed >= 2 * itemCollectionPickupGraceMs)
          throw new ItemCollectionError(
            "pickup_out_of_range",
            "The nearby drop remained uncollected after approaching its cell.",
          );
        if (elapsed < itemCollectionPickupGraceMs && !exactPickup) {
          await stopPath();
          await waitForItemCollectionPoll(signal);
          continue;
        }
        if (!exactPickup) {
          await stopPath();
          exactPickup = true;
          settledTargetKey = undefined;
        }
      } else nearSince = undefined;

      if (pathPromise !== undefined && pathTargetKey !== targetKey)
        await stopPath();

      if (pathPromise === undefined && settledTargetKey === targetKey) {
        if (
          settledTargetSince !== undefined &&
          Date.now() - settledTargetSince < itemCollectionPickupGraceMs
        ) {
          await waitForItemCollectionPoll(signal);
          continue;
        }
        const edge =
          !triedEdge &&
          pickupEdge(bot, targetPosition, active.checks?.securePassage);
        if (edge) {
          triedEdge = true;
          await bot.lookAt(edge.offset(0, 0.35, 0), true);
          throwIfAborted(signal);
          if (pickupObserved()) break;
          const current = bot.entities[entityId];
          if (
            current &&
            blockKey(pickupCell(bot, current.position)) === targetKey
          ) {
            const fresh = pickupEdge(
              bot,
              current.position,
              active.checks?.securePassage,
            );
            if (!fresh?.floored().equals(edge.floored())) continue;
            await hooks.tryMoveRelativeLeadInput(bot, fresh, signal, active);
            settledTargetSince = Date.now();
            continue;
          }
        }
        // A neighbouring block can still leave a resting drop outside the
        // pickup box. Tighten the goal once, without assuming arrival is pickup.
        if (
          !exactPickup &&
          pickupCell(bot, playerPosition).y === goal.y &&
          Math.hypot(
            playerPosition.x - targetPosition.x,
            playerPosition.z - targetPosition.z,
          ) > itemCollectionPickupDistance
        ) {
          exactPickup = true;
        } else
          throw new ItemCollectionError(
            "pickup_out_of_range",
            "The pathfinder reached a nearby block, but the observed item remained outside pickup range.",
          );
      }

      if (pathPromise === undefined) {
        settledTargetKey = undefined;
        settledTargetSince = undefined;
        pathTargetKey = targetKey;
        pathFailurePromise = new Promise<never>((_resolve, reject) => {
          rejectPathFailure = reject;
        });
        void pathFailurePromise.catch(() => undefined);
        const routeKey = targetKey;
        const pickupGoal = new goals.GoalNear(
          goal.x,
          goal.y,
          goal.z,
          exactPickup ? 0 : itemCollectionGoalRange,
        );
        const relevant = () =>
          pathTargetKey === routeKey &&
          !pickupObserved() &&
          hooks.isCurrentAction(bot, signal, active);
        const approach = (leg: GoalTypes.Goal) =>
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
              relevant,
            );
        pathPromise = active.checks?.terrain
          ? navigate(
              bot,
              pickupGoal,
              signal,
              () => (relevant() ? active.checks?.terrain?.() : undefined),
              approach,
              (edit, current) => performRouteEdit(bot, edit, current, signal),
            )
          : approach(pickupGoal);
      }

      const pendingPath = pathPromise;
      const pendingFailure = pathFailurePromise;
      const pathResult = pendingPath.then(
        () => "goal_reached" as const,
        (error: unknown) => {
          if (pickupObserved()) return "collected" as const;
          throw new ItemCollectionError(
            "path_failed",
            "Normal pathfinding to the observed item target failed.",
            classifyItemCollectionPathFailure(error),
          );
        },
      );
      await Promise.race([
        pathResult,
        waitForItemCollectionPoll(signal).then(() => "poll" as const),
        pendingFailure,
      ]).then((result) => {
        if (result === "goal_reached") {
          settledTargetKey = pathTargetKey;
          settledTargetSince = Date.now();
          pathPromise = undefined;
          pathTargetKey = undefined;
          pathFailurePromise = undefined;
          rejectPathFailure = undefined;
        }
      });
    }
    await stopPath();
  } finally {
    bot.removeListener("path_update", onPathUpdate);
    await stopPath();
  }
}
