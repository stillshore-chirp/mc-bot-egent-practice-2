import { expect, it, vi } from "vitest";
import { LocalRcon } from "../e2e/local-rcon.js";
import { pickupFailureStage } from "../e2e/probe-cases.js";
import { readInventoryCount } from "../e2e/server-checks.js";
import { failTimberPickup } from "../e2e/ordeal-timber.js";

it.each([
  ["entity_removed", 1, "pickup-gone-one"],
  ["path_failed", 0, "pickup-path-none"],
  ["target_unobservable", 3, "pickup-unseen-many"],
  ["deadline_expired", undefined, "pickup-timeout-unread"],
  [undefined, undefined, "pickup-unknown-unread"],
] as const)(
  "rejects unconfirmed timber pickup (%s, %s) and reports only the fixed stage",
  async (outcome, logs, expected) => {
    const stages: string[] = [];
    await expect(
      failTimberPickup(
        outcome,
        async () => {
          if (logs === undefined) throw new Error("read failed");
          return logs;
        },
        (stage) => stages.push(stage),
      ),
    ).rejects.toMatchObject({ code: "ITEM_COLLECTION_NOT_CONFIRMED" });
    expect(stages).toEqual([expected]);
    expect(pickupFailureStage("ordeal-stage " + expected + "\n")).toBe(
      expected,
    );
    expect(
      pickupFailureStage("ordeal-stage " + expected + " extra"),
    ).toBeUndefined();
    expect(expected).toMatch(/^[a-zA-Z-]{1,24}$/u);
  },
);

it("distinguishes an absent player from a measured zero", async () => {
  const rcon = new LocalRcon(1, "test");
  let score = 0;
  let online = false;
  vi.spyOn(rcon, "command").mockImplementation(async (command) => {
    if (command.startsWith("scoreboard players set "))
      score = Number(command.split(" ").at(-1));
    if (command.startsWith("execute as ") && online) score = 0;
    return "Score #logs is " + String(score);
  });
  const count = () =>
    readInventoryCount(rcon, "tester", "birch_log", "#logs", "fixture");
  await expect(count()).rejects.toMatchObject({
    code: "SERVER_READBACK_MISMATCH",
  });
  online = true;
  await expect(count()).resolves.toBe(0);
});
