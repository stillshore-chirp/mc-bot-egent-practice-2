import { waterExit, blockedExit, workshopEscape } from "./provision-escape.js";
import { urgentRecovery } from "./provision-recovery.js";
import {
  retreatSearch,
  fallbackSearch,
  supplyExit,
  prospectSearch,
  alternateRoute,
} from "./provision-return.js";
import { HarvestRetry, pickupSearch } from "./provision-pickup.js";
import {
  wheatSearch,
  berrySearch,
  storedMeal,
  fieldReserve,
  nearbyFood,
  recoveryCrops,
  firstFieldSearch,
  fieldMaintenance,
  fieldRoute,
} from "./provision-food.js";
import {
  resumeTree,
  timberRoute,
  treeSearch,
  gatherFuel,
} from "./provision-timber.js";
import {
  resumeFiring,
  supplyFurnace,
  deliverOre,
} from "./provision-furnace.js";
import { unloadCargo, expeditionStorage } from "./provision-storage.js";
import {
  type OreArrival,
  oreRecheckRange,
  surveyStand,
  visibleMinerals,
} from "./provision-ore.js";
import { furnacePick, relaySupplies } from "./provision-workshop.js";
import {
  soilSearch,
  sandSearch,
  pavingSupply,
  rememberQuarry,
  patchSearch,
  repairSearch,
} from "./provision-repair.js";
import { probePlanner, exploreRock } from "./provision-probe.js";
import { recipeSearch, essentialSupplies } from "./provision-materials.js";
import { ironEquipment } from "./provision-equipment.js";
import {
  SupplyMemory,
  ironReserveTarget,
  surfaceShortfall,
  canBridge,
  type Unsafe,
  harvestPicks,
  SupplyChecks,
  mineAnchor,
  failureRetryMs,
  workshopRecheckRadius,
  wading,
  equipPick,
  protectedWall,
  protectedHarvest,
  type ApproachCounts,
  returnThrough,
} from "./provision-context.js";
import { recordSelection } from "./provision-selection.js";
import type { Action, Rest } from "./provision-action.js";
import { treadOverlap } from "./grass-descent.js";
import { canPlant, plantStep, rememberStump } from "./reforestation.js";
import { fieldHut } from "./field-hut.js";
import { recoveryHealth } from "../minecraft/food.js";
import { forestWork, noteCut } from "./forest.js";
import { forestValid } from "./forest-site.js";
import {
  bedHead,
  hasBed,
  prepareBed,
  tableSpace,
  workCamp,
  sameBedroom,
} from "./bedding.js";
import { breed, selectPair } from "./breeding.js";
import { workshopAccess, workshopButton } from "./workshop-access.js";
import { FurnaceBank } from "./furnace-bank.js";
import { canReceive, canReceiveCraft } from "../minecraft/pickup-space.js";
import { DiamondSearch } from "./diamond-supply.js";
import { miningOrder } from "./materials.js";
import { mineralYield, oreTier } from "../minecraft/ore.js";
import { Roadwork } from "./roadwork.js";
import { caveBank, supportsPlayer } from "./escape.js";
import {
  miningShelter,
  residence,
  canResupplyPick,
  spareMaterials,
  prepareHandles,
  relayDestination,
  relayStand,
  relayDisrupted,
  stowCargo,
  processingMinimum,
  furnaceBay,
  furnaceRecess,
  surfaceBase,
  inspectRelay,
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
  onIronLevel,
  reconcilePassageStep,
  recordPassageCut,
  recordPassageWalk,
  refillTarget,
  retrace,
} from "./gallery.js";
import { address, initial, detect, deferPassage } from "./outcomes.js";
import { coastLeg, passageLeg, type Passage } from "./coast.js";
import { food, shortages, tool } from "./provision-needs.js";
import {
  candidatePolicy,
  range,
  recordWork,
  reopenApproach,
  workRetry,
} from "./provision-policy.js";
import { quarryStands, recessedStone } from "./quarry.js";
import {
  Garden,
  canCultivate,
  hoes,
  plotsWashedOut,
  gardenLost,
} from "./garden.js";
import { drySandEdge } from "./yard.js";
import {
  expansionRadius,
  canStore,
  firstChestSite,
  storageFront,
  storageSite,
} from "./storehouse.js";
import { offset, reservedSite } from "./homestead.js";
import { canLight, lightStep, torchReaches } from "./lighting.js";
import {
  leaveContestedStair,
  Prospect,
  surfaceRoutes,
  shelterLeg,
  ironLandings,
  recentRelayDescent,
  type Walk,
} from "./prospect.js";
import {
  canPatch,
  keepsExit,
  repairExit,
  rememberSoil,
  findBreach,
  surveyYard,
  noteRepairArrival,
} from "./repair.js";
import {
  heat,
  smelt,
  settleBatch,
  product as smeltedItem,
  type Heat,
} from "./smelting.js";
import {
  leavingContestedLoss,
  deferContestedWork,
  recentlyContestedWork,
  nearLoss,
  failedRecoveryPickup,
  noteWetMiss,
  recoveryView,
} from "./recovery.js";
import { key, type Point } from "../minecraft/survey.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import { box, type RoomState } from "./model.js";
import {
  move,
  afterTreeStep,
  fieldPlanks,
  continueTree,
  allocate,
  availableStock,
  due,
  allowed,
  approach,
  offLimits,
  supportTable,
  inBedRange,
  sleepPlan,
  nightStart,
  shearable,
  type Context,
  type World,
  type Step,
} from "./planning.js";
import type { passingCargo } from "./storage.js";
import {
  homeReserve,
  needsPickSpace,
  packedTorches,
  storageReach,
  stoneReserve,
  type Stores,
  type Trip,
} from "./storage.js";
import type { Execute } from "./room.js";

export { availableStock };

export type { SupplyTrace } from "./provision-action.js";
export {
  quickPickup,
  stairPick,
  type ApproachCounts,
} from "./provision-context.js";

import {
  avoidContact,
  routineWalk,
  type RouteContact,
} from "./provision-contact.js";
import { EveningDeparture } from "./provision-evening.js";
export class Provisioner {
  private readonly evening = new EveningDeparture();
  awaitingBedtime = false;
  private lastContact?: RouteContact;
  private readonly memory = new SupplyMemory();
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

  private stalledDelivery?: {
    dimension: string;
    from: Point;
    furnace: Point;
    until: number;
  };
  private missedVein?: {
    failedStand?: true;
    dimension: string;
    from: Point;
    target: Point;
    until: number;
  };
  private readonly deferredOres = new Map<
    string,
    { p: Point; name: string; dimension: string; until: number }
  >();
  private oreArrival: OreArrival | undefined;
  private fieldCheck = 0;
  private fieldLeg?: {
    dimension: string;
    plant: Point;
    via: Point;
    until: number;
  };
  private fieldContact?: { dimension: string; target: Point; until: number };
  private fieldHadFertilizer = false;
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
  private readonly harvestRetry = new HarvestRetry();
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
  // A recovery pause may outlive the meal's effect. Reconsider pending
  // work before free exploration starts, without clearing operation retries.
  private resting = false;
  awaitingHarvest = false;
  due(w: World) {
    return (
      Date.now() >= this.after ||
      (this.resting && w.context().health >= recoveryHealth)
    );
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
    healingAfterMeal = false,
  ): Action | undefined {
    if (!this.due(w)) return;
    this.resting = false;
    this.awaitingHarvest = false;
    this.awaitingBedtime = false;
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
    // A higher-priority field trip can leave again before timberRoute
    // runs. Settle arrival at the actual destination on first observation.
    const journey = this.memory.timberTrip;
    if (
      journey &&
      stage === "selection" &&
      (journey.dimension !== c.dimension ||
        (journey.returning &&
          !journey.surfaceFuel &&
          !journey.fieldTimber &&
          range(c.position, front?.work ?? journey.home) <= 12))
    )
      this.memory.timberTrip = undefined;
    let remainingIron = 0;
    if (
      anchor &&
      home &&
      c.position.y <= anchor.work.y + 3 &&
      mine.galleries?.some((g) => onIronLevel(home, g.y))
    ) {
      const below =
        c.position.y <= anchor.work.y - 8 && onIronLevel(home, c.position.y);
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
          (range(home, anchor.work) <= 16 && w.block(home) === "chest")) &&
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
    // Lighting or another priority action can return before the reserve
    // decision. Do not lose the active trip on the way back to the mine.
    if (
      front &&
      home &&
      mine.depart &&
      c.position.y > front.work.y + 3 &&
      (range(c.position, home) < 32 || home.y - c.position.y >= 8) &&
      mine.galleries?.some((g) => onIronLevel(home, g.y))
    )
      checks.reserveShortfall = surfaceShortfall(
        s,
        c.dimension,
        home,
        availableStock(s, c, w),
      );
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
        healingAfterMeal,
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
    if (result && now >= this.retryRest) {
      const plan = this.evening.choose(
        result,
        s,
        w,
        c,
        v,
        now,
        (p) => unsafe(p) || this.beds.has(key(p)),
      );
      if (plan === "bedside") {
        this.awaitingBedtime = true;
        this.assessment = {
          at: now,
          dimension: c.dimension,
          needs: ["就寝"],
          reason: "資材調達の往復より先に日が暮れるため、寝床で就寝を準備",
        };
        this.after = now + Math.min(2000, (nightStart - c.tick) * 50);
        result = undefined;
      } else result = plan;
    }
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
        "voluntaryRest" in result ||
        (storageStep(result) && !result.displayUse) ||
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
    if (result && this.lastContact && now < this.lastContact.until)
      result = avoidContact(this.lastContact, result, w, s, c, v, (step) =>
        this.failures.has(JSON.stringify(step.op)),
      );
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
        checks.reserveShortfall > 0 ||
        shortages(c, v).some((n) => n.items.some((i) => i.startsWith("iron_"))),
    );
    if (alarm && !checks.rows.some((r) => r.area === "安全" && r.blocked))
      checks.add("進捗", alarm);
    if (stage === "selection" && result) {
      if (
        result.op?.kind === "collect_item" &&
        !this.missedPickups.has(result.op.entityId)
      )
        this.harvestRetry.observe(v, result.op.entityId);
      if (result.op?.kind === "craft")
        this.craftCounts.set(result, c.stock[result.op.item] ?? 0);
      recordSelection(result, s, exp, c.dimension, now, this.prospect, checks);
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
    healingAfterMeal = false,
  ): Action | undefined {
    const recheckMs = 5000;
    const pause = (reason: string, delay = recheckMs) => {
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
    this.harvestRetry.recheck(
      { w, c, v, risk, restricted, threatened },
      this.failures,
    );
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
    // After surfacing the player's feet can still overlap the bank
    // while the centre of the body is above deep water.
    if (
      !v.self.inWater &&
      w.block(feet) === "air" &&
      w.block(offset(feet, 0, -1)) === "water" &&
      w.block(offset(feet, 0, -2)) === "water" &&
      w.onGround?.() !== true
    )
      return pause("水面で着水を確認", 250);
    const conditions = {
      s,
      w,
      c,
      v,
      stores,
      now,
      checks,
      commit,
      risk,
      restricted,
      threatened,
      zones,
      unsafe,
    };
    const waterExitAction = waterExit(conditions, {
      swimming: this.swimming,
      arrival: this.arrival,
      resumeWithdrawal: () => this.resumeWithdrawal(s, c, stores, now),
      failures: this.failures,
    });
    if (waterExitAction) return waterExitAction;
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
    const rawTypes = ["raw_iron", "iron_ore", "deepslate_iron_ore"];
    const distantBase = surfaceBase(s);
    const front = residence(s, w, c);
    const carriedSlots = v.self.inventory.filter(
      (i) => i.slot >= 9 && i.slot < 45,
    );
    const used = carriedSlots.length;
    const tight = used >= 34;
    // A remembered relay need not be the workshop we are standing in.
    // Only choose the surface bank after arrival, never to start a return.
    const surfaceBank =
      front &&
      distantBase &&
      c.position.y > front.work.y + 5 &&
      range(c.position, distantBase) <= 8 &&
      range(c.position, distantBase) < range(c.position, front.work)
        ? distantBase
        : undefined;
    const permittedCandidate = (
      a: Action | undefined,
      bank?: Point,
      planting = false,
    ): a is Action => {
      if (!feasible(a) || !a.op) return false;
      // A missing ingredient may itself be crafted first, changing the pack.
      if (a.op.kind === "craft") {
        const recipe = w.recipe(a.op.item, c.stock);
        if (
          recipe?.missing === 0 &&
          !canReceiveCraft(v.self.inventory, a.op.item, recipe)
        )
          return checks.reject("収納", "製作後に完成品を持てる空きがない");
      }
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
      if (!homeArea(p)) return true;
      // Only voluntary sleep tags this local approach. A bed used as a hint
      // for finding a workshop must not start a trip home.
      if ("voluntaryRest" in a) return true;
      // Two points on the same bank can straddle the home radius.
      // Keep local planting available without authorizing a return from the mine.
      if (
        planting &&
        c.position.y > front.work.y + 5 &&
        range(p, c.position) <= 32
      )
        return true;
      // On the surface, departure through a verified exit and the first
      // marked descent can both be inside the home radius.
      if (homeArea(c.position)) {
        const at = range(c.position, distantBase);
        if (at <= 4 || a.leavingWorkshop) return true;
        // Empty-site checks precede the first load. Keep both the
        // inspection and its funded work inside this same workshop.
        if (bank && range("furnace" in a ? a.furnace : p, bank) <= 8)
          return true;
        // With fuel and logs in hand, restock torches in the workshop
        // we are already at. Do not start a return trip or a furnace survey.
        if (
          surfaceBank &&
          "furnace" in a &&
          a.input?.ore.endsWith("_log") &&
          range(a.furnace, surfaceBank) <= 8
        )
          return true;
        // Already on the surface with a crowded pack: allow a local
        // deposit, not a stock survey or a trip back up from the mine.
        if (
          tight &&
          c.position.y > distantBase.y - 8 &&
          a.storage &&
          a.deposit &&
          stores.canStow(c, a.storage.position, true)
        )
          return true;
        if (
          a.survey &&
          !a.returning &&
          a.stairSteps &&
          (p.y < c.position.y ||
            (p.y === c.position.y && range(p, distantBase) > at) ||
            // A connected descent can first climb across the workshop
            // radius. The first leg and the lower torch must both lead
            // toward the front. A remembered entrance alone cannot qualify.
            (a.descentTarget &&
              a.descentTarget.y <= c.position.y - 3 &&
              range(p, front.work) < range(c.position, front.work) &&
              range(a.descentTarget, front.work) <
                range(c.position, front.work)))
        )
          return true;
      }
      if (
        (a.fieldTimber &&
          c.position.y > front.work.y + 5 &&
          p.y > front.work.y + 5) ||
        a.replacePickAtBench ||
        (a.storage && a.pickSpace) ||
        "repair" in a ||
        "loss" in a ||
        (a.surfaceFuel &&
          c.position.y > front.work.y + 5 &&
          (homeArea(c.position) || this.memory.timberTrip?.surfaceFuel)) ||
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
        ("furnace" in a &&
          (s.smelting ||
            (!front.furnace &&
              a.input &&
              rawTypes.includes(a.input.ore) &&
              homeArea(c.position))))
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
    const eligible = (a: Action | undefined): a is Action =>
      permittedCandidate(a);
    const choose = (a: Action, ...route: string[]): Action => {
      this.after = 0;
      return route.length
        ? {
            ...a,
            trace: { ...a.trace, route: [...route, ...(a.trace?.route ?? [])] },
          }
        : a;
    };

    const context = {
      ...conditions,
      eligible,
      choose,
      overworld,
      distantBase,
      front,
      indoors,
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
    const camp = workCamp(s, w, c);
    // Limit detours for voluntary sleep, independently of weather.
    const localBed = (p: Point) => {
      if (camp) return sameBedroom(camp.work, p) && range(c.position, p) <= 24;
      if (front) {
        // Do not change floors just to sleep. Once a supply errand
        // reaches the surface, use a bed on that level before going out.
        const above = (y: number) => y > front.work.y + 5;
        if (above(p.y) !== above(c.position.y)) return false;
        if (above(p.y) && Math.abs(c.position.y - p.y) > 5) return false;
      }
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
      // Only consider a return after sleepPlan has checked the time, dimension,
      // both halves of the bed and occupancy. A local option always wins.
      let homeBed: Point | undefined;
      const plan = sleepPlan(s, w, c, undefined, (p, indoor, unsafeBed) => {
        if (this.beds.has(key(p)) || (reroute && !inBedRange(c.position, p)))
          return false;
        if (localBed(p)) return true;
        if (
          // A lower workshop still belongs to us while we are outside.
          // Require both ends of a staged trip to be above that floor.
          (!front ||
            (c.position.y > front.work.y + 5 && p.y > front.work.y + 5)) &&
          !camp &&
          !threatened &&
          !weakened &&
          distantBase &&
          indoor &&
          !unsafeBed &&
          range(c.position, distantBase) > 24 &&
          Math.abs(c.position.y - p.y) <= 5 &&
          sameBedroom(distantBase, p) &&
          !risk(p) &&
          (!homeBed || range(p, c.position) < range(homeBed, c.position))
        )
          homeBed = p;
        return false;
      });
      if (plan.op && (plan.op.kind === "sleep" || plan.op.kind === "move_to")) {
        const p = plan.op.position;
        const rest = {
          ...plan,
          voluntaryRest: true as const,
          bed: { x: Math.floor(p.x), y: p.y, z: Math.floor(p.z) },
        };
        if (eligible(rest)) return choose(rest);
      } else if (homeBed && distantBase) {
        const via = shelterLeg(
          w,
          c.position,
          homeBed,
          (q) => restricted(q) || risk(q),
        );
        if (
          via &&
          range(via, c.position) <= 24 &&
          range(via, distantBase) < range(c.position, distantBase) &&
          w.safeApproach?.(via) !== false
        ) {
          const leg = {
            ...move(via, "地上の寝床へ帰る途中の足場", 1.5),
            bed: homeBed,
            voluntaryRest: true as const,
          };
          if (eligible(leg)) return choose(leg);
        }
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
      pickSpace = false,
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
      if (pickSpace) {
        const deposit = stores.pickSpace(c, unreserved, v, (p) => {
          if (range(p, c.position) <= storageReach) return true;
          // A remembered surface chest is useful on the way back from
          // logging, never a reason to leave a nearer underground camp.
          return (
            !!distantBase &&
            range(p, distantBase) <= 24 &&
            range(c.position, distantBase) <= 48 &&
            (!front ||
              (c.position.y > front.work.y + 5 &&
                range(c.position, p) < range(c.position, front.work)))
          );
        });
        if (eligible(deposit)) return deposit;
      }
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
    const urgentRecoveryAction = urgentRecovery(context, { urgentField });
    if (urgentRecoveryAction) return urgentRecoveryAction;
    const blockedExitAction = blockedExit(context, { reroute, exit });
    if (blockedExitAction) return blockedExitAction;
    const returnForWorkshop = (onlyFront = false) => {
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
      if (onlyFront) return;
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
    const workshopEscapeAction = workshopEscape(context, {
      prospecting: this.prospect,
    });
    if (workshopEscapeAction) return workshopEscapeAction;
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
    const fieldReversal = (p: Point) =>
      weakened || recentlyContestedWork(s, c.dimension, p, now);
    const reversesWork = (p: Point) =>
      overworld &&
      !!outsideRecovery(p) &&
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
    const drop = pickupSearch(context, {
      tight,
      fitsMineral,
      weakened,
      failures: this.failures,
    });
    const replantWheat = wheatSearch(context);
    // An injury can interrupt a cut. Dismantle our own reachable steps
    // before a meal trip, unless escaping takes precedence.
    const pauseHarvest = needMeal && forage && !front;
    const activeTree = this.memory.trunk;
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
          this.memory.interruptedTree = activeTree.scaffold.length
            ? activeTree
            : { ...activeTree, descending: false };
        this.memory.trunk = undefined;
      }
    }
    const miningJob = miningOrder(s, w, c, now);
    const free = availableStock(s, c, w);
    // A new supply can turn an unproductive visit into a meal. Keep
    // the interval for unchanged stock, including after crafting the bone.
    if (commit && !free.bone && !free.bone_meal)
      this.fieldHadFertilizer = false;
    const fieldCheck =
      now < this.fieldCheck &&
      !this.fieldHadFertilizer &&
      c.food < 18 &&
      !food.some((item) => c.stock[item]) &&
      !s.locks.some((lock) =>
        ["move_to", "dig", "place", "use", "equip"].includes(lock),
      ) &&
      (free.bone_meal ||
        (free.bone &&
          !s.locks.includes("craft") &&
          canReceive(v.self.inventory, "bone_meal", 3) &&
          w.recipe("bone_meal", free)?.missing === 0))
        ? 0
        : this.fieldCheck;
    const retreat = retreatSearch(context, {
      free,
      weakened,
      stranded,
      breakingOff,
      recoveryBase,
      outsideRecovery,
    });
    const chooseRetreat = (): Action | undefined => {
      const back = retreat();
      if (!back) return;
      if (commit && breakingOff)
        deferContestedWork(breakingOff, c.position, now);
      return { ...back, retreat: true };
    };

    if (
      overworld &&
      !front &&
      !breakingOff &&
      !this.memory.trunk &&
      !this.memory.timberTrip &&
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
    // A move can finish a tick before landing. A failed reach into the
    // lower chest would put the meal on the storage retry timer.
    const landingAtPantry = (a: Action) =>
      front &&
      a.op?.kind === "open_window" &&
      a.op.target.kind === "block" &&
      key(a.op.target.position) === key(front.chest) &&
      key(feet) === key(front.work) &&
      c.position.y > feet.y &&
      !v.self.inWater &&
      !threatened &&
      w.onGround?.() === false;
    if (needMeal && !breakingOff && !s.locks.includes("open_window")) {
      stores.refresh(s, w, c, restricted);
      const meal = storedMeal(context, "ordinary") ?? stores.fetch(c, food, 4);
      if (eligible(meal)) {
        if (landingAtPantry(meal))
          return pause("前線の作業床への着地を確認", 200);
        return choose(meal, "食料の補充", "回復用の食事を確保");
      }
    }
    const gatherBerries = berrySearch(context, {
      needMeal,
      breakingOff,
      weakened,
    });
    const nearbyFoodAction = nearbyFood(context, {
      needMeal,
      breakingOff,
      drop,
      gatherBerries,
    });
    if (nearbyFoodAction) return nearbyFoodAction;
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
    // Exhaust nearby harvests before opening a reserve. Do not climb
    // out of the mine for an unobserved field with a meal in reach.
    const reserveAllowed =
      !breakingOff &&
      !threatened &&
      !v.self.inLava &&
      !v.self.onFire &&
      !v.self.suffocating &&
      (v.self.oxygen ?? 20) > 5 &&
      !s.locks.includes("equip") &&
      !s.locks.includes("use");
    const canTakeReserve = needMeal && reserveAllowed && !c.stock.rotten_flesh;
    const reserveMeal = canTakeReserve
      ? storedMeal(context, "reserve")
      : undefined;
    const leg = this.fieldLeg;
    const interruptedLeg =
      leg?.dimension === c.dimension && leg.until > now ? leg : undefined;
    const recoveryCropsAction = recoveryCrops(context, {
      interruptedLeg,
      mealInReach: !!reserveMeal || checkEmergencyMeal,
      recoveryField,
      needMeal,
      breakingOff,
      growing,
      replantWheat,
      drop,
      packedForFood,
      feedCrop,
      forage,
      recoveryBase,
      outsideRecovery,
      fieldCheck,
    });
    if (recoveryCropsAction) return recoveryCropsAction;
    // Ordinary food, including the remembered pantry and visible crops,
    // wins. Let upkeep check the remaining sources before a new work trip.
    // The runtime has already checked exposure and permits for this view.
    // A distant sighting alone must not start a return trip before eating.
    if (checkEmergencyMeal && needMeal && !breakingOff) {
      checks.add("食料", "重傷のため移動前に手持ちの非常食を再評価");
      return;
    }
    if (reserveMeal) {
      if (landingAtPantry(reserveMeal))
        return pause("前線の作業床への着地を確認", 200);
      return choose(reserveMeal, "食料の補充", "非常食を1個確保");
    }
    const firstField = firstFieldSearch(context, {
      planting: (step) => permittedCandidate(step, undefined, true),
      growing,
      miningJob,
      breakingOff,
      tight,
      free,
      drop,
      memory: this.memory,
      garden: this.garden,
    });
    // A return cannot restore health while hungry. When no immediate meal
    // remains, follow a surveyed planting site before reconsidering retreat
    // on every leg, including the first trip to gather seeds.
    if (needMeal && !stranded) {
      const start = firstField();
      if (start) return choose(start, "食料の補充", "最初の小麦畑を作る");
    }
    // The first bend of an ascent may still be far from the surface
    // home. Give a due food trip the same chance on every leg. If it
    // yields no work, the ordinary retreat below remains available.
    const fieldAboveRelay =
      front &&
      !threatened &&
      now >= fieldCheck &&
      s.garden?.dimension === c.dimension &&
      s.garden.anchor.y + 1 >= front.work.y + 8;
    if (
      !forage ||
      (stranded && !recoveryField && !fieldAboveRelay) ||
      breakingOff
    ) {
      const back = chooseRetreat();
      // The pantry can be far from the mine. A health recovery trip
      // can spend the meal before the first regeneration ticks.
      if (
        back &&
        "bed" in back &&
        healingAfterMeal &&
        weakened &&
        c.food >= 18 &&
        !threatened &&
        !breakingOff
      ) {
        checks.add("食料", "食後の自然回復を確認してから拠点へ移動");
        return;
      }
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
    const resumeTreeAction = resumeTree(context, {
      pauseHarvest,
      weakened,
      drop,
      free,
      carriedSlots,
      memory: this.memory,
    });
    if (resumeTreeAction) return resumeTreeAction;
    const trip = this.memory.timberTrip;
    if (
      trip &&
      (trip.fieldTimber
        ? fieldReversal(trip.target)
        : reversesWork(trip.target))
    )
      trip.returning = true;
    if (
      trip?.surfaceFuel &&
      trip.returning &&
      trip.dimension === c.dimension &&
      !pauseHarvest
    ) {
      const boards = fieldPlanks(w, free);
      if (eligible(boards)) return choose(boards, "地上の製錬燃料を用意");
    }
    if (
      trip &&
      (trip.dimension !== c.dimension ||
        (trip.returning && range(c.position, trip.home) <= 12))
    )
      this.memory.timberTrip = undefined;
    const cut = s.woodcut;
    if (
      overworld &&
      !this.memory.timberTrip?.repairWood &&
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
    const timberReturn = timberRoute(context, {
      drop,
      fallenLogs,
      returnFromCoast,
      memory: this.memory,
    });
    if (
      !pauseHarvest &&
      this.memory.timberTrip?.returning &&
      !s.locks.includes("move_to")
    ) {
      const back = timberReturn(this.memory.timberTrip);
      if (back) return back;
    }
    const resumeFiringAction = resumeFiring(context, { free });
    if (resumeFiringAction) return resumeFiringAction;
    const batch = s.smelting;
    let distantReceipt: Action | undefined;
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
        (!furnace || range(c.position, batch.position) >= 48)
      ) {
        // Respawning can leave a loaded furnace beyond the local search.
        // Keep its receipt while local work has priority. An unloaded
        // workshop is a destination, never proof that its output is ready.
        if (furnace) {
          if (canReceive(v.self.inventory, smeltedItem(batch.ore), batch.count))
            distantReceipt = heat(c, batch.position, undefined, batch.ore);
        } else if (
          front?.furnace &&
          key(front.furnace) === key(batch.position)
        ) {
          distantReceipt = returnForWorkshop(true);
        }
      } else if (now >= batch.check && furnace) {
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
    if (
      used === 36 &&
      overworld &&
      !needMeal &&
      !s.replant &&
      !batch &&
      !s.locks.includes("craft") &&
      !v.self.inWater &&
      needsPickSpace(w, c, free, v)
    ) {
      const slot = prepareSlots(1, undefined, true);
      if (slot) return choose(slot, "採掘具の補充", "製作枠の確保");
      const bench = front?.crafting_table;
      if (
        bench &&
        range(bench, c.position) <= 4 &&
        w.block(bench) === "crafting_table" &&
        !restricted(bench)
      ) {
        const count = packedTorches(w, c, free);
        if (count && canReceive(v.self.inventory, "torch", count)) {
          const prep: Action = {
            packedBench: bench,
            phase: "棒を使い切って採掘具を持てるように松明を準備",
            op: { kind: "craft", item: "torch", count },
          };
          if (eligible(prep))
            return choose(prep, "採掘具の補充", "製作枠の確保");
        }
      }
    }
    const unloadCargoAction = unloadCargo(context, {
      tight,
      free,
      miningJob,
      used,
      needMeal,
      prepareSlots,
      memory: this.memory,
    });
    if (unloadCargoAction) return unloadCargoAction;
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
    let outcrop: Point[] | undefined;
    if (commit && upkeep && !local && !s.smelting && !threatened && !indoors)
      outcrop = rememberQuarry(context, this.memory);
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
    const planning = upkeep && atBase && !this.memory.timberTrip;
    let shearsIron = 0;
    let bedTimber = false;
    if (
      upkeep &&
      (camp || (!underground && !front && !this.memory.timberTrip)) &&
      !local &&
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
      const bedding = prepareBed(
        s,
        w,
        c,
        v,
        free,
        stores,
        drop,
        eligible,
        camp,
      );
      if (bedding && "shearsIron" in bedding) shearsIron = bedding.shearsIron;
      else if (bedding && "bedTimber" in bedding) bedTimber = true;
      else if (eligible(bedding))
        return choose(
          {
            ...bedding,
            bedding: true,
            ...(camp ? { bedCamp: camp.chest } : {}),
          },
          "寝床の確保",
        );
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
      sight: "camera" | "survey",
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
          oreSight: sight,
        };
      if (miss.failedStand) return;
      const via = (leg?: Step): Action | undefined =>
        leg && { ...leg, veinTarget: p, expectedBlock: name, oreSight: sight };
      if (detour) return via(detour.leg);
      const route: { leg?: Step } = {};
      detour = route;
      // Near the vein, even a short step can put the block in reach.
      const local = range(c.position, direct.op.position) <= oreRecheckRange;
      let best = local ? 4 : range(c.position, p) - 2;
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
          if (
            d < (local ? 1 : 2) ||
            d >= best ||
            (!local && range(c.position, q) < 3)
          )
            return;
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
    const visibleMineralsAction = visibleMinerals(context, {
      breakingOff,
      canCarryIron,
      sow,
      free,
      tight,
      drop,
      isIron,
      fitsOre,
      oreStep,
      deferredOres: this.deferredOres,
      oreArrival: this.oreArrival,
    });
    if (visibleMineralsAction) return visibleMineralsAction;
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
    // A return ends the trip but not the reserve goal. Resume only at
    // an equipped workshop with a known mine and a batch or its proceeds.
    const surfaceCargo =
      planning &&
      (!!carried || (free.iron_ingot ?? 0) > 0) &&
      kit.ready &&
      !needs.length &&
      !s.locks.includes("open_window");
    if (
      surfaceCargo &&
      front?.stay &&
      front.visits > 0 &&
      !exp?.depart &&
      exp?.dimension === c.dimension &&
      exp.galleries?.some((g) => onIronLevel(distantBase, g.y)) &&
      hasBed(s, w, distantBase)
    )
      checks.reserveShortfall = surfaceShortfall(
        s,
        c.dimension,
        distantBase,
        free,
      );
    // A bulk lighting order must not spend the furnace fuel or hide the
    // next mining decision after enough ore has been processed.
    const batchWork =
      planning &&
      needsBatch > 0 &&
      !tight &&
      !workshopBatch &&
      !(surfaceCargo && checks.reserveShortfall > 0);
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
      (planning ||
        (field && upkeep && !underground && !this.memory.timberTrip)) &&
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
        sorting,
      );
    const relaySuppliesAction = relaySupplies(context, {
      siteKey,
      atWork,
      tight,
      sorting,
      clearSpace,
      cargo,
      free,
      liveStation,
      foundFurnace,
      denyBay,
      prospecting: this.prospect,
    });
    if (relaySuppliesAction) return relaySuppliesAction;
    const usable = Math.min(
      free.stone_pickaxe ?? 0,
      v.self.inventory.filter(
        (i) => i.name === "stone_pickaxe" && (i.durability ?? 0) > 16,
      ).length,
    );
    const workshopReturn = (
      unload?: RoomState["relay"],
    ): (Walk & Action) | undefined => {
      const destination = unload ?? shelter;
      if (!destination) return;
      const purpose = unload ? "unload" : "shelter";
      const reject = (p: Point) =>
        restricted(p) || protectedWall(s, c.dimension, p);
      const stand = relayDestination(s, w, c, destination, reject, purpose);
      if (!stand) return;
      const guard = () => {
        const target = relayDestination(
          s,
          w,
          w.context(),
          destination,
          reject,
          purpose,
        );
        return !!target && key(target) === key(stand);
      };
      const stay = {
        ...move(stand, "地下中継拠点へ戻って採掘を継続", 0.45),
        survey: stand,
        returning: false,
        gallery: true as const,
        relayEntry: destination.entry,
        relay: destination,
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
      liveStation?.visits &&
      !tight &&
      !s.smelting &&
      !s.replant &&
      !s.locks.includes("open_window") &&
      ((free.torch ?? 0) < 8 ||
        ((!usable || spareReady) && !tool("pickaxe").some((k) => free[k]))) &&
      liveStation.cache &&
      liveStation.stay?.depart !== exp?.depart
    ) {
      const { work, chest } = liveStation;
      const beside = (ctx: Context) => {
        const p = cell(ctx.position);
        return (
          ctx.dimension === liveStation.dimension &&
          Math.abs(p.x - work.x) + Math.abs(p.z - work.z) === 1 &&
          (p.y === work.y || p.y === work.y + 1)
        );
      };
      const intact = (ctx: Context) =>
        inspectRelay(
          s,
          w,
          ctx,
          liveStation,
          () => true,
          denyBay,
          undefined,
          "approach",
        );
      if (atWork) {
        stores.refresh(s, w, c, restricted);
        const task = relayStep(
          w,
          c,
          liveStation,
          free,
          v.self.equipment.hand?.name,
          stores.cacheAt(chest, c.dimension),
          usable,
        );
        if (eligible(task) && !task.deposit) {
          const guard = () => {
            const live = w.context();
            return key(cell(live.position)) === key(work) && intact(live);
          };
          return choose(
            { ...task, relayGuard: guard },
            "地下中継拠点",
            "再出発の補給",
          );
        }
      } else if (
        !exp?.depart &&
        beside(c) &&
        !needMeal &&
        !s.locks.includes("craft") &&
        (free.torch ?? 0) >= 8 &&
        relayStand(w, work)
      ) {
        // The furnace and the chest lid are valid places to finish making
        // torches, but refitting a pick starts on the adjacent work cell.
        stores.refresh(s, w, c, restricted);
        const canRefit = (stock: Context["stock"]) =>
          canResupplyPick(
            w,
            liveStation,
            stock,
            stores.cacheAt(chest, c.dimension),
          );
        const step = move(
          work,
          "採掘具を補充するため前線の作業位置へ移動",
          0.45,
        );
        if (canRefit(free) && eligible(step)) {
          const guard = () => {
            const live = w.context();
            return (
              beside(live) &&
              intact(live) &&
              relayStand(w, work) &&
              canRefit(availableStock(s, live, w))
            );
          };
          return choose(
            { ...step, relay: liveStation, relayGuard: guard },
            "地下中継拠点",
            "再出発の補給",
          );
        }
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
    // A known free stack at the relay is useful even without a furnace.
    // Only reconsider a visit after mining progress. On arrival the window
    // must still confirm the remembered space before a transfer.
    const unloadSite =
      underground &&
      crowded &&
      front &&
      front.visits > 0 &&
      (free.torch ?? 0) > 4 &&
      unloadStone(
        c.stock,
        free,
        stores.cargoSpace(front.chest, c.dimension)?.cobblestone ?? 0,
      ) > 0
        ? miningShelter(s, c, false, "unload")
        : undefined;
    const landing =
      scheduled && c.position.y > scheduled.entry.y
        ? scheduled.entry
        : undefined;
    const expeditionStorageAction = expeditionStorage(context, {
      underground,
      crowded,
      shelter: unloadSite ?? shelter,
      tight,
      scheduled: unloadSite ?? scheduled,
      exp,
      unloading: !!unloadSite,
      workshopReturn: () => workshopReturn(unloadSite),
      free,
      usable,
      prospecting: this.prospect,
    });
    if (expeditionStorageAction) return expeditionStorageAction;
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
    const bank = soilSearch(context, {
      workEligible,
      unavailable,
      blockedBanks: this.blockedBanks,
      soilVisits: this.soilVisits,
    });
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
    const gatherSand = sandSearch(context, {
      upkeep,
      local,
      memory: this.memory,
      blockedBanks: this.blockedBanks,
    });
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
    const patch = patchSearch(context, {
      upkeep,
      free,
      local,
      workEligible,
      bank,
      blockedRepair: this.blockedRepair,
      repairMisses: this.repairMisses,
    });
    if (!supplyTurn && !extend) {
      const ready = patch();
      if (ready) return ready;
    }
    // A successful walk is not progress if the interaction at its end
    // cannot be retried yet. Check it before approach replaces it with a move.
    const dig = (p: Point, name: string, phase: string): Step | undefined => {
      const op = { kind: "dig", position: p } as const;
      if (!eligible({ phase, op })) return;
      // ironSites requires a visible block or an exposed face.
      if (oreTier(name) > 0) return oreStep(p, name, phase, "survey");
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
    const grow = (nearby = local) =>
      upkeep && !growing.length && !s.replant
        ? this.garden.next(
            s,
            w,
            c,
            v,
            free,
            restricted,
            eligible,
            nearby,
            undefined,
            reversesWork,
          )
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
      if (
        upkeep &&
        !tight &&
        !weakened &&
        !needMeal &&
        !s.replant &&
        batch?.dimension === c.dimension &&
        batch.check === wait &&
        rawTypes.includes(batch.ore)
      ) {
        const supply = pavingSupply(
          context,
          free,
          drop,
          dig,
          workEligible,
          this.memory,
        );
        if (workEligible(supply))
          return choose(supply, "待ち時間を活用", "舗装の石材を準備");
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
    const tendField = fieldMaintenance(context, {
      upkeep,
      growing,
      underground,
      miningJob,
      weakened,
      breakingOff,
      drop,
      carriedSlots,
      workEligible,
      tight,
      free,
      memory: this.memory,
    });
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
    // Resume a supply trip across the gap between the surface and
    // the relay. Keep the same departure checks as a first reserve trip.
    let remainingIron = tripIron;
    if (
      !tripIron &&
      upkeep &&
      distantBase &&
      s.landmarks?.home &&
      (front
        ? checks.reserveShortfall > 0
        : !exp?.galleries?.length || !mineAnchor(s, c)) &&
      !needs.length &&
      !shearsIron &&
      !bedTimber &&
      !miningJob &&
      !this.memory.timberTrip &&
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
      remainingIron = front
        ? checks.reserveShortfall
        : surfaceShortfall(s, c.dimension, distantBase, free);
      checks.reserveShortfall = remainingIron;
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
      !this.memory.timberTrip &&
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
    // The approach remembers the ordinary deficit. Only increase it
    // once the surface pantry is actually in reach, never to justify
    // travelling there or bypassing stock at the relay.
    const surfaceMeals =
      front?.visits &&
      (exp?.depart || front.stay) &&
      distantBase &&
      c.position.y > front.work.y + 5 &&
      range(c.position, distantBase) <= 24
        ? Math.ceil(12 - kit.meals)
        : 0;
    const transfer = this.resumeWithdrawal(s, c, stores, now);
    if (eligible(transfer)) {
      if (transfer.take && food.includes(transfer.take.item))
        transfer.take.count = Math.max(transfer.take.count, surfaceMeals);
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
    // A verified workshop can otherwise pull the player out of the
    // pantry before the ordinary withdrawal loop even runs.
    if (shortOnFood && surfaceMeals > 0 && !s.smelting && !s.replant) {
      const pantry = take(food, surfaceMeals);
      if (pantry?.op?.kind === "open_window" && eligible(pantry))
        return choose(pantry, "遠征用の食料を確保");
    }
    // Continue an active face even when a stack fills. A quantity makes
    // processing possible, never mandatory.
    const anchor = front ?? mineAnchor(s, c);
    const atMiningDepth =
      anchor &&
      distantBase &&
      exp?.depart &&
      exp.dimension === c.dimension &&
      c.position.y <= anchor.work.y - 8 &&
      onIronLevel(distantBase, c.position.y) &&
      !v.self.inWater &&
      c.food >= 12 &&
      !s.smelting &&
      !s.replant &&
      canCarryIron;
    // A departure reserve is still usable at an existing face.
    const onLevel = atMiningDepth && (free.torch ?? 0) > 0;
    // Eating the last ration should not turn an active face into a
    // supply trip. Use the same hunger threshold as surface exploration.
    const fedForWork = c.food >= 14 && c.health >= 14;
    // A confirmed stair landing can be above the preferred iron band.
    const workingFace =
      !!onLevel ||
      (front &&
        (c.position.y <= front.work.y - 8 ||
          (c.position.y <= front.work.y &&
            key(cell(c.position)) !== key(front.work) &&
            exp &&
            this.prospect.revisitedLanding(c, exp, now))) &&
        this.prospect.undergroundWork &&
        !v.self.inWater &&
        (free.torch ?? 0) > 0);
    // Keep one full meal after eating on the way to the face. Snacks
    // count fractionally and supplies reserved for jobs are unavailable.
    const rationedTrip =
      front &&
      shortOnFood &&
      fedForWork &&
      kit.meals >= 2 &&
      kit.light > 4 &&
      !v.self.inWater &&
      (!!workingFace ||
        (!!liveStation && range(c.position, front.work) <= 2) ||
        (!!exp?.depart &&
          c.position.y < front.work.y &&
          this.prospect.undergroundWork));
    const hungry = shortOnFood && !(workingFace && fedForWork) && !rationedTrip;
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
      const local = rawTypes.includes(input.ore) ? surfaceBank : undefined;
      const anchor = local ?? front?.work ?? distantBase;
      const plan = this.bank.plan(
        s,
        w,
        c,
        anchor,
        free,
        input,
        quantity,
        checks,
        (step) => permittedCandidate(step, local),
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
      if (plan?.op?.kind === "dig") {
        const pick = furnacePick(v, free);
        if (pick !== true)
          return pick && permittedCandidate(pick) ? pick : undefined;
      }
      return plan;
    };
    const fieldTrip =
      liveStation &&
      (underground || !!atWork || workshopBatch) &&
      !s.replant &&
      !s.smelting &&
      c.food >= 10 &&
      !s.locks.includes("open_window");
    const supplyFurnaceAction = supplyFurnace(context, {
      fieldTrip,
      gathering,
      carried,
      fuel,
      atWork,
      free,
      liveStation,
      foundFurnace,
      drop,
      rawTypes,
      capacity,
      armourShortfall,
      denyBay,
    });
    if (supplyFurnaceAction) return supplyFurnaceAction;
    // A return already in progress must not reverse for a distant drop.
    // Carrying ore does not by itself start a return or a furnace batch.
    const delivering =
      !front && this.prospect.returningToBase && rawTypes.some((n) => free[n]);
    // A batch without fuel is not a runnable job. Near the workshop
    // source wood first, but keep the mine available if no tree is reachable.
    // A new trip needs a verified workshop. Once en route the furnace
    // can leave the survey, so recheck the need at the original relay.
    const fuelTrip = this.memory.timberTrip;
    const continuingFuel =
      front &&
      fuelTrip?.relayFuel &&
      !fuelTrip.returning &&
      key(front.work) === key(fuelTrip.home) &&
      c.food >= 10 &&
      !s.smelting &&
      !s.replant &&
      !s.locks.includes("open_window") &&
      !s.locks.includes("craft") &&
      !!front.furnace;
    const missingFuel =
      front &&
      (Boolean(continuingFuel) || (fieldTrip && foundFurnace)) &&
      carried &&
      !fuel &&
      armourShortfall > 0 &&
      !onLevel &&
      (range(c.position, front.work) <= 8 || !!this.memory.timberTrip) &&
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
      shortages(c, v).every(({ items }) => rationedTrip && items === food);
    const canProbe =
      (!raw || !!missingFuel || (resumeFromCamp && !front && !foundFurnace)) &&
      !hungry &&
      !s.replant &&
      !s.locks.includes("dig") &&
      !s.locks.includes("move_to") &&
      !s.locks.includes("open_window") &&
      canCarryIron;
    const planProbe = probePlanner(context, {
      free,
      exp,
      prospecting: this.prospect,
    });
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
    let afterFaceSearch: Trip | undefined;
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
      // A fully equipped miner may still be building up the iron reserve.
      // Keep the scan as a fallback if neither this face nor a nearby one
      // is workable. A pick and a relay alone are not evidence of progress.
      const reserveScan =
        remainingIron > 0 &&
        onLevel &&
        gathering &&
        fedForWork &&
        !this.prospect.returningToBase &&
        scan.op?.kind === "move_to" &&
        !shortages(c, v).length;
      // An expired inventory snapshot is not a supply request. Defer
      // only this inspection, never a withdrawal, deposit or return.
      if (
        range(c.position, scan.storage.position) > 16 &&
        (this.prospect.undergroundWork || !!shelter || onLevel) &&
        canProbe &&
        !s.smelting &&
        (reserveScan ||
          needs.some(({ items }) =>
            items.some((name) => name.startsWith("iron_")),
          ))
      ) {
        continuation = planProbe();
      }
      // A marked descent is still in progress before its first cut.
      // After landing, only an actionable face can defer the inspection.
      const distantDeliveryScan =
        delivering && range(c.position, scan.storage.position) > 16;
      if (
        !distantDeliveryScan &&
        (reserveScan ||
          (!continuation?.branch &&
            !(continuation?.pick && (this.prospect.onDescent || shelter))))
      ) {
        // A landing off the tunnel axis can still have a reachable tip
        // or a new face. Let the normal mining planner check both before
        // spending a trip on an unknown chest. Keep the scan as fallback.
        if (needMeal && scan.op?.kind === "move_to") {
          afterMealSearch = scan;
          checks.add("収納", "食料の確保と帰路を調べてから収納を点検");
        } else if (
          onLevel &&
          fedForWork &&
          continuation?.pick &&
          !this.prospect.returningToBase &&
          scan.op?.kind === "move_to"
        ) {
          afterFaceSearch = scan;
          checks.add("収納", "近くの掘進先を調べてから遠い収納を点検");
        } else return choose(scan, "不足品の在庫確認");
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
    let deferredMeal: Trip | undefined;
    for (const { items, count } of needs) {
      const ready = take(items, count);
      if (
        items === food &&
        rationedTrip &&
        canProbe &&
        pickCount &&
        ready?.op?.kind === "move_to" &&
        range(c.position, ready.storage.position) > 16 &&
        eligible(ready)
      ) {
        deferredMeal = ready;
        checks.add(
          "食料",
          "携行食に余裕あり・遠方の補充より現地での掘進を優先",
        );
        continue;
      }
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
    const missingHandle =
      front &&
      !pickCount &&
      (free.stick ?? 0) < 2 &&
      !wood.length &&
      !Object.keys(free).some(
        (k) => k.endsWith("_planks") && (free[k] ?? 0) >= 2,
      ) &&
      !canResupplyPick(w, front, free);
    // A functioning pick does not make an unfuelled furnace usable.
    // Start this trip only at an existing surface workshop. A relay
    // underground must never be a reason to leave the mine for timber.
    const surfaceFuel = !!(
      front &&
      !front.furnace &&
      raw &&
      !s.smelting &&
      !s.replant &&
      !hungry &&
      !tight &&
      fedForWork &&
      !wood.length &&
      !s.locks.includes("open_window") &&
      !s.locks.includes("craft") &&
      !s.locks.includes("dig") &&
      !s.locks.includes("move_to") &&
      !Object.keys(choices).some(
        (k) =>
          total(k) > 0 &&
          (k === "coal" || k === "charcoal" || k.endsWith("_planks")),
      ) &&
      upgrades.reduce((n, u) => n + u.n, 0) > total("iron_ingot") &&
      (this.memory.timberTrip?.surfaceFuel ??
        (!this.memory.timberTrip &&
          distantBase &&
          range(c.position, distantBase) <= 24 &&
          c.position.y > front.work.y + 5 &&
          w
            .ironSites?.()
            .some(
              (p) =>
                range(p, distantBase) <= 24 &&
                !restricted(p) &&
                ["furnace", "blast_furnace"].includes(w.block(p) ?? ""),
            )))
    );
    const needWood = !!missingHandle || !!missingFuel || surfaceFuel;
    // Budget the approach and return at one second per block, plus
    // cutting, collecting and reorienting. Only screen new optional trips.
    const fitsBreak = (p: Point, home: Point) =>
      35000 + 1000 * (range(p, c.position) + range(p, home)) <= breakLeft;
    const treesFor = (fieldTimber = false) =>
      treeSearch(context, {
        fieldTimber,
        underground,
        needWood,
        surfaceFuel,
        departure: () =>
          (missingHandle || surfaceFuel) &&
          !this.memory.timberTrip &&
          !s.locks.includes("craft")
            ? supplyExit(context, fedForWork, restricted, workEligible)?.step
            : undefined,
        timberSearches: new Map<string, Action | undefined>(),
        exp,
        reversesWork: fieldTimber ? fieldReversal : reversesWork,
        workshopBreak,
        fitsBreak,
        dig,
        workEligible: fieldTimber ? eligible : workEligible,
        memory: this.memory,
        prospecting: this.prospect,
      });
    const tree = treesFor();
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
        if (eligible(back))
          return choose({ ...back, timberRelay: true }, "採掘具の補給");
      }
      const source = drop(fallenLogs, true) ?? tree();
      if (eligible(source)) return choose(source, "採掘具の木材調達");
    }
    if (surfaceFuel && !this.memory.timberTrip) {
      const source = drop(["coal", "charcoal", ...fallenLogs], true) ?? tree();
      if (eligible(source)) return choose(source, "地上の製錬燃料を調達");
    }
    if (
      missingFuel &&
      canProbe &&
      !this.memory.timberTrip &&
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
      if (eligible(source))
        return choose(
          source.timber ? { ...source, relayFuel: true } : source,
          "前線の製錬燃料を調達",
        );
    }
    const gatherFuelAction = gatherFuel(context, {
      needsRelayFuel: !!missingFuel,
      bedTimber,
      drop,
      fallenLogs,
      tree: this.memory.timberTrip?.fieldTimber ? treesFor(true) : tree,
      upkeep,
      total,
      free,
      wood,
      timberReturn,
      pause,
      memory: this.memory,
    });
    if (gatherFuelAction !== undefined) return gatherFuelAction ?? undefined;
    const sources = zones
      .filter((z) => z.kind === "source")
      .flatMap((z) => Array.from(box(z)))
      .filter((p) => !restricted(p));

    const naturalStone = () =>
      (outcrop ??= w.exposedStone?.() ?? []).find(
        (p) =>
          !restricted(p) &&
          !recessedStone(w, p) &&
          eligible(dig(p, "stone", "露出した自然石を採取")),
      );
    const recipesFor = (tree: ReturnType<typeof treeSearch>) =>
      recipeSearch(context, {
        take,
        drop,
        free,
        gatherSand,
        choices,
        total,
        capacity,
        sources,
        naturalStone,
        dig,
        tree,
        wood,
        fallenLogs,
        needMeal,
        outsideRecovery,
        memory: this.memory,
      });
    const materials = recipesFor(tree);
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
    const prepareRepair = repairSearch(context, {
      memory: this.memory,
      faces: () => (outcrop ??= w.exposedStone?.() ?? []),
      upkeep,
      free,
      atShore,
      total,
      choices,
      materials,
      workEligible,
      bank,
      unavailable,
    });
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
    let fieldRetry = Infinity;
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
      // A spare bench can consume the last four planks just gathered for
      // a handle. Restore the missing tool at a usable bench before packing
      // more equipment. Do not start a second material trip from here.
      if (
        !pickCount &&
        (free.cobblestone ?? 0) >= 3 &&
        !supportTable({ ...c, stock: free }, w, zones)
      ) {
        const pick = materials("stone_pickaxe", 1);
        if (
          pick?.op?.kind === "craft" &&
          (pick.op.item === "stone_pickaxe" || pick.op.item === "stick") &&
          eligible(pick)
        )
          return choose(pick, "採掘具の補充");
      }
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
    const contact = this.fieldContact;
    // A missed approach can strand a healthy player without food too.
    // Reuse the alternate row check, not the emergency ration policy.
    const detourField =
      recoveryField ??
      (contact &&
      s.garden?.dimension === c.dimension &&
      c.food < 18 &&
      !food.some((item) => c.stock[item]) &&
      !free.hay_block &&
      (free.wheat ?? 0) < 3
        ? s.garden.anchor
        : undefined);
    const blockedField =
      contact?.dimension === c.dimension &&
      contact.until > now &&
      detourField &&
      !breakingOff &&
      !threatened &&
      (key(offset(detourField)) === key(contact.target) ||
        s.garden?.plots.some((p) => key(offset(p)) === key(contact.target)))
        ? contact.target
        : undefined;
    // Do not walk past a stocked pantry on the way to a known washout.
    // Contact can expire during the climb or be lost across a restart.
    if (
      (blockedField ||
        (c.food <= 6 &&
          s.garden?.dimension === c.dimension &&
          gardenLost(w, s.garden))) &&
      (c.food <= 6 || needMeal) &&
      !v.self.inWater &&
      reserveAllowed
    ) {
      // Match the meal policy after losing the entire crop. A wounded
      // player who cannot regenerate may not survive until starvation.
      const lostField =
        s.garden &&
        !food.some((item) => c.stock[item]) &&
        !free.wheat_seeds &&
        !free.hay_block &&
        (free.wheat ?? 0) < 3 &&
        !w.foodCrops?.().length &&
        plotsWashedOut(w, s.garden);
      if (lostField && c.stock.rotten_flesh) {
        // Yield to meal upkeep before another trip. It checks ordinary
        // drops, threats and consumption permissions at the point of use.
        checks.add("食料", "畑の消失後に手持ちの非常食を再評価");
        return;
      }
      if (
        !c.stock.rotten_flesh &&
        (lostField || (recoveryField && c.food === 0))
      ) {
        const meal = fieldReserve(context, !!(blockedField && lostField));
        if (meal)
          return choose(
            meal,
            "食料の補充",
            blockedField
              ? "畑で接敵したため備蓄の非常食を確保"
              : "流失した畑への途中で非常食を確保",
          );
      }
    }
    // A distant furnace can wait. Prepare a hoe only after locating
    // a usable replacement site, before travelling to a vanished crop.
    const restart = firstField(() => {
      const task =
        take(hoes, 1) ??
        drop(hoes) ??
        recipesFor(treesFor(true))(
          (free.cobblestone ?? 0) >= 2 ? "stone_hoe" : "wooden_hoe",
          1,
        );
      if (eligible(task)) return task;
    });
    if (restart) return choose(restart, "食料の補充", "水辺で作付けを再開");
    const fieldRouteAction = fieldRoute(context, {
      detour: blockedField,
      interruptedLeg,
      packedForFood,
      seedDemand,
      recoverSeed,
      hungry,
      provisionMeals,
      growing,
      drop,
      dig,
      fieldMeals,
      materials,
      free,
      feedCrop,
      take,
      total,
      forage,
      deferField: (reason, visit) => {
        fieldWait = reason;
        if (visit?.visitField) {
          const until = this.failures.get(JSON.stringify(visit.op));
          if (until && until > now) fieldRetry = Math.min(fieldRetry, until);
        }
      },
      fieldCheck,
    });
    if (fieldRouteAction && fieldRouteAction !== "immature")
      return fieldRouteAction;
    const checkedField = fieldCheck > now || fieldRouteAction === "immature";
    // Work needs both health and hunger. Once at the field, a return
    // to an empty relay cannot restore either. Do not infer unripe crops
    // from a revisit timer or a distant garden marker.
    // A long descent spent two hunger points before mining could start.
    // A freshly eaten meal can cover that cost through saturation.
    const longReturn = front && range(c.position, front.work) > 24;
    // A contact interruption can expire one planning tick after the
    // last uphill waypoint. Do not spend that tick descending to an
    // empty workshop. Only the exact final walk can reserve this retry.
    const retryField =
      needMeal &&
      forage &&
      longReturn &&
      c.position.y > front.work.y + 5 &&
      fieldRetry - now <= recheckMs &&
      !breakingOff &&
      !threatened &&
      !v.self.inWater &&
      !s.smelting &&
      !s.replant;
    // When wounded, preserve enough food to begin regenerating.
    const travelReserve = c.food + (v.self.foodSaturation ?? 0);
    // With no way to regenerate, allow a first meal at the field.
    // Waiting for visible crops must also suppress idle exploration.
    const tendForMeal = (!weakened && !stranded) || (needMeal && forage);
    const awaitingHarvest =
      fieldRouteAction === "immature" &&
      field &&
      (!fedForWork ||
        (longReturn && travelReserve < (c.health < 20 ? 18 : 16))) &&
      !food.some((item) => c.stock[item]) &&
      !s.replant &&
      !s.smelting;
    const returnToRelay =
      (checkedField || retryField) &&
      ((needMeal && forage) || awaitingHarvest) &&
      front &&
      c.position.y > front.work.y + 5 &&
      !breakingOff &&
      !threatened;
    const waitAtField = awaitingHarvest && tendForMeal && !v.self.inWater;
    const ordinary = returnToRelay && storedMeal(context, "ordinary", "return");
    if (ordinary)
      return choose(
        ordinary,
        "食料の補充",
        "収穫できなかったため前線の食料を使う",
      );
    if (waitAtField && (returnToRelay || (canTakeReserve && forage))) {
      const nearby = drop(food, true);
      if (workEligible(nearby))
        return choose(nearby, "食料の補充", "畑の近くの食料を回収");
      if (canTakeReserve && !s.locks.includes("open_window")) {
        const meal = fieldReserve(context, false);
        if (meal)
          return choose(meal, "食料の補充", "収穫を待つ前に近くの非常食を確保");
      }
    }
    if (returnToRelay) {
      const reserve =
        canTakeReserve && storedMeal(context, "reserve", "return");
      if (reserve)
        return choose(
          reserve,
          "食料の補充",
          "収穫できなかったため前線の食料を使う",
        );
      if (waitAtField) {
        const plot =
          (!weakened && !stranded ? grow(true) : undefined) ??
          (upkeep && !growing.length
            ? this.garden.recover(s, w, c, v, free, restricted, eligible)
            : undefined);
        if (plot) return choose(plot, "食料の補充", "生育中に手元の種をまく");
        this.awaitingHarvest = true;
        return pause("前線で補給できず ・ 畑で小麦の生育を再確認");
      }
    }
    // At a damaged field the last visible crop may already be gone.
    // Sow reachable soil before leaving empty-handed, even when food is
    // too low for the ordinary expansion pass.
    if (
      field &&
      upkeep &&
      !growing.length &&
      !s.replant &&
      !s.smelting &&
      !breakingOff &&
      !threatened &&
      tendForMeal &&
      !food.some((item) => c.stock[item]) &&
      (free.wheat ?? 0) < 3
    ) {
      const plot = this.garden.recover(s, w, c, v, free, restricted, eligible);
      if (plot) return choose(plot, "食料の補充", "畑に残った農地で栽培を再開");
    }
    if (forage) {
      const back = chooseRetreat();
      if (back) return back;
    }
    if (afterMealSearch && workEligible(afterMealSearch))
      return choose(afterMealSearch, "不足品の在庫確認");
    if (retryField) {
      this.awaitingHarvest = true;
      return pause("畑への移動を再試行するまで待機", fieldRetry - now);
    }
    // A checked field can leave us without a meal. Do not start making
    // spare tools or resume mining while the next food check is pending.
    if (needMeal && forage && !breakingOff && !threatened && checkedField)
      return pause(fieldWait ?? "体力回復に必要な食料を再確認");
    // Only after the ordinary tasks have yielded. A stock of one can
    // unblock placement without covering the other layers of a column.
    if (
      !front &&
      understocked &&
      upkeep &&
      !atBase &&
      distantBase &&
      !this.memory.timberTrip &&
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
    const replan = fallbackSearch(context, {
      upkeep,
      free,
      drop,
      take,
      workEligible,
      available,
      bank,
      noFoodLead,
      restock,
      hungry,
      choices,
      total,
      materials,
      wood,
      fallenLogs,
      tree,
      exp,
      landing,
      needMeal,
      fedForWork,
      memory: this.memory,
      prospecting: this.prospect,
      recentTorches: this.recentTorches,
    });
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
      !this.memory.timberTrip &&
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
    const ironEquipmentAction = ironEquipment(context, {
      packed,
      batchWork,
      finishingArmour,
      needs,
      total,
      materials,
      upgrades,
      reserveArmour,
      shortBatch,
      pickFirst,
      wantIron,
    });
    if (ironEquipmentAction) return ironEquipmentAction;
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
      const arrival = this.oreArrival;
      if (
        !ore &&
        !breakingOff &&
        canCarryIron &&
        hasPick &&
        (!raw || !enough) &&
        arrival?.surveyed &&
        fitsOre(arrival.surveyed) &&
        !nearby.some((p) => key(p) === key(cell(arrival.target)))
      ) {
        const stand = surveyStand(context, arrival);
        if (stand) return iron(stand, "接近後の鉄鉱石を再確認");
      }
      // Try other connected faces while the relay we just left
      // still has no known light supplies. Keep actual restocks first.
      const localSearch =
        atMiningDepth &&
        front &&
        (free.torch ?? 0) <= 4 &&
        !carried &&
        recentRelayDescent(s.prospect, front.work, exp, now) &&
        front.cache &&
        ![front.cache.stock, available].some((items) =>
          ["torch", "coal", "charcoal"].some((name) => (items[name] ?? 0) > 0),
        );
      const transfer =
        !!front &&
        !afterFaceSearch &&
        fedForWork &&
        kit.meals >= 2 &&
        !threatened &&
        !breakingOff &&
        !tight;
      const exploreRockAction = exploreRock(context, {
        ore,
        canProbe,
        continuation,
        planProbe,
        atWork,
        resumeFromCamp,
        exp,
        iron,
        onLevel: !!onLevel || (transfer && !!localSearch),
        remainingIron,
        // A remembered junction alone cannot defer a due stock check.
        canTransfer: transfer && (gathering || !!localSearch),
        weakened,
        fitsOre,
        free,
        failures: this.failures,
        prospecting: this.prospect,
      });
      if (exploreRockAction) return exploreRockAction;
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
      const deliverOreAction = deliverOre(context, {
        raw,
        delivering,
        ore,
        exp,
        iron,
        pause,
        // Smelting changes the form of the reserve, not its size. A
        // one-unit shortfall must not burn a whole coal for each ingot.
        wantIron:
          surfaceCargo && remainingIron > 0 ? Math.max(8, wantIron) : wantIron,
        free,
        take,
        nearby,
        returnForWorkshop,
        choices,
        total,
        materials,
        capacity,
        smeltable,
        prospecting: this.prospect,
      });
      if (deliverOreAction !== undefined) return deliverOreAction ?? undefined;
    }
    if (deferredMeal) return choose(deferredMeal, "食料の補充");
    if (afterFaceSearch) return choose(afterFaceSearch, "不足品の在庫確認");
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
    const prospect = prospectSearch(context, {
      firstStore,
      table,
      wantIron,
      shortOnFood,
      fedForWork,
      smeltable,
      free,
      exp,
      landing,
      noFoodLead,
      workEligible,
      shelter,
      canProbe,
      workshopReturn,
      prospecting: this.prospect,
    });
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
    const canReturnForBatch =
      !!distantReceipt &&
      fedForWork &&
      !breakingOff &&
      !threatened &&
      !v.self.inWater;
    const essentialSuppliesAction = essentialSupplies(context, {
      needs,
      distantReceipt: canReturnForBatch,
      total,
      sources,
      drop,
      gatherBerries,
      wood,
      choices,
      batchWork,
      free,
      take,
      materials,
      tree,
      cobble,
      stoneSource,
      naturalStone,
      returnForWorkshop,
    });
    if (essentialSuppliesAction) return essentialSuppliesAction;
    const alternateRouteAction = alternateRoute(context, {
      fedForWork,
      exp,
      supplyTurn,
      atOre,
      patch,
      prepareRepair,
      free,
      drop,
      fallenLogs,
      tree,
      wantIron,
      needs,
      prospect,
      iron,
      prospecting: this.prospect,
    });
    if (alternateRouteAction) return alternateRouteAction;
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
    if (
      distantReceipt &&
      s.smelting === batch &&
      canReturnForBatch &&
      workEligible(distantReceipt)
    )
      return choose(
        distantReceipt,
        "加工品の回収",
        "前の作業場で加工結果を再確認",
      );
    if (fieldWait) checks.reject("食料", fieldWait);
    if (s.smelting) checks.reject("探索", "製錬を優先");
    else if (s.locks.includes("move_to"))
      checks.reject("探索", "移動の禁止設定");
    this.steps = 0;
    this.resting = weakened && c.food >= 18;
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
    interruptedByThreat: () => boolean | { id: number } = () => false,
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
    if (
      a.packedBench &&
      (op.kind !== "craft" ||
        op.item !== "torch" ||
        range(a.packedBench, before.position) > 4 ||
        w.block(a.packedBench) !== "crafting_table" ||
        packedTorches(w, before, availableStock(s, before, w)) !== op.count)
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
      !a.furnaceRecess &&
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
    if (a.furnaceRecess) {
      const verify = () => {
        const live = w.context();
        if (!a.workshop || !current() || !allowed(op, s, live.dimension))
          return false;
        const stock = availableStock(s, live, w);
        const step = furnaceRecess(s, w, live, a.workshop, stock);
        return (
          !!stock.furnace &&
          !!step &&
          step.expectedBlock === a.expectedBlock &&
          JSON.stringify(step.op) === JSON.stringify(op)
        );
      };
      if (!verify()) return;
      if (op.kind === "dig") confirmDig = verify;
    }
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
    const currentCamp = () => {
      if (!a.bedCamp) return;
      const site = workCamp(s, w, w.context());
      if (site && key(site.chest) === key(a.bedCamp)) return site;
    };
    if (a.bedCamp && !currentCamp()) return;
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
          site = currentCamp(),
          home = a.bedCamp ? site?.chest : s.landmarks?.home;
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
        const other = bedHead(s, w, live, op.position, site);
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
    if (op.kind === "dig" && a.oreScreen) {
      const verify = a.oreScreen;
      confirmDig = () => current() && s.mode === "auto" && verify();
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
        (!a.openingLog ||
          (w.block(a.openingLog) === stem.log &&
            allowed(
              { kind: "dig", position: a.openingLog },
              s,
              stem.dimension,
            ) &&
            !protectedHarvest(s, w, stem, a.openingLog))) &&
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
        : a.storage
          ? await stores.run(s, w, a, execute, current)
          : await execute(
              op,
              a.phase,
              a.expectedBlock,
              confirmDig,
              a.timberWater,
            ).then((v) => !!v && (op.kind !== "sleep" || v.self.sleeping)));
    if (!current()) {
      const journey = this.memory.timberTrip;
      const contact = !ok && op.kind === "move_to" && interruptedByThreat();
      if (typeof contact === "object" && routineWalk(a)) {
        let live: Context;
        try {
          live = w.context();
        } catch {
          return;
        }
        if (
          live.dimension === before.dimension &&
          live.health > 0 &&
          (!a.timberReturn ||
            Object.keys(live.stock).some(
              (k) => k.endsWith("_log") && live.stock[k],
            ))
        )
          this.lastContact = {
            id: contact.id,
            at: { ...live.position },
            dimension: live.dimension,
            until: Date.now() + 15000,
          };
      }
      if (
        !ok &&
        op.kind === "move_to" &&
        journey?.returning &&
        a.timberReturn &&
        key(a.timberReturn) === key(journey.target) &&
        contact
      ) {
        // An interrupted empty return has no cargo to deliver. Release the
        // stale destination, retaining the missed tree's cooldown.
        let live: Context;
        try {
          live = w.context();
        } catch {
          return;
        }
        if (
          live.dimension === journey.dimension &&
          live.health > 0 &&
          !Object.keys(live.stock).some(
            (k) => k.endsWith("_log") && live.stock[k],
          )
        ) {
          const now = Date.now();
          this.memory.deferTree(journey.dimension, journey.target, now);
          if (
            live.health >= recoveryHealth &&
            now < journey.until &&
            journey.legs < 14 &&
            !journey.spareUntil &&
            !journey.fuel
          ) {
            journey.returning = false;
            journey.interruptedReturn = true;
          } else this.memory.timberTrip = undefined;
        }
        return;
      }
      // Contact or damage can replace dispatch before normal move failure
      // handling. Remember only this unconfirmed approach, never a field
      // visit. Death discards this planner. Hunger damage at zero food
      // must not keep the only route to food on cooldown.
      if (
        !ok &&
        (a.visitField || a.fieldDestination) &&
        op.kind === "move_to"
      ) {
        let live: Context;
        try {
          live = w.context();
        } catch {
          // Disconnection can also cancel dispatch. No observation, no miss.
          return;
        }
        if (live.dimension === before.dimension && live.health > 0) {
          if (a.fieldDestination) {
            // A waypoint is not a visit. Avoid the interrupted corridor
            // briefly, without putting the only staircase on a minute timer.
            if (
              contact ||
              (live.food > 0 && before.food > 0 && live.health < before.health)
            )
              this.fieldLeg = {
                dimension: live.dimension,
                plant: a.fieldDestination,
                via: cell(op.position),
                until: Date.now() + 10000,
              };
            return;
          }
          if (
            live.food > 0 &&
            before.food > 0 &&
            (live.health < before.health || contact)
          )
            this.failures.set(JSON.stringify(op), Date.now() + failureRetryMs);
          // Hunger damage is not evidence of a blocked route. Actual
          // contact can redirect us, but must never remove the last option.
          if (contact)
            this.fieldContact = {
              dimension: live.dimension,
              target: cell(op.position),
              until: Date.now() + failureRetryMs,
            };
        }
      }
      return;
    }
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
      if (ok) {
        delete this.fieldLeg;
        delete this.fieldContact;
        this.fieldCheck = Date.now() + 180000;
        const free = availableStock(s, live, w);
        this.fieldHadFertilizer = (free.bone ?? 0) + (free.bone_meal ?? 0) > 0;
      }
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
        ok = w.block(op.position) === op.item;
        if (op.item === "chest" && key(op.position) === key(offset(r.chest)))
          stores.placed(s, before, r.chest, op.position, ok);
        else if (ok && !r.placed.includes(op.item)) r.placed.push(op.item);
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
        this.memory.trunk = stem;
        if (
          a.expectedBlock === stem.log &&
          op.position.x === stem.root.x &&
          op.position.z === stem.root.z
        ) {
          // The previous log may be picked up during the final cut. Track
          // the same column's confirmed cuts, not just the last stock delta.
          // Only an observed drop above the cleared stump can trigger pickup.
          const previous = this.memory.lastLog;
          const held = before.stock[stem.log] ?? 0;
          this.memory.lastLog = {
            tree: stem,
            expected:
              Math.max(
                held,
                previous?.tree === stem ? previous.expected : held,
              ) + 1,
            until: Date.now() + 2500,
          };
        } else this.memory.lastLog = undefined;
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
      this.memory.shores.push({
        p: a.shore,
        dimension: before.dimension,
        until: Date.now() + 240000,
      });
      this.memory.nextShore = Date.now() + 60000;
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
      if (
        ok &&
        a.survey &&
        a.via &&
        a.relayWaypointFor &&
        s.relay?.dimension === after.dimension &&
        key(s.relay.work) === key(a.relayWaypointFor) &&
        range(after.position, s.relay.work) <
          range(before.position, s.relay.work) - 2
      ) {
        const direct = move(s.relay.work, "", 0.45).op;
        if (direct && reopenApproach(s, w, after, direct))
          this.failures.delete(JSON.stringify(direct));
      }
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
      // The workshop can be several legs away. A confirmed return
      // from a dry tip to its own entrance already ends that heading.
      const e = s.experience;
      if (
        ok &&
        a.survey &&
        e?.depart &&
        e.passage?.walked &&
        e.dimension === after.dimension &&
        e.passage.at >= e.depart &&
        e.passage.at <= Date.now() &&
        (e.oreCutAt ?? 0) < e.passage.at
      ) {
        const { origin, dx, dz, walkedTo } = e.passage;
        const at = key(cell(after.position));
        const toRelay =
          s.relay && (a.retrace ?? a.relayEntry) && at === key(s.relay.work);
        const toMouth =
          a.surveyRetreat &&
          before.health >= 14 &&
          before.food >= 14 &&
          (before.stock.torch ?? 0) > 4 &&
          !a.refillStep &&
          walkedTo &&
          at === key(origin) &&
          key(cell(before.position)) ===
            key(offset(origin, dx * walkedTo, 0, dz * walkedTo));
        if (toRelay || toMouth) deferPassage(e, e.passage, Date.now());
      }
      if (a.survey)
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
        ...(a.oreSight === "camera" ? { recheck: a.expectedBlock } : {}),
        ...(a.oreSight === "survey" && !a.veinTarget
          ? { surveyed: a.expectedBlock }
          : {}),
        until: Date.now() + 15000,
        dimension: before.dimension,
      };
    }
    if (this.oreArrival && (op.kind === "look" || op.kind === "dig")) {
      delete this.oreArrival.recheck;
      // Retain the original sighting and deadline only for a confirmed
      // opening. Never use it to authorize a blind cut of the ore.
      if (
        ok &&
        op.kind === "dig" &&
        a.oreScreen &&
        a.remainingScreen &&
        /^(air|cave_air|void_air)$/u.test(w.block(op.position) ?? "")
      )
        this.oreArrival.remainingScreen = a.remainingScreen;
      else delete this.oreArrival.surveyed;
    }
    if (
      this.oreArrival &&
      (!ok ||
        op.kind === "collect_item" ||
        (op.kind === "move_to" && !a.expectedBlock))
    )
      this.oreArrival = undefined;
    const base = a.fieldTimber
      ? (this.memory.timberTrip?.home ?? before.position)
      : a.surfaceFuel
        ? surfaceBase(s)
        : (residence(s, w, before)?.work ?? surfaceBase(s));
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
        ((a.bedding || a.repairWood || a.fieldTimber) &&
          op.kind === "move_to") ||
        distance > 24 ||
        this.memory.timberTrip ||
        a.surfaceFuel ||
        a.relayFuel ||
        a.kilnFuel ||
        a.spareUntil
      ) {
        const surface = surfaceBase(s);
        this.memory.timberTrip ??= {
          home: base,
          ...(a.fieldTimber ? { fieldTimber: true as const } : {}),
          surfaceDeparture: !!surface && surface.y - before.position.y < 8,
          ...(a.surfaceFuel ? { surfaceFuel: true as const } : {}),
          ...(a.relayFuel ? { relayFuel: true as const } : {}),
          dimension: before.dimension,
          limit: distance + 4,
          target: a.timber,
          until: Date.now() + 120000,
          legs: 0,
          returning: false,
        };
        delete this.memory.timberTrip.interruptedReturn;
        this.memory.timberTrip.legs++;
        this.memory.timberTrip.target = a.timber;
        if (a.spareUntil) this.memory.timberTrip.spareUntil ??= a.spareUntil;
        if (a.repairWood) this.memory.timberTrip.repairWood = a.repairWood;
        if (a.kilnFuel)
          this.memory.timberTrip.fuel ??= {
            until: Date.now() + 120000,
            units: a.kilnFuel,
          };
        if (!ok && op.kind === "dig") {
          // Replan on site using the remaining trip budget. The next
          // decision still checks threats, supplies and the return route.
          this.memory.deferTree(before.dimension, a.timber, Date.now());
        } else if (
          !ok ||
          (op.kind === "dig" && !a.expectedBlock?.endsWith("_leaves"))
        )
          this.memory.timberTrip.returning = true;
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
        if (
          ok &&
          a.firstField &&
          (!s.garden ||
            (s.garden.dimension === before.dimension &&
              gardenLost(w, s.garden)))
        )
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
      if (op.kind === "collect_item" && a.pickupAt) {
        const end = w.context();
        failedRecoveryPickup(a.loss, end, a.pickupAt, op.entityId);
        if (
          end.dimension === before.dimension &&
          end.health > 0 &&
          a.pickupName &&
          (end.stock[a.pickupName] ?? 0) <= (before.stock[a.pickupName] ?? 0)
        )
          noteWetMiss(
            s,
            w,
            end.dimension,
            before.position,
            end.position,
            a.pickupAt,
          );
      }
      const closer =
        op.kind === "move_to" &&
        range(w.context().position, a.loss.site) + 2 <
          range(before.position, a.loss.site);
      a.loss.failed = !closer;
    }
    if ("bed" in a) {
      if (!ok && !a.exitStep) {
        // An unfinished approach may have already reached interaction range.
        // Leave sleep itself to a fresh observation of both halves of the bed.
        const at = w.context();
        const reached =
          op.kind === "move_to" &&
          a.voluntaryRest &&
          at.dimension === before.dimension &&
          inBedRange(at.position, a.bed);
        if (reached) {
          // The next wake precedes the movement retry. Keep idle exploration
          // from taking over while we wait for that fresh decision.
          this.awaitingBedtime = true;
        } else {
          this.beds.set(key(a.bed), Date.now() + 60000);
          if (op.kind === "move_to")
            this.blockedExit = {
              from: { ...before.position },
              toward: a.bed,
              dimension: before.dimension,
              failures: (this.blockedExit?.failures ?? 0) + 1,
              until: Date.now() + 60000,
            };
        }
      }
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
      if (
        op.kind === "move_to" &&
        a.expectedBlock &&
        oreTier(a.expectedBlock) > 0
      ) {
        const after = w.context();
        const remaining = range(after.position, op.position);
        // Keep the failed destination on cooldown. If the walk got close,
        // recheck once from here and route to a different, connected stand
        // only after a new sighting. A failed detour cannot renew the look.
        const near =
          a.oreSight &&
          !a.veinTarget &&
          before.dimension === after.dimension &&
          remaining <= oreRecheckRange &&
          remaining < range(before.position, op.position) - 2;
        this.missedVein = {
          dimension: before.dimension,
          from: near ? after.position : before.position,
          ...(a.veinTarget &&
          range(before.position, a.veinTarget) <= oreRecheckRange
            ? { failedStand: true as const }
            : {}),
          target: a.veinTarget ?? cell(op.position),
          until: Date.now() + failureRetryMs,
        };
        if (near)
          this.oreArrival = {
            dimension: after.dimension,
            target: op.position,
            recheck: a.expectedBlock,
            until: Date.now() + 15000,
          };
      }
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
      // Optional labels track failed stands in Stores. The same open may
      // still be needed immediately for food or equipment.
      if (!(op.kind === "open_window" && a.storage && a.displayUse))
        this.failures.set(JSON.stringify(op), until);
      if (op.kind === "move_to") this.repeatUntil = until;
      // Keep the failed destination on cooldown. A swimming player
      // needs the next bank check before idle collection can take over.
      this.after = a.swim ? 0 : Date.now() + 500;
    }
    return ok;
  }
}
