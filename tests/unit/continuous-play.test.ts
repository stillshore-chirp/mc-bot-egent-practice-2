import { describe, expect, it, vi } from "vitest";

import type {
  PlayerBody,
  PlayerBodyEvent,
} from "../../src/minecraft/player-body.js";
import type { Work } from "../../src/player/fieldwork.js";
import { isJourney, Journey, type journeys } from "../e2e/journey.js";
import type { LocalRcon } from "../e2e/local-rcon.js";

const hit = {
  type: "bot_damaged",
  at: "",
  source: null,
  confidence: "unknown",
} as const;
const reaction = {
  type: "operation_dispatched",
  operation: "attack",
  operationId: "r",
  at: "",
} as const;
const placed = {
  type: "operation_completed",
  operation: "place",
  status: "successful",
  operationId: "p",
  at: "",
} as const;
const transfer = { ...placed, operation: "window_transfer" } as const;
const work = {
  owner: true,
  activity: "camp",
  attempts: 2,
  changes: 1,
  status: "active",
  site: { x: 9, y: 70, z: 0 },
} as Work;

async function setup(scenario: (typeof journeys)[number]) {
  const scores: Record<string, number> = {
    fixture: 1,
    hurt: 0,
    defeated: 0,
    lives: 0,
  };
  const server = {
    command: vi.fn(async (command: string) => {
      if (command.startsWith("data get entity")) return "[7d, 70d, 0d]";
      const get = /^scoreboard players get (\S+) (\S+)$/.exec(command);
      if (get?.[2]) return `${get[1]} has ${scores[get[2]]} [${get[2]}]`;
      return "ok";
    }),
  };
  const body = {
    observe: async () => ({
      window: null,
      self: {
        equipment: { head: { name: "diamond_helmet" } },
        position: { x: 7 },
      },
    }),
  };
  const journey = new Journey(
    scenario,
    server as unknown as LocalRcon,
    "fixture",
    body as unknown as PlayerBody,
  );
  await journey.prepare();
  journey.record(transfer);
  await journey.confirmEquipment();
  await journey.observe(work);
  await journey.observe(work);
  return { journey, scores, server };
}

describe("continuous gameplay acceptance", () => {
  it("keeps single scenarios distinct from the batch selector and prior tests", () => {
    expect(isJourney("pressure")).toBe(true);
    for (const s of ["journeys", "chest", "tank", "", undefined])
      expect(isJourney(s)).toBe(false);
  });
  it("checks both sides of the wall without forcing a response", async () => {
    const { journey, server } = await setup("separated");
    await journey.finish({ ...work, status: "complete" });
    expect(journey.evidence.barrierChecks).toBe(2);
    expect(journey.evidence.milestones.map((m) => m.stage)).toEqual([
      "inside",
      "equipped",
      "outside",
      "harvest",
      "built",
    ]);
    expect(
      server.command.mock.calls.some(([c]) => c.includes("summon husk")),
    ).toBe(true);
  });
  it("requires an attributed server result and new work after it", async () => {
    const { journey, scores } = await setup("encounter");
    journey.record(hit);
    journey.record(reaction);
    journey.record(placed);
    await journey.observe(work);
    expect(journey.evidence.milestones.at(-1)?.stage).toBe("nearby");
    scores.hurt = 12;
    scores.defeated = 1;
    await journey.observe(work);
    await journey.observe({ ...work, changes: 2 });
    expect(journey.evidence.milestones.at(-1)?.stage).toBe("response");
    journey.record(placed);
    await journey.observe({ ...work, changes: 2 });
    await journey.finish({ ...work, changes: 2, status: "complete" });
    expect(journey.evidence.placesAfterResponse).toBe(1);
    expect(journey.evidence.milestones.map((m) => m.stage)).toEqual([
      "inside",
      "equipped",
      "outside",
      "harvest",
      "nearby",
      "response",
      "resumed",
      "built",
    ]);
  });
  it.each([
    "missing-contact",
    "only-dispatched",
    "no-resumption",
    "server-death",
    "duplicate-transfer",
  ])("rejects a nominal finish with %s", async (reason) => {
    const { journey, scores, server } = await setup("pressure");
    const summon = server.command.mock.calls.find(([c]) =>
      c.includes("summon husk"),
    );
    if (!summon) throw new Error("Missing live mob");
    expect(summon[0]).not.toContain("Health:");
    if (reason !== "missing-contact") {
      journey.record(hit);
      journey.record(reaction);
      scores.hurt = 12;
      scores.defeated = reason === "only-dispatched" ? 0 : 1;
      await journey.observe(work);
      if (reason !== "no-resumption") {
        journey.record(placed);
        await journey.observe({ ...work, changes: 2 });
      }
    }
    if (reason === "server-death") scores.lives = 1;
    if (reason === "duplicate-transfer") journey.record(transfer);
    await expect(
      journey.finish({ ...work, status: "complete" }),
    ).rejects.toThrow("JOURNEY_INCOMPLETE");
    expect(journey.evidence.milestones.at(-1)?.stage).not.toBe("built");
  });
  it.each<PlayerBodyEvent>([
    hit,
    reaction,
    { type: "bot_death", at: "" },
    { type: "disconnected", at: "", reason: "fixture" },
    { type: "bot_respawn", at: "", deathAt: "" },
  ])("rejects $type in the control", async (event) => {
    const { journey } = await setup("indoor");
    journey.record(event);
    await expect(journey.observe(work)).rejects.toThrow("JOURNEY_INCOMPLETE");
  });
  it("cannot finish on a replacement project", async () => {
    const { journey } = await setup("indoor");
    await expect(journey.observe({ ...work, site: null })).rejects.toThrow(
      "JOURNEY_INCOMPLETE",
    );
    expect(journey.evidence.failure).toBe("project-changed");
  });

  it("keeps a recovered delay and bounded error categories in the result", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    try {
      const { journey } = await setup("indoor");
      clock.mockReturnValue(21000);
      await journey.observe({ ...work, attempts: 4 });
      journey.record({
        type: "operation_stalled",
        at: "",
        operationId: "a",
        operation: "collect_item",
        elapsedMs: 20000,
      });
      journey.record({
        type: "operation_failed",
        at: "",
        operationId: "a",
        operation: "collect_item",
        detail: "ignored detail",
      });
      journey.record({
        ...placed,
        operation: "collect_item",
        status: "unverified",
      });
      clock.mockReturnValue(46000);
      await journey.observe({ ...work, attempts: 5, changes: 2 });
      await journey.finish({
        ...work,
        attempts: 5,
        changes: 2,
        status: "complete",
      });
      expect(journey.evidence.longestProgressGapMs).toBe(45000);
      expect(journey.evidence.stalls).toBe(1);
      expect(journey.evidence.unconfirmed).toEqual({
        "collect_item-failed": 1,
        "collect_item-unverified": 1,
      });
      expect(JSON.stringify(journey.evidence)).not.toContain("ignored detail");
    } finally {
      clock.mockRestore();
    }
  });
});
