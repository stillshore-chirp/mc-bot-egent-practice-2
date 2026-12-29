import { expect, it } from "vitest";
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
    expect(expected).toMatch(/^[a-zA-Z-]{1,24}$/u);
  },
);
