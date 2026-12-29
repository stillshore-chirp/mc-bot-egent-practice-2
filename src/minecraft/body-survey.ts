import { findBlocksByName } from "./block-search.js";
import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { Vec3 } from "vec3";
import type { PlayerOperation } from "./player-body-schema.js";
import {
  playerBodyLookSweepDirectionCount,
  playerBodyLookSweepSchema,
  summarizeLookSweepView,
  playerHomePoiCandidateLimit,
  playerHomePoiDoorLimit,
  playerHomePoiRoomCellLimit,
  type PlayerHomePoi,
  type PlayerHomePoiDoor,
  type PlayerHomePoiDirection,
  type PlayerHomePoiScan,
  type PlayerBodyObservation,
} from "./player-body-observation.js";
import { isHandOperableDoor } from "./navigation-movements.js";
import {
  throwIfAborted,
  blockKey,
  blockCoordinates,
  type ActionHooks,
  type ActiveOperation,
  positionVector,
} from "./body-action.js";

const homePoiSearchRadius = 128;

const homePoiDoorSearchRadius = 12;

const homePoiSearchSentinel = playerHomePoiCandidateLimit + 1;

const homePoiDoorSearchSentinel = 33;

const homePoiRoofCheckHeight = 8;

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

type SurveyHooks = Pick<ActionHooks, "safeObserve">;

export async function dispatchSurvey(
  hooks: SurveyHooks,
  bot: Bot,
  operation: Extract<
    PlayerOperation,
    { kind: "look" | "look_sweep" | "scan_home" }
  >,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  switch (operation.kind) {
    case "look":
      await bot.lookAt(positionVector(operation.target), true);
      return;
    case "look_sweep":
      await runLookSweep(hooks, bot, operation, signal, active);
      return;
    case "scan_home":
      active.homePoiScan = scanLoadedHomePois(bot, signal);
      return;
  }
  operation satisfies never;
}

export function confirmSurvey(
  operation: Extract<
    PlayerOperation,
    { kind: "look" | "look_sweep" | "scan_home" }
  >,
  after: PlayerBodyObservation,
  active: ActiveOperation,
): boolean {
  const afterPos = after.self.position;
  switch (operation.kind) {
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
  }
}

async function runLookSweep(
  hooks: SurveyHooks,
  bot: Bot,
  operation: Extract<PlayerOperation, { kind: "look_sweep" }>,
  signal: AbortSignal,
  active: ActiveOperation,
): Promise<void> {
  const current = hooks.safeObserve(bot);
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
    const observation = hooks.safeObserve(bot);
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
