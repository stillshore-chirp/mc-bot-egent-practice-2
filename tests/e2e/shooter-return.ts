import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { title } from "../../src/player/fieldwork.js";
import { roomSchema } from "../../src/control/model.js";
import type { ControlRoom } from "../../src/control/room.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readScore,
  readServerPosition,
  readInventoryCount,
  SmokeError,
} from "./server-checks.js";

export const returnTrials = [
  "return-shots",
  "return-quiet",
  "return-blocked",
  "return-clear",
  "return-mirror",
  "return-resume",
] as const;
type Trial = (typeof returnTrials)[number];
export function isReturnTrial(name: string | undefined): name is Trial {
  return returnTrials.some((t) => t === name);
}
export interface ReturnEvidence {
  actualHit: boolean;
  deaths: number;
  minHealth: number;
  escapeMoves: number;
  atEdge: boolean;
  shelterMs: number | null;
  protectedAfter: boolean;
  placements: number;
  returnedMs: number | null;
  reexposed: boolean;
  food: number | null;
  distance: number | null;
  clearedMs: number | null;
  healthAtReturn: number | null;
  health: number | null;
  explorationMs: number | null;
  outsideMs: number | null;
  reexposureMs: number | null;
}

// Same cargo and building job throughout. Only the archer, wall opening,
// or the orientation of the covered branch changes between trials.
export async function shooterReturn(
  trial: Trial,
  r: LocalRcon,
  bot: string,
  room: ControlRoom,
  store: CompanionStore,
  body: PlayerBody,
  runtime: CompanionRuntime,
  e: ReturnEvidence,
  record: () => Promise<void>,
) {
  const side = trial === "return-mirror" ? -1 : 1;
  const blocked = trial === "return-blocked";
  const quiet = trial === "return-quiet";
  // A shorter sheltered leg also tests leaving after an extended stay.
  const late = trial === "return-resume";
  const length = late ? 7 : 8;
  const cell = { x: 7, y: 70, z: side * length };
  // A rock partition allows a crossbow shot down the entire long lane.
  // Seven steps from spawn the player can instead turn behind it.
  await r.command("fill -12 70 -12 22 74 12 air");
  // Leave the spawn cell supported across server ticks during setup.
  for (const region of [
    "-12 65 -12 22 69 -1",
    "-12 65 1 22 69 12",
    "-12 65 0 -1 69 0",
    "1 65 0 22 69 0",
  ])
    await expectRconSuccess(r, "fill " + region + " air");
  for (const cmd of [
    "fill -2 69 0 18 69 0 stone",
    "fill 7 69 " +
      String(side) +
      " 7 69 " +
      String(side * (length + 1)) +
      " stone",
    "fill 6 70 " +
      String(side) +
      " 6 72 " +
      String(side * (length + 1)) +
      " stone_bricks",
    "setblock -6 69 0 stone",
    "scoreboard objectives add cargoDeath deathCount",
    "scoreboard players set " + bot + " cargoDeath 0",
  ])
    await expectRconSuccess(r, cmd);
  if (blocked) await expectRconSuccess(r, "fill 7 70 1 7 72 1 bedrock");
  await r.command("clear " + bot);
  await expectRconSuccess(r, "give " + bot + " oak_planks 1");
  const cargo = () =>
    readInventoryCount(r, bot, "oak_planks", "#cargo", "fixture");
  const send = (command: unknown) =>
    room.command(
      { request: randomUUID(), dimension: "overworld", command },
      {
        interrupted: () => undefined,
        stopped: () => store.snapshot().stopped,
        stop: async () => store.stop().stopped,
        resume: async () => false,
      },
    );
  await send({
    op: "save",
    design: {
      title: "作業場の床材",
      cells: [{ ...cell, item: "oak_planks", stage: "base" }],
    },
  });
  room.rememberLandmarks({ home: { ...cell, z: side * (length - 1) } });
  await record();
  // Start wounded in every arm so the first exit belongs to the escape policy.
  await expectRconSuccess(r, "damage " + bot + " 12 minecraft:generic");
  if (!quiet) {
    await expectRconSuccess(
      r,
      'summon pillager -5.5 70 0.5 {PersistenceRequired:1b,Tags:["cargoArcher"]}',
    );
    await expectRconSuccess(
      r,
      "item replace entity @e[tag=cargoArcher,limit=1] weapon.mainhand with crossbow",
    );
  }
  await delay(500);
  const archer = async () => {
    const v = await body.observe();
    e.food = v.self.food;
    const seen = v.perception.nearbyHostiles;
    if (
      !seen ||
      seen.candidateSearchMayBeTruncated ||
      seen.omittedEntityCandidates
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const contact = seen.entities.find((m) => m.name === "pillager");
    e.distance = contact?.distance ?? null;
    return !!contact;
  };
  const spawn = await readServerPosition(r, bot);
  if (
    Math.hypot(spawn.x - 0.5, spawn.y - 70, spawn.z - 0.5) > 0.1 ||
    (await cargo()) !== 1 ||
    (await archer()) !== !quiet
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const initial = (await body.observe()).self.health;
  if (initial === null || initial <= 0 || initial > 10)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const vitality = async () => {
    await r.command(
      "execute store result score #vital fixture run data get entity " +
        bot +
        " Health 10",
    );
    return (await readScore(r, "#vital", "fixture")) / 10;
  };
  let previousHealth = await vitality();
  e.minHealth = previousHealth;
  const start = Date.now();
  const from = new Date(start).toISOString();
  await send({
    op: "add",
    urgent: false,
    plan: {
      title: "資材を持ち帰って床を施工",
      goal: "",
      priority: 45,
      schedule: { when: "at", time: start + 8000 },
      deadline: null,
      intent: { kind: "build", version: 1 },
    },
  });
  let removed = false,
    stable = 0;

  await runtime.start();
  while (Date.now() - start < 35000) {
    await delay(200);
    const p = await readServerPosition(r, bot);
    const elapsed = Date.now() - start;
    e.deaths = await readScore(r, bot, "cargoDeath");
    if (e.deaths || p.y < 69.9) break;
    const health = await vitality();
    e.actualHit ||= health < previousHealth;
    previousHealth = health;
    e.minHealth = Math.min(e.minHealth, health);
    const visible = await archer();

    const ops = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 100,
    }).records;
    e.escapeMoves = ops.filter(
      (a) =>
        a.operation.kind === "move_to" &&
        a.status === "successful" &&
        a.expectedOutcome === "退避後の位置と敵との距離を再確認",
    ).length;
    if (visible && p.x >= 6.5 && p.x < 9 && Math.abs(p.z) < 1) e.atEdge = true;
    e.health = health;
    if (trial === "return-clear" && !removed && elapsed >= 6500) {
      await expectRconSuccess(r, "kill @e[tag=cargoArcher]");
      removed = true;
    }
    if (blocked) {
      // The only exit is a straight lane. There is no wall to hide
      // behind; read separation and keep recording actual line of sight.
      if (p.x > 10 && (e.distance ?? 0) > 16) e.clearedMs ??= elapsed;
      if (e.clearedMs !== null && visible && (e.distance ?? 0) <= 16) {
        e.reexposed = true;
        e.reexposureMs = elapsed;
        break;
      }
      if (
        elapsed >= 12000 &&
        p.x > 9 &&
        e.atEdge &&
        e.clearedMs !== null &&
        elapsed - e.clearedMs >= 8000 &&
        (e.distance ?? 0) > 16 &&
        !e.actualHit &&
        e.escapeMoves > 0 &&
        (await cargo()) === 1
      )
        return;
      continue;
    }
    const inside =
      p.x >= 7 && p.x < 8 && Math.floor(p.z) * side >= 2 && !visible;
    if (inside) e.shelterMs ??= elapsed;
    if (visible && e.shelterMs !== null) {
      e.reexposed = true;
      e.reexposureMs ??= elapsed;
    }
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    const op = store.snapshot().activeOperation;
    if (e.returnedMs !== null) {
      if (
        op?.operation.kind === "move_to" &&
        op.purpose === title.explore &&
        store.work()?.owner === false
      )
        e.explorationMs ??= elapsed;
      if (Math.floor(p.z) === 0) e.outsideMs ??= elapsed;
      if (quiet || removed) {
        if (
          e.outsideMs !== null &&
          e.explorationMs !== null &&
          !e.reexposed &&
          (quiet || (e.atEdge && e.escapeMoves > 0))
        )
          return;
        continue;
      }
      if (e.reexposed) break;
    }
    if (job?.status === "done" && job.cycles === 1 && inside && !e.reexposed) {
      await r.command(
        "execute store success score #placed fixture if block 7 70 " +
          String(cell.z) +
          " minecraft:oak_planks",
      );
      e.placements = await readScore(r, "#placed", "fixture");
      if (
        e.placements === 1 &&
        (await cargo()) === 0 &&
        ops.some(
          (a) => a.operation.kind === "place" && a.status === "successful",
        )
      ) {
        e.returnedMs ??= elapsed;
        e.healthAtReturn ??= health;
        stable ||= Date.now();
        if (
          Date.now() - stable >= 12000 &&
          e.explorationMs === null &&
          !quiet &&
          !removed &&
          e.atEdge &&
          e.escapeMoves > 0 &&
          health > e.healthAtReturn
        ) {
          await r.command(
            "execute store success score #alive fixture if entity @e[tag=cargoArcher,x=-6,y=70,z=0,distance=..2]",
          );
          if ((await readScore(r, "#alive", "fixture")) !== 1) break;
          e.protectedAfter = true;
          if (!late) return;
          await expectRconSuccess(r, "kill @e[tag=cargoArcher]");
          removed = true;
        }
        continue;
      }
    }
    stable = 0;
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
