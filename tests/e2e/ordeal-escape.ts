import { z } from "zod";
import {
  digContact,
  escapeRoute,
  travelContact,
  visibleThreats,
} from "../../src/player/field-defense.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readInventoryCount,
  readServerPosition,
  readScore,
  SmokeError,
} from "./server-checks.js";
import { type Create, checkpoint, makeRoom } from "./ordeal-shared.js";

// Interrupt only the first pickup as the player steps off the lip. The
// second wet item is food, so an ordinary shortage can bypass loss recovery.
export async function wetLossTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const driver = client.requireBot();
  const site = { x: 4, y: 207, z: -14 };
  const distance = (a: Point, b: Point) =>
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -7 206 -20 8 207 -8 stone",
      "fill -7 208 -20 8 211 -8 air",
      "fill 1 207 -19 7 207 -9 water",
      "clear " + bot,
      "tp " + bot + " 1.26 208 -13.5 -90 0",
      ...[
        ["4.25 207.8 -13.5", "diamond_pickaxe"],
        ["4.5 207.8 -13", "bread"],
        ["-3.5 208 -13.5", "iron_pickaxe"],
      ].map(
        ([p, item]) =>
          `summon item ${p} {Tags:["wet_loss"],Item:{id:"minecraft:${item}",count:1},Motion:[0.0d,0.0d,0.0d]}`,
      ),
    ])
      await r.command(cmd);
    await delay(800);
    const start = await body.observe();
    const drops = start.perception.nearbyDroppedItems?.entities;
    const pick = drops?.find((e) => e.droppedItem?.name === "diamond_pickaxe");
    const meal = drops?.find((e) => e.droppedItem?.name === "bread");
    const spare = drops?.find((e) => e.droppedItem?.name === "iron_pickaxe");
    if (
      !pick ||
      !meal ||
      !spare ||
      start.self.inWater ||
      start.self.health !== 20
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    store.writeRoom(
      roomSchema.parse({
        losses: [
          {
            site,
            dimension: start.dimension,
            at: Date.now() - 30000,
            carried: ["diamond_pickaxe", "bread"],
            failed: false,
          },
        ],
      }),
    );
    const room = makeRoom(client, store);
    const first = room.provision(start, () => false);
    checkpoint("wet-loss-first-" + (first?.op?.kind ?? "idle"));
    if (
      !first ||
      !("loss" in first) ||
      first.op?.kind !== "collect_item" ||
      first.op.entityId !== pick.id
    )
      return false;
    const from = await readServerPosition(r, bot);
    await room.supply(
      first,
      async (op) => {
        if (op.kind !== "collect_item" || op.entityId !== pick.id)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const stop = new AbortController();
        const edge = () => {
          if (driver.entity.position.x > 1.3) stop.abort();
        };
        driver.on("physicsTick", edge);
        try {
          const result = await body.execute(
            op,
            AbortSignal.any([stop.signal, AbortSignal.timeout(3000)]),
          );
          if (!stop.signal.aborted || result.status !== "interrupted")
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          await delay(500);
          if (!(await body.observe()).self.inWater)
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          return null;
        } finally {
          driver.off("physicsTick", edge);
        }
      },
      () => true,
    );
    await delay(650);
    const wet = await body.observe();
    const p = await readServerPosition(r, bot);
    const target = wet.perception.nearbyDroppedItems?.entities.find(
      (e) => e.id === pick.id,
    )?.position;
    if (!target) return false;
    const travel = Math.hypot(p.x - from.x, p.z - from.z);
    // Hundredths of a block: horizontal progress, range before/after,
    // then target minus player on the three axes.
    const delta = [
      travel,
      distance(from, pick.position),
      distance(p, target),
      target.x - p.x,
      target.y - p.y,
      target.z - p.z,
    ];
    checkpoint(
      "wet-loss-cm-" + delta.map((n) => Math.round(n * 100)).join("-"),
    );
    if (
      travel > 1 ||
      !wet.self.inWater ||
      client.survey.block({
        x: Math.floor(p.x),
        y: Math.floor(p.y),
        z: Math.floor(p.z),
      }) !== "water" ||
      !roomSchema.parse(store.readRoom()).losses[0]?.failed
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (const stage of ["bank", "gear"]) {
      const view = await body.observe();
      const nearby = view.perception.nearbyDroppedItems?.entities ?? [];
      if (
        !nearby.some(
          (e) => e.id === meal.id && distance(e.position, target) < 2,
        ) ||
        !nearby.some((e) => e.id === spare.id)
      )
        return false;
      const step = room.provision(view, () => false);
      const op = step?.op;
      checkpoint("wet-loss-" + stage + "-" + (op?.kind ?? "idle"));
      if (!step || !op) return false;
      if (op.kind === "collect_item" && op.entityId !== spare.id) {
        checkpoint(
          op.entityId === meal.id ? "wet-loss-other-item" : "wet-loss-retry",
        );
        return false;
      }
      if (
        stage === "bank"
          ? op.kind !== "move_to" || op.position.x >= 1 || !step.guardSwim
          : op.kind !== "collect_item" || op.entityId !== spare.id
      )
        return false;
      await room.supply(
        step,
        async (action) => {
          const result = await body.execute(
            action,
            undefined,
            false,
            step.guardSwim ? { surfaceSwim: step.guardSwim } : undefined,
          );
          if (result.status !== "successful" || !result.sameLife)
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          return body.observe();
        },
        () => true,
      );
      await delay(600);
      const at = await readServerPosition(r, bot);
      if ((await body.observe()).self.inWater || at.y < 208 || at.x >= 1)
        return false;
    }
    return (
      (await readInventoryCount(r, bot, "iron_pickaxe", "#dry", "fixture")) ===
        1 &&
      (await readInventoryCount(r, bot, "bread", "#meal", "fixture")) === 0 &&
      (await readInventoryCount(
        r,
        bot,
        "diamond_pickaxe",
        "#wet",
        "fixture",
      )) === 0
    );
  } finally {
    store.close();
    await r.command("kill @e[type=item,tag=wet_loss]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -7 206 -20 8 211 -8 air");
  }
}

// A two-high sealed lane in the disposable Paper world. Read the live
// position and server result before removing the fixture.
export async function sealedTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  level: 88 | 89,
  resume = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    await r.command("fill 9 87 -17 12 90 -15 stone");
    await r.command("fill 10 88 -16 11 89 -16 air");
    if (resume) {
      await r.command("clear " + bot);
      await r.command("give " + bot + " stone_pickaxe");
      await r.command("give " + bot + " bread 8");
      await r.command("give " + bot + " torch 24");
    }
    await r.command("give " + bot + " cobblestone 1");
    await r.command("tp " + bot + " 10.5 88 -15.5 -90 0");
    await delay(650);
    const count = await readInventoryCount(
      r,
      bot,
      "cobblestone",
      "#plug",
      "fixture",
    );
    if (level === 89)
      await r.command("setblock 11 88 -16 " + (resume ? "iron_ore" : "stone"));
    await r.command(`setblock 11 ${level} -16 lava`);
    await delay(120);
    checkpoint(level === 89 ? "blocked-upper-inflow" : "blocked-inflow");
    const from = new Date().toISOString();
    if (resume && client.survey.block({ x: 11, y: 88, z: -16 }) !== "iron_ore")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await runtime.start();
    for (let i = 0; i < 40; i++) {
      await delay(100);
      if (client.survey.block({ x: 11, y: level, z: -16 }) !== "cobblestone")
        continue;
      await r.command("scoreboard players set #sealed fixture 0");
      await r.command(
        "execute positioned 10.5 88 -15.5 if entity @a[name=" +
          bot +
          `,distance=..0.8] if block 10 88 -16 air if block 10 89 -16 air if block 11 ${level} -16 cobblestone run scoreboard players set #sealed fixture 1`,
      );
      if (
        (await readScore(r, "#sealed", "fixture")) !== 1 ||
        client.survey.context().health <= 0 ||
        (await readInventoryCount(
          r,
          bot,
          "cobblestone",
          "#plug",
          "fixture",
        )) !==
          count - 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint(level === 89 ? "upper-inflow-sealed" : "inflow-sealed");
      if (resume) {
        // Keep the same runtime, position, equipment and sealed opening.
        // Only the autonomous controller can choose the next operation.
        for (let tick = 0; tick < 75; tick++) {
          await delay(200);
          const ops = store.readOutcomeHistory({
            from,
            to: new Date().toISOString(),
            limit: 20,
          }).records;
          if (
            !ops.some(
              (o) =>
                o.operation.kind === "dig" &&
                key(o.operation.position) === key({ x: 11, y: 88, z: -16 }) &&
                o.status === "successful",
            )
          )
            continue;
          await r.command("scoreboard players set #resumed fixture 0");
          await r.command(
            "execute if block 11 89 -16 cobblestone if block 11 88 -16 air run scoreboard players set #resumed fixture 1",
          );
          if (
            (await readScore(r, "#resumed", "fixture")) !== 1 ||
            client.survey.context().health <= 0
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint("sealed-mining-resumed");
          return true;
        }
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 9 87 -17 12 90 -15 air");
    await delay(550);
  }
}

export async function lavaTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  step = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    await r.command("fill 9 87 -17 17 90 -15 stone");
    await r.command("fill 10 88 -16 16 89 -16 air");
    for (const [slot, item] of [
      ["head", "helmet"],
      ["chest", "chestplate"],
      ["legs", "leggings"],
      ["feet", "boots"],
    ] as const)
      await r.command(
        "item replace entity " + bot + " armor." + slot + " with iron_" + item,
      );
    await r.command("give " + bot + " bread 4");
    const y = step ? 87 : 88;
    if (step) {
      await r.command("setblock 10 86 -16 stone");
      await r.command("setblock 10 87 -16 air");
    }
    await r.command("tp " + bot + " 10.5 " + String(y) + " -15.5");
    await delay(550);
    const before = client.survey.context();
    if (before.health < 14 || Math.floor(before.position.y) !== y)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await r.command("setblock 10 " + String(y) + " -16 lava");
    checkpoint(step ? "lava-pit-contact" : "lava-contact");
    await runtime.start();
    for (let i = 0; i < 32; i++) {
      await delay(100);
      const c = client.survey.context();
      if (c.health <= 8) break;
      const moved = store
        .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 20 })
        .records.some(
          (a) =>
            a.operation.kind === "move_to" &&
            a.status === "successful" &&
            a.purpose === "坑道の溶岩から離脱" &&
            (a.bodyEvidence.after.position?.x ?? 0) > 13,
        );
      if (
        process.env.COMPANION_SMOKE_PROGRESS === "1" &&
        (moved || i % 5 === 0)
      )
        process.stdout.write(
          "lava status " +
            [i, c.position.x.toFixed(1), c.health, moved].join(" ") +
            "\n",
        );
      if (!moved || c.position.x < 13 || Math.floor(c.position.y) !== 88)
        continue;
      await r.command("scoreboard players set #dry fixture 0");
      await r.command(
        "execute as " +
          bot +
          " at @s if block ~ ~ ~ air if block ~ ~-1 ~ stone run scoreboard players set #dry fixture 1",
      );
      if ((await readScore(r, "#dry", "fixture")) !== 1) continue;
      checkpoint("lava-dry-footing");
      // Leave the spill and fire ticks active past the burn duration.
      // Cleanup water must never contribute to the survival result.
      for (let j = 0; j < 36; j++) {
        await delay(500);
        const live = client.survey.context();
        if (
          process.env.COMPANION_SMOKE_PROGRESS === "1" &&
          (j % 4 === 0 ||
            live.health <= 4 ||
            Math.floor(live.position.y) !== 88)
        )
          process.stdout.write(
            "burn " +
              [
                j,
                live.health,
                live.food,
                live.stock.bread,
                Math.floor(live.position.y) === 88,
                Math.floor(live.position.x) - 10,
              ].join(" ") +
              "\n",
          );
        if (live.health <= 4 || Math.floor(live.position.y) !== 88)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      const survived = client.survey.context();
      checkpoint("lava-survival-readback");
      if (
        (survived.stock.bread ?? 0) >= (before.stock.bread ?? 0) &&
        survived.health < before.health &&
        survived.food < 20
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await r.command("scoreboard players set #alive fixture 0");
      await r.command(
        "execute as " +
          bot +
          " at @s if block ~ ~ ~ air if block ~ ~-1 ~ stone if items entity @s armor.head iron_helmet if items entity @s armor.chest iron_chestplate if items entity @s armor.legs iron_leggings if items entity @s armor.feet iron_boots run scoreboard players set #alive fixture 1",
      );
      if (process.env.COMPANION_SMOKE_PROGRESS === "1")
        process.stdout.write(
          "lava settled " +
            [survived.health, survived.food, survived.stock.bread].join(" ") +
            "\n",
        );
      return (await readScore(r, "#alive", "fixture")) === 1;
    }
    checkpoint("lava-exit-unconfirmed");
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await r.command("fill 10 88 -16 16 88 -16 water");
    await runtime.shutdown();
    store.close();
    await delay(450);
    await r.command("tp " + bot + " 0.5 70 0.5");
    for (const slot of ["head", "chest", "legs", "feet"])
      await r.command(
        "item replace entity " + bot + " armor." + slot + " with air",
      );
    await r.command("clear " + bot + " bread 4");
    await r.command("fill 9 87 -17 17 90 -15 air");
    if (step) await r.command("setblock 10 86 -16 air");
    await delay(550);
  }
}

export async function digContactTrial(
  species: "husk" | "creeper",
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const position = { x: 17, y: 71, z: -16 };
  const action = { kind: "dig", position } as const;
  const stop = new AbortController();
  await r.command("tp " + bot + " 15.5 70 -15.5");
  await r.command("setblock 17 71 -16 stone");
  try {
    await delay(600);
    const watchDig = {
      accept: digContact(await body.observe()),
      interrupt: () => {
        stop.abort();
      },
    };
    const pending = body.execute(action, stop.signal, false, { watchDig });
    try {
      await delay(350);
      await expectRconSuccess(
        r,
        `summon ${species} 10.5 70 -15.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["blast_dig"]}`,
      );
      const result = await pending;
      if (
        !stop.signal.aborted ||
        result.status !== "interrupted" ||
        result.recoveryRequired ||
        client.survey.block(position) !== "stone" ||
        !visibleThreats(await body.observe(), owner).some(
          (m) => m.name === species && m.distance <= 6,
        )
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint(species + "-dig-interrupted");
    } finally {
      stop.abort();
      await pending;
      await r.command("kill @e[tag=blast_dig]");
    }
    await delay(1100);
    if (
      (await body.execute(action, undefined, false, { watchDig })).status !==
        "successful" ||
      client.survey.block(position) !== "air"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(species + "-dig-resumed");
    return true;
  } finally {
    await r.command("setblock 17 71 -16 air");
    // Keep the mined drop out of the subsequent recovery trial.
    await r.command("kill @e[type=item,x=17,y=70,z=-16,distance=..4]");
  }
}

// Hold the same enemy still across both walks. Only the line of sight
// changes after the escape. The ore approach and retry are scripted.
export async function armoredOreTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const ore = { x: 21, y: 208, z: -16 };
  const approach = {
    kind: "move_to",
    position: { x: ore.x - 1.5, y: ore.y, z: ore.z + 0.5 },
    range: 0.5,
  } as const;
  const gap = (p: { x: number; z: number }) =>
    Math.hypot(p.x - 18.5, p.z + 13.5);
  const walk = async (view: Awaited<ReturnType<PlayerBody["observe"]>>) => {
    const stop = new AbortController();
    let seen: number | undefined;
    let distance = Infinity;
    const result = await body.execute(approach, stop.signal, false, {
      travelContact: travelContact(view, owner),
      onTravelThreat: (id) => {
        seen = id;
        distance = gap(client.survey.context().position);
        stop.abort();
      },
    });
    return { result, seen, distance };
  };
  try {
    await r.command("clear " + bot);
    await r.command("fill -8 207 -17 24 211 -13 stone");
    await r.command("fill -7 208 -16 23 210 -14 air");
    await r.command("setblock 21 208 -16 iron_ore");
    await r.command("tp " + bot + " 10.5 208 -15.5 -90 0");
    for (const [slot, item] of Object.entries({
      "armor.head": "iron_helmet",
      "armor.chest": "iron_chestplate",
      "armor.legs": "iron_leggings",
      "armor.feet": "iron_boots",
      "weapon.mainhand": "iron_pickaxe",
    }))
      await r.command(`item replace entity ${bot} ${slot} with ${item}`);
    await r.command("give " + bot + " iron_sword");
    await expectRconSuccess(
      r,
      'summon husk 18.5 208 -13.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["armored_ore"]}',
    );
    await delay(800);
    const start = await body.observe();
    const [mob, other] = visibleThreats(start, owner);
    if (
      !body.worksite ||
      mob?.name !== "husk" ||
      other ||
      mob.distance < 6 ||
      mob.distance > 9 ||
      start.self.equipment.hand?.name !== "iron_pickaxe" ||
      client.survey.wornArmor().length !== 4 ||
      (await readInventoryCount(r, bot, "iron_sword", "#sword", "fixture")) !==
        1
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("armored-ore-visible");
    const first = await walk(start);
    checkpoint(`armored-ore-walk-${first.result.status}`);
    const contact = await body.observe();
    const [near] = visibleThreats(contact, owner);
    if (
      first.result.status !== "interrupted" ||
      first.result.recoveryRequired ||
      first.seen !== mob.id ||
      first.distance > 3.5 ||
      near?.id !== mob.id ||
      client.survey.block(ore) !== "iron_ore"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint(`armored-ore-contact-${Math.round(first.distance * 10)}`);
    const exit = escapeRoute(
      contact,
      body.worksite(),
      [near.position],
      (p) => p.x >= -6 && p.x <= 23 && p.y === 208,
    );
    if (
      exit?.kind !== "move_to" ||
      (await body.execute(exit)).status !== "successful" ||
      (await readServerPosition(r, bot)).x > 13
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("armored-ore-escaped");
    await r.command("fill 14 208 -15 23 210 -15 stone");
    await delay(400);
    const retry = await walk(await body.observe());
    const arrived = await body.observe();
    if (
      retry.result.status !== "successful" ||
      retry.seen !== undefined ||
      gap(await readServerPosition(r, bot)) > 3.5 ||
      visibleThreats(arrived, owner).some((m) => m.id === mob.id)
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("armored-ore-screened");
    const stop = new AbortController();
    const dug = await body.execute(
      { kind: "dig", position: ore },
      stop.signal,
      false,
      {
        watchDig: {
          accept: digContact(arrived),
          interrupt: () => stop.abort(),
        },
      },
    );
    await r.command("scoreboard players set #oreSafe fixture 0");
    await r.command(
      `execute if entity @e[tag=armored_ore] if block 21 208 -16 air if items entity ${bot} weapon.mainhand iron_pickaxe[damage=1] run scoreboard players set #oreSafe fixture 1`,
    );
    if (
      dug.status !== "successful" ||
      (await readScore(r, "#oreSafe", "fixture")) !== 1
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("armored-ore-mined");
    return true;
  } finally {
    await r.command("kill @e[tag=armored_ore]");
    await r.command("kill @e[type=item,x=21,y=208,z=-16,distance=..4]");
  }
}

export async function travelBlastTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const stop = new AbortController();
  try {
    await r.command("tp " + bot + " 15.5 70 -15.5");
    await r.command(
      "item replace entity " + bot + " armor.chest with iron_chestplate",
    );
    await r.command(
      "item replace entity " + bot + " armor.legs with iron_leggings",
    );
    await r.command("give " + bot + " iron_sword");
    await delay(650);
    const watch = travelContact(await body.observe(), owner);
    if (watch(-1, "zombie")) throw new SmokeError("WORLD_FIXTURE_FAILED");
    let seen: number | undefined;
    checkpoint("blast-walk");
    const walking = body.execute(
      { kind: "move_to", position: { x: 31.5, y: 70, z: -15.5 }, range: 0.6 },
      stop.signal,
      false,
      {
        travelContact: watch,
        onTravelThreat: (id) => {
          seen = id;
          stop.abort();
        },
      },
    );
    try {
      for (let i = 0; i < 60 && client.survey.context().position.x < 17; i++)
        await delay(50);
      const x = client.survey.context().position.x;
      if (x < 17 || x >= 22) throw new SmokeError("MOVE_NOT_CONFIRMED");
      checkpoint("blast-enter");
      await expectRconSuccess(
        r,
        'summon creeper 25.5 70 -15.5 {NoAI:1b,PersistenceRequired:1b,Tags:["blast_travel"]}',
      );
      const result = await walking;
      const fresh = await body.observe();
      if (
        result.status !== "interrupted" ||
        !visibleThreats(fresh, owner).some(
          (m) => m.id === seen && m.name === "creeper" && m.distance <= 10,
        ) ||
        fresh.self.position.x >= 25.5
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("blast-interrupted");
    } finally {
      stop.abort();
      await walking;
    }
    return true;
  } finally {
    await r.command("kill @e[tag=blast_travel]");
    for (const item of ["iron_sword", "iron_chestplate", "iron_leggings"])
      await r.command("clear " + bot + " " + item + " 1");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await delay(650);
  }
}

export async function cornerContactTrial(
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
    await r.command("clear " + bot);
    await r.command("fill 14 84 -17 19 87 -15 stone");
    await r.command("fill 15 85 -16 18 86 -16 air");
    await r.command("tp " + bot + " 15.5 85 -15.5");
    await expectRconSuccess(
      r,
      'summon husk 17.5 85 -15.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["corner_fixture"]}',
    );
    await delay(800);
    if (client.survey.wornArmor().length)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("corner-unarmored");
    if (
      !visibleThreats(await body.observe(), owner).some(
        (m) => m.name === "husk" && m.distance < 2.95,
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("corner-contact");
    const from = new Date().toISOString();
    await runtime.start();
    for (let i = 0; i < 35; i++) {
      await delay(150);
      const actions = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 10,
      }).records;
      if (
        !actions.some(
          (a) => a.operation.kind === "attack" && a.status === "successful",
        )
      )
        continue;
      await r.command(
        "execute store result score #corner fixture run data get entity @e[tag=corner_fixture,limit=1] Health",
      );
      const hp = await readScore(r, "#corner", "fixture");
      if (
        hp <= 0 ||
        hp >= 20 ||
        client.survey.context().health <= 0 ||
        actions.some(
          (a) => a.operation.kind === "move_to" || a.operation.kind === "dig",
        )
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("corner-defended");
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=corner_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 14 84 -17 19 87 -15 air");
    await delay(600);
  }
}

// The stationary creeper and the husk share the first move. Only the
// creeper needs the full open leg before turning back toward the ore.
export function blastExitConfirmed(second: Point, server: Point) {
  const gap = (p: Point) => Math.hypot(p.x - 10.5, p.z + 15.5);
  return (
    gap(second) >= 19 &&
    gap(server) >= 19 &&
    Math.hypot(server.x - second.x, server.y - second.y, server.z - second.z) <=
      3
  );
}

export function returnedAfterBlast(exit: Point, current: Point, home: Point) {
  const distance = (p: Point) => Math.hypot(p.x - home.x, p.z - home.z);
  return (
    Math.hypot(current.x - 10.5, current.z + 15.5) > 8 &&
    distance(current) < distance(exit) - 1
  );
}

export function contactStage(
  contacts: readonly { before: number; after: number; toOrigin: number }[],
  stationary: boolean,
) {
  if (!contacts.length) return "contact-record-missing";
  if (
    !contacts.some(
      ({ before, after, toOrigin }) =>
        after > before &&
        (stationary ? Math.abs(toOrigin - before) < 0.1 : toOrigin < before),
    )
  )
    return "contact-distance-mismatch";
  return stationary ? "stationary-contact" : "moving-contact";
}

// Enabling AI also enables idle wandering. Wait for the same husk
// to advance toward the player before timing the player's response.
export function pursuitStarted(origin: Point, initial: Point, current: Point) {
  const gap = (p: Point) =>
    Math.hypot(origin.x - p.x, origin.y - p.y, origin.z - p.z);
  return current.x > initial.x && gap(current) < gap(initial) - 0.05;
}

// Recreate closing speed by relocating only the same live husk after
// each verified escape. The player always moves under runtime control.
export async function counterPursuitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  light = false,
) {
  const health = light ? 8 : 12;
  const sword = light ? "wooden_sword" : "iron_sword";
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const target = "@e[tag=repeat_fixture,limit=1]";
  const bread = () => readInventoryCount(r, bot, "bread", "#loaves", "fixture");
  const food = async () => {
    await r.command(
      `execute store result score #fed fixture run data get entity ${bot} foodLevel`,
    );
    return readScore(r, "#fed", "fixture");
  };
  try {
    for (const cmd of [
      "fill -26 230 -26 26 230 26 stone",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      "effect give " + bot + " hunger 2 180 true",
      "scoreboard objectives add counterDeath deathCount",
      "scoreboard objectives add counterKill minecraft.killed:minecraft.husk",
      "scoreboard players set " + bot + " counterDeath 0",
      "scoreboard players set " + bot + " counterKill 0",
    ])
      await r.command(cmd);
    await delay(2500);
    for (const cmd of [
      `damage ${bot} ${20 - health} minecraft:generic`,
      `item replace entity ${bot} armor.head with iron_helmet`,
      ...(light
        ? []
        : [
            `item replace entity ${bot} armor.chest with iron_chestplate`,
            `item replace entity ${bot} armor.legs with iron_leggings`,
          ]),
      `item replace entity ${bot} armor.feet with iron_boots`,
      `item replace entity ${bot} weapon.mainhand with ${sword}`,
      "give " + bot + " bread 5",
      'summon husk -2.0 231 0.5 {Health:2f,NoAI:1b,IsBaby:0b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["repeat_fixture"]}',
    ])
      await r.command(cmd);
    await delay(650);
    const start = await body.observe();
    const [mob, other] = visibleThreats(start, owner);
    const hungry = await food();
    if (light) {
      await r.command(
        `execute store result score #husk fixture run data get entity ${target} Health`,
      );
      if ((await readScore(r, "#husk", "fixture")) !== 2)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    const armor = client.survey.wornArmor();
    if (
      mob?.name !== "husk" ||
      other ||
      Math.abs(mob.distance - 2.5) > 0.2 ||
      start.self.health !== health ||
      start.self.food !== hungry ||
      hungry <= 6 ||
      hungry >= 18 ||
      start.self.equipment.hand?.name !== sword ||
      (light
        ? hungry !== 16 || armor.join() !== "iron_helmet,iron_boots"
        : armor.length !== 4) ||
      (await bread()) !== 5
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const live = body.trackContact?.(mob.id);
    if (!live || !body.worksite) throw new SmokeError("WORLD_FIXTURE_FAILED");
    let origin = await readServerPosition(r, target);
    const from = new Date().toISOString();
    let returns = 0;
    checkpoint(`counter-start-hp${health}-food${hungry}`);
    await runtime.start();
    for (let i = 0; i < 450; i++) {
      await delay(40);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 40,
      }).records;
      const moves = ops.filter(
        (a) =>
          a.operation.kind === "move_to" &&
          a.status === "successful" &&
          a.purpose === "包囲・復活地点の危険から離脱",
      );
      const hit = ops.findIndex((a) => a.operation.kind === "attack");
      if (hit < 0 && moves.length > returns) {
        if (returns >= 2 || moves.length !== returns + 1 || !live())
          throw new SmokeError("JOURNEY_INCOMPLETE");
        const at = await readServerPosition(r, bot);
        const gap = Math.hypot(at.x - origin.x, at.z - origin.z);
        if (gap < 5 || !moves[returns]?.bodyEvidence.sameLife)
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        await expectRconSuccess(
          r,
          `execute at ${bot} run tp ${target} ~-2.5 ~ ~`,
        );
        origin = await readServerPosition(r, target);
        let view = await body.observe();
        for (let j = 0; j < 10; j++) {
          if ((visibleThreats(view, owner)[0]?.distance ?? Infinity) <= 2.95)
            break;
          await delay(15);
          view = await body.observe();
        }
        const [near, extra] = visibleThreats(view, owner);
        const exit =
          near &&
          escapeRoute(view, body.worksite(), [near.position], (position) =>
            room.permits(
              { kind: "move_to", position, range: 0.5 },
              view.dimension,
            ),
          );
        if (
          !live() ||
          near?.id !== mob.id ||
          extra ||
          Math.abs(near.distance - 2.5) > 0.3 ||
          view.self.health !== health ||
          exit?.kind !== "move_to"
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        returns++;
        if (light)
          checkpoint(
            view.self.equipment.hand?.name === sword
              ? "light-return-sword"
              : "light-return-other",
          );
        checkpoint(
          `counter-leg-${returns}-gap-${gap.toFixed(2)}-return-${near.distance.toFixed(2)}`,
        );
        continue;
      }
      if (hit < 0) continue;
      const strike = ops[hit];
      if (
        returns !== 2 ||
        strike?.operation.kind !== "attack" ||
        strike.operation.entityId !== mob.id ||
        strike.status !== "successful" ||
        !strike.bodyEvidence.sameLife
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const meal = ops
        .slice(hit + 1)
        .find(
          (a) => a.operation.kind === "consume" && a.status === "successful",
        );
      if (!meal) continue;
      if (light) {
        if (
          ops.filter((a) => a.operation.kind === "attack").length !== 1 ||
          (await readInventoryCount(
            r,
            bot,
            "wooden_sword[damage=1]",
            "#push",
            "fixture",
          )) !== 1
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("light-meal-one-strike");
      }
      const kills = await readScore(r, bot, "counterKill");
      const deaths = await readScore(r, bot, "counterDeath");
      const fed = await food();
      checkpoint(`counter-kills-${kills}-deaths-${deaths}-fed-${fed}`);
      return (
        kills === 1 &&
        deaths === 0 &&
        meal.bodyEvidence.sameLife === true &&
        fed > hungry &&
        (await bread()) === 4
      );
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=repeat_fixture]");
    await r.command("scoreboard objectives remove counterDeath");
    await r.command("scoreboard objectives remove counterKill");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -26 230 -26 26 230 26 air");
  }
}

export async function chaseTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  single: boolean | "shield" = false,
  species: "husk" | "creeper" = "husk",
  pursuit = false,
  counter: boolean | "repeat" | "distant" = false,
) {
  const distant = counter === "distant";
  const repeat = counter === "repeat" || distant;
  const shieldOnly = single === "shield";
  const blastExit = single === true && species === "creeper";
  // The longer escape passes behind the ridge. Put the one test block on
  // the home-facing rim so the ridge cannot hide it after the return.
  const ore = blastExit ? { x: 11, y: 71, z: 0 } : { x: 18, y: 70, z: -6 };
  const oreSite = [ore.x, ore.y, ore.z].join(" ");
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: -2, y: 70, z: 3 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      losses: [
        {
          dimension: client.survey.context().dimension,
          site: { x: 8, y: 70, z: -16 },
          at: Date.now() - 30000,
          failed: false,
          carried:
            pursuit && !counter
              ? ["raw_iron", "iron_chestplate"]
              : ["raw_iron"],
        },
      ],
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    await r.command(single ? "time set 4000" : "time set 12700");
    await r.command("tp " + bot + " 15.5 70 -15.5");
    if (blastExit) {
      // The body receives loose items through walls and below the yard.
      // Match its initial observation sphere. It also covers the 24-block
      // supply search at home and at the far end of this escape.
      // Clear only this isolated fixture, before spawning the threat.
      const oldDrops = "@e[type=item,x=15.5,y=70,z=-15.5,distance=..64]";
      await r.command("kill " + oldDrops);
      await r.command("scoreboard players set #debris fixture 0");
      await r.command(
        "execute if entity " +
          oldDrops +
          " run scoreboard players set #debris fixture 1",
      );
      if ((await readScore(r, "#debris", "fixture")) !== 0)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("blast-yard-clear");
    }
    if (single) {
      // Isolate the ore choice from the separate yard repair fixtures.
      await r.command("fill 4 69 1 6 69 3 grass_block");
      await r.command("fill 7 69 -3 8 69 -3 grass_block");
      await r.command("fill 8 70 -12 18 72 -12 stone");
      await r.command("setblock " + oreSite + " iron_ore");
      await r.command("give " + bot + " stone_pickaxe");
      if (await readInventoryCount(r, bot, "raw_iron", "#ore", "fixture"))
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    if (shieldOnly) {
      await r.command(
        "item replace entity " + bot + " weapon.offhand with shield",
      );
      await r.command("give " + bot + " iron_sword");
    }
    // Only the moving pursuit starts with a reclaimed stack. The stationary
    // controls must still reach new ore after they escape without cargo.
    if (pursuit && !counter) await r.command("give " + bot + " raw_iron 1");
    for (const z of single ? [-15.5] : [-16.5, -14.5])
      await expectRconSuccess(
        r,
        `summon ${species} ${pursuit ? 11.75 : 10.5} 70 ${z} {NoAI:1b,PersistenceRequired:1b,Tags:["chase_fixture"]}`,
      );
    // Keep the second melee mob in sight across the eastward escape.
    // Only the tagged pursuer is moved back into striking range.
    if (distant) {
      await r.command("scoreboard objectives add counterDeath deathCount");
      await r.command("scoreboard players set " + bot + " counterDeath 0");
      await expectRconSuccess(
        r,
        'summon husk 11.5 70 -23.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["distant_fixture"]}',
      );
    }
    await delay(800);
    if (
      client.survey.live().entities.filter((e) => e.name === species).length <
      (single ? 1 : 2)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // The blind iron return would run straight through the pursuit.
    const exposed = await body.observe();
    if (blastExit && exposed.perception.nearbyDroppedItems?.entities.length)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const [pursuer, bystander, third] = distant
      ? visibleThreats(exposed, owner)
      : [];
    if (
      distant &&
      (pursuer?.name !== "husk" ||
        Math.abs(pursuer.distance - 3.75) > 0.3 ||
        bystander?.name !== "husk" ||
        Math.abs(bystander.position.x - 11.5) > 0.1 ||
        Math.abs(bystander.position.z + 23.5) > 0.1 ||
        bystander.distance < 8 ||
        third)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (
      shieldOnly &&
      (exposed.self.equipment["off-hand"]?.name !== "shield" ||
        client.survey.wornArmor().length ||
        !client.survey.context().stock.iron_sword ||
        !exposed.perception.nearbyHostiles?.entities.some(
          (e) => e.name === "husk" && e.distance <= 6,
        ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (
      !room.contestedPickup(exposed, { x: 8, y: 70, z: -16 }) ||
      room
        .provision(exposed, () => false, "preview")
        ?.phase.includes("失った原石")
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const from = new Date().toISOString();
    if (pursuit) {
      if (!counter) {
        const target = "@e[tag=chase_fixture,limit=1]";
        const initial = await readServerPosition(r, target);
        await expectRconSuccess(
          r,
          "data merge entity " + target + " {NoAI:0b}",
        );
        let approaching = false;
        for (let j = 0; j < 80; j++) {
          await delay(50);
          if (
            pursuitStarted(
              exposed.self.position,
              initial,
              await readServerPosition(r, target),
            )
          ) {
            approaching = true;
            break;
          }
        }
        if (!approaching) {
          checkpoint("pursuit-not-started");
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        }
        checkpoint("pursuit-started");
      }
      checkpoint("pursuit-enabled");
      if (counter) {
        // Keep the pursuer in reach after a hit without moving it again.
        if (repeat)
          await expectRconSuccess(
            r,
            "attribute @e[tag=chase_fixture,limit=1] minecraft:knockback_resistance base set 1",
          );
        // Reset health only after the independent lava survival check.
        await r.command("effect give " + bot + " instant_health 1 4 true");
        await r.command(
          "item replace entity " + bot + " armor.chest with iron_chestplate",
        );
        await r.command(
          "item replace entity " + bot + " armor.legs with iron_leggings",
        );
        await r.command("give " + bot + " iron_sword");
        await delay(350);
      }
    }
    await runtime.start();
    if (counter) {
      await expectRconSuccess(
        r,
        "damage " +
          bot +
          " 2 minecraft:mob_attack by @e[tag=chase_fixture,limit=1]",
      );
      checkpoint("pursuer-hit");
    }
    let returned = false;
    let seenTogether = false;
    let pairChecks = 0;
    let firstHitHealth: number | undefined;
    for (let i = 0; i < (counter ? 400 : 80); i++) {
      // Reintroduce the same contact before the next escape observation.
      await delay(counter ? 40 : 250);
      const moves = store
        .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 40 })
        .records.filter(
          (a) =>
            a.operation.kind === "move_to" &&
            a.status === "successful" &&
            (!counter || a.purpose === "包囲・復活地点の危険から離脱"),
        )
        .map((a) => a.bodyEvidence.after.position);
      if (
        process.env.COMPANION_SMOKE_PROGRESS === "1" &&
        (i % 8 === 0 || moves.length >= 2)
      )
        process.stdout.write("chase " + JSON.stringify(moves) + "\n");
      if (counter) {
        if (i % 40 === 0 && process.env.COMPANION_SMOKE_PROGRESS === "1") {
          const obs = await body.observe();
          const ops = store.readOutcomeHistory({
            from,
            to: new Date().toISOString(),
            limit: 5,
          }).records;
          process.stdout.write(
            "counter-state " +
              [
                obs.self.health,
                obs.self.equipment.hand?.name,
                obs.perception.nearbyHostiles?.entities.find(
                  (e) => e.name === "husk",
                )?.distance,
                ...ops.map((a) => a.operation.kind + "-" + a.status),
              ].join(" ") +
              "\n",
          );
        }
        if (!moves.length) continue;
        if (!returned) {
          await r.command(
            "execute at " +
              bot +
              " run tp @e[tag=chase_fixture,limit=1] ~-2 ~ ~",
          );
          checkpoint("armored-return");
          returned = true;
          continue;
        }
        if (distant && !seenTogether) {
          const [near, far, extra] = visibleThreats(
            await body.observe(),
            owner,
          );
          if (!near || near.distance > 2.95) {
            if (++pairChecks < 12) continue;
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          }
          if (
            near.id !== pursuer?.id ||
            !far ||
            far.id !== bystander?.id ||
            far.distance < 8 ||
            extra
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          seenTogether = true;
          checkpoint(
            `counter-pair-${near.distance.toFixed(2)}-${far.distance.toFixed(2)}`,
          );
        }
        const hits = store
          .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 40 })
          .records.filter(
            (a) => a.operation.kind === "attack" && a.status === "successful",
          );
        if (!hits.length) continue;
        if (repeat && moves.length > 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (firstHitHealth !== undefined && hits.length < 2) continue;
        await r.command(
          "execute store result score #hurt fixture run data get entity @e[tag=chase_fixture,limit=1] Health",
        );
        const hp = await readScore(r, "#hurt", "fixture");
        if (hp <= 0 || hp >= 20 || client.survey.context().health <= 0)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (repeat) {
          if (process.env.COMPANION_SMOKE_PROGRESS === "1")
            process.stdout.write("counter-health " + String(hp) + "\n");
          if (firstHitHealth === undefined) {
            firstHitHealth = hp;
            continue;
          }
          if (
            hp >= firstHitHealth ||
            hits.some((h) => !h.bodyEvidence.sameLife)
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          if (distant) {
            await r.command(
              "execute store result score #farHp fixture run data get entity @e[tag=distant_fixture,limit=1] Health 10",
            );
            const farHp = await readScore(r, "#farHp", "fixture");
            const deaths = await readScore(r, bot, "counterDeath");
            checkpoint(
              `counter-distant-${firstHitHealth}-${hp}-far-${farHp}-deaths-${deaths}`,
            );
            if (
              deaths !== 0 ||
              farHp !== 200 ||
              hits.some(
                (h) =>
                  h.operation.kind !== "attack" ||
                  h.operation.entityId !== pursuer?.id,
              )
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
          }
          checkpoint("armored-repeat");
        }
        checkpoint("armored-counter");
        return true;
      }
      const [a, b] = moves;
      if (!a || !b) continue;
      if (shieldOnly || pursuit) {
        const record = z.object({
          outcome: z.object({
            operation: z.object({ kind: z.literal("move_to") }),
            status: z.literal("successful"),
          }),
          melee: z.object({
            species: z.literal("husk"),
            armor: z.literal(0),
            before: z.number().positive().max(6),
            after: z.number(),
            toOrigin: z.number(),
          }),
        });
        const contacts = store.recall("move_to", 8).flatMap(({ metadata }) => {
          const contact = record.safeParse(metadata);
          return contact.success ? [contact.data.melee] : [];
        });
        if (process.env.COMPANION_SMOKE_PROGRESS === "1") {
          const enemy = client.survey
            .live()
            .entities.find((e) => e.name === "husk");
          for (const { before, after, toOrigin } of contacts)
            checkpoint(
              [
                "contact-range",
                before,
                after,
                toOrigin,
                enemy?.x.toFixed(2) ?? "absent",
              ].join("-"),
            );
        }
        const stage = contactStage(contacts, shieldOnly);
        checkpoint(stage);
        if (stage !== (shieldOnly ? "stationary-contact" : "moving-contact"))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      const distance = (p: Point) => Math.hypot(p.x - home.x, p.z - home.z);
      const gap = (p: Point) =>
        Math.min(
          ...(single ? [-15.5] : [-14.5, -16.5]).map((z) =>
            Math.hypot(p.x - 10.5, p.z - z),
          ),
        );
      if (pursuit) {
        const tracked = client.survey
          .live()
          .entities.find((e) => e.name === "husk");
        const mismatch = (stage: string): never => {
          checkpoint(stage);
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        };
        if (!tracked) return mismatch("pursuit-missing");
        if (tracked.x <= 11.75) mismatch("pursuit-no-advance");
        if (a.x < 20) mismatch("pursuit-first-leg-short");
        if (client.survey.context().health <= 0) mismatch("pursuit-defeated");
        const remainingGap = Math.hypot(b.x - tracked.x, b.z - tracked.z);
        checkpoint("pursuit-gap-" + remainingGap.toFixed(2));
        if (remainingGap < 7) mismatch("pursuit-too-close");
        checkpoint("pursuit-cleared");
        // Stop the loop to compare the same drop before and after the
        // pursuit window, with no other work changing the inventory.
        await runtime.shutdown();
        await r.command("kill @e[tag=chase_fixture]");
        // The ledge comparison requires a single drop. Remove incidental
        // loot from this chase and previous trials before placing the sword.
        await delay(1200);
        await r.command("kill @e[type=item,x=17,y=70,z=-10,distance=..22]");
        // Inside the eight-block loss radius, on the near side of the wall.
        await expectRconSuccess(
          r,
          'summon item 13.5 70 -10.5 {Tags:["return_sword"],Item:{id:"minecraft:iron_sword",count:1},Motion:[0.0d,0.0d,0.0d]}',
        );
        // The dying mob remains tracked briefly after the kill.
        for (let i = 0; i < 24; i++) {
          await delay(100);
          const seen = (await body.observe()).perception;
          if (
            seen.nearbyDroppedItems?.entities.some(
              (e) => e.droppedItem?.name === "iron_sword",
            ) &&
            !seen.nearbyHostiles?.entities.some((e) => e.name === "husk")
          )
            break;
        }
        const clear = await body.observe();
        const sword = clear.perception.nearbyDroppedItems?.entities.find(
          (e) => e.droppedItem?.name === "iron_sword",
        );
        checkpoint(sword ? "sword-seen" : "sword-missing");
        if (
          !sword ||
          clear.perception.nearbyHostiles?.entities.some(
            (e) => e.name === "husk",
          )
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const withdrawn = room.provision(clear, () => false, "preview");
        if (
          !room.contestedPickup(clear, sword.position) ||
          !withdrawn?.retreat ||
          withdrawn.op?.kind !== "move_to" ||
          distance(withdrawn.op.position) >= distance(clear.self.position)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-hold");
        // Only the worn piece matches the recorded loss after this swap.
        await r.command("clear " + bot + " raw_iron 1");
        await r.command(
          "item replace entity " + bot + " armor.chest with iron_chestplate",
        );
        await delay(350);
        const armored = await body.observe();
        const holding = room.provision(armored, () => false, "preview");
        if (
          client.survey.context().stock.raw_iron ||
          client.survey.context().stock.iron_chestplate ||
          !client.survey.wornArmor().includes("iron_chestplate") ||
          !holding?.retreat ||
          holding.op?.kind !== "move_to" ||
          distance(holding.op.position) >= distance(armored.self.position)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-worn-armor");
        await delay(6600);
        const back = armored.self.position;
        await r.command("setblock 17 83 -10 stone");
        await r.command("tp " + bot + " 17.5 84 -9.5");
        await delay(450);
        const ledge = await body.observe();
        const below = ledge.perception.nearbyDroppedItems?.entities.find(
          (e) => e.id === sword.id,
        );
        if (
          !below ||
          ledge.self.position.y - below.position.y < 13 ||
          !room.contestedPickup(ledge, below.position) ||
          room.provision(ledge, () => false, "preview")?.op?.kind ===
            "collect_item"
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-ledge");
        await r.command(`tp ${bot} ${back.x} ${back.y} ${back.z}`);
        await r.command("setblock 17 83 -10 air");
        await delay(450);
        const level = await body.observe();
        // Reuse the actual encounter and two views of the same sword.
        // A separate store keeps the ore-free case independent of the
        // original loss and its in-memory pursuit timer.
        const supplies = CompanionStore.open(":memory:", {
          ownerUsername: owner,
        });
        try {
          const lost = roomSchema.parse(store.readRoom()).losses[0];
          if (!lost) throw new SmokeError("SERVER_READBACK_MISMATCH");
          supplies.writeRoom(
            roomSchema.parse({
              losses: [
                {
                  dimension: lost.dimension,
                  at: lost.at,
                  site: lost.site,
                  failed: false,
                  carried: ["bread", "iron_sword"],
                },
              ],
            }),
          );
          makeRoom(client, supplies).noteContestedLoss(exposed);
          const restored = makeRoom(client, supplies);
          if (
            !restored.contestedPickup(ledge, below.position) ||
            restored.contestedPickup(level, below.position)
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint("pursuit-supplies");
        } finally {
          supplies.close();
        }
        const next = room.provision(level, () => false, "selection");
        checkpoint("pursuit-next-" + (next?.op?.kind ?? "idle"));
        if (next?.op?.kind !== "collect_item" || next.op.entityId !== sword.id)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await room.supply(
          next,
          async (op) => {
            if ((await body.execute(op)).status !== "successful")
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            return body.observe();
          },
          () => true,
        );
        if (
          (await readInventoryCount(
            r,
            bot,
            "iron_sword",
            "#sword",
            "fixture",
          )) !== 1
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("pursuit-recovered");
        // Simulate the loss event only after the original recovery checks.
        const sampled = makeRoom(client, store);
        sampled.sample();
        sampled.life("死亡", true);
        if (
          !roomSchema
            .parse(store.readRoom())
            .losses[0]?.carried?.includes("iron_chestplate")
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        return true;
      }
      if (a.x < 21 || gap(a) < 10 || gap(b) <= gap(a))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (blastExit) {
        if (!blastExitConfirmed(b, await readServerPosition(r, bot)))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("blast-clear");
      } else {
        if (distance(b) >= distance(a) - 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await r.command("scoreboard players set #turn fixture 0");
        await r.command(
          "execute positioned 22.5 70 -8.5 if entity @a[name=" +
            bot +
            ",distance=..3] run scoreboard players set #turn fixture 1",
        );
        if ((await readScore(r, "#turn", "fixture")) !== 1)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      if (single) {
        checkpoint("chase-resume-" + species);
        for (let j = 0; j < 84; j++) {
          await delay(250);
          if (!client.survey.context().stock.raw_iron) continue;
          const history = store.readOutcomeHistory({
            from,
            to: new Date().toISOString(),
            limit: 40,
          }).records;
          const cut = history.findIndex(
            ({ operation, status }) =>
              operation.kind === "dig" &&
              key(operation.position) === key(ore) &&
              status === "successful",
          );
          if (
            cut < 0 ||
            history
              .slice(0, cut)
              .filter(
                (x) =>
                  x.operation.kind === "move_to" && x.status === "successful",
              ).length < 2 ||
            client.survey.context().health <= 0 ||
            client.survey.block(ore) !== "air" ||
            (await readInventoryCount(
              r,
              bot,
              "raw_iron",
              "#ore",
              "fixture",
            )) !== 1
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          if (
            shieldOnly &&
            client.survey.context().health < (exposed.self.health ?? 20)
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          if (blastExit) {
            if (!returnedAfterBlast(b, await readServerPosition(r, bot), home))
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("blast-return");
          }
          checkpoint(shieldOnly ? "shield-miner-ore" : "chase-ore-" + species);
          return true;
        }
        if (blastExit) {
          if (process.env.COMPANION_SMOKE_PROGRESS === "1") {
            const c = client.survey.context();
            const { records } = store.readOutcomeHistory({
              from,
              to: new Date().toISOString(),
              limit: 12,
            });
            // Only the synthetic fixture and typed action results. Never
            // include memory text, player names or the raw server reply.
            console.log(
              "blast timeout",
              JSON.stringify([
                c.health,
                c.food,
                c.stock.stone_pickaxe ?? 0,
                client.survey.ironSites().some((p) => key(p) === key(ore)),
                records.map(({ operation: op, status, bodyEvidence }) => [
                  op.kind,
                  status,
                  op.kind === "move_to" || op.kind === "dig"
                    ? [op.position.x, op.position.y, op.position.z].map(
                        Math.round,
                      )
                    : op.kind === "collect_item"
                      ? [
                          exposed.perception.nearbyDroppedItems?.entities.find(
                            (e) => e.id === op.entityId,
                          )?.droppedItem?.name ?? null,
                          bodyEvidence.reasonCode,
                          bodyEvidence.after.position?.x,
                          bodyEvidence.after.position?.z,
                        ]
                      : [],
                ]),
                Object.entries(c.stock)
                  .filter(([, count]) => count > 0)
                  .slice(0, 12),
              ]),
            );
          }
          checkpoint(
            client.survey.block(ore) === "iron_ore"
              ? "blast-ore-remaining"
              : "blast-ore-changed",
          );
        }
        throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
      }
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    if (single) {
      await r.command("fill 8 70 -12 18 72 -12 air");
      await r.command("setblock " + oreSite + " air");
      await r.command("fill 4 69 1 6 69 3 air");
      await r.command("fill 7 69 -3 8 69 -3 air");
      await r.command("clear " + bot + " stone_pickaxe 1");
      await r.command("clear " + bot + " raw_iron 1");
    }
    if (shieldOnly) {
      await r.command("clear " + bot + " shield 1");
      await r.command("clear " + bot + " iron_sword 1");
    }
    if (counter) {
      await r.command("clear " + bot + " iron_chestplate 1");
      await r.command("clear " + bot + " iron_leggings 1");
    }
    if (pursuit) {
      if (!counter) await r.command("clear " + bot + " iron_chestplate 1");
      await r.command("kill @e[tag=return_sword]");
      await r.command("clear " + bot + " iron_sword 1");
    }
    await r.command("kill @e[tag=chase_fixture]");
    if (distant) {
      await r.command("kill @e[tag=distant_fixture]");
      await r.command("scoreboard objectives remove counterDeath");
    }
    await r.command("kill @e[type=item,x=8,y=68,z=-20,dx=6,dy=5,dz=9]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await delay(800);
  }
}
