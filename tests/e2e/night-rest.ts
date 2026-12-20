import { setTimeout as delay } from "node:timers/promises";
import type { Survey } from "../../src/minecraft/survey.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import { roomSchema } from "../../src/control/model.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readServerPosition,
  readScore,
  SmokeError,
} from "./server-checks.js";

export interface RestEvidence {
  localSleep: boolean;
  occupiedReadback: boolean;
  firstBedDistance: number | null;
  beforeClearDistance: number | null;
  sleepDelayMs: number | null;
  safeBedChoices: number | null;
}

// Model the last seconds of the ordinary five-minute exclusion around
// a previous death. Both beds exist throughout and the far bed is usable.
export async function setupNightRest(
  r: LocalRcon,
  s: Survey,
  store: CompanionStore,
  e: RestEvidence,
) {
  await r.command("forceload add -16 -8 56 8");
  await delay(800);
  await r.command("fill -16 70 -8 56 77 8 air");
  await r.command("fill -16 69 -8 56 69 8 grass_block");
  await expectRconSuccess(r, "time set 19340");
  for (const x of [-9, 47]) {
    const outside = x < 0 ? x - 3 : x + 3;
    for (const cmd of [
      `fill ${x - 3} 73 -4 ${x + 3} 73 4 oak_planks`,
      `fill ${outside} 70 -4 ${outside} 72 4 oak_planks`,
      `fill ${x - 3} 70 -4 ${x + 3} 72 -4 oak_planks`,
      `fill ${x - 3} 70 4 ${x + 3} 72 4 oak_planks`,
      `setblock ${x} 70 1 red_bed[facing=north,part=foot]`,
      `setblock ${x} 70 0 red_bed[facing=north,part=head]`,
    ])
      await expectRconSuccess(r, cmd);
  }
  await expectRconSuccess(r, "fill -5 70 -1 -5 70 1 oak_fence");
  for (let k = 0; k < 30; k++) {
    await delay(200);
    const beds = s
      .beds()
      .filter(
        (b) =>
          b.indoor &&
          !b.unsafe &&
          !b.occupied &&
          s.safeApproach(b.head, "rest"),
      );
    e.safeBedChoices = beds.length;
    if (
      s.context().tick >= 12541 &&
      [-9, 47].every((x) => beds.some((b) => b.head.x === x))
    ) {
      const at = Date.now() - 282000;
      store.writeRoom(
        roomSchema.parse({
          losses: [
            {
              site: { x: -13, y: 70, z: 0 },
              dimension: "overworld",
              at,
              failed: false,
            },
          ],
        }),
      );
      return at + 300000;
    }
  }
  throw new SmokeError("WORLD_FIXTURE_FAILED");
}

export async function nightRestTrial(
  r: LocalRcon,
  bot: string,
  store: CompanionStore,
  runtime: CompanionRuntime,
  clearAt: number,
  e: RestEvidence,
) {
  const start = Date.now();
  if (clearAt - start < 8000) throw new SmokeError("WORLD_FIXTURE_FAILED");
  await runtime.start();
  while (Date.now() - start < 75000) {
    await delay(200);
    const active = store.snapshot().activeOperation?.operation;
    if (
      active?.kind === "move_to" &&
      (active.position.x === 47.5 || active.position.x === -8.5)
    )
      e.firstBedDistance ??= Math.abs(active.position.x - 0.5);
    const p = await readServerPosition(r, bot);
    const dist = Math.ceil(Math.hypot(p.x - 0.5, p.z - 0.5));
    if (Date.now() < clearAt)
      e.beforeClearDistance = Math.max(e.beforeClearDistance ?? 0, dist);
    if (dist > 24) break;
    if (Date.now() < clearAt) continue;
    if ((e.beforeClearDistance ?? 0) > 4) break;
    await r.command(
      "execute if block -9 70 0 red_bed[occupied=true] run scoreboard players set #sleep fixture 1",
    );
    if (!e.occupiedReadback) {
      await r.command("scoreboard players add #sleep fixture 0");
      e.occupiedReadback = (await readScore(r, "#sleep", "fixture")) === 1;
    }
    e.localSleep = store
      .readRecentOutcomes()
      .some(
        (o) =>
          o.operation.kind === "sleep" &&
          o.operation.position.x === -9 &&
          o.status === "successful" &&
          o.bodyEvidence.after.sleeping,
      );
    if (
      e.occupiedReadback &&
      e.localSleep &&
      e.beforeClearDistance !== null &&
      e.firstBedDistance === 9 &&
      dist <= 12
    ) {
      e.sleepDelayMs = Date.now() - clearAt;
      return;
    }
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}

// Both beds are within use range. A recent loss excludes every trip.
// Let the server keep spawning mobs during the blocked and clear phases.
export async function setupShelteredRest(
  r: LocalRcon,
  s: Survey,
  store: CompanionStore,
) {
  for (const cmd of [
    "fill -4 69 -4 4 73 4 oak_planks hollow",
    "setblock 0 72 0 sea_lantern",
    "time set 16000",
    "gamerule minecraft:spawn_mobs true",
    "gamerule minecraft:advance_time true",
    "execute store result score #spawning fixture run gamerule minecraft:spawn_mobs",
    'summon zombie 5.5 70 0.5 {Tags:["sentry335"],NoAI:1b,Silent:1b,PersistenceRequired:1b}',
  ])
    await r.command(cmd);
  if ((await readScore(r, "#spawning", "fixture")) !== 1)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  for (const x of [-2, 2]) {
    await expectRconSuccess(
      r,
      `setblock ${x} 70 1 red_bed[facing=north,part=foot]`,
    );
    await expectRconSuccess(
      r,
      `setblock ${x} 70 0 red_bed[facing=north,part=head]`,
    );
  }
  await delay(1200);
  const beds = s.beds();
  if (
    s.block({ x: 0, y: 69, z: 0 }) !== "oak_planks" ||
    [-1, 0, 1].some((x) =>
      [70, 71].some((y) => s.block({ x, y, z: 0 }) !== "air"),
    ) ||
    beds.length !== 2 ||
    !beds.every((b) => b.unsafe && b.indoor && !b.occupied)
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  store.writeRoom(
    roomSchema.parse({
      losses: [
        {
          site: { x: 1, y: 70, z: 1 },
          dimension: "overworld",
          at: Date.now() - 60000,
          failed: false,
        },
      ],
    }),
  );
}

export async function shelteredRestTrial(
  r: LocalRcon,
  bot: string,
  s: Survey,
  store: CompanionStore,
  runtime: CompanionRuntime,
  e: RestEvidence,
) {
  await runtime.start();
  const start = Date.now();
  const attempts = () =>
    store.readRecentOutcomes().filter((o) => o.operation.kind === "sleep");
  while (Date.now() - start < 6700) {
    await delay(250);
    const p = await readServerPosition(r, bot);
    e.beforeClearDistance = Math.max(
      e.beforeClearDistance ?? 0,
      Math.ceil(Math.hypot(p.x - 0.5, p.z - 0.5)),
    );
    if (e.beforeClearDistance > 0 || attempts().length)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  }
  await r.command("scoreboard players set #sleep fixture 0");
  await r.command("kill @e[tag=sentry335]");
  const released = Date.now();
  let clearAt: number | undefined;
  while (
    Date.now() - (clearAt ?? released) <
    (clearAt === undefined ? 6000 : 22000)
  ) {
    for (const x of [-2, 2])
      await r.command(
        `execute if block ${x} 70 0 red_bed[occupied=true] run scoreboard players set #sleep fixture ${x}`,
      );
    const occupiedX = await readScore(r, "#sleep", "fixture");
    const slept = attempts().find(
      (o) =>
        o.status === "successful" && o.bodyEvidence.after.sleeping === true,
    );
    e.localSleep ||= !!slept;
    if (slept?.operation.kind === "sleep") {
      const target = slept.operation.position;
      e.occupiedReadback ||=
        Math.abs(occupiedX) === 2 &&
        target.x === occupiedX &&
        target.y === 70 &&
        target.z === 0;
    }
    if (store.readRecentOutcomes().some((o) => o.operation.kind === "move_to"))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    if (clearAt === undefined) {
      // The runtime may have occupied one of the two initially empty beds
      // before the first poll. Only count that exact bed on dual confirmation.
      const used =
        slept?.operation.kind === "sleep" && e.occupiedReadback
          ? slept.operation.position
          : undefined;
      e.safeBedChoices = s
        .beds()
        .filter(
          (b) =>
            !b.unsafe &&
            b.indoor &&
            s.safeApproach(b.head, "rest") &&
            (!b.occupied ||
              (used &&
                b.head.x === used.x &&
                b.head.y === used.y &&
                b.head.z === used.z)),
        ).length;
      if (e.safeBedChoices === 2) clearAt = Date.now();
    }
    if (clearAt !== undefined && e.localSleep && e.occupiedReadback) {
      e.sleepDelayMs = Date.now() - clearAt;
      return;
    }
    await delay(100);
  }
  throw new SmokeError(
    clearAt === undefined ? "WORLD_FIXTURE_FAILED" : "SERVER_READBACK_MISMATCH",
  );
}
