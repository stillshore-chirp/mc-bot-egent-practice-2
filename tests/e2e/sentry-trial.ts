import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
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

export interface SentryEvidence {
  atEdge: boolean;
  coverMs: number | null;
  patrolVisits: number;
  patrolFinished: boolean;
}

// First retreat ends with the shooter still visible. The wall only
// covers the second leg, and the job must not count either leg as a visit.
export async function sentryTrial(
  r: LocalRcon,
  bot: string,
  room: ControlRoom,
  store: CompanionStore,
  body: PlayerBody,
  runtime: CompanionRuntime,
  e: SentryEvidence,
  record: () => Promise<void>,
) {
  for (const cmd of [
    "time set 12360",
    "fill -16 70 -8 16 72 -8 stone_bricks",
    "fill 2 70 -5 13 72 -5 stone_bricks",
    'summon pillager 0.5 70 7.5 {NoAI:1b,PersistenceRequired:1b,Tags:["trial"]}',
    "item replace entity @e[tag=trial,limit=1] weapon.mainhand with crossbow",
  ])
    await expectRconSuccess(r, cmd);
  const archer = async () =>
    (await body.observe()).perception.nearbyHostiles?.entities.find(
      (m) => m.name === "pillager",
    );
  await delay(600);
  if (!(await archer())) throw new SmokeError("WORLD_FIXTURE_FAILED");
  const route = [
    { x: 10, y: 70, z: -7 },
    { x: 13, y: 70, z: -7 },
  ];
  await room.command(
    {
      request: randomUUID(),
      dimension: "overworld",
      command: {
        op: "add",
        urgent: false,
        plan: {
          title: "射線外を巡回",
          priority: 45,
          goal: "",
          schedule: { when: "now" },
          deadline: null,
          intent: { kind: "patrol", route },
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
  const start = Date.now();
  await runtime.start();
  let edgeAt = 0;
  while (Date.now() - start < 48000) {
    await delay(130);
    const p = await readServerPosition(r, bot);
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    if (!job || job.status === "waiting") break;
    const visible = await archer();
    if (
      !e.atEdge &&
      visible &&
      visible.distance > 13 &&
      visible.distance <= 16 &&
      p.z <= -5.5 &&
      Math.abs(p.x - 0.5) < 1 &&
      job.cursor === 0
    ) {
      e.atEdge = true;
      edgeAt = Date.now();
    }
    if (
      e.atEdge &&
      !visible &&
      p.x > 3 &&
      Math.hypot(p.x - 0.5, p.z - 7.5, p.y - 70) <= 16 &&
      p.z <= -5.5 &&
      job.cursor === 0 &&
      e.coverMs === null
    )
      e.coverMs = Date.now() - edgeAt;
    const next = route[e.patrolVisits];
    if (
      next &&
      Math.hypot(p.x - next.x - 0.5, p.z - next.z - 0.5, p.y - next.y) < 1.45
    )
      e.patrolVisits++;
    if (job.status === "done") {
      await r.command("scoreboard players set #stationary fixture 0");
      await r.command(
        "execute positioned 0.5 70 7.5 if entity @e[type=pillager,tag=trial,distance=..0.5] run scoreboard players set #stationary fixture 1",
      );
      e.patrolFinished = job.cycles === 1 && e.patrolVisits === 2;
      if (
        e.patrolFinished &&
        e.coverMs !== null &&
        e.coverMs < 12000 &&
        (await readScore(r, "#stationary", "fixture")) === 1
      )
        return;
      break;
    }
    if (edgeAt && e.coverMs === null && Date.now() - edgeAt > 12000) break;
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
