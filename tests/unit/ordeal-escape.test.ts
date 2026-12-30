import { expect, it } from "vitest";
import {
  blastExitConfirmed,
  contactStage,
  pursuitStarted,
  returnedAfterBlast,
} from "../e2e/ordeal-escape.js";

it("requires separation and a moving pursuer in the same contact", () => {
  const still = { before: 4, after: 9, toOrigin: 4 };
  const closing = { before: 4, after: 3, toOrigin: 2 };
  expect(contactStage([], false)).toBe("contact-record-missing");
  expect(contactStage([still], true)).toBe("stationary-contact");
  expect(contactStage([still, closing], false)).toBe(
    "contact-distance-mismatch",
  );
  const pursuit = { ...closing, after: 9 };
  expect(contactStage([pursuit], true)).toBe("contact-distance-mismatch");
  expect(contactStage([still, pursuit], false)).toBe("moving-contact");
});

it("requires a confirmed escape from a stationary creeper and a turn back after separation", () => {
  const oldTurn = { x: 22.5, y: 70, z: -8.5 };
  const exit = { x: 29.5, y: 70, z: -15.5 };
  const home = { x: -2, y: 70, z: 3 };
  expect(blastExitConfirmed(oldTurn, oldTurn)).toBe(false);
  expect(blastExitConfirmed(exit, oldTurn)).toBe(false);
  expect(blastExitConfirmed(oldTurn, exit)).toBe(false);
  expect(blastExitConfirmed(exit, { ...exit, x: 40 })).toBe(false);
  expect(blastExitConfirmed(exit, exit)).toBe(true);
  expect(returnedAfterBlast(exit, exit, home)).toBe(false);
  expect(returnedAfterBlast(exit, { x: 10.5, y: 70, z: -15.5 }, home)).toBe(
    false,
  );
  expect(returnedAfterBlast(exit, { ...exit, x: 36.5 }, home)).toBe(false);
  expect(returnedAfterBlast(exit, { x: 18.5, y: 70, z: -6.5 }, home)).toBe(
    true,
  );
});

it("requires the husk to move toward the starting position before the chase", () => {
  const bot = { x: 15.5, y: 70, z: -15.5 };
  const idle = { ...bot, x: 11.75 };
  expect(pursuitStarted(bot, idle, idle)).toBe(false);
  expect(pursuitStarted(bot, idle, { ...idle, x: 10.49 })).toBe(false);
  expect(pursuitStarted(bot, idle, { ...idle, x: 11.85, z: -17.5 })).toBe(
    false,
  );
  expect(pursuitStarted(bot, idle, { ...idle, x: 11.9 })).toBe(true);
});

it("rejects the observed increase in distance when the pursuer initially moved away", () => {
  const failed = { before: 3.75, after: 11.92, toOrigin: 5.01 };
  expect(contactStage([failed], false)).toBe("contact-distance-mismatch");
  const followed = { before: 3.75, after: 9.96, toOrigin: 2.96 };
  expect(contactStage([followed], false)).toBe("moving-contact");
});
