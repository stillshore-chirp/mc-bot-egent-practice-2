import { setTimeout as delay } from "node:timers/promises";
import type { Survey } from "../../src/minecraft/survey.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import { expectRconSuccess, readScore, SmokeError } from "./server-checks.js";

export interface DawnEvidence {
  localSleep: boolean;
  occupiedReadback: boolean;
  woke: boolean;
  fadingStorm: boolean;
  dawnAttempts: number | null;
  dawnReady: boolean;
}

export async function dawnTrial(
  r: LocalRcon,
  bot: string,
  s: Survey,
  store: CompanionStore,
  runtime: CompanionRuntime,
  e: DawnEvidence,
  record: () => Promise<void>,
) {
  await r.command("fill -6 70 -6 6 74 6 air");
  await r.command("fill -6 69 -6 6 69 6 oak_planks");
  await r.command("fill -5 73 -5 5 73 5 oak_planks");
  for (const x of [-2, 2]) {
    await expectRconSuccess(
      r,
      "setblock " + String(x) + " 70 1 red_bed[facing=north,part=foot]",
    );
    await expectRconSuccess(
      r,
      "setblock " + String(x) + " 70 0 red_bed[facing=north,part=head]",
    );
  }
  await r.command("clear " + bot);
  await r.command("give " + bot + " iron_helmet");
  const daylight = await r.command("gamerule minecraft:advance_time true");
  if (/incorrect|unknown|invalid/i.test(daylight))
    await r.command("gamerule doDaylightCycle true");
  await r.command("time set 21000");
  await r.command("weather thunder");
  await delay(6000);
  const first = s.context();
  if (first.tick < 21000 || first.tick > 23000 || !s.thunderstorm())
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  await r.command("scoreboard players set #occupied fixture 0");
  await record();
  const start = Date.now(),
    from = new Date(start).toISOString();
  await runtime.start();
  while (Date.now() - start < 32000) {
    await delay(150);
    const c = s.context();
    if (!e.occupiedReadback) {
      for (const x of [-2, 2])
        await r.command(
          "execute if block " +
            String(x) +
            " 70 0 red_bed[occupied=true] run scoreboard players set #occupied fixture 1",
        );
      e.occupiedReadback = (await readScore(r, "#occupied", "fixture")) === 1;
    }
    const log = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 100,
    }).records;
    const rests = log.filter((a) => a.operation.kind === "sleep");
    e.localSleep = rests.some(
      (a) => a.status === "successful" && a.bodyEvidence.after.sleeping,
    );
    if (c.day <= first.day || c.tick > 700 || !e.localSleep) continue;
    e.woke = true;
    if (s.thunderstorm()) e.fadingStorm = true;
    e.dawnAttempts = rests.length - 1;
    if (!e.dawnReady) {
      await r.command("scoreboard players set #worn fixture 0");
      await r.command(
        "execute if items entity " +
          bot +
          " armor.head minecraft:iron_helmet run scoreboard players set #worn fixture 1",
      );
      e.dawnReady = (await readScore(r, "#worn", "fixture")) === 1;
    }
    if (c.tick >= 200 && !s.thunderstorm() && e.dawnReady) {
      if (e.occupiedReadback && e.fadingStorm && e.dawnAttempts === 0) return;
      break;
    }
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
