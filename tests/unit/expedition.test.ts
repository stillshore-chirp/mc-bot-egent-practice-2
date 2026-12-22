import { expect, it } from "vitest";
import {
  account,
  observeUse,
  prepare,
  remaining,
  supplies,
  remoteSurvey,
} from "../../src/control/expedition.js";
import { roomSchema } from "../../src/control/model.js";
import type { Context } from "../../src/control/planning.js";
const live = (torch: number) =>
  ({
    dimension: "overworld",
    health: 20,
    stock: { torch },
  }) as unknown as Context;
it.each([0, 29, 30, 31])("keeps a single order at %i", (n) => {
  const s = roomSchema.parse({});
  s.mode = "auto";
  prepare(s, live(n), 1);
  prepare(s, live(n), 2);
  expect(remaining(s)).toBe(n > 30 ? 0 : 128);
  expect(s.expedition?.started).toBe(n > 30 ? undefined : 1);
});
it("credits fresh gains once and survives consumption, storage and reconnect", () => {
  const s = roomSchema.parse({});
  s.mode = "auto";
  prepare(s, live(30), 1);
  account(s, "withdrawn", { torch: 30 }, { torch: 62 }, 32, 2);
  account(s, "made", { torch: 62 }, { torch: 62 }, 4, 3);
  account(s, "used", { torch: 62 }, { torch: 61 }, 1, 4);
  account(s, "deposited", { torch: 61 }, { torch: 53 }, 8, 5);
  account(s, "returned", { torch: 53 }, { torch: 61 }, 8, 6);
  const r = roomSchema.parse(s);
  prepare(r, live(61), 7);
  expect(remaining(r)).toBe(96);
  account(r, "made", { torch: 61 }, { torch: 125 }, 64, 8);
  account(r, "made", { torch: 125 }, { torch: 157 }, 32, 9);
  expect(r.expedition).toMatchObject({
    finished: 9,
    initial: 30,
    used: 1,
    made: 96,
    withdrawn: 32,
  });
  prepare(r, live(31), 10);
  expect(remaining(r)).toBe(0);
  prepare(r, live(30), 11);
  expect(remaining(r)).toBe(128);
});
it("separates the risk reserve from the longer production run", () => {
  expect(supplies({ bread: 4, torch: 8 }, false).ready).toBe(true);
  expect(supplies({ bread: 4, torch: 24 }, true).ready).toBe(false);
  expect(supplies({ bread: 8, torch: 23 }, true).ready).toBe(false);
  expect(supplies({ bread: 6, cooked_beef: 2, torch: 24 }, true).ready).toBe(
    true,
  );
});

it("records only the isolated change before the next operation", async () => {
  for (const delay of [0, 3, 12]) {
    let calls = 0;
    const consumed = await observeUse(
      live(39),
      () => live(calls >= delay ? 38 : 39),
      () => true,
      () => true,
      async () => {
        calls++;
      },
    );
    expect(consumed?.torch).toBe(delay <= 10 ? 38 : undefined);
    expect(calls).toBe(Math.min(delay, 10));
  }
  for (const invalid of [live(40), live(37), { ...live(38), health: 0 }]) {
    expect(
      await observeUse(
        live(39),
        () => invalid,
        () => true,
        () => true,
      ),
    ).toBeUndefined();
  }
  expect(
    await observeUse(
      live(39),
      () => live(38),
      () => false,
      () => true,
      () => Promise.resolve(),
    ),
  ).toBeUndefined();
  expect(
    await observeUse(
      live(39),
      () => live(38),
      () => true,
      () => false,
    ),
  ).toBeUndefined();
});

it("requires provisions before the first deep or distant survey, never for an exit", () => {
  const home = { x: 0, y: 64, z: 0 };
  const s = roomSchema.parse({ landmarks: { home } });
  const c = { ...live(32), position: home };
  const step = { survey: { ...home, x: 10 }, returning: false };
  expect(remoteSurvey(s, c, step)).toBe(false);
  expect(remoteSurvey(s, c, { ...step, stairStart: true })).toBe(true);
  expect(remoteSurvey(s, c, { ...step, survey: { ...home, x: 48 } })).toBe(
    true,
  );
  expect(remoteSurvey(s, c, { ...step, survey: { ...home, y: 56 } })).toBe(
    true,
  );
  expect(
    remoteSurvey(s, c, { ...step, returning: true, stairStart: true }),
  ).toBe(false);
  expect(
    remoteSurvey(
      s,
      { ...c, position: { ...home, y: 50 } },
      { ...step, stairStart: true },
    ),
  ).toBe(false);
});
