import { initial } from "../../src/control/outcomes.js";
import { DecisionChecks } from "../../src/control/decision.js";
import { step as missionStep } from "../../src/control/planning.js";
import { Prospect, surfaceRoutes } from "../../src/control/prospect.js";
import { setTimeout as delay } from "node:timers/promises";
import type { Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import { readScore, SmokeError } from "./server-checks.js";
import { diamondSupplyTrial } from "./ordeal-diamond.js";
import { galleryTrial } from "./ordeal-gallery.js";
import { trafficTrial } from "./ordeal-navigation.js";
import { checkpoint } from "./ordeal-shared.js";
import { longStairTrial } from "./ordeal-stairs.js";

// Keep the same shooters and exit. Opening the roof exposes only the
// start of the route. Observe both verdicts without moving into the gap.
export async function coverTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const w = client.survey;
  const target = { x: 20, y: 111, z: 0 };
  const check = () => {
    const reasons: string[] = [];
    const safe = w.observeApproaches(
      (_, why) => reasons.push(why),
      () => w.safeApproach(target, "travel"),
    );
    return { safe, reasons };
  };
  try {
    checkpoint("cover-pair");
    for (const cmd of [
      "fill -10 107 -2 -6 107 2 stone",
      "fill -10 110 -2 22 110 2 stone",
      'summon pillager -8.5 108 -0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["cover_probe"]}',
      'summon pillager -8.5 108 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["cover_probe"]}',
      "tp " + bot + " 0.5 111 0.5 -90 0",
    ])
      await r.command(cmd);
    await delay(850);
    const sky = w.context();
    if (sky.tick >= 10500 || sky.rain || w.thunderstorm())
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const before = check();
    if (!before.safe || before.reasons[0] !== "covered")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("fill -10 110 -2 -1 110 2 air");
    await delay(500);
    checkpoint("cover-open");
    const gap = check();
    if (gap.safe || gap.reasons[0] !== "unshielded")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("fill -10 110 -2 -1 110 2 stone");
    await delay(500);
    checkpoint("cover-restored");
    const after = check();
    if (!after.safe || after.reasons[0] !== "covered")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const walk = await body.execute({
      kind: "move_to",
      position: { x: 20.5, y: 111, z: 0.5 },
      range: 1.5,
    });
    await r.command("scoreboard players set #cover fixture 0");
    await r.command(
      "execute positioned 20.5 111 0.5 if entity @a[name=" +
        bot +
        ",distance=..2] if block -8 110 0 stone run scoreboard players set #cover fixture 1",
    );
    if (
      walk.status !== "successful" ||
      (await readScore(r, "#cover", "fixture")) !== 1
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("covered-arrival");
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("kill @e[tag=cover_probe]");
    await r.command("fill -10 107 -2 22 110 2 air");
    await delay(500);
  }
}

// A level flush rock floor, an ore hidden below it and exposed ore beyond
// the initial sight range. Only the walking surface may direct the first leg.
export async function rockTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  // A straight return is on cooldown. The first stair is outside the
  // initial scan, and retrying the destination cannot count as a leg.
  checkpoint("mine-return-setup");
  try {
    const w = client.survey;
    const home = { x: 42, y: 212, z: 0 };
    await r.command("fill 0 199 -1 30 199 1 stone");
    for (let i = 1; i <= 12; i++)
      await r.command(
        `fill ${30 + i} ${199 + i} -1 ${30 + i} ${199 + i} 1 stone`,
      );
    await r.command("tp " + bot + " 0.5 200 0.5 -90 0");
    await delay(700);
    const trip = new Prospect();
    const c = w.context();
    if (c.position.y !== 200 || w.block({ x: 28, y: 199, z: 0 }) !== "stone")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const available = (a: { survey: Point }) => a.survey.x !== home.x;
    const first = trip.plan(
      w,
      c,
      home,
      () => false,
      [c.position],
      new DecisionChecks(),
      true,
      undefined,
      undefined,
      available,
    );
    checkpoint("mine-return-gallery");
    if (
      !first?.via ||
      !first.returning ||
      first.survey.y !== 200 ||
      first.op?.kind !== "move_to" ||
      (await body.execute(first.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordResult(first, true);
    const landing = w.context();
    if (
      landing.position.x < 24 ||
      landing.position.y !== 200 ||
      !trip.returningToBase
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("mine-return-ascent");
    // The remaining distance is now below 32. Re-enter the normal
    // survey planner with the original destination still unavailable.
    const next = trip.plan(
      w,
      landing,
      home,
      () => false,
      [],
      new DecisionChecks(),
      true,
      undefined,
      undefined,
      available,
    );
    if (
      !next?.via ||
      next.survey.y <= 200 ||
      next.op?.kind !== "move_to" ||
      (await body.execute(next.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #ascent fixture 0");
    await r.command(
      "execute if entity @a[name=" +
        bot +
        ",x=31,y=201,z=-2,dx=12,dy=12,dz=4] if block 28 199 0 stone run scoreboard players set #ascent fixture 1",
    );
    if (
      (await readScore(r, "#ascent", "fixture")) !== 1 ||
      w.context().position.y <= 200
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 0 199 -1 42 212 1 air");
  }
  await diamondSupplyTrial(client, body, r, bot);
  await diamondSupplyTrial(client, body, r, bot, "junction");
  await trafficTrial(client, body, r, bot);
  await galleryTrial(client, body, r, bot);
  // Keep the daylight controls independent of night spawns. The long
  // descent has its own starting equipment and a separate survey history.
  await coverTrial(client, body, r, bot);
  const w = client.survey;
  try {
    checkpoint("outcrop-setup");
    for (const cmd of [
      "time set 3000",
      "fill 24 69 -20 28 69 -16 andesite",
      "setblock 18 69 -18 andesite",
      "setblock 26 68 -18 iron_ore",
      "setblock 36 69 -18 iron_ore",
      "tp " + bot + " 8.5 70 -17.5 -90 0",
    ])
      await r.command(cmd);
    await delay(700);
    const c = w.context();
    if (
      c.rain ||
      w.thunderstorm() ||
      c.tick < 3000 ||
      c.tick >= 4000 ||
      Math.hypot(c.position.x - 8.5, c.position.y - 70, c.position.z + 17.5) >
        0.75 ||
      w.block({ x: 26, y: 69, z: -18 }) !== "andesite"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("outcrop-baseline");
    const ores = () => w.ironSites().filter((p) => w.block(p) === "iron_ore");
    // At radius 48 the exposed face (28 blocks away) and the fixture's
    // eastern ore wall are in range. The deposit under andesite is not visible.
    const exposed = (p: Point) => p.x === 36 && p.y === 69 && p.z === -18;
    const initialOres = ores();
    if (
      !initialOres.some(exposed) ||
      initialOres.some(
        (p) =>
          !exposed(p) &&
          !(p.x === 40 && p.y >= 70 && p.y <= 72 && Math.abs(p.z) <= 6),
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const recent = Array.from({ length: 9 }, (_, i) => ({ x: i, y: 70, z: 1 }));
    const trip = new Prospect();
    // Simulate a missed earlier leg on another bearing. A real walk
    // must still reach the visible outcrop before recording it.
    const missed = trip.plan(
      w,
      c,
      c.position,
      (p) => p.x > c.position.x + 1,
      recent,
    );
    if (!missed || missed.returning)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    trip.recordResult(missed, false, recent);
    if (recent.length !== 9) throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("outcrop-selection");
    const selection = new DecisionChecks();
    const leg = trip.plan(
      w,
      c,
      c.position,
      () => false,
      recent,
      selection,
      true,
    );
    if (!leg || leg.op?.kind !== "move_to") {
      // Diagnose the *expected* fixture surface only after planning failed.
      // Never feed the known destination back to the prospector.
      const expected = { x: 26, y: 70, z: -18 };
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        console.log(
          "outcrop-check",
          JSON.stringify({
            health: c.health,
            food: c.food,
            ready:
              w.block(expected) === "air" &&
              w.block({ ...expected, y: 71 }) === "air",
            visible: w.visibleFloor(expected, true),
            safe: w.safeApproach(expected, "supply"),
            connected: surfaceRoutes(w, c.position, () => false, 37)(expected),
            excluded:
              Math.hypot(
                missed.survey.x - expected.x,
                missed.survey.y - expected.y,
                missed.survey.z - expected.z,
              ) < 15,
            reasons: selection.rows.map((row) => row.detail),
          }),
        );
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    checkpoint("outcrop-target");
    if (
      leg.survey.x < 24 ||
      leg.survey.x > 28 ||
      leg.survey.z < -20 ||
      leg.survey.z > -16 ||
      leg.survey.y !== 70
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("outcrop-move");
    if ((await body.execute(leg.op)).status !== "successful")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("outcrop-arrival");
    const landed = w.context().position;
    if (
      Math.hypot(
        landed.x - leg.op.position.x,
        landed.y - leg.op.position.y,
        landed.z - leg.op.position.z,
      ) > leg.op.range
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordResult(leg, true, recent);
    if (recent.at(-1) !== leg.survey || recent.includes(missed.survey))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("screened");
    const visible = ores();
    if (visible.some((p) => p.x === 26 && p.y === 68 && p.z === -18))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("exposed");
    if (!visible.some(exposed))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("rock-readback");
    await r.command("scoreboard players set #face fixture 0");
    await r.command(
      "execute positioned 26.5 70 -17.5 if entity @a[name=" +
        bot +
        ",distance=..2] if block 26 68 -18 iron_ore if block 26 69 -18 andesite if block 36 69 -18 iron_ore run scoreboard players set #face fixture 1",
    );
    if ((await readScore(r, "#face", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("exposed-dig");
    const area = {
      kind: "source" as const,
      dimension: c.dimension,
      id: 2,
      a: { x: 26, y: 68, z: -18 },
      b: { x: 36, y: 69, z: -18 },
    };
    const supply = roomSchema.parse({
      seq: 3,
      zones: [area],
      jobs: [
        {
          id: 1,
          title: "ore",
          goal: "",
          priority: 50,
          dimension: c.dimension,
          intent: { kind: "supply", item: "iron_ore", count: 1 },
          schedule: { when: "now" },
          deadline: null,
          status: "working",
          next: 0,
          cursor: 0,
          tries: 0,
          approved: [],
          cycles: 0,
          matched: 0,
          start: 0,
          urgent: false,
          triggered: true,
          skipped: [],
          phase: "",
        },
      ],
    });
    const job = supply.jobs[0];
    if (!job) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const nextOre = async () =>
      missionStep(supply, job, await body.observe(), w, w.context()).op;
    const approach = await nextOre();
    if (approach?.kind !== "move_to" || approach.position.x !== 36.5)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command(
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
    );
    await delay(400);
    const walk = await body.execute(approach);
    const ore = { x: 36, y: 69, z: -18 };
    if (
      walk.status !== "successful" ||
      !w
        .ironSites()
        .some((p) => p.x === ore.x && p.y === ore.y && p.z === ore.z)
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const dig = await nextOre();
    if (
      dig?.kind !== "dig" ||
      dig.position.x !== ore.x ||
      dig.position.y !== ore.y ||
      dig.position.z !== ore.z
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    if ((await body.execute(dig)).status !== "successful")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("scoreboard players set #face fixture 0");
    await r.command(
      "execute if block 26 68 -18 iron_ore if block 26 69 -18 andesite if block 36 69 -18 air run scoreboard players set #face fixture 1",
    );
    if ((await readScore(r, "#face", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // The other long-range approaches are blocked. Return on foot,
    // then inspect a different, connected outcrop during the pause.
    checkpoint("local-inspection");
    const home = { x: 8, y: 70, z: -18 };
    const back = trip.plan(
      w,
      w.context(),
      home,
      (p) => Math.floor(p.x) !== 8 || Math.floor(p.z) !== -18,
      recent,
    );
    if (
      !back?.returning ||
      back.op?.kind !== "move_to" ||
      (await body.execute(back.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    trip.recordResult(back, true, recent);
    await r.command("fill 13 69 -21 13 69 -15 birch_stairs[facing=east]");
    await delay(400);
    if (w.block({ x: 13, y: 69, z: -18 }) !== "birch_stairs")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const memory = initial(c.dimension, Date.now());
    const nearby = (history = memory) =>
      trip.inspect(
        w,
        w.context(),
        home,
        (p) => Math.abs(p.z + 18) > 3 || p.x < 4 || p.x > 22,
        recent,
        true,
        false,
        () => true,
        history,
      );
    const step = nearby();
    if (
      step?.inspection.x !== 18 ||
      step.op?.kind !== "move_to" ||
      (await body.execute(step.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #face fixture 0");
    await r.command(
      "execute positioned 18.5 70 -17.5 if entity @a[name=" +
        bot +
        ",distance=..2] if block 26 68 -18 iron_ore if block 18 69 -18 andesite run scoreboard players set #face fixture 1",
    );
    if ((await readScore(r, "#face", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    trip.recordInspection(step.inspection, true, w, memory);
    if (
      nearby() ||
      recent.includes(step.inspection) ||
      !trip.localWork(Date.now(), c.dimension)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("local-inspection-reload");
    const restored = roomSchema.parse(
      JSON.parse(JSON.stringify({ experience: memory })),
    ).experience;
    if (!restored || (await body.execute(back.op)).status !== "successful")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    // Same return and terrain. Only the restored history distinguishes the
    // empty outcrop from an unvisited candidate.
    if (
      nearby(initial(c.dimension, Date.now()))?.inspection.x !== 18 ||
      nearby(restored)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command("setblock 18 69 -18 granite");
    await delay(400);
    const changed = nearby(restored);
    if (
      changed?.inspection.x !== 18 ||
      changed.op?.kind !== "move_to" ||
      (await body.execute(changed.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await r.command("scoreboard players set #face fixture 0");
    await r.command(
      "execute positioned 18.5 70 -17.5 if entity @a[name=" +
        bot +
        ",distance=..2] if block 26 68 -18 iron_ore if block 18 69 -18 granite run scoreboard players set #face fixture 1",
    );
    if ((await readScore(r, "#face", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await r.command("kill @e[type=item,x=34,y=68,z=-20,dx=5,dy=5,dz=5]");
    await r.command("clear " + bot);
    await r.command("fill 13 69 -21 13 69 -15 grass_block");
    await r.command("setblock 18 69 -18 grass_block");
    await r.command("fill 24 69 -20 28 69 -16 grass_block");
    await r.command("setblock 26 68 -18 dirt");
    await r.command("setblock 36 69 -18 grass_block");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await delay(500);
  }
  await longStairTrial(client, body, r, bot);
  return true;
}
