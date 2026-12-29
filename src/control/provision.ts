import { treadOverlap } from "./grass-descent.js";
import {
  canPlant,
  plantStep,
  rememberStump,
  type Stump,
} from "./reforestation.js";
import { fieldHut, type HutStep } from "./field-hut.js";
import { recoveryHealth } from "../minecraft/food.js";
import { forestWork, noteCut } from "./forest.js";
import { forestValid, type ForestSite } from "./forest-site.js";
import { bedHead, hasBed, prepareBed, tableSpace } from "./bedding.js";
import { breed, selectPair, type Pair } from "./breeding.js";
import {
  workshopAccess,
  workshopButton,
  workshopExit,
} from "./workshop-access.js";
import { FurnaceBank } from "./furnace-bank.js";
import { canReceive } from "../minecraft/pickup-space.js";
import { DiamondSearch } from "./diamond-supply.js";
import { miningOrder } from "./materials.js";
import { mineralYield, oreTier, oreTiers } from "../minecraft/ore.js";
import { Roadwork, type RoadStep, type RoadTrip } from "./roadwork.js";
import { footingMaterials } from "../minecraft/footing.js";
import {
  caveBank,
  escapeStep,
  supportsPlayer,
  restoreTread,
  rejoinStair,
} from "./escape.js";
import {
  candidate,
  miningShelter,
  residence,
  canResupplyPick,
  spareMaterials,
  prepareHandles,
  relayDestination,
  relayDisrupted,
  fitFurnace,
  stowCargo,
  processingMinimum,
  furnaceBay,
  surfaceBase,
  relayLanding,
  inspectRelay,
  lightBehind,
  relayStep,
  visitNeeded,
  unloadStone,
} from "./relay.js";
import {
  account,
  observeUse,
  remoteSurvey,
  prepare,
  remaining,
  supplies,
} from "./expedition.js";
import {
  cell,
  standingCell,
  galleryFloor,
  nearbyTip,
  reconcilePassageStep,
  recordPassageCut,
  recordPassageWalk,
  refillTarget,
  retrace,
  type Branch,
} from "./gallery.js";
import {
  address,
  initial,
  detect,
  deferPassage,
  rememberBank,
  beyondBank,
} from "./outcomes.js";
import { coastLeg, diagonalExit, passageLeg, type Passage } from "./coast.js";
import { food, shortages, tool } from "./provision-needs.js";
import {
  candidatePolicy,
  range,
  recordWork,
  workRetry,
} from "./provision-policy.js";
import { DecisionChecks } from "./decision.js";
import { quarryStands } from "./quarry.js";
import {
  fieldExit,
  Garden,
  canCultivate,
  hoes,
  type GardenWork,
} from "./garden.js";
import {
  drySandEdge,
  sandEdges,
  sandRadius,
  soilBanks,
  supportedLip,
} from "./yard.js";
import {
  expansionRadius,
  canStore,
  firstChestSite,
  storageFront,
  storageSite,
} from "./storehouse.js";
import { offset, reservedSite } from "./homestead.js";
import {
  canLight,
  lightStep,
  torchReaches,
  type LightWork,
} from "./lighting.js";
import {
  climbBack,
  leaveContestedStair,
  closerLeg,
  Prospect,
  surfaceRoutes,
  shelterLeg,
  ironLandings,
  nearbyWorkface,
  type Walk,
} from "./prospect.js";
import {
  canPatch,
  keepsExit,
  repairExit,
  rememberSoil,
  findBreach,
  surveyYard,
  repairStep,
  type RepairWork,
  noteRepairArrival,
} from "./repair.js";
import {
  heat,
  smelt,
  settleBatch,
  nextLoad,
  earliestReceipt,
  product as smeltedItem,
  type Heat,
} from "./smelting.js";
import {
  leavingContestedLoss,
  deferContestedWork,
  recentlyContestedWork,
  nearLoss,
  recovery,
  failedRecoveryPickup,
  recoveryView,
  type Recovery,
} from "./recovery.js";
import { key, type Point } from "../minecraft/survey.js";
import type { BodyVisibleEntity } from "../minecraft/player-body-observation.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import { findInventoryEquipmentUpgrade } from "../player/equipment-upkeep.js";
import { box, type RoomState } from "./model.js";
import {
  move,
  timberStep,
  fieldPlanks,
  afterTreeStep,
  continueTree,
  type Harvest,
  allocate,
  availableStock,
  due,
  furnaceInputs,
  consumedGoal,
  allowed,
  approach,
  offLimits,
  supportTable,
  placeStation,
  inBedRange,
  sleepPlan,
  shearable,
  type Context,
  type World,
  type Step,
} from "./planning.js";
import {
  homeReserve,
  fitsCargo,
  passingCargo,
  storageReach,
  stoneReserve,
  type Stores,
  type Trip,
} from "./storage.js";
import type { Execute } from "./room.js";

export { availableStock };

const ironReserveTarget = 128;

// Count portable supplies only. Stored blocks are usable iron, unlike the
// floor of a workshop. Storage memory already coalesces double chests.
function ironUnits(stock: Context["stock"]) {
  return (
    (stock.raw_iron ?? 0) +
    (stock.iron_ingot ?? 0) +
    (stock.iron_ore ?? 0) +
    (stock.deepslate_iron_ore ?? 0) +
    9 * ((stock.iron_block ?? 0) + (stock.raw_iron_block ?? 0)) +
    Math.floor((stock.iron_nugget ?? 0) / 9)
  );
}

function canBridge(s: RoomState, free: Context["stock"]) {
  return (
    !s.locks.includes("place") &&
    !s.locks.includes("equip") &&
    footingMaterials.some((name) => (free[name] ?? 0) > 0)
  );
}
interface Rest extends Step {
  bed: Point;
  exitStep?: boolean;
}
export interface SupplyTrace {
  route: string[];
  iron?: { item: string; n: number }[];
}
type Action = (
  | Step
  | Trip
  | Recovery
  | Rest
  | Heat
  | Walk
  | RepairWork
  | GardenWork
  | RoadStep
  | LightWork
) & {
  relay?: NonNullable<RoomState["relay"]>;
  grove?: ForestSite;
  stump?: Stump;
  hutStep?: HutStep;
  pair?: Pair;
  workshop?: Point;
  sortingAt?: string;
  refillStep?: "out" | "back" | "join";
  relayGuard?: () => boolean;
  exitGuard?: () => boolean;
  miningJob?: number;
  resumeCut?: true;
  visualOre?: true;
  veinTarget?: Point;
  deliveryFurnace?: Point;
  retreat?: true;
  trace?: SupplyTrace;
  maintenance?: RoadTrip;
  extension?: Point;
  firstTable?: Point;
  bedHead?: Point;
  bedding?: true;
  restoreButton?: true;
  workshopDoor?: { door: Point; cross: boolean; clearDirt?: true };
  visitField?: boolean;
  timber?: Point;
  harvest?: Harvest;
  kilnFuel?: number;
  repairWood?: { item: string; log: string };
  spareUntil?: number;
  reopen?: boolean;
  inspection?: Point;
  alternativeDimension?: string;
  bank?: Point;
  branch?: Branch;
  opening?: Branch;
  probe?: { pick: string; dimension: string; minimumDurability: number };
  shore?: Point;
  passage?: Passage;
  swim?: Point;
  guardSwim?: () => boolean;
};
type Unsafe = (p: Point) => boolean;

// Opportunistic pickup is not a recovery mission. A small horizontal
// distance alone can hide a long walk down a ledge and back.
export function quickPickup(from: Point, p: Point) {
  return range(from, p) <= 6 && Math.abs(from.y - p.y) <= 1.5;
}

const harvestPicks: Readonly<Record<string, number>> = {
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

const minerals = [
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
type OreOutcome =
  | "capacity"
  | "repair"
  | "protected"
  | "changed"
  | "support"
  | "ineligible"
  | "tool"
  | "approach"
  | "selected";
type OreCounts = Record<string, Partial<Record<OreOutcome | "seen", number>>>;
class SupplyChecks extends DecisionChecks {
  orePass = "earlierAction";
  readonly ores = Object.create(null) as OreCounts;

  count(name: string, outcome: OreOutcome | "seen") {
    const row = (this.ores[name] ??= {});
    row[outcome] = (row[outcome] ?? 0) + 1;
  }
}

// Route memory survives the loss of workshop furniture. Never use this
// position as proof that a particular chest or furnace can still be used.
function mineAnchor(s: RoomState, c: Context) {
  const r = s.relay;
  if (r?.dimension === c.dimension && r.visits > 0 && r.stay) return r;
}
const failureRetryMs = 60000;
const workshopRecheckRadius = 16;
const wading = (w: World, p: Point) =>
  ["water", "seagrass", "tall_seagrass", "kelp", "kelp_plant"].includes(
    w.block(p) ?? "",
  );
const equipPick = (item: string) =>
  ({ kind: "equip", item, destination: "hand" }) as const;

function protectedWall(s: RoomState, dimension: string, p: Point) {
  return (
    reservedSite(s, dimension, p) ||
    s.repairs.some((r) => r.dimension === dimension && range(r.position, p) < 4)
  );
}

// A trunk identified before the first cut can border a repair without
// belonging to the wall. Keep the wider buffer for leaves and scaffolding.
function protectedHarvest(s: RoomState, w: World, tree: Harvest, p: Point) {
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
function returnThrough(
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

export class Provisioner {
  private readonly bank = new FurnaceBank();
  // Preserve the destination, never a button or permission, across the two
  // legs of a return. Reconstruct the entrance from the next observation.
  private entering?: { survey: Point; dimension: string; until: number };
  readonly roads = new Roadwork();
  private readonly observed = new WeakMap<Action, ApproachCounts>();
  private history: ReturnType<Provisioner["record"]>[] = [];
  get decisions() {
    return this.history;
  }
  private record(
    c: Context,
    v: View,
    s: RoomState,
    at: number,
    checks: SupplyChecks,
    a: Action | undefined,
    stage: "preview" | "selection",
    approach: ApproachCounts | undefined,
  ) {
    // Count even the unvisited tail after the first match. Never probe the
    // world again or feed diagnostics into the checks that drive replanning.
    for (const b of v.perception.blocks)
      if (b.position.dimension === c.dimension && oreTier(b.name) > 0)
        checks.count(b.name, "seen");
    const threats = v.perception.nearbyHostiles;
    const missing = shortages(c, v);
    return {
      at,
      review: s.experience
        ? {
            alarm: s.experience.alarm,
            method: s.experience.method,
            progress: s.experience.progress,
            misses: s.experience.misses,
            probes: s.experience.probes,
            repeats: s.experience.repeats,
            side: s.experience.side ? { ...s.experience.side } : null,
            previous: s.experience.result,
          }
        : undefined,
      stage,
      // Stable tag for the local replay. No target or operation arguments.
      shore: !!a?.shore,
      approach,
      dimension: c.dimension,
      health: c.health,
      food: c.food,
      tick: c.tick,
      rain: c.rain,
      nearest: threats?.entities.reduce<number | null>(
        (d, e) => (e.health === 0 ? d : Math.min(d ?? Infinity, e.distance)),
        null,
      ),
      partial:
        threats?.candidateSearchMayBeTruncated === true ||
        !!threats?.omittedEntityCandidates,
      repairs: s.repairs.filter((r) => r.dimension === c.dimension).length,
      needs: missing.map((n) => ({
        name:
          n.items === food
            ? "food"
            : (n.items.find((i) => i.startsWith("iron_")) ?? n.items[0]),
        count: n.count,
      })),
      ores: checks.ores,
      orePass: Object.keys(checks.ores).length ? checks.orePass : undefined,
      checks: checks.rows,
      omitted: checks.omitted,
      route: a?.trace?.route.slice(0, 5),
      op: a?.op?.kind,
      reason: a?.phase ?? this.assessment?.reason ?? "操作の選択なし",
      retry: this.assessment && this.after > at ? this.after : undefined,
    };
  }
  private after = 0;
  private takeCoverUntil = 0;
  private contact?: () => boolean;
  followPursuer(contact: () => boolean) {
    this.contact = contact;
  }
  get inCover() {
    return (
      Date.now() < this.takeCoverUntil || (!!this.contact && this.contact())
    );
  }
  private kilnSeen?: { position: Point; dimension: string; until: number };
  private passage:
    | undefined
    | {
        line: Passage;
        until: number;
        dimension: string;
        last: Point;
      };
  private checkCoast = 0;
  private swimming?: { p: Point; dimension: string; until: number };
  private shores: { p: Point; dimension: string; until: number }[] = [];
  private nextShore = 0;
  private shoreArrival?: { p: Point; dimension: string; until: number };
  private soilVisits: { p: Point; dimension: string; until: number }[] = [];
  private blockedBanks: { p: Point; dimension: string; until: number }[] = [];
  assessment?: {
    at: number;
    dimension: string;
    needs: string[];
    reason: string;
  };

  // A recipe can disappear from the local candidate set as a furnace or
  // chest comes into view. Finish the last confirmed approach before
  // ranking optional jobs again. Revalidate using the fresh observation.
  private sorting: { site: string; until: number } | undefined;
  private arrival:
    | undefined
    | {
        dimension: string;
        until: number;
        at: Point;
        move: string;
        take?: { item: string; count: number; held: number };
      };
  private resumeWithdrawal(
    s: RoomState,
    c: Context,
    stores: Stores,
    now: number,
  ) {
    const arrival = this.arrival,
      request = arrival?.take;
    if (
      !arrival ||
      !request ||
      arrival.until <= now ||
      arrival.dimension !== c.dimension ||
      s.smelting ||
      s.replant ||
      (c.stock[request.item] ?? 0) !== request.held ||
      s.locks.includes("open_window")
    )
      return;
    const transfer = stores.fetch(c, [request.item], request.count);
    if (
      transfer?.op?.kind === "open_window" &&
      stores.sameContainer(transfer.storage.position, arrival.at)
    )
      return transfer;
  }
  private trunk: Harvest | undefined;
  private interruptedTree: Harvest | undefined;
  private lastLog: { tree: Harvest; held: number; until: number } | undefined;
  // A missed cut says nothing about another tree in the same grove.
  // Retain each failed root across trips, including alternating targets.
  private readonly failedTimber = new Map<string, number>();
  private deferTree(dimension: string, root: Point, now: number) {
    for (const [id, until] of this.failedTimber)
      if (until <= now) this.failedTimber.delete(id);
    this.failedTimber.set(dimension + ":" + key(root), now + 180000);
  }
  private timberTrip:
    | {
        home: Point;
        dimension: string;
        returning: boolean;
        limit: number;
        until: number;
        target: Point;
        legs: number;
        spareUntil?: number;
        repairWood?: Action["repairWood"];
        fuel?: { until: number; units: number };
      }
    | undefined;
  private stalledDelivery?: {
    dimension: string;
    from: Point;
    furnace: Point;
    until: number;
  };
  private missedVein?: {
    dimension: string;
    from: Point;
    target: Point;
    until: number;
  };
  private readonly deferredOres = new Map<
    string,
    { p: Point; name: string; dimension: string; until: number }
  >();
  private oreArrival:
    | { target: Point; until: number; dimension: string; recheck?: string }
    | undefined;
  private fieldCheck = 0;
  private breachCheck = 0;
  private lightCheck = 0;
  private recentTorches: Point[] = [];
  recentLight(w: World, p: Point) {
    return this.recentTorches.some((q) => torchReaches(w, q, p));
  }
  rememberTorch(position: Point) {
    this.recentTorches.unshift(position);
    this.recentTorches.length = Math.min(24, this.recentTorches.length);
  }
  async countTorch(
    s: RoomState,
    w: World,
    before: Context,
    position: Point,
    current: () => boolean,
  ) {
    if (!remaining(s)) return;
    const consumed = await observeUse(
      before,
      () => w.context(),
      () => w.block(position) === "torch",
      current,
    );
    if (!current()) return;
    if (consumed) account(s, "used", before.stock, consumed, 1, Date.now());
    else if (s.expedition) s.expedition.uncertain++;
  }
  // Keep failed footing beyond the operation cooldown, across supply trips.
  private readonly repairMisses = new Map<string, Map<string, number>>();
  private blockedRepair:
    { p: Point; until: number; dimension: string } | undefined;
  private garden = new Garden();
  private prospect = new Prospect();
  private diamondSearch = new DiamondSearch();
  private restDay = -1;
  private dawnUntil = 0;
  // A blocked exit affects every bed, even before the first sleep attempt.
  private blockedExit?: {
    from: Point;
    toward: Point;
    dimension: string;
    until: number;
    failures: number;
  };
  private refusals = 0;
  private retryRest = 0;
  private beds = new Map<string, number>();
  private bedCraftRetry = 0;
  private bedCraftPause = 0;
  private failures = new Map<string, number>();
  private readonly craftMisses = new Map<
    string,
    {
      dimension: string;
      cell: string;
      counts: Record<string, number>;
    }
  >();
  // Evidence only. Keep a miss past the retry deadline while the drop
  // remains in view, without persisting an entity ID or extending the ban.
  private missedPickups = new Set<number>();
  private readonly craftCounts = new WeakMap<Action, number>();
  private previous = "";
  private repeats = 0;
  private repeatUntil = 0;
  private steps = 0;
  wakeForCover() {
    // A threat at the threshold supersedes the idle supply timer.
    // Individual failed operations remain on their own cooldown.
    this.after = 0;
  }
  get due() {
    return Date.now() >= this.after;
  }
  next(
    s: RoomState,
    w: World,
    c: Context,
    v: View,
    stores: Stores,
    unsafe: Unsafe,
    stage: "preview" | "selection" = "selection",
    indoors?: (point: Point) => boolean,
    checkEmergencyMeal = false,
  ): Action | undefined {
    if (!this.due) return;
    delete this.assessment;
    const now = Date.now();
    const checks = new SupplyChecks();
    const e = (s.experience ??= initial(c.dimension, now));
    if (c.dimension !== e.dimension) s.experience = initial(c.dimension, now);
    if (stage === "selection") {
      if (s.breeding?.result === "attempt" && now - s.breeding.at >= 20000)
        s.breeding.result = "unknown";
      prepare(s, c, now);
      for (const id of this.missedPickups) {
        if (
          !v.perception.nearbyDroppedItems?.entities.some(
            (d) => d.id === id && d.position.dimension === c.dimension,
          )
        )
          this.missedPickups.delete(id);
      }
    }
    // Finishing equipment must not end an active stockpile trip. Rebuild
    // a missing departure at a witnessed mine level or a stocked workshop.
    const mine = s.experience;
    const front = residence(s, w, c);
    const anchor = front ?? mineAnchor(s, c);
    const home = surfaceBase(s);
    const level = home && Math.max(16, home.y - 54);
    let remainingIron = 0;
    if (
      anchor &&
      level !== undefined &&
      c.position.y <= anchor.work.y + 3 &&
      mine.galleries?.some((g) => Math.abs(g.y - level) <= 6)
    ) {
      const below =
        c.position.y <= anchor.work.y - 8 &&
        Math.abs(c.position.y - level) <= 6;
      const stock = availableStock(s, c, w);
      // Surface errands clear the active trip. A bed or spawn alone is
      // insufficient evidence: require a visited staging area, loaded
      // workbench, local storage and current supplies. Include the same
      // nearby area in which replan() does not walk back to the workshop.
      const resume =
        !mine.depart &&
        !below &&
        anchor.visits > 0 &&
        !!anchor.stay &&
        mine.dimension === c.dimension &&
        range(c.position, anchor.work) <= 16 &&
        w.block(anchor.crafting_table) === "crafting_table" &&
        (w.block(anchor.chest) === "chest" ||
          (home &&
            range(home, anchor.work) <= 16 &&
            w.block(home) === "chest")) &&
        !s.locks.includes("move_to") &&
        !s.locks.includes("dig") &&
        (stock.raw_iron ?? 0) > 0 &&
        !!stock.iron_pickaxe &&
        (stock.torch ?? 0) > 4 &&
        c.food >= 12 &&
        !shortages(c, v).length;
      if (mine.depart || below || resume) {
        remainingIron = Math.max(
          0,
          ironReserveTarget -
            (stock.raw_iron ?? 0) -
            (stock.iron_ingot ?? 0) -
            (stock.iron_ore ?? 0) -
            (stock.deepslate_iron_ore ?? 0),
        );
        if (
          remainingIron &&
          !mine.depart &&
          (below || resume) &&
          stage === "selection" &&
          s.mode === "auto" &&
          c.health > 0
        ) {
          mine.depart = now;
          mine.checked = mine.probes;
          mine.descended = true;
        }
      }
    }
    const evaluate = (): Action | undefined =>
      this.evaluate(
        s,
        w,
        c,
        recoveryView(s, w, c, v, checks),
        stores,
        unsafe,
        checks,
        now,
        stage === "selection",
        remainingIron,
        indoors,
        checkEmergencyMeal,
      );
    // Count checks, not enemies. A different candidate may be rejected
    // after a covered approach was accepted. Match the exact survey point.
    const accepted = new WeakSet<Point>();
    const counts: ApproachCounts = {
      covered: 0,
      unshielded: 0,
      otherRisk: 0,
      selectedCovered: false,
      arrival: null,
    };
    const surveyStep = (a: Action): a is Walk & Action =>
      "survey" in a && "returning" in a;
    const storageStep = (a: Action): a is Trip & Action => "storage" in a;
    const confirmedCover = (a: Action) =>
      "survey" in a && accepted.has(a.survey);
    let result = w.observeApproaches
      ? w.observeApproaches((target, reason) => {
          if (reason !== "clear") counts[reason]++;
          if (reason === "covered") accepted.add(target);
          else accepted.delete(target);
        }, evaluate)
      : evaluate();
    if (
      result &&
      !result.retreat &&
      !result.workshopDoor &&
      !result.swim &&
      !result.exitGuard &&
      !result.miningJob &&
      !indoors &&
      !v.self.inWater &&
      s.mode === "auto" &&
      (result.bedding ||
        "storage" in result ||
        "furnace" in result ||
        surveyStep(result))
    ) {
      const leg = workshopAccess(s, w, c, result.op);
      if (
        leg?.op &&
        !this.failures.has(JSON.stringify(leg.op)) &&
        !workRetry(s, w, c, leg.op, now)
      )
        result =
          surveyStep(result) && result.returning && !result.via
            ? returnThrough(leg, result.survey)
            : leg;
    }
    // Some automatic survey legs have their own selection logic. Apply
    // the same screen before dispatching them as ordinary provisioning.
    if (
      indoors &&
      result?.op?.kind === "move_to" &&
      !result.retreat &&
      !result.exitGuard &&
      !result.swim &&
      !result.miningJob &&
      !result.hutStep &&
      !("loss" in result) &&
      c.food >= 12 &&
      !indoors(result.op.position)
    ) {
      checks.reject("調達", "追跡中の敵に接近する補給経路を除外");
      result = undefined;
    }
    if (result && surveyStep(result) && remoteSurvey(s, c, result)) {
      const kit = supplies(availableStock(s, c, w), true);
      if (!kit.ready) {
        checks.add("探索", "遠征物資が目安以下・補充候補を記録");
        if (stage === "selection") s.provisionUntil = now + 1800000;
      }
    }
    if (result && result.op?.kind === "move_to" && confirmedCover(result)) {
      counts.selectedCovered = true;
      if (stage === "selection") {
        counts.arrival = "pending";
        this.observed.set(result, counts);
      }
    }
    const exp = s.experience;
    const guard =
      v.self.sleeping ||
      s.mode !== "auto" ||
      !!s.smelting ||
      s.jobs.some((j) => j.field?.stage === "grow" && j.next > now) ||
      checks.rows.some((r) => r.blocked && r.area === "安全");
    const alarm = detect(
      exp,
      now,
      result
        ? ""
        : (checks.rows.find((r) => r.blocked && r.area === "探索")?.detail ??
            checks.rows.find((r) => r.blocked)?.detail ??
            "保留"),
      guard ? "安全・休息・工程待ち" : "",
      remainingIron > 0 ||
        shortages(c, v).some((n) => n.items.some((i) => i.startsWith("iron_"))),
    );
    if (alarm && !checks.rows.some((r) => r.area === "安全" && r.blocked))
      checks.add("進捗", alarm);
    if (stage === "selection" && result) {
      if (result.op?.kind === "craft")
        this.craftCounts.set(result, c.stock[result.op.item] ?? 0);
      const nowWaiting =
        this.prospect.localWork(now, c.dimension) ||
        !!s.smelting ||
        s.jobs.some((j) => j.field?.stage === "grow" && j.next > now);
      const primary =
        "survey" in result ||
        !!result.probe ||
        !!result.trace?.iron ||
        ("furnace" in result && !("input" in result));
      if (exp.side && primary) {
        checks.add("復帰", exp.side.reason + "から元工程を再評価");
        delete exp.side;
      } else if (!primary && nowWaiting && !("bed" in result)) {
        const side = (exp.side ??= {
          since: now,
          until:
            s.smelting?.check ??
            (this.prospect.resumeAt > now
              ? this.prospect.resumeAt
              : now + 60000),
          steps: 0,
          reason: s.smelting
            ? "製錬待ち"
            : this.prospect.localWork(now, c.dimension)
              ? "探索休止"
              : "生育待ち",
        });
        side.steps++;
        checks.add(
          "割り込み",
          side.reason + "に別工程を実行",
          false,
          side.until,
        );
      }
    }
    if (
      result?.op &&
      "position" in result.op &&
      w.safeApproach?.(result.op.position, "supply") === false
    )
      checks.add("安全", "接近に危険あり・操作後に再観測");
    if (
      stage === "selection" &&
      result?.op?.kind === "move_to" &&
      !guard &&
      !result.retreat &&
      !result.exitGuard &&
      !result.swim &&
      !result.passage &&
      !result.workshopDoor &&
      !result.relay &&
      !result.relayGuard &&
      !result.timberWater &&
      !s.repairs.length &&
      !s.replant &&
      this.roads.pending &&
      ((surveyStep(result) &&
        !result.retrace &&
        !result.gallery &&
        !result.stairSteps &&
        !result.inspectFace &&
        !result.restartFrom) ||
        "storage" in result)
    ) {
      const goal = result.op;
      const context = () =>
        JSON.stringify([
          s.landmarks,
          s.locks,
          s.zones,
          s.jobs.map((j) => [j.id, j.status, j.urgent]),
          s.experience?.depart,
        ]);
      const target = cell(goal.position);
      const previous = context();
      const original = w.block(target);
      const needs = shortages(c, v);
      const needed = (fresh: View) => {
        if (
          context() !== previous ||
          s.smelting ||
          s.repairs.length ||
          s.replant ||
          w.block(target) !== original ||
          unsafe(target)
        )
          return false;
        const live = w.context();
        if (storageStep(result)) {
          if (
            s.locks.includes("open_window") ||
            !["chest", "barrel"].includes(original ?? "")
          )
            return false;
          if (result.deposit)
            return (
              (live.stock[result.deposit.item] ?? 0) >= result.deposit.count
            );
          if (result.take)
            return (
              (live.stock[result.take.item] ?? 0) <
              (c.stock[result.take.item] ?? 0) + result.take.count
            );
          return !stores.cacheAt(target, live.dimension);
        }
        if (surveyStep(result) && result.returning) return true;
        return shortages(live, fresh).some((n) =>
          needs.some((old) => old.items === n.items),
        );
      };
      const trip = this.roads.trip(
        s,
        w,
        v,
        availableStock(s, c, w),
        now,
        goal,
        needed,
      );
      if (trip) {
        result.maintenance = trip;
        checks.add("帰路", "目的地を保持して通過区間を整備");
      }
    }
    const row = this.record(
      c,
      v,
      s,
      now,
      checks,
      result,
      stage,
      w.observeApproaches ? counts : undefined,
    );
    this.history = [
      row,
      ...this.history
        .filter((old) => old.dimension === row.dimension && old.at <= now)
        .slice(0, 5),
    ];
    return result;
  }
  private evaluate(
    s: RoomState,
    w: World,
    c: Context,
    v: View,
    stores: Stores,
    unsafe: Unsafe,
    checks: SupplyChecks,
    now: number,
    commit: boolean,
    tripIron: number,
    indoors?: (point: Point) => boolean,
    checkEmergencyMeal = false,
  ): Action | undefined {
    const pause = (reason: string, delay = 5000) => {
      const needs: string[] = [];
      const repairs = s.repairs.filter(
        (r) => r.dimension === c.dimension,
      ).length;
      if (repairs) needs.push("修繕候補 " + String(repairs));
      const missing = shortages(c, v);
      if (missing.some((n) => n.items === food)) needs.push("食料");
      if (
        missing.some((n) =>
          /_(helmet|leggings|boots|chestplate)$/u.test(n.items[0] ?? ""),
        )
      )
        needs.push("防具");
      if (missing.some((n) => n.items[0] === "torch")) needs.push("松明");
      if (
        missing.some((n) =>
          /_(pickaxe|sword|shovel|axe|hoe)$/u.test(n.items[0] ?? ""),
        )
      )
        needs.push("道具・武器");
      this.assessment = { at: now, dimension: c.dimension, needs, reason };
      this.after = now + delay;
      return undefined;
    };
    if (
      s.mode !== "auto" ||
      v.window ||
      v.dimension !== c.dimension ||
      c.health <= 0 ||
      v.self.sleeping ||
      v.self.mountedEntityId != null
    ) {
      checks.reject(
        "前提",
        s.mode !== "auto"
          ? "自動運転外"
          : v.window
            ? "コンテナ操作中"
            : v.dimension !== c.dimension
              ? "観測した次元が不一致"
              : c.health <= 0
                ? "死亡"
                : v.self.sleeping
                  ? "就寝中"
                  : "騎乗中",
      );
      return;
    }
    if (v.self.inLava || v.self.onFire || v.self.suffocating)
      checks.add("安全", "被害あり・脱出操作を優先");
    const nearbyThreats = (v.perception.nearbyHostiles?.entities ?? []).filter(
      (e) => e.distance < 12 && e.health !== 0,
    );
    const threatened = nearbyThreats.length > 0;
    if (threatened) checks.add("安全", "近くに敵・作業と防御を再評価");
    if (c.health < 14 || c.food < 12 || w.thunderstorm?.())
      checks.add("安全", "体調や天候を考慮しつつ行動を選択");
    const zones = s.zones.filter((z) => z.dimension === c.dimension);
    const risk = (p: Point) => unsafe(p) || nearLoss(s, p, c.dimension);
    const restricted = (p: Point) => offLimits(p, zones);
    if (
      commit &&
      reconcilePassageStep(
        w,
        c,
        s.experience,
        (p) => restricted(p) || protectedWall(s, c.dimension, p),
      )
    )
      checks.add("掘進", "直前に掘ったマスへの前進を現在地で確認");
    for (const [k, t] of this.failures) if (t <= now) this.failures.delete(k);
    for (const [stamp, miss] of this.craftMisses) {
      if (!this.failures.has(stamp)) {
        this.craftMisses.delete(stamp);
        continue;
      }
      // Unrelated pickups do not make a failed recipe viable. Release the
      // cooldown early when the next plan can use new workshop evidence.
      if (
        miss.dimension !== c.dimension ||
        miss.cell !== key(cell(c.position)) ||
        Object.entries(miss.counts).some(
          ([item, n]) => (c.stock[item] ?? 0) > n,
        ) ||
        supportTable(c, w, zones)
      ) {
        this.failures.delete(stamp);
        this.craftMisses.delete(stamp);
      }
    }
    if (this.failures.size)
      checks.add(
        "再試行",
        String(this.failures.size) + " 操作を一時除外 ・ 最初の解除",
        true,
        Math.min(...this.failures.values()),
      );
    const feet = {
      x: Math.floor(c.position.x),
      y: Math.floor(c.position.y),
      z: Math.floor(c.position.z),
    };
    const closed = (q: Point) =>
      reservedSite(s, c.dimension, q) || restricted(q);
    const entry = this.entering;
    if (entry) {
      if (
        entry.dimension === c.dimension &&
        entry.until > now &&
        !v.self.inWater &&
        !v.self.onFire &&
        !v.self.inLava &&
        !v.self.suffocating &&
        !threatened &&
        !indoors &&
        !checkEmergencyMeal &&
        !s.relay &&
        range(c.position, entry.survey) <= 16
      ) {
        const leg = workshopAccess(s, w, c, move(entry.survey, "").op);
        if (
          leg?.op &&
          allowed(leg.op, s, c.dimension) &&
          !this.failures.has(JSON.stringify(leg.op)) &&
          !workRetry(s, w, c, leg.op, now)
        ) {
          return returnThrough(leg, entry.survey);
        }
      }
      if (commit) delete this.entering;
    }
    const passage = this.passage;
    if (passage) {
      if (
        passage.dimension === c.dimension &&
        passage.until > now &&
        Math.hypot(
          passage.last.x - c.position.x,
          passage.last.z - c.position.z,
        ) < 1.6 &&
        !s.locks.includes("move_to")
      ) {
        // Between two surface hops the physics tick may briefly pull
        // the feet below the top liquid cell. Let surfacing take priority.
        if (v.self.inWater && c.position.y < passage.line.start.y - 1.05)
          return pause("渡水中に浮上を確認", 200);
        const step = passageLeg(w, c.position, passage.line, closed);
        if (
          step?.op &&
          allowed(step.op, s, c.dimension) &&
          !this.failures.has(JSON.stringify(step.op))
        ) {
          checks.add("帰路", "対岸と水面を再確認");
          return step;
        }
      }
      this.passage = undefined;
    }
    if (
      !v.self.inWater &&
      w.block(feet) === "air" &&
      w.block(offset(feet, 0, -1)) === "water" &&
      w.block(offset(feet, 0, -2)) === "water"
    )
      return pause("水面で着水を確認", 250);
    if (v.self.inWater && !s.locks.includes("move_to")) {
      checks.add("安全", "水中では岸への退避を優先");
      const p = {
        x: Math.floor(c.position.x),
        y: Math.floor(c.position.y),
        z: Math.floor(c.position.z),
      };
      const dry = (q: Point) => w.block(q) === "air";
      const solid = (q: Point) =>
        /^(grass_block|dirt|stone|cobblestone|sand|[a-z_]+_planks)$/u.test(
          w.block(q) ?? "",
        );
      const below = { ...p, y: p.y - 1 };
      const continuation =
        this.swimming?.dimension === c.dimension &&
        this.swimming.until > now &&
        range(this.swimming.p, c.position) < 1.6;
      // A shelf can be wider than the local five-cell wading search.
      // Continue along it only with uninterrupted, verified footing.
      const shelf = solid(below);
      // Crossing several legs on one shallow shelf must admit the same
      // plants as wading. Never infer a deep swimming route from a plant.
      const passableWater = (q: Point) =>
        shelf
          ? wading(w, q) && solid(offset(q, 0, -1))
          : w.block(q) === "water";
      const blocked = (q: Point) =>
        reservedSite(s, c.dimension, q) || restricted(q);
      const clearSwim = (target: Point, distance: number) => {
        const n = Math.min(distance, 6);
        for (let k = 1; k <= n; k++) {
          const q = offset(
            p,
            Math.sign(target.x - p.x) * k,
            0,
            Math.sign(target.z - p.z) * k,
          );
          if (
            blocked(q) ||
            blocked(offset(q, 0, 1)) ||
            !dry(offset(q, 0, 1)) ||
            !dry(offset(q, 0, 2))
          )
            return false;
          if (k === distance) {
            if (
              !solid(q) &&
              !["clay", "sandstone", "gravel"].includes(w.block(q) ?? "")
            )
              return false;
          } else if (!passableWater(q)) return false;
        }
        return true;
      };
      if (shelf && !continuation && wading(w, p) && dry(offset(p, 0, 1))) {
        // Finish an in-reach stock check before walking straight back
        // to shore. Revalidate any requested withdrawal as on dry land.
        const trip = this.arrival;
        if (
          trip?.dimension === c.dimension &&
          trip.until > now &&
          !threatened &&
          !v.self.suffocating &&
          !v.self.onFire &&
          (v.self.oxygen ?? 20) > 14
        ) {
          stores.refresh(s, w, c, restricted);
          const check =
            this.resumeWithdrawal(s, c, stores, now) ??
            stores.inspectAt(c, trip.at);
          if (
            check?.op?.kind === "open_window" &&
            allowed(check.op, s, c.dimension) &&
            !this.failures.has(JSON.stringify(check.op))
          )
            return check;
        }
        const exits: Point[] = [];
        for (const [x, z] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          for (let d = 1; d <= 5; d++) {
            const q = { x: p.x + x * d, y: p.y, z: p.z + z * d };
            if (
              reservedSite(s, c.dimension, q) ||
              restricted(q) ||
              reservedSite(s, c.dimension, offset(q, 0, 1)) ||
              !dry({ ...q, y: q.y + 1 })
            )
              break;
            if (wading(w, q) && solid({ ...q, y: q.y - 1 })) continue;
            const land = solid(q) ? { ...q, y: q.y + 1 } : q;
            if (
              dry(land) &&
              dry({ ...land, y: land.y + 1 }) &&
              solid({ ...land, y: land.y - 1 }) &&
              !reservedSite(s, c.dimension, land)
            )
              exits.push(land);
            break;
          }
        }
        for (const land of exits.sort(
          (a, b) => range(a, c.position) - range(b, c.position),
        )) {
          const exit = move(land, "浅瀬から岸へ戻る", 0.65);
          if (
            !this.failures.has(JSON.stringify(exit.op)) &&
            exit.op &&
            allowed(exit.op, s, c.dimension)
          ) {
            // A one-block lip in water needs sustained upward input.
            // Use the same bounded swim as on a longer shelf, preserving
            // flat walk-outs and the original nearest-bank order.
            const distance = Math.abs(land.x - p.x) + Math.abs(land.z - p.z);
            const clear = () =>
              dry(offset(p, 0, 2)) && clearSwim(land, distance);
            if (land.y === p.y + 1 && clear())
              return { ...exit, swim: land, guardSwim: clear };
            return exit;
          }
        }
      }
      if (
        passableWater(p) &&
        (shelf || w.block(below) === "water" || continuation)
      ) {
        // At the surface, a long swim is only a series of short hops.
        // Find a real, loaded landing first. Never walk on an assumed floor.
        if (dry({ ...p, y: p.y + 1 }) && dry({ ...p, y: p.y + 2 })) {
          const options: { land: Point; target: Point; distance: number }[] =
            [];
          for (const [dx, dz] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ] as const) {
            for (let d = 1; d <= 48; d++) {
              const q = offset(p, dx * d, 0, dz * d);
              const up = offset(q, 0, 1);
              if (
                blocked(q) ||
                blocked(up) ||
                !dry(up) ||
                !dry(offset(up, 0, 1))
              )
                break;
              if (passableWater(q)) continue;
              const cell = w.block(q);
              if (
                solid(q) ||
                cell === "gravel" ||
                cell === "clay" ||
                cell === "sandstone"
              ) {
                const target = d <= 6 ? up : offset(p, dx * 6, 0, dz * 6);

                options.push({ land: up, target, distance: d });
              }
              break;
            }
          }
          for (const { land, target, distance } of options.sort(
            (a, b) => a.distance - b.distance,
          )) {
            const step = move(
              target,
              land === target ? "水面から岸へ上がる" : "水面を岸に向かって泳ぐ",
              0.65,
            );
            if (
              step.op &&
              allowed(step.op, s, c.dimension) &&
              !this.failures.has(JSON.stringify(step.op))
            ) {
              checks.add(
                "安全",
                "上陸できる岸まで " + String(distance) + " ブロック",
              );
              return {
                ...step,
                swim: target,
                guardSwim: () => clearSwim(target, distance),
              };
            }
          }
          if (!shelf) {
            const diagonal = diagonalExit(w, c.position, blocked);
            if (
              diagonal?.op &&
              allowed(diagonal.op, s, c.dimension) &&
              !this.failures.has(JSON.stringify(diagonal.op))
            ) {
              checks.add("安全", "斜めの岸まで水面と両脇を確認");
              return diagonal;
            }
          }
          checks.add("安全", "上陸地点なし・他の行動を検討");
        }
      }
    }
    // Rotate work priorities without suspending every other job at the boundary.
    if (this.steps >= 40) this.steps = 0;
    this.soilVisits = this.soilVisits.filter((b) => b.until > now);
    this.blockedBanks = this.blockedBanks.filter((b) => b.until > now);

    const { overworld, eligible: feasible } = candidatePolicy<Action>(
      s,
      c,
      risk,
      this.failures,
      checks,
    );
    const distantBase = surfaceBase(s);
    const front = residence(s, w, c);
    const eligible = (a: Action | undefined): a is Action => {
      if (!feasible(a) || !a.op) return false;
      // A walk is useful only if we can still interact at its destination.
      // Keep a failed open on cooldown even after leaving the workshop.
      if (a.op.kind === "move_to") {
        // Keep looking for work inside instead of reopening the exit for a
        // supply run. Recovery, urgent food and requested work take priority.
        if (
          indoors &&
          !a.retreat &&
          !a.exitGuard &&
          !a.swim &&
          !a.miningJob &&
          c.food >= 12 &&
          !indoors(a.op.position)
        )
          return checks.reject("調達", "投擲から退避直後・屋内の作業を優先");
        const position =
          "furnace" in a
            ? a.furnace
            : "storage" in a
              ? a.storage.position
              : undefined;
        if (
          position &&
          !feasible({
            phase: a.phase,
            op: { kind: "open_window", target: { kind: "block", position } },
          })
        )
          return false;
      }
      const retryAt = workRetry(s, w, c, a.op, now);
      if (retryAt)
        return checks.reject(
          "再試行",
          a.op.kind + " ・ 同じ条件で繰り返し失敗",
          retryAt,
        );
      if (!front || !distantBase || a.op.kind !== "move_to") return true;
      const p = a.op.position;
      // Route legs inside the mine may climb to the workshop. Explicit
      // missions are dispatched outside this autonomous supply planner.
      const homeArea = (q: Point) =>
        q.y > front.work.y + 5 && range(q, distantBase) <= 24;
      if (
        !homeArea(p) ||
        (homeArea(c.position) && range(c.position, distantBase) <= 4)
      )
        return true;
      if (
        "repair" in a ||
        "loss" in a ||
        (a.timber &&
          ((c.stock.torch ?? 0) < 5 ||
            !Object.keys(c.stock).some(
              (k) =>
                k.endsWith("_pickaxe") &&
                (harvestPicks[k] ?? 0) >= 2 &&
                c.stock[k],
            ))) ||
        (("visitField" in a || a.expectedBlock === "wheat") &&
          food.reduce((n, k) => n + (c.stock[k] ?? 0), 0) < 4) ||
        ("furnace" in a && (s.smelting || (!front.furnace && a.input)))
      )
        return true;
      if ("storage" in a && a.take) {
        const item = a.take.item;
        const local = front.cache?.stock[item] ?? 0;
        if (
          local < a.take.count &&
          (stores.cacheAt(a.storage.position, c.dimension)?.[item] ?? 0) > 0
        )
          return true;
      }
      if (
        s.replant?.dimension === c.dimension &&
        range(p, s.replant.position) < 4
      )
        return true;
      return checks.reject("帰路", "前線で継続・本拠点固有の作業なし");
    };
    const choose = (a: Action, ...route: string[]): Action => {
      this.after = 0;
      return route.length
        ? {
            ...a,
            trace: { ...a.trace, route: [...route, ...(a.trace?.route ?? [])] },
          }
        : a;
    };

    if (overworld && v.self.inWater) {
      const bank = () =>
        caveBank(
          s,
          w,
          w.context(),
          (p) => restricted(p) || protectedWall(s, c.dimension, p),
          v.self.equipment.hand?.name,
        );
      const exit = bank();
      if (feasible(exit))
        return choose(
          {
            ...exit,
            exitGuard: () =>
              JSON.stringify(bank()?.op) === JSON.stringify(exit.op),
          },
          "帰路",
          "地下の岸へ上陸",
        );
    }
    if (s.lastSoilRepair && !restricted(s.lastSoilRepair.position)) {
      const step = repairExit(s, w, c);
      if (step?.op) {
        const action = {
          ...step,
          bed: s.lastSoilRepair.position,
          exitStep: true,
          reopen: true,
        };
        if (eligible(action)) return choose(action, "修繕箇所から退避");
      }
    }
    if (
      overworld &&
      !v.self.onFire &&
      !v.self.inLava &&
      !v.self.inWater &&
      !v.self.suffocating &&
      (s.forest || s.relay)
    ) {
      const danger = threatened || this.inCover;
      const task = fieldHut(
        s,
        w,
        c,
        availableStock(s, c, w),
        danger,
        !indoors &&
          !s.replant &&
          !s.smelting &&
          !s.firing &&
          c.health >= 14 &&
          c.food >= 12,
      );
      if (task === "wait") return pause("前線小屋の戸を閉めて待避中", 1000);
      if (task && eligible(task)) {
        if (commit) {
          s[task.slot] = task.hut;
          if (threatened) this.takeCoverUntil = now + 4000;
        }
        return choose({ ...task, hutStep: task }, "前線小屋");
      }
    }
    const weakened = c.health < recoveryHealth;
    const needMeal =
      overworld &&
      weakened &&
      c.food < 18 &&
      !food.some((item) => c.stock[item]);
    // Voluntary sleep cannot restore health on an empty stomach. Keep
    // the trip to the field intact through harvest and baking.
    const urgentField = needMeal && s.garden?.dimension === c.dimension;
    // A blind stock check is not a withdrawal. Opening a box in reach
    // remains useful, but don't walk back into a recent hazard to inspect it.
    const exposedInspection = (trip: Trip) =>
      trip.op?.kind === "move_to" &&
      threatened &&
      (risk(trip.op.position) ||
        w.safeApproach?.(trip.op.position, "supply") === false);
    const remembered = miningShelter(
      s,
      c,
      !!front && range(c.position, front.work) <= 2,
    );
    const shelter =
      remembered && !relayDisrupted(w, remembered) ? remembered : undefined;
    // Limit detours for voluntary sleep, independently of weather.
    const localBed = (p: Point) => {
      if (front && p.y > front.work.y + 5) return false;
      const leg = range(c.position, p);
      if (leg > 24) return false;
      if (!distantBase || leg <= 4) return true;
      const fromHome = range(p, distantBase);
      return fromHome <= 24 || fromHome < range(c.position, distantBase);
    };
    if (this.restDay !== c.day) {
      this.restDay = c.day;
      // Paper can advance to morning before the client finishes fading
      // the previous storm. Debounce only a voluntary second sleep after
      // a confirmed rest. A frozen daylight clock must not block real storms.
      this.dawnUntil = s.rested === c.day - 1 && c.tick < 120 ? now + 6000 : 0;
      this.refusals = this.retryRest = 0;
      this.beds.clear();
    }
    if (
      this.blockedExit &&
      (this.blockedExit.dimension !== c.dimension ||
        this.blockedExit.until <= now ||
        range(c.position, this.blockedExit.from) >= 0.9)
    )
      delete this.blockedExit;
    const exit = this.blockedExit;
    const reroute = exit && exit.failures >= 2;
    if (
      !urgentField &&
      now >= this.retryRest &&
      (c.tick >= 120 || now >= this.dawnUntil) &&
      s.rested !== c.day &&
      !s.locks.includes("use") &&
      !s.jobs.some(
        (j) =>
          j.intent.kind === "sleep" &&
          (j.sleptDay === c.day || !["done", "cancelled"].includes(j.status)),
      )
    ) {
      for (const [k, t] of this.beds) if (t <= now) this.beds.delete(k);
      const plan = sleepPlan(s, w, c, undefined, (p) => {
        const here = inBedRange(c.position, p);
        if ((reroute && !here) || !localBed(p) || this.beds.has(key(p)))
          return false;
        return true;
      });
      if (plan.op && (plan.op.kind === "sleep" || plan.op.kind === "move_to")) {
        const p = plan.op.position;
        const rest = {
          ...plan,
          bed: { x: Math.floor(p.x), y: p.y, z: Math.floor(p.z) },
        };
        if (eligible(rest)) return choose(rest);
      }
    }
    const packedForFood =
      overworld &&
      c.food < 18 &&
      !food.some((item) => c.stock[item]) &&
      !canReceive(v.self.inventory, "wheat");
    const prepareSlots = (
      slots: number,
      cargo?: ReturnType<typeof passingCargo>,
    ) => {
      if (
        s.locks.includes("open_window") ||
        leavingContestedLoss(s, v, c) ||
        v.self.inLava ||
        v.self.onFire ||
        v.self.suffocating
      )
        return;
      stores.refresh(
        s,
        w,
        c,
        (p) =>
          restricted(p) ||
          v.perception.nearbyHostiles?.entities.some(
            (m) =>
              m.health !== 0 &&
              m.position.dimension === c.dimension &&
              range(m.position, p) <= 8,
          ) === true,
      );
      const unreserved = availableStock(s, c, w);
      const space =
        (cargo && slots < 3
          ? undefined
          : stores.makeRoom(
              c,
              unreserved,
              slots,
              cargo ? "passing" : "local",
              v,
            )) ?? (cargo && !front ? stores.stowPassing(c, cargo) : undefined);
      if (eligible(space)) return space;
    };
    if (packedForFood) {
      const space = prepareSlots(2);
      if (space) return choose(space, "食料の補充", "受け取り枠の確保");
    }
    // A recently respawned player may only have a shelter and a chest.
    // Re-check current threats before inspecting it or taking food.
    if (
      overworld &&
      distantBase &&
      !front &&
      c.health < 18 &&
      c.food < 18 &&
      range(c.position, distantBase) <= 32 &&
      s.losses.some(
        (l) => l.dimension === c.dimension && now - l.at < 300000,
      ) &&
      !food.some((k) => c.stock[k]) &&
      !s.locks.includes("open_window")
    ) {
      const threats =
        v.perception.nearbyHostiles?.entities.filter(
          (m) => m.health !== 0 && m.position.dimension === c.dimension,
        ) ?? [];
      const excluded = (p: Point) =>
        restricted(p) ||
        range(p, distantBase) > 8 ||
        threats.some((m) => m.distance <= 12 || range(m.position, p) <= 12);
      stores.refresh(s, w, c, excluded, distantBase);
      const meal = stores.fetch(c, food, 4) ?? stores.inspect(c);
      // Known food still has priority. Leave distant unknown boxes to the
      // ordinary scan below when we can get back to a tended field.
      if (
        eligible(meal) &&
        (meal.take || !urgentField || meal.op?.kind !== "move_to")
      )
        return choose(meal, "復活後の食料補給");
    }
    const rescue = recovery(s, w, c, v, food, risk);
    if (eligible(rescue)) return choose(rescue);
    const upgrade = findInventoryEquipmentUpgrade(v);
    if (upgrade) {
      const equip: Step = {
        phase: "装備を整える",
        op: {
          kind: "equip",
          item: upgrade.item.name,
          destination: upgrade.destination,
        },
      };
      if (eligible(equip)) return choose(equip);
    }
    if (c.stock.shield && !v.self.equipment["off-hand"]) {
      const equip: Step = {
        phase: "盾を構える",
        op: { kind: "equip", item: "shield", destination: "off-hand" },
      };
      if (eligible(equip)) return choose(equip);
    }
    if (reroute && overworld && !s.locks.includes("move_to")) {
      // Get off the floor of the hollow first. A range below one forces
      // an actual step, and failed landings remain excluded by eligible().
      const here = {
        x: Math.floor(c.position.x),
        y: Math.floor(c.position.y),
        z: Math.floor(c.position.z),
      };
      const options: Point[] = [];
      const free = (p: Point) =>
        ["air", "short_grass"].includes(w.block(p) ?? "");
      for (const [x, z] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const q = offset(here, x, 0, z);
        const up = !free(q);
        const p = up ? offset(q) : q;
        if (
          !free(p) ||
          !free(offset(p)) ||
          (up && !free(offset(here, 0, 2))) ||
          !/^(?:grass_block|dirt|stone|cobblestone|andesite|granite|diorite|gravel|[a-z_]+_planks)$/u.test(
            w.block(offset(p, 0, -1)) ?? "",
          ) ||
          restricted(p)
        )
          continue;
        if (up || range(p, exit.toward) < range(here, exit.toward))
          options.push(p);
      }
      options.sort(
        (a, b) =>
          Number(w.safeApproach?.(a, "supply") === false) -
            Number(w.safeApproach?.(b, "supply") === false) ||
          b.y - a.y ||
          range(a, exit.toward) - range(b, exit.toward),
      );
      for (const p of options) {
        const step = {
          ...move(p, "帰路の段差から離脱", 0.65),
          bed: exit.toward,
          exitStep: true,
        };
        if (eligible(step)) return choose(step, "安全な足場に移る");
      }
    }

    const returnForWorkshop = () => {
      if (reroute || !overworld || s.locks.includes("move_to")) return;
      // A distant bed is only a hint. Revisit a known workshop before
      // searching elsewhere, without treating memory as a usable furnace.
      if (
        front?.furnace &&
        front.visits > 0 &&
        range(c.position, front.work) > 4 &&
        w.block(front.furnace) == null &&
        !restricted(front.work) &&
        !restricted(front.furnace)
      ) {
        const revisit = move(front.work, "前線で記憶した炉を再確認", 0.45);
        if (eligible(revisit)) return revisit;
      }
      const beds = (w.beds?.() ?? [])
        .filter(
          (b) =>
            b.indoor &&
            !b.occupied &&
            !restricted(b.foot) &&
            !restricted(b.head),
        )
        .sort((a, b) => range(a.head, c.position) - range(b.head, c.position));
      let fallback: Rest | undefined;
      for (const { head } of beds) {
        const d = range(head, c.position);
        // Use the same observed beds as sleepPlan. Consecutive supply
        // trips can end beyond the 64 block storage search radius.
        if (d <= 32) return;
        if ((this.beds.get(key(head)) ?? 0) > now) continue;
        const home = {
          ...move(head, "屋内の寝床に戻ってかまどを探す", 2),
          bed: head,
        };
        if (!eligible(home)) continue;
        if (w.safeApproach?.(head, "supply") !== false) return home;
        fallback ??= home;
      }
      const head = fallback?.bed ?? beds[0]?.head;
      // Prefer short routes to cover when direct travel is unsafe.
      if (!head || (this.beds.get(key(head)) ?? 0) > now) return;
      const via = shelterLeg(w, c.position, head, (q) => restricted(q));
      if (via) {
        const step = {
          ...move(via, "安全な足場を経由して屋内へ戻る", 1.5),
          bed: head,
        };
        if (eligible(step)) return step;
      }
      return fallback;
    };
    // Rest alone cannot refill health below the hunger threshold. Visit
    // only known food plots, renewing the safety check after each leg.
    const forage =
      overworld &&
      c.health < 14 &&
      c.food < 18 &&
      !food.some((i) => c.stock[i]) &&
      !s.locks.includes("move_to") &&
      !s.locks.includes("dig") &&
      !s.locks.includes("place") &&
      (s.garden?.dimension === c.dimension ||
        s.jobs.some(
          (j) =>
            j.dimension === c.dimension &&
            j.status === "done" &&
            j.intent.kind === "farm" &&
            j.intent.crop === "wheat" &&
            j.field?.plots.length,
        ));
    const sideExit = () => {
      if (
        !overworld ||
        front ||
        !distantBase ||
        v.self.inWater ||
        this.prospect.openingStair ||
        !s.workMisses?.length
      )
        return;
      const live = w.context();
      if (
        live.dimension !== c.dimension ||
        live.position.y >= distantBase.y - 3
      )
        return;
      return rejoinStair(
        s,
        w,
        live,
        (p) => restricted(p) || protectedWall(s, live.dimension, p),
        availableStock(s, live, w),
      );
    };
    const side = sideExit();
    if (eligible(side))
      return choose(
        {
          ...side,
          exitGuard: () =>
            JSON.stringify(sideExit()?.op) === JSON.stringify(side.op),
        },
        "帰路",
        "空洞から試掘の階段へ",
      );
    const repairStair = () => {
      const live = w.context();
      if (
        !overworld ||
        !s.experience?.depart ||
        !distantBase ||
        distantBase.y - live.position.y < 8 ||
        live.dimension !== c.dimension
      )
        return;
      return restoreTread(
        s,
        w,
        live,
        (p) => restricted(p) || protectedWall(s, live.dimension, p),
        availableStock(s, live, w),
      );
    };
    const tread = repairStair();
    if (eligible(tread))
      return choose(
        {
          ...tread,
          exitGuard: () =>
            JSON.stringify(repairStair()?.op) === JSON.stringify(tread.op),
        },
        "帰路",
        "上りの段差を復旧",
      );
    const escape = () =>
      escapeStep(
        s,
        w,
        w.context(),
        (p) => restricted(p) || protectedWall(s, c.dimension, p),
        v.self.equipment.hand?.name,
      );
    const notch = escape();
    if (eligible(notch))
      return choose(
        {
          ...notch,
          exitGuard: () =>
            JSON.stringify(escape()?.op) === JSON.stringify(notch.op),
        },
        "帰路",
        "採掘した低所から退避",
      );
    // A restart or emergency can end an outbound trip beyond the bed
    // survey. A remembered base is a direction, not proof of a safe bed.
    const strandedAt = (p: Point) =>
      overworld &&
      !!distantBase &&
      c.health < 14 &&
      c.food < 18 &&
      range(p, distantBase) > 56;
    const stranded = strandedAt(c.position);
    const breakingOff = leavingContestedLoss(s, v, c);
    const recoveryBase = front?.work ?? distantBase;
    const outsideRecovery = (p: Point) =>
      recoveryBase && range(recoveryBase, p) > 8;
    // Use the same boundary as retreat, including while a meal is still
    // regenerating health. Apply only to work, not food or escape routes.
    const reversesWork = (p: Point) =>
      overworld &&
      outsideRecovery(p) &&
      (weakened ||
        strandedAt(p) ||
        recentlyContestedWork(s, c.dimension, p, now));
    const workEligible = (a: Action | undefined): a is Action =>
      eligible(a) &&
      (a.op?.kind !== "move_to" ||
        !reversesWork(a.op.position) ||
        checks.reject(
          "調達",
          "到着後すぐに回復の帰路に戻る作業は回復後に再開",
        ));
    const retreat = () => {
      if ((!weakened && !stranded && !breakingOff) || !overworld) return;
      // Seek food and shelter before risking another harvest trip.
      // The next observation must reconfirm every intermediate leg.
      const base = recoveryBase;
      if (base && outsideRecovery(c.position) && !s.locks.includes("move_to")) {
        // A fed player can regenerate during a stationary craft. Do not
        // turn back at the last step of a short workshop approach.
        if (
          !front &&
          !breakingOff &&
          !threatened &&
          !v.self.inWater &&
          c.food >= 18 &&
          range(c.position, base) <= 16 &&
          !s.locks.includes("craft") &&
          !supportTable({ ...c, stock: free }, w, zones) &&
          shortages(c, v).some(({ items }) =>
            items.some((item) => {
              const recipe = w.recipe(item, free);
              return recipe?.table && !recipe.missing;
            }),
          )
        )
          return;
        const reject = (p: Point) => restricted(p);
        const mouth = retrace(
          w,
          c,
          s.experience,
          (q) => reject(q) || protectedWall(s, c.dimension, q),
        );
        if (mouth) {
          const step: Walk = {
            ...move(mouth, "退避・水平坑道から階段の踊り場へ戻る", 0.55),
            survey: mouth,
            via: true,
            returning: true,
            retrace: true,
          };
          if (eligible(step)) return choose(step, "帰路", "採掘区間から退出");
        }
        const dest =
          range(base, c.position) <= 24 && !reject(base)
            ? base
            : shelterLeg(w, c.position, base, reject);
        if (dest) {
          const step = {
            ...move(
              dest,
              weakened
                ? "体力の回復を優先して拠点に戻る"
                : "安全な足場を経由して拠点に戻る",
              2,
            ),
            bed: base,
          };
          if (eligible(step)) return choose(step, "安全な場所で回復");
        }
      }
    };
    const chooseRetreat = (): Action | undefined => {
      const back = retreat();
      if (!back) return;
      if (commit && breakingOff)
        deferContestedWork(breakingOff, c.position, now);
      return { ...back, retreat: true };
    };
    const carriedSlots = v.self.inventory.filter(
      (i) => i.slot >= 9 && i.slot < 45,
    );
    const used = carriedSlots.length;
    const tight = used >= 34;
    const canCarryIron = canReceive(carriedSlots, "raw_iron");
    // Leave space for iron after taking an incidental drop. A partial
    // stack can receive the whole drop without using the last free slot.
    const stackRoom = (name: string) =>
      carriedSlots.reduce(
        (sum, i) =>
          sum +
          (i.name === name ? Math.max(0, (i.stackSize ?? 64) - i.count) : 0),
        0,
      );
    const freeForMinerals =
      36 - used - (tight && !stackRoom("raw_iron") ? 1 : 0);
    const fitsMineral = (name: string, count: number) =>
      !tight ||
      (name === "raw_iron"
        ? canCarryIron
        : freeForMinerals > 0 || (canCarryIron && stackRoom(name) >= count));
    // Reaching an intermediate retreat waypoint does not satisfy hunger.
    // Keep food ahead of the material order on both sides of the retreat
    // threshold, including the harvest and crafting steps on arrival.
    const drop = (
      items: string[],
      incidental = false,
      accept?: (entity: BodyVisibleEntity) => boolean,
    ): Step | undefined => {
      const itemsInReach = v.perception.nearbyDroppedItems?.entities.filter(
        (d) =>
          d.droppedItem &&
          items.includes(d.droppedItem.name) &&
          (!incidental ||
            !tight ||
            !minerals.includes(d.droppedItem.name) ||
            fitsMineral(d.droppedItem.name, d.droppedItem.count)) &&
          !(
            weakened &&
            food.includes(d.droppedItem.name) &&
            unsafe(d.position)
          ) &&
          !this.failures.has(
            JSON.stringify({ kind: "collect_item", entityId: d.id }),
          ) &&
          d.distance <= 24 &&
          (!accept || accept(d)) &&
          (!incidental || quickPickup(c.position, d.position)) &&
          (!indoors || c.food < 12 || indoors(d.position)) &&
          d.position.dimension === c.dimension &&
          !restricted(d.position) &&
          !offLimits(
            {
              x: Math.floor(d.position.x),
              y: Math.floor(d.position.y),
              z: Math.floor(d.position.z),
            },
            zones,
          ),
      );
      const e =
        itemsInReach?.find(
          (d) =>
            !risk(d.position) &&
            w.safeApproach?.(d.position, "supply") !== false,
        ) ?? itemsInReach?.[0];
      if (e)
        return {
          phase: "必需品の回収・" + String(e.droppedItem?.name),
          op: { kind: "collect_item", entityId: e.id },
        };
    };
    const replantWheat = (free: Context["stock"]) => {
      const replant = s.replant;
      if (replant?.dimension === c.dimension) {
        const p = replant.position;
        const cell = w.block(p),
          soil = w.block({ ...p, y: p.y - 1 });
        if ((cell && cell !== "air") || (soil && soil !== "farmland")) {
          s.replant = s.seedPlot;
          delete s.seedPlot;
        } else if (
          cell === "air" &&
          soil === "farmland" &&
          free.wheat_seeds &&
          !restricted(p)
        ) {
          const phase = "収穫した小麦を植え直す";
          const plant = {
            phase,
            op: { kind: "place", position: p, item: "wheat_seeds", face: "up" },
            expectedBlock: "air",
          } as const;
          // Check the interaction even when the first action will be a walk.
          // Leaving the field must not bypass a failed sow or a placement lock.
          if (restricted(offset(p, 0, -1)) || !eligible(plant)) return;
          const here = standingCell(w, c.position);
          if (
            range(c.position, offset(p, 0.5, 0, 0.5)) <= 3.2 &&
            here.y >= p.y - 1 &&
            w.visibleFloor?.(p) !== false
          )
            return plant;
          // A broad radius can end two blocks below the tilled surface.
          // Prefer walking onto the bank, not jumping onto the crop.
          const bank = [
            offset(p, 1, 0),
            offset(p, -1, 0),
            offset(p, 0, 0, 1),
            offset(p, 0, 0, -1),
          ]
            .filter((q) => {
              const floor = w.block(offset(q, 0, -1));
              return (
                (floor === "grass_block" ||
                  floor === "dirt_path" ||
                  galleryFloor(floor ?? "")) &&
                w.block(q) === "air" &&
                w.block(offset(q)) === "air" &&
                !restricted(q)
              );
            })
            .sort((a, b) => range(c.position, a) - range(c.position, b));
          // If the bank still has no sight line, finish on the plot.
          // Never alternate between banks that hide the same soil.
          if (key(here) === key(p)) return;
          const onBank = bank.some((q) => key(here) === key(q));
          for (const q of onBank ? [p] : [...bank, p]) {
            const leg = move(q, "移動・" + phase, 0.65);
            if (eligible(leg)) return leg;
          }
        }
      }
    };
    // An injury can interrupt a cut. Dismantle our own reachable steps
    // before a meal trip, unless escaping takes precedence.
    const pauseHarvest = needMeal && forage && !front;
    const activeTree = this.trunk;
    if (pauseHarvest && activeTree && !breakingOff && !threatened) {
      const down = continueTree(
        w,
        c,
        activeTree,
        (p) => restricted(p) || protectedHarvest(s, w, activeTree, p),
        eligible,
        "descend",
      );
      if (down) return choose(down, "備蓄の材料");
      if (commit) {
        if (activeTree.dimension === c.dimension && activeTree.logs.length)
          this.interruptedTree = activeTree.scaffold.length
            ? activeTree
            : { ...activeTree, descending: false };
        this.trunk = undefined;
      }
    }
    const miningJob = miningOrder(s, w, c, now);
    const free = availableStock(s, c, w);
    if (
      overworld &&
      !front &&
      !breakingOff &&
      !this.trunk &&
      !this.timberTrip &&
      !miningJob &&
      !indoors &&
      !v.self.inWater &&
      !threatened &&
      !s.smelting &&
      !s.replant
    ) {
      // Restoring access may be required to reach the food itself.
      const step = workshopButton(s, w, c, free);
      if (eligible(step))
        return choose({ ...step, restoreButton: true }, "作業場の出入口を復旧");
    }
    if (needMeal && !breakingOff && !s.locks.includes("open_window")) {
      stores.refresh(s, w, c, restricted);
      const meal = stores.fetch(c, food, 4);
      if (eligible(meal))
        return choose(meal, "食料の補充", "回復用の食事を確保");
    }
    // A workshop return cannot restore health without food. Check nearby
    // food before starting another trip, even without a remembered field.
    const gatherBerries = () => {
      if (s.locks.includes("use")) return;
      for (const bush of w.ripeBerries?.() ?? []) {
        if (
          restricted(bush) ||
          (needMeal && (breakingOff || threatened)) ||
          (weakened && risk(bush))
        )
          continue;
        const use = {
          kind: "use",
          target: { kind: "block", position: bush },
        } as const;
        const phase = "熟した実を摘む";
        const step = {
          ...approach(c, bush, use, phase),
          expectedBlock: "sweet_berry_bush",
        };
        if (eligible({ op: use, phase }) && eligible(step)) return step;
      }
    };
    if (
      needMeal &&
      !breakingOff &&
      !threatened &&
      !front &&
      allowed({ kind: "consume" }, s, c.dimension)
    ) {
      const ready = drop(
        food,
        false,
        (d) =>
          !risk(d.position) &&
          !!d.droppedItem &&
          canReceive(v.self.inventory, d.droppedItem.name),
      );
      if (eligible(ready))
        return choose(ready, "食料の補充", "回復用の食料を回収");
      if (canReceive(v.self.inventory, "sweet_berries")) {
        const berries = gatherBerries();
        if (berries) return choose(berries, "食料の補充", "回復用の実を採取");
      }
    }
    const growing = s.jobs.filter(
      (j) =>
        j.dimension === c.dimension &&
        j.intent.kind === "farm" &&
        !["done", "cancelled"].includes(j.status),
    );
    const feedCrop = (plot: Point): Step | undefined => {
      const use = {
        kind: "use",
        target: { kind: "block", position: plot },
      } as const;
      const phase = "小麦に骨粉を使う";
      if (!eligible({ phase, op: use })) return;
      if (free.bone_meal && v.self.equipment.hand?.name === "bone_meal")
        return { ...approach(c, plot, use, phase), expectedBlock: "wheat" };
      const equip: Step = {
        phase: "骨粉を準備",
        op: { kind: "equip", item: "bone_meal", destination: "hand" },
      };
      if (free.bone_meal) return equip;
      if (
        !needMeal ||
        !eligible(equip) ||
        !canReceive(v.self.inventory, "bone_meal")
      )
        return;
      return drop(
        ["bone_meal"],
        false,
        (d) =>
          d.distance <= 20 &&
          range(d.position, plot) <= 24 &&
          !risk(d.position),
      );
    };
    const recoveryField =
      forage && needMeal && s.garden?.dimension === c.dimension
        ? s.garden.anchor
        : undefined;
    if (
      (recoveryField || (needMeal && !front && !threatened)) &&
      !breakingOff &&
      !growing.length
    ) {
      const bag = availableStock(s, c, w);
      const sow = replantWheat(bag);
      if (sow) return choose(sow, "畑を維持");
      const fallen = drop(["wheat", "wheat_seeds", "hay_block"], true);
      if (eligible(fallen))
        return choose(fallen, "食料の補充", "足元の収穫物を回収");
      if ((bag.wheat ?? 0) >= 3 || bag.hay_block) {
        const item = (bag.wheat ?? 0) >= 3 ? "bread" : "wheat";
        const recipe = w.recipe(item, bag);
        if (recipe && !recipe.missing) {
          const craft: Step = {
            phase: "食料の補充・" + item,
            op: { kind: "craft", item, count: recipe.count },
          };
          const task =
            (recipe.table
              ? supportTable({ ...c, stock: bag }, w, zones)
              : undefined) ?? craft;
          if (eligible(craft) && eligible(task))
            return choose(task, "食料の補充", "手持ちの材料を加工");
        }
      } else if (
        !packedForFood &&
        (!s.replant || (!bag.wheat_seeds && !s.seedPlot))
      ) {
        const immature: Point[] = [];
        for (const p of w.foodCrops?.() ?? []) {
          const soil = offset(p, 0, -1);
          if (
            restricted(p) ||
            restricted(soil) ||
            (!recoveryField && risk(p)) ||
            w.block(p) !== "wheat" ||
            w.block(soil) !== "farmland"
          )
            continue;
          const age = w.cropAge?.(p);
          if (age !== 7) {
            if ((age ?? 7) < 7) immature.push(p);
            continue;
          }
          const op = { kind: "dig", position: p } as const;
          const phase = "食料用に成熟した小麦を収穫";
          const harvest = {
            ...approach(c, p, op, phase),
            expectedBlock: "wheat",
          };
          if (eligible({ phase, op }) && eligible(harvest))
            return choose(harvest, "食料の補充", "成熟した小麦");
        }
        // A return trip can preempt ordinary farming. Check every ripe
        // plant first, then use local supplies before leaving the field.
        if (
          !s.replant &&
          !s.locks.includes("dig") &&
          !s.locks.includes("place")
        ) {
          for (const p of immature) {
            const boost = feedCrop(p);
            if (eligible(boost))
              return choose(boost, "食料の補充", "小麦を育てる");
          }
        }
        // Surface-only waypoints cannot lead up a buried staircase. Let
        // navigation find the ascent to the actual field, not its projection.
        if (
          recoveryField &&
          now >= this.fieldCheck &&
          recoveryField.y - c.position.y >= 8 &&
          !restricted(recoveryField)
        ) {
          const plant = offset(recoveryField);
          const visit = {
            ...move(plant, "地下から食料のある畑へ戻る", 2),
            visitField: true,
          };
          if (!restricted(plant) && eligible(visit))
            return choose(visit, "食料の補充", "畑へ復帰");
        }
      }
    }
    // Without a known food source, check an uninspected box on the
    // way home before spending a turn on lighting or repairs.
    if (
      needMeal &&
      !forage &&
      !front &&
      !threatened &&
      !breakingOff &&
      recoveryBase &&
      !outsideRecovery(c.position) &&
      !s.locks.includes("open_window")
    ) {
      const box = stores.inspect(c);
      if (eligible(box) && !outsideRecovery(box.storage.position))
        return choose(box, "食料の補充", "拠点内の未確認の収納を調べる");
    }
    // Ordinary food, including the remembered pantry and visible crops,
    // wins. Let upkeep check the remaining sources before a new work trip.
    if (checkEmergencyMeal && needMeal && !breakingOff && !threatened) {
      checks.add("食料", "重傷のため移動前に手持ちの非常食を再評価");
      return;
    }
    const firstField = () => {
      if (
        overworld &&
        !front &&
        !s.replant &&
        !growing.length &&
        !s.smelting &&
        !this.timberTrip &&
        !miningJob &&
        !threatened &&
        !breakingOff &&
        !indoors &&
        !v.self.inWater &&
        !v.self.onFire &&
        !v.self.inLava &&
        !tight &&
        !food.some((item) => free[item]) &&
        !free.hay_block &&
        (free.wheat ?? 0) < 3
      ) {
        const home = surfaceBase(s);
        if (home) {
          return this.garden.start(
            s,
            w,
            c,
            v,
            free,
            home,
            (p) => restricted(p) || risk(p),
            eligible,
            drop(["wheat_seeds"], false, (d) => !risk(d.position)),
          );
        }
      }
    };
    // A return cannot restore health while hungry. When no immediate meal
    // remains, follow a surveyed planting site before reconsidering retreat
    // on every leg, including the first trip to gather seeds.
    if (needMeal && !stranded) {
      const start = firstField();
      if (start) return choose(start, "食料の補充", "最初の小麦畑を作る");
    }
    if (!forage || (stranded && !recoveryField) || breakingOff) {
      const back = chooseRetreat();
      if (back) return back;
    }
    const fallenLogs =
      v.perception.nearbyDroppedItems?.entities.flatMap((e) =>
        e.droppedItem?.name.endsWith("_log") ? [e.droppedItem.name] : [],
      ) ?? [];
    const returnFromCoast = (home: Point) => {
      if (
        !overworld ||
        now < this.checkCoast ||
        s.locks.includes("move_to") ||
        range(c.position, home) < 35
      )
        return;
      const step = coastLeg(w, c.position, home, closed);
      if (eligible(step)) {
        checks.add(
          "帰路",
          step.passage ? "拠点側の上陸地点を確認" : "連続した陸路を確認",
        );
        return choose(step, "帰宅");
      }
      this.checkCoast = now + 15000;
      checks.reject("帰路", "安全な迂回路・渡水先なし", this.checkCoast);
    };
    // Resume only on a local return after recovery. A remembered crown
    // is not a reason to start a second long trip.
    const saved = this.interruptedTree;
    const t = pauseHarvest
      ? undefined
      : (this.trunk ??
        (!weakened &&
        saved?.dimension === c.dimension &&
        range(c.position, saved.root) <= 6
          ? saved
          : undefined));
    if (t) {
      if (c.dimension === t.dimension && range(c.position, t.root) <= 24) {
        checks.add(
          "原木",
          "伐採対象の残り " +
            String(t.logs.length) +
            " 個・仮設足場 " +
            String(t.scaffold.length) +
            " 個",
        );
        // The last drop can still be above the ordinary pickup band
        // when the return leg is chosen. Only follow this tree's log
        // down an open column directly over its freshly cleared stump.
        const last = this.lastLog;
        const falling = (p: Point) => {
          if (
            last?.tree !== t ||
            now >= last.until ||
            (c.stock[t.log] ?? 0) > last.held ||
            Math.abs(c.position.y - t.root.y) > 0.5 ||
            p.y <= c.position.y + 1.5 ||
            range(c.position, p) > 6 ||
            Math.floor(p.x) !== t.root.x ||
            Math.floor(p.z) !== t.root.z
          )
            return false;
          for (let y = t.root.y; y <= Math.floor(p.y); y++)
            if (w.block({ ...t.root, y }) !== "air") return false;
          return true;
        };
        const pickup = !t.scaffold.length
          ? drop(
              [t.log],
              false,
              (e) => quickPickup(c.position, e.position) || falling(e.position),
            )
          : undefined;
        if (eligible(pickup)) return choose(pickup, "原木の回収");
        const next = continueTree(
          w,
          c,
          t,
          (p) => restricted(p) || protectedHarvest(s, w, t, p),
          eligible,
        );
        if (next) {
          if (commit && t === saved) {
            this.trunk = t;
            this.interruptedTree = undefined;
          }
          return choose(next, "備蓄の材料");
        }
      }
      if (commit) {
        if (t === saved) this.interruptedTree = undefined;
        else this.trunk = undefined;
      }
    }
    // Revisit only while passing within reach. The last log, any scaffold
    // and urgent needs have priority; never wait for a leaf to drop a seed.
    if (
      s.stumps?.length &&
      !pauseHarvest &&
      !weakened &&
      !threatened &&
      !s.replant &&
      !s.locks.includes("place")
    ) {
      for (const stump of s.stumps) {
        const { sapling, root } = stump;
        if (!canPlant(s, w, c, stump)) continue;
        if (free[sapling]) {
          // A failed pickup is on cooldown. If we need to step aside
          // anyway, prefer the side where the last log landed.
          const landed =
            t && key(root) === key(t.root) && t.dimension === c.dimension
              ? v.perception.nearbyDroppedItems?.entities.find(
                  (e) =>
                    e.droppedItem?.name === t.log &&
                    e.position.dimension === c.dimension &&
                    range(e.position, offset(root, 0.5, 0, 0.5)) <= 2 &&
                    !risk(e.position),
                )
              : undefined;
          const plant = plantStep(s, w, c, stump, landed?.position);
          if (eligible(plant)) return choose({ ...plant, stump }, "植え直し");
        } else if (!stump.collected && canReceive(carriedSlots, sapling)) {
          const seed = drop(
            [sapling],
            true,
            (e) => range(root, e.position) <= 4 && !risk(e.position),
          );
          if (eligible(seed)) return choose({ ...seed, stump }, "苗木の回収");
        }
      }
    }
    const trip = this.timberTrip;
    if (trip && reversesWork(trip.target)) trip.returning = true;
    if (
      trip &&
      (trip.dimension !== c.dimension ||
        (trip.returning && range(c.position, trip.home) <= 12))
    )
      this.timberTrip = undefined;
    const cut = s.woodcut;
    if (
      overworld &&
      !this.timberTrip?.repairWood &&
      cut?.repeated &&
      cut.until > now &&
      cut.dimension === c.dimension &&
      distantBase &&
      !threatened &&
      !indoors &&
      c.health >= 14 &&
      c.food >= 12 &&
      !s.replant
    ) {
      const pickup = drop(fallenLogs, true);
      if (eligible(pickup)) return choose(pickup, "原木の回収");
      const local = forestWork(
        s,
        w,
        c,
        distantBase,
        availableStock(s, c, w),
        now,
      );
      if (local && eligible(local)) {
        if ("storage" in local) stores.refresh(s, w, c, restricted);
        if (commit) s.forest = local.grove;
        return choose(local, "林での補給");
      }
      if (
        s.smelting &&
        s.forest &&
        key(s.smelting.position) === key(s.forest.furnace) &&
        s.smelting.dimension === c.dimension &&
        s.smelting.check > now &&
        range(c.position, s.forest.work) < 3
      )
        return pause(
          "林で木炭を焼成中",
          Math.min(3000, s.smelting.check - now),
        );
      if (commit) cut.until = 0;
    }
    const timberReturn = (journey: NonNullable<typeof trip>) => {
      const home = front?.work ?? journey.home;
      const pickup = drop(
        journey.repairWood ? [journey.repairWood.log] : fallenLogs,
        true,
      );
      if (eligible(pickup)) return choose(pickup, "原木の回収");

      const reject = (p: Point) => restricted(p);
      const leg =
        range(c.position, home) <= 24 && !reject(home)
          ? home
          : shelterLeg(w, c.position, home, reject);
      if (leg) {
        const back = move(leg, "原木の調達から拠点へ戻る", 2);
        if (eligible(back)) return choose(back, "資材の調達");
      }
      const coast = returnFromCoast(home);
      if (coast) return coast;
      const shorter = closerLeg(w, c.position, home, reject);
      if (shorter) {
        const approach = move(
          shorter,
          "原木の調達後に通行可能な足場から帰宅",
          1,
        );
        if (eligible(approach))
          return choose(approach, "資材の調達", "帰路の再選択");
      }
      // The short surface search cannot see every detour. Let ordinary
      // navigation try the destination, respecting its failure cooldown.
      if (!reject(home) && leg !== home) {
        const direct = move(home, "伐採後の帰路を地形に合わせて開通", 2);
        if (eligible(direct)) return choose(direct, "資材の調達");
      }
      const local =
        journey.fuel || journey.repairWood
          ? undefined
          : fieldPlanks(w, availableStock(s, c, w));
      if (commit) {
        this.deferTree(c.dimension, journey.target, now);
        this.timberTrip = undefined;
      }
      if (eligible(local)) return choose(local, "原木の現地利用");
      checks.reject("帰路", "伐採の往復を打ち切り現地で再計画");
    };
    if (
      !pauseHarvest &&
      this.timberTrip?.returning &&
      !s.locks.includes("move_to")
    ) {
      const back = timberReturn(this.timberTrip);
      if (back) return back;
    }
    if (
      s.firing?.dimension === c.dimension &&
      !s.locks.includes("open_window")
    ) {
      earliestReceipt(
        s,
        (b) =>
          !restricted(b.position) &&
          !!w.block(b.position) &&
          eligible(heat(c, b.position, undefined, b.ore)),
      );
      const order = s.firing;
      const load = nextLoad(s, w, c, free, eligible);
      if (load && (!s.smelting || now < s.smelting.check))
        return choose(load, "製錬", "未投入の原料を配分");
      const stopped = [s.smelting, ...order.others].find(
        (b) => b?.stalled && now - b.stalled.since >= 12000,
      );
      const need = stopped?.stalled?.count ?? Math.min(8, order.outstanding);
      const short =
        (order.fuel.endsWith("_planks")
          ? Math.ceil(need / 1.5)
          : Math.ceil(need / 8)) - (free[order.fuel] ?? 0);
      if (short > 0 && (!s.smelting || now < s.smelting.check)) {
        stores.refresh(s, w, c, restricted);
        const refill = stores.fetch(c, [order.fuel], short);
        if (
          eligible(refill) &&
          order.sites.some((p) => range(p, refill.storage.position) <= 8)
        )
          return choose(refill, "製錬", "不足した燃料を補給");
      }
      // No confirmed inputs remain if every receipt has been settled.
      // Discard an impossible allocation so that a new workshop or a new
      // supply of ore can be considered. Do not discard a loaded receipt.
      if (
        !s.smelting &&
        !load &&
        commit &&
        ((free[order.ore] ?? 0) < Math.min(8, order.outstanding) ||
          order.sites.every(
            (p) =>
              !["furnace", "blast_furnace"].includes(w.block(p) ?? "") ||
              reservedSite(s, c.dimension, p),
          ))
      ) {
        checks.add("加工能力", "未投入分を現在の設備と所持品から再計画");
        delete s.firing;
      }
    }
    const batch = s.smelting;
    // Use local storage when available. Leave room for both rock and
    // ore so the first pickup does not trigger a second trip.
    if (miningJob && used >= 35 && !s.replant) {
      const space = prepareSlots(used - 32);
      if (space) return choose(space, "採掘の準備", "受け取り枠の確保");
    }
    if (
      batch?.dimension === c.dimension &&
      !restricted(batch.position) &&
      !s.locks.includes("open_window")
    ) {
      const furnace = w.block(batch.position);
      if (furnace && !["furnace", "blast_furnace"].includes(furnace))
        settleBatch(s);
      else if (
        now >= batch.check &&
        furnace &&
        range(c.position, batch.position) < 48
      ) {
        const a = heat(c, batch.position, undefined, batch.ore);
        const remoteMasonry =
          miningJob &&
          a.op?.kind === "move_to" &&
          ["cobblestone", "sand", "stone"].includes(batch.ore);
        if (!remoteMasonry && eligible(a)) {
          if (
            !canReceive(v.self.inventory, smeltedItem(batch.ore), batch.count)
          ) {
            const space = prepareSlots(1);
            if (space) return choose(space, "加工品の回収", "受け取り枠の確保");
          } else return choose(a);
        }
      }
    }
    const needs = shortages(c, v);
    if (overworld && !s.smelting && !s.repairs.length && !s.replant) {
      const road = this.roads.next(s, w, v, free, now);
      if (road?.op.kind === "craft" && eligible(road))
        return choose(road, "通路の整備", "反復した通行と実地の段差を確認");
    }
    for (const job of growing) {
      // A partially harvested crop belongs to its mission until its yield
      // has been verified and, if requested, delivered.
      if (job.intent.kind === "farm" && job.intent.crop === "wheat") {
        free.wheat_seeds = 0;
        if (job.field?.harvested.length) free.wheat = 0;
      }
    }
    const wait = Math.min(
      s.smelting?.dimension === c.dimension && s.smelting.check > now
        ? s.smelting.check
        : Infinity,
      ...growing
        .filter(
          (j) =>
            j.status === "queued" && j.field?.stage === "grow" && j.next > now,
        )
        .map((j) => j.next),
    );
    // Use a known box in reach. Keep the existing pressure threshold for
    // equipment and only move cargo that frees a slot at normal pressure.
    const nearbyCargo =
      tight && !front
        ? passingCargo(s, c, free, v, !!(this.trunk ?? this.interruptedTree))
        : [];
    if (
      !miningJob &&
      (used >= 35 || nearbyCargo.length) &&
      !needMeal &&
      !s.replant &&
      !s.smelting &&
      !v.self.inWater &&
      s.storageMemory?.some(
        (m) =>
          m.dimension === c.dimension &&
          ((used >= 35 && (m.space.bow ?? 0) > 0) ||
            nearbyCargo.some((r) => fitsCargo(m.space, r))) &&
          (range(c.position, m.position) <= storageReach ||
            (m.mate && range(c.position, m.mate) <= storageReach)),
      )
    ) {
      const space = prepareSlots(used - 32, nearbyCargo);
      if (space)
        return choose(
          space,
          "収納",
          space.passingStore ? space.phase : "近くの収納に余分な装備を預ける",
        );
    }
    const isIron = (name: string) => /^(?:deepslate_)?iron_ore$/u.test(name);
    const fitsOre = (name: string) =>
      !tight ||
      (isIron(name)
        ? canCarryIron
        : fitsMineral(
            ...mineralYield(name, v.self.equipment.hand?.enchantments),
          ));
    if (
      !needMeal &&
      !s.smelting &&
      !s.replant &&
      !v.self.inWater &&
      !v.self.onFire &&
      !v.self.inLava &&
      s.storageMemory?.some(
        (m) =>
          m.dimension === c.dimension && range(c.position, m.position) <= 5,
      )
    ) {
      const display = stores.display(s, w, c, free, commit, tight);
      if (eligible(display)) {
        if ("storage" in display) stores.refresh(s, w, c, restricted);
        return choose(display, "収納", "確認した中身の分類を表示");
      }
    }
    // A queued material request owns its field work, but never interrupts
    // recovery or a ready local furnace. Distant masonry can wait.
    if (
      miningJob &&
      !needMeal &&
      s.smelting?.ore !== "raw_iron" &&
      !s.replant &&
      // A reachable bank already won above. Shallow water does not
      // prevent crafting or cutting the bank from solid footing.
      (!v.self.inWater ||
        (/^(air|cave_air)$/u.test(w.block(offset(feet, 0, 1)) ?? "") &&
          galleryFloor(w.block(offset(feet, 0, -1)) ?? ""))) &&
      !v.self.inLava &&
      !v.self.onFire &&
      !v.self.suffocating &&
      // Away from a chest one slot can start a stack. A full pack can
      // still accept the target ore with a suitable tool already on hand.
      // Tool preparation can require an additional slot.
      (used < 36 ||
        (canReceive(carriedSlots, "diamond") &&
          carriedSlots.some(
            (i) =>
              free[i.name] &&
              (harvestPicks[i.name] ?? 0) >= 3 &&
              i.durability !== 0,
          )))
    ) {
      stores.refresh(s, w, c, restricted);
      const step = this.diamondSearch.next(
        miningJob,
        s,
        w,
        c,
        v,
        free,
        stores,
        (p) => restricted(p) || protectedWall(s, c.dimension, p),
        (p) => restricted(p) || reservedSite(s, c.dimension, p),
        eligible,
        drop,
        commit,
      );
      if (eligible(step)) {
        const phase = "ダイヤ自動調達 ・ " + step.phase;
        return choose(
          { ...step, phase, miningJob: miningJob.id },
          "依頼の不足素材",
          "ダイヤモンド",
        );
      }
    }
    if (overworld && !threatened && !s.smelting && !miningJob && !indoors) {
      const herd = selectPair(s, w, c, v, free, stores, now);
      if (herd && !risk(herd.pair.site) && eligible(herd))
        return choose(herd, "群れの維持");
    }
    const upkeep = overworld;
    if (!upkeep) checks.reject("拠点作業", "地上世界の外");
    if (Number.isFinite(wait))
      checks.add("時間制限", "製錬・生育の待ち時間は近場を優先", false, wait);
    if (upkeep && now >= this.breachCheck) {
      this.breachCheck = now + 30000;
      findBreach(s, w, c, v);
      surveyYard(s, w, c);
    }
    const local = Number.isFinite(wait);
    // Smelting is progress, but a short first batch cannot make armour.
    // Re-enter exploration without waiting for another inactivity alarm.
    const shortBatch =
      s.experience?.method === "装備の製作" &&
      (free.iron_ingot ?? 0) > 0 &&
      (free.iron_ingot ?? 0) < 4 &&
      !!free.stone_pickaxe &&
      tool("sword").some((i) => free[i]) &&
      needs.filter(({ items }) =>
        items.some((i) => /_(chestplate|leggings|helmet|boots)$/u.test(i)),
      ).length > 0;
    const exp = s.experience;
    if (commit && shortBatch && exp && !exp.alarm) {
      exp.alarm = "次の鉄防具に必要な材料が不足";
      exp.switched = now;
    }
    const underground =
      !!distantBase &&
      ((!!front && range(c.position, front.work) <= 2 && !!exp?.depart) ||
        this.prospect.returningToBase ||
        (distantBase.y - c.position.y >= 8 &&
          (this.prospect.undergroundWork ||
            (!!exp?.depart && exp.dimension === c.dimension))));
    if (underground) {
      // Do not abandon an active corridor for surface fuel.
      const i = needs.findIndex((n) => n.items[0] === "torch");
      if (i >= 0) {
        needs.splice(i, 1);
        checks.add("照明", "掘進中は伐採に戻らず、前線で手持ちから補充");
      }
    }
    const large = !!s.expedition?.frequent || (s.provisionUntil ?? 0) > now;
    const kit = supplies(free, large);
    const atBase =
      !!distantBase && !underground && range(c.position, distantBase) < 32;
    const planning = upkeep && atBase && !this.timberTrip;
    let shearsIron = 0;
    let bedTimber = false;
    if (
      upkeep &&
      !underground &&
      !front &&
      !local &&
      !this.timberTrip &&
      !miningJob &&
      !s.smelting &&
      !s.replant &&
      !weakened &&
      !urgentField &&
      !v.self.onFire &&
      !v.self.inLava &&
      !v.self.suffocating &&
      !v.self.inWater &&
      c.food >= 12 &&
      !threatened &&
      !indoors &&
      now >= this.bedCraftPause &&
      !s.firing
    ) {
      const bedding = prepareBed(s, w, c, v, free, stores, drop, eligible);
      if (bedding && "shearsIron" in bedding) shearsIron = bedding.shearsIron;
      else if (bedding && "bedTimber" in bedding) bedTimber = true;
      else if (eligible(bedding))
        return choose({ ...bedding, bedding: true }, "寝床の確保");
    }
    const needsBatch = remaining(s);
    const order = s.expedition;
    if (order && needsBatch) {
      const diff =
        order.initial +
        order.made +
        order.withdrawn +
        order.returned -
        order.used -
        order.deposited -
        (c.stock.torch ?? 0);
      if (diff || order.uncertain)
        checks.add(
          "照明",
          "携行数との未照合差 " +
            String(diff) +
            " 本 ・ 消費未確認 " +
            String(order.uncertain) +
            " 件",
        );
    }
    // A rejection applies to the approach from this spot, not to
    // individual ore blocks. Re-observe the vein after each short leg.
    let detour: { leg?: Step } | undefined;
    const oreStep = (
      p: Point,
      name: string,
      phase: string,
      visualOre = false,
    ): Action | undefined => {
      const direct = approach(c, p, { kind: "dig", position: p }, phase);
      const miss = this.missedVein;
      if (
        direct.op?.kind !== "move_to" ||
        miss?.dimension !== c.dimension ||
        now >= miss.until ||
        range(c.position, miss.from) > 2 ||
        range(p, miss.target) > 3
      )
        return {
          ...direct,
          expectedBlock: name,
          ...(visualOre ? { visualOre: true as const } : {}),
        };
      const via = (leg?: Step): Action | undefined =>
        leg && { ...leg, veinTarget: p, expectedBlock: name, visualOre: true };
      if (detour) return via(detour.leg);
      const route: { leg?: Step } = {};
      detour = route;
      let best = range(c.position, p) - 2;
      const walkable = {
        block: (q: Point) => {
          const b = w.block(q);
          return b === "cave_air" ? "air" : b;
        },
      };
      surfaceRoutes(
        walkable,
        c.position,
        restricted,
        10,
        (q) => {
          const d = range(q, p);
          if (d < 2 || d >= best || range(c.position, q) < 3) return;
          const leg = move(q, "露出鉱物に近づく足場へ移動", 0.65);
          if (!eligible(leg)) return;
          best = d;
          route.leg = leg;
        },
        (b) => b === "deepslate" || b === "tuff",
      )();
      return via(route.leg);
    };
    // An unavailable plot must not hide ore during the retry interval.
    const sow = replantWheat(free);
    // Use current line of sight before spending another cut on plain rock.
    if (breakingOff) checks.orePass = "retreat";
    else if (!canCarryIron) checks.orePass = "capacity";
    else if (s.smelting) checks.orePass = "smelting";
    else if (sow || (s.replant && !free.wheat_seeds))
      checks.orePass = "replant";
    // A repair at another site must not suppress the current mining face.
    else if (
      s.repairs.some(
        (r) =>
          r.dimension === c.dimension && range(c.position, r.position) <= 6,
      )
    )
      checks.orePass = "repair";
    else if (v.self.inWater) checks.orePass = "water";
    else {
      checks.orePass = "evaluated";
      // Hold only witnessed blocks. A later visit can trigger one camera
      // turn in reach, never a trip or a dig from remembered coordinates.
      const remember = (name: string, p: Point) => {
        if (!commit || range(c.position, p) > 6) return;
        const id = c.dimension + "/" + key(p);
        this.deferredOres.delete(id);
        this.deferredOres.set(id, {
          name,
          p,
          dimension: c.dimension,
          until: now + 30 * 60_000,
        });
        if (this.deferredOres.size > 24) {
          const oldest = this.deferredOres.keys().next();
          if (!oldest.done) this.deferredOres.delete(oldest.value);
        }
      };
      const loose =
        (tight ? drop(["raw_iron"], true) : undefined) ?? drop(minerals, true);
      if (eligible(loose)) {
        checks.orePass = "pickup";
        for (const b of v.perception.blocks)
          if (b.position.dimension === c.dimension && oreTier(b.name) > 0)
            remember(b.name, b.position);
        return choose(loose, "露出鉱物", "鉱物を回収");
      }
      const hand = v.self.equipment.hand;
      const visible = tight
        ? v.perception.blocks
            .filter((b) => oreTier(b.name) > 0)
            .sort((a, b) => Number(isIron(b.name)) - Number(isIron(a.name)))
        : v.perception.blocks;
      for (const b of visible) {
        const tier = oreTier(b.name);
        if (!tier || b.position.dimension !== c.dimension) continue;
        if (!fitsOre(b.name)) {
          checks.count(b.name, "capacity");
          continue;
        }
        const { x, y, z } = b.position,
          p = { x, y, z };
        const op = { kind: "dig", position: p } as const,
          phase = "露出鉱物を採掘";
        // Collect what is in reach without adding a detour before repairs.
        let reject: OreOutcome | undefined;
        if (s.repairs.length && range(c.position, p) > 4) reject = "repair";
        else if (restricted(p) || protectedWall(s, c.dimension, p))
          reject = "protected";
        else if (w.block(p) !== b.name) reject = "changed";
        else if (supportsPlayer(w, c, s, p)) reject = "support";
        else if (!eligible({ op, phase })) reject = "ineligible";
        if (reject) {
          checks.count(b.name, reject);
          continue;
        }
        const usable = (name: string) =>
          free[name] && (harvestPicks[name] ?? 0) >= tier;
        const ready = hand && usable(hand.name) && hand.durability !== 0;
        const pick = ready
          ? hand.name
          : Object.keys(harvestPicks).find(
              (name) =>
                usable(name) &&
                v.self.inventory.some(
                  (i) => i.name === name && i.durability !== 0,
                ),
            );
        if (!pick) {
          remember(b.name, p);
          checks.count(b.name, "tool");
          continue;
        }
        const action = ready
          ? oreStep(p, b.name, phase, true)
          : { op: equipPick(pick), phase: "露出鉱物の採掘準備" };
        if (eligible(action)) {
          checks.count(b.name, "selected");
          return choose(action, "露出鉱物", phase);
        }
        checks.count(b.name, "approach");
      }
      // Pathfinding can turn the camera away from the vein. A prior
      // sighting only authorizes a look, never a dig.
      const arrival = this.oreArrival;
      if (
        arrival?.recheck &&
        fitsOre(arrival.recheck) &&
        arrival.dimension === c.dimension &&
        now < arrival.until &&
        range(c.position, arrival.target) <= 4
      ) {
        const p = cell(arrival.target);
        if (
          !restricted(p) &&
          !protectedWall(s, c.dimension, p) &&
          !supportsPlayer(w, c, s, p) &&
          w.block(p) === arrival.recheck &&
          !v.perception.blocks.some(
            (b) =>
              b.position.dimension === c.dimension &&
              key(b.position) === key(p),
          )
        ) {
          const look: Step = {
            phase: "接近した鉱物を再確認",
            op: { kind: "look", target: { ...arrival.target, y: p.y + 0.5 } },
          };
          if (eligible(look))
            return choose(look, "露出鉱物", "接近後の視線を戻す");
        }
      }
      for (const [id, entry] of this.deferredOres) {
        const { p, name } = entry;
        if (now >= entry.until) {
          if (commit) this.deferredOres.delete(id);
          continue;
        }
        if (
          !fitsOre(name) ||
          entry.dimension !== c.dimension ||
          range(c.position, p) > 4
        )
          continue;
        if (w.block(p) !== name) {
          if (commit) this.deferredOres.delete(id);
          continue;
        }
        if (
          !v.self.inventory.some(
            (i) =>
              free[i.name] &&
              i.durability !== 0 &&
              (harvestPicks[i.name] ?? 0) >= oreTier(name),
          ) ||
          restricted(p) ||
          protectedWall(s, c.dimension, p) ||
          supportsPlayer(w, c, s, p) ||
          v.perception.blocks.some(
            (b) =>
              b.position.dimension === c.dimension &&
              key(b.position) === key(p),
          )
        )
          continue;
        const look: Step = {
          phase: "見送った鉱物を再確認",
          op: {
            kind: "look",
            target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
          },
        };
        if (eligible(look)) {
          if (commit) this.deferredOres.delete(id);
          return choose(look, "露出鉱物", "回収後に視線を戻す");
        }
      }
    }
    const rawTypes = ["raw_iron", "iron_ore", "deepslate_iron_ore"];
    const carried = rawTypes.find((n) => (free[n] ?? 0) >= processingMinimum);
    // A bed or chest stop beside the workshop can trigger the long torch
    // order. Keep fuel for one local batch once the travel kit is covered.
    const coalUnits = (free.coal ?? 0) + (free.charcoal ?? 0);
    // Leave a whole log for replacement handles. A spare log can be
    // split into planks at the furnace even if no coal was exposed.
    const logs = Object.keys(free).reduce(
      (n, k) => n + (k.endsWith("_log") ? (free[k] ?? 0) : 0),
      0,
    );
    const spareWood =
      logs > 1 ||
      (logs === 1 &&
        Object.keys(free).some((k) => k.endsWith("_planks") && free[k]));
    const workshopBatch =
      !!front?.furnace &&
      !!carried &&
      range(c.position, front.work) <= 8 &&
      w.block(front.furnace) === "furnace" &&
      !restricted(front.furnace) &&
      (free.iron_ingot ?? 0) < 8 &&
      (coalUnits > 0 || spareWood) &&
      (kit.light >= 24 || (kit.light >= 20 && coalUnits === 1));
    const batchWork = planning && needsBatch > 0 && !tight && !workshopBatch;
    if (
      batchWork &&
      (large ||
        kit.light < 8 ||
        !needs.length ||
        !!free.coal ||
        !!free.charcoal ||
        (!!exp?.alarm && !exp.depart))
    ) {
      const want = needs.find((n) => n.items[0] === "torch");
      if (want) want.count = needsBatch;
      else needs.push({ items: ["torch"], count: needsBatch });
      checks.add(
        "照明",
        "今回の調達残り " +
          String(needsBatch) +
          " 本 ・ 携行 " +
          String(kit.light) +
          " 本",
      );
    }
    const field =
      !!s.garden &&
      s.garden.dimension === c.dimension &&
      range(c.position, s.garden.anchor) < 12;
    const provisionMeals =
      large &&
      (planning || (field && upkeep && !underground && !this.timberTrip)) &&
      kit.meals < 12 &&
      !local;
    const fieldMeals =
      field &&
      provisionMeals &&
      kit.meals < kit.minMeals &&
      (free.wheat ?? 0) >= Math.ceil(kit.minMeals - kit.meals) * 3;
    const understocked =
      large && !underground && !kit.ready && !this.prospect.returningToBase;
    if (understocked)
      checks.add(
        "探索",
        "遠征準備 ・ 食料 " +
          String(Math.floor(kit.meals)) +
          "/8 ・ 松明 " +
          String(kit.light) +
          "/24",
      );
    const station = s.relay;
    const denyBay = (p: Point) =>
      restricted(p) || protectedWall(s, c.dimension, p);
    const liveStation =
      station?.dimension === c.dimension &&
      distantBase &&
      (front || distantBase.y - station.work.y >= 8) &&
      inspectRelay(s, w, c, station, () => true, denyBay, undefined, "approach")
        ? station
        : undefined;
    const atWork =
      liveStation && key(cell(c.position)) === key(liveStation.work);
    const bay = liveStation && furnaceBay(w, liveStation, denyBay, !atWork);
    const foundFurnace = bay && w.block(bay) === "furnace" ? bay : undefined;
    if (commit && liveStation) {
      if (foundFurnace) liveStation.furnace = foundFurnace;
      else if (liveStation.furnace && w.block(liveStation.furnace))
        delete liveStation.furnace;
    }
    // Only extend an inventory cleanup already started at the workshop.
    // A pickup in the mine must not start a trip at the lower threshold.
    const siteKey = front && c.dimension + "/" + key(front.work);
    const sorting =
      !!this.sorting &&
      this.sorting.site === siteKey &&
      this.sorting.until > now;
    // At the work cell only, avoid another round trip within eight stone
    // drops. Count actual partial stacks, not just total stock modulo 64.
    const nearOverflow =
      !!front &&
      !!atWork &&
      used === 33 &&
      (free.cobblestone ?? 0) >= 64 &&
      carriedSlots.some((i) => i.name === "cobblestone") &&
      carriedSlots.some(
        (i) => i.name.endsWith("_pickaxe") && i.durability !== 0,
      ) &&
      carriedSlots.reduce(
        (space, i) => (i.name === "cobblestone" ? space + 64 - i.count : space),
        0,
      ) < 8;
    const clearSpace = tight || nearOverflow || (sorting && used > 20);
    const cargo = (site: NonNullable<RoomState["relay"]>, ctx: Context) =>
      stowCargo(
        site,
        availableStock(s, ctx, w),
        ctx.stock,
        stores.cargoSpace(site.chest, ctx.dimension),
      );
    if (
      front &&
      siteKey &&
      (atWork || ((tight || sorting) && range(c.position, front.work) <= 16)) &&
      !s.smelting &&
      !s.replant &&
      !s.locks.includes("open_window")
    ) {
      if (clearSpace && (!atWork || !cargo(front, c))) {
        stores.refresh(s, w, c, restricted);
        const deposit = stores.unload(c, free, true, front.work);
        if (eligible(deposit))
          return choose(
            { ...deposit, sortingAt: siteKey },
            "地下中継拠点",
            "周辺の箱にまとめて収納",
          );
      }
      if (sorting && !atWork) {
        const back = {
          ...move(front.work, "整理後に作業場から掘進を再開", 0.45),
          survey: front.work,
          gallery: true as const,
          returning: false,
          relayEntry: front.entry,
        };
        if (eligible(back)) return choose(back, "地下中継拠点");
      }
    }
    // The approach to the furnace can end one block off the work cell.
    // Only use carried stock here. Never start a fuel trip from the gallery.
    if (
      front &&
      range(c.position, front.work) <= 2 &&
      !tight &&
      !s.smelting &&
      !s.replant &&
      (free.torch ?? 0) < 8
    ) {
      const furnace = front.furnace;
      const light = (): Step | Heat | undefined => {
        const fuel = (free.coal ?? 0) + (free.charcoal ?? 0) > 0;
        if (
          !fuel &&
          (!furnace ||
            w.block(furnace) !== "furnace" ||
            restricted(furnace) ||
            s.locks.includes("open_window"))
        )
          return;
        const prep = free.stick ? undefined : prepareHandles(w, free);
        const stock = prep?.stock ?? free;
        const log = Object.keys(stock).find(
          (k) => k.endsWith("_log") && stock[k],
        );
        if (!fuel && !log) return;
        if (!free.stick)
          return (
            prep && {
              phase: "前線で松明の棒を準備",
              op: { kind: "craft", item: prep.first, count: 1 },
            }
          );
        if (fuel) {
          const recipe = w.recipe("torch", free);
          if (recipe && !recipe.missing && !recipe.table)
            return {
              phase: "前線で松明を製作",
              op: { kind: "craft", item: "torch", count: recipe.count },
            };
          return;
        }
        if (!log || !furnace) return;
        const planks = Object.keys(free).find(
          (k) => k.endsWith("_planks") && free[k],
        );
        if (!planks)
          return (free[log] ?? 0) > 1 ? fieldPlanks(w, free) : undefined;
        const count = Math.min(
          2,
          free[log] ?? 0,
          Math.floor((free[planks] ?? 0) * 1.5),
        );
        return heat(c, furnace, {
          ore: log,
          count,
          fuel: planks,
          units: Math.ceil(count / 1.5),
        });
      };
      const action = light();
      if (eligible(action)) return choose(action, "地下中継拠点", "照明を補充");
    }
    if (liveStation && atWork && !s.smelting && !s.replant) {
      if (
        distantBase &&
        (front || (foundFurnace && !this.prospect.returningToBase))
      )
        this.prospect.resumeWorkshop(c, distantBase, liveStation.entry);
      const install = () =>
        (clearSpace ? cargo(liveStation, w.context()) : undefined) ??
        fitFurnace(
          w,
          w.context(),
          liveStation,
          availableStock(s, w.context(), w),
          denyBay,
        );
      const task = install();
      if (eligible(task)) {
        stores.refresh(s, w, c, restricted);
        const guard = () =>
          JSON.stringify(install()?.op) === JSON.stringify(task.op);
        return choose(
          {
            ...task,
            relayGuard: guard,
            ...(task.deposit && siteKey ? { sortingAt: siteKey } : {}),
          },
          "地下中継拠点",
          task.deposit ? "採掘用の空きを確保" : "製錬設備を整備",
        );
      }
    }
    const usable = Math.min(
      free.stone_pickaxe ?? 0,
      v.self.inventory.filter(
        (i) => i.name === "stone_pickaxe" && (i.durability ?? 0) > 16,
      ).length,
    );
    const workshopReturn = (): (Walk & Action) | undefined => {
      if (!shelter) return;
      const reject = (p: Point) =>
        restricted(p) || protectedWall(s, c.dimension, p);
      const stand = relayDestination(s, w, c, shelter, reject);
      if (!stand) return;
      const guard = () => {
        const target = relayDestination(s, w, w.context(), shelter, reject);
        return !!target && key(target) === key(stand);
      };
      const stay = {
        ...move(stand, "地下中継拠点へ戻って採掘を継続", 0.45),
        survey: stand,
        returning: false,
        gallery: true as const,
        relayEntry: shelter.entry,
        relay: shelter,
        relayGuard: guard,
      };
      if (eligible(stay)) return stay;
    };
    // Use the same stop for a spare if its ingredients are already in hand.
    const spareReady =
      atWork &&
      usable === 1 &&
      (free.stone_pickaxe ?? 0) < 3 &&
      spareMaterials(w, free);
    // A respawn starts a new expedition. The recorded stay may belong
    // to the previous one even though we are already at the workshop.
    if (
      atWork &&
      liveStation.visits &&
      !tight &&
      !s.smelting &&
      !s.replant &&
      !s.locks.includes("open_window") &&
      ((free.torch ?? 0) < 8 ||
        ((!usable || spareReady) && !tool("pickaxe").some((k) => free[k]))) &&
      liveStation.cache &&
      liveStation.stay?.depart !== exp?.depart
    ) {
      stores.refresh(s, w, c, restricted);
      const task = relayStep(
        w,
        c,
        liveStation,
        free,
        v.self.equipment.hand?.name,
        stores.cacheAt(liveStation.chest, c.dimension),
        usable,
      );
      if (eligible(task) && !task.deposit) {
        const guard = () => {
          const live = w.context();
          return (
            live.dimension === c.dimension &&
            key(cell(live.position)) === key(liveStation.work) &&
            inspectRelay(
              s,
              w,
              live,
              liveStation,
              () => true,
              denyBay,
              undefined,
              "approach",
            )
          );
        };
        return choose(
          { ...task, relayGuard: guard },
          "地下中継拠点",
          "再出発の補給",
        );
      }
    }
    const crowded = tight && unloadStone(c.stock, free) > 0;
    const scheduled =
      s.relay && !s.smelting && !s.replant && (crowded || !tight)
        ? visitNeeded(
            s,
            w,
            c,
            free,
            usable,
            true,
            crowded,
            crowded
              ? stores.recentSpace(s.relay.chest, c.dimension)
              : undefined,
          )
        : undefined;
    const landing =
      scheduled && c.position.y > scheduled.entry.y
        ? scheduled.entry
        : undefined;
    if (
      underground &&
      (!this.prospect.returningToBase || (crowded && shelter)) &&
      !s.smelting &&
      !s.replant &&
      (crowded || !tight)
    ) {
      const via =
        scheduled &&
        key(cell(c.position)) === key(scheduled.entry) &&
        exp?.depart
          ? scheduled
          : undefined;
      // The current stair may bypass the original entrance entirely.
      // Recheck the workshop before a distant surface inventory inspection.
      if (crowded && scheduled && shelter) {
        const stay = workshopReturn();
        if (stay) return choose(stay, "地下中継拠点", "採掘用の空きを確保");
      }
      const stationed =
        shelter?.stay && shelter.stay.depart === exp?.depart && shelter;
      const site =
        via ??
        candidate(s, c) ??
        (stationed && range(cell(c.position), stationed.work) <= 1
          ? stationed
          : undefined);
      if (site) {
        const reject = (q: Point) =>
          restricted(q) || protectedWall(s, c.dimension, q);
        let reason = "";
        const safe = () => {
          reason = "";
          if (site === stationed && !via) {
            const current = w.context();
            const stand = relayLanding(s, w, current, site, reject);
            return !!stand && key(cell(current.position)) === key(stand);
          }
          return inspectRelay(
            s,
            w,
            w.context(),
            site,
            (p) => !!climbBack(w, p, distantBase, reject),
            reject,
            (issue) => {
              reason = issue;
            },
            !!via,
          );
        };
        if (safe()) {
          if (!via && reason === "作業床の光量不足") {
            const lamp = lightBehind(w, site, free);
            if (eligible(lamp)) {
              const guard = () =>
                safe() &&
                reason === "作業床の光量不足" &&
                !!lightBehind(w, site, free);
              return choose(
                { ...lamp, relay: site, relayGuard: guard },
                "地下中継拠点",
                "作業床の照明を補う",
              );
            }
          }
          if (via) {
            const step = move(site.work, "地下作業場へ補給に寄る", 0.45);
            if (eligible(step))
              return choose(
                { ...step, relay: via, relayGuard: safe },
                "地下中継拠点",
                "通路と作業位置を再確認",
              );
          } else {
            stores.refresh(s, w, c, restricted);
            const space = crowded
              ? stores.recentSpace(site.chest, c.dimension)
              : undefined;
            const task = relayStep(
              w,
              c,
              site,
              free,
              v.self.equipment.hand?.name,
              crowded && !space
                ? undefined
                : stores.cacheAt(site.chest, c.dimension),
              usable,
              space,
            );
            if (eligible(task) && (!task.deposit || tight))
              return choose(
                { ...task, relayGuard: safe },
                "地下中継拠点",
                "掘進前の設備・備蓄確認",
              );
            if (site.returning && site.detour === exp?.depart) {
              const back = move(
                site.entry,
                "補給を終えて探索の分岐へ戻る",
                0.45,
              );
              if (eligible(back))
                return choose(
                  { ...back, relay: site, relayGuard: safe },
                  "地下中継拠点",
                  "探索の再開",
                );
            }
          }
        } else checks.reject("探索", "地下作業場を保留・" + reason);
      }
    }
    const workshopBreak =
      exp?.alarm &&
      this.prospect.localWork(now, c.dimension) &&
      upkeep &&
      !local &&
      !s.replant &&
      !s.smelting &&
      distantBase &&
      range(c.position, distantBase) < 18 &&
      (!exp.side || (exp.side.steps < 10 && now < exp.side.until));
    const breakLeft = this.prospect.resumeAt - now;
    const restock = workshopBreak && breakLeft > 12000;
    if (
      restock &&
      (free.torch ?? 0) < 24 &&
      Object.keys(free).some(
        (k) =>
          free[k] && (k === "coal" || k === "charcoal" || k.endsWith("_log")),
      ) &&
      !needs.some((n) => n.items[0] === "torch")
    )
      needs.push({ items: ["torch"], count: 24 - (free.torch ?? 0) });

    // Take a short lighting opportunity on an existing route. Preserve a
    // travel reserve in addition to all material allocated to missions.
    if (
      upkeep &&
      !s.replant &&
      now >= this.lightCheck &&
      (free.torch ?? 0) > 4
    ) {
      const step = lightStep(
        s,
        w,
        c,
        (p) =>
          restricted(p) ||
          this.recentTorches.some((q) => torchReaches(w, q, p)),
        eligible,
        local || !!s.repairs.length || !!s.smelting,
      );
      if (step) return choose(step, "拠点の安全確保", "湧き潰し");
      this.lightCheck = now + 4000;
    }
    const surplus =
      tight &&
      Object.entries(homeReserve).some(([name, n]) => (free[name] ?? 0) > n);
    // A wider survey must not draw an active mining trip back to the surface.
    const mining = this.prospect.undergroundWork || !!shelter;
    let extend: Point | undefined;
    if (
      surplus &&
      upkeep &&
      !local &&
      !s.replant &&
      !s.smelting &&
      !s.locks.includes("open_window")
    ) {
      stores.refresh(s, w, c, restricted);
      const deposit = stores.unload(c, free, mining);
      if (eligible(deposit)) return choose(deposit, "帰宅後の整理");
      const inspect = stores.inspect(c, !mining);
      if (
        eligible(inspect) &&
        !exposedInspection(inspect) &&
        !(needMeal && inspect.op?.kind === "move_to") &&
        stores.canStow(c, inspect.storage.position, mining)
      )
        return choose(inspect, "収納の空きを確認");
      const anchor = mining ? undefined : stores.shortage(s, w, c, free);
      if (anchor) {
        const chestAt = (position: Point) =>
          ({
            kind: "place",
            item: "chest",
            position,
            face: "up",
          }) as const;
        const p = storageSite(
          s,
          w,
          c,
          anchor,
          (q) => restricted(q) || this.failures.has(JSON.stringify(chestAt(q))),
        );
        checks.add(
          "収納",
          p ? "増設可能な壁際あり" : "拠点周辺の壁際に増設候補なし",
          !p,
        );
        if (p && free.chest) {
          const place: Action = {
            phase: "拠点の収納を増設",
            op: chestAt(p),
            expectedBlock: "air",
            extension: anchor,
          };
          const d = range(c.position, offset(p, 0.5, 0, 0.5));
          // A radius around the target also includes the far side of its wall.
          const front = storageFront(s, w, c, p);
          const approach =
            front &&
            (d > 3.4 || w.visibleFloor?.(p, true) === false) &&
            range(c.position, offset(front, 0.5, 0, 0.5)) > 0.45;
          const step = approach
            ? move(front, "収納の増設先へ移動", 0.45)
            : place;
          if (d >= 1 && eligible(place) && eligible(step))
            return choose(step, "拠点の収納を増設");
        } else if (p && !s.locks.includes("craft")) extend = p;
      } else if (
        distantBase &&
        range(c.position, distantBase) <= expansionRadius
      ) {
        checks.reject(
          "収納",
          deposit
            ? "移送先への操作を保留"
            : "収納不足の確定または増設条件の成立前",
        );
      }
    }
    if (!weakened && !local) {
      const start = firstField();
      if (start) return choose(start, "食料の備蓄", "最初の小麦畑を作る");
    }
    const unavailable: string[] = [];
    const bank = (distance: number, connected = false) => {
      const base = surfaceBase(s);
      if (!base || s.locks.includes("dig")) return;
      const restricted = (p: Point) =>
        reservedSite(s, c.dimension, p) || offLimits(p, zones);
      const blocked = (p: Point) =>
        restricted(p) ||
        s.repairs.some(
          (other) =>
            other.dimension === c.dimension && range(p, other.position) < 4,
        ) ||
        this.blockedBanks.some(
          (b) => b.dimension === c.dimension && range(p, b.p) < 4,
        );
      const reachable = surfaceRoutes(w, c.position, restricted);
      for (const outer of distance > 26 ? [false, true] : [false]) {
        const banks = soilBanks(w, base, c.position, blocked, outer);
        for (const p of banks) {
          if (range(c.position, p) > distance) break;
          if (restricted(p)) continue;
          const op = { kind: "dig", position: p } as const;
          const phase = "段丘の縁で補修用の土を採取";
          const eye = offset(c.position, 0, v.self.eyeHeight, 0);
          const inReach = range(eye, offset(p, 0.5, 0.5, 0.5)) <= 4.5;
          if (!eligible({ op, phase })) continue;
          const expectedBlock = w.block(p) ?? "";
          if (
            inReach &&
            w.visibleFloor?.(offset(p)) !== false &&
            ((!outer && !connected) || reachable(offset(p)))
          )
            return { phase, op, expectedBlock, bank: p };
          // An arrived walk is not a harvest. Prefer a fresh dig even
          // on a visited bank, but do not shuttle back for another walk.
          if (
            this.soilVisits.some(
              (b) => b.dimension === c.dimension && range(b.p, p) < 3,
            )
          )
            continue;
          // soilBanks verifies the dirt foundation under this open side.
          // Stand beside the face, not on top of the block to be mined.
          const sides = [
            offset(p, 1, 0),
            offset(p, -1, 0),
            offset(p, 0, 0, 1),
            offset(p, 0, 0, -1),
          ]
            .filter(
              (q) =>
                w.block(q) === "air" &&
                w.block(offset(q)) === "air" &&
                !restricted(q),
            )
            .sort((a, b) => range(c.position, a) - range(c.position, b));
          for (const q of sides) {
            if (key(cell(c.position)) === key(q)) continue;
            const step = move(q, "移動・" + phase, 0.65);
            if (workEligible(step) && ((!outer && !connected) || reachable(q)))
              return { ...step, bank: p, expectedBlock };
          }
        }
      }
      if (distance > 26) unavailable.push("補修用の土の採取先なし");
    };
    // A full yard may be replenished faster than we can clear it. In each
    // existing 40-action work cycle reserve the middle 20 decisions for
    // supplies when there is a large backlog of inferred ground damage.
    // Never wait for an unavailable supply task or delay recent blast work.
    const supplyTurn =
      upkeep &&
      !local &&
      !s.smelting &&
      needs.length > 0 &&
      this.steps >= 12 &&
      this.steps < 32 &&
      s.repairs.filter(
        (r) =>
          r.dimension === c.dimension &&
          (r.evidence === "yard" || r.evidence === "design"),
      ).length >= 16 &&
      !s.repairs.some(
        (r) =>
          r.dimension === c.dimension &&
          r.evidence === "blast" &&
          now - r.at < 60000,
      );
    const gatherSand = (): Action | undefined => {
      const base = surfaceBase(s);
      if (!base || !upkeep || local || s.locks.includes("dig")) return;
      const avoid = (p: Point) =>
        restricted(p) || reservedSite(s, c.dimension, p);
      const blocked = (p: Point) =>
        avoid(p) ||
        s.repairs.some(
          (r) => r.dimension === c.dimension && range(r.position, p) < 4,
        ) ||
        this.blockedBanks.some(
          (b) => b.dimension === c.dimension && range(b.p, p) < 4,
        );
      const reachable = surfaceRoutes(
        w,
        c.position,
        avoid,
        36,
        undefined,
        (n) => n === "sand" || n === "sandstone",
      );
      let visible = 0;
      const edges = sandEdges(w, c.position, base, blocked, () => visible++);
      checks.add(
        "修繕",
        "採砂・見通せる砂 " +
          String(visible) +
          " 件のうち安全な段差 " +
          String(edges.length) +
          " 件",
        !edges.length,
      );
      for (const p of edges) {
        const phase = "窓の補修用に乾いた段差の砂を採取";
        const op = { kind: "dig", position: p } as const;
        if (!eligible({ phase, op })) continue;
        const eye = offset(c.position, 0, v.self.eyeHeight);
        if (
          range(eye, offset(p, 0.5, 0.5, 0.5)) <= 4.5 &&
          w.visibleFloor?.(offset(p))
        )
          return { phase, op, bank: p, expectedBlock: "sand" };
        // Don't aim at the block we're about to remove. Walk to the
        // closest dry neighbour with headroom, even on a short descent.
        const sides = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const;
        const options = sides
          .map(([x, z]) => {
            const q = offset(p, x, 0, z);
            return ["air", "short_grass"].includes(w.block(q) ?? "")
              ? q
              : offset(q);
          })
          .sort((a, b) => range(c.position, a) - range(c.position, b));
        for (const q of options) {
          const step = move(q, "移動・" + phase, 0.65);
          if (
            w.block(q) !== "air" ||
            w.block(offset(q)) !== "air" ||
            range(c.position, offset(q, 0.5, 0, 0.5)) <= 0.65 ||
            !eligible(step) ||
            !reachable(q)
          )
            continue;
          return { ...step, bank: p, expectedBlock: "sand" };
        }
        checks.reject("修繕", "採砂地点への陸路なし");
      }
      // Survey a walkable beach, never issue a dig from terrain alone.
      // Even a failed survey consumes its budget. Keep ordinary provisioning
      // available between visits.
      if (
        now < this.nextShore ||
        !w.visibleFloor ||
        s.locks.includes("move_to")
      )
        return;

      this.shores = this.shores.filter(
        (b) => b.until > now && b.dimension === c.dimension,
      );
      const exit =
        !indoors && !v.self.inWater && s.mode === "auto"
          ? workshopExit(s, w, c)
          : undefined;
      if (exit && (!eligible(exit.step) || avoid(exit.outside))) return;
      const start = exit?.outside ?? c.position;
      const routeRadius = sandRadius + 6;
      let scout: Action | undefined;
      const candidates: Point[] = [];
      let walked = 0,
        beach = 0,
        lips = 0;
      surfaceRoutes(
        w,
        start,
        (p) => range(p, base) > routeRadius || avoid(p),
        sandRadius + 32,
        (q, stand) => {
          walked++;
          const ground = offset(q, 0, -1);
          if (
            w.block(ground) !== "sand" ||
            range(ground, base) > sandRadius ||
            range(ground, base) < 10 ||
            w.block(q) !== "air" ||
            w.block(offset(q, 0, 2)) !== "air" ||
            w.block(offset(q, 0, 3)) !== "air"
          )
            return;
          beach++;
          // A dry, supported step can be much farther on foot than in a
          // straight line. Approach from the connected side of the bank.
          if (!supportedLip(w, ground, blocked)) return;
          lips++;
          if (
            blocked(stand) ||
            w.block(stand) !== "air" ||
            range(stand, start) < 2 ||
            range(stand, start) > sandRadius ||
            this.shores.some((b) => range(b.p, stand) < 4)
          )
            return;
          candidates.push(stand);
        },
        (n) => n === "sand" || n === "sandstone" || n.endsWith("_stairs"),
        // Keep room for a detour around water even on an open plain.
        // Otherwise the larger disk crowds out reachable nearby banks.
        Math.ceil(Math.PI * routeRadius ** 2),
      )();
      for (const q of candidates) {
        const step = move(q, "ガラス用の砂浜を歩いて確認", 0.8);
        if (!eligible(step)) continue;
        scout = exit?.step ?? { ...step, shore: q };
        break;
      }
      checks.add(
        "修繕",
        "採砂・陸路 " +
          String(walked) +
          " / 砂地 " +
          String(beach) +
          " / 乾いた段差 " +
          String(lips) +
          " / 接近候補 " +
          String(candidates.length),
        !scout,
      );
      // Periodic upkeep first previews a decision and then wakes the
      // executor, which must re-evaluate the same site against fresh data.
      if (!scout) this.nextShore = now + 15000;
      return scout;
    };
    // A low beach can be safe to work while the route back to a
    // higher repair is obstructed. Recheck the local job before choosing
    // a detour. Never use an earlier sighting to authorize a dig.
    const arrival = this.shoreArrival;
    const atShore =
      arrival?.dimension === c.dimension &&
      now < arrival.until &&
      range(c.position, arrival.p) < 3;
    if (
      atShore &&
      upkeep &&
      !local &&
      !s.smelting &&
      !s.locks.includes("place") &&
      !free.sand &&
      !free.glass &&
      !stores.stock().glass &&
      !stores.stock().sand &&
      s.repairs.some(
        (r) =>
          r.item === "glass" && !restricted(r.position) && canPatch(s, w, c, r),
      )
    ) {
      const localSand = drop(["sand"], true) ?? gatherSand();
      if (
        eligible(localSand) &&
        (localSand.op?.kind === "dig" || localSand.op?.kind === "collect_item")
      )
        return choose(localSand, "拠点の修繕", "到着した砂浜で材料を確保");
    }
    const patch = () => {
      if (upkeep && s.repairs.length) {
        checks.add("修繕", "自由に使える土 " + String(free.dirt ?? 0) + " 個");
        if (
          this.blockedRepair?.dimension === c.dimension &&
          this.blockedRepair.until > now
        )
          checks.add(
            "修繕",
            "失敗地点の周囲4ブロックを除外",
            true,
            this.blockedRepair.until,
          );
        if (!local) stores.refresh(s, w, c, restricted);
        const avoid = (p: Point) =>
          restricted(p) ||
          (this.blockedRepair?.dimension === c.dimension &&
            this.blockedRepair.until > now &&
            range(this.blockedRepair.p, p) < 4);
        const repair = repairStep(
          s,
          w,
          c,
          v,
          stores,
          free,
          avoid,
          workEligible,
          local,
          checks,
          this.repairMisses,
          !indoors && !v.self.inWater && s.mode === "auto"
            ? () => workshopExit(s, w, c)
            : undefined,
        );
        if (workEligible(repair)) {
          if (
            !local &&
            !s.smelting &&
            "repair" in repair &&
            repair.repair.item === "dirt" &&
            repair.op?.kind === "move_to" &&
            range(c.position, repair.repair.position) > 5 &&
            (free.dirt ?? 0) <
              Math.min(
                12,
                s.repairs.filter(
                  (r) => r.dimension === c.dimension && r.item === "dirt",
                ).length,
              )
          ) {
            const more = bank(3.6);
            if (more)
              return choose(more, "拠点の修繕", "近くの土をまとめて確保");
          }
          return choose(repair, "拠点の修繕", "欠損と足場を照合");
        }
      }
    };
    if (!supplyTurn && !extend) {
      const ready = patch();
      if (ready) return ready;
    }
    const grow = () =>
      upkeep && !growing.length && !s.replant
        ? this.garden.next(s, w, c, v, free, restricted, eligible, local)
        : undefined;
    if (local) {
      const plot = grow();
      if (plot) return choose(plot, "待ち時間を活用", "農地の拡張");
    }
    // A finished but inaccessible batch can still supply a later step.
    // Prepare its complementary materials without pausing other work.
    if (local || batch?.dimension === c.dimension) {
      // One inventory-only operation per decision. The queue and safety
      // checks run again before the next operation, including furnace pickup.
      const lighting = needs.some((n) => n.items[0] === "torch");
      const pending = batch?.ore.endsWith("_log") && lighting && !free.stick;
      const items = [
        ...(pending ? ["stick"] : []),
        ...(lighting && free.stick && (free.coal || free.charcoal)
          ? ["torch"]
          : []),
        ...(!free.stick && (free.iron_ingot || batch?.ore.includes("iron"))
          ? ["stick"]
          : []),
      ];
      if (items.includes("stick") && batch?.ore.includes("iron") && !tight) {
        const prep = prepareHandles(w, free);
        if (prep && prep.first !== "stick") items.push(prep.first);
      }
      for (const item of items) {
        const r = w.recipe(item, free);
        if (
          !r ||
          r.table ||
          r.missing ||
          !Object.keys(r.input).length ||
          !Object.entries(r.input).every(([k, n]) => (free[k] ?? 0) >= n)
        )
          continue;
        const a: Step = {
          phase: "待ち時間に加工・" + item,
          op: { kind: "craft", item, count: r.count },
        };
        if (eligible(a))
          return choose(
            a,
            "待ち時間を活用",
            pending ? "松明の材料" : "必需品の準備",
          );
      }
    }
    if (local) {
      // Use the remaining interval only for nearby, visible supplies.
      // A 45-second pickup must not delay the next furnace or crop check.
      if (upkeep && wait - now > 50000) {
        for (const { items } of needs) {
          const pickup = drop(items, true);
          if (eligible(pickup))
            return choose(pickup, "待ち時間を活用", "近くの不足品を回収");
        }
      }
      return pause(
        s.smelting?.check === wait
          ? "製錬中 ・ 近くでできる作業なし"
          : "生育中 ・ 近くでできる作業なし",
        Math.min(wait - now, 3000),
      );
    }
    const ample = food.some((item) => free[item]) || c.food >= 17;
    if (ample) {
      const plot = grow();
      if (plot) return choose(plot, "食料の備蓄", "農地の拡張");
    }
    const expanding =
      upkeep &&
      !growing.length &&
      !s.replant &&
      !s.locks.includes("place") &&
      s.garden &&
      w.block(s.garden.anchor) === "farmland" &&
      s.garden.plots.some((p) => !restricted(p) && canCultivate(s, w, c, p));
    const seedDemand = expanding && (free.wheat_seeds ?? 0) < 2;
    if (seedDemand || (s.replant && !free.wheat_seeds)) {
      const seed = drop(["wheat_seeds"]);
      if (eligible(seed)) return choose(seed, "農地の維持", "種を回収");
    }
    // A full pantry does not remove the value of a ripe crop. Use only
    // an already tended plot, after urgent work and before either idle exit.
    const tendField = () => {
      const garden = s.garden;
      if (
        !upkeep ||
        garden?.dimension !== c.dimension ||
        growing.length ||
        s.replant ||
        s.smelting ||
        this.timberTrip ||
        front ||
        underground ||
        miningJob ||
        threatened ||
        weakened ||
        indoors ||
        breakingOff
      )
        return;
      const availablePlot = (soil: Point) =>
        !reservedSite(s, c.dimension, soil) &&
        !reservedSite(s, c.dimension, offset(soil)) &&
        w.block(soil) === "farmland";
      // The last seed may already be back in the ground while the drops
      // are still beside the new plant.
      const pickup = drop(
        ["wheat", "wheat_seeds"],
        true,
        (d) =>
          !!d.droppedItem &&
          canReceive(carriedSlots, d.droppedItem.name) &&
          !risk(d.position) &&
          garden.plots.some(
            (soil) =>
              range(d.position, offset(soil)) <= 2 && availablePlot(soil),
          ),
      );
      if (workEligible(pickup))
        return choose(pickup, "農地の維持", "収穫物を回収");
      if (
        tight ||
        !free.wheat_seeds ||
        !canReceive(carriedSlots, "wheat") ||
        s.locks.includes("dig") ||
        s.locks.includes("place") ||
        s.locks.includes("move_to")
      )
        return;
      for (const soil of [...garden.plots].sort(
        (a, b) => range(c.position, a) - range(c.position, b),
      )) {
        const p = offset(soil);
        if (
          range(c.position, p) > 64 ||
          !availablePlot(soil) ||
          w.block(p) !== "wheat" ||
          w.cropAge?.(p) !== 7
        )
          continue;
        const op = { kind: "dig" as const, position: p };
        const phase = "手入れした畑の成熟小麦を収穫";
        if (!eligible({ phase, op })) continue;
        const harvest = {
          ...approach(c, p, op, phase),
          expectedBlock: "wheat",
        };
        if (workEligible(harvest)) {
          const exit =
            harvest.op?.kind === "move_to" &&
            workshopAccess(s, w, c, harvest.op);
          if (exit)
            return workEligible(exit) ? choose(exit, "農地の維持") : undefined;
          return choose(harvest, "農地の維持", "収穫と植え直し");
        }
      }
    };
    // A stalled first descent may have neither a saved departure nor a
    // shortage. The start-of-trip threat filter must not erase the exit.
    if (
      threatened &&
      upkeep &&
      !front &&
      !exp?.galleries?.length &&
      !v.self.inWater &&
      !s.locks.includes("move_to") &&
      !miningJob &&
      exp?.dimension === c.dimension
    ) {
      const here = cell(c.position);
      const dugHere = exp.sites.some(
        (site) =>
          site.result === "新しい岩面" &&
          [0, 1, 2].some(
            (dy) => site.key === address("probe", offset(here, 0, dy)),
          ),
      );
      if (this.prospect.openingStair || dugHere || exp.descended) {
        const contacts = nearbyThreats.map((e) => e.position);
        const exit = leaveContestedStair(w, c.position, contacts, restricted);
        if (exit) {
          const step = {
            ...move(exit, "敵から離れて試掘の階段を上る", 0.55),
            retreat: true as const,
          };
          if (eligible(step))
            return choose(step, "試掘中の帰路", "敵から離れて地上で再判断");
        }
      }
    }
    // With a complete kit, the first trip has neither an equipment
    // shortage nor a previous landing to resume. Do not invent either.
    let remainingIron = tripIron;
    if (
      !tripIron &&
      upkeep &&
      distantBase &&
      s.landmarks?.home &&
      !exp?.galleries?.length &&
      !front &&
      !needs.length &&
      !shearsIron &&
      !bedTimber &&
      !miningJob &&
      !this.timberTrip &&
      !s.smelting &&
      !s.replant &&
      !threatened &&
      !weakened &&
      !breakingOff &&
      !s.locks.includes("dig") &&
      !s.locks.includes("move_to") &&
      !s.jobs.some((j) => due(j, s, c, now)) &&
      hasBed(s, w, distantBase)
    ) {
      const stored = (s.storageMemory ?? []).reduce(
        (n, m) =>
          m.dimension === c.dimension && range(m.position, distantBase) <= 24
            ? n + ironUnits(m.stock)
            : n,
        0,
      );
      remainingIron = Math.max(0, ironReserveTarget - ironUnits(free) - stored);
      if (remainingIron && !underground && !exp?.depart) {
        const field = tendField();
        if (field) return field;
      }
    }
    if (
      !needs.length &&
      !fieldMeals &&
      !remainingIron &&
      !shearsIron &&
      !bedTimber &&
      !this.timberTrip &&
      !(upkeep && s.repairs.length) &&
      !surplus &&
      !s.replant &&
      !seedDemand &&
      !(expanding && !hoes.some((h) => free[h]))
    ) {
      this.steps = 0;
      return tendField() ?? pause("手持ちの補充は不要 ・ 周囲を再確認");
    }
    stores.refresh(s, w, c, restricted);
    if (surplus && !s.locks.includes("open_window")) {
      const unload = stores.unload(c, free, mining);
      if (eligible(unload)) return choose(unload, "帰宅後の整理");
    }
    const available = stores.stock();
    const total = (i: string) => (free[i] ?? 0) + (available[i] ?? 0);
    const take = (items: string[], n: number) =>
      n > 0 ? stores.fetch(c, items, n) : undefined;
    const transfer = this.resumeWithdrawal(s, c, stores, now);
    if (eligible(transfer)) {
      checks.add("収納", "到着した収納で材料の取り出しを再確認");
      return choose(transfer, "調達の続き");
    }
    if (sow) return choose(sow, "畑を維持");
    // Finish local seed work before a stale chest index sends us back
    // across the base. Only select visible, mature plants in this patch.
    if (seedDemand && free.wheat_seeds && s.garden) {
      const patch = new Set(s.garden.plots.map(key));
      for (const p of w.foodCrops?.() ?? []) {
        const soil = { ...p, y: p.y - 1 };
        const op = { kind: "dig", position: p } as const;
        const phase = "区画内の成熟した小麦から種を採る";
        if (
          !patch.has(key(soil)) ||
          range(c.position, p) > 8 ||
          w.block(soil) !== "farmland" ||
          w.block(p) !== "wheat" ||
          w.cropAge?.(p) !== 7 ||
          restricted(p) ||
          reservedSite(s, c.dimension, p) ||
          reservedSite(s, c.dimension, soil) ||
          !eligible({ op, phase })
        )
          continue;
        const collect = {
          ...approach(c, p, op, phase),
          expectedBlock: "wheat",
        };
        if (eligible(collect))
          return choose(collect, "農地の拡張", "植え直しと採種");
      }
    }
    const scan =
      stores.inspect(c) ??
      ((planning || (overworld && this.prospect.returningToBase)) &&
      !front &&
      !threatened &&
      !breakingOff &&
      needs.length &&
      !needs.some(({ items }) => items.some((i) => available[i]))
        ? stores.restocked(c)
        : undefined);
    checks.add(
      "収納",
      "参照できる在庫 " +
        String(Object.values(available).filter((n) => n > 0).length) +
        " 種類",
    );
    checks.add("収納", scan ? "再確認する収納あり" : "今回の点検先なし");
    const category = (items: string[]) =>
      items === food
        ? "食料の補充"
        : (items.find((i) => i.startsWith("iron_")) ?? items[0] ?? "必需品");
    const shortOnFood = needs.some((n) => n.items === food);
    // Continue an active face even when a stack fills. A quantity makes
    // processing possible, never mandatory.
    const anchor = front ?? mineAnchor(s, c);
    const onLevel =
      anchor &&
      distantBase &&
      exp?.depart &&
      exp.dimension === c.dimension &&
      c.position.y <= anchor.work.y - 8 &&
      Math.abs(c.position.y - Math.max(16, distantBase.y - 54)) <= 6 &&
      !v.self.inWater &&
      // A departure reserve is still usable at an existing face.
      (free.torch ?? 0) > 0 &&
      c.food >= 12 &&
      !s.smelting &&
      !s.replant &&
      canCarryIron;
    // Eating the last ration should not turn an active face into a
    // supply trip. Use the same hunger threshold as surface exploration.
    const fedForWork = c.food >= 14 && c.health >= 14;
    // A confirmed stair landing can be above the preferred iron band.
    const workingFace =
      !!onLevel ||
      (front &&
        c.position.y <= front.work.y - 8 &&
        this.prospect.undergroundWork &&
        !v.self.inWater &&
        (free.torch ?? 0) > 0);
    const hungry = shortOnFood && !(workingFace && fedForWork);
    if (
      commit &&
      onLevel &&
      (!this.prospect.undergroundWork || this.prospect.returningToBase)
    )
      this.prospect.resumeLevel(c, distantBase);
    const ironCosts: Record<string, number> = {
      pickaxe: 3,
      sword: 2,
      axe: 3,
      shovel: 1,
      hoe: 2,
      helmet: 5,
      chestplate: 8,
      leggings: 7,
      boots: 4,
    };
    const upgrades = needs.flatMap(({ items }) => {
      const iron = items.find((n) => n.startsWith("iron_"));
      if (iron) return [{ item: iron, n: ironCosts[iron.slice(5)] ?? 0 }];
      return items[0] === "shield" ? [{ item: "shield", n: 1 }] : [];
    });
    const missingArmour = upgrades.filter((u) =>
      /_(chestplate|leggings|helmet|boots)$/u.test(u.item),
    );
    // Use an existing workshop stop, never a quantity-triggered trip.
    const armourShortfall =
      missingArmour.reduce((sum, part) => sum + part.n, 0) -
      (free.iron_ingot ?? 0);
    const gathering =
      !(workshopBatch && foundFurnace) &&
      (!atWork ||
        (remainingIron > 0 &&
          !(foundFurnace && armourShortfall > 0) &&
          !!exp &&
          !!distantBase &&
          ironLandings(c, distantBase, exp, now).length > 0)) &&
      canCarryIron &&
      (!!onLevel ||
        (!this.prospect.returningToBase && this.prospect.undergroundWork)) &&
      (free.torch ?? 0) > 4 &&
      c.food >= 10 &&
      [...v.self.inventory, v.self.equipment.hand].some(
        (i) =>
          i &&
          (harvestPicks[i.name] ?? 0) >= 2 &&
          free[i.name] &&
          (i.durability ?? 0) > 0,
      );
    const raw = gathering ? undefined : carried;
    if (!raw && rawTypes.some((n) => free[n]))
      checks.add("鉄装備", "原石を携行して採集を継続");
    const fuel = [
      "coal",
      "charcoal",
      ...Object.keys(free).filter((n) => n.endsWith("_planks")),
    ].find((n) => free[n]);

    const capacity = (input: NonNullable<Heat["input"]>, quantity: number) => {
      const anchor = front?.work ?? surfaceBase(s);
      return this.bank.plan(
        s,
        w,
        c,
        anchor,
        free,
        input,
        quantity,
        checks,
        eligible,
        () => {
          // Optional expansion never starts a separate mining or timber trip.
          const stored =
            take(["furnace"], 1) ??
            take(["cobblestone"], 8 - (free.cobblestone ?? 0));
          if (stored && anchor && range(anchor, stored.storage.position) <= 6)
            return stored;
          const recipe = w.recipe("furnace", free);
          const table = w
            .craftingTables?.()
            .find((p) => anchor && range(anchor, p) <= 6 && !restricted(p));
          if (recipe && !recipe.missing && table) {
            if (range(c.position, offset(table, 0.5, 0, 0.5)) > 3.1)
              return move(table, "増設用の作業台に近づく", 1.5);
            return {
              phase: "増設用のかまどを製作",
              op: { kind: "craft", item: "furnace", count: 1 },
            };
          }
          return;
        },
        now,
      );
    };
    const fieldTrip =
      liveStation &&
      (underground || !!atWork || workshopBatch) &&
      !s.replant &&
      !s.smelting &&
      c.food >= 10 &&
      !s.locks.includes("open_window");
    if (
      fieldTrip &&
      !gathering &&
      carried &&
      (fuel ||
        (!atWork &&
          [free, liveStation.cache?.stock ?? {}].some((items) =>
            Object.keys(items).some(
              (k) =>
                items[k] &&
                /^(coal|charcoal|[a-z_]+_planks|[a-z_]+_log)$/u.test(k),
            ),
          ))) &&
      foundFurnace &&
      // Only interrupt delivery for a pickup we can actually attempt
      // on this level. A short distance can include the floor below.
      !eligible(drop(rawTypes, true, (d) => d.distance <= 4)) &&
      !w
        .ironSites?.()
        .some(
          (p) =>
            /^(?:deepslate_)?iron_ore$/u.test(w.block(p) ?? "") &&
            range(p, c.position) <= 4,
        )
    ) {
      const localHeat = (kind: string, furnace: Point, ore: string) => {
        const plank = kind.endsWith("_planks");
        const count = Math.min(
          free[ore] ?? 0,
          plank ? Math.floor((free[kind] ?? 0) * 1.5) : 8,
          8,
        );
        const input = {
          ore,
          count,
          fuel: kind,
          units: plank ? Math.ceil(count / 1.5) : 1,
        };
        return capacity(input, free[ore] ?? 0) ?? heat(c, furnace, input);
      };
      const action =
        atWork && fuel
          ? localHeat(fuel, foundFurnace, carried)
          : {
              ...move(liveStation.work, "前線の炉へ原料を運ぶ", 0.45),
              deliveryFurnace: foundFurnace,
              survey: liveStation.work,
              gallery: true as const,
              relayEntry: liveStation.entry,
              returning: false,
            };
      if (eligible(action)) return choose(action, "地下中継拠点", "現地製錬");
    }
    if (
      fieldTrip &&
      foundFurnace &&
      carried &&
      !fuel &&
      atWork &&
      (!gathering || armourShortfall > 0)
    ) {
      const log = Object.keys(free).find((k) => k.endsWith("_log") && free[k]);
      if (log) {
        const item = log.replace(/_log$/u, "_planks");
        const task: Action = {
          op: { kind: "craft", item, count: 1 },
          phase: "前線で製錬用の板材を作る",
        };
        if (eligible(task)) return choose(task, "地下中継拠点", "燃料を補給");
      }
      const stored = liveStation.cache?.stock ?? {};
      const item = Object.keys(stored).find(
        (k) =>
          stored[k] && /^(coal|charcoal|[a-z_]+_planks|[a-z_]+_log)$/u.test(k),
      );
      if (item) {
        const task: Action = {
          relay: liveStation,
          storage: { position: liveStation.chest },
          take: { item, count: 1 },
          op: {
            kind: "open_window",
            target: { kind: "block", position: liveStation.chest },
          },
          phase: "地下備蓄から製錬燃料を補給",
          relayGuard: () =>
            w.block(liveStation.chest) === "chest" &&
            !denyBay(liveStation.chest),
        };
        if (eligible(task)) return choose(task, "地下中継拠点", "燃料を補給");
      }
    }
    // A return already in progress must not reverse for a distant drop.
    // Carrying ore does not by itself start a return or a furnace batch.
    const delivering =
      !front && this.prospect.returningToBase && rawTypes.some((n) => free[n]);
    // A batch without fuel is not a runnable job. Near the workshop
    // source wood first, but keep the mine available if no tree is reachable.
    const missingFuel =
      front &&
      fieldTrip &&
      foundFurnace &&
      carried &&
      !fuel &&
      armourShortfall > 0 &&
      !onLevel &&
      (range(c.position, front.work) <= 8 || !!this.timberTrip) &&
      ![free, front.cache?.stock ?? {}].some((items) =>
        Object.keys(items).some(
          (k) =>
            items[k] && /^(coal|charcoal|[a-z_]+_planks|[a-z_]+_log)$/u.test(k),
        ),
      );
    const resumeFromCamp =
      remainingIron > 0 &&
      anchor &&
      range(c.position, anchor.work) <= 16 &&
      !shortages(c, v).length;
    const canProbe =
      (!raw || !!missingFuel || (resumeFromCamp && !front && !foundFurnace)) &&
      !hungry &&
      !s.replant &&
      !s.locks.includes("dig") &&
      !s.locks.includes("move_to") &&
      !s.locks.includes("open_window") &&
      canCarryIron;
    const planProbe = () => {
      const hand = v.self.equipment.hand;
      const minimumDurability = 1;
      const pick = ["stone_pickaxe", ...tool("pickaxe")].find(
        (n) =>
          free[n] &&
          [hand, ...v.self.inventory].some(
            (i) => i?.name === n && (i.durability ?? 0) >= minimumDurability,
          ),
      );
      const readyPick =
        hand?.name === pick && (hand?.durability ?? 0) >= minimumDurability;
      const probe = pick
        ? { pick, dimension: c.dimension, minimumDurability }
        : undefined;
      const branch =
        pick &&
        exp &&
        this.prospect.branchStep(
          w,
          c,
          (p) => restricted(p) || protectedWall(s, c.dimension, p),
          exp,
          checks,
          (free.torch ?? 0) > 0 && !s.locks.includes("place"),
          canBridge(s, free),
        );
      return { pick, readyPick, probe, branch };
    };
    const pickCount =
      (free.stone_pickaxe ?? 0) +
      tool("pickaxe").reduce((sum, k) => sum + (free[k] ?? 0), 0);
    if (
      liveStation &&
      (!foundFurnace ||
        (tight && cargo(liveStation, c)) ||
        (!onLevel &&
          (!shortOnFood || fedForWork) &&
          !this.prospect.undergroundWork &&
          !this.prospect.localWork(now, c.dimension) &&
          !carried)) &&
      !atWork &&
      !this.prospect.returningToBase &&
      !s.smelting &&
      !s.replant &&
      bay &&
      needs.some(({ items }) =>
        items.some((name) => name.startsWith("iron_")),
      ) &&
      (free.torch ?? 0) > 4 &&
      pickCount &&
      c.food >= 12 &&
      (foundFurnace ||
        free.furnace ||
        (free.cobblestone ?? 0) + (liveStation.cache?.stock.cobblestone ?? 0) >=
          8)
    ) {
      const setup = {
        ...move(
          liveStation.work,
          foundFurnace
            ? "前線の作業場から採掘を再開"
            : "前線の製錬設備を整えに向かう",
          0.45,
        ),
        survey: liveStation.work,
        returning: false,
        gallery: true as const,
        relayEntry: liveStation.entry,
      };
      if (eligible(setup))
        return choose(
          setup,
          "地下中継拠点",
          foundFurnace ? "前線から採掘を再開" : "製錬設備を整備",
        );
    }
    const stay = shelter?.stay;
    const path = exp?.passage;
    if (
      shelter &&
      stay &&
      exp?.depart &&
      stay.depart === exp.depart &&
      stay.probes === exp.probes &&
      path?.refill?.length &&
      canProbe &&
      pickCount &&
      (free.torch ?? 0) > 4
    ) {
      const reject = (p: Point) =>
        restricted(p) || protectedWall(s, c.dimension, p);
      const leg = refillTarget(w, c, exp, reject, shelter.work);
      if (leg) {
        const resume = {
          ...move(leg.to, "補給後に坑道の作業先へ戻る", 0.45),
          refillStep: leg.step,
        };
        if (eligible(resume))
          return choose(resume, "地下中継拠点", "掘削位置を復元");
      }
    }
    // Once the final pick breaks, a distant stock inspection would
    // otherwise win before the gallery can lead us back to the table.
    if (
      shelter &&
      exp &&
      canProbe &&
      !s.locks.includes("craft") &&
      (free.torch ?? 0) > 4 &&
      pickCount < 2 &&
      canResupplyPick(w, shelter, free)
    ) {
      const empty = pickCount === 0;
      if (empty) {
        const target = retrace(
          w,
          c,
          exp,
          (p) => restricted(p) || protectedWall(s, c.dimension, p),
        );
        if (target) {
          const back = {
            ...move(target, "道具補給のため坑道を戻る", 0.55),
            refillStep: "back" as const,
            survey: target,
            returning: true,
            via: true as const,
            retrace: true as const,
          };
          if (eligible(back))
            return choose(back, "地下中継拠点", "採掘具の補給");
        }
      }
      // Make a spare on the way in, but don't abandon an active face
      // to replace a pick that is still usable.
      if (
        empty ||
        (range(c.position, shelter.work) <= 12 && this.prospect.onDescent)
      ) {
        const stay = workshopReturn();
        if (stay) return choose(stay, "地下中継拠点", "現地で採掘具を補う");
      }
    }
    let continuation: ReturnType<typeof planProbe> | undefined;
    let afterMealSearch: Trip | undefined;
    if (
      eligible(scan) &&
      !exposedInspection(scan) &&
      !(
        fieldTrip &&
        foundFurnace &&
        pickCount &&
        !hungry &&
        (free.torch ?? 0) > 4
      )
    ) {
      // An expired inventory snapshot is not a supply request. Defer
      // only this inspection, never a withdrawal, deposit or return.
      if (
        range(c.position, scan.storage.position) > 16 &&
        (this.prospect.undergroundWork || !!shelter) &&
        canProbe &&
        !s.smelting &&
        needs.some(({ items }) =>
          items.some((name) => name.startsWith("iron_")),
        )
      ) {
        continuation = planProbe();
      }
      // A marked descent is still in progress before its first cut.
      // After landing, only an actionable face can defer the inspection.
      const distantDeliveryScan =
        delivering && range(c.position, scan.storage.position) > 16;
      if (
        !distantDeliveryScan &&
        !continuation?.branch &&
        !(continuation?.pick && (this.prospect.onDescent || shelter))
      ) {
        if (!needMeal || scan.op?.kind !== "move_to")
          return choose(scan, "不足品の在庫確認");
        afterMealSearch = scan;
        checks.add("収納", "食料の確保と帰路を調べてから収納を点検");
      } else checks.add("収納", "坑道作業を継続・遠い収納の点検は帰宅後");
    }
    if (expanding) {
      const fetch = seedDemand
        ? take(["wheat_seeds"], 8)
        : !hoes.some((h) => free[h])
          ? take(hoes, 1)
          : undefined;
      if (eligible(fetch)) return choose(fetch, "農地の拡張", "種と農具の準備");
    }
    for (const { items, count } of needs) {
      const ready = take(items, count);
      if (!ready) checks.reject("収納", "不足品の取り出し候補なし");
      if (eligible(ready)) return choose(ready, category(items));
    }
    if (s.replant?.dimension === c.dimension && !free.wheat_seeds) {
      const seed = take(["wheat_seeds"], 1);
      if (eligible(seed)) return choose(seed, "植え直す種を回収");
    }
    for (const { items } of needs) {
      const found = drop(items);
      if (!eligible(found)) continue;
      // Preserve pickup priority over fuel trips. Only the final, local
      // step of a ready expansion may preempt a detour for supplies.
      if (extend && !total("chest") && !drop(["chest"])) {
        const recipe = w.recipe("chest", free);
        if (recipe?.missing === 0) {
          const craft: Step = {
            phase: "必需品を加工・chest",
            op: { kind: "craft", item: "chest", count: recipe.count },
          };
          const table = recipe.table
            ? supportTable({ ...c, stock: free }, w, zones)
            : undefined;
          const ready = table ?? craft;
          if (
            eligible(craft) &&
            eligible(ready) &&
            (!table ||
              (table.op?.kind === "move_to" &&
                range(c.position, table.op.position) <= 4))
          )
            return choose(
              { ...ready, trace: { route: ["chest"] } },
              "拠点の収納を増設",
              "チェストを用意",
            );
        }
      }
      return choose(found, category(items));
    }
    const choices = { ...free };
    for (const name of Object.keys(available)) choices[name] = total(name);
    const wood = Object.keys(choices).filter(
      (k) => k.endsWith("_log") && total(k) > 0,
    );
    // A successful walk is not progress if the interaction at its end
    // cannot be retried yet. Check it before approach replaces it with a move.
    const dig = (p: Point, name: string, phase: string): Step | undefined => {
      const op = { kind: "dig", position: p } as const;
      if (!eligible({ phase, op })) return;
      if (oreTier(name) > 0) return oreStep(p, name, phase);
      if (name === "stone" && range(c.position, p) > 4) {
        for (const stand of quarryStands(
          w,
          c.position,
          p,
          (q) => offLimits(q, zones) || restricted(q),
        )) {
          const leg = move(stand, "移動・" + phase, 0.65);
          if (eligible(leg)) return { ...leg, expectedBlock: name };
        }
        if (w.block(offset(p)) !== "air") return;
      }
      return {
        ...approach(c, p, op, phase),
        expectedBlock: name,
        ...(name.endsWith("_log") ? { timber: p } : {}),
      };
    };
    const timberSearches = new Map<string, Action | undefined>();
    const missingHandle =
      front &&
      !pickCount &&
      (free.stick ?? 0) < 2 &&
      !wood.length &&
      !Object.keys(free).some(
        (k) => k.endsWith("_planks") && (free[k] ?? 0) >= 2,
      ) &&
      !canResupplyPick(w, front, free);
    const needWood = !!missingHandle || !!missingFuel;
    // Budget the approach and return at one second per block, plus
    // cutting, collecting and reorienting. Only screen new optional trips.
    const fitsBreak = (p: Point, home: Point) =>
      35000 + 1000 * (range(p, c.position) + range(p, home)) <= breakLeft;
    const tree = (spare = false, stalledSurface = false, log?: string) => {
      // A missed return also sets homebound above ground. Allow the
      // workshop fallback and its outbound legs, never a new mine detour.
      const surfaceTrip =
        !front &&
        this.prospect.returningToBase &&
        (stalledSurface || !!this.timberTrip);
      if (
        (underground && !needWood && !surfaceTrip) ||
        this.timberTrip?.returning
      )
        return;
      // An empty oak search says nothing about timber usable for tools.
      const search = log ?? (spare ? "spare" : "any");
      if (timberSearches.has(search)) return timberSearches.get(search);
      const home = overworld ? surfaceBase(s) : undefined;
      const phase = "生活用の原木を採取";
      let skipped = 0;
      const repeated = exp?.supply;
      const step = timberStep(
        w,
        c,
        phase,
        (p, name) => {
          if (log && log !== name) return false;
          if (
            exp &&
            home &&
            range(p, c.position) > 5 &&
            beyondBank(exp, home, p, now, (q) => w.block(q))
          ) {
            skipped++;
            return false;
          }
          if (
            offLimits(p, zones) ||
            restricted(p) ||
            // While looking for food, avoid starting a trip that retreat()
            // would immediately reverse on arrival. Local timber stays usable.
            reversesWork(p) ||
            (this.failedTimber.get(c.dimension + ":" + key(p)) ?? 0) > now ||
            (spare && home && range(p, home) > 32) ||
            (workshopBreak &&
              !this.timberTrip &&
              !needWood &&
              home &&
              !fitsBreak(p, home)) ||
            !eligible(dig(p, name, phase))
          )
            return false;
          if (home && this.timberTrip && range(p, home) > this.timberTrip.limit)
            return false;
          return true;
        },
        home,
        [],
        (detail, blocked, bank) => {
          checks.add("原木", detail, blocked);
          if (bank && exp && commit) rememberBank(exp, bank, now);
        },
        // Check the actual waypoint before committing to a tree. This
        // lets timberStep try another tree if only the detour is too far.
        (p) =>
          !reversesWork(offset(p, 0.5, 0, 0.5)) &&
          (!repeated ||
            repeated.until <= now ||
            repeated.hold !== address("timber", p) ||
            checks.reject(
              "原木",
              "資材を得ずに往復した中継点を見送り",
              repeated.until,
            )),
      );
      if (skipped)
        checks.add(
          "原木",
          "対岸未確認の経路を一時回避 ・ " + String(skipped) + " 本",
        );
      const timber = workEligible(step) ? step : undefined;
      timberSearches.set(search, timber);
      if (!timber) {
        checks.reject("原木", "採取条件を通る木なし");
        if (commit && this.timberTrip) this.timberTrip.returning = true;
      }
      return timber;
    };
    if (
      missingHandle &&
      !s.smelting &&
      !s.replant &&
      !hungry &&
      !tight &&
      !s.locks.includes("craft") &&
      !s.locks.includes("dig")
    ) {
      if (c.position.y < front.work.y - 6) {
        const back = move(front.work, "採掘具の木材調達へ前線を経由", 0.45);
        if (eligible(back)) return choose(back, "採掘具の補給");
      }
      const source = drop(fallenLogs, true) ?? tree();
      if (eligible(source)) return choose(source, "採掘具の木材調達");
    }
    if (
      missingFuel &&
      canProbe &&
      !this.timberTrip &&
      !s.locks.includes("craft") &&
      !w
        .ironSites?.()
        .some(
          (p) =>
            /^(?:deepslate_)?iron_ore$/u.test(w.block(p) ?? "") &&
            range(p, c.position) <= 4,
        )
    ) {
      const source = drop(["coal", "charcoal", ...fallenLogs], true) ?? tree();
      if (eligible(source)) return choose(source, "前線の製錬燃料を調達");
    }
    // A furnace can fall outside the 32-block observation radius en route.
    // Retain the purpose, never a permission to fell a particular tree.
    // Actionable sowing and seed retrieval were considered above. A plot
    // still waiting for seeds or a retry must not cancel a timber leg that
    // could be started again immediately under the very same conditions.
    if (bedTimber) {
      const pickup = drop(fallenLogs, true);
      const step = eligible(pickup) ? pickup : tree();
      if (step)
        return choose(
          { ...step, bedding: true },
          "寝床の確保",
          "板材のため原木を調達",
        );
    }
    const tripFuel = this.timberTrip;
    if (
      tripFuel &&
      !tripFuel.returning &&
      !tripFuel.spareUntil &&
      !tripFuel.fuel
    ) {
      const ready =
        upkeep &&
        !s.smelting &&
        !s.locks.includes("move_to") &&
        !s.locks.includes("dig") &&
        now < tripFuel.until &&
        tripFuel.legs < 14;
      const repair = tripFuel.repairWood;
      const needsLog = repair
        ? !total(repair.log) &&
          !free[repair.item] &&
          !s.locks.includes("place") &&
          s.repairs.some(
            (r) =>
              r.dimension === c.dimension &&
              r.item === repair.item &&
              !restricted(r.position),
          )
        : !wood.length;
      if (ready && needsLog) {
        const pickup = drop(repair ? [repair.log] : fallenLogs, true);
        if (eligible(pickup)) return choose(pickup, "原木の回収");
        const leg = tree(false, false, repair?.log);
        if (leg) {
          checks.add("原木", "安全な中継から採木を継続");
          return choose(leg, "採取前の調達を継続");
        }
      }
      if (commit && needsLog) this.deferTree(c.dimension, tripFuel.target, now);
      if (commit) tripFuel.returning = true;
      checks.reject("原木", "往路の条件が変化したため採取を中断");
      if (range(c.position, tripFuel.home) > 12) {
        const back = timberReturn(tripFuel);
        if (back) return back;
      }
    }
    if (tripFuel?.spareUntil && !tripFuel.returning) {
      const until = tripFuel.spareUntil;
      if (
        upkeep &&
        now < until &&
        !s.locks.includes("dig") &&
        !s.locks.includes("move_to") &&
        (free.stick ?? 0) < 4 &&
        !wood.length &&
        !s.smelting
      ) {
        const pickup = drop(fallenLogs, true);
        if (eligible(pickup)) return choose(pickup, "予備の道具の材料回収");
        const leg = tree(true);
        if (leg?.timber && !leg.timberWater?.length)
          return choose(
            { ...leg, spareUntil: until, alternativeDimension: c.dimension },
            "予備の道具の材料調達",
          );
      }
      tripFuel.returning = true;
      return pause("材料調達を切り上げて帰路を再確認");
    }
    if (tripFuel?.fuel && !tripFuel.returning) {
      const { units } = tripFuel.fuel;
      const needed = s.repairs.some(
        (r) =>
          r.dimension === c.dimension &&
          ["glass", "stone", "smooth_stone", "stone_bricks"].includes(r.item) &&
          !free[r.item],
      );
      if (
        !upkeep ||
        !needed ||
        now >= tripFuel.fuel.until ||
        s.smelting ||
        s.locks.some((lock) =>
          ["dig", "place", "open_window", "move_to"].includes(lock),
        ) ||
        Object.keys(free).some(
          (k) =>
            free[k] &&
            (k.endsWith("_log") ||
              (k.endsWith("_planks") && (free[k] ?? 0) >= units) ||
              k === "charcoal" ||
              k === "coal"),
        )
      ) {
        tripFuel.returning = true;
      } else {
        const pick = drop(fallenLogs, true);
        if (eligible(pick)) return choose(pick, "拠点の修繕", "焼成燃料の回収");
        const leg = tree();
        if (leg) {
          checks.add(
            "修繕",
            "焼成燃料の調達を継続",
            false,
            tripFuel.fuel.until,
          );
          return choose(
            { ...leg, kilnFuel: tripFuel.fuel.units },
            "拠点の修繕",
            "焼成燃料の調達",
          );
        }
      }
    }
    const sources = zones
      .filter((z) => z.kind === "source")
      .flatMap((z) => Array.from(box(z)))
      .filter((p) => !restricted(p));
    let surfaceBenches: Point[] | undefined;
    let outcrop: Point[] | undefined;
    const naturalStone = () =>
      (outcrop ??= w.exposedStone?.() ?? []).find(
        (p) =>
          !restricted(p) && eligible(dig(p, "stone", "露出した自然石を採取")),
      );
    // Attach only the successful recursion branch to the chosen action.
    // Failed recipe searches cannot leave dependencies on the next candidate.
    const materials = (
      name: string,
      n: number,
      path: string[] = [],
      repairItem?: string,
    ): Action | undefined => {
      const result = resolveMaterial(name, n, path, repairItem);
      if (!result) return;
      return {
        ...result,
        ...(repairItem && result.timber && name.endsWith("_log")
          ? { repairWood: { item: repairItem, log: name } }
          : {}),
        trace: { route: [name, ...(result.trace?.route ?? [])] },
      };
    };
    const resolveMaterial = (
      name: string,
      n: number,
      path: string[] = [],
      repairItem?: string,
    ): Action | undefined => {
      if (path.length >= 6 || path.includes(name)) return;
      const found = take([name], n) ?? drop([name]);
      if (found) return found;
      // Use the same input chain as the construction estimate, including
      // cobblestone -> stone -> smooth stone. Replan after each withdrawal.
      if (["glass", "smooth_stone", "stone"].includes(name)) {
        const ore = furnaceInputs[name];
        if (!ore || s.smelting || s.locks.includes("open_window")) return;
        const furnace = w
          .ironSites?.()
          .find(
            (p) =>
              w.block(p) === "furnace" &&
              !restricted(p) &&
              eligible(heat(c, p)),
          );
        const base = surfaceBase(s);
        if (furnace && base && range(base, furnace) <= 16 && ore === "sand")
          this.kilnSeen = {
            position: furnace,
            dimension: c.dimension,
            until: now + 180000,
          };
        if (!furnace) {
          const seen = this.kilnSeen;
          if (
            ore === "sand" &&
            base &&
            seen?.dimension === c.dimension &&
            seen.until > now &&
            range(base, seen.position) <= 16 &&
            range(c.position, seen.position) > 32 &&
            w.block(seen.position) === "furnace" &&
            !restricted(seen.position)
          ) {
            checks.add(
              "修繕",
              "拠点の通常炉は観測圏外・帰着して再確認",
              false,
              seen.until,
            );
            if (!free.sand) return drop(["sand"], true) ?? gatherSand();
            if (!restricted(base))
              return move(base, "採砂を終えて拠点のかまどに戻る", 2.5);
          }
          checks.reject("修繕", "利用できる通常のかまどなし");
          return;
        }
        const count = Math.min(8, n);
        const missing = count - (free[ore] ?? 0);
        if (missing > 0) {
          if (ore === "sand") {
            const sand = take([ore], missing) ?? drop([ore]) ?? gatherSand();
            if (!sand) checks.reject("修繕", "ガラス用の砂を確保できない");
            return sand;
          }
          return materials(ore, missing, [...path, name]);
        }
        const fuels = [
          ...Object.keys(choices).filter((k) => k.endsWith("_planks")),
          "charcoal",
          "coal",
        ];
        const units = (item: string) =>
          item.endsWith("_planks") ? Math.ceil(count / 1.5) : 1;
        const fuel =
          fuels.find((k) => (free[k] ?? 0) >= units(k)) ??
          fuels.find((k) => total(k) >= units(k));
        if (!fuel) {
          checks.reject("修繕", "焼成用の燃料が不足");
          const wood = materials("oak_planks", Math.ceil(count / 1.5), [
            ...path,
            name,
          ]);
          return wood?.timber
            ? { ...wood, kilnFuel: Math.ceil(count / 1.5) }
            : wood;
        }
        const need = units(fuel) - (free[fuel] ?? 0);
        if (need > 0) return take([fuel], need);
        const input = { ore, count, fuel, units: units(fuel) };
        return (
          capacity(input, Math.min(n, free[ore] ?? 0)) ??
          heat(c, furnace, input)
        );
      }
      const designated = sources.find(
        (p) =>
          w.block(p) === name ||
          (name === "cobblestone" && w.block(p) === "stone"),
      );
      const source =
        designated ?? (name === "cobblestone" ? naturalStone() : undefined);
      if (source) {
        const block = w.block(source);
        if (block === "stone" || block === "cobblestone") {
          const pick = [
            ...tool("pickaxe"),
            "stone_pickaxe",
            "wooden_pickaxe",
          ].find((t) => free[t]);
          if (!pick) return;
          if (v.self.equipment.hand?.name !== pick)
            return {
              phase: "採石の準備",
              op: equipPick(pick),
            };
        }
        if (block && block !== "wheat")
          return dig(
            source,
            block,
            designated ? "指定範囲で資材を採取" : "露出した自然石を採取",
          );
      }
      // A patch must match the original block. Follow its actual recipe
      // (including bamboo blocks), without turning generic fuel or handles
      // into a request for the registry's default plank species.
      if (repairItem && name.endsWith("_log")) return tree(false, false, name);
      if (!repairItem && name.endsWith("_planks")) {
        const log = wood[0];
        if (log) {
          const item = log.replace(/_log$/u, "_planks");
          const r = w.recipe(item, free);
          if (r?.input[log]) {
            if (!r.missing)
              return {
                phase: "原木を板材に加工",
                op: { kind: "craft", item, count: r.count },
              };
            return take([log], Math.ceil(n / r.count));
          }
        }
        return drop(fallenLogs, true) ?? tree();
      }
      const recipe = w.recipe(name, choices);
      if (!recipe || consumedGoal(recipe.input, path)) return;
      const craft: Step = {
        phase: "必需品を加工・" + name,
        op: { kind: "craft", item: name, count: recipe.count },
      };
      if (!eligible(craft)) return;
      const branch = [...path, name];
      const batches = Math.ceil(n / recipe.count);
      for (const [ingredient, qty] of Object.entries(recipe.input)) {
        const missing = qty * batches - (free[ingredient] ?? 0);
        if (missing > 0)
          return materials(
            ingredient,
            missing,
            branch,
            /_(planks|log)$/u.test(ingredient) ? repairItem : undefined,
          );
      }
      if (recipe.table) {
        let table = supportTable({ ...c, stock: free }, w, zones);
        // A short food pickup can leave a nearby bench just beyond the
        // local scan. Recheck loaded benches once per decision, before
        // applying the same recovery and movement rules as a local craft.
        if (
          table?.ask &&
          overworld &&
          !front &&
          distantBase &&
          range(c.position, distantBase) <= 16 &&
          !s.locks.includes("move_to")
        ) {
          const bench = (surfaceBenches ??= w.craftingTables?.() ?? []).find(
            (p) =>
              range(p, c.position) <= 16 &&
              range(p, distantBase) <= 16 &&
              !restricted(p) &&
              w.block(p) === "crafting_table",
          );
          if (bench) table = move(bench, "観測した作業台へ", 1.5);
        }
        // A non-food craft outside the recovery area would trigger
        // retreat on the very next decision, before using the table.
        if (
          needMeal &&
          !front &&
          distantBase &&
          table?.op?.kind === "move_to" &&
          outsideRecovery(table.op.position) &&
          branch[0] !== "bread"
        ) {
          checks.add("食料", "回復の帰路と競合する作業台への移動を見送り");
          return;
        }
        if (table?.ask && !free.crafting_table) {
          // Local search has a ten-block limit. When the ingredients are
          // ready, check the workshop before leaving for more timber.
          const base = surfaceBase(s);
          if (
            base &&
            overworld &&
            range(base, c.position) <= 48 &&
            !s.locks.includes("move_to")
          ) {
            for (let x = -5; x <= 5; x++)
              for (let z = -5; z <= 5; z++)
                for (const y of [0, 1, -1, 2, -2]) {
                  const p = offset(base, x, y, z);
                  if (
                    w.block(p) !== "crafting_table" ||
                    reservedSite(s, c.dimension, p) ||
                    restricted(p)
                  )
                    continue;
                  const home = move(p, "拠点の作業台で加工するために戻る", 1.5);
                  if (eligible(home)) return home;
                }
          }
          return materials("crafting_table", 1, branch);
        }
        if (table) return table;
      }
      if (w.recipe(name, free)?.missing === 0) return craft;
    };
    // The workshop and furnace share the same long approach. When it
    // stalled, use available field supplies before targeting the next cell.
    const stall = this.stalledDelivery;
    if (
      stall &&
      now < stall.until &&
      stall.dimension === c.dimension &&
      fieldTrip &&
      foundFurnace &&
      key(foundFurnace) === key(stall.furnace) &&
      range(stall.from, c.position) <= 3 &&
      carried &&
      !pickCount &&
      !tight &&
      !hungry
    ) {
      const local = materials("stone_pickaxe", 1);
      if (
        eligible(local) &&
        (local.op?.kind === "craft" ||
          (local.op?.kind === "place" && local.op.item === "crafting_table") ||
          (local.op?.kind === "move_to" &&
            range(local.op.position, c.position) <= 10))
      )
        return choose(local, "採掘の準備", "搬送未到達・現地で採掘具を補充");
    }
    if (extend) {
      const box = materials("chest", 1);
      if (eligible(box))
        return choose(box, "拠点の収納を増設", "チェストを用意");
      if (!supplyTurn) {
        const repair = patch();
        if (repair) return repair;
      }
    }
    // Prefer already available ingredients. Never spend diamonds, gold or
    // netherite to make basic equipment, even when the registry allows it.
    const cobble = total("cobblestone") + total("cobbled_deepslate");
    const stoneSource = sources.some((p) => w.block(p) === "stone");
    if (stoneSource || naturalStone())
      choices.cobblestone = Math.max(1, total("cobblestone"));
    // Handle loose cobblestone together with the other tunnel drops below.
    const deferStone =
      this.prospect.openingStair ||
      (this.prospect.undergroundWork && !!exp?.alarm);
    const usefulItems = ["iron_ingot", "charcoal", "stick"];
    // Walking the face replenishes stone. A furnace and two replacement
    // picks are enough to skip detours. Keep explicit material requests
    // independent of the storage target and count only unreserved items.
    const stockedMine = underground && (free.cobblestone ?? 0) >= 8 + 2 * 3;
    const spareStone =
      (free.cobblestone ?? 0) > (stoneReserve.cobblestone ?? 32);
    if (!deferStone) {
      usefulItems.push("coal");
      if (!spareStone && !stockedMine) usefulItems.push("cobblestone");
    }
    const useful = drop(usefulItems, true);
    if (eligible(useful)) return choose(useful);
    const prepareRepair = () => {
      if (
        upkeep &&
        !s.smelting &&
        s.repairs.length &&
        !s.locks.includes("place")
      ) {
        const planned = new Set<string>();
        const base = surfaceBase(s);
        for (const r of s.repairs) {
          if (
            planned.has(r.item) ||
            free[r.item] ||
            // A glass trip may end beyond the normal repair radius. Only
            // resume the job here after reaching the bank and acquiring sand.
            (range(c.position, r.position) > 48 &&
              !(r.item === "glass" && free.sand && atShore)) ||
            restricted(r.position) ||
            !canPatch(s, w, c, r)
          )
            continue;
          planned.add(r.item);
          // Batch only missing, supported cells. Do not wait for more
          // material, spend reserved stock or multiply a crafted recipe.
          let count = 1;
          const ore = furnaceInputs[r.item];
          if (ore && ["stone", "smooth_stone", "glass"].includes(r.item)) {
            const fuel = Math.max(
              total("coal") || total("charcoal") ? 8 : 0,
              ...Object.keys(choices)
                .filter((k) => k.endsWith("_planks"))
                .map((k) => Math.floor(total(k) * 1.5)),
            );
            const limit = Math.min(8, total(ore), fuel);
            if (limit > 1) {
              const cells = new Set([key(r.position)]);
              for (const other of s.repairs) {
                if (
                  other.item === r.item &&
                  range(c.position, other.position) <= 48 &&
                  !restricted(other.position) &&
                  canPatch(s, w, c, other)
                )
                  cells.add(key(other.position));
                if (cells.size >= limit) break;
              }
              count = cells.size;
            }
          }
          const found = materials(r.item, count, [], r.item);
          if (workEligible(found))
            return choose(found, "拠点の修繕", "資材を用意");
          if (r.item !== "dirt" || !base || s.locks.includes("dig")) continue;
          const step = bank(40);
          if (step) return choose(step, "拠点の修繕", "土を用意");
        }
        if (!planned.size)
          unavailable.push("補修箇所の足場・経路・手持ちを再確認");
      }
    };
    // A quarry visible from the iron face can disappear behind the lip
    // of the hill on arrival. Do not abandon an ore approach to repeat
    // that detour before getting a chance to mine and pick up the ore.
    const atOre =
      this.oreArrival &&
      this.oreArrival.until > now &&
      this.oreArrival.dimension === c.dimension &&
      range(c.position, this.oreArrival.target) <= 5;
    if (!supplyTurn && !atOre) {
      const ready = prepareRepair();
      if (ready) return ready;
    }
    // Stock emergency food before investing in another tool.
    let fieldWait: string | undefined;
    if (provisionMeals && !needs.some((n) => n.items === food)) {
      const ready = take(food, Math.ceil(12 - kit.meals));
      if (eligible(ready)) return choose(ready, "遠征用の食料を確保");
    }
    // Prepare one kit on land. Never source a second kit while a valid
    // placement has already been confirmed at the working site.
    if (
      large &&
      planning &&
      kit.ready &&
      !s.smelting &&
      !s.replant &&
      !free.raw_iron &&
      v.self.inventory.length < 31
    ) {
      for (const item of ["crafting_table", "chest"] as const) {
        if (free[item] || s.relay?.placed.includes(item)) continue;
        const make = materials(item, 1);
        if (eligible(make))
          return choose(make, "地下中継拠点", "持ち込む設備の準備");
      }
      if ((free.stick ?? 0) < 8 && !s.relay?.visits) {
        const sticks = materials("stick", 4);
        if (eligible(sticks))
          return choose(sticks, "地下中継拠点", "採掘具用の棒を準備");
      }
    }
    if (hungry) {
      checks.add(
        "食料",
        "パン用の小麦 " +
          String(total("wheat")) +
          " / 3 ・ 干草 " +
          String(total("hay_block")),
        total("wheat") < 3 && !total("hay_block"),
      );
      if (s.replant)
        checks.add(
          "食料",
          "植え直し待ち ・ 使用可能な種 " + String(free.wheat_seeds ?? 0),
        );
      if (growing.length) checks.reject("食料", "栽培依頼を優先");
    }
    if (
      (hungry ||
        (provisionMeals &&
          (!field || (free.wheat ?? 0) >= Math.ceil(12 - kit.meals) * 3))) &&
      (total("wheat") >= 3 || total("hay_block"))
    ) {
      const bread = materials("bread", 1);
      if (eligible(bread)) return choose(bread, "食料の補充", "パンの材料");
    }
    // Losing the last seeds must not disable the very trip that can
    // replace them. Only one additional crop may be borrowed for seed.
    const recoverSeed =
      s.replant?.dimension === c.dimension &&
      !free.wheat_seeds &&
      !s.seedPlot &&
      (forage || upkeep) &&
      !s.locks.includes("dig") &&
      !s.locks.includes("place");
    if (
      (!packedForFood || seedDemand || recoverSeed) &&
      (hungry || provisionMeals || seedDemand || recoverSeed) &&
      (!s.replant || recoverSeed) &&
      !growing.length
    ) {
      const pickup = drop(["wheat", "hay_block"]);
      if (eligible(pickup)) return choose(pickup, "食料の補充", "収穫物の回収");
      const plots = (w.foodCrops?.() ?? []).filter(
        (p) =>
          !restricted(p) &&
          !offLimits(offset(p, 0, -1), zones) &&
          w.block(p) === "wheat" &&
          w.block({ ...p, y: p.y - 1 }) === "farmland",
      );
      checks.add(
        "食料",
        "接近条件を通過した小麦 " + String(plots.length) + " 株",
        !plots.length,
      );
      if (!plots.length && this.fieldCheck > now)
        checks.reject("食料", "畑の再訪間隔", this.fieldCheck);
      for (const p of plots) {
        if (w.cropAge?.(p) !== 7) {
          checks.reject("食料", "成熟を確認できない小麦");
          continue;
        }
        const harvest = dig(
          p,
          "wheat",
          seedDemand
            ? "種を増やすため成熟した小麦を収穫"
            : "食料用に成熟した小麦を収穫",
        );
        if (eligible(harvest))
          return seedDemand
            ? choose(harvest, "農地の拡張", "植え直しと採種")
            : choose(harvest, "食料の補充", "パンの材料");
      }
      // Once no more ripe plants are available, the departure supply
      // takes precedence over waiting to fill the larger reserve.
      if (fieldMeals && !s.replant && !seedDemand) {
        const bread = materials("bread", 1);
        if (eligible(bread) && bread.op?.kind === "craft")
          return choose(bread, "食料の補充", "生育待ちの間に遠征分を加工");
        if (
          front &&
          w.block(front.crafting_table) === "crafting_table" &&
          range(c.position, front.work) > 3 &&
          !restricted(front.work)
        ) {
          const back = move(
            front.work,
            "前線の作業台で遠征用のパンを補充",
            0.45,
          );
          if (eligible(back))
            return choose(back, "食料の補充", "収穫済みの小麦を前線へ");
        }
        if (eligible(bread))
          return choose(bread, "食料の補充", "生育待ちの間に遠征分を加工");
      }
      const plot = plots.find((p) => (w.cropAge?.(p) ?? 7) < 7);
      if (plot && !s.locks.includes("use")) {
        const boost = free.bone_meal
          ? feedCrop(plot)
          : (take(["bone_meal"], 3) ??
            (total("bone") ? materials("bone_meal", 1) : undefined));
        if (eligible(boost)) return choose(boost, "食料の補充", "小麦を育てる");
      }
      // Remember a plot the companion actually tended. Its current yield
      // and maturity can only be used after observing the plant on site.
      if (
        !plots.length &&
        // Leaving sight of the field is expected on the way back to a
        // crafting table. Count only unreserved ingredients in the bag.
        !(forage && ((free.wheat ?? 0) >= 3 || free.hay_block)) &&
        now >= this.fieldCheck &&
        !s.locks.includes("dig") &&
        !s.locks.includes("place")
      ) {
        const known = s.jobs.flatMap((j) =>
          j.status === "done" &&
          j.dimension === c.dimension &&
          j.intent.kind === "farm" &&
          j.intent.crop === "wheat"
            ? (j.field?.plots ?? [])
            : [],
        );
        if (s.garden?.dimension === c.dimension) known.push(s.garden.anchor);
        if (known.length) fieldWait = "畑までの安全な経路を再確認";
        for (const soil of known.sort(
          (a, b) => range(c.position, a) - range(c.position, b),
        )) {
          const plant = { ...soil, y: soil.y + 1 };
          const d = range(c.position, plant);
          if (
            d < 5 ||
            // A remembered field can outlive the home landmark. When
            // hungry and injured, bound each walk, not the whole return.
            (d > 56 && !forage) ||
            restricted(plant) ||
            offLimits(soil, zones) ||
            offLimits(plant, zones)
          )
            continue;
          const leg = forage && d > 24;
          if (leg) fieldWait = "畑までの安全な中継地点を再確認";
          const dest = leg
            ? shelterLeg(w, c.position, plant, (q) => restricted(q), "supply")
            : plant;
          if (!dest) continue;
          fieldWait = "畑への移動を再試行するまで待機";
          const visit = {
            ...move(dest, "栽培した畑へ戻って生育を確認", 2),
            visitField: !leg,
          };
          if (eligible(visit))
            return choose(
              { ...visit, visitField: !leg },
              "食料の補充",
              "畑の確認",
            );
        }
      }
    }
    if (forage) {
      const back = chooseRetreat();
      if (back) return back;
    }
    if (afterMealSearch && workEligible(afterMealSearch))
      return choose(afterMealSearch, "不足品の在庫確認");
    // Only after the ordinary tasks have yielded. A stock of one can
    // unblock placement without covering the other layers of a column.
    if (
      !front &&
      understocked &&
      upkeep &&
      !atBase &&
      distantBase &&
      !this.timberTrip &&
      !s.replant &&
      !restricted(distantBase)
    ) {
      // The larger kit is a preparation target, not a reason to reverse
      // an otherwise viable approach. Use a known box along the route.
      const light = take(["torch"], kit.minLight - kit.light);
      if (light?.op?.kind === "open_window" && eligible(light))
        return choose(light, "遠征準備", "通り道で松明を補充");
      if (!supplies(free, false).ready) {
        const back = move(
          distantBase,
          "遠征前に作業場へ戻り食料・照明を補充",
          2,
        );
        if (eligible(back)) return choose(back, "遠征準備");
      } else checks.add("探索", "予備の補充は作業場に立ち寄る際に再評価");
    }
    // Reaching regeneration hunger does not mean the injury has healed.
    // A blind trip now spends the meal and immediately triggers a return.
    const noFoodLead = overworld && weakened && !front && !forage;
    const replan = (iron: boolean) => {
      const home = front?.work ?? distantBase;
      if (!home || !upkeep || s.smelting || s.replant || this.timberTrip)
        return;
      if (range(c.position, home) > 40) {
        const leg = fieldExit(
          s,
          w,
          c,
          home,
          (p) => restricted(p) || reservedSite(s, c.dimension, p),
        );
        if (leg) {
          const back = move(leg, "畑の副作業を終えて陸路で拠点へ戻る", 1);
          if (eligible(back))
            return choose(
              { ...back, alternativeDimension: c.dimension },
              "探索の再開準備",
              "畑から帰宅",
            );
        }
        return;
      }
      const held = free.dirt ?? 0;
      const target = Math.min(
        12,
        s.repairs.filter(
          (r) =>
            r.dimension === c.dimension &&
            r.item === "dirt" &&
            range(r.position, home) <= 40 &&
            !reservedSite(s, c.dimension, r.position) &&
            !restricted(r.position) &&
            w.block(r.position) === "air",
        ).length,
      );
      const cooling = this.prospect.localWork(now, c.dimension);
      const substitute = (step: Action, reason: string) =>
        choose(
          { ...step, alternativeDimension: c.dimension },
          "生活作業を再計画",
          reason,
        );
      if (
        (held > 0 || cooling) &&
        held < target &&
        !s.locks.includes("place")
      ) {
        checks.add(
          "再計画",
          "補修用の土 " + String(held) + " / " + String(target) + " 個",
        );
        const loose = drop(["dirt"], true);
        if (eligible(loose)) return substitute(loose, "補修材の回収");
        if (!s.locks.includes("open_window")) {
          const stock = take(["dirt"], target - held);
          if (workEligible(stock))
            return substitute(stock, "不足分を収納から補充");
        }
        if (!available.dirt) {
          const soil = bank(40, true);
          if (soil) return substitute(soil, "補修材の不足分を先に確保");
        }
      }
      // Switching direction does not make a blind trip a meal. A visible
      // crop, a remembered food source or a return leg is handled separately.
      if (!cooling || s.locks.includes("move_to")) return;
      const localSearch = noFoodLead ? workEligible : eligible;
      const light =
        (free.torch ?? 0) > 4 &&
        !s.locks.includes("place") &&
        !!w.blockLight &&
        !!w.visibleFloor;
      const blocked = (q: Point) =>
        restricted(q) || reservedSite(s, c.dimension, q);
      if (light && s.repairs.length) {
        const step = lightStep(
          s,
          w,
          c,
          (q) =>
            blocked(q) || this.recentTorches.some((t) => torchReaches(w, t, q)),
          localSearch,
          false,
        );
        if (
          step &&
          step.op?.kind === "move_to" &&
          surfaceRoutes(w, c.position, blocked, 12)(step.lighting)
        )
          return substitute(step, "修繕待ちに暗所へ接近");
      }
      if (
        restock &&
        iron &&
        !hungry &&
        (free.stick ?? 0) < 4 &&
        (free.stone_pickaxe ?? 0) < 2 &&
        !s.locks.includes("dig") &&
        this.prospect.resumeAt - now > 85000
      ) {
        const planks = Object.keys(choices).find(
          (k) => k.endsWith("_planks") && total(k) >= 2,
        );
        const prep = planks
          ? materials("stick", 4)
          : wood.length
            ? materials("oak_planks", 2)
            : (drop(fallenLogs, true) ?? tree(true));
        if (eligible(prep) && !prep.timberWater?.length)
          return substitute(
            prep.timber
              ? { ...prep, spareUntil: this.prospect.resumeAt - 35000 }
              : prep,
            "採掘具の予備に必要な木材を確保",
          );
      }
      if (exp?.alarm && iron && !hungry && exp.until <= now) {
        const retry = this.prospect.reconsider(
          w,
          c,
          home,
          blocked,
          s.prospect,
          localSearch,
          true,
          checks,
          true,
          exp,
          landing,
        );
        if (retry && "stairStart" in retry)
          return substitute(retry, "空振り後に別の岩面へ");
      }
      if (restock && this.prospect.resumeAt - now > 18000) {
        for (const [item, count] of [
          ["stick", 8],
          ["stone_pickaxe", 2],
          ["bread", 8],
        ] as const) {
          if (
            (needMeal && item !== "bread") ||
            (free[item] ?? 0) >= count ||
            (item === "bread" && (free.wheat ?? 0) < 3)
          )
            continue;
          const r = w.recipe(item, free);
          if (
            !r ||
            r.missing ||
            !Object.entries(r.input).every(([k, n]) => (free[k] ?? 0) >= n)
          )
            continue;
          const prep = materials(item, 1);
          if (
            eligible(prep) &&
            (prep.op?.kind === "craft" ||
              (prep.op?.kind === "move_to" &&
                range(c.position, prep.op.position) <= 6 &&
                this.prospect.resumeAt - now > 45000))
          )
            return substitute(prep, "遠征再開までに予備を準備");
        }
      }
      const site = this.prospect.inspect(
        w,
        c,
        home,
        blocked,
        s.prospect,
        iron,
        light,
        localSearch,
        exp,
      );
      if (site) {
        checks.add("再計画", "遠征の休止中に未調査の作業候補を確認");
        return substitute(site, "拠点周辺を現地調査");
      }
      if (!noFoodLead && (iron || hungry)) {
        const restart = (from: Context) =>
          this.prospect.reconsider(
            w,
            from,
            home,
            blocked,
            s.prospect,
            localSearch,
            iron && !hungry,
            checks,
            false,
            exp,
          );
        const fresh = restart(c);
        if (fresh) return substitute(fresh, "経路を再確認して探索再開");
        // The surface flood cannot operate an iron door. Probe from the
        // verified threshold, then replan on the real side after crossing.
        if (
          !front &&
          !indoors &&
          !threatened &&
          !v.self.inWater &&
          fedForWork &&
          !hungry &&
          s.mode === "auto"
        ) {
          const exit = workshopExit(s, w, c);
          if (
            exit &&
            !blocked(exit.outside) &&
            !risk(exit.outside) &&
            w.block(exit.outside) !== "dirt" &&
            workEligible(exit.step) &&
            restart({ ...c, position: exit.outside })
          )
            return substitute(exit.step, "別方面を確認して作業場から出発");
        }
      }
      if (range(c.position, home) > workshopRecheckRadius && !blocked(home)) {
        const back = move(home, "拠点に戻り補給と修繕を再確認", 2.8);
        if (eligible(back)) return substitute(back, "拠点で次の作業を再確認");
      }
      checks.reject("再計画", "安全に追加調査できる地点なし");
    };
    if (!needs.length && !remainingIron && !shearsIron)
      return (
        tendField() ??
        replan(false) ??
        pause(unavailable[0] ?? "現地で着手できる作業なし")
      );
    // Once packed, mining can take priority over the remaining torch order.
    const packed =
      (large ? kit.ready : supplies(free, true).ready) &&
      !!exp?.alarm &&
      !this.timberTrip &&
      !!free.stone_pickaxe &&
      (!!free.stone_sword || tool("sword").some((name) => free[name])) &&
      !s.locks.includes("dig");
    // Finished kit and recipe inputs come before any new mining. Count only
    // durable tiers towards the goal, even if a starter tool is already held.
    upgrades.sort(
      (a, b) =>
        Number(b.item === "iron_pickaxe") - Number(a.item === "iron_pickaxe"),
    );
    const needReplacement =
      exp?.alarm &&
      upkeep &&
      distantBase &&
      range(c.position, distantBase) < 24 &&
      free.stone_pickaxe === 1 &&
      ![...v.self.inventory, v.self.equipment.hand].some(
        (i) =>
          i?.name.endsWith("_pickaxe") &&
          (i.durability ?? 0) > 16 &&
          free[i.name],
      );
    if (needReplacement) {
      const fresh = materials("stone_pickaxe", 1);
      if (eligible(fresh))
        return choose(fresh, "採掘の準備", "摩耗した道具を更新");
    }
    const wantIron = Math.max(
      remainingIron,
      shearsIron,
      upgrades.reduce((sum, x) => sum + x.n, 0) - total("iron_ingot"),
    );
    if (remainingIron)
      checks.add("採鉄", "備蓄まで残り " + String(remainingIron) + " 個");
    if (upgrades.length)
      checks.add(
        "鉄装備",
        "使用可能な鉄 " +
          String(total("iron_ingot")) +
          " / " +
          String(wantIron + total("iron_ingot")) +
          " 個",
        wantIron > 0,
      );
    const iron = (a: Action, ...via: string[]) =>
      choose(
        { ...a, trace: { iron: upgrades, route: a.trace?.route ?? [] } },
        "鉄の確保",
        ...via,
      );
    const pickFirst = upgrades.find((x) => x.item === "iron_pickaxe");
    // Keep iron for the next missing piece whenever mining can continue.
    const hasPick = [...tool("pickaxe"), "stone_pickaxe"].some((name) => {
      if (!free[name]) return false;
      const observed = [...v.self.inventory, v.self.equipment.hand].filter(
        (i) => i?.name === name,
      );
      return !observed.length || observed.some((i) => i?.durability !== 0);
    });
    const reserveArmour = hasPick && missingArmour.length > 0;
    const wearable =
      (!pickFirst || reserveArmour) &&
      missingArmour.find((u) => total("iron_ingot") >= u.n);
    if (wearable && !upgrades.some((u) => u.item === "iron_sword")) {
      const ready = materials(wearable.item, 1);
      if (eligible(ready)) return iron(ready, "防具を製作");
    }
    // A short batch (e.g. two boards for three ingots) must not be
    // exhausted by secondary tools before the next batch can make armour.
    const armourMissing = missingArmour.length > 0;
    const smeltable = raw ? (free[raw] ?? 0) : 0;
    const geared =
      !pickFirst &&
      !upgrades.some((u) => u.item === "iron_sword") &&
      tool("pickaxe").some((i) => free[i]) &&
      tool("sword").some((i) => free[i]);
    // A shield recipe can send us back out for six boards, consuming
    // the fuel for the unfinished armour batch in the process.
    const finishingArmour =
      (geared || reserveArmour) &&
      smeltable > 0 &&
      !s.locks.includes("open_window") &&
      missingArmour.some(
        (u) =>
          total("iron_ingot") < u.n && total("iron_ingot") + smeltable >= u.n,
      );
    // Torch stockpiling can spend the last furnace fuel or start a logging trip.
    if (
      !packed &&
      !finishingArmour &&
      needs.some((n) => n.items[0] === "torch") &&
      (total("charcoal") || total("coal"))
    ) {
      const a = materials("torch", 1);
      if (eligible(a)) return choose(a, "照明を補充");
    }
    for (const { item, n } of upgrades) {
      if (reserveArmour && /_(pickaxe|shovel|axe|hoe)$/u.test(item)) continue;
      if (
        (finishingArmour || (shortBatch && total("iron_ingot") < 4)) &&
        (item === "iron_pickaxe" ||
          item === "shield" ||
          /_(axe|shovel|hoe)$/u.test(item))
      )
        continue;
      if (n > total("iron_ingot")) continue;
      if (
        pickFirst &&
        item !== "iron_pickaxe" &&
        total("iron_ingot") < pickFirst.n &&
        wantIron > 0
      )
        continue;
      const a = materials(item, 1);
      if (eligible(a))
        return choose({ ...a, phase: "鉄装備・" + item + " / " + a.phase });
    }
    if (wantIron > 0 && !s.smelting) {
      if (
        (tripIron || upgrades.length || shearsIron) &&
        (total("iron_block") || total("iron_nugget") >= 9)
      ) {
        const a = materials("iron_ingot", 1);
        if (eligible(a)) return iron(a);
      }
      // A failed pickup can become eligible again several landings later.
      // Only ore in hand (not stock at home) makes this a delivery trip.
      if (delivering) {
        for (const d of v.perception.nearbyDroppedItems?.entities ?? []) {
          if (
            d.droppedItem &&
            rawTypes.includes(d.droppedItem.name) &&
            d.distance <= 24 &&
            d.position.dimension === c.dimension &&
            d.position.y < c.position.y - 1.5
          )
            checks.reject(
              "製錬の帰路",
              this.missedPickups.has(d.id)
                ? "階下の原料・拾得失敗後の逆行を回避"
                : "階下の原料・携行分の持ち帰りを優先",
            );
        }
      }
      // The last burn can leave fewer than a batch. Keep the remaining
      // ore on the workshop floor until departure instead of immediately
      // pursuing the same drop through the floor. Do not limit a new trip.
      const unloading = atWork && foundFurnace && rawTypes.some((n) => free[n]);
      const rawDrop = drop(
        rawTypes.filter((name) => canReceive(carriedSlots, name)),
        delivering,
        (d) => !unloading || d.position.y >= c.position.y - 1.5,
      );
      // A distant drop below the gallery can lead into a flooded shaft.
      // Prefer a productive face when already carrying ore. Keep the
      // pickup as a fallback if there is no more work at this level.
      const remoteDrop =
        onLevel &&
        gathering &&
        free.raw_iron &&
        rawDrop?.op?.kind === "collect_item" &&
        v.perception.nearbyDroppedItems?.entities.some(
          (d) =>
            rawDrop.op?.kind === "collect_item" &&
            d.id === rawDrop.op.entityId &&
            d.position.y < c.position.y - 1.5,
        );
      if (!remoteDrop && eligible(rawDrop)) return iron(rawDrop, "原料を回収");
      const nearby = w.ironSites?.().filter((p) => !restricted(p)) ?? [];
      checks.add("鉄装備", "精錬原料 " + String(smeltable) + " 個", !smeltable);
      const ore =
        breakingOff || !canCarryIron
          ? undefined
          : nearby.find(
              (p) =>
                /^(?:deepslate_)?iron_ore$/u.test(w.block(p) ?? "") &&
                !supportsPlayer(w, c, s, p) &&
                eligible(dig(p, w.block(p) ?? "", "鉄鉱石を採掘")),
            );
      // A short batch strands a player with a pickaxe and no armour.
      if (!ore) checks.reject("鉄装備", "採掘可能な露出鉱石なし");
      const enough =
        raw &&
        total(raw) >=
          Math.min(
            wantIron,
            pickFirst && !reserveArmour
              ? 3
              : finishingArmour
                ? 8 - total("iron_ingot")
                : 8,
          );
      if (ore && (!raw || !enough)) {
        const picks = [
          "netherite_pickaxe",
          "diamond_pickaxe",
          "iron_pickaxe",
          "stone_pickaxe",
        ];
        const pick = picks.find((n) => free[n]);
        if (!pick) {
          const prep =
            take(["stone_pickaxe"], 1) ??
            drop(["stone_pickaxe"]) ??
            materials("stone_pickaxe", 1);
          if (eligible(prep)) return iron(prep, "採掘の準備");
        } else {
          const mine: Step | undefined =
            v.self.equipment.hand?.name === pick
              ? dig(ore, w.block(ore) ?? "", "鉄鉱石を採掘")
              : {
                  phase: "鉄鉱石の採掘準備",
                  op: equipPick(pick),
                };
          if (eligible(mine)) return iron(mine, "鉱石の採掘");
        }
      }
      // A visible ore or an available batch always wins. Sample only at
      // an actual marked stop. One cut only needs one remaining use.
      if (!ore && canProbe) {
        const { pick, readyPick, probe, branch } = continuation ?? planProbe();
        if (
          ((atWork && front) || resumeFromCamp) &&
          exp &&
          distantBase &&
          probe
        ) {
          // A usable refill leg already won above. An unreachable or
          // stale leg must not veto every other confirmed landing.
          for (const p of ironLandings(c, distantBase, exp, now)) {
            if (restricted(p) || protectedWall(s, c.dimension, p)) continue;
            const resume: Walk = {
              ...move(p, "前線から既知の採鉄高度へ復帰", 0.45),
              survey: p,
              returning: false,
              gallery: true,
              alternativeLanding: true,
              resumeFace: true,
              restartFrom: distantBase,
            };
            if (eligible(resume)) return iron(resume, "歩行済みの坑道を再開");
          }
        }
        if (branch && probe) {
          const step: Action =
            branch.kind === "inspect"
              ? {
                  ...move(
                    branch.p,
                    "鉄の探索・見えている岩壁の前で足場を再確認",
                    0.45,
                  ),
                  survey: branch.p,
                  returning: false,
                  inspectFace: true,
                  alternativeLanding: true,
                  stairSteps: branch.steps,
                }
              : branch.kind === "dig"
                ? !readyPick
                  ? {
                      phase: "水平掘進の準備",
                      probe,
                      op: equipPick(probe.pick),
                    }
                  : {
                      phase:
                        "lateral" in branch
                          ? "水平坑道の側壁を試掘"
                          : branch.rock === "torch"
                            ? "坑道の床を補うため松明を外す"
                            : branch.rock === "cobblestone"
                              ? "頭上の丸石を取り除く"
                              : "鉄の探索・通路を確保しながら岩壁を試掘",
                      branch: branch.branch,
                      probe,
                      expectedBlock: branch.rock,
                      op: { kind: "dig", position: branch.p },
                    }
                : branch.kind === "walk" || branch.kind === "bridge"
                  ? {
                      ...move(
                        branch.p,
                        branch.kind === "bridge"
                          ? "水平坑道の床を補い前進"
                          : "水平坑道の新しい面へ前進",
                        0.6,
                      ),
                      branch: branch.branch,
                    }
                  : {
                      phase: "水平坑道の退路を照らす",
                      op: {
                        kind: "place",
                        position: branch.p,
                        item: "torch",
                        face: "up",
                      },
                      branch: branch.branch,
                    };
          if (
            branch.kind === "light" &&
            step.op &&
            this.failures.has(JSON.stringify(step.op))
          ) {
            const walk = {
              ...move(branch.p, "照明の設置を見送り坑道を前進", 0.6),
              branch: branch.branch,
            };
            if (eligible(walk))
              return iron(walk, "設置に失敗した足場で移動を再確認");
          }
          if (eligible(step)) {
            if (branch.kind === "walk") checks.add("照明", branch.evidence);
            if (branch.kind === "inspect")
              return iron(step, "既設階段の別の岩面を確認");
            checks.add("掘進", "水平坑道の岩面と足場を調査");
            return iron(step, "水平に試掘");
          }
        }
        if (onLevel && probe) {
          const tip = nearbyTip(
            w,
            c,
            exp,
            (q) => restricted(q) || protectedWall(s, c.dimension, q),
          );
          if (
            tip &&
            !exp.sites.some(
              (site) =>
                site.key === address("gallery", tip) && site.retry > now,
            )
          ) {
            const rejoin: Walk = {
              ...move(tip, "鉱物回収後に直前の掘進位置へ戻る", 0.45),
              survey: tip,
              returning: false,
              gallery: true,
              resumeFace: true,
              restartFrom: distantBase,
            };
            if (eligible(rejoin)) return iron(rejoin, "掘進位置を復元");
          }
          const p = nearbyWorkface(
            w,
            c,
            exp,
            (q) => restricted(q) || protectedWall(s, c.dimension, q),
            now,
          );
          if (p) {
            const reposition: Walk = {
              ...move(p, "同じ採鉄高度の岩面へ移る", 0.45),
              survey: p,
              returning: false,
              gallery: true,
              resumeFace: true,
              restartFrom: distantBase,
            };
            if (eligible(reposition))
              return iron(reposition, "現在の坑道で掘進を継続");
          }
        }
        const home = surfaceBase(s);
        if (exp?.alarm && home && home.y - c.position.y >= 14)
          checks.reject(
            "掘進",
            !pick
              ? "耐久のある採掘具なし"
              : !branch
                ? "足場・退路・岩面または出発条件を満たさず"
                : "掘進操作または照明の余裕なし",
          );
        const sample =
          pick &&
          !exp?.alarm &&
          this.prospect.sampleWall(
            w,
            c,
            (p) => restricted(p) || protectedWall(s, c.dimension, p),
            checks,
          );
        if (sample && probe) {
          const ready: Action = {
            phase: "鉄の探索・見えている岩壁を試掘",
            probe,
            expectedBlock: sample.rock,
            op: { kind: "dig", position: sample.position },
          };
          const step: Action = readyPick
            ? ready
            : {
                phase: "試掘の準備",
                probe,
                op: equipPick(probe.pick),
              };
          if (eligible(ready) && eligible(step))
            return iron(step, "新しい岩肌を観測");
        }
        if (
          probe &&
          remainingIron &&
          !exp?.galleries?.length &&
          !front &&
          !threatened &&
          !weakened
        ) {
          const cut = this.prospect.grassStep(
            w,
            c,
            (p) => restricted(p) || protectedWall(s, c.dimension, p),
          );
          const hand = v.self.equipment.hand;
          const stairTool =
            cut?.kind === "dig" && oreTier(cut.rock)
              ? fitsOre(cut.rock) &&
                !supportsPlayer(w, c, s, cut.p, treadOverlap) &&
                stairPick(
                  cut.rock,
                  probe.pick,
                  hand?.name,
                  (name) =>
                    !!free[name] &&
                    [hand, ...v.self.inventory].some(
                      (i) =>
                        i?.name === name &&
                        (i.durability ?? 0) >= probe.minimumDurability,
                    ),
                )
              : probe.pick;
          if (cut && stairTool) {
            const openingProbe = { ...probe, pick: stairTool };
            const step: Action =
              cut.kind === "walk"
                ? {
                    ...move(
                      cut.p,
                      cut.rejoin
                        ? "拾得前の段に戻り試掘を再開"
                        : "新しい坑道の階段を下りる",
                      0.45,
                    ),
                    opening: cut.axis,
                  }
                : hand?.name !== stairTool ||
                    (hand.durability ?? 0) < probe.minimumDurability
                  ? {
                      probe: openingProbe,
                      phase: "坑道の開設準備",
                      op: equipPick(stairTool),
                    }
                  : {
                      probe: openingProbe,
                      opening: cut.axis,
                      phase: "地表から階段状に試掘",
                      expectedBlock: cut.rock,
                      op: { kind: "dig", position: cut.p },
                    };
            if (eligible(step))
              return iron(step, "露頭のない地表から掘り下げる");
          }
        }
      }
      if (remoteDrop && eligible(rawDrop)) return iron(rawDrop, "原料を回収");
      // Walking through a fresh cut collects nearby stone naturally.
      // A separate pickup can step off the tunnel axis and end the trip.
      if (
        !raw &&
        !ore &&
        exp?.alarm &&
        (deferStone || exp.result === "新しい岩面")
      ) {
        const pickUp = drop(
          (exp.result === "新しい岩面"
            ? [...Object.keys(stoneReserve), "coal"]
            : ["cobblestone", "coal"]
          ).filter((item) => item !== "cobblestone" || !spareStone),
          true,
        );
        const target =
          pickUp?.op?.kind === "collect_item"
            ? v.perception.nearbyDroppedItems?.entities.find(
                (d) =>
                  pickUp.op?.kind === "collect_item" &&
                  d.id === pickUp.op.entityId,
              )
            : undefined;
        if (
          target &&
          target.distance <= 2.4 &&
          target.position.y >= Math.floor(c.position.y) &&
          galleryFloor(w.block(offset(cell(target.position), 0, -1)) ?? "") &&
          target.position.y <= c.position.y + 1.1 &&
          eligible(pickUp)
        )
          return iron(pickUp, "試掘の落下物を足元で回収");
      }
      const base = surfaceBase(s);
      if (
        !front &&
        (raw || delivering) &&
        !ore &&
        base &&
        base.y - c.position.y >= 8 &&
        !s.locks.includes("move_to")
      ) {
        const mouth = retrace(
          w,
          c,
          exp,
          (q) => restricted(q) || protectedWall(s, c.dimension, q),
        );
        if (mouth) {
          const via: Walk = {
            ...move(mouth, "鉄を持ち水平坑道から階段の踊り場へ戻る", 0.55),
            survey: mouth,
            via: true,
            returning: true,
            retrace: true,
          };
          if (eligible(via)) return iron(via, "取得した鉄を持ち帰る");
        }
        if (range(base, c.position) > 32) {
          const back = this.prospect.returnLeg(
            w,
            c,
            base,
            restricted,
            eligible,
          );
          if (back) return iron(back, "取得した鉄を持ち帰る");
          return pause("製錬の帰路が制限対象または直近に失敗");
        }
      }
      if (raw && !s.locks.includes("open_window")) {
        const count = Math.min(wantIron, free[raw] ?? 0, 8);
        const a = take([raw], count - (free[raw] ?? 0));
        if ((free[raw] ?? 0) < count && eligible(a))
          return iron(a, "製錬の原料");
        if (
          !nearby.some((p) =>
            ["furnace", "blast_furnace"].includes(w.block(p) ?? ""),
          )
        ) {
          const home = returnForWorkshop();
          if (home) return iron(home, "製錬のため帰宅");
        }
        const fuel = [
          "coal",
          "charcoal",
          ...Object.keys(choices).filter((i) => i.endsWith("_planks")),
        ].find((i) => total(i) > 0);
        if (!fuel) {
          const prep = materials("oak_planks", 1);
          if (eligible(prep)) return iron(prep, "製錬の燃料");
        } else {
          const coal = fuel === "coal" || fuel === "charcoal";
          const n = coal
            ? count
            : Math.min(count, Math.floor(total(fuel) * 1.5));
          const units = coal ? 1 : Math.ceil(n / 1.5);
          const missing = units - (free[fuel] ?? 0);
          if (missing > 0) {
            const next = take([fuel], missing);
            if (eligible(next)) return iron(next, "製錬の燃料");
          }
          const furnace = nearby.find(
            (p) =>
              ["furnace", "blast_furnace"].includes(w.block(p) ?? "") &&
              eligible(heat(c, p)),
          );
          if ((free[raw] ?? 0) >= n && missing <= 0) {
            const next = capacity(
              { ore: raw, count: n, fuel, units },
              Math.min(wantIron, smeltable),
            );
            if (next) return iron(next, "製錬", "加工能力を確保");
          }
          if (furnace && (free[raw] ?? 0) >= n && missing <= 0)
            return iron(
              heat(c, furnace, { ore: raw, count: n, fuel, units }),
              "製錬",
            );
          if (
            !nearby.some((p) =>
              ["furnace", "blast_furnace"].includes(w.block(p) ?? ""),
            )
          ) {
            const next = free.furnace
              ? placeStation(c, w, zones, "furnace")
              : materials("furnace", 1);
            if (eligible(next)) return iron(next, "製錬の設備");
          }
        }
      }
    }
    // Once the essential kit is present, start looking for armour
    // materials before embarking on a separate trip for a spare tool.
    // A freshly placed bench is a fixed departure point even before the
    // first chest inspection. Never let the player's moving position be home.
    const initial =
      overworld &&
      !front &&
      !distantBase &&
      !s.relay &&
      !s.smelting &&
      !stores.base() &&
      (!!free.wooden_pickaxe || hasPick);
    const table = initial
      ? w
          .craftingTables?.()
          .find(
            (p) =>
              range(c.position, p) <= 10 &&
              !closed(p) &&
              w.block(p) === "crafting_table",
          )
      : undefined;
    const firstStore = table
      ? w.baseChests?.().find((p) => !closed(p))
      : undefined;
    const prospect = (): Walk | undefined => {
      const leg = this.prospect.plan(
        w,
        c,
        front
          ? distantBase
          : (stores.base() ?? distantBase ?? firstStore ?? table),
        (p) => restricted(p),
        s.prospect,
        checks,
        wantIron > 0 &&
          (!shortOnFood || fedForWork) &&
          !smeltable &&
          [...tool("pickaxe"), "stone_pickaxe"].some((name) => free[name]),
        exp,
        landing,
        front ? undefined : eligible,
      );
      if (leg && !leg.returning && noFoodLead && !workEligible(leg)) return;
      if (front && leg?.returning && !leg.retrace) {
        if (atWork) return;
        const stay: Walk = {
          ...move(front.work, "前線で次の採掘を準備", 0.45),
          survey: front.work,
          gallery: true,
          relayEntry: front.entry,
          returning: false,
        };
        if (eligible(stay)) return stay;
        return;
      }
      if (
        !shelter ||
        !leg?.returning ||
        leg.retrace ||
        wantIron <= 0 ||
        smeltable ||
        !canProbe ||
        (free.torch ?? 0) <= 4 ||
        ![...tool("pickaxe"), "stone_pickaxe"].some((k) => free[k])
      )
        return leg;
      return workshopReturn() ?? leg;
    };
    if (
      (geared || packed || (shearsIron > 0 && hasPick)) &&
      (armourMissing || remainingIron > 0 || shearsIron > 0) &&
      wantIron > 0 &&
      !smeltable &&
      !s.smelting &&
      !s.locks.includes("move_to") &&
      !hungry &&
      !seedDemand &&
      !expanding
    ) {
      const step = prospect();
      if (eligible(step)) {
        if (packed && needsBatch)
          checks.add("照明", "携行分を確保済み ・ 備蓄の増産は帰宅後に継続");
        return iron(
          step,
          shearsIron
            ? "寝床用のハサミの材料を探索"
            : armourMissing
              ? "防具の材料を探索"
              : "生活用の鉄を備蓄",
        );
      }
      if (packed && this.prospect.localWork(now, c.dimension)) {
        const retry = replan(true);
        if (retry) return retry;
      }
    }
    if (
      table &&
      !firstStore &&
      !s.chests.length &&
      !s.locks.includes("place") &&
      !s.locks.includes("open_window")
    ) {
      const place = (position: Point): Step => ({
        phase: "作業台の隣に最初のチェストを設置",
        op: { kind: "place", item: "chest", position, face: "up" },
        expectedBlock: "air",
      });
      const site = firstChestSite(
        s,
        w,
        c,
        table,
        (p) => !keepsExit(w, c.position, p) || !eligible(place(p)),
      );
      if (site) {
        if (free.chest)
          return choose(
            { ...place(site), firstTable: table },
            "最初の拠点を整備",
          );
        // Only spend materials already in hand. A missing ingredient
        // must not send us away from the bench to start another wood trip.
        if (
          !s.locks.includes("craft") &&
          (w.recipe("chest", free)?.missing === 0 ||
            wood.some(
              (log) =>
                4 * (free[log] ?? 0) +
                  (free[log.replace(/_log$/u, "_planks")] ?? 0) >=
                8,
            ))
        ) {
          const ready = materials("chest", 1);
          if (
            eligible(ready) &&
            (ready.op?.kind === "craft" || ready.op?.kind === "move_to")
          )
            return choose(ready, "最初の拠点を整備");
        }
      }
    }
    let missingFurnace = false;
    for (const { items } of needs) {
      let craft: string[] = [];
      if (items === food) {
        if (
          total("wheat") >= 3 ||
          total("hay_block") ||
          sources.some((p) => w.block(p) === "hay_block")
        )
          craft = ["bread"];
        else {
          const wheat = drop(["wheat", "hay_block"]);
          if (eligible(wheat)) return choose(wheat, "食料の補充", "パンの材料");
          const berries = gatherBerries();
          if (berries) return choose(berries, "食料の補充");
        }
      } else if (s.smelting) {
        continue;
      } else if (items[0] === "torch") {
        if (!total("charcoal") && !total("coal")) {
          const log = wood[0];
          const planks = Object.keys(choices).find(
            (k) => k.endsWith("_planks") && total(k) > 0,
          );
          const units = Math.min(batchWork ? 6 : 2, log ? total(log) : 0);
          const a =
            log && !free[log]
              ? take([log], units)
              : planks && !free[planks]
                ? take([planks], 2)
                : !planks && log
                  ? materials(log.replace(/_log$/u, "_planks"), 1)
                  : !log
                    ? tree()
                    : undefined;
          if (eligible(a)) return choose(a, "照明を補充", "木炭の材料");
          if (
            log &&
            planks &&
            free[log] &&
            free[planks] &&
            (free[log] >= processingMinimum || (free.torch ?? 0) < 8)
          ) {
            const count = Math.min(
              batchWork ? 6 : 2,
              free[log],
              Math.floor(free[planks] * 1.5),
            );
            const site = w
              .ironSites?.()
              .find(
                (p) =>
                  w.block(p) === "furnace" &&
                  !restricted(p) &&
                  eligible(heat(c, p)),
              );
            const fire = site
              ? heat(c, site, {
                  ore: log,
                  count,
                  fuel: planks,
                  units: Math.ceil(count / 1.5),
                })
              : free.furnace
                ? placeStation(c, w, zones, "furnace")
                : materials("furnace", 1);
            if (eligible(fire)) return choose(fire, "照明を補充", "木炭の準備");
            missingFurnace = !site && !free.furnace;
          }
        }
      } else {
        const tier = items.find((i) => i.startsWith("iron_"));
        if (!tier) continue;
        const part = tier.slice(5);
        if (!["pickaxe", "sword", "axe", "shovel", "hoe"].includes(part))
          continue;
        const stone = "stone_" + part,
          wooden = "wooden_" + part;
        if (free[stone] || free[wooden]) continue;
        const starter = take([stone, wooden], 1) ?? drop([stone, wooden]);
        if (eligible(starter)) return choose(starter, "道具の準備");
        if (cobble || stoneSource || naturalStone()) {
          const recipe = w.recipe(stone, {
            ...choices,
            cobblestone: Math.max(1, total("cobblestone")),
          });
          if (
            recipe &&
            Object.entries(recipe.input).every(
              ([k, n]) =>
                k === "stick" ||
                total(k) >= n ||
                stoneSource ||
                !!naturalStone(),
            )
          ) {
            if (!cobble) choices.cobblestone = 1;
            craft.push(stone);
          }
        }
        craft.push(wooden);
      }
      for (const name of craft) {
        const a = materials(name, 1);
        if (eligible(a))
          return choose(
            { ...a, phase: "準備・" + name + " / " + a.phase },
            items === food ? "食料の補充" : "必需品の準備",
          );
      }
    }
    // Chained gathering trips can move beyond the furnace and storage
    // searches. A bed is a landmark, never proof that a furnace exists.
    if (missingFurnace && !s.smelting && !s.locks.includes("open_window")) {
      const home = returnForWorkshop();
      if (home) return choose(home, "照明を補充", "木炭の準備");
    }
    // A failed return does not start the ordinary exploration cooldown.
    // Try an accessible entrance or local materials before another leg
    // towards a position under the workshop. Preserve pending repairs.
    if (
      overworld &&
      !front &&
      !indoors &&
      !threatened &&
      fedForWork &&
      !v.self.inWater &&
      !s.smelting &&
      !s.replant &&
      distantBase &&
      range(c.position, distantBase) <= workshopRecheckRadius &&
      c.position.y >= distantBase.y - 7 &&
      exp?.alarm
    ) {
      const direct = move(distantBase, "拠点への帰路").op;
      if (
        direct &&
        (this.prospect.returningToBase || workRetry(s, w, c, direct, now))
      ) {
        const entry = workshopAccess(s, w, c, direct);
        if (eligible(entry)) return choose(entry, "帰路の再選択");
        if (supplyTurn || atOre) {
          const ready = patch() ?? prepareRepair();
          if (ready) return ready;
        }
        if (
          !s.locks.includes("dig") &&
          !Object.keys(free).some((k) => free[k] && /_(log|planks)$/u.test(k))
        ) {
          const log = drop(fallenLogs, true) ?? tree(false, true);
          if (
            eligible(log) &&
            (!log.timber || !reservedSite(s, c.dimension, log.timber))
          )
            return choose(
              log,
              "生活作業を再計画",
              "帰路の停滞中に現地の原木を確保",
            );
        }
      }
    }
    if (
      !s.smelting &&
      !s.locks.includes("move_to") &&
      (wantIron > 0 || needs.some((n) => n.items === food))
    ) {
      const walk = prospect();
      if (
        walk?.returning &&
        !walk.via &&
        !eligible(walk) &&
        c.position.y > walk.survey.y - 8
      ) {
        const via = closerLeg(w, c.position, walk.survey, (q) => restricted(q));
        if (via) {
          const retry = {
            ...walk,
            ...move(via, "帰宅に失敗したため近い中継点から再接近", 1),
            survey: via,
            via: true as const,
          };
          if (eligible(retry)) return choose(retry, "帰路を再選択");
        }
      }
      if (eligible(walk))
        return wantIron > 0
          ? iron(
              walk,
              needs.some((n) => n.items === food)
                ? "食料と鉄の探索"
                : "資源の探索",
            )
          : choose(walk, "食料の探索");
    }
    if (supplyTurn || atOre) {
      const ready = patch() ?? prepareRepair();
      if (ready) return ready;
    }
    const alternative = replan(
      wantIron > 0 &&
        !smeltable &&
        !s.locks.includes("dig") &&
        [...tool("pickaxe"), "stone_pickaxe"].some((name) => free[name]),
    );
    if (alternative) return alternative;
    // A restart or interrupted operation may leave no remembered timber trip.
    if (!front && distantBase && range(c.position, distantBase) > 80) {
      const coast = returnFromCoast(distantBase);
      if (coast) return coast;
    }
    // A blocked direct return can outlive a restart. If the planner has
    // exhausted its alternatives, retry through the door, not the same wall.
    if (
      !front &&
      !indoors &&
      !v.self.inWater &&
      !s.smelting &&
      distantBase &&
      range(c.position, distantBase) <= workshopRecheckRadius
    ) {
      const direct = move(distantBase, "拠点への帰路").op;
      if (
        direct &&
        (this.prospect.returningToBase || workRetry(s, w, c, direct, now))
      ) {
        const entry = workshopAccess(s, w, c, direct);
        if (eligible(entry)) return choose(entry, "帰路の再選択");
      }
    }
    if (fieldWait) checks.reject("食料", fieldWait);
    if (s.smelting) checks.reject("探索", "製錬を優先");
    else if (s.locks.includes("move_to"))
      checks.reject("探索", "移動の禁止設定");
    this.steps = 0;
    return pause(
      weakened
        ? (fieldWait ??
            (c.food >= 18
              ? "体力の回復を優先"
              : "体力回復に必要な食料を再確認"))
        : (unavailable[0] ??
            (this.failures.size
              ? "失敗した操作を除いて再探索"
              : "実行可能な作業を再探索")),
    );
  }
  async run(
    a: Action,
    s: RoomState,
    w: World,
    stores: Stores,
    execute: Execute,
    current: () => boolean,
    settledCraftMiss = () => false,
  ) {
    if (
      !current() ||
      !a.op ||
      !allowed(a.op, s, w.context().dimension) ||
      s.mode !== "auto"
    )
      return;
    if (w.context().health <= 0) return;
    if (a.pair)
      return breed(s, w, stores, a.pair, execute, current, () =>
        availableStock(s, w.context(), w),
      );
    if (a.alternativeDimension) {
      const live = w.context();
      if (
        live.dimension !== a.alternativeDimension ||
        ("stairStart" in a && s.locks.includes("dig")) ||
        ((a.inspection || "restartFrom" in a) &&
          !this.prospect.localWork(Date.now(), live.dimension))
      )
        return;
    }
    this.steps++;
    if ("lighting" in a) this.lightCheck = Date.now() + 4000;
    const op = a.op;
    const before = w.context();
    const stillNeeded = () =>
      miningOrder(s, w, w.context(), Date.now())?.id === a.miningJob;
    if (a.miningJob && !stillNeeded()) return;
    // A delayed inventory update can invalidate the selected recipe.
    if (
      op.kind === "craft" &&
      this.craftCounts.has(a) &&
      this.craftCounts.get(a) !== (before.stock[op.item] ?? 0)
    )
      return;
    if ("road" in a)
      return this.roads.run(
        a,
        s,
        w,
        () => availableStock(s, w.context(), w),
        execute,
        current,
      );
    if ("retrace" in a) {
      const end = retrace(w, before, s.experience, (p) =>
        protectedWall(s, before.dimension, p),
      );
      if (!end || op.kind !== "move_to" || key(end) !== key(cell(op.position)))
        return;
    }
    if (op.kind === "sleep") {
      const bed = w.beds?.().find((b) => key(b.head) === key(op.position));
      if (
        !bed ||
        bed.occupied ||
        !inBedRange(before.position, bed.head) ||
        offLimits(
          bed.foot,
          s.zones.filter((z) => z.dimension === before.dimension),
        )
      )
        return;
    }
    if (a.reopen) {
      const check = repairExit(s, w, before);
      if (
        !check ||
        JSON.stringify(check.op) !== JSON.stringify(op) ||
        check.expectedBlock !== a.expectedBlock ||
        !s.lastSoilRepair
      )
        return;
    }
    if (
      a.workshop &&
      op.kind === "place" &&
      (!availableStock(s, before, w).furnace ||
        !storageFront(s, w, before, op.position, a.workshop) ||
        !keepsExit(w, before.position, op.position) ||
        range(before.position, offset(op.position, 0.5, 0, 0.5)) < 0.81)
    )
      return;
    if (
      a.firstTable &&
      op.kind === "place" &&
      (!availableStock(s, before, w).chest ||
        surfaceBase(s) ||
        w.baseChests?.().length ||
        !keepsExit(w, before.position, op.position) ||
        !firstChestSite(
          s,
          w,
          before,
          a.firstTable,
          (p) => key(p) !== key(op.position),
        ))
    )
      return;
    if (a.extension && op.kind === "place") {
      const free = { ...before.stock };
      for (const j of allocate(s, before, w))
        for (const [id, n] of Object.entries(j.reserved))
          free[id] = Math.max(0, (free[id] ?? 0) - n);
      const anchor = stores.shortage(s, w, before, free);
      if (
        !free.chest ||
        !anchor ||
        key(anchor) !== key(a.extension) ||
        !canStore(s, w, before, op.position) ||
        range(before.position, offset(op.position, 0.5, 0, 0.5)) < 1
      )
        return;
    }
    if ("lighting" in a) {
      const reserved = allocate(s, before, w).reduce(
        (n, j) => n + (j.reserved.torch ?? 0),
        0,
      );
      if (
        (before.stock.torch ?? 0) - reserved <= 4 ||
        !canLight(s, w, before, a.lighting) ||
        this.recentTorches.some((q) => torchReaches(w, q, a.lighting))
      )
        return;
      this.lightCheck = Date.now() + (op.kind === "place" ? 20000 : 1500);
    }
    if (
      "repair" in a &&
      ((op.kind === "place" && !keepsExit(w, before.position, op.position)) ||
        !availableStock(s, before, w)[a.repair.item] ||
        !canPatch(s, w, before, a.repair))
    )
      return;
    if (
      "garden" in a &&
      (!canCultivate(s, w, before, a.garden, a.firstField) ||
        (availableStock(s, before, w).wheat_seeds ?? 0) <
          (a.firstField ? 1 : 2) ||
        (op.kind === "use" && w.block(a.garden) !== a.expectedBlock))
    )
      return;
    let confirmDig: (() => boolean) | undefined;
    const stump = a.stump;
    if (stump) {
      const valid = () => {
        const live = w.context();
        return (
          current() &&
          s.mode === "auto" &&
          s.stumps?.includes(stump) === true &&
          !s.locks.includes("place") &&
          allowed(op, s, live.dimension) &&
          canPlant(s, w, live, stump)
        );
      };
      if (op.kind === "place" || op.kind === "move_to") {
        const ready = () => {
          const live = w.context();
          return (
            valid() &&
            !!availableStock(s, live, w)[stump.sapling] &&
            JSON.stringify(plantStep(s, w, live, stump, op.position)?.op) ===
              JSON.stringify(op)
          );
        };
        if (!ready()) return;
        if (op.kind === "place") confirmDig = ready;
        else stump.steppedAside = true;
      } else if (op.kind === "collect_item" && !stump.collected && valid())
        stump.collected = true;
      else return;
    }
    if (a.restoreButton) {
      const sameAction = () => {
        const live = w.context();
        if (
          !current() ||
          live.dimension !== before.dimension ||
          !allowed(op, s, live.dimension)
        )
          return false;
        const action = workshopButton(s, w, live, availableStock(s, live, w));
        return JSON.stringify(action?.op) === JSON.stringify(op);
      };
      if (!sameAction()) return;
      if (op.kind === "place") confirmDig = sameAction;
    }
    if (a.hutStep) {
      const task = a.hutStep;
      const valid = () => {
        const live = w.context();
        if (
          !current() ||
          s.mode !== "auto" ||
          live.dimension !== task.hut.dimension ||
          !allowed(op, s, live.dimension)
        )
          return false;
        const next = fieldHut(
          s,
          w,
          live,
          availableStock(s, live, w),
          !!task.closed && key(cell(live.position)) === key(task.hut.inside),
          true,
        );
        return (
          !!next &&
          next !== "wait" &&
          JSON.stringify(next.op) === JSON.stringify(op)
        );
      };
      if (op.kind === "place" || op.kind === "dig") confirmDig = valid;
      if (op.kind !== "move_to" && !valid()) return;
    }
    if (a.grove) {
      const site = a.grove;
      const valid = () =>
        current() &&
        s.mode === "auto" &&
        s.forest === site &&
        forestValid(s, w, w.context(), site) &&
        allowed(op, s, site.dimension);
      if (!valid()) return;
      if (op.kind === "place") {
        confirmDig = () =>
          valid() &&
          w.block(op.position) === "air" &&
          !!availableStock(s, w.context(), w)[op.item] &&
          keepsExit(w, w.context().position, op.position);
        if (!confirmDig()) return;
      }
    }
    if (a.bedding && op.kind === "place" && op.item === "crafting_table") {
      confirmDig = () => {
        const live = w.context(),
          home = s.landmarks?.home;
        return (
          !!home &&
          current() &&
          s.mode === "auto" &&
          live.dimension === before.dimension &&
          !s.locks.includes("use") &&
          allowed(op, s, live.dimension) &&
          !hasBed(s, w, home) &&
          !!availableStock(s, live, w).crafting_table &&
          !w.craftingTables?.().some(
            (p) =>
              range(p, home) < 16 &&
              !offLimits(
                p,
                s.zones.filter((z) => z.dimension === live.dimension),
              ),
          ) &&
          !!tableSpace(s, w, live, op.position)
        );
      };
      if (!confirmDig()) return;
    }
    if (a.bedHead && op.kind === "place") {
      const head = a.bedHead;
      confirmDig = () => {
        const live = w.context(),
          home = s.landmarks?.home;
        if (
          !home ||
          !current() ||
          s.mode !== "auto" ||
          live.dimension !== before.dimension ||
          s.locks.includes("use") ||
          !allowed(op, s, live.dimension) ||
          hasBed(s, w, home)
        )
          return false;
        const other = bedHead(s, w, live, op.position);
        return !!other && key(other) === key(head);
      };
      if (!confirmDig()) return;
    }
    if (a.shear && op.kind === "use" && op.target.kind === "entity") {
      const { uuid, item } = a.shear,
        id = op.target.entityId;
      confirmDig = () =>
        current() &&
        s.mode === "auto" &&
        w.context().dimension === before.dimension &&
        allowed(op, s, before.dimension) &&
        shearable(
          w,
          s.zones.filter((z) => z.dimension === before.dimension),
          item,
        ).some((e) => e.id === id && e.uuid === uuid && e.close);
      if (!confirmDig()) return;
    }
    if (a.exitGuard) {
      if (!a.exitGuard()) return;
      if (op.kind === "dig" || op.kind === "place")
        confirmDig = () => current() && s.mode === "auto" && !!a.exitGuard?.();
    }
    // Recheck the footprint and return floor after approaching the ore.
    // New stairs use verifyOpening or verifyBranch below, including at dig time.
    if (
      op.kind === "dig" &&
      !(a.probe && (a.branch || a.opening)) &&
      oreTier(a.expectedBlock ?? "") > 0
    ) {
      confirmDig = () =>
        current() &&
        s.mode === "auto" &&
        w.context().dimension === before.dimension &&
        allowed(op, s, before.dimension) &&
        !supportsPlayer(w, w.context(), s, op.position) &&
        w.block(op.position) === a.expectedBlock;
      if (!confirmDig()) return;
    }
    if ("relayEntry" in a && s.relay && relayDisrupted(w, s.relay)) return;
    if (a.relay) {
      if (!a.relayGuard?.() || (s.relay && s.relay !== a.relay)) return;
      const free = { ...before.stock };
      for (const j of allocate(s, before, w))
        for (const [k, n] of Object.entries(j.reserved))
          free[k] = Math.max(0, (free[k] ?? 0) - n);
      if (op.kind === "place" && !free[op.item]) return;
      if (op.kind === "craft") {
        const recipe = w.recipe(op.item, free);
        if (
          !recipe ||
          recipe.missing ||
          Object.entries(recipe.input).some(([k, n]) => (free[k] ?? 0) < n)
        )
          return;
      }
      if (op.kind === "dig")
        confirmDig = () =>
          !!(
            current() &&
            s.mode === "auto" &&
            a.relayGuard?.() &&
            w.block(op.position) === a.expectedBlock &&
            w.visibleFloor?.(offset(op.position))
          );
    }
    const verifyOpening = () => {
      const live = w.context();
      if (
        !a.opening ||
        !current() ||
        live.dimension !== before.dimension ||
        s.mode !== "auto" ||
        s.locks.includes("dig") ||
        s.locks.includes("move_to") ||
        !allowed(op, s, live.dimension)
      )
        return false;
      const cut = this.prospect.grassStep(w, live, (p) =>
        protectedWall(s, live.dimension, p),
      );
      return (
        !!cut &&
        "position" in op &&
        key(cut.p) === key(cell(op.position)) &&
        ((cut.kind === "walk" && op.kind === "move_to") ||
          (cut.kind === "dig" &&
            op.kind === "dig" &&
            cut.rock === a.expectedBlock &&
            (!oreTier(cut.rock) ||
              (!!a.probe &&
                (harvestPicks[a.probe.pick] ?? 0) >= oreTier(cut.rock) &&
                !supportsPlayer(w, live, s, op.position, treadOverlap)))))
      );
    };
    if (a.opening && !verifyOpening()) return;
    const verifyBranch = () => {
      const live = w.context(),
        exp = s.experience;
      const next =
        exp &&
        this.prospect.branchStep(
          w,
          live,
          (p) =>
            protectedWall(s, live.dimension, p) ||
            offLimits(
              p,
              s.zones.filter((z) => z.dimension === live.dimension),
            ),
          exp,
          undefined,
          op.kind === "place",
          (op.kind === "move_to" || op.kind === "dig") &&
            canBridge(s, availableStock(s, live, w)),
        );
      return (
        next &&
        "position" in op &&
        key(next.p) === key(cell(op.position)) &&
        ((next.kind === "inspect" &&
          "inspectFace" in a &&
          op.kind === "move_to") ||
          ((next.kind === "walk" || next.kind === "bridge") &&
            !!a.branch &&
            op.kind === "move_to") ||
          (next.kind === "light" &&
            op.kind === "place" &&
            (live.stock.torch ?? 0) -
              allocate(s, live, w).reduce(
                (n, r) => n + (r.reserved.torch ?? 0),
                0,
              ) >
              0) ||
          (next.kind === "dig" &&
            op.kind === "dig" &&
            next.rock === a.expectedBlock))
      );
    };
    if ((!!a.branch || "inspectFace" in a) && !verifyBranch()) return;
    if (a.probe && op.kind === "dig") {
      const { pick, dimension } = a.probe;
      confirmDig = () => {
        const fresh = w.context();
        if (
          !current() ||
          fresh.dimension !== dimension ||
          s.mode !== "auto" ||
          s.locks.includes("move_to") ||
          s.locks.includes("open_window") ||
          !allowed(op, s, dimension) ||
          !fresh.stock[pick]
        )
          return false;
        if (a.opening) return verifyOpening();
        if (a.branch) return !!verifyBranch();
        const sample = this.prospect.sampleWall(w, fresh, (p) =>
          protectedWall(s, dimension, p),
        );
        return (
          !!sample &&
          key(sample.position) === key(op.position) &&
          sample.rock === a.expectedBlock
        );
      };
      if (!confirmDig()) return;
    }
    if (a.bank && a.expectedBlock === "sand" && op.kind === "dig") {
      // The runtime awaits a look before digging. Check current terrain
      // again at the final Body callback, not just at dispatch.
      confirmDig = () => {
        const fresh = w.context();
        return (
          current() &&
          s.mode === "auto" &&
          fresh.dimension === before.dimension &&
          allowed(op, s, fresh.dimension) &&
          drySandEdge(
            w,
            fresh.position,
            op.position,
            (q) =>
              reservedSite(s, fresh.dimension, q) ||
              s.repairs.some(
                (r) =>
                  r.dimension === fresh.dimension && range(r.position, q) < 4,
              ),
          ) &&
          w.visibleFloor?.(offset(op.position)) === true
        );
      };
      if (!confirmDig()) return;
    }
    const stem = a.harvest;
    if (stem && op.kind === "dig") {
      confirmDig = () =>
        current() &&
        s.mode === "auto" &&
        w.context().dimension === stem.dimension &&
        allowed(op, s, stem.dimension) &&
        !protectedHarvest(s, w, stem, op.position) &&
        w.block(op.position) === a.expectedBlock;
      if (!confirmDig()) return;
    }
    const stamp = JSON.stringify([op, before.stock, key(before.position)]);
    // The failure deadline already defers selection. A fresh route can
    // open without any change to our position or inventory.
    const retry =
      (op.kind === "move_to" && Date.now() >= this.repeatUntil) ||
      // A completed batch may be behind a newly opened aisle, even when
      // several earlier opens failed from the exact same position.
      (op.kind === "open_window" &&
        "furnace" in a &&
        s.smelting &&
        key(s.smelting.position) === key(a.furnace) &&
        !this.failures.has(JSON.stringify(op)));
    this.repeats = this.previous === stamp && !retry ? this.repeats + 1 : 0;
    this.previous = stamp;
    if (op.kind === "move_to" && !this.repeats)
      this.repeatUntil = Date.now() + failureRetryMs;
    const trip = a.maintenance;
    if (
      trip &&
      op.kind === "move_to" &&
      (this.repeats >= 3 ||
        !(await this.roads.interrupt(
          trip,
          op,
          s,
          w,
          () => availableStock(s, w.context(), w),
          execute,
          current,
        )))
    )
      return;
    if (
      a.miningJob &&
      op.kind === "place" &&
      a.expectedBlock === "water" &&
      (!current() ||
        !stillNeeded() ||
        w.block(op.position) !== "water" ||
        !allowed(op, s, before.dimension) ||
        protectedWall(s, before.dimension, op.position))
    )
      return;
    if (a.miningJob && op.kind === "dig") {
      const guard = confirmDig;
      confirmDig = () =>
        current() &&
        stillNeeded() &&
        (!guard || guard()) &&
        allowed(op, s, before.dimension) &&
        !supportsPlayer(w, w.context(), s, op.position) &&
        !protectedWall(s, before.dimension, op.position) &&
        w.block(op.position) === a.expectedBlock;
      if (!confirmDig()) return;
    }
    if ("furnace" in a && !a.inspect) this.bank.forget(before, a.furnace);
    let ok =
      this.repeats < 3 &&
      ("furnace" in a
        ? await smelt(s, w, a, execute, current, () =>
            availableStock(s, w.context(), w),
          )
        : "storage" in a
          ? await stores.run(s, w, a, execute, current)
          : await execute(
              op,
              a.phase,
              a.expectedBlock,
              confirmDig,
              a.timberWater,
            ).then((v) => !!v && (op.kind !== "sleep" || v.self.sleeping)));
    if (!current()) return;
    if (stump && op.kind === "place") {
      ok =
        ok &&
        w.context().dimension === stump.dimension &&
        w.block(op.position) === op.item &&
        (w.context().stock[op.item] ?? 0) < (before.stock[op.item] ?? 0);
      // One placement attempt per cut. A failure must release the next job.
      s.stumps = s.stumps?.filter((t) => t !== stump);
    }
    if (a.hutStep) {
      const { hut, closed } = a.hutStep;
      if (op.kind === "place")
        ok =
          ok &&
          w.block(op.position) === op.item &&
          (!op.item.endsWith("_door") || w.hutDoor?.(hut.door)?.open === false);
      if (closed) ok = ok && w.hutDoor?.(hut.door)?.open === false;
      if (op.kind === "move_to")
        ok = ok && key(cell(w.context().position)) === key(cell(op.position));
    }
    if ((a.grove || a.restoreButton) && op.kind === "place")
      ok = ok && w.block(op.position) === op.item;
    if (a.bedding && op.kind === "craft" && op.item.endsWith("_bed")) {
      // Allow one fresh stance after a miss, then release other work if the
      // server is refusing the same recipe from both sides of the table.
      if (!ok && Date.now() < this.bedCraftRetry)
        this.bedCraftPause = Date.now() + failureRetryMs;
      this.bedCraftRetry = ok ? 0 : Date.now() + failureRetryMs;
    }
    if (ok && a.bank && a.expectedBlock !== "sand") {
      const p = a.bank;
      if (op.kind === "move_to")
        this.soilVisits.push({
          p,
          dimension: before.dimension,
          until: Date.now() + 60000,
        });
      if (op.kind === "dig" && w.block(p) !== a.expectedBlock)
        this.soilVisits = this.soilVisits.filter(
          (b) => b.dimension !== before.dimension || range(b.p, p) >= 3,
        );
    }
    if (ok && a.shear) this.after = Date.now() + 450;
    if (ok && a.bedHead && op.kind === "place") {
      const head = a.bedHead;
      ok = !!w
        .beds?.()
        .some(
          (b) => key(b.head) === key(head) && key(b.foot) === key(op.position),
        );
    }
    const order =
      a.miningJob &&
      s.jobs.find(
        (j) =>
          j.id === a.miningJob && j.sourcingDiamond && j.status !== "cancelled",
      );
    if (
      order &&
      order.dimension === before.dimension &&
      ok &&
      op.kind === "dig" &&
      w.context().dimension === before.dimension &&
      ["air", "cave_air"].includes(w.block(op.position) ?? "")
    ) {
      order.miningFace = { stance: standingCell(w, before.position) };
    }
    if (order && a.resumeCut && op.kind === "move_to") {
      const live = w.context();
      // Still travelling. Do not cool down this destination.
      if (this.diamondSearch.continueDescent(order, s, before, live))
        return false;
      ok =
        ok &&
        live.dimension === before.dimension &&
        key(cell(live.position)) === key(cell(op.position));
    }
    // A failed approach only cools down that destination. Do not defer
    // all field checks until we have actually reached the observation point.
    if (a.visitField && op.kind === "move_to") {
      const live = w.context();
      ok =
        ok &&
        live.dimension === before.dimension &&
        range(cell(live.position), cell(op.position)) <= op.range;
      if (ok) this.fieldCheck = Date.now() + 180000;
    }
    if (trip && op.kind === "move_to") {
      const live = w.context();
      ok =
        ok &&
        live.dimension === before.dimension &&
        range(cell(live.position), cell(trip.goal.position)) <= trip.goal.range;
      trip.report.result = ok ? "arrived" : "missed";
    }
    if ((a.exitGuard || a.miningJob) && op.kind === "place")
      ok = ok && w.block(op.position) === op.item;
    if (a.relay && ok) {
      const r = a.relay;
      if (op.kind === "place" && op.item === "furnace") {
        ok = w.block(op.position) === "furnace";
        if (ok) r.furnace = op.position;
      } else if (
        op.kind === "place" &&
        (op.item === "chest" || op.item === "crafting_table")
      ) {
        ok = w.block(r[op.item]) === op.item;
        if (ok && !r.placed.includes(op.item)) r.placed.push(op.item);
      } else if (op.kind === "dig")
        ok = ["air", "cave_air"].includes(w.block(op.position) ?? "");
      else if (op.kind === "craft")
        ok = (w.context().stock[op.item] ?? 0) > (before.stock[op.item] ?? 0);
      if (op.kind === "move_to") {
        const end = cell(w.context().position);
        ok = key(end) === key(cell(op.position));
        if (ok && s.experience?.depart) {
          r.detour = s.experience.depart;
          const staying = "relayEntry" in a && a.relayEntry;
          r.returning = !staying && key(end) === key(r.work);
          if (staying) {
            r.stay = {
              depart: s.experience.depart,
              probes: s.experience.probes,
            };
            delete r.lastVisit;
          }
          if (r.returning)
            s.experience.passage = {
              origin: r.entry,
              dx: Math.sign(end.x - r.entry.x),
              dz: Math.sign(end.z - r.entry.z),
              at: Date.now(),
            };
        }
      }
      if (ok && r.placed.length) {
        if (op.kind === "open_window") {
          const stock = stores.cacheAt(r.chest, before.dimension);
          if (stock) r.cache = { at: Date.now(), stock: { ...stock } };
        }
        if (
          op.kind === "open_window" &&
          r.placed.length === 2 &&
          r.lastVisit !== s.experience?.depart
        ) {
          r.visits++;
          r.lastVisit = s.experience?.depart ?? Date.now();
        }
        s.relay = r;
      }
    }
    if (
      ok &&
      stem?.dimension === before.dimension &&
      w.context().dimension === before.dimension
    ) {
      if (afterTreeStep(w, stem, op))
        rememberStump(s, stem.dimension, stem.root, stem.log);
      // A failed sightline is no longer evidence after a real displacement
      // or removal of an occluder. Keep all unrelated retry deadlines.
      if (
        (op.kind === "move_to" &&
          range(before.position, w.context().position) > 0.25) ||
        (op.kind === "dig" && w.block(op.position) === "air")
      )
        for (const position of stem.logs)
          this.failures.delete(JSON.stringify({ kind: "dig", position }));
      if (op.kind === "dig" && w.block(op.position) === "air") {
        this.trunk = stem;
        this.lastLog =
          !stem.logs.length &&
          a.expectedBlock === stem.log &&
          op.position.x === stem.root.x &&
          op.position.z === stem.root.z
            ? {
                tree: stem,
                held: before.stock[stem.log] ?? 0,
                until: Date.now() + 2500,
              }
            : undefined;
      }
    }
    if (ok && w.context().dimension === before.dimension) {
      const after = w.context().stock;
      if (op.kind === "craft" && op.item === "torch")
        account(s, "made", before.stock, after, op.count, Date.now());
      if (op.kind === "place" && op.item === "torch" && remaining(s)) {
        await this.countTorch(s, w, before, op.position, current);
        if (!current()) return;
      }
      if (
        op.kind === "open_window" &&
        "storage" in a &&
        a.take?.item === "torch"
      )
        account(
          s,
          a.relay ? "returned" : "withdrawn",
          before.stock,
          after,
          a.take.count,
          Date.now(),
        );
    }
    if (ok && !("bed" in a))
      this.sorting = a.sortingAt
        ? { site: a.sortingAt, until: Date.now() + 60000 }
        : undefined;
    if (ok && a.relay && a.deposit?.item === "torch")
      account(
        s,
        "deposited",
        before.stock,
        w.context().stock,
        a.deposit.count,
        Date.now(),
      );
    // An immediate retreat means the trip did not reach its purpose.
    // Defer only that walk. Opening from within reach remains possible.
    const approach = this.arrival;
    if (
      approach?.dimension === before.dimension &&
      approach.until > Date.now() &&
      op.kind === "move_to" &&
      wading(w, cell(before.position)) &&
      range(before.position, approach.at) <= storageReach &&
      range(w.context().position, approach.at) > storageReach
    )
      this.failures.set(approach.move, Date.now() + failureRetryMs);
    this.arrival =
      ok && op.kind === "move_to" && "storage" in a
        ? {
            at: a.storage.position,
            dimension: before.dimension,
            until: Date.now() + 15000,
            move: JSON.stringify(op),
            ...(a.take
              ? { take: { ...a.take, held: before.stock[a.take.item] ?? 0 } }
              : {}),
          }
        : undefined;
    if (a.probe && op.kind === "dig") {
      ok = ok && ["air", "cave_air"].includes(w.block(op.position) ?? "");
      // The runtime checked the pick in hand just before this cut. Its
      // earlier equip miss must not block a spare after the last use.
      if (ok) this.failures.delete(JSON.stringify(equipPick(a.probe.pick)));
      if (!a.branch && !a.opening) this.prospect.recordSample(ok);
    }
    if (a.swim && op.kind === "move_to") {
      const fresh = w.context();
      if (
        !ok ||
        fresh.dimension !== before.dimension ||
        range(fresh.position, a.swim) > 1.6 ||
        range(fresh.position, before.position) < 0.45
      )
        ok = false;
      else
        this.swimming = {
          p: a.swim,
          dimension: fresh.dimension,
          until: Date.now() + 30000,
        };
    }
    if (a.passage && op.kind === "move_to") {
      const fresh = w.context();
      this.passage =
        ok &&
        fresh.dimension === before.dimension &&
        range(fresh.position, op.position) < 1.6
          ? {
              line: a.passage,
              last: fresh.position,
              until: Date.now() + 20000,
              dimension: fresh.dimension,
            }
          : undefined;
    }
    if (a.shore && op.kind === "move_to") {
      const after = w.context();
      if (
        ok &&
        after.dimension === before.dimension &&
        range(after.position, a.shore) < 2
      )
        this.shoreArrival = {
          p: a.shore,
          dimension: after.dimension,
          until: Date.now() + 15000,
        };
      else delete this.shoreArrival;
      this.shores.push({
        p: a.shore,
        dimension: before.dimension,
        until: Date.now() + 240000,
      });
      this.nextShore = Date.now() + 60000;
    }
    if (("survey" in a || a.inspection) && op.kind === "move_to") {
      const after = w.context();
      ok =
        ok &&
        before.dimension === after.dimension &&
        // Match the cell-based arrival tolerance used by PlayerBody.
        Math.hypot(
          Math.floor(after.position.x) - Math.floor(op.position.x),
          Math.floor(after.position.y) - Math.floor(op.position.y),
          Math.floor(after.position.z) - Math.floor(op.position.z),
        ) <= op.range;
      // The ordinary movement radius can end outside a wall. Recheck the
      // now-loaded workshop before granting a successful home arrival.
      if ("survey" in a && a.returning && (!a.via || a.workshopDoor)) {
        delete this.entering;
        if (
          ok &&
          !s.relay &&
          workshopAccess(s, w, after, move(a.survey, "").op)
        ) {
          this.entering = {
            survey: a.survey,
            dimension: after.dimension,
            until: Date.now() + 30000,
          };
          if (!a.via) ok = false;
        }
      }
      const selected = this.observed.get(a);
      if (selected) {
        this.observed.delete(a);
        // Do not mutate earlier snapshots held by the recorder.
        this.history = this.history.map((row) =>
          row.approach === selected
            ? {
                ...row,
                approach: { ...selected, arrival: ok ? "confirmed" : "missed" },
              }
            : row,
        );
      }
      // A return to the relay ends a heading, not the expedition. Remember
      // a fruitless approach here too, since there is no surface arrival.
      const e = s.experience;
      if (
        ok &&
        "survey" in a &&
        s.relay &&
        e?.depart &&
        e.passage?.walked &&
        e.dimension === after.dimension &&
        e.passage.at >= e.depart &&
        e.progress < e.passage.at &&
        (a.retrace || a.relayEntry) &&
        key(cell(after.position)) === key(s.relay.work)
      ) {
        deferPassage(e, e.passage, Date.now());
      }
      if ("survey" in a)
        this.prospect.recordResult(a, ok, s.prospect, after.dimension);
      else if (a.inspection)
        this.prospect.recordInspection(a.inspection, ok, w, e);
    }
    if (
      ok &&
      op.kind === "move_to" &&
      a.expectedBlock &&
      oreTier(a.expectedBlock) > 0
    ) {
      // The first failed walk was from a different approach. Retry only
      // that destination after a real gain, and only on a fresh sighting.
      const miss = this.missedVein;
      if (a.veinTarget && miss?.dimension === before.dimension) {
        const after = w.context();
        if (
          after.dimension === miss.dimension &&
          range(a.veinTarget, miss.target) <= 3 &&
          range(after.position, miss.target) <
            range(before.position, miss.target) - 2
        ) {
          this.failures.delete(JSON.stringify(move(miss.target, a.phase).op));
          delete this.missedVein;
        }
      }
      this.oreArrival = {
        target: a.veinTarget
          ? {
              x: a.veinTarget.x + 0.5,
              y: a.veinTarget.y,
              z: a.veinTarget.z + 0.5,
            }
          : op.position,
        ...(a.visualOre ? { recheck: a.expectedBlock } : {}),
        until: Date.now() + 15000,
        dimension: before.dimension,
      };
    }
    if (this.oreArrival && (op.kind === "look" || op.kind === "dig"))
      delete this.oreArrival.recheck;
    if (
      this.oreArrival &&
      (!ok ||
        op.kind === "collect_item" ||
        (op.kind === "move_to" && !a.expectedBlock))
    )
      this.oreArrival = undefined;
    const base = residence(s, w, before)?.work ?? surfaceBase(s);
    if (
      ok &&
      stem &&
      op.kind === "dig" &&
      key(op.position) === key(stem.root) &&
      a.expectedBlock === stem.log &&
      w.block(stem.root) === "air" &&
      base &&
      range(stem.root, base) > 32
    )
      noteCut(s, before.dimension, stem.root, Date.now());
    if (
      a.timber &&
      base &&
      ["overworld", "minecraft:overworld"].includes(before.dimension)
    ) {
      // Do not reset the outward budget at each waypoint or failed dig.
      const distance = range(a.timber, base);
      // Even a nearby tree may take us beyond the radius where replan()
      // walks back to the workshop. Keep the outward purpose until the cut.
      const outside =
        op.kind === "move_to" &&
        ok &&
        range(w.context().position, base) > workshopRecheckRadius;
      if (
        outside ||
        ((a.bedding || a.repairWood) && op.kind === "move_to") ||
        distance > 24 ||
        this.timberTrip ||
        a.kilnFuel ||
        a.spareUntil
      ) {
        this.timberTrip ??= {
          home: base,
          dimension: before.dimension,
          limit: distance + 4,
          target: a.timber,
          until: Date.now() + 120000,
          legs: 0,
          returning: false,
        };
        this.timberTrip.legs++;
        this.timberTrip.target = a.timber;
        if (a.spareUntil) this.timberTrip.spareUntil ??= a.spareUntil;
        if (a.repairWood) this.timberTrip.repairWood = a.repairWood;
        if (a.kilnFuel)
          this.timberTrip.fuel ??= {
            until: Date.now() + 120000,
            units: a.kilnFuel,
          };
        if (!ok && op.kind === "dig") {
          // Replan on site using the remaining trip budget. The next
          // decision still checks threats, supplies and the return route.
          this.deferTree(before.dimension, a.timber, Date.now());
        } else if (!ok || op.kind === "dig") this.timberTrip.returning = true;
      }
    }
    if (a.workshop && op.kind === "place")
      ok = ok && w.block(op.position) === "furnace";
    if (a.extension && op.kind === "place") {
      const present = w.block(op.position) === "chest";
      stores.placed(s, before, a.extension, op.position, ok && present);
      ok = ok && present;
    }
    if (ok && "repair" in a && op.kind === "move_to") noteRepairArrival(a);
    if (!ok && "repair" in a && op.kind === "move_to") {
      this.blockedRepair = {
        p: a.repair.position,
        dimension: before.dimension,
        until: Date.now() + 90000,
      };
    }
    if (a.reopen && s.lastSoilRepair && ok) {
      if (op.kind === "dig" && w.block(op.position) === "air") {
        s.lastSoilRepair.opened = true;
      }
      if (
        op.kind === "move_to" &&
        key({
          x: Math.floor(w.context().position.x),
          y: Math.floor(w.context().position.y),
          z: Math.floor(w.context().position.z),
        }) === key(s.lastSoilRepair.position)
      )
        delete s.lastSoilRepair;
    }
    if ("repair" in a && op.kind === "place") {
      ok = ok && w.block(op.position) === a.repair.item;
      const site = before.dimension + ":" + key(op.position);
      if (!ok) {
        const now = Date.now();
        for (const [id, misses] of this.repairMisses) {
          for (const [foot, until] of misses)
            if (until <= now) misses.delete(foot);
          if (!misses.size) this.repairMisses.delete(id);
        }
        const misses = this.repairMisses.get(site) ?? new Map<string, number>();
        misses.set(key(cell(before.position)), now + 300000);
        this.repairMisses.set(site, misses);
      } else {
        this.repairMisses.delete(site);
        s.repairs = s.repairs.filter((cell) => cell !== a.repair);
        if (a.repair.item === "dirt") rememberSoil(s, before, op.position);
      }
    }
    if (
      (a.branch || a.relay) &&
      op.kind === "place" &&
      op.item === "torch" &&
      ok
    ) {
      // Confirm the actual source. The next move independently requires
      // visible support and an uninterrupted path from a present source.
      for (let i = 0; i < 8 && w.block(op.position) !== "torch"; i++) {
        if (!current() || w.context().dimension !== before.dimension) return;
        if (w.context().health < 18) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!current()) return;
      ok =
        w.context().dimension === before.dimension &&
        w.block(op.position) === "torch";
    }
    if ("lighting" in a && op.kind === "place") {
      // Confirm the block itself. A fresh light array may never arrive.
      for (let n = 0; ok && n < 8 && w.block(op.position) !== "torch"; n++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (!current()) return;
      }
      ok = ok && w.block(op.position) === "torch";
      if (ok) {
        this.rememberTorch(op.position);
      } else this.lightCheck = Date.now() + 60000;
    }
    if ("garden" in a) {
      if (op.kind === "use") {
        ok = ok && w.block(a.garden) === "farmland";
        if (ok && a.firstField && !s.garden)
          s.garden = { ...a.firstField, anchor: a.garden };
      }
      if (op.kind === "place") {
        ok = ok && w.block(op.position) === "wheat";
        if (
          ok &&
          s.garden?.starting &&
          s.garden.plots.filter((p) => w.block(offset(p)) === "wheat").length >=
            3
        )
          delete s.garden.starting;
      }
    }
    if (ok && op.kind === "dig" && a.expectedBlock === "wheat") {
      const plot = { position: op.position, dimension: before.dimension };
      if (s.replant) s.seedPlot = plot;
      else s.replant = plot;
    }
    if (
      ok &&
      op.kind === "place" &&
      op.item === "wheat_seeds" &&
      w.block(op.position) === "wheat" &&
      s.replant?.dimension === before.dimension &&
      key(s.replant.position) === key(op.position)
    ) {
      s.replant = s.seedPlot;
      delete s.seedPlot;
    }
    if ("loss" in a && !ok) {
      if (op.kind === "collect_item" && a.pickupAt)
        failedRecoveryPickup(a.loss, w.context(), a.pickupAt, op.entityId);
      const closer =
        op.kind === "move_to" &&
        range(w.context().position, a.loss.site) + 2 <
          range(before.position, a.loss.site);
      a.loss.failed = !closer;
    }
    if ("bed" in a) {
      if (op.kind === "move_to" && !a.exitStep && !ok) {
        this.blockedExit = {
          from: { ...before.position },
          toward: a.bed,
          dimension: before.dimension,
          failures: (this.blockedExit?.failures ?? 0) + 1,
          until: Date.now() + 60000,
        };
      }
      if (!ok && !a.exitStep) this.beds.set(key(a.bed), Date.now() + 60000);
      if (op.kind === "sleep") {
        if (ok) {
          s.rested = before.day;
          this.refusals = this.retryRest = 0;
        } else if (++this.refusals >= 2) {
          // A server-wide refusal is not resolved by cycling through every
          // bed in the village. Leave other maintenance and safety available.
          this.retryRest = Date.now() + (this.refusals === 2 ? 90000 : 180000);
        }
      }
    }
    if (a.refillStep && op.kind === "move_to" && s.experience?.passage) {
      const path = s.experience.passage;
      const end = w.context();
      if (
        !ok ||
        end.dimension !== before.dimension ||
        key(cell(end.position)) !== key(cell(op.position))
      ) {
        delete path.refill;
      } else if (a.refillStep === "back") {
        (path.refill ??= []).push(cell(before.position));
      } else if (a.refillStep === "out") {
        path.refill?.pop();
        if (!path.refill?.length) {
          delete path.refill;
          this.prospect.rememberBranch(
            { origin: path.origin, dx: path.dx, dz: path.dz },
            true,
          );
        }
      }
    }
    if (ok && op.kind === "collect_item")
      this.prospect.recordOpeningPickup(before);
    if (a.opening) {
      const live = w.context();
      if (op.kind === "move_to") {
        ok = ok && key(cell(live.position)) === key(cell(op.position));
        if (ok && s.experience) {
          s.experience.descended = true;
          // Arrival is cell-based. A one-block fall can still have most
          // of a block left when the move reports success.
          if (live.position.y > op.position.y + 0.1)
            this.after = Date.now() + 300;
        }
      }
      this.prospect.recordGrassStep(a.opening, live, ok);
    }
    if (a.branch && s.experience && ok && op.kind === "dig") {
      recordPassageCut(s.experience, a.branch);
    }
    if (a.branch && s.experience && ok && op.kind === "move_to") {
      ok =
        galleryFloor(w.block(offset(cell(op.position), 0, -1)) ?? "") &&
        recordPassageWalk(
          s.experience,
          a.branch,
          before,
          w.context(),
          op.position,
        );
    }
    if (a.branch) {
      const path = s.experience?.passage;
      const branch =
        ok && op.kind === "move_to" && path && path.origin.y < a.branch.origin.y
          ? { origin: path.origin, dx: path.dx, dz: path.dz }
          : a.branch;
      this.prospect.rememberBranch(branch, ok);
    }
    if (
      !a.retreat &&
      !a.exitGuard &&
      !a.swim &&
      !a.passage &&
      !("loss" in a) &&
      !("exitStep" in a && a.exitStep) &&
      before.dimension === w.context().dimension
    )
      recordWork(s, w, before, op, ok, Date.now());
    if (!ok) {
      if (op.kind === "move_to" && a.deliveryFurnace) {
        const after = w.context();
        const remaining = range(after.position, op.position);
        if (
          before.dimension === after.dimension &&
          remaining > 10 &&
          remaining >= range(before.position, op.position) - 1
        )
          this.stalledDelivery = {
            dimension: after.dimension,
            from: after.position,
            furnace: a.deliveryFurnace,
            until: Date.now() + failureRetryMs,
          };
      }
      if (op.kind === "move_to" && oreTier(a.expectedBlock ?? "") > 0)
        this.missedVein = {
          dimension: before.dimension,
          from: before.position,
          target: a.veinTarget ?? cell(op.position),
          until: Date.now() + failureRetryMs,
        };
      if (a.bank)
        this.blockedBanks.push({
          p: a.bank,
          dimension: before.dimension,
          until: Date.now() + 60000,
        });
      if (op.kind === "collect_item") this.missedPickups.add(op.entityId);
      if (
        op.kind === "craft" &&
        (settledCraftMiss() || (a.bedding && op.item.endsWith("_bed")))
      ) {
        const recipe = w.recipe(op.item, before.stock);
        if (recipe?.table) {
          this.craftMisses.set(JSON.stringify(op), {
            dimension: before.dimension,
            cell: key(cell(before.position)),
            counts: Object.fromEntries(
              Object.keys(recipe.input).map((item) => [
                item,
                before.stock[item] ?? 0,
              ]),
            ),
          });
        }
      }
      const until =
        op.kind === "move_to" && this.repeats >= 3
          ? this.repeatUntil
          : Date.now() + failureRetryMs;
      this.failures.set(JSON.stringify(op), until);
      if (op.kind === "move_to") this.repeatUntil = until;
      // Keep the failed destination on cooldown. A swimming player
      // needs the next bank check before idle collection can take over.
      this.after = a.swim ? 0 : Date.now() + 500;
    }
    return ok;
  }
}
