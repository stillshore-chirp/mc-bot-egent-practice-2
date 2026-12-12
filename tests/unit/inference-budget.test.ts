import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import {
  InferenceBudget,
  defaultLimits,
} from "../../src/player/inference-budget.js";
import { CompanionStore } from "../../src/player/store.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("inference admission", () => {
  it("charges before a response, survives reopen and separates chat", () => {
    const dir = mkdtempSync(join(tmpdir(), "budget-"));
    try {
      const path = join(dir, "budget.db");
      const first = CompanionStore.open(path);
      first.inferenceBudget().reserve("autonomous", 500);
      first.close();
      const second = CompanionStore.open(path);
      const b = second.inferenceBudget();
      expect(() => b.reserve("autonomous", 1)).toThrow("cooldown");
      b.reserve("autonomous", 1, true);
      expect(() => b.reserve("autonomous", 1, true)).toThrow("no_progress");
      b.reserve("conversation", 1);
      expect(b.status()).toMatchObject({
        autoDayLeft: 22,
        chatDayLeft: 119,
        lastBlock: "no_progress",
      });
      b.progress();
      b.reserve("autonomous", 1, true);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("checks both sliding windows, oversized inputs and disabled automation", () => {
    const db = new Database(":memory:");
    let now = 0;
    const b = new InferenceBudget(
      db,
      {
        ...defaultLimits,
        conversationHour: 1,
        conversationDay: 2,
        autonomousDay: 0,
      },
      () => now,
    );
    expect(() => b.reserve("autonomous", 1)).toThrow("day");
    expect(() => b.reserve("conversation", 160001)).toThrow("input_size");
    b.reserve("conversation", 1);
    now = 3599999;
    expect(() => b.reserve("conversation", 1)).toThrow("hour");
    now++;
    b.reserve("conversation", 1);
    now = 86399999;
    expect(() => b.reserve("conversation", 1)).toThrow("day");
    now++;
    b.reserve("conversation", 1);
    db.close();
  });
});
