import { it, expect } from "vitest";
import { initiative, workCommand } from "../../src/player/fieldwork.js";

it("does not fall through to a new autonomous excursion at dusk", () => {
  const choose = (timeOfDay: number) =>
    initiative(
      {
        time: { timeOfDay },
        dimension: "overworld",
        self: { health: 20, mountedEntityId: null, inventory: [{}] },
        perception: { blocks: [{ name: "chest" }] },
      } as unknown as Parameters<typeof initiative>[0],
      null,
      {} as Parameters<typeof initiative>[2],
    );
  expect(choose(11800)).toBeNull();
  expect(choose(14000)).toBeNull();
  expect(choose(200)).toBe("explore");
  expect(workCommand("探索して")).toBe("explore");
});
