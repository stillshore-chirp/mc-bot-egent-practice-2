import { describe, expect, it, vi } from "vitest";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import type { Worksite } from "../../src/minecraft/worksite.js";
import { ReturnTrail } from "../../src/player/return-trail.js";

function passage(skip = -1) {
  const trail = new ReturnTrail();
  for (let x = 0; x <= 8; x++)
    if (x !== skip) trail.remember({ x, y: 20, z: 0 });
  const target = { x: 6, y: 21, z: 0 };
  const view = {
    self: { position: { x: 8.5, y: 20, z: 0.5 }, health: 20 },
    perception: {
      nearbyHostiles: { entities: [] },
      entities: [],
      blocks: [{ name: "granite", position: target }],
    },
  } as unknown as PlayerBodyObservation;
  const map: Worksite = {
    targets: () => [],
    cell: ({ x, y }) =>
      y === 19 ? "andesite" : x === 5 || x === 6 ? "granite" : "air",
  };
  return { trail, view, map, target };
}
describe("local return after a lost path", () => {
  it("requires a failed route, real outbound footsteps, sight and recent observations", () => {
    const { trail, view, map, target } = passage();
    expect(trail.next(view, map)).toBeUndefined();
    trail.blocked = true;
    expect(trail.next(view, map)).toEqual({ kind: "dig", position: target });
    const missing = passage(5).trail;
    missing.blocked = true;
    expect(missing.next(view, map)).toBeUndefined();
    const blind = { ...view, perception: { ...view.perception, blocks: [] } };
    expect(trail.next(blind, map)?.kind).toBe("look");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 121000);
    try {
      expect(trail.next(view, map)).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });
  it("limits changes even if an operation fails or a blockage reappears", () => {
    const { trail, view, map } = passage();
    trail.blocked = true;
    for (let i = 0; i < 4; i++) trail.dispatched();
    expect(trail.next(view, map)).toBeUndefined();
  });
  it.each([
    "water",
    "lava",
    "chest",
    "gravel",
    "redstone_wire",
    "oak_planks",
    null,
  ])(
    "allows a visible obstruction despite neighbouring risk (%s)",
    (hazard) => {
      const { trail, view, map } = passage();
      trail.blocked = true;
      expect(
        trail.next(view, {
          ...map,
          cell: (p) => (p.z === 1 ? hazard : map.cell(p)),
        }),
      ).toMatchObject({ kind: "dig" });
    },
  );
  it("preserves the floor and structures but allows risk on a known trail", () => {
    const { trail, view, map } = passage();
    trail.blocked = true;
    for (const cell of [
      (p: Parameters<Worksite["cell"]>[0]) =>
        p.y === 19 ? "air" : map.cell(p),
      (p: Parameters<Worksite["cell"]>[0]) =>
        p.x === 4 ? "stone" : map.cell(p),
      (p: Parameters<Worksite["cell"]>[0]) =>
        p.x === 6 && p.y === 21 ? "chest" : map.cell(p),
    ])
      expect(trail.next(view, { ...map, cell })).toBeUndefined();
    for (const risk of [
      { health: 5 },
      { inWater: true },
      { inLava: true },
      { onFire: true },
      { suffocating: true },
    ]) {
      expect(
        trail.next({ ...view, self: { ...view.self, ...risk } }, map),
      ).toMatchObject({ kind: "dig" });
    }
  });
});
