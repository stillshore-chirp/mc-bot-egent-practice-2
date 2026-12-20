import { expect, it, vi } from "vitest";
import { shelteredRestTrial, type RestEvidence } from "../e2e/night-rest.js";

vi.mock("node:timers/promises", () => ({
  setTimeout: async (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
  },
}));

it.each([2, -2])(
  "tracks a sleep started before the first safe poll (occupied x %i)",
  async (occupiedX) => {
    vi.useFakeTimers();
    try {
      let released = false;
      let score = 0;
      let occupied = false;
      const head = { x: 2, y: 70, z: 0 };
      const command = async (c: string) => {
        if (c.startsWith("data get")) return "[0.5d, 70d, 0.5d]";
        if (c.includes("fixture 0")) score = 0;
        if (c.startsWith("kill ")) {
          released = true;
          occupied = true;
        }
        if (occupied && c.includes(`block ${occupiedX} 70`)) score = occupiedX;
        if (c.startsWith("scoreboard players get"))
          return `#sleep has ${score} [fixture]`;
        return "";
      };
      const beds = () => {
        const result = [
          { head, occupied, indoor: true, unsafe: false },
          {
            head: { ...head, x: -2 },
            occupied: false,
            indoor: true,
            unsafe: false,
          },
        ];
        occupied = false;
        return result;
      };
      const readRecentOutcomes = () =>
        released
          ? [
              {
                operation: { kind: "sleep", position: head },
                status: "successful",
                bodyEvidence: { after: { sleeping: true } },
              },
            ]
          : [];
      const e: RestEvidence = {
        localSleep: false,
        occupiedReadback: false,
        firstBedDistance: null,
        beforeClearDistance: null,
        sleepDelayMs: null,
        safeBedChoices: null,
      };
      const result = shelteredRestTrial(
        ...([
          { command },
          "Bot",
          { beds, safeApproach: () => true },
          { readRecentOutcomes },
          { start: async () => undefined },
          e,
        ] as unknown as Parameters<typeof shelteredRestTrial>),
      ).then(
        () => true,
        () => false,
      );

      expect(await result).toBe(occupiedX === 2);
      expect(e.localSleep).toBe(true);
      expect(e.occupiedReadback).toBe(occupiedX === 2);
    } finally {
      vi.useRealTimers();
    }
  },
);
