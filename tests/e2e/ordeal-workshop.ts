import { move } from "../../src/control/planning.js";
import { randomUUID } from "node:crypto";
import { visibleThreats } from "../../src/player/field-defense.js";
import type { Execute } from "../../src/control/room.js";
import {
  initial,
  address,
  record,
  observe,
} from "../../src/control/outcomes.js";
import { cell } from "../../src/control/gallery.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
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

export async function workbenchTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "clear " + bot,
      "fill 1 207 -22 22 207 -17 stone",
      "tp " + bot + " 2.5 208 -19.5 -90 0",
      "give " + bot + " diamond 5",
      "give " + bot + " stick 2",
      "give " + bot + " netherite_boots 5",
      "give " + bot + " saddle 29",
    ])
      await r.command(cmd);
    await delay(800);
    // Reproduce an existing indirect question before the remote workshop
    // becomes available. The second room only gets the saved order.
    const first = makeRoom(client, store);
    await first.command(
      {
        request: randomUUID(),
        dimension: client.survey.context().dimension,
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "剣の製作",
            goal: "",
            priority: 50,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "supply", item: "diamond_sword", count: 1 },
          },
        },
      },
      {
        interrupted: () => undefined,
        stop: async () => false,
        resume: async () => false,
        stopped: () => false,
      },
    );
    const job = first.ready(),
      initialView = await body.observe();
    if (
      !job ||
      initialView.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45)
        .length !== 36
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await first.run(
      job,
      initialView,
      async () => null,
      () => true,
    );
    const saved = roomSchema.parse(store.readRoom());
    const question = saved.messages.find(
      (m) => m.job === job.id && m.topic === "question" && !m.resolved,
    );
    if (!question || !/_(log|planks) が不足/u.test(job.phase))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command("setblock 19 208 -20 crafting_table");
    await r.command("setblock 13 208 -18 chest");
    const survey = client.survey;
    const setupUntil = Date.now() + 4000;
    while (
      survey.block({ x: 19, y: 208, z: -20 }) !== "crafting_table" ||
      survey.block({ x: 13, y: 208, z: -18 }) !== "chest"
    ) {
      if (Date.now() >= setupUntil)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await delay(100);
    }
    checkpoint("bench-waiting");
    const room = makeRoom(client, store);
    const stop = Date.now() + 30000;
    while (Date.now() < stop) {
      room.sample();
      const next = room.ready();
      if (!next) break;
      await room.run(
        next,
        await body.observe(),
        async (op) => {
          if (op.kind === "open_window" && op.target.kind === "block") {
            const p = op.target.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const result = await body.execute(op);
          checkpoint("bench-" + op.kind + "-" + result.status);
          if (result.status !== "successful") return null;
          return body.observe();
        },
        () => true,
      );
      await delay(250);
    }
    const final = roomSchema.parse(store.readRoom());
    await r.command(
      "execute store result score #boots fixture run execute if items block 13 208 -18 container.* netherite_boots",
    );
    if (
      client.survey.context().position.x < 16 ||
      !final.messages.find((m) => m.id === question.id)?.resolved ||
      !final.jobs.some((j) => j.id === job.id && j.status === "done") ||
      (await readScore(r, "#boots", "fixture")) !== 1 ||
      (await readInventoryCount(
        r,
        bot,
        "diamond_sword",
        "#sword",
        "fixture",
      )) !== 1 ||
      (await readInventoryCount(r, bot, "diamond", "#gems", "fixture")) !== 3 ||
      (await readInventoryCount(r, bot, "stick", "#handle", "fixture")) !== 1 ||
      client.survey.context().stock.netherite_boots !== 4 ||
      client.survey.context().stock.saddle !== 29
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("bench-done");
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 1 207 -22 22 208 -17 air");
    await r.command("kill @e[type=item,x=1,y=207,z=-22,dx=22,dy=4,dz=6]");
  }
}

export async function workshopTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  lowerDrop = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const work = { x: -85, y: 53, z: -20 },
    entry = { ...work, x: -86 },
    chest = { ...work, z: -21 },
    crafting_table = { ...work, z: -19 },
    furnace = { ...chest, x: -84 };
  const experience = initial("overworld", Date.now());
  experience.depart = Date.now();
  experience.descended = true;
  store.writeRoom(
    roomSchema.parse({
      experience,
      landmarks: { home: chest, bed: entry, respawn: { ...work, y: 70 } },
      relay: {
        dimension: "overworld",
        work,
        entry,
        chest,
        crafting_table,
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
    }),
  );
  let room = makeRoom(client, store);
  try {
    if (lowerDrop) {
      // The standalone probe has no preceding kiln terrain setup.
      await r.command("forceload add -100 -22 -81 -18");
      await r.command("fill -100 48 -22 -81 56 -18 stone");
    }
    for (const cmd of [
      "clear " + bot,
      "fill -87 52 -22 -82 56 -18 stone",
      "fill -86 53 -21 -84 54 -19 air",
      "setblock -85 53 -21 chest",
      "setblock -85 53 -19 crafting_table",
      "setblock -86 53 -20 torch",
      "tp " + bot + " -84.5 53 -19.5",
      ...[
        "furnace",
        "stone_pickaxe 2",
        "iron_sword",
        "torch 24",
        "bread 12",
        "birch_planks",
        "raw_iron 24",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1000);
    let fired = false;
    for (let i = 0; i < 10; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      checkpoint("workshop-" + (step?.op?.kind ?? "idle"));
      if (!step?.op) throw new SmokeError("WORLD_FIXTURE_FAILED");
      await room.supply(
        step,
        async (op, _phase, _expected, confirmDig) => {
          const p =
            op.kind === "place"
              ? op.position
              : op.kind === "open_window" && op.target.kind === "block"
                ? op.target.position
                : undefined;
          if (p)
            await body.execute({
              kind: "look",
              target: {
                x: p.x + 0.5,
                y: p.y + (op.kind === "place" ? 0 : 0.5),
                z: p.z + 0.5,
              },
            });
          if (
            (
              await body.execute(
                op,
                undefined,
                false,
                confirmDig ? { confirmDig } : undefined,
              )
            ).status !== "successful"
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          return body.observe();
        },
        () => true,
      );
      if (step.op.kind === "place" && step.op.item === "furnace") {
        // Simulate an unloaded station only for the first planning step.
        // Movement, arrival and the subsequent furnace cycle use Paper.
        for (const command of [
          "fill -100 52 -21 -87 55 -19 stone",
          "fill -99 53 -20 -87 54 -20 air",
          "fill -99 55 -20 -87 55 -20 glowstone",
          "tp " + bot + " -97.5 53 -19.5",
          "clear " + bot + " stone_pickaxe",
          "give " + bot + " stick 5",
          "give " + bot + " cobblestone 3",
        ])
          await r.command(command);
        await delay(650);
        const saved = roomSchema.parse(store.readRoom());
        if (!saved.relay || client.survey.block(furnace) !== "furnace")
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        saved.relay.furnace = furnace;
        // Isolate workshop navigation from opportunistic lighting.
        saved.locks.push("place");
        store.writeRoom(saved);
        const unseen = new Proxy(client.survey, {
          get(target, prop): unknown {
            if (prop === "block")
              return (p: Point) =>
                p.x >= -86 && p.x <= -83 ? null : target.block(p);
            const real: unknown = Reflect.get(target, prop, target);
            return typeof real === "function" ? real.bind(target) : real;
          },
        });
        const recheck = makeRoom(client, store, unseen);
        const back = recheck.provision(
          await body.observe(),
          () => false,
          "selection",
        );
        checkpoint(
          "workshop-recheck-" +
            (back?.op?.kind ?? "idle") +
            (back?.op?.kind === "place" ? "-" + back.op.item : ""),
        );
        if (
          back?.op?.kind !== "move_to" ||
          key(cell(back.op.position)) !== key(work) ||
          !back.phase.includes("記憶した炉")
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        if (
          (await body.execute(back.op)).status !== "successful" ||
          key(cell(client.survey.context().position)) !== key(work)
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        await r.command("clear " + bot + " stick");
        await r.command("clear " + bot + " cobblestone");
        await r.command("give " + bot + " stone_pickaxe 2");
        await delay(500);
        saved.locks.pop();
        store.writeRoom(saved);
        room = makeRoom(client, store);
        if (lowerDrop) {
          await r.command("fill -83 50 -20 -83 51 -20 air");
          await r.command("setblock -83 49 -20 stone");
          await r.command(
            'summon item -82.5 50 -19.5 {Tags:["relay_drop"],Item:{id:"minecraft:raw_iron",count:1},Motion:[0.0d,0.0d,0.0d]}',
          );
          await delay(600);
          const items = (await body.observe()).perception.nearbyDroppedItems;
          if (
            !items?.entities.some(
              (d) =>
                d.droppedItem?.name === "raw_iron" &&
                d.distance <= 4 &&
                Math.floor(d.position.y) === 50,
            )
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          checkpoint("relay-drop-below");
        }
        checkpoint("workshop-rechecked");
      }
      const current = client.survey.context();
      if (cell(current.position).y !== work.y)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      const batch = roomSchema.parse(store.readRoom()).smelting;
      if (batch) {
        if (
          batch.ore !== "raw_iron" ||
          batch.position.x !== furnace.x ||
          batch.position.z !== furnace.z
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        fired = true;
        room = makeRoom(client, store);
        await delay(Math.max(0, batch.check - Date.now()) + 900);
      }
      if (
        fired &&
        current.stock.iron_ingot === 1 &&
        current.stock.raw_iron === 23 &&
        cell(current.position).x === -84 &&
        client.survey.block(furnace) === "furnace" &&
        client.survey.block(chest) === "chest" &&
        client.survey.block(crafting_table) === "crafting_table"
      ) {
        checkpoint("workshop-ingot-and-advance");
        if (lowerDrop) {
          await r.command("scoreboard players set #below fixture 0");
          await r.command(
            "execute if entity @e[type=item,tag=relay_drop] run scoreboard players set #below fixture 1",
          );
          if (
            (await readScore(r, "#below", "fixture")) !== 1 ||
            (await readInventoryCount(
              r,
              bot,
              "raw_iron",
              "#cargo",
              "fixture",
            )) !== 23 ||
            (await readInventoryCount(
              r,
              bot,
              "iron_ingot",
              "#cargo",
              "fixture",
            )) !== 1 ||
            Math.floor((await readServerPosition(r, bot)).y) !== work.y
          )
            throw new SmokeError("SERVER_READBACK_MISMATCH");
          checkpoint("relay-drop-ingot-held");
          return;
        }
        const pending = roomSchema.parse(store.readRoom());
        const remote = { ...work, x: -75 };
        await r.command("setblock -75 53 -20 air");
        pending.repairs.push({
          position: remote,
          item: "stone",
          dimension: "overworld",
          at: Date.now() - 15000,
          evidence: "design",
        });
        store.writeRoom(pending);
        room = makeRoom(client, store);
        await r.command("setblock -83 54 -20 air");
        await r.command("setblock -83 53 -20 coal_ore");
        await body.execute({
          kind: "look",
          target: { x: -82.5, y: 53.5, z: -19.5 },
        });
        await delay(450);
        for (let turn = 0; turn < 4; turn++) {
          const ore = room.provision(
            await body.observe(),
            () => false,
            "selection",
          );
          if (
            !ore?.op ||
            !["equip", "dig", "collect_item"].includes(ore.op.kind)
          )
            break;
          checkpoint("mineral-" + ore.op.kind);
          await room.supply(
            ore,
            async (op, _phase, _expected, confirmDig) => {
              await body.execute(
                op,
                undefined,
                false,
                confirmDig ? { confirmDig } : undefined,
              );
              return body.observe();
            },
            () => true,
          );
          await delay(850);
          if (
            client.survey.context().stock.coal === 1 &&
            client.survey.block({ x: -83, y: 53, z: -20 }) === "air"
          ) {
            checkpoint("mineral-coal-recovered");
            const afterCoal = roomSchema.parse(store.readRoom());
            const site = afterCoal.repairs.findIndex(
              (q) => key(q.position) === key(remote),
            );
            if (site < 0 || client.survey.block(remote) !== "air")
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            afterCoal.repairs.splice(site, 1);
            store.writeRoom(afterCoal);
            for (const command of [
              "clear " + bot,
              "tp " + bot + " -84.5 53 -19.5",
              ...[
                "iron_sword",
                "bread 12",
                "stone_pickaxe 2",
                "birch_log 4",
                "birch_planks 4",
              ].map((item) => "give " + bot + " " + item),
            ])
              await r.command(command);
            await delay(800);
            room = makeRoom(client, store);
            let charcoal = false;
            for (let index = 0; index < 8; index++) {
              const step = room.provision(
                await body.observe(),
                () => false,
                "selection",
              );
              checkpoint("workshop-light-" + (step?.op?.kind ?? "idle"));
              if (
                step?.op?.kind !== "open_window" &&
                step?.op?.kind !== "craft"
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                step,
                async (op) => {
                  if (op.kind === "open_window")
                    await body.execute({
                      kind: "look",
                      target: {
                        x: furnace.x + 0.5,
                        y: furnace.y + 0.5,
                        z: furnace.z + 0.5,
                      },
                    });
                  if ((await body.execute(op)).status !== "successful")
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  return body.observe();
                },
                () => true,
              );
              await delay(600);
              const firing = roomSchema.parse(store.readRoom()).smelting;
              if (firing) {
                if (
                  firing.ore !== "birch_log" ||
                  key(firing.position) !== key(furnace)
                )
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                await delay(Math.max(0, firing.check - Date.now()) + 900);
                room = makeRoom(client, store);
              }
              const stock = client.survey.context().stock;
              if (stock.charcoal) charcoal = true;
              if ((stock.torch ?? 0) >= 8) break;
            }
            if (!charcoal || (client.survey.context().stock.torch ?? 0) < 8)
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("workshop-light-ready");
            // Simulate a camera turn at the end of a real ore approach.
            for (const cmd of [
              "fill -83 52 -20 -79 52 -20 stone",
              "fill -83 53 -20 -79 54 -20 air",
              "setblock -79 53 -20 coal_ore",
            ])
              await r.command(cmd);
            await delay(600);
            await body.execute({
              kind: "look",
              target: { x: -78.5, y: 53.5, z: -19.5 },
            });
            const sight = { turned: false, checked: false };
            for (let i = 0; i < 7; i++) {
              const action = room.provision(
                await body.observe(),
                () => false,
                "selection",
              );
              checkpoint("ore-turn-" + (action?.op?.kind ?? "idle"));
              if (
                !action?.op ||
                !["equip", "move_to", "look", "dig", "collect_item"].includes(
                  action.op.kind,
                )
              )
                break;
              if (action.op.kind === "dig" && !sight.checked)
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                action,
                async (op, _phase, _expected, confirmDig) => {
                  if (
                    (
                      await body.execute(
                        op,
                        undefined,
                        false,
                        confirmDig ? { confirmDig } : undefined,
                      )
                    ).status !== "successful"
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  if (op.kind === "move_to" && !sight.turned) {
                    await body.execute({
                      kind: "look",
                      target: { x: -85, y: 54, z: -19.5 },
                    });
                    sight.turned = true;
                  } else if (op.kind === "look" && sight.turned)
                    sight.checked = true;
                  return body.observe();
                },
                () => true,
              );
              await delay(750);
              if (client.survey.context().stock.coal === 1) break;
            }
            if (
              !sight.checked ||
              client.survey.context().stock.coal !== 1 ||
              client.survey.block({ x: -79, y: 53, z: -20 }) !== "air"
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("ore-turn-recovered");
            // Fail only the direct leg. The stair, alternative movement,
            // subsequent observations and inventory changes are real.
            for (const cmd of [
              "tp " + bot + " -84.5 53 -19.5",
              "fill -81 53 -20 -77 55 -20 air",
              "fill -80 53 -20 -77 53 -20 stone",
              "setblock -77 54 -20 iron_ore",
            ])
              await r.command(cmd);
            await delay(750);
            await body.execute({
              kind: "look",
              target: { x: -76.5, y: 54.5, z: -19.5 },
            });
            const direct = room.provision(
              await body.observe(),
              () => false,
              "selection",
            );
            if (
              direct?.op?.kind !== "move_to" ||
              direct.op.position.x !== -76.5
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await room.supply(
              direct,
              async () => null,
              () => true,
            );
            await delay(850);
            for (let index = 0; index < 6; index++) {
              const leg = room.provision(
                await body.observe(),
                () => false,
                "selection",
              );
              checkpoint("ore-climb-" + (leg?.op?.kind ?? "idle"));
              if (
                !leg?.op ||
                (index === 0 &&
                  (leg.op.kind !== "move_to" ||
                    leg.op.position.x <= -84 ||
                    leg.op.position.x >= -76.5 ||
                    leg.op.position.y !== 54))
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                leg,
                async (op, _phase, _expected, confirmDig) => {
                  if (
                    (
                      await body.execute(
                        op,
                        undefined,
                        false,
                        confirmDig ? { confirmDig } : undefined,
                      )
                    ).status !== "successful"
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  return body.observe();
                },
                () => true,
              );
              await delay(750);
              if (client.survey.context().stock.raw_iron === 1) break;
            }
            if (
              client.survey.context().stock.raw_iron !== 1 ||
              client.survey.block({ x: -77, y: 54, z: -20 }) !== "air"
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("ore-climb-recovered");
            // A second ore block is firm footing, not an open drop.
            for (const cmd of [
              "fill -84 52 -20 -79 52 -18 stone",
              "fill -84 53 -20 -79 55 -18 air",
              "fill -81 51 -19 -81 52 -19 iron_ore",
              "tp " + bot + " -81.5 53 -18.5",
            ])
              await r.command(cmd);
            await delay(750);
            await body.execute({
              kind: "look",
              target: { x: -80.5, y: 52.95, z: -18.5 },
            });
            for (let i = 0; i < 4; i++) {
              const step = room.provision(
                await body.observe(),
                () => false,
                "selection",
              );
              const row = room.decisions[0];
              checkpoint(
                "tread-pass-" +
                  (row?.orePass ?? "none") +
                  "-" +
                  Object.keys(row?.ores.iron_ore ?? {}).join("-"),
              );
              checkpoint("ore-tread-" + (step?.op?.kind ?? "idle"));
              if (
                !step?.op ||
                !["dig", "equip", "collect_item"].includes(step.op.kind) ||
                (step.op.kind === "dig" &&
                  key(step.op.position) !== "-81,52,-19")
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                step,
                async (op, _phase, _expected, confirmDig) => {
                  if (
                    (
                      await body.execute(
                        op,
                        undefined,
                        false,
                        confirmDig ? { confirmDig } : undefined,
                      )
                    ).status !== "successful"
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  return body.observe();
                },
                () => true,
              );
              await delay(750);
              if (client.survey.context().stock.raw_iron === 2) break;
            }
            if (
              client.survey.context().stock.raw_iron !== 2 ||
              client.survey.block({ x: -81, y: 52, z: -19 }) !== "air" ||
              client.survey.block({ x: -81, y: 51, z: -19 }) !== "iron_ore" ||
              (
                await body.execute({
                  kind: "move_to",
                  position: { x: -83.5, y: 53, z: -18.5 },
                  range: 0.6,
                })
              ).status !== "successful" ||
              client.survey.context().position.x > -83
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("ore-tread-recovered");
            const beforeHaul = store.readRoom();
            // Inject only the missing acknowledgement. The world, subsequent
            // planning, resupply and successful craft use the Paper fixture.
            for (const command of [
              "clear " + bot,
              "tp " + bot + " -84.5 53 -19.5",
              ...[
                "iron_sword",
                "bread 12",
                "torch 24",
                "stick 2",
                "iron_ingot 6",
              ].map((item) => "give " + bot + " " + item),
            ])
              await r.command(command);
            await delay(900);
            const fresh = roomSchema.parse(store.readRoom());
            if (!fresh.relay) throw new SmokeError("WORLD_FIXTURE_FAILED");
            // Isolate the workbench from lighting and travel to the coal face.
            fresh.locks.push("place", "move_to", "open_window", "dig");
            fresh.relay.cache = { at: Date.now(), stock: {} };
            fresh.relay.stay = { depart: 1, probes: 2 };
            fresh.storageMemory = [
              {
                position: chest,
                dimension: "overworld",
                at: Date.now(),
                stock: {},
                space: {},
              },
            ];
            store.writeRoom(fresh);
            room = makeRoom(client, store);
            const plan = async () =>
              room.provision(await body.observe(), () => false, "selection");
            const missed = await plan();
            checkpoint(
              "workshop-first-" +
                (missed?.op?.kind === "craft"
                  ? missed.op.item
                  : (missed?.op?.kind ?? "idle")),
            );
            if (
              missed?.op?.kind !== "craft" ||
              missed.op.item !== "iron_pickaxe"
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            const unknown = {
              source: "unknown" as const,
              observedAt: null,
              dimension: null,
              position: null,
              yaw: null,
              pitch: null,
              health: null,
              food: null,
              oxygen: null,
              inWater: null,
              inLava: null,
              onFire: null,
              suffocating: null,
              sleeping: null,
            };
            await room.supply(
              missed,
              async (operation) => {
                store.save({
                  activeOperation: {
                    operationId: "workshop-miss",
                    operation,
                    expectedOutcome: "Craft one iron pickaxe",
                  },
                });
                store.recordOutcome({
                  operation,
                  operationId: "workshop-miss",
                  status: "unverified",
                  summary: "Fixture craft miss",
                  bodyEvidence: {
                    source: "unknown",
                    startedAt: null,
                    completedAt: null,
                    sameLife: true,
                    recoveryRequired: false,
                    reasonCode: null,
                    before: unknown,
                    after: unknown,
                  },
                });
                return null;
              },
              () => true,
            );
            await delay(2100);
            if (store.snapshot().lastOutcome?.operationId !== "workshop-miss")
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            const held = await plan();
            const initialStock = client.survey.context().stock;
            if (
              (held?.op?.kind === "craft" && held.op.item === "iron_pickaxe") ||
              initialStock.stick !== 2 ||
              initialStock.iron_ingot !== 6 ||
              initialStock.iron_pickaxe
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("workshop-miss-held");
            await r.command("give " + bot + " stick 2");
            await delay(650);
            const renewed = await plan();
            checkpoint(
              "workshop-next-" +
                (renewed?.op?.kind === "craft"
                  ? renewed.op.item
                  : (renewed?.op?.kind ?? "idle")),
            );
            if (
              renewed?.op?.kind !== "craft" ||
              renewed.op.item !== "iron_pickaxe"
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            const materials = () => {
              const stock = client.survey.context().stock;
              return [
                stock.iron_ingot ?? 0,
                stock.stick ?? 0,
                stock.iron_pickaxe ?? 0,
              ].join("-");
            };
            const serverMaterials = async () => {
              const counts = [];
              for (const item of ["iron_ingot", "stick", "iron_pickaxe"]) {
                counts.push(
                  await readInventoryCount(r, bot, item, "#craft", "fixture"),
                );
              }
              return counts.join("-");
            };
            const supplied = await serverMaterials();
            checkpoint("workshop-begin-" + supplied);
            if (supplied !== "6-4-0" || materials() !== supplied)
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            let attempted = false;
            await room.supply(
              renewed,
              async (op) => {
                if (
                  attempted ||
                  op.kind !== "craft" ||
                  op.item !== "iron_pickaxe" ||
                  op.count !== 1
                )
                  throw new SmokeError("WORLD_FIXTURE_FAILED");
                attempted = true;
                const result = await body.execute(op);
                const immediate = materials();
                const actual = await serverMaterials();
                checkpoint(
                  "workshop-craft-" +
                    result.status +
                    "-client-" +
                    immediate +
                    "-server-" +
                    actual,
                );
                if (result.status !== "successful" || actual !== "3-2-1")
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                // The recipe result and remaining ingredients can arrive in
                // different slot updates. Only wait after server confirmation.
                for (let poll = 0; poll < 20 && materials() !== actual; poll++)
                  await delay(50);
                if (materials() !== actual) {
                  checkpoint("workshop-unsynced-" + materials());
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                }
                return body.observe();
              },
              () => true,
            );
            if (materials() !== "3-2-1") {
              checkpoint("workshop-after-supply-" + materials());
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            }
            checkpoint("workshop-supplied-and-crafted");
            // The real workshop is loaded. Restore a known gallery in the
            // fixture memory and check departure, without forcing a path.
            for (const item of [
              "iron_helmet",
              "iron_chestplate",
              "iron_leggings",
              "iron_boots",
              "iron_axe",
              "iron_shovel",
              "iron_hoe",
              "shield",
              "raw_iron 45",
            ])
              await r.command("give " + bot + " " + item);
            await delay(700);
            const returnToMine = async (visits: number) => {
              const e = initial("overworld", Date.now());
              e.galleries = [
                { y: 16, line: 1, alongX: true, low: 7, high: 12 },
              ];
              store.writeRoom(
                roomSchema.parse({
                  ...fresh,
                  locks: [],
                  experience: e,
                  relay: { ...fresh.relay, visits, furnace },
                }),
              );
              room = makeRoom(client, store);
              const chosen = await plan();
              const started = !!roomSchema.parse(store.readRoom()).experience
                ?.depart;
              checkpoint(
                "workshop-visit-" +
                  String(visits) +
                  "-" +
                  String(started) +
                  "-" +
                  (chosen?.op?.kind ?? "idle"),
              );
              return started;
            };
            if ((await returnToMine(0)) || !(await returnToMine(1)))
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            checkpoint("workshop-returned");
            await r.command("give " + bot + " raw_iron 80");
            await delay(700);
            if (
              client.survey.context().stock.raw_iron !== 125 ||
              (await returnToMine(1))
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("workshop-quota-met");
            // A partial yield covers departure, but not the reserve.
            for (const cmd of [
              "clear " + bot + " bread",
              "give " + bot + " bread 4",
              "give " + bot + " wheat 15",
              "give " + bot + " wheat_seeds 6",
              "fill -83 53 -21 -83 54 -18 air",
              "fill -83 55 -21 -83 55 -18 glowstone",
              "fill -83 52 -21 -83 52 -18 farmland[moisture=7]",
              "fill -83 53 -21 -83 53 -18 wheat[age=2]",
            ])
              await r.command(cmd);
            const plots = [-21, -20, -19, -18].map((z) => ({
              x: -83,
              y: 52,
              z,
            }));
            store.writeRoom(
              roomSchema.parse({
                landmarks: { home: work },
                provisionUntil: Date.now() + 60000,
                garden: { dimension: "overworld", anchor: plots[0], plots },
                locks: ["place", "move_to", "open_window", "dig", "equip"],
              }),
            );
            room = makeRoom(client, store);
            await delay(800);
            for (let i = 0; i < 4; i++) {
              checkpoint("field-bake-" + String(i));
              const bake = await plan();
              if (bake?.op?.kind !== "craft" || bake.op.item !== "bread")
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await room.supply(
                bake,
                async (op) => {
                  if ((await body.execute(op)).status !== "successful")
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  return body.observe();
                },
                () => true,
              );
              await delay(650);
            }
            const bag = client.survey.context().stock;
            checkpoint(
              "field-readback-" + String(bag.bread) + "-" + String(bag.wheat),
            );
            if (
              bag.bread !== 8 ||
              bag.wheat !== 3 ||
              plots.some(
                (p) => client.survey.block({ ...p, y: 53 }) !== "wheat",
              )
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("field-departure-meals");
            // Miss the remembered landing by one block. Only four
            // torches remain, and the old face has already been cut.
            for (const bread of [1, 0]) {
              for (const command of [
                "clear " + bot,
                "fill -90 15 -22 -80 19 -18 stone",
                "fill -88 16 -20 -82 17 -20 air",
                "tp " + bot + " -83.5 16 -19.5",
                "item replace entity " +
                  bot +
                  " weapon.mainhand with stone_pickaxe",
                ...["torch 4", "iron_sword", ...(bread ? ["bread 1"] : [])].map(
                  (item) => "give " + bot + " " + item,
                ),
              ])
                await r.command(command);
              await delay(800);
              const trip = initial("overworld", Date.now());
              trip.depart = Date.now();
              trip.descended = true;
              trip.galleries = [
                { y: 16, line: -20, alongX: true, low: -88, high: -82 },
              ];
              store.writeRoom(
                roomSchema.parse({
                  ...fresh,
                  locks: [],
                  experience: trip,
                  landmarks: { home: { ...work, y: 70 } },
                  relay: { ...fresh.relay, furnace },
                }),
              );
              room = makeRoom(client, store);
              for (let attempt = 0; attempt < 5; attempt++) {
                const next = await plan();
                const op = next?.op;
                checkpoint("reserve-" + (op?.kind ?? "idle"));
                if (
                  !next ||
                  !op ||
                  !["dig", "move_to", "equip", "look"].includes(op.kind) ||
                  (op.kind === "move_to" && op.position.y !== 16)
                )
                  throw new SmokeError("WORLD_FIXTURE_FAILED");
                await room.supply(
                  next,
                  async (action, _phase, _expected, confirmDig) => {
                    if (
                      (
                        await body.execute(
                          action,
                          undefined,
                          false,
                          confirmDig ? { confirmDig } : undefined,
                        )
                      ).status !== "successful"
                    )
                      throw new SmokeError("SERVER_READBACK_MISMATCH");
                    return body.observe();
                  },
                  () => true,
                );
                if (op.kind === "dig") {
                  await delay(450);
                  const { x, y, z } = op.position;
                  await r.command("scoreboard players set #reserve fixture 0");
                  await r.command(
                    `execute if block ${x} ${y} ${z} air if items entity ${bot} weapon.mainhand stone_pickaxe[damage=1] run scoreboard players set #reserve fixture 1`,
                  );
                  if (
                    (await readScore(r, "#reserve", "fixture")) !== 1 ||
                    client.survey.context().stock.torch !== 4 ||
                    (client.survey.context().stock.bread ?? 0) !== bread
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  checkpoint(
                    bread ? "reserve-mined" : "fed-without-reserve-mined",
                  );
                  break;
                }
                if (attempt === 4)
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
              }
            }
            // Reproduce an unproductive ascent below the same workshop.
            // The rejected move is injected, the subsequent craft runs in Paper.
            for (const cmd of [
              "clear " + bot,
              "fill -87 16 -22 -83 20 -18 stone",
              "fill -86 17 -21 -84 19 -19 air",
              "setblock -84 17 -20 crafting_table",
              "tp " + bot + " -84.5 17 -19.5",
              ...[
                "iron_sword",
                "bread 8",
                "torch 32",
                "raw_iron 30",
                "coal",
                "stick 2",
                "cobblestone 12",
              ].map((item) => "give " + bot + " " + item),
            ])
              await r.command(cmd);
            await delay(900);
            store.writeRoom(roomSchema.parse(beforeHaul));
            const fieldRoom = makeRoom(client, store);
            const haul = fieldRoom.provision(
              await body.observe(),
              () => false,
              "selection",
            );
            checkpoint("haul-" + (haul?.op?.kind ?? "idle"));
            if (
              haul?.op?.kind !== "move_to" ||
              haul.op.position.y !== work.y ||
              !haul.deliveryFurnace
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await fieldRoom.supply(
              haul,
              async () => null,
              () => true,
            );
            await delay(800);
            const replacement = fieldRoom.provision(
              await body.observe(),
              () => false,
              "selection",
            );
            checkpoint("haul-recovery-" + (replacement?.op?.kind ?? "idle"));
            if (
              replacement?.op?.kind !== "craft" ||
              replacement.op.item !== "stone_pickaxe"
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await fieldRoom.supply(
              replacement,
              async (op) => {
                if ((await body.execute(op)).status !== "successful")
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                return body.observe();
              },
              () => true,
            );
            await delay(600);
            const recovered = client.survey.context();
            if (
              recovered.stock.stone_pickaxe !== 1 ||
              recovered.stock.raw_iron !== 30 ||
              cell(recovered.position).y !== 17
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("haul-recovered");
            // A short mining leg would consume the next slot. Use the
            // workshop chest now and keep the picks and iron for departure.
            for (const cmd of [
              "clear " + bot,
              "tp " + bot + " -84.5 53 -19.5",
              ...[
                "stone_pickaxe",
                "iron_sword",
                "bread 8",
                "torch 34",
                "raw_iron 38",
                "cobblestone 505",
                "andesite 64",
                "dirt 1216",
              ].map((item) => "give " + bot + " " + item),
            ])
              await r.command(cmd);
            await delay(900);
            const loaded = roomSchema.parse(beforeHaul);
            loaded.storageMemory = [];
            store.writeRoom(loaded);
            const packing = makeRoom(client, store);
            const cargoView = await body.observe();
            const slots = cargoView.self.inventory.filter(
              (i) => i.slot >= 9 && i.slot < 45,
            );
            checkpoint("packing-slots-" + String(slots.length));
            const unload = packing.provision(
              cargoView,
              () => false,
              "selection",
            );
            if (
              slots.length !== 33 ||
              unload?.deposit?.item !== "andesite" ||
              unload.deposit.count !== 64
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            await packing.supply(
              unload,
              async (op) => {
                if (op.kind === "open_window")
                  await body.execute({
                    kind: "look",
                    target: {
                      x: chest.x + 0.5,
                      y: chest.y + 0.5,
                      z: chest.z + 0.5,
                    },
                  });
                if ((await body.execute(op)).status !== "successful")
                  throw new SmokeError("SERVER_READBACK_MISMATCH");
                return body.observe();
              },
              () => true,
            );
            const packed = client.survey.context().stock;
            if (
              packed.andesite ||
              packed.raw_iron !== 38 ||
              packed.stone_pickaxe !== 1 ||
              packed.cobblestone !== 505 ||
              (
                await body.execute({
                  kind: "move_to",
                  position: { x: entry.x + 0.5, y: entry.y, z: entry.z + 0.5 },
                  range: 0.45,
                })
              ).status !== "successful" ||
              key(cell(client.survey.context().position)) !== key(entry)
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("packing-departed");
            // The copper pickup turns the camera away from another visible ore.
            for (const cmd of [
              "clear " + bot,
              "tp " + bot + " -84.5 53 -19.5",
              "fill -83 52 -20 -81 52 -20 stone",
              "fill -83 53 -20 -81 54 -20 air",
              "setblock -81 53 -20 gold_ore",
              ...["iron_pickaxe", "bread 8", "torch 24", "iron_sword"].map(
                (item) => "give " + bot + " " + item,
              ),
              'summon item -82.5 53 -19.5 {Item:{id:"minecraft:raw_copper",count:1},Motion:[0.0d,0.0d,0.0d]}',
            ])
              await r.command(cmd);
            await delay(800);
            await body.execute({
              kind: "look",
              target: { x: -80.5, y: 53.5, z: -19.5 },
            });
            store.writeRoom(roomSchema.parse(beforeHaul));
            const revisit = makeRoom(client, store);
            const pickupSight = { turned: false, checked: false };
            for (let index = 0; index < 7; index++) {
              const obs = await body.observe();
              const action = revisit.provision(obs, () => false, "selection");
              checkpoint("pickup-vein-" + (action?.op?.kind ?? "idle"));
              if (
                !action?.op ||
                (index === 0 &&
                  (action.op.kind !== "collect_item" ||
                    !obs.perception.blocks.some(
                      (b) => b.name === "gold_ore",
                    ))) ||
                (action.op.kind === "dig" && !pickupSight.checked)
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
              await revisit.supply(
                action,
                async (op, _phase, _expected, confirmDig) => {
                  if (
                    (
                      await body.execute(
                        op,
                        undefined,
                        false,
                        confirmDig ? { confirmDig } : undefined,
                      )
                    ).status !== "successful"
                  )
                    throw new SmokeError("SERVER_READBACK_MISMATCH");
                  if (op.kind === "collect_item" && !pickupSight.turned) {
                    await body.execute({
                      kind: "look",
                      target: { x: -86, y: 54, z: -19.5 },
                    });
                    pickupSight.turned = true;
                  } else if (op.kind === "look" && pickupSight.turned)
                    pickupSight.checked = true;
                  return body.observe();
                },
                () => true,
              );
              await delay(750);
              if (client.survey.context().stock.raw_gold === 1) break;
            }
            if (
              !pickupSight.checked ||
              client.survey.context().stock.raw_gold !== 1 ||
              client.survey.context().stock.raw_copper !== 1 ||
              client.survey.block({ x: -81, y: 53, z: -20 }) !== "air"
            )
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            checkpoint("pickup-vein-recovered");
            return;
          }
        }
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    store.close();
    if (lowerDrop) {
      await r.command("kill @e[type=item,tag=relay_drop]");
      await r.command("fill -83 50 -20 -83 51 -20 stone");
    }
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("setblock -75 53 -20 stone");
    await r.command("fill -87 52 -22 -82 56 -18 stone");
    if (lowerDrop) await r.command("forceload remove -100 -22 -81 -18");
    await delay(500);
  }
}

export async function tableTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const inv = (item: string) =>
    readInventoryCount(r, bot, item, "#craft", "fixture");
  for (const cmd of [
    "time set 3000",
    "fill -6 69 -6 6 69 6 stone",
    "fill -6 70 -6 6 75 6 air",
    "setblock 1 70 0 crafting_table",
    "tp " + bot + " 0.5 70 0.5",
  ])
    await r.command(cmd);
  await delay(500);
  for (let i = 0; i < 8; i++) {
    const many = i % 2 === 0;
    for (const cmd of [
      "clear " + bot,
      ...(many
        ? ["iron_sword", "bread 12", "torch 24", "stick 4", "iron_ingot 6"]
        : ["iron_ingot 3", "stick 3"]
      ).map((t) => "give " + bot + " " + t),
    ])
      await r.command(cmd);
    await delay(450);
    const outcome = await body.execute({
      kind: "craft",
      item: "iron_pickaxe",
      count: 1,
    });
    const counts = [
      await inv("iron_ingot"),
      await inv("stick"),
      await inv("iron_pickaxe"),
    ].join("-");
    checkpoint("table-" + String(i) + "-" + outcome.status + "-" + counts);
    const stock = client.survey.context().stock;
    if (
      outcome.status !== "successful" ||
      counts !== (many ? "3-2-1" : "0-1-1") ||
      [stock.iron_ingot ?? 0, stock.stick ?? 0, stock.iron_pickaxe ?? 0].join(
        "-",
      ) !== counts
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  }
  return true;
}

export async function firstWorkshopTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "fill -26 207 -26 26 207 26 grass_block",
      "setblock 2 208 0 crafting_table",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      ...[
        "wooden_sword",
        "wooden_pickaxe",
        "wooden_axe",
        "wooden_shovel",
        "wooden_hoe",
        "stick 3",
        "oak_log 2",
        "oak_planks 3",
      ].map((i) => "give " + bot + " " + i),
    ])
      await r.command(cmd);
    await delay(1500);
    const room = makeRoom(client, store);
    const w = client.survey;
    const c = w.context();
    if (
      w.baseChests().length ||
      c.stock.oak_log !== 2 ||
      c.stock.oak_planks !== 3 ||
      room.landmarks?.home ||
      w.block({ x: 2, y: 208, z: 0 }) !== "crafting_table"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let chest: Point | undefined;
    for (let i = 0; i < 10; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("initial-" + (op?.kind ?? "none"));
      const held = w.context().stock;
      checkpoint(
        `kit-${held.oak_log ?? 0}-${held.oak_planks ?? 0}-${held.chest ?? 0}-${w.recipe("chest", held)?.missing ?? 99}`,
      );
      if (!step || !op || (op.kind === "move_to" && !chest)) return false;
      if (op.kind === "craft" && ["chest", "oak_planks"].includes(op.item))
        checkpoint("make-" + op.item);
      await executeRepairStep(room, body, c.dimension, step, "initial");
      // Sample after the server has sent its inventory and block updates.
      await delay(500);
      if (op.kind === "place" && op.item === "chest") {
        chest = op.position;
        const { x, y, z } = chest;
        await r.command(
          `execute store success score #initial fixture run execute if block ${x} ${y} ${z} chest`,
        );
        const placed = await readScore(r, "#initial", "fixture");
        const seen = w.baseChests().some((p) => key(p) === key(op.position));
        const remaining = await readInventoryCount(
          r,
          bot,
          "chest",
          "#remaining",
          "fixture",
        );
        const planks = await readInventoryCount(
          r,
          bot,
          "oak_planks",
          "#boards",
          "fixture",
        );
        checkpoint(`placed-${placed}-${Number(seen)}-${remaining}-${planks}`);
        if (
          placed !== 1 ||
          !seen ||
          remaining !== 0 ||
          planks !== 3 ||
          w.context().stock.oak_log
        )
          return false;
        checkpoint("initial-chest-confirmed");
      }
      if (chest && op.kind === "move_to") {
        const q = w.context().position;
        if (
          Math.hypot(q.x - c.position.x, q.z - c.position.z) > 8 &&
          w.block(chest) === "chest"
        ) {
          checkpoint("initial-departed");
          return true;
        }
      }
    }
    return false;
  } finally {
    store.close();
  }
}

export async function forestHutTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey;
  const work = { x: 0, y: 208, z: 0 };
  const home = { ...work, x: -50 };
  const forest = {
    dimension: w.context().dimension,
    work,
    chest: { ...work, x: -1, z: -1 },
    furnace: { ...work, z: -1 },
    crafting_table: { ...work, x: 1, z: -1 },
  };
  const state = () => roomSchema.parse(store.readRoom());
  type Hut = Pick<
    NonNullable<ReturnType<typeof state>["hut"]>,
    "door" | "inside" | "outside"
  >;
  const point = (p: Point, dy = 0) => [p.x, p.y + dy, p.z].join(" ");
  const enemy = "@e[type=husk,tag=hut_guard]";
  const wood = async () => {
    await r.command(
      'execute store result score #wood fixture run data get block -1 208 -1 Items[{id:"minecraft:oak_log"}].count',
    );
    return readScore(r, "#wood", "fixture");
  };
  const sealed = async ({ door, inside }: Hut, danger: boolean) => {
    await r.command("scoreboard players set #hut fixture 0");
    await r.command(
      "execute " +
        (danger ? "if" : "unless") +
        " entity " +
        enemy +
        " if block " +
        point(door) +
        " oak_door[half=lower,open=false]" +
        " if block " +
        point(door, 1) +
        " oak_door[half=upper,open=false]" +
        " if block " +
        point(inside, 2) +
        " cobblestone" +
        " if block -1 208 -1 chest if block 0 208 -1 furnace" +
        " if block 1 208 -1 crafting_table if items entity " +
        bot +
        " armor.feet iron_boots run scoreboard players set #hut fixture 1",
    );
    return (await readScore(r, "#hut", "fixture")) === 1;
  };
  const at = async (p: Point) =>
    key(cell(w.context().position)) === key(p) &&
    key(cell(await readServerPosition(r, bot))) === key(p);
  const built = ({ inside, door }: Hut) => {
    if (
      w.block(door) !== "oak_door" ||
      w.block({ ...door, y: door.y + 1 }) !== "oak_door"
    )
      return false;
    for (let x = inside.x - 1; x <= inside.x + 1; x++)
      for (let z = inside.z - 1; z <= inside.z + 1; z++)
        for (let y = inside.y; y <= inside.y + 2; y++) {
          if (y < inside.y + 2 && x === door.x && z === door.z) continue;
          const empty = y < inside.y + 2 && x === inside.x && z === inside.z;
          if (w.block({ x, y, z }) !== (empty ? "air" : "cobblestone"))
            return false;
        }
    return true;
  };
  let runtime: CompanionRuntime | undefined;
  try {
    for (const cmd of [
      "difficulty normal",
      "time set 1000",
      "fill -15 207 -15 15 207 15 grass_block",
      "fill -15 208 -15 15 213 15 air",
      "setblock -1 208 -1 chest[facing=south]",
      "item replace block -1 208 -1 container.0 with oak_log 8",
      "setblock 0 208 -1 furnace[facing=south]",
      "setblock 1 208 -1 crafting_table",
      "tp " + bot + " 0.5 208 0.5 180 0",
      "clear " + bot,
      "item replace entity " + bot + " armor.feet with iron_boots",
      ...[
        "cobblestone 64",
        "oak_planks 12",
        "oak_log 5",
        "torch 8",
        "bread 4",
        "iron_axe",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(800);
    const stock = w.context().stock;
    if (
      !(await at(work)) ||
      (await wood()) !== 8 ||
      stock.oak_log !== 5 ||
      stock.oak_door ||
      stock.cobblestone !== 64 ||
      stock.oak_planks !== 12
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const now = Date.now();
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        forest,
        woodcut: {
          dimension: forest.dimension,
          root: { ...work, z: 8 },
          repeated: true,
          until: now + 120000,
        },
        storageMemory: [
          {
            dimension: forest.dimension,
            position: forest.chest,
            at: now,
            stock: { oak_log: 8 },
            space: {},
          },
        ],
      }),
    );
    runtime = create(body, owner, store, makeRoom(client, store));
    const from = new Date().toISOString();
    await runtime.start();
    let hut: Hut | undefined;
    checkpoint("hut-start");
    for (let i = 0; i < 900; i++) {
      await delay(100);
      const site = state().hut;
      if (site && built(site)) {
        hut = site;
        break;
      }
    }
    if (!hut || (await wood()) !== 8) return false;
    checkpoint("hut-built");
    const { outside, door, inside } = hut;
    const start = cell(await readServerPosition(r, bot));
    if (key(start) === key(inside) || key(start) === key(door)) return false;
    const x = outside.x + 0.5 + 4 * (outside.x - door.x);
    const z = outside.z + 0.5 + 4 * (outside.z - door.z);
    await expectRconSuccess(
      r,
      `summon husk ${x} ${outside.y} ${z} {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["hut_guard"]}`,
    );
    let seen = false,
      sheltered = false;
    for (let i = 0; i < 100; i++) {
      await delay(150);
      if (!seen)
        seen = visibleThreats(await body.observe(), owner).some(
          (m) => m.name === "husk",
        );
      if (!seen || !(await at(inside))) continue;
      if (!(await sealed(hut, true))) continue;
      checkpoint("hut-sealed");
      await delay(5200);
      if (
        !(await at(inside)) ||
        !(await sealed(hut, true)) ||
        (await wood()) !== 8
      )
        return false;
      sheltered = true;
      break;
    }
    if (!sheltered) return false;
    checkpoint("hut-inside-closed");
    await r.command("kill " + enemy);
    const resumed = new Date().toISOString();
    let exited = false;
    for (let i = 0; i < 280; i++) {
      await delay(100);
      if (!exited && (await at(outside))) {
        exited = true;
        checkpoint("hut-outside");
      }
      if (w.context().stock.oak_log !== 3 || (await wood()) !== 10) continue;
      const here = cell(await readServerPosition(r, bot));
      if (
        key(here) === key(inside) ||
        key(here) === key(door) ||
        !(await at(here)) ||
        !(await sealed(hut, false))
      )
        continue;
      const history = (start: string) =>
        store.readOutcomeHistory({
          from: start,
          to: new Date().toISOString(),
          limit: 200,
        }).records;
      if (
        !history(from).some(
          ({ operation: op, status }) =>
            status === "successful" &&
            op.kind === "craft" &&
            op.item === "oak_door",
        ) ||
        !history(resumed).some(
          ({ operation: op, status }) =>
            status === "successful" &&
            op.kind === "window_transfer" &&
            op.direction === "inventory_to_window" &&
            op.item === "oak_log" &&
            op.count === 2,
        )
      )
        continue;
      checkpoint("hut-outside-closed-and-stored");
      const saved = state();
      return (
        exited &&
        built(hut) &&
        !!saved.landmarks?.home &&
        key(saved.landmarks.home) === key(home) &&
        !!saved.forest &&
        key(saved.forest.work) === key(work) &&
        (await readInventoryCount(r, bot, "iron_axe", "#axe", "fixture")) === 1
      );
    }
    return false;
  } finally {
    await runtime?.shutdown();
    store.close();
    await r.command("kill " + enemy);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -15 207 -15 15 213 15 air");
  }
}

export async function mineHutTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const work = { x: 0, y: 53, z: 0 },
    entry = { ...work, z: 5 };
  const chest = { ...work, x: -1 },
    crafting_table = { ...work, x: 1 };
  const furnace = { ...work, z: -1 };
  const dimension = client.survey.context().dimension;
  try {
    for (const cmd of [
      "difficulty peaceful",
      "fill -4 52 -2 4 55 6 stone",
      "fill 0 53 0 0 54 5 air",
      // The east wall is only two blocks deep. A recess would open into air.
      "fill 3 53 1 3 54 5 air",
      "setblock -1 53 0 chest[facing=east]",
      "setblock -1 54 0 air",
      "setblock 1 53 0 crafting_table",
      "setblock 0 53 -1 furnace[facing=south]",
      "setblock 0 53 5 torch",
      "tp " + bot + " 0.5 53 0.5 0 0",
      "clear " + bot,
      "give " + bot + " iron_pickaxe",
      "give " + bot + " oak_door",
    ])
      await r.command(cmd);
    await delay(850);
    const stock = client.survey.context().stock;
    if (
      stock.oak_door !== 1 ||
      stock.iron_pickaxe !== 1 ||
      Object.keys(stock).length !== 2 ||
      key(cell(await readServerPosition(r, bot))) !== key(work)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: chest, respawn: { ...work, y: 70 } },
        relay: {
          work,
          entry,
          chest,
          crafting_table,
          furnace,
          dimension,
          placed: ["chest", "crafting_table"],
          visits: 1,
        },
      }),
    );
    const room = makeRoom(client, store);
    const cuts = new Set<string>();
    const runProvision: Execute = async (op, _phase, _item, guard) => {
      if (op.kind === "place" || op.kind === "dig") {
        const p = op.position;
        if (
          op.kind === "dig" &&
          (p.x < -2 ||
            p.x > -1 ||
            p.y < 53 ||
            p.y > 54 ||
            p.z < 2 ||
            p.z >= entry.z)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (op.kind === "place" && op.item !== "oak_door")
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await body.execute({
          kind: "look",
          target: {
            x: p.x + 0.5,
            y: p.y + (op.kind === "place" ? 0 : 0.5),
            z: p.z + 0.5,
          },
        });
      }
      const result = await body.execute(
        op,
        undefined,
        op.kind === "dig",
        op.kind === "move_to"
          ? { terrain: () => room.navigation(dimension) }
          : guard
            ? op.kind === "place"
              ? { confirmPlacement: guard }
              : { confirmDig: guard }
            : undefined,
      );
      checkpoint("mine-hut-" + op.kind + "-" + result.status);
      if (result.status !== "successful") return null;
      if (op.kind === "dig") cuts.add(key(op.position));
      return body.observe();
    };
    for (let n = 0; n < 16; n++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) return false;
      await room.supply(step, runProvision, () => true);
      await delay(550);
      const state = roomSchema.parse(store.readRoom());
      const h = state.mineHut;
      if (!h || client.survey.block(h.door) !== "oak_door") continue;
      const z = h.outside.z;
      if (
        !state.relay ||
        state.hut ||
        key(state.relay.work) !== key(work) ||
        key(h.outside) !== key({ ...work, z }) ||
        key(h.door) !== key({ x: -1, y: 53, z }) ||
        key(h.inside) !== key({ x: -2, y: 53, z }) ||
        cuts.size !== 4 ||
        client.survey.context().stock.oak_door ||
        ![h.door, h.inside].every(
          (p) => cuts.has(key(p)) && cuts.has(key({ ...p, y: 54 })),
        )
      )
        return false;
      // Walk the full passage after installation, with no further excavation.
      for (const p of [work, entry]) {
        const result = await body.execute(
          {
            kind: "move_to",
            position: { ...p, x: 0.5, z: p.z + 0.5 },
            range: 0.41,
          },
          undefined,
          false,
          { terrain: () => room.navigation(dimension) },
        );
        if (
          result.status !== "successful" ||
          key(cell(await readServerPosition(r, bot))) !== key(p)
        )
          return false;
      }
      // Read each cross-section from Paper, including the back of the recess,
      // both flanks, the thin east wall, floor, ceiling and both door halves.
      for (let i = 0; i <= entry.z; i++) {
        const checks: string[] = [];
        if (!i) checks.push("if block 0 53 -1 furnace");
        for (let x = -3; x <= 3; x++)
          for (let y = 52; y <= 55; y++) {
            let block = "stone";
            if (y === 53 || y === 54) {
              if (!x) block = i === entry.z && y === 53 ? "torch" : "air";
              if (!i && x === -1) block = y === 53 ? "chest" : "air";
              if (!i && x === 1 && y === 53) block = "crafting_table";
              if (i && x === 3) block = "air";
              if (i === z && x === -2) block = "air";
              if (i === z && x === -1)
                block =
                  y === 53
                    ? "oak_door[half=lower,open=false]"
                    : "oak_door[half=upper,open=false]";
            }
            checks.push(`if block ${x} ${y} ${i} ${block}`);
          }
        await r.command(
          "execute store success score #shaft fixture run execute " +
            checks.join(" "),
        );
        if ((await readScore(r, "#shaft", "fixture")) !== 1) return false;
      }
      checkpoint("mine-hut-four-cuts-passage-clear");
      return true;
    }
    return false;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
  }
}

// Repeat the last leg of a marked approach. Only the approach actions
// are supplied by the fixture. The planner has to find and work the face.
export async function landingTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  try {
    const work = { x: -85, y: 26, z: -20 };
    const home = { ...work, y: 72, x: -118 };
    const end = { x: -70, y: 21, z: -20 };
    for (const cmd of [
      "forceload add -89 -24 -64 -16",
      "fill -89 20 -24 -64 30 -16 stone",
      "fill -86 26 -21 -84 28 -19 air",
      "setblock -85 26 -21 chest",
      "setblock -85 26 -19 crafting_table",
      "setblock -84 26 -21 furnace",
      "fill -78 21 -20 -70 23 -20 air",
      "setblock -72 21 -20 torch",
      "clear " + bot,
      "tp " + bot + " -75.5 21 -19.5",
      "item replace entity " + bot + " weapon.mainhand with stone_pickaxe",
      "give " + bot + " torch 15",
      "give " + bot + " iron_sword",
    ])
      await r.command(cmd);
    await delay(900);
    const trip = initial("overworld", Date.now());
    trip.alarm = "無収穫の調査が継続";
    trip.misses = 12;
    trip.depart = Date.now();
    trip.descended = true;
    const execute: Execute = async (op, _phase, _expected, confirmDig) => {
      if (
        (
          await body.execute(
            op,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          )
        ).status !== "successful"
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      return body.observe();
    };
    // Synthetic survey legs bypass the runtime recorder. Rebuild only
    // the prior observations from confirmed PlayerBody movement.
    for (const survey of [end, { ...end, x: -76 }, end, { ...end, x: -76 }]) {
      const now = Date.now();
      const before = observe(client.survey.context());
      const action = move(survey, "既設の照明をたどる", 0.45);
      if (
        !action.op ||
        !(await execute(action.op, action.phase)) ||
        key(cell(client.survey.context().position)) !== key(survey)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      record(
        trip,
        randomUUID(),
        address("stairs", survey),
        "move_to",
        before,
        observe(client.survey.context()),
        true,
        now,
        Date.now(),
      );
      checkpoint("landing-prior");
    }
    store.writeRoom(
      roomSchema.parse({
        experience: trip,
        landmarks: { home },
        relay: {
          dimension: "overworld",
          work,
          entry: { ...work, x: -86 },
          chest: { ...work, z: -21 },
          crafting_table: { ...work, z: -19 },
          furnace: { ...work, x: -84, z: -21 },
          placed: ["chest", "crafting_table"],
          visits: 1,
        },
      }),
    );
    const room = makeRoom(client, store);
    const before = observe(client.survey.context());
    const now = Date.now();
    await room.supply(
      {
        ...move(end, "既設の照明をたどる", 0.45),
        survey: end,
        stairSteps: 5,
        returning: false,
        restartFrom: home,
      },
      execute,
      () => true,
    );
    const arrival = roomSchema.parse(store.readRoom()).experience;
    if (!arrival || key(cell(client.survey.context().position)) !== key(end))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    record(
      arrival,
      randomUUID(),
      address("stairs", end),
      "move_to",
      before,
      observe(client.survey.context()),
      true,
      now,
      Date.now(),
    );
    if (
      arrival?.result !== "再訪・目標差分なし" ||
      client.survey.context().food < 14
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("landing-revisit");
    const cuts = new Set<string>();
    for (let i = 0; i < 9; i++) {
      const action = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      const op = action?.op;
      checkpoint("landing-" + (op?.kind ?? "idle"));
      if (
        !action ||
        !op ||
        !["equip", "dig", "move_to", "look", "place"].includes(op.kind) ||
        (op.kind === "move_to" && op.position.y !== end.y)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      await room.supply(action, execute, () => true);
      if (op.kind !== "dig") continue;
      await delay(350);
      const { x, y, z } = op.position;
      await r.command("scoreboard players set #landing fixture 0");
      await r.command(
        `execute if block ${x} ${y} ${z} air if items entity ${bot} weapon.mainhand stone_pickaxe[damage=${cuts.size + 1}] run scoreboard players set #landing fixture 1`,
      );
      if (
        action.expectedBlock !== "stone" ||
        (await readScore(r, "#landing", "fixture")) !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      cuts.add(key(op.position));
      if (cuts.size === 3) {
        checkpoint("landing-three-cuts");
        return;
      }
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    store.close();
  }
}
