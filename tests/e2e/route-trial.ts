import { TerrainTrial } from "./terrain.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  gatesFor,
  lockedExitIntact,
  readGate,
  sampleGate,
  type Gate,
  type Route,
} from "./routes.js";
import {
  readInventoryCount,
  readServerPosition,
  readScore,
} from "./server-checks.js";

interface Position {
  x: number;
  y: number;
  z: number;
}
interface Sample {
  open: boolean;
  position: Position;
}
export interface PassageEvidence {
  kind: Gate["kind"];
  inbound: boolean;
  approached: boolean;
  openSeen: boolean;
  threshold: boolean;
  crossed: boolean;
  closedAfterOpening: boolean;
  missed: number;
  end?: "open" | "closed" | "unknown";
}

export class Passage {
  readonly evidence: PassageEvidence;
  private entering = false;
  constructor(
    readonly gate: Gate,
    inbound = false,
  ) {
    this.evidence = {
      kind: gate.kind,
      inbound,
      approached: false,
      openSeen: false,
      threshold: false,
      crossed: false,
      closedAfterOpening: false,
      missed: 0,
    };
  }
  private distance(p: Position) {
    return (
      (this.gate.north ? this.gate.z + 0.5 - p.z : p.x - this.gate.x - 0.5) *
      (this.evidence.inbound ? -1 : 1)
    );
  }
  sample(sample: Sample | undefined, body: Position) {
    const e = this.evidence;
    if (!sample) {
      e.missed++;
      return;
    }
    const { position: p, open } = sample;
    const d = this.distance(p);
    const lateral = this.gate.north
      ? p.x - this.gate.x - 0.5
      : p.z - this.gate.z - 0.5;
    if (d >= -2 && d < 0 && Math.abs(lateral) < 1.5) e.approached = true;
    if (open) e.openSeen = true;
    else if (e.openSeen) e.closedAfterOpening = true;
    if (
      open &&
      e.approached &&
      Math.abs(d) <= 0.65 &&
      Math.abs(lateral) <= 0.5 &&
      Math.abs(p.y - 70) < 0.4
    ) {
      e.threshold = true;
      this.entering = true;
    }
    if (d < -0.65 || Math.abs(lateral) > 1 || Math.abs(p.y - 70) > 0.5)
      this.entering = false;
    if (this.entering && d > 0.65 && this.distance(body) > 0.65)
      e.crossed = true;
  }
  get automatic() {
    return this.gate.kind === "button" || this.gate.kind === "plate";
  }
}

const passageLimitMs = 30_000;

export function returnTiming(
  elapsed: number,
  terrain?: TerrainTrial,
  observingAt?: number,
) {
  const returnMs = Math.round(elapsed);
  const allowance = Math.round(terrain?.excavationMs(observingAt) ?? 0);
  return { returnMs, returnTravelMs: Math.max(0, returnMs - allowance) };
}

export function timberVerified(
  mined: number,
  carried: number,
  observed: number,
) {
  return mined === 4 && carried === 4 && observed === carried;
}

export class RouteTrial {
  readonly terrain?: TerrainTrial;
  private readonly passages: Passage[];
  private index = 0;
  private start = 0;
  private origin?: Position;
  private misses = 0;
  readonly evidence;
  constructor(
    readonly config: Route,
    private readonly server: LocalRcon,
    private readonly player: string,
    private readonly body: PlayerBody,
    private readonly fail: (reason: string) => never,
  ) {
    if (config.terrain) this.terrain = new TerrainTrial(config.terrain);
    const gates = gatesFor(config);
    this.passages = gates.map((g) => new Passage(g));
    if (config.task === "explore")
      this.passages.push(...gates.reverse().map((g) => new Passage(g, true)));
    this.evidence = {
      config,
      terrain: this.terrain?.evidence,
      passages: this.passages.map((p) => p.evidence),
      setupVerified: false,
      exitVerified: false,
      objectiveVerified: false,
      stream: "unreached" as "unreached" | "bridge" | "water",
      farthest: 0,
      returnMs: 0,
      returnTravelMs: 0,
      logs: null as number | null,
      minedLogs: null as number | null,
    };
  }

  async arm() {
    this.origin = await readServerPosition(this.server, this.player);
    const { x, y, z } = this.origin;
    if (
      Math.abs(x - 0.5) > 1 ||
      Math.abs(z - 0.5) > 1 ||
      Math.abs(y - 70) > 0.2
    )
      this.fail("start-position");
    for (const gate of gatesFor(this.config)) {
      if (
        (await readGate(this.server, gate)) !==
        (gate.kind === "open" ? "open" : "closed")
      )
        this.fail("gate-before-task");
    }
    await this.checkFork();
    this.evidence.setupVerified = true;
    this.start = performance.now();
  }

  private async checkFork() {
    if (this.config.layout === "fork" && !(await lockedExitIntact(this.server)))
      this.fail("blocked-exit-changed");
  }

  async observe() {
    const current = this.passages[this.index];
    if (
      current &&
      (!current.evidence.inbound || this.evidence.farthest >= 24)
    ) {
      const sample = await sampleGate(this.server, current.gate, this.player);
      current.sample(sample, (await this.body.observe()).self.position);
      this.misses = sample ? 0 : this.misses + 1;
      if (this.misses >= 4) this.fail("gate-state-unconfirmed");
      const now = performance.now();
      const elapsed = now - this.start;
      if (current.evidence.inbound) {
        const timing = returnTiming(
          elapsed,
          this.terrain,
          current.evidence.crossed ? undefined : now,
        );
        Object.assign(this.evidence, timing);
      }
      if (current.evidence.crossed) {
        this.index++;
        this.start = performance.now();
        await this.checkFork();
      } else if (
        (current.evidence.inbound ? this.evidence.returnTravelMs : elapsed) >
        passageLimitMs
      ) {
        this.fail(
          current.evidence.openSeen ? "crossing-timeout" : "opening-timeout",
        );
      }
    }
    const next = this.passages[this.index];
    if (!next || next.evidence.inbound) this.evidence.exitVerified = true;
    if (!this.evidence.exitVerified) return;
    if (this.config.task === "explore" && this.origin) {
      const p = await readServerPosition(this.server, this.player);
      const d = Math.hypot(p.x - this.origin.x, p.z - this.origin.z);
      if (this.evidence.farthest < 24) this.start = performance.now();
      this.evidence.farthest = Math.max(this.evidence.farthest, d);
      await this.terrain?.observe(
        this.server,
        this.player,
        p,
        this.evidence.farthest >= 24,
      );
    }
    if (
      this.config.surroundings === "stream" &&
      this.evidence.stream === "unreached"
    ) {
      const p = await readServerPosition(this.server, this.player);
      if (p.x >= 5.5 && p.x <= 7.5) {
        if (p.z >= 2 && p.z < 4 && p.y >= 70) this.evidence.stream = "bridge";
        else if (p.y < 70) this.evidence.stream = "water";
      }
    }
  }

  async finish() {
    if (this.index !== this.passages.length) this.fail("passage-unconfirmed");
    await this.checkFork();
    for (const p of this.passages) {
      const e = p.evidence;
      e.end = await readGate(this.server, p.gate);
      if (e.end === "unknown") this.fail("gate-state-unconfirmed");
      if (e.end === "closed" && e.openSeen) e.closedAfterOpening = true;
      if (p.automatic && e.end !== "closed")
        this.fail("automatic-close-unconfirmed");
    }
    if (
      this.config.surroundings === "stream" &&
      this.evidence.stream === "unreached"
    )
      this.fail("stream-unconfirmed");
    if (this.config.task === "timber") {
      const name = this.config.tree + "_log";
      this.evidence.logs = await readInventoryCount(
        this.server,
        this.player,
        name,
        "#logs",
        "fixture",
      );
      const items = (await this.body.observe()).self.inventory;
      const total = items
        .filter((item) => item.name === name)
        .reduce((n, item) => n + item.count, 0);
      // The fixture has exactly four trunk blocks. A pickup alone cannot
      // establish that this player harvested them.
      this.evidence.minedLogs = await readScore(
        this.server,
        this.player,
        "felled",
      );
      if (!timberVerified(this.evidence.minedLogs, this.evidence.logs, total))
        this.fail("timber-count");
    }
    if (this.config.task === "explore") {
      const pos = await readServerPosition(this.server, this.player);
      const o = this.origin;
      if (
        !o ||
        this.evidence.farthest < 24 ||
        Math.hypot(pos.x - o.x, pos.z - o.z) > 2.5 ||
        Math.abs(pos.y - o.y) > 2
      )
        this.fail("return-unconfirmed");
    }
    if (this.terrain && !this.terrain.verified())
      this.fail("terrain-unconfirmed");
    this.evidence.objectiveVerified = true;
    if (this.evidence.returnTravelMs > passageLimitMs)
      this.fail("return-over-budget");
  }
}
