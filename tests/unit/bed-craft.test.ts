import { expect, it } from "vitest";
import { bedCraft } from "../../src/control/bed-craft.js";
import type { Context } from "../../src/control/planning.js";

it("steps to the bench after wool pickup and leaves the failed crafting cell", () => {
  const table = { x: 0, y: 70, z: 0 };
  const test = (x: number, failed: boolean) => {
    const c = { position: { x, y: 70, z: 0.5 } } as Context;
    return bedCraft(
      {
        context: () => c,
        recipe: () => undefined,
        block: (p) => (p.y === 69 ? "stone" : "air"),
      },
      c,
      table,
      "white_bed",
      [],
      (a) => !failed || a?.op?.kind !== "craft",
    )?.op;
  };
  expect(test(3.4, false)).toMatchObject({
    kind: "move_to",
    position: { x: 1.5 },
  });
  expect(test(1.5, false)).toMatchObject({ kind: "craft", item: "white_bed" });
  const other = test(1.5, true);
  expect(other?.kind).toBe("move_to");
  expect(other).not.toMatchObject({ position: { x: 1.5, z: 0.5 } });
});
