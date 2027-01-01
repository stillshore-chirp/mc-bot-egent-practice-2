import { footingMaterials } from "../minecraft/footing.js";
import { oreTier, oreTiers } from "../minecraft/ore.js";
import type { BodyVisibleEntity } from "../minecraft/player-body-observation.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import { key, type Point } from "../minecraft/survey.js";
import { DecisionChecks } from "./decision.js";
import { reservedSite } from "./homestead.js";
import { type RoomState } from "./model.js";
import {
  type Context,
  type Harvest,
  type Step,
  type World,
} from "./planning.js";
import { type Walk } from "./prospect.js";
import type { Action } from "./provision-action.js";
import { range } from "./provision-policy.js";
import type { Heat } from "./smelting.js";
import type { Trip, Stores } from "./storage.js";
import type { workshopAccess } from "./workshop-access.js";

export const ironReserveTarget = 128;

// Count portable supplies only. Stored blocks are usable iron, unlike the
// floor of a workshop. Storage memory already coalesces double chests.
export function ironUnits(stock: Context["stock"]) {
  return (
    (stock.raw_iron ?? 0) +
    (stock.iron_ingot ?? 0) +
    (stock.iron_ore ?? 0) +
    (stock.deepslate_iron_ore ?? 0) +
    9 * ((stock.iron_block ?? 0) + (stock.raw_iron_block ?? 0)) +
    Math.floor((stock.iron_nugget ?? 0) / 9)
  );
}

export function surfaceShortfall(
  s: RoomState,
  dimension: string,
  home: Point,
  free: Context["stock"],
) {
  const stored = (s.storageMemory ?? []).reduce(
    (n, m) =>
      m.dimension === dimension && range(m.position, home) <= 24
        ? n + ironUnits(m.stock)
        : n,
    0,
  );
  return Math.max(0, ironReserveTarget - ironUnits(free) - stored);
}

export function canBridge(s: RoomState, free: Context["stock"]) {
  return (
    !s.locks.includes("place") &&
    !s.locks.includes("equip") &&
    footingMaterials.some((name) => (free[name] ?? 0) > 0)
  );
}

export type Unsafe = (p: Point) => boolean;

// Opportunistic pickup is not a recovery mission. A small horizontal
// distance alone can hide a long walk down a ledge and back.
export function quickPickup(from: Point, p: Point) {
  return range(from, p) <= 6 && Math.abs(from.y - p.y) <= 1.5;
}

export const harvestPicks: Readonly<Record<string, number>> = {
  wooden_pickaxe: 1,
  golden_pickaxe: 1,
  stone_pickaxe: 2,
  copper_pickaxe: 2,
  iron_pickaxe: 3,
  diamond_pickaxe: 4,
  netherite_pickaxe: 4,
};
export function stairPick(
  rock: string,
  preferred: string,
  hand: string | undefined,
  usable: (name: string) => boolean,
) {
  const tier = oreTier(rock);
  if (!tier) return preferred;
  const suitable = (name: string) =>
    (harvestPicks[name] ?? 0) >= tier && usable(name);
  return hand && suitable(hand)
    ? hand
    : Object.keys(harvestPicks).find(suitable);
}

export const minerals = [
  "raw_iron",
  "raw_copper",
  "raw_gold",
  "coal",
  "diamond",
  "emerald",
  "quartz",
  "redstone",
  "lapis_lazuli",
  "gold_nugget",
  ...Object.keys(oreTiers),
];

// Local replay of the opportunistic ore pass. Other planners (notably
// iron supply) may still select a block later in the same decision.
export type OreOutcome =
  | "capacity"
  | "repair"
  | "protected"
  | "changed"
  | "support"
  | "ineligible"
  | "tool"
  | "approach"
  | "selected";
export type OreCounts = Record<
  string,
  Partial<Record<OreOutcome | "seen", number>>
>;
export class SupplyChecks extends DecisionChecks {
  // Keep an outstanding reserve goal across previews and priority work.
  reserveShortfall = 0;
  orePass = "earlierAction";
  readonly ores = Object.create(null) as OreCounts;

  count(name: string, outcome: OreOutcome | "seen") {
    const row = (this.ores[name] ??= {});
    row[outcome] = (row[outcome] ?? 0) + 1;
  }
}

// Route memory survives the loss of workshop furniture. Never use this
// position as proof that a particular chest or furnace can still be used.
export function mineAnchor(s: RoomState, c: Context) {
  const r = s.relay;
  if (r?.dimension === c.dimension && r.visits > 0 && r.stay) return r;
}
export const failureRetryMs = 60000;
export const workshopRecheckRadius = 16;
export const wading = (w: World, p: Point) =>
  ["water", "seagrass", "tall_seagrass", "kelp", "kelp_plant"].includes(
    w.block(p) ?? "",
  );
export const equipPick = (item: string) =>
  ({ kind: "equip", item, destination: "hand" }) as const;

export function protectedWall(s: RoomState, dimension: string, p: Point) {
  return (
    reservedSite(s, dimension, p) ||
    s.repairs.some((r) => r.dimension === dimension && range(r.position, p) < 4)
  );
}

// A trunk identified before the first cut can border a repair without
// belonging to the wall. Keep the wider buffer for leaves and scaffolding.
export function protectedHarvest(
  s: RoomState,
  w: World,
  tree: Harvest,
  p: Point,
) {
  if (w.block(p) !== tree.log || !tree.logs.some((q) => key(q) === key(p)))
    return protectedWall(s, tree.dimension, p);
  return (
    reservedSite(s, tree.dimension, p) ||
    s.repairs.some(
      (r) => r.dimension === tree.dimension && key(r.position) === key(p),
    )
  );
}

export interface ApproachCounts {
  covered: number;
  unshielded: number;
  otherRisk: number;
  selectedCovered: boolean;
  arrival: "pending" | "confirmed" | "missed" | null;
}

// Rebuild the next prerequisite from fresh inventory on every wake. Nothing
// is dequeued or marked complete on the strength of an attempted input.
export function returnThrough(
  leg: NonNullable<ReturnType<typeof workshopAccess>>,
  survey: Point,
): Walk & Action {
  return {
    ...leg,
    survey,
    returning: true,
    ...(leg.workshopDoor.cross ? {} : { via: true as const }),
  };
}

export interface Conditions {
  s: RoomState;
  w: World;
  c: Context;
  v: View;
  stores: Stores;
  now: number;
  checks: SupplyChecks;
  commit: boolean;
  risk: (p: Point) => boolean;
  restricted: (p: Point) => boolean;
  threatened: boolean;
  zones: RoomState["zones"];
  unsafe: Unsafe;
}
export interface SupplyContext extends Conditions {
  eligible: (a: Action | undefined) => a is Action;
  choose: (a: Action, ...route: string[]) => Action;
  overworld: boolean;
  distantBase: Point | undefined;
  front: RoomState["relay"];
  indoors: ((point: Point) => boolean) | undefined;
}
// Volatile work across decisions. The room owns persistent records.
export class SupplyMemory {
  quarryViews: {
    from: Point;
    faces: Point[];
    dimension: string;
    until: number;
  }[] = [];
  nextQuarryLook = 0;
  quarryFaces?: {
    dimension: string;
    furnace: Point;
    check: number;
    faces: Point[];
  };
  quarryCut?: {
    from: Point;
    face: Point;
    dimension: string;
    held: number;
    furnace?: Point;
    check: number;
  };
  quarryScouts: {
    position: Point;
    from?: Point;
    dimension: string;
    until: number;
  }[] = [];
  kilnSeen?: { position: Point; dimension: string; until: number };
  shores: { p: Point; dimension: string; until: number }[] = [];
  nextShore = 0;
  trunk: Harvest | undefined;
  interruptedTree: Harvest | undefined;
  lastLog: { tree: Harvest; expected: number; until: number } | undefined;
  // A missed cut says nothing about another tree in the same grove.
  // Retain each failed root across trips, including alternating targets.
  readonly failedTimber = new Map<string, number>();
  deferTree(dimension: string, root: Point, now: number) {
    for (const [id, until] of this.failedTimber)
      if (until <= now) this.failedTimber.delete(id);
    this.failedTimber.set(dimension + ":" + key(root), now + 180000);
  }
  timberTrip:
    | {
        home: Point;
        dimension: string;
        returning: boolean;
        limit: number;
        until: number;
        target: Point;
        legs: number;
        fieldTimber?: true;
        surfaceDeparture?: boolean;
        interruptedReturn?: true;
        surfaceFuel?: true;
        relayFuel?: true;
        spareUntil?: number;
        repairWood?: Action["repairWood"];
        fuel?: { until: number; units: number };
      }
    | undefined;
}

// Keep candidate searches lazy. A failed alternative must not evaluate later work.
export type FindMaterial = (
  name: string,
  n: number,
  path?: string[],
  repairItem?: string,
) => Action | undefined;
export type TotalStock = (i: string) => number;
export type FindDrop = (
  items: string[],
  incidental?: boolean,
  accept?: (entity: BodyVisibleEntity) => boolean,
) => Step | undefined;
export type Withdraw = (items: string[], n: number) => Trip | undefined;
export type PlanDig = (
  p: Point,
  name: string,
  phase: string,
) => Step | undefined;
export type Eligible = (a: Action | undefined) => a is Action;
export type FurnaceCapacity = (
  input: NonNullable<Heat["input"]>,
  quantity: number,
) => Action | undefined;
export type FindTree = (
  spare?: boolean,
  stalledSurface?: boolean,
  log?: string,
) => Action | undefined;
export type FindSoil = (
  distance: number,
  connected?: boolean,
) => Action | undefined;
