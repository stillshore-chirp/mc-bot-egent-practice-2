import { isHostileEntity } from "../decision/hostile-classification.js";
import { walkingHeight } from "./footing.js";
import {
  category,
  chestDisplay,
  displayNames,
  frameAt,
  frameItem,
  isFrame,
  isSign,
  wallSign,
} from "./chest-display.js";
import { workTool, workToolCopy } from "./work-tool.js";
import {
  navigate,
  canCutForTravel,
  type Access,
  type Edit,
} from "./terrain-route.js";
import { consumeHeld, edible, routineFood } from "./food.js";
import { placedName, isSeed } from "./planting.js";
import { WaterRecovery } from "./water-recovery.js";
import { observeWorksite, type Worksite } from "./worksite.js";
import { findBlocksByName } from "./block-search.js";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { Bot, BotEvents } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Entity } from "prismarine-entity";
import type { Item } from "prismarine-item";
import type { Window } from "prismarine-windows";
import pathfinderPackage, {
  type goals as GoalTypes,
} from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import {
  animalInfo,
  fleece,
  conserve,
  type AnimalCheck,
} from "../decision/animal-conservation.js";
import { AppError } from "../domain/errors.js";
import { sameMinecraftIdentity } from "../domain/minecraft-identity.js";
import {
  playerOperationSchema,
  type PlayerOperation,
  type PlayerOperationName,
} from "./player-body-schema.js";
import {
  entityEyeHeight,
  observedBurial,
  visibleIronFace,
  visibleOreFace,
  visibleWorkBlockCenter,
  oreAim,
  raycastHitPosition,
  visibleRepairFace,
  observePlayerBody,
  visibleDigContact,
  travelThreat,
  playerBodyLookSweepDirectionCount,
  playerBodyLookSweepSchema,
  summarizeLookSweepView,
  playerHomePoiCandidateLimit,
  playerHomePoiDoorLimit,
  playerHomePoiRoomCellLimit,
  type BodyBlockCoordinates,
  type PlayerHomePoi,
  type PlayerHomePoiDoor,
  type PlayerHomePoiDirection,
  type PlayerHomePoiScan,
  type BodyItemStack,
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
  occupied,
  type DoorClosure,
  type DoorSkip,
} from "./indoor-doors.js";
import { doorState, openPassage } from "./door-passage.js";
import {
  isHandOperableDoor,
  NavigationMovements,
  type EscapeGap,
} from "./navigation-movements.js";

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

const { goals } = pathfinderPackage;
const bodyControls = [
  "forward",
  "back",
  "left",
  "right",
  "jump",
  "sprint",
  "sneak",
] as const;
const horizontalMovementControls = [
  "forward",
  "back",
  "left",
  "right",
] as const;
const interactRange = 4.5;
const attackRange = 3.2;
const stallCheckMs = 5_000;
const stallAfterMs = 20_000;
const minimumDigTimeoutMs = 35_000;
const digServerUpdateGraceMs = 5_000;
const placeServerUpdateGraceMs = 5_000;
const useBlockUpdateGraceMs = 250;
const maximumDigTimeoutMs = 5 * 60_000;
const itemCollectionPollMs = 250;
const itemCollectionVisibilityGraceMs = 1_000;
const itemCollectionInventoryObservationGraceMs = 1_000;
const craftInventoryObservationGraceMs = 1_000;
// GoalNear evaluates floored block nodes; radius one includes adjacent nodes as goals.
const itemCollectionGoalRange = 1;
const itemCollectionPickupDistance = 1.25;
// Allow a bobbing item a short observation window after a path goal is reached.
const itemCollectionPickupGraceMs = 2_500;
const maximumItemCollectionTimeoutMs = 45_000;
// Mineflayer's consume acknowledgement can arrive just before its inventory and food packets.
// The held slot can be refreshed immediately after switching from a
// building block. Mineflayer may resolve consume before the 32-tick meal
// finishes. Keep observing through the use window before releasing use.
const consumeEffectObservationGraceMs = 2_000;
const consumeEffectObservationPollTicks = 1;
const deathEvidenceCorrelationMs = 1_000;
const homePoiSearchRadius = 128;
const homePoiDoorSearchRadius = 12;
const homePoiSearchSentinel = playerHomePoiCandidateLimit + 1;
const homePoiDoorSearchSentinel = 33;
const homePoiRoofCheckHeight = 8;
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

interface LoadedPrismarineItem {
  toNotch(item: Item | null): unknown;
}

type PrismarineItemLoader = (registry: Bot["registry"]) => LoadedPrismarineItem;

const prismarineItemModule: unknown = createRequire(import.meta.url)(
  "prismarine-item",
);
if (typeof prismarineItemModule !== "function")
  throw new Error("The prismarine-item loader is unavailable");
const loadPrismarineItem = prismarineItemModule as PrismarineItemLoader;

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

function activeWindow(bot: Bot): Window {
  return bot.currentWindow ?? bot.inventory;
}

function selectedItem(window: Window): Item | null {
  return window.selectedItem;
}

function heldItemOrNull(bot: Bot): Item | null {
  return bot.heldItem;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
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
      readonly type: "state_changed";
      readonly visibleHostile?: boolean;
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
  readonly watchThrower?: number;
  readonly travelContact?: (id: number, name: string) => boolean;
  readonly watchMeal?: FieldActionChecks["watchDig"];
  readonly watchDig?: {
    readonly accept: (name: string, distance: number, dy: number) => boolean;
    readonly interrupt: () => void;
  };
  readonly onTravelThreat?: (entityId: number) => void;
  readonly escapeSprint?: boolean;
  readonly runningJump?: (p: BodyBlockCoordinates) => boolean;
  readonly closeDoor?: DoorClosure;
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
  poisoned?(): boolean;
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

interface ActiveOperation {
  closeRange?: boolean;
  checks?: FieldActionChecks;
  readonly id: string;
  readonly operation: PlayerOperation;
  readonly controller: AbortController;
  readonly bot: Bot;
  readonly startedAt: string;
  readonly startedAtMs: number;
  readonly startedLifeGeneration: number;
  interruptedForAir?: boolean;
  equippedToolDurability?: number;
  confirmedTransferWindow?: Window;
  targetBlockStateIdBefore?: number;
  resolvedMoveTarget?: Vec3;
  moveRelativeLeadInputAttempted: boolean;
  done: Promise<PlayerOperationResult>;
  timedOut: boolean;
  lastProgressAt: number;
  lastProgressSignature: string;
  lastTravelPosition: PlayerBodyObservation["self"]["position"] | undefined;
  routeEditStarted?: true;
  stallReported: boolean;
  stallTimer: ReturnType<typeof setInterval> | undefined;
  actionSettled: boolean;
  actionPromise?: Promise<void>;
  runFinished: boolean;
  botDisconnected: boolean;
  recoveryPending?: boolean;
  effectItemName?: string;
  shearing?: { uuid: string; item: string };
  shieldBlocked?: boolean;
  consumeStatusObserved?: boolean;
  consumeStatusLifeGeneration?: number;
  consumeStatusCleanup?: () => void;
  lookSweep?: PlayerBodyLookSweep;
  homePoiScan?: PlayerHomePoiScan;
  expectedTrade?: {
    readonly input1Name: string;
    readonly input1Count: number;
    readonly input2Name: string | null;
    readonly input2Count: number;
    readonly outputName: string;
    readonly outputCount: number;
  };
  fishingCollectedItem?: { readonly name: string; readonly count: number };
  itemCollectionItem?: { readonly name: string };
  targetHitObserved?: boolean;
  targetDiedObserved?: boolean;
  itemCollectionOutcome?: PlayerItemCollectionOutcome;
  itemCollectionPathFailureReason?: PlayerItemCollectionPathFailureReason;
  externalAbort?: () => void;
}

interface ServerBlockUpdate {
  readonly stateId: number;
  readonly name: string;
}

interface PacketClient {
  on(event: string, listener: (packet: unknown) => void): void;
  removeListener(event: string, listener: (packet: unknown) => void): void;
  write(event: string, packet: unknown): void;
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

class ItemCollectionError extends Error {
  public constructor(
    public readonly outcome: Exclude<
      PlayerItemCollectionOutcome,
      "collected" | "deadline_expired"
    >,
    message: string,
    public readonly pathFailureReason?: PlayerItemCollectionPathFailureReason,
  ) {
    super(message);
    this.name = "ItemCollectionError";
  }
}

function classifyItemCollectionPathFailure(
  error: unknown,
): PlayerItemCollectionPathFailureReason {
  if (!(error instanceof Error)) return "unknown";
  if (error.name === "NoPath") return "no_path";
  if (error.name === "Timeout") return "path_timeout";
  return "goto_rejected";
}

function positionVector(position: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}): Vec3 {
  return new Vec3(position.x, position.y, position.z);
}

function blockPosition(position: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}): Vec3 {
  return positionVector(position).floored();
}

// GoalNear floors its arguments. A pickup on a partial floor must
// target the cell above the supporting block, even on an exact retry.
function pickupCell(bot: Bot, position: BodyBlockCoordinates) {
  const cell = blockPosition(position);
  cell.y = walkingHeight(position.y, () => bot.blockAt(cell)?.name);
  return cell;
}

function blockKey(position: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}): string {
  const point = blockPosition(position);
  return `${point.x},${point.y},${point.z}`;
}

function errorDetail(error: unknown): string {
  if (error instanceof Error)
    return `${error.name}: ${error.message}`.slice(0, 320);
  return String(error).slice(0, 320);
}

class PlayerOperationFailure extends Error {
  constructor(
    readonly failureReason: PlayerOperationFailureReason,
    message: string,
  ) {
    super(message);
  }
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

const homePoiDirections: readonly {
  readonly direction: PlayerHomePoiDirection;
  readonly x: number;
  readonly z: number;
}[] = [
  { direction: "north", x: 0, z: -1 },
  { direction: "south", x: 0, z: 1 },
  { direction: "east", x: 1, z: 0 },
  { direction: "west", x: -1, z: 0 },
];

function scanLoadedHomePois(bot: Bot, signal: AbortSignal): PlayerHomePoiScan {
  throwIfAborted(signal);
  const observedAt = new Date().toISOString();
  const origin = bot.entity.position.clone();
  const center = origin.floored();
  const rawCandidates = findBlocksByName(bot, {
    matchesName: (name) => name.endsWith("_bed"),
    matchesBlock: isBedHeadPoi,
    point: origin,
    // Mineflayer floors point internally; the live-origin filter below enforces the 128-block sphere.
    maxDistance: homePoiSearchRadius + 2,
    count: homePoiSearchSentinel,
  });
  const candidates = rawCandidates
    .filter((position) => origin.distanceTo(position) <= homePoiSearchRadius)
    .filter(
      (position, index, all) =>
        all.findIndex(
          (candidate) => blockKey(candidate) === blockKey(position),
        ) === index,
    )
    .sort((left, right) => origin.distanceTo(left) - origin.distanceTo(right));
  const homes: PlayerHomePoi[] = [];
  for (const candidate of candidates.slice(0, playerHomePoiCandidateLimit)) {
    throwIfAborted(signal);
    const bed = bot.blockAt(candidate);
    if (bed === null || !isBedHeadPoi(bed)) continue;
    homes.push(analyzeHomePoi(bot, bed, observedAt, signal));
  }
  const candidateSearchMayBeTruncated =
    rawCandidates.length >= homePoiSearchSentinel ||
    candidates.length >= homePoiSearchSentinel;
  return {
    source: "loaded_home_poi_scan",
    observedAt,
    dimension: bot.game.dimension,
    center: blockCoordinates(center),
    radius: homePoiSearchRadius,
    coverage: "loaded_blocks_only",
    candidateLimit: playerHomePoiCandidateLimit,
    omittedCandidatesAtLeast: Math.max(
      0,
      candidates.length - playerHomePoiCandidateLimit,
    ),
    candidateSearchMayBeTruncated,
    worldAbsenceEstablished: false,
    homes,
  };
}

function analyzeHomePoi(
  bot: Bot,
  bed: Block,
  observedAt: string,
  signal: AbortSignal,
): PlayerHomePoi {
  const bedHead = bed.position.floored();
  const connected = new Map<string, Vec3>();
  const checked = new Set<string>();
  const queue: Vec3[] = [];
  let incompleteBoundary = false;
  let roomSearchTruncated = false;
  for (const direction of homePoiDirections) {
    const seed = bedHead.offset(direction.x, 0, direction.z);
    const walkable = flatWalkableCell(bot, seed);
    if (walkable === null) incompleteBoundary = true;
    else if (walkable) addConnectedCell(seed, connected, queue, checked);
  }
  while (queue.length > 0) {
    throwIfAborted(signal);
    const current = queue.shift();
    if (current === undefined) break;
    for (const direction of homePoiDirections) {
      const candidate = current.offset(direction.x, 0, direction.z);
      const key = blockKey(candidate);
      if (checked.has(key)) continue;
      checked.add(key);
      const walkable = flatWalkableCell(bot, candidate);
      if (walkable === null) {
        incompleteBoundary = true;
        continue;
      }
      if (!walkable) continue;
      if (connected.size >= playerHomePoiRoomCellLimit) {
        roomSearchTruncated = true;
        continue;
      }
      connected.set(key, candidate);
      queue.push(candidate);
    }
  }

  const rawDoorPositions = findBlocksByName(bot, {
    matchesName: isHandOperableDoor,
    point: bedHead,
    maxDistance: homePoiDoorSearchRadius,
    count: homePoiDoorSearchSentinel,
  });
  let doorSearchMayBeTruncated =
    rawDoorPositions.length >= homePoiDoorSearchSentinel;
  const canonicalDoors = new Map<string, Block>();
  for (const position of rawDoorPositions) {
    throwIfAborted(signal);
    const found = bot.blockAt(position);
    if (found === null || !isHandOperableDoor(found.name)) continue;
    const properties = found.getProperties();
    const lowerPosition =
      properties.half === "upper"
        ? found.position.offset(0, -1, 0)
        : found.position;
    const lowerDoor = bot.blockAt(lowerPosition);
    if (lowerDoor === null || !isHandOperableDoor(lowerDoor.name)) continue;
    canonicalDoors.set(blockKey(lowerDoor.position), lowerDoor);
  }
  doorSearchMayBeTruncated ||= canonicalDoors.size > playerHomePoiDoorLimit;
  const doors = [...canonicalDoors.values()]
    .sort(
      (left, right) =>
        bedHead.distanceTo(left.position) - bedHead.distanceTo(right.position),
    )
    .slice(0, playerHomePoiDoorLimit)
    .map((door) =>
      classifyHomeDoor(
        bot,
        door,
        connected,
        incompleteBoundary,
        roomSearchTruncated,
        observedAt,
      ),
    );

  const verifiedDoorCount = doors.filter(
    (door) => door.relation === "verified",
  ).length;
  const doorRelationStatus = verifiedDoorCount > 0 ? "verified" : "unknown";
  const doorRelationReason: PlayerHomePoi["doorRelationReason"] =
    verifiedDoorCount > 0
      ? "verified_flat_room_boundary"
      : roomSearchTruncated
        ? "room_region_limit_reached"
        : incompleteBoundary
          ? "unloaded_room_boundary"
          : doorSearchMayBeTruncated
            ? "door_search_truncated"
            : connected.size === 0
              ? "no_bed_adjacent_walkable_cells"
              : doors.some((door) => door.reason === "ambiguous_boundary")
                ? "ambiguous_boundary"
                : "no_supported_closed_wood_door_boundary";
  return {
    bedName: bed.name,
    bedHead: blockCoordinates(bedHead),
    observedAt,
    doorRelationStatus,
    doorRelationReason,
    connectedRoomCellCount: connected.size,
    roomSearchTruncated,
    doorSearchMayBeTruncated,
    doors,
  };
}

function addConnectedCell(
  position: Vec3,
  connected: Map<string, Vec3>,
  queue: Vec3[],
  checked: Set<string>,
): void {
  const key = blockKey(position);
  if (connected.has(key)) return;
  connected.set(key, position);
  checked.add(key);
  queue.push(position);
}

function flatWalkableCell(bot: Bot, feetPosition: Vec3): boolean | null {
  const feet = bot.blockAt(feetPosition);
  const head = bot.blockAt(feetPosition.offset(0, 1, 0));
  const floor = bot.blockAt(feetPosition.offset(0, -1, 0));
  if (feet === null || head === null || floor === null) return null;
  return (
    isAirBlock(feet.name) &&
    isAirBlock(head.name) &&
    floor.boundingBox === "block"
  );
}

function classifyHomeDoor(
  bot: Bot,
  door: Block,
  connected: ReadonlyMap<string, Vec3>,
  incompleteBoundary: boolean,
  roomSearchTruncated: boolean,
  observedAt: string,
): PlayerHomePoiDoor {
  const position = door.position.floored();
  const properties = door.getProperties();
  const facing = homePoiDirection(properties.facing);
  const observedState =
    properties.open === true
      ? "open"
      : properties.open === false
        ? "closed"
        : "unknown";
  const unknown = (reason: PlayerHomePoiDoor["reason"]): PlayerHomePoiDoor => ({
    position: blockCoordinates(position),
    facing,
    observedState,
    relation: "unknown",
    reason,
    insideCell: null,
    outsideCell: null,
    relationObservedAt: null,
    observedAt,
  });
  if (observedState === "open") return unknown("door_open");
  if (observedState !== "closed") return unknown("door_state_unknown");
  if (facing === null) return unknown("ambiguous_boundary");
  if (incompleteBoundary || roomSearchTruncated)
    return unknown("room_evidence_incomplete");

  const insideCells: Vec3[] = [];
  const outsideCells: Vec3[] = [];
  const facingAxis = homePoiDirections.find(
    (direction) => direction.direction === facing,
  );
  if (facingAxis === undefined) return unknown("ambiguous_boundary");
  for (const neighbor of [
    position.offset(facingAxis.x, 0, facingAxis.z),
    position.offset(-facingAxis.x, 0, -facingAxis.z),
  ]) {
    const key = blockKey(neighbor);
    if (connected.has(key)) {
      insideCells.push(neighbor);
      continue;
    }
    const walkable = flatWalkableCell(bot, neighbor);
    if (walkable) outsideCells.push(neighbor);
  }
  if (insideCells.length !== 1 || outsideCells.length !== 1)
    return unknown("ambiguous_boundary");
  const insideCell = insideCells[0];
  const outsideCell = outsideCells[0];
  if (insideCell === undefined || outsideCell === undefined)
    return unknown("ambiguous_boundary");
  const insideRoofed = roofedAt(bot, insideCell);
  const outsideRoofed = roofedAt(bot, outsideCell);
  if (insideRoofed === null || outsideRoofed === null)
    return unknown("room_evidence_incomplete");
  if (!insideRoofed || outsideRoofed) return unknown("ambiguous_boundary");
  return {
    position: blockCoordinates(position),
    facing,
    observedState,
    relation: "verified",
    reason: "closed_flat_room_boundary",
    insideCell: blockCoordinates(insideCell),
    outsideCell: blockCoordinates(outsideCell),
    relationObservedAt: observedAt,
    observedAt,
  };
}

function roofedAt(bot: Bot, feetPosition: Vec3): boolean | null {
  for (let offset = 2; offset <= homePoiRoofCheckHeight; offset += 1) {
    const block = bot.blockAt(feetPosition.offset(0, offset, 0));
    if (block === null) return null;
    if (block.boundingBox === "block") return true;
    if (!isAirBlock(block.name)) return null;
  }
  return false;
}

function isBedHeadPoi(block: Block): boolean {
  if (!block.name.endsWith("_bed")) return false;
  try {
    return block.getProperties().part === "head";
  } catch {
    return false;
  }
}

function homePoiDirection(value: unknown): PlayerHomePoiDirection | null {
  return value === "north" ||
    value === "south" ||
    value === "east" ||
    value === "west"
    ? value
    : null;
}

function isAirBlock(name: string): boolean {
  return name === "air" || name === "cave_air" || name === "void_air";
}

function blockCoordinates(position: Vec3): BodyBlockCoordinates {
  const block = position.floored();
  return { x: block.x, y: block.y, z: block.z };
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Player operation interrupted");
}

function isAbortSignalAborted(signal: AbortSignal): boolean {
  return signal.aborted;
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

function waitForItemCollectionPoll(signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(abortError(signal));
    };
    const timer = setTimeout(finish, itemCollectionPollMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function waitForAction<T>(action: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = (): void => finish(() => reject(abortError(signal)));
    signal.addEventListener("abort", onAbort, { once: true });
    action.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) =>
        finish(() =>
          reject(
            error instanceof Error
              ? error
              : new Error("Mineflayer action rejected"),
          ),
        ),
    );
  });
}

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

function waitTicks(ticks: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ticks * 50);
    const abort = (): void => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

// A log can drop under the next segment of the trunk. A path into that
// one-block-high gap cannot finish. Approach the edge of the current
// supported cell once, with the trunk itself acting as the stop.
export function trunkEdge(
  bot: Bot,
  target: BodyBlockCoordinates,
  permits?: FieldActionChecks["securePassage"],
) {
  const feet = bot.entity.position;
  const here = feet.floored();
  const next = new Vec3(target.x, target.y, target.z).floored();
  const dx = next.x - here.x,
    dz = next.z - here.z;
  if (
    !bot.entity.onGround ||
    Math.abs(feet.y - target.y) > 0.1 ||
    next.y !== here.y ||
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    !bot.blockAt(next.offset(0, 1, 0))?.name.endsWith("_log") ||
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

function waitForPhysicsTick(bot: Bot, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }

    const timeout: { timer?: ReturnType<typeof setTimeout> } = {};
    const cleanup = (): void => {
      if (timeout.timer !== undefined) clearTimeout(timeout.timer);
      bot.removeListener("physicsTick", onPhysicsTick);
      signal.removeEventListener("abort", onAbort);
    };
    const onPhysicsTick = (): void => {
      cleanup();
      resolve();
    };
    const onAbort = (): void => {
      cleanup();
      reject(abortError(signal));
    };

    bot.once("physicsTick", onPhysicsTick);
    signal.addEventListener("abort", onAbort, { once: true });
    timeout.timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for a Minecraft physics tick"));
    }, 250);
  });
}

function closeWindowWithoutWaiting(bot: Bot, window: Window): boolean {
  try {
    // Stop and event callbacks must release local window ownership synchronously.
    // Mineflayer performs that release before resolving this Promise; rejection is
    // handled here because these callbacks cannot await without delaying stop.
    void bot.closeWindow(window).catch(() => undefined);
  } catch {
    // A disconnected bot may throw before returning the close Promise.
  }
  return bot.currentWindow !== window;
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

function countNamedItem(
  observation: PlayerBodyObservation | null,
  itemName: string,
): number {
  return (
    observation?.self.inventory
      .filter((item) => item.name === itemName)
      .reduce((total, item) => total + item.count, 0) ?? 0
  );
}

function countNamedItemInPlayerStorage(
  observation: PlayerBodyObservation | null,
  itemName: string,
  inventoryStart: number,
  inventoryEnd: number,
): number {
  return (
    observation?.self.inventory
      .filter(
        (item) =>
          item.slot >= inventoryStart &&
          item.slot < inventoryEnd &&
          item.name === itemName,
      )
      .reduce((total, item) => total + item.count, 0) ?? 0
  );
}

function stackAt(observation: PlayerBodyObservation | null, slot: number) {
  return observation?.self.inventory.find((item) => item.slot === slot) ?? null;
}

function countWindowItem(
  observation: PlayerBodyObservation | null,
  itemName: string,
): number {
  const window = observation?.window;
  if (window === null || window === undefined) return 0;
  return window.slots
    .slice(0, window.inventoryStart)
    .filter((item): item is BodyItemStack => item?.name === itemName)
    .reduce((total, item) => total + item.count, 0);
}

function countWindowItemInPlayerInventory(
  observation: PlayerBodyObservation | null,
  itemName: string,
): number {
  const window = observation?.window;
  if (window === null || window === undefined)
    return countNamedItem(observation, itemName);
  return window.slots
    .slice(window.inventoryStart, window.inventoryEnd)
    .filter((item) => item?.name === itemName)
    .reduce((total, item) => total + (item?.count ?? 0), 0);
}

function newEnchantmentObserved(
  before: PlayerBodyObservation | null,
  after: PlayerBodyObservation | null,
  itemName: string,
): boolean {
  const oldEnchantments = new Set(
    before?.self.inventory
      .filter((item) => item.name === itemName)
      .flatMap((item) =>
        item.enchantments.map((entry) => `${entry.name}:${entry.level}`),
      ) ?? [],
  );
  return (
    after?.self.inventory.some(
      (item) =>
        item.name === itemName &&
        item.enchantments.some(
          (entry) => !oldEnchantments.has(`${entry.name}:${entry.level}`),
        ),
    ) ?? false
  );
}

function blockAtObservation(
  observation: PlayerBodyObservation | null,
  position: { readonly x: number; readonly y: number; readonly z: number },
) {
  const key = blockKey(position);
  return observation?.perception.blocks.find(
    (block) => blockKey(block.position) === key,
  );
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
  if (operation.kind === "collect_item") {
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
  if (before === null || after === null) return false;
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
    case "look": {
      const target = positionVector(operation.target);
      const eye = new Vec3(
        afterPos.x,
        afterPos.y + after.self.eyeHeight,
        afterPos.z,
      );
      const delta = target.minus(eye);
      const expectedYaw = Math.atan2(-delta.x, -delta.z);
      const expectedPitch = Math.atan2(delta.y, Math.hypot(delta.x, delta.z));
      const yawDiff = Math.atan2(
        Math.sin(after.self.yaw - expectedYaw),
        Math.cos(after.self.yaw - expectedYaw),
      );
      return (
        Math.abs(yawDiff) < 0.12 &&
        Math.abs(after.self.pitch - expectedPitch) < 0.12
      );
    }
    case "look_sweep":
      return active.lookSweep?.complete === true;
    case "scan_home":
      return active.homePoiScan !== undefined;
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
    case "equip": {
      const equipped = after.self.equipment[operation.destination];
      const minimum = active.checks?.minimumDurability;
      return (
        equipped?.name === operation.item &&
        (active.equippedToolDurability === undefined ||
          equipped.durability === active.equippedToolDurability) &&
        (minimum === undefined || (equipped.durability ?? 0) >= minimum)
      );
    }
    case "dig": {
      const update = serverBlockUpdates.get(blockKey(operation.position));
      const observed = bot.blockAt(blockPosition(operation.position));
      return (
        update !== undefined &&
        observed?.stateId === update.stateId &&
        ["air", "cave_air", "void_air"].includes(update.name)
      );
    }
    case "place": {
      if ("chestSample" in operation) {
        const sample = operation.chestSample;
        const p = blockPosition(operation.position);
        if (
          countNamedItem(before, operation.item) -
            countNamedItem(after, operation.item) !==
          (operation.emptyFrameId === undefined ? 1 : 0)
        )
          return false;
        if (isFrame(operation.item))
          return (
            frameAt(bot, p)?.name === operation.item &&
            frameItem(bot, p) === sample &&
            countNamedItem(before, sample) - countNamedItem(after, sample) === 1
          );
        const group = category(sample);
        const sign = bot.blockAt(p);
        return (
          !!group &&
          serverBlockUpdates.get(blockKey(p))?.name ===
            wallSign(operation.item) &&
          sign?.name === wallSign(operation.item) &&
          sign.getSignText()[0].trim() === displayNames[group]
        );
      }
      const update = serverBlockUpdates.get(blockKey(operation.position));
      const observed = bot.blockAt(blockPosition(operation.position));
      const bucketBlock = placedName(operation.item);
      const expectedBlock = bot.registry.blocksByName[bucketBlock];
      return (
        update !== undefined &&
        observed?.stateId === update.stateId &&
        !["air", "cave_air", "void_air"].includes(update.name) &&
        update.name !== "unknown" &&
        expectedBlock?.name === update.name
      );
    }
    case "craft":
      return (
        countNamedItemInPlayerStorage(
          after,
          operation.item,
          bot.inventory.inventoryStart,
          bot.inventory.inventoryEnd,
        ) >=
        countNamedItemInPlayerStorage(
          before,
          operation.item,
          bot.inventory.inventoryStart,
          bot.inventory.inventoryEnd,
        ) +
          operation.count
      );
    case "open_window":
      return after.window !== null && before.window?.id !== after.window.id;
    case "window_click": {
      const beforeSlot = before.window?.slots[operation.slot] ?? null;
      const afterSlot = after.window?.slots[operation.slot] ?? null;
      return (
        JSON.stringify(beforeSlot) !== JSON.stringify(afterSlot) ||
        JSON.stringify(before.window?.selectedItem) !==
          JSON.stringify(after.window?.selectedItem)
      );
    }
    case "window_transfer": {
      if (
        !active.confirmedTransferWindow ||
        active.confirmedTransferWindow !== bot.currentWindow ||
        before.window === null ||
        before.window.id !== after.window?.id ||
        before.window.type !== after.window.type ||
        before.window.inventoryStart !== after.window.inventoryStart ||
        before.window.inventoryEnd !== after.window.inventoryEnd ||
        before.window.selectedItem !== null ||
        after.window.selectedItem !== null
      )
        return false;
      const inventoryBefore = countWindowItemInPlayerInventory(
        before,
        operation.item,
      );
      const inventoryAfter = countWindowItemInPlayerInventory(
        after,
        operation.item,
      );
      const windowBefore = countWindowItem(before, operation.item);
      const windowAfter = countWindowItem(after, operation.item);
      return operation.direction === "inventory_to_window"
        ? inventoryBefore - inventoryAfter === operation.count &&
            windowAfter - windowBefore === operation.count
        : windowBefore - windowAfter === operation.count &&
            inventoryAfter - inventoryBefore === operation.count;
    }
    case "window_close":
      return before.window !== null && after.window === null;
    case "consume":
      if (active.effectItemName === undefined) return false;
      return (
        countNamedItem(after, active.effectItemName) <
          countNamedItem(before, active.effectItemName) &&
        ((after.self.food !== null &&
          before.self.food !== null &&
          after.self.food > before.self.food) ||
          (active.consumeStatusObserved === true &&
            active.consumeStatusLifeGeneration !== undefined))
      );
    case "toss":
      return (
        countNamedItem(after, operation.item) <=
        countNamedItem(before, operation.item) - operation.count
      );
    case "transfer": {
      const sourceBefore = stackAt(before, operation.sourceSlot);
      const sourceAfter = stackAt(after, operation.sourceSlot);
      const destinationBefore = stackAt(before, operation.destinationSlot);
      const destinationAfter = stackAt(after, operation.destinationSlot);
      if (sourceBefore === null || destinationAfter === null) return false;
      const sourceReduced =
        sourceAfter === null ||
        sourceAfter.count < sourceBefore.count ||
        sourceAfter.itemId !== sourceBefore.itemId;
      const destinationReceived =
        destinationAfter.itemId === sourceBefore.itemId &&
        (destinationBefore === null ||
          destinationAfter.count > destinationBefore.count);
      const swapped =
        destinationBefore !== null &&
        sourceAfter !== null &&
        sourceAfter.itemId === destinationBefore.itemId &&
        destinationAfter.itemId === sourceBefore.itemId;
      return sourceReduced && (destinationReceived || swapped);
    }
    case "fish":
      return (
        active.fishingCollectedItem !== undefined &&
        countNamedItem(after, active.fishingCollectedItem.name) -
          countNamedItem(before, active.fishingCollectedItem.name) >=
          active.fishingCollectedItem.count
      );
    case "sleep":
      return after.self.sleeping;
    case "wake":
      return !after.self.sleeping;
    case "mount":
      return after.self.mountedEntityId === operation.entityId;
    case "dismount":
      return (
        before.self.mountedEntityId !== null &&
        after.self.mountedEntityId === null
      );
    case "trade": {
      const trade = active.expectedTrade;
      if (trade === undefined) return false;
      const deltas = new Map<string, number>();
      deltas.set(
        trade.outputName,
        (deltas.get(trade.outputName) ?? 0) + trade.outputCount,
      );
      deltas.set(
        trade.input1Name,
        (deltas.get(trade.input1Name) ?? 0) - trade.input1Count,
      );
      if (trade.input2Name !== null)
        deltas.set(
          trade.input2Name,
          (deltas.get(trade.input2Name) ?? 0) - trade.input2Count,
        );
      return [...deltas].every(
        ([name, expectedDelta]) =>
          countNamedItem(after, name) - countNamedItem(before, name) ===
          expectedDelta,
      );
    }
    case "enchant":
      return newEnchantmentObserved(before, after, operation.item);
    case "anvil": {
      const afterStacks = after.self.inventory.filter(
        (item) => item.name === operation.firstItem,
      );
      if (operation.operation === "rename")
        return (
          afterStacks.some((item) => item.customName === operation.name) &&
          !before.self.inventory.some(
            (item) =>
              item.name === operation.firstItem &&
              item.customName === operation.name,
          )
        );
      if (operation.name !== undefined)
        return (
          afterStacks.some((item) => item.customName === operation.name) &&
          !before.self.inventory.some(
            (item) =>
              item.name === operation.firstItem &&
              item.customName === operation.name,
          )
        );
      const oldStacks = before.self.inventory.filter(
        (item) => item.name === operation.firstItem,
      );
      return afterStacks.some(
        (item) =>
          (item.durability !== null &&
            oldStacks.some(
              (old) =>
                old.durability !== null &&
                item.durability !== null &&
                item.durability > old.durability,
            )) ||
          item.enchantments.some(
            (enchantment) =>
              !oldStacks.some((old) =>
                old.enchantments.some(
                  (oldEnchantment) =>
                    oldEnchantment.name === enchantment.name &&
                    oldEnchantment.level >= enchantment.level,
                ),
              ),
          ),
      );
    }
    case "use":
      if (operation.target.kind === "block") {
        const key = blockKey(operation.target.position);
        const update = serverBlockUpdates.get(key);
        const oldStateId = active.targetBlockStateIdBefore;
        const observed = bot.blockAt(blockPosition(operation.target.position));
        const blockChanged =
          update !== undefined &&
          oldStateId !== undefined &&
          update.stateId !== oldStateId &&
          observed?.stateId === update.stateId;
        const openedWindow =
          after.window !== null && before.window?.id !== after.window.id;
        if (active.checks?.closeDoor)
          return blockChanged && active.checks.closeDoor.closed(bot);
        return blockChanged || openedWindow;
      }
      if (operation.target.kind === "item") {
        const itemName = active.effectItemName;
        if (itemName === "shield") {
          const slot = operation.target.offHand ? "off-hand" : "hand";
          const old = before.self.equipment[slot],
            current = after.self.equipment[slot];
          return (
            !active.botDisconnected &&
            (active.shieldBlocked === true ||
              (old?.name === "shield" &&
                current?.name === "shield" &&
                old.durability !== null &&
                current.durability !== null &&
                current.durability < old.durability))
          );
        }
        return (
          itemName !== undefined &&
          countNamedItem(after, itemName) < countNamedItem(before, itemName)
        );
      }
      if (active.shearing) {
        const sheep = bot.entities[operation.target.entityId];
        const wool = sheep && fleece(bot, sheep);
        return (
          !!sheep?.isValid &&
          sheep.uuid === active.shearing.uuid &&
          wool?.item === active.shearing.item &&
          wool.sheared
        );
      }
      return (
        JSON.stringify(before.window) !== JSON.stringify(after.window) ||
        (active.effectItemName !== undefined &&
          countNamedItem(after, active.effectItemName) <
            countNamedItem(before, active.effectItemName))
      );
    case "write_book": {
      const beforePages = stackAt(before, operation.slot)?.bookPages;
      const afterPages = stackAt(after, operation.slot)?.bookPages;
      return (
        afterPages !== undefined &&
        JSON.stringify(afterPages) === JSON.stringify(operation.pages) &&
        JSON.stringify(beforePages) !== JSON.stringify(afterPages)
      );
    }
    case "update_sign": {
      const block = blockAtObservation(after, operation.position);
      const oldBlock = blockAtObservation(before, operation.position);
      const actualText = block?.signText?.[operation.back ? 1 : 0];
      return (
        typeof actualText === "string" &&
        actualText === operation.text.join("\n") &&
        oldBlock?.signText?.[operation.back ? 1 : 0] !== actualText
      );
    }
  }
}

function captureServerBlockUpdates(
  bot: Bot,
  target: Vec3,
): {
  readonly updates: Map<string, ServerBlockUpdate>;
  waitForTargetAirUpdate(
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<boolean>;
  waitForTargetNamedUpdate(
    signal: AbortSignal,
    timeoutMs: number,
    expectedName: string,
  ): Promise<boolean>;
  waitForTargetStateChange(
    previousStateId: number,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<boolean>;
  dispose(): void;
} {
  const updates = new Map<string, ServerBlockUpdate>();
  const targetUpdateWaiters = new Set<() => void>();
  const client = bot._client as unknown as PacketClient;
  const accept = (point: Vec3, stateId: number): void => {
    if (blockKey(point) !== blockKey(target) || !Number.isInteger(stateId))
      return;
    const state = bot.registry.blocksByStateId[stateId];
    const update = {
      stateId,
      name: state?.name ?? (stateId === 0 ? "air" : "unknown"),
    };
    updates.set(blockKey(point), update);
    targetUpdateWaiters.forEach((notify) => notify());
  };
  const single = (raw: unknown): void => {
    if (typeof raw !== "object" || raw === null) return;
    const packet = raw as {
      readonly location?: {
        readonly x?: unknown;
        readonly y?: unknown;
        readonly z?: unknown;
      };
      readonly type?: unknown;
    };
    const point = packet.location;
    if (
      typeof point?.x === "number" &&
      typeof point.y === "number" &&
      typeof point.z === "number" &&
      typeof packet.type === "number"
    )
      accept(new Vec3(point.x, point.y, point.z), packet.type);
  };
  const multi = (raw: unknown): void => {
    if (typeof raw !== "object" || raw === null) return;
    const packet = raw as {
      readonly records?: readonly unknown[];
      readonly chunkCoordinates?: {
        readonly x?: unknown;
        readonly y?: unknown;
        readonly z?: unknown;
      };
      readonly chunkX?: unknown;
      readonly chunkZ?: unknown;
    };
    if (!Array.isArray(packet.records)) return;
    for (const rawRecord of packet.records) {
      let point: Vec3;
      let stateId: number;
      if (bot.supportFeature("usesMultiblockSingleLong")) {
        if (typeof rawRecord !== "number") continue;
        const base = packet.chunkCoordinates;
        if (
          typeof base?.x !== "number" ||
          typeof base.y !== "number" ||
          typeof base.z !== "number"
        )
          continue;
        point = new Vec3(base.x, base.y, base.z)
          .scale(16)
          .offset(
            (rawRecord >> 8) & 0x0f,
            rawRecord & 0x0f,
            (rawRecord >> 4) & 0x0f,
          );
        stateId = rawRecord >> 12;
      } else {
        if (typeof rawRecord !== "object" || rawRecord === null) continue;
        const record = rawRecord as {
          readonly horizontalPos?: unknown;
          readonly y?: unknown;
          readonly blockId?: unknown;
        };
        if (
          typeof record.horizontalPos !== "number" ||
          typeof record.y !== "number" ||
          typeof record.blockId !== "number" ||
          typeof packet.chunkX !== "number" ||
          typeof packet.chunkZ !== "number"
        )
          continue;
        const x = (record.horizontalPos >> 4) & 0x0f;
        const z = record.horizontalPos & 0x0f;
        point = new Vec3(
          packet.chunkX * 16 + x,
          record.y,
          packet.chunkZ * 16 + z,
        );
        stateId = record.blockId;
      }
      accept(point, stateId);
    }
  };
  client.on("block_change", single);
  client.on("multi_block_change", multi);
  const waitForMatchingTargetUpdate = (
    signal: AbortSignal,
    timeoutMs: number,
    matches: (update: ServerBlockUpdate) => boolean,
  ): Promise<boolean> => {
    const hasMatchingUpdate = (): boolean => {
      const update = updates.get(blockKey(target));
      return update !== undefined && matches(update);
    };
    if (hasMatchingUpdate()) return Promise.resolve(true);
    if (signal.aborted || timeoutMs <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (confirmed: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        targetUpdateWaiters.delete(onTargetUpdate);
        resolve(confirmed);
      };
      const onTargetUpdate = (): void => {
        if (hasMatchingUpdate()) finish(true);
      };
      const onAbort = (): void => finish(false);
      targetUpdateWaiters.add(onTargetUpdate);
      signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => finish(hasMatchingUpdate()), timeoutMs);
      if (signal.aborted) finish(false);
    });
  };
  return {
    updates,
    waitForTargetAirUpdate: (signal, timeoutMs) =>
      waitForMatchingTargetUpdate(signal, timeoutMs, (update) =>
        ["air", "cave_air", "void_air"].includes(update.name),
      ),
    waitForTargetNamedUpdate: (signal, timeoutMs, expectedName) =>
      waitForMatchingTargetUpdate(
        signal,
        timeoutMs,
        (update) => update.name === expectedName,
      ),
    waitForTargetStateChange: (previousStateId, signal, timeoutMs) =>
      waitForMatchingTargetUpdate(
        signal,
        timeoutMs,
        (update) => update.stateId !== previousStateId,
      ),
    dispose: () => {
      client.removeListener("block_change", single);
      client.removeListener("multi_block_change", multi);
      targetUpdateWaiters.clear();
    },
  };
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

  public poisoned(): boolean {
    const bot = this.boundBot;
    const effect = bot?.registry.effectsByName.Poison;
    return !!bot && !!effect && !!bot.entity.effects[effect.id];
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

  // A hop can leave the pathfinder's current node. Finish the checked
  // straight segment before handing the final approach back to it.
  private async runStraight(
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
        if (!this.isCurrentAction(bot, signal, active))
          throw abortError(signal);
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
          if (!this.isCurrentAction(bot, signal, active))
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
      if (started && this.isCurrentAction(bot, signal, active)) {
        bot.setControlState("jump", false);
        bot.setControlState("sprint", false);
        bot.setControlState("forward", false);
      }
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
  private async useAtContact(
    bot: Bot,
    id: number,
    active: ActiveOperation,
    signal: AbortSignal,
  ) {
    const validate = () => {
      throwIfAborted(signal);
      if (
        !active.checks?.sameContact?.() ||
        this.getBot() !== bot ||
        active.startedLifeGeneration !== this.lifeGeneration ||
        !(bot.health > 0) ||
        bot.heldItem?.name !== "crossbow"
      )
        throw new Error("Contact changed");
      const mob = requireReachableEntity(bot, id, 16);
      if (mob.name !== "creeper") throw new Error("Contact changed");
      return mob;
    };
    const charged = () => {
      const item = bot.heldItem as {
        componentMap?: Map<
          string,
          { data?: { projectiles?: { itemId: number }[] } }
        >;
      } | null;
      const components = item?.componentMap;
      if (!components) throw new Error("Unknown item state");
      if (!components.has("charged_projectiles")) return [];
      const projectiles = components.get("charged_projectiles")?.data
        ?.projectiles;
      if (!Array.isArray(projectiles)) throw new Error("Unknown item contents");
      return projectiles;
    };
    validate();
    if (!charged().length) {
      bot.activateItem(false);
      await waitTicks(28, signal);
      bot.deactivateItem();
      for (let i = 0; i < 8 && !charged().length; i++)
        await waitForPhysicsTick(bot, signal);
    }
    const target = validate();
    await waitForAction(bot.lookAt(entityBodyAimPoint(target), true), signal);
    await waitForPhysicsTick(bot, signal);
    const shot = charged();
    const view = this.safeObserve(bot, true);
    if (
      validate() !== target ||
      shot.length !== 1 ||
      !Number.isSafeInteger(shot[0]?.itemId) ||
      shot[0]?.itemId !== bot.registry.itemsByName.arrow?.id ||
      !view?.perception.nearbyHostiles?.entities.some(
        (m) =>
          m.id === id &&
          m.health !== null &&
          m.health > 0 &&
          m.name === "creeper" &&
          !m.isPlayer,
      ) ||
      Object.values(bot.entities).some(
        (m) =>
          m !== bot.entity &&
          m.type === "player" &&
          m.position.distanceTo(bot.entity.position) <= 32 &&
          (!m.username || bot.players[m.username]?.gamemode !== 3),
      )
    )
      throw new Error("No clear contact");
    requireVisibleEntity(bot, id, 16);
    protectLineOfFire(bot);
    bot.activateItem(false);
    await waitTicks(9, signal);
  }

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
      try {
        if (!visibleDigContact(bot, watch.accept)) return;
      } catch {
        return;
      } // The entity or its chunk can unload between ticks.
      bot.off("physicsTick", checkContact);
      watch.interrupt();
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
          await this.tryMoveRelativeLeadInput(bot, target, signal, active);
          if (!this.isCurrentAction(bot, signal, active)) {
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
            this.emit({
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
                  !this.isCurrentAction(bot, signal, active) ||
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
                if (!this.isCurrentAction(bot, signal, active)) return;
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
            await this.runStraight(
              bot,
              target,
              active,
              signal,
              active.checks.runningJump,
            );
            if (!this.isCurrentAction(bot, signal, active))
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
              Math.abs(target.x - center.x) + Math.abs(target.z - center.z) ===
                1;
            try {
              for (let tick = 0; tick < 110; tick++) {
                if (!this.isCurrentAction(bot, signal, active))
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
                if (!this.isCurrentAction(bot, signal, active))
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
              if (this.isCurrentAction(bot, signal, active)) {
                bot.setControlState("forward", false);
                bot.setControlState("jump", false);
              }
            }
          }
          try {
            const current = () => this.isCurrentAction(bot, signal, active);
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
              this.doors.travel(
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
                  !at.equals(
                    new Vec3(target.x, target.y, target.z).floored(),
                  ) ||
                  obstruction?.name !== "dirt" ||
                  bot.blockAt(at.offset(0, -1, 0), false)?.boundingBox !==
                    "block" ||
                  bot.blockAt(at.offset(0, 1, 0), false)?.boundingBox !==
                    "empty"
                )
                  throw Error("Workshop landing changed");
                const current = () =>
                  this.isCurrentAction(bot, signal, active) &&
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
              await navigate(
                bot,
                goal,
                signal,
                access,
                walk,
                (edit, current) => {
                  active.routeEditStarted = true;
                  return performRouteEdit(bot, edit, current, signal);
                },
              );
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
                await this.doors.travel(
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
        await this.followOwner(bot, signal, active);
        return;
      case "look":
        await bot.lookAt(positionVector(operation.target), true);
        return;
      case "look_sweep":
        await this.runLookSweep(bot, operation, signal, active);
        return;
      case "scan_home":
        active.homePoiScan = scanLoadedHomePois(bot, signal);
        return;
      case "control":
        for (const control of bodyControls)
          bot.setControlState(control, operation.controls[control] ?? false);
        await waitTicks(operation.ticks, signal);
        return;
      case "equip": {
        const window = bot.currentWindow;
        if (window !== null) {
          await bot.closeWindow(window);
          await waitTicks(2, signal);
          if (
            this.getBot() !== bot ||
            this.boundBot !== bot ||
            this.boundBotEnded ||
            this.disconnectedSinceBind ||
            this.botLifeDead ||
            !Number.isFinite(bot.health) ||
            bot.health <= 0 ||
            this.lifeGeneration !== active.startedLifeGeneration
          )
            throw new Error(
              "Minecraft bot life changed while closing a window before equip",
            );
        }
        const minimum = active.checks?.minimumDurability;
        const item = findInventoryItem(bot, operation.item, minimum);
        const source =
          operation.destination === "hand" && workTool(item.name)
            ? workToolCopy(
                item,
                bot.inventory.items(),
                minimum,
                bot.heldItem?.slot,
              )
            : item;
        if (
          operation.destination === "hand" &&
          workTool(source.name) &&
          source.maxDurability &&
          Number.isFinite(source.durabilityUsed)
        )
          active.equippedToolDurability =
            source.maxDurability - source.durabilityUsed;
        await bot.equip(source, operation.destination);
        return;
      }
      case "use": {
        if (operation.target.kind === "item") {
          const distant = active.checks?.rangedContact;
          if (distant !== undefined) {
            if (operation.target.offHand) throw new Error("Unexpected hand");
            await this.useAtContact(bot, distant, active, signal);
            return;
          }
          const target = active.checks?.guardAgainst;
          if (target !== undefined) {
            const enemy = requireReachableEntity(bot, target, 18);
            await waitForAction(
              bot.lookAt(entityBodyAimPoint(enemy), true),
              signal,
            );
            await waitForPhysicsTick(bot, signal);
            throwIfAborted(signal);
            if (
              !active.checks?.sameContact?.() ||
              this.getBot() !== bot ||
              active.startedLifeGeneration !== this.lifeGeneration ||
              !this.safeObserve(
                bot,
                true,
              )?.perception.nearbyHostiles?.entities.some(
                (e) =>
                  e.id === target &&
                  !e.isPlayer &&
                  e.health !== 0 &&
                  e.distance <= 18,
              )
            )
              throw new Error("Guard contact changed");
          }
          const hand = operation.target.offHand ? "off-hand" : "hand";
          const slot = bot.getEquipmentDestSlot(hand);
          const item = bot.inventory.slots[slot];
          if (target !== undefined && item?.name !== "shield")
            throw new Error("Guard item changed");
          if (item !== null && item !== undefined)
            active.effectItemName = item.name;
          if (
            item &&
            ["bow", "crossbow", "trident", "spear"].includes(item.name)
          )
            protectLineOfFire(bot);
          const client = bot._client as unknown as PacketClient;
          const onStatus = (packet: unknown) => {
            const status = packet as {
              entityId?: number;
              entityStatus?: number;
            } | null;
            if (
              status?.entityId === bot.entity.id &&
              status.entityStatus === 29 &&
              this.boundBot === bot &&
              active.startedLifeGeneration === this.lifeGeneration
            )
              active.shieldBlocked = true;
          };
          if (item?.name === "shield") client.on("entity_status", onStatus);
          try {
            bot.activateItem(operation.target.offHand);
            await waitTicks(operation.target.holdTicks, signal);
          } finally {
            if (item?.name === "shield")
              client.removeListener("entity_status", onStatus);
          }
          return;
        }
        if (operation.target.kind === "block") {
          const door = active.checks?.closeDoor;
          const block = requireReachableBlock(
            bot,
            operation.target.position,
            !door,
          );
          if (door) {
            // The entrance may now be behind us. Turn towards the observed
            // block, then revalidate line of sight and state before toggling.
            if (
              blockKey(door.position) !== blockKey(block.position) ||
              !door.canClose(bot)
            )
              throw Error("Entrance is no longer safe to close");
            await activateBlockCancellable(
              bot,
              block,
              signal,
              undefined,
              1,
              () => door.canClose(bot),
            );
          } else if (active.checks?.confirmTilling) {
            // On a bridged server, using the hoe while standing can leave
            // the soil unchanged with a shield equipped. Keep both hands
            // intact and release only the posture this action requested.
            const crouch =
              bot.inventory.slots[bot.getEquipmentDestSlot("off-hand")]
                ?.name === "shield" && !bot.getControlState("sneak");
            try {
              if (crouch) {
                bot.setControlState("sneak", true);
                await waitTicks(2, signal);
              }
              await activateBlockCancellable(
                bot,
                block,
                signal,
                undefined,
                1,
                () =>
                  active.checks?.confirmTilling?.() === true &&
                  bot.heldItem?.name.endsWith("_hoe") === true &&
                  bot.blockAt(block.position)?.name === block.name &&
                  bot.blockAt(block.position.offset(0, 1, 0))?.name === "air",
              );
            } finally {
              if (crouch) bot.setControlState("sneak", false);
            }
          } else await activateBlockCancellable(bot, block, signal);
          return;
        }
        const entity = requireVisibleEntity(
          bot,
          operation.target.entityId,
          interactRange,
        );
        const heldItem = heldItemOrNull(bot);
        if (heldItem !== null) active.effectItemName = heldItem.name;
        if (active.checks?.confirmFeed) {
          const info = animalInfo(bot, entity);
          if (
            info?.age !== "adult" ||
            info.kept ||
            !heldItem ||
            !active.checks.confirmFeed(heldItem.name)
          )
            throw Error("Herd changed");
          if (heldItem.name === "shears") {
            const wool = fleece(bot, entity);
            if (!wool || wool.sheared || !entity.uuid)
              throw Error("Sheep changed");
            active.shearing = { uuid: entity.uuid, item: wool.item };
          }
          // Both shearing and feeding require a hit relative to the animal.
          const hit = entity.position.offset(0, entity.height * 0.55, 0);
          await waitForAction(bot.activateEntityAt(entity, hit), signal);
          await waitTicks(5, signal);
          return;
        }
        await activateEntityCancellable(bot, entity, signal);
        return;
      }
      case "attack": {
        const entity = requireReachableEntity(
          bot,
          operation.entityId,
          attackRange,
        );
        const attemptLifeGeneration = this.lifeGeneration;
        const attemptBotEntity = bot.entity;
        await waitForAction(
          bot.lookAt(entityBodyAimPoint(entity), true),
          signal,
        );
        await waitForPhysicsTick(bot, signal);
        throwIfAborted(signal);
        if (
          this.getBot() !== bot ||
          this.boundBot !== bot ||
          this.boundBotEnded ||
          this.lifeGeneration !== attemptLifeGeneration ||
          bot.entity !== attemptBotEntity ||
          !Number.isFinite(bot.health) ||
          bot.health <= 0
        )
          throw new Error(
            "Minecraft bot or life changed while aiming to attack",
          );
        if (bot.entities[entity.id] !== entity)
          throw new Error("Attack target changed while aiming");
        if (active.checks?.sameContact && !active.checks.sameContact())
          throw new Error("Contact ended before dispatch");
        // Re-evaluate the same individual after turning, on the dispatch tick.
        const target = requireVisibleEntity(
          bot,
          operation.entityId,
          attackRange,
          (view, candidate) => {
            if (!candidate.animal || this.hasRepeatedDamageFrom(candidate.id))
              return;
            const reason = conserve(
              view,
              candidate,
              this.checkAnimal?.(entity.position, view.dimension),
            );
            if (reason) throw new Error("動物の保全 ・ " + reason);
          },
        );
        bot.attack(target);
        await waitTicks(6, signal);
        return;
      }
      case "dig": {
        // A block intersecting the eye can occlude its own face. Recheck
        // actual contact after aiming, before relaxing only the view test.
        const burial = active.checks?.clearBurial;
        if (burial) {
          const obstruction = observedBurial(bot);
          if (
            !active.checks?.confirmDig ||
            !obstruction ||
            blockKey(obstruction) !== blockKey(operation.position)
          )
            throw new Error("Burial changed before digging");
        }
        const block = requireReachableBlock(
          bot,
          operation.position,
          burial ? false : "dig",
        );
        if (this.getBot() !== bot)
          throw new Error("Minecraft bot changed before digging");
        if (active.checks?.confirmDig) {
          const fresh = this.safeObserve(bot, true);
          if (!fresh || !active.checks.confirmDig(fresh, observeWorksite(bot)))
            throw new Error("Return passage changed before digging");
        }
        throwIfAborted(signal);
        const face = visibleOreFace(bot, block);
        await this.watchContact(
          bot,
          signal,
          active,
          active.checks?.watchDig,
          () => {
            return face ? bot.dig(block, true, face) : bot.dig(block);
          },
        );
        return;
      }
      case "place": {
        if ("chestSample" in operation) {
          await attachDisplay(
            bot,
            operation,
            signal,
            active.checks?.confirmPlacement,
          );
          return;
        }
        const item = findInventoryItem(bot, operation.item);
        const destination = blockPosition(operation.position);
        const current = bot.blockAt(destination);
        if (current === null)
          throw new Error("Target block is outside loaded world data");
        if (
          current.boundingBox !== "empty" &&
          !["water", "lava"].includes(current.name)
        )
          throw new Error(`Target position is occupied by ${current.name}`);
        await bot.equip(item, "hand");
        if (signal.aborted) throw abortError(signal);
        const repair =
          active.checks?.repairPlacement &&
          active.checks.confirmPlacement &&
          !operation.face;
        const visibleBlockKeys = repair
          ? undefined
          : new Set(
              observePlayerBody(bot, undefined, {
                closeRange: true,
              }).perception.blocks.map((candidate) =>
                blockKey(candidate.position),
              ),
            );
        const faceNormal =
          operation.face === undefined ? undefined : faceVector(operation.face);
        const choices =
          faceNormal === undefined
            ? [
                faceVector("up"),
                faceVector("north"),
                faceVector("south"),
                faceVector("east"),
                faceVector("west"),
                faceVector("down"),
              ]
            : [faceNormal];
        // The centre of the opposite wall of a shaft can be outside reach
        // while its exposed face is inside it. Require a direct ray to that
        // specific face both now and after looking, even if the block is listed.
        const shaft =
          faceNormal?.y === 0 &&
          active.checks?.confirmPlacement !== undefined &&
          [2, 3].includes(Math.floor(bot.entity.position.y) - destination.y);
        const checkFace = (block: Block, face: Vec3) =>
          repair
            ? visibleRepairFace(
                bot,
                bot.entity.position.offset(0, entityEyeHeight(bot.entity), 0),
                block.position,
                face,
              )
            : visibleShaftFace(bot, block, face);
        let reference: Block | null = null;
        let selectedFace: Vec3 | undefined;
        for (const face of choices) {
          const candidate = bot.blockAt(destination.minus(face));
          if (
            candidate !== null &&
            candidate.boundingBox === "block" &&
            (shaft || repair
              ? checkFace(candidate, face)
              : (visibleBlockKeys?.has(blockKey(candidate.position)) ||
                  (isSeed(operation.item) &&
                    candidate.name === "farmland" &&
                    face.y === 1)) &&
                (bot.canSeeBlock(candidate) ||
                  visibleSupportFace(bot, candidate, face)))
          ) {
            reference = candidate;
            selectedFace = face;
            break;
          }
        }
        if (reference === null || selectedFace === undefined)
          throw new Error(
            "No visible supporting block face exists next to the target",
          );
        await placeBlockCancellable(
          bot,
          reference,
          selectedFace,
          signal,
          active.checks?.confirmPlacement
            ? () =>
                active.checks?.confirmPlacement?.() === true &&
                bot.heldItem?.name === operation.item &&
                bot.blockAt(destination)?.name ===
                  (active.checks.replaceLava
                    ? "lava"
                    : current.name === "cave_air"
                      ? "cave_air"
                      : "air") &&
                bot.blockAt(reference.position)?.stateId ===
                  reference.stateId &&
                (!(shaft || repair) || checkFace(reference, selectedFace))
            : undefined,
        );
        return;
      }
      case "craft": {
        const item = bot.registry.itemsByName[operation.item];
        if (item === undefined)
          throw new PlayerOperationFailure(
            { code: "unknown_registry_item", itemName: operation.item },
            `Unknown registry item: ${operation.item}`,
          );
        const tableId = bot.registry.blocksByName.crafting_table?.id;
        const craftingTable =
          tableId === undefined
            ? null
            : bot.findBlock({ matching: tableId, maxDistance: 4.5 });
        const recipes = bot.recipesFor(
          item.id,
          null,
          operation.count,
          craftingTable ?? false,
        );
        const recipe = recipes[0];
        if (recipe === undefined)
          throw new PlayerOperationFailure(
            {
              code: "no_recipe_for_current_inventory_and_surface",
              itemName: operation.item,
            },
            `No recipe for ${operation.item} can be made from current inventory and available crafting surface`,
          );
        const repetitions = Math.ceil(operation.count / recipe.result.count);
        const craftingSurface = recipe.requiresTable
          ? craftingTable
          : undefined;
        if (craftingSurface === null)
          throw new Error("This recipe requires a reachable crafting table");
        await bot.craft(recipe, repetitions, craftingSurface);
        return;
      }
      case "open_window": {
        if (bot.currentWindow !== null)
          throw new Error(
            "Close the current window before opening another one",
          );
        if (operation.target.kind === "block") {
          const block = requireReachableBlock(bot, operation.target.position);
          await openWindowCancellable(
            bot,
            (markPacketSent) =>
              activateBlockCancellable(bot, block, signal, markPacketSent),
            signal,
          );
          return;
        }
        const entity = requireVisibleEntity(
          bot,
          operation.target.entityId,
          interactRange,
        );
        await openWindowCancellable(
          bot,
          (markPacketSent) =>
            activateEntityCancellable(bot, entity, signal, markPacketSent),
          signal,
        );
        return;
      }
      case "window_click": {
        const window = requireOpenWindow(bot);
        if (operation.slot >= window.slots.length)
          throw new Error(`Slot ${operation.slot} is outside the open window`);
        await bot.clickWindow(operation.slot, operation.button, operation.mode);
        return;
      }
      case "window_transfer": {
        const window = requireOpenWindow(bot);
        const registryItem = bot.registry.itemsByName[operation.item];
        if (registryItem === undefined)
          throw new Error(`Unknown registry item: ${operation.item}`);
        const sourceStart =
          operation.direction === "inventory_to_window"
            ? window.inventoryStart
            : 0;
        const sourceEnd =
          operation.direction === "inventory_to_window"
            ? window.inventoryEnd
            : window.inventoryStart;
        const sourceItem = window.slots
          .slice(sourceStart, sourceEnd)
          .find((item) => item?.type === registryItem.id);
        if (sourceItem == null)
          throw new Error(
            `${operation.item} is absent from the selected transfer source`,
          );
        // Modern clicks predict the new slots locally. The pinned Mineflayer
        // version provides the same full window refresh used for crafting.
        const client = bot as Bot & {
          _syncWindow?: (target: Window) => Promise<void>;
        };
        const refresh = bot.supportFeature("stateIdUsed");
        if (refresh && typeof client._syncWindow !== "function")
          throw new Error("Server inventory refresh is unavailable");
        if (!refresh && !bot.supportFeature("transactionPacketExists"))
          throw new Error("This protocol cannot confirm inventory transfers");
        // Furnaces do not accept fuel in the first free slot. Never click
        // their output when depositing, even if both input slots are full.
        const intoFurnace =
          operation.direction === "inventory_to_window" &&
          window.inventoryStart === 3 &&
          /^(minecraft:)?(blast_)?furnace$/u.test(String(window.type));
        const furnaceSlot = /^(?:coal|charcoal|[a-z_]+_planks)$/u.test(
          operation.item,
        )
          ? 1
          : 0;
        await transferByClicks(
          bot,
          window,
          registryItem.id,
          sourceItem.metadata,
          operation.count,
          sourceStart,
          sourceEnd,
          intoFurnace
            ? furnaceSlot
            : operation.direction === "inventory_to_window"
              ? 0
              : window.inventoryStart,
          intoFurnace
            ? furnaceSlot + 1
            : operation.direction === "inventory_to_window"
              ? window.inventoryStart
              : window.inventoryEnd,
          signal,
        );
        if (bot.currentWindow !== window) return;
        if (refresh && client._syncWindow) {
          // The first full update can belong to an intermediate click (e.g.
          // the entire source is on the cursor). Drain it, then request the
          // settled state of the same window. Never repeat the transfer.
          await waitForAction(client._syncWindow(window), signal);
          await waitTicks(2, signal);
          if (bot.currentWindow !== window) return;
          await waitForAction(client._syncWindow(window), signal);
        }
        if (bot.currentWindow === window && !signal.aborted)
          active.confirmedTransferWindow = window;
        return;
      }
      case "window_close": {
        const window = requireOpenWindow(bot);
        const expected = active.checks?.closeInspection;
        if (
          expected &&
          (window.id !== expected.id ||
            window.type !== expected.type ||
            window.selectedItem != null)
        )
          throw new Error("Inspected window changed before close");
        await bot.closeWindow(window);
        await waitTicks(2, signal);
        return;
      }
      case "consume": {
        const food = chooseFood(bot, operation.item);
        active.effectItemName = food.name;
        await bot.equip(food, "hand");
        if (signal.aborted) throw abortError(signal);
        active.consumeStatusCleanup = this.captureConsumeStatus(bot, active);
        // Mineflayer activates the item synchronously, then only waits for
        // acknowledgement. cleanupAction releases use, but that packet does
        // not settle consume(). Keep equip serialized above and detach only
        // the passive wait so a retreat can start immediately on damage.
        await this.watchContact(
          bot,
          signal,
          active,
          active.checks?.watchMeal,
          () => waitForAction(consumeHeld(bot, food.name), signal),
        );
        return;
      }
      case "toss": {
        const item = findInventoryItem(bot, operation.item);
        await bot.toss(item.type, item.metadata, operation.count);
        return;
      }
      case "collect_item":
        await this.collectItem(bot, operation.entityId, signal, active);
        return;
      case "transfer":
        await moveSlotWithClicks(
          bot,
          operation.sourceSlot,
          operation.destinationSlot,
          signal,
        );
        return;
      case "fish":
        {
          const rod = bot.inventory
            .items()
            .find((item) => item.name === "fishing_rod");
          if (rod === undefined)
            throw new Error("A fishing_rod is required to fish");
          if (bot.heldItem?.name !== rod.name) {
            await bot.equip(workToolCopy(rod, bot.inventory.items()), "hand");
            if (signal.aborted) throw abortError(signal);
          }
        }
        await fishWithCancellation(bot, signal, (item) => {
          const caught = item.getDroppedItem();
          if (caught !== null)
            active.fishingCollectedItem = {
              name: caught.name,
              count: caught.count,
            };
        });
        await waitTicks(4, signal);
        return;
      case "sleep": {
        if (!["overworld", "minecraft:overworld"].includes(bot.game.dimension))
          throw new Error("Sleeping is restricted to the overworld");
        const bed = requireReachableBlock(bot, operation.position);
        if (!bot.isABed(bed)) throw new Error(`${bed.name} is not a bed`);
        await sleepOnce(bot, bed);
        return;
      }
      case "wake":
        await bot.wake();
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
      case "trade": {
        if (bot.currentWindow !== null)
          throw new Error(
            "Close the current window before opening a villager trade",
          );
        const entity = requireVisibleEntity(
          bot,
          operation.entityId,
          interactRange,
        );
        const villager = await bot.openVillager(entity);
        if (signal.aborted) throw abortError(signal);
        const index =
          typeof operation.tradeIndex === "number"
            ? operation.tradeIndex
            : Number.parseInt(operation.tradeIndex, 10);
        const offer = villager.trades[index];
        if (Number.isInteger(index) && offer !== undefined) {
          active.expectedTrade = {
            input1Name: offer.inputItem1.name,
            input1Count:
              (offer.realPrice ?? offer.inputItem1.count) * operation.times,
            input2Name:
              offer.hasItem2 && offer.inputItem2 !== null
                ? offer.inputItem2.name
                : null,
            input2Count:
              offer.hasItem2 && offer.inputItem2 !== null
                ? offer.inputItem2.count * operation.times
                : 0,
            outputName: offer.outputItem.name,
            outputCount: offer.outputItem.count * operation.times,
          };
        }
        await bot.trade(villager, operation.tradeIndex, operation.times);
        return;
      }
      case "enchant": {
        if (bot.currentWindow !== null)
          throw new Error(
            "Close the current window before opening an enchanting table",
          );
        const block = requireReachableBlock(bot, operation.position);
        const table = await bot.openEnchantmentTable(block);
        if (signal.aborted) throw abortError(signal);
        const item = findInventoryItem(bot, operation.item);
        const lapis = findInventoryItem(bot, operation.lapisItem);
        await table.putTargetItem(item);
        throwIfAborted(signal);
        await table.putLapis(lapis);
        throwIfAborted(signal);
        await table.enchant(operation.choice);
        return;
      }
      case "anvil": {
        if (bot.currentWindow !== null)
          throw new Error("Close the current window before opening an anvil");
        const block = requireReachableBlock(bot, operation.position);
        const anvil = await bot.openAnvil(block);
        if (signal.aborted) throw abortError(signal);
        const item = findInventoryItem(bot, operation.firstItem);
        if (operation.operation === "rename")
          await anvil.rename(item, operation.name);
        else {
          const secondItem = operation.secondItem;
          if (secondItem === undefined)
            throw new Error("Combining items requires a second inventory item");
          const second = findInventoryItem(bot, secondItem);
          await anvil.combine(item, second, operation.name);
        }
        return;
      }
      case "write_book":
        await bot.writeBook(operation.slot, [...operation.pages]);
        return;
      case "update_sign": {
        const sign = requireReachableBlock(bot, operation.position);
        if (!sign.name.endsWith("sign"))
          throw new Error(`${sign.name} is not a sign block`);
        bot.updateSign(sign, operation.text.join("\n"), operation.back);
        await waitTicks(2, signal);
        return;
      }
    }
  }

  private async followOwner(
    bot: Bot,
    signal: AbortSignal,
    active: ActiveOperation,
  ): Promise<void> {
    const ownerUsername = this.ownerUsername;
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
      throw new Error(
        "Configured owner is not currently tracked by Mineflayer.",
      );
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
          throw new Error(
            "Configured owner is no longer tracked by Mineflayer.",
          );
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
            this.isCurrentAction(bot, signal, active) &&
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
          if (!this.isCurrentAction(bot, signal, active)) break;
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

  private async collectItem(
    bot: Bot,
    entityId: number,
    signal: AbortSignal,
    active: ActiveOperation,
  ): Promise<void> {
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
        (lastObservedTarget !== undefined &&
          currentTarget !== lastObservedTarget)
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
        const recoveryLifeGeneration = this.lifeGeneration;
        attemptedViewRecovery = true;
        const isCurrentLife = (): boolean => {
          if (
            this.boundBot !== bot ||
            this.boundBotEnded ||
            this.disconnectedSinceBind ||
            this.lifeGeneration !== recoveryLifeGeneration ||
            bot.entity !== recoveryEntity ||
            bot.entities[entityId] !== lastObservedTarget
          )
            return false;
          try {
            return this.getBot() === bot;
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
            this.safeObserve(bot),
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
        this.safeObserve(bot),
        deadline,
        attemptedViewRecovery,
      );
    };

    try {
      const initialTarget = await observeDroppedItemTarget(
        this.safeObserve(bot),
      );
      if (initialTarget === undefined || pickupObserved()) return;

      while (active.itemCollectionOutcome !== "collected") {
        throwIfAborted(signal);

        const observedTarget = await observeDroppedItemTarget(
          this.safeObserve(bot),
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
            trunkEdge(bot, targetPosition, active.checks?.securePassage);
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
              const fresh = trunkEdge(
                bot,
                current.position,
                active.checks?.securePassage,
              );
              if (!fresh?.floored().equals(edge.floored())) continue;
              await this.tryMoveRelativeLeadInput(bot, fresh, signal, active);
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
            this.isCurrentAction(bot, signal, active);
          const approach = (leg: GoalTypes.Goal) =>
            this.doors.travel(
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

  private async runLookSweep(
    bot: Bot,
    operation: Extract<PlayerOperation, { kind: "look_sweep" }>,
    signal: AbortSignal,
    active: ActiveOperation,
  ): Promise<void> {
    const current = this.safeObserve(bot);
    if (current === null)
      throw new Error("Current view is unavailable for a look sweep");
    const currentView = summarizeLookSweepView(current, null);
    let lookSweep = playerBodyLookSweepSchema.parse({
      current: currentView,
      directions: [],
      plannedDirectionCount: playerBodyLookSweepDirectionCount,
      complete: false,
      candidateSearchMayBeTruncated: currentView.candidateSearchMayBeTruncated,
      worldAbsenceEstablished: false,
    });
    active.lookSweep = lookSweep;

    const baseYaw = current.self.yaw;
    if (!Number.isFinite(baseYaw) || !Number.isFinite(current.self.pitch))
      throw new Error("Current view angles are unavailable for a look sweep");
    const origin = current.self.position;
    const eye = new Vec3(origin.x, origin.y + current.self.eyeHeight, origin.z);
    const horizontalDistance = 8;
    const pitchRadians = ((operation.pitchDegrees ?? -25) * Math.PI) / 180;
    const verticalOffset = Math.tan(pitchRadians) * horizontalDistance;

    for (
      let directionIndex = 0;
      directionIndex < playerBodyLookSweepDirectionCount;
      directionIndex += 1
    ) {
      throwIfAborted(signal);
      const yaw =
        baseYaw +
        (directionIndex * Math.PI * 2) / playerBodyLookSweepDirectionCount;
      const target = eye.offset(
        -Math.sin(yaw) * horizontalDistance,
        verticalOffset,
        -Math.cos(yaw) * horizontalDistance,
      );
      await bot.lookAt(target, true);
      throwIfAborted(signal);
      const observation = this.safeObserve(bot);
      if (observation === null)
        throw new Error("View observation is unavailable during look sweep");
      const view = summarizeLookSweepView(observation, directionIndex);
      lookSweep = playerBodyLookSweepSchema.parse({
        ...lookSweep,
        directions: [...lookSweep.directions, view],
        candidateSearchMayBeTruncated:
          lookSweep.candidateSearchMayBeTruncated ||
          view.candidateSearchMayBeTruncated,
      });
      active.lookSweep = lookSweep;
    }

    active.lookSweep = playerBodyLookSweepSchema.parse({
      ...lookSweep,
      complete: true,
    });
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
      this.emit({
        type: "bot_damaged",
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
        this.emit({
          type: "state_changed",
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

function findInventoryItem(
  bot: Bot,
  name: string,
  minimumDurability?: number,
): Item {
  const item = bot.inventory
    .items()
    .find(
      (candidate) =>
        candidate.name === name &&
        (minimumDurability === undefined ||
          (typeof candidate.maxDurability === "number" &&
            typeof candidate.durabilityUsed === "number" &&
            candidate.maxDurability - candidate.durabilityUsed >=
              minimumDurability)),
    );
  if (item === undefined)
    throw new PlayerOperationFailure(
      { code: "item_not_in_inventory", itemName: name },
      `Item not present in inventory: ${name}`,
    );
  return item;
}

function chooseFood(bot: Bot, requested?: string): Item {
  const candidates = bot.inventory
    .items()
    .filter(
      (item) =>
        edible(item.name) &&
        bot.registry.foodsByName[item.name] !== undefined &&
        (requested === undefined
          ? routineFood(item.name)
          : item.name === requested),
    );
  const food = candidates.sort(
    (left, right) =>
      (bot.registry.foodsByName[right.name]?.effectiveQuality ?? 0) -
      (bot.registry.foodsByName[left.name]?.effectiveQuality ?? 0),
  )[0];
  if (food === undefined)
    throw new Error(
      requested === undefined
        ? "No edible item is present in inventory"
        : `No edible ${requested} is present in inventory`,
    );
  return food;
}

function requireReachableBlock(
  bot: Bot,
  rawPosition: { readonly x: number; readonly y: number; readonly z: number },
  checkVisibility: boolean | "dig" = true,
): Block {
  const position = blockPosition(rawPosition);
  const block = bot.blockAt(position);
  if (block === null)
    throw new Error("Target block is outside loaded world data");
  const target = block.position.offset(0.5, 0.5, 0.5);
  const eye = bot.entity.position.offset(0, entityEyeHeight(bot.entity), 0);
  if (eye.distanceTo(target) > interactRange + 0.15)
    throw new Error("Target block is outside normal player reach");
  if (!checkVisibility) return block;
  if (
    !bot.canSeeBlock(block) &&
    !(
      checkVisibility === "dig" &&
      (visibleOreFace(bot, block) || visibleWorkBlockCenter(bot, block))
    )
  )
    throw new Error("Target block is occluded");
  const visible = observePlayerBody(bot, undefined).perception.blocks.some(
    (candidate) => blockKey(candidate.position) === blockKey(position),
  );
  if (!visible)
    throw new Error("Target block is outside the current field of view");
  return block;
}

function protectLineOfFire(bot: Bot) {
  const first = (bot as Partial<Bot>).entityAtCursor?.(48);
  if (first && animalInfo(bot, first))
    throw new Error("動物の保全 ・ 射線上の個体を保護");
}

function requireVisibleEntity(
  bot: Bot,
  entityId: number,
  reach: number,
  check?: (
    view: PlayerBodyObservation,
    target: PlayerBodyObservation["perception"]["entities"][number],
  ) => void,
): Entity {
  const entity = requireReachableEntity(bot, entityId, reach);
  const view = observePlayerBody(bot, undefined);
  const visible = view.perception.entities.find(
    (candidate) => candidate.id === entityId,
  );
  if (!visible) throw new Error(`Entity ${entityId} is not currently visible`);
  check?.(view, visible);
  return entity;
}

function requireReachableEntity(
  bot: Bot,
  entityId: number,
  reach: number,
): Entity {
  const entity = bot.entities[entityId];
  if (entity === undefined)
    throw new Error(`Entity ${entityId} is not currently loaded`);
  const eye = bot.entity.position.offset(0, entityEyeHeight(bot.entity), 0);
  const target = entityBodyAimPoint(entity);
  if (eye.distanceTo(target) > reach)
    throw new Error(`Entity ${entityId} is outside normal player reach`);
  return entity;
}

function entityBodyAimPoint(entity: Entity): Vec3 {
  if (
    !Number.isFinite(entity.position.x) ||
    !Number.isFinite(entity.position.y) ||
    !Number.isFinite(entity.position.z) ||
    !Number.isFinite(entity.height) ||
    entity.height <= 0
  )
    throw new Error("Entity body aim point is unavailable");
  return entity.position.offset(0, entity.height * 0.55, 0);
}

function requireOpenWindow(bot: Bot): Window {
  if (bot.currentWindow === null)
    throw new Error("No block or entity window is open");
  return bot.currentWindow;
}

function fishWithCancellation(
  bot: Bot,
  signal: AbortSignal,
  onCollected: (item: Entity) => void,
): Promise<void> {
  const client = bot._client as unknown as PacketClient;
  return new Promise<void>((resolve, reject) => {
    let bobberId: number | undefined;
    let bobberPosition: Vec3 | undefined;
    let hooked = false;
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      client.removeListener("spawn_entity", onSpawn);
      client.removeListener("world_particles", onParticles);
      client.removeListener("entity_destroy", onDestroy);
      bot.removeListener("playerCollect", onCollect);
      signal.removeEventListener("abort", onAbort);
      if (error === undefined) resolve();
      else reject(error);
    };
    const onSpawn = (raw: unknown): void => {
      if (typeof raw !== "object" || raw === null) return;
      const packet = raw as {
        readonly entityId?: unknown;
        readonly type?: unknown;
        readonly x?: unknown;
        readonly y?: unknown;
        readonly z?: unknown;
      };
      const fishingBobberId = bot.registry.entitiesByName.fishing_bobber?.id;
      const matches =
        fishingBobberId === undefined
          ? packet.type === 90
          : packet.type === fishingBobberId;
      if (!matches || typeof packet.entityId !== "number") return;
      bobberId = packet.entityId;
      const entity = bot.entities[bobberId];
      if (entity !== undefined) bobberPosition = entity.position.clone();
      else if (
        typeof packet.x === "number" &&
        typeof packet.y === "number" &&
        typeof packet.z === "number"
      )
        bobberPosition = new Vec3(packet.x, packet.y, packet.z);
    };
    const onParticles = (raw: unknown): void => {
      if (
        bobberId === undefined ||
        hooked ||
        typeof raw !== "object" ||
        raw === null
      )
        return;
      const packet = raw as {
        readonly particle?: { readonly type?: unknown };
        readonly particleId?: unknown;
        readonly amount?: unknown;
        readonly particles?: unknown;
        readonly x?: unknown;
        readonly z?: unknown;
      };
      const kind = packet.particle?.type;
      const expectedIds = [
        bot.registry.particlesByName.fishing?.id,
        bot.registry.particlesByName.bubble?.id,
      ].filter((id): id is number => typeof id === "number");
      const isFishingParticle =
        kind === "fishing" ||
        kind === "bubble" ||
        (typeof packet.particleId === "number" &&
          expectedIds.includes(packet.particleId));
      const amount = packet.amount ?? packet.particles;
      const position = bot.entities[bobberId]?.position ?? bobberPosition;
      if (
        !isFishingParticle ||
        amount !== 6 ||
        position === undefined ||
        typeof packet.x !== "number" ||
        typeof packet.z !== "number" ||
        position.distanceTo(new Vec3(packet.x, position.y, packet.z)) > 1.23
      )
        return;
      hooked = true;
      bobberPosition = position.clone();
      bot.activateItem();
    };
    const onDestroy = (raw: unknown): void => {
      if (bobberId === undefined || typeof raw !== "object" || raw === null)
        return;
      const packet = raw as { readonly entityIds?: readonly unknown[] };
      if (packet.entityIds?.includes(bobberId) && !hooked)
        finish(
          new Error("Fishing bobber disappeared before a bite was observed"),
        );
    };
    const onCollect = (collector: Entity, collected: Entity): void => {
      if (
        hooked &&
        collector.id === bot.entity.id &&
        collected.name === "item" &&
        bobberPosition !== undefined &&
        collected.position.distanceTo(bobberPosition) <= 6
      ) {
        onCollected(collected);
        finish();
      }
    };
    const onAbort = (): void => {
      try {
        bot.deactivateItem();
        if (bobberId !== undefined) bot.activateItem();
      } catch {
        // The server may already have removed the bobber or connection.
      }
      finish(abortError(signal));
    };

    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    client.on("spawn_entity", onSpawn);
    client.on("world_particles", onParticles);
    client.on("entity_destroy", onDestroy);
    bot.on("playerCollect", onCollect);
    signal.addEventListener("abort", onAbort, { once: true });
    bot.activateItem();
  });
}

export async function activateBlockCancellable(
  bot: Bot,
  block: Block,
  signal: AbortSignal,
  markPacketSent?: () => void,
  directionNumber = 1,
  recheck?: () => boolean,
): Promise<void> {
  await waitForAction(
    bot.lookAt(block.position.offset(0.5, 0.5, 0.5), false),
    signal,
  );
  throwIfAborted(signal);
  const client = bot._client as unknown as PacketClient;
  if (recheck && !recheck())
    throw new Error("Door control changed before interaction");
  const cursor = new Vec3(0.5, 0.5, 0.5);
  const writePacket = (packet: unknown): void => {
    client.write("block_place", packet);
    markPacketSent?.();
  };
  if (bot.supportFeature("blockPlaceHasHeldItem")) {
    const Item = loadPrismarineItem(bot.registry);
    writePacket({
      location: block.position,
      direction: directionNumber,
      heldItem: Item.toNotch(heldItemOrNull(bot)),
      cursorX: cursor.x * 16,
      cursorY: cursor.y * 16,
      cursorZ: cursor.z * 16,
    });
  } else if (bot.supportFeature("blockPlaceHasHandAndIntCursor")) {
    writePacket({
      location: block.position,
      direction: directionNumber,
      hand: 0,
      cursorX: cursor.x * 16,
      cursorY: cursor.y * 16,
      cursorZ: cursor.z * 16,
    });
  } else if (bot.supportFeature("blockPlaceHasHandAndFloatCursor")) {
    writePacket({
      location: block.position,
      direction: directionNumber,
      hand: 0,
      cursorX: cursor.x,
      cursorY: cursor.y,
      cursorZ: cursor.z,
    });
  } else if (bot.supportFeature("blockPlaceHasInsideBlock")) {
    writePacket({
      location: block.position,
      direction: directionNumber,
      hand: 0,
      cursorX: cursor.x,
      cursorY: cursor.y,
      cursorZ: cursor.z,
      insideBlock: false,
      sequence: 0,
      worldBorderHit: false,
    });
  } else {
    throw new Error(
      "This Minecraft protocol has no supported block-use packet",
    );
  }
  bot.swingArm("right");
}

async function activateEntityCancellable(
  bot: Bot,
  entity: Entity,
  signal: AbortSignal,
  markPacketSent?: () => void,
): Promise<void> {
  await waitForAction(
    bot.lookAt(entity.position.offset(0, 1, 0), false),
    signal,
  );
  throwIfAborted(signal);
  if (entity.name === "mooshroom" && heldItemOrNull(bot)?.name === "shears")
    throw new Error("動物の保全 ・ ムーシュルームの変化を防止");
  const client = bot._client as unknown as PacketClient;
  client.write("use_entity", {
    target: entity.id,
    mouse: 0,
    sneaking: false,
    hand: 0,
  });
  markPacketSent?.();
}

function visibleShaftFace(bot: Bot, block: Block, face: Vec3) {
  // Require the eye to be in front of the chosen side, not above the
  // support or behind it. The first ray hit must still be the support.
  const fromCenter = bot.entity.position.minus(
    block.position.offset(0.5, 0.5, 0.5),
  );
  return fromCenter.dot(face) > 0.5 && visibleSupportFace(bot, block, face);
}

function visibleSupportFace(bot: Bot, block: Block, face: Vec3): boolean {
  const eye = bot.entity.position.offset(0, entityEyeHeight(bot.entity), 0);
  const aim = block.position
    .offset(0.5 + face.x * 0.49, 0.5 + face.y * 0.49, 0.5 + face.z * 0.49)
    .minus(eye);
  const distance = aim.norm();
  if (distance > interactRange || distance === 0) return false;
  const hit = bot.world.raycast(eye, aim.scaled(1 / distance), distance + 0.02);
  return raycastHitPosition(hit)?.equals(block.position) === true;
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

// Use the same server acknowledgements as standalone dig/place. Mineflayer
// predicts air before the server accepts a dig, so the local map is not proof.
export async function performRouteEdit(
  bot: Bot,
  edit: Edit,
  current: Access,
  signal: AbortSignal,
) {
  const { at, from, state } = edit;
  const target = bot.blockAt(at);
  if (target?.stateId !== state) return;
  if (edit.kind === "gate" && target.name === "iron_door") {
    const permit = (p: BodyBlockCoordinates) =>
      bot.entity.position.floored().equals(from) &&
      !bot.currentWindow &&
      !!current()?.use?.(new Vec3(p.x, p.y, p.z));
    if (
      !(await openPassage(
        bot,
        at.plus(at.minus(from)),
        signal,
        (block, face, check) =>
          activateBlockCancellable(bot, block, signal, undefined, face, check),
        { door: at, permit },
      ))
    )
      throw Error("Entrance changed");
    return;
  }
  if (edit.kind === "gate") {
    const valid = () =>
      !signal.aborted &&
      !!current()?.use?.(at) &&
      !bot.currentWindow &&
      !bot.getControlState("sneak") &&
      from.y === at.y &&
      from.distanceTo(at) === 1 &&
      bot.entity.position.floored().equals(from) &&
      bot.blockAt(at, false)?.stateId === state &&
      target.name.endsWith("_fence_gate") &&
      target.getProperties().open === false &&
      target.getProperties().powered === false &&
      bot.canSeeBlock(target);
    if (!valid()) throw Error("Gate access changed");
    await activateBlockCancellable(bot, target, signal, undefined, 1, valid);
    for (let i = 0; i < 30; i++) {
      const live = bot.blockAt(at, false);
      if (live?.name !== target.name || !current()?.use?.(at))
        throw Error("Gate changed");
      if (live.getProperties().open === true) return;
      await waitTicks(1, signal);
    }
    throw Error("Gate did not open");
  }
  const selected =
    edit.kind === "dig"
      ? bot.pathfinder.bestHarvestTool(target)
      : findInventoryItem(bot, edit.item);
  const tool =
    selected && edit.kind === "dig" && workTool(selected.name)
      ? workToolCopy(selected, bot.inventory.items(), 1, bot.heldItem?.slot)
      : selected;
  const valid = () => {
    const policy = current();
    return (
      !!policy &&
      !signal.aborted &&
      bot.entity.position.floored().equals(from) &&
      bot.blockAt(at, false)?.stateId === state &&
      (edit.kind === "dig"
        ? canCutForTravel(bot, at) && policy.dig(at)
        : policy.place(at, edit.item) &&
          policy.stock(edit.item) > 0 &&
          (edit.item !== "torch" ||
            (bot.entity.onGround &&
              !occupied(bot, at, 1) &&
              policy.canLight?.(at) === true)))
    );
  };
  if (!valid()) return;
  if (tool && tool.slot !== bot.heldItem?.slot && current()?.equip(tool.name)) {
    await bot.equip(tool, "hand");
  }
  if (!valid()) return;
  const evidence = captureServerBlockUpdates(bot, at);
  try {
    if (edit.kind === "dig") {
      await bot.lookAt(at.offset(0.5, 0.5, 0.5), true);
      if (!valid() || !bot.canSeeBlock(target) || !bot.canDigBlock(target))
        return;
      const stop = () => bot.stopDigging();
      signal.addEventListener("abort", stop, { once: true });
      try {
        await bot.dig(target, "ignore");
      } finally {
        signal.removeEventListener("abort", stop);
      }
      if (
        !(await evidence.waitForTargetAirUpdate(signal, digServerUpdateGraceMs))
      )
        throw Error("Unconfirmed terrain dig");
    } else {
      if (bot.heldItem?.name !== edit.item) return;
      const faces =
        edit.item === "torch"
          ? [new Vec3(0, 1, 0)]
          : [
              edit.face,
              new Vec3(0, 1, 0),
              new Vec3(1, 0, 0),
              new Vec3(-1, 0, 0),
              new Vec3(0, 0, 1),
              new Vec3(0, 0, -1),
            ];
      for (const face of faces) {
        const reference = bot.blockAt(at.minus(face));
        if (
          reference?.boundingBox !== "block" ||
          !visibleSupportFace(bot, reference, face)
        )
          continue;
        await placeBlockCancellable(
          bot,
          reference,
          face,
          signal,
          () =>
            valid() &&
            bot.heldItem?.name === edit.item &&
            bot.blockAt(reference.position)?.stateId === reference.stateId &&
            visibleSupportFace(bot, reference, face),
        );
        if (
          !(await evidence.waitForTargetNamedUpdate(
            signal,
            placeServerUpdateGraceMs,
            edit.item,
          ))
        )
          throw Error("Unconfirmed terrain placement");
        break;
      }
    }
  } finally {
    evidence.dispose();
  }
}

async function attachDisplay(
  bot: Bot,
  op: Extract<PlayerOperation, { chestSample: string }>,
  signal: AbortSignal,
  confirm?: () => boolean,
) {
  const pos = blockPosition(op.position),
    normal = faceVector(op.face);
  const support = pos.minus(normal);
  const chest = bot.blockAt(support);
  const group = category(op.chestSample);
  const frame = isFrame(op.item);
  const clear = () => {
    const site = chestDisplay(bot, support);
    return (
      site?.face === op.face &&
      site.emptyFrame?.id === op.emptyFrameId &&
      (!site.emptyFrame || site.emptyFrame.item === op.item) &&
      support.equals(blockPosition(site.support)) &&
      (!confirm || confirm())
    );
  };
  if (!group || !(frame || isSign(op.item)) || !chest || !clear())
    throw Error("Chest display unavailable");
  if (frame) findInventoryItem(bot, op.chestSample);
  const until = async (test: () => boolean) => {
    for (let i = 0; i < 35; i++) {
      throwIfAborted(signal);
      if (test()) return;
      await waitTicks(1, signal);
    }
    throw Error("Chest display not confirmed");
  };
  if (op.emptyFrameId === undefined) {
    await waitForAction(
      bot.equip(findInventoryItem(bot, op.item), "hand"),
      signal,
    );
    const sneaking = bot.getControlState("sneak");
    let editor = false;
    const onOpen = (sign: Block | null) => {
      if (sign?.position.equals(pos)) editor = true;
    };
    if (!frame) bot.on("signOpen", onOpen);
    try {
      bot.setControlState("sneak", true);
      await waitTicks(2, signal);
      await placeBlockCancellable(
        bot,
        chest,
        normal,
        signal,
        () => bot.heldItem?.name === op.item && clear(),
      );
      if (!frame) {
        await until(
          () => editor && bot.blockAt(pos)?.name === wallSign(op.item),
        );
        const sign = bot.blockAt(pos);
        if (
          !sign ||
          sign.getSignText()[0].trim() ||
          sign.getProperties().facing !== op.face
        )
          throw Error("Sign changed");
        bot.updateSign(sign, "\n" + displayNames[group], false);
        await until(
          () =>
            bot.blockAt(pos)?.getSignText()[0].trim() === displayNames[group],
        );
        return;
      }
    } finally {
      if (!frame) bot.off("signOpen", onOpen);
      bot.setControlState("sneak", sneaking);
    }
    await until(() => frameAt(bot, pos)?.name === op.item);
  } else if (!frame) throw Error("Unexpected frame target");
  const entity = frameAt(bot, pos);
  if (
    !entity ||
    (op.emptyFrameId !== undefined && entity.id !== op.emptyFrameId)
  )
    throw Error("Frame missing");
  await waitForAction(
    bot.equip(findInventoryItem(bot, op.chestSample), "hand"),
    signal,
  );
  await waitForAction(bot.lookAt(entity.position, true), signal);
  throwIfAborted(signal);
  const ready = () =>
    frameAt(bot, pos) === entity &&
    frameItem(bot, pos) === null &&
    bot.heldItem?.name === op.chestSample &&
    bot.blockAt(support)?.name === "chest" &&
    (!confirm || confirm());
  if (!ready()) throw Error("Frame changed");
  const count = bot.heldItem?.count;
  // The compatibility bridge maps interact-at to the modern packet and
  // can drop a plain interaction. Native older servers accept the latter.
  const client = bot._client as unknown as PacketClient;
  client.write("use_entity", {
    target: entity.id,
    mouse: 2,
    x: 0,
    y: 0,
    z: 0,
    hand: 0,
    location: new Vec3(0, 0, 0),
    sneaking: false,
  });
  for (let i = 0; i < 6 && !frameItem(bot, pos); i++)
    await waitTicks(1, signal);
  throwIfAborted(signal);
  if (frameItem(bot, pos) === op.chestSample) return;
  if (ready() && count === bot.heldItem?.count)
    client.write("use_entity", {
      target: entity.id,
      mouse: 0,
      hand: 0,
      location: new Vec3(0, 0, 0),
      sneaking: false,
    });
  await until(() => frameItem(bot, pos) === op.chestSample);
}

async function placeBlockCancellable(
  bot: Bot,
  referenceBlock: Block,
  face: Vec3,
  signal: AbortSignal,
  recheck?: () => boolean,
): Promise<void> {
  const point = referenceBlock.position.offset(
    0.5 + face.x * 0.5,
    0.5 + face.y * 0.5,
    0.5 + face.z * 0.5,
  );
  await waitForAction(bot.lookAt(point, true), signal);
  // A forced look only updates the client until the movement packet goes
  // out. Paper uses that yaw for multi-block beds and doors.
  if (bot.heldItem && /_(?:bed|door)$/u.test(bot.heldItem.name))
    await waitForPhysicsTick(bot, signal);
  throwIfAborted(signal);
  if (recheck && !recheck())
    throw Error("Placement site changed before dispatch");
  const internal = bot as Bot & {
    _genericPlace?: (
      block: Block,
      direction: Vec3,
      options: { readonly forceLook: "ignore"; readonly swingArm: "right" },
    ) => Promise<Vec3>;
  };
  if (internal._genericPlace === undefined)
    throw new Error(
      "This Mineflayer version has no cancellable generic block placement primitive",
    );
  await internal._genericPlace(referenceBlock, face, {
    forceLook: "ignore",
    swingArm: "right",
  });
}

function openWindowCancellable(
  bot: Bot,
  activate: (markPacketSent: () => void) => Promise<void>,
  signal: AbortSignal,
): Promise<Window> {
  return new Promise<Window>((resolve, reject) => {
    let finished = false;
    let packetSent = false;
    let abortedAfterPacket = false;
    const finish = (error?: unknown, window?: Window): void => {
      if (finished) return;
      finished = true;
      bot.removeListener("windowOpen", onOpen);
      bot.removeListener("end", onEnd);
      signal.removeEventListener("abort", onAbort);
      if (error !== undefined)
        reject(
          error instanceof Error
            ? error
            : new Error("Mineflayer window activation failed"),
        );
      else if (window !== undefined) resolve(window);
      else reject(new Error("Window opened without a Mineflayer window"));
    };
    const onOpen = (window: Window): void => {
      if (abortedAfterPacket) {
        if (bot.currentWindow === window) {
          if (!closeWindowWithoutWaiting(bot, window)) return;
        }
        finish(abortError(signal));
        return;
      }
      finish(undefined, window);
    };
    const onEnd = (): void =>
      finish(new Error("Minecraft disconnected while opening a window"));
    const onAbort = (): void => {
      if (packetSent) {
        abortedAfterPacket = true;
        return;
      }
      finish(abortError(signal));
    };
    const markPacketSent = (): void => {
      packetSent = true;
    };
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    bot.on("windowOpen", onOpen);
    bot.once("end", onEnd);
    signal.addEventListener("abort", onAbort, { once: true });
    void activate(markPacketSent).catch((error: unknown) => {
      if (!packetSent) finish(error);
    });
  });
}

async function clickWindowCancellable(
  bot: Bot,
  slot: number,
  button: number,
  mode: number,
  signal: AbortSignal,
): Promise<void> {
  await bot.clickWindow(slot, button, mode);
  if (signal.aborted) throw abortError(signal);
}

async function transferByClicks(
  bot: Bot,
  window: Window,
  itemType: number,
  metadata: number,
  count: number,
  sourceStart: number,
  sourceEnd: number,
  destinationStart: number,
  destinationEnd: number,
  signal: AbortSignal,
): Promise<void> {
  if (selectedItem(window) !== null)
    throw new Error(
      "Close or empty the carried cursor item before transferring",
    );
  const available = window.slots
    .slice(sourceStart, sourceEnd)
    .reduce(
      (sum, stack) =>
        sum +
        (stack?.type === itemType && stack.metadata === metadata
          ? stack.count
          : 0),
      0,
    );
  if (available < count)
    throw new Error("Insufficient items in the transfer source");
  const click = async (slot: number, button: number) => {
    throwIfAborted(signal);
    if (bot.currentWindow !== window)
      throw new Error("Transfer window changed");
    await clickWindowCancellable(bot, slot, button, 0, signal);
    if (bot.currentWindow !== window)
      throw new Error("Transfer window changed");
  };
  let remaining = count;
  let lastSourceSlot: number | undefined;
  while (remaining > 0) {
    if (signal.aborted) throw abortError(signal);
    let held = selectedItem(window);
    if (held?.type !== itemType || held.metadata !== metadata) {
      const source = window.findItemRange(
        sourceStart,
        sourceEnd,
        itemType,
        metadata,
        false,
        null,
      );
      if (source === null)
        throw new Error(
          "The requested item count is not available in the transfer source",
        );
      lastSourceSlot = source.slot;
      await click(source.slot, 0);
      held = selectedItem(window);
    }
    if (held?.type !== itemType || held.metadata !== metadata)
      throw new Error("The server did not select the requested transfer item");
    const destination = window.findItemRange(
      destinationStart,
      destinationEnd,
      itemType,
      metadata,
      true,
      null,
    );
    const destinationSlot =
      destination?.slot ??
      window.firstEmptySlotRange(destinationStart, destinationEnd);
    if (destinationSlot === null)
      throw new Error("Transfer destination is full");
    const destinationCount = destination?.count ?? 0;
    const capacity = held.stackSize - destinationCount;
    const amount = Math.min(capacity, held.count);
    if (amount <= 0)
      throw new Error("Transfer destination has no capacity for this item");
    if (amount <= remaining) {
      await click(destinationSlot, 0);
      remaining -= amount;
    } else {
      await click(destinationSlot, 1);
      remaining -= 1;
    }
  }
  if (selectedItem(window) !== null && lastSourceSlot !== undefined)
    await click(lastSourceSlot, 0);
}

async function moveSlotWithClicks(
  bot: Bot,
  sourceSlot: number,
  destinationSlot: number,
  signal: AbortSignal,
): Promise<void> {
  if (sourceSlot === destinationSlot)
    throw new Error("Source and destination slots must differ");
  const window = activeWindow(bot);
  if (
    sourceSlot >= window.slots.length ||
    destinationSlot >= window.slots.length
  )
    throw new Error("A requested slot is outside the current window");
  if (selectedItem(window) !== null)
    throw new Error(
      "Close or empty the carried cursor item before transferring",
    );
  if (window.slots[sourceSlot] === null)
    throw new Error("The requested source slot is empty");
  try {
    await clickWindowCancellable(bot, sourceSlot, 0, 0, signal);
    throwIfAborted(signal);
    await clickWindowCancellable(bot, destinationSlot, 0, 0, signal);
    throwIfAborted(signal);
    if (selectedItem(window) !== null)
      await clickWindowCancellable(bot, sourceSlot, 0, 0, signal);
  } catch (error) {
    if (selectedItem(window) !== null) {
      try {
        await bot.clickWindow(sourceSlot, 0, 0);
      } catch {
        // The window close cleanup is the fallback for an unresponsive inventory transaction.
      }
    }
    throw error;
  }
}

function faceVector(
  face: NonNullable<Extract<PlayerOperation, { kind: "place" }>["face"]>,
): Vec3 {
  switch (face) {
    case "up":
      return new Vec3(0, 1, 0);
    case "down":
      return new Vec3(0, -1, 0);
    case "north":
      return new Vec3(0, 0, -1);
    case "south":
      return new Vec3(0, 0, 1);
    case "east":
      return new Vec3(1, 0, 0);
    case "west":
      return new Vec3(-1, 0, 0);
  }
}

// Mineflayer registers its once handler synchronously before activating
// the bed. Its timeout rejects without unregistering that handler.
export async function sleepOnce(bot: Bot, bed: Parameters<Bot["sleep"]>[0]) {
  const before = new Set(bot.rawListeners("sleep"));
  const attempt = bot.sleep(bed);
  const added = bot
    .rawListeners("sleep")
    .filter((fn) => !before.has(fn) && "listener" in fn);
  try {
    await attempt;
  } finally {
    if (added.length === 1 && added[0])
      bot.removeListener("sleep", added[0] as () => void);
  }
}
