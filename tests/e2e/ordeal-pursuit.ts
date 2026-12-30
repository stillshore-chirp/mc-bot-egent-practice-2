import { potionTrial, type PotionEvidence } from "./potion-trial.js";
import { pursuitHome, type PursuitEvidence } from "./pursuit-home.js";
import { travelContact } from "../../src/player/field-defense.js";
import { setTimeout as delay } from "node:timers/promises";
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

export async function pursuitReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  scenario: "armored" | "circuit" | "distant" | "wounded" = "armored",
) {
  const distant = scenario === "distant";
  const wounded = scenario === "wounded";
  const fixed = scenario === "circuit" || distant;
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const e: PursuitEvidence = {
    enemyAdvanced: false,
    escapeMoves: 0,
    escapeHomeDistance: null,
    peakDistance: 0,
    atHome: false,
    returnedMs: null,
    patrolFinished: false,
    deaths: 0,
    minHealth: null,
  };
  try {
    // A separate control isolates the specified pursuer. The original
    // night scenario keeps natural spawns and identical success checks.
    if (fixed) {
      await r.command("gamerule minecraft:spawn_mobs false");
      await r.command(
        "execute store result score #spawning fixture run gamerule minecraft:spawn_mobs",
      );
      if ((await readScore(r, "#spawning", "fixture")) !== 0)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    await r.command("tp " + bot + (distant ? " 10.5 70 0.5" : " 0.5 70 0.5"));
    await pursuitHome(
      r,
      bot,
      room,
      store,
      runtime,
      e,
      async () => undefined,
      scenario,
    );
    if (distant) return true;
    const view = await body.observe();
    if (
      travelContact(view, owner)(-1, "zombie") !== wounded ||
      !e.patrolFinished ||
      !e.dirtRetained ||
      !e.interruptedBeforeHit
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    return true;
  } finally {
    const label = {
      distant: "distant-return",
      wounded: "wounded-return",
      circuit: "armored-fixed",
      armored: "armored-return",
    }[scenario];
    checkpoint(
      [
        label,
        ...(distant
          ? [Number(e.enemyAdvanced), Number(e.atHome)]
          : [
              Number(e.passedScreen),
              Number(e.interruptedBeforeHit),
              e.nearestContact == null ? 0 : Math.round(e.nearestContact * 10),
            ]),
        e.escapeMoves,
        e.peakDistance,
        e.returnedMs,
        Number(e.patrolFinished),
        ...(distant ? [] : [Number(e.dirtRetained)]),
        e.minHealth,
        e.deaths,
      ].join("-"),
    );
    await runtime.shutdown();
    store.close();
    if (fixed) await r.command("gamerule minecraft:spawn_mobs true");
  }
}

// A bend breaks sight, but not the walkable route from the last contact.
// Keep both actors in the same life, with no relocation during the retreat.
export async function pinnedMiner(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const from = new Date().toISOString();
  const history = () =>
    store.readOutcomeHistory({ from, to: new Date().toISOString(), limit: 60 })
      .records;
  try {
    for (const cmd of [
      "fill -6 230 -1 2 234 3 stone",
      "fill -5 231 0 0 233 0 air",
      "fill -3 231 2 -3 232 2 air",
      "setblock 1 232 0 iron_ore",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5 -90 0",
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      "give " + bot + " stone_sword",
      "give " + bot + " bread 8",
      "give " + bot + " torch 16",
      'summon husk -4.85 231 0.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["miner_contact_fixture"]}',
    ])
      await r.command(cmd);
    await delay(700);
    const v = await body.observe();
    if (
      !v.perception.nearbyHostiles?.entities.some(
        (m) => m.name === "husk" && m.distance > 5 && m.distance < 6,
      ) ||
      v.self.equipment.hand?.name !== "stone_pickaxe" ||
      client.survey.wornArmor().length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await runtime.start();
    const selector = "@e[tag=miner_contact_fixture,limit=1]";
    let closing = 0,
      hit = false;
    for (let i = 0; i < 150; i++) {
      await delay(80);
      const ops = history();
      if (ops.some((a) => !a.bodyEvidence.sameLife))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (!hit) {
        if (
          ops.some(
            (a) =>
              a.operation.kind === "look_sweep" ||
              a.operation.kind === "dig" ||
              (a.operation.kind === "equip" &&
                a.operation.item === "stone_pickaxe"),
          )
        ) {
          checkpoint("miner-abandoned-defense");
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        if (
          !ops.some(
            (a) =>
              a.status === "successful" &&
              a.operation.kind === "equip" &&
              a.operation.item === "stone_sword",
          )
        )
          continue;
        // Change only the approaching contact, not player position or inventory.
        closing++;
        if (closing === 1 || closing === 4 || closing === 7) {
          const x = closing === 1 ? -4 : closing === 4 ? -3 : -2.25;
          await r.command("tp " + selector + " " + String(x) + " 231 0.5");
          checkpoint("miner-closing-" + String(closing));
        }
        if (
          !ops.some(
            (a) => a.operation.kind === "attack" && a.status === "successful",
          )
        )
          continue;
        await r.command(
          "execute store result score #minerhp fixture run data get entity " +
            selector +
            " Health 10",
        );
        const hp = await readScore(r, "#minerhp", "fixture");
        if (hp <= 0 || hp >= 200 || closing < 7)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("miner-hit-" + String(hp));
        hit = true;
        await r.command("tp " + selector + " -2.5 231 2.5");
      } else if (
        ops.some(
          (a) => a.operation.kind === "dig" && a.status === "successful",
        ) &&
        (await readInventoryCount(
          r,
          bot,
          "raw_iron",
          "#minerore",
          "fixture",
        )) === 1
      ) {
        checkpoint("miner-ore");
        return true;
      }
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=miner_contact_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -6 230 -1 2 234 3 air");
  }
}

export async function endermanTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const target = "@e[tag=ender_fixture,limit=1]";
  const seen = async () =>
    (await body.observe()).perception.nearbyHostiles?.entities.find(
      (e) => e.name === "enderman",
    );
  const ore = () => readInventoryCount(r, bot, "raw_iron", "#ore", "fixture");
  try {
    for (const cmd of [
      "difficulty normal",
      "time set 18000",
      "fill -10 207 -35 30 211 5 stone",
      "fill -9 208 -34 29 210 4 air",
      "setblock 10 211 -15 glowstone",
      "tp " + bot + " 10.5 208 -15.5 -90 30",
      "clear " + bot,
      "effect give " + bot + " instant_health 1 4 true",
      "effect give " + bot + " saturation 1 4 true",
      ...[
        "head with iron_helmet",
        "chest with diamond_chestplate",
        "legs with diamond_leggings",
        "feet with iron_boots",
      ].map(
        (equipment) => "item replace entity " + bot + " armor." + equipment,
      ),
      "item replace entity " + bot + " weapon.mainhand with netherite_pickaxe",
      "give " + bot + " netherite_sword",
      "give " + bot + " bread 4",
      "setblock 11 208 -16 iron_ore",
      'summon enderman 6.5 208 -15.5 {NoAI:1b,PersistenceRequired:1b,Tags:["ender_fixture"]}',
    ])
      await r.command(cmd);
    await delay(650);
    const neutral = client.survey
      .live()
      .entities.find((e) => e.name === "enderman");
    if (!neutral || (await ore())) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const quiet = !neutral.hostile && !(await seen());
    checkpoint(quiet ? "ender-neutral" : "ender-false-alarm");
    const from = new Date().toISOString();
    const history = () =>
      store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
    await runtime.start();
    for (let i = 0; i < 32 && !(await ore()); i++) await delay(200);
    if (
      !(await ore()) ||
      history().some(
        (a) =>
          a.operation.kind === "attack" ||
          a.purpose === "包囲・復活地点の危険から離脱",
      )
    )
      return false;
    checkpoint("ender-mined");
    await r.command("fill 8 208 -19 8 210 -12 stone");
    // Trigger anger behind cover. Only the server fixture provokes the mob.
    await expectRconSuccess(r, "data merge entity " + target + " {NoAI:0b}");
    await expectRconSuccess(
      r,
      "damage " + target + " 1 minecraft:player_attack by " + bot,
    );
    await delay(350);
    if (
      !client.survey
        .live()
        .entities.some((e) => e.number === neutral.number && e.hostile) ||
      (await seen())
    )
      return false;
    checkpoint("ender-occluded");
    await r.command("fill 8 208 -19 8 210 -12 air");
    let angry = false,
      hurt = false,
      hit = false,
      returned = false;
    for (let i = 0; i < 90; i++) {
      await delay(180);
      const hostile = await seen();
      const health = client.survey.context().health;
      if (health <= 0 || history().some((a) => !a.bodyEvidence.sameLife))
        return false;
      if (hostile && hostile.id === neutral.number && !angry) {
        angry = true;
        checkpoint("ender-angry");
      }
      if (health < 20 && !hurt) {
        hurt = true;
        checkpoint("ender-wounded");
      }
      if (
        !returned &&
        (hit ||
          history().some(
            (a) =>
              a.purpose === "包囲・復活地点の危険から離脱" &&
              a.status === "successful",
          ))
      ) {
        await expectRconSuccess(
          r,
          "execute at " + bot + " run tp " + target + " ~-2 ~ ~",
        );
        returned = true;
        checkpoint("ender-recontact");
      }
      if (
        !hit &&
        history().some(
          (a) => a.operation.kind === "attack" && a.status === "successful",
        )
      ) {
        await r.command(
          "execute store result score #hurt fixture run data get entity " +
            target +
            " Health",
        );
        const hp = await readScore(r, "#hurt", "fixture");
        if (hp > 0 && hp < 39) {
          hit = true;
          checkpoint("ender-hit-" + String(hp));
        }
      }
      if (i % 10 === 0)
        checkpoint("ender-health-" + String(Math.floor(health)));
      if (!hit || hostile || !returned) continue;
      await r.command(
        "execute store success score #alive fixture run execute if entity " +
          target,
      );
      if (await readScore(r, "#alive", "fixture")) continue;
      checkpoint("ender-cleared");
      // Picking up a second drop can also collect the iron, without a
      // separate collect_item operation. Require real displacement toward
      // the drop and the server-side inventory change on the same life.
      const position = (await body.observe()).self.position;
      const dropX = position.x + (position.x > 10 ? -2.5 : 2.5);
      const resume = new Date().toISOString();
      if ((await ore()) !== 1) return false;
      await expectRconSuccess(
        r,
        "summon item " +
          [dropX, position.y, position.z].join(" ") +
          ' {Item:{id:"minecraft:raw_iron",count:1},PickupDelay:0s,Motion:[0.0d,0.0d,0.0d]}',
      );
      let approached = false;
      for (let j = 0; j < 60; j++) {
        await delay(200);
        const p = client.survey.context().position,
          count = await ore();
        const distance = Math.hypot(p.x - dropX, p.z - position.z);
        if (distance < 1.6) approached = true;
        const resumed = history().filter(
          (a) =>
            a.bodyEvidence.completedAt !== null &&
            a.bodyEvidence.completedAt >= resume,
        );
        if (resumed.some((a) => !a.bodyEvidence.sameLife)) return false;
        if (j % 15 === 14)
          checkpoint(
            "ender-post-" +
              String(count) +
              "-" +
              String(Math.round(distance)) +
              "-" +
              String(resumed.length) +
              "-" +
              (resumed.at(-1)?.operation.kind ?? "none"),
          );
        const action = resumed.find(
          (a) =>
            (a.operation.kind === "collect_item" ||
              a.operation.kind === "move_to") &&
            a.status === "successful",
        );
        if (count === 2 && approached && action) {
          checkpoint("ender-resumed-" + action.operation.kind);
          return quiet && angry && hurt && client.survey.context().health > 0;
        }
      }
      return false;
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=ender_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -10 207 -35 30 211 5 air");
  }
}

export async function woundedPickupTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  scene: "expired" | "unrelated" | "recent" = "recent",
) {
  const expired = scene === "expired",
    unrelated = scene === "unrelated";
  const ration =
    'summon item 3.5 208 -15.5 {Item:{id:"minecraft:bread",count:1},Motion:[0.0d,0.0d,0.0d]}';
  const store = CompanionStore.open(":memory:");
  const dimension = client.survey.context().dimension;
  const home = { x: 0, y: 208, z: -16 };
  try {
    for (const cmd of [
      "time set 3000",
      "fill -6 207 -21 24 207 -11 grass_block",
      "tp " + bot + " 0.5 208 -15.5 -90 0",
      "clear " + bot,
      ...(unrelated ? ["give " + bot + " stone_sword"] : []),
      'summon item 17.5 208 -15.5 {Item:{id:"minecraft:iron_sword",count:1},Motion:[0.0d,0.0d,0.0d]}',
      ...(unrelated ? [] : [ration]),
      "effect give " + bot + " minecraft:hunger 2 205 true",
    ])
      await r.command(cmd);
    await delay(2300);
    await r.command("damage " + bot + " 16 minecraft:generic");
    await delay(600);
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        losses: [
          {
            dimension,
            site: { ...home, x: unrelated ? -20 : 10 },
            at: Date.now() - (expired ? 345000 : 30000),
            failed: false,
            carried: ["iron_sword", "bread"],
          },
        ],
      }),
    );
    const room = makeRoom(client, store);
    if (unrelated) {
      const alone = await body.observe();
      const gear = alone.perception.nearbyDroppedItems?.entities.find(
        (d) => d.droppedItem?.name === "iron_sword",
      );
      if (
        !gear ||
        alone.self.health !== 4 ||
        room.atLoss(gear.position, dimension) ||
        client.survey.context().stock.stone_sword !== 1
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const choice = room.provision(alone, () => false);
      const chasing =
        choice?.op?.kind === "collect_item" && choice.op.entityId === gear.id;
      checkpoint(
        "pickup-before-bread-" +
          (chasing ? "gear" : (choice?.op?.kind ?? "idle")),
      );
      if (chasing) throw new SmokeError("SERVER_READBACK_MISMATCH");
      await r.command(ration);
      await delay(500);
      // Allow the ordinary food recheck interval to elapse without
      // replacing the room or resetting any of its retry state.
      for (let i = 0; i < 60 && !room.provisionDue; i++) await delay(100);
      if (!room.provisionDue) throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    const view = await body.observe();
    const drops = view.perception.nearbyDroppedItems?.entities ?? [];
    const sword = drops.find((d) => d.droppedItem?.name === "iron_sword");
    const bread = drops.find((d) => d.droppedItem?.name === "bread");
    if (
      !sword ||
      !bread ||
      view.self.health !== 4 ||
      room.atLoss(sword.position, dimension) !== (scene === "recent") ||
      room.contestedPickup(view, bread.position)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const deferred = room.contestedPickup(
      view,
      sword.position,
      sword.droppedItem?.name,
    );
    checkpoint("pickup-notice-" + String(deferred));

    const step = room.provision(view, () => false);
    checkpoint(
      "pickup-first-" +
        (step?.op?.kind === "collect_item"
          ? step.op.entityId === bread.id
            ? "bread"
            : "gear"
          : (step?.op?.kind ?? "idle")),
    );
    if (
      !deferred ||
      step?.op?.kind !== "collect_item" ||
      step.op.entityId !== bread.id
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await executeRepairStep(room, body, dimension, step, "near-meal");
    const count = (name: string) =>
      readInventoryCount(r, bot, name, "#wounded", "fixture");
    if ((await count("bread")) !== 1 || (await count("iron_sword")) !== 0)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // The choice of both pickups is autonomous. Simulate the meal between them.
    if (
      (await body.execute({ kind: "consume", item: "bread" })).status !==
      "successful"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 60 && client.survey.context().health < 6; i++)
      await delay(100);
    let next = room.provision(await body.observe(), () => false);
    if (
      unrelated &&
      next?.op?.kind === "equip" &&
      next.op.item === "stone_sword"
    ) {
      await executeRepairStep(room, body, dimension, next, "ready-sword");
      next = room.provision(await body.observe(), () => false);
    }
    checkpoint(
      "pickup-fed-" +
        String(Math.floor(client.survey.context().health)) +
        "-" +
        (next?.op?.kind ?? "none"),
    );
    if (
      client.survey.context().health < 6 ||
      next?.op?.kind !== "collect_item" ||
      next.op.entityId !== sword.id
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await executeRepairStep(room, body, dimension, next, "distant-sword");
    if (
      (await count("iron_sword")) !== 1 ||
      (await count("bread")) !== 0 ||
      (await readServerPosition(r, bot)).x < 15
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("pickup-resumed");
  } finally {
    store.close();
  }
}

export async function openWallTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  mirror: boolean,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const e: PotionEvidence = {
    exitThreat: false,
    earlyExit: false,
    guardMs: 0,
    potionEffect: false,
    withdrewMs: null,
    clearOfWitch: false,
    patrolFinished: false,
    deaths: 0,
    minHealth: null,
  };
  try {
    await potionTrial(
      r,
      bot,
      room,
      store,
      runtime,
      e,
      async () => undefined,
      mirror ? "east" : "west",
    );
  } finally {
    checkpoint(
      "potion-summary-" +
        [
          Number(e.potionEffect),
          e.withdrewMs,
          Number(e.patrolFinished),
          Number(e.exitThreat),
          e.approachedMs,
          e.turnMs,
          e.returnedMs,
          e.guardMs,
          e.deaths,
          e.minHealth,
          e.longestGuardMs ?? 0,
          e.lostCover ?? 0,
        ].join("-"),
    );
    await runtime.shutdown();
    store.close();
  }
}
