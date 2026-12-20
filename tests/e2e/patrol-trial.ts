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
  SmokeError,
} from "./server-checks.js";

export interface PatrolEvidence {
  patrolVisits: number;
  patrolFinished: boolean;
  blockedAttempts: number;
  patrolHeld: boolean;
  holdMs: number | null;
}

// The reachable patrol and the obstructed patrol run consecutively. No
// teleport, terrain change or intervention once the runtime is started.
export async function patrolTrial(
  r: LocalRcon,
  bot: string,
  room: ControlRoom,
  store: CompanionStore,
  body: PlayerBody,
  runtime: CompanionRuntime,
  e: PatrolEvidence,
  record: () => Promise<void>,
) {
  const first = { x: 8, y: 70, z: 0 },
    second = { x: 9, y: 70, z: 8 },
    sealed = { x: 12, y: 73, z: 4 };
  await r.command("fill -16 70 -16 16 77 16 air");
  for (const cmd of [
    "time set 12300",
    "fill 3 70 -16 3 72 16 stone_bricks",
    "fill 3 70 1 3 71 1 air",
    "setblock 3 70 1 oak_door[half=lower,facing=east,hinge=left,open=false]",
    "setblock 3 71 1 oak_door[half=upper,facing=east,hinge=left,open=false]",
    "fill 6 70 4 10 70 4 oak_fence[east=true,west=true]",
    "fill 11 70 3 13 72 5 stone_bricks",
    "fill 11 73 3 13 73 5 oak_fence",
    "setblock 12 73 4 air",
  ])
    await expectRconSuccess(r, cmd);
  const state = () => roomSchema.parse(store.readRoom());
  for (const [priority, route] of [
    [60, [first, second]],
    [40, [second, sealed]],
  ] as const)
    await room.command(
      {
        request: randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "巡回試験",
            priority,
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
  let blockedAt = 0;
  const detach = body.onEvent((event) => {
    if (event.type !== "operation_dispatched" || event.operation !== "move_to")
      return;
    const blocked = state().jobs.find((j) => j.priority === 40);
    if (blocked?.status === "working" && blocked.cursor === 1) {
      blockedAt ||= Date.now();
      e.blockedAttempts++;
    }
  });
  try {
    await runtime.start();
    const start = Date.now();
    while (Date.now() - start < 95000) {
      await delay(100);
      const jobs = state().jobs;
      const open = jobs.find((j) => j.priority === 60),
        blocked = jobs.find((j) => j.priority === 40);
      if (
        !open ||
        !blocked ||
        open.status === "waiting" ||
        blocked.status === "done"
      )
        break;
      const p = await readServerPosition(r, bot);
      const target = [first, second][e.patrolVisits];
      if (
        target &&
        Math.hypot(
          p.x - target.x - 0.5,
          p.y - target.y,
          p.z - target.z - 0.5,
        ) <= 1.45
      )
        e.patrolVisits++;
      e.patrolFinished = open.status === "done" && open.cycles === 1;
      if (blocked.status === "waiting") {
        if (blockedAt) e.holdMs = Date.now() - blockedAt;
        e.patrolHeld =
          blocked.cursor === 1 &&
          blocked.phase.includes("2地点目") &&
          blocked.cycles === 0;
        if (
          e.patrolVisits === 2 &&
          e.patrolFinished &&
          e.patrolHeld &&
          e.blockedAttempts === 1 &&
          e.holdMs !== null &&
          e.holdMs < 35000
        )
          return;
        break;
      }
      if (blockedAt && Date.now() - blockedAt >= 35000) break;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    detach();
  }
}
