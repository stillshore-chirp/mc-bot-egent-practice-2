import type { LocalRcon } from "./local-rcon.js";
import { readScore, SmokeError } from "./server-checks.js";

const ticks = "minecraft:random_tick_speed";

// Restrict random grass spread to outside the fixed dirt/grass assertions.
// Weather, AI, ordinary tick progression and the player's actions stay live.
export async function withFixedGround<T>(
  r: LocalRcon,
  trial: () => Promise<T>,
) {
  const value = async () => {
    await r.command("scoreboard players set #ground fixture -1");
    await r.command(
      "execute store result score #ground fixture run gamerule " + ticks,
    );
    const actual = await readScore(r, "#ground", "fixture");
    if (actual < 0) throw new SmokeError("WORLD_FIXTURE_FAILED");
    return actual;
  };
  const set = async (n: number) => {
    await r.command("gamerule " + ticks + " " + String(n));
    if ((await value()) !== n) throw new SmokeError("WORLD_FIXTURE_FAILED");
  };
  const before = await value();
  try {
    await set(0);
    return await trial();
  } finally {
    await set(before);
  }
}

export async function verifyExit(
  r: LocalRcon,
  bot: string,
  remembered: boolean,
) {
  const checks = {
    position:
      "positioned -16.5 70 -18.5 if entity @a[name=" +
      bot +
      ",distance=..0.85]",
    opening: "if block -17 70 -19 air",
    wall: "if block -18 72 -19 cobblestone_wall",
    dirt: "if block -18 70 -18 dirt",
    grass: "if block -18 70 -20 grass_block",
  };
  const missing: string[] = [];
  for (const [key, test] of Object.entries(checks)) {
    await r.command("scoreboard players set #exit fixture 0");
    if ((await readScore(r, "#exit", "fixture")) !== 0)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command(
      "execute " + test + " run scoreboard players set #exit fixture 1",
    );
    if ((await readScore(r, "#exit", "fixture")) !== 1) missing.push(key);
  }
  if (!remembered) missing.push("memory");
  if (missing.length) {
    console.log("exit mismatch", missing.join(","));
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  }
}
