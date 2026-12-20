import { setTimeout as pause } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import nbt from "prismarine-nbt";
import { startRecording } from "./recording.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";
import { reached, travel, type Crossing, type Leg } from "./traversal.js";
import {
  courses,
  buildCourse,
  closeLane,
  type Course,
} from "./biome-courses.js";
function select(s: string) {
  return courses.filter(
    (c) =>
      s === "amp-biomes" ||
      s === "amp-all" ||
      s === "amp-group-" + c.group ||
      s === "amp-" + c.name.replaceAll("_", "-") ||
      (s === "amp-sample" &&
        [
          "snowy_slopes",
          "desert",
          "dripstone_caves",
          "ocean",
          "dappled_forest",
          "taiga",
          "deep_frozen_ocean",
        ].includes(c.name)),
  );
}
export function isAmplified(n: string | undefined): n is `amp-${string}` {
  return n === "amp-natural" || (!!n && select(n).length > 0);
}
export interface Traversal {
  name: string;
  legs: Leg[];
  frames?: number;
}
function progress(s: string) {
  if (process.env.COMPANION_SMOKE_PROGRESS === "1")
    process.stderr.write("AMP " + s + "\n");
}
export async function prepareAmplified(r: LocalRcon, dir: string) {
  await r.command("forceload add -32 -32 47 31");
  await pause(2500);
  await r.command("gamerule minecraft:advance_time false");
  await r.command("gamerule minecraft:spawn_mobs false");
  await r.command("gamerule minecraft:random_tick_speed 0");
  await r.command("time set noon");
  await r.command("weather clear");
  await r.command("gamerule minecraft:spawn_radius 0");
  for (const [name, type] of [
    ["fixture", "dummy"],
    ["damage", "minecraft.custom:minecraft.damage_taken"],
    ["loss", "deathCount"],
  ])
    await expectRconSuccess(r, `scoreboard objectives add ${name} ${type}`);
  await r.command("fill -12 305 -3 -6 305 3 stone");
  await r.command("fill -12 306 -3 -6 311 3 air");
  await expectRconSuccess(r, "setworldspawn -9 306 0");
  await r.command("save-all");
  const settings = join(
    dir,
    "companion-fixture",
    "dimensions",
    "minecraft",
    "overworld",
    "data",
    "minecraft",
    "world_gen_settings.dat",
  );
  const root = nbt.simplify(
    (await nbt.parse(await readFile(settings))).parsed,
  ) as {
    data?: {
      dimensions?: Record<string, { generator?: { settings?: string } }>;
    };
  };
  if (
    root.data?.dimensions?.["minecraft:overworld"]?.generator?.settings !==
    "minecraft:amplified"
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  progress("generator verified");
}
// Reproducible endpoints in the isolated generated world. No path or edits between them.
const natural: Crossing[] = [
  {
    name: "foothill",
    start: { x: -19.5, y: 65, z: 16.5 },
    end: { x: 12.5, y: 82, z: 8.5 },
  },
  {
    name: "upland",
    start: { x: 4.5, y: 96, z: -143.5 },
    end: { x: 30.5, y: 114, z: -131.5 },
  },
];
export function courseNames(s: string) {
  return [
    ...(s === "amp-all" || s === "amp-natural" ? natural : []),
    ...select(s),
  ].map((c) => c.name);
}
export async function runAmplified(
  s: string,
  r: LocalRcon,
  body: PlayerBody,
  player: string,
  port: number,
  rows: Traversal[],
  bridge: boolean,
  onLeg?: (trip: Traversal) => void,
) {
  for (const key of ["loss", "damage"])
    await r.command(`scoreboard players set ${player} ${key} 0`);
  const chosen: (Crossing | Course)[] = [
    ...(s === "amp-all" || s === "amp-natural" ? natural : []),
    ...select(s),
  ];
  if (!chosen.length) throw new SmokeError("WORLD_FIXTURE_FAILED");
  let rebuilding = false;
  for (const course of chosen) {
    const { x, y, z } = course.start;
    progress("start " + course.name);
    const row: Traversal = { name: course.name, legs: [] };
    rows.push(row);
    if ("group" in course) {
      await r.command(`tp ${player} -9 306 0`);
      // Replacing terrain breaks unsupported plants in neighbouring cells.
      // Keep those drops out of later trials without clearing the player's inventory.
      if (!rebuilding) {
        await expectRconSuccess(r, "gamerule minecraft:block_drops false");
        rebuilding = true;
      }
      await buildCourse(r, course);
    }
    await r.command(`effect give ${player} minecraft:saturation 1 10 true`);
    await r.command(`tp ${player} ${x} ${y} ${z}`);
    await pause(1300);
    const initial = (await body.observe()).self;
    if (
      initial.inventory.length !== 0 ||
      !reached(await readServerPosition(r, player), course.start) ||
      !reached(initial.position, course.start)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const hike: { course: Crossing; stage: "out" | "back" | "done" } = {
      course,
      stage: "out",
    };
    const finish =
      process.env.COMPANION_SMOKE_RECORD === "1"
        ? await startRecording(
            port,
            r,
            player,
            body,
            "amp-" + course.name.replaceAll("_", "-"),
            bridge,
            () => false,
            () => undefined,
            () => undefined,
            undefined,
            hike,
          )
        : undefined;
    try {
      for (const reverse of [false, true]) {
        if (reverse) hike.stage = "back";
        let route: Crossing = course;
        if (reverse && "group" in course) {
          const used = row.legs[0]?.side ?? 0;
          await closeLane(r, course, used);
          await pause(400);
          route = { ...course, bridgeSide: -used };
        }
        const leg = await travel(r, body, player, route, reverse);
        if ((await body.observe()).self.inventory.length !== 0)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        row.legs.push(leg);
        onLeg?.(row);
        progress(JSON.stringify(row));
        if (leg.failure === "harm") throw new SmokeError("JOURNEY_INCOMPLETE");
        if (!leg.success) break;
        if (reverse) {
          hike.stage = "done";
          if (finish) await pause(550);
        }
      }
    } finally {
      if (finish) row.frames = await finish();
    }
  }
  if (rows.some((t) => t.legs.length !== 2 || t.legs.some((l) => !l.success)))
    throw new SmokeError("JOURNEY_INCOMPLETE");
}
