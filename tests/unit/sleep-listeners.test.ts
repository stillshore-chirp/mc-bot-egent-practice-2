import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { it, expect, vi } from "vitest";
import { sleepOnce } from "../../src/minecraft/player-body.js";

it("releases only the timed out attempt even if other listeners arrive while waiting", async () => {
  const existing = vi.fn(),
    independent = vi.fn();
  const bus = new EventEmitter().on("sleep", existing);
  const bot = Object.assign(bus, {
    sleep: async () => {
      bus.once("sleep", vi.fn());
      await Promise.resolve();
      bus.once("sleep", independent);
      throw Error("timeout");
    },
  }) as unknown as Bot;
  for (let i = 0; i < 39; i++) {
    await expect(
      sleepOnce(bot, Object.create(null) as Parameters<Bot["sleep"]>[0]),
    ).rejects.toThrow("timeout");
    expect(bus.listenerCount("sleep")).toBe(2);
    bus.emit("sleep");
  }
  expect(existing).toHaveBeenCalledTimes(39);
  expect(independent).toHaveBeenCalledTimes(39);
});
