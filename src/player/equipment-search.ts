import type { ControlRoom } from "../control/room.js";
import type {
  BodyVisibleBlock,
  BodyVisibleEntity,
  BodyItemStack,
} from "../minecraft/player-body-observation.js";
import type {
  PlayerBodyObservation,
  PlayerOperationResult,
} from "../minecraft/player-body.js";
import { canReceive } from "../minecraft/pickup-space.js";
import {
  type EquipmentUpgradeCandidate,
  equipmentDestinationForName,
  findInventoryEquipmentUpgrade,
  findRetaliationWeaponUpgrade,
} from "./equipment-upkeep.js";
import {
  automaticPickupFingerprint,
  equipmentSearchRange,
  equipmentChestSuppressionLimit,
  equipmentChestFingerprint,
  visibleEquipmentChests,
  visibleDroppedItems,
} from "./upkeep-observation.js";
const equipmentSweepMissCooldownMs = 10 * 60_000;

export const equipmentChestSearchLimit = 4;

interface EquipmentSweepChestCandidate {
  readonly name: string;
  readonly position: BodyVisibleBlock["position"];
  readonly distance: number;
}

function equipmentSweepChestCandidates(
  sweep: PlayerOperationResult["lookSweep"],
  dimension: string,
): EquipmentSweepChestCandidate[] {
  if (sweep?.complete !== true) return [];
  const candidates = new Map<string, EquipmentSweepChestCandidate>();
  for (const view of [sweep.current, ...sweep.directions]) {
    if (view.dimension !== dimension) continue;
    for (const block of view.visibleBlocks) {
      if (
        !isChestBlockName(block.name) ||
        !Number.isFinite(block.distance) ||
        block.distance > equipmentSearchRange
      )
        continue;
      const candidate: EquipmentSweepChestCandidate = {
        name: block.name,
        position: { ...block.position, dimension: view.dimension },
        distance: block.distance,
      };
      const key = equipmentChestFingerprint(dimension, candidate);
      const previous = candidates.get(key);
      if (previous === undefined || candidate.distance < previous.distance)
        candidates.set(key, candidate);
    }
  }
  return [...candidates.values()].sort(
    (left, right) => left.distance - right.distance,
  );
}

function equipmentSearchGapFingerprint(
  observation: PlayerBodyObservation,
): string | null {
  const armorGaps = (["head", "torso", "legs", "feet"] as const).filter(
    (destination) => {
      const item = observation.self.equipment[destination];
      return item === null || item?.durability === 0;
    },
  );
  const hand = observation.self.equipment.hand;
  const handNeedsWeapon =
    (hand === null ||
      hand === undefined ||
      (hand.durability === 0 &&
        equipmentDestinationForName(hand.name) === "hand")) &&
    findRetaliationWeaponUpgrade(observation) === null;
  const gaps = [...armorGaps, ...(handNeedsWeapon ? ["hand"] : [])];
  if (gaps.length === 0) return null;
  const position = observation.self.position;
  return JSON.stringify([
    observation.dimension,
    Math.floor(position.x),
    Math.floor(position.y),
    Math.floor(position.z),
    gaps,
  ]);
}

export function isChestBlockName(name: string): boolean {
  return /(?:^|:)(?:trapped_)?chest$/u.test(name);
}

function equipmentDropCandidates(
  observation: PlayerBodyObservation,
): BodyVisibleEntity[] {
  const maxDistance =
    observation.perception.nearbyDroppedItems?.maxDistance ??
    observation.perception.maxDistance;
  return visibleDroppedItems(observation)
    .filter(
      (entity) =>
        entity.droppedItem?.count === 1 &&
        equipmentDestinationForName(entity.droppedItem.name) !== undefined &&
        Number.isFinite(entity.distance) &&
        entity.distance <= maxDistance,
    )
    .sort((left, right) => left.distance - right.distance);
}

function equipmentCandidateFingerprint(
  observation: PlayerBodyObservation,
  candidate: EquipmentUpgradeCandidate,
): string {
  return JSON.stringify([
    candidate.destination,
    candidate.item,
    observation.self.equipment[candidate.destination] ?? null,
  ]);
}

export function sameItemQuality(
  left: BodyItemStack | null,
  right: BodyItemStack,
): boolean {
  if (left === null) return false;
  const leftEnchantments = [...left.enchantments]
    .map(({ name, level }) => [name, level] as const)
    .sort(
      ([leftName, leftLevel], [rightName, rightLevel]) =>
        leftName.localeCompare(rightName) || leftLevel - rightLevel,
    );
  const rightEnchantments = [...right.enchantments]
    .map(({ name, level }) => [name, level] as const)
    .sort(
      ([leftName, leftLevel], [rightName, rightLevel]) =>
        leftName.localeCompare(rightName) || leftLevel - rightLevel,
    );
  return (
    left.itemId === right.itemId &&
    left.name === right.name &&
    left.count === right.count &&
    left.metadata === right.metadata &&
    left.durability === right.durability &&
    left.maxDurability === right.maxDurability &&
    left.customName === right.customName &&
    JSON.stringify(leftEnchantments) === JSON.stringify(rightEnchantments)
  );
}

type StorageView = Pick<ControlRoom, "observedMissing" | "contestedPickup">;

// The last failed item, visited storage and the bounded sweep have
// different lifetimes. A new decision alone must not reset any of them.
export class EquipmentSearch {
  #equipmentChestSuppressed = new Set<string>();
  #equipmentSweepCooldown:
    { readonly fingerprint: string; readonly expiresAt: number } | undefined;

  #failedEquipmentCandidateFingerprint: string | undefined;

  resetSweep() {
    this.#equipmentSweepCooldown = undefined;
  }
  explicitRequest() {
    this.#equipmentChestSuppressed.clear();
    this.#failedEquipmentCandidateFingerprint = undefined;
  }

  upgrade(
    observation: PlayerBodyObservation,
    withdrawn?: readonly EquipmentUpgradeCandidate[],
  ) {
    const upgrade = findInventoryEquipmentUpgrade(observation);
    if (!upgrade) return { kind: "done" } as const;
    if (
      withdrawn &&
      !withdrawn.some(
        (candidate) =>
          candidate.destination === upgrade.destination &&
          sameItemQuality(candidate.item, upgrade.item),
      )
    )
      return { kind: "blocked" } as const;
    if (
      this.#failedEquipmentCandidateFingerprint ===
      equipmentCandidateFingerprint(observation, upgrade)
    )
      return { kind: "blocked" } as const;
    return { kind: "equip", upgrade } as const;
  }
  recordUpgrade(
    view: PlayerBodyObservation,
    upgrade: EquipmentUpgradeCandidate,
    success: boolean,
  ) {
    this.#failedEquipmentCandidateFingerprint = success
      ? undefined
      : equipmentCandidateFingerprint(view, upgrade);
  }

  drops(observation: PlayerBodyObservation, nearby: boolean) {
    return equipmentDropCandidates(observation).filter((entity) =>
      nearby
        ? entity.distance <= equipmentSearchRange
        : entity.distance > equipmentSearchRange,
    );
  }
  selectDrop(
    observation: PlayerBodyObservation,
    candidates: readonly BodyVisibleEntity[],
    explicit: boolean,
    room: StorageView | undefined,
    suppressed: ReadonlyMap<string, true>,
    compare: (a: BodyVisibleEntity, b: BodyVisibleEntity) => number,
  ) {
    const ordered = explicit
      ? candidates
      : [...candidates].sort((a, b) => compare(a, b));
    for (const candidate of ordered) {
      if (
        !explicit &&
        room?.contestedPickup(
          observation,
          candidate.position,
          candidate.droppedItem?.name,
        )
      )
        continue;
      const item = candidate.droppedItem;
      if (
        item === undefined ||
        (!explicit && !canReceive(observation.self.inventory, item.name))
      )
        continue;
      const targetKey = automaticPickupFingerprint(
        observation.dimension,
        candidate.id,
        item.name,
        item.count,
      );
      if (suppressed.has(targetKey)) continue;

      return candidate;
    }
  }

  #available(
    candidate: Pick<BodyVisibleBlock, "position">,
    observation: PlayerBodyObservation,
    explicit: boolean,
    room: StorageView | undefined,
  ) {
    return (
      explicit ||
      !room?.observedMissing(
        candidate.position,
        observation.dimension,
        (name) => equipmentDestinationForName(name) !== undefined,
      )
    );
  }

  chest(
    observation: PlayerBodyObservation,
    explicit: boolean,
    room: StorageView | undefined,
  ) {
    return visibleEquipmentChests(observation).find(
      (candidate) =>
        this.#available(candidate, observation, explicit, room) &&
        !this.#equipmentChestSuppressed.has(
          equipmentChestFingerprint(observation.dimension, candidate),
        ),
    );
  }
  beginChest(observation: PlayerBodyObservation, block: BodyVisibleBlock) {
    if (this.#equipmentChestSuppressed.size >= equipmentChestSuppressionLimit)
      return;
    const key = equipmentChestFingerprint(observation.dimension, block);
    // Claim before travel, including an interrupted approach.
    this.#equipmentChestSuppressed.add(key);
    return key;
  }
  rememberChest(key: string, peerKey?: string) {
    if (
      peerKey &&
      this.#equipmentChestSuppressed.size < equipmentChestSuppressionLimit
    )
      this.#equipmentChestSuppressed.add(peerKey);
    this.#equipmentChestSuppressed.add(key);
  }

  // One sweep belongs to one decision. Its targets must be confirmed
  // in a new view before they can be treated as actual chests.
  survey(explicit: boolean, room: StorageView | undefined) {
    let sweepAttempted = false;
    let sweepChestCandidates: EquipmentSweepChestCandidate[] = [];
    let automaticSweepFingerprint: string | undefined;
    const attemptedSweepChestCandidates = new Set<string>();
    let sweepChestCandidateChecks = 0;

    const due = (observation: PlayerBodyObservation) => {
      if (explicit || sweepAttempted) return;
      const fingerprint = equipmentSearchGapFingerprint(observation);
      const cooldown = this.#equipmentSweepCooldown;
      if (
        fingerprint !== null &&
        (cooldown?.fingerprint !== fingerprint ||
          cooldown.expiresAt <= Date.now())
      ) {
        sweepAttempted = true;
        return fingerprint;
      }
    };
    const record = (
      sweep: PlayerOperationResult["lookSweep"],
      dimension: string,
      fingerprint?: string,
    ) => {
      sweepChestCandidates = equipmentSweepChestCandidates(sweep, dimension);
      if (sweep?.complete === true) automaticSweepFingerprint = fingerprint;
    };
    const next = (observation: PlayerBodyObservation) => {
      const candidate = sweepChestCandidates.find((sweepCandidate) => {
        if (sweepCandidate.position.dimension !== observation.dimension)
          return false;

        if (!this.#available(sweepCandidate, observation, explicit, room))
          return false;
        const key = equipmentChestFingerprint(
          observation.dimension,
          sweepCandidate,
        );
        return (
          !attemptedSweepChestCandidates.has(key) &&
          !this.#equipmentChestSuppressed.has(key)
        );
      });
      if (
        candidate === undefined ||
        sweepChestCandidateChecks >= equipmentChestSearchLimit
      )
        return;

      const candidateKey = equipmentChestFingerprint(
        observation.dimension,
        candidate,
      );
      attemptedSweepChestCandidates.add(candidateKey);
      sweepChestCandidateChecks += 1;

      return candidate;
    };
    const finish = (observation: PlayerBodyObservation) => {
      if (
        automaticSweepFingerprint !== undefined &&
        equipmentSearchGapFingerprint(observation) === automaticSweepFingerprint
      )
        this.#equipmentSweepCooldown = {
          fingerprint: automaticSweepFingerprint,
          expiresAt: Date.now() + equipmentSweepMissCooldownMs,
        };
    };
    return { due, record, next, finish };
  }
}
