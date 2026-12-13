import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "../e2e/local-rcon.js";
import { describe, expect, it, vi } from "vitest";
import minecraftData from "minecraft-data";
import { strict as assert } from "node:assert";
import { courses } from "../e2e/biome-courses.js";
import {
  measure,
  travel,
  type Crossing,
  type Sample,
} from "../e2e/traversal.js";

vi.mock("node:timers/promises", () => ({
  setTimeout: () => Promise.resolve(),
}));

const route: Crossing = {
  name: "test",
  start: { x: 0.5, y: 280, z: 0.5 },
  end: { x: 29.5, y: 280, z: 0.5 },
  bridgeSide: 0,
};
function track(side = 1) {
  return Array.from({ length: 59 }, (_, i) => {
    const x = i / 2;
    const slope = Math.min(x, 29 - x);
    return {
      x: x + 0.5,
      y: 280 + Math.min(5, Math.floor(slope / 2)),
      z: 0.5 + side * Math.min(4, slope / 2),
      ms: i * 120,
    };
  });
}
function point(samples: Sample[], i: number) {
  const value = samples.at(i);
  assert(value);
  return value;
}
function retime(points: Sample[], interval = 120) {
  return points.map((p, i) => ({ ...p, ms: i * interval }));
}
describe("Amplified acceptance", () => {
  it("covers the Overworld list including both server-only biomes exactly once", () => {
    const data = minecraftData("1.21.11");
    const outside = new Set([
      "the_void",
      "the_end",
      "end_highlands",
      "end_midlands",
      "end_barrens",
      "small_end_islands",
      "nether_wastes",
      "soul_sand_valley",
      "basalt_deltas",
      "crimson_forest",
      "warped_forest",
    ]);
    const names = data.biomesArray
      .map((b) => b.name)
      .filter((n) => !outside.has(n));
    expect(courses.map((c) => c.name).sort()).toEqual(
      [...names, "dappled_forest", "sulfur_caves"].sort(),
    );
    expect(courses).toHaveLength(56);
  });
  it("requires a new crossing and a full return after the first lane disappears", () => {
    const out = measure(route, false, track());
    expect(out).toMatchObject({ failure: "", side: 1 });
    const back = { ...route, bridgeSide: -out.side };
    expect(measure(back, true, retime(track(-1).reverse()))).toMatchObject({
      failure: "",
      side: -1,
    });
    expect(measure(back, true, retime(track().reverse())).failure).toBe(
      "crossing",
    );
    expect(measure(route, false, track(0)).failure).toBe("crossing");
    expect(
      measure(
        route,
        false,
        track().map((p) => ({ ...p, y: 280 })),
      ).failure,
    ).toBe("crossing");
  });
  it.each([
    ["match", ""],
    ["short", "endpoint"],
    ["damaged", "harm"],
    ["death", "harm"],
    ["respawn", "unconfirmed"],
    ["drift", "unconfirmed"],
  ] as const)(
    "checks a successful move against server and life observations (%s)",
    async (scenario, expected) => {
      const trace = track();
      let i = 0;
      const now = vi
        .spyOn(performance, "now")
        .mockImplementation(() => i * 120);
      const detach = vi.fn();
      let finish: () => void = () => {
        throw new Error("Move not started");
      };
      const body = {
        onEvent: () => detach,
        observe: () => ({
          self: { position: scenario === "drift" ? route.start : route.end },
        }),
        execute: () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                status: "successful",
                sameLife: scenario !== "respawn",
                recoveryRequired: false,
                after: { self: { position: route.end } },
              });
          }),
      } as unknown as PlayerBody;
      const server = {
        command: (command: string) => {
          if (command === "data get entity Test Pos") {
            const p = point(trace, Math.min(i, scenario === "short" ? 54 : 58));
            if (++i === 59) finish();
            return Promise.resolve(`[${p.x}d, ${p.y}d, ${p.z}d]`);
          }
          if (command === "scoreboard players get Test damage")
            return Promise.resolve(
              `Test has ${scenario === "damaged" ? 1 : 0} [damage]`,
            );
          if (command === "scoreboard players get Test loss")
            return Promise.resolve(
              `Test has ${scenario === "death" ? 1 : 0} [loss]`,
            );
          throw new Error("Unexpected server command during travel");
        },
      } as unknown as LocalRcon;
      try {
        expect(await travel(server, body, "Test", route, false)).toMatchObject({
          success: expected === "",
          failure: expected,
        });
        expect(detach).toHaveBeenCalledOnce();
      } finally {
        now.mockRestore();
      }
    },
  );
  it("rejects truncated walks, wrong elevation, teleports and missing samples", () => {
    const score = (points: Sample[]) => measure(route, false, points).failure;
    const p = track();
    expect(score([])).toBe("samples");
    expect(score(p.slice(0, -3))).toBe("endpoint");
    expect(score([...p.slice(0, -1), { ...point(p, -1), y: 281 }])).toBe(
      "endpoint",
    );
    expect(score(retime([...p.slice(0, 15), ...p.slice(33)]))).toBe("samples");
    expect(score([...p.slice(0, 15), ...p.slice(28)])).toBe("samples");
    expect(score(p.map((v, i) => (i === 17 ? { ...v, z: NaN } : v)))).toBe(
      "samples",
    );
  });
  it("distinguishes a short reporting burst from a discontinuous jump", () => {
    const p = track();
    const delayed = (n: number) =>
      p.map((v, i) =>
        i > 10 && i < 10 + n ? { ...point(p, 10), ms: v.ms } : v,
      );
    expect(measure(route, false, delayed(6)).failure).toBe("");
    expect(measure(route, false, delayed(10)).failure).toBe("samples");
  });
  it("rejects slow starts, stalls, wasted motion, reversals and missed deadlines despite arrival", () => {
    const p = track();
    const insert = (i: number, extra: Sample[]) =>
      measure(route, false, retime([...p.slice(0, i), ...extra, ...p.slice(i)]))
        .failure;
    expect(insert(0, Array<Sample>(20).fill(point(p, 0)))).toBe("start");
    expect(insert(9, Array<Sample>(24).fill(point(p, 8)))).toBe("stall");
    expect(insert(12, [...p.slice(3, 12).reverse(), ...p.slice(3, 12)])).toBe(
      "reversal",
    );
    expect(
      insert(
        14,
        Array.from({ length: 30 }, (_, i) => ({
          ...point(p, 13),
          z: 4.5 + (i % 2),
        })),
      ),
    ).toBe("detour");
    expect(measure(route, false, retime(p, 450)).failure).toBe("slow");
  });
});
