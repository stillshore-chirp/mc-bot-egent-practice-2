import { it, expect } from "vitest";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { Survey } from "../../src/minecraft/survey.js";

it("bounds terrain reads and differentiates missing, changed and sliced columns", () => {
  let roof = true,
    reads = 0;
  const bot = {
    entity: { position: new Vec3(0, 65, 0) },
    game: { dimension: "overworld", minY: -64, height: 384 },
    registry: {
      blocks: [{ name: "air" }, { name: "chest" }, { name: "stone" }],
    },
    world: {
      getColumnAt: (p: Vec3) =>
        p.x === -1 && p.z === 0
          ? {
              getBlockType: ({ x, y }: Vec3) => {
                reads++;
                if (x !== 15) throw Error();
                return roof && y === 68 ? 2 : y === 65 ? 1 : 0;
              },
            }
          : null,
    },
  };
  const survey = new Survey(() => bot as unknown as Bot, "test");
  const tile = (q: string) => survey.terrain(new URLSearchParams(q));
  expect(tile("x=200&z=0&cut=2")).toBeNull();
  expect(tile("x=0&z=0&cut=2&cut=2")).toBeNull();
  expect(reads).toBe(0);
  const first = tile("x=-16&z=0&cut=4");
  expect(first).toMatchObject({
    columns: [[-1, 68, 0, "stone"]],
    openings: [[-1, 65, 0, "chest"]],
  });
  expect(survey.block({ x: -1, y: 65, z: 0 })).toBe("chest");
  expect(survey.block({ x: -1, y: 67, z: 0 })).toBe("air");
  expect(survey.block({ x: 0, y: 65, z: 1 })).toBeNull();
  expect(survey.block({ x: -1, y: -80, z: 0 })).toBeNull();
  expect(tile("x=-16&z=0&cut=4&rev=" + (first?.rev ?? ""))).toEqual({
    rev: first?.rev,
  });
  expect(tile("x=-16&z=0&cut=1")).toMatchObject({
    features: [[-1, 65, 0, "chest"]],
  });
  roof = false;
  expect(tile("x=-16&z=0&cut=4&rev=" + (first?.rev ?? ""))).toMatchObject({
    columns: [[-1, 65, 0, "chest"]],
  });
});
