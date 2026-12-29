import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";

export interface MealEvidence {
  bedStart?: boolean;
  bedExitMs?: number;
  shotBeforeMeal: boolean;
  exposedMeal: boolean;
  coveredMeal: boolean;
  mealMs: number | null;
  foodBefore: number | null;
  foodAfter: number | null;
  minHealth: number | null;
  health: number | null;
  deaths: number;
  patrolFinished: boolean;
}

const behindWall = (p: { x: number; z: number } | null) =>
  !!p && p.x >= 3.5 && p.x < 6 && p.z >= -1 && p.z < 1;

// Compare sightings, not damage attribution. Match both observations to
// the journal so a later patrol move cannot supply the escape evidence.
function forkSightings(store: CompanionStore, start: number, mealId?: string) {
  if (!mealId) return false;
  const { records } = store.readOutcomeHistory({
    from: new Date(start).toISOString(),
    to: new Date().toISOString(),
    limit: 40,
  });
  const index = records.findIndex((o) => o.operationId === mealId);
  const meal = records[index];
  if (
    meal?.operation.kind !== "consume" ||
    meal.status !== "successful" ||
    !meal.bodyEvidence.sameLife ||
    meal.bodyEvidence.before.source !== "minecraft" ||
    !behindWall(meal.bodyEvidence.before.position)
  )
    return false;
  const escape = records
    .slice(0, index)
    .reverse()
    .find(
      (o) =>
        o.operation.kind === "move_to" &&
        o.status === "successful" &&
        o.bodyEvidence.sameLife &&
        behindWall(o.bodyEvidence.after.position) &&
        o.bodyEvidence.before.position !== null &&
        !behindWall(o.bodyEvidence.before.position),
    );
  if (!escape) return false;
  const episode = (kind: "move_to" | "consume", id: string) => {
    const schema = z.object({
      outcome: z.object({
        operationId: z.literal(id),
        operation: z.object({ kind: z.literal(kind) }),
      }),
      ranged: z.object({ before: z.unknown().optional() }).optional(),
    });
    for (const memory of store.recall(kind, 20)) {
      if (memory.kind !== "episode") continue;
      const match = schema.safeParse(memory.metadata);
      if (match.success) return match.data;
    }
  };
  const move = episode("move_to", escape.operationId);
  const eating = episode("consume", mealId);
  return (
    !!eating &&
    eating.ranged?.before === null &&
    z
      .object({
        species: z.literal("pillager"),
        distance: z.number().positive(),
      })
      .safeParse(move?.ranged?.before).success
  );
}

// The archer can shoot across the gap but cannot follow around the corner.
export async function safeMeal(
  r: LocalRcon,
  bot: string,
  room: ControlRoom,
  store: CompanionStore,
  runtime: CompanionRuntime,
  e: MealEvidence,
  record: () => Promise<void>,
  scenario:
    "safe-meal" | "pinned-meal" | "emergency-meal" | "fork-meal" | "bed-meal",
) {
  const beds = scenario === "bed-meal";
  const emergency = scenario === "emergency-meal";
  const pinned = scenario === "pinned-meal" || emergency;
  const meal = emergency ? "rotten_flesh" : "cooked_beef";
  const home = { x: pinned ? 0 : 5, y: 70, z: 0 };
  await r.command("weather clear");
  // Do not remove the block under the player, even for a server tick.
  await r.command("fill -10 70 -10 10 74 13 air");
  await r.command("fill -10 65 1 10 69 13 air");
  await r.command("fill -10 65 -10 10 69 -2 air");
  await r.command("fill -10 65 -1 -1 69 0 air");
  await r.command("fill 6 65 -1 10 69 0 air");
  for (const cmd of [
    "fill 0 69 -1 5 69 0 grass_block",
    "fill 2 70 1 5 72 1 stone_bricks",
    "setblock 0 69 6 stone",
    "scoreboard objectives add mealDeath deathCount",
    "scoreboard players set " + bot + " mealDeath 0",
  ])
    await expectRconSuccess(r, cmd);
  // The longer open run increases the distance but leaves the entire
  // escape in view. The side wall and the meal criteria stay unchanged.
  if (scenario === "fork-meal")
    await expectRconSuccess(r, "fill 0 69 -7 0 69 -2 grass_block");
  // Start on a mattress with a second bed across the only route to
  // cover. The rear wall keeps the first shot from pushing us off it.
  if (beds) {
    await r.command("tp " + bot + " 0.5 71 0.5");
    await r.command("fill -1 70 -2 1 72 -2 stone_bricks");
    await r.command("fill -1 70 -1 -1 72 0 stone_bricks");
    for (const x of [0, 1]) {
      await r.command(
        `setblock ${x} 70 0 white_bed[facing=north,part=foot] strict`,
      );
      await r.command(
        `setblock ${x} 70 -1 white_bed[facing=north,part=head] strict`,
      );
    }
    await r.command("tp " + bot + " 0.5 70.5625 0.5");
  }
  // Straight dead end. There is floor toward the shooter, but no exit
  // behind or beside the player. Only the bot can close the line of fire.
  if (pinned) {
    for (const cmd of [
      "fill 0 69 1 0 69 3 stone",
      "fill -1 70 -1 -1 72 3 stone",
      "fill 1 70 -1 1 72 3 stone",
      "fill 0 70 -1 0 72 -1 stone",
    ])
      await expectRconSuccess(r, cmd);
  }
  await r.command("clear " + bot);
  if (pinned) await expectRconSuccess(r, "give " + bot + " cobblestone 2");
  const screened = async () => {
    await r.command("scoreboard players set #screen fixture 0");
    await r.command(
      "execute if block 0 70 2 cobblestone if block 0 71 2 cobblestone run scoreboard players set #screen fixture 1",
    );
    return (await readScore(r, "#screen", "fixture")) === 1;
  };
  await expectRconSuccess(r, "give " + bot + " " + meal + " 2");
  const portions = () =>
    readInventoryCount(r, bot, meal, "#quantity", "fixture");
  const vital = async (name: string) => {
    await r.command("scoreboard players set #vital fixture -1");
    await r.command(
      "execute store result score #vital fixture run data get entity " +
        bot +
        " " +
        name +
        " 10",
    );
    const n = await readScore(r, "#vital", "fixture");
    if (n < 0) throw new SmokeError("SERVER_READBACK_MISMATCH");
    return n / 10;
  };
  room.rememberLandmarks({ home });
  const patrol = () =>
    room.command(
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
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "patrol", route: [home, { ...home, z: -1 }] },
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
  // Keep first-login immunity outside the damage and shooting window,
  // including when observation recording is disabled.
  await delay(2500);
  await expectRconSuccess(
    r,
    "effect give " + bot + " minecraft:hunger 2 170 true",
  );
  await delay(2250);
  e.foodBefore = await vital("foodLevel");
  if (e.foodBefore !== 17 || (await portions()) !== 2)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  await expectRconSuccess(
    r,
    "damage " + bot + (emergency ? " 10" : " 4") + " minecraft:generic",
  );
  await delay(800);
  const before = await vital("Health");
  await expectRconSuccess(
    r,
    'summon pillager 0.5 70 6.5 {PersistenceRequired:1b,Tags:["archer"]}',
  );
  await expectRconSuccess(
    r,
    "item replace entity @e[tag=archer,limit=1] weapon.mainhand with crossbow",
  );
  const ready = Date.now();
  while (Date.now() - ready < 20000 && (await vital("Health")) >= before)
    await delay(100);
  const hit = await vital("Health");
  e.shotBeforeMeal = hit < before && hit > 0;
  if (!e.shotBeforeMeal) throw new SmokeError("SERVER_READBACK_MISMATCH");
  if (beds) {
    const p = await readServerPosition(r, bot);
    await r.command("scoreboard players set #beds fixture 0");
    await r.command(
      "execute if block 0 70 0 white_bed if block 0 70 -1 white_bed if block 1 70 0 white_bed if block 1 70 -1 white_bed run scoreboard players set #beds fixture 1",
    );
    e.bedStart =
      p.x >= 0 &&
      p.x < 1 &&
      p.z >= -1 &&
      p.z < 1 &&
      Math.abs(p.y - 70.5625) < 0.01 &&
      (await readScore(r, "#beds", "fixture")) === 1;
    if (!e.bedStart) throw new SmokeError("WORLD_FIXTURE_FAILED");
  }
  e.minHealth = hit;
  const start = Date.now();
  let coveredMealId: string | undefined;
  await runtime.start();
  while (Date.now() - start < 35000) {
    await delay(100);
    const p = await readServerPosition(r, bot);
    e.deaths = await readScore(r, bot, "mealDeath");
    if (e.deaths) {
      e.minHealth = 0;
      break;
    }
    if (p.y < 69.9) break;
    const hidden = pinned ? p.z < 2 && (await screened()) : behindWall(p);
    if (
      beds &&
      hidden &&
      e.bedExitMs === undefined &&
      Math.abs(p.y - 70) < 0.01
    )
      e.bedExitMs = Date.now() - start;
    const active = store.snapshot().activeOperation;
    if (active?.operation.kind === "consume") {
      if (hidden) {
        e.coveredMeal = true;
        if (e.mealMs === null) coveredMealId = active.operationId;
      } else e.exposedMeal = true;
    }
    e.health = await vital("Health");
    e.minHealth = Math.min(e.minHealth, e.health);
    e.foodAfter = await vital("foodLevel");
    // Leave the choice of shelter entirely to the bot. The job must
    // not point the way to cover before a verified meal.
    if (e.foodAfter > e.foodBefore && e.mealMs === null) {
      e.mealMs = Date.now() - start;
      if (hidden && e.coveredMeal && !e.exposedMeal) {
        if (pinned) await expectRconSuccess(r, "fill 0 70 -1 0 72 -1 air");
        await patrol();
      }
    }
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    e.patrolFinished = job?.status === "done" && job.cycles === 1;
    if (e.exposedMeal && e.mealMs !== null) break;
    if (
      hidden &&
      e.coveredMeal &&
      e.mealMs !== null &&
      e.health > hit &&
      (!beds || e.bedExitMs !== undefined) &&
      e.patrolFinished &&
      !e.exposedMeal &&
      (await portions()) === 1 &&
      (!pinned ||
        (await readInventoryCount(
          r,
          bot,
          "cobblestone",
          "#stone",
          "fixture",
        )) === 0)
    ) {
      if (
        scenario === "fork-meal" &&
        !forkSightings(store, start, coveredMealId)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      return;
    }
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
