import { Script } from "node:vm";
import { expect, it, vi } from "vitest";
import { analytics } from "../../src/dashboard/analytics.js";

it("keeps missing readings blank and seeks using CSS pixels on high-density displays", () => {
  const line = {
    moveTo: vi.fn<(x: number, y: number) => void>(),
    lineTo: vi.fn<(x: number, y: number) => void>(),
  };
  const ctx = {
    scale: vi.fn(),
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
  };
  const chart = {
    clientWidth: 422,
    width: 0,
    height: 0,
    getContext: () => ctx,
    onclick: null as null | ((e: { offsetX: number }) => void),
  };
  const seek = vi.fn();
  const plot = new Script(analytics + "\nsparkline").runInNewContext({
    window: { devicePixelRatio: 3 },
    byId: () => chart,
    val: () => "1",
    setText: vi.fn(),
    seek,
    Path2D: class {
      moveTo = line.moveTo;
      lineTo = line.lineTo;
    },
  }) as (points: number[][]) => void;
  plot([
    [0, 12],
    [1000, 15],
    [2000, -1],
    [3000, 11],
    [4000, 13],
  ]);
  expect(chart.width).toBe(844);
  expect(chart.height).toBe(276);
  expect(ctx.scale).toHaveBeenCalledWith(2, 2);
  expect(line.moveTo.mock.calls.map(([x]) => x)).toEqual([12, 312]);
  expect(line.lineTo.mock.calls.map(([x]) => x)).toEqual([12, 112, 312, 412]);
  expect(ctx.closePath).toHaveBeenCalledTimes(2);
  chart.onclick?.({ offsetX: 212 });
  expect(seek).toHaveBeenCalledWith(2000);
  plot([[5000, -1]]);
  expect(chart.onclick).toBeNull();
  expect(ctx.fill).toHaveBeenCalledTimes(1);
});
