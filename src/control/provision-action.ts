import type { Stump } from "./reforestation.js";
import type { HutStep } from "./field-hut.js";
import type { ForestSite } from "./forest-site.js";
import type { Pair } from "./breeding.js";
import type { RoadStep, RoadTrip } from "./roadwork.js";
import type { Branch } from "./gallery.js";
import type { Passage } from "./coast.js";
import type { GardenWork } from "./garden.js";
import type { LightWork } from "./lighting.js";
import type { Walk } from "./prospect.js";
import type { RepairWork } from "./repair.js";
import type { Heat } from "./smelting.js";
import type { Recovery } from "./recovery.js";
import type { Point } from "../minecraft/survey.js";
import type { RoomState } from "./model.js";
import type { Harvest, Step } from "./planning.js";
import type { Trip } from "./storage.js";

// Candidate data is ephemeral. RoomState owns the persisted observations.
export interface Rest extends Step {
  bed: Point;
  voluntaryRest?: true;
  exitStep?: boolean;
}
export interface SupplyTrace {
  route: string[];
  iron?: { item: string; n: number }[];
}

type Operation<K extends NonNullable<Step["op"]>["kind"]> = Extract<
  NonNullable<Step["op"]>,
  { kind: K }
>;

export interface Probe {
  pick: string;
  dimension: string;
  minimumDurability: number;
}
type ProbeStep = Step & { probe: Probe } & (
    | { op: Operation<"dig">; expectedBlock: string }
    | { op: Operation<"equip"> & { destination: "hand" } }
  );

type Ordinary =
  | Step
  | Recovery
  | Rest
  | Heat
  | RepairWork
  | GardenWork
  | RoadStep
  | LightWork;
interface NoTrip {
  storage?: never;
  take?: never;
}
interface NoSurvey {
  survey?: never;
  returning?: never;
}
interface NoProbe {
  probe?: never;
}

interface Candidates {
  ordinary: Ordinary & NoTrip & NoSurvey & NoProbe;
  probe: ProbeStep & NoTrip & NoSurvey;
  survey: Walk & NoTrip & NoProbe;
  storage: Trip & NoSurvey & NoProbe;
}

export type SupplyKind = keyof Candidates;
export type Action = Modifiers & Candidates[SupplyKind];

// Use the existing fields as tags. Do not wrap a candidate: identity is
// also used to associate the decision with the later execution result.
export function kindOf(action: Action): SupplyKind {
  if (action.probe) return "probe";
  if (action.survey) return "survey";
  if (action.storage) return "storage";
  return "ordinary";
}

// These annotations can accompany multiple kinds of operation.
type Modifiers = Expedition & Travel & Worksite & Resources & Diagnostics;

interface Expedition {
  miningJob?: number;
  resumeCut?: true;
  oreSight?: "camera" | "survey";
  oreScreen?: () => boolean;
  remainingScreen?: number;
  veinTarget?: Point;
  deliveryFurnace?: Point;
  branch?: Branch;
  opening?: Branch;
  inspection?: Point;
  alternativeDimension?: string;
  bank?: Point;
}

interface Travel {
  retreat?: true;
  maintenance?: RoadTrip;
  extension?: Point;
  passage?: Passage;
  swim?: Point;
  guardSwim?: () => boolean;
  shore?: Point;
  exitGuard?: () => boolean;
  leavingWorkshop?: true;
  replacePickAtBench?: true;
  walkOnly?: true;
  exitPick?: string;
}

interface Worksite {
  relay?: NonNullable<RoomState["relay"]>;
  hutStep?: HutStep;
  workshop?: Point;
  furnaceRecess?: true;
  sortingAt?: string;
  refillStep?: "out" | "back" | "join";
  relayGuard?: () => boolean;
  firstTable?: Point;
  bedHead?: Point;
  bedding?: true;
  bedCamp?: Point;
  restoreButton?: true;
  workshopDoor?: { door: Point; cross: boolean; clearDirt?: true };
}

interface Resources {
  packedBench?: Point;
  grove?: ForestSite;
  stump?: Stump;
  pair?: Pair;
  visitField?: boolean;
  fieldDestination?: Point;
  timber?: Point;
  fieldTimber?: true;
  timberRelay?: true;
  timberReturn?: Point;
  contactExit?: number;
  harvest?: Harvest;
  kilnFuel?: number;
  surfaceFuel?: true;
  relayFuel?: true;
  repairWood?: { item: string; log: string };
  spareUntil?: number;
  reopen?: boolean;
}

interface Diagnostics {
  trace?: SupplyTrace;
}
