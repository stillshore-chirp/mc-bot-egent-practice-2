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

export interface PotionEvidence {
  potionEffect: boolean;
  withdrewMs: number | null;
  clearOfWitch: boolean;
  patrolFinished: boolean;
  exitThreat: boolean;
  earlyExit: boolean;
  guardMs: number;
  deaths: number;
  minHealth: number | null;
}

// Do not release the runtime until a real thrown potion has landed.
// Score movement, survival and continuation independently of command returns.
export async function potionTrial(
  r: LocalRcon,
  bot: string,
  room: ControlRoom,
  store: CompanionStore,
  runtime: CompanionRuntime,
  e: PotionEvidence,
  record: () => Promise<void>,
) {
  const home = { x: -13, y: 70, z: 0 };
  await r.command("forceload add -32 -24 32 24");
  await delay(600);
  await r.command("fill -32 70 -24 32 74 24 air");
  await r.command("fill -32 69 -24 32 69 24 stone");
  await r.command("fill -11 70 -4 -11 72 1 oak_planks");
  await r.command("fill -16 73 -4 -11 73 3 oak_planks");
  for (const cmd of [
    "fill -8 70 -2 -8 73 -2 oak_log",
    "fill -9 74 -3 -7 74 -1 oak_leaves[persistent=true]",
    "fill -16 70 -4 -11 72 -4 oak_planks",
    "fill -16 70 -4 -16 72 3 oak_planks",
    "fill -16 70 3 -11 72 3 oak_planks",
    "fill -11 70 2 -11 72 2 oak_planks",
    "setblock -11 70 2 oak_door[half=lower,facing=east,hinge=left,open=false]",
    "setblock -11 71 2 oak_door[half=upper,facing=east,hinge=left,open=false]",
  ])
    await expectRconSuccess(r, cmd);
  await r.command("clear " + bot);
  await expectRconSuccess(r, "time set 6000");
  await r.command("scoreboard objectives add splashDeath deathCount");
  await r.command("scoreboard players set " + bot + " splashDeath 0");
  room.rememberLandmarks({ home });
  await room.command(
    {
      request: randomUUID(),
      dimension: "overworld",
      command: {
        op: "add",
        urgent: false,
        plan: {
          title: "薬を受けた後の巡回",
          priority: 45,
          goal: "",
          schedule: { when: "now" },
          deadline: null,
          intent: { kind: "patrol", route: [home, { ...home, x: -15 }] },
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
    'summon witch 9.5 70 0.5 {PersistenceRequired:1b,Tags:["thrower"]}',
  );
  const setup = Date.now();
  while (Date.now() - setup < 9500) {
    await delay(100);
    const effects = await r.command(
      "data get entity " + bot + " active_effects",
    );
    if (/minecraft:(slowness|poison|weakness)/.test(effects)) {
      e.potionEffect = true;
      break;
    }
  }
  if (!e.potionEffect) throw new SmokeError("SERVER_READBACK_MISMATCH");
  let stable = 0;
  const start = Date.now(),
    from = new Date(start).toISOString();
  await runtime.start();
  while (Date.now() - start < 35000) {
    await delay(250);
    const p = await readServerPosition(r, bot);
    e.deaths = await readScore(r, bot, "splashDeath");
    if (e.deaths) {
      e.minHealth = 0;
      break;
    }
    const outcomes = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 120,
    }).records;
    for (const a of outcomes) {
      if (a.bodyEvidence.after.health != null)
        e.minHealth = Math.min(
          e.minHealth ?? Infinity,
          Math.floor(a.bodyEvidence.after.health),
        );
      if (
        a.operation.kind === "move_to" &&
        a.purpose?.includes("離脱") &&
        a.status === "successful" &&
        a.bodyEvidence.after.position !== null &&
        Math.hypot(
          a.bodyEvidence.after.position.x - 0.5,
          a.bodyEvidence.after.position.z - 0.5,
        ) > 3
      )
        e.withdrewMs ??= Date.now() - start;
    }
    const w = await readServerPosition(r, "@e[tag=thrower,limit=1]");
    await r.command("scoreboard players set #door fixture 0");
    await r.command(
      "execute if block -11 70 2 oak_door[open=false] run scoreboard players set #door fixture 1",
    );
    const closed = (await readScore(r, "#door", "fixture")) === 1;
    e.clearOfWitch =
      closed &&
      (w.x > -10 || w.x < -16 || w.z > 3 || w.z < -4) &&
      p.x < -11 &&
      p.x > -16 &&
      p.z < 3 &&
      p.z > -3;
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    e.patrolFinished = job?.status === "done" && job.cycles === 1;
    if (
      e.patrolFinished &&
      e.clearOfWitch &&
      e.withdrewMs !== null &&
      e.withdrewMs < 8000 &&
      e.minHealth !== null &&
      e.minHealth >= 10 &&
      Math.abs(p.y - 70) < 0.3
    ) {
      stable ||= Date.now();
      e.guardMs = Date.now() - stable;
      if (e.guardMs >= 18000 && Math.hypot(w.x + 10.5, w.z - 2.5) <= 12)
        e.exitThreat = true;
      if (e.guardMs >= 23000 && e.exitThreat && !e.earlyExit) return;
    } else if (stable) {
      if (!closed || p.x >= -11) {
        e.earlyExit = true;
        break;
      }
      stable = 0;
    }
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
