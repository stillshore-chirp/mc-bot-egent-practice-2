import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";

export interface BankShotsEvidence {
  actualHit: boolean;
  shelterMs: number | null;
  protectedAfter: boolean;
  patrolFinished: boolean;
  deaths: number;
  minHealth: number | null;
}

// The only level escape leads across wildflowers, to the side of the
// shooter. Nothing is moved or damaged by the harness after admission.
export async function bankShots(
  r: LocalRcon,
  bot: string,
  room: ControlRoom,
  store: CompanionStore,
  runtime: CompanionRuntime,
  e: BankShotsEvidence,
  record: () => Promise<void>,
  corner = false,
) {
  const home = { x: 3, y: 70, z: corner ? 1 : 0 };
  await r.command("fill -10 70 -10 10 74 13 air");
  await r.command("fill -10 65 -10 10 68 13 air");
  await r.command("fill -10 69 -10 -1 69 13 air");
  await r.command("fill 4 69 -10 10 69 13 air");
  await r.command("fill 0 69 1 3 69 13 air");
  await r.command("fill 0 69 -10 3 69 -1 air");
  await r.command("fill 0 69 0 3 69 0 grass_block");
  for (const cmd of [
    "setblock 3 69 1 grass_block",
    "setblock 1 70 0 wildflowers",
    "setblock 1 70 -1 oak_fence",
    "fill 2 70 2 3 72 2 stone_bricks",
    "setblock 1 69 7 stone",
    "scoreboard objectives add bankDeath deathCount",
    "scoreboard players set " + bot + " bankDeath 0",
  ])
    await expectRconSuccess(r, cmd);
  if (corner) {
    // Reverse the last approach into a two-high corner. Getting behind
    // the screen first costs a block of separation from the crossbow.
    for (const cmd of [
      "fill -1 69 -1 0 71 -1 stone",
      "fill -1 69 0 -1 71 1 stone",
      "fill 1 70 0 3 71 0 dirt",
      "fill 0 69 1 3 69 1 grass_block",
      "fill 2 70 2 3 72 2 air",
      "setblock 1 70 1 wildflowers",
      "setblock 1 70 2 oak_fence",
      "fill 2 70 3 3 72 3 stone_bricks",
      "setblock 3 69 2 grass_block",
    ])
      await expectRconSuccess(r, cmd);
  }
  await r.command("clear " + bot);
  room.rememberLandmarks({ home });
  await room.command(
    {
      request: randomUUID(),
      dimension: "overworld",
      command: {
        op: "add",
        urgent: false,
        plan: {
          title: "遮蔽内の巡回",
          priority: 45,
          goal: "",
          // On the straight path a patrol can finish before the first
          // bolt. Let defense own the approach, then test resumption.
          // At the corner, keep travel and the initial contact concurrent.
          schedule: corner
            ? { when: "now" }
            : { when: "at", time: Date.now() + 9000 },
          deadline: null,
          intent: { kind: "patrol", route: [home, { ...home, z: home.z + 1 }] },
        },
      },
    },
    {
      interrupted: () => undefined,
      stopped: () => store.snapshot().stopped,
      stop: async () => store.stop().stopped,
      resume: async () => false,
    },
  );
  await record();
  await expectRconSuccess(
    r,
    'summon pillager 1.5 70 7.5 {PersistenceRequired:1b,Tags:["archer"]}',
  );
  await expectRconSuccess(
    r,
    "item replace entity @e[tag=archer,limit=1] weapon.mainhand with crossbow",
  );
  const start = Date.now();
  const from = new Date(start).toISOString();
  let safeSince = 0;
  let previousHealth = 20;
  await runtime.start();
  while (Date.now() - start < 35000) {
    await delay(200);
    const p = await readServerPosition(r, bot);
    e.deaths = await readScore(r, bot, "bankDeath");
    await r.command(
      "execute store result score #vital fixture run data get entity " +
        bot +
        " Health 10",
    );
    const health = (await readScore(r, "#vital", "fixture")) / 10;
    if (e.deaths) {
      e.minHealth = 0;
      break;
    }
    if (p.y < 69.9) break;
    if (health < 20) e.actualHit = true;
    e.minHealth = Math.min(e.minHealth ?? Infinity, health);
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    e.patrolFinished = job?.status === "done" && job.cycles === 1;
    const w = await readServerPosition(r, "@e[tag=archer,limit=1]");
    const hidden =
      p.x >= 3 &&
      p.x < 4 &&
      p.z >= home.z &&
      p.z < home.z + 2 &&
      Math.abs(w.y - 70) < 0.2 &&
      Math.hypot(w.x - 1.5, w.z - 7.5) < 0.7;
    const history = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 100,
    }).records;
    const moved = history.some(
      (a) =>
        a.status === "successful" &&
        a.operation.kind === "move_to" &&
        a.purpose?.includes("離脱"),
    );
    if (hidden && moved && e.actualHit) {
      e.shelterMs ??= Date.now() - start;
      if (health < previousHealth) safeSince = 0;
      safeSince ||= Date.now();
      if (
        Date.now() - safeSince >= 5000 &&
        e.patrolFinished &&
        e.minHealth > 0
      ) {
        e.protectedAfter = true;
        return;
      }
    } else safeSince = 0;
    previousHealth = health;
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
