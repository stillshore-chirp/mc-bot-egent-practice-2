import type { ControlRoom } from "../control/room.js";
import type {
  PlayerBody,
  PlayerBodyObservation,
  PlayerOperation,
} from "../minecraft/player-body.js";
import type {
  BodyItemStack,
  BodyVisibleEntity,
  BodyVisibleBlock,
} from "../minecraft/player-body-observation.js";
import { canReceive } from "../minecraft/pickup-space.js";
import { mealThreat, visibleThreats } from "./field-defense.js";
import { isChestEquipmentWindow } from "./equipment-upkeep.js";
import { recoveryHealth, routineFood } from "../minecraft/food.js";
import {
  automaticPickupSuppressionLimit,
  equipmentSearchRange,
  equipmentChestSuppressionLimit,
  equipmentUpkeepStepLimit,
  automaticPickupFingerprint,
  canPerformUpkeep,
  visibleEquipmentChests,
  visibleDroppedItems,
  inventoryCount,
  equipmentChestFingerprint,
} from "./upkeep-observation.js";

type FoodRoom = Pick<
  ControlRoom,
  "permits" | "observedMissing" | "contestedPickup"
>;
export type MealPriority = "eat" | "check-reserve" | "provision";

// One instance per runtime. No timers, operation dispatch or wake ownership.
export class MealUpkeep {
  #healing?: { health: number; until: number; dimension: string } | undefined;
  #foodPickupSuppressed = new Set<string>();
  #foodPickupSuppressedAtFood: number | undefined;
  #foodChestSuppressed = new Set<string>();
  #failedFoodAttemptFingerprint: string | undefined;
  #foodUseSuppressedFingerprint: string | undefined;

  readonly #body: Pick<PlayerBody, "knowledge">;
  readonly #ownerUsername: string;
  readonly #room: FoodRoom | undefined;
  constructor(
    body: Pick<PlayerBody, "knowledge">,
    ownerUsername: string,
    room?: FoodRoom,
  ) {
    this.#body = body;
    this.#ownerUsername = ownerUsername;
    this.#room = room;
  }

  priority(
    observation: PlayerBodyObservation,
    room: Pick<ControlRoom, "permits">,
  ): MealPriority {
    if (observation.self.food !== null && observation.self.food < 20) {
      const meals = this.knownFoodInventory(observation);
      const ordinary = meals.some((i) => this.isRoutineFood(i.name));
      const emergency =
        !ordinary &&
        criticalFoodGap(observation) &&
        meals.some((i) => i.name === "rotten_flesh") &&
        !this.mealExposed(observation) &&
        room.permits(
          { kind: "consume", item: "rotten_flesh" },
          observation.dimension,
        );
      if (ordinary || emergency) {
        const key = foodAttemptFingerprint(observation, meals);
        if (
          key !== this.#failedFoodAttemptFingerprint &&
          key !== this.#foodUseSuppressedFingerprint
        ) {
          return ordinary ? "eat" : "check-reserve";
        }
      }
    }

    return "provision";
  }

  knownFoodInventory(current: PlayerBodyObservation) {
    return current.self.inventory.filter(
      (item) =>
        item.slot >= 9 &&
        item.slot < 45 &&
        item.count > 0 &&
        this.#isKnownFood(item.name),
    );
  }

  mealExposed(observation: PlayerBodyObservation) {
    return !!mealThreat(visibleThreats(observation, this.#ownerUsername));
  }

  #isKnownFood(name: string): boolean {
    if (name !== "rotten_flesh" && !routineFood(name)) return false;
    return this.#body
      .knowledge(name)
      .facts.some(
        (fact) =>
          fact.kind === "item" &&
          fact.name === name &&
          fact.food !== null &&
          fact.food.foodPoints > 0,
      );
  }

  isRoutineFood(name: string): boolean {
    return name !== "rotten_flesh" && this.#isKnownFood(name);
  }

  ordinary(view: PlayerBodyObservation): BodyItemStack[] {
    return this.knownFoodInventory(view).filter((item) =>
      this.isRoutineFood(item.name),
    );
  }

  inspect(observation: PlayerBodyObservation) {
    const edibleItems = this.ordinary(observation);
    const foodInventory = this.knownFoodInventory(observation);
    return {
      edibleItems,
      foodInventory,
      fingerprint: foodAttemptFingerprint(observation, foodInventory),
    };
  }

  begin(food: number) {
    if (
      this.#foodPickupSuppressedAtFood !== undefined &&
      this.#foodPickupSuppressedAtFood !== food
    ) {
      this.#foodPickupSuppressed.clear();
      this.#foodChestSuppressed.clear();
    }
    this.#foodPickupSuppressedAtFood = food;
  }

  skip(fingerprint: string) {
    if (this.#foodUseSuppressedFingerprint === fingerprint) return true;
    this.#foodUseSuppressedFingerprint = undefined;
    return this.#failedFoodAttemptFingerprint === fingerprint;
  }

  allowRetry() {
    this.#failedFoodAttemptFingerprint = undefined;
  }

  failed(fingerprint: string) {
    this.#failedFoodAttemptFingerprint = fingerprint;
  }

  get pickupCount() {
    return this.#foodPickupSuppressed.size;
  }

  tried(key: string) {
    return this.#foodPickupSuppressed.has(key);
  }

  recordPickup(key: string) {
    this.#foodPickupSuppressed.add(key);
  }

  // Keep the initial visibility bound while checking each fresh inventory.
  search(
    food: number,
    initial: PlayerBodyObservation,
    injured: (v: PlayerBodyObservation, e: BodyVisibleEntity) => boolean,
    compare: (
      dimension: string,
      left: BodyVisibleEntity,
      right: BodyVisibleEntity,
    ) => number,
  ) {
    const maxDistance =
      initial.perception.nearbyDroppedItems?.maxDistance ??
      initial.perception.maxDistance;
    const eligibleFoodDrop = (
      observation: PlayerBodyObservation,
      entity: BodyVisibleEntity,
    ): boolean =>
      !this.#room?.contestedPickup(observation, entity.position) &&
      !injured(observation, entity) &&
      entity.droppedItem !== undefined &&
      entity.droppedItem.count > 0 &&
      canReceive(observation.self.inventory, entity.droppedItem.name) &&
      this.isRoutineFood(entity.droppedItem.name) &&
      Number.isFinite(entity.distance) &&
      entity.distance <= maxDistance;
    const foodDropKey = (
      observation: PlayerBodyObservation,
      entity: BodyVisibleEntity,
    ): string | undefined => {
      const item = entity.droppedItem;
      if (item === undefined) return undefined;
      return JSON.stringify([
        food,
        automaticPickupFingerprint(
          observation.dimension,
          entity.id,
          item.name,
          item.count,
        ),
      ]);
    };
    const foodDrops = (
      observation: PlayerBodyObservation,
      nearby: boolean,
    ): BodyVisibleEntity[] =>
      visibleDroppedItems(observation)
        .filter(
          (entity) =>
            eligibleFoodDrop(observation, entity) &&
            !this.#foodPickupSuppressed.has(
              foodDropKey(observation, entity) ?? "",
            ) &&
            (nearby
              ? entity.distance <= equipmentSearchRange
              : entity.distance > equipmentSearchRange),
        )
        .sort(
          (left, right) =>
            compare(observation.dimension, left, right) ||
            left.distance - right.distance,
        )
        .slice(0, equipmentUpkeepStepLimit);

    const skipChest = (
      observation: PlayerBodyObservation,
      block: BodyVisibleBlock,
    ) => {
      const chestKey = JSON.stringify([
        food,
        equipmentChestFingerprint(observation.dimension, block),
      ]);
      if (
        this.#room?.observedMissing(
          block.position,
          observation.dimension,
          (name) => this.isRoutineFood(name),
        ) ||
        this.#foodChestSuppressed.has(chestKey) ||
        this.#foodChestSuppressed.size >= equipmentChestSuppressionLimit
      )
        return true;
      this.#foodChestSuppressed.add(chestKey);

      return false;
    };
    // Untried ordinary food blocks the reserve even if the search budget ran out.
    const deferReserve = (
      observation: PlayerBodyObservation,
      fingerprint: string,
    ) => {
      const hasUntriedFoodDrop = visibleDroppedItems(observation).some(
        (entity) =>
          eligibleFoodDrop(observation, entity) &&
          !this.#foodPickupSuppressed.has(
            foodDropKey(observation, entity) ?? "",
          ),
      );
      const hasUntriedFoodChest = visibleEquipmentChests(observation).some(
        (block) =>
          !this.#room?.observedMissing(
            block.position,
            observation.dimension,
            (name) => this.isRoutineFood(name),
          ) &&
          !this.#foodChestSuppressed.has(
            JSON.stringify([
              food,
              equipmentChestFingerprint(observation.dimension, block),
            ]),
          ),
      );
      if (
        (hasUntriedFoodDrop &&
          this.#foodPickupSuppressed.size < automaticPickupSuppressionLimit) ||
        (hasUntriedFoodChest &&
          this.#foodChestSuppressed.size < equipmentChestSuppressionLimit)
      ) {
        this.#failedFoodAttemptFingerprint = undefined;
        return true;
      }
      if (hasUntriedFoodDrop || hasUntriedFoodChest) {
        this.#failedFoodAttemptFingerprint = fingerprint;
        return true;
      }

      return false;
    };
    return { foodDrops, skipChest, deferReserve };
  }

  chestItem(fresh: PlayerBodyObservation) {
    if (!isChestEquipmentWindow(fresh.window)) return null;
    const item = fresh.window.slots
      .slice(0, fresh.window.inventoryStart)
      .find(
        (candidate) =>
          candidate !== null &&
          candidate.count > 0 &&
          this.isRoutineFood(candidate.name),
      );
    return item === undefined || item === null ? null : { item };
  }

  rememberPeer(food: number, peerKey: string | undefined) {
    if (
      peerKey &&
      this.#foodChestSuppressed.size < equipmentChestSuppressionLimit
    )
      this.#foodChestSuppressed.add(JSON.stringify([food, peerKey]));
  }

  reserve(
    observation: PlayerBodyObservation,
    foodInventory: BodyItemStack[],
    fingerprint: string,
    active: () => boolean,
  ) {
    const heldRottenFlesh = foodInventory.filter(
      (item) => item.name === "rotten_flesh",
    );
    if (
      heldRottenFlesh.length &&
      criticalFoodGap(observation) &&
      (this.mealExposed(observation) ||
        this.#room?.permits(
          { kind: "consume", item: "rotten_flesh" },
          observation.dimension,
        ) === false)
    )
      return;
    if (
      heldRottenFlesh.length === 0 ||
      !canUseRottenFleshLastResort(observation) ||
      !active()
    ) {
      this.#failedFoodAttemptFingerprint = fingerprint;
      return;
    }

    return heldRottenFlesh;
  }

  consumption(
    observation: PlayerBodyObservation,
    edibleItems: readonly BodyItemStack[],
  ) {
    const useRottenFleshLastResort =
      edibleItems.length > 0 &&
      edibleItems.every((item) => item.name === "rotten_flesh");
    const operation: PlayerOperation = useRottenFleshLastResort
      ? { kind: "consume", item: "rotten_flesh" }
      : { kind: "consume" };
    const expectedOutcome = useRottenFleshLastResort
      ? rottenFleshLastResortReason(
          observation,
          visibleDroppedItems(observation).filter((entity) => {
            const item = entity.droppedItem;
            const maxDistance =
              observation.perception.nearbyDroppedItems?.maxDistance ??
              observation.perception.maxDistance;
            return (
              item !== undefined &&
              item.count > 0 &&
              this.isRoutineFood(item.name) &&
              Number.isFinite(entity.distance) &&
              entity.distance <= maxDistance
            );
          }).length,
          visibleEquipmentChests(observation).length,
          this.#foodPickupSuppressed.size,
          this.#foodChestSuppressed.size,
        )
      : "Consume one ordinary known food item while hunger is below full, then verify the Body result and fresh observation.";

    return { operation, expectedOutcome };
  }

  confirm(
    observation: PlayerBodyObservation,
    after: PlayerBodyObservation,
    food: number,
    edibleItems: readonly BodyItemStack[],
    confirmed: boolean,
    active: () => boolean,
    interruptedByDamage: () => boolean,
  ) {
    const inventoryChanged = edibleItems.some(
      (item) =>
        inventoryCount(after, item.name) <
        inventoryCount(observation, item.name),
    );
    const foodIncreased = after.self.food !== null && after.self.food > food;
    if (!confirmed || !inventoryChanged || !foodIncreased || !active()) {
      if (
        confirmed &&
        inventoryChanged &&
        !foodIncreased &&
        after.self.food !== null
      )
        this.#foodUseSuppressedFingerprint = foodAttemptFingerprint(
          after,
          this.knownFoodInventory(after),
        );
      // Food and inventory can be identical before and after a hit.
      // Let a fresh, safe observation retry that interrupted meal. Keep
      // suppressing ordinary failures and consumed-but-unverified items.
      const hurtWhileEating =
        !confirmed &&
        !inventoryChanged &&
        // The entity hurt packet may precede the health update. Only
        // accept a damage wake that superseded this particular attempt.
        (interruptedByDamage() ||
          (after.self.health !== null &&
            observation.self.health !== null &&
            after.self.health < observation.self.health));
      this.#failedFoodAttemptFingerprint = hurtWhileEating
        ? undefined
        : foodAttemptFingerprint(after, this.knownFoodInventory(after));
      return false;
    }
    this.#failedFoodAttemptFingerprint = undefined;
    this.#foodUseSuppressedFingerprint = undefined;
    const { health } = after.self;
    this.#healing =
      health !== null &&
      health > 0 &&
      health < recoveryHealth &&
      after.self.food >= 18
        ? { health, until: Date.now() + 6000, dimension: after.dimension }
        : undefined;
    return true;
  }

  // Only defer a new idle excursion. A meal buys one regeneration
  // interval plus observation time. Renew it only on actual healing.
  recovering(v: PlayerBodyObservation, now: number) {
    const prior = this.#healing;
    if (!prior) return false;
    const s = v.self;
    if (
      now >= prior.until ||
      v.dimension !== prior.dimension ||
      s.health === null ||
      s.health < prior.health ||
      s.health >= recoveryHealth ||
      (s.food ?? 0) < 18 ||
      s.inWater ||
      s.inLava ||
      s.onFire ||
      s.suffocating ||
      s.sleeping ||
      visibleThreats(v, this.#ownerUsername).length
    ) {
      this.#healing = undefined;
      return false;
    }
    if (s.health > prior.health) {
      prior.health = s.health;
      prior.until = now + 6000;
    }
    return true;
  }
}
// The existing starvation policy still applies at six or below. Above
// that, use the reserve only when major wounds cannot heal on their own.
function criticalFoodGap(v: PlayerBodyObservation) {
  const s = v.self;
  return (
    s.health !== null &&
    s.health > 0 &&
    s.health < recoveryHealth &&
    s.food !== null &&
    s.food > 6 &&
    s.food < 18 &&
    !s.inWater &&
    !s.inLava &&
    !s.onFire &&
    !s.suffocating &&
    !s.sleeping &&
    (s.oxygen ?? 20) > 5 &&
    v.window === null
  );
}

export function canUseRottenFleshLastResort(
  observation: PlayerBodyObservation,
): boolean {
  return (
    observation.self.food !== null &&
    (observation.self.food <= 6 || criticalFoodGap(observation)) &&
    canPerformUpkeep(observation) &&
    observation.window === null
  );
}

function rottenFleshLastResortReason(
  observation: PlayerBodyObservation,
  ordinaryDropCandidates: number,
  visibleChestCandidates: number,
  attemptedDropCandidates: number,
  attemptedChestCandidates: number,
): string {
  const truncated =
    observation.perception.candidateSearchMayBeTruncated ||
    observation.perception.nearbyDroppedItems?.candidateSearchMayBeTruncated ===
      true;
  return [
    "Use only held rotten_flesh as a bounded ordinary-food search last resort",
    `food=${observation.self.food}; health=${observation.self.health}`,
    `inWater=${observation.self.inWater}; oxygen=${observation.self.oxygen}; inLava=${observation.self.inLava}; onFire=${observation.self.onFire}; suffocating=${observation.self.suffocating}`,
    `visibleOrdinaryDrops=${ordinaryDropCandidates}; visibleChests=${visibleChestCandidates}; attemptedDrops=${attemptedDropCandidates}; attemptedChests=${attemptedChestCandidates}; truncated=${truncated}`,
    "This bounded visible observation does not establish world-wide ordinary-food absence.",
  ].join("; ");
}

function foodAttemptFingerprint(
  observation: PlayerBodyObservation,
  items: readonly BodyItemStack[],
): string {
  const visibleFoods = visibleDroppedItems(observation)
    .flatMap((entity) =>
      entity.droppedItem === undefined
        ? []
        : [[entity.id, entity.droppedItem.name, entity.droppedItem.count]],
    )
    .sort(([leftId], [rightId]) => Number(leftId) - Number(rightId));
  const visibleChests = visibleEquipmentChests(observation).map((block) =>
    equipmentChestFingerprint(observation.dimension, block),
  );
  return JSON.stringify([
    observation.self.food,
    items.some((i) => i.name === "rotten_flesh") &&
      criticalFoodGap(observation),
    items
      .map((item) => [item.name, inventoryCount(observation, item.name)])
      .sort(([left], [right]) => String(left).localeCompare(String(right))),
    visibleFoods,
    visibleChests,
  ]);
}
