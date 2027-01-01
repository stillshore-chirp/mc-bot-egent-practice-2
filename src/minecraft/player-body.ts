import {
  consumeStarvation,
  consumeHit,
  type Hit,
} from "./starvation-observer.js";
import { isHostileEntity } from "../decision/hostile-classification.js";
import { isFrame, wallSign } from "./chest-display.js";
import type { Access } from "./terrain-route.js";
import { placedName } from "./planting.js";
import { WaterRecovery } from "./water-recovery.js";
import { observeWorksite, type Worksite } from "./worksite.js";
import { randomUUID } from "node:crypto";
import type { Bot, BotEvents } from "mineflayer";
import type { Entity } from "prismarine-entity";
import type { Item } from "prismarine-item";
import type { Window } from "prismarine-windows";
import { Vec3 } from "vec3";
import type { AnimalCheck } from "../decision/animal-conservation.js";
import { AppError } from "../domain/errors.js";
import { sameMinecraftIdentity } from "../domain/minecraft-identity.js";
import {
  playerOperationSchema,
  type PlayerOperation,
  type PlayerOperationName,
} from "./player-body-schema.js";
import {
  visibleOreFace,
  oreAim,
  observePlayerBody,
  visibleDigContact,
  type BodyBlockCoordinates,
  type PlayerHomePoiScan,
  type BodyWindowSnapshot,
  type PlayerBodyLookSweep,
  type PlayerBodyObservation,
  type PlayerBodyObservationOptions,
} from "./player-body-observation.js";
import {
  queryPlayerKnowledge,
  type PlayerKnowledge,
} from "./player-body-knowledge.js";
import {
  IndoorDoors,
  type DoorClosure,
  type DoorSkip,
} from "./indoor-doors.js";
import type { EscapeGap } from "./navigation-movements.js";
import {
  blockPosition,
  digServerUpdateGraceMs,
  placeServerUpdateGraceMs,
  abortError,
  type ActiveOperation,
  type ServerBlockUpdate,
  throwIfAborted,
  captureServerBlockUpdates,
  requireReachableBlock,
  waitForAction,
  waitTicks,
  ItemCollectionError,
  PlayerOperationFailure,
  type PacketClient,
  itemCollectionPollMs,
  waitForItemCollectionPoll,
  closeWindowWithoutWaiting,
  isAbortSignalAborted,
  type ActionHooks,
  blockCoordinates,
} from "./body-action.js";
import { confirmPickup, dispatchPickup } from "./body-pickup.js";
import { confirmInventory, dispatchInventory } from "./body-inventory.js";
import { confirmTravel, dispatchTravel } from "./body-travel.js";
import { confirmSurvey, dispatchSurvey } from "./body-survey.js";
import { confirmBlocks, dispatchBlocks } from "./body-blocks.js";
import { confirmContact, dispatchContact } from "./body-contact.js";
import { confirmWorkshop, dispatchWorkshop } from "./body-workshop.js";

export {
  isPlayerOperationName,
  playerOperationNames,
  playerOperationDescriptions,
  playerOperationSchema,
} from "./player-body-schema.js";

export type {
  PlayerOperation,
  PlayerOperationName,
} from "./player-body-schema.js";

export type {
  PlayerBodyLookSweep,
  PlayerBodyObservation,
  PlayerBodyObservationOptions,
  PlayerHomePoi,
  PlayerHomePoiDoor,
  PlayerHomePoiScan,
} from "./player-body-observation.js";

export type {
  PlayerKnowledge,
  RegistryKnowledgeFact,
} from "./player-body-knowledge.js";

const horizontalMovementControls = [
  "forward",
  "back",
  "left",
  "right",
] as const;

const stallCheckMs = 5_000;

const stallAfterMs = 20_000;

const minimumDigTimeoutMs = 35_000;

const useBlockUpdateGraceMs = 250;

const maximumDigTimeoutMs = 5 * 60_000;

const itemCollectionInventoryObservationGraceMs = 1_000;

const craftInventoryObservationGraceMs = 1_000;

const maximumItemCollectionTimeoutMs = 45_000;

// Mineflayer's consume acknowledgement can arrive just before its inventory and food packets.
// The held slot can be refreshed immediately after switching from a
// building block. Mineflayer may resolve consume before the 32-tick meal
// finishes. Keep observing through the use window before releasing use.
const consumeEffectObservationGraceMs = 2_000;

const consumeEffectObservationPollTicks = 1;

const deathEvidenceCorrelationMs = 1_000;

const spawnAdmissionWaitMs = 3_000;

const spawnAdmissionPollMs = 50;

export interface PlayerBodyDamageSource {
  readonly kind: string;
  readonly name: string;
  readonly category: string | null;
}

export interface PlayerBodyDeathCause {
  readonly source: PlayerBodyDamageSource | null;
  readonly confidence: "observed" | "unknown";
  readonly provenance: "damage_event" | "death_notification";
  readonly causeKey?: string;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function componentText(value: unknown, depth = 0): string {
  if (depth > 8) return "";
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value))
    return value.map((part) => componentText(part, depth + 1)).join("");
  const component = recordOf(value);
  if (component === undefined) return "";
  const ownText =
    typeof component.text === "string"
      ? component.text
      : typeof component[""] === "string"
        ? component[""]
        : "";
  const extra = Array.isArray(component.extra)
    ? component.extra.map((part) => componentText(part, depth + 1)).join("")
    : "";
  return `${ownText}${extra}`;
}

function registryMobSource(
  bot: Bot,
  component: unknown,
  key: string,
): PlayerBodyDamageSource | null {
  if (key.startsWith("death.attack.player")) return null;
  const candidate = recordOf(component);
  const translated = candidate?.translate;
  let registryName: string | undefined;
  if (typeof translated === "string") {
    const match = /^entity\.minecraft\.([a-z0-9_]+)$/u.exec(translated);
    if (match !== null) registryName = match[1];
  } else if (
    typeof component === "string" ||
    (typeof candidate?.text === "string" &&
      candidate.extra === undefined &&
      candidate.insertion === undefined)
  ) {
    const displayName =
      typeof component === "string" ? component : candidate?.text;
    const matches = Object.values(bot.registry.entitiesByName).filter(
      (entry) =>
        entry.displayName === displayName &&
        typeof entry.category === "string" &&
        /mobs?$/iu.test(entry.category),
    );
    if (matches.length === 1) registryName = matches[0]?.name;
  }
  if (registryName === undefined) return null;
  const registryEntity = bot.registry.entitiesByName[registryName];
  if (
    registryEntity === undefined ||
    typeof registryEntity.name !== "string" ||
    typeof registryEntity.category !== "string" ||
    !/mobs?$/iu.test(registryEntity.category)
  )
    return null;
  return {
    kind: "mob",
    name: registryEntity.name,
    category: registryEntity.category,
  };
}

function deathNoticeCause(
  bot: Bot,
  value: unknown,
  position: unknown,
  sender: unknown,
  username: string,
): PlayerBodyDeathCause | undefined {
  if (position !== "system" || sender !== null) return undefined;
  const message = recordOf(value);
  const json = recordOf(message?.json);
  const key = json?.translate;
  if (
    typeof key !== "string" ||
    !/^death\.(?:attack|fell)\.[a-z0-9_.]{1,96}$/u.test(key)
  )
    return undefined;
  const args = json?.with;
  if (!Array.isArray(args)) return undefined;
  const victim = componentText(args[0]).trim();
  if (victim.length === 0 || !sameMinecraftIdentity(victim, username))
    return undefined;
  const source = registryMobSource(bot, args[1], key);
  return {
    source: source ?? { kind: "death_cause", name: key, category: null },
    confidence: "observed",
    provenance: "death_notification",
    causeKey: key,
  };
}

function damageSource(
  bot: Bot,
  entity: Entity | undefined,
): PlayerBodyDamageSource | null {
  if (entity === undefined) return null;
  const rawKind = entity.type;
  const kind =
    typeof rawKind === "string" && /^[a-z0-9_.:-]{1,48}$/iu.test(rawKind)
      ? rawKind.toLowerCase()
      : "unknown";
  const rawName = entity.name;
  const registryName =
    typeof rawName === "string" && /^[a-z0-9_.:-]{1,80}$/iu.test(rawName)
      ? rawName.toLowerCase()
      : undefined;
  const registryEntity =
    registryName === undefined
      ? undefined
      : bot.registry.entitiesByName[registryName];
  if (registryEntity === undefined)
    return { kind: "unknown", name: "unknown", category: null };
  const name = registryEntity.name;
  const rawCategory = registryEntity.category;
  const category =
    typeof rawCategory === "string" &&
    rawCategory.length <= 80 &&
    rawCategory.toLowerCase() !== "unknown"
      ? rawCategory
      : null;
  return { kind, name, category };
}

interface WindowUpdateEventTarget {
  on(
    event: "updateSlot",
    listener: (
      slot: number,
      oldItem: Item | null,
      newItem: Item | null,
    ) => void,
  ): unknown;
  removeListener(
    event: "updateSlot",
    listener: (
      slot: number,
      oldItem: Item | null,
      newItem: Item | null,
    ) => void,
  ): unknown;
}

function slotUpdateEvents(window: Window): WindowUpdateEventTarget {
  return window;
}

function initializedInventory(bot: Bot): Bot["inventory"] | undefined {
  const inventory = (bot as unknown as { inventory?: Bot["inventory"] | null })
    .inventory;
  return inventory ?? undefined;
}

export type PlayerOperationStatus =
  "successful" | "failed" | "interrupted" | "unverified";

export type PlayerItemCollectionOutcome =
  | "collected"
  | "entity_removed"
  | "target_unobservable"
  | "invalid_target"
  | "path_failed"
  | "pickup_out_of_range"
  | "deadline_expired";

export type PlayerItemCollectionPathFailureReason =
  "no_path" | "path_timeout" | "goto_rejected" | "unknown";

export type PlayerOperationFailureReason =
  | { readonly code: "unknown_registry_item"; readonly itemName: string }
  | { readonly code: "item_not_in_inventory"; readonly itemName: string }
  | {
      readonly code: "no_recipe_for_current_inventory_and_surface";
      readonly itemName: string;
    };

export interface PlayerOperationResult {
  readonly operationId: string;
  readonly operation: PlayerOperation;
  readonly status: PlayerOperationStatus;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly before: PlayerBodyObservation | null;
  readonly after: PlayerBodyObservation | null;
  /** Whether the operation began and finished in the same bot life. */
  readonly sameLife?: boolean | null;
  /** True when cancellation returned boundedly but Mineflayer's underlying action is unresolved. */
  readonly recoveryRequired: boolean;
  /** Server-observed effect; an attack hit and confirmed death remain distinct. */
  readonly observedEffect?: {
    readonly type: "entity_hit" | "entity_died" | "item_collected";
    readonly entityId: number;
  };
  readonly itemCollectionOutcome?: PlayerItemCollectionOutcome;
  readonly itemCollectionPathFailureReason?: PlayerItemCollectionPathFailureReason;
  readonly failureReason?: PlayerOperationFailureReason;
  readonly lookSweep?: PlayerBodyLookSweep | undefined;
  readonly homePoiScan?: PlayerHomePoiScan | undefined;
  readonly detail?: string;
}

export interface PassivePickup {
  readonly type: "passive_pickup";
  readonly at: string;
  readonly dimension: string;
  readonly item: string;
  readonly before: number;
  readonly after: number;
}

export type PlayerBodyEvent =
  | PassivePickup
  | {
      readonly type: "projectile_received";
      readonly id: number;
      readonly at: string;
      readonly kind: "arrow" | "spectral_arrow" | "trident";
      readonly position: BodyBlockCoordinates;
      readonly range: number;
    }
  | {
      readonly type: "state_changed";
      readonly visibleHostile?: boolean;
      readonly sample?: {
        position: BodyBlockCoordinates;
        health: number | null;
        food: number | null;
        visible: number | null;
        partial: boolean;
        trident: boolean | null;
      };
      readonly at: string;
      readonly reason:
        | "vitals"
        | "inventory"
        | "entities"
        | "blocks"
        | "time"
        | "position"
        | "window";
    }
  | {
      readonly type: "bot_damaged";
      readonly hit?: Hit;
      readonly starvation?: true;
      readonly at: string;
      readonly source: PlayerBodyDamageSource | null;
      readonly confidence: "observed" | "unknown";
    }
  | {
      readonly type: "bot_death";
      readonly at: string;
      readonly cause?: PlayerBodyDeathCause;
    }
  | {
      readonly type: "bot_death_cause_updated";
      readonly at: string;
      readonly deathAt: string;
      readonly cause: PlayerBodyDeathCause;
    }
  | {
      readonly type: "bot_respawn";
      readonly at: string;
      readonly deathAt: string;
    }
  | {
      readonly type: "disconnected";
      readonly at: string;
      readonly reason: string;
    }
  | { readonly type: "reconnected"; readonly at: string }
  | {
      readonly type: "operation_admission_waiting";
      readonly at: string;
      readonly operation: PlayerOperationName;
    }
  | {
      readonly type: "operation_started";
      readonly target?: BodyBlockCoordinates;
      readonly at: string;
      readonly operationId: string;
      readonly operation: PlayerOperationName;
    }
  | {
      readonly type: "operation_dispatched";
      readonly entityId?: number;
      readonly at: string;
      readonly operationId: string;
      readonly operation: PlayerOperationName;
    }
  | {
      readonly type: "operation_completed";
      readonly observedEffect?: PlayerOperationResult["observedEffect"];
      readonly at: string;
      readonly operationId: string;
      readonly operation: PlayerOperationName;
      readonly status: Exclude<PlayerOperationStatus, "failed">;
    }
  | {
      readonly type: "operation_failed";
      readonly at: string;
      readonly operationId: string;
      readonly operation: PlayerOperationName;
      readonly detail: string;
    }
  | {
      readonly type: "operation_stalled";
      readonly at: string;
      readonly operationId: string;
      readonly operation: PlayerOperationName;
      readonly elapsedMs: number;
    }
  | {
      readonly type: "operation_path_updated";
      readonly at: string;
      readonly operationId: string;
      readonly operation: "move_to" | "move_relative";
      readonly status: "noPath" | "timeout" | "success" | "partial";
      readonly pathLength: number;
    }
  | {
      readonly type: "operation_recovery_required";
      readonly at: string;
      readonly operationId: string;
      readonly operation: PlayerOperationName;
      readonly detail: string;
    };

// Local fieldwork permissions and revalidation never enter the model schema.
export interface FieldActionChecks {
  readonly confirmFeed?: (held: string) => boolean;
  readonly boatCourse?: BodyBlockCoordinates;
  readonly walkOnly?: true;
  readonly terrain?: Access;
  readonly routeLighting?: boolean;
  readonly homeSurface?: number;
  /** Local equip constraint, including after closing a container. */
  readonly minimumDurability?: number;
  readonly timberWater?: readonly { x: number; y: number; z: number }[];
  readonly escapeGap?: EscapeGap;
  readonly surfaceSwim?: () => boolean;
  readonly guardAgainst?: number;
  readonly rangedContact?: number;
  readonly sameContact?: () => boolean;
  readonly allowDoorControls?: boolean;
  readonly workshopDoor?: {
    door: BodyBlockCoordinates;
    cross: boolean;
    clearDirt?: true;
  };
  readonly stopOnStall?: boolean | "resumeFace";
  readonly onReachableIron?: (position: BodyBlockCoordinates) => void;
  readonly travelContact?: (
    id: number,
    name: string,
    horizontal: number,
    along: number,
  ) => boolean;
  readonly watchMeal?: FieldActionChecks["watchDig"];
  readonly watchDig?: {
    readonly accept: (name: string, distance: number, dy: number) => boolean;
    readonly interrupt: (entityId?: number) => void;
  };
  readonly onTravelThreat?: (entityId: number) => void;
  readonly escapeSprint?: boolean;
  readonly closeDoor?: DoorClosure;
  readonly upkeepWindow?: Pick<
    BodyWindowSnapshot,
    "id" | "type" | "inventoryStart" | "inventoryEnd"
  >;
  readonly closeInspection?: { readonly id: number; readonly type: string };
  readonly securePassage?: (p: BodyBlockCoordinates) => boolean;
  readonly confirmDig?: (view: PlayerBodyObservation, map: Worksite) => boolean;
  readonly confirmPlacement?: () => boolean;
  readonly repairPlacement?: boolean;
  readonly replaceLava?: true;
  readonly clearBurial?: true;
  readonly confirmTilling?: () => boolean;
}

// Keep transient loss details out of the general event stream and memory.
export interface DeathContext {
  hostileDistance?: number;
  position: BodyBlockCoordinates;
  dimension: string;
  carried: string[];
  initial: { at: number; dimension: string; names: string[] } | undefined;
}

export interface PlayerBody {
  deathContext?(at: string): DeathContext | undefined;
  isUsingItem?(): boolean;
  trackContact?(entityId: number, within?: number): () => boolean;
  recentDamageFrom?(entityId: number): boolean;
  worksite?(): Worksite;
  indoorDoor?(
    permit: (position: BodyBlockCoordinates) => boolean,
    walk?: boolean,
    skipped?: (reason: DoorSkip) => void,
  ): DoorClosure | undefined;
  hasRepeatedDamageFrom?(entityId: number): boolean;
  observe(
    options?: PlayerBodyObservationOptions,
  ): Promise<PlayerBodyObservation>;
  execute(
    operation: PlayerOperation,
    signal?: AbortSignal,
    closeRange?: boolean,
    checks?: FieldActionChecks,
  ): Promise<PlayerOperationResult>;
  stop(): Promise<void>;
  stopActiveOperation?(): Promise<void>;
  recoveringBreath?(): boolean;
  setWaterRecoveryEnabled?(enabled: boolean): void;
  knowledge(query: string): PlayerKnowledge;
  onEvent(listener: (event: PlayerBodyEvent) => void): () => void;
}

function isOwnEatingCompletionPacket(
  packet: unknown,
  entityId: number,
): boolean {
  if (typeof packet !== "object" || packet === null) return false;
  const status = packet as {
    readonly entityId?: unknown;
    readonly entityStatus?: unknown;
  };
  return status.entityId === entityId && status.entityStatus === 9;
}

class ActionTimeoutError extends Error {
  public constructor(timeoutMs: number) {
    super(`Player operation exceeded its ${timeoutMs} ms time limit`);
    this.name = "ActionTimeoutError";
  }
}

function errorDetail(error: unknown): string {
  if (error instanceof Error)
    return `${error.name}: ${error.message}`.slice(0, 320);
  return String(error).slice(0, 320);
}

function digTimeoutFor(
  bot: Bot,
  position: { readonly x: number; readonly y: number; readonly z: number },
): number {
  try {
    const block = bot.blockAt(blockPosition(position));
    if (block === null) return minimumDigTimeoutMs;
    const estimateMs = bot.digTime(block);
    if (!Number.isFinite(estimateMs) || estimateMs < 0)
      return minimumDigTimeoutMs;
    return Math.min(
      maximumDigTimeoutMs,
      Math.max(
        minimumDigTimeoutMs,
        Math.ceil(estimateMs) + digServerUpdateGraceMs,
      ),
    );
  } catch {
    return minimumDigTimeoutMs;
  }
}

function timeoutFor(operation: PlayerOperation, bot: Bot): number {
  switch (operation.kind) {
    case "move_to":
    case "move_relative":
      return 90_000;
    case "fish":
      return 60_000;
    case "collect_item":
      return maximumItemCollectionTimeoutMs;
    case "control":
    case "move_vehicle":
      return Math.min(10_000, operation.ticks * 50 + 3_000);
    case "use":
      return operation.target.kind === "item"
        ? operation.target.holdTicks * 50 + 3_000
        : 15_000;
    case "elytra_fly":
      return 45_000;
    case "dig":
      return digTimeoutFor(bot, operation.position);
    case "place":
      return 15_000 + placeServerUpdateGraceMs;
    case "craft":
    case "trade":
    case "enchant":
    case "anvil":
    case "write_book":
      return 35_000;
    default:
      return 15_000;
  }
}

function waitForSpawnAdmissionPoll(
  delayMs: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const finish = (callback: () => void): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = (): void => finish(() => reject(abortError(signal)));
    const timer = setTimeout(() => finish(resolve), delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isMinecraftNotConnected(error: unknown): error is AppError {
  return (
    error instanceof AppError && error.detail.code === "MINECRAFT_NOT_CONNECTED"
  );
}

function interruptedBeforeSpawnAdmission(
  operation: PlayerOperation,
  startedAt: string,
): PlayerOperationResult {
  return {
    operationId: randomUUID(),
    operation,
    status: "interrupted",
    startedAt,
    completedAt: new Date().toISOString(),
    before: null,
    after: null,
    sameLife: null,
    recoveryRequired: false,
    detail: "Operation was cancelled before Minecraft spawn admission.",
  };
}
export { pickupEdge, pickupEdge as trunkEdge } from "./body-pickup.js";

function controlsTowardHorizontalTarget(
  bot: Bot,
  target: { readonly x: number; readonly y: number; readonly z: number },
): (typeof horizontalMovementControls)[number][] {
  const entity = bot.entity;
  const position = entity.position;
  if (
    !Number.isFinite(position.x) ||
    !Number.isFinite(position.y) ||
    !Number.isFinite(position.z)
  )
    return [];
  const dx = target.x - position.x;
  const dz = target.z - position.z;
  const distance = Math.hypot(dx, dz);
  if (!Number.isFinite(distance) || distance < 0.01) return [];
  const targetYaw = Math.atan2(-dx, -dz);
  const yawDelta = Math.atan2(
    Math.sin(targetYaw - entity.yaw),
    Math.cos(targetYaw - entity.yaw),
  );
  if (!Number.isFinite(yawDelta)) return [];
  const controls: (typeof horizontalMovementControls)[number][] = [];
  const componentThreshold = Math.sin(Math.PI / 8);
  const forwardAmount = Math.cos(yawDelta);
  const lateralAmount = Math.sin(yawDelta);
  if (forwardAmount > componentThreshold) controls.push("forward");
  else if (forwardAmount < -componentThreshold) controls.push("back");
  if (lateralAmount > componentThreshold) controls.push("left");
  else if (lateralAmount < -componentThreshold) controls.push("right");
  return controls;
}

function stableSignature(observation: PlayerBodyObservation): string {
  return JSON.stringify({
    dimension: observation.dimension,
    self: {
      position: observation.self.position,
      health: observation.self.health,
      food: observation.self.food,
      oxygen: observation.self.oxygen,
      inventory: observation.self.inventory,
      equipment: observation.self.equipment,
      sleeping: observation.self.sleeping,
      mountedEntityId: observation.self.mountedEntityId,
    },
    window: observation.window,
    visibleEntities: observation.perception.entities.map((entity) => [
      entity.id,
      entity.position,
      entity.health,
    ]),
    visibleBlocks: observation.perception.blocks.map((block) => [
      block.name,
      block.position,
    ]),
  });
}

function isTravelOperation(operation: PlayerOperation): boolean {
  return (
    operation.kind === "move_to" ||
    operation.kind === "move_relative" ||
    operation.kind === "follow_owner" ||
    operation.kind === "control" ||
    operation.kind === "move_vehicle" ||
    operation.kind === "elytra_fly"
  );
}

function travelProgressed(
  previous: PlayerBodyObservation["self"]["position"],
  current: PlayerBodyObservation["self"]["position"],
): boolean {
  const dx = current.x - previous.x;
  const dy = current.y - previous.y;
  const dz = current.z - previous.z;
  return dx * dx + dy * dy + dz * dz >= 0.75 * 0.75;
}

function semanticSignature(
  observation: PlayerBodyObservation,
  reason: Extract<PlayerBodyEvent, { type: "state_changed" }>["reason"],
): string {
  switch (reason) {
    case "vitals":
      return JSON.stringify({
        health: observation.self.health,
        food: observation.self.food,
        saturation: observation.self.foodSaturation,
        oxygen: observation.self.oxygen,
        experience: observation.self.experience,
        sleeping: observation.self.sleeping,
      });
    case "inventory":
      return JSON.stringify({
        inventory: observation.self.inventory,
        equipment: observation.self.equipment,
      });
    case "entities": {
      const semanticEntities = (
        entities: PlayerBodyObservation["perception"]["entities"],
      ) =>
        entities.map((entity) => ({
          id: entity.id,
          name: entity.name,
          kind: entity.kind,
          category: entity.category,
          position: [
            Math.round(entity.position.x * 2) / 2,
            Math.round(entity.position.y * 2) / 2,
            Math.round(entity.position.z * 2) / 2,
          ],
          health: entity.health,
          usingItem: entity.usingItem,
          equipment: entity.equipment,
          droppedItem: entity.droppedItem,
        }));
      return JSON.stringify({
        visible: semanticEntities(observation.perception.entities),
        nearbyHostiles: semanticEntities(
          observation.perception.nearbyHostiles?.entities ?? [],
        ),
        nearbyDroppedItems: (
          observation.perception.nearbyDroppedItems?.entities ?? []
        ).map((entity) => [
          entity.id,
          entity.droppedItem?.name,
          entity.droppedItem?.count,
        ]),
      });
    }
    case "blocks":
      return JSON.stringify(
        observation.perception.blocks.map((block) => ({
          name: block.name,
          position: [block.position.x, block.position.y, block.position.z],
          properties: block.properties,
          signText: block.signText,
        })),
      );
    case "time":
      return JSON.stringify({
        day: observation.time.day,
        hourBucket:
          observation.time.timeOfDay === null
            ? null
            : Math.floor(observation.time.timeOfDay / 1_000),
        isDay: observation.time.isDay,
        raining: observation.time.raining,
      });
    case "position":
      return JSON.stringify({
        dimension: observation.dimension,
        position: [
          Math.round(observation.self.position.x * 4) / 4,
          Math.round(observation.self.position.y * 4) / 4,
          Math.round(observation.self.position.z * 4) / 4,
        ],
        yawBucket: Math.round(observation.self.yaw * 12) / 12,
        pitchBucket: Math.round(observation.self.pitch * 12) / 12,
      });
    case "window":
      return JSON.stringify(observation.window);
  }
}

function safeBlockStateId(
  bot: Bot,
  position: { readonly x: number; readonly y: number; readonly z: number },
): number | undefined {
  try {
    return bot.blockAt(blockPosition(position))?.stateId;
  } catch {
    return undefined;
  }
}

function captureAttackEvidence(
  bot: Bot,
  operation: PlayerOperation,
  active: ActiveOperation,
): (() => void) | undefined {
  const targetId =
    operation.kind === "attack"
      ? operation.entityId
      : active.checks?.rangedContact;
  if (targetId === undefined) return undefined;
  const onEntityHurt = (target: Entity, source: Entity | undefined): void => {
    if (target.id === targetId && source?.id === bot.entity.id)
      active.targetHitObserved = true;
  };
  const onEntityDead = (target: Entity): void => {
    if (target.id === targetId && active.targetHitObserved === true)
      active.targetDiedObserved = true;
  };
  bot.on("entityHurt", onEntityHurt);
  bot.on("entityDead", onEntityDead);
  return () => {
    bot.removeListener("entityHurt", onEntityHurt);
    bot.removeListener("entityDead", onEntityDead);
  };
}

function captureItemCollectionEvidence(
  bot: Bot,
  operation: PlayerOperation,
  active: ActiveOperation,
): (() => void) | undefined {
  if (operation.kind !== "collect_item") return undefined;
  const targetId = operation.entityId;
  const onPlayerCollect = (collector: Entity, collected: Entity): void => {
    if (collector.id !== bot.entity.id || collected.id !== targetId) return;
    active.itemCollectionOutcome = "collected";
    // Waiting for the next visibility poll can leave five physics ticks
    // of forward input after pickup. Cancel here, before inventory sync.
    try {
      bot.pathfinder.setGoal(null);
      bot.clearControlStates();
    } catch {
      // The connection can close while the pickup is being acknowledged.
    }
    try {
      const item = collected.getDroppedItem();
      if (item !== null && item.name.length > 0)
        active.itemCollectionItem = { name: item.name };
    } catch {
      // Keep the pickup event, but do not infer an item identity from bad metadata.
    }
  };
  bot.on("playerCollect", onPlayerCollect);
  return () => bot.removeListener("playerCollect", onPlayerCollect);
}

function operationEvidence(
  bot: Bot,
  operation: PlayerOperation,
  before: PlayerBodyObservation | null,
  after: PlayerBodyObservation | null,
  serverBlockUpdates: ReadonlyMap<string, ServerBlockUpdate>,
  active: ActiveOperation,
): boolean {
  if (operation.kind === "follow_owner") return false;
  if (operation.kind === "attack" || active.checks?.rangedContact !== undefined)
    return active.targetHitObserved === true;
  if (operation.kind === "collect_item")
    return confirmPickup(active, before, after);
  if (before === null || after === null) return false;
  switch (operation.kind) {
    case "equip":
    case "open_window":
    case "window_click":
    case "window_transfer":
    case "window_close":
    case "consume":
    case "toss":
    case "transfer":
      return confirmInventory(operation, before, after, bot, active);
    case "move_to":
    case "move_relative":
    case "control":
    case "mount":
    case "dismount":
    case "move_vehicle":
    case "elytra_fly":
      return confirmTravel(operation, before, after, bot);
    case "look":
    case "look_sweep":
    case "scan_home":
      return confirmSurvey(operation, after, active);
    case "dig":
    case "place":
    case "update_sign":
      return confirmBlocks(operation, before, after, bot, serverBlockUpdates);
    case "use":
    case "fish":
    case "sleep":
    case "wake":
      return confirmContact(
        operation,
        before,
        after,
        bot,
        serverBlockUpdates,
        active,
      );
    case "craft":
    case "trade":
    case "enchant":
    case "anvil":
    case "write_book":
      return confirmWorkshop(operation, before, after, bot, active);
  }
}

// Commands that can change inventory account for their own gains.
function passiveDuring(op: PlayerOperation) {
  return (
    op.kind === "look" ||
    op.kind === "look_sweep" ||
    op.kind === "move_to" ||
    op.kind === "move_relative"
  );
}

function carriedCount(bot: Bot, name: string) {
  return initializedInventory(bot)
    ?.slots.slice(9, 45)
    .reduce((n, item) => n + (item?.name === name ? item.count : 0), 0);
}

// Exclude crafting slots, retain armor and the off hand.
function carriedNames(bot: { inventory?: Partial<Bot["inventory"]> }) {
  return [
    ...new Set(
      (bot.inventory?.slots ?? [])
        .slice(5, 46)
        .flatMap((item) => (item ? [item.name] : [])),
    ),
  ];
}

export class MineflayerPlayerBody implements PlayerBody {
  private readonly water = new WaterRecovery();
  private doors = new IndoorDoors();
  private waterEnabled = false;
  private active: ActiveOperation | undefined;
  private readonly pendingPickups = new Map<
    string,
    { before: number; at: number; life: number; dimension: string }
  >();
  private lifeGeneration = 0;
  private botLifeDead = false;
  private admission: Promise<void> = Promise.resolve();
  private readonly pendingOperationAdmissions = new Set<AbortController>();
  private readonly listeners = new Set<(event: PlayerBodyEvent) => void>();
  private boundBot: Bot | undefined;
  private boundBotEnded = false;
  private readonly botHandlers: (() => void)[] = [];
  private readonly inventoryHandlers: (() => void)[] = [];
  private inventoryBoundBot: Bot | undefined;
  private readonly windowUpdateHandlers = new Map<Window, () => void>();
  private readonly stateTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly lastStateSignatures = new Map<
    Extract<PlayerBodyEvent, { type: "state_changed" }>["reason"],
    string
  >();
  private lastBotDamage:
    | {
        readonly bot: Bot;
        readonly observedAtMs: number;
        readonly source: PlayerBodyDamageSource | null;
        contact?: { entity: WeakRef<Entity>; repeated: boolean };
      }
    | undefined;
  private pendingDeathNotice:
    | {
        readonly bot: Bot;
        readonly observedAtMs: number;
        readonly cause: PlayerBodyDeathCause;
      }
    | undefined;
  private pendingBotDeath:
    | {
        readonly bot: Bot;
        readonly at: string;
        readonly observedAtMs: number;
        cause: PlayerBodyDeathCause | undefined;
        causeUpdateEmitted: boolean;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  private deathAwaitingRespawn:
    | {
        readonly context: DeathContext | undefined;
        readonly bot: Bot;
        readonly at: string;
      }
    | undefined;
  private disconnectedSinceBind = false;
  private nextRecoveryAt = 0;

  public constructor(
    private readonly getBot: () => Bot,
    private readonly ownerUsername?: string,
    private readonly getAuthoritativeOxygen?: () => number | null,
    private readonly checkAnimal?: AnimalCheck,
    private readonly mayRecover?: () => boolean,
  ) {}

  /** @internal MineflayerClient uses this to keep lifecycle events across reconnects. */
  public attach(bot: Bot): void {
    this.bindBot(bot);
  }

  public deathContext(at: string) {
    const death = this.deathAwaitingRespawn;
    return death?.at === at ? death.context : undefined;
  }

  public indoorDoor(
    permit: (position: BodyBlockCoordinates) => boolean,
    walk = false,
    skipped?: (reason: DoorSkip) => void,
  ) {
    if (this.active || this.water.active || this.isUsingItem()) return;
    const bot = this.getBot();
    this.bindBot(bot);
    return this.doors.next(bot, permit, Date.now(), walk, skipped);
  }

  public worksite(): Worksite {
    return observeWorksite(this.getBot());
  }

  public async observe(
    options: PlayerBodyObservationOptions = {},
  ): Promise<PlayerBodyObservation> {
    const bot = this.getBot();
    this.bindBot(bot);
    return this.observeSnapshot(bot, this.ownerUsername, options);
  }

  public knowledge(query: string): PlayerKnowledge {
    const bot = this.getBot();
    this.bindBot(bot);
    return queryPlayerKnowledge(bot, query.slice(0, 256));
  }

  public onEvent(listener: (event: PlayerBodyEvent) => void): () => void {
    this.listeners.add(listener);
    try {
      this.bindBot(this.getBot());
    } catch {
      // A disconnected client will be rebound on the next body operation.
    }
    return () => this.listeners.delete(listener);
  }

  public async execute(
    rawOperation: PlayerOperation,
    signal?: AbortSignal,
    closeRange = false,
    checks?: FieldActionChecks,
  ): Promise<PlayerOperationResult> {
    const operation = playerOperationSchema.parse(rawOperation);
    const requestedAt = new Date().toISOString();
    const previousAdmission = this.admission;
    let resolveAdmission!: () => void;
    const nextAdmission = new Promise<void>((resolve) => {
      resolveAdmission = resolve;
    });
    this.admission = previousAdmission.then(
      () => nextAdmission,
      () => nextAdmission,
    );
    const admissionController = new AbortController();
    const isAdmissionAborted = (): boolean =>
      admissionController.signal.aborted;
    const abortAdmission = (): void =>
      admissionController.abort(signal?.reason);
    if (signal?.aborted) abortAdmission();
    else signal?.addEventListener("abort", abortAdmission, { once: true });
    this.pendingOperationAdmissions.add(admissionController);

    let active: ActiveOperation | undefined;
    try {
      await previousAdmission;
      if (isAdmissionAborted())
        return interruptedBeforeSpawnAdmission(operation, requestedAt);
      let bot: Bot;
      try {
        bot = this.getBot();
      } catch (error) {
        if (!isMinecraftNotConnected(error)) throw error;
        try {
          bot = await this.waitForSpawnAdmission(
            error,
            admissionController.signal,
            operation.kind,
          );
        } catch (waitError) {
          if (isAdmissionAborted())
            return interruptedBeforeSpawnAdmission(operation, requestedAt);
          throw waitError;
        }
      }
      if (isAdmissionAborted())
        return interruptedBeforeSpawnAdmission(operation, requestedAt);
      this.bindBot(bot);
      const previous = this.active;
      if (previous !== undefined) {
        previous.controller.abort(
          new Error("Replaced by a newer player operation"),
        );
        await previous.done;
        if (isAdmissionAborted())
          return interruptedBeforeSpawnAdmission(operation, requestedAt);
        if (
          !previous.actionSettled &&
          !(previous.botDisconnected && previous.bot !== bot)
        ) {
          // A stop can defer recovery until the next deliberate action.
          this.scheduleRecovery(previous);
          throw new Error(
            "The previous Mineflayer action is still settling; no replacement action was started.",
          );
        }
        if (this.active === previous) this.active = undefined;
      }
      if (
        this.water.active &&
        (isTravelOperation(operation) || operation.kind === "collect_item")
      ) {
        // Once breathing normally, a deliberate route may take over flotation.
        if ((this.getAuthoritativeOxygen?.() ?? 0) < 16)
          return {
            ...interruptedBeforeSpawnAdmission(operation, requestedAt),
            detail: "Travel deferred during low-oxygen recovery.",
          };
        this.water.release(bot);
      }
      const controller = new AbortController();
      if (signal?.aborted) controller.abort(signal.reason);
      else if (signal !== undefined) {
        const abort = (): void => controller.abort(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        active = this.makeActive(operation, bot, controller, abort);
      }
      active ??= this.makeActive(operation, bot, controller);
      active.closeRange = closeRange;
      if (checks) active.checks = checks;
      this.active = active;
      this.pendingOperationAdmissions.delete(admissionController);
      this.emit({
        type: "operation_started",
        ...(operation.kind === "move_to"
          ? { target: { ...operation.position } }
          : {}),
        at: active.startedAt,
        operationId: active.id,
        operation: operation.kind,
      });
      active.done = this.runActive(active);
    } finally {
      resolveAdmission();
      this.pendingOperationAdmissions.delete(admissionController);
      signal?.removeEventListener("abort", abortAdmission);
    }

    const result = await active.done;
    if (signal !== undefined && active.externalAbort !== undefined)
      signal.removeEventListener("abort", active.externalAbort);
    return result;
  }

  private async waitForSpawnAdmission(
    initialError: AppError,
    signal: AbortSignal,
    operation: PlayerOperationName,
  ): Promise<Bot> {
    const waitingBot = this.boundBot;
    const isBoundBotEnded = (): boolean => this.boundBotEnded;
    if (waitingBot === undefined || isBoundBotEnded()) throw initialError;
    this.emit({
      type: "operation_admission_waiting",
      at: new Date().toISOString(),
      operation,
    });
    const deadline = Date.now() + spawnAdmissionWaitMs;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      if (this.boundBot !== waitingBot || isBoundBotEnded()) throw initialError;
      await waitForSpawnAdmissionPoll(
        Math.min(spawnAdmissionPollMs, deadline - Date.now()),
        signal,
      );
      throwIfAborted(signal);
      if (
        Date.now() >= deadline ||
        this.boundBot !== waitingBot ||
        isBoundBotEnded()
      )
        throw initialError;
      let admittedBot: Bot;
      try {
        admittedBot = this.getBot();
      } catch (error) {
        if (isMinecraftNotConnected(error)) continue;
        throw error;
      }
      if (admittedBot !== waitingBot) throw initialError;
      return admittedBot;
    }
    throw initialError;
  }

  public async stopActiveOperation(): Promise<void> {
    for (const pending of this.pendingOperationAdmissions)
      pending.abort(new Error("Player body stopped"));
    const active = this.active;
    if (active !== undefined) {
      active.controller.abort(new Error("Player body stopped"));
      this.cleanupAction(active, true);
      this.stopBot(active.bot);
      await active.done;
    }
  }

  private readonly interruptTravelForWater = () => {
    const active = this.active;
    if (
      active &&
      active.bot === this.boundBot &&
      (isTravelOperation(active.operation) ||
        active.operation.kind === "collect_item")
    ) {
      active.interruptedForAir = true;
      active.controller.abort(new Error("Low oxygen in water"));
      this.cleanupAction(active, true);
    }
  };
  private readonly onWaterTick = () => {
    if (
      !this.waterEnabled ||
      !this.boundBot ||
      this.botLifeDead ||
      this.boundBotEnded
    )
      return;
    this.water.tick(
      this.boundBot,
      this.getAuthoritativeOxygen?.() ?? null,
      this.interruptTravelForWater,
      !this.active,
    );
  };
  private detachWater(bot: Bot): void {
    bot.off("physicsTick", this.onWaterTick);
    this.water.release(bot);
  }
  public recoveringBreath(): boolean {
    return !!(
      this.waterEnabled &&
      this.boundBot &&
      !this.botLifeDead &&
      !this.boundBotEnded &&
      this.water.recoveringBreath(
        this.boundBot,
        this.getAuthoritativeOxygen?.() ?? null,
      )
    );
  }
  public setWaterRecoveryEnabled(enabled: boolean): void {
    if (this.waterEnabled === enabled) return;
    this.waterEnabled = enabled;
    if (!this.boundBot) return;
    if (enabled) this.boundBot.on("physicsTick", this.onWaterTick);
    else this.detachWater(this.boundBot);
  }

  public isUsingItem() {
    return this.boundBot?.usingHeldItem === true;
  }

  public trackContact(entityId: number, within?: number): () => boolean {
    const bot = this.boundBot,
      life = this.lifeGeneration;
    const entity = bot?.entities[entityId];
    return () =>
      !!bot &&
      !!entity &&
      this.boundBot === bot &&
      !this.boundBotEnded &&
      !this.botLifeDead &&
      life === this.lifeGeneration &&
      bot.entities[entityId] === entity &&
      (entity.name !== "enderman" ||
        isHostileEntity(
          entity.name,
          entity.type,
          bot.registry,
          entity.metadata,
        )) &&
      (within === undefined ||
        (entity.health !== 0 &&
          entity.position.distanceTo(bot.entity.position) <= within));
  }

  // Keep attribution local to this connection. A reused entity number, a
  // different source or an unattributed hit cannot establish continuity.
  public hasRepeatedDamageFrom(entityId: number): boolean {
    return (
      this.lastBotDamage?.contact?.repeated === true &&
      this.recentDamageFrom(entityId)
    );
  }

  public recentDamageFrom(entityId: number): boolean {
    const damage = this.lastBotDamage;
    if (!damage?.contact || this.boundBot !== damage.bot) return false;
    const source = damage.contact.entity.deref();
    const age = Date.now() - damage.observedAtMs;
    return (
      age >= 0 &&
      age <= 1500 &&
      source !== undefined &&
      damage.bot.entities[entityId] === source
    );
  }

  public async stop(): Promise<void> {
    if (this.lastBotDamage) delete this.lastBotDamage.contact;
    this.setWaterRecoveryEnabled(false);
    await this.stopActiveOperation();
    try {
      this.stopBot(this.getBot());
    } catch {
      // The bot may already be disconnected; its current physical action cannot be controlled then.
    }
  }

  private makeActive(
    operation: PlayerOperation,
    bot: Bot,
    controller: AbortController,
    externalAbort?: () => void,
  ): ActiveOperation {
    const startedAt = new Date().toISOString();
    if (!passiveDuring(operation)) this.pendingPickups.clear();
    const targetBlockStateIdBefore =
      operation.kind === "use" && operation.target.kind === "block"
        ? safeBlockStateId(bot, operation.target.position)
        : undefined;
    return {
      id: randomUUID(),
      operation,
      controller,
      bot,
      startedAt,
      startedAtMs: Date.now(),
      startedLifeGeneration: this.lifeGeneration,
      ...(targetBlockStateIdBefore === undefined
        ? {}
        : { targetBlockStateIdBefore }),
      moveRelativeLeadInputAttempted: false,
      done: Promise.resolve({
        operationId: "",
        operation,
        status: "interrupted",
        startedAt,
        completedAt: startedAt,
        before: null,
        after: null,
        recoveryRequired: false,
      }),
      timedOut: false,
      lastProgressAt: Date.now(),
      lastProgressSignature: "",
      lastTravelPosition: undefined,
      stallReported: false,
      stallTimer: undefined,
      actionSettled: true,
      runFinished: false,
      botDisconnected: false,
      ...(externalAbort === undefined ? {} : { externalAbort }),
    };
  }

  private async runActive(
    active: ActiveOperation,
  ): Promise<PlayerOperationResult> {
    const { bot, operation, controller } = active;
    const before = this.safeObserve(bot);
    if (operation.kind === "move_relative") {
      const origin = before?.self.position ?? bot.entity.position;
      active.resolvedMoveTarget = new Vec3(
        origin.x + operation.offset.x,
        origin.y + operation.offset.y,
        origin.z + operation.offset.z,
      );
    }
    active.lastProgressSignature =
      before === null ? "" : stableSignature(before);
    active.lastTravelPosition = before?.self.position;
    const continuousFollow = operation.kind === "follow_owner";
    if (!continuousFollow) this.startStallMonitor(active, before);
    const blockTarget =
      operation.kind === "dig" || operation.kind === "place"
        ? blockPosition(operation.position)
        : operation.kind === "use" && operation.target.kind === "block"
          ? blockPosition(operation.target.position)
          : undefined;
    let blockEvidence =
      blockTarget === undefined || operation.kind === "dig"
        ? undefined
        : captureServerBlockUpdates(bot, blockTarget);
    const attackEvidence = captureAttackEvidence(bot, operation, active);
    const itemCollectionEvidence = captureItemCollectionEvidence(
      bot,
      operation,
      active,
    );
    let commandError: unknown;
    const timeoutMs = timeoutFor(operation, bot);
    const timer = continuousFollow
      ? undefined
      : setTimeout(() => {
          active.timedOut = true;
          controller.abort(new ActionTimeoutError(timeoutMs));
        }, timeoutMs);
    try {
      if (operation.kind === "dig" && blockTarget !== undefined) {
        const target = requireReachableBlock(bot, operation.position, false);
        await waitForAction(
          bot.lookAt(
            oreAim(target.position, visibleOreFace(bot, target)),
            true,
          ),
          controller.signal,
        );
        throwIfAborted(controller.signal);
        if (this.getBot() !== bot)
          throw new Error("Minecraft bot changed while aiming to dig");
        blockEvidence = captureServerBlockUpdates(bot, blockTarget);
      }
      if (!controller.signal.aborted) {
        const action = this.dispatch(bot, operation, controller.signal, active);
        active.actionPromise = action;
        active.actionSettled = false;
        void action.then(
          () => this.noteActionSettled(active),
          () => this.noteActionSettled(active),
        );
        await waitForAction(action, controller.signal);
        if (operation.kind === "consume")
          await this.waitForConsumeEffectConfirmation(
            bot,
            operation,
            before,
            active,
          );
        if (operation.kind === "collect_item")
          await this.waitForItemCollectionInventoryConfirmation(
            bot,
            operation,
            before,
            active,
          );
        if (operation.kind === "craft")
          await this.waitForCraftInventoryConfirmation(
            bot,
            operation,
            before,
            active,
          );
        if (operation.kind === "dig" && blockEvidence !== undefined)
          await blockEvidence.waitForTargetAirUpdate(
            controller.signal,
            digServerUpdateGraceMs,
          );
        if (
          operation.kind === "place" &&
          blockEvidence !== undefined &&
          !isFrame(operation.item)
        ) {
          const expectedBlockName =
            "chestSample" in operation
              ? wallSign(operation.item)
              : placedName(operation.item);
          await blockEvidence.waitForTargetNamedUpdate(
            controller.signal,
            placeServerUpdateGraceMs,
            expectedBlockName,
          );
        }
        if (
          operation.kind === "use" &&
          operation.target.kind === "block" &&
          active.targetBlockStateIdBefore !== undefined &&
          blockEvidence !== undefined
        ) {
          const changed = await blockEvidence.waitForTargetStateChange(
            active.targetBlockStateIdBefore,
            controller.signal,
            useBlockUpdateGraceMs,
          );
          // Door halves can arrive in separate packets. Wait for the second
          // half without sending another toggle or relaxing server evidence.
          const door = active.checks?.closeDoor;
          if (changed && door) {
            const until = Date.now() + useBlockUpdateGraceMs;
            while (!door.closed(bot) && Date.now() < until)
              await waitTicks(1, controller.signal);
          }
        }
      }
    } catch (error) {
      commandError = error;
      if (
        operation.kind === "collect_item" &&
        error instanceof ItemCollectionError
      ) {
        active.itemCollectionOutcome = error.outcome;
        if (error.pathFailureReason !== undefined)
          active.itemCollectionPathFailureReason = error.pathFailureReason;
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      blockEvidence?.dispose();
      attackEvidence?.();
      itemCollectionEvidence?.();
      active.consumeStatusCleanup?.();
      delete active.consumeStatusCleanup;
      this.stopStallMonitor(active);
      this.cleanupAction(
        active,
        commandError !== undefined || controller.signal.aborted,
      );
      if (active.actionPromise !== undefined && !active.actionSettled)
        await this.waitForActionSettlement(active, 2_000);
    }

    const after = this.safeObserve(bot);
    const serverUpdates =
      blockEvidence?.updates ?? new Map<string, ServerBlockUpdate>();
    const sameLife =
      !active.botDisconnected &&
      this.lifeGeneration === active.startedLifeGeneration;
    const isTravelOperation =
      operation.kind === "move_to" ||
      operation.kind === "move_relative" ||
      operation.kind === "follow_owner";
    const travelCrossedLife = isTravelOperation && !sameLife;
    const craftCrossedLife = operation.kind === "craft" && !sameLife;
    const confirmed =
      (active.checks?.rangedContact === undefined || sameLife) &&
      // A position inside the goal cell can still be an interrupted
      // swim or a transient jump before the server corrects the player.
      (!active.checks?.surfaceSwim ||
        (commandError === undefined && !controller.signal.aborted)) &&
      !active.interruptedForAir &&
      (operation.kind !== "window_transfer" ||
        (sameLife &&
          !controller.signal.aborted &&
          commandError === undefined)) &&
      !travelCrossedLife &&
      !craftCrossedLife &&
      (operation.kind !== "use" ||
        (operation.target.kind !== "block" &&
          active.effectItemName !== "shield") ||
        sameLife) &&
      operationEvidence(bot, operation, before, after, serverUpdates, active);
    const interrupted =
      (controller.signal.aborted && !active.timedOut) || travelCrossedLife;
    const recoveryRequired = !active.actionSettled;
    const hitId =
      operation.kind === "attack"
        ? operation.entityId
        : active.checks?.rangedContact;
    const observedEffect = confirmed
      ? hitId !== undefined && active.targetHitObserved === true
        ? {
            type:
              active.targetDiedObserved === true
                ? ("entity_died" as const)
                : ("entity_hit" as const),
            entityId: hitId,
          }
        : operation.kind === "collect_item" &&
            active.itemCollectionOutcome === "collected"
          ? {
              type: "item_collected" as const,
              entityId: operation.entityId,
            }
          : undefined
      : undefined;
    const itemCollectionOutcome =
      operation.kind !== "collect_item"
        ? undefined
        : (active.itemCollectionOutcome ??
          (active.timedOut ? "deadline_expired" : undefined));
    let status: PlayerOperationStatus;
    let detail: string;
    if (confirmed) {
      status = "successful";
      detail =
        operation.kind === "attack"
          ? active.targetDiedObserved === true
            ? "Mineflayer observed this player damage the target and then observed the target die."
            : "Mineflayer observed this player damage the target; target death was not observed."
          : operation.kind === "collect_item"
            ? "Mineflayer observed this player collect the requested item entity and the matching inventory count increased."
            : operation.kind === "consume"
              ? "The requested item count decreased and food increase or this player's eating-completion status was observed; health recovery was not inferred."
              : "Observed post-action state confirms the requested effect.";
    } else if (travelCrossedLife) {
      status = "interrupted";
      detail = recoveryRequired
        ? "Movement crossed a bot life or connection change; the goal was cancelled, but Mineflayer's native action is still pending. Reconnect before issuing another action."
        : "Movement was interrupted because the bot life or connection changed before its result could be confirmed.";
    } else if (active.timedOut) {
      status = "unverified";
      detail =
        operation.kind === "collect_item"
          ? active.itemCollectionOutcome === "collected"
            ? "A matching pickup event was observed, but the matching inventory increase was not confirmed before the bounded deadline."
            : "The bounded item collection deadline expired without an observed pickup."
          : "The bounded action wait expired; the requested world effect was not confirmed.";
    } else if (interrupted) {
      status = "interrupted";
      detail = recoveryRequired
        ? "Cancellation cleanup ran, but Mineflayer's native action is still pending. Reconnect before issuing another action."
        : "The action was stopped before an observed effect could be confirmed.";
    } else if (commandError !== undefined) {
      status = "failed";
      detail = errorDetail(commandError);
    } else if (
      operation.kind === "collect_item" &&
      active.itemCollectionOutcome === "collected"
    ) {
      status = "unverified";
      detail =
        "A matching pickup event was observed, but the matching inventory increase was not confirmed.";
    } else {
      status = "unverified";
      detail =
        "Mineflayer accepted the request, but the resulting world effect was not observable.";
    }
    const failureReason =
      status === "failed" && commandError instanceof PlayerOperationFailure
        ? commandError.failureReason
        : undefined;
    if (active.moveRelativeLeadInputAttempted)
      detail +=
        " Pathfinder開始前に、同じ水平目標方向へ短い通常移動入力を一度試しました。入力だけでは到達を成功扱いしません。";

    const completedAt = new Date().toISOString();
    const result: PlayerOperationResult = {
      operationId: active.id,
      operation,
      status,
      startedAt: active.startedAt,
      completedAt,
      before,
      after,
      sameLife,
      recoveryRequired,
      ...(observedEffect === undefined ? {} : { observedEffect }),
      ...(itemCollectionOutcome === undefined ? {} : { itemCollectionOutcome }),
      ...(active.itemCollectionPathFailureReason === undefined
        ? {}
        : {
            itemCollectionPathFailureReason:
              active.itemCollectionPathFailureReason,
          }),
      ...(failureReason === undefined ? {} : { failureReason }),
      ...(active.lookSweep === undefined
        ? {}
        : { lookSweep: active.lookSweep }),
      ...(active.homePoiScan === undefined
        ? {}
        : { homePoiScan: active.homePoiScan }),
      detail,
    };
    if (recoveryRequired) {
      this.scheduleRecovery(active);
      this.emit({
        type: "operation_recovery_required",
        at: completedAt,
        operationId: active.id,
        operation: operation.kind,
        detail,
      });
    }
    active.runFinished = true;
    if (
      this.active === active &&
      (active.actionSettled || active.botDisconnected)
    )
      this.active = undefined;
    if (status === "failed") {
      this.emit({
        type: "operation_failed",
        at: completedAt,
        operationId: active.id,
        operation: operation.kind,
        detail,
      });
    } else {
      this.emit({
        type: "operation_completed",
        ...(observedEffect ? { observedEffect } : {}),
        at: completedAt,
        operationId: active.id,
        operation: operation.kind,
        status,
      });
    }
    return result;
  }

  private safeObserve(
    bot: Bot,
    closeRange = this.active?.closeRange ?? false,
  ): PlayerBodyObservation | null {
    try {
      return this.observeSnapshot(bot, this.ownerUsername, { closeRange });
    } catch {
      return null;
    }
  }

  private captureConsumeStatus(bot: Bot, active: ActiveOperation): () => void {
    const client = bot._client as unknown as PacketClient;
    const entity = bot.entity;
    const lifeGeneration = this.lifeGeneration;
    const onEntityStatus = (packet: unknown): void => {
      if (
        !isOwnEatingCompletionPacket(packet, entity.id) ||
        this.boundBot !== bot ||
        this.boundBotEnded ||
        this.disconnectedSinceBind ||
        this.botLifeDead ||
        this.lifeGeneration !== lifeGeneration ||
        bot.entity !== entity ||
        !Number.isFinite(bot.health) ||
        bot.health <= 0
      )
        return;
      try {
        if (this.getBot() !== bot) return;
      } catch {
        return;
      }
      active.consumeStatusObserved = true;
      active.consumeStatusLifeGeneration = lifeGeneration;
    };
    client.on("entity_status", onEntityStatus);
    return () => client.removeListener("entity_status", onEntityStatus);
  }

  private async waitForConsumeEffectConfirmation(
    bot: Bot,
    operation: Extract<PlayerOperation, { kind: "consume" }>,
    before: PlayerBodyObservation | null,
    active: ActiveOperation,
  ): Promise<void> {
    if (before === null) return;
    const serverUpdates = new Map<string, ServerBlockUpdate>();
    const finalAttempt = Math.ceil(
      consumeEffectObservationGraceMs /
        (consumeEffectObservationPollTicks * 50),
    );
    for (let attempt = 0; attempt <= finalAttempt; attempt += 1) {
      const current = this.safeObserve(bot);
      if (
        operationEvidence(
          bot,
          operation,
          before,
          current,
          serverUpdates,
          active,
        )
      )
        return;
      if (attempt === finalAttempt) return;
      await waitTicks(
        consumeEffectObservationPollTicks,
        active.controller.signal,
      );
    }
  }

  private async waitForItemCollectionInventoryConfirmation(
    bot: Bot,
    operation: Extract<PlayerOperation, { kind: "collect_item" }>,
    before: PlayerBodyObservation | null,
    active: ActiveOperation,
  ): Promise<void> {
    if (
      before === null ||
      active.itemCollectionOutcome !== "collected" ||
      active.itemCollectionItem === undefined
    )
      return;

    const finalAttempt = Math.ceil(
      itemCollectionInventoryObservationGraceMs / itemCollectionPollMs,
    );
    for (let attempt = 0; attempt <= finalAttempt; attempt += 1) {
      if (
        operationEvidence(
          bot,
          operation,
          before,
          this.safeObserve(bot),
          new Map<string, ServerBlockUpdate>(),
          active,
        )
      )
        return;
      if (attempt === finalAttempt) return;
      await waitForItemCollectionPoll(active.controller.signal);
    }
  }

  private async waitForCraftInventoryConfirmation(
    bot: Bot,
    operation: Extract<PlayerOperation, { kind: "craft" }>,
    before: PlayerBodyObservation | null,
    active: ActiveOperation,
  ): Promise<void> {
    if (before === null) return;
    const finalAttempt = Math.ceil(
      craftInventoryObservationGraceMs / itemCollectionPollMs,
    );
    const serverUpdates = new Map<string, ServerBlockUpdate>();
    for (let attempt = 0; attempt <= finalAttempt; attempt += 1) {
      if (
        active.controller.signal.aborted ||
        active.botDisconnected ||
        this.active !== active ||
        this.lifeGeneration !== active.startedLifeGeneration
      )
        return;
      try {
        if (this.getBot() !== bot) return;
      } catch {
        return;
      }
      if (
        operationEvidence(
          bot,
          operation,
          before,
          this.safeObserve(bot),
          serverUpdates,
          active,
        )
      )
        return;
      if (attempt === finalAttempt) break;
      await waitForItemCollectionPoll(active.controller.signal);
    }
  }

  private observeSnapshot(
    bot: Bot,
    ownerUsername: string | undefined,
    options: PlayerBodyObservationOptions = {},
  ): PlayerBodyObservation {
    return observePlayerBody(
      bot,
      ownerUsername,
      options,
      this.getAuthoritativeOxygen?.() ?? null,
    );
  }

  // Never release an unfinished native operation on a timer. Only the
  // end of its own connection (or late settlement) releases admission.
  private scheduleRecovery(active: ActiveOperation): void {
    if (!this.mayRecover || active.recoveryPending || active.botDisconnected)
      return;
    active.recoveryPending = true;
    const delay = Math.max(1000, this.nextRecoveryAt - Date.now());
    setTimeout(() => {
      if (
        this.active !== active ||
        active.actionSettled ||
        active.botDisconnected ||
        this.boundBot !== active.bot ||
        this.boundBotEnded
      )
        return;
      try {
        if (this.mayRecover?.() && this.getBot() === active.bot) {
          this.nextRecoveryAt = Date.now() + 60_000;
          active.bot.end("Unsettled player operation");
          return;
        }
      } catch {
        // An unavailable connection or unreadable stop state cannot authorize recovery.
      }
      active.recoveryPending = false;
    }, delay).unref();
  }

  private noteActionSettled(active: ActiveOperation): void {
    active.actionSettled = true;
    if (active.runFinished && this.active === active) this.active = undefined;
  }

  private async waitForActionSettlement(
    active: ActiveOperation,
    timeoutMs: number,
  ): Promise<void> {
    const action = active.actionPromise;
    if (action === undefined || active.actionSettled) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      action.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        () => {
          clearTimeout(timer);
          resolve();
        },
      );
    });
  }

  private stopBot(bot: Bot): void {
    try {
      bot.clearControlStates();
      bot.deactivateItem();
      bot.stopDigging();
      bot.pathfinder.setGoal(null);
      bot.moveVehicle(0, 0);
      if (bot.currentWindow !== null)
        closeWindowWithoutWaiting(bot, bot.currentWindow);
    } catch {
      // A disconnected bot has no active controls to release.
    }
  }

  private startStallMonitor(
    active: ActiveOperation,
    before: PlayerBodyObservation | null,
  ): void {
    // A nearby step onto a mining face normally takes less than one poll.
    // Only shorten the initial wait: a detour or terrain edit is real work.
    const { operation, checks } = active;
    const from = before?.self.position;
    let shortClimb =
      checks?.stopOnStall === "resumeFace" &&
      operation.kind === "move_to" &&
      from !== undefined &&
      !before?.self.inWater &&
      Math.floor(operation.position.y) === Math.floor(from.y) + 1 &&
      Math.hypot(
        operation.position.x - from.x,
        operation.position.z - from.z,
      ) <= 2;
    active.stallTimer = setInterval(() => {
      if (this.active !== active || active.controller.signal.aborted) return;
      const observation = this.safeObserve(active.bot);
      if (observation === null) return;
      const isTravel = isTravelOperation(active.operation);
      const lastTravelPosition = active.lastTravelPosition;
      const signature = isTravel ? undefined : stableSignature(observation);
      const progressed = isTravel
        ? lastTravelPosition === undefined ||
          travelProgressed(lastTravelPosition, observation.self.position)
        : signature !== active.lastProgressSignature;
      if (progressed || active.routeEditStarted || observation.self.inWater)
        shortClimb = false;
      if (progressed) {
        if (isTravel) active.lastTravelPosition = observation.self.position;
        else active.lastProgressSignature = signature ?? "";
        active.lastProgressAt = Date.now();
        active.stallReported = false;
      } else if (
        !active.stallReported &&
        Date.now() - active.lastProgressAt >=
          (shortClimb ? stallCheckMs : stallAfterMs)
      ) {
        active.stallReported = true;
        this.emit({
          type: "operation_stalled",
          at: new Date().toISOString(),
          operationId: active.id,
          operation: active.operation.kind,
          elapsedMs: Date.now() - active.startedAtMs,
        });
        if (
          active.operation.kind === "move_to" &&
          active.checks?.stopOnStall &&
          !isAbortSignalAborted(active.controller.signal)
        ) {
          active.timedOut = true;
          active.controller.abort(
            new ActionTimeoutError(Date.now() - active.lastProgressAt),
          );
        }
      }
    }, stallCheckMs);
  }

  private stopStallMonitor(active: ActiveOperation): void {
    if (active.stallTimer !== undefined) clearInterval(active.stallTimer);
    active.stallTimer = undefined;
  }

  // Fieldwork only. Charging and committing are separate item actions in
  // the game. A cancelled use may leave the item charged, never auto-use it.
  private cleanupAction(
    active: ActiveOperation,
    cancelledOrFailed: boolean,
  ): void {
    const { bot, operation } = active;
    try {
      if (
        operation.kind === "move_to" ||
        operation.kind === "move_relative" ||
        operation.kind === "follow_owner" ||
        operation.kind === "collect_item"
      )
        bot.pathfinder.setGoal(null);
      if (operation.kind === "control") bot.clearControlStates();
      if (operation.kind === "move_vehicle") bot.moveVehicle(0, 0);
      if (operation.kind === "dig") bot.stopDigging();
      if (
        operation.kind === "use" ||
        operation.kind === "consume" ||
        operation.kind === "fish"
      )
        bot.deactivateItem();
      if (
        cancelledOrFailed &&
        (operation.kind !== "window_transfer" ||
          bot.currentWindow === active.transferWindow) &&
        [
          "open_window",
          "window_click",
          "window_transfer",
          "transfer",
          "trade",
          "enchant",
          "anvil",
          "craft",
          "write_book",
        ].includes(operation.kind) &&
        bot.currentWindow !== null
      )
        closeWindowWithoutWaiting(bot, bot.currentWindow);
    } catch {
      // The connection can end while an action is being cancelled.
    }
  }

  private abortActiveTravelForLifecycleChange(bot: Bot, message: string): void {
    const active = this.active;
    if (
      active?.bot !== bot ||
      active.runFinished ||
      (active.operation.kind !== "move_to" &&
        active.operation.kind !== "move_relative" &&
        active.operation.kind !== "follow_owner") ||
      active.controller.signal.aborted
    )
      return;
    active.controller.abort(new Error(message));
  }

  private async watchContact(
    bot: Bot,
    signal: AbortSignal,
    active: ActiveOperation,
    watch: FieldActionChecks["watchDig"],
    run: () => Promise<void>,
  ) {
    if (!watch) return run();
    const checkContact = () => {
      if (!this.isCurrentAction(bot, signal, active)) return;
      let id: number | undefined;
      try {
        id = visibleDigContact(bot, watch.accept);
        if (id === undefined) return;
      } catch {
        return;
      } // The entity or its chunk can unload between ticks.
      bot.off("physicsTick", checkContact);
      watch.interrupt(id);
    };
    bot.on("physicsTick", checkContact);

    try {
      // The view used to select a meal predates equipping the food.
      if (active.operation.kind === "consume") checkContact();
      throwIfAborted(signal);
      await run();
    } finally {
      bot.off("physicsTick", checkContact);
    }
  }

  private isCurrentAction(
    bot: Bot,
    signal: AbortSignal,
    active: ActiveOperation,
  ): boolean {
    if (
      signal.aborted ||
      this.active !== active ||
      active.bot !== bot ||
      active.runFinished ||
      active.botDisconnected ||
      this.boundBot !== bot ||
      this.boundBotEnded ||
      this.disconnectedSinceBind ||
      this.botLifeDead ||
      this.lifeGeneration !== active.startedLifeGeneration ||
      !Number.isFinite(bot.health) ||
      bot.health <= 0 ||
      !Number.isFinite(bot.entity.position.x) ||
      !Number.isFinite(bot.entity.position.y) ||
      !Number.isFinite(bot.entity.position.z)
    )
      return false;
    try {
      return this.getBot() === bot;
    } catch {
      return false;
    }
  }

  private async tryMoveRelativeLeadInput(
    bot: Bot,
    target: { readonly x: number; readonly y: number; readonly z: number },
    signal: AbortSignal,
    active: ActiveOperation,
  ): Promise<void> {
    if (!this.isCurrentAction(bot, signal, active)) return;
    const controls = controlsTowardHorizontalTarget(bot, target);
    if (controls.length === 0) return;
    try {
      bot.pathfinder.setGoal(null);
    } catch {
      return;
    }
    if (!this.isCurrentAction(bot, signal, active)) return;

    const waitController = new AbortController();
    const abortWait = (): void => waitController.abort(signal.reason);
    const abortForLifeChange = (): void =>
      waitController.abort(new Error("Minecraft life changed during movement"));
    const endWait = (): void =>
      waitController.abort(new Error("Minecraft disconnected during movement"));
    const onHealth = (): void => {
      if (
        bot.health <= 0 ||
        this.lifeGeneration !== active.startedLifeGeneration
      )
        abortForLifeChange();
    };
    signal.addEventListener("abort", abortWait, { once: true });
    bot.once("end", endWait);
    bot.once("death", abortForLifeChange);
    bot.once("spawn", abortForLifeChange);
    bot.on("health", onHealth);
    let attempted = false;
    try {
      for (const control of horizontalMovementControls)
        bot.setControlState(control, false);
      for (const control of controls) {
        if (!this.isCurrentAction(bot, signal, active)) return;
        bot.setControlState(control, true);
        attempted = true;
        if (active.operation.kind === "move_relative")
          active.moveRelativeLeadInputAttempted = true;
      }
      if (!attempted) return;

      if (signal.aborted) abortWait();
      await waitTicks(5, waitController.signal);
    } catch (error) {
      if (signal.aborted) throw error;
      // A disconnected client can reject control input; keep the existing operation result handling.
    } finally {
      signal.removeEventListener("abort", abortWait);
      bot.removeListener("end", endWait);
      bot.removeListener("death", abortForLifeChange);
      bot.removeListener("spawn", abortForLifeChange);
      bot.removeListener("health", onHealth);
      for (const control of horizontalMovementControls) {
        try {
          bot.setControlState(control, false);
        } catch {
          // The client may already be disconnected; no further control is possible.
        }
      }
    }
  }

  // Read live connection state at each check, including after awaits.
  private readonly actionHooks: ActionHooks = {
    ownerUsername: () => this.ownerUsername,
    checkAnimal: () => this.checkAnimal,
    lifeGeneration: () => this.lifeGeneration,
    doors: () => this.doors,
    boundBot: () => this.boundBot,
    boundBotEnded: () => this.boundBotEnded,
    botLifeDead: () => this.botLifeDead,
    disconnectedSinceBind: () => this.disconnectedSinceBind,
    getBot: (...args) => this.getBot(...args),
    emit: (...args) => this.emit(...args),
    safeObserve: (...args) => this.safeObserve(...args),
    hasRepeatedDamageFrom: (...args) => this.hasRepeatedDamageFrom(...args),
    isCurrentAction: (...args) => this.isCurrentAction(...args),
    tryMoveRelativeLeadInput: (...args) =>
      this.tryMoveRelativeLeadInput(...args),
    watchContact: (...args) => this.watchContact(...args),
    captureConsumeStatus: (...args) => this.captureConsumeStatus(...args),
  };

  private async dispatch(
    bot: Bot,
    operation: PlayerOperation,
    signal: AbortSignal,
    active: ActiveOperation,
  ): Promise<void> {
    this.emit({
      type: "operation_dispatched",
      ...(operation.kind === "attack"
        ? { entityId: operation.entityId }
        : active.checks?.rangedContact !== undefined
          ? { entityId: active.checks.rangedContact }
          : {}),
      at: new Date().toISOString(),
      operationId: active.id,
      operation: operation.kind,
    });
    switch (operation.kind) {
      case "equip":
      case "open_window":
      case "window_click":
      case "window_transfer":
      case "window_close":
      case "consume":
      case "toss":
      case "transfer":
        return dispatchInventory(
          this.actionHooks,
          bot,
          operation,
          signal,
          active,
        );
      case "move_to":
      case "move_relative":
      case "follow_owner":
      case "control":
      case "mount":
      case "dismount":
      case "move_vehicle":
      case "elytra_fly":
        return dispatchTravel(this.actionHooks, bot, operation, signal, active);
      case "look":
      case "look_sweep":
      case "scan_home":
        return dispatchSurvey(this.actionHooks, bot, operation, signal, active);
      case "dig":
      case "place":
      case "update_sign":
        return dispatchBlocks(this.actionHooks, bot, operation, signal, active);
      case "use":
      case "attack":
      case "fish":
      case "sleep":
      case "wake":
        return dispatchContact(
          this.actionHooks,
          bot,
          operation,
          signal,
          active,
        );
      case "craft":
      case "trade":
      case "enchant":
      case "anvil":
      case "write_book":
        return dispatchWorkshop(bot, operation, signal, active);
      case "collect_item":
        return dispatchPickup(this.actionHooks, bot, operation, signal, active);
    }
    operation satisfies never;
  }
  private bindBot(bot: Bot): void {
    if (this.boundBot === bot) return;
    if (this.boundBot) this.detachWater(this.boundBot);
    for (const detach of this.botHandlers.splice(0)) detach();
    for (const detach of this.inventoryHandlers.splice(0)) detach();
    this.inventoryBoundBot = undefined;
    for (const detach of this.windowUpdateHandlers.values()) detach();
    this.windowUpdateHandlers.clear();
    for (const timer of this.stateTimers.values()) clearTimeout(timer);
    this.stateTimers.clear();
    if (this.pendingBotDeath !== undefined)
      clearTimeout(this.pendingBotDeath.timer);
    this.pendingBotDeath = undefined;
    this.deathAwaitingRespawn = undefined;
    this.pendingPickups.clear();
    this.boundBot = bot;
    this.doors = new IndoorDoors();
    this.boundBotEnded = false;
    this.botLifeDead = !Number.isFinite(bot.health) || bot.health <= 0;
    this.lifeGeneration += 1;
    this.lastStateSignatures.clear();
    this.lastBotDamage = undefined;
    this.pendingDeathNotice = undefined;
    const listen = (
      event: keyof BotEvents,
      handler: (...args: never[]) => void,
    ): void => {
      const typedHandler = handler as never;
      bot.on(event, typedHandler);
      this.botHandlers.push(() => bot.removeListener(event, typedHandler));
    };
    const state =
      (
        reason: Extract<PlayerBodyEvent, { type: "state_changed" }>["reason"],
      ): (() => void) =>
      () =>
        this.scheduleStateEvent(reason);
    listen("health", () => {
      if (this.boundBot === bot && bot.health <= 0) this.markBotLifeDead(bot);
      this.scheduleStateEvent("vitals");
    });
    if (this.waterEnabled) bot.on("physicsTick", this.onWaterTick);
    listen("breath", state("vitals"));
    listen("experience", state("vitals"));
    listen("heldItemChanged", state("inventory"));
    listen("playerCollect", (collector: Entity, entity: Entity) => {
      this.scheduleStateEvent("inventory");
      if (collector.id !== bot.entity.id || !this.canObservePickup(bot)) return;
      try {
        const item = entity.getDroppedItem();
        if (!item) return;
        const before = carriedCount(bot, item.name);
        if (before === undefined) return;
        this.pendingPickups.set(item.name, {
          before,
          at: Date.now(),
          life: this.lifeGeneration,
          dimension: bot.game.dimension,
        });
      } catch {
        // Invalid metadata cannot establish an inventory change.
      }
    });
    listen("windowOpen", (window: Window) => {
      this.pendingPickups.clear();
      this.scheduleStateEvent("window");
      this.windowUpdateHandlers.get(window)?.();
      const onWindowUpdate = (): void => this.scheduleStateEvent("window");
      const events = slotUpdateEvents(window);
      events.on("updateSlot", onWindowUpdate);
      this.windowUpdateHandlers.set(window, () =>
        events.removeListener("updateSlot", onWindowUpdate),
      );
    });
    listen("windowClose", (window: Window | null) => {
      this.scheduleStateEvent("window");
      if (window === null) return;
      const detach = this.windowUpdateHandlers.get(window);
      if (detach === undefined) return;
      detach();
      this.windowUpdateHandlers.delete(window);
    });
    listen("blockUpdate", state("blocks"));
    listen("time", state("time"));
    listen("move", state("position"));
    listen("entitySpawn", state("entities"));
    // Receipt may mean tracking an existing projectile, not its launch.
    listen("entitySpawn", (e?: Entity) => {
      if (!e) return;
      const kind = e.name;
      const self: Partial<Bot> = bot;
      if (
        (kind !== "arrow" && kind !== "trident" && kind !== "spectral_arrow") ||
        !self.entity ||
        this.boundBot !== bot ||
        this.botLifeDead
      )
        return;
      const p = e.position,
        s = bot.entity.position;
      const range = Math.hypot(p.x - s.x, p.y - s.y, p.z - s.z);
      if (range <= 32)
        this.emit({
          type: "projectile_received",
          id: e.id,
          kind,
          at: new Date().toISOString(),
          range,
          position: {
            x: Math.floor(p.x),
            y: Math.floor(p.y),
            z: Math.floor(p.z),
          },
        });
    });
    listen("entityGone", state("entities"));
    listen("entityMoved", state("entities"));
    listen("entityUpdate", state("entities"));
    listen("entityHurt", (target: Entity, source: Entity | undefined) => {
      if (this.boundBot !== bot || target.id !== bot.entity.id) return;
      const at = new Date().toISOString();
      const observedSource = damageSource(bot, source);
      const previous = this.lastBotDamage;
      const observedAtMs = Date.now();
      const repeated =
        previous?.bot === bot &&
        previous.contact?.entity.deref() === source &&
        observedAtMs > previous.observedAtMs &&
        observedAtMs - previous.observedAtMs <= 4000;
      this.lastBotDamage = {
        bot,
        observedAtMs,
        source: observedSource,
        ...(source && source.type !== "player" && source.username === undefined
          ? { contact: { entity: new WeakRef(source), repeated } }
          : {}),
      };
      const hit = consumeHit(bot);
      this.emit({
        type: "bot_damaged",
        ...(hit ? { hit } : {}),
        ...(consumeStarvation(bot) && !source
          ? { starvation: true as const }
          : {}),
        at,
        source: observedSource,
        confidence: observedSource === null ? "unknown" : "observed",
      });
    });
    listen(
      "message",
      (message: unknown, position: unknown, sender: unknown) => {
        if (this.boundBot !== bot) return;
        const cause = deathNoticeCause(
          bot,
          message,
          position,
          sender,
          bot.username,
        );
        if (cause === undefined) return;
        const now = Date.now();
        const pendingDeath = this.pendingBotDeath;
        if (
          pendingDeath?.bot === bot &&
          now >= pendingDeath.observedAtMs &&
          now - pendingDeath.observedAtMs <= deathEvidenceCorrelationMs
        ) {
          if (
            pendingDeath.cause?.provenance === "death_notification" ||
            pendingDeath.causeUpdateEmitted
          )
            return;
          if (JSON.stringify(pendingDeath.cause) === JSON.stringify(cause))
            return;
          pendingDeath.cause = cause;
          pendingDeath.causeUpdateEmitted = true;
          this.emit({
            type: "bot_death_cause_updated",
            at: new Date(now).toISOString(),
            deathAt: pendingDeath.at,
            cause,
          });
          return;
        }
        this.pendingDeathNotice = { bot, observedAtMs: now, cause };
      },
    );
    let initial: DeathContext["initial"];
    listen("death", () => {
      if (
        this.boundBot !== bot ||
        this.boundBotEnded ||
        this.deathAwaitingRespawn?.bot === bot
      )
        return;
      this.markBotLifeDead(bot);
      const now = Date.now();
      const notice = this.pendingDeathNotice;
      const damage = this.lastBotDamage;
      const cause =
        notice?.bot === bot &&
        now >= notice.observedAtMs &&
        now - notice.observedAtMs <= deathEvidenceCorrelationMs
          ? notice.cause
          : damage?.bot === bot &&
              now >= damage.observedAtMs &&
              now - damage.observedAtMs <= deathEvidenceCorrelationMs
            ? {
                source: damage.source,
                confidence:
                  damage.source === null
                    ? ("unknown" as const)
                    : ("observed" as const),
                provenance: "damage_event" as const,
              }
            : undefined;
      if (this.pendingBotDeath !== undefined)
        clearTimeout(this.pendingBotDeath.timer);
      const at = new Date(now).toISOString();
      const pendingBotDeath = {
        bot,
        at,
        observedAtMs: now,
        cause,
        causeUpdateEmitted: false,
        timer: setTimeout(() => {
          if (this.pendingBotDeath === pendingBotDeath)
            this.pendingBotDeath = undefined;
        }, deathEvidenceCorrelationMs),
      };
      this.pendingBotDeath = pendingBotDeath;
      // During a connection the survey is unavailable until the terrain
      // loads. Capture the dying player's position before respawn replaces it.
      const dying: Partial<Bot> = bot;
      const enemy = this.safeObserve(
        bot,
        true,
      )?.perception.nearbyHostiles?.entities.find((e) => e.health !== 0);
      const context =
        dying.entity && dying.game
          ? {
              position: blockCoordinates(dying.entity.position),
              dimension: dying.game.dimension,
              carried: carriedNames(bot),
              ...(enemy ? { hostileDistance: enemy.distance } : {}),
              initial,
            }
          : undefined;
      this.deathAwaitingRespawn = { bot, at, context };
      initial = undefined;
      this.lastBotDamage = undefined;
      this.pendingDeathNotice = undefined;
      this.emit({
        type: "bot_death",
        at,
        ...(cause === undefined ? {} : { cause }),
      });
    });
    listen("end", (reason: unknown) => {
      this.lastBotDamage = undefined;
      this.pendingDeathNotice = undefined;
      this.deathAwaitingRespawn = undefined;
      this.boundBotEnded = true;
      this.detachWater(bot);
      if (this.pendingBotDeath?.bot === bot) {
        clearTimeout(this.pendingBotDeath.timer);
        this.pendingBotDeath = undefined;
      }
      this.disconnectedSinceBind = true;
      if (this.active?.bot === bot) {
        this.active.botDisconnected = true;
        this.abortActiveTravelForLifecycleChange(
          bot,
          "Minecraft connection ended during movement",
        );
        if (this.active.runFinished) this.active = undefined;
      }
      this.emit({
        type: "disconnected",
        at: new Date().toISOString(),
        reason:
          typeof reason === "string"
            ? reason.slice(0, 200)
            : "connection ended",
      });
    });
    listen("spawn", () => {
      // Paper may clear the inventory before sending the lethal health
      // update. On login there may not yet be a regular living sample.
      const fresh: Partial<Bot> = bot;
      initial = fresh.game
        ? {
            at: Date.now(),
            dimension: fresh.game.dimension,
            names: carriedNames(bot),
          }
        : undefined;
      this.water.release(bot);
      const confirmedDeath = this.deathAwaitingRespawn;
      this.lastBotDamage = undefined;
      this.pendingDeathNotice = undefined;
      this.abortActiveTravelForLifecycleChange(
        bot,
        "Minecraft life changed during movement",
      );
      this.lifeGeneration += 1;
      this.botLifeDead = false;
      this.deathAwaitingRespawn = undefined;
      if (confirmedDeath?.bot === bot && !this.boundBotEnded) {
        this.emit({
          type: "bot_respawn",
          at: new Date().toISOString(),
          deathAt: confirmedDeath.at,
        });
      }
      if (this.disconnectedSinceBind) {
        this.disconnectedSinceBind = false;
        this.emit({ type: "reconnected", at: new Date().toISOString() });
      }
      this.scheduleStateEvent("position");
      const staleEntityTimer = this.stateTimers.get("entities");
      if (staleEntityTimer !== undefined) clearTimeout(staleEntityTimer);
      this.stateTimers.delete("entities");
      this.scheduleStateEvent("entities");
    });
    this.bindInventoryEventsWhenReady(bot);
  }

  private markBotLifeDead(bot: Bot): void {
    if (this.boundBot !== bot || this.botLifeDead) return;
    this.botLifeDead = true;
    this.water.release(bot);
    this.lifeGeneration += 1;
    this.abortActiveTravelForLifecycleChange(
      bot,
      "Minecraft life ended during movement",
    );
  }

  private canObservePickup(bot: Bot) {
    return (
      bot === this.boundBot &&
      !this.boundBotEnded &&
      !this.botLifeDead &&
      bot.health > 0 &&
      !bot.currentWindow &&
      (!this.active || passiveDuring(this.active.operation))
    );
  }

  private confirmPassivePickup(bot: Bot) {
    if (!this.pendingPickups.size) return;
    if (!this.canObservePickup(bot)) {
      this.pendingPickups.clear();
      return;
    }
    for (const [item, pending] of this.pendingPickups) {
      const age = Date.now() - pending.at;
      if (
        this.lifeGeneration !== pending.life ||
        bot.game.dimension !== pending.dimension ||
        age < 0 ||
        age > itemCollectionInventoryObservationGraceMs
      ) {
        this.pendingPickups.delete(item);
        continue;
      }
      const after = carriedCount(bot, item);
      if (after === pending.before) continue;
      this.pendingPickups.delete(item);
      if (after === undefined || after < pending.before) continue;
      this.emit({
        type: "passive_pickup",
        at: new Date().toISOString(),
        dimension: pending.dimension,
        item,
        before: pending.before,
        after,
      });
    }
  }

  private bindInventoryEventsWhenReady(bot: Bot): void {
    if (this.boundBot !== bot || this.inventoryBoundBot === bot) return;
    const inventory = initializedInventory(bot);
    if (inventory !== undefined) {
      this.inventoryBoundBot = bot;
      const onInventoryUpdate = (): void => {
        this.confirmPassivePickup(bot);
        this.scheduleStateEvent("inventory");
      };
      inventory.on("updateSlot", onInventoryUpdate);
      this.inventoryHandlers.push(() =>
        inventory.removeListener("updateSlot", onInventoryUpdate),
      );
      return;
    }

    const onPluginsInjected = (): void => {
      // Mineflayer injects its plugins synchronously while emitting this event.
      // Run after all listeners so the inventory plugin has installed its API.
      queueMicrotask(() => this.bindInventoryEventsWhenReady(bot));
    };
    bot.once("inject_allowed", onPluginsInjected);
    this.botHandlers.push(() =>
      bot.removeListener("inject_allowed", onPluginsInjected),
    );
  }

  private scheduleStateEvent(
    reason: Extract<PlayerBodyEvent, { type: "state_changed" }>["reason"],
  ): void {
    if (this.stateTimers.has(reason)) return;
    const scheduledBot = this.boundBot;
    const scheduledLifeGeneration = this.lifeGeneration;
    const timer = setTimeout(
      () => {
        this.stateTimers.delete(reason);
        const bot = this.boundBot;
        if (
          bot === undefined ||
          (reason === "entities" &&
            (bot !== scheduledBot ||
              this.lifeGeneration !== scheduledLifeGeneration))
        )
          return;
        try {
          if (this.getBot() !== bot) return;
        } catch {
          // Ignore entity updates while the client is between death and spawn.
          // The death event is already durable; a fresh observation will follow
          // once Mineflayer's spawn admission is restored.
          return;
        }
        const observation = this.safeObserve(bot, reason !== "blocks");
        if (observation === null) return;
        const signature = semanticSignature(observation, reason);
        if (this.lastStateSignatures.get(reason) === signature) return;
        this.lastStateSignatures.set(reason, signature);
        const scan = observation.perception.nearbyHostiles;
        this.emit({
          type: "state_changed",
          ...(reason === "entities" || reason === "vitals"
            ? {
                sample: {
                  position: { ...observation.self.position },
                  health: observation.self.health,
                  food: observation.self.food,
                  visible: scan?.entities.length ?? null,
                  partial:
                    !!scan &&
                    (scan.candidateSearchMayBeTruncated ||
                      scan.omittedEntityCandidates > 0),
                  trident:
                    scan?.entities.some(
                      (e) =>
                        e.name === "drowned" &&
                        e.equipment?.mainHand === "trident",
                    ) ?? null,
                },
              }
            : {}),
          ...(reason === "entities" &&
          observation.perception.nearbyHostiles?.entities.length
            ? { visibleHostile: true }
            : {}),
          at: observation.observedAt,
          reason,
        });
      },
      reason === "entities" || reason === "blocks" ? 300 : 150,
    );
    this.stateTimers.set(reason, timer);
  }

  private emit(event: PlayerBodyEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Event consumers are isolated from Mineflayer's packet/event loop.
      }
    }
  }
}
export { activateBlockCancellable } from "./body-action.js";

export { performRouteEdit } from "./body-action.js";

export { sleepOnce } from "./body-contact.js";
