import { watchStarvation } from "../../src/minecraft/starvation-observer.js";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import { describe, expect, it, vi } from "vitest";
import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import type { Window } from "prismarine-windows";
import { AppError } from "../../src/domain/errors.js";
import { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import {
  MineflayerPlayerBody,
  playerOperationNames,
  playerOperationDescriptions,
  playerOperationSchema,
  type FieldActionChecks,
  type PlayerBodyEvent,
  type PlayerOperationResult,
} from "../../src/minecraft/player-body.js";
import { Survey } from "../../src/minecraft/survey.js";
import {
  observePlayerBody,
  travelThreat,
} from "../../src/minecraft/player-body-observation.js";

interface FakeBlock {
  name: string;
  type: number;
  stateId: number;
  position: Vec3;
  boundingBox: string;
  getProperties(): Record<string, unknown>;
  getSignText(): [string, string?];
}

function makeBlock(name: string, stateId: number, position: Vec3): FakeBlock {
  return {
    name,
    type: stateId,
    stateId,
    position,
    boundingBox: name === "air" ? "empty" : "block",
    getProperties: () => ({}),
    getSignText: () => [""],
  };
}

function addHomeBlock(
  fake: ReturnType<typeof makeFakeBot>,
  name: string,
  position: Vec3,
  properties: Readonly<Record<string, unknown>> = {},
): void {
  const block = makeBlock(name, 900, position.floored());
  block.getProperties = () => ({ ...properties });
  fake.blocks.set(
    `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`,
    block,
  );
  if (
    !fake.candidates.some(
      (candidate) =>
        Math.floor(candidate.x) === Math.floor(position.x) &&
        Math.floor(candidate.y) === Math.floor(position.y) &&
        Math.floor(candidate.z) === Math.floor(position.z),
    )
  )
    fake.candidates.push(position.floored());
}

function addFlatHomeWithTwoWoodenDoors(
  fake: ReturnType<typeof makeFakeBot>,
): void {
  for (let x = -1; x <= 1; x += 1) {
    for (let z = -1; z <= 1; z += 1) {
      addHomeBlock(fake, "stone", new Vec3(x, 63, z));
      addHomeBlock(fake, "stone", new Vec3(x, 66, z));
    }
  }
  for (let x = -2; x <= 2; x += 1) {
    for (let z = -2; z <= 2; z += 1) {
      if (Math.abs(x) !== 2 && Math.abs(z) !== 2) continue;
      for (let y = 64; y <= 65; y += 1) {
        if (x === 2 && z === 0) continue;
        if (x === 0 && z === -2) continue;
        addHomeBlock(fake, "oak_planks", new Vec3(x, y, z));
      }
    }
  }
  addHomeBlock(fake, "white_bed", new Vec3(0, 64, 0), { part: "head" });
  addHomeBlock(fake, "white_bed", new Vec3(0, 64, 1), { part: "foot" });
  addHomeBlock(fake, "stone", new Vec3(3, 63, 0));
  addHomeBlock(fake, "stone", new Vec3(0, 63, -3));
  addHomeBlock(fake, "oak_door", new Vec3(2, 64, 0), {
    half: "lower",
    open: false,
    facing: "east",
  });
  addHomeBlock(fake, "oak_door", new Vec3(2, 65, 0), {
    half: "upper",
    open: false,
    facing: "east",
  });
  addHomeBlock(fake, "spruce_door", new Vec3(0, 64, -2), {
    half: "lower",
    open: false,
    facing: "north",
  });
  addHomeBlock(fake, "spruce_door", new Vec3(0, 65, -2), {
    half: "upper",
    open: false,
    facing: "north",
  });
}

function pathUpdateListenerCount(bot: Bot): number {
  return (bot as unknown as EventEmitter).listenerCount("path_update");
}

function addItemEntity(
  bot: Bot,
  id = 2,
  position = new Vec3(0, 64, -5),
  droppedItem: { readonly name: string; readonly count: number } | null = {
    name: "emerald",
    count: 1,
  },
): Entity {
  const itemName = droppedItem?.name;
  if (itemName !== undefined)
    (bot.registry.itemsByName as Record<string, unknown>)[itemName] = {};
  const item = {
    id,
    name: "item",
    type: "other",
    position,
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    height: 0.25,
    metadata: [],
    getDroppedItem: () => droppedItem,
  } as unknown as Entity;
  (bot.entities as Record<number, Entity>)[id] = item;
  return item;
}

function removeItemEntity(bot: Bot, id: number): void {
  Reflect.deleteProperty(bot.entities, id);
}

function addItemToInventory(
  fake: ReturnType<typeof makeFakeBot>,
  name: string,
  count: number,
): void {
  const inventory = fake.inventory as EventEmitter & {
    slots: (Record<string, unknown> | null)[];
  };
  const existingIndex = inventory.slots.findIndex(
    (item) => item?.name === name,
  );
  const slot =
    existingIndex >= 0
      ? existingIndex
      : inventory.slots.findIndex(
          (item, index) => index >= 9 && index <= 44 && item === null,
        );
  if (slot < 0) return;
  const previous = inventory.slots[slot] ?? null;
  const next = {
    type: 1,
    name,
    count: Number(previous?.count ?? 0) + count,
    metadata: 0,
    durabilityUsed: null,
    maxDurability: null,
    customName: null,
    enchants: [],
    nbt: null,
  };
  inventory.slots[slot] = next;
  inventory.emit("updateSlot", slot, previous, next);
}

function setInventorySlotItem(
  fake: ReturnType<typeof makeFakeBot>,
  slot: number,
  name: string,
  count: number,
): void {
  const inventory = fake.inventory as EventEmitter & {
    slots: (Record<string, unknown> | null)[];
  };
  const previous = inventory.slots[slot] ?? null;
  const next = {
    type: 1,
    name,
    count,
    metadata: 0,
    durabilityUsed: null,
    maxDurability: null,
    customName: null,
    enchants: [],
    nbt: null,
  };
  inventory.slots[slot] = next;
  inventory.emit("updateSlot", slot, previous, next);
}

function emitItemPickup(
  fake: ReturnType<typeof makeFakeBot>,
  collected: Entity,
  updateInventory = true,
): void {
  (fake.bot as unknown as EventEmitter).emit(
    "playerCollect",
    fake.bot.entity,
    collected,
  );
  if (!updateInventory) return;
  const item = collected.getDroppedItem();
  if (item !== null) addItemToInventory(fake, item.name, item.count);
}

type FakeWindow = EventEmitter &
  Pick<
    Window,
    | "id"
    | "type"
    | "title"
    | "inventoryStart"
    | "inventoryEnd"
    | "selectedItem"
    | "slots"
  >;

function makeWindow(id = 3): FakeWindow {
  return Object.assign(new EventEmitter(), {
    id,
    type: "minecraft:brewing_stand",
    title: "Brewing Stand",
    inventoryStart: 5,
    inventoryEnd: 41,
    selectedItem: null,
    slots: Array.from({ length: 41 }, () => null),
  });
}

function makeFakeBot(
  options: {
    deferInventory?: boolean;
    deferWindowOpen?: boolean;
    manualLookTick?: boolean;
  } = {},
): {
  bot: Bot;
  inventory: EventEmitter;
  initializeInventory(): void;
  blocks: Map<string, FakeBlock>;
  candidates: Vec3[];
  hiddenBlockKeys: Set<string>;
  findBlockSearches: { count: number; resultCount: number }[];
  setCrosshairRaycastResult(result: unknown): void;
  setPlacementRaycastBlocker(targetPosition: Vec3, blockerPosition: Vec3): void;
  setWindow(window: FakeWindow): void;
  emitWindowOpen(): void;
  resumeWindowOpen(): void;
} {
  const botEvents = new EventEmitter();
  const client = new EventEmitter() as EventEmitter & {
    write: (event: string, packet: unknown) => void;
  };
  const blocks = new Map<string, FakeBlock>();
  const candidates: Vec3[] = [];
  const hiddenBlockKeys = new Set<string>();
  const findBlockSearches: { count: number; resultCount: number }[] = [];
  let crosshairRaycastResult: unknown = null;
  let placementRaycastBlocker:
    { targetPosition: Vec3; block: FakeBlock } | undefined;
  let pendingWindow: FakeWindow | undefined;
  let deferWindowOpen = options.deferWindowOpen === true;
  const key = (position: Vec3): string =>
    `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`;
  const inventorySlots: (Record<string, unknown> | null)[] = Array.from(
    { length: 46 },
    () => null,
  );
  const inventory = new EventEmitter() as EventEmitter & {
    slots: (Record<string, unknown> | null)[];
    items: () => Record<string, unknown>[];
  };
  Object.assign(inventory, {
    slots: inventorySlots,
    inventoryStart: 9,
    inventoryEnd: 45,
    items: () =>
      inventorySlots.filter(
        (item): item is Record<string, unknown> => item !== null,
      ),
  });
  const entity = {
    id: 1,
    name: "player",
    type: "player",
    position: new Vec3(0, 64, 0),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    height: 1.8,
    eyeHeight: 1.62,
  };
  const airAt = (position: Vec3): FakeBlock =>
    makeBlock("air", 0, position.floored());
  const bot = Object.assign(botEvents, {
    username: "bot",
    version: "1.21.4",
    entity,
    entities: { 1: entity },
    players: {},
    game: { dimension: "overworld", gameMode: "survival" },
    time: { day: 1, timeOfDay: 5_000, isDay: true },
    isRaining: false,
    health: 20,
    food: 20,
    foodSaturation: 5,
    oxygenLevel: 20,
    isSleeping: false,
    experience: { level: 0, points: 0, progress: 0 },
    inventory,
    quickBarSlot: 0,
    currentWindow: null as FakeWindow | null,
    _client: client,
    registry: {
      blocksByStateId: {
        0: { name: "air" },
        1: { name: "stone" },
        2: { name: "brewing_stand" },
      },
      blocksByName: {
        stone: { id: 1, name: "stone" },
        brewing_stand: { id: 2, name: "brewing_stand" },
      },
      items: {},
      itemsByName: {},
      itemsArray: [],
      blocksArray: [],
      entitiesArray: [],
      entitiesByName: {},
      enchantmentsArray: [],
      enchantmentsByName: {},
      foodsByName: {},
      particlesByName: {},
    },
    world: {
      raycast: (
        origin: Vec3,
        direction: Vec3,
        range: number,
        matching?: (block: FakeBlock) => boolean,
      ) => {
        if (placementRaycastBlocker !== undefined) {
          const targetCenter = placementRaycastBlocker.targetPosition.offset(
            0.5,
            0.5,
            0.5,
          );
          const targetOffset = targetCenter.minus(origin);
          const targetDistance = targetOffset.norm();
          const targetDirection = targetOffset.scaled(1 / targetDistance);
          if (direction.minus(targetDirection).norm() < 0.001) {
            const blockerCenter = placementRaycastBlocker.block.position.offset(
              0.5,
              0.5,
              0.5,
            );
            const blockerOffset = blockerCenter.minus(origin);
            const blockerDistance = blockerOffset.dot(direction);
            const lateralDistance = blockerOffset
              .minus(direction.scaled(blockerDistance))
              .norm();
            if (
              blockerDistance > 0 &&
              blockerDistance < range &&
              lateralDistance < 0.75 &&
              (matching === undefined ||
                matching(placementRaycastBlocker.block))
            )
              return placementRaycastBlocker.block;
          }
        }
        if (matching === undefined) return crosshairRaycastResult;
        return direction.x > 0.2
          ? makeBlock("stone", 1, new Vec3(1, 64, -2))
          : null;
      },
    },
    pathfinder: {
      goto: vi.fn(async () => undefined),
      setGoal: vi.fn(),
    },
    supportFeature: (feature: string) => feature === "blockPlaceHasInsideBlock",
    findBlocks: ({
      matching,
      maxDistance = Number.POSITIVE_INFINITY,
      count = Number.POSITIVE_INFINITY,
      point = entity.position,
    }: {
      matching: (block: FakeBlock) => boolean;
      maxDistance?: number;
      count?: number;
      point?: Vec3;
    }) => {
      const searchPoint = point.floored();
      const results = candidates
        .filter(
          (candidate) =>
            searchPoint.distanceTo(candidate) <= maxDistance &&
            matching(blocks.get(key(candidate)) ?? airAt(candidate)),
        )
        .slice(0, count);
      findBlockSearches.push({ count, resultCount: results.length });
      return results;
    },
    findBlock: () => null,
    blockAt: (point: Vec3) => blocks.get(key(point)) ?? airAt(point),
    canSeeBlock: (block: FakeBlock) =>
      !hiddenBlockKeys.has(key(block.position)),
    getEquipmentDestSlot: (destination: string) =>
      ({
        hand: 36,
        "off-hand": 45,
        head: 5,
        torso: 6,
        legs: 7,
        feet: 8,
      })[destination] ?? 36,
    lookAt: vi.fn(async (point: Vec3) => {
      const delta = point.minus(entity.position.offset(0, 1.62, 0));
      entity.yaw = Math.atan2(-delta.x, -delta.z);
      entity.pitch = Math.atan2(delta.y, Math.hypot(delta.x, delta.z));
      if (!options.manualLookTick) setTimeout(() => bot.emit("physicsTick"), 0);
    }),
    clearControlStates: vi.fn(),
    setControlState: vi.fn(),
    deactivateItem: vi.fn(),
    stopDigging: vi.fn(),
    moveVehicle: vi.fn(),
    activateItem: vi.fn(),
    attack: vi.fn(),
    heldItem: null,
    swingArm: vi.fn(),
    closeWindow: vi.fn(async (window: FakeWindow) => {
      if (bot.currentWindow === window) bot.currentWindow = null;
    }),
    dig: vi.fn(async () => undefined),
    clickWindow: vi.fn(async () => undefined),
    recipesAll: () => [],
    recipesFor: () => [],
    isABed: () => false,
  });
  if (options.deferInventory === true) {
    Object.defineProperty(bot, "inventory", {
      configurable: true,
      value: undefined,
      writable: true,
    });
  }
  client.write = (event, packet) => {
    if (event !== "block_place" && event !== "use_entity") return;
    if (event === "block_place") {
      const location = (packet as { location?: Vec3 }).location;
      if (location === undefined) return;
    }
    const window = pendingWindow;
    if (window !== undefined && !deferWindowOpen) {
      bot.currentWindow = window;
      pendingWindow = undefined;
      queueMicrotask(() => bot.emit("windowOpen", window));
    }
  };
  return {
    bot: bot as unknown as Bot,
    inventory,
    initializeInventory: () => {
      Object.defineProperty(bot, "inventory", {
        configurable: true,
        value: inventory,
        writable: true,
      });
    },
    blocks,
    candidates,
    hiddenBlockKeys,
    findBlockSearches,
    setCrosshairRaycastResult: (result) => {
      crosshairRaycastResult = result;
    },
    setPlacementRaycastBlocker: (targetPosition, blockerPosition) => {
      const block =
        blocks.get(key(blockerPosition)) ??
        makeBlock("stone", 1, blockerPosition.floored());
      placementRaycastBlocker = { targetPosition, block };
    },
    setWindow: (window) => {
      pendingWindow = window;
    },
    emitWindowOpen: () => {
      const window = pendingWindow;
      if (window === undefined) throw new Error("No pending window");
      pendingWindow = undefined;
      bot.currentWindow = window;
      bot.emit("windowOpen", window);
    },
    resumeWindowOpen: () => {
      deferWindowOpen = false;
    },
  };
}

function configureFakeChestCraft(
  fake: ReturnType<typeof makeFakeBot>,
  craft: () => Promise<void>,
): void {
  Object.assign(fake.bot.registry.itemsByName, {
    chest: { id: 1, name: "chest" },
  });
  const recipe = {
    result: { id: 1, metadata: null, count: 1 },
    inShape: [],
    outShape: [],
    requiresTable: false,
    ingredients: [],
    delta: [],
  };
  Object.assign(fake.bot, {
    recipesFor: vi.fn(() => [recipe]),
    craft,
  });
}

function addOffAxisStoneCandidates(
  fake: ReturnType<typeof makeFakeBot>,
  count: number,
): void {
  let added = 0;
  for (let z = -5; z >= -14 && added < count; z -= 1) {
    for (let x = -5; x <= 5 && added < count; x += 1) {
      if (Math.abs(x) < 2) continue;
      for (let y = 63; y <= 65 && added < count; y += 1) {
        const point = new Vec3(x, y, z);
        fake.blocks.set(`${x},${y},${z}`, makeBlock("stone", 1, point));
        fake.candidates.push(point);
        added += 1;
      }
    }
  }
  if (added !== count)
    throw new Error(`Only added ${added} of ${count} stone candidates`);
}

function registerFakeZombie(fake: ReturnType<typeof makeFakeBot>): void {
  Object.assign(fake.bot.registry.entitiesByName, {
    zombie: {
      name: "zombie",
      displayName: "Zombie",
      type: "hostile",
      category: "Hostile mobs",
    },
  });
}

function addFakeZombieEntity(
  fake: ReturnType<typeof makeFakeBot>,
  id = 2,
): Entity {
  const zombie = {
    id,
    name: "zombie",
    type: "mob",
    position: new Vec3(0, 64, -2),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    height: 1.95,
    metadata: [],
  } as unknown as Entity;
  (fake.bot.entities as Record<number, Entity>)[id] = zombie;
  return zombie;
}

function addWallWithOpening(fake: ReturnType<typeof makeFakeBot>): Vec3 {
  for (let x = -1; x <= 1; x += 1) {
    for (let y = 64; y <= 66; y += 1) {
      if (x === 0 && y === 65) continue;
      const position = new Vec3(x, y, -4);
      fake.blocks.set(`${x},${y},-4`, makeBlock("oak_planks", 4, position));
      fake.candidates.push(position);
    }
  }
  return new Vec3(0, 65, -4);
}

function beginPendingDig(
  fake: ReturnType<typeof makeFakeBot>,
  estimateMs: number,
  signal?: AbortSignal,
  checks?: FieldActionChecks,
): {
  started: Promise<void>;
  result: Promise<PlayerOperationResult>;
  resolveNative(): void;
  sendServerAirUpdate(): void;
  completeWithServerUpdate(): void;
} {
  const target = new Vec3(0, 64, -2);
  const key = "0,64,-2";
  fake.blocks.set(key, makeBlock("stone", 1, target));
  fake.candidates.push(target);
  Object.assign(fake.bot, { digTime: vi.fn(() => estimateMs) });

  let markStarted!: () => void;
  let resolveDig!: () => void;
  let rejectDig!: (error: Error) => void;
  let actionSettled = false;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const action = new Promise<void>((resolve, reject) => {
    resolveDig = resolve;
    rejectDig = reject;
  });
  vi.mocked(fake.bot.dig).mockImplementationOnce(() => {
    markStarted();
    return action;
  });
  vi.mocked(fake.bot.stopDigging).mockImplementation(() => {
    if (actionSettled) return;
    actionSettled = true;
    rejectDig(new Error("Digging stopped"));
  });

  const body = new MineflayerPlayerBody(() => fake.bot);
  const result = body.execute(
    { kind: "dig", position: { x: 0, y: 64, z: -2 } },
    signal,
    false,
    checks,
  );
  return {
    started,
    result,
    resolveNative: () => {
      if (actionSettled) return;
      fake.blocks.set(key, makeBlock("air", 0, target));
      actionSettled = true;
      resolveDig();
    },
    sendServerAirUpdate: () => {
      fake.blocks.set(key, makeBlock("air", 0, target));
      (fake.bot._client as unknown as EventEmitter).emit("block_change", {
        location: { x: 0, y: 64, z: -2 },
        type: 0,
      });
    },
    completeWithServerUpdate: () => {
      if (!actionSettled) {
        fake.blocks.set(key, makeBlock("air", 0, target));
        (fake.bot._client as unknown as EventEmitter).emit("block_change", {
          location: { x: 0, y: 64, z: -2 },
          type: 0,
        });
        actionSettled = true;
        resolveDig();
      }
    },
  };
}

function preparePlaceFixture(fake: ReturnType<typeof makeFakeBot>): Vec3 {
  const target = new Vec3(0, 64, -2);
  const support = new Vec3(0, 64, -3);
  const supportBlock = makeBlock("stone", 1, support);
  fake.blocks.set("0,64,-3", supportBlock);
  fake.candidates.push(support);
  fake.setCrosshairRaycastResult(supportBlock);
  const inventory = fake.bot.inventory as unknown as {
    slots: (Record<string, unknown> | null)[];
  };
  inventory.slots[36] = {
    type: 4,
    name: "oak_planks",
    count: 1,
    metadata: 0,
    enchants: [],
    nbt: null,
  };
  const registry = fake.bot.registry as unknown as {
    blocksByStateId: Record<number, { name: string }>;
    blocksByName: Record<string, { id: number; name: string }>;
  };
  registry.blocksByStateId[4] = { name: "oak_planks" };
  registry.blocksByName.oak_planks = { id: 4, name: "oak_planks" };
  Object.assign(fake.bot, { equip: vi.fn(async () => undefined) });
  return target;
}

function prepareConsumeFixture(
  fake: ReturnType<typeof makeFakeBot>,
  food = 19,
  itemName = "bread",
): Record<string, unknown> {
  const bread = {
    type: 5,
    name: itemName,
    count: 1,
    metadata: 0,
    durabilityUsed: null,
    maxDurability: null,
    customName: null,
    enchants: [],
    nbt: null,
  };
  const inventory = fake.bot.inventory as unknown as {
    slots: (Record<string, unknown> | null)[];
  };
  inventory.slots[36] = bread;
  fake.bot.food = food;
  const registry = fake.bot.registry as unknown as {
    foodsByName: Record<string, { effectiveQuality: number }>;
  };
  registry.foodsByName[itemName] = { effectiveQuality: 2 };
  Object.assign(fake.bot, {
    equip: vi.fn(async (item: unknown) => {
      Object.assign(fake.bot, { heldItem: item });
    }),
  });
  return bread;
}

function emitEatingCompletion(
  fake: ReturnType<typeof makeFakeBot>,
  entityId = fake.bot.entity.id,
): void {
  const client = fake.bot._client as unknown as EventEmitter;
  client.emit("entity_status", {
    entityId,
    entityStatus: 9,
  });
}

describe("player body", () => {
  it.each([
    ["26.1", "relative"],
    ["26.1", "unchanged"],
    ["1.21.11", "relative"],
    ["1.21.11", "ordinary"],
    ["1.21.11", "unchanged"],
    ["1.21.11", "cancelled"],
    ["1.21.11", "despawned"],
    ["1.21.11", "replaced"],
    ["1.21.11", "unequipped"],
  ] as const)(
    "checks the selected sheep after shearing on %s: %s",
    async (version, mode) => {
      const fake = makeFakeBot();
      const sheep = {
        id: 2,
        uuid: "adult-sheep",
        isValid: true,
        health: 8,
        name: "sheep",
        type: "mob",
        position: new Vec3(0, 64, -2),
        height: 1.3,
        velocity: new Vec3(0, 0, 0),
        metadata: [false, 0] as (boolean | number)[],
      };
      const activate = vi.fn(async () => {
        if (mode === "relative") sheep.metadata[1] = 16;
        if (mode === "replaced") sheep.uuid = "other-sheep";
        if (mode === "despawned") sheep.isValid = false;
        if (mode === "unequipped") Object.assign(fake.bot, { heldItem: null });
      });
      Object.assign(fake.bot.registry.entitiesByName, {
        sheep: { metadataKeys: ["baby", "wool"] },
      });
      setInventorySlotItem(fake, 36, "shears", 1);
      Object.assign(fake.bot, {
        entities: { 1: fake.bot.entity, 2: sheep },
        heldItem: fake.bot.inventory.slots[36],
        activateEntityAt: activate,
        version,
      });
      const interact = vi.fn(() => {
        if (mode === "ordinary") sheep.metadata[1] = 16;
      });
      Object.assign(fake.bot._client, { write: interact });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const result = await body.execute(
        { kind: "use", target: { kind: "entity", entityId: 2 } },
        undefined,
        false,
        {
          confirmFeed: (held) =>
            held === "shears" &&
            (mode !== "cancelled" || !activate.mock.calls.length),
        },
      );
      expect(activate).toHaveBeenCalledWith(
        sheep,
        sheep.position.offset(0, sheep.height * 0.55, 0),
      );
      if (
        version === "1.21.11" &&
        (mode === "ordinary" || mode === "unchanged")
      ) {
        expect(interact).toHaveBeenCalledExactlyOnceWith("use_entity", {
          target: 2,
          mouse: 0,
          sneaking: false,
          hand: 0,
        });
      } else expect(interact).not.toHaveBeenCalled();
      expect(result.status).toBe(
        mode === "relative" || mode === "ordinary"
          ? "successful"
          : "unverified",
      );
      expect(fake.bot.attack).not.toHaveBeenCalled();
    },
  );

  it("exports a single strict operation catalog and rejects malformed variants", () => {
    expect(playerOperationNames).toHaveLength(33);
    expect(Object.keys(playerOperationDescriptions).sort()).toEqual(
      [...playerOperationNames].sort(),
    );
    expect(playerOperationNames).toContain("move_to");
    expect(playerOperationNames).toContain("move_relative");
    expect(playerOperationNames).toContain("look_sweep");
    expect(playerOperationNames).toContain("scan_home");
    expect(playerOperationNames).toContain("window_transfer");
    expect(playerOperationNames).toContain("elytra_fly");
    expect(playerOperationNames).toContain("collect_item");
    expect(playerOperationNames).toContain("follow_owner");
    expect(playerOperationSchema.parse({ kind: "follow_owner" })).toEqual({
      kind: "follow_owner",
    });
    expect(playerOperationSchema.parse({ kind: "look_sweep" })).toEqual({
      kind: "look_sweep",
    });
    expect(playerOperationSchema.parse({ kind: "scan_home" })).toEqual({
      kind: "scan_home",
    });
    expect(
      playerOperationSchema.parse({ kind: "look_sweep", pitchDegrees: -60 }),
    ).toMatchObject({ kind: "look_sweep", pitchDegrees: -60 });
    expect(
      playerOperationSchema.parse({ kind: "look_sweep", pitchDegrees: 60 }),
    ).toMatchObject({ kind: "look_sweep", pitchDegrees: 60 });
    expect(() =>
      playerOperationSchema.parse({ kind: "look_sweep", pitchDegrees: -60.1 }),
    ).toThrow();
    expect(() =>
      playerOperationSchema.parse({ kind: "look_sweep", pitchDegrees: 60.1 }),
    ).toThrow();
    expect(() =>
      playerOperationSchema.parse({
        kind: "dig",
        position: { x: 1, y: 64, z: 2 },
        permission: "allow",
      }),
    ).toThrow();
    expect(() =>
      playerOperationSchema.parse({
        kind: "move_relative",
        offset: { x: 0, y: 0, z: 0 },
      }),
    ).toThrow();
    expect(() =>
      playerOperationSchema.parse({
        kind: "move_relative",
        offset: { x: 1, y: 0, z: 0 },
        range: 1,
      }),
    ).toThrow(/offset must exceed the arrival range/);
    expect(() =>
      playerOperationSchema.parse({
        kind: "move_relative",
        offset: { x: 33, y: 0, z: 0 },
      }),
    ).toThrow();
    expect(() =>
      playerOperationSchema.parse({
        kind: "anvil",
        position: { x: 0, y: 64, z: 0 },
        operation: "rename",
        firstItem: "iron_sword",
      }),
    ).toThrow();
    expect(() =>
      playerOperationSchema.parse({
        kind: "trade",
        entityId: 2,
        tradeIndex: "first",
      }),
    ).toThrow();
    expect(() =>
      playerOperationSchema.parse({
        kind: "use",
        target: { kind: "item", holdTicks: 0 },
      }),
    ).toThrow();
    expect(() =>
      playerOperationSchema.parse({
        kind: "use",
        target: { kind: "item", holdTicks: 201 },
      }),
    ).toThrow();
    expect(
      playerOperationSchema.parse({
        kind: "use",
        target: { kind: "item", holdTicks: 200 },
      }),
    ).toMatchObject({
      kind: "use",
      target: { kind: "item", holdTicks: 200 },
    });
    expect(
      playerOperationSchema.parse({ kind: "collect_item", entityId: 2 }),
    ).toEqual({ kind: "collect_item", entityId: 2 });
    expect(() =>
      playerOperationSchema.parse({ kind: "collect_item", entityId: 0 }),
    ).toThrow();
  });

  it("follows only the configured owner with a dynamic goal and no action deadline", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const owner = {
        id: 7,
        name: "Builder",
        type: "player",
        position: new Vec3(12, 64, -4),
        velocity: new Vec3(0, 0, 0),
        yaw: 0,
        pitch: 0,
        height: 1.8,
        eyeHeight: 1.62,
      } as unknown as Entity;
      const otherPlayer = {
        id: 8,
        name: "Impostor",
        type: "player",
        position: new Vec3(-4, 64, -4),
        velocity: new Vec3(0, 0, 0),
        yaw: 0,
        pitch: 0,
        height: 1.8,
        eyeHeight: 1.62,
      } as unknown as Entity;
      Object.assign(fake.bot, {
        entities: {
          [fake.bot.entity.id]: fake.bot.entity,
          7: owner,
          8: otherPlayer,
        },
        players: {
          Builder: { entity: owner },
          Impostor: { entity: otherPlayer },
        },
      });
      const body = new MineflayerPlayerBody(() => fake.bot, "builder");
      const controller = new AbortController();
      const setGoal = vi.spyOn(fake.bot.pathfinder, "setGoal");
      const lookAt = vi.spyOn(fake.bot, "lookAt");
      const resultPromise = body.execute(
        { kind: "follow_owner" },
        controller.signal,
      );
      let settled = false;
      void resultPromise.then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(61_000);
      expect(settled).toBe(false);
      const followGoal = setGoal.mock.calls.find(
        ([goal]) => goal !== null,
      )?.[0];
      expect(followGoal).toMatchObject({ entity: owner, rangeSq: 9 });
      expect(setGoal).toHaveBeenCalledWith(followGoal, true);
      expect(followGoal).not.toMatchObject({ entity: otherPlayer });
      expect(lookAt).toHaveBeenCalled();

      controller.abort(new Error("owner changed intent"));
      const result = await resultPromise;
      expect(result.status).toBe("interrupted");
      expect(setGoal).toHaveBeenLastCalledWith(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([200, 1600])(
    "waits for delayed server food and inventory updates %i ms after consume resolves",
    async (delay) => {
      vi.useFakeTimers();
      try {
        const fake = makeFakeBot();
        const bread = prepareConsumeFixture(fake);
        const inventory = fake.bot.inventory as unknown as {
          slots: (Record<string, unknown> | null)[];
        };
        Object.assign(fake.bot, {
          consume: vi.fn(async () => {
            setTimeout(() => {
              fake.bot.food = 20;
              inventory.slots[36] = null;
              fake.inventory.emit("updateSlot", 36, bread, null);
            }, delay);
          }),
        });
        const body = new MineflayerPlayerBody(() => fake.bot);

        const resultPromise = body.execute({ kind: "consume", item: "bread" });
        await vi.advanceTimersByTimeAsync(delay + 100);
        const result = await resultPromise;

        expect(result.status).toBe("successful");
        expect(result.before?.self.food).toBe(19);
        expect(result.after?.self.food).toBe(20);
        expect(result.before?.self.inventory).toContainEqual(
          expect.objectContaining({ name: "bread", count: 1 }),
        );
        expect(result.after?.self.inventory).not.toContainEqual(
          expect.objectContaining({ name: "bread" }),
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("prefers ordinary food over rotten flesh when consume item is omitted", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const bread = prepareConsumeFixture(fake);
      const inventory = fake.bot.inventory as unknown as {
        slots: (Record<string, unknown> | null)[];
      };
      const rotten = { ...bread, type: 6, name: "rotten_flesh" };
      inventory.slots[37] = rotten;
      const registry = fake.bot.registry as unknown as {
        foodsByName: Record<string, { effectiveQuality: number }>;
      };
      registry.foodsByName.rotten_flesh = { effectiveQuality: 10.4 };
      const equipped: string[] = [];
      Object.assign(fake.bot, {
        equip: vi.fn(async (item: unknown) => {
          const name = (item as { name: string }).name;
          equipped.push(name);
          Object.assign(fake.bot, { heldItem: item });
        }),
        consume: vi.fn(async () => {
          const name = equipped.at(-1);
          const slot = name === "bread" ? 36 : 37;
          const consumed = inventory.slots[slot];
          setTimeout(() => {
            fake.bot.food = 20;
            inventory.slots[slot] = null;
            fake.inventory.emit("updateSlot", slot, consumed, null);
            emitEatingCompletion(fake);
          }, 200);
        }),
      });
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({ kind: "consume" });
      await vi.advanceTimersByTimeAsync(300);
      const result = await resultPromise;

      expect(result.status).toBe("successful");
      expect(equipped).toEqual(["bread"]);
      expect(result.before?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "rotten_flesh", count: 1 }),
      );
      expect(result.after?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "rotten_flesh", count: 1 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves an explicit rotten flesh consume request", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const rotten = prepareConsumeFixture(fake, 19, "rotten_flesh");
      const inventory = fake.bot.inventory as unknown as {
        slots: (Record<string, unknown> | null)[];
      };
      const equipped: string[] = [];
      Object.assign(fake.bot, {
        equip: vi.fn(async (item: unknown) => {
          equipped.push((item as { name: string }).name);
          Object.assign(fake.bot, { heldItem: item });
        }),
        consume: vi.fn(async () => {
          setTimeout(() => {
            fake.bot.food = 20;
            inventory.slots[36] = null;
            fake.inventory.emit("updateSlot", 36, rotten, null);
            emitEatingCompletion(fake);
          }, 200);
        }),
      });
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "consume",
        item: "rotten_flesh",
      });
      await vi.advanceTimersByTimeAsync(300);
      const result = await resultPromise;

      expect(result.status).toBe("successful");
      expect(equipped).toEqual(["rotten_flesh"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("confirms full-food golden-apple consumption from own eating status and item decrease", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const apple = prepareConsumeFixture(fake, 20, "golden_apple");
      const inventory = fake.bot.inventory as unknown as {
        slots: (Record<string, unknown> | null)[];
      };
      Object.assign(fake.bot, {
        consume: vi.fn(async () => {
          emitEatingCompletion(fake);
          setTimeout(() => {
            inventory.slots[36] = null;
            fake.inventory.emit("updateSlot", 36, apple, null);
          }, 200);
        }),
      });
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "consume",
        item: "golden_apple",
      });
      await vi.advanceTimersByTimeAsync(300);
      const result = await resultPromise;

      expect(result.status).toBe("successful");
      expect(result.before?.self.food).toBe(20);
      expect(result.after?.self.food).toBe(20);
      expect(result.after?.self.inventory).not.toContainEqual(
        expect.objectContaining({ name: "golden_apple" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not treat an inventory decrease without own eating status as confirmed", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const apple = prepareConsumeFixture(fake, 20, "golden_apple");
      const inventory = fake.bot.inventory as unknown as {
        slots: (Record<string, unknown> | null)[];
      };
      Object.assign(fake.bot, {
        consume: vi.fn(async () => {
          setTimeout(() => {
            emitEatingCompletion(fake, fake.bot.entity.id + 1);
            inventory.slots[36] = null;
            fake.inventory.emit("updateSlot", 36, apple, null);
          }, 100);
        }),
      });
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "consume",
        item: "golden_apple",
      });
      await vi.advanceTimersByTimeAsync(2_100);
      const result = await resultPromise;

      expect(result.status).toBe("unverified");
      expect(result.after?.self.inventory).not.toContainEqual(
        expect.objectContaining({ name: "golden_apple" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not confirm own eating status without an item decrease", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      prepareConsumeFixture(fake, 20, "golden_apple");
      Object.assign(fake.bot, {
        consume: vi.fn(async () => emitEatingCompletion(fake)),
      });
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "consume",
        item: "golden_apple",
      });
      await vi.advanceTimersByTimeAsync(2_100);
      const result = await resultPromise;

      expect(result.status).toBe("unverified");
      expect(result.after?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "golden_apple", count: 1 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores eating status after the consume operation changes life", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const apple = prepareConsumeFixture(fake, 20, "golden_apple");
      const inventory = fake.bot.inventory as unknown as {
        slots: (Record<string, unknown> | null)[];
      };
      Object.assign(fake.bot, {
        consume: vi.fn(async () => {
          fake.bot.emit("spawn");
          emitEatingCompletion(fake);
          inventory.slots[36] = null;
          fake.inventory.emit("updateSlot", 36, apple, null);
        }),
      });
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "consume",
        item: "golden_apple",
      });
      await vi.advanceTimersByTimeAsync(2_100);
      const result = await resultPromise;

      expect(result.status).toBe("unverified");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a consume without observed state changes unverified", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      prepareConsumeFixture(fake);
      Object.assign(fake.bot, { consume: vi.fn(async () => undefined) });
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({ kind: "consume", item: "bread" });
      await vi.advanceTimersByTimeAsync(2_100);
      const result = await resultPromise;

      expect(result.status).toBe("unverified");
      expect(result.before?.self.food).toBe(19);
      expect(result.after?.self.food).toBe(19);
      expect(result.before?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "bread", count: 1 }),
      );
      expect(result.after?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "bread", count: 1 }),
      );
      expect(
        (fake.bot._client as unknown as EventEmitter).listenerCount(
          "entity_status",
        ),
      ).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["equip", "consume"])(
    "only detaches the pending meal acknowledgement on abort during %s",
    async (phase) => {
      vi.useFakeTimers();
      try {
        const fake = makeFakeBot();
        const bread = prepareConsumeFixture(fake);
        const body = new MineflayerPlayerBody(() => fake.bot);
        const controller = new AbortController();
        let finish!: () => void;
        let cancel!: (error: Error) => void;
        const pending = new Promise<void>((resolve, reject) => {
          finish = resolve;
          cancel = reject;
        });
        const consume = vi.fn(() => pending);
        if (phase === "equip")
          Object.assign(fake.bot, { equip: () => pending });
        Object.assign(fake.bot, { consume });
        const meal = body.execute(
          { kind: "consume", item: "bread" },
          controller.signal,
        );
        await vi.advanceTimersByTimeAsync(100);
        controller.abort();
        await vi.advanceTimersByTimeAsync(2100);
        const result = await meal;
        expect(result.status).toBe("interrupted");
        expect(result.after?.self.food).toBe(19);
        expect(fake.bot.deactivateItem).toHaveBeenCalled();
        expect(result.recoveryRequired).toBe(phase === "equip");
        if (phase === "equip") {
          expect(consume).not.toHaveBeenCalled();
          await expect(body.execute({ kind: "consume" })).rejects.toThrow(
            /still settling/,
          );
          finish();
        } else {
          expect(consume).toHaveBeenCalledTimes(1);
          expect(
            Date.parse(result.completedAt) - Date.parse(result.startedAt),
          ).toBeLessThan(200);
          consume.mockImplementationOnce(async () => {
            fake.bot.food = 20;
            const inventory = fake.bot.inventory as unknown as {
              slots: unknown[];
            };
            inventory.slots[36] = null;
            fake.inventory.emit("updateSlot", 36, bread, null);
          });
          const next = body.execute({ kind: "consume" });
          cancel(new Error("previous meal cancelled"));
          await vi.advanceTimersByTimeAsync(100);
          expect((await next).status).toBe("successful");
        }
        await vi.advanceTimersByTimeAsync(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["equip", "eating"])(
    "interrupts only the current meal on uncovered contact during %s",
    async (phase) => {
      vi.useFakeTimers();
      try {
        const fake = makeFakeBot();
        prepareConsumeFixture(fake);
        registerFakeZombie(fake);
        const mob = addFakeZombieEntity(fake);
        Object.assign(mob, { health: 20 });
        mob.position.set(0, 64, 2);
        const body = new MineflayerPlayerBody(() => fake.bot);
        const controller = new AbortController();
        const interrupt = vi.fn(() => controller.abort());
        const consume = vi.fn(() => new Promise<void>(() => undefined));
        Object.assign(fake.bot, { consume });
        const ray = vi.spyOn(fake.bot.world, "raycast");
        if (phase === "eating")
          ray.mockReturnValue(
            {} as NonNullable<ReturnType<typeof fake.bot.world.raycast>>,
          );
        const meal = body.execute(
          { kind: "consume", item: "bread" },
          controller.signal,
          true,
          {
            watchMeal: {
              accept: (name, d) => name === "zombie" && d < 5,
              interrupt,
            },
          },
        );
        await vi.advanceTimersByTimeAsync(100);
        if (phase === "eating") {
          fake.bot.emit("physicsTick");
          expect(interrupt).not.toHaveBeenCalled();
          ray.mockRestore();
          fake.bot.emit("physicsTick");
        }
        await vi.advanceTimersByTimeAsync(200);
        const result = await meal;
        expect(result.status).toBe("interrupted");
        expect(result.recoveryRequired).toBe(false);
        expect(consume).toHaveBeenCalledTimes(phase === "equip" ? 0 : 1);
        fake.bot.emit("physicsTick");
        expect(interrupt).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("lets stop interrupt consume confirmation", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      prepareConsumeFixture(fake);
      Object.assign(fake.bot, { consume: vi.fn(async () => undefined) });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const resultPromise = body.execute({ kind: "consume", item: "bread" });
      setTimeout(() => {
        void body.stop();
      }, 100);

      await vi.advanceTimersByTimeAsync(200);
      const result = await resultPromise;

      expect(result.status).toBe("interrupted");
      expect(result.before?.self.food).toBe(19);
      expect(result.after?.self.food).toBe(19);
      expect(result.after?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "bread", count: 1 }),
      );
      expect(
        (fake.bot._client as unknown as EventEmitter).listenerCount(
          "entity_status",
        ),
      ).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["farmland", 63.9375, 64],
    ["dirt_path", 63.9375, 64],
    ["air", 63.9375, 63],
    ["air", 62, 62],
  ] as const)(
    "routes a grounded pickup on %s at %f to the walkable cell",
    async (name, y, expected) => {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot, 2, new Vec3(0.4, y, -3.5), {
        name: "wheat",
        count: 1,
      });
      addHomeBlock(fake, name, item.position);
      const body = new MineflayerPlayerBody(() => fake.bot);
      const go = vi
        .spyOn(fake.bot.pathfinder, "goto")
        .mockImplementation(async () => {
          emitItemPickup(fake, item);
          removeItemEntity(fake.bot, item.id);
        });
      const result = await body.execute({ kind: "collect_item", entityId: 2 });
      expect(go.mock.calls[0]?.[0]).toMatchObject({ x: 0, y: expected, z: -4 });
      expect(result.itemCollectionOutcome).toBe("collected");
    },
  );

  it("brakes a pickup before the next physics step only for the selected item", async () => {
    const fake = makeFakeBot();
    const item = addItemEntity(fake.bot, 2, new Vec3(0.5, 64, -3.5));
    const other = addItemEntity(fake.bot, 3, new Vec3(1, 64, -3.5), {
      name: "wheat",
      count: 1,
    });
    const body = new MineflayerPlayerBody(() => fake.bot);
    const stop = vi.spyOn(fake.bot.pathfinder, "setGoal");
    const brake = vi.spyOn(fake.bot, "clearControlStates");
    const pickups: PlayerBodyEvent[] = [];
    body.onEvent((event) => {
      if (event.type === "passive_pickup") pickups.push(event);
    });
    const stopped: boolean[] = [];
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(async () => {
      stop.mockClear();
      brake.mockClear();
      emitItemPickup(fake, other);
      stopped.push(!!(stop.mock.calls.length || brake.mock.calls.length));
      emitItemPickup(fake, item);
      stopped.push(
        stop.mock.calls.some(([goal]) => goal === null) &&
          brake.mock.calls.length > 0,
      );
      removeItemEntity(fake.bot, item.id);
      throw Error("Goal was changed");
    });
    const result = await body.execute({ kind: "collect_item", entityId: 2 });
    expect(stopped).toEqual([false, true]);
    expect(pickups).toHaveLength(0);
    expect(result.status).toBe("successful");
    expect(result.itemCollectionOutcome).toBe("collected");
  });

  it("interrupts a pickup approaching an unscreened creeper but permits a clear path", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot(),
        bot = fake.bot;
      const item = addItemEntity(bot, 2, new Vec3(0.25, 65.5, -5.5));
      registerFakeZombie(fake);
      Object.assign(bot.registry.entitiesByName, {
        creeper: { name: "creeper", type: "hostile", category: "Hostile mobs" },
      });
      const mob = addFakeZombieEntity(fake, 3);
      Object.assign(mob, { name: "creeper" });
      mob.position.set(0, 64, 7);
      const body = new MineflayerPlayerBody(() => bot);
      const controller = new AbortController();
      const interrupt = vi.fn(() => controller.abort());
      let finish!: () => void;
      vi.spyOn(bot.pathfinder, "goto").mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            finish = done;
          }),
      );
      const run = body.execute(
        { kind: "collect_item", entityId: item.id },
        controller.signal,
        true,
        {
          travelContact: (_, name) => name === "creeper",
          onTravelThreat: interrupt,
        },
      );
      await vi.advanceTimersByTimeAsync(300);
      expect(interrupt).not.toHaveBeenCalled();
      mob.position.set(0, 64, -7);
      await vi.advanceTimersByTimeAsync(300);
      const seen = interrupt.mock.calls.length;
      controller.abort();
      finish();
      await vi.advanceTimersByTimeAsync(300);
      await run;
      expect(seen).toBe(1);
      expect(interrupt).toHaveBeenCalledWith(mob.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows a currently visible item entity and confirms pickup by entity ID", async () => {
    const fake = makeFakeBot();
    const item = addItemEntity(fake.bot, 2, new Vec3(0.25, 65.5, -5.5));
    const body = new MineflayerPlayerBody(() => fake.bot);
    const goto = vi.spyOn(fake.bot.pathfinder, "goto");
    goto.mockImplementation(async () => {
      fake.bot.entity.position = new Vec3(0, 65, -6);
      emitItemPickup(fake, item);
      removeItemEntity(fake.bot, item.id);
    });

    const result = await body.execute({ kind: "collect_item", entityId: 2 });

    expect(result.status).toBe("successful");
    expect(result.itemCollectionOutcome).toBe("collected");
    expect(result.observedEffect).toEqual({
      type: "item_collected",
      entityId: 2,
    });
    expect(goto).toHaveBeenCalledTimes(1);
    expect(goto.mock.calls[0]?.[0]).toMatchObject({
      x: 0,
      y: 65,
      z: -6,
      rangeSq: 1,
    });
    expect(result.after?.perception.entities).not.toContain(
      expect.objectContaining({ id: 2 }),
    );
  });

  it("collects a client-received item behind the player without turning to see it", async () => {
    const fake = makeFakeBot();
    const item = addItemEntity(fake.bot, 2, new Vec3(0, 64, 5));
    const initialObservation = observePlayerBody(fake.bot, undefined);
    expect(initialObservation.perception.entities).not.toContain(
      expect.objectContaining({ id: item.id }),
    );
    expect(
      initialObservation.perception.nearbyDroppedItems?.entities,
    ).toContainEqual(expect.objectContaining({ id: item.id }));

    const body = new MineflayerPlayerBody(() => fake.bot);
    const goto = vi
      .spyOn(fake.bot.pathfinder, "goto")
      .mockImplementation(async () => {
        fake.bot.entity.position = new Vec3(0, 64, 4);
        emitItemPickup(fake, item);
        removeItemEntity(fake.bot, item.id);
      });
    const lookAt = vi.spyOn(fake.bot, "lookAt");

    const result = await body.execute({ kind: "collect_item", entityId: 2 });

    expect(result.status).toBe("successful");
    expect(result.observedEffect).toEqual({
      type: "item_collected",
      entityId: item.id,
    });
    expect(result.before?.perception.entities).not.toContain(
      expect.objectContaining({ id: item.id }),
    );
    expect(
      result.before?.perception.nearbyDroppedItems?.entities,
    ).toContainEqual(expect.objectContaining({ id: item.id }));
    expect(goto).toHaveBeenCalledTimes(1);
    expect(lookAt).not.toHaveBeenCalled();
  });

  it("waits briefly for the matching inventory count after a pickup event", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot, 2, undefined, {
        name: "emerald",
        count: 2,
      });
      addItemToInventory(fake, "emerald", 3);
      const body = new MineflayerPlayerBody(() => fake.bot);
      vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(async () => {
        emitItemPickup(fake, item, false);
        removeItemEntity(fake.bot, item.id);
        setTimeout(() => addItemToInventory(fake, "emerald", 2), 300);
      });

      const resultPromise = body.execute({ kind: "collect_item", entityId: 2 });
      await vi.advanceTimersByTimeAsync(500);
      const result = await resultPromise;

      expect(result.status).toBe("successful");
      expect(result.before?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "emerald", count: 3 }),
      );
      expect(result.after?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "emerald", count: 5 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a matching pickup event unverified when inventory does not increase", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot);
      const body = new MineflayerPlayerBody(() => fake.bot);
      vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(async () => {
        emitItemPickup(fake, item, false);
        removeItemEntity(fake.bot, item.id);
      });

      const resultPromise = body.execute({ kind: "collect_item", entityId: 2 });
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await resultPromise;

      expect(result.status).toBe("unverified");
      expect(result.itemCollectionOutcome).toBe("collected");
      expect(result.detail).toContain("inventory increase was not confirmed");
      expect(result.observedEffect).toBeUndefined();
      expect(result.after?.self.inventory).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not count another item increase as proof of the requested pickup", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot, 2, undefined, {
        name: "emerald",
        count: 1,
      });
      const body = new MineflayerPlayerBody(() => fake.bot);
      vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(async () => {
        emitItemPickup(fake, item, false);
        addItemToInventory(fake, "coal", 1);
        removeItemEntity(fake.bot, item.id);
      });

      const resultPromise = body.execute({ kind: "collect_item", entityId: 2 });
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await resultPromise;

      expect(result.status).toBe("unverified");
      expect(result.itemCollectionOutcome).toBe("collected");
      expect(result.detail).toContain("inventory increase was not confirmed");
      expect(result.observedEffect).toBeUndefined();
      expect(result.after?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "coal", count: 1 }),
      );
      expect(result.after?.self.inventory).not.toContainEqual(
        expect.objectContaining({ name: "emerald" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not confirm a pickup effect when the collected item's name is unknown", async () => {
    const fake = makeFakeBot();
    const item = addItemEntity(fake.bot, 2, undefined, null);
    const body = new MineflayerPlayerBody(() => fake.bot);
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(async () => {
      emitItemPickup(fake, item, false);
      addItemToInventory(fake, "coal", 1);
      removeItemEntity(fake.bot, item.id);
    });

    const result = await body.execute({ kind: "collect_item", entityId: 2 });

    expect(result.status).toBe("unverified");
    expect(result.itemCollectionOutcome).toBe("collected");
    expect(result.detail).toContain("inventory increase was not confirmed");
    expect(result.observedEffect).toBeUndefined();
    expect(result.after?.self.inventory).toContainEqual(
      expect.objectContaining({ name: "coal", count: 1 }),
    );
  });

  it("does not pursue an item ID the client has not received", async () => {
    const fake = makeFakeBot();
    const item = addItemEntity(fake.bot, 2);
    removeItemEntity(fake.bot, item.id);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const goto = vi.spyOn(fake.bot.pathfinder, "goto");

    const result = await body.execute({ kind: "collect_item", entityId: 2 });

    expect(result.status).toBe("failed");
    expect(result.itemCollectionOutcome).toBe("entity_removed");
    expect(result.observedEffect).toBeUndefined();
    expect(goto).not.toHaveBeenCalled();
  });

  it("continues tracking a received item after it leaves the view cone", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot, 2);
      const body = new MineflayerPlayerBody(() => fake.bot);
      const goto = vi
        .spyOn(fake.bot.pathfinder, "goto")
        .mockImplementationOnce(() => {
          fake.bot.entity.yaw = Math.PI / 2;
          const observation = observePlayerBody(fake.bot, undefined);
          expect(observation.perception.entities).not.toContain(
            expect.objectContaining({ id: item.id }),
          );
          expect(
            observation.perception.nearbyDroppedItems?.entities,
          ).toContainEqual(expect.objectContaining({ id: item.id }));
          return new Promise<void>((resolve) => {
            setTimeout(() => {
              fake.bot.entity.position = new Vec3(0, 64, -4);
              emitItemPickup(fake, item);
              removeItemEntity(fake.bot, item.id);
              resolve();
            }, 500);
          });
        });
      const resultPromise = body.execute({ kind: "collect_item", entityId: 2 });
      await vi.advanceTimersByTimeAsync(800);
      const result = await resultPromise;

      expect(result.status).toBe("successful");
      expect(result.itemCollectionOutcome).toBe("collected");
      expect(goto).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a visible non-item entity even when its Mineflayer type is other", async () => {
    const fake = makeFakeBot();
    const entity = addItemEntity(fake.bot);
    entity.name = "zombie";
    const body = new MineflayerPlayerBody(() => fake.bot);
    const goto = vi.spyOn(fake.bot.pathfinder, "goto");

    const result = await body.execute({ kind: "collect_item", entityId: 2 });

    expect(result.status).toBe("failed");
    expect(result.itemCollectionOutcome).toBe("invalid_target");
    expect(goto).not.toHaveBeenCalled();
  });

  it("updates pursuit from a newly observed item position", async () => {
    const fake = makeFakeBot();
    const item = addItemEntity(fake.bot);
    const body = new MineflayerPlayerBody(() => fake.bot);
    let cancelFirstPath: (() => void) | undefined;
    const followPositions: { x: number; y: number; z: number }[] = [];
    const goto = vi.spyOn(fake.bot.pathfinder, "goto");
    goto
      .mockImplementationOnce(() => {
        followPositions.push({
          x: item.position.x,
          y: item.position.y,
          z: item.position.z,
        });
        return new Promise<void>((_resolve, reject) => {
          cancelFirstPath = () => reject(new Error("Goal changed"));
          item.position = new Vec3(0, 64, -7);
        });
      })
      .mockImplementationOnce(async () => {
        followPositions.push({
          x: item.position.x,
          y: item.position.y,
          z: item.position.z,
        });
        emitItemPickup(fake, item);
        removeItemEntity(fake.bot, item.id);
      });
    const setGoal = vi.spyOn(fake.bot.pathfinder, "setGoal");
    setGoal.mockImplementation((goal) => {
      if (goal === null) cancelFirstPath?.();
    });

    const result = await body.execute({ kind: "collect_item", entityId: 2 });

    expect(result.status).toBe("successful");
    expect(result.itemCollectionOutcome).toBe("collected");
    expect(followPositions).toEqual([
      { x: 0, y: 64, z: -5 },
      { x: 0, y: 64, z: -7 },
    ]);
  });

  it("does not report success from path arrival without an observed pickup", async () => {
    const fake = makeFakeBot();
    addItemEntity(fake.bot);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const controller = new AbortController();
    const goto = vi.spyOn(fake.bot.pathfinder, "goto");
    goto.mockResolvedValue(undefined);
    const abortTimer = setTimeout(
      () => controller.abort(new Error("test stop")),
      10,
    );

    const result = await body.execute(
      { kind: "collect_item", entityId: 2 },
      controller.signal,
    );
    clearTimeout(abortTimer);

    expect(result.status).toBe("interrupted");
    expect(result.itemCollectionOutcome).toBeUndefined();
    expect(result.observedEffect).toBeUndefined();
    expect(goto).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "bounds waiting inside the pickup radius and verifies pickup independently (%s)",
    async (pickup) => {
      vi.useFakeTimers();
      try {
        const fake = makeFakeBot();
        fake.bot.entity.position = new Vec3(0.5, 64, 0.5);
        const item = addItemEntity(fake.bot, 2, new Vec3(0.5, 64, -0.72));
        await fake.bot.lookAt(item.position);
        const go = vi
          .spyOn(fake.bot.pathfinder, "goto")
          .mockImplementation(async () => {
            if (pickup) {
              emitItemPickup(fake, item);
              removeItemEntity(fake.bot, item.id);
            }
          });
        const pending = new MineflayerPlayerBody(() => fake.bot).execute({
          kind: "collect_item",
          entityId: 2,
        });
        await vi.advanceTimersByTimeAsync(2200);
        expect(go).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(4200);
        expect(go).toHaveBeenCalledTimes(1);
        expect(go.mock.calls[0]?.[0]).toMatchObject({ rangeSq: 0 });
        expect((await pending).itemCollectionOutcome).toBe(
          pickup ? "collected" : "pickup_out_of_range",
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("closes the last horizontal gap to a dropped ingredient after the adjacent goal failed to collect", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot, 2, new Vec3(0.5, 64, -5.9));
      const body = new MineflayerPlayerBody(() => fake.bot);
      const goto = vi.spyOn(fake.bot.pathfinder, "goto");
      goto
        .mockImplementationOnce(async () => {
          fake.bot.entity.position = new Vec3(0.5, 64, -4.5);
          await fake.bot.lookAt(item.position);
        })
        .mockImplementationOnce(async () => {
          fake.bot.entity.position = new Vec3(0.5, 64, -5.5);
          emitItemPickup(fake, item);
          removeItemEntity(fake.bot, item.id);
        });
      const pending = body.execute({ kind: "collect_item", entityId: 2 });
      await vi.advanceTimersByTimeAsync(3000);
      expect((await pending).itemCollectionOutcome).toBe("collected");
      expect(goto.mock.calls[1]?.[0]).toMatchObject({ rangeSq: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
  it.each(["dirt", "water", "air"])(
    "only nudges toward the gap below a trunk with dry support (%s)",
    async (floor) => {
      vi.useFakeTimers();
      try {
        const fake = makeFakeBot();
        const { bot } = fake;
        bot.entity.position = new Vec3(0.52, 64, -4.33);
        bot.entity.onGround = true;
        addHomeBlock(fake, "grass_block", new Vec3(0, 63, -5));
        addHomeBlock(fake, floor, new Vec3(0, 63, -6));
        addHomeBlock(fake, "birch_log", new Vec3(0, 65, -6));
        const item = addItemEntity(bot, 2, new Vec3(0.19, 64, -5.88), {
          name: "birch_log",
          count: 1,
        });
        await bot.lookAt(item.position);
        vi.spyOn(bot.pathfinder, "goto").mockResolvedValue(undefined);
        const control = vi
          .spyOn(bot, "setControlState")
          .mockImplementation((key, down) => {
            if (down && key === "forward") {
              emitItemPickup(fake, item);
              removeItemEntity(bot, item.id);
            }
          });
        const body = new MineflayerPlayerBody(() => bot);
        const pending = body.execute({ kind: "collect_item", entityId: 2 });
        await vi.advanceTimersByTimeAsync(6000);
        const result = await pending;
        if (floor === "dirt") {
          expect(result.itemCollectionOutcome).toBe("collected");
          expect(control).toHaveBeenCalledWith("forward", true);
          expect(control).toHaveBeenCalledWith("forward", false);
        } else {
          expect(control).not.toHaveBeenCalledWith(expect.anything(), true);
          expect(result.itemCollectionOutcome).toBe("pickup_out_of_range");
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("returns a bounded out-of-range result when a nearby goal is reached without pickup", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot, 2, new Vec3(0.99, 64.99, -5.01));
      await fake.bot.lookAt(item.position);
      const body = new MineflayerPlayerBody(() => fake.bot);
      const goto = vi.spyOn(fake.bot.pathfinder, "goto");
      goto.mockImplementation(async () => {
        fake.bot.entity.position = new Vec3(1, 64, -6);
        await fake.bot.lookAt(item.position);
      });

      const resultPromise = body.execute({ kind: "collect_item", entityId: 2 });
      await vi.advanceTimersByTimeAsync(2_500);
      const result = await resultPromise;

      expect(result.status).toBe("failed");
      expect(result.itemCollectionOutcome).toBe("pickup_out_of_range");
      expect(result.observedEffect).toBeUndefined();
      expect(goto).toHaveBeenCalledTimes(1);
      expect(goto.mock.calls[0]?.[0]).toMatchObject({
        x: 0,
        y: 64,
        z: -6,
        rangeSq: 1,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-aims once at the last observed item point after leaving detection range", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot);
      const body = new MineflayerPlayerBody(() => fake.bot);
      let cancelFirstPath: (() => void) | undefined;
      let physicsTickSent = false;
      fake.bot.on("physicsTick", () => {
        physicsTickSent = true;
      });
      const goto = vi
        .spyOn(fake.bot.pathfinder, "goto")
        .mockImplementationOnce(
          () =>
            new Promise<void>((_resolve, reject) => {
              cancelFirstPath = () => reject(new Error("Path stopped"));
              item.position = new Vec3(0, 64, -65);
            }),
        )
        .mockImplementationOnce(async () => {
          expect(physicsTickSent).toBe(true);
          fake.bot.entity.position = new Vec3(0, 64, -4.5);
          emitItemPickup(fake, item);
          removeItemEntity(fake.bot, item.id);
        });
      vi.spyOn(fake.bot.pathfinder, "setGoal").mockImplementation((goal) => {
        if (goal === null) cancelFirstPath?.();
      });
      const lookAt = vi
        .spyOn(fake.bot, "lookAt")
        .mockImplementation(async () => {
          item.position = new Vec3(0, 64, -5);
          (fake.bot as unknown as EventEmitter).emit("physicsTick");
        });

      const resultPromise = body.execute({ kind: "collect_item", entityId: 2 });
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await resultPromise;

      expect(result.status).toBe("successful");
      expect(result.itemCollectionOutcome).toBe("collected");
      expect(result.observedEffect).toEqual({
        type: "item_collected",
        entityId: 2,
      });
      expect(goto).toHaveBeenCalledTimes(2);
      expect(lookAt).toHaveBeenCalledTimes(1);
      expect(lookAt).toHaveBeenCalledWith(
        new Vec3(0, 64 + item.height * 0.55, -5),
        true,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops pursuit when the item leaves client range without exposing its distant position", async () => {
    const fake = makeFakeBot();
    const item = addItemEntity(fake.bot);
    const body = new MineflayerPlayerBody(() => fake.bot);
    let cancelPath: (() => void) | undefined;
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          cancelPath = () => reject(new Error("Path stopped"));
          item.position = new Vec3(0, 64, -65);
        }),
    );
    vi.spyOn(fake.bot.pathfinder, "setGoal").mockImplementation((goal) => {
      if (goal === null) cancelPath?.();
    });
    const lookAt = vi.spyOn(fake.bot, "lookAt");

    const result = await body.execute({ kind: "collect_item", entityId: 2 });

    expect(result.status).toBe("failed");
    expect(result.itemCollectionOutcome).toBe("target_unobservable");
    expect(result.after?.perception.entities).not.toContain(
      expect.objectContaining({ id: 2 }),
    );
    expect(result.detail).toContain(
      "did not return to the current client observation",
    );
    expect(result.observedEffect).toBeUndefined();
    expect(lookAt).toHaveBeenCalledTimes(1);
    expect(lookAt).toHaveBeenCalledWith(
      new Vec3(0, 64 + item.height * 0.55, -5),
      true,
    );
  });

  it("stops item pursuit when the owner cancels the operation", async () => {
    const fake = makeFakeBot();
    addItemEntity(fake.bot);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const controller = new AbortController();
    let cancelPath: (() => void) | undefined;
    const goto = vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          cancelPath = () => reject(new Error("Path stopped"));
          fake.bot.entity.yaw = Math.PI / 2;
        }),
    );
    vi.spyOn(fake.bot.pathfinder, "setGoal").mockImplementation((goal) => {
      if (goal === null) cancelPath?.();
    });
    const resultPromise = body.execute(
      { kind: "collect_item", entityId: 2 },
      controller.signal,
    );

    await vi.waitFor(() => expect(goto).toHaveBeenCalledTimes(1));
    controller.abort(new Error("Owner stopped collection"));
    const result = await resultPromise;

    expect(result.status).toBe("interrupted");
    expect(result.observedEffect).toBeUndefined();
    expect(goto).toHaveBeenCalledTimes(1);
    expect(fake.bot.listenerCount("physicsTick")).toBe(0);
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it("aborts the received-range wait without starting an item path", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      addItemEntity(fake.bot, 2, new Vec3(0, 64, -65));
      fake.bot.entity.yaw = Math.PI / 2;
      const body = new MineflayerPlayerBody(() => fake.bot);
      const controller = new AbortController();
      const goto = vi.spyOn(fake.bot.pathfinder, "goto");
      const resultPromise = body.execute(
        { kind: "collect_item", entityId: 2 },
        controller.signal,
      );
      setTimeout(() => controller.abort(new Error("test stop")), 300);

      await vi.advanceTimersByTimeAsync(300);
      const result = await resultPromise;

      expect(result.status).toBe("interrupted");
      expect(result.itemCollectionOutcome).toBeUndefined();
      expect(goto).not.toHaveBeenCalled();
      expect(pathUpdateListenerCount(fake.bot)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("distinguishes a removed target from a path failure", async () => {
    const disappeared = makeFakeBot();
    const removedItem = addItemEntity(disappeared.bot);
    let cancelRemovedPath: (() => void) | undefined;
    vi.spyOn(disappeared.bot.pathfinder, "goto").mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          cancelRemovedPath = () => reject(new Error("Path stopped"));
          removeItemEntity(disappeared.bot, removedItem.id);
        }),
    );
    vi.spyOn(disappeared.bot.pathfinder, "setGoal").mockImplementation(
      (goal) => {
        if (goal === null) cancelRemovedPath?.();
      },
    );

    const removedResult = await new MineflayerPlayerBody(
      () => disappeared.bot,
    ).execute({ kind: "collect_item", entityId: 2 });

    expect(removedResult.status).toBe("failed");
    expect(removedResult.itemCollectionOutcome).toBe("entity_removed");
    expect(disappeared.bot.lookAt).not.toHaveBeenCalled();

    const noPath = makeFakeBot();
    addItemEntity(noPath.bot);
    vi.spyOn(noPath.bot.pathfinder, "goto").mockRejectedValueOnce(
      new Error("No path to the goal"),
    );

    const pathResult = await new MineflayerPlayerBody(() => noPath.bot).execute(
      {
        kind: "collect_item",
        entityId: 2,
      },
    );

    expect(pathResult.status).toBe("failed");
    expect(pathResult.itemCollectionOutcome).toBe("path_failed");
    expect(pathResult.itemCollectionPathFailureReason).toBe("goto_rejected");
    expect(pathResult.observedEffect).toBeUndefined();
  });

  it.each([
    { pathStatus: "noPath", expectedReason: "no_path" },
    { pathStatus: "timeout", expectedReason: "path_timeout" },
  ])(
    "preserves the fixed pathfinder status reason for $pathStatus",
    async ({ pathStatus, expectedReason }) => {
      const fake = makeFakeBot();
      addItemEntity(fake.bot);
      const eventEmitter = fake.bot as unknown as EventEmitter;
      let cancelPath: (() => void) | undefined;
      vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(
        () =>
          new Promise<void>((_resolve, reject) => {
            cancelPath = () => reject(new Error("Path stopped"));
            queueMicrotask(() =>
              eventEmitter.emit("path_update", {
                status: pathStatus,
                path: [],
              }),
            );
          }),
      );
      vi.spyOn(fake.bot.pathfinder, "setGoal").mockImplementation((goal) => {
        if (goal === null) cancelPath?.();
      });

      const result = await new MineflayerPlayerBody(() => fake.bot).execute({
        kind: "collect_item",
        entityId: 2,
      });

      expect(result.itemCollectionOutcome).toBe("path_failed");
      expect(result.itemCollectionPathFailureReason).toBe(expectedReason);
    },
  );

  it("classifies untyped pathfinder rejections without exposing their message", async () => {
    const fake = makeFakeBot();
    addItemEntity(fake.bot);
    vi.spyOn(fake.bot.pathfinder, "goto").mockRejectedValueOnce(
      "opaque rejection",
    );

    const result = await new MineflayerPlayerBody(() => fake.bot).execute({
      kind: "collect_item",
      entityId: 2,
    });

    expect(result.itemCollectionOutcome).toBe("path_failed");
    expect(result.itemCollectionPathFailureReason).toBe("unknown");
    expect(result.detail).not.toContain("opaque rejection");
  });

  it("stops collection pathfinding when the operation is aborted", async () => {
    const fake = makeFakeBot();
    addItemEntity(fake.bot);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const controller = new AbortController();
    let cancelPath: (() => void) | undefined;
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          cancelPath = () => reject(new Error("Path stopped"));
        }),
    );
    const setGoal = vi.spyOn(fake.bot.pathfinder, "setGoal");
    setGoal.mockImplementation((goal) => {
      if (goal === null) cancelPath?.();
    });
    setTimeout(() => controller.abort(new Error("test stop")), 10);

    const result = await body.execute(
      { kind: "collect_item", entityId: 2 },
      controller.signal,
    );

    expect(result.status).toBe("interrupted");
    expect(result.recoveryRequired).toBe(false);
    expect(setGoal).toHaveBeenCalledWith(null);
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it("physically sweeps bounded views and reports blocks found only after turning", async () => {
    const fake = makeFakeBot();
    const eastBlock = new Vec3(3, 64, 0);
    fake.blocks.set("3,64,0", makeBlock("blue_wool", 3, eastBlock));
    fake.candidates.push(eastBlock);
    const before = observePlayerBody(fake.bot, "owner");
    expect(before.perception.blocks.map(({ name }) => name)).not.toContain(
      "blue_wool",
    );

    const body = new MineflayerPlayerBody(() => fake.bot);
    const result = await body.execute({ kind: "look_sweep" });
    const sweep = result.lookSweep;

    expect(result.status).toBe("successful");
    expect(fake.bot.lookAt).toHaveBeenCalledTimes(8);
    expect(sweep?.complete).toBe(true);
    expect(sweep?.current.visibleBlocks.map(({ name }) => name)).not.toContain(
      "blue_wool",
    );
    expect(
      sweep?.directions.some(({ visibleBlocks }) =>
        visibleBlocks.some(({ name }) => name === "blue_wool"),
      ),
    ).toBe(true);
    expect(sweep?.directions).toHaveLength(8);
    expect(sweep?.directions.map(({ pitchDegrees }) => pitchDegrees)).toEqual(
      Array(8).fill(-25),
    );
    expect(sweep?.worldAbsenceEstablished).toBe(false);
    const allViews = [sweep?.current, ...(sweep?.directions ?? [])].filter(
      (view) => view !== undefined,
    );
    expect(allViews.every((view) => view.visibleBlocks.length <= 8)).toBe(true);
    expect(allViews.every((view) => view.visibleEntities.length <= 2)).toBe(
      true,
    );
    expect(
      allViews.reduce((total, view) => total + view.visibleBlocks.length, 0),
    ).toBeLessThanOrEqual(72);
    expect(
      allViews.reduce((total, view) => total + view.visibleEntities.length, 0),
    ).toBeLessThanOrEqual(18);
  });

  it("scans loaded bed-head HOME POIs and verifies only flat wooden door boundaries", async () => {
    const fake = makeFakeBot();
    addFlatHomeWithTwoWoodenDoors(fake);
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({ kind: "scan_home" });

    expect(result.status).toBe("successful");
    expect(result.homePoiScan).toMatchObject({
      source: "loaded_home_poi_scan",
      dimension: "overworld",
      radius: 128,
      coverage: "loaded_blocks_only",
      candidateLimit: 8,
      candidateSearchMayBeTruncated: false,
      worldAbsenceEstablished: false,
      homes: [
        {
          bedName: "white_bed",
          bedHead: { x: 0, y: 64, z: 0 },
          doorRelationStatus: "verified",
          doorRelationReason: "verified_flat_room_boundary",
          connectedRoomCellCount: 7,
          roomSearchTruncated: false,
          doorSearchMayBeTruncated: false,
        },
      ],
    });
    const doors = result.homePoiScan?.homes[0]?.doors ?? [];
    expect(
      doors.some(
        (door) =>
          door.position.x === 2 &&
          door.position.z === 0 &&
          door.observedState === "closed" &&
          door.relation === "verified" &&
          door.reason === "closed_flat_room_boundary" &&
          door.insideCell?.x === 1 &&
          door.outsideCell?.x === 3,
      ),
    ).toBe(true);
    expect(
      doors.some(
        (door) =>
          door.position.x === 0 &&
          door.position.z === -2 &&
          door.observedState === "closed" &&
          door.relation === "verified" &&
          door.insideCell?.z === -1 &&
          door.outsideCell?.z === -3,
      ),
    ).toBe(true);
  });

  it("does not infer a door boundary from walkable cells perpendicular to its facing", async () => {
    const fake = makeFakeBot();
    addFlatHomeWithTwoWoodenDoors(fake);
    const eastDoor = fake.blocks.get("2,64,0");
    if (eastDoor === undefined) throw new Error("expected test door");
    eastDoor.getProperties = () => ({
      half: "lower",
      open: false,
      facing: "north",
    });

    const result = await new MineflayerPlayerBody(() => fake.bot).execute({
      kind: "scan_home",
    });

    const perpendicularDoor = result.homePoiScan?.homes[0]?.doors.find(
      (door) => door.position.x === 2 && door.position.z === 0,
    );
    expect(perpendicularDoor).toMatchObject({
      facing: "north",
      relation: "unknown",
      reason: "ambiguous_boundary",
      insideCell: null,
      outsideCell: null,
    });
  });

  it("uses 3D radius 128, records bed heads rather than foot halves, and marks candidate caps", async () => {
    const boundary = makeFakeBot();
    addHomeBlock(boundary, "white_bed", new Vec3(0, 64, -128), {
      part: "head",
    });
    addHomeBlock(boundary, "white_bed", new Vec3(0, 64, -127), {
      part: "foot",
    });
    addHomeBlock(boundary, "red_bed", new Vec3(129, 64, 0), {
      part: "head",
    });
    const boundaryResult = await new MineflayerPlayerBody(
      () => boundary.bot,
    ).execute({ kind: "scan_home" });
    expect(boundaryResult.homePoiScan?.homes).toHaveLength(1);
    expect(boundaryResult.homePoiScan?.homes[0]?.bedHead).toEqual({
      x: 0,
      y: 64,
      z: -128,
    });

    const capped = makeFakeBot();
    for (let index = 0; index < 9; index += 1)
      addHomeBlock(capped, "white_bed", new Vec3(index, 64, -8), {
        part: "head",
      });
    addHomeBlock(capped, "white_bed", new Vec3(0, 64, -9), {
      part: "foot",
    });
    const cappedResult = await new MineflayerPlayerBody(
      () => capped.bot,
    ).execute({ kind: "scan_home" });
    expect(cappedResult.homePoiScan).toMatchObject({
      candidateLimit: 8,
      candidateSearchMayBeTruncated: true,
      omittedCandidatesAtLeast: 1,
      worldAbsenceEstablished: false,
    });
    expect(cappedResult.homePoiScan?.homes).toHaveLength(8);

    const sentinel = makeFakeBot();
    addHomeBlock(sentinel, "white_bed", new Vec3(0, 64, 0), {
      part: "head",
    });
    sentinel.candidates.push(
      ...Array.from({ length: 8 }, () => new Vec3(0, 64, 0)),
    );
    const sentinelResult = await new MineflayerPlayerBody(
      () => sentinel.bot,
    ).execute({ kind: "scan_home" });
    expect(sentinel.findBlockSearches.find(({ count }) => count === 9)).toEqual(
      {
        count: 9,
        resultCount: 9,
      },
    );
    expect(sentinelResult.homePoiScan).toMatchObject({
      candidateSearchMayBeTruncated: true,
      homes: [{ bedHead: { x: 0, y: 64, z: 0 } }],
    });

    const fractional = makeFakeBot();
    fractional.bot.entity.position = new Vec3(0.9, 64.9, 0);
    addHomeBlock(fractional, "red_bed", new Vec3(127, 64, 18), {
      part: "head",
    });
    const fractionalResult = await new MineflayerPlayerBody(
      () => fractional.bot,
    ).execute({ kind: "scan_home" });
    expect(fractionalResult.homePoiScan?.homes).toMatchObject([
      { bedHead: { x: 127, y: 64, z: 18 } },
    ]);
  });

  it("marks canonical door caps as incomplete even below the raw search sentinel", async () => {
    const fake = makeFakeBot();
    addHomeBlock(fake, "white_bed", new Vec3(0, 64, 0), { part: "head" });
    for (let index = 1; index <= 9; index += 1) {
      addHomeBlock(fake, "oak_door", new Vec3(index, 64, 0), {
        half: "lower",
        open: false,
        facing: "east",
      });
      addHomeBlock(fake, "oak_door", new Vec3(index, 65, 0), {
        half: "upper",
        open: false,
        facing: "east",
      });
    }

    const result = await new MineflayerPlayerBody(() => fake.bot).execute({
      kind: "scan_home",
    });

    expect(fake.findBlockSearches.find(({ count }) => count === 33)).toEqual({
      count: 33,
      resultCount: 18,
    });
    expect(result.homePoiScan?.homes[0]).toMatchObject({
      doorSearchMayBeTruncated: true,
      doorRelationStatus: "unknown",
      doorRelationReason: "door_search_truncated",
    });
    expect(result.homePoiScan?.homes[0]?.doors).toHaveLength(8);
  });

  it("keeps unsupported or open-door relations unknown", async () => {
    const fake = makeFakeBot();
    addFlatHomeWithTwoWoodenDoors(fake);
    const openDoor = fake.blocks.get("2,64,0");
    if (openDoor === undefined) throw new Error("expected test door");
    openDoor.getProperties = () => ({
      half: "lower",
      open: true,
      facing: "east",
    });
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({ kind: "scan_home" });

    expect(result.homePoiScan?.homes[0]).toMatchObject({
      doorRelationStatus: "verified",
    });
    const observedOpenDoor = result.homePoiScan?.homes[0]?.doors.find(
      (door) => door.position.x === 2 && door.position.z === 0,
    );
    expect(observedOpenDoor).toMatchObject({
      observedState: "open",
      relation: "unknown",
      reason: "door_open",
    });
    expect(result.homePoiScan?.homes[0]?.doors.length).toBeGreaterThan(0);
  });

  it("sweeps at a requested upward pitch and reports observed pitch", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);
    const result = await body.execute({
      kind: "look_sweep",
      pitchDegrees: 35,
    });

    expect(result.status).toBe("successful");
    expect(fake.bot.lookAt).toHaveBeenCalledTimes(8);
    expect(result.lookSweep?.directions).toHaveLength(8);
    expect(
      result.lookSweep?.directions.map(({ pitchDegrees }) => pitchDegrees),
    ).toEqual(Array(8).fill(35));
  });

  it("stops a look sweep after an abort and keeps its partial result explicitly incomplete", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);
    const controller = new AbortController();
    vi.mocked(fake.bot.lookAt).mockImplementationOnce(async () => {
      controller.abort(new Error("stop scan"));
    });

    const result = await body.execute(
      { kind: "look_sweep" },
      controller.signal,
    );

    expect(result.status).toBe("interrupted");
    expect(fake.bot.lookAt).toHaveBeenCalledTimes(1);
    expect(result.lookSweep?.complete).toBe(false);
    expect(result.lookSweep?.directions).toHaveLength(0);
    expect(result.lookSweep?.worldAbsenceEstablished).toBe(false);
  });

  it.each([
    "matched",
    "missing",
    "other",
    "collector",
    "death",
    "reconnect",
    "window",
    "expired",
  ] as const)(
    "correlates server pickup with a passive inventory increase (%s)",
    (variant) => {
      const fake = makeFakeBot();
      const body = new MineflayerPlayerBody(() => fake.bot);
      const events: PlayerBodyEvent[] = [];
      body.onEvent((event) => events.push(event));
      body.attach(fake.bot);
      const stream = fake.bot as unknown as EventEmitter;
      addItemToInventory(fake, "raw_iron", 17);
      const item = addItemEntity(fake.bot, 44, undefined, {
        name: "raw_iron",
        count: 2,
      });
      if (variant === "collector")
        stream.emit("playerCollect", { id: 122 }, item);
      else if (variant !== "missing") emitItemPickup(fake, item, false);
      if (variant === "matched")
        emitItemPickup(
          fake,
          addItemEntity(fake.bot, 45, undefined, {
            name: "cobblestone",
            count: 1,
          }),
          false,
        );
      if (variant === "death") {
        stream.emit("death");
        stream.emit("spawn");
      }
      if (variant === "reconnect") {
        stream.emit("end");
        stream.emit("spawn");
      }
      if (variant === "window") stream.emit("windowOpen", fake.inventory);
      const now = Date.now();
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(variant === "expired" ? now + 2000 : now);
      try {
        addItemToInventory(fake, variant === "other" ? "bread" : "raw_iron", 2);
        addItemToInventory(fake, "bread", 1);
      } finally {
        clock.mockRestore();
      }
      const pickups = events.filter((event) => event.type === "passive_pickup");
      if (variant === "matched")
        expect(pickups).toMatchObject([
          { item: "raw_iron", before: 17, after: 19 },
        ]);
      else expect(pickups).toHaveLength(0);
    },
  );

  it("waits for Mineflayer plugin injection and retains lifecycle events across reconnects", async () => {
    let currentBot: Bot | undefined;
    const body = new MineflayerPlayerBody(() => {
      if (currentBot === undefined) throw new Error("Bot is not connected");
      return currentBot;
    });
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));

    const first = makeFakeBot({ deferInventory: true });
    const firstEvents = first.bot as unknown as EventEmitter;
    firstEvents.once("inject_allowed", () => first.initializeInventory());
    currentBot = first.bot;
    body.attach(first.bot);
    expect(first.inventory.listenerCount("updateSlot")).toBe(0);
    expect(firstEvents.listenerCount("spawn")).toBe(1);
    expect(firstEvents.listenerCount("end")).toBe(1);
    firstEvents.emit("spawn");

    firstEvents.emit("inject_allowed");
    await Promise.resolve();
    expect(first.inventory.listenerCount("updateSlot")).toBe(1);
    body.attach(first.bot);
    expect(first.inventory.listenerCount("updateSlot")).toBe(1);

    const window = makeWindow();
    firstEvents.emit("windowOpen", window);
    firstEvents.emit("windowOpen", window);
    expect(window.listenerCount("updateSlot")).toBe(1);

    first.inventory.emit("updateSlot", 0, null, null);
    await new Promise((resolve) => setTimeout(resolve, 175));
    expect(
      events.some(
        (event) =>
          event.type === "state_changed" && event.reason === "inventory",
      ),
    ).toBe(true);

    firstEvents.emit("end", "reconnect requested");
    const second = makeFakeBot();
    currentBot = second.bot;
    body.attach(second.bot);
    expect(first.inventory.listenerCount("updateSlot")).toBe(0);
    expect(window.listenerCount("updateSlot")).toBe(0);
    expect(second.inventory.listenerCount("updateSlot")).toBe(1);
    (second.bot as unknown as EventEmitter).emit("spawn");
    expect(events.some((event) => event.type === "reconnected")).toBe(true);
    expect(events.some((event) => event.type === "disconnected")).toBe(true);
  });

  it("does not emit observation-driven state changes while spawn admission is unavailable", async () => {
    const fake = makeFakeBot();
    let spawned = true;
    const body = new MineflayerPlayerBody(() => {
      if (!spawned) throw new Error("Bot is not spawned");
      return fake.bot;
    });
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));

    spawned = false;
    (fake.bot as unknown as EventEmitter).emit("health");
    await new Promise((resolve) => setTimeout(resolve, 175));

    expect(events.some((event) => event.type === "state_changed")).toBe(false);
    await expect(body.observe()).rejects.toThrow("Bot is not spawned");
  });

  it("resumes observation-driven state changes with a fresh observation after spawn", async () => {
    const fake = makeFakeBot();
    let spawned = true;
    const body = new MineflayerPlayerBody(() => {
      if (!spawned) throw new Error("Bot is not spawned");
      return fake.bot;
    });
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));

    spawned = false;
    (fake.bot as unknown as EventEmitter).emit("health");
    await new Promise((resolve) => setTimeout(resolve, 175));
    spawned = true;
    (fake.bot as unknown as EventEmitter).emit("health");
    await new Promise((resolve) => setTimeout(resolve, 175));

    expect(
      events.some(
        (event) => event.type === "state_changed" && event.reason === "vitals",
      ),
    ).toBe(true);
    await expect(body.observe()).resolves.toMatchObject({
      self: { health: fake.bot.health },
    });
  });

  it("identifies only the current connection's source-free starvation packet", async () => {
    const { bot } = makeFakeBot();
    const client = bot._client as EventEmitter;
    const body = new MineflayerPlayerBody(() => bot);
    const events: boolean[] = [];
    body.onEvent((event) => {
      if (event.type === "bot_damaged") events.push(!!event.starvation);
    });
    const hurt = () =>
      (bot as unknown as EventEmitter).emit(
        "entityHurt",
        bot.entity,
        undefined,
      );
    client.on("damage_event", hurt);
    watchStarvation(bot);
    const packet = {
      entityId: bot.entity.id,
      sourceTypeId: 1,
      sourceCauseId: 0,
      sourceDirectId: 0,
    };
    const damage = (overrides: Partial<typeof packet> = {}) =>
      client.emit("damage_event", { ...packet, ...overrides });
    damage();
    const id = "minecraft:damage_type";
    const entries = [{ key: "minecraft:fall" }, { key: "minecraft:starve" }];
    client.emit("registry_data", { id, entries });
    damage();
    hurt();
    damage({ sourceTypeId: 0 });
    damage({ sourceCauseId: 42 });
    damage({ sourceDirectId: 2 });
    damage({ entityId: 2 });
    expect(events).toEqual([false, true, false, false, false, false, false]);
    client.emit("registry_data", { id, entries: entries.reverse() });
    damage();
    damage({ sourceTypeId: 0 });
    expect(events.slice(-2)).toEqual([false, true]);
    client.off("damage_event", hurt);
    damage({ sourceTypeId: 0 });
    await Promise.resolve();
    hurt();
    expect(events.at(-1)).toBe(false);
  });

  it("emits self damage with Mineflayer's attributed source but no private identity or position", () => {
    const fake = makeFakeBot();
    const zombie = {
      id: 2,
      name: "zombie",
      type: "mob",
      position: new Vec3(0, 64, -2),
      username: "private-player-name",
    } as unknown as Entity;
    registerFakeZombie(fake);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));

    (fake.bot as unknown as EventEmitter).emit(
      "entityHurt",
      fake.bot.entity,
      zombie,
    );

    const damageEvent = events.find((event) => event.type === "bot_damaged");
    expect(damageEvent?.type).toBe("bot_damaged");
    if (damageEvent?.type !== "bot_damaged") {
      throw new Error("expected bot damage event");
    }
    expect(damageEvent.at).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(damageEvent).toEqual({
      type: "bot_damaged",
      at: damageEvent.at,
      source: { kind: "mob", name: "zombie", category: "Hostile mobs" },
      confidence: "observed",
    });
    expect(JSON.stringify(damageEvent)).not.toContain("private-player-name");
    expect(JSON.stringify(damageEvent)).not.toContain('"position"');
    expect(JSON.stringify(damageEvent)).not.toContain('"id"');

    (fake.bot as unknown as EventEmitter).emit(
      "entityHurt",
      zombie,
      fake.bot.entity,
    );
    expect(events.filter((event) => event.type === "bot_damaged")).toHaveLength(
      1,
    );

    (fake.bot as unknown as EventEmitter).emit(
      "entityHurt",
      fake.bot.entity,
      undefined,
    );
    expect(events.at(-1)).toMatchObject({
      type: "bot_damaged",
      source: null,
      confidence: "unknown",
    });
  });

  it("drops the close pursuit guard on separation, death or replacement", () => {
    const fake = makeFakeBot();
    registerFakeZombie(fake);
    const body = new MineflayerPlayerBody(() => fake.bot);
    body.onEvent(() => undefined);
    const entity = addFakeZombieEntity(fake);
    const close = body.trackContact(2, 16);
    expect(close()).toBe(true);
    entity.position.z = -19;
    expect(close()).toBe(false);
    entity.position.z = -2;
    entity.health = 0;
    expect(close()).toBe(false);
    entity.health = 20;
    addFakeZombieEntity(fake);
    expect(close()).toBe(false);
  });

  it("does not retain a contact across replacement or a new life", () => {
    const fake = makeFakeBot();
    registerFakeZombie(fake);
    const body = new MineflayerPlayerBody(() => fake.bot);
    body.onEvent(() => undefined);
    const zombie = addFakeZombieEntity(fake);
    const original = body.trackContact(2);
    const events = fake.bot as unknown as EventEmitter;
    events.emit("entityHurt", fake.bot.entity, zombie);
    expect(original()).toBe(true);
    expect(body.recentDamageFrom(2)).toBe(true);
    addFakeZombieEntity(fake);
    expect(original()).toBe(false);
    expect(body.recentDamageFrom(2)).toBe(false);
    const replacement = body.trackContact(2);
    events.emit("death");
    expect(replacement()).toBe(false);
  });

  it("requires two recent attributed hits from the same live entity instance", async () => {
    const fake = makeFakeBot();
    registerFakeZombie(fake);
    const body = new MineflayerPlayerBody(() => fake.bot);
    body.onEvent(() => undefined);
    let zombie = addFakeZombieEntity(fake);
    const events = fake.bot as unknown as EventEmitter;
    const hit = (source?: Entity) =>
      events.emit("entityHurt", fake.bot.entity, source);
    vi.useFakeTimers();
    try {
      hit(zombie);
      expect(body.hasRepeatedDamageFrom(2)).toBe(false);
      vi.advanceTimersByTime(4001);
      hit(zombie);
      expect(body.hasRepeatedDamageFrom(2)).toBe(false);
      vi.advanceTimersByTime(1000);
      hit(zombie);
      expect(body.hasRepeatedDamageFrom(2)).toBe(true);
      expect(body.hasRepeatedDamageFrom(3)).toBe(false);
      vi.advanceTimersByTime(1501);
      expect(body.hasRepeatedDamageFrom(2)).toBe(false);
      hit(zombie);
      expect(body.hasRepeatedDamageFrom(2)).toBe(true);
      zombie = addFakeZombieEntity(fake);
      expect(body.hasRepeatedDamageFrom(2)).toBe(false);
      vi.advanceTimersByTime(1000);
      hit(zombie);
      expect(body.hasRepeatedDamageFrom(2)).toBe(false);
      hit();
      vi.advanceTimersByTime(1000);
      hit(zombie);
      expect(body.hasRepeatedDamageFrom(2)).toBe(false);
      vi.advanceTimersByTime(1000);
      hit(zombie);
      expect(body.hasRepeatedDamageFrom(2)).toBe(true);
      await body.stop();
      expect(body.hasRepeatedDamageFrom(2)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports damage without autonomously equipping or attacking nearby hostiles", async () => {
    const fake = makeFakeBot();
    const zombie = addFakeZombieEntity(fake);
    registerFakeZombie(fake);
    const attack = vi.fn();
    const equip = vi.fn();
    Object.assign(fake.bot, { attack, equip });
    const body = new MineflayerPlayerBody(() => fake.bot);
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));

    const botEvents = fake.bot as unknown as EventEmitter;
    botEvents.emit("entityHurt", fake.bot.entity, zombie);
    botEvents.emit("entityMoved", zombie);

    await vi.waitFor(
      () =>
        expect(
          events.some(
            (event) =>
              event.type === "state_changed" && event.reason === "entities",
          ),
        ).toBe(true),
      { timeout: 1_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(events.some((event) => event.type === "bot_damaged")).toBe(true);
    expect(attack).not.toHaveBeenCalled();
    expect(equip).not.toHaveBeenCalled();
    await body.stop();
  });

  it("wakes once for a newly received off-view drop and ignores its movement noise", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const item = addItemEntity(fake.bot, 2, new Vec3(0, 64, 5));
      const body = new MineflayerPlayerBody(() => fake.bot);
      const events: PlayerBodyEvent[] = [];
      body.onEvent((event) => events.push(event));
      const botEvents = fake.bot as unknown as EventEmitter;

      botEvents.emit("entitySpawn", item);
      await vi.advanceTimersByTimeAsync(300);

      expect(
        events.filter(
          (event) =>
            event.type === "state_changed" && event.reason === "entities",
        ),
      ).toHaveLength(1);
      expect(
        observePlayerBody(fake.bot, undefined).perception.entities,
      ).not.toContain(expect.objectContaining({ id: item.id }));

      (item as unknown as { position: Vec3 }).position = new Vec3(0.25, 64, 5);
      botEvents.emit("entityMoved", item);
      await vi.advanceTimersByTimeAsync(300);

      expect(
        events.filter(
          (event) =>
            event.type === "state_changed" && event.reason === "entities",
        ),
      ).toHaveLength(1);
      await body.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("captures the nearest living threat before respawn replaces the scene", () => {
    const fake = makeFakeBot();
    registerFakeZombie(fake);
    const dead = addFakeZombieEntity(fake, 2);
    dead.health = 0;
    const threat = addFakeZombieEntity(fake, 3);
    // The fake world occludes eastward rays.
    addFakeZombieEntity(fake, 4).position = fake.bot.entity.position.offset(
      3,
      0,
      0,
    );
    threat.position = fake.bot.entity.position.offset(-5, 0, 0);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));
    const botEvents = fake.bot as unknown as EventEmitter;
    fake.bot.health = 0;
    botEvents.emit("death");
    const death = events.find((event) => event.type === "bot_death");
    if (!death) throw new Error("expected a death event");
    threat.position = fake.bot.entity.position.offset(30, 0, 0);
    expect(body.deathContext(death.at)?.hostileDistance).toBe(5);
    botEvents.emit("spawn");
    expect(body.deathContext(death.at)).toBeUndefined();
    botEvents.emit("end", "test complete");
  });

  it("retains damage attribution through a positive health packet before death", () => {
    const fake = makeFakeBot();
    const zombie = {
      id: 2,
      name: "zombie",
      type: "mob",
      position: new Vec3(0, 64, -2),
    } as unknown as Entity;
    registerFakeZombie(fake);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));
    const botEvents = fake.bot as unknown as EventEmitter;

    botEvents.emit("entityHurt", fake.bot.entity, zombie);
    fake.bot.health = 2.33;
    botEvents.emit("health");
    fake.bot.health = 0;
    botEvents.emit("health");
    botEvents.emit("death");

    expect(events.find((event) => event.type === "bot_death")).toMatchObject({
      type: "bot_death",
      cause: {
        source: { kind: "mob", name: "zombie", category: "Hostile mobs" },
        confidence: "observed",
        provenance: "damage_event",
      },
    });
    expect(events.filter((event) => event.type === "bot_death")).toHaveLength(
      1,
    );
    botEvents.emit("end", "test complete");
  });

  it("resolves a registry-backed attacker translation in a self death notice", () => {
    const fake = makeFakeBot();
    registerFakeZombie(fake);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));
    const botEvents = fake.bot as unknown as EventEmitter;

    botEvents.emit(
      "message",
      {
        json: {
          translate: "death.attack.mob",
          with: [{ text: "bot" }, { translate: "entity.minecraft.zombie" }],
        },
      },
      "system",
      null,
    );
    botEvents.emit("death");

    const deathEvent = events.at(-1);
    expect(deathEvent?.type).toBe("bot_death");
    if (deathEvent?.type !== "bot_death") {
      throw new Error("expected bot death event");
    }
    expect(deathEvent.at).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(deathEvent).toEqual({
      type: "bot_death",
      at: deathEvent.at,
      cause: {
        source: { kind: "mob", name: "zombie", category: "Hostile mobs" },
        confidence: "observed",
        provenance: "death_notification",
        causeKey: "death.attack.mob",
      },
    });
    botEvents.emit("end", "test complete");
  });

  it("resolves only exact registry display names and preserves unknown or player attackers generically", () => {
    const observeCause = (key: string, attacker: unknown) => {
      const fake = makeFakeBot();
      registerFakeZombie(fake);
      const body = new MineflayerPlayerBody(() => fake.bot);
      const events: PlayerBodyEvent[] = [];
      body.onEvent((event) => events.push(event));
      const botEvents = fake.bot as unknown as EventEmitter;
      botEvents.emit(
        "message",
        {
          json: {
            translate: key,
            with: [{ text: "bot" }, attacker],
          },
        },
        "system",
        null,
      );
      botEvents.emit("death");
      const death = events.find((event) => event.type === "bot_death");
      botEvents.emit("end", "test complete");
      return death;
    };

    expect(observeCause("death.attack.mob", { text: "Zombie" })).toMatchObject({
      type: "bot_death",
      cause: {
        source: { kind: "mob", name: "zombie", category: "Hostile mobs" },
        causeKey: "death.attack.mob",
      },
    });
    expect(
      observeCause("death.attack.mob", { text: "Custom Zombie" }),
    ).toMatchObject({
      type: "bot_death",
      cause: {
        source: {
          kind: "death_cause",
          name: "death.attack.mob",
          category: null,
        },
        causeKey: "death.attack.mob",
      },
    });
    expect(
      observeCause("death.attack.player", { text: "Zombie" }),
    ).toMatchObject({
      type: "bot_death",
      cause: {
        source: {
          kind: "death_cause",
          name: "death.attack.player",
          category: null,
        },
        causeKey: "death.attack.player",
      },
    });
  });

  it("attaches a late self death notice to the same death without another death event", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      registerFakeZombie(fake);
      const body = new MineflayerPlayerBody(() => fake.bot);
      const events: PlayerBodyEvent[] = [];
      body.onEvent((event) => events.push(event));
      const botEvents = fake.bot as unknown as EventEmitter;
      fake.bot.health = 0;
      botEvents.emit("health");
      botEvents.emit("death");
      const death = events.find((event) => event.type === "bot_death");
      expect(death).toBeDefined();

      await vi.advanceTimersByTimeAsync(500);
      botEvents.emit(
        "message",
        {
          json: {
            translate: "death.attack.mob",
            with: [{ text: "bot" }, { translate: "entity.minecraft.zombie" }],
          },
        },
        "system",
        null,
      );

      expect(events.filter((event) => event.type === "bot_death")).toHaveLength(
        1,
      );
      expect(events.at(-1)).toMatchObject({
        type: "bot_death_cause_updated",
        deathAt: death?.at,
        cause: {
          source: { kind: "mob", name: "zombie", category: "Hostile mobs" },
          causeKey: "death.attack.mob",
          confidence: "observed",
          provenance: "death_notification",
        },
      });

      await vi.advanceTimersByTimeAsync(100);
      botEvents.emit(
        "message",
        {
          json: {
            translate: "death.attack.arrow",
            with: [{ text: "bot" }, { text: "Arrow" }],
          },
        },
        "system",
        null,
      );
      expect(
        events.filter((event) => event.type === "bot_death_cause_updated"),
      ).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({
        type: "bot_death_cause_updated",
        cause: {
          source: { kind: "mob", name: "zombie", category: "Hostile mobs" },
          causeKey: "death.attack.mob",
        },
      });

      await vi.advanceTimersByTimeAsync(901);
      botEvents.emit(
        "message",
        {
          json: {
            translate: "death.attack.mob",
            with: [{ text: "bot" }, { translate: "entity.minecraft.zombie" }],
          },
        },
        "system",
        null,
      );
      expect(
        events.filter((event) => event.type === "bot_death_cause_updated"),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("emits one respawn only for a same-Bot spawn after confirmed death", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));
    const botEvents = fake.bot as unknown as EventEmitter;

    botEvents.emit("spawn");
    expect(events.filter((event) => event.type === "bot_respawn")).toEqual([]);

    fake.bot.health = 0;
    botEvents.emit("death");
    const death = events.find((event) => event.type === "bot_death");
    expect(death?.type).toBe("bot_death");
    if (death?.type !== "bot_death")
      throw new Error("expected a confirmed bot death event");

    fake.bot.health = 20;
    botEvents.emit("spawn");
    botEvents.emit("spawn");
    fake.bot.health = 0;
    botEvents.emit("death");
    botEvents.emit("end", "synthetic disconnect");
    fake.bot.health = 20;
    botEvents.emit("spawn");

    const respawns = events.filter((event) => event.type === "bot_respawn");
    expect(respawns).toHaveLength(1);
    const respawn = respawns[0];
    expect(respawn?.type).toBe("bot_respawn");
    if (respawn?.type !== "bot_respawn")
      throw new Error("expected a confirmed bot respawn event");
    expect(Date.parse(respawn.at)).not.toBeNaN();
    expect(respawn.deathAt).toBe(death.at);
    await body.stop();
  });

  it("does not turn player-authored or another player's death text into self-cause", () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));
    const botEvents = fake.bot as unknown as EventEmitter;
    const message = (victim: string) => ({
      json: {
        translate: "death.attack.mob",
        with: [{ text: victim }, { text: "Zombie" }],
      },
    });

    botEvents.emit("message", message("bot"), "chat", null);
    botEvents.emit("message", message("another"), "system", null);
    botEvents.emit("message", message("bot"), "system", "player-uuid");
    botEvents.emit("death");

    const deathEvent = events.at(-1);
    expect(deathEvent?.type).toBe("bot_death");
    if (deathEvent?.type !== "bot_death") {
      throw new Error("expected bot death event");
    }
    expect(deathEvent.at).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(deathEvent).toEqual({ type: "bot_death", at: deathEvent.at });
  });

  it("limits block and entity perception to visible, unoccluded targets and labels unknowns", () => {
    const fake = makeFakeBot();
    const chestPoint = new Vec3(0, 64, -2);
    const hiddenBlock = new Vec3(0, 64, -3);
    fake.blocks.set("0,64,-2", makeBlock("chest", 3, chestPoint));
    fake.blocks.set("0,64,-3", makeBlock("stone", 1, hiddenBlock));
    fake.candidates.push(chestPoint, hiddenBlock, new Vec3(4, 64, -2));
    fake.hiddenBlockKeys.add("0,64,-3");
    const unknownHealthEntity = {
      id: 2,
      name: "cow",
      type: "mob",
      position: new Vec3(0, 64, -4),
      velocity: new Vec3(0, 0, 0),
      height: 1.4,
      username: undefined,
    };
    const occludedEntity = {
      ...unknownHealthEntity,
      id: 3,
      position: new Vec3(2, 64, -4),
    };
    Object.assign(fake.bot, {
      entities: {
        1: (fake.bot as unknown as { entity: unknown }).entity,
        2: unknownHealthEntity,
        3: occludedEntity,
      },
      players: {
        Owner: {
          entity: {
            ...unknownHealthEntity,
            id: 4,
            position: new Vec3(0, 64, -6),
            username: "Owner",
          },
        },
      },
    });
    const observation = observePlayerBody(fake.bot, "owner");
    expect(observation.observedAt).toMatch(/^\d{4}-/);
    expect(observation.perception.blocks.map((block) => block.name)).toContain(
      "chest",
    );
    expect(
      observation.perception.blocks.map((block) => block.name),
    ).not.toContain("stone");
    expect(
      observation.perception.entities.map((entity) => entity.id),
    ).toContain(2);
    expect(
      observation.perception.entities.map((entity) => entity.id),
    ).not.toContain(3);
    expect(
      observation.perception.entities.find((entity) => entity.id === 2)?.health,
    ).toBeNull();
    expect(observation.perception.ownerPositionException).toBeUndefined();
    expect(
      observePlayerBody(fake.bot, "owner", { ownerPositionException: true })
        .perception.ownerPositionException?.source,
    ).toBe("owner_position_exception");
  });

  it("uses MineflayerClient's authoritative oxygen in PlayerBody observations", async () => {
    const fake = makeFakeBot();
    fake.bot.oxygenLevel = 0;
    const client = new MineflayerClient(
      {
        bot: { username: "fixture_bot" },
        ownerUsername: "fixture_owner",
      },
      { warn: vi.fn() },
    );
    Object.assign(client, {
      spawned: true,
      botInstance: fake.bot,
      authoritativeOxygen: 12,
    });

    const observation = await client.createPlayerBody().observe();

    expect(fake.bot.oxygenLevel).toBe(0);
    expect(observation.self.oxygen).toBe(12);
  });

  it.each(["iron_ore", "deepslate_copper_ore", "coal_ore"])(
    "retains sparse ore %s across a full first pass without exposing the hidden block",
    (name) => {
      const fake = makeFakeBot();
      const hidden = new Vec3(-1, 64, -3);
      const visible = new Vec3(1, 64, -4);
      fake.blocks.set("-1,64,-3", makeBlock(name, 10, hidden));
      fake.hiddenBlockKeys.add("-1,64,-3");
      fake.candidates.push(hidden);
      addOffAxisStoneCandidates(fake, 191);
      fake.blocks.set("1,64,-4", makeBlock(name, 10, visible));
      fake.candidates.push(visible);
      const { perception } = observePlayerBody(fake.bot, "owner");
      expect(
        perception.blocks.filter((b) => b.name === name).map((b) => b.position),
      ).toEqual([expect.objectContaining({ x: 1, y: 64, z: -4 })]);
      expect(perception.blocks.length).toBeLessThanOrEqual(96);
      expect(fake.findBlockSearches).toEqual([
        { count: 8, resultCount: 0 },
        { count: 192, resultCount: 192 },
        { count: 192, resultCount: 2 },
      ]);
    },
  );

  it("searches past a dominant block name and balances the capped visible list", () => {
    const fake = makeFakeBot();
    for (let z = -6; z >= -15 && fake.candidates.length < 192; z -= 1) {
      for (let x = -5; x <= 5 && fake.candidates.length < 192; x += 1) {
        for (let y = 63; y <= 65 && fake.candidates.length < 192; y += 1) {
          const point = new Vec3(x, y, z);
          fake.blocks.set(`${x},${y},${z}`, makeBlock("stone", 1, point));
          fake.candidates.push(point);
        }
      }
    }
    const oakLogA = new Vec3(0, 64, -5);
    const oakLogB = new Vec3(1, 64, -5);
    const hiddenChest = new Vec3(0, 64, -4);
    fake.blocks.set("0,64,-5", makeBlock("oak_log", 4, oakLogA));
    fake.blocks.set("1,64,-5", makeBlock("oak_log", 4, oakLogB));
    fake.blocks.set("0,64,-4", makeBlock("chest", 3, hiddenChest));
    fake.candidates.push(oakLogA, oakLogB, hiddenChest);
    fake.hiddenBlockKeys.add("0,64,-4");

    const observation = observePlayerBody(fake.bot, "owner");
    const visibleNames = observation.perception.blocks.map(
      (block) => block.name,
    );

    expect(fake.candidates).toHaveLength(195);
    expect(fake.findBlockSearches).toEqual([
      { count: 8, resultCount: 0 },
      { count: 192, resultCount: 192 },
      { count: 192, resultCount: 3 },
    ]);
    expect(observation.perception.blocks).toHaveLength(96);
    expect(visibleNames).toContain("oak_log");
    expect(visibleNames).not.toContain("chest");
    expect(observation.perception.omittedBlockCandidates).toBe(98);
    expect(observation.perception.candidateSearchMayBeTruncated).toBe(true);
  });

  it("searches past several saturated ordinary block types for a visible rare target", () => {
    const fake = makeFakeBot();
    const ordinaryNames = ["stone", "dirt", "grass_block"];
    for (let z = -5; z >= -15 && fake.candidates.length < 576; z -= 1) {
      for (let x = -8; x <= 8 && fake.candidates.length < 576; x += 1) {
        for (let y = 62; y <= 66 && fake.candidates.length < 576; y += 1) {
          const point = new Vec3(x, y, z);
          if (
            point.distanceTo(new Vec3(0, 64, 0)) > 16 ||
            (x === 0 && y === 65 && z === -15)
          )
            continue;
          const name = ordinaryNames[fake.candidates.length % 3] ?? "stone";
          fake.blocks.set(`${x},${y},${z}`, makeBlock(name, 1, point));
          fake.candidates.push(point);
        }
      }
    }
    const target = new Vec3(0, 65, -15);
    fake.blocks.set("0,65,-15", makeBlock("blue_wool", 2, target));
    fake.candidates.push(target);

    const observation = observePlayerBody(fake.bot, "owner");
    expect(fake.candidates).toHaveLength(577);
    expect(fake.findBlockSearches).toHaveLength(3);
    expect(fake.findBlockSearches.slice(1)).toHaveLength(2);
    expect(observation.perception.blocks.map(({ name }) => name)).toContain(
      "blue_wool",
    );
    expect(observation.perception.candidateSearchMayBeTruncated).toBe(true);
  });

  it("reserves the first crosshair hit when a common block type fills the search cap", () => {
    const fake = makeFakeBot();
    addOffAxisStoneCandidates(fake, 192);
    const target = new Vec3(0, 65, -15);
    const targetBlock = makeBlock("stone", 1, target);
    fake.blocks.set("0,65,-15", targetBlock);
    fake.setCrosshairRaycastResult(targetBlock);

    const observation = observePlayerBody(fake.bot, "owner");
    const targetKey = "0,65,-15";
    const observedKeys = observation.perception.blocks.map(
      ({ position }) =>
        `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`,
    );

    expect(fake.findBlockSearches.find(({ count }) => count === 192)).toEqual({
      count: 192,
      resultCount: 192,
    });
    expect(observation.perception.blocks).toHaveLength(96);
    expect(observedKeys).toContain(targetKey);
    expect(new Set(observedKeys).size).toBe(96);
    expect(observation.perception.candidateSearchMayBeTruncated).toBe(true);
  });

  it("keeps nearby hand-operable doors visible when saturated block searches omit them", () => {
    const fake = makeFakeBot();
    const ordinaryNames = ["stone", "dirt", "grass_block"];
    const ordinaryPositions: Vec3[] = [];
    for (let z = -5; z >= -16; z -= 1) {
      for (let x = -7; x <= 7; x += 1) {
        for (let y = 62; y <= 66; y += 1) {
          const position = new Vec3(x, y, z);
          if (position.distanceTo(fake.bot.entity.position) <= 16)
            ordinaryPositions.push(position);
        }
      }
    }
    expect(ordinaryPositions.length).toBeGreaterThanOrEqual(576);
    for (let index = 0; index < 576; index += 1) {
      const position = ordinaryPositions[index];
      if (position === undefined) throw new Error("Missing fixture position");
      const name = ordinaryNames[Math.floor(index / 192)];
      if (name === undefined) throw new Error("Missing fixture block name");
      fake.blocks.set(
        `${position.x},${position.y},${position.z}`,
        makeBlock(name, index + 10, position),
      );
      fake.candidates.push(position);
    }

    const visibleDoorPositions = [new Vec3(0, 64, -2), new Vec3(0, 65, -2)];
    for (const [index, position] of visibleDoorPositions.entries()) {
      const door = makeBlock("oak_door", 700 + index, position);
      door.getProperties = () => ({
        half: index === 0 ? "lower" : "upper",
        open: false,
      });
      fake.blocks.set(`${position.x},${position.y},${position.z}`, door);
      fake.candidates.push(position);
    }

    const hiddenDoorPositions = [new Vec3(1, 64, -2), new Vec3(1, 65, -2)];
    for (const [index, position] of hiddenDoorPositions.entries()) {
      const door = makeBlock("oak_door", 710 + index, position);
      door.getProperties = () => ({ half: index === 0 ? "lower" : "upper" });
      fake.blocks.set(`${position.x},${position.y},${position.z}`, door);
      fake.candidates.push(position);
      fake.hiddenBlockKeys.add(`${position.x},${position.y},${position.z}`);
    }

    const outsideFovPosition = new Vec3(4, 65, 0);
    const outsideFovDoor = makeBlock("oak_door", 720, outsideFovPosition);
    fake.blocks.set("4,65,0", outsideFovDoor);
    fake.candidates.push(outsideFovPosition);

    const observation = observePlayerBody(fake.bot, "owner");
    const observedDoorKeys = observation.perception.blocks
      .filter((block) => block.name === "oak_door")
      .map(({ position }) => `${position.x},${position.y},${position.z}`);

    expect(fake.findBlockSearches).toEqual([
      { count: 8, resultCount: 5 },
      { count: 192, resultCount: 192 },
      { count: 192, resultCount: 192 },
      { count: 192, resultCount: 192 },
    ]);
    expect([...observedDoorKeys].sort()).toEqual(["0,64,-2", "0,65,-2"].sort());
    expect(
      observation.perception.blocks.find(
        ({ name, position }) =>
          name === "oak_door" && position.x === 0 && position.y === 64,
      )?.properties,
    ).toEqual({ half: "lower", open: false });
    expect(observation.perception.blocks).toHaveLength(96);
    expect(observation.perception.candidateSearchMayBeTruncated).toBe(true);
  });

  it("does not expose a block behind the first crosshair hit", () => {
    const fake = makeFakeBot();
    const blockerPosition = new Vec3(0, 65, -6);
    const hiddenTarget = new Vec3(0, 65, -9);
    const blocker = makeBlock("stone", 1, blockerPosition);
    fake.blocks.set("0,65,-6", blocker);
    fake.blocks.set("0,65,-9", makeBlock("chest", 3, hiddenTarget));
    fake.candidates.push(blockerPosition, hiddenTarget);
    fake.hiddenBlockKeys.add("0,65,-9");
    fake.setCrosshairRaycastResult(blocker);

    const observation = observePlayerBody(fake.bot, "owner");
    const observedNames = observation.perception.blocks.map(({ name }) => name);
    const blockerCount = observation.perception.blocks.filter(
      ({ position }) =>
        position.x === blockerPosition.x &&
        position.y === blockerPosition.y &&
        position.z === blockerPosition.z,
    ).length;

    expect(observedNames).toContain("stone");
    expect(observedNames).not.toContain("chest");
    expect(blockerCount).toBe(1);
  });

  it("reports a visible, reachable air opening with its supporting face", () => {
    const fake = makeFakeBot();
    const opening = addWallWithOpening(fake);

    const observation = observePlayerBody(fake.bot, "owner");
    const candidate = observation.perception.placementCandidates.find(
      ({ position }) =>
        position.x === opening.x &&
        position.y === opening.y &&
        position.z === opening.z,
    );

    expect(candidate).toBeDefined();
    expect(candidate).toMatchObject({
      position: { x: opening.x, y: opening.y, z: opening.z },
      supportingBlock: { name: "oak_planks" },
    });
    expect(candidate?.distance).toBeLessThanOrEqual(4.5);
    expect(
      playerOperationSchema.parse({
        kind: "place",
        item: "oak_planks",
        position: candidate?.position,
        face: candidate?.face,
      }),
    ).toMatchObject({ kind: "place", position: candidate?.position });
    expect(observation.perception.placementCandidateLimit).toBe(24);
    expect(observation.perception.placementCandidatesMayBeTruncated).toBe(
      false,
    );
    expect(
      observation.perception.placementCandidates.some(({ position }) =>
        fake.blocks.has(`${position.x},${position.y},${position.z}`),
      ),
    ).toBe(false);

    const faceNormals = {
      up: [0, 1, 0],
      down: [0, -1, 0],
      north: [0, 0, -1],
      south: [0, 0, 1],
      east: [1, 0, 0],
      west: [-1, 0, 0],
    } as const;
    const normal =
      candidate?.face === undefined ? undefined : faceNormals[candidate.face];
    expect(normal).toBeDefined();
    expect(candidate?.supportingBlock.position).toEqual({
      x: opening.x - (normal?.[0] ?? 0),
      y: opening.y - (normal?.[1] ?? 0),
      z: opening.z - (normal?.[2] ?? 0),
    });
  });

  it("omits an otherwise valid opening hidden behind a solid block", () => {
    const fake = makeFakeBot();
    const opening = addWallWithOpening(fake);
    const blockerPosition = new Vec3(0, 65, -2);
    const blocker = makeBlock("stone", 1, blockerPosition);
    fake.blocks.set("0,65,-2", blocker);
    fake.candidates.push(blockerPosition);
    fake.setPlacementRaycastBlocker(opening, blockerPosition);

    const observation = observePlayerBody(fake.bot, "owner");

    expect(
      observation.perception.placementCandidates.some(
        ({ position }) =>
          position.x === opening.x &&
          position.y === opening.y &&
          position.z === opening.z,
      ),
    ).toBe(false);
  });

  it("does not report air cells outside the normal placement interaction range", () => {
    const fake = makeFakeBot();
    const distantSupport = new Vec3(0, 65, -6);
    fake.blocks.set("0,65,-6", makeBlock("stone", 1, distantSupport));
    fake.candidates.push(distantSupport);

    const observation = observePlayerBody(fake.bot, "owner");

    expect(
      observation.perception.placementCandidates.some(
        ({ position }) =>
          position.x === 0 && position.y === 65 && position.z === -5,
      ),
    ).toBe(false);
  });

  it("does not report a reachable air cell outside the body view cone", () => {
    const fake = makeFakeBot();
    const support = new Vec3(2, 65, -1);
    fake.blocks.set("2,65,-1", makeBlock("stone", 1, support));
    fake.candidates.push(support);

    const observation = observePlayerBody(fake.bot, "owner");

    expect(
      observation.perception.placementCandidates.some(
        ({ position }) =>
          position.x === 3 && position.y === 65 && position.z === -1,
      ),
    ).toBe(false);
  });

  it("caps placement candidates and marks incomplete coverage", () => {
    const fake = makeFakeBot();
    for (let x = -2; x <= 2; x += 1) {
      for (let y = 64; y <= 67; y += 1) {
        const position = new Vec3(x, y, -3);
        fake.blocks.set(`${x},${y},-3`, makeBlock("stone", 1, position));
        fake.candidates.push(position);
      }
    }

    const observation = observePlayerBody(fake.bot, "owner");

    expect(observation.perception.placementCandidateLimit).toBe(24);
    expect(observation.perception.placementCandidates).toHaveLength(24);
    expect(observation.perception.omittedPlacementCandidates).toBeGreaterThan(
      0,
    );
    expect(observation.perception.placementCandidatesMayBeTruncated).toBe(true);
    expect(
      new Set(
        observation.perception.placementCandidates.map(
          ({ position }) => `${position.x},${position.y},${position.z}`,
        ),
      ).size,
    ).toBe(24);
  });

  it("ignores null, malformed, and air crosshair raycast results", () => {
    const fake = makeFakeBot();
    const airPosition = new Vec3(0, 65, -5);
    const invalidResults: unknown[] = [
      null,
      undefined,
      42,
      { x: Number.NaN, y: 65, z: -5 },
      makeBlock("air", 0, airPosition),
    ];

    for (const result of invalidResults) {
      fake.setCrosshairRaycastResult(result);
      expect(observePlayerBody(fake.bot, "owner").perception.blocks).toEqual(
        [],
      );
    }
  });

  it("does not treat local-only dig mutation as success, but accepts a server block packet", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const target = new Vec3(0, 64, -2);
      fake.blocks.set("0,64,-2", makeBlock("stone", 1, target));
      fake.candidates.push(target);
      Object.assign(fake.bot, { digTime: vi.fn(() => 1_000) });
      const body = new MineflayerPlayerBody(() => fake.bot);
      vi.mocked(fake.bot.dig).mockImplementationOnce(async () => {
        fake.blocks.set("0,64,-2", makeBlock("air", 0, target));
      });
      const localOnlyPromise = body.execute({
        kind: "dig",
        position: { x: 0, y: 64, z: -2 },
      });
      await vi.advanceTimersByTimeAsync(5_000);
      const localOnly = await localOnlyPromise;
      expect(localOnly.status).toBe("unverified");

      fake.blocks.set("0,64,-2", makeBlock("stone", 1, target));
      vi.mocked(fake.bot.dig).mockImplementationOnce(async () => {
        fake.blocks.set("0,64,-2", makeBlock("air", 0, target));
        (fake.bot._client as unknown as EventEmitter).emit("block_change", {
          location: { x: 0, y: 64, z: -2 },
          type: 0,
        });
      });
      const serverConfirmed = await body.execute({
        kind: "dig",
        position: { x: 0, y: 64, z: -2 },
      });
      expect(serverConfirmed.status).toBe("successful");
    } finally {
      vi.useRealTimers();
    }
  });

  it("aims at a loaded, reachable block before rechecking view and digging", async () => {
    const fake = makeFakeBot();
    const target = new Vec3(0, 64, 2);
    const targetKey = "0,64,2";
    fake.blocks.set(targetKey, makeBlock("stone", 1, target));
    fake.candidates.push(target);
    Object.assign(fake.bot, { digTime: vi.fn(() => 1_000) });
    expect(
      observePlayerBody(fake.bot, "owner").perception.blocks.some(
        (block) => block.position.z === target.z,
      ),
    ).toBe(false);
    vi.mocked(fake.bot.dig).mockImplementationOnce(async () => {
      expect(fake.bot.lookAt).toHaveBeenCalledWith(
        target.offset(0.5, 0.5, 0.5),
        true,
      );
      expect(
        observePlayerBody(fake.bot, "owner").perception.blocks.some(
          (block) => block.position.z === target.z,
        ),
      ).toBe(true);
      fake.blocks.set(targetKey, makeBlock("air", 0, target));
      (fake.bot._client as unknown as EventEmitter).emit("block_change", {
        location: target,
        type: 0,
      });
    });

    const result = await new MineflayerPlayerBody(() => fake.bot).execute({
      kind: "dig",
      position: { x: target.x, y: target.y, z: target.z },
    });

    expect(fake.bot.dig).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("successful");
  });

  it.each([
    ["top", "iron_ore", 15],
    ["side", "iron_ore", 15],
    ["top", "coal_ore", 16],
    ["side", "deepslate_copper_ore", 17],
    ["side", "redstone_ore", 18],
  ] as const)(
    "aims at a visible ore %s of %s and refuses cover or a nearer ray hit",
    async (face, name, type) => {
      const fake = makeFakeBot();
      const target = new Vec3(0, 63, -3);
      const ore = makeBlock(name, type, target);
      fake.blocks.set("0,63,-3", ore);
      fake.candidates.push(target);
      fake.hiddenBlockKeys.add("0,63,-3");
      Object.assign(fake.bot, { digTime: vi.fn(() => 1_000) });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const dig = () =>
        body.execute({
          kind: "dig",
          position: { x: 0, y: 63, z: -3 },
        });
      const cover = makeBlock("stone", 1, target.offset(0, 1, 0));
      fake.setCrosshairRaycastResult(cover);
      expect((await dig()).status).toBe("failed");
      fake.setCrosshairRaycastResult(ore);
      fake.blocks.set("0,64,-3", cover);
      fake.blocks.set("0,63,-2", makeBlock("stone", 1, target.offset(0, 0, 1)));
      expect((await dig()).status).toBe("failed");
      expect(fake.bot.dig).not.toHaveBeenCalled();
      fake.blocks.delete(face === "top" ? "0,64,-3" : "0,63,-2");
      vi.mocked(fake.bot.dig).mockImplementationOnce(async () => {
        fake.blocks.set("0,63,-3", makeBlock("air", 0, target));
        (fake.bot._client as unknown as EventEmitter).emit("block_change", {
          location: target,
          type: 0,
        });
      });
      expect((await dig()).status).toBe("successful");
      expect(fake.bot.dig).toHaveBeenCalledWith(
        ore,
        true,
        face === "top" ? new Vec3(0, 1, 0) : new Vec3(0, 0, 1),
      );
    },
  );

  it.each([1, -1])(
    "keeps the first hit on the uphill rock face (dx=%i)",
    (dx) => {
      const fake = makeFakeBot();
      fake.bot.entity.position = new Vec3(0.5, 64, 0.5);
      const eye = fake.bot.entity.position.offset(0, 1.62, 0);
      const wall = new Vec3(2 * dx, 66, 0);
      const step = wall.offset(0, 1, 0);
      const rock = makeBlock("stone", 1, wall);
      fake.blocks.set([wall.x, wall.y, wall.z].join(","), rock);
      const ray = wall.offset(0.5, 0.5, 0.5).minus(eye);
      const near = ray.norm() * 0.75;
      let blocked = true;
      Object.assign(fake.bot, {
        canSeeBlock: () => !blocked && eye.distanceTo(wall) >= near,
      });
      const survey = new Survey(() => fake.bot, "test");
      fake.setCrosshairRaycastResult(
        makeBlock("stone", 1, wall.offset(-dx, 0, 0)),
      );
      expect(survey.visibleFloor(step)).toBe(false);
      blocked = false;
      fake.setCrosshairRaycastResult(rock);
      const trace = vi.spyOn(fake.bot.world, "raycast");
      expect(survey.visibleFloor(step)).toBe(true);
      if (dx > 0) {
        expect(trace.mock.calls[0]?.[2]).toBeGreaterThanOrEqual(ray.norm());
        expect(
          trace.mock.calls[0]?.[1].minus(ray.normalize()).norm(),
        ).toBeLessThan(0.001);
      } else expect(trace).not.toHaveBeenCalled();
    },
  );

  it.each(["birch_log", "birch_leaves"])(
    "checks the full centre ray before cutting elevated %s",
    async (name) => {
      const fake = makeFakeBot();
      const p = new Vec3(1, 67, 0);
      const block = makeBlock(name, 17, p);
      fake.bot.entity.position = new Vec3(0.34, 64, 0.51);
      fake.blocks.set("1,67,0", block);
      fake.candidates.push(p);
      Object.assign(fake.bot, { canSeeBlock: () => null, digTime: () => 1000 });
      const survey = new Survey(() => fake.bot, "test");
      const body = new MineflayerPlayerBody(() => fake.bot);
      const dig = () =>
        body.execute({ kind: "dig", position: { x: 1, y: 67, z: 0 } });
      const cover = makeBlock("stone", 1, new Vec3(1, 66, 0));
      fake.setCrosshairRaycastResult(cover);
      expect(survey.visibleFloor(p.offset(0, 1, 0))).toBe(false);
      expect((await dig()).status).toBe("failed");
      expect(fake.bot.dig).not.toHaveBeenCalled();
      const ray = vi.spyOn(fake.bot.world, "raycast");
      fake.setCrosshairRaycastResult(block);
      expect(survey.visibleFloor(p.offset(0, 1, 0))).toBe(true);
      const eye = fake.bot.entity.position.offset(0, 1.62, 0);
      expect(ray.mock.calls[0]?.[2]).toBeGreaterThanOrEqual(
        eye.distanceTo(p.offset(0.5, 0.5, 0.5)),
      );
      vi.mocked(fake.bot.dig).mockImplementationOnce(async () => {
        fake.blocks.set("1,67,0", makeBlock("air", 0, p));
        (fake.bot._client as unknown as EventEmitter).emit("block_change", {
          location: p,
          type: 0,
        });
      });
      expect((await dig()).status).toBe("successful");
    },
  );

  it.each(["moved", "replaced", "denied"] as const)(
    "revalidates burial after aiming when %s",
    async (reason) => {
      const fake = makeFakeBot();
      const p = new Vec3(1, 65, 0);
      fake.bot.entity.position = new Vec3(0.96, 64, 0.5);
      addHomeBlock(fake, "gravel", p);
      fake.hiddenBlockKeys.add("1,65,0");
      Object.assign(fake.bot, { digTime: () => 900 });
      vi.mocked(fake.bot.lookAt).mockImplementationOnce(async () => {
        if (reason === "moved")
          fake.bot.entity.position = new Vec3(0.7, 64, 0.5);
        if (reason === "replaced") addHomeBlock(fake, "stone", p);
      });
      const result = await new MineflayerPlayerBody(() => fake.bot).execute(
        { kind: "dig", position: { x: 1, y: 65, z: 0 } },
        undefined,
        false,
        { clearBurial: true, confirmDig: () => reason !== "denied" },
      );
      expect(fake.bot.lookAt).toHaveBeenCalledTimes(1);
      expect(fake.bot.dig).not.toHaveBeenCalled();
      expect(result.status).toBe("failed");
      expect(result.detail).toContain(
        reason === "denied" ? "Return passage changed" : "Burial changed",
      );
    },
  );

  it("does not dig after aiming if the block stays occluded or the Bot changes", async () => {
    const fake = makeFakeBot();
    const target = new Vec3(0, 64, 2);
    const targetKey = "0,64,2";
    fake.blocks.set(targetKey, makeBlock("stone", 1, target));
    fake.candidates.push(target);
    Object.assign(fake.bot, { digTime: vi.fn(() => 1_000) });
    fake.hiddenBlockKeys.add(targetKey);
    let currentBot = fake.bot;
    const body = new MineflayerPlayerBody(() => currentBot);

    const occluded = await body.execute({
      kind: "dig",
      position: { x: target.x, y: target.y, z: target.z },
    });
    expect(fake.bot.lookAt).toHaveBeenCalledTimes(1);
    expect(fake.bot.dig).not.toHaveBeenCalled();
    expect(occluded.status).toBe("failed");
    expect(occluded.detail).toContain("Target block is occluded");

    fake.hiddenBlockKeys.delete(targetKey);
    const replacement = makeFakeBot();
    vi.mocked(fake.bot.lookAt).mockImplementationOnce(async () => {
      currentBot = replacement.bot;
    });
    const changedBot = await body.execute({
      kind: "dig",
      position: { x: target.x, y: target.y, z: target.z },
    });
    expect(fake.bot.dig).not.toHaveBeenCalled();
    expect(changedBot.status).toBe("failed");
    expect(changedBot.detail).toContain("Minecraft bot changed while aiming");
  });

  it("does not start digging when the operation is cancelled while aiming", async () => {
    const fake = makeFakeBot();
    const target = new Vec3(0, 64, 2);
    fake.blocks.set("0,64,2", makeBlock("stone", 1, target));
    fake.candidates.push(target);
    const controller = new AbortController();
    let markLookStarted!: () => void;
    const lookStarted = new Promise<void>((resolve) => {
      markLookStarted = resolve;
    });
    let resolveLook!: () => void;
    const pendingLook = new Promise<void>((resolve) => {
      resolveLook = resolve;
    });
    vi.mocked(fake.bot.lookAt).mockImplementationOnce(async () => {
      markLookStarted();
      await pendingLook;
    });

    const resultPromise = new MineflayerPlayerBody(() => fake.bot).execute(
      { kind: "dig", position: { x: target.x, y: target.y, z: target.z } },
      controller.signal,
    );
    await lookStarted;
    controller.abort(new Error("Owner stopped the operation"));
    const result = await resultPromise;
    resolveLook();

    expect(result.status).toBe("interrupted");
    expect(fake.bot.dig).not.toHaveBeenCalled();
  });

  it("waits for the target's server block update after native placement resolves", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const target = preparePlaceFixture(fake);
      let markStarted!: () => void;
      let resolvePlace!: (position: Vec3) => void;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      const nativePlace = new Promise<Vec3>((resolve) => {
        resolvePlace = resolve;
      });
      Object.assign(fake.bot, {
        _genericPlace: vi.fn(() => {
          markStarted();
          return nativePlace;
        }),
      });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const resultPromise = body.execute({
        kind: "place",
        position: { x: 0, y: 64, z: -2 },
        item: "oak_planks",
        face: "south",
      });
      await Promise.race([
        started,
        resultPromise.then((result) => {
          throw new Error(
            `Placement ended before native call: ${result.detail}`,
          );
        }),
      ]);
      resolvePlace(target);
      let completed = false;
      void resultPromise.then(() => {
        completed = true;
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(completed).toBe(false);

      fake.blocks.set("0,64,-2", makeBlock("oak_planks", 4, target));
      (fake.bot._client as unknown as EventEmitter).emit("block_change", {
        location: { x: 0, y: 64, z: -2 },
        type: 4,
      });
      const result = await resultPromise;
      expect(result.status).toBe("successful");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["open", "blocked", "changed", "behind", "far", "ordinary"] as const)(
    "aims at the visible underside only for a reachable repair (%s)",
    async (mode) => {
      const fake = makeFakeBot();
      const target = preparePlaceFixture(fake);
      fake.blocks.clear();
      fake.candidates.length = 0;
      const roof = makeBlock("stone", 1, target.offset(0, 1, 0));
      fake.blocks.set("0,65,-2", roof);
      fake.hiddenBlockKeys.add("0,65,-2");
      fake.bot.entity.pitch = -1;
      const hide = () =>
        fake.setCrosshairRaycastResult(
          makeBlock("stone", 1, target.offset(1, 1, 0)),
        );
      fake.setCrosshairRaycastResult(roof);
      if (mode === "blocked") hide();
      fake.bot.entity.position = new Vec3(
        mode === "far" ? 6.5 : 1.5,
        mode === "behind" ? 64 : 63,
        -0.5,
      );
      const place = vi.fn(async () => {
        fake.blocks.set("0,64,-2", makeBlock("oak_planks", 4, target));
        (fake.bot._client as unknown as EventEmitter).emit("block_change", {
          location: { x: 0, y: 64, z: -2 },
          type: 4,
        });
        return target;
      });
      Object.assign(fake.bot, {
        equip: vi.fn(async (item: unknown) => {
          Object.assign(fake.bot, { heldItem: item });
        }),
        lookAt: vi.fn(async () => {
          if (mode === "changed") hide();
        }),
        _genericPlace: place,
      });
      const result = await new MineflayerPlayerBody(() => fake.bot).execute(
        { kind: "place", position: { x: 0, y: 64, z: -2 }, item: "oak_planks" },
        undefined,
        false,
        { confirmPlacement: () => true, repairPlacement: mode !== "ordinary" },
      );
      if (mode === "open") {
        expect(fake.bot.lookAt).toHaveBeenCalledWith(
          new Vec3(0.5, 65, -1.5),
          true,
        );
        expect(place).toHaveBeenCalledWith(
          roof,
          new Vec3(0, -1, 0),
          expect.anything(),
        );
        expect(result.status).toBe("successful");
      } else {
        expect(place).not.toHaveBeenCalled();
        expect(result.detail).toContain(
          mode === "changed"
            ? "Placement site changed"
            : "No visible supporting",
        );
      }
    },
  );

  it.each(["blocked", "changed", "too far"] as const)(
    "does not dispatch an unsafe shaft placement (%s)",
    async (reason) => {
      const fake = makeFakeBot();
      preparePlaceFixture(fake);
      fake.bot.entity.position = new Vec3(
        0.5,
        67,
        reason === "too far" ? 1.5 : -0.5,
      );
      const place = vi.fn();
      const hide = () =>
        fake.setCrosshairRaycastResult(
          makeBlock("stone", 1, new Vec3(0, 66, -1)),
        );
      if (reason === "blocked") hide();
      Object.assign(fake.bot, {
        equip: vi.fn(async (item: unknown) => {
          Object.assign(fake.bot, { heldItem: item });
        }),
        lookAt: vi.fn(async () => {
          if (reason === "changed") hide();
        }),
        _genericPlace: place,
      });
      const result = await new MineflayerPlayerBody(() => fake.bot).execute(
        {
          kind: "place",
          position: { x: 0, y: 64, z: -2 },
          item: "oak_planks",
          face: "south",
        },
        undefined,
        false,
        { confirmPlacement: () => true },
      );
      expect(result.status).not.toBe("successful");
      expect(result.detail).toContain(
        reason === "changed"
          ? "Placement site changed"
          : "No visible supporting",
      );
      expect(place).not.toHaveBeenCalled();
    },
  );

  it("rechecks bed placement after the facing packet can leave the client", async () => {
    const fake = makeFakeBot({ manualLookTick: true });
    preparePlaceFixture(fake);
    const bed = fake.bot.inventory.slots[36];
    if (!bed) throw Error();
    Object.assign(bed, { name: "white_bed" });
    const dispatch = vi.fn(),
      confirm = vi.fn(() => false);
    Object.assign(fake.bot, {
      equip: vi.fn(async () => {
        Object.assign(fake.bot, { heldItem: bed });
      }),
      _genericPlace: dispatch,
    });
    const result = new MineflayerPlayerBody(() => fake.bot).execute(
      {
        kind: "place",
        position: { x: 0, y: 64, z: -2 },
        item: "white_bed",
        face: "south",
      },
      undefined,
      false,
      { confirmPlacement: confirm },
    );
    // Flush the look promise without racing a second, timer-driven tick.
    await new Promise((resolve) => setImmediate(resolve));
    expect(fake.bot.lookAt).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    (fake.bot as unknown as EventEmitter).emit("physicsTick");
    expect((await result).detail).toContain("Placement site changed");
    expect(confirm).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("keeps a locally changed placement unverified without a server block update", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const target = preparePlaceFixture(fake);
      Object.assign(fake.bot, {
        _genericPlace: vi.fn(async () => {
          fake.blocks.set("0,64,-2", makeBlock("oak_planks", 4, target));
          return target;
        }),
      });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const resultPromise = body.execute({
        kind: "place",
        position: { x: 0, y: 64, z: -2 },
        item: "oak_planks",
        face: "south",
      });
      await vi.advanceTimersByTimeAsync(5_001);
      const result = await resultPromise;
      expect(result.status).toBe("unverified");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails move_to when an empty noPath update is followed by goto resolution", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);
    const events: PlayerBodyEvent[] = [];
    body.onEvent((event) => events.push(event));
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(async () => {
      fake.bot.emit("path_update", {
        status: "noPath",
        path: [],
        cost: 0,
        time: 0,
        visitedNodes: 0,
        generatedNodes: 0,
      });
    });

    const result = await body.execute({
      kind: "move_to",
      position: { x: 5, y: 64, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("failed");
    expect(result.detail).toBe("Error: No path to the goal!");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "operation_path_updated",
        operationId: result.operationId,
        status: "noPath",
        pathLength: 0,
      }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "operation_failed",
      operation: "move_to",
      operationId: result.operationId,
    });
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it("reports travel stalls despite changing world time and resets after real movement", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      let finishGoto: (() => void) | undefined;
      vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishGoto = resolve;
          }),
      );
      const body = new MineflayerPlayerBody(() => fake.bot);
      const events: PlayerBodyEvent[] = [];
      body.onEvent((event) => events.push(event));
      const resultPromise = body.execute({
        kind: "move_to",
        position: { x: 8, y: 64, z: 0 },
        range: 1,
      });
      await vi.advanceTimersByTimeAsync(0);

      for (let tick = 0; tick < 4; tick += 1) {
        fake.bot.time.timeOfDay += 100;
        await vi.advanceTimersByTimeAsync(5_000);
      }
      expect(
        events.filter(({ type }) => type === "operation_stalled"),
      ).toHaveLength(1);

      fake.bot.entity.position.x = 0.8;
      await vi.advanceTimersByTimeAsync(25_000);
      expect(
        events.filter(({ type }) => type === "operation_stalled"),
      ).toHaveLength(2);

      finishGoto?.();
      await resultPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a later path update supersede stale noPath and keeps an unreached move unverified", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(async () => {
      fake.bot.emit("path_update", {
        status: "noPath",
        path: [],
        cost: 0,
        time: 0,
        visitedNodes: 0,
        generatedNodes: 0,
      });
      fake.bot.emit("path_update", {
        status: "success",
        path: [],
        cost: 0,
        time: 0,
        visitedNodes: 0,
        generatedNodes: 0,
      });
    });

    const result = await body.execute({
      kind: "move_to",
      position: { x: 5, y: 64, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("unverified");
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it.each([
    ["farmland", 63.9375, "successful"],
    ["dirt_path", 63.9375, "successful"],
    ["air", 63.9375, "unverified"],
    ["farmland", 63.875, "unverified"],
  ] as const)(
    "checks the actual walking surface for precise arrival on %s at %s",
    async (name, y, status) => {
      const fake = makeFakeBot();
      const body = new MineflayerPlayerBody(() => fake.bot);
      fake.blocks.set("5,63,0", makeBlock(name, 1, new Vec3(5, 63, 0)));
      vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(async () => {
        fake.bot.entity.position.set(5.5, y, 0.5);
      });
      const result = await body.execute({
        kind: "move_to",
        position: { x: 5.5, y: 64, z: 0.5 },
        range: 0.55,
      });
      expect(result.status).toBe(status);
    },
  );

  it("keeps a normally resolved but unobserved move_to unverified", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({
      kind: "move_to",
      position: { x: 5, y: 64, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("unverified");
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it("keeps observed move_to arrival successful after a noPath update", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(async () => {
      fake.bot.emit("path_update", {
        status: "noPath",
        path: [],
        cost: 0,
        time: 0,
        visitedNodes: 0,
        generatedNodes: 0,
      });
      fake.bot.entity.position.x = 5;
    });

    const result = await body.execute({
      kind: "move_to",
      position: { x: 5, y: 64, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("successful");
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it("rejects a blocked swim even if the jump entered the goal cell", async () => {
    const { bot } = makeFakeBot();
    const body = new MineflayerPlayerBody(() => bot);
    const result = await body.execute(
      { kind: "move_to", position: { x: 1.5, y: 65, z: 0.5 }, range: 0.65 },
      undefined,
      false,
      {
        surfaceSwim: () => {
          bot.entity.position.set(1.4, 65.1, 0.5);
          return false;
        },
      },
    );
    expect(result.status).toBe("failed");
  });

  it("confirms move_to using GoalNear's floored block range", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(async () => {
      fake.bot.entity.position.x = 4;
    });

    const result = await body.execute({
      kind: "move_to",
      position: { x: 5.9, y: 64, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("successful");
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it("waits for spawn admission before executing a selected relative move", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const notConnected = new AppError({
        category: "connection",
        code: "MINECRAFT_NOT_CONNECTED",
        message: "not connected",
        retryable: true,
      });
      let admitted = false;
      const body = new MineflayerPlayerBody(() => {
        if (!admitted) throw notConnected;
        return fake.bot;
      });
      body.attach(fake.bot);
      const bodyEvents: PlayerBodyEvent[] = [];
      body.onEvent((event) => bodyEvents.push(event));
      const goto = vi
        .spyOn(fake.bot.pathfinder, "goto")
        .mockImplementationOnce(async () => {
          fake.bot.entity.position.x = 13;
        });

      const pending = body.execute({
        kind: "move_relative",
        offset: { x: 3, y: 0, z: 0 },
        range: 1,
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(goto).not.toHaveBeenCalled();

      (fake.bot as unknown as EventEmitter).emit("spawn");
      await vi.advanceTimersByTimeAsync(100);
      expect(goto).not.toHaveBeenCalled();

      fake.bot.entity.position.x = 10;
      admitted = true;
      await vi.advanceTimersByTimeAsync(50);
      await vi.advanceTimersByTimeAsync(250);
      const result = await pending;

      expect(result.status).toBe("successful");
      expect(result.before?.self.position.x).toBe(10);
      expect(goto).toHaveBeenCalledOnce();
      expect(goto.mock.calls[0]?.[0]).toMatchObject({ x: 13, y: 64, z: 0 });
      expect(
        bodyEvents
          .filter(
            ({ type }) =>
              type === "operation_admission_waiting" ||
              type === "operation_started" ||
              type === "operation_dispatched",
          )
          .map(({ type }) => type),
      ).toEqual([
        "operation_admission_waiting",
        "operation_started",
        "operation_dispatched",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending spawn admission through signal or body stop", async () => {
    vi.useFakeTimers();
    try {
      for (const cancellation of ["signal", "stop"] as const) {
        const fake = makeFakeBot();
        const notConnected = new AppError({
          category: "connection",
          code: "MINECRAFT_NOT_CONNECTED",
          message: "not connected",
          retryable: true,
        });
        const body = new MineflayerPlayerBody(() => {
          throw notConnected;
        });
        body.attach(fake.bot);
        const goto = vi.spyOn(fake.bot.pathfinder, "goto");
        const controller = new AbortController();
        const pending = body.execute(
          {
            kind: "move_relative",
            offset: { x: 3, y: 0, z: 0 },
            range: 1,
          },
          cancellation === "signal" ? controller.signal : undefined,
        );
        await vi.advanceTimersByTimeAsync(50);

        if (cancellation === "signal") controller.abort();
        else await body.stop();
        const result = await pending;

        expect(result.status).toBe("interrupted");
        expect(result.before).toBeNull();
        expect(goto).not.toHaveBeenCalled();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves spawn admission errors on timeout and bot replacement", async () => {
    vi.useFakeTimers();
    try {
      const notConnected = new AppError({
        category: "connection",
        code: "MINECRAFT_NOT_CONNECTED",
        message: "not connected",
        retryable: true,
      });
      const denied = new AppError({
        category: "permission",
        code: "MINECRAFT_ACTION_DENIED",
        message: "action denied",
        retryable: false,
      });
      const deniedFixture = makeFakeBot();
      const deniedBody = new MineflayerPlayerBody(() => {
        throw denied;
      });
      deniedBody.attach(deniedFixture.bot);
      await expect(
        deniedBody.execute({
          kind: "move_relative",
          offset: { x: 3, y: 0, z: 0 },
          range: 1,
        }),
      ).rejects.toBe(denied);

      const timeoutFixture = makeFakeBot();
      const timeoutBody = new MineflayerPlayerBody(() => {
        throw notConnected;
      });
      timeoutBody.attach(timeoutFixture.bot);
      const timedOut = timeoutBody.execute({
        kind: "move_relative",
        offset: { x: 3, y: 0, z: 0 },
        range: 1,
      });
      const timeoutExpectation = expect(timedOut).rejects.toBe(notConnected);
      await vi.advanceTimersByTimeAsync(3_000);
      await timeoutExpectation;

      const oldBot = makeFakeBot();
      const replacementBot = makeFakeBot();
      let currentBot = oldBot.bot;
      const replacementBody = new MineflayerPlayerBody(() => {
        if (currentBot === oldBot.bot) throw notConnected;
        return currentBot;
      });
      replacementBody.attach(oldBot.bot);
      const replacementGoto = vi.spyOn(replacementBot.bot.pathfinder, "goto");
      const replaced = replacementBody.execute({
        kind: "move_relative",
        offset: { x: 3, y: 0, z: 0 },
        range: 1,
      });
      const replacementExpectation =
        expect(replaced).rejects.toBe(notConnected);
      await Promise.resolve();
      (oldBot.bot as unknown as EventEmitter).emit("end", "replaced");
      currentBot = replacementBot.bot;
      replacementBody.attach(replacementBot.bot);
      await vi.advanceTimersByTimeAsync(50);
      await replacementExpectation;
      expect(replacementGoto).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves a relative move from the observed start and verifies arrival", async () => {
    const fake = makeFakeBot();
    fake.bot.entity.position.x = 4.2;
    fake.bot.entity.position.z = 2.4;
    const setControlState = vi.fn();
    Object.assign(fake.bot, { setControlState });
    const body = new MineflayerPlayerBody(() => fake.bot);
    let plannedGoal: unknown;
    const goto = vi
      .spyOn(fake.bot.pathfinder, "goto")
      .mockImplementationOnce(async (goal) => {
        plannedGoal = goal;
        fake.bot.entity.position.x = 8;
        fake.bot.entity.position.z = 1.1;
      });

    const result = await body.execute({
      kind: "move_relative",
      offset: { x: 3.8, y: 0, z: -1.3 },
      range: 1,
    });

    expect(result.status).toBe("successful");
    expect(result.operation.kind).toBe("move_relative");
    expect(goto).toHaveBeenCalledOnce();
    expect(setControlState).toHaveBeenCalledWith("right", true);
    expect(setControlState).toHaveBeenLastCalledWith("right", false);
    expect(plannedGoal).toMatchObject({ x: 8, y: 64, z: 1 });
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it("starts one same-direction input before pathfinding and keeps NoPath as failed", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const setControlState = vi.fn();
      Object.assign(fake.bot, { setControlState });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const noPath = new Error("No path to the goal!");
      noPath.name = "NoPath";
      const goto = vi
        .spyOn(fake.bot.pathfinder, "goto")
        .mockRejectedValueOnce(noPath);

      const resultPromise = body.execute({
        kind: "move_relative",
        offset: { x: 3, y: 0, z: 0 },
        range: 1,
      });
      await vi.advanceTimersByTimeAsync(250);
      const result = await resultPromise;

      expect(setControlState).toHaveBeenCalledWith("right", true);
      expect(setControlState).toHaveBeenLastCalledWith("right", false);
      expect(
        setControlState.mock.calls.filter(([, enabled]) => enabled),
      ).toHaveLength(1);
      expect(result.status).toBe("failed");
      expect(goto).toHaveBeenCalledOnce();
      expect(result.detail).toContain("NoPath");
      expect(result.detail).toContain("Pathfinder開始前に");
      expect(result.detail).not.toContain("NoPathを返し");
      expect(pathUpdateListenerCount(fake.bot)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not repeat its lead input when noPath status is followed by another error", async () => {
    const fake = makeFakeBot();
    const setControlState = vi.fn();
    Object.assign(fake.bot, { setControlState });
    const body = new MineflayerPlayerBody(() => fake.bot);
    const stopped = new Error("Path was stopped");
    stopped.name = "PathStopped";
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(async () => {
      fake.bot.emit("path_update", {
        status: "noPath",
        path: [],
        cost: 0,
        time: 0,
        visitedNodes: 0,
        generatedNodes: 0,
      });
      throw stopped;
    });

    const result = await body.execute({
      kind: "move_relative",
      offset: { x: 3, y: 0, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("failed");
    expect(result.detail).toContain("NoPath");
    expect(result.detail).not.toContain("PathStopped");
    expect(
      setControlState.mock.calls.filter(([, enabled]) => enabled),
    ).toHaveLength(1);
    expect(setControlState).toHaveBeenLastCalledWith("right", false);
  });

  it("cancels relative pathfinding on life change and rejects cross-life arrival", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const body = new MineflayerPlayerBody(() => fake.bot);
      const finishGoto = vi.fn();
      const goto = vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishGoto.mockImplementation(resolve);
          }),
      );
      const setGoal = vi.spyOn(fake.bot.pathfinder, "setGoal");

      const resultPromise = body.execute({
        kind: "move_relative",
        offset: { x: 3, y: 0, z: 0 },
        range: 1,
      });
      await vi.advanceTimersByTimeAsync(250);
      expect(goto).toHaveBeenCalledOnce();

      fake.bot.health = 0;
      fake.bot.emit("health");
      fake.bot.emit("death");
      fake.bot.health = 20;
      fake.bot.entity.position.x = 3;
      fake.bot.emit("spawn");
      finishGoto();
      const result = await resultPromise;

      expect(result.status).toBe("interrupted");
      expect(result.sameLife).toBe(false);
      expect(result.before?.self.position.x).toBe(0);
      expect(result.after?.self.position.x).toBe(3);
      expect(result.detail).toContain("bot life");
      expect(setGoal).toHaveBeenCalledWith(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("interrupts travel and clears its path when the connection ends", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const body = new MineflayerPlayerBody(() => fake.bot);
      let finishGoto!: () => void;
      const goto = vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishGoto = resolve;
          }),
      );
      const setGoal = vi.spyOn(fake.bot.pathfinder, "setGoal");
      const resultPromise = body.execute({
        kind: "move_to",
        position: { x: 3, y: 64, z: 0 },
        range: 1,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(goto).toHaveBeenCalledOnce();

      fake.bot.entity.position.x = 3;
      fake.bot.emit("end", "test disconnect");
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(2_001);
      const result = await resultPromise;

      expect(result.status).toBe("interrupted");
      expect(result.sameLife).toBe(false);
      expect(result.after?.self.position.x).toBe(3);
      expect(result.recoveryRequired).toBe(true);
      expect(result.detail).toContain("native action is still pending");
      expect(setGoal).toHaveBeenCalledWith(null);
      finishGoto();
      await Promise.resolve();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends relative movement input before an unresolved pathfinder request", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const setControlState = vi.fn();
      Object.assign(fake.bot, { setControlState });
      const body = new MineflayerPlayerBody(() => fake.bot);
      let finishGoto!: () => void;
      const pendingGoto = new Promise<void>((resolve) => {
        finishGoto = resolve;
      });
      const goto = vi
        .spyOn(fake.bot.pathfinder, "goto")
        .mockReturnValueOnce(pendingGoto);

      const resultPromise = body.execute({
        kind: "move_relative",
        offset: { x: 3, y: 0, z: 0 },
        range: 1,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(setControlState).toHaveBeenCalledWith("right", true);
      expect(goto).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(250);
      expect(goto).toHaveBeenCalledOnce();
      expect(setControlState).toHaveBeenLastCalledWith("right", false);
      finishGoto();
      expect((await resultPromise).status).toBe("unverified");
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the relative lead input immediately when the owner aborts", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const controller = new AbortController();
      const setControlState = vi.fn((_control: string, enabled: boolean) => {
        if (enabled) controller.abort(new Error("Owner stopped movement"));
      });
      Object.assign(fake.bot, { setControlState });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const noPath = new Error("No path to the goal!");
      noPath.name = "NoPath";
      const goto = vi
        .spyOn(fake.bot.pathfinder, "goto")
        .mockRejectedValueOnce(noPath);

      const resultPromise = body.execute(
        {
          kind: "move_relative",
          offset: { x: 3, y: 0, z: 0 },
          range: 1,
        },
        controller.signal,
      );
      await vi.advanceTimersByTimeAsync(0);
      const result = await resultPromise;

      expect(result.status).toBe("interrupted");
      expect(setControlState).toHaveBeenCalledWith("right", true);
      expect(setControlState).toHaveBeenLastCalledWith("right", false);
      expect(goto).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the relative lead input when death and respawn change the bot life", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      let changedLife = false;
      const setControlState = vi.fn((_control: string, enabled: boolean) => {
        if (!enabled || changedLife) return;
        changedLife = true;
        fake.bot.health = 0;
        fake.bot.emit("health");
        fake.bot.emit("death");
        fake.bot.health = 20;
        fake.bot.emit("spawn");
      });
      Object.assign(fake.bot, { setControlState });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const noPath = new Error("No path to the goal!");
      noPath.name = "NoPath";
      const goto = vi
        .spyOn(fake.bot.pathfinder, "goto")
        .mockRejectedValueOnce(noPath);

      const resultPromise = body.execute({
        kind: "move_relative",
        offset: { x: 3, y: 0, z: 0 },
        range: 1,
      });
      await vi.advanceTimersByTimeAsync(0);
      const result = await resultPromise;

      expect(result.status).toBe("interrupted");
      expect(result.sameLife).toBe(false);
      expect(
        setControlState.mock.calls.filter(([, enabled]) => enabled),
      ).toHaveLength(1);
      expect(setControlState).toHaveBeenLastCalledWith("right", false);
      expect(goto).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not claim a relative move succeeded without observed arrival", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({
      kind: "move_relative",
      offset: { x: 6, y: 0, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("unverified");
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });

  it("does not claim a relative move succeeded when already within arrival range without moving", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({
      kind: "move_relative",
      offset: { x: 1.1, y: 0, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("unverified");
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
  });
  it("limits sprint to the checked potion escape even when travel rejects", async () => {
    const fake = makeFakeBot();
    const movements = { allowSprinting: false };
    Object.assign(fake.bot.pathfinder, { movements });
    const body = new MineflayerPlayerBody(() => fake.bot);
    const flags: boolean[] = [];
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementation(async () => {
      flags.push(movements.allowSprinting);
      throw new Error("NoPath: No path to the goal!");
    });
    const op = {
      kind: "move_to",
      position: { x: 5, y: 64, z: 0 },
      range: 1,
    } as const;
    await body.execute(op, undefined, false, { escapeSprint: true });
    expect(movements.allowSprinting).toBe(false);
    await body.execute(op);
    expect(flags).toEqual([true, false]);
  });

  it("removes the move_to path listener when goto rejects", async () => {
    const fake = makeFakeBot();
    const setControlState = vi.fn();
    Object.assign(fake.bot, { setControlState });
    const body = new MineflayerPlayerBody(() => fake.bot);
    vi.spyOn(fake.bot.pathfinder, "goto").mockRejectedValueOnce(
      new Error("NoPath: No path to the goal!"),
    );

    const result = await body.execute({
      kind: "move_to",
      position: { x: 5, y: 64, z: 0 },
      range: 1,
    });

    expect(result.status).toBe("failed");
    expect(pathUpdateListenerCount(fake.bot)).toBe(0);
    expect(setControlState).not.toHaveBeenCalledWith("right", true);
  });

  it("waits briefly after native dig completion for a delayed target server update", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const dig = beginPendingDig(fake, 7_500);
      await dig.started;
      let completed = false;
      void dig.result.then(() => {
        completed = true;
      });
      setTimeout(() => dig.resolveNative(), 7_500);
      setTimeout(() => dig.sendServerAirUpdate(), 9_500);

      await vi.advanceTimersByTimeAsync(9_499);
      expect(completed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      const result = await dig.result;
      expect(result.status).toBe("successful");
      expect(result.recoveryRequired).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps dig unverified when only an acknowledgement and another block update arrive", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const dig = beginPendingDig(fake, 7_500);
      await dig.started;
      setTimeout(() => dig.resolveNative(), 7_500);
      setTimeout(() => {
        (fake.bot._client as unknown as EventEmitter).emit(
          "acknowledge_player_digging",
          { sequenceId: 1 },
        );
      }, 8_000);
      setTimeout(() => {
        (fake.bot._client as unknown as EventEmitter).emit("block_change", {
          location: { x: 10, y: 64, z: 10 },
          type: 0,
        });
      }, 8_500);

      await vi.advanceTimersByTimeAsync(12_500);
      const result = await dig.result;

      expect(result.status).toBe("unverified");
      expect(result.recoveryRequired).toBe(false);
      expect(fake.bot.stopDigging).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("interrupts a pending dig on an exposed creeper behind the miner only once", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const bot = fake.bot;
      registerFakeZombie(fake);
      addFakeZombieEntity(fake);
      Object.assign(bot.registry.entitiesByName, {
        creeper: { name: "creeper", type: "hostile", category: "Hostile mobs" },
      });
      const mob = addFakeZombieEntity(fake, 3);
      Object.assign(mob, { name: "creeper", health: 20 });
      mob.position.set(0, 64, 9);
      const controller = new AbortController();
      const interrupt = vi.fn(() => controller.abort());
      const dig = beginPendingDig(fake, 7500, controller.signal, {
        watchDig: {
          accept: (name, distance) => name === "creeper" && distance <= 8,
          interrupt,
        },
      });
      await dig.started;
      bot.emit("physicsTick");
      const ray = vi
        .spyOn(bot.world, "raycast")
        .mockReturnValue(
          {} as NonNullable<ReturnType<typeof bot.world.raycast>>,
        );
      mob.position.set(0, 64, 5);
      bot.emit("physicsTick");
      ray.mockRestore();
      mob.health = 0;
      bot.emit("physicsTick");
      expect(interrupt).not.toHaveBeenCalled();
      mob.health = 20;
      bot.emit("physicsTick");
      expect(interrupt).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(200);
      expect((await dig.result).status).toBe("interrupted");
      expect(bot.stopDigging).toHaveBeenCalledOnce();
      bot.emit("physicsTick");
      expect(interrupt).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the post-dig server update wait immediately on abort", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const controller = new AbortController();
      const dig = beginPendingDig(fake, 7_500, controller.signal);
      await dig.started;
      dig.resolveNative();
      await vi.advanceTimersByTimeAsync(100);

      controller.abort(new Error("test stop"));
      const result = await dig.result;

      expect(result.status).toBe("interrupted");
      expect(result.recoveryRequired).toBe(false);
      expect(fake.bot.stopDigging).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits past 35 seconds for a slow dig and requires the server block update", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const dig = beginPendingDig(fake, 37_500);
      await dig.started;
      let completed = false;
      void dig.result.then(() => {
        completed = true;
      });
      setTimeout(() => dig.completeWithServerUpdate(), 40_000);

      await vi.advanceTimersByTimeAsync(35_000);
      expect(fake.bot.stopDigging).not.toHaveBeenCalled();
      expect(completed).toBe(false);

      await vi.advanceTimersByTimeAsync(5_000);
      const result = await dig.result;
      expect(result.status).toBe("successful");
      expect(result.recoveryRequired).toBe(false);
      expect(fake.bot.stopDigging).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([0, 10_000, Number.NaN, Number.POSITIVE_INFINITY, -1])(
    "keeps a %s ms or invalid dig estimate at the 35-second floor",
    async (estimateMs) => {
      vi.useFakeTimers();
      try {
        const fake = makeFakeBot();
        const dig = beginPendingDig(fake, estimateMs);
        await dig.started;

        await vi.advanceTimersByTimeAsync(34_999);
        expect(fake.bot.stopDigging).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        const result = await dig.result;

        expect(result.status).toBe("unverified");
        expect(result.recoveryRequired).toBe(false);
        expect(fake.bot.stopDigging).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("caps a dig estimate at five minutes without treating timeout as success", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const dig = beginPendingDig(fake, 600_000);
      await dig.started;

      await vi.advanceTimersByTimeAsync(299_999);
      expect(fake.bot.stopDigging).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      const result = await dig.result;

      expect(result.status).toBe("unverified");
      expect(result.recoveryRequired).toBe(false);
      expect(fake.bot.stopDigging).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a pending dig immediately on abort and keeps it interrupted", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      const controller = new AbortController();
      const dig = beginPendingDig(fake, 37_500, controller.signal);
      await dig.started;

      controller.abort(new Error("test stop"));
      const result = await dig.result;

      expect(result.status).toBe("interrupted");
      expect(result.recoveryRequired).toBe(false);
      expect(fake.bot.stopDigging).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks the herd after aiming and withholds an attack on a lone cow", async () => {
    const fake = makeFakeBot();
    const target = {
      id: 2,
      name: "cow",
      type: "mob",
      metadata: [],
      position: new Vec3(0, 64, -2),
      velocity: new Vec3(0, 0, 0),
      height: 1.4,
    };
    Object.assign(fake.bot.registry.entitiesByName, {
      cow: { metadataKeys: ["baby"] },
    });
    Object.assign(fake.bot.entities, { 2: target });
    const context = vi.fn(() => ({ managed: false, stores: "empty" as const }));
    const body = new MineflayerPlayerBody(
      () => fake.bot,
      undefined,
      undefined,
      context,
    );
    const result = await body.execute({ kind: "attack", entityId: 2 });
    expect(context).toHaveBeenCalledOnce();
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("動物の保全");
    expect(fake.bot.attack).not.toHaveBeenCalled();
  });

  it("uses source-attributed server hit events and distinguishes a hit from target death", async () => {
    const fake = makeFakeBot();
    const target = {
      id: 2,
      name: "zombie",
      type: "mob",
      position: new Vec3(0, 64, -2),
      velocity: new Vec3(0, 0, 0),
      height: 1.4,
    };
    const otherPlayer = { id: 4 };
    Object.assign(fake.bot, {
      entities: {
        1: (fake.bot as unknown as { entity: unknown }).entity,
        2: target,
      },
    });
    const botEvents = fake.bot as unknown as EventEmitter;
    const body = new MineflayerPlayerBody(() => fake.bot);
    vi.mocked(fake.bot.attack).mockImplementationOnce((entity) => {
      botEvents.emit("entityHurt", entity, otherPlayer);
    });
    const unrelatedHit = await body.execute({ kind: "attack", entityId: 2 });
    expect(unrelatedHit.status).toBe("unverified");

    vi.mocked(fake.bot.attack).mockImplementationOnce((entity) => {
      botEvents.emit("entityHurt", entity, undefined);
    });
    const sourceLessHit = await body.execute({
      kind: "attack",
      entityId: 2,
    });
    expect(sourceLessHit.status).toBe("unverified");
    expect(sourceLessHit.observedEffect).toBeUndefined();

    vi.mocked(fake.bot.attack).mockImplementationOnce((entity) => {
      botEvents.emit("entityHurt", entity, fake.bot.entity);
    });
    const hit = await body.execute({ kind: "attack", entityId: 2 });
    expect(hit.status).toBe("successful");
    expect(hit.observedEffect).toEqual({ type: "entity_hit", entityId: 2 });

    vi.mocked(fake.bot.attack).mockImplementationOnce((entity) => {
      botEvents.emit("entityHurt", entity, fake.bot.entity);
      botEvents.emit("entityDead", entity);
    });
    const killed = await body.execute({ kind: "attack", entityId: 2 });
    expect(killed.status).toBe("successful");
    expect(killed.observedEffect).toEqual({ type: "entity_died", entityId: 2 });
  });

  function swordNearGuard(weapon = "stone_sword", gap = 1.2) {
    const fake = makeFakeBot();
    const target = addFakeZombieEntity(fake);
    registerFakeZombie(fake);
    const golem = addFakeZombieEntity(fake, 3);
    Object.assign(golem, {
      name: "iron_golem",
      position: target.position.offset(gap, 0, 0),
    });
    setInventorySlotItem(fake, 36, weapon, 1);
    Object.assign(fake.bot, {
      heldItem: fake.bot.inventory.slots[36],
      getControlState: () => false,
    });
    fake.bot.entity.onGround = true;
    return { fake, target };
  }

  it.each(["stop", "replaced", "blocked"])(
    "cancels an unsafe swing during lift: %s",
    async (reason) => {
      const { fake, target } = swordNearGuard();
      const controller = new AbortController();
      const events = fake.bot as unknown as EventEmitter;
      const action = new MineflayerPlayerBody(() => fake.bot).execute(
        { kind: "attack", entityId: target.id },
        controller.signal,
      );
      await vi.waitFor(() =>
        expect(fake.bot.setControlState).toHaveBeenCalledWith("jump", true),
      );
      if (reason === "stop") controller.abort();
      if (reason === "replaced") {
        fake.bot.entity.onGround = false;
        addFakeZombieEntity(fake, target.id);
      }
      events.emit("physicsTick");
      const result = await action;
      expect(result.status).not.toBe("successful");
      expect(fake.bot.attack).not.toHaveBeenCalled();
      expect(fake.bot.setControlState).toHaveBeenCalledWith("jump", false);
    },
  );

  it.each([
    ["stone_sword", 1.2, true],
    ["stone_sword", 4, false],
    ["stone_axe", 1.2, false],
  ] as const)(
    "keeps the melee target with %s and a golem %s blocks to the side",
    async (weapon, gap, lift) => {
      const { fake, target } = swordNearGuard(weapon, gap);
      const events = fake.bot as unknown as EventEmitter;
      vi.mocked(fake.bot.setControlState).mockImplementation(
        (control, value) => {
          if (control === "jump" && value) {
            fake.bot.entity.onGround = false;
            setTimeout(() => events.emit("physicsTick"), 0);
          }
        },
      );
      const hits: boolean[] = [];
      vi.mocked(fake.bot.attack).mockImplementation((e) => {
        hits.push(fake.bot.entity.onGround);
        events.emit("entityHurt", e, fake.bot.entity);
      });
      const result = await new MineflayerPlayerBody(() => fake.bot).execute({
        kind: "attack",
        entityId: target.id,
      });
      expect(result.status).toBe("successful");
      expect(hits).toEqual([!lift]);
      expect(fake.bot.attack).toHaveBeenCalledWith(target);
      if (lift)
        expect(fake.bot.setControlState).toHaveBeenCalledWith("jump", false);
      else
        expect(fake.bot.setControlState).not.toHaveBeenCalledWith("jump", true);
    },
  );

  it("forces a body aim and waits for physicsTick before a normal attack", async () => {
    const fake = makeFakeBot();
    const target = addFakeZombieEntity(fake);
    registerFakeZombie(fake);
    fake.bot.entity.pitch = 1.4;
    expect(
      observePlayerBody(fake.bot, undefined).perception.entities.some(
        (entity) => entity.id === target.id,
      ),
    ).toBe(false);

    const botEvents = fake.bot as unknown as EventEmitter;
    let aimedPoint: Vec3 | undefined;
    let forcedLook = false;
    const lookAt = vi.fn(async (point: Vec3, force?: boolean) => {
      aimedPoint = point;
      forcedLook = force === true;
      const delta = point.minus(fake.bot.entity.position.offset(0, 1.62, 0));
      fake.bot.entity.yaw = Math.atan2(-delta.x, -delta.z);
      fake.bot.entity.pitch = Math.atan2(delta.y, Math.hypot(delta.x, delta.z));
    });
    const attack = vi.fn((entity: Entity) => {
      botEvents.emit("entityHurt", entity, fake.bot.entity);
    });
    Object.assign(fake.bot, { lookAt, attack });

    const pending = new MineflayerPlayerBody(() => fake.bot).execute({
      kind: "attack",
      entityId: target.id,
    });
    await vi.waitFor(() => expect(lookAt).toHaveBeenCalledTimes(1));
    expect(attack).not.toHaveBeenCalled();
    botEvents.emit("physicsTick");
    const result = await pending;

    expect(result.status).toBe("successful");
    expect(aimedPoint).toEqual(
      target.position.offset(0, target.height * 0.55, 0),
    );
    expect(forcedLook).toBe(true);
    expect(attack).toHaveBeenCalledTimes(1);
  });

  it("does not attack when the owner aborts while waiting for physicsTick", async () => {
    const fake = makeFakeBot();
    const target = addFakeZombieEntity(fake);
    registerFakeZombie(fake);
    const botEvents = fake.bot as unknown as EventEmitter;
    const lookAt = vi.fn(async () => undefined);
    const attack = vi.fn();
    Object.assign(fake.bot, { lookAt, attack });
    const controller = new AbortController();
    const pending = new MineflayerPlayerBody(() => fake.bot).execute(
      { kind: "attack", entityId: target.id },
      controller.signal,
    );

    await vi.waitFor(() => expect(lookAt).toHaveBeenCalledTimes(1));
    expect(attack).not.toHaveBeenCalled();
    controller.abort(new Error("Owner stopped the action"));
    const result = await pending;
    botEvents.emit("physicsTick");

    expect(result.status).toBe("interrupted");
    expect(attack).not.toHaveBeenCalled();
    expect(fake.bot.listenerCount("physicsTick")).toBe(0);
  });

  it("uses a visible entity with an empty hand without throwing", async () => {
    const fake = makeFakeBot();
    const target = {
      id: 2,
      name: "cow",
      type: "mob",
      position: new Vec3(0, 64, -2),
      velocity: new Vec3(0, 0, 0),
      height: 1.4,
    };
    Object.assign(fake.bot, {
      entities: {
        1: (fake.bot as unknown as { entity: unknown }).entity,
        2: target,
      },
      heldItem: null,
    });

    const body = new MineflayerPlayerBody(() => fake.bot);
    const result = await body.execute({
      kind: "use",
      target: { kind: "entity", entityId: 2 },
    });

    expect(result.status).toBe("unverified");
    expect(result.observedEffect).toBeUndefined();
  });

  it("confirms a block-use transition when result observations omit the target", async () => {
    const fake = makeFakeBot();
    const target = new Vec3(0, 64, -2);
    const targetKey = "0,64,-2";
    const closed = makeBlock("oak_door", 701, target);
    closed.getProperties = () => ({ half: "lower", open: false });
    fake.blocks.set(targetKey, closed);
    fake.candidates.push(target);
    Object.assign(fake.bot.registry.blocksByStateId, {
      701: { name: "oak_door" },
      702: { name: "oak_door" },
    });

    const body = new MineflayerPlayerBody(() => fake.bot);
    const observation = observePlayerBody(fake.bot, "owner");
    const resultObservation = {
      ...observation,
      perception: {
        ...observation.perception,
        blocks: observation.perception.blocks.filter(
          (block) =>
            block.position.x !== target.x ||
            block.position.y !== target.y ||
            block.position.z !== target.z,
        ),
      },
    };
    vi.spyOn(
      body as unknown as {
        safeObserve: (bot: Bot) => ReturnType<typeof observePlayerBody> | null;
      },
      "safeObserve",
    ).mockReturnValue(resultObservation);

    const client = (
      fake.bot as Bot & {
        _client: EventEmitter & {
          write: (event: string, packet: unknown) => void;
        };
      }
    )._client;
    vi.spyOn(client, "write").mockImplementation((event) => {
      if (event !== "block_place") return;
      setTimeout(() => {
        const opened = makeBlock("oak_door", 702, target);
        opened.getProperties = () => ({ half: "lower", open: true });
        fake.blocks.set(targetKey, opened);
        client.emit("block_change", { location: target, type: 702 });
      }, 10);
    });

    const result = await body.execute({
      kind: "use",
      target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
    });

    expect(result.before?.perception.blocks).not.toContainEqual(
      expect.objectContaining({ position: { x: 0, y: 64, z: -2 } }),
    );
    expect(result.after?.perception.blocks).not.toContainEqual(
      expect.objectContaining({ position: { x: 0, y: 64, z: -2 } }),
    );
    expect(result.sameLife).toBe(true);
    expect(result.status).toBe("successful");
  });

  it.each(["shield", "empty", "already", "cancel"])(
    "tills without swapping the off-hand and restores posture: %s",
    async (mode) => {
      const fake = makeFakeBot();
      const target = new Vec3(0, 64, -2);
      fake.blocks.set("0,64,-2", makeBlock("grass_block", 711, target));
      fake.candidates.push(target);
      Object.assign(fake.bot.registry.blocksByStateId, {
        711: { name: "grass_block" },
        712: { name: "farmland" },
      });
      if (mode !== "empty") setInventorySlotItem(fake, 45, "shield", 1);
      const original = fake.bot.inventory.slots[45];
      let crouched = mode === "already";
      const changes: boolean[] = [];
      Object.assign(fake.bot, {
        heldItem: { name: "wooden_hoe", count: 1 },
        getControlState: () => crouched,
        setControlState: (name: string, on: boolean) => {
          if (name === "sneak") {
            crouched = on;
            changes.push(on);
          }
        },
      });
      const sent: boolean[] = [];
      const client = fake.bot._client;
      vi.spyOn(client, "write").mockImplementation((event) => {
        if (event !== "block_place") return;
        sent.push(crouched);
        fake.blocks.set("0,64,-2", makeBlock("farmland", 712, target));
        client.emit("block_change", { location: target, type: 712 });
      });
      const result = await new MineflayerPlayerBody(() => fake.bot).execute(
        {
          kind: "use",
          target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
        },
        undefined,
        false,
        { confirmTilling: () => mode !== "cancel" },
      );
      expect(sent).toEqual(mode === "cancel" ? [] : [mode !== "empty"]);
      expect(changes).toEqual(
        mode === "shield" || mode === "cancel" ? [true, false] : [],
      );
      expect(crouched).toBe(mode === "already");
      expect(fake.bot.inventory.slots[45]).toBe(original);
      expect(result.status).toBe(mode === "cancel" ? "failed" : "successful");
    },
  );

  it("requires a changed target state and the same life for block-use success", async () => {
    const runDoorUse = async (
      unknownInitialState: boolean,
      opened: boolean,
      crossLife = false,
    ): Promise<PlayerOperationResult> => {
      const fake = makeFakeBot();
      const target = new Vec3(0, 64, -2);
      const targetKey = "0,64,-2";
      const stateId = 711;
      const updatedStateId = opened ? 712 : stateId;
      const door = makeBlock("oak_door", stateId, target);
      door.getProperties = () => ({ half: "lower", open: false });
      fake.blocks.set(targetKey, door);
      fake.candidates.push(target);
      Object.assign(fake.bot.registry.blocksByStateId, {
        711: { name: "oak_door" },
        712: { name: "oak_door" },
      });
      if (unknownInitialState) {
        const readBlockAt = fake.bot.blockAt.bind(fake.bot);
        let firstRead = true;
        vi.spyOn(fake.bot, "blockAt").mockImplementation((position) => {
          if (firstRead) {
            firstRead = false;
            return null;
          }
          return readBlockAt(position);
        });
      }

      const client = (
        fake.bot as Bot & {
          _client: EventEmitter & {
            write: (event: string, packet: unknown) => void;
          };
        }
      )._client;
      vi.spyOn(client, "write").mockImplementation((event) => {
        if (event !== "block_place") return;
        if (crossLife) {
          fake.bot.health = 0;
          fake.bot.emit("health");
        }
        if (opened) {
          const openedDoor = makeBlock("oak_door", updatedStateId, target);
          openedDoor.getProperties = () => ({ half: "lower", open: true });
          fake.blocks.set(targetKey, openedDoor);
        }
        client.emit("block_change", {
          location: target,
          type: updatedStateId,
        });
      });

      return new MineflayerPlayerBody(() => fake.bot).execute({
        kind: "use",
        target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
      });
    };

    const unchanged = await runDoorUse(false, false);
    const unknown = await runDoorUse(true, true);
    const crossedLife = await runDoorUse(false, true, true);

    expect(unchanged.status).toBe("unverified");
    expect(unknown.status).toBe("unverified");
    expect(crossedLife.sameLife).toBe(false);
    expect(crossedLife.status).toBe("unverified");
  });

  it.each([
    "confirmed",
    "stopped",
    "replaced",
    "hurt",
    "player",
    "unknown",
    "different",
    "unrelated",
  ])(
    "checks local ranged contact and server attribution through item use (%s)",
    async (mode) => {
      const fake = makeFakeBot(),
        bot = fake.bot;
      const mob = addFakeZombieEntity(fake);
      Object.assign(mob, {
        name: "creeper",
        health: 20,
        position: new Vec3(0, 64, -9),
      });
      Object.assign(bot.registry.entitiesByName, {
        creeper: { name: "creeper", type: "hostile", category: "Hostile mobs" },
      });
      Object.assign(bot.registry.itemsByName, { arrow: { id: 123 } });
      setInventorySlotItem(fake, 36, "crossbow", 1);
      const componentMap = new Map();
      if (mode !== "stopped")
        componentMap.set("charged_projectiles", {
          data: { projectiles: [{ itemId: mode === "different" ? 456 : 123 }] },
        });
      Object.assign(bot, {
        heldItem: {
          name: "crossbow",
          componentMap: mode === "unknown" ? undefined : componentMap,
        },
      });
      const body = new MineflayerPlayerBody(() => bot);
      body.onEvent(() => undefined);
      const controller = new AbortController();
      const events = bot as unknown as EventEmitter;
      const listeners = events.listenerCount("entityHurt");
      bot.once("physicsTick", () => {
        if (mode === "replaced") addFakeZombieEntity(fake);
        if (mode === "hurt") Object.assign(bot, { health: 8 });
        if (mode === "player")
          Object.assign(addFakeZombieEntity(fake, 3), {
            name: "player",
            type: "player",
            username: "Other",
          });
      });
      vi.mocked(bot.activateItem).mockImplementation(() => {
        if (mode === "stopped") controller.abort();
        else
          events.emit(
            "entityHurt",
            mob,
            mode === "unrelated" ? undefined : bot.entity,
          );
      });
      const result = await body.execute(
        {
          kind: "use",
          target: { kind: "item", offHand: false, holdTicks: 28 },
        },
        controller.signal,
        false,
        { rangedContact: mob.id, sameContact: body.trackContact(mob.id) },
      );
      const hit = mode === "confirmed" || mode === "hurt";
      expect(result.status === "successful").toBe(hit);
      if (hit)
        expect(result.observedEffect).toEqual({
          type: "entity_hit",
          entityId: mob.id,
        });
      if (mode === "stopped") expect(result.status).toBe("interrupted");
      expect(bot.activateItem).toHaveBeenCalledTimes(
        ["stopped", "confirmed", "hurt", "unrelated"].includes(mode) ? 1 : 0,
      );
      expect(events.listenerCount("entityHurt")).toBe(listeners);
      expect(bot.deactivateItem).toHaveBeenCalled();
    },
  );

  it.each(["blocked", "other", "quiet", "died"])(
    "requires own-life shield evidence and detaches listeners (%s)",
    async (event) => {
      const fake = makeFakeBot();
      setInventorySlotItem(fake, 45, "shield", 1);
      const body = new MineflayerPlayerBody(() => fake.bot);
      body.onEvent(() => undefined);
      const client = fake.bot._client as unknown as EventEmitter;
      const before = client.listenerCount("entity_status");
      vi.mocked(fake.bot.activateItem).mockImplementationOnce(() => {
        if (event !== "quiet")
          client.emit("entity_status", {
            entityId: fake.bot.entity.id + (event === "other" ? 1 : 0),
            entityStatus: 29,
          });
        if (event === "died")
          (fake.bot as unknown as EventEmitter).emit("death");
      });
      const result = await body.execute({
        kind: "use",
        target: { kind: "item", offHand: true, holdTicks: 2 },
      });
      expect(result.status === "successful").toBe(event === "blocked");
      expect(client.listenerCount("entity_status")).toBe(before);
      expect(fake.bot.deactivateItem).toHaveBeenCalled();
    },
  );

  it("defaults item use to four ticks and keeps unobserved effects unverified", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      fake.bot.inventory.slots[36] = { name: "snowball", count: 1 } as never;
      let markActivated!: () => void;
      const activated = new Promise<void>((resolve) => {
        markActivated = resolve;
      });
      vi.mocked(fake.bot.activateItem).mockImplementationOnce(() => {
        markActivated();
      });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const operation = playerOperationSchema.parse({
        kind: "use",
        target: { kind: "item" },
      });
      if (operation.kind !== "use" || operation.target.kind !== "item")
        throw new Error("Expected a parsed item-use operation");
      expect(operation.target.holdTicks).toBe(4);

      const resultPromise = body.execute(operation);
      await activated;
      await vi.advanceTimersByTimeAsync(199);
      expect(fake.bot.deactivateItem).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      const result = await resultPromise;
      expect(fake.bot.activateItem).toHaveBeenCalledWith(false);
      expect(fake.bot.deactivateItem).toHaveBeenCalledTimes(1);
      expect(result.status).toBe("unverified");
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds item use beyond the default and releases it immediately on cancellation", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      fake.bot.inventory.slots[36] = { name: "snowball", count: 1 } as never;
      let markActivated!: () => void;
      const activated = new Promise<void>((resolve) => {
        markActivated = resolve;
      });
      vi.mocked(fake.bot.activateItem).mockImplementationOnce(() => {
        markActivated();
      });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const controller = new AbortController();
      const operation = playerOperationSchema.parse({
        kind: "use",
        target: { kind: "item", holdTicks: 40 },
      });
      const resultPromise = body.execute(operation, controller.signal);
      await activated;
      await vi.advanceTimersByTimeAsync(200);
      expect(fake.bot.deactivateItem).not.toHaveBeenCalled();

      controller.abort(new Error("test stop"));
      const result = await resultPromise;
      expect(result.status).toBe("interrupted");
      expect(result.recoveryRequired).toBe(false);
      expect(fake.bot.deactivateItem).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("quarantines an unsettled native action and admits a replacement only after it settles", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      let resolveNative!: () => void;
      let announceStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        announceStarted = resolve;
      });
      vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(() => {
        announceStarted();
        return new Promise<void>((resolve) => {
          resolveNative = resolve;
        });
      });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const controller = new AbortController();
      const operation = body.execute(
        {
          kind: "move_to",
          position: { x: 5, y: 64, z: 0 },
          range: 1,
        },
        controller.signal,
      );
      await started;
      controller.abort(new Error("test stop"));
      expect(pathUpdateListenerCount(fake.bot)).toBe(0);
      await vi.advanceTimersByTimeAsync(2_000);
      const interrupted = await operation;
      expect(interrupted.status).toBe("interrupted");
      expect(interrupted.recoveryRequired).toBe(true);
      await expect(body.execute({ kind: "window_close" })).rejects.toThrow(
        /still settling/,
      );

      resolveNative();
      await Promise.resolve();
      await Promise.resolve();
      expect(pathUpdateListenerCount(fake.bot)).toBe(0);
      const replacement = await body.execute({
        kind: "look",
        target: { x: 0, y: 65, z: -2 },
      });
      expect(replacement.recoveryRequired).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["stuck", "settled", "stopped", "disconnected"] as const)(
    "only recycles the session still holding a window request (%s)",
    async (mode) => {
      vi.useFakeTimers();
      try {
        const fake = makeFakeBot({ deferWindowOpen: true });
        const end = vi.fn();
        fake.bot.end = end;
        const target = new Vec3(0, 64, -2);
        fake.blocks.set("0,64,-2", makeBlock("brewing_stand", 2, target));
        fake.candidates.push(target);
        fake.setWindow(makeWindow());
        let allowed = true;
        let current = fake.bot;
        const body = new MineflayerPlayerBody(
          () => current,
          undefined,
          undefined,
          undefined,
          () => allowed,
        );
        const pending = body.execute({
          kind: "open_window",
          target: { kind: "block", position: target },
        });
        await vi.advanceTimersByTimeAsync(17_100);
        expect((await pending).recoveryRequired).toBe(true);
        expect(end).not.toHaveBeenCalled();
        if (mode === "settled") fake.emitWindowOpen();
        if (mode === "stopped") allowed = false;
        if (mode === "disconnected") fake.bot.emit("end", "external");
        await vi.advanceTimersByTimeAsync(1100);
        if (mode === "stuck") {
          expect(end).toHaveBeenCalledTimes(1);
          await expect(body.execute({ kind: "window_close" })).rejects.toThrow(
            /still settling/,
          );
          fake.bot.emit("end", "lost session");
          const next = makeFakeBot({ deferWindowOpen: true });
          current = next.bot;
          current.end = end;
          next.blocks.set("0,64,-2", makeBlock("brewing_stand", 2, target));
          next.candidates.push(target);
          next.setWindow(makeWindow());
          body.attach(current);
          const retry = body.execute({
            kind: "open_window",
            target: { kind: "block", position: target },
          });
          await vi.advanceTimersByTimeAsync(59_000);
          expect((await retry).recoveryRequired).toBe(true);
          expect(end).toHaveBeenCalledTimes(1);
          await vi.advanceTimersByTimeAsync(1_000);
          expect(end).toHaveBeenCalledTimes(2);
        } else expect(end).not.toHaveBeenCalled();
        if (mode !== "disconnected") current.emit("end", "cleanup");
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("opens and exposes a generic brewing window and verifies a specific slot click", async () => {
    const fake = makeFakeBot();
    const target = new Vec3(0, 64, -2);
    fake.blocks.set("0,64,-2", makeBlock("brewing_stand", 2, target));
    fake.candidates.push(target);
    const window = makeWindow();
    fake.setWindow(window);
    const body = new MineflayerPlayerBody(() => fake.bot);
    const opened = await body.execute({
      kind: "open_window",
      target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
    });
    expect(opened.status).toBe("successful");
    const observedWindow = await body.observe();
    expect(observedWindow.window?.type).toBe("minecraft:brewing_stand");
    expect(observedWindow.window?.slots).toHaveLength(41);

    window.slots[0] = {
      type: potionItem().type,
      name: "potion",
      count: 1,
      metadata: 0,
      maxDurability: 0,
      durabilityUsed: 0,
      enchants: [],
      customName: null,
    } as never;
    vi.mocked(fake.bot.clickWindow).mockImplementationOnce(
      async (slot: number) => {
        window.selectedItem = window.slots[slot] as never;
        window.slots[slot] = null;
      },
    );
    const clicked = await body.execute({
      kind: "window_click",
      slot: 0,
      button: 0,
      mode: 0,
    });
    expect(clicked.status).toBe("successful");
  });

  it.each([
    { kind: "window_close" },
    {
      kind: "window_transfer",
      item: "bread",
      direction: "window_to_inventory",
      count: 1,
    },
  ] as const)(
    "rejects replacement windows before upkeep $kind",
    async (operation) => {
      const fake = makeFakeBot();
      const window = makeWindow();
      fake.setWindow(window);
      fake.emitWindowOpen();
      const body = new MineflayerPlayerBody(() => fake.bot);
      const result = await body.execute(operation, undefined, false, {
        upkeepWindow: {
          id: window.id + 1,
          type: String(window.type),
          inventoryStart: window.inventoryStart,
          inventoryEnd: window.inventoryEnd,
        },
      });
      expect(result.status).toBe("failed");
      expect(result.detail).toContain("Upkeep window changed");
      expect(fake.bot.closeWindow).not.toHaveBeenCalled();
      expect(fake.bot.clickWindow).not.toHaveBeenCalled();
    },
  );

  it.each(["id", "type", "cursor"])(
    "protects a changed inspection %s at dispatch",
    async (mode) => {
      const fake = makeFakeBot();
      const window = makeWindow();
      window.type = "minecraft:generic_9x3";
      if (mode === "cursor")
        window.selectedItem = {
          type: potionItem().type,
          name: "potion",
          count: 1,
          metadata: 0,
          maxDurability: 0,
          durabilityUsed: 0,
          enchants: [],
          customName: null,
        } as never;
      fake.setWindow(window);
      fake.emitWindowOpen();
      const body = new MineflayerPlayerBody(() => fake.bot);
      const closed = await body.execute(
        { kind: "window_close" },
        undefined,
        true,
        {
          closeInspection: {
            id: mode === "id" ? 8 : window.id,
            type: mode === "type" ? "chest" : window.type,
          },
        },
      );
      expect(closed.status).toBe("failed");
      expect(fake.bot.closeWindow).not.toHaveBeenCalled();
      expect(fake.bot.currentWindow).toBe(window);
    },
  );

  it("awaits a rejected async close and releases the operation for a replacement", async () => {
    const fake = makeFakeBot();
    fake.setWindow(makeWindow());
    fake.emitWindowOpen();
    const body = new MineflayerPlayerBody(() => fake.bot);
    vi.mocked(fake.bot.closeWindow).mockImplementationOnce(async () => {
      throw new Error("close acknowledgement failed");
    });

    const closed = await body.execute({ kind: "window_close" });
    expect(closed.status).toBe("failed");
    expect(fake.bot.closeWindow).toHaveBeenCalledOnce();
    expect(fake.bot.currentWindow).not.toBeNull();

    const retried = await body.execute({ kind: "window_close" });
    expect(retried.status).toBe("successful");
    expect(fake.bot.currentWindow).toBeNull();

    const replacement = await body.execute({
      kind: "look",
      target: { x: 0, y: 65, z: -2 },
    });
    expect(replacement.status).toBe("successful");
    expect(replacement.recoveryRequired).toBe(false);
  });

  it("removes the window waiter when cancellation happens before activation sends a packet", async () => {
    const fake = makeFakeBot();
    const target = new Vec3(0, 64, -2);
    fake.blocks.set("0,64,-2", makeBlock("brewing_stand", 2, target));
    fake.candidates.push(target);
    const window = makeWindow();
    fake.setWindow(window);
    let finishLook!: () => void;
    let looked!: () => void;
    const lookStarted = new Promise<void>((resolve) => (looked = resolve));
    const lookDeferred = new Promise<void>((resolve) => (finishLook = resolve));
    vi.mocked(fake.bot.lookAt).mockImplementationOnce(() => {
      looked();
      return lookDeferred;
    });
    const client = (
      fake.bot as Bot & {
        _client: EventEmitter & {
          write: (event: string, packet: unknown) => void;
        };
      }
    )._client;
    const write = vi.spyOn(client, "write");
    const body = new MineflayerPlayerBody(() => fake.bot);
    const controller = new AbortController();
    const pending = body.execute(
      {
        kind: "open_window",
        target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
      },
      controller.signal,
    );
    await lookStarted;
    controller.abort(new Error("cancel before packet"));
    const cancelled = await pending;
    expect(cancelled.status).toBe("interrupted");
    expect(cancelled.recoveryRequired).toBe(false);
    finishLook();
    await Promise.resolve();
    expect(write).not.toHaveBeenCalled();

    const replacement = await body.execute({
      kind: "open_window",
      target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
    });
    expect(replacement.status).toBe("successful");
    expect(fake.bot.closeWindow).not.toHaveBeenCalledWith(window);
  });

  it("keeps a late window quarantined after synchronous close throws until disconnect", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot({ deferWindowOpen: true });
      const target = new Vec3(0, 64, -2);
      fake.blocks.set("0,64,-2", makeBlock("brewing_stand", 2, target));
      fake.candidates.push(target);
      const lateWindow = makeWindow();
      fake.setWindow(lateWindow);
      vi.mocked(fake.bot.swingArm).mockImplementationOnce(() => {
        throw new Error("activation completion failed after packet dispatch");
      });
      const client = (
        fake.bot as Bot & {
          _client: EventEmitter & {
            write: (event: string, packet: unknown) => void;
          };
        }
      )._client;
      const write = vi.spyOn(client, "write");
      let currentBot = fake.bot;
      const body = new MineflayerPlayerBody(() => currentBot);
      const controller = new AbortController();
      const pending = body.execute(
        {
          kind: "open_window",
          target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
        },
        controller.signal,
      );
      await vi.waitFor(() =>
        expect(write).toHaveBeenCalledWith("block_place", expect.any(Object)),
      );
      const persistentWindowListeners =
        fake.bot.listenerCount("windowOpen") - 1;
      controller.abort(new Error("cancel after packet"));
      await vi.advanceTimersByTimeAsync(2_000);
      const cancelled = await pending;
      expect(cancelled.status).toBe("interrupted");
      expect(cancelled.recoveryRequired).toBe(true);
      await expect(body.execute({ kind: "window_close" })).rejects.toThrow(
        /still settling/,
      );

      vi.mocked(fake.bot.closeWindow).mockImplementationOnce(() => {
        throw new Error("late close threw before local release");
      });
      fake.emitWindowOpen();
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.bot.closeWindow).toHaveBeenCalledWith(lateWindow);
      expect(fake.bot.currentWindow).toBe(lateWindow);
      await expect(body.execute({ kind: "window_close" })).rejects.toThrow(
        /still settling/,
      );

      fake.bot.emit("end", "test disconnect");
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.bot.listenerCount("windowOpen")).toBe(
        persistentWindowListeners,
      );

      const next = makeFakeBot();
      currentBot = next.bot;
      body.attach(next.bot);
      const replacement = await body.execute({
        kind: "look",
        target: { x: 0, y: 65, z: -2 },
      });
      expect(replacement.status).toBe("successful");
    } finally {
      vi.useRealTimers();
    }
  });

  it("quarantines a sent window activation until its late window is closed", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot({ deferWindowOpen: true });
      const target = new Vec3(0, 64, -2);
      fake.blocks.set("0,64,-2", makeBlock("brewing_stand", 2, target));
      fake.candidates.push(target);
      const lateWindow = makeWindow();
      fake.setWindow(lateWindow);
      vi.mocked(fake.bot.swingArm).mockImplementationOnce(() => {
        throw new Error("activation completion failed after packet dispatch");
      });
      const client = (
        fake.bot as Bot & {
          _client: EventEmitter & {
            write: (event: string, packet: unknown) => void;
          };
        }
      )._client;
      const write = vi.spyOn(client, "write");
      const body = new MineflayerPlayerBody(() => fake.bot);
      const controller = new AbortController();
      const pending = body.execute(
        {
          kind: "open_window",
          target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
        },
        controller.signal,
      );
      await vi.waitFor(() =>
        expect(write).toHaveBeenCalledWith("block_place", expect.any(Object)),
      );
      controller.abort(new Error("cancel after packet"));
      await vi.advanceTimersByTimeAsync(2_000);
      const cancelled = await pending;
      expect(cancelled.status).toBe("interrupted");
      expect(cancelled.recoveryRequired).toBe(true);
      await expect(body.execute({ kind: "window_close" })).rejects.toThrow(
        /still settling/,
      );

      fake.emitWindowOpen();
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.bot.closeWindow).toHaveBeenCalledWith(lateWindow);
      expect(fake.bot.currentWindow).toBeNull();

      fake.resumeWindowOpen();
      const nextWindow = makeWindow(4);
      fake.setWindow(nextWindow);
      const replacement = await body.execute({
        kind: "open_window",
        target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
      });
      expect(replacement.status).toBe("successful");
      expect(fake.bot.closeWindow).not.toHaveBeenCalledWith(nextWindow);
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks entity-use packet dispatch before waiting for its late window", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot({ deferWindowOpen: true });
      const target = {
        id: 2,
        name: "cow",
        type: "mob",
        position: new Vec3(0, 64, -2),
        velocity: new Vec3(0, 0, 0),
        height: 1.4,
      };
      Object.assign(fake.bot, {
        entities: {
          1: (fake.bot as unknown as { entity: unknown }).entity,
          2: target,
        },
      });
      const lateWindow = makeWindow();
      fake.setWindow(lateWindow);
      const client = (
        fake.bot as Bot & {
          _client: EventEmitter & {
            write: (event: string, packet: unknown) => void;
          };
        }
      )._client;
      const write = vi.spyOn(client, "write");
      const body = new MineflayerPlayerBody(() => fake.bot);
      const controller = new AbortController();
      const pending = body.execute(
        { kind: "open_window", target: { kind: "entity", entityId: 2 } },
        controller.signal,
      );
      await vi.waitFor(() =>
        expect(write).toHaveBeenCalledWith(
          "use_entity",
          expect.objectContaining({ target: 2 }),
        ),
      );
      controller.abort(new Error("cancel entity open"));
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await pending).recoveryRequired).toBe(true);
      fake.emitWindowOpen();
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.bot.closeWindow).toHaveBeenCalledWith(lateWindow);
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles and disposes a pending window waiter on disconnect before reattaching", async () => {
    vi.useFakeTimers();
    try {
      const first = makeFakeBot({ deferWindowOpen: true });
      const target = new Vec3(0, 64, -2);
      first.blocks.set("0,64,-2", makeBlock("brewing_stand", 2, target));
      first.candidates.push(target);
      first.setWindow(makeWindow());
      const client = (
        first.bot as Bot & {
          _client: EventEmitter & {
            write: (event: string, packet: unknown) => void;
          };
        }
      )._client;
      const write = vi.spyOn(client, "write");
      let currentBot = first.bot;
      const body = new MineflayerPlayerBody(() => currentBot);
      const controller = new AbortController();
      const pending = body.execute(
        {
          kind: "open_window",
          target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
        },
        controller.signal,
      );
      await vi.waitFor(() =>
        expect(write).toHaveBeenCalledWith("block_place", expect.any(Object)),
      );
      const persistentWindowListeners =
        first.bot.listenerCount("windowOpen") - 1;
      controller.abort(new Error("cancel pending open"));
      first.bot.emit("end", "test disconnect");
      await vi.advanceTimersByTimeAsync(2_000);
      const cancelled = await pending;
      expect(cancelled.status).toBe("interrupted");
      expect(cancelled.recoveryRequired).toBe(false);
      expect(first.bot.listenerCount("windowOpen")).toBe(
        persistentWindowListeners,
      );

      const second = makeFakeBot();
      currentBot = second.bot;
      body.attach(second.bot);
      const replacement = await body.execute({
        kind: "look",
        target: { x: 0, y: 65, z: -2 },
      });
      expect(replacement.status).toBe("successful");
      expect(first.bot.listenerCount("windowOpen")).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a stopped body's pending window quarantined until the late window is closed", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot({ deferWindowOpen: true });
      const target = new Vec3(0, 64, -2);
      fake.blocks.set("0,64,-2", makeBlock("brewing_stand", 2, target));
      fake.candidates.push(target);
      const lateWindow = makeWindow();
      fake.setWindow(lateWindow);
      const body = new MineflayerPlayerBody(() => fake.bot);
      const client = (
        fake.bot as Bot & {
          _client: EventEmitter & {
            write: (event: string, packet: unknown) => void;
          };
        }
      )._client;
      const write = vi.spyOn(client, "write");
      const pending = body.execute({
        kind: "open_window",
        target: { kind: "block", position: { x: 0, y: 64, z: -2 } },
      });
      await vi.waitFor(() =>
        expect(write).toHaveBeenCalledWith("block_place", expect.any(Object)),
      );
      const stopping = body.stop();
      await vi.advanceTimersByTimeAsync(2_000);
      await stopping;
      const result = await pending;
      expect(result.status).toBe("interrupted");
      expect(result.recoveryRequired).toBe(true);
      expect(write).toHaveBeenCalledTimes(1);

      fake.emitWindowOpen();
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.bot.closeWindow).toHaveBeenCalledWith(lateWindow);
      expect(fake.bot.currentWindow).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a structured reason when a craft item is absent from the registry", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({
      kind: "craft",
      item: "unknown_item",
      count: 1,
    });

    expect(result.status).toBe("failed");
    expect(result.failureReason).toEqual({
      code: "unknown_registry_item",
      itemName: "unknown_item",
    });
  });

  it("returns a structured reason when a requested item is absent from inventory", async () => {
    const fake = makeFakeBot();
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({
      kind: "equip",
      item: "diamond_sword",
      destination: "hand",
    });

    expect(result.status).toBe("failed");
    expect(result.failureReason).toEqual({
      code: "item_not_in_inventory",
      itemName: "diamond_sword",
    });
  });

  it("reports no recipe for the current inventory and surface without guessing why", async () => {
    const fake = makeFakeBot();
    Object.assign(fake.bot.registry.itemsByName, {
      chest: { id: 1, name: "chest" },
    });
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({
      kind: "craft",
      item: "chest",
      count: 1,
    });

    expect(result.status).toBe("failed");
    expect(result.failureReason).toEqual({
      code: "no_recipe_for_current_inventory_and_surface",
      itemName: "chest",
    });
    expect(result.detail).toContain(
      "current inventory and available crafting surface",
    );
  });

  it("does not infer a structured cause from a generic craft rejection", async () => {
    const fake = makeFakeBot();
    configureFakeChestCraft(fake, async () => {
      throw new Error("server craft rejected");
    });
    const body = new MineflayerPlayerBody(() => fake.bot);

    const result = await body.execute({
      kind: "craft",
      item: "chest",
      count: 1,
    });

    expect(result.status).toBe("failed");
    expect(result.failureReason).toBeUndefined();
    expect(result.detail).toContain("server craft rejected");
  });

  it("confirms craft after a delayed inventory update", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      Object.assign(fake.inventory, {
        inventoryStart: 13,
        inventoryEnd: 38,
      });
      const craft = vi.fn(async () => {
        setTimeout(() => setInventorySlotItem(fake, 13, "chest", 1), 300);
      });
      configureFakeChestCraft(fake, craft);
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "craft",
        item: "chest",
        count: 1,
      });
      await vi.advanceTimersByTimeAsync(500);
      const result = await resultPromise;

      expect(craft).toHaveBeenCalledTimes(1);
      expect(result.status).toBe("successful");
      expect(result.before?.self.inventory).toHaveLength(0);
      expect(result.after?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "chest", count: 1, slot: 13 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { label: "result", slot: 0 },
    { label: "crafting grid", slot: 1 },
  ])("does not count a $label slot as crafted inventory", async ({ slot }) => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      Object.assign(fake.inventory, {
        inventoryStart: 13,
        inventoryEnd: 38,
      });
      configureFakeChestCraft(
        fake,
        vi.fn(async () => {
          setInventorySlotItem(fake, slot, "chest", 1);
        }),
      );
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "craft",
        item: "chest",
        count: 1,
      });
      await vi.advanceTimersByTimeAsync(1_100);
      const result = await resultPromise;

      expect(result.status).toBe("unverified");
      expect(result.after?.self.inventory).toContainEqual(
        expect.objectContaining({ name: "chest", count: 1, slot }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a craft unverified when its inventory count does not increase", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      configureFakeChestCraft(
        fake,
        vi.fn(async () => undefined),
      );
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "craft",
        item: "chest",
        count: 1,
      });
      await vi.advanceTimersByTimeAsync(1_100);
      const result = await resultPromise;

      expect(result.status).toBe("unverified");
      expect(result.after?.self.inventory).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the bounded craft inventory wait when the Body stops", async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      configureFakeChestCraft(
        fake,
        vi.fn(async () => {
          setTimeout(() => addItemToInventory(fake, "chest", 1), 300);
        }),
      );
      const body = new MineflayerPlayerBody(() => fake.bot);

      const resultPromise = body.execute({
        kind: "craft",
        item: "chest",
        count: 1,
      });
      await vi.advanceTimersByTimeAsync(50);
      const stopping = body.stop();
      await stopping;
      const result = await resultPromise;
      await vi.advanceTimersByTimeAsync(300);

      expect(result.status).toBe("interrupted");
      expect(result.sameLife).toBe(true);
      expect(result.after?.self.inventory).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

function potionItem(): { type: number } {
  return { type: 1 };
}

describe("water recovery inputs", () => {
  function swimming() {
    const { bot, blocks } = makeFakeBot();
    const controls = new Map<string, boolean>();
    bot.setControlState = (key, value) => {
      controls.set(key, value);
    };
    Object.assign(bot.entity, {
      position: new Vec3(0.5, 64, 0.5),
      velocity: new Vec3(0, 0, 0),
      isInWater: true,
      onGround: false,
      yaw: 0,
    });
    const cell = (x: number, y: number, name: string, z = 0) =>
      blocks.set(`${x},${y},${z}`, makeBlock(name, 1, new Vec3(x, y, z)));
    cell(0, 64, "water");
    cell(1, 64, "water");
    cell(2, 64, "grass_block");
    let oxygen: number | null = null;
    const body = new MineflayerPlayerBody(
      () => bot,
      undefined,
      () => oxygen,
    );
    body.attach(bot);
    function tick(air: number | null) {
      oxygen = air;
      (bot as unknown as EventEmitter).emit("physicsTick");
    }
    return { bot, body, cell, tick, controls };
  }

  function floodedTunnel() {
    const swim = swimming();
    const { cell } = swim;
    // The fake world defaults to air. Enclose every side before carving.
    for (let x = -1; x <= 3; x++)
      for (let y = 62; y <= 67; y++)
        for (let z = -1; z <= 1; z++) cell(x, y, "stone", z);
    for (const x of [0, 1, 2]) cell(x, 64, "water");
    for (const x of [0, 1]) cell(x, 65, "water");
    cell(2, 65, "air");
    return swim;
  }

  it("swims sideways under a stone ceiling at 14 oxygen and releases on disable", async () => {
    const { body, controls, tick } = floodedTunnel();
    body.setWaterRecoveryEnabled(true);
    tick(15);
    expect(body.recoveringBreath()).toBe(false);
    expect(controls.get("right")).not.toBe(true);
    tick(14);
    expect(body.recoveringBreath()).toBe(true);
    expect(controls.get("right")).toBe(true);
    body.setWaterRecoveryEnabled(false);
    tick(5);
    expect(body.recoveringBreath()).toBe(false);
    expect([...controls.values()].some(Boolean)).toBe(false);
    await body.stop();
  });

  it.each(["wall", "unloaded", "magma", "shallow"] as const)(
    "does not steer through a flooded tunnel with %s",
    async (mode) => {
      const { bot, body, controls, tick, cell } = floodedTunnel();
      if (mode === "wall") cell(1, 65, "stone");
      if (mode === "magma") cell(1, 63, "magma_block");
      if (mode === "unloaded") {
        const read = bot.blockAt.bind(bot);
        bot.blockAt = (p) => (p.x === 1 ? null : read(p));
      }
      if (mode === "shallow") cell(0, 65, "air");
      body.setWaterRecoveryEnabled(true);
      for (const oxygen of mode === "shallow" ? [14] : [14, 5]) {
        tick(oxygen);
        for (const key of ["forward", "back", "left", "right"])
          expect(controls.get(key)).not.toBe(true);
      }
      if (mode === "shallow") expect(body.recoveringBreath()).toBe(false);
      await body.stop();
    },
  );

  it("follows a bend under a low lip without pressing into its wall", async () => {
    const { bot, body, controls, tick, cell } = floodedTunnel();
    cell(1, 64, "stone");
    for (let y = 62; y <= 65; y++) cell(0, y, "water", -1);
    cell(1, 62, "water", -1);
    cell(1, 63, "air", -1);
    const block = bot.blockAt(new Vec3(0, 65, 0));
    if (!block) throw new Error("missing tunnel head");
    Object.assign(block, {
      name: "glow_lichen",
      isWaterlogged: true,
      shapes: [],
    });
    body.setWaterRecoveryEnabled(true);
    tick(14);
    expect(controls.get("forward")).toBe(true);
    bot.entity.position.z = -0.5;
    for (const y of [64, 63, 62.7, 62]) {
      bot.entity.position.y = y;
      for (let i = 0; i < 5; i++) tick(11);
      expect(controls.get("jump")).toBe(false);
      expect(controls.get("right")).toBe(y === 62);
    }
    await body.stop();
  });

  it("releases jump to descend one block toward a lower air pocket", async () => {
    const { bot, body, controls, tick, cell } = floodedTunnel();
    cell(0, 63, "water");
    cell(1, 63, "water");
    cell(1, 64, "air");
    cell(1, 65, "stone");
    cell(2, 64, "stone");
    cell(2, 65, "stone");
    body.setWaterRecoveryEnabled(true);
    tick(14);
    expect(body.recoveringBreath()).toBe(true);
    expect(controls.get("jump")).toBe(false);
    bot.entity.position.y = 63;
    for (let i = 0; i < 5; i++) tick(13);
    expect(controls.get("right")).toBe(true);
    expect(controls.get("jump")).toBe(false);
    await body.stop();
  });

  it("interrupts a moving input without crediting it for the recovery", async () => {
    const { bot, body, controls, tick } = swimming();
    body.setWaterRecoveryEnabled(true);
    const move = body.execute({
      kind: "control",
      controls: { forward: true },
      ticks: 40,
    });
    await vi.waitFor(() => expect(controls.get("forward")).toBe(true));
    bot.entity.position.z += 0.4;
    tick(4);
    expect((await move).status).toBe("interrupted");
    tick(5);
    expect(controls.get("jump")).toBe(true);
    await body.stop();
    expect(bot.listenerCount("physicsTick")).toBe(0);
  });

  it("starts the climb early below a flooded mine shaft", async () => {
    const { body, controls, cell, tick } = swimming();
    body.setWaterRecoveryEnabled(true);
    cell(0, 65, "water");
    cell(0, 66, "water");
    tick(15);
    expect(controls.size).toBe(0);
    tick(14);
    expect(controls.get("jump")).toBe(true);
    expect(
      (
        await body.execute({
          kind: "control",
          controls: { forward: true },
          ticks: 1,
        })
      ).status,
    ).toBe("interrupted");
    await body.stop();
  });

  it("reserves low-air recovery across passive flotation, then returns to work", async () => {
    const { body, controls, cell, tick } = swimming();
    body.setWaterRecoveryEnabled(true);
    cell(0, 65, "air");
    cell(0, 63, "water");
    for (let i = 0; i < 170; i++) tick(20);
    expect(body.recoveringBreath()).toBe(false);
    cell(0, 65, "water");
    cell(0, 66, "water");
    tick(14);
    expect(body.recoveringBreath()).toBe(true);
    expect(controls.get("jump")).toBe(true);
    cell(0, 65, "air");
    cell(0, 66, "air");
    tick(15);
    expect(body.recoveringBreath()).toBe(true);
    tick(16);
    expect(body.recoveringBreath()).toBe(true);
    tick(20);
    expect(body.recoveringBreath()).toBe(false);
    await body.stop();
  });

  it("finishes steering onto the bank before yielding to a placement", async () => {
    const { bot, body, tick } = swimming();
    body.setWaterRecoveryEnabled(true);
    tick(4);
    tick(20);
    expect(body.recoveringBreath()).toBe(true);
    Object.assign(bot.entity, { isInWater: false, onGround: false });
    tick(20);
    expect(body.recoveringBreath()).toBe(true);
    Object.assign(bot.entity, { isInWater: false, onGround: true });
    tick(20);
    expect(body.recoveringBreath()).toBe(false);
    await body.stop();
  });

  it("returns control after an obstructed ascent and on owner stop", async () => {
    const { body, cell, tick } = swimming();
    cell(0, 65, "water");
    cell(0, 66, "water");
    cell(0, 67, "stone");
    tick(14);
    expect(body.recoveringBreath()).toBe(false);
    body.setWaterRecoveryEnabled(true);
    expect(body.recoveringBreath()).toBe(true);
    for (let i = 0; i < 161; i++) tick(11);
    expect(body.recoveringBreath()).toBe(false);
    body.setWaterRecoveryEnabled(false);
    expect(body.recoveringBreath()).toBe(false);
    await body.stop();
  });

  it("floats on deep open water between legs without steering toward an unchecked bank", async () => {
    const { body, tick, controls, cell } = swimming();
    body.setWaterRecoveryEnabled(true);
    cell(0, 65, "air");
    cell(0, 63, "water");
    tick(20);
    expect(controls.get("jump")).toBe(true);
    for (const key of ["forward", "back", "left", "right"])
      expect(controls.get(key)).toBe(false);
    body.setWaterRecoveryEnabled(false);
    expect(controls.get("jump")).toBe(false);
    await body.stop();
  });

  it("arms only with known low air and keeps floating after breathing returns", async () => {
    const { body, tick, controls, bot } = swimming();
    tick(3);
    body.setWaterRecoveryEnabled(true);
    tick(null);
    tick(6);
    expect(controls.size).toBe(0);
    tick(5);
    expect(controls.get("jump")).toBe(true);
    expect(controls.get("right")).toBe(true);
    const deferred = await body.execute({
      kind: "control",
      controls: { forward: true },
      ticks: 1,
    });
    expect(deferred.status).toBe("interrupted");
    for (let i = 0; i < 170; i++) tick(20);
    expect(controls.get("right")).toBe(false);
    expect(controls.get("jump")).toBe(true);
    Object.assign(bot.entity, { isInWater: false, onGround: true });
    tick(20);
    expect([...controls.values()].some(Boolean)).toBe(false);
    Object.assign(bot.entity, { isInWater: true, onGround: false });
    tick(3);
    expect(controls.get("jump")).toBe(true);
    body.setWaterRecoveryEnabled(false);
    tick(1);
    expect([...controls.values()].some(Boolean)).toBe(false);
    expect(bot.listenerCount("physicsTick")).toBe(0);
  });

  it.each(["wall", "hazard", "unloaded"] as const)(
    "rejects a %s on the route and releases on disconnect",
    (kind) => {
      const { bot, body, tick, cell, controls } = swimming();
      if (kind === "wall") cell(1, 65, "glass");
      if (kind === "hazard") cell(2, 64, "magma_block");
      if (kind === "unloaded") {
        const read = bot.blockAt.bind(bot);
        bot.blockAt = (p) => (p.x === 1 ? null : read(p));
      }
      body.setWaterRecoveryEnabled(true);
      tick(4);
      expect(controls.get("jump")).toBe(true);
      expect(controls.get("right")).toBe(false);
      (bot as unknown as EventEmitter).emit("end", "closed");
      tick(1);
      expect([...controls.values()].some(Boolean)).toBe(false);
      expect(bot.listenerCount("physicsTick")).toBe(0);
    },
  );
});

describe("server-confirmed container transfers", () => {
  function prepareTransfer() {
    const fake = makeFakeBot();
    const { bot } = fake;
    const window = makeWindow();
    const bread = {
      name: "bread",
      type: 1,
      stackSize: 64,
      count: 1,
      metadata: 0,
      slot: 0,
      enchants: [],
      customName: null,
    };
    const item = bread as unknown as NonNullable<typeof window.selectedItem>;
    window.slots[0] = item;
    Object.assign(window, {
      findItemRange: (start: number) => (start === 0 ? window.slots[0] : null),
      firstEmptySlotRange: () => window.inventoryStart,
    });
    const sync = vi.fn(async () => undefined);
    Object.assign(bot.registry.itemsByName, { bread: { id: 1 } });
    Object.assign(bot, {
      supportFeature: (name: string) => name === "stateIdUsed",
      _syncWindow: sync,
    });
    fake.setWindow(window);
    fake.emitWindowOpen();
    const click = vi
      .mocked(bot.clickWindow)
      .mockImplementation(async (slot: number) => {
        if (slot === 0) {
          window.selectedItem = item;
          window.slots[0] = null;
        } else {
          window.slots[slot] = item;
          window.selectedItem = null;
        }
      });
    const body = new MineflayerPlayerBody(() => bot);
    const run = (count = 1) =>
      body.execute({
        kind: "window_transfer",
        item: "bread",
        count,
        direction: "window_to_inventory",
      });
    return { bot, window, item, click, run, sync, fake };
  }
  it("does not close the replacement when a transfer loses its window mid-click", async () => {
    const { bot, click, run, fake } = prepareTransfer();
    const replacement = makeWindow();
    click.mockImplementationOnce(async () => {
      fake.setWindow(replacement);
      fake.emitWindowOpen();
    });
    expect((await run()).status).toBe("failed");
    expect(click).toHaveBeenCalledOnce();
    expect(bot.closeWindow).not.toHaveBeenCalled();
    expect(bot.currentWindow).toBe(replacement);
  });
  it("waits past a transient cursor update without clicking twice", async () => {
    const { window, item, click, run, sync } = prepareTransfer();
    sync
      .mockImplementationOnce(async () => {
        window.slots[window.inventoryStart] = null;
        window.selectedItem = item;
      })
      .mockImplementationOnce(async () => {
        window.selectedItem = null;
        window.slots[window.inventoryStart] = item;
      });
    expect((await run()).status).toBe("successful");
    expect(click).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledTimes(2);
  });
  it.each([
    "reverted",
    "replacement",
    "cursor",
    "missing",
    "rejected",
  ] as const)(
    "never credits local prediction with a %s server response",
    async (kind) => {
      const { bot, window, item, run, sync, click } = prepareTransfer();
      if (kind === "missing") Reflect.deleteProperty(bot, "_syncWindow");
      sync.mockImplementation(async () => {
        if (kind === "rejected") throw new Error("no refresh");
        if (kind === "reverted") {
          window.slots[window.inventoryStart] = null;
          window.slots[0] = item;
        }
        if (kind === "replacement")
          Object.assign(bot, {
            currentWindow: Object.assign(makeWindow(window.id), {
              slots: window.slots,
            }),
          });
        if (kind === "cursor") window.selectedItem = item;
      });
      expect((await run()).status).not.toBe("successful");
      expect(click).toHaveBeenCalledTimes(kind === "missing" ? 0 : 2);
    },
  );
  it("rejects a shortage before picking up a partial stack", async () => {
    const { click, run } = prepareTransfer();
    expect((await run(2)).status).toBe("failed");
    expect(click).not.toHaveBeenCalled();
  });
});

it.each([
  "cod_bucket",
  "salmon_bucket",
  "pufferfish_bucket",
  "tropical_fish_bucket",
  "water_bucket",
  "lava_bucket",
])("never equips or uses %s for an implicit or explicit meal", async (item) => {
  const fake = makeFakeBot();
  prepareConsumeFixture(fake, 17, item);
  const consume = vi.fn();
  Object.assign(fake.bot, { consume });
  const body = new MineflayerPlayerBody(() => fake.bot);
  for (const op of [{ kind: "consume" }, { kind: "consume", item }] as const) {
    expect((await body.execute(op)).status).not.toBe("successful");
  }
  expect(fake.bot.equip).not.toHaveBeenCalled();
  expect(consume).not.toHaveBeenCalled();
});

it("rechecks the actual hand after equipping food, before the use packet", async () => {
  const fake = makeFakeBot();
  const bread = prepareConsumeFixture(fake);
  const consume = vi.fn();
  Object.assign(fake.bot, {
    consume,
    equip: async () => {
      Object.assign(fake.bot, { heldItem: { ...bread, name: "cod_bucket" } });
    },
  });
  const body = new MineflayerPlayerBody(() => fake.bot);
  expect((await body.execute({ kind: "consume" })).status).not.toBe(
    "successful",
  );
  expect(consume).not.toHaveBeenCalled();
});

it("distinguishes falling blocks at the eye from touching a wall, including corners", async () => {
  const fake = makeFakeBot(),
    body = new MineflayerPlayerBody(() => fake.bot);
  for (const [x, y, z, name, expected] of [
    [0.7, 64, 0.5, "gravel", false],
    [0.77, 64, 0.5, "gravel", true],
    [0.99, 64, 0.5, "sand", true],
    [0.99, 64, 0.5, "stone", false],
    [0.99, 64.6, 0.5, "gravel", false],
    [0.9, 64, -0.1, "red_sand", true],
    [0.9, 64, -0.3, "red_sand", false],
    [1.5, 64, 0.5, "gravel", true],
  ] as const) {
    fake.bot.entity.position = new Vec3(x, y, z);
    addHomeBlock(fake, name, new Vec3(1, 65, 0));
    expect((await body.observe()).self.suffocating).toBe(expected);
  }
});

it("does not treat a door at eye level as a suffocating full block", async () => {
  const fake = makeFakeBot(),
    body = new MineflayerPlayerBody(() => fake.bot);
  const p = fake.bot.entity.position.offset(0, 1, 0);
  for (const name of ["oak_door", "iron_door", "stone"]) {
    addHomeBlock(fake, name, p, { half: "upper", open: true });
    expect((await body.observe()).self.suffocating).toBe(name === "stone");
  }
});

it.each([
  ["adjacent", 1, 65, "resumeFace", false, true],
  ["water", 1, 65, "resumeFace", false, false],
  ["abort", 1, 65, "resumeFace", false, false],
  ["far", 8, 65, "resumeFace", false, false],
  ["level", 1, 64, "resumeFace", false, false],
  ["supply", 1, 65, true, false, false],
  ["progress", 1, 65, "resumeFace", true, false],
] as const)(
  "reassesses a stalled mining step on the first check only for a nearby rise (%s)",
  async (scenario, x, y, stopOnStall, progress, early) => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot();
      if (scenario === "water")
        Object.assign(fake.bot.entity, { isInWater: true });
      const body = new MineflayerPlayerBody(() => fake.bot);
      const events: PlayerBodyEvent[] = [];
      body.onEvent((event) => events.push(event));
      let finish!: () => void;
      vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      const controller = new AbortController();
      const result = body.execute(
        { kind: "move_to", position: { x, y, z: 1 }, range: 0.45 },
        controller.signal,
        false,
        { stopOnStall },
      );
      await vi.advanceTimersByTimeAsync(4000);
      if (scenario === "abort") controller.abort();
      if (progress) fake.bot.entity.position.x += 0.8;
      expect(events.some((e) => e.type === "operation_stalled")).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      const stopped = events.some((e) => e.type === "operation_stalled");
      if (!stopped) controller.abort();
      finish();
      await vi.advanceTimersByTimeAsync(3000);
      const completed = await result;
      expect(stopped).toBe(early);
      expect(completed.status).toBe(early ? "unverified" : "interrupted");
      expect(pathUpdateListenerCount(fake.bot)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);
it("stops stalled supply travel after 20 seconds without movement, resetting on progress", async () => {
  vi.useFakeTimers();
  try {
    const fake = makeFakeBot(),
      body = new MineflayerPlayerBody(() => fake.bot);
    let finish!: () => void;
    vi.spyOn(fake.bot.pathfinder, "goto").mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const result = body.execute(
      { kind: "move_to", position: { x: 8, y: 64, z: 0 }, range: 1 },
      undefined,
      false,
      { stopOnStall: true },
    );
    const ended = vi.fn();
    void result.then(ended);
    await vi.advanceTimersByTimeAsync(14000);
    fake.bot.entity.position.x += 1;
    await vi.advanceTimersByTimeAsync(20000);
    expect(ended).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    finish();
    await vi.advanceTimersByTimeAsync(2500);
    expect(ended).toHaveBeenCalledOnce();
    expect((await result).status).toBe("unverified");
  } finally {
    vi.useRealTimers();
  }
});

it("passes the current horizontal distance to travelThreat for the same approaching zombie", () => {
  const fake = makeFakeBot();
  registerFakeZombie(fake);
  const mob = addFakeZombieEntity(fake);
  const goal = { x: 0, z: -12 };
  const accept = vi.fn(
    (_id: number, _name: string, distance: number) => distance <= 3.5,
  );
  mob.position.set(0, 65, -5.89);
  expect(travelThreat(fake.bot, goal, accept)).toBeUndefined();
  expect(accept).toHaveBeenCalledWith(
    mob.id,
    "zombie",
    5.89,
    expect.closeTo(5.89),
  );
  mob.position.set(-2.1, 65, -2.8);
  expect(travelThreat(fake.bot, goal, accept)).toBe(mob.id);
  expect(accept).toHaveBeenCalledWith(
    mob.id,
    "zombie",
    3.5,
    expect.closeTo(2.8),
  );
  mob.position.set(0, 65, -1.37);
  expect(travelThreat(fake.bot, goal, accept)).toBe(mob.id);
  expect(accept).toHaveBeenCalledWith(
    mob.id,
    "zombie",
    1.37,
    expect.closeTo(1.37),
  );
});

it.each([1, -1])(
  "detects a visible contact along the same flight of steps (%i)",
  (slope) => {
    const fake = makeFakeBot();
    registerFakeZombie(fake);
    const enemy = addFakeZombieEntity(fake);
    const toward = { x: 0, z: -12 };
    const check = () => travelThreat(fake.bot, toward, () => true);
    for (let i = 0; i <= 6; i++)
      addHomeBlock(fake, "stone", new Vec3(0, 63 + i * slope, -i));
    enemy.position.set(0, 64 + 6 * slope, -6);
    expect(check()).toBe(enemy.id);
    expect(travelThreat(fake.bot, toward, () => false)).toBeUndefined();
    expect(travelThreat(fake.bot, { x: 0, z: 12 })).toBeUndefined();
    enemy.position.set(0, 64 + 6 * slope, -8);
    expect(check()).toBeUndefined();
    enemy.position.set(0, 64 + 6 * slope, -6);
    addHomeBlock(fake, "stone", new Vec3(0, 65 + 3 * slope, -3));
    expect(check()).toBeUndefined();
    fake.blocks.delete(`0,${65 + 3 * slope},-3`);
    fake.blocks.delete(`0,${63 + 4 * slope},-4`);
    expect(check()).toBeUndefined();
  },
);

it("keeps close travel contacts behind a wall or on another floor from interrupting", () => {
  const fake = makeFakeBot();
  registerFakeZombie(fake);
  const mob = addFakeZombieEntity(fake);
  const goal = { x: 0, z: -12 };
  const check = () => travelThreat(fake.bot, goal, () => true);
  // The fake world's stone wall screens rays to the east.
  mob.position.set(2, 64, -2);
  expect(check()).toBeUndefined();
  mob.position.set(-2, 67, -2);
  expect(check()).toBeUndefined();
  mob.position.set(-2, 64, -2);
  expect(check()).toBe(mob.id);
});

it.each([false, true])(
  "rechecks screened, lateral and head-on contacts on a supply route (blast only %s)",
  async (blastOnly) => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeBot(),
        bot = fake.bot;
      registerFakeZombie(fake);
      if (blastOnly) {
        const ignored = addFakeZombieEntity(fake);
        ignored.position.set(0, 64, -2);
        Object.assign(bot.registry.entitiesByName, {
          creeper: {
            name: "creeper",
            type: "hostile",
            category: "Hostile mobs",
          },
        });
      }
      const mob = addFakeZombieEntity(fake, 3);
      if (blastOnly) Object.assign(mob, { name: "creeper" });
      mob.position.set(0, 64, -12);
      const body = new MineflayerPlayerBody(() => bot);
      let finish!: () => void;
      vi.spyOn(bot.pathfinder, "goto").mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            finish = done;
          }),
      );
      const interrupt = vi.fn();
      const move = body.execute(
        { kind: "move_to", position: { x: 15, y: 64, z: 0 }, range: 1 },
        undefined,
        true,
        {
          onTravelThreat: interrupt,
          travelContact: (_id, name) => !blastOnly || name === "creeper",
        },
      );
      await vi.advanceTimersByTimeAsync(200);
      // The actual path turns north even though the final target is east.
      bot.entity.velocity.set(0, 0, -0.2);
      mob.position.set(0, 64, -12);
      await vi.advanceTimersByTimeAsync(150);
      mob.position.set(-6, 64, 0);
      await vi.advanceTimersByTimeAsync(150);
      const ray = vi
        .spyOn(bot.world, "raycast")
        .mockReturnValue(
          {} as NonNullable<ReturnType<typeof bot.world.raycast>>,
        );
      mob.position.set(0, 64, -7);
      await vi.advanceTimersByTimeAsync(150);
      expect(interrupt).not.toHaveBeenCalled();
      // A creeper closing in from the side of a home entrance needs
      // attention even when the next waypoint points past it.
      mob.position.set(-5, 64, 0);
      await vi.advanceTimersByTimeAsync(150);
      expect(interrupt).not.toHaveBeenCalled();
      ray.mockRestore();
      await vi.advanceTimersByTimeAsync(150);
      expect(interrupt).toHaveBeenCalledTimes(blastOnly ? 1 : 0);
      mob.position.set(0, 64, -7);
      await vi.advanceTimersByTimeAsync(200);
      expect(interrupt).toHaveBeenCalledWith(mob.id);
      finish();
      await vi.advanceTimersByTimeAsync(3000);
      await move;
      expect(interrupt).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("wakes only an opted-in mining trip on reaching visible iron", async () => {
  vi.useFakeTimers();
  try {
    const fake = makeFakeBot(),
      bot = fake.bot;
    const p = new Vec3(0, 65, -7);
    fake.blocks.set("0,65,-7", makeBlock("iron_ore", 15, p));
    fake.candidates.push(p);
    const body = new MineflayerPlayerBody(() => bot);
    const wake = vi.fn();
    for (const scan of [false, true]) {
      let finish!: () => void;
      vi.spyOn(bot.pathfinder, "goto").mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      bot.entity.position.set(0, 64, 0);
      const move = body.execute(
        { kind: "move_to", position: { x: 0, y: 64, z: -16 }, range: 1 },
        undefined,
        true,
        scan ? { onReachableIron: wake } : {},
      );
      await vi.advanceTimersByTimeAsync(300);
      fake.hiddenBlockKeys.add("0,65,-7");
      bot.entity.position.set(0, 64, -3);
      await vi.advanceTimersByTimeAsync(300);
      expect(wake).not.toHaveBeenCalled();
      fake.hiddenBlockKeys.clear();
      bot.entity.position.set(0, 64, -4);
      await vi.advanceTimersByTimeAsync(300);
      finish();
      await vi.advanceTimersByTimeAsync(3000);
      await move;
      expect(wake).toHaveBeenCalledTimes(scan ? 1 : 0);
    }
    expect(wake).toHaveBeenCalledWith({ x: 0, y: 65, z: -7 });
  } finally {
    vi.useRealTimers();
  }
});
