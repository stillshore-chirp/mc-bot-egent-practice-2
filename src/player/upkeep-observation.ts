import type {
  BodyVisibleBlock,
  BodyVisibleEntity,
} from "../minecraft/player-body-observation.js";
import type { PlayerBodyObservation } from "../minecraft/player-body.js";

export const automaticPickupSuppressionLimit = 32;

export const equipmentSearchRange = 32;

export const equipmentChestSuppressionLimit = 64;
export const equipmentUpkeepStepLimit = 5;

export function automaticPickupFingerprint(
  dimension: string,
  entityId: number,
  itemName: string,
  count: number,
): string {
  return JSON.stringify([dimension, entityId, itemName, count]);
}

export function canPerformUpkeep(observation: PlayerBodyObservation): boolean {
  return (
    observation.self.health !== null &&
    observation.self.health > 0 &&
    !observation.self.sleeping
  );
}

export function visibleEquipmentChests(
  observation: PlayerBodyObservation,
): BodyVisibleBlock[] {
  return observation.perception.blocks
    .filter(
      (block) =>
        /(?:^|:)(?:trapped_)?chest$/u.test(block.name) &&
        Number.isFinite(block.distance) &&
        block.distance <= equipmentSearchRange,
    )
    .sort((left, right) => left.distance - right.distance);
}

export function visibleDroppedItems(
  observation: PlayerBodyObservation,
): readonly BodyVisibleEntity[] {
  return (
    observation.perception.nearbyDroppedItems?.entities ??
    observation.perception.entities.filter(
      (entity) => entity.droppedItem !== undefined,
    )
  );
}

export function inventoryCount(
  observation: PlayerBodyObservation,
  name: string,
): number {
  return observation.self.inventory
    .filter((item) => item.slot >= 9 && item.slot < 45 && item.name === name)
    .reduce((total, item) => total + item.count, 0);
}

export function equipmentChestFingerprint(
  dimension: string,
  block: Pick<BodyVisibleBlock, "position">,
): string {
  return JSON.stringify([
    dimension,
    Math.floor(block.position.x),
    Math.floor(block.position.y),
    Math.floor(block.position.z),
  ]);
}
