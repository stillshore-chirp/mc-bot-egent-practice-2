import {
  diamondMismatch,
  diamondStages,
  junctionProgress,
} from "./probe-cases.js";
import { randomUUID } from "node:crypto";
import type { Execute } from "../../src/control/room.js";
import { initial } from "../../src/control/outcomes.js";
import { cell } from "../../src/control/gallery.js";
import { setTimeout as delay } from "node:timers/promises";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import { readInventoryCount, readScore, SmokeError } from "./server-checks.js";
import { checkpoint, makeRoom } from "./ordeal-shared.js";

export async function diamondSupplyTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  layout:
    | "straight"
    | "junction"
    | "refill"
    | "waypoint"
    | "shallow"
    | "entrance"
    | "ration"
    | "ration-edge"
    | "ration-walk"
    | "last-slot"
    | "packed-mine" = "straight",
) {
  const edge = layout === "ration-edge";
  const ration = layout === "ration" || layout === "ration-walk" || edge;
  const junction = layout === "junction";
  const waypoint = layout === "waypoint";
  const packed = layout === "packed-mine";
  const last = layout === "last-slot";
  const entrance = layout === "entrance";
  const shallow = layout === "shallow";
  const refill = layout === "refill" || waypoint || shallow || entrance;
  checkpoint(junction ? "diamond-junction" : "diamond-order");
  const store = CompanionStore.open(":memory:");
  try {
    // Independent starting kit: no pick or diamonds. Only the approach
    // wall is visible. No fixture edits between dispatch and readback.
    for (const cmd of [
      "clear " + bot,
      "fill 2 77 -30 9 77 -24 stone",
      "fill 6 78 -29 8 80 -25 stone",
      "setblock 7 79 -27 diamond_ore",
      "setblock 7 78 -27 diamond_ore",
      layout === "ration" || edge
        ? "setblock 4 78 -26 air"
        : "setblock 4 78 -26 crafting_table",
      "give " + bot + " iron_ingot 3",
      "give " + bot + " stick 3",
      ...(last
        ? [
            "give " + bot + " cooked_beef 4",
            "give " + bot + " cobblestone 16",
            "give " + bot + " saddle 31",
          ]
        : []),
      ...(packed
        ? [
            "setblock 4 78 -28 chest",
            "item replace entity " +
              bot +
              " armor.legs with netherite_leggings",
            "give " + bot + " cooked_beef 4",
            "give " + bot + " netherite_leggings 5",
            "give " + bot + " saddle 28",
          ]
        : []),
      ...(refill
        ? [
            "setblock 4 78 -27 stone",
            "setblock 3 79 -27 stone",
            "setblock 2 80 -27 stone",
            "fill -1 81 -28 1 81 -26 stone",
            "setblock -1 82 -27 crafting_table",
          ]
        : []),
      ...(junction
        ? [
            // T junction: one fresh cut, a blind end and an offset passage
            // to the original wall. No artificial movement after setup.
            "fill 2 78 -30 5 79 -24 polished_andesite",
            "fill 2 78 -29 4 79 -29 air",
            "setblock 3 79 -29 stone",
            "fill 3 78 -28 3 79 -27 air",
            "fill 4 78 -27 5 79 -27 air",
            "setblock 2 78 -28 crafting_table",
            "setblock 4 78 -26 crafting_table",
            "tp " + bot + " 2.5 78 -28.5 -90 0",
          ]
        : ["tp " + bot + " 5.5 78 -26.5 -90 0"]),
    ])
      await r.command(cmd);
    await delay(650);
    const world = client.survey;
    const stock = () => world.context().stock;
    if (
      stock().diamond ||
      stock().diamond_sword ||
      stock().stick !== 3 ||
      stock().iron_pickaxe ||
      stock().iron_ingot !== 3 ||
      (await body.observe()).perception.blocks.some(
        (b) => b.name === "diamond_ore",
      )
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (packed || last) {
      if (
        (await body.observe()).self.inventory.filter(
          (i) => i.slot >= 9 && i.slot < 45,
        ).length !== (last ? 35 : 36) ||
        world.context().food !== 20
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint(last ? "last-slot-start" : "packed-mine-full");
    }
    if (ration) {
      checkpoint("ration-setup");
      const plots = [-29, -28, -27, -26, -25, -24].map((z) => ({
        x: 0,
        y: 77,
        z,
      }));
      store.writeRoom(
        roomSchema.parse({
          garden: {
            anchor: plots[0],
            plots,
            dimension: world.context().dimension,
          },
        }),
      );
      for (const command of [
        edge ? "fill 0 77 -30 1 77 -24 stone" : "fill -4 77 -34 1 77 -20 stone",
        ...(layout === "ration" || edge
          ? ["setblock 1 78 -25 crafting_table"]
          : []),
        "fill 0 77 -29 0 77 -24 farmland[moisture=7]",
        "fill 0 78 -29 0 78 -24 wheat[age=7]",
        "setblock 1 78 -29 torch",
        "tp " + bot + " 1.5 78 -26.5 90 0",
        "give " + bot + " wheat_seeds 6",
        "effect give " + bot + " minecraft:hunger 2 170 true",
      ])
        await r.command(command);
      await delay(2550);
      await r.command("damage " + bot + " 10 minecraft:generic");
      await delay(400);
      const { food, health } = world.context();
      if (
        food >= 18 ||
        food < 13 ||
        health < 1 ||
        health >= 12 ||
        stock().bread ||
        stock().wheat
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("ration-hungry");
    }
    const initialHealth = world.context().health;
    let ate = false,
      harvested = false,
      baked = false;
    const meal = {
      replanted: false,
      tool: false,
      walked: false,
      cut: undefined as number | undefined,
    };
    let room = makeRoom(client, store);
    await room.command(
      {
        request: randomUUID(),
        dimension: world.context().dimension,
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "採掘から製作",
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
    const job = room.ready();
    if (!job) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const detour = {
      cut: false,
      upstairs: false,
      resumed: false,
      missed: false,
      via: false,
    };
    const landing = { x: 3.5, y: 80, z: -26.5 };
    const visited: string[] = [];
    const cuts = new Set<number>();
    const preparation = new Set<string>();
    const entryFood = world.context().food;
    const progress = {
      pick: false,
      single: false,
      preCraft: false,
      crafted: false,
    };
    let stored = 0;
    const dispatch: Execute = async (op, _phase, _expected, guard) => {
      if (
        packed &&
        op.kind === "window_transfer" &&
        op.direction === "inventory_to_window" &&
        op.item === "netherite_leggings"
      )
        stored++;

      if (packed && op.kind === "open_window" && op.target.kind === "block") {
        const p = op.target.position;
        // Match the runtime: face the box before the visibility check.
        await body.execute({
          kind: "look",
          target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
        });
      }
      // Simulate one failed direct approach. Both subsequent legs
      // must be selected by the planner and traversed by the real body.
      if (
        waypoint &&
        detour.upstairs &&
        !detour.missed &&
        op.kind === "move_to" &&
        op.position.x === 5.5 &&
        op.position.y === 78 &&
        op.position.z === -26.5
      ) {
        detour.missed = true;
        return null;
      }
      const sword = op.kind === "craft" && op.item === "diamond_sword";
      if (sword && stock().diamond === 2) progress.preCraft = true;
      const result = await body.execute(
        op,
        undefined,
        true,
        guard ? { confirmDig: guard } : undefined,
      );
      if (op.kind === "craft" && op.item === "iron_pickaxe") {
        preparation.add("pick-" + result.status);
        if (
          result.failureReason?.code ===
          "no_recipe_for_current_inventory_and_surface"
        )
          preparation.add("pick-recipe-miss");
      }
      if (op.kind === "move_to" && result.status !== "successful")
        preparation.add("walk-failed");
      if (result.status === "successful") {
        if (
          op.kind === "dig" &&
          op.position.x === 7 &&
          op.position.z === -27 &&
          [78, 79].includes(op.position.y)
        )
          cuts.add(op.position.y);
        if (stock().iron_pickaxe) progress.pick = true;
        if (stock().diamond === 1) progress.single = true;
        if (sword) progress.crafted = true;
      }
      if (edge && !ate) {
        if (world.context().position.y < 77 + 15 / 16) {
          checkpoint("ration-left-field");
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        if (
          op.kind === "place" &&
          op.item === "wheat_seeds" &&
          result.status === "successful" &&
          world.block(op.position) === "wheat"
        )
          meal.replanted = true;
      }
      if (ration) {
        if (
          op.kind === "open_window" ||
          (op.kind === "move_to" && op.position.y < 77)
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (result.status === "successful") {
          if (
            !baked &&
            op.kind === "move_to" &&
            world.context().position.x >= 2
          )
            meal.walked = true;
          if (
            ate &&
            op.kind === "craft" &&
            op.item === "iron_pickaxe" &&
            stock().iron_pickaxe === 1
          ) {
            meal.tool = true;
            checkpoint("ration-tool");
          }
          if (ate && op.kind === "dig") {
            const { x, y, z } = op.position;
            if (y < 78) {
              checkpoint("ration-floor");
              throw new SmokeError("SERVER_READBACK_MISMATCH");
            }
            if (meal.tool && x === 6 && y === 80 && z >= -29 && z <= -25) {
              meal.cut ??= z;
              checkpoint("ration-cut");
            }
          }
        }
      }
      if (refill && result.status === "successful") {
        const { x, y, z } = world.context().position;
        if (op.kind === "dig" && !detour.upstairs) detour.cut = true;
        if (
          detour.missed &&
          !detour.resumed &&
          op.kind === "move_to" &&
          op.position.x === landing.x &&
          op.position.y === landing.y &&
          op.position.z === landing.z &&
          Math.floor(x) === 3 &&
          Math.floor(y) === 80 &&
          Math.floor(z) === -27
        )
          detour.via = true;
        if (
          detour.upstairs &&
          op.kind === "move_to" &&
          op.position.x === 5.5 &&
          op.position.y === 78 &&
          op.position.z === -26.5 &&
          Math.floor(x) === 5 &&
          Math.floor(y) === 78 &&
          Math.floor(z) === -27
        )
          detour.resumed = true;
      }
      if (junction && op.kind === "move_to" && result.status === "successful") {
        const { x, z } = world.context().position;
        visited.push(String(Math.floor(x)) + "," + String(Math.floor(z)));
      }
      return result.status === "successful" ? body.observe() : null;
    };
    let collected = false;
    let fullWithOre = false;
    const stop = Date.now() + 45000;
    while (Date.now() < stop) {
      room.sample();
      const v = await body.observe(),
        ready = room.ready();
      // Model only the interruption. Travel back must come from the order;
      // no teleport, inventory change or route correction after dispatch.
      if (refill && detour.cut && !detour.upstairs) {
        checkpoint("refill-ascent");
        if (entrance) {
          // Walk both ends before going up. The saved remote route and
          // its intermediate destination are exhausted, not the entrance.
          for (const z of [-25.5, -26.5]) {
            const leg = await body.execute({
              kind: "move_to",
              position: { x: 5.5, y: 78, z },
              range: 0.4,
            });
            const here = cell(world.context().position);
            if (
              leg.status !== "successful" ||
              here.x !== 5 ||
              here.y !== 78 ||
              here.z !== Math.floor(z)
            )
              throw new SmokeError("MOVE_NOT_CONFIRMED");
          }
        }
        if (waypoint) {
          const climbed = await body.execute({
            kind: "move_to",
            position: landing,
            range: 0.5,
          });
          const arrived = cell(world.context().position);
          if (
            climbed.status !== "successful" ||
            arrived.x !== 3 ||
            arrived.y !== 80 ||
            arrived.z !== -27
          )
            throw new SmokeError("MOVE_NOT_CONFIRMED");
          const saved = roomSchema.parse(store.readRoom());
          const e = (saved.experience ??= initial(
            world.context().dimension,
            Date.now(),
          ));
          e.passage = {
            origin: arrived,
            dx: 1,
            dz: 0,
            walked: true,
            at: Date.now(),
          };
          store.writeRoom(saved);
        }
        const trip = await body.execute({
          kind: "move_to",
          position: { x: 0.5, y: 82, z: -26.5 },
          range: 0.65,
        });
        if (
          trip.status !== "successful" ||
          Math.floor(world.context().position.y) !== 82
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (shallow || entrance) {
          // Preserve the gallery actually reached before the interruption.
          // A more recent cut on the upper landing must not hide it.
          const saved = roomSchema.parse(store.readRoom());
          const order = saved.jobs.find((j) => j.id === job.id);
          if (!order?.miningFace) throw new SmokeError("WORLD_FIXTURE_FAILED");
          const e = (saved.experience ??= initial(
            world.context().dimension,
            Date.now(),
          ));
          e.passage = {
            origin: order.miningFace.stance,
            dx: entrance ? 0 : 1,
            dz: entrance ? 1 : 0,
            ...(entrance ? { walkedTo: 1 } : {}),
            walked: true,
            at: Date.now(),
          };
          order.miningFace = entrance
            ? { stance: { x: 65, y: 16, z: -27 }, route: "spent" }
            : { stance: cell(landing) };
          store.writeRoom(saved);
          checkpoint(entrance ? "refill-spent" : "refill-shallow-cut");
        }
        // Drop all planner memory. Only the saved order and fresh
        // observations may determine the return from the workshop.
        room = makeRoom(client, store);
        detour.upstairs = true;
        continue;
      }
      if (stock().diamond === 1) progress.single = true;
      if (stock().diamond === 2) collected = true;
      if (
        last &&
        stock().diamond &&
        v.self.inventory.filter((i) => i.slot >= 9 && i.slot < 45).length === 36
      )
        fullWithOre = true;
      // This diagnostic drives the body directly for eating. The planner
      // owns the crop, crafting and return to the interrupted order.
      if (ration && world.context().food < 20 && stock().bread) {
        const beforeMeal = world.context().food;
        if (
          !harvested ||
          !baked ||
          (edge && !meal.replanted) ||
          (await body.execute({ kind: "consume", item: "bread" })).status !==
            "successful"
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        await delay(250);
        if (world.context().food <= beforeMeal || world.context().food < 18)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        ate = true;
        checkpoint("ration-eaten");
      } else if (ready) await room.run(ready, v, dispatch, () => true);
      else {
        const task = room.provision(v, () => false);
        preparation.add(
          !task
            ? "no-task"
            : task.miningJob === job.id
              ? "mining-task"
              : "other-task",
        );
        if (ration && !ate && task?.miningJob)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        if (task && (packed || last || ration || task.miningJob === job.id)) {
          await room.supply(task, dispatch, () => true);
          if (
            ration &&
            task.op?.kind === "dig" &&
            task.expectedBlock === "wheat" &&
            world.block(task.op.position) !== "wheat"
          )
            harvested = true;
          if (
            ration &&
            task.op?.kind === "craft" &&
            task.op.item === "bread" &&
            stock().bread
          )
            baked = true;
        }
      }
      if (
        roomSchema.parse(store.readRoom()).jobs.find((j) => j.id === job.id)
          ?.status === "done"
      )
        break;
      await delay(200);
    }
    if (refill && (!detour.resumed || (waypoint && !detour.via))) {
      checkpoint("refill-return");
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    if (packed) {
      await r.command(
        "execute store result score #spares fixture run execute if items block 4 78 -28 container.* netherite_leggings",
      );
      const inBox = await readScore(r, "#spares", "fixture");
      checkpoint("packed-mine-stored-" + String(inBox));
      if (
        stored !== 1 ||
        inBox !== 4 ||
        stock().netherite_leggings !== 1 ||
        !world.wornArmor().includes("netherite_leggings") ||
        stock().saddle !== 28
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("packed-mine-preserved");
    }
    if (last) {
      if (
        !fullWithOre ||
        stock().saddle !== 31 ||
        (stock().cobblestone ?? 0) <= 16
      ) {
        checkpoint("last-slot-missing");
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      checkpoint("last-slot-received");
    }
    if (
      ration &&
      (!ate ||
        world.context().health <= initialHealth ||
        stock().iron_pickaxe !== 1 ||
        !meal.tool ||
        meal.cut === undefined ||
        (layout === "ration-walk" && !meal.walked) ||
        (await readInventoryCount(
          r,
          bot,
          "iron_pickaxe",
          "#pick",
          "fixture",
        )) !== 1)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    // The crop drops affect which lane the miner enters. Verify the
    // actual three-block cut, its intact floor and the same buried ore.
    const passage = ration
      ? [77, 78, 79, 80]
          .map(
            (y) =>
              "if block 6 " +
              String(y) +
              " " +
              String(meal.cut) +
              (y === 77 ? " stone " : " air "),
          )
          .join("")
      : "if block 6 80 -27 air ";
    checkpoint("diamond-readback");
    await r.command("scoreboard players set #diamond fixture 0");
    await r.command(
      "execute " +
        passage +
        "if block 7 78 -27 air if block 7 79 -27 air if items entity " +
        bot +
        " inventory.* diamond_sword run scoreboard players set #diamond fixture 1",
    );
    await r.command(
      "execute " +
        passage +
        "if block 7 78 -27 air if block 7 79 -27 air if items entity " +
        bot +
        " hotbar.* diamond_sword run scoreboard players set #diamond fixture 1",
    );
    const state = roomSchema.parse(store.readRoom());
    const fork = junctionProgress(visited);
    const verdicts = {
      route: fork === "fork-complete",
      collected,
      sword: stock().diamond_sword === 1 && !stock().diamond,
      job: state.jobs.length === 1 && state.jobs[0]?.status === "done",
      answers: !state.messages.some(
        (m) => m.topic === "question" && !m.resolved,
      ),
      server: (await readScore(r, "#diamond", "fixture")) === 1,
    };
    const mismatch = diamondMismatch(junction, verdicts);
    if (mismatch) {
      if (junction && fork) checkpoint(fork);
      checkpoint(
        "start-hp-" +
          String(Math.floor(initialHealth)) +
          "-food-" +
          String(entryFood),
      );
      for (const phase of preparation) checkpoint(phase);
      // Query after the deadline, never while the planner is acting.
      if (!progress.pick) {
        const held = stock();
        for (const [item, short] of [
          ["iron_ingot", "iron"],
          ["stick", "stick"],
          ["iron_pickaxe", "pick"],
        ] as const) {
          const n = await readInventoryCount(r, bot, item, "#kit", "fixture");
          checkpoint(
            short + "-server-" + String(n) + "-bot-" + String(held[item] ?? 0),
          );
        }
      }
      checkpoint(progress.pick ? "pick-held" : "pick-unseen");
      checkpoint(
        cuts.size === 2 ? "cut-both" : cuts.size === 1 ? "cut-one" : "cut-none",
      );
      checkpoint(progress.single ? "one-held" : "one-unseen");
      checkpoint(progress.preCraft ? "pair-at-craft" : "pair-unseen");
      checkpoint(progress.crafted ? "sword-crafted" : "craft-unconfirmed");
      for (const label of diamondStages(junction, verdicts)) checkpoint(label);
      checkpoint(mismatch);
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 2 77 -30 9 80 -24 air");
    if (ration) {
      await r.command("fill -4 77 -34 1 80 -20 air");
      await r.command("kill @e[type=item,x=0,y=77,z=-30,dx=1,dy=5,dz=7]");
    }
    if (refill) await r.command("fill -1 81 -28 2 82 -26 air");
    await r.command("kill @e[type=item,x=2,y=77,z=-30,dx=8,dy=5,dz=7]");
    await delay(400);
  }
}
