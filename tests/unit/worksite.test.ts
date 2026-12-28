import { describe, it, expect } from "vitest";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { observeWorksite } from "../../src/minecraft/worksite.js";

describe("local resource observation", () => {
  it("limits construction readback and ignores enclosed or isolated trunks", () => {
    const trunk = (x: number) => new Vec3(x, 64, 0);
    const map = new Map<string, string>();
    for (const x of [1, 2, 3, 4, 7]) map.set(trunk(x).toString(), "oak_log");
    for (const x of [2, 3, 7]) {
      map.set(trunk(x).offset(0, -1, 0).toString(), "dirt");
      for (const dy of [1, 2])
        map.set(trunk(x).offset(0, dy, 0).toString(), "oak_log");
      map.set(trunk(x).offset(0, 3, 0).toString(), "oak_leaves");
    }
    map.set(trunk(3).offset(0, 1, -1).toString(), "oak_planks");
    map.delete(trunk(7).offset(0, 3, 0).toString());
    for (const dx of [-1, 0, 1])
      for (const dz of [-1, 0, 1])
        if (dx || dz)
          map.set(trunk(7).offset(dx, 2, dz).toString(), "oak_leaves");
    map.set(trunk(4).offset(0, -1, 0).toString(), "grass_block");
    map.set(trunk(4).offset(0, 1, 0).toString(), "oak_log");
    const fake = {
      entity: { position: trunk(0) },
      registry: { blocksByName: { oak_log: { id: 1, name: "oak_log" } } },
      blockAt: (p: Vec3) => ({
        position: p,
        name: map.get(p.toString()) ?? "air",
      }),
      findBlocks: () =>
        [1, 2, 3, 4].map(trunk).concat(trunk(7).offset(0, 1, 0)),
      canSeeBlock: (b: { position: Vec3 }) => b.position.x !== 2,
    };
    const worksite = observeWorksite(fake as unknown as Bot);
    expect(worksite.cell(trunk(1))).toEqual("oak_log");
    expect(worksite.cell(trunk(9))).toBeNull();
    expect(worksite.targets("log").map((t) => t.position.x)).toEqual([7]);
  });
});

it("includes a nearby live witch only as a direction for evasion after damage", () => {
  const witch = {
    name: "witch",
    position: new Vec3(9, 64, 0),
    health: 12,
    type: "mob",
  };
  const site = observeWorksite({
    entity: { position: new Vec3(0, 64, 0) },
    entities: [
      witch,
      { ...witch, health: 0 },
      { ...witch, type: "player" },
      { ...witch, username: "witch" },
      { ...witch, position: new Vec3(25, 64, 0) },
      { ...witch, position: new Vec3(1, 80, 0) },
    ],
  } as unknown as Bot);
  expect(site.rangedHazards?.()).toEqual([{ x: 9, y: 64, z: 0 }]);
});
