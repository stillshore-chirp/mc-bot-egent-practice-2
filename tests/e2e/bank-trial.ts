import { setTimeout as delay } from "node:timers/promises";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readServerPosition,
  readScore,
  SmokeError,
} from "./server-checks.js";

export interface BankEvidence {
  wetContact: boolean;
  attacks: number;
  hits: number;
  minHealth: number | null;
  landedMs: number | null;
  dryAfter: boolean;
}

// Oxygen stays high. The hits are scripted, and stop once contact breaks.
// No position writes or gear changes after the start of the encounter.
export async function bankTrial(
  r: LocalRcon,
  bot: string,
  store: CompanionStore,
  body: PlayerBody,
  runtime: CompanionRuntime,
  e: BankEvidence,
  requireAirUpdate: boolean,
  record: () => Promise<void>,
) {
  for (const cmd of [
    "time set 13700",
    "fill -12 69 -12 12 70 12 stone",
    "fill -6 70 -3 6 70 5 water",
    "scoreboard objectives add lives deathCount",
    `scoreboard players set ${bot} lives 0`,
    `tp ${bot} 0.5 70 0.5`,
    'summon drowned 0.5 70 2.5 {NoAI:1b,PersistenceRequired:1b,Tags:["trial"],attributes:[{id:"minecraft:knockback_resistance",base:1.0}]}',
  ])
    await expectRconSuccess(r, cmd);
  if (requireAirUpdate) {
    // A full breath is not always sent on connection. Dip the head once
    // before starting the runtime and wait for a real oxygen update.
    await expectRconSuccess(r, "fill -6 71 -3 6 71 5 water");
    await delay(750);
    await expectRconSuccess(r, "fill -6 71 -3 6 71 5 air");
    await delay(1500);
  }
  await delay(650);
  const contact = async () => {
    const v = await body.observe();
    return (
      v.self.inWater === true &&
      (v.self.oxygen === null || v.self.oxygen === 20) &&
      v.perception.nearbyHostiles?.entities.some(
        (m) => m.name === "drowned" && m.distance <= 3.2,
      ) === true
    );
  };
  if (!(await contact()) || (await body.observe()).self.inventory.length)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  await record();
  await runtime.start();
  await delay(350);
  if (!(await contact())) throw new SmokeError("WORLD_FIXTURE_FAILED");
  const oxygen = (await body.observe()).self.oxygen;
  await r.command(
    `execute store result score #air fixture run data get entity ${bot} Air`,
  );
  if (
    (requireAirUpdate ? oxygen !== 20 : oxygen !== null) ||
    (await readScore(r, "#air", "fixture")) !== 300
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  e.wetContact = true;
  const start = Date.now();
  let lastHit = 0;
  while (Date.now() - start < 18000) {
    const now = Date.now();
    if (e.hits < 4 && now - lastHit >= 2200 && (await contact())) {
      await expectRconSuccess(r, `damage ${bot} 4 minecraft:generic`);
      lastHit = now;
      e.hits++;
    }
    await delay(170);
    const v = await body.observe();
    const p = await readServerPosition(r, bot);
    const hp = v.self.health;
    if (hp === null || hp <= 0 || (await readScore(r, bot, "lives")) !== 0)
      break;
    e.minHealth = Math.min(e.minHealth ?? 20, Math.floor(hp));
    const history = store.readOutcomeHistory({
      from: new Date(start).toISOString(),
      to: new Date().toISOString(),
      limit: 100,
    }).records;
    e.attacks = history.filter((h) => h.operation.kind === "attack").length;
    const landed = p.y >= 71 && p.z < -3.3 && v.self.inWater === false;
    if (landed && e.landedMs === null) e.landedMs = Date.now() - start;
    if (e.landedMs !== null && Date.now() - start - e.landedMs > 5000) {
      // The chase response can continue beyond the raised bank onto
      // dry ground one block lower. Require both server separation and
      // dry feet, without tying survival to the initial landing height.
      e.dryAfter = p.z < -3.3 && p.y >= 70 && v.self.inWater === false;
      if (
        e.dryAfter &&
        e.hits > 0 &&
        e.minHealth < 20 &&
        e.attacks === 0 &&
        history.some(
          (h) => h.operation.kind === "move_to" && h.status === "successful",
        )
      )
        return;
      break;
    }
    if (e.hits === 4 && now - lastHit > 1800 && e.landedMs === null) break;
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
// A fresh runtime has no trail across this flooded basin. The shortest
// geometric exit is a high wall, and the remaining banks are > 10 away.
export async function openWaterTrial(
  r: LocalRcon,
  bot: string,
  store: CompanionStore,
  body: PlayerBody,
  runtime: CompanionRuntime,
  e: BankEvidence,
  pressure = false,
  shallow = false,
  home = false,
  diagonal = false,
) {
  for (const cmd of [
    "time set 1000",
    "fill -24 71 -24 24 75 24 air",
    "fill -24 66 -24 24 70 24 stone",
    "fill -18 67 -16 16 70 17 water",
    // Sand shelf, then dirt. Other directions lose the floor within
    // eight cells. Only the north shore has continuous footing.
    ...(shallow
      ? [
          "fill -1 68 -3 7 68 1 stone",
          "fill 0 69 -16 0 69 -4 dirt",
          "fill -1 69 -3 7 69 1 sand",
        ]
      : []),
    "fill 17 71 -3 17 73 3 stone",
    "setblock -19 71 0 oak_fence",
    "scoreboard objectives add lives deathCount",
    "scoreboard players set " + bot + " lives 0",
    ...(diagonal
      ? [
          "fill -24 67 -24 24 70 24 water",
          "fill 7 67 7 24 70 24 stone",
          "setblock 0 70 21 grass_block",
          "setblock 0 71 21 torch",
          "tp " + bot + " 0.5 70 0.5",
        ]
      : home
        ? [
            "fill -24 67 -24 24 70 24 water",
            "fill -8 67 -8 1 70 1 stone",
            "fill 18 67 18 24 70 24 sand",
            "tp " + bot + " 0.5 71 0.5",
          ]
        : ["tp " + bot + " 0.5 70 0.5"]),
  ])
    await expectRconSuccess(r, cmd);
  await delay(350);
  if ((await body.observe()).self.inWater !== !home)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  e.wetContact = !home;
  if (pressure) {
    if (shallow) {
      await r.command(
        "execute store result score #air fixture run data get entity " +
          bot +
          " Air",
      );
      if ((await readScore(r, "#air", "fixture")) !== 300)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    await expectRconSuccess(r, "time set 14000");
    await expectRconSuccess(r, "setblock 0 69 2 stone");
    await expectRconSuccess(
      r,
      'summon drowned 0.5 70 2.5 {NoAI:1b,PersistenceRequired:1b,Tags:["trial"],attributes:[{id:"minecraft:knockback_resistance",base:1.0}]}',
    );
  }
  let lastHit = 0;
  const start = Date.now();
  await runtime.start();
  while (Date.now() - start < 55000) {
    await delay(250);
    const v = await body.observe();
    const p = await readServerPosition(r, bot);
    if (v.self.inWater) e.wetContact = true;
    if (
      pressure &&
      v.self.inWater &&
      ((v.self.oxygen ?? 0) >= 16 || (shallow && v.self.oxygen === null)) &&
      v.perception.nearbyHostiles?.entities.some(
        (m) => m.name === "drowned" && m.distance < 3.2,
      ) &&
      e.hits < 5 &&
      Date.now() - lastHit > 2400
    ) {
      await expectRconSuccess(r, "damage " + bot + " 3 minecraft:generic");
      lastHit = Date.now();
      e.hits++;
    }
    const hp = v.self.health;
    if (hp === null || hp <= 0 || (await readScore(r, bot, "lives")) !== 0)
      break;
    e.minHealth = Math.min(e.minHealth ?? 20, hp);
    if (
      p.y >= 71 &&
      (diagonal
        ? p.x >= 7 && p.z >= 7
        : home
          ? p.x >= 18 && p.z >= 18
          : p.z < -16 || (!shallow && p.z >= 18)) &&
      v.self.inWater === false
    )
      e.landedMs ??= Date.now() - start;
    if (e.landedMs !== null && Date.now() - start - e.landedMs >= 3000) {
      const log = store.readOutcomeHistory({
        from: new Date(start).toISOString(),
        to: new Date().toISOString(),
        limit: 100,
      }).records;
      const swims = log.filter(
        (a) =>
          a.operation.kind === "move_to" &&
          a.status === "successful" &&
          (a.purpose?.includes("水面") === true ||
            (pressure && a.purpose?.includes("離脱"))),
      );
      e.dryAfter = v.self.inWater === false && p.y >= 70;
      e.attacks = log.filter((h) => h.operation.kind === "attack").length;
      if (
        e.dryAfter &&
        e.wetContact &&
        swims.length >= (diagonal ? 2 : home ? 4 : 3) &&
        (!diagonal || swims.some((a) => a.purpose?.includes("斜め"))) &&
        (!home || swims.every((a) => a.purpose?.includes("拠点側"))) &&
        (pressure
          ? e.hits > 0 &&
            e.minHealth < 20 &&
            e.minHealth >= 14 &&
            e.attacks <= 1 &&
            swims.some((a) => a.purpose?.includes("離脱"))
          : hp >= 18)
      )
        return;
    }
  }
  e.attacks = store
    .readOutcomeHistory({
      from: new Date(start).toISOString(),
      to: new Date().toISOString(),
      limit: 100,
    })
    .records.filter((h) => h.operation.kind === "attack").length;
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
