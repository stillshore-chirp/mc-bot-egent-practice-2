import { it, expect, vi } from "vitest";
import { verifyExit, withFixedGround } from "../e2e/fixture-ground.js";
import type { LocalRcon } from "../e2e/local-rcon.js";

function fixture(broken: number[] = []) {
  let n = 0,
    score = 0,
    speed = 7;
  const r = {
    command: async (cmd: string) => {
      if (cmd.startsWith("scoreboard players set"))
        score = Number(cmd.split(" ").at(-1));
      if (cmd.startsWith("gamerule ")) speed = Number(cmd.split(" ").at(-1));
      if (cmd.startsWith("execute store")) score = speed;
      else if (cmd.startsWith("execute ") && !broken.includes(++n)) score = 1;
      if (cmd.startsWith("scoreboard players get"))
        return (
          String(cmd.split(" ")[3]) + " has " + String(score) + " [fixture]"
        );
      return "";
    },
  } as unknown as LocalRcon;
  return { r, speed: () => speed };
}
it("checks all exit conditions and restores a non-default tick speed on success or error", async () => {
  const f = fixture();
  await withFixedGround(f.r, async () => {
    expect(f.speed()).toBe(0);
    await verifyExit(f.r, "Bot", true);
  });
  expect(f.speed()).toBe(7);
  await expect(
    withFixedGround(f.r, async () => {
      throw new Error("trial");
    }),
  ).rejects.toThrow("trial");
  expect(f.speed()).toBe(7);
});
it.each(["position", "opening", "wall", "dirt", "grass", "memory"])(
  "does not accept an exit without %s",
  async (key) => {
    const index =
      ["position", "opening", "wall", "dirt", "grass", "memory"].indexOf(key) +
      1;
    const print = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(
        verifyExit(fixture([index]).r, "Bot", index !== 6),
      ).rejects.toThrow("SERVER_READBACK_MISMATCH");
      expect(print).toHaveBeenCalledWith("exit mismatch", key);
    } finally {
      print.mockRestore();
    }
  },
);
it("keeps simultaneous failures distinct", async () => {
  const print = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await expect(verifyExit(fixture([2, 4]).r, "Bot", false)).rejects.toThrow(
      "SERVER_READBACK_MISMATCH",
    );
    expect(print).toHaveBeenCalledWith("exit mismatch", "opening,dirt,memory");
  } finally {
    print.mockRestore();
  }
});
it("rejects an unreadable score instead of reusing the preceding match", async () => {
  const stale = fixture();
  const command = stale.r.command.bind(stale.r);
  vi.spyOn(stale.r, "command").mockImplementation(async (cmd) =>
    cmd.startsWith("scoreboard players set #exit") ? "" : command(cmd),
  );
  await expect(verifyExit(stale.r, "Bot", true)).rejects.toThrow(
    "WORLD_FIXTURE_FAILED",
  );
});
