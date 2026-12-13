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
      ["distance", "survival", "contact", "finish", "refuge"]
        .flatMap((group) => selectMobs("mobs-" + group) ?? [])
        .sort(),
    ).toEqual(names.sort());
    for (const key of selectMobs("mobs") ?? [])
      expect(mobPassed(mobEvidence(key))).toBe(false);
  });
  it("rejects a missing kill, an unconfirmed second target or work done before clearing", () => {
    const win = {
      ...mobEvidence("mob-pair"),
      health: 14,
      encounterStarted: true,
      stage: "resumed",
      completed: true,
      logs: 4,
      digAfterClear: true,
      interrupted: true,
      armed: true,
      attacks: 6,
      hits: 3,
      secondHits: 3,
      kills: 1,
      secondKills: 1,
      present: 2,
    };
    expect(mobPassed(win)).toBe(true);
    for (const patch of [
      { present: 1 },
      { attacks: 5 },
      { secondKills: 0 },
      { secondHits: 0 },
      { survivors: 1 },
      { logsAtClear: 4 },
      { digAfterClear: false },
      { interrupted: false },
      { deaths: 1 },
      { failure: "changed-project" },
      { failure: "early-work" },
    ])
      expect(mobPassed({ ...win, ...patch })).toBe(false);
    const single = { ...win, present: 1, secondHits: 0, secondKills: 0 };
    const recovery = {
      ...single,
      scenario: "mob-fuse" as const,
      species: "creeper" as const,
      meals: 1,
      food: 16,
      foodAfter: 20,
      minHealth: 9,
      healthAtContact: 16,
      maxRetreat: 7,
    };
    expect(mobPassed(recovery)).toBe(true);
    for (const patch of [
      { kills: 0 },
      { meals: 0 },
      { healthAtContact: 15 },
      { hits: 0 },
      { maxRetreat: 1 },
    ])
      expect(mobPassed({ ...recovery, ...patch })).toBe(false);
    for (const key of ["mob-skeleton", "mob-stray"] as const) {
      const guarded = {
        ...single,
        scenario: key,
        species: mobTrials[key],
        shield: true,
        blocked: 34,
        confirmedGuards: 1,
      };
      expect(mobPassed(guarded)).toBe(true);
      expect(mobPassed({ ...guarded, blocked: 0 })).toBe(false);
    }
  });
  it("requires sustained safety with the same live threats and no unsafe resumption", () => {
    const safe = {
      ...mobEvidence("mob-depleted"),
      health: 9,
      minHealth: 9,
      stage: "safe",
      encounterStarted: true,
      stableMs: 8000,
      survivors: 2,
      present: 2,
      movement: 2,
      separation: 6,
      maxRetreat: 8,
    };
    expect(mobPassed(safe)).toBe(true);
    for (const patch of [
      { stableMs: 7999 },
      { survivors: 1 },
      { attacks: 1 },
      { logs: 1 },
      { separation: 3 },
      { completed: true },
      { failure: "unsafe-return" },
    ])
      expect(mobPassed({ ...safe, ...patch })).toBe(false);
    const covered = {
      ...safe,
      scenario: "mob-ravine" as const,
      species: "skeleton" as const,
      health: 20,
      minHealth: 20,
      present: 1,
      survivors: 1,
      cover: true,
      shield: true,
    };
    expect(mobPassed(covered)).toBe(true);
    expect(mobPassed({ ...covered, cover: false })).toBe(false);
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
