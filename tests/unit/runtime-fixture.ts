import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, vi } from "vitest";

import {
  CompanionRuntime,
  type CompanionDecisionPort,
} from "../../src/player/runtime.js";
import {
  companionDecisionSchema,
  type CompanionDecision,
  type CompanionDecisionInput,
} from "../../src/player/agent.js";
import {
  playerOperationSchema,
  type PlayerOperation,
} from "../../src/minecraft/player-body-schema.js";
import type {
  PlayerBody,
  PlayerBodyEvent,
  PlayerBodyObservation,
  PlayerBodyObservationOptions,
  PlayerKnowledge,
  PlayerOperationResult,
  PlayerHomePoiScan,
} from "../../src/minecraft/player-body.js";
import type {
  BodyItemStack,
  BodyVisibleBlock,
  BodyWindowSnapshot,
  PlayerBodyLookSweep,
} from "../../src/minecraft/player-body-observation.js";
import { CompanionStore } from "../../src/player/store.js";

const temporaryDirectories: string[] = [];
const runtimes: CompanionRuntime[] = [];
const stores: CompanionStore[] = [];

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.shutdown();
  for (const store of stores.splice(0)) store.close();
  for (const directory of temporaryDirectories.splice(0))
    rmSync(directory, { recursive: true, force: true });
  vi.useRealTimers();
});

function freshStore(): {
  readonly store: CompanionStore;
  readonly path: string;
} {
  const directory = mkdtempSync(join(tmpdir(), "companion-runtime-test-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "companion.sqlite3");
  const store = CompanionStore.open(path, { ownerUsername: "Builder" });
  stores.push(store);
  return { store, path };
}

function makeHomePoiScan(dimension = "overworld"): PlayerHomePoiScan {
  const observedAt = "2026-10-10T00:00:00.000Z";
  return {
    source: "loaded_home_poi_scan",
    observedAt,
    dimension,
    center: { x: 0, y: 64, z: 0 },
    radius: 128,
    coverage: "loaded_blocks_only",
    candidateLimit: 8,
    omittedCandidatesAtLeast: 0,
    candidateSearchMayBeTruncated: false,
    worldAbsenceEstablished: false,
    homes: [
      {
        bedName: "minecraft:white_bed",
        bedHead: { x: 8, y: 64, z: 4 },
        observedAt,
        doorRelationStatus: "unknown",
        doorRelationReason: "no_supported_closed_wood_door_boundary",
        connectedRoomCellCount: 0,
        roomSearchTruncated: false,
        doorSearchMayBeTruncated: false,
        doors: [],
      },
    ],
  };
}

function failStopPersistence(store: CompanionStore): void {
  store.stop = () => {
    throw new Error("Synthetic store failure");
  };
}

function makeObservation(
  options: {
    readonly health?: number | null;
    readonly food?: number | null;
    readonly inLava?: boolean | null;
    readonly onFire?: boolean | null;
    readonly suffocating?: boolean | null;
    readonly inventory?: readonly BodyItemStack[];
    readonly equipment?: PlayerBodyObservation["self"]["equipment"];
    readonly blocks?: readonly BodyVisibleBlock[];
    readonly entities?: PlayerBodyObservation["perception"]["entities"];
    readonly nearbyHostiles?: PlayerBodyObservation["perception"]["nearbyHostiles"];
    readonly nearbyDroppedItems?: PlayerBodyObservation["perception"]["nearbyDroppedItems"];
    readonly window?: BodyWindowSnapshot | null;
  } = {},
): PlayerBodyObservation {
  const health = options.health === undefined ? 20 : options.health;
  return {
    observedAt: new Date().toISOString(),
    source: "minecraft",
    gameVersion: "1.21.4",
    dimension: "overworld",
    time: { day: 1, timeOfDay: 6000, isDay: true, raining: false },
    self: {
      username: "Mori",
      position: { x: 0, y: 64, z: 0, dimension: "overworld" },
      eyeHeight: 1.62,
      yaw: 0,
      pitch: 0,
      velocity: { x: 0, y: 0, z: 0 },
      health,
      food: options.food === undefined ? 20 : options.food,
      foodSaturation: 5,
      oxygen: 20,
      inWater: false,
      inLava: options.inLava === undefined ? false : options.inLava,
      onFire: options.onFire === undefined ? false : options.onFire,
      suffocating:
        options.suffocating === undefined ? false : options.suffocating,
      sleeping: false,
      mountedEntityId: null,
      gameMode: "survival",
      experience: { level: 0, points: 0, progress: 0 },
      inventory: options.inventory ?? [],
      equipment: {
        hand: gearItem("wooden_sword", 0),
        "off-hand": null,
        head: gearItem("leather_helmet", 5),
        torso: gearItem("leather_chestplate", 6),
        legs: gearItem("leather_leggings", 7),
        feet: gearItem("leather_boots", 8),
        ...options.equipment,
      },
    },
    perception: {
      horizontalFieldOfViewDegrees: 110,
      verticalFieldOfViewDegrees: 70,
      maxDistance: 64,
      coverage: "visible_subset",
      blockCountLimit: 32,
      entityCountLimit: 20,
      blockCandidateLimit: 100,
      entityCandidateLimit: 100,
      omittedBlockCandidates: 0,
      omittedEntityCandidates: 0,
      candidateSearchMayBeTruncated: false,
      blocks: options.blocks ?? [],
      placementCandidateLimit: 24,
      omittedPlacementCandidates: 0,
      placementCandidatesMayBeTruncated: false,
      placementCandidates: [],
      entities: options.entities ?? [],
      ...(options.nearbyHostiles === undefined
        ? {}
        : { nearbyHostiles: options.nearbyHostiles }),
      ...(options.nearbyDroppedItems === undefined
        ? {}
        : { nearbyDroppedItems: options.nearbyDroppedItems }),
    },
    window: options.window ?? null,
  };
}

function gearItem(name: string, slot: number, durability = 100): BodyItemStack {
  return {
    slot,
    itemId: 1,
    name,
    count: 1,
    metadata: 0,
    durability,
    maxDurability: 100,
    customName: null,
    enchantments: [],
  };
}

function foodItem(name: string, slot: number, count = 1): BodyItemStack {
  return {
    slot,
    itemId: 2,
    name,
    count,
    metadata: 0,
    durability: null,
    maxDurability: null,
    customName: null,
    enchantments: [],
  };
}

function chestWindow(
  chestItem: BodyItemStack | null,
  inventoryItem: BodyItemStack | null = null,
): BodyWindowSnapshot {
  return {
    id: 7,
    type: "minecraft:generic_9x3",
    title: "Chest",
    inventoryStart: 27,
    inventoryEnd: 63,
    selectedItem: null,
    slots: [
      chestItem,
      ...Array<BodyItemStack | null>(26).fill(null),
      inventoryItem,
      ...Array<BodyItemStack | null>(35).fill(null),
    ],
  };
}

function visibleEntity(id: number, x: number) {
  return {
    id,
    name: "cow",
    kind: "mob",
    category: "passive",
    position: { x, y: 64, z: 0, dimension: "overworld" },
    distance: Math.abs(x),
    health: 10,
    isPlayer: false,
  } as const;
}

function droppedItemEntity(
  id: number,
  x: number,
  name = "oak_log",
  count = 1,
): PlayerBodyObservation["perception"]["entities"][number] {
  return {
    ...visibleEntity(id, x),
    name: "item",
    kind: "object",
    droppedItem: { name, count },
  };
}

function makeNearbyDroppedItems(
  entities: PlayerBodyObservation["perception"]["entities"],
  maxDistance = 64,
): NonNullable<PlayerBodyObservation["perception"]["nearbyDroppedItems"]> {
  return {
    source: "client_received_dropped_items",
    observedAt: new Date().toISOString(),
    maxDistance,
    entityOutputLimit: 64,
    omittedEntityCandidates: 0,
    candidateSearchMayBeTruncated: false,
    entities,
  };
}

function hostileEntity(id: number, x: number) {
  return {
    ...visibleEntity(id, x),
    name: "zombie",
    category: "Hostile mobs",
  } as const;
}

function equipmentChestBlock(
  x: number,
  distance = Math.abs(x),
): BodyVisibleBlock {
  return {
    name: "minecraft:chest",
    stateId: 1,
    position: { x, y: 64, z: 0, dimension: "overworld" },
    distance,
    properties: {},
  };
}

function emptyLookSweep(): PlayerBodyLookSweep {
  const view: PlayerBodyLookSweep["current"] = {
    directionIndex: null,
    yawDegrees: 0,
    pitchDegrees: -25,
    dimension: "overworld",
    visibleBlocks: [],
    visibleEntities: [],
    omittedBlockCandidates: 0,
    omittedEntityCandidates: 0,
    candidateSearchMayBeTruncated: false,
  };
  return {
    current: view,
    directions: Array.from({ length: 8 }, (_, directionIndex) => ({
      ...view,
      directionIndex,
    })),
    plannedDirectionCount: 8,
    complete: true,
    candidateSearchMayBeTruncated: false,
    worldAbsenceEstablished: false,
  };
}

function makeNearbyHostiles(
  entities: PlayerBodyObservation["perception"]["entities"],
  occludedCount = 0,
): NonNullable<PlayerBodyObservation["perception"]["nearbyHostiles"]> {
  const candidateCount = entities.length + occludedCount;
  return {
    source: "client_received_unoccluded_nearby_hostiles",
    observedAt: new Date().toISOString(),
    maxDistance: 16,
    entityOutputLimit: 8,
    omittedEntityCandidates: 0,
    candidateSearchMayBeTruncated: false,
    entities,
    aggregate: {
      source: "client_received_hostile_entity_candidates",
      countScope: "client_entity_table_within_max_distance",
      maxDistance: 16,
      clientReceivedHostileCount: candidateCount,
      worldAbsenceEstablished: false,
      directionFrame: "minecraft_cardinal_from_self_position",
      relativeOffsetFrame: "entity_position_minus_self_position",
      relativeOffsetBounds: null,
      byKind:
        candidateCount === 0 ? [] : [{ name: "zombie", count: candidateCount }],
      omittedKindGroupCount: 0,
      omittedKindEntityCount: 0,
      byDirection: [],
      occlusionCheck: {
        method: "raycast_entity_body_point",
        candidateLimit: 8,
        candidatesChecked: candidateCount,
        unoccludedCandidates: entities.length,
        occludedCandidates: occludedCount,
        uncheckedCandidates: 0,
        detailOutputLimit: 8,
        omittedUnoccludedDetails: 0,
      },
    },
  };
}

function makeDecision(
  operations: readonly PlayerOperation[] = [],
  relationshipSummary: string | null = null,
): CompanionDecision {
  return companionDecisionSchema.parse({
    speech: null,
    ownerMessageDisposition: null,
    goal: {
      title: "Look around the nearby forest",
      successCondition: "Check the surrounding area safely.",
      source: "self",
    },
    plan:
      operations.length === 0
        ? null
        : {
            purpose: "Inspect the area and continue from observed results.",
            steps: operations.map((operation, index) => ({
              operation,
              expectedOutcome: `Step ${index + 1} is confirmed by observation.`,
            })),
          },
    memoryUpdates: [],
    relationshipSummary,
    waitMs: 5_000,
    knowledgeQuery: null,
  });
}

function emptyDecision(): CompanionDecision {
  return makeDecision();
}

function ownerGoalDecision(
  operations: readonly PlayerOperation[],
  title: string,
): CompanionDecision {
  return companionDecisionSchema.parse({
    ...makeDecision(operations),
    goal: {
      title,
      successCondition: "The requested observation is confirmed by Body.",
      source: "owner",
    },
  });
}

function interleavedReplyDecision(
  speech: string | null,
  disposition: "answer_only" | "update_goal",
): CompanionDecision {
  return companionDecisionSchema.parse({
    ...emptyDecision(),
    speech,
    ownerMessageDisposition: disposition,
    goal: null,
    plan: null,
    memoryUpdates: [],
    relationshipSummary: null,
    knowledgeQuery: null,
  });
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function eventually(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline)
      throw new Error("Condition did not become true.");
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(5);
    else await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function eventuallyWithFakeTimers(
  predicate: () => boolean,
  maxTimerAdvances = 512,
): Promise<void> {
  for (let attempt = 0; attempt < maxTimerAdvances; attempt += 1) {
    if (predicate()) return;
    await Promise.resolve();
    if (vi.getTimerCount() === 0) await vi.advanceTimersByTimeAsync(1);
    else await vi.advanceTimersToNextTimerAsync();
  }
  if (!predicate()) throw new Error("Condition did not become true.");
}

type DecisionReply =
  | CompanionDecision
  | ((
      input: CompanionDecisionInput,
      signal?: AbortSignal,
    ) => Promise<CompanionDecision>);

class FakeAgent implements CompanionDecisionPort {
  readonly inputs: CompanionDecisionInput[] = [];
  readonly signals: (AbortSignal | undefined)[] = [];

  public constructor(private readonly replies: DecisionReply[]) {}

  public async decide(
    input: CompanionDecisionInput,
    signal?: AbortSignal,
  ): Promise<CompanionDecision> {
    this.inputs.push(input);
    this.signals.push(signal);
    const reply = this.replies.shift();
    if (reply === undefined) return emptyDecision();
    return typeof reply === "function" ? reply(input, signal) : reply;
  }
}

type ExecuteHandler = (
  operation: PlayerOperation,
  signal: AbortSignal | undefined,
  body: FakeBody,
) => Promise<PlayerOperationResult>;

class FakeBody implements PlayerBody {
  indoorDoor?: NonNullable<PlayerBody["indoorDoor"]>;
  readonly executed: PlayerOperation[] = [];
  readonly results: PlayerOperationResult[] = [];
  readonly bodyResultIds: string[] = [];
  readonly runtimeMarkerIds: string[] = [];
  readonly listeners = new Set<(event: PlayerBodyEvent) => void>();
  readonly observeOptions: (PlayerBodyObservationOptions | undefined)[] = [];
  observeCalls = 0;
  observation = makeObservation();
  executeHandler: ExecuteHandler | undefined;
  observeHandler: ((body: FakeBody) => Promise<void> | void) | undefined;
  stopActiveCalls = 0;
  knowledgeCalls: string[] = [];
  readonly foodNames = new Set<string>();

  public constructor(private readonly store: CompanionStore) {}

  public async observe(
    options?: PlayerBodyObservationOptions,
  ): Promise<PlayerBodyObservation> {
    this.observeCalls += 1;
    this.observeOptions.push(options);
    await this.observeHandler?.(this);
    return this.observation;
  }

  public async execute(
    operation: PlayerOperation,
    signal?: AbortSignal,
  ): Promise<PlayerOperationResult> {
    this.executed.push(operation);
    const bodyId = `body-operation-${this.executed.length}`;
    this.bodyResultIds.push(bodyId);
    const marker = this.store.snapshot().activeOperation?.operationId;
    if (marker !== undefined) this.runtimeMarkerIds.push(marker);
    if (this.executeHandler !== undefined)
      return this.executeHandler(operation, signal, this);
    return this.result(operation, bodyId, "successful", this.observation);
  }

  public stop(): Promise<void> {
    return Promise.resolve();
  }

  public async stopActiveOperation(): Promise<void> {
    this.stopActiveCalls += 1;
  }

  public knowledge(query: string): PlayerKnowledge {
    this.knowledgeCalls.push(query);
    return {
      source: "minecraft_registry",
      gameVersion: "1.21.4",
      registryVersion: "test",
      observedAt: new Date().toISOString(),
      query,
      facts: this.foodNames.has(query)
        ? [
            {
              kind: "item",
              id: 2,
              name: query,
              displayName: query,
              stackSize: 64,
              maxDurability: null,
              enchantCategories: [],
              food: { foodPoints: 4, saturation: 1.2 },
            },
          ]
        : [],
      inferences: [],
      truncated: false,
    };
  }

  public onEvent(listener: (event: PlayerBodyEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public emit(event: PlayerBodyEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  public result(
    operation: PlayerOperation,
    operationId: string,
    status: PlayerOperationResult["status"],
    after: PlayerBodyObservation | null,
    before: PlayerBodyObservation = this.observation,
    sameLife = true,
  ): PlayerOperationResult {
    const now = new Date().toISOString();
    const result = {
      operationId,
      operation,
      status,
      startedAt: now,
      completedAt: now,
      before,
      after,
      sameLife,
      recoveryRequired: false,
    };
    this.results.push(result);
    return result;
  }
}

function createRuntime(
  store: CompanionStore,
  body: FakeBody,
  agent: FakeAgent,
  say: (text: string) => Promise<void> = async () => undefined,
  minWaitMs = 1_000,
): CompanionRuntime {
  const runtime = new CompanionRuntime({
    ownerUsername: "Builder",
    body,
    store,
    agent,
    say,
    minWaitMs,
    memoryContextLimit: 7,
  });
  runtimes.push(runtime);
  return runtime;
}

const look = playerOperationSchema.parse({ kind: "look_sweep" });
const scanHome = playerOperationSchema.parse({ kind: "scan_home" });
const jump = playerOperationSchema.parse({
  kind: "control",
  controls: { jump: true },
  ticks: 40,
});

export {
  runtimes,
  stores,
  freshStore,
  makeHomePoiScan,
  failStopPersistence,
  makeObservation,
  gearItem,
  foodItem,
  chestWindow,
  visibleEntity,
  droppedItemEntity,
  makeNearbyDroppedItems,
  hostileEntity,
  equipmentChestBlock,
  emptyLookSweep,
  makeNearbyHostiles,
  makeDecision,
  emptyDecision,
  ownerGoalDecision,
  interleavedReplyDecision,
  deferred,
  eventually,
  eventuallyWithFakeTimers,
  FakeAgent,
  FakeBody,
  createRuntime,
  look,
  scanHome,
  jump,
};
