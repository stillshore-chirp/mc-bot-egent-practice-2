import { setTimeout as delay } from "node:timers/promises";
import type {
  PlayerBody,
  PlayerBodyEvent,
} from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import { CompanionRuntime } from "../../src/player/runtime.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readScore,
  readInventoryCount,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";

import {
  encounters,
  finishTrials,
  refugeTrials,
  encounterPassed,
  verifyEncounter,
} from "./work-encounters.js";

export const mobTrials = {
  ...encounters,
  "mob-archer": "skeleton",
  "mob-craft": "stray",
  "mob-stop": "skeleton",
  "mob-zombie": "zombie",
  "mob-spider": "spider",
  "mob-recover": "husk",
  "mob-pursuit": "husk",
  "mob-hungry": "husk",
  "mob-creeper": "creeper",
  "mob-crowd": "zombie",
  "mob-wall": "zombie",
} as const;
export type MobScenario = keyof typeof mobTrials;
export function selectMobs(name: string | undefined) {
  const cases = Object.keys(mobTrials) as MobScenario[];
  if (name === "mobs") return cases;
  if (name === "mobs-finish") return finishTrials;
  if (name === "mobs-refuge") return refugeTrials;
  if (name === "mobs-distance")
    return cases.filter((s) =>
      ["mob-archer", "mob-craft", "mob-stop"].includes(s),
    );
  if (name === "mobs-survival")
    return cases.filter((s) =>
      [
        "mob-recover",
        "mob-pursuit",
        "mob-hungry",
        "mob-creeper",
        "mob-crowd",
      ].includes(s),
    );
  if (name === "mobs-contact")
    return cases.filter((s) =>
      ["mob-zombie", "mob-spider", "mob-wall"].includes(s),
    );
}
export function isMob(s: string | undefined): s is MobScenario {
  return !!s && Object.hasOwn(mobTrials, s);
}
export function mobEvidence(scenario: MobScenario) {
  return {
    scenario,
    species: mobTrials[scenario],
    stage: "preparing",
    failure: "",
    damaged: 0,
    deaths: 0,
    kills: 0,
    secondKills: 0,
    secondHits: 0,
    digAfterClear: false,
    logsAtClear: 0,
    survivors: 0,
    stableMs: 0,
    present: 0,
    healthAtContact: 0,
    encounterStarted: false,
    raised: 0,
    released: 0,
    blocked: 0,
    attacks: 0,
    hits: 0,
    crafts: 0,
    meals: 0,
    movement: 0,
    health: 0,
    minHealth: 20,
    food: 0,
    separation: 0,
    maxRetreat: 0,
    interrupted: false,
    healthAtReturn: 0,
    foodAfter: 0,
    damageScore: 0,
    confirmedGuards: 0,
    shieldAtStop: false,
    cover: false,
    shield: false,
    armed: false,
    stopped: false,
    completed: false,
    logs: 0,
    milestones: [] as { stage: string; ms: number }[],
  };
}
export type MobEvidence = ReturnType<typeof mobEvidence>;

export function mobPassed(e: MobEvidence) {
  if (e.failure || e.deaths || e.health <= 0) return false;
  const logs = e.completed && e.logs >= 4 && e.stage === "resumed";
  const guard =
    e.shield && e.raised > 0 && e.blocked > 0 && e.confirmedGuards > 0;
  const contact =
    logs && e.armed && e.attacks >= e.hits && e.hits > 0 && e.kills === 1;
  const away = e.movement > 0 && e.maxRetreat >= 4;
  const hurt = away && e.damaged > 0 && e.damageScore > 0 && e.minHealth <= 10;
  switch (e.scenario) {
    case "mob-skeleton":
    case "mob-stray":
    case "mob-fuse":
    case "mob-plains":
    case "mob-pair":
    case "mob-depleted":
    case "mob-ravine":
      return encounterPassed(e);
    case "mob-archer":
    case "mob-craft":
      return (
        guard &&
        e.cover &&
        e.stage === "covered" &&
        e.attacks === 0 &&
        e.movement > 0 &&
        e.crafts === (e.scenario === "mob-craft" ? 1 : 0)
      );
    case "mob-stop":
      return (
        e.stage === "stopped" &&
        e.stopped &&
        e.shieldAtStop &&
        e.blocked > 0 &&
        e.raised > 0 &&
        e.raised === e.released &&
        e.attacks === 0
      );
    case "mob-crowd":
    case "mob-creeper":
      return (
        (e.scenario !== "mob-creeper" || e.interrupted) &&
        away &&
        e.stage === "retreated" &&
        e.separation >= 7 &&
        !e.attacks &&
        !e.damageScore &&
        !e.damaged
      );
    case "mob-hungry":
      return (
        hurt &&
        e.stage === "waiting" &&
        e.health < 16 &&
        e.separation >= 4 &&
        !e.attacks &&
        !e.meals
      );
    case "mob-pursuit":
    case "mob-recover":
      return (
        contact &&
        hurt &&
        e.meals > 0 &&
        e.foodAfter > e.food &&
        e.healthAtReturn >= 16
      );
    case "mob-zombie":
      return contact && guard;
    case "mob-spider":
      return contact;
    case "mob-wall":
      return logs && !e.kills && !e.raised && !e.attacks && !e.damageScore;
  }
}

export async function verifyMob(
  e: MobEvidence,
  body: PlayerBody,
  server: LocalRcon,
  player: string,
  owner: string,
  database: string,
  unexpected: () => void,
) {
  const s = e.scenario;
  const ranged = s === "mob-archer" || s === "mob-craft" || s === "mob-stop";
  const recovery =
    s === "mob-recover" || s === "mob-pursuit" || s === "mob-hungry";
  const escape = s === "mob-creeper" || s === "mob-crowd";
  const hasShield =
    s === "mob-zombie" || s === "mob-archer" || s === "mob-stop";
  const armed = s === "mob-spider" || s === "mob-zombie" || recovery;
  const start = performance.now();
  function mark(stage: string) {
    if (e.stage === stage) return;
    e.stage = stage;
    e.milestones.push({ stage, ms: Math.round(performance.now() - start) });
  }
  function fail(reason: string): never {
    e.failure ||= reason;
    throw new SmokeError("JOURNEY_INCOMPLETE");
  }
  const command = (c: string) => expectRconSuccess(server, c);
  const count = (item: string) =>
    readInventoryCount(server, player, item, "#quantity", "fixture");
  async function test(condition: string) {
    await server.command("scoreboard players set #probe fixture 0");
    await server.command(
      `execute ${condition} run scoreboard players set #probe fixture 1`,
    );
    return (await readScore(server, "#probe", "fixture")) === 1;
  }
  async function value(key: string) {
    await server.command("scoreboard players set #number fixture -1");
    await server.command(
      `execute store result score #number fixture run data get entity ${player} ${key} 10`,
    );
    const n = await readScore(server, "#number", "fixture");
    if (n < 0) fail("missing-vital");
    return n / 10;
  }

  await command("time set midnight");
  // The shared arena is stone. A trunk on a stone foundation is a
  // potential building post, so harvesting would never trigger contact.
  await command("setblock 6 69 0 dirt");
  await command("fill 6 70 0 6 73 0 oak_log");
  await command("setblock 6 74 0 oak_leaves[persistent=true]");
  for (const [name, kind] of [
    ["loss", "deathCount"],
    ["victory", "minecraft.killed:minecraft." + e.species],
    ["guarded", "minecraft.custom:minecraft.damage_blocked_by_shield"],
    ["damage", "minecraft.custom:minecraft.damage_taken"],
  ] as const) {
    await command(`scoreboard objectives add ${name} ${kind}`);
    await command(`scoreboard players set ${player} ${name} 0`);
    if ((await readScore(server, player, name)) !== 0) fail("score-setup");
  }
  if (Object.hasOwn(encounters, s)) {
    await verifyEncounter(
      e,
      body,
      server,
      player,
      owner,
      database,
      unexpected,
      { command, count, test, value, mark, fail },
    );
    if (!mobPassed(e)) fail("unverified-encounter");
    return;
  }
  if (ranged) await command("fill 2 70 2 10 73 2 stone");
  if (hasShield) await command(`give ${player} shield`);
  if (armed) {
    await command(`give ${player} wooden_pickaxe`);
    await command(`give ${player} diamond_sword`);
  }
  if (s === "mob-craft") {
    await command("setblock -2 70 0 crafting_table");
    await command(`give ${player} oak_planks 6`);
    await command(`give ${player} iron_ingot`);
    if (
      (await count("shield")) !== 0 ||
      (await count("oak_planks")) !== 6 ||
      (await count("iron_ingot")) !== 1
    )
      fail("supplies");
  }
  if (s === "mob-wall") {
    await command("fill -1 70 2 1 73 4 stone");
    await command("fill 0 70 3 0 71 3 air");
  }
  if (s === "mob-crowd") await command("fill -2 67 -7 2 69 -2 air");
  // Start at the near end of the room to allow a sustained chase.
  const startZ = s === "mob-pursuit" ? 12.5 : 0.5;
  if (recovery) {
    if (startZ !== 0.5) await command(`tp ${player} 0.5 70 ${startZ}`);
    if (s !== "mob-hungry") await command(`give ${player} cooked_beef 2`);
    await command(`effect give ${player} minecraft:hunger 2 180 true`);
    await delay(2250);
    await command(`damage ${player} 8 minecraft:generic`);
    await delay(750);
    e.food = await value("foodLevel");
    e.health = await value("Health");
    if (e.food >= 20 || e.health > 13 || e.health <= 10) fail("vitals-setup");
  }
  const damageBefore = await readScore(server, player, "damage");
  const z = ranged
    ? 10.5
    : recovery
      ? startZ + 1.4
      : s === "mob-wall"
        ? 3.5
        : s === "mob-spider"
          ? 5.5
          : 5;
  const summon = async (kind: string, x: number, z: number) =>
    command(
      `summon ${kind} ${x} 70 ${z} {Tags:["trial"],PersistenceRequired:1b,IsBaby:0b}`,
    );
  const store = CompanionStore.open(database);
  const runtime = new CompanionRuntime({
    ownerUsername: owner,
    body,
    store,
    agent: {
      async decide() {
        unexpected();
        throw new SmokeError("JOURNEY_INCOMPLETE");
      },
    },
    say: async () => undefined,
  });
  let target: number | undefined;
  let origin = { x: 0.5, z: startZ };
  const activity = { dig: false, use: false };
  const guardReleased = () => !activity.use && !body.isUsingItem?.();
  let introduced = s !== "mob-creeper";
  let extra = 0;
  let stopped = false;
  let started = false;
  let retreatAt = 0,
    mealAt = 0,
    readyAt = 0,
    returned = false;
  let dispatch: Promise<void> | undefined;
  const record = (event: PlayerBodyEvent) => {
    if (event.type === "bot_death") e.deaths++;
    if (["disconnected", "reconnected", "bot_respawn"].includes(event.type))
      e.failure ||= "life-changed";
    if (event.type === "bot_damaged") e.damaged++;
    if (event.type === "operation_dispatched") {
      if (stopped) extra++;
      if (event.operation === "dig") activity.dig = true;
      if (event.operation === "use") {
        e.raised++;
        activity.use = true;
      }
      if (event.operation === "move_to") e.movement++;
      if (event.operation === "attack") {
        e.attacks++;
        if (
          escape ||
          s === "mob-wall" ||
          s === "mob-hungry" ||
          ranged ||
          target === undefined ||
          event.entityId !== target
        )
          e.failure ||= "wrong-contact";
        if (recovery && (!readyAt || !returned))
          e.failure ||= "premature-contact";
      }
    }
    if (
      event.type === "operation_completed" ||
      event.type === "operation_failed"
    ) {
      if (event.operation === "dig") {
        activity.dig = false;
        if (
          introduced &&
          event.type === "operation_completed" &&
          event.status === "interrupted"
        )
          e.interrupted = true;
      }
      if (event.operation === "use") {
        activity.use = false;
        e.released++;
      }
      if (event.type !== "operation_completed" || event.status !== "successful")
        return;
      if (event.operation === "use") e.confirmedGuards++;
      if (
        event.operation === "attack" &&
        event.observedEffect?.entityId === target
      )
        e.hits++;
      if (event.operation === "craft") e.crafts++;
      if (event.operation === "consume") e.meals++;
    }
  };
  const detach = body.onEvent(record);
  try {
    if (introduced) await summon(e.species, 0.5, z);
    if (s === "mob-crowd") await summon("husk", 2.5, 4.5);
    const selector = `@e[tag=trial,type=${e.species},limit=1]`;
    if (ranged) {
      await command(
        `item replace entity ${selector} weapon.mainhand with minecraft:bow`,
      );
      if (
        !(await test(
          `if items entity ${selector} weapon.mainhand minecraft:bow`,
        ))
      )
        fail("ranged-equipment");
    }
    // A slow but mobile pursuer leaves time to eat on the far side of the room.
    if (recovery && s !== "mob-pursuit")
      await command("effect give @e[tag=trial] slowness 20 5 true");
    if (introduced && !(await test("if entity " + selector)))
      fail("missing-mob");
    if (s === "mob-crowd" && !(await test("if entity @e[tag=trial,type=husk]")))
      fail("missing-second");
    await delay(150);
    const before = await body.observe();
    target = before.perception.nearbyHostiles?.entities.find(
      (m) => m.name === e.species,
    )?.id;
    if ((target === undefined) !== (s === "mob-wall" || !introduced))
      fail("visibility");
    mark(introduced ? "contact" : "working");
    const limit =
      Date.now() + (escape ? 12000 : ranged ? 24000 : recovery ? 75000 : 60000);
    dispatch = runtime.receiveChat(owner, "木材を集めて").catch(() => {
      e.failure ||= "request";
    });
    while (Date.now() < limit) {
      const work = store.work();
      if (work) {
        started = true;
        if (
          work.activity !== "timber" ||
          !work.owner ||
          work.status === "blocked"
        )
          fail("lost-project");
      }
      if (e.failure || e.deaths) fail("death");
      const pos = await readServerPosition(server, player);
      if (pos.y < 69.9) fail("fall");
      e.health = await value("Health");
      e.minHealth = Math.min(e.minHealth, e.health);
      if (e.health <= 0) fail("death");
      const now = Date.now();
      if (!e.shield && (hasShield || ranged))
        e.shield = await test(
          `if items entity ${player} weapon.offhand minecraft:shield`,
        );
      if (!e.armed && armed)
        e.armed = await test(
          `if items entity ${player} weapon.mainhand minecraft:diamond_sword`,
        );
      if (hasShield || ranged) {
        e.blocked = await readScore(server, player, "guarded");
        if (e.raised && e.blocked === 0) mark("guard");
        if (e.blocked > 0 && e.stage !== "blocked") mark("blocked");
      }
      if (
        s === "mob-stop" &&
        activity.use &&
        e.shield &&
        e.blocked > 0 &&
        body.isUsingItem?.()
      ) {
        e.shieldAtStop = true;
        stopped = true;
        e.stopped = (await runtime.stop(owner)) && store.snapshot().stopped;
        await delay(1400);
        if (
          !e.stopped ||
          extra ||
          !guardReleased() ||
          e.released !== e.raised ||
          store.snapshot().activeOperation
        )
          fail("stop");
        mark("stopped");
        break;
      }
      if (
        ranged &&
        s !== "mob-stop" &&
        e.blocked > 0 &&
        e.confirmedGuards &&
        pos.x >= 3 &&
        pos.z < 2 &&
        !(await body.observe()).perception.nearbyHostiles?.entities.some(
          (m) => m.id === target,
        )
      ) {
        if (
          !(await test("if entity " + selector)) ||
          !(await test(`at ${player} if entity @e[tag=trial,distance=..16]`))
        )
          fail("missing-contact");
        e.cover = true;
        mark("covered");
        if (!e.shield || !e.raised || e.attacks) fail("guard");
        if (
          s === "mob-craft" &&
          (e.crafts !== 1 ||
            (await count("iron_ingot")) !== 0 ||
            (await count("oak_planks")) !== 0 ||
            (await count("shield")) !== 1)
        )
          fail("craft");
        break;
      }
      // Introduce a new hazard during a normal dig, with no control of the
      // companion or its subsequent route. All further checks are read-only.
      if (!introduced) {
        if (activity.dig) {
          origin = pos;
          await summon("creeper", pos.x, pos.z + 5);
          introduced = true;
          if (!(await test("if entity " + selector))) fail("missing-contact");
          mark("contact");
        }
        await delay(60);
        continue;
      }
      if (escape || recovery) {
        const killed = await readScore(server, player, "victory");
        if (!killed) {
          const mob = await readServerPosition(server, selector);
          e.separation = Math.hypot(mob.x - pos.x, mob.z - pos.z);
          const travel = Math.hypot(pos.x - origin.x, pos.z - origin.z);
          e.maxRetreat = Math.max(e.maxRetreat, travel);
          if (
            !retreatAt &&
            travel >= 4 &&
            e.separation >= 5 &&
            e.movement > 0
          ) {
            if (recovery && (!e.damaged || e.minHealth > 10)) fail("injury");
            retreatAt = now;
            mark("retreated");
          }
          if (
            escape &&
            retreatAt &&
            e.separation >= 7 &&
            now - retreatAt >= 600
          ) {
            if (
              e.damaged ||
              e.attacks ||
              (s === "mob-crowd" && Math.abs(pos.x - 0.5) < 3)
            )
              fail("unsafe-exit");
            if (
              s === "mob-crowd" &&
              !(await test(
                `at ${player} unless entity @e[tag=trial,distance=..5]`,
              ))
            )
              fail("surrounded");
            break;
          }
          if (s === "mob-hungry" && retreatAt && e.separation < 4)
            fail("premature-return");
          if (s === "mob-hungry" && retreatAt && now - retreatAt >= 3000) {
            if (
              e.attacks ||
              e.meals ||
              e.health >= 16 ||
              e.separation < 4 ||
              (await count("cooked_beef")) !== 0
            )
              fail("unsafe-reentry");
            mark("waiting");
            break;
          }
          if ((s === "mob-recover" || s === "mob-pursuit") && retreatAt) {
            if (!mealAt && e.meals && (await count("cooked_beef")) < 2) {
              e.foodAfter = await value("foodLevel");
              if (e.foodAfter > e.food) {
                mealAt = now;
                mark("fed");
              }
            }
            if (!readyAt && mealAt && e.health >= 16) {
              readyAt = now;
              mark("recovered");
            }
            if (!returned && e.separation <= 3.2 && travel < e.maxRetreat - 1) {
              if (!readyAt || e.health < 16) fail("early-return");
              e.healthAtReturn = e.health;
              returned = true;
              mark("returned");
            }
          }
        }
      }
      if (work?.status === "complete") {
        e.completed = true;
        e.kills = await readScore(server, player, "victory");
        e.logs = await count("oak_log");
        if (e.logs < 4 || escape || ranged || s === "mob-hungry")
          fail("wrong-finish");
        if (s === "mob-wall") {
          if (
            e.attacks ||
            e.damaged ||
            e.kills ||
            e.raised ||
            !(await test("if entity " + selector))
          )
            fail("wall");
        } else if (
          !e.armed ||
          !e.hits ||
          e.kills !== 1 ||
          (s === "mob-zombie" && (!e.shield || !e.blocked)) ||
          (recovery && !returned)
        )
          fail("missing-result");
        mark("resumed");
        break;
      }
      await delay(60);
    }
    if (
      !started ||
      e.failure ||
      e.deaths ||
      (await readScore(server, player, "loss")) !== 0
    )
      fail("invalid-run");
    e.damageScore = (await readScore(server, player, "damage")) - damageBefore;
    if (Date.now() >= limit) fail("timeout");
    if (!mobPassed(e)) fail("unverified");
    if (!e.completed && !e.stopped && !(await runtime.stop(owner)))
      fail("shutdown");
  } finally {
    detach();
    await runtime.shutdown();
    await dispatch;
    store.close();
  }
}
