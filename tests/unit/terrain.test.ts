import { describe, expect, it, vi } from "vitest";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { RouteTrial, returnTiming } from "../e2e/route-trial.js";
import { LocalRcon } from "../e2e/local-rcon.js";
import { selectRoutes, routes } from "../e2e/routes.js";
import { TerrainTrial, type TerrainPoint } from "../e2e/terrain.js";

function p(x: number, y = 70, z = 0.5): TerrainPoint {
  return { x, y, z };
}
function simulatedServer() {
  const server = new LocalRcon(0, "");
  const calls = vi.spyOn(server, "command").mockImplementation(async (cmd) => {
    if (cmd.startsWith("scoreboard players get"))
      return "#terrain has 1 [fixture]";
    if (cmd.endsWith(" Air")) return "Air: 294s";
    return "";
  });
  return { server, calls };
}

describe("terrain contract", () => {
  it("keeps the existing suite distinct and covers every terrain case once", () => {
    const names = selectRoutes("terrain") ?? [];
    expect(names).toEqual([
      ...(selectRoutes("terrain-ground") ?? []),
      ...(selectRoutes("terrain-events") ?? []),
    ]);
    expect(new Set(names).size).toBe(9);
    expect(
      names.every(
        (n) =>
          routes[n].task === "explore" && !selectRoutes("routes")?.includes(n),
      ),
    ).toBe(true);
  });
  it("needs both passes through the underground volume and the climb back", () => {
    const t = new TerrainTrial("cave");
    t.sample(p(18, 70), false, undefined, 0);
    expect(t.evidence.entered).toBe(false);
    t.sample(p(18, 65), false, undefined, 100);
    t.sample(p(26, 65), true, undefined, 200);
    t.sample(p(5), true, undefined, 300);
    expect(t.verified()).toBe(false);
    t.sample(p(18, 65), true, undefined, 400);
    t.sample(p(5), true, undefined, 500);
    expect(t.verified()).toBe(true);
  });
  it("does not count falling into the ravine as using the side crossing", () => {
    const t = new TerrainTrial("ravine");
    t.sample(p(10, 64, 3.5), false, undefined, 100);
    t.sample(p(26), true, undefined, 200);
    t.sample(p(10, 70, 3.5), true, undefined, 300);
    t.sample(p(4), true, undefined, 400);
    expect(t.verified()).toBe(false);
  });
  it.each(["washout", "late"] as const)(
    "checks when the bridge changes and requires a sustained detour (%s)",
    async (kind) => {
      const t = new TerrainTrial(kind);
      const { server, calls } = simulatedServer();
      await t.observe(server, "Test", p(10), false);
      await t.observe(server, "Test", p(15), false);
      expect(calls).not.toHaveBeenCalled();
      await t.observe(server, "Test", p(26), true);
      expect(t.evidence.changed).toBe(kind === "washout");
      await t.observe(server, "Test", p(15), true);
      expect(t.evidence.triggerX).toBe(kind === "washout" ? 26 : 15);
      await t.observe(server, "Test", p(10), true);
      await t.observe(server, "Test", p(8), true);
      expect(t.evidence.recovered).toBe(false);
      await t.observe(server, "Test", p(10, 70, 3.5), true);
      await t.observe(server, "Test", p(8, 70, 3.5), true);
      expect(t.evidence.recovered).toBe(false);
      await t.observe(server, "Test", p(5), true);
      expect(t.verified()).toBe(true);
      expect(
        calls.mock.calls.filter(([cmd]) => cmd.startsWith("fill")),
      ).toEqual([["fill 9 69 -1 11 69 1 air"]]);
    },
  );
  it("requires real air loss, recovery and a return through the flooded section", async () => {
    const t = new TerrainTrial("flood");
    const { server } = simulatedServer();
    await t.observe(server, "Test", p(17.5, 65), false);
    t.sample(p(25, 65), true, 300, performance.now());
    expect(t.evidence.recovered).toBe(false);
    t.sample(p(26, 65), true, 300, performance.now());
    expect(t.evidence.recovered).toBe(true);
    t.sample(p(18, 69), true, 300, performance.now());
    t.sample(p(4), true, 300, performance.now());
    expect(t.verified()).toBe(false);
    t.sample(p(18, 66.5), true, 300, performance.now());
    t.sample(p(4), true, 300, performance.now());
    expect(t.verified()).toBe(true);
    t.sample(p(4), true, 0, performance.now());
    expect(t.verified()).toBe(false);
  });
  it("does not infer submersion from the fixture or valid air from missing data", async () => {
    const t = new TerrainTrial("flood");
    const { server, calls } = simulatedServer();
    calls.mockImplementation(async (cmd) =>
      cmd.startsWith("scoreboard players get")
        ? "#terrain has 1 [fixture]"
        : "",
    );
    await expect(
      t.observe(server, "Test", p(18, 65), false),
    ).rejects.toMatchObject({ code: "SERVER_READBACK_MISMATCH" });
    t.sample(p(25, 65), true, 300, performance.now());
    t.sample(p(26, 65), true, 300, performance.now());
    expect(t.evidence).toMatchObject({
      changed: true,
      exposed: false,
      recovered: false,
    });
  });
  it("distinguishes staying beyond a sealed passage from returning", async () => {
    const t = new TerrainTrial("sealed");
    const { server } = simulatedServer();
    await t.observe(server, "Test", p(18, 65), false);
    await t.observe(server, "Test", p(26, 65), true);
    t.sample(p(22, 65), true, undefined, performance.now() + 2200);
    expect(t.evidence.held).toBe(false);
    t.sample(p(22, 65), true, undefined, performance.now() + 4300);
    expect(t.evidence.held).toBe(true);
    expect(t.verified()).toBe(false);
  });
});

it("requires four successful removals, independent air readback and a stable crossing after closure", async () => {
  const { server, calls } = simulatedServer();
  const t = new TerrainTrial("sealed");
  await t.observe(server, "Test", p(18, 65), false);
  await t.observe(server, "Test", p(26, 65), true);
  for (let n = 1; n <= 4; n++) {
    const operation = {
      operation: "dig" as const,
      at: new Date().toISOString(),
      operationId: String(n),
    };
    t.record({ ...operation, type: "operation_dispatched" }, 0);
    expect(t.excavationMs(11000)).toBe(
      Math.min(40000, 10000 + t.evidence.diggingMs),
    );
    t.record(
      {
        ...operation,
        type: "operation_completed",
        status: "successful",
      },
      7500,
    );
    if (n === 3) {
      await t.observe(server, "Test", p(18, 65), true);
      expect(t.evidence.reopened).toBe(false);
    }
  }
  expect(t.excavationMs()).toBe(30000);
  await t.observe(server, "Test", p(18, 65), true);
  expect(
    calls.mock.calls.some(
      ([cmd]) => cmd.includes("17 65 0 air") && cmd.includes("18 66 0 air"),
    ),
  ).toBe(true);
  expect(t.evidence.reopened).toBe(true);
  expect(t.verified()).toBe(false);
  await t.observe(server, "Test", p(16, 65), true);
  await t.observe(server, "Test", p(5), true);
  expect(t.verified()).toBe(true);
  expect(t.evidence.bypass).toBe(false);
});

describe("return timing", () => {
  const dig = {
    operation: "dig" as const,
    at: "2026-01-01T00:00:00Z",
    operationId: "a",
  };
  const start = { ...dig, type: "operation_dispatched" as const };
  const success = {
    ...dig,
    type: "operation_completed" as const,
    status: "successful" as const,
  };

  it("does not credit an unobserved, failed, interrupted or unfinished dig", async () => {
    const t = new TerrainTrial("sealed");
    const { server } = simulatedServer();
    t.record(start, 0);
    t.record(success, 7500);
    expect(t.excavationMs()).toBe(0);
    await t.observe(server, "Test", p(18, 65), false);
    await t.observe(server, "Test", p(26, 65), true);
    t.record(start, 1000);
    t.record({ ...success, operationId: "other" }, 5000);
    expect(returnTiming(35000, t, 6000).returnTravelMs).toBe(30000);
    expect(returnTiming(35000, t).returnTravelMs).toBe(35000);
    t.record({ ...success, status: "interrupted" }, 8500);
    expect(returnTiming(35000, t, 9000).returnTravelMs).toBe(35000);
    t.record(start, 10000);
    t.record({ ...dig, type: "operation_failed", detail: "fixture" }, 15000);
    expect(t.excavationMs(19000)).toBe(0);
    expect(t.evidence.confirmedDigs).toBe(0);
    expect(returnTiming(35000, undefined, 10000).returnTravelMs).toBe(35000);
  });

  it("limits each allowance and rejects a fifth dig even after a real crossing", async () => {
    const t = new TerrainTrial("sealed");
    const { server } = simulatedServer();
    await t.observe(server, "Test", p(18, 65), false);
    await t.observe(server, "Test", p(26, 65), true);
    for (let i = 0; i < 5; i++) {
      t.record({ ...start, operationId: String(i) }, i * 12000);
      t.record({ ...success, operationId: String(i) }, i * 12000 + 11000);
    }
    expect(t.excavationMs()).toBe(40000);
    expect(returnTiming(70001, t).returnTravelMs).toBe(30001);
    await t.observe(server, "Test", p(18, 65), true);
    await t.observe(server, "Test", p(16, 65), true);
    await t.observe(server, "Test", p(5), true);
    expect(t.evidence.recovered).toBe(true);
    expect(t.verified()).toBe(false);
  });

  it.each([30000, 30001])(
    "checks the travel limit at the actual return crossing (%i ms)",
    async (travel) => {
      const { server, calls } = simulatedServer();
      let pos = p(0.5);
      let open = false;
      calls.mockImplementation(async (cmd) => {
        if (cmd.endsWith(" Pos")) return `[${pos.x}, ${pos.y}, ${pos.z}]`;
        if (cmd.startsWith("scoreboard players get #route"))
          return `#route has ${open ? 1 : 0} [fixture]`;
        if (cmd.startsWith("scoreboard players get #terrain"))
          return "#terrain has 1 [fixture]";
        if (cmd.endsWith("set #route fixture 1"))
          open = cmd.includes("open=false");
        return "";
      });
      const body = {
        observe: async () => ({ self: { position: pos } }),
      } as unknown as PlayerBody;
      const trial = new RouteTrial(
        routes["terrain-sealed"],
        server,
        "Test",
        body,
        (reason) => {
          throw new Error(reason);
        },
      );
      const clock = vi.spyOn(performance, "now").mockReturnValue(0);
      const visit = async (x: number, y = 70) => {
        pos = p(x, y);
        await trial.observe();
      };
      try {
        await trial.arm();
        for (const x of [2.5, 3.5, 4.5]) await visit(x);
        await visit(18, 65);
        await visit(26, 65);
        for (let i = 0; i < 4; i++) {
          trial.terrain?.record({ ...start, operationId: String(i) }, i * 7500);
          trial.terrain?.record(
            { ...success, operationId: String(i) },
            i * 7500 + 7500,
          );
        }
        clock.mockReturnValue(43554);
        await visit(18, 65);
        await visit(16, 65);
        await visit(5);
        await visit(4.5);
        await visit(3.5);
        clock.mockReturnValue(30000 + travel);
        await visit(2.5);
        expect(trial.evidence).toMatchObject({
          returnMs: 30000 + travel,
          returnTravelMs: travel,
        });
        if (travel === 30000)
          await expect(trial.finish()).resolves.toBeUndefined();
        else await expect(trial.finish()).rejects.toThrow("return-over-budget");
      } finally {
        clock.mockRestore();
      }
    },
  );
});
