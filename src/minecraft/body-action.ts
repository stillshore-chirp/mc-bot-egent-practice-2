import { workTool, workToolCopy } from "./work-tool.js";
import { canCutForTravel, type Access, type Edit } from "./terrain-route.js";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Entity } from "prismarine-entity";
import type { Item } from "prismarine-item";
import type { Window } from "prismarine-windows";
import pathfinderPackage from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import type { AnimalCheck } from "../decision/animal-conservation.js";
import type { PlayerOperation } from "./player-body-schema.js";
import {
  entityEyeHeight,
  visibleOreFace,
  visibleWorkBlockCenter,
  raycastHitPosition,
  observePlayerBody,
  type BodyBlockCoordinates,
  type PlayerHomePoiScan,
  type PlayerBodyLookSweep,
  type PlayerBodyObservation,
} from "./player-body-observation.js";
import { type IndoorDoors, occupied } from "./indoor-doors.js";
import { openPassage } from "./door-passage.js";
import type {
  FieldActionChecks,
  PlayerOperationResult,
  PlayerItemCollectionOutcome,
  PlayerItemCollectionPathFailureReason,
  PlayerOperationFailureReason,
  PlayerBodyEvent,
} from "./player-body.js";

export const { goals } = pathfinderPackage;

export const interactRange = 4.5;

export const digServerUpdateGraceMs = 5_000;

export const placeServerUpdateGraceMs = 5_000;

export const itemCollectionPollMs = 250;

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

export function heldItemOrNull(bot: Bot): Item | null {
  return bot.heldItem;
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
}

export interface ActiveOperation {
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
  transferWindow?: Window;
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

export interface ServerBlockUpdate {
  readonly stateId: number;
  readonly name: string;
}

export interface PacketClient {
  on(event: string, listener: (packet: unknown) => void): void;
  removeListener(event: string, listener: (packet: unknown) => void): void;
  write(event: string, packet: unknown): void;
}

export class ItemCollectionError extends Error {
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

export function positionVector(position: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}): Vec3 {
  return new Vec3(position.x, position.y, position.z);
}

export function blockPosition(position: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}): Vec3 {
  return positionVector(position).floored();
}

export function blockKey(position: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}): string {
  const point = blockPosition(position);
  return `${point.x},${point.y},${point.z}`;
}

export class PlayerOperationFailure extends Error {
  constructor(
    readonly failureReason: PlayerOperationFailureReason,
    message: string,
  ) {
    super(message);
  }
}

export function blockCoordinates(position: Vec3): BodyBlockCoordinates {
  const block = position.floored();
  return { x: block.x, y: block.y, z: block.z };
}

export function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Player operation interrupted");
}

export function isAbortSignalAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

export function waitForItemCollectionPoll(signal: AbortSignal): Promise<void> {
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

export function waitForAction<T>(
  action: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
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

export function waitTicks(ticks: number, signal: AbortSignal): Promise<void> {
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

export function waitForPhysicsTick(
  bot: Bot,
  signal: AbortSignal,
): Promise<void> {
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

export function closeWindowWithoutWaiting(bot: Bot, window: Window): boolean {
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

export function countNamedItem(
  observation: PlayerBodyObservation | null,
  itemName: string,
): number {
  return (
    observation?.self.inventory
      .filter((item) => item.name === itemName)
      .reduce((total, item) => total + item.count, 0) ?? 0
  );
}

export function stackAt(
  observation: PlayerBodyObservation | null,
  slot: number,
) {
  return observation?.self.inventory.find((item) => item.slot === slot) ?? null;
}

export function captureServerBlockUpdates(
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

export function findInventoryItem(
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

export function requireReachableBlock(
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

export function requireVisibleEntity(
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

export function requireReachableEntity(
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

export function entityBodyAimPoint(entity: Entity): Vec3 {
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

export async function activateEntityCancellable(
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

export function visibleSupportFace(
  bot: Bot,
  block: Block,
  face: Vec3,
): boolean {
  const eye = bot.entity.position.offset(0, entityEyeHeight(bot.entity), 0);
  const aim = block.position
    .offset(0.5 + face.x * 0.49, 0.5 + face.y * 0.49, 0.5 + face.z * 0.49)
    .minus(eye);
  const distance = aim.norm();
  if (distance > interactRange || distance === 0) return false;
  const hit = bot.world.raycast(eye, aim.scaled(1 / distance), distance + 0.02);
  return raycastHitPosition(hit)?.equals(block.position) === true;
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

export async function placeBlockCancellable(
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

export interface ActionHooks {
  getBot(): Bot;
  ownerUsername(): string | undefined;
  checkAnimal(): AnimalCheck | undefined;
  boundBot(): Bot | undefined;
  boundBotEnded(): boolean;
  disconnectedSinceBind(): boolean;
  botLifeDead(): boolean;
  lifeGeneration(): number;
  doors(): IndoorDoors;
  emit(event: PlayerBodyEvent): void;
  safeObserve(bot: Bot, closeRange?: boolean): PlayerBodyObservation | null;
  hasRepeatedDamageFrom(id: number): boolean;
  isCurrentAction(
    bot: Bot,
    signal: AbortSignal,
    active: ActiveOperation,
  ): boolean;
  tryMoveRelativeLeadInput(
    bot: Bot,
    target: { x: number; y: number; z: number },
    signal: AbortSignal,
    active: ActiveOperation,
  ): Promise<void>;
  watchContact(
    bot: Bot,
    signal: AbortSignal,
    active: ActiveOperation,
    watch: FieldActionChecks["watchDig"],
    run: () => Promise<void>,
  ): Promise<void>;
  captureConsumeStatus(bot: Bot, active: ActiveOperation): () => void;
}
