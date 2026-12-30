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
  approachedMs?: number;
  turnMs?: number;
  returnedMs?: number;
  longestGuardMs?: number;
  lostCover?: number;
}

interface Point {
  x: number;
  y: number;
  z: number;
}
interface Visit {
  operation: { kind: string };
  status: string;
  purpose: string | null;
  bodyEvidence: {
    sameLife: boolean | null;
    after: {
      source: string;
      observedAt: string | null;
      dimension: string | null;
      position: Point | null;
    };
  };
}

// A defensive move can start between server polls. Use the positions
// actually observed at the end of this patrol's moves, in journal order.
export function patrolVisits(
  outcomes: readonly Visit[],
  id: number,
  approachedAt: number,
  turn: Point,
  home: Point,
) {
  let turnedAt: number | undefined;
  for (const a of outcomes) {
    const { after, sameLife } = a.bodyEvidence;
    const pos = after.position;
    if (
      !approachedAt ||
      a.status !== "successful" ||
      a.operation.kind !== "move_to" ||
      a.purpose !== "Dashboard mission " + String(id) ||
      !sameLife ||
      after.source !== "minecraft" ||
      after.dimension !== "overworld" ||
      !pos ||
      !after.observedAt
    )
      continue;
    const at = Date.parse(after.observedAt);
    if (!Number.isFinite(at) || at < approachedAt) continue;
    const target = turnedAt === undefined ? turn : home;
    if (
      !(
        Math.hypot(
          pos.x - target.x - 0.5,
          pos.y - target.y,
          pos.z - target.z - 0.5,
        ) <= 1.5
      )
    )
      continue;
    if (turnedAt === undefined) turnedAt = at;
    else if (at > turnedAt) return { turnedAt, homeAt: at };
  }
  return { turnedAt, homeAt: undefined };
}

export function updateCover(
  e: PotionEvidence,
  stable: number,
  returned: number,
  now: number,
) {
  if (e.exitThreat && returned && now >= returned && e.clearOfWitch) {
    stable ||= now;
    e.guardMs = now - stable;
    e.longestGuardMs = Math.max(e.longestGuardMs ?? 0, e.guardMs);
    return stable;
  }
  if (stable) e.lostCover = (e.lostCover ?? 0) + 1;
  e.guardMs = 0;
  return 0;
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
  wall?: "east" | "west",
) {
  const sign = wall === "east" ? -1 : 1;
  const home = { x: -13 * sign, y: 70, z: 0 };
  await r.command("forceload add -32 -24 32 24");
  await delay(600);
  await r.command("fill -32 70 -24 32 74 24 air");
  await r.command("fill -32 69 -24 32 69 24 stone");
  if (wall) {
    await r.command("fill -32 75 -24 32 80 24 air");
    // Remove drops produced while replacing the ordeal fixture, before play.
    await r.command("kill @e[type=item,x=-32,y=68,z=-24,dx=64,dy=12,dz=48]");
    await r.command("tp " + bot + " 0.5 70 0.5");
  }
  await r.command(`fill ${-11 * sign} 70 -4 ${-11 * sign} 72 1 oak_planks`);
  await r.command(`fill ${-16 * sign} 73 -4 ${-11 * sign} 73 3 oak_planks`);
  if (!wall)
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
  const turn = { ...home, x: -17 * sign, z: -1 };
  for (const followup of wall ? [false, true] : [false])
    await room.command(
      {
        request: randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: followup ? "再接近後の巡回" : "薬を受けた後の巡回",
            priority: 45,
            goal: "",
            schedule: followup
              ? { when: "at", time: Date.now() + 15000 }
              : { when: "now" },
            deadline: null,
            intent: {
              kind: "patrol",
              route: followup
                ? [turn, home]
                : [home, { ...home, x: -15 * sign }],
            },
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
    "summon witch " +
      String(0.5 + 9 * sign) +
      ' 70 0.5 {PersistenceRequired:1b,Tags:["thrower"]}',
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
  let covered = false;
  let approachedAt = 0;
  let returned = 0;
  let farthest = 0;
  const start = Date.now(),
    from = new Date(start).toISOString();
  await runtime.start();
  while (Date.now() - start < 35000) {
    await delay(250);
    const sampledAt = Date.now();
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
    const jobs = roomSchema.parse(store.readRoom()).jobs;
    e.patrolFinished =
      jobs.length === (wall ? 2 : 1) &&
      jobs.every((j) => j.status === "done" && j.cycles === 1);
    if (wall) {
      await r.command(
        "execute store result score #potion fixture run data get entity " +
          bot +
          " Health",
      );
      e.minHealth = Math.min(
        e.minHealth ?? 20,
        await readScore(r, "#potion", "fixture"),
      );
      const elapsed = Date.now() - start;
      const distance = Math.hypot(p.x - w.x, p.z - w.z);
      const homeDistance = Math.hypot(p.x - home.x - 0.5, p.z - 0.5);
      farthest = Math.max(farthest, homeDistance);
      if (
        e.withdrewMs !== null &&
        sign * (p.x - 0.5) < -11 &&
        p.z >= -4 &&
        p.z < 2 &&
        sign * (w.x - 0.5) > -11 &&
        distance >= 10
      )
        covered = true;
      if (covered && distance < 10) {
        e.exitThreat = true;
        approachedAt ||= Date.now();
        e.approachedMs ??= elapsed;
      }
      const followup = jobs.find((j) => j.schedule.when === "at");
      const visits =
        followup &&
        patrolVisits(outcomes, followup.id, approachedAt, turn, home);
      if (visits?.turnedAt) e.turnMs ??= visits.turnedAt - start;
      // Keep the independent live position check. A recorded return
      // cannot start the safety clock until a fresh server observation.
      if (
        visits?.turnedAt &&
        e.patrolFinished &&
        ((sampledAt >= visits.turnedAt && homeDistance <= 1.5) || visits.homeAt)
      ) {
        returned ||= visits.homeAt ?? sampledAt;
        e.returnedMs ??= returned - start;
      }
      const wx = sign * (w.x - 0.5),
        px = sign * (p.x - 0.5);
      const crossing = p.z + ((w.z - p.z) * (-11 - px)) / (wx - px);
      e.clearOfWitch =
        distance > 12 ||
        ((px + 11) * (wx + 11) < 0 && crossing >= -4 && crossing < 2);
      stable = updateCover(e, stable, returned, sampledAt);
      if (
        elapsed >= 34000 &&
        e.withdrewMs !== null &&
        e.withdrewMs < 8000 &&
        e.minHealth >= 10 &&
        stable &&
        e.guardMs >= 5000 &&
        farthest <= 48 &&
        (homeDistance <= 24 ||
          outcomes.some(
            (a) =>
              Date.parse(a.observedAt) > returned &&
              a.status === "successful" &&
              ["dig", "craft", "place", "collect_item"].includes(
                a.operation.kind,
              ),
          ))
      )
        return;
      continue;
    }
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
