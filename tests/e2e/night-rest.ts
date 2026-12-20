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
