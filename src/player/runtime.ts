import { canReceive } from "../minecraft/pickup-space.js";
import {
  fallingAtEye,
  isBurialBlock,
} from "../minecraft/player-body-observation.js";
import { recoveryHealth, routineFood } from "../minecraft/food.js";
import type { Recorder } from "../dashboard/recorder.js";
import type { ControlRoom, Execute } from "../control/room.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import type { Logger } from "pino";

import { ReturnTrail } from "./return-trail.js";
import {
  FieldDefense,
  outmatched,
  travelContact,
  clearForTravel,
  continuingBlastPursuit,
  sprintHome,
  finishBlastTurn,
  closingMelee,
  circlingPack,
  meleeInReach,
  blastCover,
  blastThreat,
  digThreat,
  digContact,
  damageExit,
  escapeRoute,
  burialExit,
  bankExit,
  swimClear,
  lavaExit,
  blockedInflow,
  unarmed,
  visibleThreats,
  behindCover,
  patrolExit,
  leaveScreen,
  mealContact,
  mealThreat,
  mealCover,
  shouldInterruptWork,
} from "./field-defense.js";
import { sameMinecraftIdentity } from "../domain/minecraft-identity.js";
import type {
  BodyBlockCoordinates,
  BodyItemStack,
  BodyVisibleEntity,
  BodyVisibleBlock,
  BodyWindowSnapshot,
} from "../minecraft/player-body-observation.js";
import type {
  FieldActionChecks,
  PlayerBody,
  PlayerBodyEvent,
  PlayerBodyObservation,
  PlayerKnowledge,
  PlayerOperation,
  PlayerOperationResult,
} from "../minecraft/player-body.js";
import { playerOperationSchema } from "../minecraft/player-body-schema.js";
import type {
  CompanionBodyObservationEvidence,
  CompanionOutcomeEvidenceSource,
  CompanionOutcomeInput,
  CompanionOutcomeReasonCode,
  CompanionMessage,
  CompanionReplyLifecycle,
  CompanionReplyLifecycleReasonCode,
  CompanionReplyLifecycleState,
  CompanionSnapshot,
  CompanionStatePatch,
} from "./contracts.js";
import { companionOutcomeReasonCodes } from "./contracts.js";
import type {
  CompanionDecision,
  CompanionDecisionInput,
  CompanionAgentStatus,
} from "./agent.js";
import {
  goalFor,
  isHarvestLog,
  matchesHarvestLog,
  initiative,
  nextWork,
  recordWork,
  startWork,
  title,
  recoverWork,
  workCommand,
  type Work,
} from "./fieldwork.js";
import { InferenceBlocked } from "./inference-budget.js";
import type { CompanionStore } from "./store.js";
import {
  type EquipmentUpgradeCandidate,
  findChestEquipmentWithdrawal,
  findInventoryEquipmentUpgrade,
  findRetaliationWeaponUpgrade,
  equipmentDestinationForName,
  isChestEquipmentWindow,
} from "./equipment-upkeep.js";
import { isImmediateStopCommand } from "./stop-command.js";

const maximumWaitMs = 30 * 60_000;
const minimumWaitMs = 10_000;
const maximumRetryMs = 5 * 60_000;
const defaultRetryMs = 5_000;
const worldChangeCoalesceMs = 1_500;
const maintenanceCheckIntervalMs = 5_000;
const messageLimit = 2_000;
const defaultMemoryContextLimit = 12;
const automaticPickupSuppressionLimit = 32;
const ownerReplyUnavailable =
  "現在の状況は確認したけれど、返答を確定できなかったよ。詳しい理由はまだ分からないよ。";
const ownerReplyFailed =
  "依頼は受け取ったけれど、現在の状態と返答は確認できていないよ。詳しい原因はまだ分からないよ。";
const ownerPlanAccepted = "依頼を受け取ったよ。結果を確認してから伝えるね。";
const ownerPlanUnconfirmed =
  "行動結果はまだ確認できず、完了とは言えないよ。詳しい原因はまだ分からないよ。";
const ownerPlanConfirmed = "いま実行した操作の結果を確認できたよ。";
const ownerDamageInterruption =
  "ダメージ対応を優先して、元の返答を中断したよ。元の返答はまだ届けられておらず、実行中の操作があれば結果も未確認だよ。";
const ownerDamageObservationFailed =
  "ダメージ対応を優先して元の返答を中断したよ。現在の状態と返答はまだ確認できていないよ。詳しい原因はまだ分からないよ。";
const equipmentChestReach = 4.5;
const equipmentSearchRange = 32;
const equipmentSweepMissCooldownMs = 10 * 60_000;
const equipmentChestMoveRange = 2.5;
const equipmentChestSearchLimit = 4;
const equipmentChestSuppressionLimit = 64;
const equipmentUpkeepStepLimit = 5;
const outcomeReasonCodeSet: ReadonlySet<string> = new Set(
  companionOutcomeReasonCodes,
);
const damageReflexAttackRange = 3.2;
const waterRiskObservationCooldownMs = 1_000;
const escapeDuration = 6500;
const unsafePickupDuration = 5 * 60_000;
const waterRecoveryDryMinimumIntervalMs = 2_000;
const waterRecoveryDryMaximumAgeMs = 10_000;
const damageReflexPlanPurpose =
  "React once to damage using fresh Body-visible information.";
const waterRecoveryPlanPurpose =
  "Rise toward the surface after damage with low oxygen.";

interface PendingWake {
  readonly travelThreat?: number;
  readonly reason: string;
  readonly mode?:
    "follow_owner" | "damage_reflex" | "equipment_upkeep" | undefined;
  readonly ownerMessage?: string | undefined;
  readonly ownerMessageSequence?: number | undefined;
}

interface ActiveBodyRun {
  // A locally generated plan may borrow the operation kind, never the goal.
  readonly goal: CompanionSnapshot["goal"];
  readonly targetName?: string | undefined;
  readonly operationId: string;
  readonly operation: PlayerOperation;
  readonly startedAt: string;
  readonly controller: AbortController;
  readonly promise: Promise<PlayerOperationResult>;
}

interface InterleavedOwnerReplyRun {
  readonly generation: number;
  readonly controller: AbortController;
  readonly ownerMessageSequence: number;
}

interface EquipmentStepResult {
  readonly observation: PlayerBodyObservation | null;
  readonly confirmed: boolean;
  readonly lookSweep?: PlayerOperationResult["lookSweep"] | undefined;
}

interface EquipmentSweepChestCandidate {
  readonly name: string;
  readonly position: BodyVisibleBlock["position"];
  readonly distance: number;
}

interface FoodUpkeepResult extends EquipmentStepResult {
  readonly exposed?: true;
  readonly handled: boolean;
}

interface DamageReflexContext {
  readonly interruptedMeal?: boolean;
  readonly goalTitle: string | null;
  readonly goalSuccessCondition: string | null;
  readonly planPurpose: string | null;
}

interface WaterRecoveryTrigger {
  readonly oxygen: number;
  readonly interruptedOperationId?: string | undefined;
}

interface WaterRecoveryTargetBlock {
  readonly entityId: number;
  readonly dimension: string;
}

interface WaterRecoveryDryCandidate {
  readonly observedAtMs: number;
  readonly dimension: string;
  readonly lifeEpoch: number;
  readonly y: number;
}

interface DamagedCollectionCandidate {
  readonly operationId: string;
  readonly entityId: number;
}

type DamageReflexPlanStep = NonNullable<
  CompanionDecision["plan"]
>["steps"][number];

export interface CompanionRuntimeStatus {
  readonly running: boolean;
  readonly stopped: boolean;
  readonly thinking: boolean;
  readonly goal: CompanionSnapshot["goal"];
  readonly relationshipSummary: string;
  readonly interests: readonly string[];
  readonly currentOperation: {
    readonly kind: string;
    readonly startedAt: string;
  } | null;
  readonly nextWakeAt: string | null;
  readonly wakeReason: string | null;
  readonly lastOutcome: {
    readonly status: string;
    readonly operationKind: string;
    readonly summary: string;
    readonly observedAt: string;
  } | null;
  readonly recentErrors: readonly {
    readonly code: string;
    readonly at: string;
  }[];
  readonly usage: CompanionAgentStatus | null;
}

export interface CompanionRuntimeOptions {
  readonly recorder?: Recorder | undefined;
  readonly room?: ControlRoom | undefined;
  readonly ownerUsername: string;
  readonly body: PlayerBody;
  readonly store: CompanionStore;
  readonly agent: CompanionDecisionPort;
  readonly say: (text: string) => Promise<void>;
  readonly logger?: Pick<Logger, "error" | "warn"> | undefined;
  readonly minWaitMs?: number | undefined;
  readonly memoryContextLimit?: number | undefined;
}

/** Narrow seam for deterministic runtime tests; production uses CompanionAgent. */
export interface CompanionDecisionPort {
  decide(
    input: CompanionDecisionInput,
    signal?: AbortSignal,
  ): Promise<CompanionDecision>;
  recordProgress?(): void;
  status?(): CompanionAgentStatus;
}

/**
 * Serializes all state-writing judgments and Body operations. Read-only owner
 * replies may run alongside one active goal turn. Durable stop is written
 * before cancellation; successful plans continue only after Body confirms the
 * operation and a fresh observation still matches its result.
 */
export interface Progress {
  active: boolean;
  health: number;
  food: number;
  wheat: number;
  greens?: number;
  meal?: number;
  composting?: boolean;
  converting?: boolean;
  bread: number;
  planks: number;
  phase: string;
  operation: string | null;
  startedAt: string;
  iron: number;
  diamond: number;
  stone: number;
  sticks: number;
  ingots: number;
  tool: boolean;
  crafted: boolean;
  home: boolean;
}
export interface Expedition {
  progress?(): Progress;
  run(signal: AbortSignal, report: (stage: string) => void): Promise<void>;
}
export class CompanionRuntime {
  #expedition: AbortController | undefined;
  #stage = "";
  #awaitingLife = false;
  #awaitingConnection = false;
  #task: Expedition | undefined;

  readonly #ownerUsername: string;
  readonly #body: PlayerBody;
  readonly #room: ControlRoom | undefined;
  readonly #recorder: Recorder | undefined;
  #workOrigin: number | undefined;
  public control(input: unknown) {
    if (!this.#room || this.#disposed || !this.#started) throw Error();
    if (this.#expedition && !this.#room.expeditionControl(input)) throw Error();
    return this.#room.command(input, {
      stopped: () => this.#isStopped(),
      stop: () => this.stop(this.#ownerUsername),
      resume: () => this.resume(this.#ownerUsername),
      interrupted: () => {
        if (this.#expedition) this.#expedition.abort();
        else this.#fireWake({ reason: "operator changed queue or policy" });
      },
    });
  }
  readonly #store: CompanionStore;
  readonly #agent: CompanionDecisionPort;
  readonly #say: (text: string) => Promise<void>;
  readonly #logger: Pick<Logger, "error" | "warn"> | undefined;
  readonly #minWaitMs: number;
  readonly #memoryContextLimit: number;

  #started = false;
  #disposed = false;
  #runtimeStopLatched = false;
  #stopPersistenceFailed = false;
  #outcomePersistenceBlocked = false;
  #unsubscribeBody: (() => void) | undefined;
  #generation = 0;
  #activeDecision: AbortController | undefined;
  #activeBody: ActiveBodyRun | undefined;
  #pendingOwnerRequest: string | undefined;
  #pendingOwnerRequestSequence: number | undefined;
  #activeOwnerReplySequence: number | undefined;
  #ownerReplyGeneration = 0;
  #activeInterleavedOwnerReply: InterleavedOwnerReplyRun | undefined;
  #pendingWake: PendingWake | undefined;
  #drainPromise: Promise<void> | undefined;
  #waitTimer: NodeJS.Timeout | undefined;
  #worldChangeTimer: NodeJS.Timeout | undefined;
  #maintenanceTimer: NodeJS.Timeout | undefined;
  #maintenanceObservationInFlight = false;
  #maintenanceActionInFlight = false;
  #maintenanceActionFinished: Promise<void> | undefined;
  #failureCount = 0;
  #worldChangedDuringDecision = false;
  #activeOwnerReplyGeneration: number | undefined;
  #ownerReplyInterruptedByDamage = false;
  #ownerFollowRequested = false;
  #returnTrail = new ReturnTrail();
  #defense = new FieldDefense();
  #respawnAt = 0;
  #escapeUntil = 0;
  #blastExitUntil = 0;
  #blastOrigin: PlayerBodyObservation["self"]["position"] | undefined;
  #recentMelee: (() => boolean) | undefined;
  #lastRetreat: PlayerBodyObservation["self"]["position"] | undefined;
  #pursuit:
    | undefined
    | {
        nearby: () => boolean;
        approaching: () => boolean;
        dimension: string;
        until: number;
        flanked: boolean;
        lastSeen: PlayerBodyObservation["self"]["position"];
        id: number;
      };
  #retreatTrail: {
    x: number;
    y: number;
    z: number;
    dimension: string;
    at: number;
  }[] = [];
  #spawnPursuit = false;
  // Keep only the first escape interrupted by a death, never a destination
  // from a different world or a general blacklist of reachable ground.
  #spawnMove:
    | undefined
    | {
        from: PlayerBodyObservation["self"]["position"];
        to: BodyBlockCoordinates;
      };
  #fatalExit:
    | undefined
    | {
        from: PlayerBodyObservation["self"]["position"];
        to: BodyBlockCoordinates;
        until: number;
      };
  #escapingSince = 0;
  #projectileUntil = 0;
  #lastWound = 0;
  #lavaBurnUntil = 0;
  #sealAfter = 0;
  #coverAfter = 0;
  #freshDigUntil = 0;
  #failedExits: { x: number; z: number }[] = [];
  #damageReflexPending = false;
  #waterRecoveryActive = false;
  #waterRecoveryAttempted = false;
  #waterRecoveryLifeEpoch = 0;
  #waterRecoveryDryCandidate: WaterRecoveryDryCandidate | undefined;
  #waterRiskObservationInFlight = false;
  #lastWaterRiskObservedAt = 0;
  #waterRecoveryTrigger: WaterRecoveryTrigger | undefined;
  #waterRecoveryTargetBlock: WaterRecoveryTargetBlock | undefined;
  #damagedCollectionCandidate: DamagedCollectionCandidate | undefined;
  #damageReflexContext: DamageReflexContext | undefined;
  #equipmentUpkeepQueued = false;
  #unsafePickups: {
    dimension: string;
    x: number;
    y: number;
    z: number;
    until: number;
  }[] = [];
  #automaticPickupSuppressed = new Map<string, true>();
  #foodPickupSuppressed = new Set<string>();
  #foodPickupSuppressedAtFood: number | undefined;
  #equipmentChestSuppressed = new Set<string>();
  #equipmentSweepCooldown:
    { readonly fingerprint: string; readonly expiresAt: number } | undefined;
  #foodChestSuppressed = new Set<string>();
  #failedEquipmentCandidateFingerprint: string | undefined;
  #failedFoodAttemptFingerprint: string | undefined;
  #foodUseSuppressedFingerprint: string | undefined;
  #cachedKnowledge: PlayerKnowledge | undefined;
  #wakeAt: string | null = null;
  #wakeReason: string | null = null;
  #recentErrors: { code: string; at: string }[] = [];

  public constructor(options: CompanionRuntimeOptions) {
    this.#room = options.room;
    this.#recorder = options.recorder;
    this.#ownerUsername = options.ownerUsername;
    this.#body = options.body;
    this.#store = options.store;
    this.#agent = options.agent;
    this.#say = options.say;
    this.#logger = options.logger;
    this.#minWaitMs = Math.max(
      1_000,
      Math.min(maximumWaitMs, options.minWaitMs ?? minimumWaitMs),
    );
    this.#memoryContextLimit = Math.max(
      1,
      Math.min(
        50,
        Math.trunc(options.memoryContextLimit ?? defaultMemoryContextLimit),
      ),
    );
    // The server may kill the player while connect() is still waiting for
    // chunks. Observe life immediately; only start() admits autonomous work.
    this.#unsubscribeBody = this.#body.onEvent((event) =>
      this.#onBodyEvent(event),
    );
  }

  /** Returns a local, read-only status projection without observing or waking Body. */
  public status(): CompanionRuntimeStatus {
    const snapshot = this.#store.snapshot();
    const stopped = snapshot.stopped || this.#runtimeStopLatched;
    const outcome = snapshot.lastOutcome;
    const remote = this.#task?.progress?.();
    const run = this.#activeBody;
    const running = this.#started && !this.#disposed && !stopped;
    const work = running && snapshot.goal ? this.#store.work() : null;
    const working =
      work?.status === "active" &&
      sameGoal(goalFor(work), snapshot.goal) &&
      (!run ||
        (!run.controller.signal.aborted &&
          snapshot.activeOperation?.operationId === run.operationId &&
          snapshot.activeOperation.purpose === title[work.activity]));
    const attached =
      running &&
      run &&
      !run.controller.signal.aborted &&
      snapshot.activeOperation?.operationId === run.operationId &&
      sameGoal(snapshot.goal, run.goal);
    return {
      running,
      stopped,
      thinking:
        this.#activeInterleavedOwnerReply !== undefined ||
        (this.#activeDecision !== undefined &&
          !(this.#activeBody && this.#store.work()?.status === "active")),
      goal:
        running && this.#expedition
          ? {
              title: "新規採掘でダイヤのツルハシを作り帰宅",
              source: "owner",
              successCondition: this.#stage,
            }
          : attached || working
            ? snapshot.goal
            : null,
      relationshipSummary: snapshot.relationshipSummary,
      interests: snapshot.interests,
      currentOperation:
        !stopped && remote?.operation && !this.#expedition?.signal.aborted
          ? { kind: remote.operation, startedAt: remote.startedAt }
          : this.#activeBody === undefined
            ? null
            : {
                kind: this.#activeBody.operation.kind,
                startedAt: this.#activeBody.startedAt,
              },
      nextWakeAt: this.#wakeAt,
      wakeReason: this.#wakeReason,
      lastOutcome:
        outcome === null
          ? null
          : {
              status: outcome.status,
              operationKind: outcome.operation.kind,
              summary: safeSummary(outcome.summary),
              observedAt: outcome.observedAt,
            },
      recentErrors: this.#recentErrors.map((error) => ({ ...error })),
      usage: this.#agent.status?.() ?? null,
    };
  }

  /** Owner-only recording. A saved plan alone is not evidence of a running action. */
  public recordingStatus() {
    const status = this.status();
    const { plan, activeOperation, lastOutcome, goal } = this.#store.snapshot();
    const work = this.#store.work();
    const run = this.#activeBody;
    return {
      ...status,
      savedGoal: goal && !sameGoal(status.goal, goal) ? goal : null,
      work: this.#task ? null : work,
      expedition: this.#task?.progress?.(),
      workGoal: work && goalFor(work),
      workInterrupted: !!(
        work?.status === "active" &&
        run &&
        (activeOperation?.operationId !== run.operationId ||
          activeOperation.purpose !== title[work.activity])
      ),
      plan: this.#task ? null : plan,
      executingHead: !!(
        run &&
        activeOperation?.operationId === run.operationId &&
        plan?.steps[0] &&
        sameOperation(run.operation, plan.steps[0].operation)
      ),
      targetName: run?.targetName,
      interrupting: run?.controller.signal.aborted ?? false,
      lastReason: lastOutcome?.bodyEvidence?.reasonCode,
      mode: this.#room?.mode,
      questionHealth: this.#room?.questionHealth,
      mission: this.#task ? null : this.#room?.progress(),
      decisions: this.#task ? undefined : this.#room?.decisions,
      upkeep: this.#task ? undefined : this.#room?.upkeep,
      dailyTask: this.#expedition
        ? { title: "ダイヤ採掘と帰宅", phase: this.#stage }
        : this.#room?.dailyTask,
    };
  }

  /** Starts one fresh judgment; persisted plans are context, never replay instructions. */
  public async start(expedition?: Expedition): Promise<void> {
    if (!this.#activate(!expedition)) return;
    if (this.#isStopped()) return;
    if (expedition) {
      this.#task = expedition;
      const controller = (this.#expedition = new AbortController());
      this.#stage = "遠征準備";
      void this.#runExpedition(expedition, controller).catch((error: unknown) =>
        this.#logError(error, "Expedition handoff failed"),
      );
      return;
    }
    this.#startDailyLife();
  }

  async #runExpedition(task: Expedition, controller: AbortController) {
    const report = (stage: string) => {
      if (!controller.signal.aborted && this.#expedition === controller)
        this.#stage = stage;
    };
    let completed = false;
    try {
      await task.run(controller.signal, report);
      completed = !controller.signal.aborted;
    } catch {
      // Includes death and a failed resupply. Never replay an unverified dig.
    } finally {
      // run() has released the pathfinder, window and mining listeners.
      this.#task = undefined;
      this.#expedition = undefined;
    }
    if (this.#disposed || this.#isStopped()) return;
    this.#recorder?.event("世界", completed ? "遠征完了" : "遠征中断", {});
    if (!this.#awaitingLife && !this.#awaitingConnection)
      this.#startDailyLife();
  }

  #startDailyLife() {
    if (this.#disposed || this.#isStopped()) return;
    this.#body.setWaterRecoveryEnabled?.(true);
    // New item entity IDs are assigned after death. Restore recent damage
    // sites as well as re-observing the items before autonomous pickup.
    const now = Date.now();
    for (const record of this.#store.readOutcomeHistory({
      from: new Date(now - unsafePickupDuration).toISOString(),
      to: new Date(now + 1).toISOString(),
      limit: 200,
    }).records)
      this.#notePickupRisk(record, false);
    this.#armMaintenanceTimer();
    const recoveredReply = this.#recoverableReplyAfterRestart();
    if (recoveredReply !== null) {
      this.#pendingOwnerRequest = recoveredReply.message.text;
      this.#pendingOwnerRequestSequence = recoveredReply.message.sequence;
      this.#fireWake({
        reason: "resume an owner request without a completed send",
        ownerMessage: recoveredReply.message.text,
        ownerMessageSequence: recoveredReply.message.sequence,
      });
      return;
    }
    this.#fireWake({ reason: "startup; re-observe before continuing" });
  }

  /** Only the authenticated owner can affect the companion through chat. */
  public async receiveChat(
    username: string,
    rawMessage: string,
  ): Promise<void> {
    if (!sameMinecraftIdentity(username, this.#ownerUsername)) return;
    if (this.#disposed) return;

    if (isImmediateStopCommand(rawMessage)) {
      const stopped = await this.stop(username);
      if (stopped) {
        try {
          this.#store.recordMessage("owner", rawMessage);
        } catch (error) {
          this.#logError(error, "Owner stop message could not be recorded");
        }
        await this.#speakControlMessage(
          this.#stopPersistenceFailed
            ? "自律行動をこの実行中は停止しました。停止状態の永続保存に失敗したため、Botを再起動しないでください。"
            : "自律行動を停止しました。再開の明示的な指示があるまで、操作を実行しません。",
        );
      }
      return;
    }

    if (this.#expedition) return;
    if (this.#outcomePersistenceBlocked) {
      await this.#speakControlMessage(
        "操作結果の記録状態を確認できないため、自律行動を保留中だよ。停止してからBotを再起動してね。",
      );
      return;
    }

    const message = rawMessage.trim().slice(0, messageLimit);
    if (message.length === 0) return;

    if (!this.#started) this.#activate();
    if (!this.#isStopped()) this.#armMaintenanceTimer();
    if (this.#isStopped()) {
      const ownerMessageSequence = this.#store.recordMessage("owner", message);
      if (isExplicitResumeCommand(message)) {
        await this.resume(username, message, ownerMessageSequence);
      }
      return;
    }

    if (
      this.#room &&
      !workCommand(message) &&
      (message !== "作業状況" || this.#room.progress())
    ) {
      const reply = await this.#room.gameRequest(message, {
        stopped: () => this.#isStopped() || this.#disposed,
        stop: () => this.stop(username),
        resume: () => this.resume(username),
        interrupted: () => this.#fireWake({ reason: "owner changed mission" }),
      });
      if (reply !== undefined) {
        this.#store.recordMessage("owner", message);
        if (reply && !this.#isStopped() && this.#started)
          await this.#speakControlMessage(reply);
        return;
      }
    }
    if (message === "作業状況") {
      this.#store.recordMessage("owner", message);
      const work = this.#store.work();
      await this.#speakControlMessage(
        work
          ? `${title[work.activity]}（${work.status === "active" ? "進行中" : work.status === "complete" ? "完了" : "保留"}） ${work.phase}。進展${work.changes}回、操作${work.attempts}回。`
          : "今は継続作業の記録がないよ。",
      );
      return;
    }

    const repeated = this.#body.worksite && workCommand(message);
    if (repeated) {
      const current = this.#store.work();
      if (current?.status === "active" && current.activity === repeated) {
        this.#store.recordMessage("owner", message);
        if (!current.owner)
          this.#store.saveWork(
            { ...current, owner: true },
            { goal: goalFor({ ...current, owner: true }) },
          );
        await this.#speakControlMessage(
          "作業を続けているよ。今は" + current.phase + "。",
        );
        return;
      }
    }
    if (
      isOwnerFollowCommand(message) ||
      (this.#ownerFollowRequested && isOwnerFollowReminder(message))
    ) {
      if (this.#ownerFollowRequested) return;
      this.#store.recordMessage("owner", message);
      this.#ownerFollowRequested = true;
      await this.#requestWake({
        reason: "authenticated owner requested following",
        mode: "follow_owner",
      });
      if (this.#isStopped()) {
        this.#ownerFollowRequested = false;
        return;
      }
      await this.#speakControlMessage("わかった。近くまでついていくね。");
      return;
    }

    if (isOwnerEquipmentCommand(message)) {
      this.#store.recordMessage("owner", message);
      this.#equipmentUpkeepQueued = true;
      if (
        this.#damageReflexPending ||
        this.#pendingWake?.mode === "damage_reflex"
      )
        return;
      await this.#requestWake({
        reason: "authenticated owner requested equipment upkeep",
        mode: "equipment_upkeep",
      });
      return;
    }

    const ownerMessageSequence = this.#store.recordMessage("owner", message);
    if (isReplyStatusQuestion(message)) {
      const target = this.#latestMeaningfulReplyStatusTarget();
      await this.#speakReplyStatus(
        replyStatusAnswer(
          target?.lifecycle ?? null,
          target?.originalMessage ?? null,
        ),
        this.#generation,
      );
      return;
    }
    if (!this.#tryRecordReplyLifecycleEvent(ownerMessageSequence, "received"))
      return;
    if (
      !(this.#body.worksite && workCommand(message)) &&
      this.#hasActiveOwnerTurnContext()
    ) {
      await this.#replyDuringGoalTurn(message, ownerMessageSequence);
      return;
    }
    await this.#requestWake({
      reason: "owner message",
      ownerMessage: message,
      ownerMessageSequence,
    });
  }

  /** Latch and cancel local work before attempting durable owner stop. */
  public async stop(actorUsername: string): Promise<boolean> {
    if (!sameMinecraftIdentity(actorUsername, this.#ownerUsername))
      return false;
    if (this.#disposed) return false;
    let alreadyPersistedStopped = false;
    try {
      alreadyPersistedStopped = this.#store.snapshot().stopped;
    } catch (error) {
      this.#stopPersistenceFailed = true;
      this.#logError(error, "Owner stop state could not be read");
    }
    this.#room?.cancel();
    this.#runtimeStopLatched = true;
    this.#expedition?.abort();
    this.#defense = new FieldDefense();
    this.#returnTrail = new ReturnTrail();
    this.#body.setWaterRecoveryEnabled?.(false);
    this.#cancelInterleavedOwnerReply("Owner stopped companion");
    this.#pendingOwnerRequest = undefined;
    this.#pendingOwnerRequestSequence = undefined;
    this.#activeOwnerReplySequence = undefined;
    this.#activeOwnerReplyGeneration = undefined;
    this.#ownerReplyInterruptedByDamage = false;
    this.#ownerFollowRequested = false;
    this.#damageReflexPending = false;
    this.#waterRecoveryActive = false;
    this.#waterRecoveryAttempted = false;
    this.#waterRecoveryDryCandidate = undefined;
    this.#waterRecoveryTrigger = undefined;
    this.#waterRecoveryTargetBlock = undefined;
    this.#damagedCollectionCandidate = undefined;
    this.#damageReflexContext = undefined;
    this.#equipmentUpkeepQueued = false;
    this.#equipmentSweepCooldown = undefined;
    this.#generation += 1;
    this.#pendingWake = undefined;
    this.#clearMaintenanceTimer();
    this.#clearTimers();
    this.#activeDecision?.abort(new Error("Owner stopped companion"));
    this.#activeBody?.controller.abort(new Error("Owner stopped companion"));
    if (!alreadyPersistedStopped) {
      try {
        this.#store.stop();
        this.#stopPersistenceFailed = false;
      } catch (error) {
        this.#stopPersistenceFailed = true;
        this.#logError(error, "Owner stop persistence failed");
      }
    } else {
      this.#stopPersistenceFailed = false;
    }
    if (!this.#stopPersistenceFailed) this.#outcomePersistenceBlocked = false;
    try {
      await this.#body.stopActiveOperation?.();
    } catch {
      this.#logger?.warn({ errorType: "BodyStopError" }, "Body stop failed");
    }
    await this.#maintenanceActionFinished;
    await this.#drainPromise;
    return true;
  }

  /** Resume requires a separately authenticated owner identity. */
  public async resume(
    actorUsername: string,
    ownerMessage?: string,
    ownerMessageSequence?: number,
  ): Promise<boolean> {
    if (!sameMinecraftIdentity(actorUsername, this.#ownerUsername))
      return false;
    if (this.#disposed) return false;
    if (this.#expedition || this.#awaitingLife || this.#awaitingConnection)
      return false;
    if (!this.#started) this.#activate();
    const snapshot = this.#store.snapshot();
    if (!snapshot.stopped) return false;
    this.#store.resume(snapshot.stopGeneration);
    this.#runtimeStopLatched = false;
    this.#body.setWaterRecoveryEnabled?.(true);
    this.#stopPersistenceFailed = false;
    this.#equipmentSweepCooldown = undefined;
    this.#armMaintenanceTimer();
    if (
      ownerMessageSequence !== undefined &&
      !this.#tryRecordReplyLifecycleEvent(ownerMessageSequence, "received")
    )
      return true;
    await this.#requestWake({
      reason: "owner explicitly resumed autonomy",
      ...(ownerMessage === undefined
        ? {}
        : { ownerMessage: ownerMessage.slice(0, messageLimit) }),
      ...(ownerMessageSequence === undefined ? {} : { ownerMessageSequence }),
    });
    return true;
  }

  #latestMeaningfulReplyStatusTarget(): {
    readonly lifecycle: CompanionReplyLifecycle;
    readonly originalMessage: CompanionMessage | null;
  } | null {
    const records = [...this.#store.snapshot().replyLifecycle].sort(
      (left, right) => right.ownerMessageSequence - left.ownerMessageSequence,
    );
    for (const lifecycle of records) {
      const originalMessage = this.#store.messageBySequence(
        lifecycle.ownerMessageSequence,
      );
      if (
        originalMessage !== null &&
        (isImmediateStopCommand(originalMessage.text) ||
          isExplicitResumeCommand(originalMessage.text) ||
          isReplyStatusQuestion(originalMessage.text))
      )
        continue;
      return { lifecycle, originalMessage };
    }
    return null;
  }

  #hasActiveOwnerTurnContext(): boolean {
    const snapshot = this.#store.snapshot();
    return (
      this.#store.work()?.status === "active" ||
      this.#runnablePendingOwnerRequest() !== undefined ||
      this.#activeInterleavedOwnerReply !== undefined ||
      this.#activeDecision !== undefined ||
      this.#activeBody !== undefined ||
      this.#drainPromise !== undefined ||
      snapshot.activeOperation !== null
    );
  }

  #runnablePendingOwnerRequest(): string | undefined {
    if (this.#pendingOwnerRequest === undefined) return undefined;
    if (this.#pendingOwnerRequestSequence === undefined)
      return this.#pendingOwnerRequest;
    const latest = this.#store
      .replyLifecycleFor(this.#pendingOwnerRequestSequence)
      ?.events.at(-1)?.state;
    return latest === "received" ||
      latest === "generation_started" ||
      latest === "generated"
      ? this.#pendingOwnerRequest
      : undefined;
  }

  #recoverableReplyAfterRestart(): {
    readonly message: CompanionMessage;
  } | null {
    const record = this.#store.latestReplyLifecycle();
    const latest = record?.events.at(-1);
    if (
      record === null ||
      (latest?.state !== "received" &&
        !(
          latest?.state === "interrupted" &&
          latest.reasonCode === "process_restart_with_generation_unresolved"
        ))
    )
      return null;
    const message = this.#store.messageBySequence(record.ownerMessageSequence);
    if (message?.role === "owner") return { message };
    this.#tryRecordReplyLifecycleEvent(
      record.ownerMessageSequence,
      "interrupted",
      "owner_message_unavailable",
    );
    return null;
  }

  #tryRecordReplyLifecycleEvent(
    ownerMessageSequence: number,
    state: CompanionReplyLifecycleState,
    reasonCode?: CompanionReplyLifecycleReasonCode,
  ): boolean {
    try {
      this.#store.recordReplyLifecycleEvent(
        ownerMessageSequence,
        state,
        reasonCode,
      );
      return true;
    } catch (error) {
      this.#logError(error, "Reply lifecycle could not be persisted");
      return false;
    }
  }

  #recordReplyInterruption(
    ownerMessageSequence: number,
    reasonCode: CompanionReplyLifecycleReasonCode,
  ): void {
    const latest = this.#store
      .replyLifecycleFor(ownerMessageSequence)
      ?.events.at(-1)?.state;
    if (
      latest === "send_unknown" ||
      latest === "send_call_resolved" ||
      latest === "durable_stop"
    )
      return;
    this.#tryRecordReplyLifecycleEvent(
      ownerMessageSequence,
      latest === "send_started" ? "send_unknown" : "interrupted",
      reasonCode,
    );
  }

  async #replyDuringGoalTurn(
    ownerMessage: string,
    ownerMessageSequence: number,
  ): Promise<void> {
    this.#cancelInterleavedOwnerReply(
      "A newer owner message superseded reply",
      "newer_owner_input",
    );
    const run: InterleavedOwnerReplyRun = {
      generation: ++this.#ownerReplyGeneration,
      controller: new AbortController(),
      ownerMessageSequence,
    };
    this.#activeInterleavedOwnerReply = run;
    try {
      if (this.#isStopped() || !this.#isCurrentInterleavedOwnerReply(run))
        return;
      const observation = await this.#body.observe({
        ownerPositionException: true,
      });
      if (this.#isStopped() || !this.#isCurrentInterleavedOwnerReply(run))
        return;
      const snapshot = this.#store.snapshot();
      if (snapshot.stopped || this.#isStopped()) return;
      const input = this.#createDecisionInput(
        snapshot,
        observation,
        "owner asked a separate question during an active goal turn",
        ownerMessage,
        this.#runnablePendingOwnerRequest(),
        {
          pendingOwnerRequest: this.#runnablePendingOwnerRequest() ?? null,
        },
        ownerMessageSequence,
      );
      if (
        !this.#tryRecordReplyLifecycleEvent(
          ownerMessageSequence,
          "generation_started",
        )
      )
        return;
      const decision = await this.#agent.decide(input, run.controller.signal);
      if (this.#isStopped() || !this.#isCurrentInterleavedOwnerReply(run))
        return;
      if (
        !this.#tryRecordReplyLifecycleEvent(ownerMessageSequence, "generated")
      )
        return;
      if (decision.ownerMessageDisposition === "update_goal") {
        await this.#requestWake({
          reason: "owner explicitly changed the active goal",
          ownerMessage,
          ownerMessageSequence,
        });
        return;
      }
      if (decision.ownerMessageDisposition !== "answer_only") {
        await this.#speakInterleavedOwnerReply(
          ownerReplyFailed,
          run,
          ownerMessageSequence,
        );
        return;
      }
      const reply = decision.speech?.trim();
      await this.#speakInterleavedOwnerReply(
        reply === undefined || reply.length === 0
          ? ownerReplyUnavailable
          : reply,
        run,
        ownerMessageSequence,
      );
    } catch (error) {
      if (
        !run.controller.signal.aborted &&
        this.#isCurrentInterleavedOwnerReply(run) &&
        !this.#isStopped()
      ) {
        this.#logError(error, "Interleaved owner reply failed");
        this.#tryRecordReplyLifecycleEvent(
          ownerMessageSequence,
          "generation_failed",
          "judgment_failed",
        );
        await this.#speakInterleavedOwnerReply(
          error instanceof InferenceBlocked
            ? "今は会話の利用制限がかかっているよ。"
            : ownerReplyFailed,
          run,
          ownerMessageSequence,
        );
      }
    } finally {
      if (this.#activeInterleavedOwnerReply === run)
        this.#activeInterleavedOwnerReply = undefined;
    }
  }

  #createDecisionInput(
    snapshot: CompanionSnapshot,
    observation: PlayerBodyObservation,
    wakeReason: string,
    ownerMessage?: string,
    pendingOwnerRequest?: string,
    ownerReplyContext?: CompanionDecisionInput["ownerReplyContext"],
    ownerMessageSequence?: number,
  ): CompanionDecisionInput {
    const query =
      ownerMessage ??
      pendingOwnerRequest ??
      ownerReplyContext?.pendingOwnerRequest ??
      snapshot.goal?.title ??
      snapshot.interests[0] ??
      "Minecraftで共有した経験と現在の状況";
    const recalledMemories = this.#store.recall(
      query,
      this.#memoryContextLimit,
    );
    const latestLifeMemory = this.#store.latestObservedLifeMemory();
    const latestChestLocation = this.#store.latestObservedChestLocation();
    const latestBedLocation = this.#store.latestObservedBedLocation();
    const latestHomePois = this.#store.latestObservedHomePois(8);
    const latestPriorityMemories = [
      latestLifeMemory,
      latestChestLocation,
      latestBedLocation,
    ].filter((memory): memory is NonNullable<typeof memory> => memory !== null);
    const latestPriorityIds = new Set(
      latestPriorityMemories.map((memory) => memory.id),
    );
    const memories =
      latestPriorityMemories.length === 0
        ? recalledMemories
        : [
            ...latestPriorityMemories,
            ...recalledMemories.filter(
              (memory) => !latestPriorityIds.has(memory.id),
            ),
          ].slice(0, this.#memoryContextLimit);
    return {
      snapshot,
      work: this.#store.work(),
      observation,
      wakeReason,
      messages: this.#store.recentMessages(24),
      memories,
      homePoiMemories: latestHomePois,
      recentOutcomes: this.#store.readRecentOutcomes(),
      ...(ownerMessage === undefined ? {} : { ownerMessage }),
      ...(pendingOwnerRequest === undefined ? {} : { pendingOwnerRequest }),
      ...(ownerReplyContext === undefined ? {} : { ownerReplyContext }),
      ...(ownerMessageSequence === undefined ? {} : { ownerMessageSequence }),
      ...(this.#cachedKnowledge === undefined
        ? {}
        : { knowledge: this.#cachedKnowledge }),
    };
  }

  #isCurrentInterleavedOwnerReply(run: InterleavedOwnerReplyRun): boolean {
    return (
      this.#activeInterleavedOwnerReply === run &&
      run.generation === this.#ownerReplyGeneration &&
      !run.controller.signal.aborted
    );
  }

  #cancelInterleavedOwnerReply(
    reason: string,
    lifecycleReasonCode?: CompanionReplyLifecycleReasonCode,
  ): void {
    this.#ownerReplyGeneration += 1;
    const active = this.#activeInterleavedOwnerReply;
    this.#activeInterleavedOwnerReply = undefined;
    if (active !== undefined && lifecycleReasonCode !== undefined)
      this.#recordReplyInterruption(
        active.ownerMessageSequence,
        lifecycleReasonCode,
      );
    active?.controller.abort(new Error(reason));
  }

  async #speakInterleavedOwnerReply(
    text: string,
    run: InterleavedOwnerReplyRun,
    ownerMessageSequence: number,
  ): Promise<void> {
    await this.#speakOwnerReply(text, ownerMessageSequence, () =>
      this.#isCurrentInterleavedOwnerReply(run),
    );
  }

  /** Stop local work while preserving the durable owner stop state as-is. */
  public async shutdown(): Promise<void> {
    this.#room?.cancel();
    if (this.#disposed) return;
    this.#disposed = true;
    this.#expedition?.abort();
    this.#body.setWaterRecoveryEnabled?.(false);
    this.#cancelInterleavedOwnerReply("Companion runtime shutdown");
    this.#pendingOwnerRequest = undefined;
    this.#pendingOwnerRequestSequence = undefined;
    this.#activeOwnerReplySequence = undefined;
    this.#activeOwnerReplyGeneration = undefined;
    this.#ownerReplyInterruptedByDamage = false;
    this.#ownerFollowRequested = false;
    this.#damageReflexPending = false;
    this.#waterRecoveryActive = false;
    this.#waterRecoveryAttempted = false;
    this.#waterRecoveryDryCandidate = undefined;
    this.#waterRecoveryTrigger = undefined;
    this.#waterRecoveryTargetBlock = undefined;
    this.#damagedCollectionCandidate = undefined;
    this.#equipmentUpkeepQueued = false;
    this.#equipmentSweepCooldown = undefined;
    this.#generation += 1;
    this.#pendingWake = undefined;
    this.#clearMaintenanceTimer();
    this.#clearTimers();
    this.#unsubscribeBody?.();
    this.#unsubscribeBody = undefined;
    this.#activeDecision?.abort(new Error("Companion runtime shutdown"));
    this.#activeBody?.controller.abort(new Error("Companion runtime shutdown"));
    await this.#maintenanceActionFinished;
    await this.#drainPromise;
  }

  async #requestWake(wake: PendingWake): Promise<void> {
    if (this.#expedition || this.#awaitingLife || this.#awaitingConnection)
      return;
    if (wake.mode !== undefined || wake.ownerMessage !== undefined)
      this.#cancelInterleavedOwnerReply(
        "A newer owner action superseded reply",
        "newer_owner_input",
      );
    const ownerActionWake =
      wake.ownerMessage !== undefined ||
      wake.mode === "follow_owner" ||
      wake.mode === "equipment_upkeep";
    if (
      ownerActionWake &&
      this.#activeOwnerReplySequence !== undefined &&
      this.#activeOwnerReplySequence !== wake.ownerMessageSequence
    )
      this.#recordReplyInterruption(
        this.#activeOwnerReplySequence,
        "newer_owner_input",
      );
    if (wake.mode === "follow_owner" || wake.mode === "equipment_upkeep") {
      this.#pendingOwnerRequest = undefined;
      this.#pendingOwnerRequestSequence = undefined;
    } else if (wake.ownerMessage !== undefined) {
      this.#pendingOwnerRequest = wake.ownerMessage;
      this.#pendingOwnerRequestSequence = wake.ownerMessageSequence;
    }
    const maintenanceAction = this.#maintenanceActionFinished;
    const activeBody = this.#activeBody;
    const ownerWake =
      wake.mode === "follow_owner" ||
      wake.mode === "equipment_upkeep" ||
      wake.ownerMessage !== undefined;
    const collectionDamageInterrupt =
      wake.mode === "damage_reflex" &&
      activeBody?.operation.kind === "collect_item" &&
      (this.#waterRecoveryTrigger?.interruptedOperationId ===
        activeBody.operationId ||
        this.#damagedCollectionCandidate?.operationId ===
          activeBody.operationId);
    const ownerMaintenanceInterrupt =
      (ownerWake || wake.mode === "damage_reflex") &&
      (activeBody?.operation.kind === "look_sweep" ||
        activeBody?.operation.kind === "collect_item");
    let maintenanceInterruptGeneration: number | undefined;
    if (
      activeBody !== undefined &&
      maintenanceAction !== undefined &&
      this.#maintenanceActionInFlight &&
      (ownerMaintenanceInterrupt || collectionDamageInterrupt)
    ) {
      // These operations have no open window to clean up; let the newer wake
      // stop them before maintenance can continue to another candidate.
      this.#generation += 1;
      maintenanceInterruptGeneration = this.#generation;
      this.#pendingWake = wake;
      activeBody.controller.abort(
        new Error(
          collectionDamageInterrupt
            ? "Damage response interrupted automatic item collection"
            : activeBody.operation.kind === "collect_item"
              ? "Owner action superseded automatic item collection"
              : "Owner action superseded the automatic equipment sweep",
        ),
      );
    }
    if (maintenanceAction !== undefined) await maintenanceAction;
    if (this.#disposed || this.#isStopped()) return;
    if (
      maintenanceInterruptGeneration !== undefined &&
      !this.#isCurrent(maintenanceInterruptGeneration)
    )
      return;
    if (wake.mode !== "damage_reflex") {
      this.#activeOwnerReplyGeneration = undefined;
      this.#ownerReplyInterruptedByDamage = false;
      this.#damageReflexPending = false;
      this.#waterRecoveryActive = false;
      this.#damagedCollectionCandidate = undefined;
      this.#damageReflexContext = undefined;
    }
    if (wake.mode !== "damage_reflex" && wake.mode !== "equipment_upkeep")
      this.#equipmentUpkeepQueued = false;
    if (wake.mode !== "follow_owner") this.#ownerFollowRequested = false;
    if (this.#waitTimer !== undefined) clearTimeout(this.#waitTimer);
    if (this.#worldChangeTimer !== undefined)
      clearTimeout(this.#worldChangeTimer);
    this.#waitTimer = undefined;
    this.#worldChangeTimer = undefined;
    this.#wakeAt = null;
    this.#wakeReason = wake.reason;
    if (maintenanceInterruptGeneration === undefined) this.#generation += 1;
    this.#activeDecision?.abort(new Error("Companion judgment superseded"));
    this.#pendingWake = wake;
    if (this.#activeBody !== undefined) {
      this.#activeBody.controller.abort(new Error("Companion intent changed"));
    }
    const drain = this.#ensureDrain();
    if (wake.mode === "follow_owner") {
      void drain.catch((error: unknown) =>
        this.#logError(error, "Companion wake failed"),
      );
      return;
    }
    await drain;
  }

  #activate(maintain = true): boolean {
    if (this.#disposed || this.#started) return false;
    this.#started = true;
    if (maintain && !this.#isStopped()) {
      this.#body.setWaterRecoveryEnabled?.(true);
      this.#armMaintenanceTimer();
    }
    return true;
  }

  #armMaintenanceTimer(): void {
    if (
      this.#maintenanceTimer !== undefined ||
      !this.#started ||
      this.#disposed ||
      this.#isStopped()
    )
      return;
    this.#maintenanceTimer = setInterval(() => {
      void this.#checkMaintenance();
    }, maintenanceCheckIntervalMs);
    this.#maintenanceTimer.unref();
  }

  #clearMaintenanceTimer(): void {
    if (this.#maintenanceTimer !== undefined)
      clearInterval(this.#maintenanceTimer);
    this.#maintenanceTimer = undefined;
  }

  #notePickupRisk(outcome: CompanionOutcomeInput | null, announce = true) {
    if (outcome?.operation.kind !== "collect_item" || !outcome.bodyEvidence)
      return;
    const { before, after } = outcome.bodyEvidence;
    if (
      before.health === null ||
      after.health === null ||
      after.health >= before.health ||
      !after.position ||
      !after.dimension ||
      after.dimension !== before.dimension
    )
      return;
    const now = Date.now();
    const until =
      Date.parse(outcome.observedAt ?? new Date(now).toISOString()) +
      unsafePickupDuration;
    if (!Number.isFinite(until) || until <= now) return;
    this.#rememberRisk(after.position, after.dimension, until, announce);
  }

  #rememberRisk(
    p: { x: number; y: number; z: number },
    dimension: string,
    until: number,
    announce = false,
  ) {
    const now = Date.now();
    this.#unsafePickups = this.#unsafePickups.filter((z) => z.until > now);
    const nearby = this.#unsafePickups.find(
      (z) =>
        z.dimension === dimension &&
        Math.hypot(z.x - p.x, z.y - p.y, z.z - p.z) < 5,
    );
    if (nearby) {
      nearby.until = Math.max(nearby.until, until);
      return;
    }
    this.#unsafePickups.push({ ...p, dimension, until });
    this.#unsafePickups.sort((a, b) => b.until - a.until).splice(12);
    if (announce)
      this.#room?.life(
        "回収中に被害を確認。5分間は他の地点の落とし物を優先します",
      );
  }

  // A retreat can change the drop ID or clear the food search. Do not
  // walk straight back into the injury site for another bite while weak.
  #injuredFoodPickup(v: PlayerBodyObservation, entity: BodyVisibleEntity) {
    const p = entity.position;
    return (
      (v.self.health ?? 20) < 12 &&
      !!entity.droppedItem &&
      this.#isRoutineFood(entity.droppedItem.name) &&
      this.#unsafePickups.some(
        (z) =>
          z.dimension === v.dimension &&
          z.until > Date.now() &&
          Math.hypot(p.x - z.x, p.y - z.y, p.z - z.z) < 5,
      )
    );
  }

  #riskyPickup(entity: BodyVisibleEntity, dimension: string) {
    if (
      this.#respawnAt &&
      Date.now() - this.#respawnAt < 60000 &&
      entity.distance > 16
    )
      return true;
    const p = entity.position;
    if (this.#room?.atLoss(p, dimension)) return true;
    return this.#unsafePickups.some(
      (z) =>
        z.dimension === dimension &&
        z.until > Date.now() &&
        Math.hypot(p.x - z.x, p.y - z.y, p.z - z.z) <= 16,
    );
  }

  #comparePickup(
    dimension: string,
    left: BodyVisibleEntity,
    right: BodyVisibleEntity,
  ) {
    return (
      Number(this.#riskyPickup(left, dimension)) -
      Number(this.#riskyPickup(right, dimension))
    );
  }

  #refreshAutomaticPickupSuppressions(
    observation: PlayerBodyObservation,
  ): void {
    this.#room?.noteContestedLoss(observation);
    const automaticPickupRange =
      observation.perception.nearbyDroppedItems?.maxDistance ??
      observation.perception.maxDistance;
    const observedTargets = new Set<string>();
    for (const entity of visibleDroppedItems(observation)) {
      const item = entity.droppedItem;
      if (
        item !== undefined &&
        Number.isFinite(entity.distance) &&
        entity.distance <= automaticPickupRange
      )
        observedTargets.add(
          automaticPickupFingerprint(
            observation.dimension,
            entity.id,
            item.name,
            item.count,
          ),
        );
    }
    for (const fingerprint of this.#automaticPickupSuppressed.keys()) {
      if (!observedTargets.has(fingerprint))
        this.#automaticPickupSuppressed.delete(fingerprint);
    }
  }

  #refreshWaterRecoveryLatch(observation: PlayerBodyObservation): void {
    const { self } = observation;
    if (self.inWater === false) this.#damagedCollectionCandidate = undefined;

    const observedAtMs = Date.parse(observation.observedAt);
    const now = Date.now();
    const y = self.position.y;
    if (
      self.inWater !== false ||
      self.health === null ||
      !Number.isFinite(self.health) ||
      self.health <= 0 ||
      self.oxygen === null ||
      !Number.isFinite(self.oxygen) ||
      self.oxygen <= 5 ||
      !Number.isFinite(self.velocity.y) ||
      Math.abs(self.velocity.y) > 0.05 ||
      !Number.isFinite(y) ||
      !Number.isFinite(observedAtMs) ||
      observedAtMs > now ||
      now - observedAtMs > waterRecoveryDryMaximumAgeMs
    ) {
      this.#waterRecoveryDryCandidate = undefined;
      return;
    }

    const candidate = this.#waterRecoveryDryCandidate;
    if (candidate === undefined) {
      this.#waterRecoveryDryCandidate = {
        observedAtMs,
        dimension: observation.dimension,
        lifeEpoch: this.#waterRecoveryLifeEpoch,
        y,
      };
      return;
    }

    const intervalMs = observedAtMs - candidate.observedAtMs;
    if (
      candidate.dimension !== observation.dimension ||
      candidate.lifeEpoch !== this.#waterRecoveryLifeEpoch ||
      now - candidate.observedAtMs < 0 ||
      now - candidate.observedAtMs > waterRecoveryDryMaximumAgeMs ||
      intervalMs <= 0 ||
      intervalMs > waterRecoveryDryMaximumAgeMs ||
      Math.abs(y - candidate.y) > 0.1
    ) {
      this.#waterRecoveryDryCandidate = {
        observedAtMs,
        dimension: observation.dimension,
        lifeEpoch: this.#waterRecoveryLifeEpoch,
        y,
      };
      return;
    }
    if (intervalMs < waterRecoveryDryMinimumIntervalMs) return;

    this.#waterRecoveryAttempted = false;
    this.#waterRecoveryTrigger = undefined;
    this.#waterRecoveryDryCandidate = undefined;
  }

  #isWaterRecoveryTargetBlocked(
    entityId: number,
    dimension: string,
    ownerAuthorized = false,
  ): boolean {
    const block = this.#waterRecoveryTargetBlock;
    if (
      block === undefined ||
      ownerAuthorized ||
      this.#pendingOwnerRequest !== undefined ||
      this.#ownerFollowRequested
    )
      return false;
    return block.dimension === dimension && block.entityId === entityId;
  }

  readonly #doorNoticeAt = new Map<string, number>();
  async #closeIndoorDoor(
    view: PlayerBodyObservation,
    generation: number,
    allowApproach = false,
  ): Promise<boolean> {
    if (
      !this.#body.indoorDoor ||
      !this.#isBodyDispatchAllowed(generation) ||
      !canPerformUpkeep(view) ||
      view.self.mountedEntityId !== null ||
      view.window ||
      this.#runnablePendingOwnerRequest() ||
      this.#waterRecoveryTrigger ||
      this.#pendingWake ||
      this.#activeBody ||
      this.#room?.idle ||
      this.#store.snapshot().plan
    )
      return false;
    const walk =
      (allowApproach || this.#maintenanceActionInFlight) &&
      this.#store.work()?.status !== "active";
    const door = this.#body.indoorDoor(
      (position) =>
        this.#isBodyDispatchAllowed(generation) &&
        (!this.#room ||
          (this.#room.mode === "auto" &&
            this.#room.permits(
              { kind: "use", target: { kind: "block", position } },
              view.dimension,
            ))),
      walk,
      (reason) => {
        const now = Date.now();
        if (!this.#recorder || now < (this.#doorNoticeAt.get(reason) ?? 0))
          return;
        this.#doorNoticeAt.set(reason, now + 30000);
        this.#recorder.event("世界", "戸締まり見送り ・ " + reason, { reason });
      },
    );
    if (!door) return false;
    if (door.approach) {
      if (!walk) return false;
      const { x, y, z } = door.approach;
      const op = {
        kind: "move_to",
        position: { x, y, z },
        range: 0.55,
      } as const;
      if (this.#room && !this.#room.permits(op, view.dimension)) return false;
      const approach = this.#recorder?.event(
        "実行系",
        "戸締まり ・ 接近を選択",
        { position: door.position, approach: door.approach },
      );
      await this.#executeLocalAction(
        op,
        "屋内の通路から開いた戸口の手前まで移動し、次の観測で再確認",
        generation,
        "戸締まりのため屋内を移動",
        view,
        undefined,
        approach,
      );
      return true;
    }
    const attempt = this.#recorder?.event("実行系", "戸締まり ・ 閉鎖を選択", {
      position: door.position,
    });
    const result = await this.#executeLocalAction(
      { kind: "use", target: { kind: "block", position: door.position } },
      "対象の開閉状態が閉に変化したことを確認",
      generation,
      "屋内の戸締まり",
      view,
      { closeDoor: door },
      attempt,
    );
    this.#recorder?.event(
      "世界",
      result.confirmed ? "戸締まり ・ 閉鎖を確認" : "戸締まり ・ 閉鎖未確認",
      { position: door.position, confirmed: result.confirmed },
      attempt,
    );
    return true;
  }

  #indoorSupplies(observation: PlayerBodyObservation) {
    const pursuit = this.#pursuit;
    if (!pursuit) return;
    if (
      pursuit.dimension !== observation.dimension ||
      pursuit.until <= Date.now()
    ) {
      this.#pursuit = undefined;
      return;
    }
    if (
      (observation.self.food ?? 0) < 12 ||
      observation.self.inWater ||
      observation.self.onFire ||
      observation.self.inLava ||
      observation.self.suffocating ||
      visibleThreats(observation, this.#ownerUsername).length
    )
      return;
    const site = this.#body.worksite?.();
    if (!site) return;
    const close = pursuit.nearby();
    if (close && site.sheltered?.()) return site.sheltered.bind(site);
    const screened = (p: BodyBlockCoordinates) =>
      behindCover(
        site,
        { position: pursuit.lastSeen },
        p.x,
        Math.floor(p.y),
        p.z,
      );
    // A pursuer changes position while rounding the end of a wall. The
    // old ray can clear the corner even when the fresh view is occluded.
    const visible = observation.perception.nearbyHostiles;
    // Once the chase breaks, avoid immediately provisioning back
    // towards the same visible thrower. Other work may continue.
    const distant = visible?.entities.find(
      (m) => m.id === pursuit.id && m.distance > 16,
    );
    if (
      distant &&
      ((close && pursuit.flanked) ||
        pursuit.until - Date.now() > 50000 ||
        this.#body.poisoned?.())
    ) {
      // Walking to a point on the other side can cross the same threat.
      // Check the segment as well as its endpoint, using the fresh sighting.
      const from = observation.self.position;
      return (p: BodyBlockCoordinates) => {
        const dx = p.x - from.x,
          dz = p.z - from.z;
        const x = distant.position.x - from.x,
          z = distant.position.z - from.z;
        const u = Math.max(
          0,
          Math.min(1, (x * dx + z * dz) / (dx * dx + dz * dz || 1)),
        );
        return (
          Math.hypot(dx, dz) <= 6 &&
          Math.hypot(x - u * dx, z - u * dz) >= 16 &&
          Math.abs(p.y - from.y) <= 1.5
        );
      };
    }
    if (!close) return;
    const lostBehindCover =
      visible?.source === "client_received_unoccluded_nearby_hostiles" &&
      visible.maxDistance >= 23 &&
      !visible.omittedEntityCandidates &&
      !visible.candidateSearchMayBeTruncated &&
      !visible.entities.some((m) => m.id === pursuit.id);
    return lostBehindCover || screened(observation.self.position)
      ? screened
      : undefined;
  }

  // Opt in only from ordinary work. Escape, defense and owner-follow also
  // use movement primitives and must never pause for a torch.
  #canLightRoute(view: PlayerBodyObservation): boolean {
    const now = Date.now();
    const pursuit = this.#pursuit;
    return (
      this.#room?.mode === "auto" &&
      !this.#damageReflexPending &&
      !this.#waterRecoveryTrigger &&
      !this.#waterRecoveryActive &&
      now >= this.#escapeUntil &&
      now >= this.#blastExitUntil &&
      !(
        pursuit?.dimension === view.dimension &&
        pursuit.until > now &&
        pursuit.nearby()
      ) &&
      view.self.inWater === false &&
      !view.self.inLava &&
      !view.self.onFire &&
      !view.self.suffocating &&
      !visibleThreats(view, this.#ownerUsername).length
    );
  }

  #dailySupplies(
    room: ControlRoom,
    observation: PlayerBodyObservation,
    stage: "preview" | "selection",
  ) {
    if (
      !room.provisionDue ||
      this.#runnablePendingOwnerRequest() ||
      this.#waterRecoveryTrigger
    )
      return;
    let checkEmergencyMeal = false;
    if (observation.self.food !== null && observation.self.food < 20) {
      const meals = this.#knownFoodInventory(observation);
      const ordinary = meals.some((i) => this.#isRoutineFood(i.name));
      const emergency =
        !ordinary &&
        criticalFoodGap(observation) &&
        meals.some((i) => i.name === "rotten_flesh") &&
        !this.#mealExposed(observation) &&
        room.permits(
          { kind: "consume", item: "rotten_flesh" },
          observation.dimension,
        );
      if (ordinary || emergency) {
        const key = foodAttemptFingerprint(observation, meals);
        if (
          key !== this.#failedFoodAttemptFingerprint &&
          key !== this.#foodUseSuppressedFingerprint
        ) {
          if (ordinary) return;
          checkEmergencyMeal = true;
        }
      }
    }
    const covered = this.#indoorSupplies(observation);
    return room.provision(
      observation,
      (p) =>
        this.#unsafePickups.some(
          (a) =>
            a.dimension === observation.dimension &&
            a.until > Date.now() &&
            Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z) < 16,
        ),
      stage,
      covered,
      checkEmergencyMeal,
    );
  }

  async #checkMaintenance(): Promise<void> {
    if (this.#room && this.#started && !this.#disposed && !this.#isStopped()) {
      try {
        this.#room.sample();
        if (this.#room.ready()) {
          if (
            !this.#drainPromise &&
            !this.#maintenanceActionInFlight &&
            !this.#pendingWake &&
            !this.#activeBody
          )
            this.#fireWake({ reason: "scheduled mission eligible" });
          return;
        }
        if (this.#room.idle) return;
      } catch {
        return;
      }
    }
    if (
      this.#outcomePersistenceBlocked ||
      this.#maintenanceObservationInFlight ||
      !this.#started ||
      this.#disposed ||
      this.#store.work()?.status === "active" ||
      this.#isStopped()
    )
      return;
    this.#maintenanceObservationInFlight = true;
    const generation = this.#generation;
    let observation: PlayerBodyObservation;
    try {
      observation = await this.#body.observe({
        ownerPositionException: true,
      });
    } catch (error) {
      if (this.#isCurrent(generation) && !this.#isStopped())
        this.#logError(error, "Periodic upkeep observation failed");
      return;
    } finally {
      this.#maintenanceObservationInFlight = false;
    }
    if (!this.#isCurrent(generation) || this.#isStopped()) return;
    try {
      this.#rememberVisibleChests(observation);
      this.#rememberVisibleBeds(observation);
      this.#refreshAutomaticPickupSuppressions(observation);

      const snapshot = this.#store.snapshot();
      this.#refreshWaterRecoveryLatch(observation);
      if (
        this.#store.work()?.status === "active" ||
        this.#body.recoveringBreath?.() ||
        !canPerformUpkeep(observation) ||
        observation.window !== null ||
        this.#maintenanceActionInFlight ||
        this.#activeDecision !== undefined ||
        this.#activeBody !== undefined ||
        this.#drainPromise !== undefined ||
        this.#pendingWake !== undefined ||
        this.#worldChangeTimer !== undefined ||
        snapshot.plan !== null ||
        snapshot.activeOperation !== null
      )
        return;

      // A failed inventory search must not wake the model or reset its budget timer.
      if (
        this.#room &&
        this.#dailySupplies(this.#room, observation, "preview")
      ) {
        this.#fireWake({ reason: "Check daily supplies from fresh inventory" });
        return;
      }
      this.#maintenanceActionInFlight = true;
      let finishMaintenanceAction!: () => void;
      this.#maintenanceActionFinished = new Promise<void>((resolve) => {
        finishMaintenanceAction = resolve;
      });
      try {
        const food = await this.#runFoodUpkeep(observation, generation);
        if (this.#recheckMealDanger(food, generation)) return;
        if (!this.#isCurrent(generation) || this.#isStopped()) return;
        observation = food.observation ?? observation;
        if (this.#hasActiveBodyRun() || this.#store.snapshot().plan !== null)
          return;
        if (await this.#closeIndoorDoor(observation, generation)) return;
        await this.#runEquipmentUpkeep(observation, generation, false, false);
      } finally {
        this.#maintenanceActionInFlight = false;
        this.#maintenanceActionFinished = undefined;
        finishMaintenanceAction();
      }
    } catch (error) {
      if (this.#isCurrent(generation) && !this.#isStopped())
        this.#logError(error, "Periodic upkeep check failed");
    }
  }

  #fireWake(wake: PendingWake): void {
    void this.#requestWake(wake).catch((error: unknown) =>
      this.#logError(error, "Companion wake failed"),
    );
  }

  #ensureDrain(): Promise<void> {
    if (this.#drainPromise !== undefined) return this.#drainPromise;
    const drain = this.#drain().finally(() => {
      if (this.#drainPromise === drain) this.#drainPromise = undefined;
      if (this.#pendingWake !== undefined && !this.#disposed)
        void this.#ensureDrain();
    });
    this.#drainPromise = drain;
    return drain;
  }

  async #drain(): Promise<void> {
    while (this.#pendingWake !== undefined && !this.#disposed) {
      const wake = this.#pendingWake;
      this.#pendingWake = undefined;
      if (this.#isStopped()) return;
      const generation = this.#generation;
      if (wake.mode === "follow_owner") await this.#followOwner(generation);
      else if (wake.mode === "equipment_upkeep")
        await this.#runEquipmentUpkeepFromWake(generation);
      else await this.#think(wake, generation);
      if (
        wake.mode === "damage_reflex" &&
        this.#equipmentUpkeepQueued &&
        this.#isCurrent(generation) &&
        !this.#isStopped()
      ) {
        this.#pendingWake = {
          reason:
            "authenticated equipment request queued behind damage response",
          mode: "equipment_upkeep",
        };
      }
    }
  }

  #patrolExit(
    v: PlayerBodyObservation,
    mobs: ReturnType<typeof visibleThreats>,
    leg?: { id: number; target: BodyBlockCoordinates },
  ) {
    const pursuit = this.#pursuit,
      room = this.#room,
      w = mobs[0];
    if (
      !room ||
      pursuit?.dimension !== v.dimension ||
      pursuit.until <= Date.now() ||
      mobs.length !== 1 ||
      w?.name !== "witch" ||
      w.id !== pursuit.id ||
      !pursuit.nearby() ||
      v.window ||
      v.self.inWater ||
      v.self.onFire ||
      v.self.inLava ||
      v.self.suffocating ||
      (v.self.health ?? 0) < 12 ||
      (v.self.food ?? 0) <= 6
    )
      return false;
    const job = room.ready();
    if (job?.intent.kind !== "patrol" || job.urgent || job.tries) return false;
    const point = job.intent.route[job.cursor];
    if (!point) return !leg;
    if (
      leg &&
      (job.id !== leg.id ||
        leg.target.x !== point.x + 0.5 ||
        leg.target.y !== point.y ||
        leg.target.z !== point.z + 0.5)
    )
      return false;
    const site = this.#body.worksite?.();
    return (
      !!site &&
      patrolExit(v, site, w, point, (p) => !room.excludes(p, v.dimension))
    );
  }

  async #escapeDanger(
    v: PlayerBodyObservation,
    generation: number,
    hurt: boolean,
    travelThreat?: number,
  ) {
    if (
      !this.#body.worksite ||
      this.#waterRecoveryTrigger ||
      (this.#room && this.#room.mode !== "auto")
    )
      return false;
    const now = Date.now(),
      s = v.self;
    const freshLife = now - this.#respawnAt < 15000;
    const mobs = visibleThreats(v, this.#ownerUsername);
    const near = mobs[0];
    const retry = () =>
      this.#setWakeTimer(
        near?.name === "witch" ? 40 : 180,
        { reason: "Recheck position and threats after escape" },
        true,
      );
    // A spawn packet can arrive before the new entities, health and terrain.
    if (
      freshLife &&
      now - this.#respawnAt < 1300 &&
      (!near || (s.health ?? 0) <= 0)
    ) {
      retry();
      return true;
    }
    const chase =
      now < this.#escapeUntil &&
      !!near &&
      (continuingBlastPursuit(mobs, now < this.#blastExitUntil) ||
        (near.name === "witch" && near.distance < 16) ||
        (near.distance < (s.inWater ? 16 : 15) &&
          (freshLife ||
            hurt ||
            s.inWater === true ||
            !clearForTravel(v, mobs))));
    // Loss of contact ends the spawn-specific tactics even when this
    // observation needs no action. Keep the ordinary escape timer intact.
    if (!chase) this.#spawnPursuit = false;
    if (s.sleeping || s.mountedEntityId !== null || (s.health ?? 0) <= 0)
      return false;
    const map = this.#body.worksite();
    const permitted = (position: { x: number; y: number; z: number }) =>
      !this.#room ||
      this.#room.permits(
        { kind: "move_to", position, range: 0.5 },
        v.dimension,
      );
    const blockage =
      s.suffocating &&
      fallingAtEye(s.position, s.eyeHeight, (p) => map.cell(p));
    if (blockage) {
      let beforeDig = v;
      const stacked = isBurialBlock(
        map.cell({ ...blockage, y: blockage.y + 1 }),
      );
      const exit =
        stacked && burialExit(v, blockage, map, permitted, this.#failedExits);
      if (exit) {
        this.#escapingSince = now;
        try {
          const step = await this.#executeLocalAction(
            { kind: "move_to", position: exit, range: 0.5 },
            "落下列の外で呼吸と足場を確認",
            generation,
            "連続する落下物から横に退避",
            v,
            { escapeSprint: true },
          );
          if (!this.#isBodyDispatchAllowed(generation)) return true;
          const after = step.observation;
          const pos = after?.self.position;
          if (
            after?.dimension === v.dimension &&
            after.self.suffocating === false &&
            pos &&
            (Math.abs(pos.x - blockage.x - 0.5) >= 0.74 ||
              Math.abs(pos.z - blockage.z - 0.5) >= 0.74)
          ) {
            this.#failedExits = [];
            retry();
            return true;
          }
          this.#failedExits = [...this.#failedExits.slice(-2), exit];
          // A failed move can still change the overlapping cell. Dig only
          // after reading the actual obstruction again.
          const fresh = after ?? (await this.#body.observe());
          const current =
            fresh.self.suffocating &&
            fallingAtEye(fresh.self.position, fresh.self.eyeHeight, (p) =>
              map.cell(p),
            );
          if (
            fresh.dimension !== v.dimension ||
            !current ||
            current.x !== blockage.x ||
            current.y !== blockage.y ||
            current.z !== blockage.z
          ) {
            if (this.#isBodyDispatchAllowed(generation)) retry();
            return true;
          }
          beforeDig = fresh;
        } finally {
          this.#escapingSince = 0;
        }
      }
      const dig = { kind: "dig", position: blockage } as const;
      const allowed = () =>
        this.#isBodyDispatchAllowed(generation) &&
        (!this.#room || this.#room.permits(dig, v.dimension));
      if (allowed()) {
        this.#escapingSince = now;
        try {
          const cleared = await this.#executeLocalAction(
            dig,
            "頭部の空間と体力を再確認",
            generation,
            "頭に重なった落下ブロックを除去",
            beforeDig,
            {
              clearBurial: true,
              confirmDig: (fresh) =>
                fresh.dimension === v.dimension && allowed(),
            },
          );
          // The column is briefly air while its next block is falling.
          // Recheck after that drop before starting a meal or ordinary walk.
          if (stacked && cleared.confirmed) {
            // Keep the damage reflex active through the air gap. A new
            // damage wake could otherwise preempt the scheduled observation.
            for (let tick = 0; tick < 12 && allowed(); tick++) {
              if (isBurialBlock(map.cell(blockage))) break;
              await delay(50);
            }
          }
          if (this.#isBodyDispatchAllowed(generation)) retry();
        } finally {
          this.#escapingSince = 0;
        }
        return true;
      }
    }
    if (s.inWater || s.onFire === false) this.#lavaBurnUntil = 0;
    const lava = lavaExit(
      v,
      map,
      permitted,
      this.#failedExits,
      now < this.#lavaBurnUntil ||
        now < this.#freshDigUntil ||
        hurt ||
        s.onFire === true,
    );
    if (lava?.contact) this.#lavaBurnUntil = now + 16000;
    const room = this.#room;
    const inlet =
      room && !lava && !near && now >= this.#sealAfter && blockedInflow(v, map);
    if (room && inlet) {
      const supplies = room.navigation(v.dimension);
      const item = [
        "cobblestone",
        "cobbled_deepslate",
        "andesite",
        "diorite",
        "granite",
      ].find(
        (name) =>
          supplies &&
          supplies.stock(name) > 0 &&
          supplies.place(inlet, name) &&
          supplies.equip(name),
      );
      if (item) {
        const plug = { kind: "place", position: inlet, item } as const;
        this.#sealAfter = now + 1500;
        const sealed = await this.#executeLocalAction(
          plug,
          "流入口の置換と足場を確認",
          generation,
          "退路のない坑道で溶岩を遮断",
          v,
          {
            replaceLava: true,
            confirmPlacement: () => {
              const fresh = room.navigation(v.dimension);
              return (
                this.#isBodyDispatchAllowed(generation) &&
                !!fresh &&
                fresh.place(inlet, item) &&
                fresh.equip(item) &&
                fresh.stock(item) > 0 &&
                room.matches(inlet, "lava", v.dimension)
              );
            },
          },
        );
        // Placing on one half of the wall can leave the other half
        // outside the view cone. Reinspect the seam before replanning.
        const after = sealed.observation;
        const inspect = {
          kind: "look",
          target: {
            x: inlet.x + 0.5,
            y: Math.floor(s.position.y) + 1,
            z: inlet.z + 0.5,
          },
        } as const;
        if (
          sealed.confirmed &&
          after?.dimension === v.dimension &&
          this.#isBodyDispatchAllowed(generation) &&
          !this.#damageReflexPending &&
          !this.#pendingWake &&
          !after.self.inLava &&
          !after.self.onFire &&
          !visibleThreats(after, this.#ownerUsername).length &&
          room.permits(inspect, v.dimension)
        )
          await this.#executeLocalAction(
            inspect,
            "坑道の上下の流入を確認",
            generation,
            "遮断した面と隣接する岩壁を見直す",
            after,
          );
        if (this.#isBodyDispatchAllowed(generation)) retry();
        return true;
      }
    }
    // Fire ticks continue after leaving the spill. A damage wake owns
    // the meal so the next burn tick cannot cancel it halfway through.
    if (
      !lava &&
      hurt &&
      now < this.#lavaBurnUntil &&
      !near &&
      !map.rangedHazards?.().length &&
      !s.inLava &&
      !s.inWater &&
      !v.window
    ) {
      if (
        (s.food ?? 20) < 20 &&
        s.inventory.some((i) => i.count > 0 && this.#isRoutineFood(i.name)) &&
        (!this.#room || this.#room.permits({ kind: "consume" }, v.dimension))
      )
        await this.#runFoodUpkeep(v, generation);
      // Do not flee back through the tunnel from a fictitious shooter.
      if (this.#isBodyDispatchAllowed(generation)) retry();
      return true;
    }
    const seen = this.#pursuit;
    const base = room?.landmarks?.home;
    // Ranged hazards include contacts on other floors. An intact ceiling
    // can separate several of them from the only visible pursuer.
    const observed = v.perception.nearbyHostiles;
    const isolated =
      seen &&
      observed?.source === "client_received_unoccluded_nearby_hostiles" &&
      observed.maxDistance >= 24 &&
      !observed.candidateSearchMayBeTruncated &&
      !observed.omittedEntityCandidates &&
      observed.entities.every((m) => m.id === seen.id || m.distance > 24);
    const scheduled = room?.patrolDueSoon(v.dimension, now);
    const runway =
      room &&
      (!near ||
        (near.name === "witch" && mobs.length === 1 && near.id === seen?.id)) &&
      base &&
      Math.hypot(s.position.x - base.x, s.position.z - base.z) < 14 &&
      !lava &&
      !s.inWater &&
      !v.window &&
      !s.onFire &&
      (s.food ?? 0) > 6 &&
      seen &&
      (seen.flanked || seen.approaching() || (!!near && near.distance < 10)) &&
      seen.dimension === v.dimension &&
      seen.until > now + (near ? 0 : 45000) &&
      seen.nearby() &&
      !room.ready() &&
      (!scheduled || !near) &&
      isolated
        ? leaveScreen(
            v,
            map,
            near?.position ?? seen.lastSeen,
            (p) =>
              !room.excludes(p, v.dimension) &&
              Math.hypot(p.x - base.x, p.z - base.z) <= 23,
            !!near,
            scheduled,
          )
        : undefined;
    // Ongoing poison can produce repeated unattributed damage while the
    // thrower is behind a wall. Recheck cover instead of inferring a new
    // projectile and running back out. A visible threat still wins.
    if (
      !lava &&
      !near &&
      !freshLife &&
      !runway &&
      (hurt || now < this.#projectileUntil) &&
      this.#body.poisoned?.() &&
      (this.#indoorSupplies(v) ||
        (seen?.dimension === v.dimension &&
          seen.until > now &&
          isolated &&
          !seen.nearby())) &&
      (isolated || (map.rangedHazards?.().length ?? 0) <= 1)
    ) {
      if (hurt) {
        retry();
        return true;
      }
      return false;
    }
    const repeated = hurt && !lava && now - this.#lastWound < 6000;
    if (hurt && !lava) this.#lastWound = now;
    // A hit during a stationary meal is enough to try a different footing.
    // Only this damage wake can request the move. With no usable exit the
    // normal damage response still runs and eating can resume.
    const mealHit =
      this.#damageReflexContext?.interruptedMeal === true &&
      !s.inWater &&
      !s.onFire &&
      !s.suffocating &&
      (s.food ?? 0) > 6;
    const unseen =
      hurt && !lava && !near && (mealHit || repeated || (s.health ?? 20) <= 12);
    if (unseen) this.#projectileUntil = now + 6000;
    const missiles =
      now < this.#projectileUntil || hurt || freshLife
        ? (map.rangedHazards?.() ?? [])
        : [];
    // A nearby drowned also appears in rangedHazards without a trident.
    // In water use the contact assessment to decide, and the full set of
    // hazards for the direction of the swim.
    const rangedDanger =
      !s.inWater &&
      missiles.length > 0 &&
      (hurt || now < this.#projectileUntil);
    const throwing = mobs.find(
      (m) =>
        m.name === "witch" &&
        (m.distance <= 12 ||
          (m.id === seen?.id &&
            seen.dimension === v.dimension &&
            seen.until > now &&
            seen.nearby())),
    );
    if (
      !hurt &&
      !lava &&
      !freshLife &&
      !rangedDanger &&
      this.#patrolExit(v, mobs)
    )
      return false;
    // A navigation interrupt is not damage. Reacquire the same visible
    // contact before committing to an escape, even when still at full health.
    const intercepted =
      travelThreat !== undefined &&
      mobs.some(
        (m) => m.id === travelThreat && (m.distance <= 10 || m === throwing),
      );
    // A bend can hide a close pursuer for the first observation after
    // escape. Clear the bend once before eating or turning back for
    // supplies while wounded. The tracker proves proximity in this life,
    // never a direction: steer away from our own previous footing.
    const recentMelee = this.#recentMelee;
    this.#recentMelee = undefined;
    const arc =
      !near &&
      !lava &&
      !hurt &&
      !s.inWater &&
      !v.window &&
      now < this.#blastExitUntil &&
      this.#blastOrigin &&
      (v.dimension === "overworld" || v.dimension === "minecraft:overworld")
        ? finishBlastTurn(v, this.#room?.landmarks?.home, this.#blastOrigin)
        : undefined;
    if (!arc) this.#blastOrigin = undefined;
    const bend =
      arc ??
      (!near &&
      !lava &&
      !s.inWater &&
      !v.window &&
      now < this.#escapeUntil &&
      this.#lastRetreat?.dimension === v.dimension &&
      recentMelee?.() &&
      (freshLife ||
        ((s.food ?? 20) < 20 &&
          ((s.health ?? 20) < 16 ||
            s.inventory.some(
              (i) => i.count > 0 && this.#isRoutineFood(i.name),
            ))))
        ? this.#lastRetreat
        : undefined);
    // A closed refuge is a better escape than an open-field turn when the
    // whole crossing leads directly away from the single pursuer. Leave the
    // damage reflex, new threats and hazardous terrain in control.
    if (
      this.#room &&
      !hurt &&
      !intercepted &&
      !lava &&
      !freshLife &&
      !chase &&
      !bend &&
      !s.inWater &&
      !s.onFire &&
      !s.suffocating &&
      !rangedDanger &&
      mobs.length === 1 &&
      near &&
      closingMelee(v, mobs, true) &&
      !outmatched(v, mobs) &&
      this.#room.wakeAtHutEntrance() &&
      !this.#store.snapshot().plan &&
      this.#store.work()?.status !== "active"
    ) {
      const cover = this.#dailySupplies(this.#room, v, "preview")?.hutStep;
      if (cover?.closed) return false;
      if (cover?.entering) {
        const { inside } = cover.hut;
        const dx = inside.x + 0.5 - s.position.x,
          dz = inside.z + 0.5 - s.position.z;
        if (
          dx * (near.position.x - s.position.x) +
            dz * (near.position.z - s.position.z) <
          0
        )
          return false;
      }
    }
    // A clear shot prevents using the reserve. Decide whether to seek
    // cover without requiring the meal to be safe already.
    const mealToProtect = () =>
      (s.food ?? 20) < 20 &&
      this.#knownFoodInventory(v).some(
        (item) =>
          item.name !== "rotten_flesh" ||
          (canUseRottenFleshLastResort(v) &&
            room?.permits(
              { kind: "consume", item: "rotten_flesh" },
              v.dimension,
            )),
      );
    const crisis =
      intercepted ||
      (!!this.#room &&
        !s.inWater &&
        closingMelee(v, mobs, hurt || now - this.#lastWound < 2500)) ||
      (!!room &&
        !!mealThreat(mobs) &&
        (s.health ?? 20) < 16 &&
        mealToProtect()) ||
      (outmatched(v, mobs) && (hurt || !!this.#room || mobs.length > 1)) ||
      (hurt &&
        near &&
        near.distance <= damageReflexAttackRange &&
        (s.inWater === true || (s.health ?? 20) <= 17 || repeated) &&
        unarmed(v));
    if (
      !lava &&
      !chase &&
      !runway &&
      !bend &&
      !crisis &&
      !(freshLife && near && near.distance <= 12) &&
      !unseen &&
      !rangedDanger
    )
      return false;
    if (now >= this.#escapeUntil) {
      this.#lastRetreat = undefined;
      this.#retreatTrail = [];
      this.#failedExits = [];
      this.#rememberRisk(s.position, v.dimension, now + unsafePickupDuration);
    }
    const hazards = [...mobs.map((m) => m.position), ...missiles];
    // If no source can be seen, leave the location of the repeated hit.
    // This never supplies a target for an attack.
    if (!hazards.length) hazards.push(bend ?? s.position);
    if (freshLife) this.#spawnPursuit = true;
    this.#escapeUntil = now + escapeDuration;
    const fatal = this.#fatalExit;
    const sameSpawn =
      freshLife &&
      fatal &&
      now < fatal.until &&
      fatal.from.dimension === v.dimension &&
      Math.hypot(
        fatal.from.x - s.position.x,
        fatal.from.y - s.position.y,
        fatal.from.z - s.position.z,
      ) < 1.5;
    // The first turn must clear the spawn enclosure. Once outside, do
    // not spend the entire spawn grace period running away from home.
    const home =
      (intercepted || chase || arc) &&
      ["overworld", "minecraft:overworld"].includes(v.dimension)
        ? this.#room?.landmarks?.home
        : undefined;
    const breakArc =
      !!home &&
      chase &&
      !freshLife &&
      !s.inWater &&
      !lava &&
      !missiles.length &&
      circlingPack(v, mobs, home, this.#retreatTrail, now);
    const clearOfSpawn =
      home &&
      now - this.#respawnAt >= 4000 &&
      Math.hypot(s.position.x - home.x, s.position.z - home.z) >= 14;
    let clearance: number | undefined;
    const bank = s.inWater
      ? bankExit(
          v,
          map,
          hazards,
          (p) => !this.#room?.excludes(p, v.dimension),
          this.#failedExits,
        )
      : undefined;
    const deep =
      s.inWater &&
      map.cell({
        x: Math.floor(s.position.x),
        y: Math.floor(s.position.y) - 1,
        z: Math.floor(s.position.z),
      }) === "water";
    // Escape is a move, not an expedition. Unrelated inventory locks
    // do not veto it. Check the destination and each intermediate cell.
    const safeBank = () =>
      bankExit(v, map, hazards, permitted, this.#failedExits);
    const wading =
      bank?.kind === "move_to" &&
      bank.position.y === Math.floor(s.position.y) &&
      map.cell({
        x: Math.floor(bank.position.x),
        y: bank.position.y,
        z: Math.floor(bank.position.z),
      }) === "water";
    const swim =
      lava ??
      (!v.window &&
      this.#room &&
      bank?.kind === "move_to" &&
      (wading || (deep && bank.position.y === Math.floor(s.position.y) + 1))
        ? {
            op: bank,
            guard: () => {
              const fresh = safeBank();
              return (
                fresh?.kind === "move_to" &&
                fresh.position.x === bank.position.x &&
                fresh.position.z === bank.position.z &&
                fresh.position.y === bank.position.y
              );
            },
          }
        : s.inWater &&
            !bank &&
            !v.window &&
            (hurt || chase) &&
            near &&
            this.#room
          ? swimClear(v, map, hazards, permitted, this.#failedExits)
          : undefined);
    // New lives still need to recognise pursuit, even though melee
    // counterattacks are deferred until the spawn escape is over.
    const pursuer =
      this.#room && !s.inWater && !lava
        ? mobs.find((m) => meleeInReach(v, [m]))
        : undefined;
    const melee = !!pursuer && !freshLife;
    if (melee) this.#defense.noteAttacker(mobs, this.#body, now);
    const response =
      melee && !rangedDanger && !throwing && !missiles.length
        ? this.#defense.counterPursuit(v, mobs, now)
        : undefined;
    if (response && !response.operation) {
      retry();
      return true;
    }
    if (
      response?.operation &&
      this.#room?.permits(response.operation, v.dimension)
    ) {
      if (!this.#isBodyDispatchAllowed(generation)) return true;
      const outcome = await this.#executeLocalAction(
        response.operation,
        "反撃後の体力と追跡者を再確認",
        generation,
        pursuer?.name === "enderman"
          ? "敵対したエンダーマンの接近に対処"
          : "退避後に再接近した敵に対処",
        v,
        response.checks,
      );
      if (!this.#isBodyDispatchAllowed(generation)) return true;
      if (outcome.confirmed) {
        response.confirmedHit?.();
        retry();
        return true;
      }
    }
    const recordRetreat = melee
      ? this.#defense.trackRetreat(mobs, this.#body)
      : undefined;
    const op: PlayerOperation | undefined = v.window
      ? { kind: "window_close" }
      : lava
        ? lava.op
        : s.inWater
          ? (bank ?? swim?.op)
          : (runway ??
            escapeRoute(
              v,
              map,
              hazards,
              (p) => !this.#room?.excludes(p, v.dimension),
              this.#failedExits,
              !breakArc && (!freshLife || clearOfSpawn) ? home : undefined,
              sameSpawn ? fatal.to : undefined,
              (gap) => {
                clearance = gap;
              },
              this.#spawnPursuit,
              hurt,
              melee && this.#lastRetreat?.dimension === v.dimension
                ? this.#lastRetreat
                : undefined,
              throwing || now - this.#lastWound < 10000
                ? this.#retreatTrail.filter(
                    (t) =>
                      t.dimension === v.dimension &&
                      now - t.at < (throwing ? 12000 : 30000),
                  )
                : now < this.#blastExitUntil
                  ? this.#retreatTrail
                      .slice(-1)
                      .filter(
                        (t) =>
                          t.dimension === v.dimension &&
                          now - t.at < escapeDuration,
                      )
                  : [],
            ));
    const blast = blastThreat(mobs);
    const creeper =
      blast ??
      (chase || intercepted
        ? mobs.find(
            (m) => m.name === "creeper" && (chase || m.id === travelThreat),
          )
        : undefined);
    // Reaching the centre of the same block does not break a line of fire.
    // Prefer a real exit. If placement fails, let other responses run.
    if (
      room &&
      !lava &&
      !s.inWater &&
      !v.window &&
      now >= this.#coverAfter &&
      (!op ||
        (op.kind === "move_to" &&
          Math.hypot(
            op.position.x - s.position.x,
            op.position.z - s.position.z,
          ) < 1)) &&
      (blast || ((hurt || chase || (s.health ?? 20) < 16) && mealToProtect()))
    ) {
      const supplies = room.navigation(v.dimension);
      const cover = blast ? blastCover : mealCover;
      const screen = supplies && cover(v, map, mobs, supplies);
      if (screen) {
        this.#coverAfter = now + 3000;
        const p = screen.position;
        const look = {
          kind: "look",
          target: {
            x: p.x + (screen.face === "west" ? 1 : 0.5),
            y: p.y + (screen.face === "up" ? 0 : 0.5),
            z: p.z + (screen.face === "north" ? 1 : 0.5),
          },
        } as const;
        if (!room.permits(look, v.dimension)) return false;
        const aimed = await this.#executeLocalAction(
          look,
          "設置面の視認を確認",
          generation,
          blast ? "クリーパーの進路に向き直る" : "射線を遮る足場に向き直る",
          v,
        );
        if (!this.#isBodyDispatchAllowed(generation)) return true;
        const after = aimed.observation;
        if (!aimed.confirmed || after?.dimension !== v.dimension) {
          retry();
          return true;
        }
        const placed = await this.#executeLocalAction(
          screen,
          "遮蔽の設置と敵の視認状況を再確認",
          generation,
          blast
            ? "坑道でクリーパーとの間に遮蔽を設ける（視認時 " +
                blast.distance.toFixed(1) +
                " ブロック）"
            : "退路のない場所で食事の前に射線を遮る",
          after,
          {
            confirmPlacement: () => {
              const fresh = room.navigation(v.dimension);
              if (!fresh || !this.#isBodyDispatchAllowed(generation))
                return false;
              const current = cover(
                after,
                map,
                visibleThreats(after, this.#ownerUsername),
                fresh,
              );
              return (
                current?.item === screen.item &&
                current.face === screen.face &&
                current.position.x === p.x &&
                current.position.y === p.y &&
                current.position.z === p.z
              );
            },
          },
        );
        if (this.#isBodyDispatchAllowed(generation)) {
          if (placed.confirmed) {
            this.#coverAfter = 0;
            // A new supply walk can otherwise win every wake, even while
            // it leads straight back through the cover just constructed.
            const sheltered = placed.observation;
            if (
              !blast &&
              sheltered?.dimension === v.dimension &&
              screen.position.y === Math.floor(s.position.y) + 1 &&
              !this.#mealExposed(sheltered) &&
              room.permits({ kind: "consume" }, v.dimension)
            )
              await this.#runFoodUpkeep(sheltered, generation);
          }
          if (this.#isBodyDispatchAllowed(generation)) retry();
        }
        return true;
      }
    }
    // A single step along the wall can leave both endpoints in reach.
    // Keep the walk as a fallback if the target cannot be struck.
    const stillInReach =
      op?.kind === "move_to" &&
      near &&
      op.position.y === Math.floor(s.position.y) &&
      Math.hypot(op.position.x - s.position.x, op.position.z - s.position.z) <
        1.5 &&
      Math.hypot(
        op.position.x - near.position.x,
        op.position.z - near.position.z,
        op.position.y - near.position.y,
      ) <= 2.95;
    if (
      (!op || stillInReach) &&
      melee &&
      room &&
      !throwing &&
      !rangedDanger &&
      !missiles.length &&
      mobs.length === 1
    ) {
      const permittedAction = (action: PlayerOperation) =>
        room.permits(action, v.dimension);
      const contact =
        this.#defense.pushContact(v, mobs, this.#body, now, permittedAction) ??
        (!op && near
          ? this.#defense.prepareContact(
              v,
              near,
              this.#body,
              now,
              permittedAction,
            )
          : undefined);
      if (contact) {
        if (contact.operation && this.#isBodyDispatchAllowed(generation)) {
          await this.#executeLocalAction(
            contact.operation,
            "防御後に敵との距離と退路を再確認",
            generation,
            contact.operation.kind === "equip"
              ? "退路で接近中の敵に備える"
              : "退路を塞ぐ近接敵を押し戻す",
            v,
            contact.checks,
          );
        }
        if (this.#isBodyDispatchAllowed(generation)) retry();
        return true;
      }
    }
    if (!op || (this.#room && !this.#room.permits(op, v.dimension))) {
      this.#failedExits = [];
      // With no walkable exit, allow the normal contact / damage defence.
      if (
        !hurt &&
        (!near || near.distance > 3) &&
        freshLife &&
        now - this.#respawnAt < 1800
      ) {
        retry();
        return true;
      }
      return false;
    }
    const sprint =
      (s.food ?? 0) > 6 &&
      op.kind === "move_to" &&
      !!(
        !!runway ||
        breakArc ||
        bend !== undefined ||
        !!creeper ||
        !!throwing ||
        (chase && mobs.some((m) => m.name === "witch")) ||
        (melee &&
          (chase ||
            now - this.#lastWound < 2500 ||
            (near?.distance ?? Infinity) <= 4)) ||
        (near &&
          ((freshLife && near.distance <= 8) ||
            (this.#spawnPursuit &&
              chase &&
              near.distance <= 6 &&
              (s.health ?? 20) < 16 &&
              (s.food ?? 0) >= 12)))
      );
    const stillClose = pursuer
      ? this.#body.trackContact?.(pursuer.id, 7)
      : undefined;
    // Leave space for one seven-step outbound leg before losing the
    // contact. Otherwise the next walk can immediately re-enter range.
    const nearby = throwing && this.#body.trackContact?.(throwing.id, 23);
    this.#escapingSince = now;
    if (freshLife && now - this.#respawnAt < 4000 && op.kind === "move_to") {
      this.#spawnMove = { from: { ...s.position }, to: op.position };
    }
    try {
      const result = await this.#executeLocalAction(
        op,
        lava
          ? "溶岩を離れた位置と体力を再確認"
          : "退避後の位置と敵との距離を再確認",
        generation,
        lava
          ? "坑道の溶岩から離脱"
          : creeper && op.kind === "move_to"
            ? "クリーパーを視認して退避（視認時 " +
              creeper.distance.toFixed(1) +
              " ブロック）"
            : "包囲・復活地点の危険から離脱",
        v,
        swim
          ? {
              surfaceSwim: () =>
                this.#isBodyDispatchAllowed(generation) &&
                (!this.#room || this.#room.permits(op, v.dimension)) &&
                swim.guard(),
            }
          : clearance !== undefined || sprint
            ? {
                ...(clearance === undefined
                  ? {}
                  : { escapeGap: { hazards, minimum: clearance } }),
                ...(sprint ? { escapeSprint: true } : {}),
                ...(runway && room
                  ? {
                      runningJump: (p: BodyBlockCoordinates) =>
                        this.#isBodyDispatchAllowed(generation) &&
                        room.mode === "auto" &&
                        !room.excludes(p, v.dimension),
                    }
                  : {}),
              }
            : undefined,
      );
      if (this.#isBodyDispatchAllowed(generation)) {
        if (!lava && !s.inWater && op.kind === "move_to" && result.confirmed) {
          if (creeper) {
            this.#blastExitUntil = this.#escapeUntil;
            // Keep the recent stretch of our own path as the inside
            // of the turn. A single step can already point away from
            // the approach while the route still cuts back across it.
            const trail = this.#retreatTrail;
            const from = trail.at(-2) ?? trail.at(-1);
            this.#blastOrigin =
              from?.dimension === v.dimension && now - from.at < escapeDuration
                ? { x: from.x, y: from.y, z: from.z, dimension: from.dimension }
                : { ...s.position };
          }
          // A witnessed pursuit can outlast line of sight at a closed door.
          // Keep only the last sighting. Never renew it from behind a wall.
          if (nearby) {
            this.#pursuit = {
              flanked:
                this.#pursuit?.id === throwing.id &&
                this.#pursuit.dimension === v.dimension &&
                this.#pursuit.until > now &&
                (this.#pursuit.flanked || throwing.distance < 9),
              approaching:
                this.#body.trackContact?.(throwing.id, 9) ?? (() => false),
              lastSeen: throwing.position,
              id: throwing.id,
              nearby,
              dimension: v.dimension,
              until: now + 60000,
            };
            if (result.observation)
              await this.#closeIndoorDoor(result.observation, generation);
            if (!this.#isBodyDispatchAllowed(generation)) return true;
          }
          this.#retreatTrail.push({
            ...s.position,
            dimension: v.dimension,
            at: now,
          });
          if (this.#retreatTrail.length > 16) this.#retreatTrail.shift();
        }
        if (pursuer && op.kind === "move_to" && result.confirmed) {
          this.#lastRetreat = { ...s.position };
          this.#recentMelee = stillClose;
          recordRetreat?.();
        }
        if (op.kind === "move_to" && !result.confirmed)
          this.#failedExits = [...this.#failedExits.slice(-2), op.position];
        else this.#failedExits = [];
        retry();
      }
    } finally {
      this.#spawnMove = undefined;
      this.#escapingSince = 0;
    }
    return true;
  }

  async #think(wake: PendingWake, generation: number): Promise<void> {
    if (this.#outcomePersistenceBlocked) return;
    const controller = new AbortController();
    this.#activeDecision = controller;
    if (wake.ownerMessage !== undefined) {
      this.#activeOwnerReplyGeneration = generation;
      this.#activeOwnerReplySequence = wake.ownerMessageSequence;
    }
    const ownerReplyInterruptedByDamage =
      wake.mode === "damage_reflex" && this.#ownerReplyInterruptedByDamage;
    const ownerReplyGeneration = this.#ownerReplyGeneration;
    if (ownerReplyInterruptedByDamage)
      this.#ownerReplyInterruptedByDamage = false;
    this.#worldChangedDuringDecision = false;
    try {
      const snapshot = this.#store.snapshot();
      if (this.#isStopped() || !this.#isCurrent(generation)) return;
      // entityHurt can precede the health packet from the same server tick.
      // Give vitals a chance to settle before deciding whether to disengage.
      if (
        wake.mode === "damage_reflex" &&
        this.#body.worksite &&
        !this.#waterRecoveryTrigger &&
        this.#store.work()?.status === "active"
      ) {
        await delay(90, undefined, { signal: controller.signal });
        if (!this.#isBodyDispatchAllowed(generation)) return;
      }
      // The spawn callback precedes chunk admission on recent servers.
      // Bound retries to this life and cancel immediately on owner stop.
      let observation: PlayerBodyObservation;
      for (;;) {
        try {
          observation = await this.#body.observe({
            ownerPositionException: true,
            ...(this.#store.work()?.status === "active" &&
            wake.ownerMessage === undefined &&
            !wake.mode
              ? { closeRange: true }
              : {}),
          });
          break;
        } catch (error) {
          if (
            !this.#respawnAt ||
            Date.now() - this.#respawnAt >= 5000 ||
            !this.#isBodyDispatchAllowed(generation)
          )
            throw error;
          await delay(
            Date.now() - this.#respawnAt < 1500 ? 35 : 150,
            undefined,
            { signal: controller.signal },
          );
        }
      }
      if (!this.#isCurrent(generation)) return;
      if (
        ownerReplyInterruptedByDamage &&
        ownerReplyGeneration === this.#ownerReplyGeneration
      )
        void this.#speakDecision(ownerDamageInterruption, generation);
      this.#rememberVisibleChests(observation);
      this.#rememberVisibleBeds(observation);
      this.#refreshAutomaticPickupSuppressions(observation);
      this.#refreshWaterRecoveryLatch(observation);
      if (
        !wake.ownerMessage &&
        (await this.#escapeDanger(
          observation,
          generation,
          wake.mode === "damage_reflex",
          wake.travelThreat,
        ))
      )
        return;
      if (!this.#isBodyDispatchAllowed(generation)) return;
      if (
        wake.mode === "damage_reflex" &&
        this.#body.worksite &&
        !this.#waterRecoveryTrigger
      ) {
        const work = this.#store.work();
        if (
          work?.status === "active" &&
          (await this.#defendWork(work, observation, generation, true))
        )
          return;
        if (!this.#isBodyDispatchAllowed(generation)) return;
      }
      if (
        this.#room &&
        wake.mode === undefined &&
        wake.ownerMessage === undefined
      ) {
        // Let the physics controller finish the ascent without starting
        // another placement, pickup or route. Keep owner and damage wakes.
        if (this.#body.recoveringBreath?.()) {
          this.#setWakeTimer(
            200,
            { reason: "Recheck breath after surfacing" },
            true,
          );
          return;
        }
        const room = this.#room;
        room.sample();
        const job = room.ready();
        // An idle supply trip can otherwise win every wake, including
        // the first observation after returning home.
        if (
          !job &&
          !snapshot.activeOperation &&
          !this.#maintenanceActionInFlight &&
          (observation.self.food ?? 0) >= 8 &&
          (await this.#closeIndoorDoor(observation, generation, true))
        ) {
          if (this.#isBodyDispatchAllowed(generation))
            this.#setWakeTimer(
              1250,
              { reason: "recheck after securing entrance" },
              true,
            );
          return;
        }
        if (!this.#isBodyDispatchAllowed(generation)) return;
        const stock =
          !job &&
          !snapshot.plan &&
          !snapshot.activeOperation &&
          !this.#maintenanceActionInFlight &&
          this.#store.work()?.status !== "active"
            ? this.#dailySupplies(room, observation, "selection")
            : undefined;
        if (job || stock) {
          const pursuer = stock?.hutStep?.entering
            ? visibleThreats(observation, this.#ownerUsername)[0]
            : undefined;
          if (pursuer && this.#body.trackContact) {
            const live = this.#body.trackContact(pursuer.id, 10);
            const until = Date.now() + 30000;
            room.followPursuer(() => Date.now() < until && live());
          }
          const origin = job ? this.#recorder?.id(job) : undefined;
          const purpose = job
            ? "Dashboard mission " + String(job.id)
            : "生活物資の調達 ・ " + String(stock?.phase);
          const current = () => this.#isBodyDispatchAllowed(generation);
          let latest = observation;
          if (
            this.#body.worksite &&
            !job?.urgent &&
            !latest.window &&
            !stock?.hutStep?.entering &&
            !stock?.hutStep?.closed &&
            !(
              job?.intent.kind === "patrol" &&
              this.#patrolExit(
                latest,
                visibleThreats(latest, this.#ownerUsername),
              )
            )
          ) {
            const reaction = this.#defense.next(
              latest,
              this.#body.worksite(),
              this.#body,
              this.#ownerUsername,
              false,
            );
            // A defense with no executable operation is advice, not a lock.
            if (
              reaction?.operation &&
              room.permits(reaction.operation, latest.dimension)
            ) {
              await this.#executeLocalAction(
                reaction.operation,
                "Check safety before continuing.",
                generation,
                "Protect worksite",
                latest,
                reaction.checks,
              );
              if (current())
                this.#setWakeTimer(
                  reaction.wait,
                  { reason: "recheck worksite safety" },
                  true,
                );
              return;
            }
          }
          const execute: Execute = async (
            op,
            phase,
            expected,
            confirmTarget,
            timberWater,
            boatCourse,
          ) => {
            if (!current()) return null;
            const till =
              op.kind === "use" &&
              (expected === "dirt" || expected === "grass_block");
            const aim =
              (op.kind === "open_window" || op.kind === "use") &&
              op.target.kind === "block"
                ? op.target.position
                : op.kind === "place" ||
                    op.kind === "dig" ||
                    op.kind === "sleep"
                  ? op.position
                  : null;
            if (aim) {
              const looked = await this.#executeLocalAction(
                {
                  kind: "look",
                  target: {
                    x: aim.x + 0.5,
                    y: aim.y + (op.kind === "place" ? 0 : 0.5),
                    z: aim.z + 0.5,
                  },
                },
                "Face the interaction site before checking visibility.",
                generation,
                "Inspect mission site",
                latest,
                undefined,
                origin,
              );
              if (
                !current() ||
                !looked.confirmed ||
                looked.observation?.dimension !== observation.dimension
              )
                return null;
              latest = looked.observation;
              if (
                op.kind === "use" &&
                expected &&
                (!room.matches(aim, expected, observation.dimension) ||
                  (till
                    ? !latest.self.equipment.hand?.name.endsWith("_hoe")
                    : expected !== "sweet_berry_bush" &&
                      latest.self.equipment.hand?.name !== "bone_meal"))
              )
                return null;
            }
            // Turning to inspect a face can reveal a new contact after planning.
            if (
              !job &&
              op.kind === "dig" &&
              digThreat(latest, this.#ownerUsername)
            ) {
              await this.#escapeDanger(latest, generation, false);
              return null;
            }
            const probe = stock?.op === op ? stock.probe : undefined;
            let checks: FieldActionChecks | undefined =
              op.kind === "use" &&
              op.target.kind === "entity" &&
              expected &&
              confirmTarget
                ? {
                    confirmFeed: (held) => held === expected && confirmTarget(),
                  }
                : boatCourse && op.kind === "move_vehicle"
                  ? { boatCourse }
                  : timberWater && op.kind === "move_to"
                    ? { timberWater }
                    : till && aim
                      ? {
                          confirmTilling: () =>
                            current() &&
                            room.mode === "auto" &&
                            room.permits(op, observation.dimension) &&
                            room.matches(aim, expected, observation.dimension),
                        }
                      : op.kind === "place" &&
                          (expected === "air" ||
                            ((stock?.hutStep || stock?.exitGuard) &&
                              expected === "cave_air"))
                        ? {
                            repairPlacement:
                              stock?.op === op &&
                              ("repair" in stock ||
                                stock.hutStep?.ceiling === true),
                            confirmPlacement: () =>
                              current() &&
                              (!confirmTarget || confirmTarget()) &&
                              room.mode === "auto" &&
                              room.permits(op, observation.dimension) &&
                              room.matches(
                                op.position,
                                expected,
                                observation.dimension,
                              ),
                          }
                        : op.kind === "dig" && expected
                          ? {
                              confirmDig: (fresh) =>
                                (!!job ||
                                  !digThreat(fresh, this.#ownerUsername)) &&
                                (!probe ||
                                  (fresh.self.equipment.hand?.name ===
                                    probe.pick &&
                                    (fresh.self.equipment.hand.durability ??
                                      0) >= probe.minimumDurability)) &&
                                (!confirmTarget ||
                                  (current() &&
                                    room.mode === "auto" &&
                                    room.permits(op, observation.dimension) &&
                                    confirmTarget())) &&
                                room.matches(
                                  op.position,
                                  expected,
                                  observation.dimension,
                                ) &&
                                (expected !== "wheat" ||
                                  room.matureWheat(op.position)),
                            }
                          : probe && op.kind === "equip"
                            ? { minimumDurability: probe.minimumDurability }
                            : undefined;
            const pursuit = this.#pursuit;
            const patrolPursuer =
              job?.intent.kind === "patrol" &&
              !job.urgent &&
              pursuit?.dimension === latest.dimension &&
              pursuit.until > Date.now() &&
              pursuit.nearby() &&
              op.kind === "move_to"
                ? pursuit
                : undefined;
            // A travel alert for the same thrower used to cancel the short
            // evasive leg it prompted. Damage or a new enemy still interrupts.
            const quick =
              patrolPursuer &&
              op.kind === "move_to" &&
              (latest.self.food ?? 0) > 6 &&
              Math.hypot(
                latest.self.position.x - op.position.x,
                latest.self.position.z - op.position.z,
              ) <= 7;
            // Sprinting does not prove we checked the route against the
            // thrower. If it was hidden or the leg is a detour, keep
            // watching for first contact even on a short patrol.
            const evading =
              quick &&
              job &&
              this.#patrolExit(
                latest,
                visibleThreats(latest, this.#ownerUsername),
                { id: job.id, target: op.position },
              );
            const watchThrower =
              !evading &&
              pursuit?.dimension === latest.dimension &&
              pursuit.until > Date.now() &&
              pursuit.nearby() &&
              !stock?.retreat &&
              !stock?.exitGuard &&
              !stock?.swim &&
              !stock?.hutStep &&
              !(stock && "loss" in stock)
                ? pursuit.id
                : undefined;
            const distantThrower =
              patrolPursuer && op.kind === "move_to"
                ? latest.perception.nearbyHostiles?.entities.find(
                    (m) =>
                      m.id === this.#pursuit?.id &&
                      m.distance >= 12 &&
                      Math.hypot(
                        m.position.x - op.position.x,
                        m.position.z - op.position.z,
                      ) >= 12,
                  )
                : undefined;
            if (
              op.kind === "move_to" &&
              !job?.urgent &&
              !patrolPursuer &&
              job?.intent.kind !== "control" &&
              wake.travelThreat === undefined &&
              !timberWater &&
              !stock?.retreat &&
              !stock?.exitGuard &&
              !stock?.swim &&
              !stock?.passage &&
              !stock?.hutStep?.entering &&
              !(
                stock &&
                ("loss" in stock || ("exitStep" in stock && stock.exitStep))
              ) &&
              this.#canLightRoute(latest)
            )
              checks = { ...checks, routeLighting: true };
            const result = await this.#executeLocalAction(
              op,
              phase,
              generation,
              purpose,
              latest,
              (!job || job.intent.kind === "patrol") && op.kind === "move_to"
                ? {
                    ...checks,
                    stopOnStall: true,
                    ...(quick ? { escapeSprint: true } : {}),
                    ...(distantThrower
                      ? {
                          escapeGap: {
                            hazards: [distantThrower.position],
                            minimum: 11.5,
                          },
                        }
                      : {}),
                    ...(stock?.op === op && stock.workshopDoor
                      ? { workshopDoor: stock.workshopDoor }
                      : {}),
                    ...(stock?.op === op &&
                    "resumeFace" in stock &&
                    stock.resumeFace
                      ? {
                          stopOnStall: "resumeFace" as const,
                          onReachableIron: (position: {
                            x: number;
                            y: number;
                            z: number;
                          }) => {
                            if (
                              current() &&
                              room.mode === "auto" &&
                              !this.#pendingWake &&
                              !this.#damageReflexPending &&
                              this.#activeBody &&
                              sameOperation(this.#activeBody.operation, op) &&
                              room.permits(
                                { kind: "dig", position },
                                observation.dimension,
                              )
                            )
                              this.#fireWake({
                                reason:
                                  "Reassess exposed iron on the mining route",
                              });
                          },
                        }
                      : {}),
                    ...(stock?.swim && stock.op === op
                      ? {
                          ...(stock.passage
                            ? { homeSurface: stock.passage.start.y }
                            : {}),
                          surfaceSwim: () =>
                            current() &&
                            room.mode === "auto" &&
                            room.permits(op, observation.dimension) &&
                            !!stock.guardSwim?.(),
                        }
                      : {}),
                    ...(!job?.urgent && this.#body.worksite
                      ? {
                          ...(Date.now() < this.#blastExitUntil &&
                          sprintHome(latest, op.position, room.landmarks?.home)
                            ? { escapeSprint: true }
                            : {}),
                          ...(watchThrower !== undefined
                            ? { watchThrower }
                            : {}),
                          travelContact: pursuer
                            ? (id: number, name: string) =>
                                name === "creeper" || id !== pursuer.id
                            : travelContact(
                                latest,
                                this.#ownerUsername,
                                evading ? patrolPursuer.id : undefined,
                              ),
                          onTravelThreat: (entityId: number) => {
                            if (
                              current() &&
                              room.mode === "auto" &&
                              !this.#pendingWake &&
                              !this.#damageReflexPending &&
                              this.#activeBody &&
                              sameOperation(this.#activeBody.operation, op)
                            )
                              this.#fireWake({
                                reason: "Reassess contact on supply route",
                                travelThreat: entityId,
                              });
                          },
                        }
                      : {}),
                  }
                : !job && op.kind === "dig" && this.#body.worksite
                  ? {
                      ...checks,
                      watchDig: {
                        accept: digContact(latest),
                        interrupt: () => {
                          if (
                            current() &&
                            room.mode === "auto" &&
                            !this.#pendingWake &&
                            !this.#damageReflexPending &&
                            this.#activeBody &&
                            sameOperation(this.#activeBody.operation, op)
                          )
                            this.#fireWake({
                              reason:
                                "Reassess hostile approaching during excavation",
                            });
                        },
                      },
                    }
                  : checks,
              origin,
            );
            if (!result.confirmed || !result.observation) {
              // The general idle pickup pass runs after provisioning. Share the
              // rejection for this exact drop, never for other nearby items.
              if (
                !job &&
                op.kind === "collect_item" &&
                this.#automaticPickupSuppressed.size <
                  automaticPickupSuppressionLimit
              ) {
                const item = visibleDroppedItems(latest).find(
                  (e) => e.id === op.entityId,
                )?.droppedItem;
                if (item)
                  this.#automaticPickupSuppressed.set(
                    automaticPickupFingerprint(
                      latest.dimension,
                      op.entityId,
                      item.name,
                      item.count,
                    ),
                    true,
                  );
              }
              return null;
            }
            latest = result.observation;
            if (!job && op.kind === "dig") {
              this.#freshDigUntil = Date.now() + 4000;
              // Abort a multi-step probe before it can walk into the opening.
              if (await this.#escapeDanger(latest, generation, false))
                return null;
            }
            return latest;
          };
          if (job) await room.run(job, observation, execute, current);
          else if (stock) await room.supply(stock, execute, current);
          if (current())
            this.#setWakeTimer(
              240,
              { reason: "verify mission against fresh world" },
              true,
            );
          return;
        }
        if (
          (room.awaitingSmelt || room.awaitingCover) &&
          !snapshot.plan &&
          !snapshot.activeOperation &&
          this.#store.work()?.status !== "active" &&
          !observation.self.inWater &&
          (observation.self.food ?? 0) >= 12
        ) {
          this.#setWakeTimer(
            room.awaitingCover ? 750 : 3000,
            {
              reason: room.awaitingCover
                ? "Reassess the shelter exit"
                : "Recheck furnace after processing",
            },
            true,
          );
          return;
        }
        if (room.idle) {
          this.#setWakeTimer(1800, { reason: "await scheduled work" }, true);
          return;
        }
      }
      if (this.#body.worksite && wake.mode === undefined) {
        const saved = this.#store.work();
        const request =
          wake.ownerMessage !== undefined
            ? workCommand(wake.ownerMessage)
            : undefined;
        if (
          !saved &&
          !wake.ownerMessage &&
          !snapshot.goal &&
          !snapshot.plan &&
          !this.#runnablePendingOwnerRequest() &&
          observation.self.inventory.length === 0 &&
          !snapshot.lastOutcome
        ) {
          const first = initiative(observation, null, this.#body.worksite());
          if (first === "camp" || first === "timber") {
            this.#workOrigin = undefined;
            await this.#stepWork(
              startWork(first, observation, false, "手ぶらから作業を始める"),
              observation,
              generation,
            );
            return;
          }
        }
        if (
          !wake.ownerMessage &&
          saved &&
          !this.#runnablePendingOwnerRequest() &&
          recoverWork(saved, observation)
        ) {
          this.#store.saveWork(saved, { goal: goalFor(saved), plan: null });
          await this.#stepWork(saved, observation, generation);
          return;
        }
        const resume =
          saved?.status === "active" &&
          (wake.ownerMessage === undefined ||
            isExplicitResumeCommand(wake.ownerMessage));
        if (request || resume) {
          if (request) this.#defense = new FieldDefense();
          if (request) this.#workOrigin = undefined;
          const work = request ? startWork(request, observation, true) : saved;
          if (!work) return;
          if (wake.ownerMessageSequence !== undefined) {
            this.#tryRecordReplyLifecycleEvent(
              wake.ownerMessageSequence,
              "generation_started",
            );
            this.#tryRecordReplyLifecycleEvent(
              wake.ownerMessageSequence,
              "generated",
            );
            this.#store.saveWork(work, { goal: goalFor(work), plan: null });
            await this.#speakDecision(
              title[work.activity] + "に取りかかるね。",
              generation,
              wake.ownerMessageSequence,
            );
            this.#finishOwnerReply(generation);
          }
          await this.#stepWork(work, observation, generation);
          return;
        }
      }
      const nearbyDroppedItems = visibleDroppedItems(observation);
      const protectedArea = this.#indoorSupplies(observation);
      const automaticPickupRange =
        observation.perception.nearbyDroppedItems?.maxDistance ??
        observation.perception.maxDistance;
      const automaticEquipmentEligible =
        wake.mode === undefined &&
        wake.ownerMessage === undefined &&
        snapshot.plan === null &&
        snapshot.activeOperation === null &&
        !this.#maintenanceActionInFlight &&
        observation.self.health !== null &&
        observation.self.health > 0 &&
        canPerformUpkeep(observation);
      if (
        wake.mode === undefined &&
        wake.ownerMessage === undefined &&
        snapshot.plan === null &&
        snapshot.activeOperation === null &&
        !this.#maintenanceActionInFlight &&
        canPerformUpkeep(observation)
      ) {
        const food = await this.#runFoodUpkeep(observation, generation);
        if (this.#recheckMealDanger(food, generation)) return;
        if (food.handled) {
          this.#setWakeTimer(this.#minWaitMs, {
            reason: "food upkeep completed; continue after a fresh observation",
          });
          return;
        }
      }
      if (
        automaticEquipmentEligible &&
        (!this.#room || (observation.self.food ?? 0) < 8) &&
        (await this.#closeIndoorDoor(observation, generation))
      ) {
        if (this.#isBodyDispatchAllowed(generation))
          this.#setWakeTimer(
            1250,
            { reason: "recheck after securing entrance" },
            true,
          );
        return;
      }
      if (
        automaticEquipmentEligible &&
        (await this.#runEquipmentUpkeep(observation, generation, false))
      )
        return;
      if (
        wake.mode === undefined &&
        wake.ownerMessage === undefined &&
        snapshot.plan === null &&
        snapshot.activeOperation === null &&
        this.#automaticPickupSuppressed.size <
          automaticPickupSuppressionLimit &&
        observation.self.health !== null &&
        observation.self.health > 0
      ) {
        const target = nearbyDroppedItems
          .filter(
            (entity) =>
              entity.droppedItem !== undefined &&
              entity.droppedItem.name !== "rotten_flesh" &&
              !this.#injuredFoodPickup(observation, entity) &&
              canReceive(observation.self.inventory, entity.droppedItem.name) &&
              Number.isFinite(entity.distance) &&
              entity.distance <= automaticPickupRange &&
              (!protectedArea || protectedArea(entity.position)) &&
              !this.#room?.contestedPickup(observation, entity.position) &&
              (!this.#room ||
                this.#room.quickPickup(
                  observation.self.position,
                  entity.position,
                )),
          )
          .sort(
            (left, right) =>
              this.#comparePickup(observation.dimension, left, right) ||
              left.distance - right.distance,
          )
          .find((entity) => {
            const item = entity.droppedItem;
            return (
              item !== undefined &&
              !this.#isWaterRecoveryTargetBlocked(
                entity.id,
                observation.dimension,
              ) &&
              !this.#automaticPickupSuppressed.has(
                automaticPickupFingerprint(
                  observation.dimension,
                  entity.id,
                  item.name,
                  item.count,
                ),
              )
            );
          });
        if (target?.droppedItem !== undefined) {
          const item = target.droppedItem;
          const targetKey = automaticPickupFingerprint(
            observation.dimension,
            target.id,
            item.name,
            item.count,
          );
          const operation = {
            kind: "collect_item" as const,
            entityId: target.id,
          };
          const automaticPlan = {
            purpose: "Collect one nearby visible dropped item autonomously.",
            steps: [
              {
                operation,
                expectedOutcome:
                  "PlayerBody confirms the pickup from the observed inventory change and item entity result.",
              },
            ],
          };
          this.#store.save({ plan: automaticPlan });
          this.#automaticPickupSuppressed.set(targetKey, true);
          await this.#executePlan(
            {
              speech: null,
              goal: snapshot.goal,
              plan: automaticPlan,
              memoryUpdates: [],
              relationshipSummary: null,
              waitMs: this.#minWaitMs,
              knowledgeQuery: null,
            },
            generation,
            (_view, result, id) => this.#room?.noteAutomaticPickup(id, result),
            false,
            undefined,
            observation,
          );
          return;
        }
      }
      // With no indoor supply, meal, equipment or pickup left, an empty
      // decision otherwise starts a fresh outdoor exploration immediately.
      if (
        wake.mode === undefined &&
        !wake.ownerMessage &&
        !this.#runnablePendingOwnerRequest() &&
        !snapshot.goal &&
        !snapshot.plan &&
        !snapshot.activeOperation &&
        !observation.window &&
        this.#room?.mode === "auto" &&
        protectedArea
      ) {
        this.#setWakeTimer(
          this.#body.worksite?.().sheltered?.() ? 2500 : 500,
          { reason: "reassess local tasks after retreat" },
          true,
        );
        return;
      }
      let repeatedKnowledgeRequest = false;
      let decision: CompanionDecision;
      if (wake.mode === "damage_reflex") {
        decision = this.#damageReflexDecision(snapshot, observation);
      } else {
        const pendingOwnerRequest =
          this.#pendingOwnerRequest === wake.ownerMessage
            ? undefined
            : this.#runnablePendingOwnerRequest();
        const input = this.#createDecisionInput(
          snapshot,
          observation,
          wake.reason,
          wake.ownerMessage,
          pendingOwnerRequest,
          undefined,
          wake.ownerMessageSequence ??
            (pendingOwnerRequest === undefined
              ? undefined
              : this.#pendingOwnerRequestSequence),
        );

        if (
          wake.ownerMessageSequence !== undefined &&
          !this.#tryRecordReplyLifecycleEvent(
            wake.ownerMessageSequence,
            "generation_started",
          )
        )
          return;
        decision = await this.#agent.decide(input, controller.signal);
        if (!this.#isCurrent(generation)) return;
        if (decision.knowledgeQuery !== null) {
          if (
            this.#cachedKnowledge !== undefined &&
            normalizeKnowledgeQuery(decision.knowledgeQuery) ===
              normalizeKnowledgeQuery(this.#cachedKnowledge.query)
          ) {
            // The prior answer is already in this judgment's input. Do not query
            // the registry or spend another model call asking the same question.
            repeatedKnowledgeRequest = true;
            decision = { ...decision, plan: null, knowledgeQuery: null };
          } else {
            const knowledge = this.#body.knowledge(decision.knowledgeQuery);
            this.#cachedKnowledge = knowledge;
            if (!this.#isCurrent(generation)) return;
            decision = await this.#agent.decide(
              {
                ...input,
                registryFollowup: true,
                wakeReason: `${wake.reason}; registry answer available`,
                knowledge,
              },
              controller.signal,
            );
            if (!this.#isCurrent(generation)) return;
            // Only one registry inspection is allowed per wake. A different
            // follow-up query waits for the next meaningful wake.
            if (decision.knowledgeQuery !== null)
              decision = { ...decision, plan: null };
          }
        }
      }

      if (
        wake.ownerMessageSequence !== undefined &&
        !this.#tryRecordReplyLifecycleEvent(
          wake.ownerMessageSequence,
          "generated",
        )
      )
        return;

      const origin = this.#recorder?.id(controller.signal);
      let refreshAfterDecision = false;
      if (
        wake.mode !== "damage_reflex" &&
        this.#didWorldChangeDuringDecision() &&
        decision.plan !== null
      ) {
        let freshObservation: PlayerBodyObservation;
        try {
          freshObservation = await this.#body.observe({
            ownerPositionException: true,
          });
        } catch {
          decision = { ...decision, plan: null };
          refreshAfterDecision = true;
          freshObservation = observation;
        }
        if (
          !canContinuePlan(
            observation,
            freshObservation,
            decision.plan?.steps[0]?.operation,
          )
        ) {
          decision = { ...decision, plan: null };
          refreshAfterDecision = true;
        }
      }

      if (
        wake.ownerMessage === undefined &&
        decision.plan?.steps.some(
          (step) =>
            step.operation.kind === "collect_item" &&
            this.#isWaterRecoveryTargetBlocked(
              step.operation.entityId,
              observation.dimension,
            ),
        )
      )
        decision = { ...decision, plan: null };

      const currentSnapshot = this.#store.snapshot();
      if (
        currentSnapshot.stopped ||
        this.#runtimeStopLatched ||
        !this.#isCurrent(generation)
      )
        return;
      const verified = this.#recorder?.event(
        origin ? "実行系" : "自律",
        refreshAfterDecision
          ? "現地変化・計画中止"
          : repeatedKnowledgeRequest
            ? "照会重複"
            : "判断検証",
        {
          goal: decision.goal,
          activity: decision.activity,
          plan: decision.plan,
          knowledge: decision.knowledgeQuery,
          wait: decision.waitMs,
        },
        origin,
      );
      if (verified) this.#recorder?.link(decision, verified);
      this.#failureCount = 0;
      if (decision.memoryUpdates.length > 0) {
        const recorded = this.#store.remember(decision.memoryUpdates, {
          ...(wake.ownerMessage === undefined
            ? {}
            : { ownerMessage: wake.ownerMessage }),
        });
        this.#recorder?.memories(recorded, verified);
      }
      if (
        this.#body.worksite &&
        wake.mode === undefined &&
        decision.knowledgeQuery === null &&
        !refreshAfterDecision
      ) {
        const prior = this.#store.work();
        const owner = wake.ownerMessage !== undefined;
        const activity =
          decision.activity ??
          (!owner &&
          !decision.plan &&
          !decision.goal &&
          !snapshot.goal &&
          !this.#runnablePendingOwnerRequest()
            ? initiative(observation, prior, this.#body.worksite())
            : null);
        if (activity && (owner || prior?.activity !== activity)) {
          this.#workOrigin = decision.activity ? verified : undefined;
          const work = startWork(
            activity,
            observation,
            owner,
            decision.activity
              ? decision.goal?.title
              : activity === "explore"
                ? undefined
                : "手ぶらから作業を始める",
          );
          this.#store.saveWork(work, {
            goal: goalFor(work),
            plan: null,
            ...(decision.relationshipSummary === null
              ? {}
              : { relationshipSummary: decision.relationshipSummary }),
          });
          if (owner) {
            await this.#speakDecision(
              title[activity] + "に取りかかるね。",
              generation,
              wake.ownerMessageSequence,
            );
            this.#finishOwnerReply(generation);
          }
          await this.#stepWork(work, observation, generation);
          return;
        }
        if (owner && prior?.status === "active")
          this.#store.saveWork(null, { plan: null });
      }
      const waitMs = this.#clampWaitMs(decision.waitMs);
      const waitUntil = new Date(Date.now() + waitMs).toISOString();
      const patch: CompanionStatePatch = {
        goal: decision.goal,
        plan: decision.knowledgeQuery === null ? decision.plan : null,
        waitUntil,
        activeOperation: null,
        ...(decision.relationshipSummary === null
          ? {}
          : { relationshipSummary: decision.relationshipSummary }),
      };
      this.#store.save(patch);
      if (!this.#isCurrent(generation) || this.#isStopped()) return;

      // The model request is complete; later world events are handled after
      // the Body result rather than invalidating an already validated action.
      // During a damage response keep coalescing routine world updates.
      // The guard re-observes between inputs and owner wakes still abort it.
      if (wake.mode !== "damage_reflex" && this.#activeDecision === controller)
        this.#activeDecision = undefined;
      if (wake.ownerMessage !== undefined) {
        if (refreshAfterDecision) {
          this.#finishOwnerReply(generation);
          await this.#speakDecision(
            ownerPlanUnconfirmed,
            generation,
            wake.ownerMessageSequence,
          );
        } else if (decision.plan === null) {
          this.#finishOwnerReply(generation);
          const reply = decision.speech?.trim();
          await this.#speakDecision(
            reply === undefined || reply.length === 0
              ? ownerReplyUnavailable
              : reply,
            generation,
            wake.ownerMessageSequence,
          );
        } else {
          await this.#speakDecision(
            ownerPlanAccepted,
            generation,
            wake.ownerMessageSequence,
          );
        }
      }
      if (!this.#isCurrent(generation) || this.#isStopped()) return;

      if (refreshAfterDecision) {
        this.#setWakeTimer(worldChangeCoalesceMs, {
          reason: "world changed during judgment; re-observe before acting",
        });
        return;
      }
      if (repeatedKnowledgeRequest) {
        this.#setWakeTimer(waitMs, {
          reason:
            "registry answer was already available; wait for a meaningful wake",
        });
        return;
      }
      if (decision.knowledgeQuery !== null) {
        this.#setWakeTimer(waitMs, {
          reason:
            "registry knowledge request was repeated; wait for a new wake",
        });
        return;
      }
      if (decision.plan === null) {
        this.#setWakeTimer(waitMs, {
          reason: "model-selected companion wait ended",
        });
        return;
      }
      // Only this autonomous plan may release a chest it opened. Local
      // equipment and storage routines have their own multi-step lifetimes.
      const inspection: { opened?: PlayerBodyObservation } | undefined =
        wake.mode === undefined &&
        wake.ownerMessage === undefined &&
        observation.window === null &&
        snapshot.goal?.source !== "owner" &&
        decision.goal?.source !== "owner" &&
        !this.#runnablePendingOwnerRequest()
          ? {}
          : undefined;
      await this.#executePlan(
        decision,
        generation,
        wake.mode === "damage_reflex"
          ? async (fresh, result) => {
              await this.#guardInterruptedWork(
                decision,
                generation,
                controller.signal,
                fresh,
                result,
              );
              if (this.#isBodyDispatchAllowed(generation) && !this.#waitTimer)
                this.#setWakeTimer(
                  this.#waitFromSnapshot(this.#store.snapshot()),
                  { reason: "observe again after the damage response" },
                );
            }
          : wake.ownerMessage === undefined
            ? undefined
            : async () => {
                this.#finishOwnerReply(generation);
                const reply = decision.speech?.trim();
                await this.#speakDecision(
                  reply === undefined || reply.length === 0
                    ? ownerPlanConfirmed
                    : reply,
                  generation,
                  wake.ownerMessageSequence,
                  true,
                );
              },
        wake.mode === "damage_reflex",
        wake.ownerMessage === undefined
          ? undefined
          : async () => {
              this.#finishOwnerReply(generation);
              await this.#speakDecision(
                ownerPlanUnconfirmed,
                generation,
                wake.ownerMessageSequence,
                true,
              );
            },
        observation,
        undefined,
        inspection,
        wake.mode === undefined ? decision.goal : null,
      );
      if (inspection?.opened)
        await this.#releaseInspection(inspection.opened, generation);
    } catch (error) {
      if (!controller.signal.aborted && this.#isCurrent(generation)) {
        if (
          error instanceof InferenceBlocked &&
          wake.ownerMessage === undefined
        ) {
          const snapshot = this.#store.snapshot();
          if (
            this.#body.worksite &&
            snapshot.goal?.source !== "owner" &&
            !snapshot.plan &&
            !this.#runnablePendingOwnerRequest() &&
            (!snapshot.goal || error.reason === "no_progress")
          ) {
            const current = await this.#body.observe().catch(() => null);
            if (!this.#isBodyDispatchAllowed(generation)) return;
            if (!current) {
              this.#scheduleRetry({
                reason: "fieldwork observation unavailable",
              });
              return;
            }
            const activity = initiative(
              current,
              this.#store.work(),
              this.#body.worksite(),
            );
            if (activity) {
              this.#workOrigin = undefined;
              await this.#stepWork(
                startWork(
                  activity,
                  current,
                  false,
                  activity === "explore" ? undefined : "手ぶらから作業を始める",
                ),
                current,
                generation,
              );
              return;
            }
          }
          if (error.reason !== "no_progress")
            this.#setWakeTimer(180_000, { reason: "autonomous budget check" });
          return;
        }
        this.#logError(error, "Companion judgment failed");
        if (wake.ownerMessageSequence !== undefined)
          this.#tryRecordReplyLifecycleEvent(
            wake.ownerMessageSequence,
            "generation_failed",
            "judgment_failed",
          );
        if (ownerReplyInterruptedByDamage)
          void this.#speakDecision(ownerDamageObservationFailed, generation);
        if (wake.ownerMessage !== undefined) this.#finishOwnerReply(generation);
        if (wake.ownerMessage !== undefined)
          await this.#speakDecision(
            error instanceof InferenceBlocked
              ? "今は会話の利用制限がかかっているよ。"
              : ownerReplyFailed,
            generation,
            wake.ownerMessageSequence,
          );
        if (error instanceof InferenceBlocked) {
          if (this.#store.work()?.status === "active")
            this.#setWakeTimer(
              500,
              { reason: "continue fieldwork after chat limit" },
              true,
            );
          return;
        }
        this.#scheduleRetry({ reason: "Companion judgment failed" });
      }
    } finally {
      if (wake.mode === "damage_reflex" && this.#isCurrent(generation)) {
        this.#damageReflexPending = false;
        this.#waterRecoveryActive = false;
        this.#damageReflexContext = undefined;
      }
      if (this.#activeDecision === controller) this.#activeDecision = undefined;
      this.#finishOwnerReply(generation);
      if (this.#activeOwnerReplySequence === wake.ownerMessageSequence)
        this.#activeOwnerReplySequence = undefined;
    }
  }

  async #defendWork(
    work: Work,
    view: PlayerBodyObservation,
    generation: number,
    hurt: boolean,
  ) {
    if (!this.#body.worksite || work.dimension !== view.dimension) return false;
    const defense = this.#defense;
    const step = defense.next(
      view,
      this.#body.worksite(),
      this.#body,
      this.#ownerUsername,
      hurt,
    );
    if (
      !step?.operation ||
      (this.#room && !this.#room.permits(step.operation, view.dimension))
    )
      return false;
    if (!this.#isBodyDispatchAllowed(generation)) return true;
    this.#store.saveWork(work, {
      goal: goalFor(work),
      plan: null,
      waitUntil: null,
    });
    const result = await this.#executeLocalAction(
      step.operation,
      "Check the observed effect before resuming the interrupted work.",
      generation,
      "Respond to a visible threat during fieldwork.",
      view,
      step.checks,
    );
    if (
      result.confirmed &&
      step.checks?.guardAgainst !== undefined &&
      step.checks.sameContact
    )
      defense.confirmedGuard(step.checks.guardAgainst, step.checks.sameContact);
    if (this.#isBodyDispatchAllowed(generation) && defense === this.#defense)
      this.#setWakeTimer(
        step.wait,
        { reason: "reassess safety and resume fieldwork" },
        true,
      );
    return true;
  }

  async #stepWork(
    work: Work,
    view: PlayerBodyObservation,
    generation: number,
  ): Promise<void> {
    if (!this.#isBodyDispatchAllowed(generation) || !this.#body.worksite)
      return;
    if (
      (await this.#defendWork(work, view, generation, false)) ||
      !this.#isBodyDispatchAllowed(generation)
    )
      return;
    if (
      (view.self.food ?? 20) < 14 &&
      view.self.inventory.some((item) => this.#isRoutineFood(item.name))
    ) {
      this.#store.saveWork(work, { goal: goalFor(work), plan: null });
      const food = await this.#runFoodUpkeep(view, generation);
      if (this.#recheckMealDanger(food, generation)) return;
      if (!this.#isBodyDispatchAllowed(generation)) return;
      if (food.handled) {
        this.#setWakeTimer(500, { reason: "continue after food" }, true);
        return;
      }
      view = food.observation ?? view;
    }
    const map = this.#body.worksite();
    const exploring = work.owner && work.activity === "explore";
    if (!exploring || work.attempts === 0)
      this.#returnTrail = new ReturnTrail();
    let op = nextWork(work, view, map);
    const trail = this.#returnTrail;
    if (exploring && work.returning && op?.kind === "move_to") {
      const recovery = trail.next(view, map);
      if (recovery) {
        op = recovery;
        work.phase = "往路を確認して安全な通路を復旧";
      }
    }
    if (!op) {
      this.#store.saveWork(work, { goal: null, plan: null, waitUntil: null });
      const summary =
        title[work.activity] +
        "　" +
        (work.status === "complete" ? "完了" : "保留") +
        "　" +
        work.phase +
        (work.discoveries.length ? " 観測 " + work.discoveries.join("、") : "");
      const recorded = this.#store.remember([
        { kind: "episode", content: summary, importance: 4, ownerQuote: null },
      ]);
      this.#recorder?.memories(recorded, this.#workOrigin);
      if (work.status === "complete") this.#agent.recordProgress?.();
      if (work.status === "blocked" && (work.replans ?? 0) >= 2)
        this.#room?.life(
          summary + " ・ 安全な経路や作業場所を指定してください",
        );
      if (work.owner) await this.#speakDecision(summary, generation);
      if (this.#isBodyDispatchAllowed(generation))
        this.#setWakeTimer(work.status === "complete" ? 10_000 : 180000, {
          reason: "choose next activity after fieldwork",
        });
      return;
    }
    this.#store.saveWork(work, {
      goal: goalFor(work),
      plan: null,
      waitUntil: null,
    });
    // Recheck newly visible danger during long digs and travel. Limit this
    // listener to ordinary work so it cannot cancel the escape it just started.
    const unwatch =
      (op.kind === "dig" || op.kind === "move_to") &&
      !shouldInterruptWork(view, this.#ownerUsername)
        ? this.#body.onEvent((event) => {
            const run = this.#activeBody;
            if (
              event.type !== "state_changed" ||
              !event.visibleHostile ||
              !run ||
              !this.#isBodyDispatchAllowed(generation)
            )
              return;
            void this.#body
              .observe()
              .then((fresh) => {
                if (
                  this.#activeBody === run &&
                  this.#isBodyDispatchAllowed(generation) &&
                  !this.#damageReflexPending &&
                  !this.#pendingWake &&
                  work.dimension === fresh.dimension &&
                  shouldInterruptWork(fresh, this.#ownerUsername)
                )
                  this.#fireWake({
                    reason: "recheck newly visible danger during fieldwork",
                  });
              })
              .catch((err: unknown) =>
                this.#logError(err, "Fieldwork visibility check failed"),
              );
          })
        : undefined;
    const stopTracking =
      exploring && !work.returning && op.kind === "move_to"
        ? map.trackFootsteps?.((point) => trail.remember(point))
        : undefined;
    const unsubscribe =
      exploring && work.returning && op.kind === "move_to"
        ? this.#body.onEvent((event) => {
            if (
              event.type === "operation_path_updated" &&
              event.operation === "move_to" &&
              event.status === "noPath"
            )
              trail.blocked = true;
          })
        : undefined;
    let result: EquipmentStepResult;
    try {
      const selected = op;
      const tree = work.harvest;
      let checks: FieldActionChecks | undefined;
      if (
        tree &&
        selected.kind === "dig" &&
        isHarvestLog(tree, selected.position)
      ) {
        checks = {
          confirmDig: (fresh, current) =>
            this.#isBodyDispatchAllowed(generation) &&
            fresh.dimension === tree.dimension &&
            matchesHarvestLog(tree, selected.position, current),
        };
      } else if (exploring && selected.kind === "dig") {
        checks = {
          confirmDig: (fresh, current) => {
            const again = trail.next(fresh, current);
            return (
              this.#isBodyDispatchAllowed(generation) &&
              trail === this.#returnTrail &&
              fresh.dimension === work.dimension &&
              again?.kind === "dig" &&
              sameOperation(again, selected)
            );
          },
        };
      } else if (selected.kind === "move_to") {
        if (work.owner) checks = { allowDoorControls: true };
        if (this.#canLightRoute(view))
          checks = { ...checks, routeLighting: true };
      }
      result = await this.#executeLocalAction(
        op,
        work.phase,
        generation,
        title[work.activity],
        view,
        checks,
        this.#workOrigin,
      );
    } finally {
      if (exploring && op.kind === "dig") trail.dispatched();
      stopTracking?.();
      unwatch?.();
      unsubscribe?.();
    }
    if (!this.#isBodyDispatchAllowed(generation)) return;
    const cut = recordWork(
      work,
      op,
      result.confirmed,
      view,
      result.observation ?? view,
      work.harvest ? this.#body.worksite() : undefined,
    );
    // An owner can adopt the current project during an operation.
    if (!work.owner && this.#store.work()?.owner) work.owner = true;
    this.#store.saveWork(work, { plan: null, goal: goalFor(work) });
    if (cut) this.#room?.rememberCut(cut.dimension, cut.root, cut.log);
    // The move is finished and its outcome recorded. Never close a door
    // underneath the pathfinder or count the closure as work progress.
    if (op.kind === "move_to" && result.confirmed && result.observation) {
      await this.#closeIndoorDoor(result.observation, generation);
      if (!this.#isBodyDispatchAllowed(generation)) return;
    }
    this.#setWakeTimer(
      result.confirmed ? (op.kind === "dig" ? 1000 : 180) : 1200,
      { reason: "continue fieldwork" },
      true,
    );
  }

  async #runEquipmentUpkeepFromWake(generation: number): Promise<void> {
    if (!this.#isCurrent(generation) || this.#isStopped()) return;
    let observation: PlayerBodyObservation;
    try {
      observation = await this.#body.observe({
        ownerPositionException: true,
      });
    } catch (error) {
      this.#logError(error, "Equipment upkeep observation failed");
      if (this.#isCurrent(generation) && !this.#isStopped())
        await this.#speakControlMessage(
          "装備を確認できなかったので、変更したとは言えないよ。",
        );
      if (this.#isCurrent(generation)) this.#equipmentUpkeepQueued = false;
      return;
    }
    if (!this.#isCurrent(generation) || this.#isStopped()) return;
    this.#rememberVisibleChests(observation);
    this.#rememberVisibleBeds(observation);
    if (!canPerformUpkeep(observation)) {
      this.#equipmentUpkeepQueued = false;
      await this.#speakControlMessage(
        "体力や周囲の状態を確認できないため、装備確認は始めなかったよ。",
      );
      return;
    }

    // A new explicit request is a deliberate retry of previously inspected chests.
    this.#equipmentChestSuppressed.clear();
    this.#failedEquipmentCandidateFingerprint = undefined;
    try {
      await this.#runEquipmentUpkeep(observation, generation, true);
    } finally {
      if (this.#isCurrent(generation)) this.#equipmentUpkeepQueued = false;
    }
  }

  #recheckMealDanger(food: FoodUpkeepResult, generation: number) {
    if (!food.exposed) return false;
    if (this.#isBodyDispatchAllowed(generation))
      this.#setWakeTimer(
        150,
        { reason: "Reassess threats before eating" },
        true,
      );
    return true;
  }

  #knownFoodInventory(current: PlayerBodyObservation) {
    return current.self.inventory.filter(
      (item) =>
        item.slot >= 9 &&
        item.slot < 45 &&
        item.count > 0 &&
        this.#isKnownFood(item.name),
    );
  }

  #mealExposed(observation: PlayerBodyObservation) {
    return !!mealThreat(visibleThreats(observation, this.#ownerUsername));
  }

  async #runFoodUpkeep(
    initialObservation: PlayerBodyObservation,
    generation: number,
  ): Promise<FoodUpkeepResult> {
    let observation = initialObservation;
    const food = observation.self.food;
    if (
      !this.#isCurrent(generation) ||
      this.#isStopped() ||
      !canPerformUpkeep(observation) ||
      observation.window !== null ||
      food === null ||
      food >= 20
    )
      return {
        observation,
        confirmed: false,
        handled: false,
      };

    // Reassess a newly exposed retrieval once, without repeatedly
    // withholding food when there is no defensive action available.
    const wasExposed = this.#mealExposed(observation);
    const newExposure = () => !wasExposed && this.#mealExposed(observation);

    if (
      this.#foodPickupSuppressedAtFood !== undefined &&
      this.#foodPickupSuppressedAtFood !== food
    ) {
      this.#foodPickupSuppressed.clear();
      this.#foodChestSuppressed.clear();
    }
    this.#foodPickupSuppressedAtFood = food;

    const knownFoodInventory = (view: PlayerBodyObservation) =>
      this.#knownFoodInventory(view);
    const ordinaryFoodInventory = (
      current: PlayerBodyObservation,
    ): BodyItemStack[] =>
      knownFoodInventory(current).filter((item) =>
        this.#isRoutineFood(item.name),
      );
    let edibleItems = ordinaryFoodInventory(observation);
    let foodInventory = knownFoodInventory(observation);
    let fingerprint = foodAttemptFingerprint(observation, foodInventory);
    if (this.#foodUseSuppressedFingerprint === fingerprint) {
      return {
        observation,
        confirmed: false,
        handled: false,
      };
    }
    if (this.#foodUseSuppressedFingerprint !== undefined)
      this.#foodUseSuppressedFingerprint = undefined;
    if (this.#failedFoodAttemptFingerprint === fingerprint)
      return {
        observation,
        confirmed: false,
        handled: false,
      };

    if (edibleItems.length === 0) {
      const maxDistance =
        observation.perception.nearbyDroppedItems?.maxDistance ??
        observation.perception.maxDistance;
      const covered = this.#indoorSupplies(observation);
      const eligibleFoodDrop = (entity: BodyVisibleEntity): boolean =>
        (!covered || covered(entity.position)) &&
        !this.#room?.contestedPickup(observation, entity.position) &&
        !this.#injuredFoodPickup(observation, entity) &&
        entity.droppedItem !== undefined &&
        entity.droppedItem.count > 0 &&
        canReceive(observation.self.inventory, entity.droppedItem.name) &&
        this.#isRoutineFood(entity.droppedItem.name) &&
        Number.isFinite(entity.distance) &&
        entity.distance <= maxDistance;
      const foodDropKey = (entity: BodyVisibleEntity): string | undefined => {
        const item = entity.droppedItem;
        if (item === undefined) return undefined;
        return JSON.stringify([
          food,
          automaticPickupFingerprint(
            observation.dimension,
            entity.id,
            item.name,
            item.count,
          ),
        ]);
      };
      const foodDrops = (nearby: boolean): BodyVisibleEntity[] =>
        visibleDroppedItems(observation)
          .filter(
            (entity) =>
              eligibleFoodDrop(entity) &&
              !this.#foodPickupSuppressed.has(foodDropKey(entity) ?? "") &&
              (nearby
                ? entity.distance <= equipmentSearchRange
                : entity.distance > equipmentSearchRange),
          )
          .sort(
            (left, right) =>
              this.#comparePickup(observation.dimension, left, right) ||
              left.distance - right.distance,
          )
          .slice(0, equipmentUpkeepStepLimit);
      const collectFoodDrop = async (nearby: boolean): Promise<void> => {
        for (const candidate of foodDrops(nearby)) {
          const collected = await this.#collectObservedDrop(
            observation,
            candidate,
            generation,
            food,
          );
          if (collected.observation !== null)
            observation = collected.observation;
          if (collected.confirmed || newExposure()) return;
        }
      };
      const exposed = (): FoodUpkeepResult => ({
        observation,
        confirmed: false,
        handled: true,
        exposed: true,
      });
      await collectFoodDrop(true);
      if (newExposure()) return exposed();
      if (ordinaryFoodInventory(observation).length === 0) {
        for (const block of visibleEquipmentChests(observation)) {
          const chestKey = JSON.stringify([
            food,
            equipmentChestFingerprint(observation.dimension, block),
          ]);
          if (
            this.#room?.observedMissing(
              block.position,
              observation.dimension,
              (name) => this.#isRoutineFood(name),
            ) ||
            this.#foodChestSuppressed.has(chestKey) ||
            this.#foodChestSuppressed.size >= equipmentChestSuppressionLimit
          )
            continue;
          this.#foodChestSuppressed.add(chestKey);
          const chest = await this.#withdrawFromVisibleChest(
            observation,
            block,
            generation,
            1,
            (fresh) => {
              if (!isChestEquipmentWindow(fresh.window)) return null;
              const item = fresh.window.slots
                .slice(0, fresh.window.inventoryStart)
                .find(
                  (candidate) =>
                    candidate !== null &&
                    candidate.count > 0 &&
                    this.#isRoutineFood(candidate.name),
                );
              return item === undefined || item === null ? null : { item };
            },
            (before, after, candidate) =>
              inventoryCount(after, candidate.item.name) >
              inventoryCount(before, candidate.item.name),
          );
          if (
            chest.peerKey &&
            this.#foodChestSuppressed.size < equipmentChestSuppressionLimit
          )
            this.#foodChestSuppressed.add(
              JSON.stringify([food, chest.peerKey]),
            );
          observation = chest.observation;
          if (newExposure()) return exposed();
          if (!chest.cleanupConfirmed || observation.window !== null) {
            this.#failedFoodAttemptFingerprint = undefined;
            return { observation, confirmed: false, handled: true };
          }
          if (!chest.confirmed) break;
          if (chest.withdrawn.length > 0) break;
        }
      }
      if (ordinaryFoodInventory(observation).length === 0)
        await collectFoodDrop(false);
      if (newExposure()) return exposed();
      edibleItems = ordinaryFoodInventory(observation);
      foodInventory = knownFoodInventory(observation);
      fingerprint = foodAttemptFingerprint(observation, foodInventory);
      if (edibleItems.length === 0) {
        const hasUntriedFoodDrop = visibleDroppedItems(observation).some(
          (entity) =>
            eligibleFoodDrop(entity) &&
            !this.#foodPickupSuppressed.has(foodDropKey(entity) ?? ""),
        );
        const hasUntriedFoodChest = visibleEquipmentChests(observation).some(
          (block) =>
            !this.#room?.observedMissing(
              block.position,
              observation.dimension,
              (name) => this.#isRoutineFood(name),
            ) &&
            !this.#foodChestSuppressed.has(
              JSON.stringify([
                food,
                equipmentChestFingerprint(observation.dimension, block),
              ]),
            ),
        );
        if (
          (hasUntriedFoodDrop &&
            this.#foodPickupSuppressed.size <
              automaticPickupSuppressionLimit) ||
          (hasUntriedFoodChest &&
            this.#foodChestSuppressed.size < equipmentChestSuppressionLimit)
        ) {
          this.#failedFoodAttemptFingerprint = undefined;
          return { observation, confirmed: false, handled: false };
        }
        if (hasUntriedFoodDrop || hasUntriedFoodChest) {
          this.#failedFoodAttemptFingerprint = fingerprint;
          return { observation, confirmed: false, handled: false };
        }

        const heldRottenFlesh = foodInventory.filter(
          (item) => item.name === "rotten_flesh",
        );
        if (
          heldRottenFlesh.length &&
          criticalFoodGap(observation) &&
          (this.#mealExposed(observation) ||
            this.#room?.permits(
              { kind: "consume", item: "rotten_flesh" },
              observation.dimension,
            ) === false)
        )
          return { observation, confirmed: false, handled: false };
        if (
          heldRottenFlesh.length === 0 ||
          !canUseRottenFleshLastResort(observation) ||
          !this.#isCurrent(generation) ||
          this.#isStopped()
        ) {
          this.#failedFoodAttemptFingerprint = fingerprint;
          return { observation, confirmed: false, handled: false };
        }
        edibleItems = heldRottenFlesh;
      }
    }

    if (wasExposed && (!this.#room || this.#room.mode === "auto")) {
      const contact = this.#defense.pushContact(
        observation,
        visibleThreats(observation, this.#ownerUsername),
        this.#body,
        Date.now(),
        (op) => !this.#room || this.#room.permits(op, observation.dimension),
      );
      if (contact) {
        if (contact.operation && this.#isBodyDispatchAllowed(generation)) {
          await this.#executeLocalAction(
            contact.operation,
            "Recheck separation before eating",
            generation,
            "食事の前に接触した敵を押し戻す",
            observation,
            contact.checks,
          );
        }
        return { observation, confirmed: false, handled: true, exposed: true };
      }
    }

    const useRottenFleshLastResort =
      edibleItems.length > 0 &&
      edibleItems.every((item) => item.name === "rotten_flesh");
    const operation: PlayerOperation = useRottenFleshLastResort
      ? { kind: "consume", item: "rotten_flesh" }
      : { kind: "consume" };
    const expectedOutcome = useRottenFleshLastResort
      ? rottenFleshLastResortReason(
          observation,
          visibleDroppedItems(observation).filter((entity) => {
            const item = entity.droppedItem;
            const maxDistance =
              observation.perception.nearbyDroppedItems?.maxDistance ??
              observation.perception.maxDistance;
            return (
              item !== undefined &&
              item.count > 0 &&
              this.#isRoutineFood(item.name) &&
              Number.isFinite(entity.distance) &&
              entity.distance <= maxDistance
            );
          }).length,
          visibleEquipmentChests(observation).length,
          this.#foodPickupSuppressed.size,
          this.#foodChestSuppressed.size,
        )
      : "Consume one ordinary known food item while hunger is below full, then verify the Body result and fresh observation.";
    const contact = { approached: false };
    const step = await this.#executeLocalAction(
      operation,
      expectedOutcome,
      generation,
      undefined,
      observation,
      !wasExposed && food > 6 && this.#room?.mode === "auto"
        ? {
            watchMeal: {
              accept: mealContact,
              interrupt: () => {
                const run = this.#activeBody;
                if (
                  this.#isBodyDispatchAllowed(generation) &&
                  this.#room?.mode === "auto" &&
                  run?.operation.kind === "consume" &&
                  !run.controller.signal.aborted
                ) {
                  contact.approached = true;
                  run.controller.abort();
                }
              },
            },
          }
        : undefined,
    );
    if (contact.approached && !step.confirmed) {
      this.#failedFoodAttemptFingerprint = undefined;
      return { observation, confirmed: false, handled: true, exposed: true };
    }
    let after = step.observation;
    if (after === null) {
      try {
        after = await this.#body.observe({ ownerPositionException: true });
      } catch (error) {
        this.#logError(error, "Food result could not be observed");
        this.#failedFoodAttemptFingerprint = fingerprint;
        return {
          observation,
          confirmed: false,
          handled: false,
        };
      }
    }
    const inventoryChanged = edibleItems.some(
      (item) =>
        inventoryCount(after, item.name) <
        inventoryCount(observation, item.name),
    );
    const foodIncreased = after.self.food !== null && after.self.food > food;
    if (
      !step.confirmed ||
      !inventoryChanged ||
      !foodIncreased ||
      !this.#isCurrent(generation) ||
      this.#isStopped()
    ) {
      if (
        step.confirmed &&
        inventoryChanged &&
        !foodIncreased &&
        after.self.food !== null
      )
        this.#foodUseSuppressedFingerprint = foodAttemptFingerprint(
          after,
          knownFoodInventory(after),
        );
      // Food and inventory can be identical before and after a hit.
      // Let a fresh, safe observation retry that interrupted meal. Keep
      // suppressing ordinary failures and consumed-but-unverified items.
      const hurtWhileEating =
        !step.confirmed &&
        !inventoryChanged &&
        // The entity hurt packet may precede the health update. Only
        // accept a damage wake that superseded this particular attempt.
        ((this.#pendingWake?.mode === "damage_reflex" &&
          !this.#isCurrent(generation)) ||
          (after.self.health !== null &&
            observation.self.health !== null &&
            after.self.health < observation.self.health));
      this.#failedFoodAttemptFingerprint = hurtWhileEating
        ? undefined
        : foodAttemptFingerprint(after, knownFoodInventory(after));
      return { observation: after, confirmed: false, handled: false };
    }
    this.#failedFoodAttemptFingerprint = undefined;
    this.#foodUseSuppressedFingerprint = undefined;
    return { observation: after, confirmed: true, handled: true };
  }

  #isKnownFood(name: string): boolean {
    if (name !== "rotten_flesh" && !routineFood(name)) return false;
    return this.#body
      .knowledge(name)
      .facts.some(
        (fact) =>
          fact.kind === "item" &&
          fact.name === name &&
          fact.food !== null &&
          fact.food.foodPoints > 0,
      );
  }

  #isRoutineFood(name: string): boolean {
    return name !== "rotten_flesh" && this.#isKnownFood(name);
  }

  async #collectObservedDrop(
    observation: PlayerBodyObservation,
    candidate: BodyVisibleEntity,
    generation: number,
    foodState?: number,
    ownerAuthorized = false,
  ): Promise<EquipmentStepResult> {
    const item = candidate.droppedItem;
    if (item === undefined) return { observation: null, confirmed: false };
    if (
      this.#isWaterRecoveryTargetBlocked(
        candidate.id,
        observation.dimension,
        ownerAuthorized,
      )
    )
      return { observation: null, confirmed: false };
    const targetKey = automaticPickupFingerprint(
      observation.dimension,
      candidate.id,
      item.name,
      item.count,
    );
    const key =
      foodState === undefined
        ? targetKey
        : JSON.stringify([foodState, targetKey]);
    const suppressed =
      foodState === undefined
        ? this.#automaticPickupSuppressed.has(key)
        : this.#foodPickupSuppressed.has(key);
    const suppressionCount =
      foodState === undefined
        ? this.#automaticPickupSuppressed.size
        : this.#foodPickupSuppressed.size;
    if (suppressed || suppressionCount >= automaticPickupSuppressionLimit)
      return { observation: null, confirmed: false };
    const current = visibleDroppedItems(observation).find(
      (entity) =>
        entity.id === candidate.id &&
        entity.droppedItem?.name === item.name &&
        entity.droppedItem.count === item.count &&
        Number.isFinite(entity.distance) &&
        entity.distance <=
          (observation.perception.nearbyDroppedItems?.maxDistance ??
            observation.perception.maxDistance),
    );
    if (
      current === undefined ||
      (!ownerAuthorized &&
        (!canReceive(observation.self.inventory, item.name) ||
          this.#room?.contestedPickup(observation, current.position)))
    )
      return { observation: null, confirmed: false };
    if (foodState === undefined) this.#automaticPickupSuppressed.set(key, true);
    else this.#foodPickupSuppressed.add(key);
    const beforeCount = inventoryCount(observation, item.name);
    const step = await this.#executeLocalAction(
      { kind: "collect_item", entityId: current.id },
      "Collect one observed item and confirm its inventory count increased.",
      generation,
      undefined,
      observation,
    );
    if (
      !step.confirmed ||
      step.observation === null ||
      inventoryCount(step.observation, item.name) <= beforeCount ||
      !canContinuePlan(observation, step.observation, undefined)
    )
      return { observation: step.observation, confirmed: false };
    return step;
  }

  async #withdrawFromVisibleChest<T extends { readonly item: BodyItemStack }>(
    initialObservation: PlayerBodyObservation,
    block: BodyVisibleBlock,
    generation: number,
    limit: number,
    findCandidate: (observation: PlayerBodyObservation) => T | null,
    verifyTransfer: (
      before: PlayerBodyObservation,
      after: PlayerBodyObservation,
      candidate: T,
    ) => boolean,
  ): Promise<{
    readonly observation: PlayerBodyObservation;
    readonly peerKey?: string;
    readonly withdrawn: readonly T[];
    readonly confirmed: boolean;
    readonly cleanupConfirmed: boolean;
  }> {
    let observation = initialObservation;
    const withdrawn: T[] = [];
    let inspection: PlayerBodyObservation | undefined;
    let confirmed = true;
    let cleanupConfirmed = true;
    const targetBlock = block;

    if (block.distance > equipmentChestReach) {
      const moved = await this.#executeLocalAction(
        {
          kind: "move_to",
          position: {
            x: block.position.x,
            y: block.position.y,
            z: block.position.z,
          },
          range: equipmentChestMoveRange,
        },
        "Move within reach of the observed chest, then verify the same chest before opening it.",
        generation,
        undefined,
        observation,
      );
      if (
        !moved.confirmed ||
        moved.observation === null ||
        !canContinuePlan(observation, moved.observation, undefined) ||
        !canPerformUpkeep(moved.observation)
      )
        return {
          observation,
          withdrawn,
          confirmed: false,
          cleanupConfirmed,
        };
      observation = moved.observation;
      const reachable = visibleEquipmentChests(observation).find(
        (candidate) =>
          sameBlockPosition(candidate, targetBlock) &&
          candidate.distance <= equipmentChestReach,
      );
      if (reachable === undefined)
        return {
          observation,
          withdrawn,
          confirmed: false,
          cleanupConfirmed,
        };
      block = reachable;
    }

    if (
      !this.#isCurrent(generation) ||
      this.#isStopped() ||
      !canPerformUpkeep(observation)
    )
      return {
        observation,
        withdrawn,
        confirmed: false,
        cleanupConfirmed,
      };

    try {
      const opened = await this.#executeLocalAction(
        {
          kind: "open_window",
          target: {
            kind: "block",
            position: {
              x: block.position.x,
              y: block.position.y,
              z: block.position.z,
            },
          },
        },
        "Open the freshly observed reachable chest to inspect its contents.",
        generation,
        undefined,
        observation,
      );
      if (
        !opened.confirmed ||
        opened.observation === null ||
        !isChestEquipmentWindow(opened.observation.window)
      ) {
        confirmed = false;
      } else {
        observation = opened.observation;
        inspection = observation;
        while (
          withdrawn.length < limit &&
          this.#isCurrent(generation) &&
          !this.#isStopped() &&
          canPerformUpkeep(observation)
        ) {
          const candidate = findCandidate(observation);
          if (candidate === null) break;
          const before = observation;
          const transfer = await this.#executeLocalAction(
            {
              kind: "window_transfer",
              item: candidate.item.name,
              count: 1,
              direction: "window_to_inventory",
            },
            "Withdraw exactly one freshly observed item from the open chest.",
            generation,
            undefined,
            before,
          );
          if (
            !transfer.confirmed ||
            transfer.observation === null ||
            !sameEquipmentChestWindow(
              before.window,
              transfer.observation.window,
            ) ||
            !verifyTransfer(before, transfer.observation, candidate)
          ) {
            confirmed = false;
            break;
          }
          inspection = transfer.observation;
          withdrawn.push(candidate);
          observation = transfer.observation;
        }
      }
    } catch (error) {
      this.#logError(error, "Chest inspection failed");
      confirmed = false;
    } finally {
      const closed = await this.#closeEquipmentWindow(generation);
      if (!closed.confirmed || closed.observation === null) {
        confirmed = false;
        cleanupConfirmed = false;
      } else {
        observation = closed.observation;
      }
    }
    if (
      confirmed &&
      cleanupConfirmed &&
      inspection &&
      this.#isCurrent(generation) &&
      observation.dimension === inspection.dimension
    ) {
      const mate = this.#room?.noteInspection(block.position, inspection);
      if (mate) {
        const dimension = inspection.dimension;
        const peerKey = equipmentChestFingerprint(dimension, {
          position: { ...mate, dimension },
        });
        return { observation, withdrawn, confirmed, cleanupConfirmed, peerKey };
      }
    }
    return { observation, withdrawn, confirmed, cleanupConfirmed };
  }

  async #runEquipmentUpkeep(
    initialObservation: PlayerBodyObservation,
    generation: number,
    explicit: boolean,
    scheduleWake = true,
  ): Promise<boolean> {
    let observation = initialObservation;
    let attemptedGearWork = false;
    let uncertain = false;
    let cleanupConfirmed = true;
    let swept = false;
    let sweepAttempted = false;
    let sweepChestCandidates: EquipmentSweepChestCandidate[] = [];
    let automaticSweepFingerprint: string | undefined;
    const attemptedSweepChestCandidates = new Set<string>();
    let sweepChestCandidateChecks = 0;
    let equipmentChanges = 0;
    let equipmentDropsCollected = 0;
    const confirmedItems: string[] = [];

    try {
      if (!this.#isCurrent(generation) || this.#isStopped()) return explicit;
      if (!canPerformUpkeep(observation) || observation.window !== null) {
        uncertain = explicit;
      } else {
        const equipInventoryUpgrades = async (): Promise<boolean> => {
          while (
            equipmentChanges + equipmentDropsCollected <
              equipmentUpkeepStepLimit &&
            this.#isCurrent(generation) &&
            !this.#isStopped() &&
            canPerformUpkeep(observation)
          ) {
            const upgrade = findInventoryEquipmentUpgrade(observation);
            if (upgrade === null) return true;
            const candidateFingerprint = equipmentCandidateFingerprint(
              observation,
              upgrade,
            );
            if (
              this.#failedEquipmentCandidateFingerprint === candidateFingerprint
            ) {
              uncertain = true;
              return false;
            }
            attemptedGearWork = true;
            const before = observation;
            const step = await this.#executeLocalAction(
              {
                kind: "equip",
                item: upgrade.item.name,
                destination: upgrade.destination,
              },
              "Equip a strictly better observed armor or combat weapon item.",
              generation,
              undefined,
              before,
            );
            if (
              !step.confirmed ||
              step.observation === null ||
              !sameItemQuality(
                step.observation.self.equipment[upgrade.destination] ?? null,
                upgrade.item,
              )
            ) {
              this.#failedEquipmentCandidateFingerprint =
                equipmentCandidateFingerprint(
                  step.observation ?? before,
                  upgrade,
                );
              uncertain = true;
              return false;
            }
            if (!canContinuePlan(before, step.observation, undefined)) {
              this.#failedEquipmentCandidateFingerprint =
                equipmentCandidateFingerprint(step.observation, upgrade);
              uncertain = true;
              return false;
            }
            observation = step.observation;
            this.#failedEquipmentCandidateFingerprint = undefined;
            confirmedItems.push(upgrade.item.name);
            equipmentChanges += 1;
          }
          return this.#isCurrent(generation) && !this.#isStopped();
        };

        const collectEquipmentDrop = async (
          candidates: readonly BodyVisibleEntity[],
        ): Promise<boolean> => {
          if (
            equipmentChanges + equipmentDropsCollected >=
              equipmentUpkeepStepLimit ||
            !this.#isCurrent(generation) ||
            this.#isStopped() ||
            this.#body.recoveringBreath?.() ||
            !canPerformUpkeep(observation) ||
            this.#automaticPickupSuppressed.size >=
              automaticPickupSuppressionLimit
          )
            return false;
          const covered = explicit
            ? undefined
            : this.#indoorSupplies(observation);
          const ordered = explicit
            ? candidates
            : [...candidates].sort((a, b) =>
                this.#comparePickup(observation.dimension, a, b),
              );
          for (const candidate of ordered) {
            if (covered && !covered(candidate.position)) continue;
            if (
              !explicit &&
              this.#room?.contestedPickup(observation, candidate.position)
            )
              continue;
            const item = candidate.droppedItem;
            if (
              item === undefined ||
              (!explicit && !canReceive(observation.self.inventory, item.name))
            )
              continue;
            const targetKey = automaticPickupFingerprint(
              observation.dimension,
              candidate.id,
              item.name,
              item.count,
            );
            if (this.#automaticPickupSuppressed.has(targetKey)) continue;
            attemptedGearWork = true;
            const step = await this.#collectObservedDrop(
              observation,
              candidate,
              generation,
              undefined,
              explicit,
            );
            if (!step.confirmed || step.observation === null) {
              uncertain = true;
              return false;
            }
            observation = step.observation;
            equipmentDropsCollected += 1;
            return true;
          }
          return false;
        };

        let equipmentUpgradesConfirmed = await equipInventoryUpgrades();
        while (
          equipmentUpgradesConfirmed &&
          equipmentChanges + equipmentDropsCollected < equipmentUpkeepStepLimit
        ) {
          const nearbyEquipmentDrops = equipmentDropCandidates(
            observation,
          ).filter((entity) => entity.distance <= equipmentSearchRange);
          if (!(await collectEquipmentDrop(nearbyEquipmentDrops))) break;
          equipmentUpgradesConfirmed = await equipInventoryUpgrades();
        }

        if (
          explicit &&
          equipmentChanges + equipmentDropsCollected <
            equipmentUpkeepStepLimit &&
          visibleEquipmentChests(observation).length === 0 &&
          this.#isCurrent(generation) &&
          !this.#isStopped()
        ) {
          swept = true;
          sweepAttempted = true;
          const sweep = await this.#executeLocalAction(
            { kind: "look_sweep" },
            "Complete one bounded look sweep before searching its received views for nearby chests.",
            generation,
            undefined,
            observation,
          );
          if (!sweep.confirmed || sweep.observation === null) {
            uncertain = true;
          } else {
            observation = sweep.observation;
            sweepChestCandidates = equipmentSweepChestCandidates(
              sweep.lookSweep,
              observation.dimension,
            );
          }
        }

        if (
          !uncertain &&
          equipmentChanges + equipmentDropsCollected < equipmentUpkeepStepLimit
        ) {
          let inspected = 0;
          while (
            inspected < equipmentChestSearchLimit &&
            this.#isCurrent(generation) &&
            !this.#isStopped() &&
            canPerformUpkeep(observation) &&
            equipmentChanges + equipmentDropsCollected <
              equipmentUpkeepStepLimit
          ) {
            const nearbyEquipmentDrops = equipmentDropCandidates(
              observation,
            ).filter((entity) => entity.distance <= equipmentSearchRange);
            if (
              nearbyEquipmentDrops.length > 0 &&
              (await collectEquipmentDrop(nearbyEquipmentDrops))
            ) {
              if (!(await equipInventoryUpgrades())) break;
              continue;
            }
            // A passive gear sweep can immediately follow a supply check.
            // Explicit requests still inspect the contents afresh.
            const block = visibleEquipmentChests(observation).find(
              (candidate) =>
                (explicit ||
                  !this.#room?.observedMissing(
                    candidate.position,
                    observation.dimension,
                    (name) => equipmentDestinationForName(name) !== undefined,
                  )) &&
                !this.#equipmentChestSuppressed.has(
                  equipmentChestFingerprint(observation.dimension, candidate),
                ),
            );
            if (block === undefined) {
              if (!explicit && !sweepAttempted) {
                const fingerprint = equipmentSearchGapFingerprint(observation);
                const cooldown = this.#equipmentSweepCooldown;
                if (
                  fingerprint !== null &&
                  (cooldown?.fingerprint !== fingerprint ||
                    cooldown.expiresAt <= Date.now())
                ) {
                  sweepAttempted = true;
                  swept = true;
                  const sweep = await this.#executeLocalAction(
                    { kind: "look_sweep" },
                    "Complete one bounded look sweep for nearby gear while equipment is missing.",
                    generation,
                    undefined,
                    observation,
                  );
                  if (!sweep.confirmed || sweep.observation === null) {
                    attemptedGearWork = true;
                    uncertain = true;
                    break;
                  }
                  observation = sweep.observation;
                  sweepChestCandidates = equipmentSweepChestCandidates(
                    sweep.lookSweep,
                    observation.dimension,
                  );
                  if (sweep.lookSweep?.complete === true)
                    automaticSweepFingerprint = fingerprint;
                  continue;
                }
              }

              const candidate = sweepChestCandidates.find((sweepCandidate) => {
                if (sweepCandidate.position.dimension !== observation.dimension)
                  return false;
                if (
                  !explicit &&
                  this.#room?.observedMissing(
                    sweepCandidate.position,
                    observation.dimension,
                    (name) => equipmentDestinationForName(name) !== undefined,
                  )
                )
                  return false;
                const key = equipmentChestFingerprint(
                  observation.dimension,
                  sweepCandidate,
                );
                return (
                  !attemptedSweepChestCandidates.has(key) &&
                  !this.#equipmentChestSuppressed.has(key)
                );
              });
              if (
                candidate === undefined ||
                sweepChestCandidateChecks >= equipmentChestSearchLimit
              )
                break;

              const candidateKey = equipmentChestFingerprint(
                observation.dimension,
                candidate,
              );
              attemptedSweepChestCandidates.add(candidateKey);
              sweepChestCandidateChecks += 1;
              const looked = await this.#executeLocalAction(
                {
                  kind: "look",
                  target: {
                    x: candidate.position.x + 0.5,
                    y: candidate.position.y + 0.5,
                    z: candidate.position.z + 0.5,
                  },
                },
                "Face a chest candidate from the current bounded sweep, then confirm it in a fresh Body view.",
                generation,
                undefined,
                observation,
              );
              if (!looked.confirmed || looked.observation === null) {
                uncertain = true;
                break;
              }
              observation = looked.observation;
              continue;
            }
            inspected += 1;
            const chestKey = equipmentChestFingerprint(
              observation.dimension,
              block,
            );
            if (
              this.#equipmentChestSuppressed.size >=
              equipmentChestSuppressionLimit
            )
              break;
            // Suppress before travel so a failed or interrupted approach is bounded.
            this.#equipmentChestSuppressed.add(chestKey);
            attemptedGearWork = true;
            const chest = await this.#withdrawFromVisibleChest(
              observation,
              block,
              generation,
              equipmentUpkeepStepLimit -
                equipmentChanges -
                equipmentDropsCollected,
              (fresh) => findChestEquipmentWithdrawal(fresh),
              (_before, after, candidate) =>
                hasMatchingInventoryItem(after, candidate.item),
            );
            if (
              chest.peerKey &&
              this.#equipmentChestSuppressed.size <
                equipmentChestSuppressionLimit
            )
              this.#equipmentChestSuppressed.add(chest.peerKey);
            observation = chest.observation;
            const withdrawn = chest.withdrawn;
            if (!chest.cleanupConfirmed) cleanupConfirmed = false;
            const chestFailed = !chest.confirmed;

            if (!cleanupConfirmed || !this.#isCurrent(generation)) break;
            if (chestFailed) {
              this.#equipmentChestSuppressed.add(chestKey);
              uncertain = true;
              break;
            }
            if (withdrawn.length === 0) {
              this.#equipmentChestSuppressed.add(chestKey);
              continue;
            }

            this.#equipmentChestSuppressed.add(chestKey);
            while (
              equipmentChanges + equipmentDropsCollected <
                equipmentUpkeepStepLimit &&
              this.#isCurrent(generation) &&
              !this.#isStopped() &&
              canPerformUpkeep(observation)
            ) {
              const upgrade = findInventoryEquipmentUpgrade(observation);
              if (upgrade === null) break;
              if (
                !withdrawn.some(
                  (candidate) =>
                    candidate.destination === upgrade.destination &&
                    sameItemQuality(candidate.item, upgrade.item),
                )
              ) {
                uncertain = true;
                break;
              }
              const candidateFingerprint = equipmentCandidateFingerprint(
                observation,
                upgrade,
              );
              if (
                this.#failedEquipmentCandidateFingerprint ===
                candidateFingerprint
              ) {
                uncertain = true;
                break;
              }
              const before = observation;
              const step = await this.#executeLocalAction(
                {
                  kind: "equip",
                  item: upgrade.item.name,
                  destination: upgrade.destination,
                },
                "Equip the observed chest item only after the chest is closed and inventory transfer was confirmed.",
                generation,
                undefined,
                before,
              );
              if (
                !step.confirmed ||
                step.observation === null ||
                !sameItemQuality(
                  step.observation.self.equipment[upgrade.destination] ?? null,
                  upgrade.item,
                ) ||
                !canContinuePlan(before, step.observation, undefined)
              ) {
                this.#failedEquipmentCandidateFingerprint =
                  equipmentCandidateFingerprint(
                    step.observation ?? before,
                    upgrade,
                  );
                uncertain = true;
                break;
              }
              observation = step.observation;
              this.#failedEquipmentCandidateFingerprint = undefined;
              confirmedItems.push(upgrade.item.name);
              equipmentChanges += 1;
            }
            if (uncertain) break;
          }
        }

        if (
          !uncertain &&
          equipmentChanges + equipmentDropsCollected <
            equipmentUpkeepStepLimit &&
          !visibleEquipmentChests(observation).some(
            (block) =>
              (explicit ||
                !this.#room?.observedMissing(
                  block.position,
                  observation.dimension,
                  (name) => equipmentDestinationForName(name) !== undefined,
                )) &&
              !this.#equipmentChestSuppressed.has(
                equipmentChestFingerprint(observation.dimension, block),
              ),
          )
        ) {
          const distantEquipmentDrops = equipmentDropCandidates(
            observation,
          ).filter((entity) => entity.distance > equipmentSearchRange);
          if (await collectEquipmentDrop(distantEquipmentDrops))
            await equipInventoryUpgrades();
        }

        if (
          automaticSweepFingerprint !== undefined &&
          equipmentSearchGapFingerprint(observation) ===
            automaticSweepFingerprint
        )
          this.#equipmentSweepCooldown = {
            fingerprint: automaticSweepFingerprint,
            expiresAt: Date.now() + equipmentSweepMissCooldownMs,
          };
      }
    } catch (error) {
      this.#logError(error, "Equipment upkeep failed");
      uncertain = true;
    }

    if (explicit && this.#isCurrent(generation) && !this.#isStopped()) {
      if (!cleanupConfirmed) {
        await this.#speakControlMessage(
          "画面を閉じたことを観測で確認できなかったので、装備更新の成功は報告できないよ。",
        );
      } else if (uncertain) {
        await this.#speakControlMessage(
          "装備の変更を最後まで観測で確認できなかったので、成功とは言えないよ。",
        );
      } else if (confirmedItems.length > 0) {
        await this.#speakControlMessage(
          `装備を更新したよ: ${confirmedItems.join(", ")}`,
        );
      } else {
        await this.#speakControlMessage(
          "今回受け取った可視範囲では、今の装備を改善する品を確認できなかったよ。",
        );
      }
    }

    if (swept && confirmedItems.length === 0 && !uncertain)
      attemptedGearWork = false;
    const handled = explicit || attemptedGearWork || confirmedItems.length > 0;
    if (
      scheduleWake &&
      handled &&
      this.#isCurrent(generation) &&
      !this.#isStopped()
    )
      this.#setWakeTimer(this.#minWaitMs, {
        reason: "equipment upkeep completed; wait for a fresh observation",
      });
    return handled;
  }

  async #executeLocalAction(
    operationInput: PlayerOperation,
    expectedOutcome: string,
    generation: number,
    purpose = "Perform one deterministic food or equipment upkeep step from fresh Body observations.",
    beforeObservation?: PlayerBodyObservation,
    checks?: FieldActionChecks,
    origin?: number,
  ): Promise<EquipmentStepResult> {
    if (!this.#isBodyDispatchAllowed(generation))
      return { observation: null, confirmed: false };
    const operation = playerOperationSchema.parse(operationInput);
    if (operation.kind === "follow_owner")
      return { observation: null, confirmed: false };
    const snapshot = this.#store.snapshot();
    if (snapshot.activeOperation !== null)
      return { observation: null, confirmed: false };
    const plan = { purpose, steps: [{ operation, expectedOutcome }] };
    try {
      this.#store.save({ plan });
    } catch (error) {
      this.#logError(error, "Local action plan could not be saved");
      return { observation: null, confirmed: false };
    }
    const decision: CompanionDecision = {
      speech: null,
      goal: snapshot.goal,
      plan,
      memoryUpdates: [],
      relationshipSummary: null,
      waitMs: this.#minWaitMs,
      knowledgeQuery: null,
    };
    const local = this.#recorder?.event(
      "実行系",
      "操作選択",
      { purpose, operation, expectedOutcome },
      origin,
    );
    if (local) this.#recorder?.link(decision, local);
    const preserveWakeTimer =
      this.#maintenanceActionInFlight || !!checks?.closeInspection;
    this.#clearTimers(preserveWakeTimer);
    const result: {
      observation: PlayerBodyObservation | null;
      bodyResult?: PlayerOperationResult | undefined;
    } = {
      observation: null,
    };
    try {
      await this.#executePlan(
        decision,
        generation,
        (fresh, bodyResult) => {
          result.observation = fresh;
          result.bodyResult = bodyResult;
        },
        false,
        undefined,
        beforeObservation,
        checks,
      );
    } catch (error) {
      this.#logError(error, "Local action step failed");
    } finally {
      this.#clearTimers(preserveWakeTimer);
    }
    return {
      observation: result.observation,
      // #executePlan invokes this callback only after a successful Body
      // outcome, same-life check, and fresh observation.
      confirmed:
        result.observation !== null &&
        this.#isCurrent(generation) &&
        !this.#isStopped(),
      ...(result.bodyResult?.lookSweep === undefined
        ? {}
        : { lookSweep: result.bodyResult.lookSweep }),
    };
  }

  async #releaseInspection(opened: PlayerBodyObservation, generation: number) {
    if (!this.#isBodyDispatchAllowed(generation)) return;
    // One retry covers a rejected close. The first request may have
    // succeeded without confirmation, so re-observe before each dispatch.
    for (let attempt = 0; attempt < 2; attempt++) {
      let fresh: PlayerBodyObservation;
      try {
        fresh = await this.#body.observe({ ownerPositionException: true });
      } catch (error) {
        this.#logError(error, "Inspection window state could not be observed");
        if (!this.#isBodyDispatchAllowed(generation)) return;
        continue;
      }
      if (!this.#isBodyDispatchAllowed(generation)) return;
      const state = this.#store.snapshot();
      const window = fresh.window;
      if (
        state.plan ||
        state.activeOperation ||
        state.goal?.source === "owner" ||
        this.#pendingWake?.ownerMessage !== undefined ||
        this.#runnablePendingOwnerRequest() ||
        (this.#room && this.#room.mode !== "auto") ||
        fresh.dimension !== opened.dimension ||
        !canPerformUpkeep(fresh) ||
        !isChestEquipmentWindow(window) ||
        window.selectedItem !== null ||
        !sameEquipmentChestWindow(opened.window, window)
      )
        return;
      const closed = await this.#executeLocalAction(
        { kind: "window_close" },
        "Verify the autonomous inspection window has closed.",
        generation,
        "Release the inspected chest before resuming daily tasks.",
        fresh,
        { closeInspection: { id: window.id, type: window.type } },
      );
      if (closed.confirmed || !this.#isBodyDispatchAllowed(generation)) return;
    }
  }

  async #closeEquipmentWindow(
    generation: number,
  ): Promise<EquipmentStepResult> {
    let observation: PlayerBodyObservation;
    try {
      observation = await this.#body.observe({
        ownerPositionException: true,
      });
    } catch (error) {
      this.#logError(error, "Equipment window state could not be observed");
      return { observation: null, confirmed: false };
    }
    if (observation.window === null) return { observation, confirmed: true };
    if (this.#isCurrent(generation) && !this.#isStopped()) {
      const closed = await this.#executeLocalAction(
        { kind: "window_close" },
        "Close the chest after equipment inspection and verify the window is gone.",
        generation,
        undefined,
        observation,
      );
      if (closed.confirmed && closed.observation?.window === null)
        return closed;
    }
    return this.#forceCloseEquipmentWindow(generation);
  }

  async #forceCloseEquipmentWindow(
    generation: number,
  ): Promise<EquipmentStepResult> {
    if (!this.#isBodyDispatchAllowed(generation))
      return { observation: null, confirmed: false };

    let observation: PlayerBodyObservation;
    try {
      observation = await this.#body.observe({
        ownerPositionException: true,
      });
    } catch (error) {
      if (this.#isBodyDispatchAllowed(generation))
        this.#logError(error, "Equipment cleanup observation failed");
      return { observation: null, confirmed: false };
    }
    if (!this.#isBodyDispatchAllowed(generation))
      return { observation: null, confirmed: false };
    if (observation.window === null) return { observation, confirmed: true };
    return this.#executeLocalAction(
      { kind: "window_close" },
      "Close the equipment window after inspection and verify it is gone.",
      generation,
      "Close the equipment window after inspection and record the cleanup Body result.",
      observation,
    );
  }

  async #followOwner(generation: number): Promise<void> {
    if (this.#outcomePersistenceBlocked) return;
    const existing = this.#store.snapshot();
    if (existing.activeOperation !== null) return;
    let preActionObservation: PlayerBodyObservation;
    try {
      preActionObservation = await this.#body.observe({
        ownerPositionException: true,
      });
    } catch (error) {
      if (this.#isCurrent(generation) && !this.#isStopped())
        this.#logError(error, "Owner-follow pre-action observation failed");
      return;
    }
    if (!this.#isCurrent(generation) || this.#isStopped()) return;
    const operation = playerOperationSchema.parse({ kind: "follow_owner" });
    if (
      this.#room &&
      !this.#room.permits(operation, preActionObservation.dimension)
    ) {
      this.#ownerFollowRequested = false;
      return;
    }
    const operationId = randomUUID();
    const expectedOutcome =
      "The configured owner remains nearby until following is interrupted.";
    const purpose = "明示された指示に従ってオーナーの近くまで移動する。";
    const startedAt = new Date().toISOString();
    const activeOperation = {
      operationId,
      operation,
      expectedOutcome,
      purpose,
      preActionObservation: bodyObservationEvidence(preActionObservation),
      bodyStartedAt: startedAt,
    } as const;

    try {
      this.#store.save({
        goal: {
          title: "オーナーに追従する",
          successCondition: "オーナーの近くを保つ。",
          source: "owner",
        },
        plan: {
          purpose,
          steps: [{ operation, expectedOutcome }],
        },
        waitUntil: null,
        activeOperation,
      });
    } catch (error) {
      this.#outcomePersistenceBlocked = true;
      this.#ownerFollowRequested = false;
      if (!this.#isStopped())
        this.#logError(error, "Owner-follow state could not be saved");
      return;
    }
    if (!this.#isCurrent(generation) || this.#isStopped()) return;

    const following = this.#recorder?.event("操作", "追従", {
      ...activeOperation,
      operationId: undefined,
    });
    const controller = new AbortController();
    const room = this.#room;
    const promise = Promise.resolve().then(() =>
      room?.mode === "auto"
        ? this.#body.execute(operation, controller.signal, false, {
            terrain: () =>
              this.#isBodyDispatchAllowed(generation) &&
              room.permits(operation, preActionObservation.dimension)
                ? room.navigation(preActionObservation.dimension)
                : undefined,
          })
        : this.#body.execute(operation, controller.signal),
    );
    const run: ActiveBodyRun = {
      goal: this.#store.snapshot().goal,
      operationId,
      operation,
      startedAt,
      controller,
      promise,
    };
    this.#activeBody = run;

    let result: PlayerOperationResult;
    let evidenceSource: CompanionOutcomeEvidenceSource = "body_result";
    try {
      result = await promise;
    } catch {
      result = failedBodyResult(operation, operationId);
      evidenceSource = "runtime_exception";
    } finally {
      if (this.#activeBody === run) this.#activeBody = undefined;
    }

    let updated: CompanionSnapshot;
    try {
      this.#recorder?.result(
        operation.kind,
        result.status,
        {
          status: result.status,
          after: result.after ? bodyObservationEvidence(result.after) : null,
        },
        following,
      );
      updated = this.#store.recordOutcome(
        outcomeFromResult(
          result,
          operation,
          operationId,
          expectedOutcome,
          purpose,
          evidenceSource,
          activeOperation.preActionObservation,
        ),
        result,
      );
      if (operation.kind === "collect_item")
        this.#notePickupRisk(updated.lastOutcome);
    } catch (error) {
      this.#outcomePersistenceBlocked = true;
      if (this.#isCurrent(generation)) this.#ownerFollowRequested = false;
      this.#logError(error, "Body outcome could not be persisted");
      return;
    }
    if (this.#isCurrent(generation)) this.#ownerFollowRequested = false;
    if (
      !this.#isCurrent(generation) ||
      updated.stopped ||
      this.#runtimeStopLatched
    )
      return;
    this.#store.save({ goal: null });
  }

  async #executePlan(
    decision: CompanionDecision,
    generation: number,
    onPlanConfirmed?: (
      observation: PlayerBodyObservation,
      result: PlayerOperationResult,
      operationId: string,
    ) => void | Promise<void>,
    damageReflex = false,
    onPlanNotConfirmed?: () => void | Promise<void>,
    initialObservation?: PlayerBodyObservation,
    checks?: FieldActionChecks,
    inspection?: { opened?: PlayerBodyObservation },
    planGoal: CompanionSnapshot["goal"] = null,
  ): Promise<void> {
    if (this.#outcomePersistenceBlocked) return;
    // Inspection cleanup owns its bounded retry. Do not replace the agent's
    // scheduled wake or change its backoff when a close goes unconfirmed.
    const scheduleRetry = (wake: PendingWake) => {
      if (!checks?.closeInspection) this.#scheduleRetry(wake);
    };
    const plannedSteps = decision.plan?.steps ?? [];
    let trace = this.#recorder?.id(decision);
    const reportPlanNotConfirmed = async (): Promise<void> => {
      this.#recorder?.event(
        "照合",
        "計画未確認",
        { plan: decision.plan },
        trace,
      );
      if (this.#isCurrent(generation) && !this.#isStopped())
        await onPlanNotConfirmed?.();
    };
    let beforeObservation = initialObservation;
    for (const plannedStep of plannedSteps) {
      if (!this.#isCurrent(generation) || this.#isStopped()) return;
      const snapshot = this.#store.snapshot();
      if (snapshot.activeOperation !== null) return;
      const step = snapshot.plan?.steps[0];
      if (
        step === undefined ||
        !sameOperation(step.operation, plannedStep.operation) ||
        step.expectedOutcome !== plannedStep.expectedOutcome
      ) {
        await reportPlanNotConfirmed();
        if (!checks?.closeInspection)
          this.#requestReplan(
            "persisted plan no longer matches next action",
            generation,
          );
        return;
      }
      const operation = playerOperationSchema.parse(step.operation);
      if (operation.kind === "follow_owner") {
        await reportPlanNotConfirmed();
        if (!checks?.closeInspection)
          this.#requestReplan(
            "Agent cannot issue the internal owner-follow operation",
            generation,
          );
        return;
      }
      if (beforeObservation === undefined) {
        try {
          beforeObservation = await this.#body.observe({
            ownerPositionException: true,
          });
        } catch (error) {
          this.#logError(error, "Pre-action Body observation failed");
          await reportPlanNotConfirmed();
          scheduleRetry({ reason: "pre-action observation failed" });
          return;
        }
      }
      if (!this.#isCurrent(generation) || this.#isStopped()) return;
      const latest = this.#store.snapshot();
      const latestStep = latest.plan?.steps[0];
      if (
        latest.activeOperation !== null ||
        latestStep === undefined ||
        !sameOperation(latestStep.operation, operation) ||
        latestStep.expectedOutcome !== step.expectedOutcome
      ) {
        await reportPlanNotConfirmed();
        if (!checks?.closeInspection)
          this.#requestReplan(
            "persisted plan changed before operation dispatch",
            generation,
          );
        return;
      }
      if (
        this.#room &&
        !this.#room.permits(operation, beforeObservation.dimension)
      ) {
        this.#store.save({ plan: null });
        await reportPlanNotConfirmed();
        return;
      }
      const startedAt = new Date().toISOString();
      const operationId = randomUUID();
      const activeOperation = {
        operationId,
        operation,
        expectedOutcome: step.expectedOutcome,
        purpose: latest.plan?.purpose ?? null,
        preActionObservation: bodyObservationEvidence(beforeObservation),
        bodyStartedAt: startedAt,
      } as const;
      try {
        this.#store.save({ activeOperation });
      } catch (error) {
        // A save may throw after committing. Never dispatch or retry until
        // reopen/stop resolves the durable active marker.
        this.#outcomePersistenceBlocked = true;
        this.#logError(error, "Body operation marker could not be persisted");
        await reportPlanNotConfirmed();
        return;
      }
      trace = this.#recorder?.event(
        "操作",
        operation.kind,
        { ...activeOperation, operationId: undefined },
        trace,
      );
      const controller = new AbortController();
      const room = this.#room;
      const dimension = beforeObservation.dimension;
      const travel =
        room?.mode === "auto" &&
        (operation.kind === "move_to" ||
          operation.kind === "move_relative" ||
          operation.kind === "collect_item")
          ? {
              ...checks,
              terrain: () =>
                this.#isBodyDispatchAllowed(generation) &&
                room.permits(operation, dimension)
                  ? room.navigation(dimension)
                  : undefined,
              ...(!damageReflex &&
                operation.kind !== "move_relative" && {
                  securePassage: (position: BodyBlockCoordinates) =>
                    this.#isBodyDispatchAllowed(generation) &&
                    room.mode === "auto" &&
                    (operation.kind !== "collect_item" ||
                      room.permits(operation, dimension)) &&
                    room.permits(
                      { kind: "use", target: { kind: "block", position } },
                      dimension,
                    ),
                }),
            }
          : undefined;
      const run: ActiveBodyRun = {
        goal: planGoal,
        targetName:
          this.#recorder && observedTarget(operation, beforeObservation),
        operationId,
        operation,
        startedAt,
        controller,
        promise: travel
          ? this.#body.execute(
              operation,
              controller.signal,
              !!room?.active || this.#store.work()?.status === "active",
              travel,
            )
          : (checks?.escapeGap ||
                checks?.escapeSprint ||
                checks?.clearBurial ||
                checks?.watchMeal ||
                checks?.sameContact ||
                checks?.replaceLava ||
                checks?.closeDoor ||
                checks?.closeInspection ||
                this.#room?.active ||
                this.#store.work()?.status === "active") &&
              !damageReflex
            ? checks
              ? this.#body.execute(operation, controller.signal, true, checks)
              : this.#body.execute(operation, controller.signal, true)
            : this.#body.execute(operation, controller.signal),
      };
      this.#activeBody = run;
      let result: PlayerOperationResult;
      let evidenceSource: CompanionOutcomeEvidenceSource = "body_result";
      try {
        result = await run.promise;
      } catch {
        result = failedBodyResult(operation, operationId);
        evidenceSource = "runtime_exception";
      } finally {
        if (this.#activeBody === run) this.#activeBody = undefined;
      }
      let outcome = outcomeFromResult(
        result,
        step.operation,
        operationId,
        step.expectedOutcome,
        activeOperation.purpose,
        evidenceSource,
        activeOperation.preActionObservation,
      );
      const waterTrigger = this.#waterRecoveryTrigger;
      const interruptedCollection =
        operation.kind === "collect_item" &&
        waterTrigger?.interruptedOperationId === operationId;
      const waterRecoveryControl =
        damageReflex &&
        this.#waterRecoveryAttempted &&
        operation.kind === "control" &&
        operation.controls.jump === true &&
        sameOperation(result.operation, operation);
      if (interruptedCollection) {
        outcome = {
          ...outcome,
          summary: `water_recovery:acquisition_interrupted; trigger=inWater:true,oxygen:${waterTrigger.oxygen}; requested collection remains unmet.`,
        };
      } else if (waterRecoveryControl && waterTrigger !== undefined) {
        const category = classifyWaterRecoveryResult(result);
        outcome = {
          ...outcome,
          status:
            result.status === "interrupted" ? result.status : "unverified",
          summary: waterRecoverySummary(category, waterTrigger.oxygen),
        };
      }
      let updated: CompanionSnapshot;
      try {
        updated = this.#store.recordOutcome(outcome, result);
        this.#notePickupRisk(outcome);
        trace = this.#recorder?.result(
          operation.kind,
          outcome.status,
          {
            ...outcome,
            operationId: undefined,
            interrupted: controller.signal.aborted,
            inventoryBefore: result.before?.self.inventory.map((i) => [
              i.name,
              i.count,
            ]),
            inventoryAfter: result.after?.self.inventory.map((i) => [
              i.name,
              i.count,
            ]),
          },
          trace,
          this.#room?.dailyTask,
        );
      } catch (error) {
        // recordOutcome may report failure after its transaction committed.
        // Do not retry the current plan until stop/restart resolves that state.
        this.#outcomePersistenceBlocked = true;
        this.#logError(error, "Body outcome could not be persisted");
        await reportPlanNotConfirmed();
        return;
      }
      if (waterRecoveryControl && this.#waterRecoveryTrigger === waterTrigger)
        this.#waterRecoveryTrigger = undefined;
      if (
        !this.#isCurrent(generation) ||
        updated.stopped ||
        this.#runtimeStopLatched
      )
        return;
      this.#rememberChestObservations(result);
      const opened = this.#rememberChestContents(operation, result);
      if (inspection) {
        if (
          opened &&
          result.before?.window === null &&
          outcome.status === "successful"
        )
          inspection.opened = opened;
        else if (
          result.sameLife !== true ||
          operation.kind === "window_close" ||
          operation.kind === "open_window"
        )
          delete inspection.opened;
      }
      this.#rememberBedObservations(result);
      this.#rememberHomePoiScan(operation, result, generation);
      if (updated.activeOperation !== null) {
        await reportPlanNotConfirmed();
        scheduleRetry({
          reason: "Body outcome did not match the persisted active operation",
        });
        return;
      }
      if (outcome.status !== "successful") {
        await reportPlanNotConfirmed();
        scheduleRetry({ reason: "Body outcome was not confirmed" });
        return;
      }

      let freshObservation: PlayerBodyObservation;
      try {
        freshObservation = await this.#body.observe({
          ownerPositionException: true,
          ...(this.#store.work()?.status === "active"
            ? { closeRange: true }
            : {}),
        });
      } catch (error) {
        this.#logError(error, "Fresh Body observation failed");
        await reportPlanNotConfirmed();
        scheduleRetry({
          reason: "fresh observation after Body action failed",
        });
        return;
      }
      if (!this.#isCurrent(generation) || this.#isStopped()) return;
      this.#refreshWaterRecoveryLatch(freshObservation);
      this.#rememberVisibleBeds(freshObservation);
      const nextStep = updated.plan?.steps[0];
      const damageReflexAttackTargetId =
        damageReflex &&
        updated.plan?.purpose === damageReflexPlanPurpose &&
        operation.kind === "equip" &&
        operation.destination === "hand" &&
        updated.plan.steps.length === 1 &&
        nextStep?.operation.kind === "attack"
          ? nextStep.operation.entityId
          : undefined;
      const canContinue =
        result.after !== null &&
        (damageReflexAttackTargetId !== undefined
          ? canContinueDamageReflexRetaliation(
              result.after,
              freshObservation,
              damageReflexAttackTargetId,
              this.#ownerUsername,
            )
          : canContinuePlan(
              result.after,
              freshObservation,
              nextStep?.operation,
            ));
      this.#recorder?.event(
        "照合",
        operation.kind +
          (canContinue && result.sameLife === true
            ? " · 再観測"
            : " · 状態変化"),
        {
          fresh: bodyObservationEvidence(freshObservation),
          sameLife: result.sameLife,
          canContinue,
          next: nextStep,
        },
        trace,
      );
      if (result.after === null || result.sameLife !== true || !canContinue) {
        this.#store.save({ plan: null });
        await reportPlanNotConfirmed();
        scheduleRetry({
          reason: "Body result or next-step prerequisites changed",
        });
        return;
      }
      if (
        operation.kind === "dig" ||
        operation.kind === "place" ||
        operation.kind === "craft"
      )
        this.#agent.recordProgress?.();
      const next = updated.plan?.steps[0];
      if (next === undefined) {
        // A waypoint alone says nothing about meeting a moving player.
        // Recheck after the await so a replacement request wins.
        if (
          operation.kind === "move_to" &&
          planGoal &&
          sameGoal(updated.goal, planGoal) &&
          !result.recoveryRequired &&
          Date.parse(freshObservation.observedAt) >=
            Date.parse(result.after.observedAt) &&
          reachedOwner(planGoal, freshObservation, this.#ownerUsername)
        ) {
          const live = this.#store.snapshot();
          if (
            !live.stopped &&
            !live.plan &&
            !live.activeOperation &&
            live.lastOutcome?.operationId === operationId &&
            sameGoal(live.goal, planGoal)
          )
            this.#store.save({ goal: null });
        }
        if (damageReflex && onPlanConfirmed) {
          // A plan-complete timer during a guarded contact would cancel
          // the next observation and restart work while danger persists.
          await onPlanConfirmed(freshObservation, result, operationId);
          return;
        }
        if (!this.#maintenanceActionInFlight && !checks?.closeInspection)
          this.#setWakeTimer(this.#waitFromSnapshot(updated), {
            reason: "current companion plan completed with observed outcomes",
          });
        await onPlanConfirmed?.(freshObservation, result, operationId);
        return;
      }
      beforeObservation = freshObservation;
    }
  }

  #onBodyEvent(event: PlayerBodyEvent): void {
    if (this.#disposed) return;
    if (event.type === "passive_pickup") {
      if (
        this.#started &&
        this.#room &&
        !this.#isStopped() &&
        !this.#awaitingLife &&
        !this.#awaitingConnection
      )
        this.#room.notePassivePickup(event);
      return;
    }
    if (
      event.type === "bot_death" &&
      this.#spawnMove &&
      Date.now() - this.#escapingSince < 4000
    ) {
      this.#fatalExit = { ...this.#spawnMove, until: Date.now() + 30000 };
    }
    if (event.type === "disconnected") this.#fatalExit = undefined;
    if (
      event.type === "bot_death" ||
      event.type === "bot_respawn" ||
      event.type === "disconnected" ||
      event.type === "reconnected"
    ) {
      this.#defense = new FieldDefense();
      this.#returnTrail = new ReturnTrail();
    }
    if (
      event.type === "bot_death" ||
      event.type === "bot_death_cause_updated" ||
      event.type === "bot_respawn"
    ) {
      try {
        this.#store.recordObservedLifeEvent(event);
        this.#recorder?.event(
          "世界",
          event.type === "bot_respawn" ? "再出現" : "死亡",
          {},
        );
        if (event.type !== "bot_death_cause_updated")
          this.#room?.life(
            event.type === "bot_respawn" ? "再出現" : "死亡",
            event.type === "bot_death",
            event.type === "bot_death"
              ? this.#body.deathContext?.(event.at)
              : undefined,
          );
      } catch (error) {
        this.#logError(error, "Observed life event could not be persisted");
        return;
      }
    }
    if (!this.#started) {
      if (event.type === "bot_respawn") this.#respawnAt = Date.now();
      return;
    }
    if (this.#expedition || this.#awaitingLife || this.#awaitingConnection) {
      // Record deaths even while the expedition owns the body. A respawn
      // can precede its async cleanup, or arrive after it has settled.
      if (event.type === "bot_death") this.#awaitingLife = true;
      if (event.type === "disconnected") this.#awaitingConnection = true;
      if (event.type === "bot_respawn" || event.type === "reconnected") {
        if (event.type === "reconnected") this.#awaitingConnection = false;
        if (this.#awaitingLife) this.#respawnAt = Date.now();
        this.#awaitingLife = false;
      }
      if (this.#awaitingLife || this.#awaitingConnection)
        this.#expedition?.abort();
      else if (!this.#expedition) this.#startDailyLife();
      return;
    }
    if (this.#isStopped()) return;
    if (
      (event.type === "bot_death" ||
        event.type === "bot_death_cause_updated") &&
      /\.(?:trident|arrow)(?:\.|$)/u.test(event.cause?.causeKey ?? "")
    )
      this.#projectileUntil = Date.now() + 18000;
    if (
      event.type === "bot_respawn" &&
      this.#body.worksite &&
      (!this.#room || this.#room.mode === "auto")
    ) {
      this.#lavaBurnUntil = 0;
      this.#sealAfter = 0;
      this.#coverAfter = 0;
      this.#freshDigUntil = 0;
      this.#pursuit = undefined;
      this.#recentMelee = undefined;
      this.#respawnAt = Date.now();
      this.#escapeUntil = 0;
      this.#blastExitUntil = 0;
      this.#blastOrigin = undefined;
      this.#lastRetreat = undefined;
      this.#retreatTrail = [];
      this.#lastWound = 0;
      this.#spawnPursuit = false;
      this.#failedExits = [];
      if (!this.#pendingWake?.ownerMessage)
        this.#fireWake({ reason: "Observe new life immediately for threats" });
      return;
    }
    if (event.type === "bot_damaged") {
      // The damage wake owns the entire walk, which can outlast the
      // initial knockback grace. A later hit needs a new observation.
      const now = Date.now();
      const run = this.#activeBody;
      const exit =
        this.#escapingSince > 0 &&
        run?.operation.kind === "move_to" &&
        !run.controller.signal.aborted
          ? run.operation.position
          : undefined;
      if (
        (this.#escapingSince > 0 && now - this.#escapingSince < 1800) ||
        this.#waterRecoveryActive ||
        this.#activeBody?.operation.kind === "attack" ||
        (this.#damageReflexPending && !exit) ||
        this.#pendingWake?.ownerMessage !== undefined ||
        this.#pendingWake?.mode === "follow_owner" ||
        this.#isStopped()
      )
        return;
      if (exit) {
        // Superseding the current wake skips its ordinary failure handler.
        this.#failedExits = [...this.#failedExits.slice(-2), exit];
        this.#escapeUntil = now + escapeDuration;
      }
      this.#damagedCollectionCandidate = undefined;
      if (this.#activeOwnerReplyGeneration === this.#generation) {
        this.#ownerReplyInterruptedByDamage = true;
        if (this.#activeOwnerReplySequence !== undefined)
          this.#recordReplyInterruption(
            this.#activeOwnerReplySequence,
            "damage_response",
          );
      }
      try {
        const snapshot = this.#store.snapshot();
        const activeBody = this.#activeBody;
        if (activeBody?.operation.kind === "collect_item")
          this.#damagedCollectionCandidate = {
            operationId: activeBody.operationId,
            entityId: activeBody.operation.entityId,
          };
        this.#damageReflexContext = {
          interruptedMeal:
            activeBody?.operation.kind === "consume" &&
            !activeBody.controller.signal.aborted,
          goalTitle: snapshot.goal?.title ?? null,
          goalSuccessCondition: snapshot.goal?.successCondition ?? null,
          planPurpose: snapshot.plan?.purpose ?? null,
        };
      } catch {
        this.#damageReflexContext = undefined;
      }
      this.#damageReflexPending = true;
      this.#fireWake({
        reason: "damage received; react from a fresh Body observation",
        mode: "damage_reflex",
      });
      return;
    }
    if (
      event.type === "state_changed" &&
      event.reason === "vitals" &&
      this.#activeBody?.operation.kind === "collect_item"
    ) {
      void this.#inspectWaterRecoveryDuringCollection(this.#activeBody);
      return;
    }
    if (event.type === "bot_death") {
      this.#waterRecoveryLifeEpoch += 1;
      this.#waterRecoveryDryCandidate = undefined;
    }
    if (
      event.type === "bot_death" ||
      event.type === "bot_death_cause_updated"
    ) {
      this.#equipmentSweepCooldown = undefined;
      this.#fireWake({ reason: `urgent Body event: ${event.type}` });
      return;
    }
    if (event.type === "disconnected") {
      this.#waterRecoveryDryCandidate = undefined;
      this.#equipmentSweepCooldown = undefined;
      if (this.#activeBody?.operation.kind === "follow_owner") {
        this.#ownerFollowRequested = false;
        this.#activeBody.controller.abort(
          new Error("Minecraft disconnected during owner follow"),
        );
        return;
      }
      this.#fireWake({ reason: "Body disconnected; recheck after reconnect" });
      return;
    }
    if (event.type === "reconnected") {
      this.#equipmentSweepCooldown = undefined;
      this.#fireWake({ reason: "Body reconnected; observe before acting" });
      return;
    }
    if (
      event.type !== "state_changed" ||
      event.reason === "time" ||
      this.#activeBody !== undefined ||
      this.#worldChangeTimer !== undefined
    )
      return;
    if (this.#activeDecision !== undefined) {
      this.#worldChangedDuringDecision = true;
      return;
    }
    this.#worldChangeTimer = setTimeout(() => {
      this.#worldChangeTimer = undefined;
      this.#fireWake({ reason: `world changed: ${event.reason}` });
    }, worldChangeCoalesceMs);
    this.#worldChangeTimer.unref();
  }

  async #inspectWaterRecoveryDuringCollection(
    run: ActiveBodyRun,
  ): Promise<void> {
    const now = Date.now();
    const ownerWakePending = (): boolean =>
      this.#pendingOwnerRequest !== undefined ||
      this.#pendingWake?.ownerMessage !== undefined ||
      this.#pendingWake?.mode === "follow_owner" ||
      this.#pendingWake?.mode === "equipment_upkeep" ||
      this.#ownerFollowRequested;
    if (
      run.operation.kind !== "collect_item" ||
      this.#waterRiskObservationInFlight ||
      now - this.#lastWaterRiskObservedAt < waterRiskObservationCooldownMs ||
      this.#waterRecoveryActive ||
      this.#waterRecoveryAttempted ||
      this.#damageReflexPending ||
      ownerWakePending() ||
      this.#isStopped()
    )
      return;

    this.#lastWaterRiskObservedAt = now;
    this.#waterRiskObservationInFlight = true;
    const generation = this.#generation;
    try {
      const observation = await this.#body.observe({
        ownerPositionException: true,
      });
      if (
        !this.#isCurrent(generation) ||
        this.#activeBody !== run ||
        this.#isStopped()
      )
        return;
      if (ownerWakePending()) return;
      const snapshot = this.#store.snapshot();
      this.#refreshWaterRecoveryLatch(observation);
      const oxygen = observation.self.oxygen;
      if (observation.self.inWater !== true || oxygen === null || oxygen > 5)
        return;

      this.#waterRecoveryTrigger = {
        oxygen,
        interruptedOperationId: run.operationId,
      };
      this.#waterRecoveryTargetBlock = {
        entityId: run.operation.entityId,
        dimension: observation.dimension,
      };
      this.#damageReflexContext = {
        goalTitle: snapshot.goal?.title ?? null,
        goalSuccessCondition: snapshot.goal?.successCondition ?? null,
        planPurpose: snapshot.plan?.purpose ?? null,
      };
      this.#damagedCollectionCandidate = undefined;
      if (this.#activeOwnerReplyGeneration === generation) {
        this.#ownerReplyInterruptedByDamage = true;
        if (this.#activeOwnerReplySequence !== undefined)
          this.#recordReplyInterruption(
            this.#activeOwnerReplySequence,
            "damage_response",
          );
      }
      this.#damageReflexPending = true;
      this.#fireWake({
        reason:
          "known low oxygen in water interrupted item collection; recover from fresh Body observation",
        mode: "damage_reflex",
      });
    } catch {
      // Unknown observations never interrupt an active collection.
    } finally {
      this.#waterRiskObservationInFlight = false;
    }
  }

  #requestReplan(reason: string, generation: number): void {
    if (!this.#isCurrent(generation)) return;
    this.#store.save({ plan: null });
    this.#scheduleRetry({ reason });
  }

  // Protect the interrupted project during a single, bounded contact.
  // Never persist an unattended sequence or switch targets on a follow-up.
  async #guardInterruptedWork(
    decision: CompanionDecision,
    generation: number,
    signal: AbortSignal,
    view: PlayerBodyObservation,
    initial: PlayerOperationResult,
  ) {
    const operation = initial.operation;
    if (
      operation.kind !== "attack" ||
      !this.#body.hasRepeatedDamageFrom?.(operation.entityId) ||
      this.#store.work()?.status !== "active"
    )
      return;
    const plan = {
      purpose: damageReflexPlanPurpose,
      steps: [
        {
          operation,
          expectedOutcome:
            "Confirm the continued contact with the same nearby hostile.",
        },
      ],
    };
    let last = initial;
    for (let n = 0; n < 10; n++) {
      if (
        !view.perception.nearbyHostiles?.entities.some(
          (e) => e.id === operation.entityId && (e.health ?? 0) > 0,
        ) ||
        last.observedEffect?.type !== "entity_hit" ||
        outmatched(view, visibleThreats(view, this.#ownerUsername)) ||
        last.observedEffect.entityId !== operation.entityId ||
        !canContinueDamageReflexRetaliation(
          view,
          view,
          operation.entityId,
          this.#ownerUsername,
          5,
        )
      )
        break;
      // Avoid sending another input during the previous damage cooldown.
      const since = Date.now() - Date.parse(last.startedAt);
      if (!Number.isFinite(since) || since < 0 || since > 1200) break;
      await delay(Math.max(0, 600 - since), undefined, { signal });
      if (!this.#isBodyDispatchAllowed(generation)) return;
      let fresh: PlayerBodyObservation;
      for (let check = 0; ; check++) {
        fresh = await this.#body.observe({ closeRange: true });
        if (
          !this.#isBodyDispatchAllowed(generation) ||
          signal.aborted ||
          this.#store.work()?.status !== "active" ||
          this.#store.snapshot().plan !== null ||
          Date.now() - Date.parse(last.startedAt) > 1400 ||
          outmatched(fresh, visibleThreats(fresh, this.#ownerUsername)) ||
          !fresh.perception.nearbyHostiles?.entities.some(
            (e) => e.id === operation.entityId && (e.health ?? 0) > 0,
          ) ||
          !canContinueDamageReflexRetaliation(
            view,
            fresh,
            operation.entityId,
            this.#ownerUsername,
            5,
          ) ||
          fresh.window ||
          !fresh.self.health
        )
          return;
        // Knockback can briefly move the same mob out of reach. Wait in
        // place only while it remains observable. Do not give chase.
        if (
          canContinueDamageReflexRetaliation(
            view,
            fresh,
            operation.entityId,
            this.#ownerUsername,
            2.85,
          )
        )
          break;
        if (check >= 7) return;
        await delay(100, undefined, { signal });
      }
      this.#store.save({ plan });
      const next: { result?: PlayerOperationResult } = {};
      await this.#executePlan(
        { ...decision, plan },
        generation,
        (after, result) => {
          view = after;
          next.result = result;
        },
        true,
        undefined,
        fresh,
      );
      if (!next.result) return;
      last = next.result;
    }
  }

  #damageReflexDecision(
    snapshot: CompanionSnapshot,
    observation: PlayerBodyObservation,
  ): CompanionDecision {
    const oxygen = observation.self.oxygen;
    const lowOxygenWater =
      observation.self.inWater === true && oxygen !== null && oxygen <= 5;
    if (lowOxygenWater) {
      if (this.#waterRecoveryAttempted) {
        this.#damagedCollectionCandidate = undefined;
        return {
          speech: null,
          goal: snapshot.goal,
          plan: null,
          memoryUpdates: [],
          relationshipSummary: null,
          waitMs: Math.max(minimumWaitMs, this.#minWaitMs),
          knowledgeQuery: null,
        };
      }
      this.#waterRecoveryActive = true;
      this.#waterRecoveryAttempted = true;
      const damagedCollection = this.#damagedCollectionCandidate;
      this.#damagedCollectionCandidate = undefined;
      if (damagedCollection !== undefined) {
        this.#waterRecoveryTrigger = {
          oxygen,
          interruptedOperationId: damagedCollection.operationId,
        };
        this.#waterRecoveryTargetBlock = {
          entityId: damagedCollection.entityId,
          dimension: observation.dimension,
        };
      } else if (this.#waterRecoveryTrigger === undefined) {
        this.#waterRecoveryTrigger = { oxygen };
      }
      const context = this.#damageReflexContext;
      const memoryContent = context
        ? waterRecoveryMemoryContent(context)
        : null;
      return {
        speech: null,
        goal: snapshot.goal,
        plan: {
          purpose: waterRecoveryPlanPurpose,
          steps: [
            {
              operation: {
                kind: "control",
                controls: { jump: true },
                ticks: 40,
              },
              expectedOutcome:
                "Finish a bounded 40 physics-tick jump input only; this does not establish surfacing. Use fresh observation and treat continued water or low oxygen as unresolved.",
            },
          ],
        },
        memoryUpdates:
          memoryContent === null
            ? []
            : [
                {
                  kind: "episode",
                  content: memoryContent,
                  importance: 4,
                  ownerQuote: null,
                },
              ],
        relationshipSummary: null,
        waitMs: Math.max(minimumWaitMs, this.#minWaitMs),
        knowledgeQuery: null,
      };
    }
    this.#damagedCollectionCandidate = undefined;
    if (
      !this.#waterRecoveryAttempted &&
      this.#waterRecoveryTrigger?.interruptedOperationId !== undefined
    )
      this.#waterRecoveryTrigger = undefined;
    const target = (observation.perception.nearbyHostiles?.entities ?? [])
      .filter(
        (entity) =>
          !entity.isPlayer &&
          entity.kind !== "player" &&
          !sameMinecraftIdentity(
            entity.username ?? entity.name,
            this.#ownerUsername,
          ) &&
          Number.isFinite(entity.distance) &&
          entity.health !== 0 &&
          (entity.name !== "enderman" ||
            this.#body.recentDamageFrom?.(entity.id)) &&
          entity.distance <= damageReflexAttackRange,
      )
      .sort((left, right) => left.distance - right.distance)[0];
    const escape =
      this.#body.worksite && (!this.#room || this.#room.mode === "auto")
        ? damageExit(
            observation,
            this.#body.worksite(),
            this.#ownerUsername,
            !!target,
          )
        : undefined;
    const exit =
      escape?.kind === "move_to" &&
      (!this.#room || this.#room.permits(escape, observation.dimension))
        ? escape
        : undefined;
    const weaponUpgrade =
      !target || exit ? null : findRetaliationWeaponUpgrade(observation);
    const steps: DamageReflexPlanStep[] = [];
    if (weaponUpgrade !== null) {
      steps.push({
        operation: {
          kind: "equip",
          item: weaponUpgrade.item.name,
          destination: "hand",
        },
        expectedOutcome:
          "Equip and observe the best available owned melee weapon before retaliation.",
      });
    }
    if (exit) {
      steps.push({
        operation: exit,
        expectedOutcome:
          "Check the new position after a short retreat from a visible threat.",
      });
    } else if (target) {
      steps.push({
        operation: { kind: "attack", entityId: target.id },
        expectedOutcome:
          "Attempt one nearby hostile attack and rely on Body for confirmation.",
      });
    } else {
      steps.push({
        operation: { kind: "look_sweep" },
        expectedOutcome:
          "Complete one bounded look sweep; consider threats on a later wake.",
      });
    }
    return {
      speech: null,
      goal: snapshot.goal,
      plan: {
        purpose: damageReflexPlanPurpose,
        steps,
      },
      memoryUpdates: [],
      relationshipSummary: null,
      waitMs: Math.max(minimumWaitMs, this.#minWaitMs),
      knowledgeQuery: null,
    };
  }

  #scheduleRetry(wake: PendingWake): void {
    if (this.#maintenanceActionInFlight) return;
    this.#failureCount += 1;
    const delay = Math.min(
      maximumRetryMs,
      defaultRetryMs * 2 ** Math.min(this.#failureCount - 1, 6),
    );
    this.#setWakeTimer(delay, wake);
  }

  #setWakeTimer(delayMs: number, wake: PendingWake, local = false): void {
    if (this.#disposed || this.#isStopped()) return;
    if (this.#waitTimer !== undefined) clearTimeout(this.#waitTimer);
    const delay = Math.max(
      local ? 150 : this.#minWaitMs,
      Math.min(maximumWaitMs, delayMs),
    );
    this.#wakeAt = new Date(Date.now() + delay).toISOString();
    this.#wakeReason = wake.reason;
    this.#waitTimer = setTimeout(() => {
      this.#waitTimer = undefined;
      this.#wakeAt = null;
      this.#wakeReason = null;
      this.#fireWake(wake);
    }, delay);
    this.#waitTimer.unref();
  }

  #waitFromSnapshot(snapshot: CompanionSnapshot): number {
    if (snapshot.waitUntil === null) return this.#minWaitMs;
    const remaining = Date.parse(snapshot.waitUntil) - Date.now();
    return Number.isFinite(remaining)
      ? Math.max(this.#minWaitMs, remaining)
      : this.#minWaitMs;
  }

  #didWorldChangeDuringDecision(): boolean {
    return this.#worldChangedDuringDecision;
  }

  #clampWaitMs(waitMs: number): number {
    return Math.max(
      this.#minWaitMs,
      Math.min(maximumWaitMs, Math.trunc(waitMs)),
    );
  }

  #isCurrent(generation: number): boolean {
    return !this.#disposed && generation === this.#generation;
  }

  #isBodyDispatchAllowed(generation: number): boolean {
    return (
      !this.#outcomePersistenceBlocked &&
      this.#isCurrent(generation) &&
      !this.#isStopped()
    );
  }

  #finishOwnerReply(generation: number): void {
    if (this.#activeOwnerReplyGeneration === generation)
      this.#activeOwnerReplyGeneration = undefined;
  }

  #hasActiveBodyRun(): boolean {
    return this.#activeBody !== undefined;
  }

  #isStopped(): boolean {
    return this.#runtimeStopLatched || this.#store.snapshot().stopped;
  }

  async #speakDecision(
    text: string,
    generation: number,
    ownerMessageSequence?: number,
    allowAfterResolved = false,
  ): Promise<void> {
    if (ownerMessageSequence !== undefined) {
      await this.#speakOwnerReply(
        text,
        ownerMessageSequence,
        () => this.#isCurrent(generation),
        allowAfterResolved,
      );
      return;
    }
    if (!this.#isCurrent(generation) || this.#isStopped()) return;
    try {
      await this.#say(text);
      if (this.#isCurrent(generation) && !this.#isStopped())
        this.#store.recordMessage("companion", text);
    } catch (error) {
      this.#logError(error, "Companion speech delivery failed");
    }
  }

  async #speakOwnerReply(
    text: string,
    ownerMessageSequence: number,
    isCurrent: () => boolean,
    allowAfterResolved = false,
  ): Promise<void> {
    if (!isCurrent() || this.#isStopped()) return;
    const latest = this.#store
      .replyLifecycleFor(ownerMessageSequence)
      ?.events.at(-1)?.state;
    if (
      latest === "send_started" ||
      latest === "send_unknown" ||
      latest === "durable_stop" ||
      (latest === "send_call_resolved" && !allowAfterResolved)
    )
      return;
    if (
      !this.#tryRecordReplyLifecycleEvent(ownerMessageSequence, "send_started")
    )
      return;
    try {
      await this.#say(text);
    } catch (error) {
      this.#logError(error, "Companion speech delivery failed");
      if (!this.#isStopped())
        this.#tryRecordReplyLifecycleEvent(
          ownerMessageSequence,
          "send_unknown",
          "say_call_rejected",
        );
      return;
    }
    // say resolving confirms only that the call returned. It does not prove
    // that the owner saw the message in the Minecraft client.
    if (this.#isStopped()) return;
    if (
      !this.#tryRecordReplyLifecycleEvent(
        ownerMessageSequence,
        "send_call_resolved",
      )
    )
      return;
    try {
      this.#store.recordMessage("companion", text);
    } catch (error) {
      this.#logError(error, "Companion reply could not be journaled");
    }
  }

  async #speakReplyStatus(text: string, generation: number): Promise<void> {
    if (!this.#isCurrent(generation) || this.#isStopped()) return;
    try {
      await this.#say(text);
      if (this.#isCurrent(generation) && !this.#isStopped())
        this.#store.recordMessage("companion", text);
    } catch (error) {
      this.#logError(error, "Reply status speech delivery failed");
    }
  }

  async #speakControlMessage(text: string): Promise<void> {
    try {
      await this.#say(text);
      this.#store.recordMessage("companion", text);
    } catch (error) {
      this.#logError(error, "Control message delivery failed");
    }
  }

  #logError(error: unknown, message: string): void {
    const code = runtimeErrorCode(message);
    this.#recentErrors.unshift({ code, at: new Date().toISOString() });
    this.#recentErrors = this.#recentErrors.slice(0, 5);
    this.#logger?.error(
      {
        errorType: error instanceof Error ? error.name : "UnknownError",
      },
      message,
    );
  }

  #rememberVisibleChests(
    observation: PlayerBodyObservation | null | undefined,
  ): void {
    if (!observation) return;
    const recorded = new Set<string>();
    for (const block of observation.perception.blocks) {
      if (!isChestBlockName(block.name)) continue;
      const position = {
        x: Math.floor(block.position.x),
        y: Math.floor(block.position.y),
        z: Math.floor(block.position.z),
      };
      const key = JSON.stringify([
        observation.dimension,
        ...Object.values(position),
      ]);
      if (recorded.has(key)) continue;
      recorded.add(key);
      this.#rememberChest({
        dimension: observation.dimension,
        position,
        observedAt: observation.observedAt,
      });
    }
  }

  #rememberVisibleBeds(
    observation: PlayerBodyObservation | null | undefined,
  ): void {
    if (!observation) return;
    const recorded = new Set<string>();
    for (const block of observation.perception.blocks) {
      if (!isBedBlockName(block.name)) continue;
      const position = {
        x: Math.floor(block.position.x),
        y: Math.floor(block.position.y),
        z: Math.floor(block.position.z),
      };
      const key = JSON.stringify([
        observation.dimension,
        position.x,
        position.y,
        position.z,
      ]);
      if (recorded.has(key)) continue;
      recorded.add(key);
      this.#rememberBed({
        dimension: observation.dimension,
        position,
        observedAt: observation.observedAt,
      });
    }
  }

  #rememberChestObservations(result: PlayerOperationResult): void {
    this.#rememberVisibleChests(result.before);
    this.#rememberVisibleChests(result.after);
    const sweep = result.lookSweep;
    if (sweep === undefined) return;
    for (const view of [sweep.current, ...sweep.directions]) {
      for (const block of view.visibleBlocks) {
        if (!isChestBlockName(block.name)) continue;
        this.#rememberChest({
          dimension: view.dimension,
          position: {
            x: Math.floor(block.position.x),
            y: Math.floor(block.position.y),
            z: Math.floor(block.position.z),
          },
          observedAt: result.completedAt,
        });
      }
    }
  }

  #rememberHomePoiScan(
    operation: PlayerOperation,
    result: PlayerOperationResult,
    generation: number,
  ): void {
    const scan = result.homePoiScan;
    const before = result.before;
    const after = result.after;
    if (
      operation.kind !== "scan_home" ||
      !sameOperation(operation, result.operation) ||
      result.status !== "successful" ||
      result.sameLife !== true ||
      scan === undefined ||
      !this.#isCurrent(generation) ||
      this.#isStopped()
    )
      return;
    if (before === null || after === null) return;
    if (
      before.dimension !== after.dimension ||
      before.dimension !== scan.dimension
    )
      return;
    try {
      this.#store.rememberObservedHomePoiScan(scan);
    } catch (error) {
      // The Body outcome is already durable; a memory failure must not replay it.
      this.#logError(error, "HOME POI observation could not be persisted");
    }
  }

  #rememberBedObservations(result: PlayerOperationResult): void {
    this.#rememberVisibleBeds(result.before);
    this.#rememberVisibleBeds(result.after);
    const sweep = result.lookSweep;
    if (sweep === undefined) return;
    for (const view of [sweep.current, ...sweep.directions]) {
      for (const block of view.visibleBlocks) {
        if (!isBedBlockName(block.name)) continue;
        this.#rememberBed({
          dimension: view.dimension,
          position: {
            x: Math.floor(block.position.x),
            y: Math.floor(block.position.y),
            z: Math.floor(block.position.z),
          },
          observedAt: result.completedAt,
        });
      }
    }
  }

  #rememberChestContents(
    operation: PlayerOperation,
    result: PlayerOperationResult,
  ): PlayerBodyObservation | undefined {
    const before = result.before;
    const after = result.after;
    if (
      operation.kind !== "open_window" ||
      operation.target.kind !== "block" ||
      !sameOperation(operation, result.operation) ||
      result.status !== "successful" ||
      result.sameLife !== true ||
      !before ||
      !after
    )
      return;
    if (before.dimension !== after.dimension) return;
    const targetPosition = operation.target.position;
    const targetBlock = before.perception.blocks.find(
      (block) =>
        isChestBlockName(block.name) &&
        sameBlockAtPosition(block, targetPosition),
    );
    const window = after.window;
    if (
      targetBlock === undefined ||
      !isChestEquipmentWindow(window) ||
      !Number.isSafeInteger(window.inventoryStart) ||
      window.inventoryStart < 0 ||
      window.inventoryStart > window.slots.length
    )
      return;
    this.#room?.noteInspection(targetPosition, after);
    const contents = window.slots
      .slice(0, window.inventoryStart)
      .flatMap((item, slot) =>
        item === null ? [] : [{ slot, name: item.name, count: item.count }],
      );
    this.#rememberChest({
      dimension: before.dimension,
      position: {
        x: Math.floor(targetPosition.x),
        y: Math.floor(targetPosition.y),
        z: Math.floor(targetPosition.z),
      },
      observedAt: after.observedAt,
      contents,
    });
    return after;
  }

  #rememberChest(input: {
    readonly dimension: string;
    readonly position: {
      readonly x: number;
      readonly y: number;
      readonly z: number;
    };
    readonly observedAt: string;
    readonly contents?: readonly {
      readonly slot: number;
      readonly name: string;
      readonly count: number;
    }[];
  }): void {
    try {
      this.#store.rememberObservedChest(input);
    } catch (error) {
      this.#logError(error, "Observed chest memory could not be saved");
    }
  }

  #rememberBed(input: {
    readonly dimension: string;
    readonly position: {
      readonly x: number;
      readonly y: number;
      readonly z: number;
    };
    readonly observedAt: string;
  }): void {
    try {
      this.#store.rememberObservedBedLocation(input);
    } catch (error) {
      this.#logError(error, "Observed bed location could not be saved");
    }
  }

  #clearTimers(preserveWaitTimer = false): void {
    if (!preserveWaitTimer && this.#waitTimer !== undefined)
      clearTimeout(this.#waitTimer);
    if (this.#worldChangeTimer !== undefined)
      clearTimeout(this.#worldChangeTimer);
    if (!preserveWaitTimer) this.#waitTimer = undefined;
    this.#worldChangeTimer = undefined;
    if (!preserveWaitTimer) {
      this.#wakeAt = null;
      this.#wakeReason = null;
    }
  }
}

function waterRecoveryMemoryContent(
  context: DamageReflexContext,
): string | null {
  const bounded = (value: string | null, maximum: number): string => {
    if (value === null) return "未記録";
    return value.trim().slice(0, maximum) || "未記録";
  };
  const content = `Body観測で水中・酸素5以下を確認し、40tickのjump入力を試行。surface達成は再観測まで未確認。中断直前の保存goal title=${bounded(context.goalTitle, 56)}; success=${bounded(context.goalSuccessCondition, 44)}; plan.purpose=${bounded(context.planPurpose, 92)}。水に入った当初の理由は未記録。`;
  return content.length <= 320 ? content : content.slice(0, 320);
}

function outcomeFromResult(
  result: PlayerOperationResult,
  plannedOperation: PlayerOperation,
  operationId: string,
  expectedOutcome: string,
  purpose: string | null,
  evidenceSource: CompanionOutcomeEvidenceSource,
  preActionObservation: CompanionBodyObservationEvidence | null,
): CompanionOutcomeInput {
  const operationMatches = sameOperation(result.operation, plannedOperation);
  const candidateReason =
    result.failureReason?.code ??
    result.itemCollectionPathFailureReason ??
    result.itemCollectionOutcome ??
    result.status;
  const reasonCode: CompanionOutcomeReasonCode | null = !operationMatches
    ? "operation_mismatch"
    : result.recoveryRequired
      ? "recovery_required"
      : outcomeReasonCodeSet.has(candidateReason)
        ? (candidateReason as CompanionOutcomeReasonCode)
        : null;
  return {
    // Body has an internal UUID; the runtime marker is the durable correlation ID.
    operationId,
    operation: plannedOperation,
    status: operationMatches ? result.status : "failed",
    summary:
      operationMatches && result.status === "successful"
        ? "Body observed the requested world effect."
        : operationMatches
          ? `Body did not confirm the requested world effect (${result.status}).`
          : "Body returned a result for a different operation.",
    expectedOutcome,
    observedAt: result.completedAt,
    purpose,
    preActionObservation:
      preActionObservation ?? unknownBodyObservationEvidence(),
    bodyEvidence: {
      source: evidenceSource,
      startedAt: result.startedAt,
      completedAt: result.completedAt,
      sameLife: result.sameLife ?? null,
      recoveryRequired: result.recoveryRequired,
      reasonCode,
      before: bodyObservationEvidence(result.before),
      after: bodyObservationEvidence(result.after),
    },
  };
}

function bodyObservationEvidence(
  observation: PlayerBodyObservation | null,
): CompanionBodyObservationEvidence {
  if (observation === null) return unknownBodyObservationEvidence();
  const boundedNumber = (value: number): number | null =>
    Number.isFinite(value) ? value : null;
  const x = boundedNumber(observation.self.position.x);
  const y = boundedNumber(observation.self.position.y);
  const z = boundedNumber(observation.self.position.z);
  const dimension = observation.dimension.trim();
  return {
    source: observation.source,
    observedAt: observation.observedAt,
    dimension:
      dimension.length > 0 && dimension.length <= 128 ? dimension : null,
    position: x === null || y === null || z === null ? null : { x, y, z },
    yaw: boundedNumber(observation.self.yaw),
    pitch: boundedNumber(observation.self.pitch),
    health:
      observation.self.health === null
        ? null
        : boundedNumber(observation.self.health),
    food:
      observation.self.food === null
        ? null
        : boundedNumber(observation.self.food),
    oxygen:
      observation.self.oxygen === null
        ? null
        : boundedNumber(observation.self.oxygen),
    inWater: observation.self.inWater,
    inLava: observation.self.inLava,
    onFire: observation.self.onFire,
    suffocating: observation.self.suffocating,
    sleeping: observation.self.sleeping,
  };
}

function unknownBodyObservationEvidence(): CompanionBodyObservationEvidence {
  return {
    source: "unknown",
    observedAt: null,
    dimension: null,
    position: null,
    yaw: null,
    pitch: null,
    health: null,
    food: null,
    oxygen: null,
    inWater: null,
    inLava: null,
    onFire: null,
    suffocating: null,
    sleeping: null,
  };
}

function automaticPickupFingerprint(
  dimension: string,
  entityId: number,
  itemName: string,
  count: number,
): string {
  return JSON.stringify([dimension, entityId, itemName, count]);
}

function isOwnerEquipmentCommand(message: string): boolean {
  return /^(?:(?:自分で)?装備を(?:探して|整えて|見直して|確認して)|装備を自分で(?:探して|整えて|見直して)|(?:防具|武器)を(?:探して|整えて)|装備して|gear up|find gear|equip yourself)[。！!]*$/iu.test(
    message.trim(),
  );
}

function canPerformUpkeep(observation: PlayerBodyObservation): boolean {
  return (
    observation.self.health !== null &&
    observation.self.health > 0 &&
    !observation.self.sleeping
  );
}

// The existing starvation policy still applies at six or below. Above
// that, use the reserve only when major wounds cannot heal on their own.
function criticalFoodGap(v: PlayerBodyObservation) {
  const s = v.self;
  return (
    s.health !== null &&
    s.health > 0 &&
    s.health < recoveryHealth &&
    s.food !== null &&
    s.food > 6 &&
    s.food < 18 &&
    !s.inWater &&
    !s.inLava &&
    !s.onFire &&
    !s.suffocating &&
    !s.sleeping &&
    (s.oxygen ?? 20) > 5 &&
    v.window === null
  );
}

function canUseRottenFleshLastResort(
  observation: PlayerBodyObservation,
): boolean {
  return (
    observation.self.food !== null &&
    (observation.self.food <= 6 || criticalFoodGap(observation)) &&
    canPerformUpkeep(observation) &&
    observation.window === null
  );
}

function rottenFleshLastResortReason(
  observation: PlayerBodyObservation,
  ordinaryDropCandidates: number,
  visibleChestCandidates: number,
  attemptedDropCandidates: number,
  attemptedChestCandidates: number,
): string {
  const truncated =
    observation.perception.candidateSearchMayBeTruncated ||
    observation.perception.nearbyDroppedItems?.candidateSearchMayBeTruncated ===
      true;
  return [
    "Use only held rotten_flesh as a bounded ordinary-food search last resort",
    `food=${observation.self.food}; health=${observation.self.health}`,
    `inWater=${observation.self.inWater}; oxygen=${observation.self.oxygen}; inLava=${observation.self.inLava}; onFire=${observation.self.onFire}; suffocating=${observation.self.suffocating}`,
    `visibleOrdinaryDrops=${ordinaryDropCandidates}; visibleChests=${visibleChestCandidates}; attemptedDrops=${attemptedDropCandidates}; attemptedChests=${attemptedChestCandidates}; truncated=${truncated}`,
    "This bounded visible observation does not establish world-wide ordinary-food absence.",
  ].join("; ");
}

function visibleEquipmentChests(
  observation: PlayerBodyObservation,
): BodyVisibleBlock[] {
  return observation.perception.blocks
    .filter(
      (block) =>
        /(?:^|:)(?:trapped_)?chest$/u.test(block.name) &&
        Number.isFinite(block.distance) &&
        block.distance <= equipmentSearchRange,
    )
    .sort((left, right) => left.distance - right.distance);
}

function equipmentSweepChestCandidates(
  sweep: PlayerOperationResult["lookSweep"],
  dimension: string,
): EquipmentSweepChestCandidate[] {
  if (sweep?.complete !== true) return [];
  const candidates = new Map<string, EquipmentSweepChestCandidate>();
  for (const view of [sweep.current, ...sweep.directions]) {
    if (view.dimension !== dimension) continue;
    for (const block of view.visibleBlocks) {
      if (
        !isChestBlockName(block.name) ||
        !Number.isFinite(block.distance) ||
        block.distance > equipmentSearchRange
      )
        continue;
      const candidate: EquipmentSweepChestCandidate = {
        name: block.name,
        position: { ...block.position, dimension: view.dimension },
        distance: block.distance,
      };
      const key = equipmentChestFingerprint(dimension, candidate);
      const previous = candidates.get(key);
      if (previous === undefined || candidate.distance < previous.distance)
        candidates.set(key, candidate);
    }
  }
  return [...candidates.values()].sort(
    (left, right) => left.distance - right.distance,
  );
}

function equipmentSearchGapFingerprint(
  observation: PlayerBodyObservation,
): string | null {
  const armorGaps = (["head", "torso", "legs", "feet"] as const).filter(
    (destination) => {
      const item = observation.self.equipment[destination];
      return item === null || item?.durability === 0;
    },
  );
  const hand = observation.self.equipment.hand;
  const handNeedsWeapon =
    (hand === null ||
      hand === undefined ||
      (hand.durability === 0 &&
        equipmentDestinationForName(hand.name) === "hand")) &&
    findRetaliationWeaponUpgrade(observation) === null;
  const gaps = [...armorGaps, ...(handNeedsWeapon ? ["hand"] : [])];
  if (gaps.length === 0) return null;
  const position = observation.self.position;
  return JSON.stringify([
    observation.dimension,
    Math.floor(position.x),
    Math.floor(position.y),
    Math.floor(position.z),
    gaps,
  ]);
}

function isChestBlockName(name: string): boolean {
  return /(?:^|:)(?:trapped_)?chest$/u.test(name);
}

function isBedBlockName(name: string): boolean {
  return /(?:^|:)[a-z0-9_]+_bed$/iu.test(name);
}

// Only registry names from the observation that preceded this exact operation.
function observedTarget(op: PlayerOperation, view: PlayerBodyObservation) {
  if (op.kind === "dig")
    return view.perception.blocks.find((block) =>
      sameBlockAtPosition(block, op.position),
    )?.name;
  if (op.kind === "collect_item")
    return visibleDroppedItems(view).find((e) => e.id === op.entityId)
      ?.droppedItem?.name;
  if (op.kind === "attack") {
    const target =
      view.perception.entities.find((e) => e.id === op.entityId) ??
      view.perception.nearbyHostiles?.entities.find(
        (e) => e.id === op.entityId,
      );
    return target?.isPlayer ? "player" : target?.name;
  }
  return undefined;
}

function sameBlockAtPosition(
  block: BodyVisibleBlock,
  position: { readonly x: number; readonly y: number; readonly z: number },
): boolean {
  return (
    Math.floor(block.position.x) === Math.floor(position.x) &&
    Math.floor(block.position.y) === Math.floor(position.y) &&
    Math.floor(block.position.z) === Math.floor(position.z)
  );
}

function visibleDroppedItems(
  observation: PlayerBodyObservation,
): readonly BodyVisibleEntity[] {
  return (
    observation.perception.nearbyDroppedItems?.entities ??
    observation.perception.entities.filter(
      (entity) => entity.droppedItem !== undefined,
    )
  );
}

function equipmentDropCandidates(
  observation: PlayerBodyObservation,
): BodyVisibleEntity[] {
  const maxDistance =
    observation.perception.nearbyDroppedItems?.maxDistance ??
    observation.perception.maxDistance;
  return visibleDroppedItems(observation)
    .filter(
      (entity) =>
        entity.droppedItem?.count === 1 &&
        equipmentDestinationForName(entity.droppedItem.name) !== undefined &&
        Number.isFinite(entity.distance) &&
        entity.distance <= maxDistance,
    )
    .sort((left, right) => left.distance - right.distance);
}

function sameBlockPosition(
  left: Pick<BodyVisibleBlock, "position">,
  right: Pick<BodyVisibleBlock, "position">,
): boolean {
  return (
    Math.floor(left.position.x) === Math.floor(right.position.x) &&
    Math.floor(left.position.y) === Math.floor(right.position.y) &&
    Math.floor(left.position.z) === Math.floor(right.position.z)
  );
}

function inventoryCount(
  observation: PlayerBodyObservation,
  name: string,
): number {
  return observation.self.inventory
    .filter((item) => item.slot >= 9 && item.slot < 45 && item.name === name)
    .reduce((total, item) => total + item.count, 0);
}

function foodAttemptFingerprint(
  observation: PlayerBodyObservation,
  items: readonly BodyItemStack[],
): string {
  const visibleFoods = visibleDroppedItems(observation)
    .flatMap((entity) =>
      entity.droppedItem === undefined
        ? []
        : [[entity.id, entity.droppedItem.name, entity.droppedItem.count]],
    )
    .sort(([leftId], [rightId]) => Number(leftId) - Number(rightId));
  const visibleChests = visibleEquipmentChests(observation).map((block) =>
    equipmentChestFingerprint(observation.dimension, block),
  );
  return JSON.stringify([
    observation.self.food,
    items.some((i) => i.name === "rotten_flesh") &&
      criticalFoodGap(observation),
    items
      .map((item) => [item.name, inventoryCount(observation, item.name)])
      .sort(([left], [right]) => String(left).localeCompare(String(right))),
    visibleFoods,
    visibleChests,
  ]);
}

function equipmentChestFingerprint(
  dimension: string,
  block: Pick<BodyVisibleBlock, "position">,
): string {
  return JSON.stringify([
    dimension,
    Math.floor(block.position.x),
    Math.floor(block.position.y),
    Math.floor(block.position.z),
  ]);
}

function equipmentCandidateFingerprint(
  observation: PlayerBodyObservation,
  candidate: EquipmentUpgradeCandidate,
): string {
  return JSON.stringify([
    candidate.destination,
    candidate.item,
    observation.self.equipment[candidate.destination] ?? null,
  ]);
}

function sameItemQuality(
  left: BodyItemStack | null,
  right: BodyItemStack,
): boolean {
  if (left === null) return false;
  const leftEnchantments = [...left.enchantments]
    .map(({ name, level }) => [name, level] as const)
    .sort(
      ([leftName, leftLevel], [rightName, rightLevel]) =>
        leftName.localeCompare(rightName) || leftLevel - rightLevel,
    );
  const rightEnchantments = [...right.enchantments]
    .map(({ name, level }) => [name, level] as const)
    .sort(
      ([leftName, leftLevel], [rightName, rightLevel]) =>
        leftName.localeCompare(rightName) || leftLevel - rightLevel,
    );
  return (
    left.itemId === right.itemId &&
    left.name === right.name &&
    left.count === right.count &&
    left.metadata === right.metadata &&
    left.durability === right.durability &&
    left.maxDurability === right.maxDurability &&
    left.customName === right.customName &&
    JSON.stringify(leftEnchantments) === JSON.stringify(rightEnchantments)
  );
}

function sameEquipmentChestWindow(
  before: BodyWindowSnapshot | null,
  after: BodyWindowSnapshot | null,
): boolean {
  return (
    isChestEquipmentWindow(before) &&
    after !== null &&
    before.id === after.id &&
    before.type === after.type &&
    before.inventoryStart === after.inventoryStart &&
    before.inventoryEnd === after.inventoryEnd
  );
}

function hasMatchingInventoryItem(
  observation: PlayerBodyObservation,
  candidate: BodyItemStack,
): boolean {
  return observation.self.inventory.some(
    (item) =>
      item.slot >= 9 &&
      item.slot < 45 &&
      item.name === candidate.name &&
      sameItemQuality(item, candidate),
  );
}

function failedBodyResult(
  operation: PlayerOperation,
  operationId: string,
): PlayerOperationResult {
  const now = new Date().toISOString();
  return {
    operationId,
    operation,
    status: "failed",
    startedAt: now,
    completedAt: now,
    before: null,
    after: null,
    recoveryRequired: false,
    detail: "Body execution failed before an observed result was returned.",
  };
}

function sameOperation(left: PlayerOperation, right: PlayerOperation): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

type WaterRecoveryCategory =
  "dry_observed" | "progress_observed" | "unresolved";

function classifyWaterRecoveryResult(
  result: PlayerOperationResult,
): WaterRecoveryCategory {
  if (result.sameLife !== true) return "unresolved";
  const before = result.before;
  const after = result.after;
  if (after?.self.inWater === false) return "dry_observed";
  if (before?.self.inWater !== true || after?.self.inWater !== true)
    return "unresolved";
  const beforeY = before.self.position.y;
  const afterY = after.self.position.y;
  const verticalProgress =
    Number.isFinite(beforeY) &&
    Number.isFinite(afterY) &&
    afterY > beforeY + 0.15;
  const oxygenProgress =
    before.self.oxygen !== null &&
    after.self.oxygen !== null &&
    after.self.oxygen > before.self.oxygen;
  return verticalProgress || oxygenProgress
    ? "progress_observed"
    : "unresolved";
}

function waterRecoverySummary(
  category: WaterRecoveryCategory,
  triggerOxygen: number,
): string {
  const detail =
    category === "dry_observed"
      ? "Body observed one dry frame; stable escape remains unconfirmed."
      : category === "progress_observed"
        ? "Body observed partial progress while still in water; surfacing remains unconfirmed."
        : "Body did not confirm surfacing or partial progress; recovery remains unresolved.";
  return `water_recovery:${category}; trigger=inWater:true,oxygen:${triggerOxygen}; ${detail}`;
}

function canContinuePlan(
  after: PlayerBodyObservation,
  fresh: PlayerBodyObservation,
  nextOperation: PlayerOperation | undefined,
): boolean {
  if (after.dimension !== fresh.dimension) return false;
  if (fresh.self.health !== null && fresh.self.health <= 0) return false;
  // Damage events can interrupt an operation for a concrete response.
  // On re-observation, check that the next target still exists.
  return (
    nextOperation === undefined ||
    nextOperationTargetIsAvailable(nextOperation, fresh)
  );
}

function canContinueDamageReflexRetaliation(
  after: PlayerBodyObservation,
  fresh: PlayerBodyObservation,
  targetEntityId: number,
  ownerUsername: string,
  range = damageReflexAttackRange,
): boolean {
  if (!canContinuePlan(after, fresh, undefined)) return false;
  const nearbyHostiles = fresh.perception.nearbyHostiles;
  return (
    nearbyHostiles?.source === "client_received_unoccluded_nearby_hostiles" &&
    nearbyHostiles.entities.some(
      (entity) =>
        entity.id === targetEntityId &&
        entity.health !== 0 &&
        !entity.isPlayer &&
        entity.kind !== "player" &&
        !sameMinecraftIdentity(entity.username ?? entity.name, ownerUsername) &&
        Number.isFinite(entity.distance) &&
        entity.distance >= 0 &&
        entity.distance <= range,
    )
  );
}

function nextOperationTargetIsAvailable(
  operation: PlayerOperation,
  observation: PlayerBodyObservation,
): boolean {
  const visibleBlockAt = (position: { x: number; y: number; z: number }) =>
    observation.perception.blocks.some(
      (block) =>
        Math.floor(block.position.x) === Math.floor(position.x) &&
        Math.floor(block.position.y) === Math.floor(position.y) &&
        Math.floor(block.position.z) === Math.floor(position.z),
    );
  const visibleEntity = (entityId: number) =>
    observation.perception.entities.some((entity) => entity.id === entityId);
  const nearbyDroppedItem = (entityId: number) => {
    const maxDistance =
      observation.perception.nearbyDroppedItems?.maxDistance ??
      observation.perception.maxDistance;
    const candidates =
      observation.perception.nearbyDroppedItems?.entities ??
      observation.perception.entities;
    return candidates.some(
      (entity) =>
        entity.id === entityId &&
        entity.droppedItem !== undefined &&
        Number.isFinite(entity.distance) &&
        entity.distance <= maxDistance,
    );
  };
  const visibleNamedBlock = (
    position: { x: number; y: number; z: number },
    name: RegExp,
  ) =>
    observation.perception.blocks.some(
      (block) =>
        name.test(block.name) &&
        Math.floor(block.position.x) === Math.floor(position.x) &&
        Math.floor(block.position.y) === Math.floor(position.y) &&
        Math.floor(block.position.z) === Math.floor(position.z),
    );

  switch (operation.kind) {
    case "attack":
    case "mount":
    case "trade":
      return visibleEntity(operation.entityId);
    case "collect_item":
      return (
        nearbyDroppedItem(operation.entityId) ||
        visibleEntity(operation.entityId)
      );
    case "dig":
      return visibleBlockAt(operation.position);
    case "place":
      return observation.perception.placementCandidates.some(
        ({ position }) =>
          Math.floor(position.x) === Math.floor(operation.position.x) &&
          Math.floor(position.y) === Math.floor(operation.position.y) &&
          Math.floor(position.z) === Math.floor(operation.position.z),
      );
    case "use":
    case "open_window": {
      const target = operation.target;
      return target.kind === "entity"
        ? visibleEntity(target.entityId)
        : target.kind === "block"
          ? visibleBlockAt(target.position)
          : true;
    }
    case "sleep":
      return visibleNamedBlock(operation.position, /bed/u);
    case "enchant":
      return visibleNamedBlock(operation.position, /enchanting_table/u);
    case "anvil":
      return visibleNamedBlock(operation.position, /anvil/u);
    case "update_sign":
      return visibleNamedBlock(operation.position, /sign/u);
    case "window_click":
    case "window_transfer":
    case "window_close":
      return observation.window !== null;
    case "move_vehicle":
      return observation.self.mountedEntityId !== null;
    case "dismount":
      return observation.self.mountedEntityId !== null;
    case "wake":
      return observation.self.sleeping;
    default:
      return true;
  }
}

function isReplyStatusQuestion(message: string): boolean {
  const hasReplyTopic = /返事|返答|返信|回答|メッセージ|返して/u.test(message);
  const asksAboutAbsence =
    /(?:来な|こな|届かな|届いていな|返ってこな|返ってきていな|途切れ|未返信|なかった|返事がない|返答がない|返信がない|回答がない|もらえない|くれない)/u.test(
      message,
    );
  const asksAboutDelay = /遅(?:い|かった|れて|れた|れています|れました)/u.test(
    message,
  );
  const asksForReason =
    /[?？]|なぜ|どうして|なんで|理由|原因|教えて|説明して|分かる|わかる/u.test(
      message,
    );
  return hasReplyTopic && (asksAboutAbsence || asksAboutDelay) && asksForReason;
}

function replyStatusAnswer(
  lifecycle: CompanionReplyLifecycle | null,
  originalMessage: CompanionMessage | null,
): string {
  if (lifecycle === null)
    return "返答の記録が見つからず、元の質問の扱いも確認できないよ。理由はまだ分からないよ。返答が必要ならもう一度依頼してね。";
  const questionStatus =
    originalMessage?.role === "owner"
      ? "元の質問は履歴に残っているよ。"
      : "元の質問本文は履歴から見つからず、内容は確認できないよ。";
  const latest = lifecycle.events.at(-1);
  if (latest === undefined)
    return `${questionStatus} 返答処理の記録がなく、理由はまだ分からないよ。`;

  switch (latest.state) {
    case "received":
      return `${questionStatus} 受け取った記録だけがあり、生成開始と送信は確認できないよ。返答が必要ならもう一度依頼してね。`;
    case "generation_started":
      return `${questionStatus} 生成開始の記録はあるけれど、結果と送信は確認できないよ。返答が必要ならもう一度依頼してね。`;
    case "generated":
      return `${questionStatus} 返答生成の完了は記録されているよ。送信開始は確認できず、自動送信はしないよ。返答が必要ならもう一度依頼してね。`;
    case "generation_failed":
      return `${questionStatus} 返答生成の失敗が記録されているよ。詳しい例外は保存しておらず、送信も確認できないよ。自動再生成はせず、返答が必要ならもう一度依頼してね。`;
    case "interrupted":
      switch (latest.reasonCode) {
        case "damage_response":
          return `${questionStatus} ダメージ対応を優先して元の返答を中断した記録があるよ。送信は確認できず、自動再開もしないよ。返答が必要ならもう一度依頼してね。`;
        case "newer_owner_input":
          return `${questionStatus} あなたの新しい呼びかけで元の返答を中断した記録があるよ。送信は確認できず、古い返答を自動再開しないよ。必要ならもう一度依頼してね。`;
        case "process_restart_with_generation_unresolved":
          if (lifecycle.events.at(-2)?.state === "generated")
            return `${questionStatus} 再起動前に返答生成の完了を記録しているよ。送信開始とゲーム内表示は未確認で、再起動の原因も分からないよ。再起動後の状態を確認して、元の質問を考え直すよ。`;
          return `${questionStatus} 生成完了を記録した証跡は残っていないよ。再起動前に完了していたかは未確認で、送信開始とゲーム内表示も確認できないよ。再起動の原因は分からないよ。再起動後の状態を確認して、元の質問を考え直すよ。`;
        default:
          return `${questionStatus} 返答処理を中断した記録があるよ。理由の詳細と送信は確認できず、自動再開もしないよ。必要ならもう一度依頼してね。`;
      }
    case "send_started":
      return `${questionStatus} 送信呼び出しを始めた記録はあるけれど、結果とゲーム内表示は不明だよ。自動再送はしないので、返答が必要ならもう一度依頼してね。`;
    case "send_unknown":
      if (latest.reasonCode === "say_call_rejected")
        return `${questionStatus} say呼び出しの失敗が記録されているよ。ゲーム内表示は確認できず、自動再送もしないよ。返答が必要ならもう一度依頼してね。`;
      if (latest.reasonCode === "process_restart_during_send")
        return `${questionStatus} 再起動時に送信結果が不明だった記録があるよ。ゲーム内表示は確認できず、自動再送もしないよ。返答が必要ならもう一度依頼してね。`;
      return `${questionStatus} 送信結果が不明だよ。ゲーム内表示は確認できず、自動再送もしないよ。返答が必要ならもう一度依頼してね。`;
    case "send_call_resolved":
      return `${questionStatus} say呼び出しが戻った記録はあるよ。ただし、ゲーム内画面に表示されたことは確認できないよ。重複を避けて自動再送しないので、見えていなければもう一度依頼してね。`;
    case "durable_stop":
      return `${questionStatus} 永続停止で元の返答処理を止めた記録があるよ。明示再開でも停止前の質問は自動再生しないので、必要なら再開後にもう一度依頼してね。`;
  }
}

function isExplicitResumeCommand(message: string): boolean {
  return /^(?:再開|再開して|再開しろ|自律再開|自律を再開|自律を再開して|続行|続行して|resume|resume autonomy)[。！!]?$/iu.test(
    message.trim(),
  );
}

function sameGoal(a: CompanionSnapshot["goal"], b: CompanionSnapshot["goal"]) {
  return (
    !!a &&
    !!b &&
    a.title === b.title &&
    a.source === b.source &&
    a.successCondition === b.successCondition
  );
}

// Legacy goals are free text. Only accept a single arrival condition.
// Keep composite orders and ongoing follow requests for the next judgment.
function reachedOwner(
  goal: NonNullable<CompanionSnapshot["goal"]>,
  view: PlayerBodyObservation,
  username: string,
) {
  const owner = view.perception.ownerPositionException;
  if (
    goal.source !== "owner" ||
    !owner?.currentlyVisible ||
    !sameMinecraftIdentity(owner.username, username) ||
    owner.position.dimension !== view.dimension ||
    view.self.position.dimension !== view.dimension ||
    (view.self.health ?? 0) <= 0
  )
    return false;
  const compact = (s: string) =>
    s
      .normalize("NFKC")
      .replace(/\s/gu, "")
      .replace(/[。.!！]+$/u, "");
  if (
    !/^(?:オーナー|依頼者|あなた)(?:の(?:近く|そば|付近)(?:へ|に)(?:行く|移動する|到着する)|に近づく)$/u.test(
      compact(goal.title),
    )
  )
    return false;
  const match =
    /^(?:オーナー|依頼者|あなた)(?:の位置から|から|との距離が)(数|[1-5])ブロック以内(?:に(?:到着する|移動する|なる)|に入る)(?:こと)?(?:を(?:最新の|新しい|再)?観測で(?:確認する|確かめる))?$/u.exec(
      compact(goal.successCondition),
    );
  if (!match) return false;
  const p = view.self.position,
    q = owner.position;
  return (
    Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <=
    (match[1] === "数" ? 3 : Number(match[1]))
  );
}

function isOwnerFollowCommand(message: string): boolean {
  return /^(?:こっち(?:に)?(?:きて|来て)|ついてきて|ついて来て)$/u.test(
    normalizeOwnerFollowMessage(message),
  );
}

function isOwnerFollowReminder(message: string): boolean {
  return /^(?:早く(?:来て)?|はやくきて|急いで)$/u.test(
    normalizeOwnerFollowMessage(message),
  );
}

function normalizeOwnerFollowMessage(message: string): string {
  return message.trim().replace(/[。.!！?？、，,]+$/u, "");
}

function normalizeKnowledgeQuery(query: string): string {
  return query.trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

function safeSummary(summary: string): string {
  return summary
    .replace(
      /\b(?:sk-(?:proj-)?|gh[pousr]_)[A-Za-z0-9_-]{12,}\b/gu,
      "[redacted]",
    )
    .replace(/[\r\n\t]+/gu, " ")
    .slice(0, 240);
}

function runtimeErrorCode(message: string): string {
  switch (message) {
    case "Companion wake failed":
      return "runtime_wake_failed";
    case "Body stop failed":
      return "body_stop_failed";
    case "Companion judgment failed":
      return "judgment_failed";
    case "Body outcome could not be persisted":
      return "body_outcome_persist_failed";
    case "Fresh Body observation failed":
      return "body_observation_failed";
    case "Companion speech delivery failed":
      return "speech_delivery_failed";
    case "Control message delivery failed":
      return "control_message_delivery_failed";
    case "Owner stop state could not be read":
      return "owner_stop_state_read_failed";
    case "Owner stop persistence failed":
      return "owner_stop_persistence_failed";
    case "Owner stop message could not be recorded":
      return "owner_stop_message_persist_failed";
    default:
      return "runtime_error";
  }
}
