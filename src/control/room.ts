import type { Action } from "./provision-action.js";
import { rememberStump } from "./reforestation.js";
import { canLight } from "./lighting.js";
import { RiverTravel } from "./river.js";
import { distance, reservedSite } from "./homestead.js";
import {
  address,
  observe,
  record,
  isIronDrop,
  recordAutomaticPickup,
  recordPassiveIron,
} from "./outcomes.js";
import { isDeepStrictEqual } from "node:util";
import {
  hasMeal,
  type AnimalContext,
} from "../decision/animal-conservation.js";
import {
  canSource,
  materialGap,
  materialStatus,
  openMaterial,
  revisitPacking,
} from "./materials.js";
import { questionHealth } from "./question-health.js";
import { patrolWaypoint } from "./prospect.js";
import {
  contestedLoss,
  noteWetMiss,
  stalledWetPickup,
  lossThreatRange,
  nearLoss,
  observeLossThreat,
} from "./recovery.js";
import type { Blast } from "../minecraft/blast-observer.js";
import { reconcileRepairs, recordBlast } from "./repair.js";
import {
  availableStock,
  Provisioner,
  quickPickup,
  type SupplyTrace,
} from "./provision.js";
import { canReceiveCraft } from "../minecraft/pickup-space.js";
import { Stores, type Trip } from "./storage.js";
import { fertilizer } from "./farm.js";
import { placedName } from "../minecraft/planting.js";
import {
  asPlan,
  consultHistory,
  questionRoot,
  isGo,
  localTask,
  localEdit,
  inquiry,
  sessionJobs,
  taskName,
  isTaskTurn,
  type Direction,
} from "./dialogue.js";

import {
  reconcileMaterialQuestion,
  revise,
  rememberPlan,
  unfinished,
} from "./queue.js";
import type { Recorder } from "../dashboard/recorder.js";
import type { CompanionAgent, Suggestion } from "../player/agent.js";
import {
  assertNoCredentialLikeContent,
  type CompanionStore,
} from "../player/store.js";
import { key, type Point, isAir } from "../minecraft/survey.js";
import type {
  DeathContext,
  PlayerOperationResult,
  PassivePickup,
  PlayerOperation,
  PlayerBodyObservation,
} from "../minecraft/player-body.js";
import {
  roomSchema,
  envelope,
  inside,
  volume,
  box,
  type Job,
  type Plan,
  type Message,
  type RoomState,
  type Cell,
  type Design,
  type Stock,
} from "./model.js";
import {
  estimate,
  materialQuestion,
  shearable,
  supportTable,
  offLimits,
  move,
  allowed,
  due,
  order,
  step,
  sleepPlan,
  allocate,
  version,
  type World,
  type Harvest,
  atWaypoint,
  afterTreeStep,
  continueTree,
} from "./planning.js";

interface Operator {
  interrupted(): void;
  stop(): Promise<boolean>;
  resume(): Promise<boolean>;
  stopped(): boolean;
}
export type Execute = (
  op: PlayerOperation,
  phase: string,
  expected?: string,
  confirmTarget?: () => boolean,
  timberWater?: Point[],
  boatCourse?: Point,
) => Promise<PlayerBodyObservation | null>;

function expand(d: NonNullable<Suggestion["design"]>): Design {
  const blocks = new Map<string, Cell>();
  for (const part of d.parts)
    for (const p of box(part)) {
      if (
        part.hollow &&
        (["x", "y", "z"] as const).every(
          (k) => p[k] !== part.a[k] && p[k] !== part.b[k],
        )
      )
        continue;
      if (isAir(part.item)) blocks.delete(key(p));
      else blocks.set(key(p), { ...p, item: part.item, stage: part.stage });
      if (blocks.size > 4096) throw Error();
    }
  if (!blocks.size) throw Error();
  return { title: d.title, cells: [...blocks.values()] };
}

export class ControlRoom {
  private data: RoomState;
  private conversation: AbortController | undefined;
  private running: number | undefined;
  private selected: PlayerOperation | undefined;
  private revision = Math.floor(Date.now() / 1000);
  private lastSample = 0;
  private lastUsage = 0;
  private stores = new Stores();
  private harvests = new WeakMap<Job, Harvest>();
  private provisioner = new Provisioner();
  private choices = new WeakMap<
    object,
    {
      id: number | undefined;
      before: ReturnType<typeof observe>;
      at: number;
      ironPickup?: number;
    }
  >();

  private supplying?:
    { title: string; phase: string; trace?: SupplyTrace } | undefined;
  get questionHealth() {
    return questionHealth(this.data, Date.now());
  }
  get decisions() {
    return this.provisioner.decisions;
  }
  get upkeep() {
    const a = this.provisioner.assessment;
    return a &&
      !this.supplying &&
      !this.idle &&
      a.dimension === this.world.context().dimension
      ? a
      : undefined;
  }
  get dailyTask() {
    return this.supplying;
  }
  get awaitingBedtime() {
    return (
      this.mode === "auto" &&
      this.provisioner.awaitingBedtime &&
      !this.provisionDue
    );
  }
  get awaitingHarvest() {
    return (
      this.mode === "auto" &&
      this.provisioner.awaitingHarvest &&
      !this.provisionDue
    );
  }
  get awaitingSmelt() {
    return (
      this.mode === "auto" &&
      !!this.data.smelting &&
      this.data.smelting.check > Date.now()
    );
  }
  followPursuer(contact: () => boolean) {
    this.provisioner.followPursuer(contact);
  }
  get awaitingCover() {
    if (
      this.mode !== "auto" ||
      (this.provisionDue && !this.provisioner.inCover)
    )
      return false;
    const c = this.world.context();
    return [this.data.hut, this.data.mineHut].some(
      (h) =>
        h?.dimension === c.dimension &&
        Math.hypot(
          c.position.x - h.inside.x - 0.5,
          c.position.y - h.inside.y,
          c.position.z - h.inside.z - 0.5,
        ) < 0.8 &&
        this.world.hutDoor?.(h.door)?.open === false,
    );
  }
  wakeAtHutEntrance() {
    const c = this.world.context();
    for (const h of [this.data.hut, this.data.mineHut]) {
      if (
        h?.dimension === c.dimension &&
        [h.outside, h.door, h.inside].some(
          (p) =>
            Math.hypot(
              c.position.x - p.x - 0.5,
              c.position.y - p.y,
              c.position.z - p.z - 0.5,
            ) < 0.8,
        ) &&
        this.world.hutDoor?.(h.door)
      ) {
        this.provisioner.wakeForCover();
        return true;
      }
    }
    return false;
  }
  get provisionDue() {
    return this.mode === "auto" && this.provisioner.due(this.world);
  }
  rememberCut(dimension: string, root: Point, log: string) {
    if (rememberStump(this.data, dimension, root, log)) this.save();
  }
  quickPickup(from: Point, p: Point) {
    return quickPickup(from, p);
  }
  notePassivePickup(pickup: PassivePickup) {
    const e = this.data.experience;
    if (e && recordPassiveIron(e, pickup)) this.save();
  }
  noteAutomaticPickup(id: string, result: PlayerOperationResult) {
    const updated = recordAutomaticPickup(this.data.experience, id, result);
    if (!updated) return;
    this.data.experience = updated;
    this.save();
  }
  observedEmpty(p: Point, dimension: string) {
    return this.stores.observedEmpty(p, dimension);
  }
  noteInspection(p: Point, view: PlayerBodyObservation) {
    if (
      view.window &&
      this.stores.noteInspection(p, view.dimension, view.window)
    ) {
      const mate = this.data.storageMemory?.[0]?.mate;
      this.save();
      return mate;
    }
    return undefined;
  }
  observedMissing(
    p: Point,
    dimension: string,
    matches: (name: string) => boolean,
  ) {
    return this.stores.observedMissing(p, dimension, matches);
  }
  provision(
    view: PlayerBodyObservation,
    unsafe: (p: Point) => boolean,
    stage: "preview" | "selection" = "selection",
    indoors?: (point: Point) => boolean,
    checkEmergencyMeal = false,
    healingAfterMeal = false,
  ): Action | undefined {
    if (
      !this.provisionDue ||
      this.running ||
      this.idle ||
      this.ready() ||
      this.store.snapshot().stopped
    )
      return;
    const garden = this.data.garden;
    const priorOrder = this.data.expedition;
    const priorDeparture = this.data.experience?.depart;
    const priorAlarm = this.data.experience?.alarm ?? "";
    const count = this.data.repairs.length;
    const action = this.provisioner.next(
      this.data,
      this.world,
      this.world.context(),
      view,
      this.stores,
      unsafe,
      stage,
      indoors,
      checkEmergencyMeal,
      healingAfterMeal,
    );
    if (stage === "selection" && action?.miningJob) {
      const target = this.data.jobs.find((j) => j.id === action.miningJob);
      if (target && target.phase !== action.phase) {
        target.phase = action.phase;
        this.save();
      }
    }
    const row = this.provisioner.decisions[0];
    if (row) {
      const before = observe(this.world.context(), view);
      const id = this.store.life.add(row, before);
      this.store.deaths.supply(
        row,
        id,
        this.provisioner.awaitingHarvest,
        action,
      );
      if (action && stage === "selection") {
        const op = action.op;
        const iron =
          op?.kind === "collect_item" &&
          view.perception.nearbyDroppedItems?.entities.some(
            (d) =>
              d.id === op.entityId && isIronDrop(d.droppedItem?.name ?? ""),
          );
        this.choices.set(action, {
          id,
          before,
          at: row.at,
          ...(iron ? { ironPickup: op.entityId } : {}),
        });
      }
    }
    if (count !== this.data.repairs.length) {
      this.log(
        "拠点修繕・現地照合後の候補 " + String(this.data.repairs.length),
      );
      this.save();
    }
    if (
      // A preview may be the only observation during a long idle stretch.
      // Save alarm transitions even when there is no action to finish.
      priorAlarm !== (this.data.experience?.alarm ?? "") ||
      priorOrder !== this.data.expedition ||
      (stage === "selection" && !priorDeparture && this.data.experience?.depart)
    )
      this.save();
    if (garden !== this.data.garden && this.data.garden) {
      this.log(
        "既存の畑と水源を確認・小麦の計画区画 " +
          String(this.data.garden.plots.length) +
          " 株",
      );
      this.save();
    }
    return action;
  }
  noteBlast(event: Blast) {
    if (
      this.store.snapshot().stopped ||
      this.world.context().dimension !== event.dimension
    )
      return;
    if (
      !this.data.landmarks?.home &&
      !this.data.landmarks?.bed &&
      ["overworld", "minecraft:overworld"].includes(event.dimension)
    ) {
      const home = this.world.baseChests?.()[0];
      if (home) this.rememberLandmarks({ ...this.data.landmarks, home });
    }
    const count = recordBlast(this.data, this.world, event);
    if (count) {
      this.log("拠点付近で爆発とクリーパーを観測・修繕候補 " + String(count));
      this.save();
    }
  }
  private readonly river = new RiverTravel();
  private observeTravel(dispatch: Execute, current: () => boolean): Execute {
    return async (...args) => {
      if (args[0].kind !== "move_to") return dispatch(...args);
      if (
        this.world.riverCell &&
        !args[4] &&
        !(await this.river.prepare(
          this.data,
          this.world,
          this.stores,
          args[0],
          dispatch,
          current,
          () => this.save(),
          () => availableStock(this.data, this.world.context(), this.world),
        ))
      )
        return null;
      if (!current()) return null;
      if (!this.world.watchFootfalls) return dispatch(...args);
      let finish;
      try {
        finish = this.world.watchFootfalls();
      } catch {
        return dispatch(...args);
      }
      let view: PlayerBodyObservation | null = null;
      try {
        view = await dispatch(...args);
        return view;
      } finally {
        const trail = finish();
        if (
          view &&
          trail?.dimension === view.dimension &&
          current() &&
          this.store.traffic.record(trail)
        ) {
          const dimension = trail.dimension;
          const zones = this.data.zones.filter(
            (z) => z.dimension === dimension,
          );
          const reviews = this.store.traffic.review(dimension, {
            stair: (p) => this.world.roadSite?.(p),
            block: (p) => this.world.block(p),
            forbidden: (p) => offLimits(p, zones),
            reserved: (p) =>
              reservedSite(this.data, dimension, p) ||
              this.data.repairs.some(
                (r) => r.dimension === dimension && distance(r.position, p) < 4,
              ),
          });
          if (reviews) this.provisioner.roads.consider(dimension, reviews);
        }
      }
    };
  }
  async supply(
    action: Parameters<Provisioner["run"]>[0],
    execute: Execute,
    current: () => boolean,
    interruptedByThreat: () => boolean | { id: number } = () => false,
  ) {
    if (
      this.ready() ||
      this.idle ||
      this.store.snapshot().stopped ||
      !current()
    )
      return;
    const choice = this.choices.get(action);
    const planner = this.provisioner;
    const operations: { id: string; kind: string; status: string }[] = [];
    const observed: {
      view?: PlayerBodyObservation | null;
      ironMiss?: boolean;
      oreCut?: boolean;
      missedRelay?: boolean;
    } = {};
    // Reactive defense is dispatched separately. Skip explicit retreats,
    // escape from a drop or water, and recovery of inventory after death.
    const dispatch =
      action.retreat ||
      action.exitGuard ||
      action.swim ||
      action.passage ||
      "loss" in action ||
      ("exitStep" in action && action.exitStep)
        ? execute
        : this.observeTravel(execute, current);
    let settledCraftMiss = false;
    const tracked: Execute = async (...args) => {
      const old = this.store.snapshot().lastOutcome?.operationId;
      const op = args[0];
      const ore =
        op.kind === "dig" &&
        action.op?.kind === "dig" &&
        isDeepStrictEqual(op, action.op) &&
        /^(?:deepslate_)?iron_ore$/u.test(action.expectedBlock ?? "") &&
        this.world.block(op.position) === action.expectedBlock;
      observed.oreCut = false;
      const view = await dispatch(...args);
      observed.view = view;
      const actual = this.store.snapshot().lastOutcome;
      if (
        actual &&
        old !== actual.operationId &&
        isDeepStrictEqual(actual.operation, args[0])
      ) {
        observed.missedRelay =
          action.timberRelay === true &&
          actual.operation.kind === "move_to" &&
          (actual.status === "failed" || actual.status === "interrupted") &&
          actual.bodyEvidence?.sameLife === true &&
          !actual.bodyEvidence.recoveryRequired;
        observed.oreCut =
          ore &&
          actual.status === "successful" &&
          actual.bodyEvidence?.sameLife === true &&
          actual.bodyEvidence.recoveryRequired === false &&
          current() &&
          /^(air|cave_air|void_air)$/u.test(
            this.world.block(op.position) ?? "",
          );
        observed.ironMiss =
          actual.operation.kind === "collect_item" &&
          actual.operation.entityId === choice?.ironPickup &&
          actual.status === "failed" &&
          actual.bodyEvidence?.sameLife === true &&
          actual.bodyEvidence.recoveryRequired === false;
        settledCraftMiss =
          actual.operation.kind === "craft" &&
          actual.status === "unverified" &&
          actual.bodyEvidence?.sameLife === true &&
          actual.bodyEvidence.recoveryRequired === false;
        operations.push({
          id: actual.operationId,
          kind: actual.operation.kind,
          status: actual.status,
        });
      }
      return view;
    };
    let confirmed = false;
    try {
      this.supplying = {
        title:
          "garden" in action
            ? "農地の拡張"
            : "repair" in action
              ? "拠点の修繕"
              : "bed" in action
                ? "安全な場所で休む"
                : "loss" in action
                  ? "落とした所持品の回収"
                  : "生活物資の調達",
        phase: action.phase,
        ...(action.trace ? { trace: action.trace } : {}),
      };
      confirmed =
        (await planner.run(
          action,
          this.data,
          this.world,
          this.stores,
          tracked,
          current,
          () => settledCraftMiss,
          interruptedByThreat,
        )) === true;
    } finally {
      this.supplying = undefined;
      const e = this.data.experience;
      if (choice && e) {
        this.choices.delete(action);
        // A cancelled move can be finalized after the client disconnected.
        // Only read a live context when it contributes to the record.
        const now = Date.now(),
          active = current(),
          c =
            active || observed.missedRelay || action.op?.kind === "collect_item"
              ? this.world.context()
              : undefined;
        const after =
          active &&
          c &&
          (observed.view ?? observed.ironMiss) &&
          c.dimension === e.dimension
            ? observe(c, observed.view ?? undefined)
            : null;
        const op = action.op;
        const missedRelaySite =
          observed.missedRelay &&
          c &&
          op?.kind === "move_to" &&
          c.dimension === e.dimension &&
          c.health > 0
            ? address("timber-relay", op.position)
            : "";
        const site =
          "survey" in action && action.returning && !action.via
            ? "home/return"
            : action.survey && !action.returning
              ? address(
                  action.gallery
                    ? "gallery"
                    : action.stairSteps
                      ? "stairs"
                      : "surface",
                  action.survey,
                )
              : op?.kind === "move_to" && (action.timber || "furnace" in action)
                ? address(action.timber ? "timber" : "kiln", op.position)
                : "storage" in action
                  ? address("storage", action.storage.position)
                  : op?.kind === "dig"
                    ? address(
                        action.probe &&
                          action.expectedBlock !== "torch" &&
                          action.expectedBlock !== "cobblestone"
                          ? "probe"
                          : "dig",
                        op.position,
                      )
                    : op?.kind === "collect_item" && c
                      ? address("pickup", c.position)
                      : missedRelaySite;
        const road = action.maintenance?.report;
        const id =
          planner === this.provisioner &&
          (!road || road.result === "arrived" || road.result === "missed")
            ? operations.at(-1)?.id
            : undefined;
        const transition = id
          ? record(
              e,
              id,
              site,
              "furnace" in action ? "smelt" : (op?.kind ?? ""),
              choice.before,
              after ?? undefined,
              confirmed,
              choice.at,
              now,
              observed.ironMiss,
              observed.oreCut,
            )
          : undefined;
        if (choice.id !== undefined)
          this.store.life.finish(choice.id, {
            ...(road ? { road } : {}),
            ended: now,
            ...(transition ? { transition } : {}),
            result: id ? e.result : "実行未確認",
            operations,
            after,
          });
      }
      this.save();
    }
  }
  private fertilizerAfter = 0;
  constructor(
    private store: CompanionStore,
    private world: World,
    private agent: Pick<CompanionAgent, "consult" | "status">,
    private recorder?: Recorder,
  ) {
    this.data = roomSchema.parse(store.readRoom());
    this.stores.bind(this.data, this.world);
    for (const j of this.data.jobs)
      if (j.status === "working") {
        if (j.intent.kind === "control")
          this.ask(j, "手動操作の結果が不明です。再試行しますか");
        else j.status = "queued";
      }
    let repaired = reconcileRepairs(this.data);
    for (const child of this.data.jobs)
      if (reconcileMaterialQuestion(this.data, child)) repaired = true;
    if (repaired) this.save();
  }
  get landmarks() {
    return this.data.landmarks;
  }
  rememberLandmarks(value: NonNullable<RoomState["landmarks"]>) {
    if (isDeepStrictEqual(value, this.data.landmarks)) return;
    this.data.landmarks = { ...value };
    this.save();
  }
  get mode() {
    return this.data.mode;
  }
  private currentJob() {
    const live = this.data.jobs.filter(unfinished).sort(order);
    const parents = new Set(live.filter((j) => !j.cycles).map((j) => j.parent));
    const active = live.filter((j) => !parents.has(j.id));
    return (
      live.find((j) => j.id === this.running) ??
      active.find((j) => j.status === "working") ??
      active.find((j) => j.status === "queued" && j.triggered) ??
      active.find((j) => j.status === "queued") ??
      active.find((j) => j.intent.kind !== "control") ??
      active[0] ??
      live[0]
    );
  }
  progress() {
    const j = this.currentJob() ?? this.data.jobs[0];
    const design = j && version(this.data, j);
    return j
      ? {
          id: j.id,
          title: j.title,
          goal:
            this.data.jobs.find((x) => x.id === j.parent)?.title ??
            (design ? design.title + "を建築" : j.title),
          condition: j.goal,
          supply:
            j.intent.kind === "supply"
              ? { item: j.intent.item, count: j.intent.count }
              : undefined,
          cultivation:
            j.intent.kind === "farm" && j.field
              ? {
                  stage: j.field.stage,
                  finish: j.intent.finish,
                  store: j.intent.store,
                  count: j.intent.count,
                  sown: j.field.sown.length,
                  harvested: j.field.harvested.length,
                }
              : undefined,
          // Snapshot primitives only: the replay must not observe later mutations.
          family: this.data.jobs
            .filter(
              (x) =>
                x.id !== j.id &&
                (x.parent === (j.parent ?? j.id) || x.parent === j.id),
            )
            .slice(0, 8)
            .map((x) => ({
              title: x.title,
              status: x.status,
              child: x.parent === j.id,
            })),
          parentTitle: this.data.jobs.find((x) => x.id === j.parent)?.title,
          selected: this.selected,
          phase: j.phase,
          status: j.status,
          matched: j.matched,
          total:
            j.triggered || j.status === "done"
              ? j.intent.kind === "farm"
                ? j.intent.count
                : design?.cells.length
              : undefined,
          tries: j.tries,
          cursor: j.cursor,
          cycles: j.cycles,
        }
      : null;
  }
  private save() {
    try {
      this.store.writeRoom(this.data);
    } catch {
      this.cancel();
      this.data = roomSchema.parse(this.store.readRoom());
      reconcileRepairs(this.data);
      this.stores.bind(this.data, this.world);
      this.revision++;
      throw Error("Control state could not be saved");
    }
    this.revision++;
  }
  private log(text: string) {
    this.data.events.unshift({ at: Date.now(), text });
    this.data.events.length = Math.min(this.data.events.length, 400);
  }
  private post(
    topic: Message["topic"],
    text: string,
    fields: Partial<Message> = {},
  ) {
    assertNoCredentialLikeContent(text);
    const m: Message = {
      id: ++this.data.seq,
      at: Date.now(),
      topic,
      text,
      from: "system",
      thread: null,
      important: false,
      read: false,
      resolved: false,
      job: null,
      approval: null,
      proposal: null,
      proposalDimension: null,
      version: null,
      ...fields,
    };
    this.data.messages.unshift(m);
    if (this.data.messages.length > 400) {
      const index = this.data.messages.findLastIndex(
        (v) =>
          v.resolved || (!v.important && v.topic !== "question" && !v.proposal),
      );
      if (index >= 0) this.data.messages.splice(index, 1);
    }
    return m;
  }
  private readonly retries = new WeakMap<Job, Message>();
  private ask(j: Job, text: string, approval: string | null = null) {
    j.status = "waiting";
    rememberPlan(this.data, j, "確認待ち ・ " + text);
    j.phase = text;
    const previous = this.retries.get(j);
    this.retries.delete(j);
    if (
      previous &&
      !approval &&
      previous.resolved &&
      previous.text === j.title + " ・ " + text &&
      this.data.messages.includes(previous)
    ) {
      previous.resolved = false;
      previous.recheckedAt = Date.now();
      this.log("再確認 ・ 材料不足が継続 #" + String(j.id));
      return;
    }
    this.post("question", j.title + " ・ " + text, {
      job: j.id,
      important: true,
      approval,
      version: j.intent.kind === "build" ? j.intent.version : null,
    });
    this.log("確認待ち #" + String(j.id) + " " + text);
  }
  private register(design: Design, dimension: string) {
    if (
      this.data.versions.length >= 64 ||
      this.data.versions.reduce(
        (s, v) => s + v.design.cells.length,
        design.cells.length,
      ) > 32768
    )
      throw Error();
    const id = ++this.data.seq;
    this.data.versions.unshift({ id, at: Date.now(), dimension, design });
    this.log(
      "設計 v" +
        String(id) +
        " 保存 ・ " +
        String(design.cells.length) +
        " ブロック",
    );
    return id;
  }
  private add(plan: Plan, urgent: boolean, parent?: number) {
    const s = this.data,
      c = this.world.context(),
      i = plan.intent,
      t = plan.schedule;
    if ("a" in i && volume(i) > 4096) throw Error();
    if (i.kind === "farm" && i.store && ["sow", "mature"].includes(i.finish))
      throw Error();
    if (
      i.kind === "build" &&
      !s.versions.some((v) => v.id === i.version && v.dimension === c.dimension)
    )
      throw Error();
    if (
      t.when === "after" &&
      !s.jobs.some((j) => j.id === t.id && j.status !== "cancelled")
    )
      throw Error();
    if (s.jobs.length >= 128) {
      const old = s.jobs.findLastIndex(
        (j) =>
          ["done", "cancelled"].includes(j.status) &&
          !(t.when === "after" && t.id === j.id) &&
          !s.jobs.some(
            (k) =>
              k.parent === j.id ||
              (k.schedule.when === "after" && k.schedule.id === j.id),
          ),
      );
      if (old < 0) throw Error();
      s.jobs.splice(old, 1);
    }
    const start =
      t.when === "game"
        ? c.day * 24000 + t.tick + (t.tick < c.tick ? 24000 : 0)
        : 0;
    const job: Job = {
      ...plan,
      id: ++s.seq,
      dimension: c.dimension,
      status: "queued",
      next: 0,
      cursor: 0,
      tries: 0,
      start,
      urgent,
      phase: "待機",
      approved: [],
      skipped: [],
      cycles: 0,
      matched: 0,
      triggered: false,
    };
    const trace = this.recorder?.event(
      "指令",
      "受付 #" + String(job.id),
      { plan, urgent },
      parent,
    );
    if (trace) this.recorder?.link(job, trace);
    s.jobs.unshift(job);
    rememberPlan(s, job, urgent ? "即時割り込みで追加" : "作業を追加");
    this.log("受付 #" + String(job.id) + " " + plan.title);
    return job.id;
  }
  private resolveWait(
    j: Job,
    m: Message,
    action: "reject" | "accept" | "retry" | "resolve",
  ) {
    if (!unfinished(j) || m.resolved || j.status !== "waiting") throw Error();
    if (action === "reject" || action === "resolve") {
      revise(
        this.data,
        {
          op: "job",
          id: j.id,
          action: "cancel",
          priority: j.priority,
          deadline: j.deadline,
        },
        this.world.context(),
        "回答",
      );
    } else {
      // Keep one thread only for an unchanged shortage. Never reuse approval.
      if (
        action === "retry" &&
        !m.approval &&
        !m.proposal &&
        m.from === "system" &&
        /^[a-z_]+ が不足。/.test(j.phase)
      )
        this.retries.set(j, m);
      if (action === "accept" && m.approval) j.approved.push(m.approval);
      j.status = "queued";
      j.tries = 0;
      if (j.intent.kind === "sleep") j.cursor = 0;
      delete j.stall;
      j.next = 0;
      j.skipped = [];
      if (j.field) {
        j.field.check = 0;
        delete j.field.failedGather;
        j.field.unchanged = 0;
      }
      rememberPlan(
        this.data,
        j,
        action === "retry" ? "再試行 ・ 現地を照合" : "回答を受けて再確認",
      );
    }
    m.resolved = true;
    m.read = true;
  }
  private surroundings(position: Point) {
    const result = new Map<string, Point>();
    for (let r = 0; r <= 8; r++)
      for (let dx = -r; dx <= r; dx++)
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          for (const dy of [-1, 0, 1]) {
            const p = {
              x: Math.floor(position.x) + dx,
              y: Math.floor(position.y) + dy,
              z: Math.floor(position.z) + dz,
            };
            const name = this.world.block(p);
            if (name && !isAir(name) && !result.has(name) && result.size < 36)
              result.set(name, p);
          }
        }
    return Object.fromEntries(result);
  }
  private planUpdate(m: Message, proposal: Message["proposal"], d?: Direction) {
    const s = this.data,
      c = this.world.context();
    const control = d?.action;
    if (control === "accept" || control === "reject" || control === "retry") {
      const candidate = s.messages.find(
        (x) => x.id === d?.id && !x.resolved && x.from !== "owner",
      );
      if (candidate?.job) {
        const j = s.jobs.find(
          (x) => x.id === candidate.job && x.dimension === c.dimension,
        );
        if (
          !j ||
          candidate.topic !== "question" ||
          !m.text.normalize("NFKC").includes("#" + String(candidate.id))
        )
          throw Error();
        this.resolveWait(j, candidate, control);
        return (
          "#" +
          String(j.id) +
          (control === "reject" ? " を取り消しました" : " の対象を再確認します")
        );
      }
      if (
        !candidate ||
        candidate.job ||
        !candidate.proposal ||
        candidate.proposalDimension !== c.dimension
      )
        throw Error();
      if (control === "reject") {
        candidate.resolved = true;
        return "案を取り下げました";
      }
      proposal = candidate.proposal;
      d = undefined;
    }
    if (d?.id && d.action !== "start") {
      const j = s.jobs.find(
        (x) => x.id === d.id && unfinished(x) && x.dimension === c.dimension,
      );
      if (!j) throw Error();
      const action = d.action;
      if (
        action === "pause" ||
        action === "cancel" ||
        action === "resume" ||
        action === "interrupt" ||
        action === "edit"
      ) {
        return revise(
          s,
          {
            op: "job",
            id: j.id,
            action,
            priority: d.priority ?? j.priority,
            deadline: j.deadline,
          },
          c,
          "会話",
        );
      }
      if (
        action === "before" ||
        action === "after" ||
        action === "insert" ||
        action === "detach" ||
        action === "replace" ||
        action === "schedule"
      ) {
        return revise(
          s,
          {
            op: "arrange",
            action,
            id: j.id,
            other: d.other ?? undefined,
            schedule: d.schedule ?? undefined,
            intent: proposal ?? undefined,
            title: d.title ?? undefined,
          },
          c,
          "会話",
        );
      }
      throw Error();
    }
    if (!proposal || (d && d.action !== "start" && d.action !== "insert"))
      throw Error();
    const plan = asPlan(proposal, m.text, d);
    const parent =
      d?.action === "insert"
        ? s.jobs.find(
            (x) =>
              x.id === d.other && unfinished(x) && x.dimension === c.dimension,
          )
        : undefined;
    if (d?.action === "insert" && (!parent || plan.schedule.when === "after"))
      throw Error();
    const same = s.jobs.find(
      (j) =>
        unfinished(j) &&
        j.dimension === c.dimension &&
        j.parent === parent?.id &&
        isDeepStrictEqual(j.intent, proposal) &&
        isDeepStrictEqual(j.schedule, plan.schedule),
    );
    if (same) {
      if (control === "accept") {
        const pending = s.messages.find((x) => x.proposal === proposal);
        if (pending) pending.resolved = true;
      }
      return (
        "#" +
        String(same.id) +
        " に登録済みです。" +
        (m.channel === "game" ? same.status : same.phase)
      );
    }
    const id = this.add(
      plan,
      m.topic === "urgent" || /今すぐ|最優先|割り込/u.test(m.text),
    );
    const j = s.jobs[0];
    if (!j) throw Error();
    if (parent)
      revise(
        s,
        { op: "arrange", action: "insert", id, other: parent.id },
        c,
        "会話",
      );
    if (control === "accept" || control === "retry") {
      const pending = s.messages.find((x) => x.proposal === proposal);
      if (pending) pending.resolved = true;
    }
    return (
      "#" +
      String(id) +
      " 受付 ・ " +
      taskName(j.intent) +
      (parent ? " を #" + String(parent.id) + " の途中に追加" : "") +
      (s.mode === "pause" || (s.mode === "manual" && !j.urgent)
        ? "（運転モードにより待機）"
        : "")
    );
  }
  async gameRequest(text: string, operator: Operator) {
    const previous = this.data.messages.find((x) => x.channel === "game");
    if (
      !isTaskTurn(text) &&
      !(
        previous?.draft &&
        !previous.resolved &&
        Date.now() - previous.at < 45 * 60_000
      )
    )
      return;
    if (this.conversation && !localTask(text))
      return "前の確認が続いています。少し待ってください。";
    if (operator.stopped()) return;

    const msg = this.post("general", text.slice(0, 1600), {
      from: "owner",
      channel: "game",
      read: true,
    });
    this.save();
    // Local orders are synchronous and must not cancel a consultation in the other channel.
    const controller = new AbortController();
    this.conversation ??= controller;
    return (await this.reply(msg, controller.signal, operator)) ?? "";
  }
  private async reply(
    m: Message,
    signal: AbortSignal,
    operator: Operator,
    effort?: Parameters<CompanionAgent["consult"]>[2],
  ) {
    const channel = m.channel ?? "dashboard",
      game = channel === "game";
    let changed = false;
    const finish = (text: string, info: Partial<Message> = {}) => {
      const posted = this.post(info.draft ? "question" : m.topic, text, {
        thread: m.thread ?? m.id,
        from: "bot",
        channel,
        ...info,
      });
      const trace = this.recorder?.id(signal);
      if (trace) this.recorder?.link(posted, trace);
      return text;
    };
    try {
      const s = this.data,
        c = this.world.context();
      const selected = s.versions.find((v) => v.id === m.version);
      const history = consultHistory(s, m);
      const root = questionRoot(s, m);
      const subject = root && s.jobs.find((j) => j.id === root.job);
      const replyTo = root && {
        id: root.id,
        question: root.text,
        resolved: root.resolved,
        job: subject && {
          id: subject.id,
          intent: subject.intent,
          status: subject.status,
          phase: subject.phase,
        },
      };

      const pending = s.messages.filter(
        (x) =>
          !x.resolved &&
          x.from !== "owner" &&
          (x.proposal ?? x.approval ?? x.draft) &&
          (history.some((v) => v.id === x.id) ||
            (m.thread === null && x.approval !== null)) &&
          (x.channel ?? "dashboard") === channel &&
          m.at - x.at <= 45 * 60_000 &&
          x.id < m.id,
      );
      const active = this.currentJob();
      if (
        /^(?:今の|現在の)?(?:作業状況|進捗|何してる|何をしている)[？?。]*$/u.test(
          m.text,
        )
      ) {
        const j = active;
        return finish(
          j
            ? "#" +
                String(j.id) +
                " " +
                taskName(j.intent) +
                " ・ " +
                (game &&
                !(
                  j.intent.kind === "farm" &&
                  j.field?.stage === "grow" &&
                  j.phase.startsWith("成長待ち")
                )
                  ? j.status
                  : j.phase)
            : "現在、登録中の依頼はありません。",
        );
      }
      const reply =
        /^#(\d+)\s*(?:を)?(承認|却下|再試行|実行)(?:する|して|します)?[。!]?$/u.exec(
          m.text.normalize("NFKC").trim(),
        );
      if (reply) {
        const id = Number(reply[1]);
        const x = s.messages.find((v) => v.id === id && !v.resolved);
        if (!x || (!x.job && (x.channel ?? "dashboard") !== channel))
          throw Error();
        const result = this.planUpdate(m, null, {
          action:
            reply[2] === "却下"
              ? "reject"
              : reply[2] === "再試行"
                ? "retry"
                : "accept",
          id,
          other: null,
          title: null,
          priority: null,
          schedule: null,
        });
        changed = true;
        return finish(result);
      }
      const edit = localEdit(m.text, s.jobs);
      if (edit) {
        const result = revise(s, edit, c, "会話");
        changed = true;
        return finish("#" + String(edit.id) + " " + result);
      }
      if (
        /^(?:今は?|夜は?|夜に)?(?:ベッド[でにを]?)?(?:眠れる|眠れない|寝られる|寝れる|寝られない|寝れない|就寝できる|寝ることはできる|寝ることができる)(?:の|かな|のか|か|ですか)?[？?。]*$/u.test(
          m.text.trim(),
        )
      ) {
        const plan = sleepPlan(s, this.world, c);
        return finish(
          "地上世界の夜か雷雨なら、ベッドで眠れます。" +
            (plan.ask ??
              (plan.delay
                ? plan.phase + "。"
                : plan.op?.kind === "move_to"
                  ? "近くの空きベッドまで移動が必要です。"
                  : "近くに空きベッドを確認しました。")),
        );
      }
      // A bare crafting request in a missing-equipment thread refers to
      // the item, not a structure. Keep the original equip goal dependent on it.
      if (
        root &&
        !root.approval &&
        !root.resolved &&
        subject?.status === "waiting" &&
        subject.dimension === c.dimension &&
        subject.intent.kind === "equip" &&
        !c.stock[subject.intent.item] &&
        /^(?:それを|その装備を)?(?:作って|つくって|クラフトして|製作して|作成して|調達して|用意して|作れ|つくれ|クラフトしろ|製作しろ|作成しろ)(?:ください|ほしい|くれ|ね|よ)?[!。]*$/u.test(
          m.text.normalize("NFKC").trim(),
        )
      ) {
        const item = subject.intent.item;
        const result = this.planUpdate(
          m,
          { kind: "supply", item, count: 1 },
          {
            action: "insert",
            id: null,
            other: subject.id,
            title: null,
            priority: null,
            schedule: null,
          },
        );
        this.resolveWait(subject, root, "retry");
        changed = true;
        return finish(result + "。入手したら元の装備を再確認します。");
      }
      const gap =
        subject?.intent.kind === "supply" &&
        unfinished(subject) &&
        !root?.approval
          ? materialGap(subject, this.world, c)
          : undefined;
      if (
        subject &&
        gap &&
        ((isGo(m.text) && !pending.length) ||
          (/^(?:材料|原料|素材|不足|必要|何個|いくつ|どうやって|なぜ|どうして)/u.test(
            m.text.trim(),
          ) &&
            /[?？]|確認|教え|必要|不足/u.test(m.text)))
      ) {
        return finish(materialStatus(subject, gap));
      }
      const direct = localTask(m.text);
      if (direct) {
        if (direct.kind === "explore")
          direct.target = {
            x: Math.floor(c.position.x),
            y: Math.floor(c.position.y),
            z: Math.floor(c.position.z),
          };
        const result = this.planUpdate(m, direct);
        const clarified = pending.find(
          (x) =>
            x.draft &&
            x.id === history.at(-1)?.id &&
            x.proposal?.kind === direct.kind,
        );
        if (clarified) clarified.resolved = true;
        changed = true;
        return finish(result);
      }
      const go = isGo(m.text);
      const last = pending.find(
        (x) =>
          x.id === history.at(-1)?.id ||
          (m.thread !== null && x.thread === m.thread),
      );
      if (go && !last && !active)
        return finish("開始する依頼を一つ指定してください。", { draft: true });
      if (
        go &&
        last?.proposal &&
        last.proposalDimension === c.dimension &&
        (last.draft || last.draft === false)
      ) {
        if (
          subject &&
          gap &&
          last.proposal.kind === "supply" &&
          last.proposal.item === gap.packing
        )
          return finish(materialStatus(subject, gap));
        const result = this.planUpdate(m, last.proposal);
        last.resolved = true;
        changed = true;
        return finish("直前の条件で進めます。" + result);
      }
      if (go && !last && active) {
        const j = active;
        if (j.status === "waiting" || j.status === "paused")
          return finish(
            "#" +
              String(j.id) +
              " は保留中です。" +
              (game ? "作業一覧を確認してください。" : j.phase),
          );
        changed = true;
        return finish(
          "#" +
            String(j.id) +
            " を継続します。" +
            (game ? taskName(j.intent) : j.phase),
        );
      }
      const ids = sessionJobs(s, m);
      const currentPlan = JSON.stringify(ids);
      const unresolved = pending.slice(0, 6).map((x) => ({
        id: x.id,
        question: x.draft,
        text: x.text,
        proposal: x.proposal,
      }));
      const result = await this.agent.consult(
        {
          request: m.text,
          replyTo,
          proceed: go,
          pending: unresolved,
          topic: m.topic,
          world: c,
          nearby: this.surroundings(c.position),
          sleep: /ベッド|寝|眠/u.test(m.text)
            ? {
                beds: this.world.beds?.().slice(0, 5),
                thunderstorm: this.world.thunderstorm?.(),
              }
            : undefined,
          constraints: {
            mode: s.mode,
            locks: s.locks,
            zones: s.zones
              .filter((z) => z.dimension === c.dimension)
              .map((z) => ({ kind: z.kind, a: z.a, b: z.b })),
          },
          design: selected
            ? {
                title: selected.design.title,
                count: selected.design.cells.length,
                sample: selected.design.cells.slice(0, 256),
              }
            : null,
          thread: history,
          missions: ids,
          memories: game
            ? []
            : this.store
                .recall(
                  [history.at(-1)?.text, m.text].join(" ").slice(-1900),
                  6,
                )
                .map((x) => x.content),
          relationship: game ? "" : this.store.snapshot().relationshipSummary,
        },
        signal,
        effort,
      );
      if (signal.aborted || operator.stopped()) return;
      if (c.dimension !== this.world.context().dimension)
        return finish("世界が変わったため作業登録を見送りました。");
      assertNoCredentialLikeContent(JSON.stringify(result));
      if (
        root &&
        (root.resolved !== replyTo?.resolved ||
          subject?.status !== replyTo.job?.status ||
          subject?.intent !== replyTo.job?.intent ||
          subject?.phase !== replyTo.job?.phase ||
          (subject && !this.data.jobs.includes(subject)))
      )
        return finish(
          "対象の作業が変わりました。最新の状態を確認してください。",
        );
      if (
        subject &&
        subject.intent.kind !== "build" &&
        result.decision?.action !== "answer" &&
        (result.design || result.proposal?.kind === "build") &&
        !/建築|建設|建て|施工|設計/u.test(m.text)
      )
        return finish(
          "#" +
            String(subject.id) +
            " " +
            subject.title +
            " の続きですね。" +
            subject.phase +
            (subject.intent.kind === "equip" &&
            subject.status === "waiting" &&
            !root.approval
              ? "。この装備を調達する場合は、この質問に「調達して」と返信してください。"
              : "。別の建築は登録していません。"),
        );
      // A follow-up can refer to an older question on the same job.
      // Validate the proposed dependency again against current inventory.
      if (
        subject?.intent.kind === "supply" &&
        gap &&
        result.proposal?.kind === "supply" &&
        ((result.proposal.item === gap.packing &&
          (result.decision?.action === "insert" ||
            !/(?:ブロック|_block)/u.test(m.text))) ||
          (result.decision?.action === "insert" &&
            result.decision.other === subject.id &&
            result.proposal.item === subject.intent.item))
      ) {
        const live = materialGap(subject, this.world, this.world.context());
        return finish(
          live
            ? materialStatus(subject, live)
            : "手持ちが変わりました。元の作業を再確認します。",
        );
      }
      const design =
        result.design && result.decision?.action !== "answer"
          ? this.register(expand(result.design), c.dimension)
          : null;
      const proposal =
        result.decision?.action === "answer"
          ? null
          : design
            ? { kind: "build" as const, version: design }
            : result.proposal;
      const d = result.decision;
      const question = result.question || d?.action === "clarify";
      if (
        d &&
        !question &&
        (!go || last?.draft) &&
        d.action !== "suggest" &&
        d.action !== "answer" &&
        !inquiry.test(m.text)
      ) {
        if (
          d.action !== "start" &&
          currentPlan !== JSON.stringify(sessionJobs(s, m))
        )
          return finish(
            "作業の状態が変わりました。最新の作業を指定してください。",
          );
        if (
          d.action === "reject" ||
          d.action === "accept" ||
          d.action === "retry"
        )
          return finish(
            "対象の確認番号に続けて承認・却下・再試行を指定してください。",
          );
        const resultText = this.planUpdate(m, proposal, d);
        if (last?.draft) last.resolved = true;
        changed = true;
        return finish(resultText);
      }
      if (question && go && proposal && last?.draft && !last.proposal) {
        const resultText = this.planUpdate(m, proposal);
        last.resolved = true;
        changed = true;
        return finish("現時点の条件で進めます。" + resultText);
      }
      const duplicate =
        proposal &&
        pending.find((x) => isDeepStrictEqual(x.proposal, proposal));
      if (duplicate) {
        if (question && duplicate.text !== result.text)
          duplicate.resolved = true;
        else
          return finish(
            "同じ案が未決です。#" +
              String(duplicate.id) +
              " の条件変更か承認を指定してください。",
          );
      }
      if (last?.draft && question) last.resolved = true;
      const posted = this.post(question ? "question" : m.topic, result.text, {
        thread: m.thread ?? m.id,
        from: "bot",
        channel,
        draft: question,
        important: question || !!proposal,
        version: design,
        proposal,
        proposalDimension: c.dimension,
      });
      const trace = this.recorder?.id(signal);
      if (trace) this.recorder?.link(posted, trace);
      if (!game && !question && !proposal) {
        const recorded = this.store.remember([
          {
            kind: "episode",
            content: result.text.slice(0, 310),
            importance: 2,
            ownerQuote: null,
          },
        ]);
        this.recorder?.memories(recorded, trace);
      }
      return result.text;
    } catch {
      if (!signal.aborted && !operator.stopped())
        return finish(
          "依頼を確定できません。対象・前提条件と相談の利用状況を確認してください。",
          { important: true, draft: true },
        );
    } finally {
      if (!signal.aborted) {
        this.save();
        if (
          changed &&
          !operator.stopped() &&
          (!this.running ||
            this.ready()?.id !== this.running ||
            this.ready()?.status !== "working")
        )
          operator.interrupted();
      }
      if (this.conversation?.signal === signal) this.conversation = undefined;
    }
  }
  cancel() {
    this.conversation?.abort();
    this.conversation = undefined;
  }
  async command(input: unknown, operator: Operator) {
    const { request, dimension, command: cmd } = envelope.parse(input);
    let wake = false;
    let jobId: number | undefined;
    let consult: Message | undefined;
    const s = this.data;
    if (s.requests.includes(request)) return;
    if (cmd.op === "stop") {
      this.cancel();
      if (!(await operator.stop()) || !this.store.snapshot().stopped)
        throw Error();
      this.log("永続停止");
    } else if (cmd.op === "resume") {
      if (!operator.stopped()) throw Error();
      if (!(await operator.resume())) throw Error();
      this.log("永続停止を解除");
    } else {
      assertNoCredentialLikeContent(JSON.stringify(cmd));
      if (
        (["save", "add", "zone", "retreat"].includes(cmd.op) ||
          (cmd.op === "post" && cmd.consult)) &&
        dimension !== this.world.context().dimension
      )
        throw Error();
      switch (cmd.op) {
        case "mode":
          s.mode = cmd.mode;
          s.locks = cmd.locks;
          wake = true;
          this.log("運転モード " + s.mode);
          break;
        case "seen":
          s.seen = Date.now();
          break;
        case "post": {
          if (cmd.consult && (this.conversation || operator.stopped()))
            throw Error();
          if (
            cmd.consult &&
            cmd.version !== null &&
            !s.versions.some(
              (v) => v.id === cmd.version && v.dimension === dimension,
            )
          )
            throw Error();
          const m = this.post(cmd.topic, cmd.text, {
            from: "owner",
            channel: cmd.consult ? "dashboard" : "note",
            read: true,
            thread: cmd.thread,
            important: cmd.important,
            version: cmd.version,
          });
          if (cmd.consult) consult = m;
          break;
        }
        case "discard": {
          const version = s.versions.find((v) => v.id === cmd.id);
          if (
            !version ||
            s.jobs.some(
              (j) =>
                j.intent.kind === "build" &&
                j.intent.version === cmd.id &&
                !["done", "cancelled"].includes(j.status),
            ) ||
            s.messages.some(
              (m) =>
                !m.resolved &&
                m.proposal?.kind === "build" &&
                m.proposal.version === cmd.id,
            )
          )
            throw Error();
          s.versions = s.versions.filter((v) => v !== version);
          this.log("設計 v" + String(cmd.id) + " 削除");
          break;
        }
        case "reserve":
        case "message": {
          const m = s.messages.find((x) => x.id === cmd.id);
          if (!m) throw Error();
          const action = cmd.op === "reserve" ? "accept" : cmd.action;
          if (cmd.op === "reserve" && (!m.proposal || m.resolved))
            throw Error();
          if (action !== "read" && !m.resolved) {
            const j = s.jobs.find((x) => x.id === m.job);
            if (j?.status === "waiting" && m.topic === "question") {
              this.resolveWait(j, m, action);
              wake = true;
            } else if (m.proposal && action === "accept") {
              if (
                dimension !== m.proposalDimension ||
                dimension !== this.world.context().dimension
              )
                throw Error();
              this.add(
                {
                  title: "提案 #" + String(m.id),
                  intent: m.proposal,
                  priority: cmd.op === "reserve" ? cmd.priority : 50,
                  schedule:
                    cmd.op === "reserve" ? cmd.schedule : { when: "now" },
                  goal: "",
                  deadline: cmd.op === "reserve" ? cmd.deadline : null,
                },
                false,
                this.recorder?.id(m),
              );
              wake = true;
            }
            m.resolved = true;
          }
          m.read = true;
          break;
        }
        case "save":
          this.register(cmd.design, this.world.context().dimension);
          break;
        case "zone": {
          const z = cmd.zone;
          if (s.zones.length >= 64 || (z.kind === "source" && volume(z) > 4096))
            throw Error();
          s.zones.unshift({
            ...z,
            id: ++s.seq,
            dimension: this.world.context().dimension,
          });
          wake = true;
          break;
        }
        case "remove":
          s.zones = s.zones.filter((z) => z.id !== cmd.id);
          s.chests = s.chests.filter((v) => v.zone !== cmd.id);
          wake = true;
          break;
        case "retreat": {
          const target = s.zones.find(
            (z) =>
              z.kind === "retreat" &&
              z.dimension === this.world.context().dimension,
          )?.a;
          if (!target) throw Error();
          this.add(
            {
              title: "緊急退避",
              intent: { kind: "move", target },
              priority: 100,
              schedule: { when: "now" },
              goal: "",
              deadline: null,
            },
            true,
          );
          wake = true;
          break;
        }
        case "add":
          jobId = this.add(cmd.plan, cmd.urgent);
          wake = cmd.urgent || !this.running;
          break;
        case "arrange":
        case "job":
          revise(s, cmd, this.world.context(), "指令");
          wake = true;
          break;
      }
    }
    s.requests = [request, ...s.requests.slice(0, 127)];
    this.save();
    const requestEvent = this.recorder?.event("指令", cmd.op, { command: cmd });
    if (
      wake &&
      !operator.stopped() &&
      (!this.running ||
        this.ready()?.id !== this.running ||
        cmd.op === "mode" ||
        cmd.op === "zone" ||
        cmd.op === "remove" ||
        (cmd.op === "arrange" &&
          (cmd.action === "replace" || cmd.action === "schedule")))
    )
      operator.interrupted();
    if (consult && cmd.op === "post") {
      this.conversation = new AbortController();
      if (requestEvent)
        this.recorder?.link(this.conversation.signal, requestEvent);
      void this.reply(
        consult,
        this.conversation.signal,
        operator,
        cmd.effort,
      ).catch(() => this.cancel());
    }
    if (jobId !== undefined) return { jobId };
  }
  snapshot(since: number, versionId = 0) {
    const s = this.data;
    let allocations: ReturnType<typeof allocate> = [];
    let preview: ReturnType<typeof estimate> | null = null;
    try {
      const c = this.world.context();
      allocations = allocate(s, c, this.world);
      const v = s.versions.find(
        (v) => v.dimension === c.dimension && v.id === versionId,
      );
      if (v) {
        const free = { ...c.stock };
        for (const a of allocations) {
          const intent = s.jobs.find((j) => j.id === a.id)?.intent;
          if (intent?.kind === "build" && intent.version === versionId)
            continue;
          for (const [item, n] of Object.entries(a.reserved))
            free[item] = Math.max(0, (free[item] ?? 0) - n);
        }
        preview = estimate(v.design.cells, this.world, free);
      }
    } catch {
      /* disconnected */
    }
    const changed = since !== this.revision;
    return {
      revision: this.revision,
      busy: !!this.conversation,
      preview,
      allocations,
      ...(changed
        ? {
            state: {
              mode: s.mode,
              locks: s.locks,
              messages: s.messages,
              jobs: s.jobs,
              versions: s.versions,
              changes: s.changes,
              zones: s.zones,
              events: s.events,
              chests: s.chests,
              seen: s.seen,
            },
          }
        : {}),
    };
  }
  matureWheat(p: Point) {
    return this.world.cropAge?.(p) === 7;
  }
  matches(p: Point, expected: string, dimension: string) {
    return (
      this.world.context().dimension === dimension &&
      this.world.block(p) === expected
    );
  }
  animalContext(p: Point, dimension: string): AnimalContext {
    const c = this.world.context();
    const zones = this.data.zones.filter((z) => z.dimension === dimension);
    const center = {
      x: Math.floor(p.x),
      y: Math.floor(p.y),
      z: Math.floor(p.z),
    };
    const managed = { managed: true, stores: "unchecked" } as const;
    if (c.dimension !== dimension || zones.some((z) => inside(center, z)))
      return managed;
    // Bounded check in loaded blocks only. Enclosure behind the camera
    // counts even when the animal is the only object in view.
    for (let x = center.x - 6; x <= center.x + 6; x++)
      for (let z = center.z - 6; z <= center.z + 6; z++)
        for (let y = center.y - 1; y <= center.y + 1; y++) {
          const block = this.world.block({ x, y, z });
          if (
            block === null ||
            /(?:_fence|_fence_gate|_bed|_wall|hay_block|chest|barrel|farmland)$/u.test(
              block,
            )
          )
            return managed;
        }
    this.stores.refresh(this.data, this.world, c);
    return {
      managed: false,
      stores: hasMeal(this.stores.stock())
        ? "food"
        : this.stores.inspect(c) || this.data.locks.includes("open_window")
          ? "unchecked"
          : "empty",
    };
  }
  expeditionControl(input: unknown) {
    const { command } = envelope.parse(input);
    return (
      command.op === "stop" ||
      (command.op === "mode" && command.mode === "pause")
    );
  }
  expeditionAllowed(p: Point, dimension: string) {
    return (
      this.mode === "auto" &&
      !this.data.locks.length &&
      !this.data.zones.some(
        (z) =>
          z.dimension === dimension &&
          ["deny", "protect", "noUse"].includes(z.kind) &&
          inside(p, z),
      )
    );
  }
  excludes(p: Point, dimension: string) {
    return this.data.zones.some(
      (z) => z.dimension === dimension && z.kind === "deny" && inside(p, z),
    );
  }
  permits(op: PlayerOperation, dimension: string) {
    return allowed(op, this.data, dimension) && this.data.mode !== "pause";
  }
  navigation(dimension: string) {
    const c = this.world.context();
    if (this.mode !== "auto" || c.dimension !== dimension) return;
    const free = availableStock(this.data, c, this.world);
    const feet = {
      x: Math.floor(c.position.x),
      y: Math.floor(c.position.y),
      z: Math.floor(c.position.z),
    };
    const s = this.data;
    return {
      canLight: (position: Point) =>
        (free.torch ?? 0) > 4 &&
        this.permits(
          { kind: "equip", item: "torch", destination: "hand" },
          dimension,
        ) &&
        this.permits({ kind: "place", item: "torch", position }, dimension) &&
        feet.y === position.y &&
        this.world.blockLight?.(feet) === 0 &&
        !this.provisioner.recentLight(this.world, feet) &&
        canLight(s, this.world, c, position, true) &&
        !this.provisioner.recentLight(this.world, position),
      lit: async (position: Point, current: () => boolean) => {
        const active = () =>
          current() && s === this.data && this.mode === "auto";
        if (!active() || this.world.block(position) !== "torch") return;
        this.provisioner.rememberTorch(position);
        await this.provisioner.countTorch(s, this.world, c, position, active);
        if (active() && s.expedition) this.save();
      },
      stock: (name: string) => free[name] ?? 0,
      use: (position: Point) =>
        this.permits(
          { kind: "use", target: { kind: "block", position } },
          dimension,
        ),
      dig: (position: Point) =>
        this.permits({ kind: "dig", position }, dimension),
      place: (position: Point, item: string) =>
        this.permits({ kind: "place", item, position }, dimension),
      equip: (item: string) =>
        this.permits({ kind: "equip", item, destination: "hand" }, dimension),
    };
  }
  get idle() {
    return (
      this.data.mode !== "auto" ||
      this.data.jobs.some(
        (j) =>
          j.status === "working" &&
          j.dimension === this.world.context().dimension,
      )
    );
  }
  get active() {
    return this.running !== undefined || !!this.supplying;
  }
  private lastLivingStock?: { at: number; dimension: string; names: string[] };
  sample() {
    if (Date.now() - this.lastSample < 1000) return;
    this.lastSample = Date.now();
    const c = this.world.context(),
      s = this.data;
    if (c.health > 0)
      this.lastLivingStock = {
        at: this.lastSample,
        dimension: c.dimension,
        names: [
          ...new Set([
            ...Object.keys(c.stock).filter((name) => c.stock[name]),
            ...(this.world.wornArmor?.() ?? []),
          ]),
        ].slice(0, 48),
      };
    const tile =
      c.dimension +
      " " +
      String(Math.floor(c.position.x / 16)) +
      "," +
      String(Math.floor(c.position.z / 16));
    const events: string[] = [];
    const usage = this.agent.status().requests;
    if (usage !== this.lastUsage) {
      events.push(["LLM +", usage - this.lastUsage, " 回"].join(""));
      this.lastUsage = usage;
    }
    if (!s.visited.includes(tile)) {
      s.visited = [tile, ...s.visited.slice(0, 255)];
      events.push("新規区画 " + tile);
    }
    if (s.health !== c.health)
      events.push("HP " + String(s.health ?? "—") + " → " + String(c.health));
    const changes = [
      ...new Set([...Object.keys(s.stock), ...Object.keys(c.stock)]),
    ]
      .map((n) => [n, (c.stock[n] ?? 0) - (s.stock[n] ?? 0)] as const)
      .filter(([, n]) => n);
    if (changes.length)
      events.push(
        changes
          .map(([k, n]) => k + (n > 0 ? " +" : " ") + String(n))
          .join(" / "),
      );
    if (
      (s.mode === "auto" || s.mode === "queue") &&
      c.health > 0 &&
      !this.store.snapshot().stopped &&
      !this.running &&
      !this.supplying
    ) {
      for (const j of s.jobs) {
        if (
          j.intent.kind !== "supply" ||
          j.status !== "waiting" ||
          j.dimension !== c.dimension
        )
          continue;
        if (revisitPacking(s, j, this.world, c))
          events.push("材料工程を再評価");
        const q = openMaterial(s, j);
        if (!q || !due({ ...j, status: "queued" }, s, c, this.lastSample))
          continue;
        if (
          j.phase === materialQuestion("diamond") &&
          canSource(s, j, this.world, c, this.lastSample)
        ) {
          this.resolveWait(j, q, "retry");
          this.retries.delete(j);
          this.startMining(j);
          events.push("不足素材の自動調達を開始");
          continue;
        }
        const product = j.intent.item;
        if ((c.stock[product] ?? 0) < j.intent.count) {
          // Missing stations, tools and individual material shortfalls are
          // distinct. Do not wake a question on the same unchanged stock.
          const recipe = this.world.recipe(product, c.stock);
          if (recipe?.missing !== 0 || s.locks.includes("craft")) continue;
          if (
            !Object.keys(recipe.input).some(
              (k) => j.phase === materialQuestion(k),
            )
          ) {
            // A previous attempt to make a missing workbench may have
            // asked for lumber. Only retry a verified system question
            // when the recipe and a usable station are both available.
            if (
              !recipe.table ||
              !/^[a-z_]+_(log|planks|stem) が不足/u.test(j.phase)
            )
              continue;
            const table = supportTable(
              c,
              this.world,
              s.zones.filter((z) => z.dimension === c.dimension),
              true,
            );
            if (table && (!table.op || !this.permits(table.op, c.dimension)))
              continue;
          }
        }
        this.resolveWait(j, q, "retry");
        events.push("材料を確認 ・ #" + String(j.id) + " を再評価");
      }
    }
    s.stock = c.stock;
    s.health = c.health;
    if (events.length) {
      this.log(events.join(" ・ "));
      this.save();
    }
  }
  noteContestedLoss(view: PlayerBodyObservation) {
    const prior = this.data.losses[0]?.contested;
    observeLossThreat(this.data, view);
    if (!prior && this.data.losses[0]?.contested) this.save();
  }
  contestedPickup(
    view: PlayerBodyObservation,
    p: Point,
    observedItem?: string,
  ) {
    return (
      contestedLoss(
        this.data,
        view,
        p,
        view.self.position,
        view.self.health,
        observedItem,
      ) ||
      stalledWetPickup(
        this.data,
        this.world,
        view.dimension,
        view.self.position,
        p,
      )
    );
  }
  noteStalledPickup(
    before: PlayerBodyObservation,
    after: PlayerBodyObservation,
    target: Point,
  ) {
    if (before.dimension !== after.dimension || (after.self.health ?? 0) <= 0)
      return;
    noteWetMiss(
      this.data,
      this.world,
      before.dimension,
      before.self.position,
      after.self.position,
      target,
    );
  }
  atLoss(p: Point, dimension: string) {
    return nearLoss(this.data, p, dimension);
  }
  life(type: string, death = false, observed?: DeathContext) {
    if (death) {
      // End only the failed trip. Keep the observations, job queue and
      // reservations, but never attribute its probes to a future return.
      this.provisioner = new Provisioner();
      const e = this.data.experience;
      if (e) {
        delete e.depart;
        delete e.oreCutAt;
        delete e.checked;
        delete e.descended;
        delete e.side;
        delete e.supply;
        e.result = "死亡・再照合";
      }
      const { position: p, dimension } = observed ?? this.world.context();
      const at = Date.now();
      this.data.losses = this.data.losses
        .filter((x) => at - x.at < 300000)
        .slice(0, 7);
      const first = observed?.initial;
      const last =
        first && (!this.lastLivingStock || this.lastLivingStock.at <= first.at)
          ? first
          : this.lastLivingStock;
      delete this.lastLivingStock;
      this.data.losses.unshift({
        ...(observed?.hostileDistance !== undefined &&
        observed.hostileDistance <= lossThreatRange
          ? { contested: true }
          : {}),
        ...(observed?.carried.length
          ? { carried: observed.carried }
          : last?.dimension === dimension && at - last.at <= 5000
            ? { carried: last.names }
            : {}),
        at,
        dimension,
        site: { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) },
        failed: false,
      });
    }
    this.log(type);
    this.save();
  }
  private startMining(j: Job) {
    j.sourcingDiamond = true;
    j.status = "queued";
    j.tries = 0;
    delete j.stall;
    j.phase = "ダイヤモンドを自動調達 ・ 道具と採掘先を確認";
    rememberPlan(this.data, j, j.phase);
  }
  ready() {
    if (this.store.snapshot().stopped) return;
    const c = this.world.context();
    return this.data.jobs
      .filter(
        (j) =>
          due(j, this.data, c, Date.now()) &&
          !(
            j.sourcingDiamond &&
            canSource(this.data, j, this.world, c, Date.now())
          ),
      )
      .sort(order)[0];
  }
  private complete(j: Job) {
    const s = j.schedule;
    if (j.intent.kind === "sleep") j.sleptDay = this.world.context().day;
    j.cycles++;
    j.cursor = 0;
    j.approved = [];
    j.skipped = [];
    j.triggered = false;
    j.urgent = false;
    j.status = "done";
    rememberPlan(this.data, j, "観測照合 ・ " + j.phase + " 完了");
    if (s.when === "theme" || s.when === "repeat") {
      if (j.field) {
        j.field = {
          plots: j.field.plots,
          sown: [],
          harvested: [],
          stage: "prepare",
          baseline: 0,
          check: 0,
        };
      }
      j.next = Date.now() + 1000 * s.seconds;
      j.status = "queued";
    }
    this.recorder?.event(
      "照合",
      "作業完了 #" + String(j.id),
      { phase: j.phase, matched: j.matched },
      this.recorder.id(j),
    );
    this.log("完了 #" + String(j.id) + " " + j.title + " " + j.phase);
    this.post("mission", j.title + " ・ " + j.phase + " 完了", {
      job: j.id,
      version: j.intent.kind === "build" ? j.intent.version : null,
    });
  }
  private async deposit(
    j: Job,
    item: string,
    count: number,
    view: PlayerBodyObservation,
    execute: Execute,
  ) {
    const w = view.window;
    if (!w || !j.field) return false;
    const field = j.field;
    const total = (v: typeof w) =>
      v.slots
        .slice(0, v.inventoryStart)
        .reduce((n, s) => n + (s?.name === item ? s.count : 0), 0);
    const before = total(w);
    try {
      const after = await execute(
        {
          kind: "window_transfer",
          direction: "inventory_to_window",
          item,
          count,
        },
        "収穫物を預ける",
      );
      if (after?.window?.id !== w.id || total(after.window) !== before + count)
        return false;
      field.deposited = (field.deposited ?? 0) + count;
      this.save();
      return true;
    } finally {
      await execute({ kind: "window_close" }, "保管庫を閉じる");
    }
  }
  private async withdraw(
    j: Job,
    zone: number,
    item: string,
    view: PlayerBodyObservation,
    execute: Execute,
  ) {
    const window = view.window;
    if (!window) return false;
    try {
      const stock: Stock = {};
      for (const slot of window.slots.slice(0, window.inventoryStart))
        if (slot) stock[slot.name] = (stock[slot.name] ?? 0) + slot.count;
      this.data.chests = [
        { zone, at: Date.now(), stock },
        ...this.data.chests.filter((x) => x.zone !== zone),
      ];
      if (!stock[item]) {
        j.skipped.push(String(zone) + "/" + item);
        return true;
      }
      const need = allocate(this.data, this.world.context(), this.world).find(
        (a) => a.id === j.id,
      );
      const count = Math.min(
        64,
        stock[item],
        need?.short[item] ?? need?.ingredients[item] ?? 1,
      );
      const before = stock[item];
      const after = await execute(
        {
          kind: "window_transfer",
          direction: "window_to_inventory",
          item,
          count,
        },
        "引出し",
      );
      // While a container is open the authoritative player slots belong to
      // that window. bot.inventory can still reflect the pre-open contents.
      if (after?.window?.id !== window.id) return false;
      const remaining = after.window.slots
        .slice(0, after.window.inventoryStart)
        .reduce((sum, slot) => sum + (slot?.name === item ? slot.count : 0), 0);
      stock[item] = remaining;
      return remaining === before - count;
    } finally {
      await execute({ kind: "window_close" }, "保管庫を閉じる");
    }
  }
  async run(
    j: Job,
    view: PlayerBodyObservation,
    dispatch: Execute,
    current: () => boolean,
  ) {
    if (
      !current() ||
      this.store.snapshot().stopped ||
      !this.data.jobs.includes(j)
    )
      return;
    const execute = j.urgent ? dispatch : this.observeTravel(dispatch, current);
    this.running = j.id;
    const s = this.data;
    try {
      if (j.deadline && Date.now() > j.deadline) {
        this.ask(j, "期限を過ぎました。期限の編集後に再試行してください");
        return;
      }
      const c = this.world.context();
      if (view.dimension !== j.dimension || c.dimension !== j.dimension) return;
      if (!j.triggered && j.intent.kind === "build") {
        const design = version(s, j);
        const initial =
          design?.cells.filter((p) => this.world.block(p) === p.item).length ??
          0;
        this.log(
          [
            "#",
            j.id,
            " 施工前 ",
            initial,
            " / ",
            design?.cells.length ?? 0,
          ].join(""),
        );
      }
      for (const previous of s.jobs)
        if (previous !== j && previous.status === "working") {
          previous.status = "queued";
          rememberPlan(
            s,
            previous,
            "#" + String(j.id) + "の実行中。終了後に再選択",
          );
        }
      if (
        j.status !== "working" &&
        j.triggered &&
        j.field?.stage !== "grow" &&
        j.intent.kind !== "sleep"
      )
        rememberPlan(s, j, "作業を再開 ・ 進捗と現地を照合");
      delete j.sourcingDiamond;
      delete j.miningFace;
      j.status = "working";
      j.triggered = true;
      const tree = this.harvests.get(j);
      const cut =
        tree &&
        continueTree(
          this.world,
          c,
          tree,
          (p) => !allowed({ kind: "dig", position: p }, s, c.dimension),
        );
      if (!cut) this.harvests.delete(j);
      let action = cut ?? step(s, j, view, this.world, c);
      const patrol =
        j.intent.kind === "patrol" && action.op?.kind === "move_to";
      const rerouting = patrol && j.tries === 1;
      if (rerouting && j.intent.kind === "patrol") {
        const target = j.intent.route[j.cursor];
        const via =
          target &&
          patrolWaypoint(this.world, c.position, target, (p) =>
            s.zones.some(
              (z) =>
                z.kind === "deny" &&
                z.dimension === j.dimension &&
                inside(p, z),
            ),
          );
        if (!via) {
          this.ask(
            j,
            String(j.cursor + 1) +
              "地点目に到着できず、安全な迂回路を確認できません。通路を確認して再試行してください",
          );
          return;
        }
        action = move(via, String(j.cursor + 1) + "地点目への迂回", 0.5);
      }
      const last = j.phase;
      j.phase = action.phase;
      if (
        action.growing &&
        j.intent.kind === "farm" &&
        Date.now() >= this.fertilizerAfter
      ) {
        const optional = fertilizer(
          action.growing,
          s,
          c,
          this.world,
          view,
          this.stores,
        );
        if (optional?.op && this.permits(optional.op, c.dimension)) {
          const { plant, age } = action.growing;
          j.phase = optional.phase;
          this.selected = optional.op;
          this.save();
          let ok;
          if ("storage" in optional)
            ok = await this.stores.run(
              s,
              this.world,
              optional,
              execute,
              current,
            );
          else
            ok = !!(await execute(optional.op, optional.phase, j.intent.crop));
          if (!current()) return;
          if (optional.op.kind === "use") {
            const seen = this.world.cropAge?.(plant);
            ok =
              ok &&
              this.world.block(plant) === j.intent.crop &&
              seen != null &&
              seen > age;
            if (ok)
              rememberPlan(
                s,
                j,
                "骨粉使用後の生育段階を確認 ・ " +
                  String(age) +
                  " → " +
                  String(seen),
              );
          }
          if (ok) {
            j.status = "queued";
            j.next = Date.now() + 250;
            return;
          }
          this.fertilizerAfter = Date.now() + 60000;
          j.phase = action.phase + " ・ 施肥を見送り自然成長を継続";
        }
      }
      if (action.delay) {
        j.status = "queued";
        j.next = Date.now() + action.delay;
        if (last !== action.phase)
          rememberPlan(s, j, action.phase + " ・ 再観測まで別の依頼を優先");
        return;
      }
      j.next = 0;
      if (action.ask) {
        if (
          !action.approval &&
          action.ask.endsWith(materialQuestion("")) &&
          canSource(s, j, this.world, c, Date.now())
        ) {
          this.retries.delete(j);
          this.startMining(j);
          return;
        }
        this.ask(j, action.ask, action.approval);
        return;
      }
      this.retries.delete(j);
      if (action.done) {
        if (j.intent.kind === "build")
          this.log(
            [
              "#",
              j.id,
              " 施工後 ",
              j.matched,
              " / ",
              version(s, j)?.cells.length ?? 0,
            ].join(""),
          );
        this.complete(j);
        return;
      }
      if (action.advance) {
        j.tries = 0;
        delete j.stall;
        j.cursor++;
        return;
      }
      let op = action.op;
      if (!op || !this.permits(op, c.dimension)) {
        this.ask(j, "操作制限または保護範囲を確認してください");
        return;
      }
      // Decide about output capacity both on the way to the table and
      // at the table. Otherwise walking to a box can undo the approach.
      let packing: Trip | undefined;
      if (
        j.intent.kind === "supply" &&
        (action.workbench ||
          (op.kind === "craft" && op.item === j.intent.item)) &&
        !s.locks.includes("craft")
      ) {
        const recipe = this.world.recipe(j.intent.item, c.stock);
        if (
          recipe?.missing === 0 &&
          !canReceiveCraft(view.self.inventory, j.intent.item, recipe)
        ) {
          this.stores.refresh(s, this.world, c);
          const space = this.stores.makeRoom(
            c,
            availableStock(s, c, this.world),
            1,
            "output",
          );
          if (space?.op && this.permits(space.op, c.dimension)) {
            packing = space;
            action = space;
            op = space.op;
            j.phase = space.phase;
          } else if (op.kind === "craft") {
            this.ask(
              j,
              "完成品の受け取りに空きが1枠必要です。収納を確認してください",
            );
            return;
          }
        }
      }
      const fingerprint = JSON.stringify([
        op,
        action.phase,
        j.cursor,
        j.matched,
        c.stock,
        Math.floor(c.position.x),
        Math.floor(c.position.y),
        Math.floor(c.position.z),
      ]);
      // Patrol movement may be preempted repeatedly by the same contact.
      // Only count a dispatched leg once it returns in the current generation.
      const stall = {
        key: fingerprint,
        count: j.stall?.key === fingerprint ? j.stall.count + 1 : 1,
      };
      if (!patrol) j.stall = stall;
      if (stall.count > 4) {
        this.ask(
          j,
          action.phase +
            " が進みません。作業場所への経路や道具を確認して再試行してください",
        );
        return;
      }
      this.save();
      // The runtime may first look at the site before attempting this interaction.
      this.selected = op;
      if (packing) {
        const ok = await this.stores.run(
          s,
          this.world,
          packing,
          execute,
          current,
        );
        if (current()) {
          j.tries = ok ? 0 : j.tries + 1;
          j.next = Date.now() + 250;
          if (j.tries >= 3)
            this.ask(
              j,
              "完成品の受け取り枠を確保できません。収納を確認してください",
            );
        }
        return;
      }
      const shear = action.shear;
      const sheepId =
        op.kind === "use" && op.target.kind === "entity"
          ? op.target.entityId
          : undefined;
      const after = shear
        ? await execute(
            op,
            action.phase,
            "shears",
            () =>
              current() &&
              this.world.context().dimension === c.dimension &&
              shearable(
                this.world,
                s.zones.filter((z) => z.dimension === c.dimension),
                shear.item,
              ).some(
                (e) => e.id === sheepId && e.uuid === shear.uuid && e.close,
              ),
          )
        : action.timberWater
          ? await execute(
              op,
              action.phase,
              action.expectedBlock,
              undefined,
              action.timberWater,
            )
          : await execute(op, action.phase, action.expectedBlock);
      this.selected = undefined;
      if (!current()) return;
      if (patrol) j.stall = stall;
      let ok = !!after;
      if (shear && ok) j.next = Date.now() + 450;
      const container =
        op.kind === "open_window" && op.target.kind === "block"
          ? op.target.position
          : undefined;
      if (container && after?.window)
        this.stores.noteInspection(container, after.dimension, after.window);
      const transfer: Execute = async (...args) => {
        const result = await execute(...args);
        if (
          current() &&
          container &&
          args[0].kind === "window_transfer" &&
          result?.window &&
          result.window.id === after?.window?.id &&
          result.dimension === after.dimension
        )
          this.stores.noteInspection(
            container,
            result.dimension,
            result.window,
          );
        return result;
      };
      if (after && op.kind === "open_window" && action.deposit)
        ok = await this.deposit(
          j,
          action.deposit.item,
          action.deposit.count,
          after,
          transfer,
        );
      if (after && op.kind === "open_window" && action.chest)
        ok = await this.withdraw(
          j,
          action.chest.zone,
          action.chest.item,
          after,
          transfer,
        );
      if (!current()) return;
      if (op.kind === "place")
        ok = ok && this.world.block(op.position) === placedName(op.item);
      if (op.kind === "dig")
        ok = ok && this.world.block(op.position) !== action.expectedBlock;
      if (ok && action.harvest) {
        const h = action.harvest;
        if (afterTreeStep(this.world, h, op))
          rememberStump(s, h.dimension, h.root, h.log);
        if (op.kind === "dig" && this.world.block(op.position) === "air")
          this.harvests.set(j, action.harvest);
      }
      if (j.intent.kind === "farm" && j.field) {
        const f = j.field;
        if (op.kind === "use" && op.target.kind === "block")
          ok = ok && this.world.block(op.target.position) === "farmland";
        // Changing targets and walking between them cannot confirm a harvest.
        if (op.kind === "dig" && action.expectedBlock !== j.intent.crop) {
          f.failedGather = ok ? 0 : (f.failedGather ?? 0) + 1;
          if (f.failedGather >= 3) {
            const supply = action.expectedBlock?.endsWith("_log")
              ? "木材かクワ"
              : "栽培用の種";
            this.ask(
              j,
              "採取の結果を3回続けて確認できません。サーバーの採取制限・足場を確認するか、" +
                supply +
                "を渡して再試行してください",
            );
            return;
          }
        }
        if (op.kind === "dig" && action.expectedBlock === j.intent.crop && ok) {
          const n = f.plots.findIndex(
            (p) => key({ ...p, y: p.y + 1 }) === key(op.position),
          );
          ok = n >= 0 && isAir(this.world.block(op.position) ?? "");
          if (ok && !f.harvested.includes(n)) f.harvested.push(n);
        }
      }
      if (op.kind === "craft")
        ok =
          ok &&
          (this.world.context().stock[op.item] ?? 0) > (c.stock[op.item] ?? 0);
      if (op.kind === "sleep" && j.intent.kind === "sleep") {
        if (after?.self.sleeping) {
          j.phase = "就寝を確認";
          this.complete(j);
          return;
        }
        ok = false;
      }
      // A defensive move may already have taken us away by the next wake.
      // Only a confirmed visit to this waypoint advances the patrol.
      if (
        patrol &&
        !rerouting &&
        j.intent.kind === "patrol" &&
        ok &&
        after?.dimension === j.dimension
      ) {
        const point = j.intent.route[j.cursor];
        if (point && atWaypoint(after.self.position, point)) {
          j.tries = 0;
          delete j.stall;
          j.cursor++;
          return;
        }
      }
      // Direct attempt, one observed intermediate leg, then the original
      // destination once. Persist the phase through scheduler interruptions.
      if (patrol && !ok) {
        if (j.tries > 0) {
          this.ask(
            j,
            String(j.cursor + 1) +
              "地点目への迂回で到着を確認できません。足場や出入口を確認して再試行してください",
          );
        } else {
          j.tries = 1;
          j.next = Date.now() + 500;
          rememberPlan(s, j, "巡回地点に未到達。別の足場から経路を再確認");
        }
        return;
      }
      if (!ok) {
        j.tries++;
        if (
          j.intent.kind === "sleep" &&
          (op.kind === "move_to" || op.kind === "sleep")
        ) {
          if (j.tries >= 2) {
            if (j.skipped.length >= 2) {
              this.ask(
                j,
                "複数の寝具で就寝を確認できません。ベッド周辺の空間と経路を確認してください",
              );
              return;
            }
            const p = op.position;
            j.skipped.push(
              key({
                x: Math.floor(p.x),
                y: Math.floor(p.y),
                z: Math.floor(p.z),
              }),
            );
            j.tries = 0;
            rememberPlan(
              s,
              j,
              op.kind === "sleep"
                ? "就寝未確認。別の空きベッドを確認"
                : "経路を確保できず別の寝具を確認",
            );
          }
          j.next = Date.now() + 800;
          return;
        }
        if (
          j.tries >= 2 &&
          j.intent.kind === "farm" &&
          op.kind === "dig" &&
          action.expectedBlock !== j.intent.crop &&
          j.skipped.length < 32
        ) {
          if (!j.skipped.includes(key(op.position)))
            j.skipped.push(key(op.position));
          j.tries = 0;
          rememberPlan(s, j, "到達できない採取場所を除外して再探索");
          return;
        }
        if (j.tries >= 3 || j.intent.kind === "control")
          this.ask(
            j,
            "現地で結果を確認できません。作業位置・道具・足場を確認してください",
          );
        else j.next = Date.now() + 500 * j.tries;
        return;
      }
      j.tries = rerouting ? 2 : 0;
      if (
        ["look", "look_sweep", "equip", "control"].includes(op.kind) &&
        ["look", "explore", "equip", "control"].includes(j.intent.kind)
      )
        this.complete(j);
    } finally {
      this.selected = undefined;
      this.running = undefined;
      this.save();
    }
  }
}
