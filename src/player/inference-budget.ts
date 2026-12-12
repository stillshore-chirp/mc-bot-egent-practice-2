import type Database from "better-sqlite3";

export interface InferenceLimits {
  autonomousHour: number;
  autonomousDay: number;
  conversationHour: number;
  conversationDay: number;
}

export const defaultLimits: InferenceLimits = {
  autonomousHour: 6,
  autonomousDay: 24,
  conversationHour: 40,
  conversationDay: 120,
};

type Lane = "autonomous" | "conversation";
type Reason = "hour" | "day" | "no_progress" | "cooldown" | "input_size";
export class InferenceBlocked extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

export interface BudgetStatus {
  autoHourLeft: number;
  autoDayLeft: number;
  chatHourLeft: number;
  chatDayLeft: number;
  lastBlock: Reason | null;
}

const hour = 3_600_000;

// Reserve before network I/O. Missing telemetry, cancellations and crashes
// never refund an attempt. Persist counts only, independently of the journal.
export class InferenceBudget {
  private lastBlock: Reason | null = null;
  constructor(
    private readonly db: Database.Database,
    private readonly limits = defaultLimits,
    private readonly clock = Date.now,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS companion_inference (
      lane TEXT NOT NULL, at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS companion_idle (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), attempts INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO companion_idle VALUES(1,0);`);
  }

  progress(): void {
    this.db
      .prepare(
        "UPDATE companion_idle SET attempts=0 WHERE singleton=1 AND attempts>0",
      )
      .run();
  }

  private remaining(lane: Lane, now: number) {
    const row = this.db
      .prepare<
        [number, Lane, number],
        { recent: number; daily: number; last: number | null }
      >(
        "SELECT COUNT(*) FILTER (WHERE at_ms>?) recent, COUNT(*) daily, MAX(at_ms) last FROM companion_inference WHERE lane=? AND at_ms>?",
      )
      .get(now - hour, lane, now - 24 * hour);
    if (!row) throw new Error("Budget counters unavailable");
    return {
      hour: Math.max(0, this.limits[`${lane}Hour`] - row.recent),
      day: Math.max(0, this.limits[`${lane}Day`] - row.daily),
      last: row.last,
    };
  }

  reserve(lane: Lane, inputBytes: number, registryFollowup = false): void {
    const reason = this.db
      .transaction((): Reason | null => {
        if (inputBytes > 160_000) return "input_size";
        const now = this.clock();
        this.db
          .prepare("DELETE FROM companion_inference WHERE at_ms<=?")
          .run(now - 24 * hour);
        const left = this.remaining(lane, now);
        if (!left.day) return "day";
        if (!left.hour) return "hour";
        if (lane === "autonomous") {
          const idle = this.db
            .prepare<[], { attempts: number }>(
              "SELECT attempts FROM companion_idle WHERE singleton=1",
            )
            .get();
          if (!idle) throw new Error("Progress counter unavailable");
          if (idle.attempts >= 2) return "no_progress";
          if (
            !registryFollowup &&
            left.last !== null &&
            now - left.last < 180_000
          )
            return "cooldown";
          this.db
            .prepare(
              "UPDATE companion_idle SET attempts=attempts+1 WHERE singleton=1",
            )
            .run();
        }
        this.db
          .prepare("INSERT INTO companion_inference VALUES(?,?)")
          .run(lane, now);
        return null;
      })
      .immediate();
    if (reason) {
      this.lastBlock = reason;
      throw new InferenceBlocked(reason);
    }
  }

  status(): BudgetStatus {
    const now = this.clock();
    const a = this.remaining("autonomous", now),
      c = this.remaining("conversation", now);
    return {
      autoHourLeft: a.hour,
      autoDayLeft: a.day,
      chatHourLeft: c.hour,
      chatDayLeft: c.day,
      lastBlock: this.lastBlock,
    };
  }
}
