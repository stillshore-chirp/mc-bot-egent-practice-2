import { it, expect } from "vitest";
import { initiative, workCommand } from "../../src/player/fieldwork.js";

it("permits the same autonomous excursion at dusk, night and morning", () => {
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
  expect(choose(11800)).toBe("explore");
  expect(choose(14000)).toBe("explore");
  expect(choose(200)).toBe("explore");
  expect(workCommand("探索して")).toBe("explore");
});
