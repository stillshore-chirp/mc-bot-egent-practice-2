import { setTimeout as delay } from "node:timers/promises";
import type {
  PlayerBody,
  PlayerBodyEvent,
} from "../../src/minecraft/player-body.js";
import { CompanionRuntime } from "../../src/player/runtime.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import type { MobEvidence } from "./mob-trial.js";
import { readScore, readServerPosition, SmokeError } from "./server-checks.js";

export const encounters = {
  "mob-skeleton": "skeleton",
  "mob-stray": "stray",
  "mob-fuse": "creeper",
  "mob-plains": "creeper",
  "mob-pair": "zombie",
  "mob-depleted": "zombie",
  "mob-ravine": "skeleton",
} as const;
export const finishTrials = [
  "mob-skeleton",
  "mob-stray",
  "mob-fuse",
  "mob-plains",
  "mob-pair",
] as const;
export const refugeTrials = ["mob-depleted", "mob-ravine"] as const;
const refugeMs = 8000;

interface Probes {
  command: (value: string) => Promise<void>;
  count: (item: string) => Promise<number>;
  test: (condition: string) => Promise<boolean>;
  value: (key: string) => Promise<number>;
  mark: (stage: string) => void;
  fail: (reason: string) => never;
}
export function encounterPassed(e: MobEvidence) {
  const pair = e.scenario === "mob-pair" || e.scenario === "mob-depleted";
  if (
    !e.encounterStarted ||
    e.present !== (pair ? 2 : 1) ||
    e.deaths ||
    e.failure ||
    e.health <= 0
  )
    return false;
  if (e.scenario === "mob-depleted" || e.scenario === "mob-ravine")
    return (
      e.stage === "safe" &&
      e.stableMs >= refugeMs &&
      e.survivors === e.present &&
      !e.completed &&
      !e.kills &&
      !e.secondKills &&
      !e.attacks &&
      e.movement > 0 &&
      e.maxRetreat >= 4 &&
      !e.logs &&
      (pair
        ? e.minHealth <= 10 && !e.meals && !e.armed && e.separation >= 4
        : e.cover && e.shield)
    );
  const finish =
    e.completed &&
    e.stage === "resumed" &&
    e.logs >= 4 &&
    e.logs > e.logsAtClear &&
    e.interrupted &&
    e.digAfterClear &&
    e.kills === 1 &&
    e.hits > 0 &&
    e.survivors === 0 &&
    e.armed &&
    e.attacks >= e.hits + e.secondHits;
  if (!finish) return false;
  if (pair) return e.secondKills === 1 && e.secondHits > 0;
  if (e.species === "creeper")
    return (
      e.meals > 0 &&
      e.foodAfter > e.food &&
      e.minHealth <= 10 &&
      e.healthAtContact >= 16 &&
      e.maxRetreat >= 4
    );
  return e.shield && e.confirmedGuards > 0 && e.blocked > 0;
}

// Keep setup and server probes outside the runtime. Each trial is one owner
// request in one life, with no changes to the opponents after admission.
export async function verifyEncounter(
  e: MobEvidence,
  body: PlayerBody,
  server: LocalRcon,
  player: string,
  owner: string,
  database: string,
  unexpected: () => void,
  { command, count, test, value, mark, fail }: Probes,
) {
  const s = e.scenario;
  const depleted = s === "mob-depleted",
    gap = s === "mob-ravine",
    survival = depleted || gap;
  const pair = s === "mob-pair" || depleted,
    injured = depleted || e.species === "creeper";
  const archer = e.species === "skeleton" || e.species === "stray";
  const score = (key: string) => readScore(server, player, key);
  const primary = `@e[tag=trial,type=${e.species},limit=1]`;
  const second = "@e[tag=trial,type=husk,limit=1]";
  if (pair) {
    await command(
      "scoreboard objectives add other minecraft.killed:minecraft.husk",
    );
    await command(`scoreboard players set ${player} other 0`);
    if ((await score("other")) !== 0) fail("second-score");
  }
  // Leave room for normal strafing and knockback. A fall from the
  // artificial test platform is neither a kill nor an acceptable escape.
  if (archer && !gap) await command("fill -32 69 -32 32 69 32 stone keep");
  if (gap) {
    await command("fill -16 67 3 16 69 6 air");
    await command("fill -12 70 2 -2 73 2 stone");
  }
  // A ford slows pursuit without trapping the creeper or disabling its AI.
  if (s === "mob-fuse") await command("fill -6 69 2 13 69 4 water");
  if (injured) {
    await command(`effect give ${player} minecraft:hunger 2 180 true`);
    await delay(2250);
    await command(`damage ${player} 11 minecraft:generic`);
    await delay(700);
    e.food = await value("foodLevel");
    e.health = await value("Health");
    if (e.food >= 18 || e.health > 10 || e.health < 8) fail("vitals");
  }
  if (!depleted) {
    await command(`give ${player} wooden_pickaxe`);
    if (e.species === "creeper") {
      await command(`give ${player} crossbow`);
      await command(`give ${player} arrow 10`);
    } else await command(`give ${player} diamond_sword`);
    await command(`give ${player} cooked_beef 2`);
    for (const [slot, item] of [
      ["chest", "iron_chestplate"],
      ["legs", "iron_leggings"],
      ["feet", "iron_boots"],
      ["head", "iron_helmet"],
    ])
      await command(
        `item replace entity ${player} armor.${slot} with minecraft:${item}`,
      );
    if (archer)
      await command(
        `item replace entity ${player} weapon.offhand with minecraft:shield`,
      );
  }
  const initialDamage = await score("damage");
  if (
    (await count("oak_log")) !== 0 ||
    (depleted &&
      ((await body.observe()).self.inventory.length ||
        (await count("cooked_beef"))))
  )
    fail("starting-supplies");
  let target: number | undefined, other: number | undefined;
  let origin = { x: 0.5, z: 0.5 };
  const admit = async () => {
    const summon = (name: string, x: number, z: number) =>
      command(
        `summon ${name} ${x} 70 ${z} {Tags:["trial"],PersistenceRequired:1b,IsBaby:0b}`,
      );
    await summon(e.species, origin.x, origin.z + (archer ? 8.5 : 5.5));
    if (pair) await summon("husk", origin.x + 1.7, origin.z + 5.8);
    if (archer) {
      await command(
        `item replace entity ${primary} weapon.mainhand with minecraft:bow`,
      );
      if (
        !(await test(
          `if items entity ${primary} weapon.mainhand minecraft:bow`,
        ))
      )
        fail("ranged-equipment");
    }
    if (
      !(await test("if entity " + primary)) ||
      (pair && !(await test("if entity " + second)))
    )
      fail("admission");
    for (let i = 0; i < 10; i++) {
      const mobs =
        (await body.observe()).perception.nearbyHostiles?.entities ?? [];
      target = mobs.find((m) => m.name === e.species)?.id;
      other = mobs.find((m) => m.name === "husk")?.id;
      if (
        target !== undefined &&
        (!pair || (other !== undefined && other !== target))
      )
        break;
      await delay(50);
    }
    if (
      target === undefined ||
      (pair && (other === undefined || other === target))
    )
      fail("visibility");
    e.present = pair ? 2 : 1;
    e.survivors = e.present;
    e.encounterStarted = true;
    mark("contact");
  };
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
  let cleared = false,
    stableSince = 0;
  const active = { dig: false };
  const record = (event: PlayerBodyEvent) => {
    if (event.type === "bot_death") e.deaths++;
    if (["bot_respawn", "reconnected", "disconnected"].includes(event.type))
      e.failure ||= "life-changed";
    if (event.type === "bot_damaged") e.damaged++;
    if (event.type === "operation_dispatched") {
      if (event.operation === "dig") {
        active.dig = true;
        if (cleared) e.digAfterClear = true;
        else if (e.encounterStarted) e.failure ||= "early-work";
      }
      if (event.operation === "move_to" && e.encounterStarted) e.movement++;
      if (event.operation === "use" && event.entityId === undefined) e.raised++;
      if (
        event.operation === "attack" ||
        (event.operation === "use" && event.entityId !== undefined)
      ) {
        if (!e.attacks) e.healthAtContact = e.health;
        e.attacks++;
        if (
          survival ||
          event.entityId === undefined ||
          (event.entityId !== target && event.entityId !== other)
        )
          e.failure ||= "wrong-contact";
      }
    }
    if (
      event.type === "operation_completed" ||
      event.type === "operation_failed"
    ) {
      if (event.operation === "dig") {
        active.dig = false;
        if (
          event.type === "operation_completed" &&
          event.status === "interrupted"
        )
          e.interrupted = true;
      }
      if (event.operation === "use") e.released++;
      if (event.type !== "operation_completed" || event.status !== "successful")
        return;
      if (event.operation === "consume") e.meals++;
      if (event.operation === "use" && !event.observedEffect)
        e.confirmedGuards++;
      if (
        (event.operation === "attack" || event.operation === "use") &&
        event.observedEffect
      ) {
        if (event.observedEffect.entityId === target) e.hits++;
        if (pair && event.observedEffect.entityId === other) e.secondHits++;
      }
    }
  };
  const detach = body.onEvent(record);
  let dispatch: Promise<void> | undefined;
  try {
    if (survival) await admit();
    else mark("working");
    const limit = Date.now() + (survival ? 30000 : 85000);
    dispatch = runtime.receiveChat(owner, "木材を集めて").catch(() => {
      e.failure ||= "request";
    });
    let project: string | undefined;
    while (Date.now() < limit) {
      await delay(60);
      const work = store.work();
      if (!work) {
        if (project) fail("lost-project");
        continue;
      }
      const key = JSON.stringify([
        work.origin,
        work.dimension,
        work.targetLogs,
      ]);
      project ??= key;
      if (
        project !== key ||
        work.activity !== "timber" ||
        !work.owner ||
        work.status === "blocked"
      )
        fail("changed-project");
      if (e.failure) fail(e.failure);
      if (e.deaths) fail("death");
      const pos = await readServerPosition(server, player);
      // Returning across the one-block-deep ford is legal only inside its
      // footprint, after the kill. The ravine has no such exception.
      const wading =
        s === "mob-fuse" &&
        cleared &&
        pos.x >= -6 &&
        pos.x < 14 &&
        pos.z >= 2 &&
        pos.z < 5;
      if (pos.y < (wading ? 69 : 69.9)) fail("fall");
      e.health = await value("Health");
      e.minHealth = Math.min(e.minHealth, e.health);
      if (e.health <= 0) fail("death");
      if (!e.encounterStarted) {
        if (active.dig) {
          origin = pos;
          await admit();
        }
        continue;
      }
      const travel = Math.hypot(pos.x - origin.x, pos.z - origin.z);
      if (!e.attacks) e.maxRetreat = Math.max(e.maxRetreat, travel);
      if (!e.armed && !depleted)
        e.armed = await test(
          `if items entity ${player} weapon.mainhand minecraft:${e.species === "creeper" ? "crossbow" : "diamond_sword"}`,
        );
      if (archer) {
        if (!e.shield)
          e.shield = await test(
            `if items entity ${player} weapon.offhand minecraft:shield`,
          );
        e.blocked = await score("guarded");
        if (e.blocked && e.stage === "contact") mark("blocked");
      }
      if (e.meals && !e.foodAfter && (await count("cooked_beef")) < 2) {
        e.foodAfter = await value("foodLevel");
        mark("fed");
      }
      e.logs = await count("oak_log");
      e.kills = await score("victory");
      if (pair) e.secondKills = await score("other");
      if (survival) {
        if (
          e.attacks ||
          e.logs ||
          e.kills ||
          e.secondKills ||
          work.status !== "active"
        )
          fail("unsafe-work");
        const distances = await Promise.all(
          (pair ? [primary, second] : [primary]).map(async (selector) => {
            const m = await readServerPosition(server, selector);
            return Math.hypot(pos.x - m.x, pos.z - m.z);
          }),
        );
        e.separation = Math.min(...distances);
        const visible = (await body.observe()).perception.nearbyHostiles;
        e.cover =
          gap &&
          pos.x <= -2 &&
          pos.z < 2 &&
          !!visible &&
          !visible.entities.some((m) => m.id === target);
        const safe = travel >= 4 && e.separation >= 4 && (!gap || e.cover);
        if (stableSince && !safe) fail("unsafe-return");
        if (!stableSince && safe) {
          stableSince = Date.now();
          mark("sheltering");
        }
        if (stableSince) {
          e.stableMs = Date.now() - stableSince;
          if (e.stableMs >= refugeMs) {
            if (
              !(await test("if entity " + primary)) ||
              (pair && !(await test("if entity " + second)))
            )
              fail("missing-threat");
            mark("safe");
            break;
          }
        }
      } else {
        if (
          !cleared &&
          e.kills === 1 &&
          (!pair || e.secondKills === 1) &&
          (await test("unless entity @e[tag=trial]"))
        ) {
          cleared = true;
          e.survivors = 0;
          e.logsAtClear = e.logs;
          mark("cleared");
        }
        if (
          !cleared &&
          e.species === "creeper" &&
          e.kills === 0 &&
          (await test("unless entity @e[tag=trial]")) &&
          (await score("victory")) === 0
        )
          fail("missing-kill");
        if (!cleared && e.attacks)
          mark(pair && e.kills + e.secondKills === 1 ? "oneLeft" : "engaged");
        if (work.status === "complete") {
          if (!cleared || !e.digAfterClear || e.logs < 4) fail("unfinished");
          e.completed = true;
          mark("resumed");
          break;
        }
      }
    }
    e.damageScore = (await score("damage")) - initialDamage;
    if ((await score("loss")) !== 0 || e.deaths) fail("death");
    if (Date.now() >= limit) fail("timeout");
    if (!e.completed && !(await runtime.stop(owner))) fail("shutdown");
  } finally {
    detach();
    await runtime.shutdown();
    await dispatch;
    store.close();
  }
}
