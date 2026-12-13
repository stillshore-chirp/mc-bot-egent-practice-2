import { describe, expect, it } from "vitest";
import {
  mobEvidence,
  mobPassed,
  mobTrials,
  selectMobs,
} from "../e2e/mob-trial.js";
describe("isolated encounter outcomes", () => {
  it("partitions all cases exactly once and fails closed without evidence", () => {
    const names = Object.keys(mobTrials);
    expect(selectMobs("mobs")).toEqual(names);
    expect(
      ["distance", "survival", "contact"]
        .flatMap((group) => selectMobs("mobs-" + group) ?? [])
        .sort(),
    ).toEqual(names.sort());
    for (const key of selectMobs("mobs") ?? [])
      expect(mobPassed(mobEvidence(key))).toBe(false);
  });
  it("requires server defense, confirmed use, craft and subsequent cover", () => {
    const pass = {
      ...mobEvidence("mob-craft"),
      health: 20,
      shield: true,
      stage: "covered",
      movement: 1,
      raised: 1,
      released: 1,
      confirmedGuards: 1,
      blocked: 40,
      cover: true,
      crafts: 1,
    };
    expect(mobPassed(pass)).toBe(true);
    for (const change of [
      { confirmedGuards: 0 },
      { blocked: 0 },
      { crafts: 0 },
      { shield: false },
      { cover: false },
      { attacks: 1 },
    ])
      expect(mobPassed({ ...pass, ...change })).toBe(false);
  });
  it("rejects partial recovery, premature return and mere completion of the original task", () => {
    const pass = {
      ...mobEvidence("mob-pursuit"),
      health: 14,
      stage: "resumed",
      food: 16,
      foodAfter: 20,
      healthAtReturn: 16,
      minHealth: 9,
      attacks: 3,
      hits: 3,
      kills: 1,
      armed: true,
      logs: 4,
      completed: true,
      movement: 4,
      damaged: 1,
      damageScore: 30,
      maxRetreat: 9,
      meals: 1,
    };
    expect(mobPassed(pass)).toBe(true);
    for (const change of [
      { foodAfter: 16 },
      { healthAtReturn: 15 },
      { damageScore: 0 },
      { minHealth: 12 },
      { damaged: 0 },
      { maxRetreat: 0 },
      { meals: 0 },
      { kills: 0 },
      { hits: 0 },
      { logs: 3 },
      { deaths: 1 },
      { failure: "wrong-contact" },
    ])
      expect(mobPassed({ ...pass, ...change })).toBe(false);
  });
  it("does not equate a pending shield command or an ordinary walk with a safe interruption", () => {
    const stop = {
      ...mobEvidence("mob-stop"),
      health: 20,
      stage: "stopped",
      stopped: true,
      raised: 1,
      released: 1,
      blocked: 60,
    };
    expect(mobPassed(stop)).toBe(false);
    expect(mobPassed({ ...stop, shieldAtStop: true })).toBe(true);
    const exit = {
      ...mobEvidence("mob-creeper"),
      health: 20,
      stage: "retreated",
      movement: 1,
      maxRetreat: 7,
      separation: 8,
    };
    expect(mobPassed(exit)).toBe(false);
    expect(mobPassed({ ...exit, interrupted: true })).toBe(true);
  });
});
