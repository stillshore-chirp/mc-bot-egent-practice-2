import { EscapePolicy } from "../../src/player/escape-policy.js";
import {
  FieldDefense,
  escapeHazards,
  escapeRoute,
  visibleThreats,
  travelContact,
} from "../../src/player/field-defense.js";
import { cell } from "../../src/control/gallery.js";
import { setTimeout as delay } from "node:timers/promises";
import { key } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";
import {
  type Create,
  checkpoint,
  executeRepairStep,
  makeRoom,
} from "./ordeal-shared.js";

// Isolate the melee decision and the actual hit. Freeze both mobs to
// exclude damage from the golem's own attack and keep the spacing stable.
export async function golemSweepTrial(
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const guard = "@e[tag=guard_trial,limit=1]";
  const hostile = "@e[tag=guard_enemy,limit=1]";
  for (const cmd of [
    "time set 16000",
    "fill -8 207 -8 8 207 8 stone",
    "fill -8 208 -8 8 213 8 air",
    "clear " + bot,
    "tp " + bot + " 0.5 208 0.5 180 0",
    "item replace entity " + bot + " weapon.mainhand with stone_sword",
    'summon zombie 0.5 208 -1.8 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,Tags:["guard_enemy"]}',
    'summon iron_golem 1.7 208 -1.8 {NoAI:1b,PersistenceRequired:1b,Tags:["guard_trial"]}',
  ])
    await r.command(cmd);
  await delay(1100);
  const health = async (who: string) => {
    await expectRconSuccess(
      r,
      "execute store result score #health fixture run data get entity " +
        who +
        " Health 10",
    );
    return readScore(r, "#health", "fixture");
  };
  const view = await body.observe();
  const mobs = visibleThreats(view, owner);
  const enemy = mobs.find((m) => m.name === "zombie" && m.distance <= 2.95);
  const start = await readServerPosition(r, bot);
  const before = await health(guard),
    hp = await health(hostile);
  checkpoint(
    "sweep-setup-" +
      [
        before,
        hp,
        Number(!!enemy),
        Number(view.self.equipment.hand?.name === "stone_sword"),
      ].join("-"),
  );
  if (
    !enemy ||
    before !== 1000 ||
    hp !== 200 ||
    view.self.equipment.hand?.name !== "stone_sword"
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const step = new FieldDefense().pushContact(
    view,
    [enemy],
    body,
    Date.now(),
    () => true,
  );
  if (
    step?.operation?.kind !== "attack" ||
    step.operation.entityId !== enemy.id
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const hit = await body.execute(step.operation, undefined, true, step.checks);
  const after = await health(guard),
    remaining = await health(hostile);
  checkpoint(
    "sweep-hit-" + hit.status + "-" + String(after) + "-" + String(remaining),
  );
  if (hit.status !== "successful" || remaining >= hp || after !== before)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  const move = await body.execute(
    { kind: "move_to", position: { x: 0.5, y: 208, z: 5.5 }, range: 0.6 },
    undefined,
    true,
  );
  const end = await readServerPosition(r, bot);
  checkpoint("sweep-exit-" + move.status + "-" + (end.z - start.z).toFixed(1));
  if (
    move.status !== "successful" ||
    end.z - start.z < 4 ||
    (await health(bot)) <= 0 ||
    (await health(guard)) !== before
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
}

// Resume a repair around the bend after leaving a stone path for
// iron paving. Keep the firing line fixed while the skeleton shoots.
export async function shooterReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  scenario: boolean | "witch" = false,
) {
  const crossfire = scenario === true;
  const witch = scenario === "witch";
  const enemy = "@e[tag=lane_archer,limit=1]";
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const position = crossfire ? { x: -1, y: 207, z: 4 } : { x: 4, y: 207, z: 5 };
  const policy = new EscapePolicy();
  try {
    for (const cmd of [
      "time set 16000",
      "clear " + bot,
      "give " + bot + " dirt 1",
      "fill -12 206 -2 7 211 8 stone",
      "fill -10 208 0 4 210 0 air",
      "fill 4 208 1 4 210 6 air",
      "fill 1 207 0 4 207 0 iron_block",
      "fill 4 207 1 4 207 4 iron_block",
      "setblock 4 207 5 air",
      ...(crossfire
        ? [
            // Two bends hide the archer on approach and the zombie on departure.
            "fill 4 207 1 4 210 6 stone",
            "fill 5 208 0 5 210 4 air",
            "fill -1 208 1 -1 210 4 air",
            "setblock -1 207 4 air",
            "tp " + bot + " 5.5 208 1.5 90 0",
            'summon zombie 5.5 208 3.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,Tags:["lane_chaser"]}',
          ]
        : ["tp " + bot + " -0.33 208 0.5 90 0"]),
      ...(witch
        ? [
            'summon witch -9.0 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["lane_archer"]}',
          ]
        : [
            'summon skeleton -9.0 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["lane_archer"]}',
            "item replace entity " + enemy + " weapon.mainhand with bow",
            "effect give " + enemy + " slowness infinite 10 true",
          ]),
    ])
      await r.command(cmd);
    await delay(750);
    store.writeRoom(
      roomSchema.parse({
        landmarks: {
          home: witch
            ? { x: -6, y: 208, z: 10 }
            : crossfire
              ? { x: 18, y: 208, z: 0 }
              : { x: 2, y: 208, z: 14 },
        },
        repairs: [
          {
            dimension,
            position,
            item: "dirt",
            evidence: "design",
            at: Date.now(),
          },
        ],
      }),
    );
    const room = makeRoom(client, store);
    const flee = (
      v: Awaited<ReturnType<PlayerBody["observe"]>>,
      now: number,
    ) => {
      const map = body.worksite?.();
      if (!map) throw new SmokeError("WORLD_FIXTURE_FAILED");
      const mobs = visibleThreats(v, owner);
      const context = {
        v,
        map,
        mobs,
        room,
        now,
        hurt: witch,
        chase: true,
        freshLife: false,
        lava: undefined,
        travelThreat: undefined,
        permitted: () => true,
      };
      const danger = policy.assess(
        context,
        { knownFoodInventory: () => [], isRoutineFood: () => false },
        false,
        () => undefined,
      );
      if (!danger) throw new SmokeError("WORLD_FIXTURE_FAILED");
      policy.begin(now, false);
      return policy.route(context, danger);
    };
    if (crossfire) {
      const first = await body.observe(),
        now = Date.now();
      const route = flee(first, now);
      const move = route.exit().op;
      if (
        route.pursuer?.name !== "zombie" ||
        route.hazards.length !== 1 ||
        move?.kind !== "move_to"
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint(
        "crossfire-first-" + [move.position.x, move.position.z].join("-"),
      );
      if ((await body.execute(move, undefined, true)).status !== "successful")
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      policy.recordStep(first, now);
      policy.recordContact(first, undefined, now);
      await delay(250);
    }
    // Fix the damage source and timing independently of potion RNG.
    if (witch) {
      await expectRconSuccess(r, `damage ${bot} 4 minecraft:magic by ${enemy}`);
      await delay(200);
    }
    const start = await body.observe();
    if (witch && (start.self.health ?? 20) >= 20)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const archer = visibleThreats(start, owner).find(
      (m) => m.name === (witch ? "witch" : "skeleton"),
    );
    const map = body.worksite?.();
    checkpoint(
      "return-start-" +
        [
          start.self.position.x.toFixed(2),
          start.self.position.y,
          archer?.distance.toFixed(2),
          Number(map?.cell({ x: 1, y: 207, z: 0 }) === "iron_block"),
        ].join("-"),
    );
    if (
      !archer ||
      !map ||
      (crossfire
        ? Math.abs(archer.distance - 8.5) > 0.65 ||
          visibleThreats(start, owner).length !== 1
        : Math.abs(archer.distance - 8.67) > 0.1) ||
      map.cell({ x: 1, y: 207, z: 0 }) !== "iron_block"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let minimum: number | undefined;
    const hazards = [archer.position];
    const turn =
      crossfire || witch ? flee(start, Date.now()).exit() : undefined;
    const step = turn
      ? turn.op
      : escapeRoute(
          start,
          map,
          hazards,
          () => true,
          [],
          { x: 2, z: 14 },
          undefined,
          (d) => {
            minimum = d;
          },
        );
    if (turn) minimum = turn.clearance;
    checkpoint(
      "return-exit-" +
        (step?.kind === "move_to"
          ? [step.position.x, step.position.z].join("-")
          : "none"),
    );
    if (step?.kind !== "move_to") throw new SmokeError("MOVE_NOT_CONFIRMED");
    if (!witch) {
      await expectRconSuccess(r, "data merge entity " + enemy + " {NoAI:0b}");
      let fired = false;
      for (let i = 0; i < 60; i++) {
        await delay(50);
        await r.command(
          "execute store success score #shot fixture positioned -9.0 208 0.5 if entity @e[type=arrow,distance=..8]",
        );
        if ((await readScore(r, "#shot", "fixture")) === 1) {
          fired = true;
          break;
        }
      }
      if (!fired) throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    const move = await body.execute(
      step,
      undefined,
      true,
      minimum === undefined ? {} : { escapeGap: { hazards, minimum } },
    );
    const end = await readServerPosition(r, bot);
    const shooter = await readServerPosition(r, enemy);
    const gap = Math.hypot(end.x - shooter.x, end.z - shooter.z);
    const after = await body.observe();
    checkpoint(
      "return-" +
        move.status +
        "-gap-" +
        gap.toFixed(1) +
        "-hp-" +
        String(after.self.health),
    );
    if (
      move.status !== "successful" ||
      gap <= archer.distance ||
      gap >= 16 ||
      end.z < 1.8 ||
      visibleThreats(after, owner).some((m) => m.id === archer.id)
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    for (let i = 0; i < 5; i++) {
      const action = room.provision(await body.observe(), () => false);
      if (!action || (!("repair" in action) && action.op?.kind !== "equip"))
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, dimension, action, "return");
      await delay(450);
      if (action.op?.kind !== "place") continue;
      await r.command(
        "execute store success score #road fixture if entity " +
          enemy +
          (crossfire ? " if block -1 207 4 dirt" : " if block 4 207 5 dirt"),
      );
      const hp = (await body.observe()).self.health ?? 0;
      if (
        (await readScore(r, "#road", "fixture")) !== 1 ||
        (await readInventoryCount(r, bot, "dirt", "#remaining", "fixture")) !==
          0 ||
        roomSchema.parse(store.readRoom()).repairs.length ||
        hp <= 0 ||
        hp < (after.self.health ?? 0)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("return-repaired");
      return true;
    }
    throw new SmokeError("JOURNEY_INCOMPLETE");
  } finally {
    store.close();
    await r.command("kill " + enemy);
    if (crossfire) await r.command("kill @e[tag=lane_chaser]");
  }
}

// Use the observed start of a real one-block move as the previous
// footing. Compare the two route choices on the same loaded terrain.
export async function blastAlleyTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  variant: boolean | "elbow" | "lower" = false,
) {
  const lower = variant === "lower";
  const crossing = lower ? false : variant;
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const enemy = "@e[type=creeper,tag=alley_pursuit,limit=1]";
  const position = { x: 0, y: 207, z: 30 };
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "give " + bot + " dirt 1",
      "fill -8 206 -2 4 207 34 dirt",
      "fill -8 208 -2 4 211 34 stone",
      "fill -7 208 0 0 210 0 air",
      "fill 0 208 1 0 210 26 air",
      // A glass block supports ordinary navigation beyond the
      // three-block alley but is not a local escape landing.
      "setblock 0 207 4 glass",
      "fill -3 208 27 3 210 33 air",
      "setblock 0 207 30 air",
      ...(crossing
        ? [
            "fill -1 206 -8 1 207 -1 dirt",
            "fill -1 208 -8 1 211 -1 stone",
            "fill 0 208 -7 0 210 -1 air",
            "setblock 0 207 3 glass",
            ...(crossing === "elbow"
              ? [
                  "fill 1 206 -2 7 207 0 dirt",
                  "fill 1 208 -2 7 211 0 stone",
                  "fill 1 208 -1 6 210 -1 air",
                ]
              : []),
            "tp " + bot + " 0.5 208 0.5 90 0",
          ]
        : ["tp " + bot + " 0.03 208 0.5 90 0"]),
    ])
      await r.command(cmd);
    await delay(600);
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { x: 0, y: 208, z: 28 } },
        repairs: [
          {
            dimension,
            position,
            item: "dirt",
            evidence: "design",
            at: Date.now(),
          },
        ],
      }),
    );
    const room = makeRoom(client, store);
    const plan = room.provision(await body.observe(), () => false, "preview");
    checkpoint("alley-plan-" + (plan?.op?.kind ?? "none"));
    if (!plan || !("repair" in plan) || plan.op?.kind !== "move_to")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Change the side lane after selecting the repair, before the threat.
    // The retreat must use the current surface rather than the prior plan.
    if (lower) {
      for (const cmd of [
        "fill 0 205 1 0 205 3 stone",
        "fill 0 206 1 0 207 3 air",
        "setblock 0 206 4 glass",
        "setblock 0 207 4 air",
      ])
        await r.command(cmd);
    }
    if (crossing) {
      await r.command("effect give " + bot + " instant_damage 1 1");
      await r.command(
        "summon zombie -2.5 208 0.5 {NoAI:1b,PersistenceRequired:1b}",
      );
    }
    await r.command(
      "summon creeper " +
        (crossing ? "0.5 208 -6.5" : "-5.5 208 0.5") +
        ' {NoAI:1b,PersistenceRequired:1b,Tags:["alley_pursuit"]}',
    );
    await delay(500);
    const start = await body.observe();
    const threats = visibleThreats(start, owner);
    const mob = threats.find((m) => m.name === "creeper");
    const zombie = threats.find((m) => m.name === "zombie");
    const map = body.worksite?.();
    const from = await readServerPosition(r, bot);
    const before = await readServerPosition(r, enemy);
    if (crossing)
      checkpoint(
        "crossing-health-" +
          String(Math.round(start.self.health ?? 0)) +
          "-zombie-" +
          String(zombie?.distance.toFixed(1)) +
          "-creeper-" +
          String(mob?.distance.toFixed(1)),
      );
    if (
      !mob ||
      !map ||
      (crossing &&
        (!zombie ||
          Math.abs(zombie.distance - 3) > 0.2 ||
          (start.self.health ?? 20) >= 20)) ||
      Math.abs(mob.distance - (crossing ? 7 : 5.53)) > 0.2 ||
      Math.abs(from.x - (crossing ? 0.5 : 0.03)) > 0.02 ||
      Math.abs(from.z - 0.5) > 0.05 ||
      Math.abs(before.x - (crossing ? 0.5 : -5.5)) > 0.05 ||
      Math.abs(before.z - (crossing ? -6.5 : 0.5)) > 0.05
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Replay an earlier leg along this alley, as in the unit regression.
    let minimum: number | undefined;
    const hazards =
      crossing && zombie ? escapeHazards(start, [zombie, mob]) : [mob.position];
    const step = escapeRoute(
      start,
      map,
      hazards,
      () => true,
      [],
      undefined,
      undefined,
      (d) => {
        minimum = d;
      },
      false,
      false,
      undefined,
      crossing ? [] : [{ x: 0.5, y: 208, z: 3.5 }],
    );
    checkpoint(
      "alley-exit-" +
        (step?.kind === "move_to" ? String(step.position.z) : "none"),
    );
    if (step?.kind !== "move_to" || Math.floor(step.position.z) < 2)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await expectRconSuccess(r, "data merge entity " + enemy + " {NoAI:0b}");
    // Check actual pursuit, not just command acceptance. The longer
    // crossing approach can take several ticks to acquire the player.
    if (crossing) {
      for (let i = 0; i < 15; i++) {
        await delay(100);
        const current = await readServerPosition(r, enemy);
        if (current.z - before.z >= 1) break;
      }
      checkpoint(
        "crossing-advance-" +
          ((await readServerPosition(r, enemy)).z - before.z).toFixed(1),
      );
    } else if (lower) {
      // Once the player drops out of sight the pursuer can wander back.
      // Confirm actual pursuit on the upper ledge before starting the move.
      for (let i = 0; i < 15; i++) {
        await delay(100);
        const current = await readServerPosition(r, enemy);
        if (current.x - before.x >= 1) break;
      }
    } else await delay(250);
    const approach = lower
      ? (await readServerPosition(r, enemy)).x - before.x
      : 0;
    if (lower) {
      checkpoint("alley-approach-" + approach.toFixed(1));
      if (approach < 1) throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    const sprint = { escapeSprint: true };
    const walk = body.execute(step, undefined, true, {
      ...sprint,
      ...(minimum !== undefined ? { escapeGap: { hazards, minimum } } : {}),
    });
    if (crossing) {
      await delay(160);
      const mid = await readServerPosition(r, bot);
      const pursuit = await readServerPosition(r, enemy);
      const distance = Math.hypot(mid.x - pursuit.x, mid.z - pursuit.z);
      checkpoint("crossing-mid-gap-" + distance.toFixed(1));
      if (mid.z < from.z - 0.05 || distance < 4) {
        await walk;
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      }
    }
    if ((await walk).status !== "successful")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const turn = await readServerPosition(r, bot);
    if (turn.z < 1 || turn.z - from.z < 0.9)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    if (lower) {
      checkpoint("alley-level-" + turn.y.toFixed(1));
      if (Math.abs(turn.y - 206) > 0.1)
        throw new SmokeError("MOVE_NOT_CONFIRMED");
    }
    checkpoint("alley-turn-" + String(Math.floor(turn.z)));
    // Follow the original repair approach down the lane. Replan the actual
    // placement from fresh observations without teleporting either actor.
    const result = await body.execute(plan.op, undefined, true, sprint);
    const end = await readServerPosition(r, bot);
    const after = await readServerPosition(r, enemy);
    const gap = Math.hypot(end.x - after.x, end.z - after.z);
    const advance = crossing
      ? after.z - before.z
      : Math.max(approach, after.x - before.x);
    const survived = async () => {
      const health = (await body.observe()).self.health;
      return crossing
        ? (health ?? 0) >= (start.self.health ?? 20)
        : health === start.self.health;
    };
    checkpoint(
      "alley-gap-" +
        String(Math.floor(gap)) +
        "-advance-" +
        String(Math.floor(advance)),
    );
    if (
      result.status !== "successful" ||
      end.z < 27 ||
      advance < 1 ||
      gap <= mob.distance ||
      !(await survived())
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    for (let i = 0; i < 5; i++) {
      const action = room.provision(await body.observe(), () => false);
      const op = action?.op;
      if (
        !action ||
        !op ||
        (op.kind !== "equip" && !("repair" in action)) ||
        (op.kind === "place" && key(op.position) !== key(position))
      )
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, dimension, action, "alley");
      await delay(500);
      if (op.kind !== "place") continue;
      await r.command(
        "execute store success score #alley fixture if block 0 207 30 dirt",
      );
      if (
        (await readScore(r, "#alley", "fixture")) !== 1 ||
        (await readInventoryCount(r, bot, "dirt", "#alleyLeft", "fixture")) !==
          0 ||
        roomSchema.parse(store.readRoom()).repairs.length ||
        !(await survived())
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("alley-repaired");
      return true;
    }
    throw new SmokeError("JOURNEY_INCOMPLETE");
  } finally {
    store.close();
    await r.command("kill " + enemy);
  }
}

export async function blastPocketTrial(
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  afterMelee = false,
) {
  for (const cmd of [
    "clear " + bot,
    "fill -1 207 -2 23 211 8 stone",
    "fill 0 208 -1 0 210 7 air",
    "fill 1 208 0 3 210 0 air",
    "fill 3 208 1 3 210 4 air",
    "fill 4 208 4 22 210 4 air",
    ...(afterMelee
      ? [
          "fill -1 206 -4 1 211 -1 stone",
          "fill 0 207 -3 0 210 -1 air",
          "fill 1 208 0 5 210 0 air",
          "tp " + bot + " 0.5 207 -2.5 0 0",
        ]
      : ["tp " + bot + " 0.5 208 -0.5 0 0"]),
    'summon creeper 0.5 208 6.5 {NoAI:1b,PersistenceRequired:1b,Tags:["pocket_pursuit"]}',
    'summon item 21.5 208 4.5 {Item:{id:"minecraft:iron_sword",count:1},PickupDelay:0s}',
  ])
    await r.command(cmd);
  await delay(600);
  const from = await readServerPosition(r, bot);
  const before = afterMelee ? await body.observe() : undefined;
  if (
    (
      await body.execute({
        kind: "move_to",
        position: { x: 0.5, y: 208, z: 0.5 },
        range: 0.3,
      })
    ).status !== "successful"
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  const start = await body.observe();
  const mob = visibleThreats(start, owner).find((m) => m.name === "creeper");
  const map = body.worksite?.();
  if (
    !mob ||
    !map ||
    Math.abs(mob.distance - 6) > 0.4 ||
    Math.abs(from.z + (afterMelee ? 2.5 : 0.5)) > 0.2
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const choose = (trail: (typeof from)[]) =>
    escapeRoute(
      start,
      map,
      [mob.position],
      () => true,
      [],
      undefined,
      undefined,
      undefined,
      false,
      false,
      undefined,
      trail,
    );
  const baseline = choose([]);
  // The preceding melee encounter is simulated. Use the real departure
  // observation, a three-block step up and the newly visible blast threat.
  const firstBlast = () => {
    if (!before) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const policy = new EscapePolicy();
    const now = Date.now();
    policy.begin(now - 1000, false);
    policy.recordStep(before, now - 1000);
    policy.recordContact(before, undefined, now - 1000);
    const context = {
      v: start,
      mobs: [mob],
      room: undefined,
      map,
      now,
      hurt: false,
      freshLife: false,
      chase: true,
      lava: undefined,
      travelThreat: undefined,
      permitted: () => true,
    };
    const danger = policy.assess(
      context,
      { knownFoodInventory: () => [], isRoutineFood: () => false },
      false,
      () => undefined,
    );
    if (!danger) throw new SmokeError("WORLD_FIXTURE_FAILED");
    return policy.route(context, danger).exit().op;
  };
  const step = afterMelee ? firstBlast() : choose([from]);
  checkpoint(
    [
      "pocket",
      baseline?.kind === "move_to" ? Math.floor(baseline.position.z) : 99,
      step?.kind === "move_to" ? Math.floor(step.position.x) : 99,
    ].join("-"),
  );
  if (
    baseline?.kind !== "move_to" ||
    baseline.position.z >= 0 ||
    step?.kind !== "move_to" ||
    step.position.x < 3
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  const pursuer = "@e[tag=pocket_pursuit,limit=1]";
  await expectRconSuccess(r, "data merge entity " + pursuer + " {NoAI:0b}");
  // The corner blocks sight. Confirm approach while the player is still
  // visible so an idle creeper cannot be mistaken for a successful escape.
  let approach = 0;
  for (let i = 0; i < 50; i++) {
    await delay(100);
    approach = 6.5 - (await readServerPosition(r, pursuer)).z;
    if (approach >= 0.25) break;
  }
  checkpoint("pocket-approach-" + approach.toFixed(2));
  if (approach < 0.25) throw new SmokeError("WORLD_FIXTURE_FAILED");
  const sprint = { escapeSprint: true };
  if (
    (await body.execute(step, undefined, true, sprint)).status !==
      "successful" ||
    (await readServerPosition(r, bot)).x < 3
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  const to = { x: 21.5, y: 208, z: 4.5 };
  if (
    (
      await body.execute(
        { kind: "move_to", position: to, range: 0.6 },
        undefined,
        true,
        sprint,
      )
    ).status !== "successful"
  )
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  await delay(600);
  const p = await readServerPosition(r, bot);
  const enemy = await readServerPosition(r, pursuer);
  const gap = Math.hypot(p.x - enemy.x, p.z - enemy.z);
  checkpoint(
    [
      "pocket-gap",
      Math.floor(gap),
      "advance",
      Math.floor(Math.hypot(enemy.x - 0.5, enemy.z - 6.5)),
    ].join("-"),
  );
  if (
    gap <= mob.distance ||
    Math.hypot(enemy.x - 0.5, enemy.z - 6.5) < 1 ||
    (await readInventoryCount(r, bot, "iron_sword", "#kit", "fixture")) !== 1 ||
    (await body.observe()).self.health !== start.self.health
  )
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  checkpoint("pocket-recovered");
}

// Two seams on opposite sides of a blind bend. Let the runtime choose
// both escape legs and resume mining, without moving it between decisions.
export async function blastBendTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  wide = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const enemy = "@e[tag=bend_pursuit,limit=1]";
  const corner = wide ? 7 : 3;
  const seam = { x: corner + 4, y: 209, z: 5 };
  try {
    for (const cmd of [
      "clear " + bot,
      "give " + bot + " stone_pickaxe",
      "give " + bot + " bread 8",
      "give " + bot + " torch 24",
      "fill -1 207 -2 16 211 8 stone",
      "fill 0 208 0 0 210 7 air",
      `fill 1 208 0 ${corner} 210 0 air`,
      `fill ${corner} 208 1 ${corner} 210 4 air`,
      `fill ${corner + 1} 208 4 ${corner + 5} 210 4 air`,
      "setblock 0 209 -1 iron_ore",
      `setblock ${seam.x} 209 5 iron_ore`,
      "tp " + bot + " 0.5 208 0.5 0 0",
      'summon creeper 0.5 208 6.5 {NoAI:1b,PersistenceRequired:1b,Tags:["bend_pursuit"]}',
    ])
      await r.command(cmd);
    await delay(600);
    const start = await body.observe();
    const mob = visibleThreats(start, owner).find((m) => m.name === "creeper");
    if (
      !mob ||
      Math.abs(mob.distance - 6) > 0.3 ||
      client.survey.block(seam) !== "iron_ore"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Keep the pursuer behind the corner until the next decision.
    await expectRconSuccess(r, "effect give " + enemy + " slowness 20 3 true");
    await expectRconSuccess(r, "data merge entity " + enemy + " {NoAI:0b}");
    let closing = false;
    for (let i = 0; i < 50; i++) {
      await delay(50);
      const approach = (await readServerPosition(r, enemy)).z;
      if (approach < 6.1 && approach > 5.5) {
        closing = true;
        break;
      }
    }
    if (!closing) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("bend-closing");
    const from = new Date().toISOString();
    await runtime.start();
    let hidden = false;
    let advanced = false;
    for (let i = 0; i < 90; i++) {
      await delay(80);
      const v = await body.observe();
      const p = v.self.position;
      if ((v.self.health ?? 0) <= 0) break;
      if (
        !hidden &&
        p.x >= corner &&
        p.z < 1 &&
        !visibleThreats(v, owner).length
      ) {
        hidden = true;
        const foe = await readServerPosition(r, enemy);
        const gap = Math.hypot(p.x - foe.x, p.z - foe.z);
        checkpoint("bend-hidden-" + gap.toFixed(1));
        if (wide && (gap <= 8 || gap > 16))
          throw new SmokeError("WORLD_FIXTURE_FAILED");
      }
      if (hidden && p.z >= 4 && p.x > corner + 2 && !advanced) {
        advanced = true;
        checkpoint("bend-clear");
      }
      if (client.survey.block(seam) === "air") break;
    }
    const ops = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 30,
    }).records;
    const moves = ops.flatMap((o) =>
      o.operation.kind === "move_to" ? [o.operation.position] : [],
    );
    checkpoint(
      "bend-moves-" +
        moves
          .slice(0, 5)
          .map((p) => [Math.floor(p.x), Math.floor(p.z)].join("x"))
          .join("-"),
    );
    const p = await readServerPosition(r, bot);
    const m = await readServerPosition(r, enemy);
    const gap = Math.hypot(p.x - m.x, p.z - m.z);
    const advance = Math.hypot(m.x - 0.5, m.z - 6.5);
    checkpoint(
      [
        "bend-gap",
        Math.floor(gap * 10),
        "advance",
        Math.floor(advance * 10),
        "original",
        client.survey.block({ x: 0, y: 209, z: -1 }) === "air"
          ? "dug"
          : "intact",
      ].join("-"),
    );
    if (
      !hidden ||
      !advanced ||
      moves[0]?.x !== corner + 0.5 ||
      (moves[1]?.z ?? 0) < 4 ||
      client.survey.block({ x: 0, y: 209, z: -1 }) !== "iron_ore" ||
      client.survey.block(seam) !== "air" ||
      gap < 5 ||
      advance < 1 ||
      (await body.observe()).self.health !== start.self.health
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("bend-mined");
    return true;
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

export async function blastCoverTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  bridge = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    if (bridge) {
      await r.command("fill 9 204 -17 19 211 -15 air");
      await r.command("fill 10 207 -16 18 207 -16 cobblestone");
      // Keep the pursuer on the far bank for the server-side distance check.
      await r.command("fill 13 207 -19 18 207 -13 stone");
      // Keep the seam in the cliff face, with a landing for the drop.
      await r.command("fill 11 207 -15 11 208 -15 stone");
    } else {
      await r.command("fill 9 207 -17 19 211 -15 stone");
      await r.command("fill 10 208 -16 18 210 -16 air");
    }
    await r.command("setblock 11 209 -15 iron_ore");
    await r.command("clear " + bot);
    for (const item of [
      "stone_pickaxe",
      "bread 8",
      "torch 24",
      bridge ? "cobblestone 2" : "cobblestone",
    ])
      await r.command("give " + bot + " " + item);
    await r.command("tp " + bot + " 10.5 208 -15.5 -210 0");
    await expectRconSuccess(
      r,
      'summon creeper 17.5 208 -15.5 {NoAI:1b,PersistenceRequired:1b,Tags:["pinned_blast"]}',
    );
    await delay(650);
    const before = await body.observe();
    if (
      !before.perception.nearbyHostiles?.entities.some(
        (m) => m.name === "creeper" && Math.abs(m.distance - 7) < 0.1,
      ) ||
      client.survey.block({ x: 11, y: 209, z: -15 }) !== "iron_ore" ||
      client.survey.context().stock.cobblestone !== (bridge ? 2 : 1)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await expectRconSuccess(
      r,
      "data merge entity @e[tag=pinned_blast,limit=1] {NoAI:0b}",
    );
    // Observe real pursuit before the miner can obstruct the line of sight.
    let closing = false;
    for (let i = 0; i < 30; i++) {
      await delay(50);
      const contact = (
        await body.observe()
      ).perception.nearbyHostiles?.entities.find((m) => m.name === "creeper");
      if (contact && contact.distance < 6.7 && contact.distance > 4) {
        closing = true;
        break;
      }
    }
    if (!closing) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("blast-approach");
    await runtime.start();
    let screened = false;
    for (let i = 0; i < 60; i++) {
      await delay(150);
      if (client.survey.context().health <= 0) break;
      if (client.survey.block({ x: 12, y: 209, z: -16 }) !== "cobblestone")
        continue;
      if (!screened) checkpoint("blast-screen");
      screened = true;
      if (client.survey.block({ x: 11, y: 209, z: -15 }) !== "air") continue;
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 30,
      }).records;
      const placed = ops.find(
        (o) =>
          o.operation.kind === "place" &&
          o.status === "successful" &&
          key(o.operation.position) === key({ x: 12, y: 209, z: -16 }),
      );
      if (bridge) {
        const base = ops.find(
          (o) =>
            o.operation.kind === "place" &&
            o.status === "successful" &&
            key(o.operation.position) === key({ x: 12, y: 208, z: -16 }),
        );
        if (
          !base?.bodyEvidence.completedAt ||
          !placed?.bodyEvidence.startedAt ||
          base.bodyEvidence.completedAt > placed.bodyEvidence.startedAt
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      const dug = ops.find(
        (o) =>
          o.operation.kind === "dig" &&
          o.status === "successful" &&
          key(o.operation.position) === key({ x: 11, y: 209, z: -15 }),
      );
      if (
        !placed?.bodyEvidence.completedAt ||
        !dug?.bodyEvidence.startedAt ||
        !placed.purpose?.includes("クリーパー") ||
        !placed.purpose.includes("ブロック") ||
        placed.bodyEvidence.completedAt > dug.bodyEvidence.startedAt
      )
        continue;
      await r.command("scoreboard players set #blast fixture 0");
      await r.command(
        "execute positioned 10.5 208 -15.5 if entity @a[name=" +
          bot +
          ",distance=..1.5] if entity @e[tag=pinned_blast,distance=..6.8] if block 12 209 -16 cobblestone " +
          (bridge ? "if block 12 208 -16 cobblestone " : "") +
          "if block 11 209 -15 air run scoreboard players set #blast fixture 1",
      );
      if ((await readScore(r, "#blast", "fixture")) !== 1) continue;
      if (
        (await readInventoryCount(
          r,
          bot,
          "cobblestone",
          "#blast",
          "fixture",
        )) !== 0 ||
        client.survey.context().health !== (before.self.health ?? 0)
      )
        break;
      checkpoint("blast-working-behind-cover");
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=pinned_blast]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 9 207 -19 19 211 -13 air");
    await delay(550);
  }
}

export async function burialTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    await r.command("fill 9 87 -17 13 91 -15 stone");
    await r.command("fill 10 88 -16 11 90 -16 air");
    await r.command("setblock 11 88 -16 gravel");
    await r.command("setblock 11 89 -16 gravel");
    await r.command("tp " + bot + " 10.7 88 -15.5");
    await delay(550);
    checkpoint("burial-wall");
    const wall = await body.observe();
    if (wall.self.suffocating !== false || wall.self.health !== 20)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("setblock 11 89 -16 air");
    await r.command("tp " + bot + " 10.96 88 -15.5");
    await r.command("setblock 11 90 -16 gravel");
    await delay(950);
    const trapped = await body.observe();
    checkpoint("burial-fall");
    if (
      (trapped.self.health ?? 20) >= 20 ||
      Math.floor(trapped.self.position.x) !== 10
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("burial-damaged");
    if (!trapped.self.suffocating)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const from = new Date().toISOString();
    await runtime.start();
    checkpoint("burial-start");
    for (let i = 0; i < 36; i++) {
      await delay(100);
      const c = client.survey.context();
      if (c.health <= 9) break;
      if (
        !store
          .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 20 })
          .records.some(
            (a) =>
              a.operation.kind === "dig" &&
              a.status === "successful" &&
              a.purpose === "頭に重なった落下ブロックを除去",
          )
      )
        continue;
      checkpoint("burial-cleared");
      await delay(1250);
      await r.command("scoreboard players set #clearHead fixture 0");
      await r.command(
        "execute if block 11 89 -16 air if block 11 88 -16 gravel run scoreboard players set #clearHead fixture 1",
      );
      const after = await body.observe();
      return (
        (await readScore(r, "#clearHead", "fixture")) === 1 &&
        after.self.suffocating === false &&
        (after.self.health ?? 0) >= c.health &&
        store
          .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 20 })
          .records.filter((a) => a.purpose === "頭に重なった落下ブロックを除去")
          .length === 1
      );
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 9 87 -17 13 91 -15 air");
    await delay(500);
  }
}

// The same four falling blocks and gear in both runs. Opening the west
// corridor is the only change. No assistance during the escape.
export async function stackedBurialTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  sealed: boolean,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const w = client.survey;
  const tag = sealed ? "burial-sealed" : "burial-stack";
  const counters = [
    ["stackDeaths", "deathCount"],
    ["stackHarm", "minecraft.custom:minecraft.damage_taken"],
    ["stackMined", "minecraft.mined:minecraft.gravel"],
  ] as const;
  const added: string[] = [];
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#stackHeld", "fixture");
  const check = async (condition: string) => {
    await r.command(
      "execute store success score #stackOk fixture run execute " + condition,
    );
    return (await readScore(r, "#stackOk", "fixture")) === 1;
  };
  const retained = async () =>
    (await readScore(r, bot, "stackDeaths")) === 0 &&
    (await held("raw_iron")) === 7 &&
    (await held("iron_pickaxe")) === 1 &&
    (await held("iron_shovel")) === 1 &&
    (await check("if items entity " + bot + " armor.chest iron_chestplate"));
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty normal",
      "fill 5 87 -17 11 94 -15 stone",
      "fill 10 88 -16 10 93 -16 air",
      ...(sealed ? [] : ["fill 6 88 -16 9 89 -16 air"]),
      "clear " + bot,
      "item replace entity " + bot + " armor.chest with iron_chestplate",
      "item replace entity " + bot + " weapon.mainhand with iron_shovel",
      "give " + bot + " iron_pickaxe",
      "give " + bot + " raw_iron 7",
      "give " + bot + " bread 8",
      "tp " + bot + " 10.5 88 -15.5 180 0",
    ])
      await r.command(cmd);
    for (const [name, criterion] of counters) {
      await expectRconSuccess(
        r,
        "scoreboard objectives add " + name + " " + criterion,
      );
      added.push(name);
      await r.command("scoreboard players set " + bot + " " + name + " 0");
    }
    await delay(550);
    const initial = await body.observe();
    if (
      initial.self.health !== 20 ||
      initial.self.suffocating !== false ||
      !(await retained()) ||
      !(await check("if block 9 89 -16 " + (sealed ? "stone" : "air")))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Leave two empty cells below the column so gravity fills feet and head.
    await r.command("fill 10 90 -16 10 93 -16 gravel");
    await delay(950);
    const trapped = await body.observe();
    if (
      !trapped.self.suffocating ||
      !(await check(
        "if block 10 88 -16 gravel if block 10 89 -16 gravel if block 10 90 -16 gravel if block 10 91 -16 gravel",
      ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let lowest = trapped.self.health ?? 20,
      falls = 0,
      reblocked = 0,
      covered = true,
      clearSince = 0;
    const head = { x: 10, y: 89, z: -16 };
    const from = new Date().toISOString();
    await runtime.start();
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      await delay(50);
      const c = w.context();
      lowest = Math.min(lowest, c.health);
      const column = w.block(head) === "gravel";
      // Count a fresh fall into the old cell separately from a hit on the
      // player. A moving player may still overlap its edge.
      const inside =
        Math.abs(c.position.x - 10.5) < 0.74 &&
        Math.floor(c.position.y + trapped.self.eyeHeight) === 89;
      if (column && !covered) {
        falls++;
        if (inside) reblocked++;
      }
      covered = column;
      if (column && inside) clearSince = 0;
      else if (!clearSince) clearSince = Date.now();
      if (lowest <= 0 || (clearSince && Date.now() - clearSince >= 1400)) break;
    }
    await runtime.shutdown();
    const after = await body.observe();
    const p = cell(await readServerPosition(r, bot));
    const damage = await readScore(r, bot, "stackHarm");
    const mined = await readScore(r, bot, "stackMined");
    const deaths = await readScore(r, bot, "stackDeaths");
    const moved = p.x < 10 && p.x >= 6 && p.y === 88 && p.z === -16;
    const actions = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 60,
    }).records;
    const walks = actions.filter(
      (a) => a.operation.kind === "move_to" && a.status === "successful",
    ).length;
    const digs = actions
      .filter((a) => a.operation.kind === "dig" && a.status === "successful")
      .map((a) => Date.parse(a.observedAt));
    const interrupted = actions.filter(
      (a) =>
        a.operation.kind !== "dig" &&
        Date.parse(a.observedAt) > Math.min(...digs) &&
        Date.parse(a.observedAt) < Math.max(...digs),
    ).length;
    checkpoint(`${tag}-interleaved-${interrupted}`);
    for (const a of actions) {
      const evidence = a.bodyEvidence;
      if (
        (a.operation.kind === "dig" || a.operation.kind === "move_to") &&
        evidence.startedAt &&
        evidence.completedAt
      )
        checkpoint(
          `${tag}-${a.operation.kind}-${a.status}-ms-${Date.parse(evidence.completedAt) - Date.parse(evidence.startedAt)}`,
        );
    }
    checkpoint(
      `${tag}-falls-${falls}-reblocked-${reblocked}-mined-${mined}-walks-${walks}-west-${Number(moved)}`,
    );
    checkpoint(
      `${tag}-damage10-${damage}-minhp10-${Math.round(lowest * 10)}-hp10-${Math.round((after.self.health ?? 0) * 10)}-deaths-${deaths}`,
    );
    if (
      !clearSince ||
      Date.now() - clearSince < 1400 ||
      lowest <= 0 ||
      after.self.suffocating !== false ||
      !(await retained()) ||
      !(await check(
        "as " + bot + " at @s if block ~ ~1 ~ air if block ~ ~-1 ~ stone",
      ))
    )
      return false;
    // Keep the work check independent of the lateral-escape verdict so the
    // previous dig-only implementation can report its outcome too.
    const rock = { x: p.x, y: 89, z: -17 };
    if (!(await check(`if block ${rock.x} 89 -17 stone`))) return false;
    const equip = await body.execute({
      kind: "equip",
      item: "iron_pickaxe",
      destination: "hand",
    });
    const cut =
      equip.status === "successful" &&
      (await body.execute({ kind: "dig", position: rock })).status ===
        "successful";
    await delay(300);
    const worked =
      cut &&
      (await check(`if block ${rock.x} 89 -17 air`)) &&
      (await retained());
    checkpoint(`${tag}-work-${Number(worked)}`);
    return (
      worked &&
      (sealed
        ? interrupted === 0 &&
          mined >= 3 &&
          falls >= 2 &&
          reblocked >= 2 &&
          (await check(
            "if block 10 89 -16 air if block 10 90 -16 air if block 10 91 -16 air",
          ))
        : moved && walks > 0 && reblocked === 0)
    );
  } finally {
    await runtime.shutdown();
    store.close();
    for (const name of added)
      await r.command("scoreboard objectives remove " + name);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 5 87 -17 11 94 -15 air");
    await delay(500);
  }
}

// Hold the enemy on the same stair while the walker approaches, then
// let the escape search and the work planner select the next actions.
export async function stairContactTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const position = { x: -6, y: 207, z: 4 };
  try {
    for (const cmd of [
      "time set 16000",
      "clear " + bot,
      "give " + bot + " dirt 1",
      "fill -10 206 -1 10 218 6 stone",
      "fill -6 208 0 0 212 0 air",
      "fill -6 208 1 -6 211 5 air",
      "setblock -6 207 4 air",
      ...Array.from(
        { length: 6 },
        (_, i) => `fill ${i + 1} ${209 + i} 0 ${i + 1} ${213 + i} 0 air`,
      ),
      "fill 7 214 0 9 218 0 air",
      "tp " + bot + " -2.5 208 0.5 -90 0",
      'summon zombie 6.5 214 0.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,Tags:["stair_contact"]}',
    ])
      await r.command(cmd);
    await delay(750);
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: { x: -6, y: 208, z: 5 } },
        repairs: [
          {
            dimension,
            position,
            item: "dirt",
            evidence: "design",
            at: Date.now(),
          },
        ],
      }),
    );
    const room = makeRoom(client, store);
    const start = await body.observe();
    const [mob] = visibleThreats(start, owner);
    if (mob?.name !== "zombie" || !body.worksite || mob.distance <= 10)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const stop = new AbortController();
    const result = await body.execute(
      { kind: "move_to", position: { x: 8.5, y: 214, z: 0.5 }, range: 0.5 },
      stop.signal,
      false,
      {
        travelContact: travelContact(start, owner),
        onTravelThreat: (id) => {
          if (id === mob.id) stop.abort();
        },
      },
    );
    const contact = await body.observe();
    const [near] = visibleThreats(contact, owner);
    const here = await readServerPosition(r, bot);
    checkpoint(
      "stairs-" +
        result.status +
        "-gap-" +
        (near?.distance.toFixed(1) ?? "lost") +
        "-height-" +
        here.y.toFixed(1),
    );
    if (
      result.status !== "interrupted" ||
      !stop.signal.aborted ||
      near?.id !== mob.id ||
      near.distance <= 5 ||
      near.distance > 10 ||
      here.y >= 211
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const exit = escapeRoute(
      contact,
      body.worksite(),
      [near.position],
      () => true,
    );
    if (
      exit?.kind !== "move_to" ||
      (await body.execute(exit)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const out = await readServerPosition(r, bot);
    checkpoint("stairs-away-" + out.x.toFixed(1));
    checkpoint("stairs-turn-" + out.z.toFixed(1));
    if (out.x > here.x - 3) throw new SmokeError("MOVE_NOT_CONFIRMED");
    for (let i = 0; i < 5; i++) {
      const action = room.provision(await body.observe(), () => false);
      checkpoint("stairs-work-" + (action?.op?.kind ?? "none"));
      if (!action || (!("repair" in action) && action.op?.kind !== "equip"))
        throw new SmokeError("JOURNEY_INCOMPLETE");
      await executeRepairStep(room, body, dimension, action, "stairs");
      await delay(450);
      if (action.op?.kind !== "place") continue;
      await r.command(
        "execute store success score #stairs fixture if entity @e[tag=stair_contact] if block -6 207 4 dirt",
      );
      if (
        (await readScore(r, "#stairs", "fixture")) !== 1 ||
        roomSchema.parse(store.readRoom()).repairs.length ||
        (await body.observe()).self.health !== start.self.health
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("stairs-repaired");
      return true;
    }
    throw new SmokeError("JOURNEY_INCOMPLETE");
  } finally {
    store.close();
    await r.command("kill @e[tag=stair_contact]");
  }
}

// The far end of an approach and the last tread are on different sides
// of a bend. Walk the approach, then let the policy choose the unseen turn.
export async function blastStepTrial(
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const policy = new EscapePolicy();
  const enemy = "@e[tag=step_pursuit,limit=1]";
  for (const cmd of [
    "clear " + bot,
    "give " + bot + " stone_pickaxe",
    "fill -12 207 -1 1 212 3 stone",
    "fill -11 209 0 0 211 0 air",
    "fill 0 208 1 0 211 1 air",
    "fill -3 208 2 0 210 2 air",
    "setblock -4 209 2 iron_ore",
    "tp " + bot + " -9.5 209 0.5 -90 0",
  ])
    await r.command(cmd);
  await delay(650);
  const step = async (x: number, z: number, y: number) => {
    const before = await body.observe(),
      now = Date.now();
    policy.begin(now, false);
    const result = await body.execute(
      { kind: "move_to", position: { x, y, z }, range: 0.35 },
      undefined,
      true,
      { escapeSprint: true },
    );
    if (result.status !== "successful")
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    policy.recordStep(before, now);
  };
  await step(-4.5, 0.5, 209);
  await step(0.5, 0.5, 209);
  await r.command(
    'summon creeper -6.5 209 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["step_pursuit"]}',
  );
  await delay(350);
  const top = await body.observe(),
    mob = visibleThreats(top, owner).find((m) => m.name === "creeper");
  if (!mob) throw new SmokeError("WORLD_FIXTURE_FAILED");
  const track = body.trackContact?.(mob.id, 16);
  const at = Date.now();
  policy.begin(at, false);
  await body.execute({
    kind: "equip",
    item: "stone_pickaxe",
    destination: "hand",
  });
  const down = await body.execute(
    { kind: "move_to", position: { x: 0.5, y: 208, z: 1.5 }, range: 0.4 },
    undefined,
    true,
    { escapeSprint: true },
  );
  if (down.status !== "successful") throw new SmokeError("MOVE_NOT_CONFIRMED");
  policy.blastTurn(top, at, track);
  policy.recordStep(top, at);
  await delay(350);
  const v = await body.observe(),
    map = body.worksite?.(),
    mobs = visibleThreats(v, owner);
  checkpoint(
    "step-below-" +
      [
        mobs.length,
        Math.round(v.self.position.z * 10),
        Math.floor(v.self.position.y),
        Number(track?.()),
      ].join("-"),
  );
  if (
    !map ||
    mobs.length ||
    !track?.() ||
    Math.floor(v.self.position.y) !== 208
  )
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const context = {
    v,
    map,
    mobs,
    room: undefined,
    now: Date.now(),
    hurt: false,
    freshLife: false,
    chase: false,
    lava: undefined,
    travelThreat: undefined,
    permitted: () => true,
  };
  const danger = policy.assess(
    context,
    { knownFoodInventory: () => [], isRoutineFood: () => false },
    false,
    () => undefined,
  );
  const exit = danger && policy.route(context, danger).exit();
  const op = exit?.op;
  checkpoint(
    "step-exit-" +
      (op?.kind === "move_to"
        ? [Math.floor(op.position.x), Math.floor(op.position.z)].join("x")
        : "none"),
  );
  if (op?.kind !== "move_to" || op.position.z < 2 || op.position.x > -1)
    return false;
  if (
    (
      await body.execute(op, undefined, true, {
        escapeSprint: exit?.sprint === true,
      })
    ).status !== "successful"
  )
    return false;
  const p = await readServerPosition(r, bot);
  if (p.x > -1 || p.z < 2) return false;
  const position = { x: -4, y: 209, z: 2 };
  await body.execute({ kind: "look", target: { x: -3.5, y: 209.5, z: 2.5 } });
  const dig = await body.execute({ kind: "dig", position });
  await r.command(
    "execute store success score #seam fixture if block -4 209 2 air if entity " +
      enemy,
  );
  checkpoint("step-cut-" + dig.status);
  return (
    dig.status === "successful" &&
    (await readScore(r, "#seam", "fixture")) === 1 &&
    (await body.observe()).self.health === top.self.health
  );
}

// The item is visible first. Introduce the threat only after walking
// has begun, then remove it once the companion has backed away.
export async function blastPickupTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const enemy = "@e[tag=pickup_pursuit,limit=1]";
  try {
    for (const cmd of [
      "time set 3000",
      "clear " + bot,
      "give " + bot + " stone_pickaxe",
      "give " + bot + " bread 8",
      "give " + bot + " torch 24",
      "fill -14 207 -2 14 211 2 stone",
      "fill -13 208 0 13 210 0 air",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      'summon item 8.5 208 0.5 {Item:{id:"minecraft:raw_iron",count:1},Motion:[0.0d,0.0d,0.0d]}',
    ])
      await r.command(cmd);
    await delay(600);
    const start = await body.observe();
    if (
      !start.perception.nearbyDroppedItems?.entities.some(
        (e) => e.droppedItem?.name === "raw_iron",
      ) ||
      visibleThreats(start, owner).length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await runtime.start();
    let appeared = false,
      cleared = false,
      peak = 0;
    for (let i = 0; i < 160; i++) {
      await delay(80);
      const v = await body.observe();
      const x = v.self.position.x;
      if (v.self.health !== start.self.health)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (
        !appeared &&
        x > 1 &&
        store.snapshot().activeOperation?.operation.kind === "collect_item"
      ) {
        await expectRconSuccess(
          r,
          'summon creeper 9.5 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["pickup_pursuit"]}',
        );
        checkpoint("pickup-approach-" + x.toFixed(1));
        appeared = true;
      }
      if (!cleared) {
        peak = Math.max(peak, x);
        if (x >= 6) throw new SmokeError("MOVE_NOT_CONFIRMED");
        if (appeared && x < -2) {
          const p = await readServerPosition(r, bot);
          const m = await readServerPosition(r, enemy);
          if (
            m.x - p.x < 11 ||
            (await readInventoryCount(
              r,
              bot,
              "raw_iron",
              "#before",
              "fixture",
            )) !== 0
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint(
            "pickup-peak-" + peak.toFixed(1) + "-gap-" + (m.x - p.x).toFixed(1),
          );
          // Keep the threat present across the next decision.
          for (let t = 0; t < 36; t++) {
            await delay(100);
            if ((await body.observe()).self.position.x > 0.5) {
              checkpoint("pickup-reversed");
              throw new SmokeError("MOVE_NOT_CONFIRMED");
            }
          }
          await r.command("kill " + enemy);
          cleared = true;
        }
      } else if (client.survey.context().stock.raw_iron === 1) {
        const ops = store.readOutcomeHistory({
          from,
          to: new Date().toISOString(),
          limit: 30,
        }).records;
        if (
          !ops.some(
            (a) =>
              a.operation.kind === "collect_item" && a.status === "interrupted",
          ) ||
          !ops.every((a) => a.bodyEvidence.sameLife) ||
          (await readInventoryCount(
            r,
            bot,
            "raw_iron",
            "#after",
            "fixture",
          )) !== 1
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pickup-resumed");
        return true;
      }
    }
    throw new SmokeError("JOURNEY_INCOMPLETE");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill " + enemy);
  }
}
