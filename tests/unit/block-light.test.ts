import loader from "prismarine-chunk";
import { it, expect } from "vitest";
import { networkBlockLight } from "../../src/minecraft/block-light.js";
import type { Vec3 } from "vec3";

it("decodes all sixteen block light values on a wire row including negative coordinates", () => {
  const factory = loader as unknown as (version: string) => unknown;
  const Chunk = factory("1.21.11") as new (options: {
    minY: number;
    worldHeight: number;
  }) => {
    loadParsedLight(
      sky: Buffer[],
      block: Buffer[],
      ...masks: number[][][]
    ): void;
  };
  const c = new Chunk({ minY: -64, worldHeight: 384 });
  const p = { x: -16, y: 70, z: -14 };
  expect(networkBlockLight(undefined, p)).toBeNull();
  expect(networkBlockLight(c, p)).toBeNull();
  const data = Buffer.alloc(2048);
  for (let i = 0; i < 8; i++)
    data[6 * 128 + 2 * 8 + i] = (15 - 2 * i) | ((14 - 2 * i) << 4);
  const off = [[0, 0]],
    set = [[0, 512]];
  c.loadParsedLight([Buffer.alloc(2048, 255)], [data], set, set, off, off);
  for (let i = 0; i < 16; i++)
    expect(networkBlockLight(c, { ...p, x: -16 + i })).toBe(15 - i);
  expect(networkBlockLight(c, { ...p, y: 71 })).toBe(0);
  expect(networkBlockLight(c, { ...p, y: 40 })).toBeNull();
  c.loadParsedLight([], [], off, off, off, set);
  expect(networkBlockLight(c, p)).toBe(0);
});

it("does not reverse a corrected reader or rely on unrecognised data", () => {
  class Correct {
    minY = 0;
    blockLightSections = [null, {}, null];
    loadParsedLight() {
      // Simulate a future reader returning the original ordering directly.
    }
    getBlockLight(p: Vec3) {
      return p.x;
    }
  }
  class Unknown extends Correct {
    override getBlockLight() {
      return 0;
    }
  }
  const p = { x: 3, y: 0, z: 0 };
  expect(networkBlockLight(new Correct(), p)).toBe(3);
  expect(networkBlockLight(new Unknown(), p)).toBeNull();
});
