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

export interface PursuitEvidence {
  enemyAdvanced: boolean;
  escapeMoves: number;
  peakDistance: number;
  escapeHomeDistance: number | null;
  atHome: boolean;
  returnedMs: number | null;
  patrolFinished: boolean;
  deaths: number;
  minHealth: number | null;
}

export function minimumObservedHealth(
  minimum: number | null,
  health: number | null | undefined,
) {
  return health == null
    ? minimum
    : Math.min(minimum ?? Infinity, Math.floor(health));
}

// The hostile pair starts between the player and home. Keep AI enabled.
// After admission, only score and observe, never remove a pursuing enemy.
export async function pursuitHome(
  r: LocalRcon,
  bot: string,
  room: ControlRoom,
  store: CompanionStore,
  runtime: CompanionRuntime,
  e: PursuitEvidence,
  record: () => Promise<void>,
) {
  const home = { x: -32, y: 70, z: 0 };
  await r.command("forceload add -48 -32 44 32");
  await delay(600);
  await r.command("fill -48 70 -32 44 74 32 air");
  await r.command("fill -48 69 -32 44 69 32 stone");
  await r.command("fill -37 70 -4 -29 72 -4 oak_planks");
  await r.command("fill -37 70 -4 -37 72 4 oak_planks");
  await r.command("fill -37 73 -4 -29 73 4 oak_planks");
  await r.command("fill -29 70 -4 -29 72 2 oak_planks");
  await r.command("clear " + bot);
  await expectRconSuccess(r, "time set 14300");
  await r.command("scoreboard objectives add pursuit deathCount");
  await r.command("scoreboard players set " + bot + " pursuit 0");
  room.rememberLandmarks({ home });
  await room.command(
    {
      request: randomUUID(),
      dimension: "overworld",
      command: {
        op: "add",
        urgent: false,
        plan: {
          title: "帰路の巡回",
          priority: 45,
          goal: "",
          schedule: { when: "now" },
          deadline: null,
          intent: { kind: "patrol", route: [home, { ...home, x: -35 }] },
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
  for (const z of [-0.5, 1.5])
    await expectRconSuccess(
      r,
      `summon husk -5.5 70 ${z} {PersistenceRequired:1b,IsBaby:0b,Tags:["pursuing"]}`,
    );
  await delay(350);
  const start = Date.now(),
    from = new Date(start).toISOString();
  await runtime.start();
  while (Date.now() - start < 60000) {
    await delay(300);
    const p = await readServerPosition(r, bot);
    const distance = Math.hypot(p.x - home.x - 0.5, p.z - home.z - 0.5);
    e.peakDistance = Math.max(e.peakDistance, Math.ceil(distance));
    e.deaths = await readScore(r, bot, "pursuit");
    const moves = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 150,
    }).records;
    const escapes = moves.filter(
      (a) =>
        a.operation.kind === "move_to" &&
        a.status === "successful" &&
        a.purpose?.includes("離脱"),
    );
    e.escapeMoves = escapes.length;
    for (const action of escapes) {
      const pos = action.bodyEvidence.after.position;
      if (pos)
        e.escapeHomeDistance = Math.min(
          e.escapeHomeDistance ?? Infinity,
          Math.ceil(Math.hypot(pos.x - home.x - 0.5, pos.z - home.z - 0.5)),
        );
    }
    for (const a of moves)
      e.minHealth = minimumObservedHealth(
        e.minHealth,
        a.bodyEvidence.after.health,
      );
    if (!e.enemyAdvanced) {
      await r.command("scoreboard players set #pursue fixture 0");
      await r.command(
        "execute positioned -5.5 70 0.5 if entity @e[tag=pursuing,distance=5..] run scoreboard players set #pursue fixture 1",
      );
      e.enemyAdvanced = (await readScore(r, "#pursue", "fixture")) === 1;
    }
    if (e.deaths || e.peakDistance > 50) break;
    if (
      distance <= 1.5 &&
      Math.abs(p.y - 70) < 0.3 &&
      e.escapeMoves >= 2 &&
      (e.escapeHomeDistance ?? Infinity) < 30 &&
      e.enemyAdvanced
    ) {
      e.atHome = true;
      e.returnedMs ??= Date.now() - start;
    }
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    e.patrolFinished = job?.status === "done" && job.cycles === 1;
    if (
      e.patrolFinished &&
      e.atHome &&
      distance < 5 &&
      e.minHealth !== null &&
      e.minHealth > 0 &&
      e.returnedMs !== null &&
      Date.now() - start - e.returnedMs >= 4000
    )
      return;
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
