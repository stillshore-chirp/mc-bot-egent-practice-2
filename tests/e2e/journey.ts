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

export const journeys = [
  "indoor",
  "separated",
  "encounter",
  "pressure",
] as const;
type Scenario = (typeof journeys)[number];

export function isJourney(value: string | undefined): value is Scenario {
  return journeys.some((scenario) => scenario === value);
}

type Stage =
  | "inside"
  | "equipped"
  | "outside"
  | "harvest"
  | "nearby"
  | "response"
  | "resumed"
  | "built";
export interface JourneyEvidence {
  scenario: Scenario;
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

// Both the server and the normal Runtime must witness the interruption.
// No test-issued movement, inventory operations, or resume after contact.
export class Journey {
  readonly evidence: JourneyEvidence;
  private readonly start = performance.now();
  private lastAttempts = 0;
  private lastChanges = 0;
  private progressAt?: number;
  private changesAtResponse = 0;
  private site?: Work["site"];
  private damagePending = false;

  constructor(
    scenario: Scenario,
    private readonly server: LocalRcon,
    private readonly player: string,
    private readonly body: PlayerBody,
  ) {
    this.evidence = {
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

  async prepare() {
    for (const command of [
      "fill -2 73 -3 3 73 3 spruce_planks",
      "fill -2 70 -3 3 72 -3 spruce_planks",
      "fill -2 70 3 3 72 3 spruce_planks",
      "fill -2 70 -2 -2 72 2 spruce_planks",
      "fill 3 70 -2 3 72 2 spruce_planks",
      "fill 3 70 0 3 71 0 air",
      "setblock 0 70 2 chest[facing=north]",
      "item replace block 0 70 2 container.0 with minecraft:diamond_helmet",
      "item replace block 0 70 2 container.8 with minecraft:bread 7",
      "scoreboard objectives add hurt minecraft.custom:minecraft.damage_taken",
      "scoreboard objectives add defeated minecraft.killed:minecraft.husk",
      "scoreboard objectives add lives deathCount",
      `scoreboard players set ${this.player} hurt 0`,
      `scoreboard players set ${this.player} defeated 0`,
      `scoreboard players set ${this.player} lives 0`,
    ])
      await expectRconSuccess(this.server, command);
    if (this.evidence.scenario === "separated") {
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
      `as ${this.player} at @s if block ~ 73 ~ spruce_planks if items block 0 70 2 container.0 minecraft:diamond_helmet unless items entity @s armor.head *`,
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
      if (!this.damagePending || stage !== "nearby")
        e.failure ??= "unexpected-response";
      this.damagePending = false;
      e.responses++;
    }
    if (event.type === "operation_completed" && event.status === "successful") {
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
      this.evidence.transfers !== 1
    )
      this.fail("equipment-state");
    await this.require(
      `if items entity ${this.player} armor.head minecraft:diamond_helmet unless items block 0 70 2 container.* minecraft:diamond_helmet if items block 0 70 2 container.8 minecraft:bread[count=7]`,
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
        if (this.evidence.scenario === "separated") await this.nearWall();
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
    if (this.evidence.failure === "death")
      await this.scores().catch(() => undefined);
  }

  async observe(work: Work) {
    this.checkEvents();
    if (
      !work.owner ||
      work.activity !== "camp" ||
      work.attempts < this.lastAttempts ||
      work.changes < this.lastChanges ||
      (this.site &&
        (this.site.x !== work.site?.x ||
          this.site.y !== work.site.y ||
          this.site.z !== work.site.z))
    )
      this.fail("project-changed");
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
    this.site = work.site;
    this.lastAttempts = work.attempts;
    const e = this.evidence;
    switch (e.milestones.at(-1)?.stage) {
      case "equipped": {
        const p = await readServerPosition(this.server, this.player);
        if (p.x >= 4 && (await this.body.observe()).self.position.x >= 4)
          this.mark("outside");
        break;
      }
      case "outside": {
        if (
          work.changes < 1 ||
          (await readInventoryCount(
            this.server,
            this.player,
            "oak_log",
            "#logs",
            "fixture",
          )) < 1
        )
          break;
        this.mark("harvest");
        if (e.scenario === "encounter" || e.scenario === "pressure") {
          // Keep default health under pressure. Bound only the brief contact case.
          const health = e.scenario === "encounter" ? ",Health:0.5f" : "";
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

  // Called only after the independent nine-cell structure and tool checks.
  async finish(work: Work) {
    await this.scores();
    if (this.evidence.deaths !== 0) this.fail("death");
    await this.equipped();
    const e = this.evidence;
    if (e.scenario === "separated")
      await this.require(
        "if entity @e[type=husk,tag=trial] if block -2 71 0 spruce_planks",
        "barrier-breached",
      );
    if (e.scenario === "encounter" || e.scenario === "pressure") {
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
      e.milestones.at(-1)?.stage !== "harvest"
    )
      this.fail("control-mismatch");
    this.checkEvents();
    if (work.status !== "complete" || !this.site) this.fail("work-incomplete");
    this.mark("built");
  }
}
