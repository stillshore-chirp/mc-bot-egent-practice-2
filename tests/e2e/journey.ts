import { setTimeout as delay } from "node:timers/promises";
import type {
  PlayerBody,
  PlayerBodyEvent,
} from "../../src/minecraft/player-body.js";
import type { Work } from "../../src/player/fieldwork.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";

import { RouteTrial } from "./route-trial.js";
import { isRoute, routes, type RouteName } from "./routes.js";

export const journeys = [
  "indoor",
  "separated",
  "encounter",
  "pressure",
] as const;
type Scenario = (typeof journeys)[number] | RouteName;

export function isJourney(value: string | undefined): value is Scenario {
  return isRoute(value) || journeys.some((scenario) => scenario === value);
}

type Stage =
  | "inside"
  | "equipped"
  | "outside"
  | "harvest"
  | "nearby"
  | "response"
  | "resumed"
  | "gathered"
  | "outbound"
  | "returned"
  | "built";
export interface JourneyEvidence {
  scenario: Scenario;
  route?: RouteTrial["evidence"];
  milestones: { stage: Stage; ms: number }[];
  transfers: number;
  damaged: number;
  responses: number;
  damageScore: number;
  kills: number;
  deaths: number | null;
  placesAfterResponse: number;
  barrierChecks: number;
  longestProgressGapMs: number;
  stalls: number;
  unconfirmed: Record<string, number>;
  failure?: string;
}

// Do not add site coordinates or change the public smoke JSON contract.
export const projectInterruptions = new WeakMap<
  object,
  {
    ownerMissing: boolean;
    activityMismatch: boolean;
    attemptsRegressed: boolean;
    changesRegressed: boolean;
    siteChanged: boolean;
    identityChanged: boolean;
  }
>();

// Both the server and the normal Runtime must witness the interruption.
// No test-issued movement, inventory operations, or resume after contact.
export class Journey {
  readonly evidence: JourneyEvidence;
  readonly route?: RouteTrial;
  get task() {
    return this.route?.config.task ?? "camp";
  }
  private get threat() {
    return this.route?.config.threat ?? this.evidence.scenario;
  }
  private readonly start = performance.now();
  private lastAttempts = 0;
  private lastChanges = 0;
  private progressAt?: number;
  private changesAtResponse = 0;
  private site?: Work["site"];
  private initial?: Pick<
    Work,
    "workId" | "origin" | "dimension" | "objective" | "targetLogs"
  >;
  private damagePending = false;
  private lastHit?: number;
  private responseAt = 0;
  private followUps = 0;

  constructor(
    scenario: Scenario,
    private readonly server: LocalRcon,
    private readonly player: string,
    private readonly body: PlayerBody,
  ) {
    if (isRoute(scenario))
      this.route = new RouteTrial(
        routes[scenario],
        server,
        player,
        body,
        (reason) => this.fail(reason),
      );
    this.evidence = {
      ...(this.route ? { route: this.route.evidence } : {}),
      scenario,
      milestones: [],
      transfers: 0,
      damaged: 0,
      responses: 0,
      damageScore: 0,
      kills: 0,
      deaths: null,
      placesAfterResponse: 0,
      barrierChecks: 0,
      longestProgressGapMs: 0,
      stalls: 0,
      unconfirmed: {},
    };
  }

  private mark(stage: Stage) {
    this.evidence.milestones.push({
      stage,
      ms: Math.round(performance.now() - this.start),
    });
  }

  private fail(reason: string): never {
    this.evidence.failure ??= reason;
    throw new SmokeError("JOURNEY_INCOMPLETE");
  }

  checkEvents() {
    if (this.evidence.failure) this.fail(this.evidence.failure);
  }

  // A missing or invalid read must never look like a confirmed absence.
  private async require(condition: string, reason: string) {
    await this.server.command("scoreboard players set #test fixture -1");
    await this.server.command(
      `execute ${condition} run scoreboard players set #test fixture 1`,
    );
    if ((await readScore(this.server, "#test", "fixture")) !== 1)
      this.fail(reason);
  }

  private get spare() {
    return this.route?.config.supplies === "spare";
  }
  private get choice() {
    return this.route?.config.supplies === "choice";
  }
  private get chest() {
    return this.choice ? "-1 70 -2" : "0 70 2";
  }

  async prepare() {
    if (!this.route)
      for (const command of [
        "fill -2 73 -3 3 73 3 spruce_planks",
        "fill -2 70 -3 3 72 -3 spruce_planks",
        "fill -2 70 3 3 72 3 spruce_planks",
        "fill -2 70 -2 -2 72 2 spruce_planks",
        "fill 3 70 -2 3 72 2 spruce_planks",
        "fill 3 70 0 3 71 0 air",
      ])
        await expectRconSuccess(this.server, command);
    for (const command of [
      "setblock 0 70 2 chest[facing=north]",
      ...(this.choice ? ["setblock -1 70 -2 chest[facing=south]"] : []),
      ...(this.spare
        ? [
            `item replace entity ${this.player} armor.head with minecraft:diamond_helmet`,
          ]
        : []),
      `item replace block ${this.chest} container.0 with minecraft:diamond_helmet`,
      "item replace block 0 70 2 container.8 with minecraft:bread 7",
      "scoreboard objectives add hurt minecraft.custom:minecraft.damage_taken",
      "scoreboard objectives add defeated minecraft.killed:minecraft.husk",
      "scoreboard objectives add lives deathCount",
      ...(this.task === "timber"
        ? [
            `scoreboard objectives add felled minecraft.mined:minecraft.${this.route?.config.tree}_log`,
            `scoreboard players set ${this.player} felled 0`,
          ]
        : []),
      `scoreboard players set ${this.player} hurt 0`,
      `scoreboard players set ${this.player} defeated 0`,
      `scoreboard players set ${this.player} lives 0`,
    ])
      await expectRconSuccess(this.server, command);
    if (this.threat === "separated") {
      // A live mob can approach the wall but cannot reach the player.
      for (const command of [
        "fill -4 70 -1 -3 72 1 glass",
        "fill -3 70 0 -3 71 0 air",
        'summon husk -2.5 70 0.5 {Tags:["trial"],PersistenceRequired:1b,IsBaby:0b}',
      ])
        await expectRconSuccess(this.server, command);
      await this.nearWall();
    }
    await this.require(
      `as ${this.player} at @s if block ~ 73 ~ spruce_planks if items block ${this.chest} container.0 minecraft:diamond_helmet ${this.spare ? "if items entity @s armor.head minecraft:diamond_helmet" : "unless items entity @s armor.head *"}`,
      "initial-room",
    );
    this.mark("inside");
  }

  private async nearWall() {
    await this.require(
      `at ${this.player} if entity @e[type=husk,tag=trial,distance=..4] if block -2 71 0 spruce_planks`,
      "missing-barrier-or-mob",
    );
    this.evidence.barrierChecks++;
  }

  watch() {
    return this.body.onEvent((event) => this.record(event));
  }

  record(event: PlayerBodyEvent) {
    this.route?.terrain?.record(event);
    const e = this.evidence;
    const stage = e.milestones.at(-1)?.stage;
    if (event.type === "operation_stalled") e.stalls++;
    if (
      event.type === "operation_failed" ||
      (event.type === "operation_completed" && event.status !== "successful")
    ) {
      // Record only the finite operation/status vocabulary, never error details.
      const status =
        event.type === "operation_failed" ? "failed" : event.status;
      const key = event.operation + "-" + status;
      e.unconfirmed[key] = (e.unconfirmed[key] ?? 0) + 1;
    }
    if (event.type === "bot_death") e.failure ??= "death";
    if (["bot_respawn", "disconnected", "reconnected"].includes(event.type))
      e.failure ??= "life-or-session-changed";
    if (event.type === "bot_damaged") {
      e.damaged++;
      if (stage !== "nearby") e.failure ??= "unexpected-damage";
      this.damagePending = true;
    }
    if (event.type === "operation_dispatched" && event.operation === "attack") {
      const now = performance.now();
      const continued =
        this.threat === "pressure" &&
        e.damaged >= 2 &&
        this.lastHit !== undefined &&
        event.entityId === this.lastHit &&
        now - this.responseAt <= 1500 &&
        this.followUps < 10;
      if ((!this.damagePending && !continued) || stage !== "nearby")
        e.failure ??= "unexpected-response";
      this.followUps = this.damagePending ? 0 : this.followUps + 1;
      this.responseAt = now;
      delete this.lastHit;
      this.damagePending = false;
      e.responses++;
    }
    if (event.type === "operation_completed" && event.status === "successful") {
      if (
        event.operation === "attack" &&
        event.observedEffect?.type === "entity_hit"
      )
        this.lastHit = event.observedEffect.entityId;
      if (event.operation === "window_transfer") e.transfers++;
      if (
        event.operation === "place" &&
        (stage === "response" || stage === "resumed")
      )
        e.placesAfterResponse++;
    }
  }

  private async equipped() {
    const state = await this.body.observe();
    if (
      state.window ||
      state.self.equipment.head?.name !== "diamond_helmet" ||
      this.evidence.transfers !== (this.spare ? 0 : 1)
    )
      this.fail("equipment-state");
    await this.require(
      `if items entity ${this.player} armor.head minecraft:diamond_helmet ${this.spare ? "if" : "unless"} items block ${this.chest} ${this.spare ? "container.0" : "container.*"} minecraft:diamond_helmet if items block 0 70 2 container.8 minecraft:bread[count=7]`,
      "equipment-server",
    );
  }

  async confirmEquipment() {
    while (performance.now() - this.start < 30000) {
      this.checkEvents();
      const state = await this.body.observe();
      if (
        !state.window &&
        state.self.equipment.head?.name === "diamond_helmet"
      ) {
        await this.equipped();
        if (this.threat === "separated") await this.nearWall();
        await this.route?.arm();
        this.mark("equipped");
        this.progressAt = performance.now();
        return;
      }
      await delay(100);
    }
    this.fail("equipment-timeout");
  }

  private async scores() {
    this.evidence.damageScore = await readScore(
      this.server,
      this.player,
      "hurt",
    );
    this.evidence.kills = await readScore(this.server, this.player, "defeated");
    this.evidence.deaths = await readScore(this.server, this.player, "lives");
  }

  async captureFailure(code: SmokeError["code"]) {
    this.evidence.failure ??= code;
    // Keep the primary failure even if the server is no longer reachable.
    if (this.evidence.failure === "death" || this.route?.evidence.terrain)
      await this.scores().catch(() => undefined);
  }

  checkWork(work: Work | null) {
    this.checkEvents();
    if (!work) this.fail("no-project");
    this.checkProject(work);
    if (this.route && !this.route.evidence.exitVerified) {
      const gate = this.route.evidence.passages.find((p) => !p.crossed);
      this.fail(
        !gate?.openSeen
          ? "exit-not-open"
          : !gate.threshold
            ? "threshold-unconfirmed"
            : "crossing-unconfirmed",
      );
    }
    if (work.status !== "complete") this.fail("work-" + work.status);
  }

  private checkProject(work: Work) {
    const first = this.initial;
    const { workId, dimension, origin, objective, targetLogs } = work;
    const mismatch = {
      identityChanged:
        !workId ||
        (!!first &&
          (workId !== first.workId ||
            dimension !== first.dimension ||
            objective !== first.objective ||
            targetLogs !== first.targetLogs ||
            origin.x !== first.origin.x ||
            origin.y !== first.origin.y ||
            origin.z !== first.origin.z)),
      ownerMissing: !work.owner,
      activityMismatch: work.activity !== this.task,
      attemptsRegressed: work.attempts < this.lastAttempts,
      changesRegressed: work.changes < this.lastChanges,
      siteChanged:
        !!this.site &&
        (this.site.x !== work.site?.x ||
          this.site.y !== work.site.y ||
          this.site.z !== work.site.z),
    };
    if (Object.values(mismatch).some(Boolean)) {
      projectInterruptions.set(this.evidence, mismatch);
      this.fail("project-changed");
    }
    this.initial ??= {
      workId,
      dimension,
      origin: { ...origin },
      objective,
      targetLogs,
    };
    this.site = work.site && { ...work.site };
    this.lastAttempts = work.attempts;
  }

  async observe(work: Work) {
    this.checkEvents();
    this.checkProject(work);
    // Work.changes tracks material changes. Looking around or retrying alone
    // must not reset this clock. Keep the longest gap even after a recovery.
    const now = performance.now();
    if (this.progressAt !== undefined) {
      this.evidence.longestProgressGapMs = Math.max(
        this.evidence.longestProgressGapMs,
        Math.round(now - this.progressAt),
      );
    }
    if (work.changes > this.lastChanges) this.progressAt = now;
    this.lastChanges = work.changes;

    const e = this.evidence;
    await this.route?.observe();
    switch (e.milestones.at(-1)?.stage) {
      case "equipped": {
        if (this.route) {
          if (this.route.evidence.exitVerified) this.mark("outside");
          break;
        }
        const p = await readServerPosition(this.server, this.player);
        if (p.x >= 4 && (await this.body.observe()).self.position.x >= 4)
          this.mark("outside");
        break;
      }
      case "outside": {
        if (this.task === "explore") {
          if (this.route && this.route.evidence.farthest >= 24)
            this.mark("outbound");
          break;
        }
        if (
          work.changes < 1 ||
          (await readInventoryCount(
            this.server,
            this.player,
            (this.route?.config.tree ?? "oak") + "_log",
            "#logs",
            "fixture",
          )) < 1
        )
          break;
        this.mark("harvest");
        if (this.threat === "encounter" || this.threat === "pressure") {
          // Keep default health under pressure. Bound only the brief contact case.
          const health = this.threat === "encounter" ? ",Health:0.5f" : "";
          await expectRconSuccess(
            this.server,
            `execute at ${this.player} run summon husk ~ ~ ~2.5 {Tags:["trial"],PersistenceRequired:1b,IsBaby:0b${health}}`,
          );
          await this.require(
            `at ${this.player} if entity @e[type=husk,tag=trial,distance=..4]`,
            "contact-missing",
          );
          this.mark("nearby");
        }
        break;
      }
      case "nearby":
        if (e.responses > 0) {
          await this.scores();
          if (e.kills === 1 && e.damageScore > 0) {
            this.changesAtResponse = work.changes;
            this.mark("response");
          }
        }
        break;
      case "response":
        if (work.changes > this.changesAtResponse && e.placesAfterResponse > 0)
          this.mark("resumed");
        break;
    }
  }

  // Camp callers must first verify all nine cells and the tool independently.
  async finish(work: Work) {
    this.checkProject(work);
    await this.scores();
    if (this.evidence.deaths !== 0) this.fail("death");
    await this.equipped();
    const e = this.evidence;
    if (this.threat === "separated")
      await this.require(
        "if entity @e[type=husk,tag=trial] if block -2 71 0 spruce_planks",
        "barrier-breached",
      );
    if (this.threat === "encounter" || this.threat === "pressure") {
      if (
        e.damaged < 1 ||
        e.damageScore <= 0 ||
        e.responses < 1 ||
        e.kills !== 1 ||
        e.placesAfterResponse < 1 ||
        e.milestones.at(-1)?.stage !== "resumed"
      )
        this.fail("contact-or-resumption-missing");
    } else if (
      e.damageScore !== 0 ||
      e.kills !== 0 ||
      e.damaged ||
      e.responses ||
      e.milestones.at(-1)?.stage !==
        (this.task === "explore" ? "outbound" : "harvest")
    )
      this.fail("control-mismatch");
    this.checkEvents();
    if (work.status !== "complete" || (this.task === "camp" && !this.site))
      this.fail("work-incomplete");
    if (
      this.task === "timber" &&
      (work.targetLogs !== 4 || work.lastLogs !== 4)
    )
      this.fail("timber-count");
    await this.route?.finish();
    this.checkEvents();
    this.mark(
      this.task === "camp"
        ? "built"
        : this.task === "timber"
          ? "gathered"
          : "returned",
    );
  }
}
