import { randomUUID } from "node:crypto";
import type { Execute } from "../../src/control/room.js";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import { readInventoryCount, readScore, SmokeError } from "./server-checks.js";
import { checkpoint, executeRepairStep, makeRoom } from "./ordeal-shared.js";

export async function herdTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const log = (...args: (string | number)[]) => {
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log("herd", ...args);
  };
  try {
    const chest = { x: -1, y: 70, z: 0 };
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "clear " + bot,
      "fill -8 68 -8 9 69 8 grass_block",
      "fill -8 70 -8 9 80 8 air",
      "fill -2 70 -3 5 70 3 oak_fence outline",
      "fill -1 70 -2 4 70 2 air",
      "setblock -2 70 0 crafting_table",
      "setblock -1 70 0 chest",
      "item replace block -1 70 0 container.0 with wheat 16",
      "tp " + bot + " 0.5 70 0.5 -90 5",
      "give " + bot + " bread 16",
      "summon cow 2.5 70 -0.25",
      "summon cow 2.5 70 1.25",
      "summon cow 3.5 70 2.25 {Age:-24000}",
    ])
      await r.command(cmd);
    await delay(550);
    let room = makeRoom(client, store),
      active = true;
    const fed: number[] = [];
    let resumed = false;
    const dispatch: Execute = async (op, _phase, _expected, confirmFeed) => {
      if (op.kind === "open_window")
        await body.execute({
          kind: "look",
          target: { x: -0.5, y: 70.5, z: 0.5 },
        });
      const res = await body.execute(
        op,
        undefined,
        false,
        confirmFeed ? { confirmFeed } : undefined,
      );
      log(op.kind, res.status, client.survey.context().stock.wheat ?? 0);
      if (fed.length === 2 && res.status === "successful") resumed = true;
      if (
        op.kind === "use" &&
        op.target.kind === "entity" &&
        res.status === "successful"
      ) {
        fed.push(op.target.entityId);
        if (fed.length === 1) active = false;
      }
      return res.status === "successful" ? body.observe() : null;
    };
    const opened = await dispatch(
      { kind: "open_window", target: { kind: "block", position: chest } },
      "",
    );
    if (!opened?.window) return false;
    room.noteInspection(chest, opened);
    await dispatch({ kind: "window_close" }, "");
    await dispatch({ kind: "look", target: { x: 2.5, y: 70.8, z: 0.5 } }, "");
    const view = await body.observe();
    const localCows = () =>
      client.survey
        .herd()
        .animals.filter(
          (e) =>
            e.name === "cow" &&
            e.position.x >= -2 &&
            e.position.x <= 5 &&
            e.position.z >= -3 &&
            e.position.z <= 3,
        );
    const calves = () => localCows().filter((e) => e.age === "young").length;
    if (localCows().length !== 3 || calves() !== 1) return false;
    const task = room.provision(view, () => false, "selection");
    log(
      "task",
      task?.op?.kind ?? "none",
      Number(!!task?.pair),
      Number(room.provisionDue),
      Number(!!task),
    );
    if (!task?.pair) return false;
    await room.supply(task, dispatch, () => active);
    const first = roomSchema.parse(store.readRoom()).breeding;
    log("first", first?.fed ?? 0, client.survey.context().stock.wheat ?? 0);
    if (first?.fed !== 1 || client.survey.context().stock.wheat !== 1)
      return false;
    await client.disconnect("feeding restart");
    await delay(500);
    await client.connect(AbortSignal.timeout(25000));
    await delay(700);
    active = true;
    room = makeRoom(client, store);
    const next = room.provision(await body.observe(), () => false, "selection");
    log("resume", Number(!!next?.pair));
    if (!next?.pair) return false;
    await room.supply(next, dispatch, () => active);
    const record = roomSchema.parse(store.readRoom()).breeding;
    log("outcome", record?.result ?? "none", record?.fed ?? 0, calves());
    const count = async () => {
      await r.command(
        "execute store result score #herd fixture run execute if entity @e[type=minecraft:cow,x=-2,y=69,z=-3,dx=7,dy=4,dz=6]",
      );
      await r.command(
        "execute store result score #grain fixture run execute if items block -1 70 0 container.* wheat",
      );
      return [
        await readScore(r, "#herd", "fixture"),
        await readScore(r, "#grain", "fixture"),
      ];
    };
    const [total, grain] = await count();
    log("counts", total ?? 0, grain ?? 0);
    if (
      total !== 4 ||
      grain !== 14 ||
      record?.result !== "born" ||
      calves() !== 2 ||
      fed.length !== 2 ||
      client.survey.context().stock.bread !== 16
    )
      return false;
    const more = room.provision(await body.observe(), () => false, "selection");
    if (more?.pair || !more?.op) return false;
    log("continue", more.op.kind);
    await room.supply(more, dispatch, () => true);
    return resumed;
  } finally {
    store.close();
  }
}

export async function woolTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  bed = false,
) {
  const item = bed ? "white_bed" : "white_wool";
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -8 207 -8 10 207 8 stone",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      ...(bed
        ? [
            "setblock -1 208 0 crafting_table",
            ...["shears", "white_wool 2", "oak_planks 3"].map(
              (i) => "give " + bot + " " + i,
            ),
          ]
        : ["give " + bot + " iron_ingot 2"]),
      'summon sheep 2.8 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["wool_target"]}',
      'summon sheep 1.5 208 -1.5 {NoAI:1b,Color:14b,Tags:["wool_other"]}',
      'summon sheep 1.5 208 2.5 {NoAI:1b,Age:-24000,Tags:["wool_other"]}',
    ])
      await r.command(cmd);
    await delay(900);
    const room = makeRoom(client, store),
      w = client.survey;
    const group = () =>
      w
        .herd()
        .animals.filter((a) => a.position.y === 208 && a.name === "sheep");
    const target = group().find(
      (a) =>
        a.fleece?.item === "white_wool" &&
        !a.fleece.sheared &&
        a.age === "adult",
    );
    if (
      !target ||
      group().length !== 3 ||
      (bed
        ? w.context().stock.white_wool !== 2 ||
          w.context().stock.shears !== 1 ||
          w.context().stock.white_bed
        : w.context().stock.iron_ingot !== 2 ||
          w.context().stock.white_wool ||
          w.context().stock.shears)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await room.command(
      {
        request: randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "白い羊毛の回収",
            goal: "",
            priority: 50,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "supply", item, count: 1 },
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
    let uses = 0;
    for (let tick = 0; tick < 14; tick++) {
      const j = room.ready();
      if (j)
        await room.run(
          j,
          await body.observe(),
          async (op, _phase, item, guard) => {
            checkpoint("wool-" + op.kind);
            if (op.kind === "attack")
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            if (op.kind === "use") {
              if (
                op.target.kind !== "entity" ||
                op.target.entityId !== target.id ||
                item !== "shears" ||
                !guard ||
                ++uses !== 1
              )
                throw new SmokeError("WORLD_FIXTURE_FAILED");
            }
            const result = await body.execute(
              op,
              undefined,
              false,
              guard
                ? { confirmFeed: (held) => held === item && guard() }
                : undefined,
            );
            checkpoint("wool-" + result.status);
            return result.status === "successful" ? body.observe() : null;
          },
          () => true,
        );
      await delay(500);
      const status = roomSchema.parse(store.readRoom()).jobs[0]?.status;
      if (status === "waiting") {
        checkpoint("wool-waiting");
        return false;
      }
      if (status !== "done") continue;
      const amount = await readInventoryCount(r, bot, item, "#wool", "fixture");
      const tools = await readInventoryCount(
        r,
        bot,
        "shears",
        "#tools",
        "fixture",
      );
      await r.command(
        "execute store result score #alive fixture run execute if entity @e[type=sheep,tag=wool_target]",
      );
      const alive = await readScore(r, "#alive", "fixture");
      const animals = group();
      checkpoint(`wool-result-${amount}-${tools}-${alive}-${uses}`);
      return (
        uses === 1 &&
        alive === 1 &&
        amount > 0 &&
        amount === w.context().stock[item] &&
        tools === 1 &&
        !w.context().stock.iron_ingot &&
        animals.length === 3 &&
        animals.every((e) => e.fleece?.sheared === (e.uuid === target.uuid))
      );
    }
    return false;
  } finally {
    store.close();
  }
}

export async function firstShearsTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  far = false,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey;
  const home = { x: far ? -103 : -2, y: 208, z: 1 };
  const furnace = { x: 0, y: 208, z: -2 };
  const held = (item: string) =>
    readInventoryCount(r, bot, item, "#held", "fixture");
  const sheep = () => w.herd().animals.filter((a) => a.name === "sheep");
  try {
    checkpoint("first-shears-start");
    store.writeRoom(roomSchema.parse({ landmarks: { home } }));
    for (const cmd of [
      "difficulty peaceful",
      "time set 14000",
      "fill -8 207 -8 10 207 8 iron_block",
      ...(far
        ? ["forceload add -103 1", "fill -104 207 1 -102 207 1 iron_block"]
        : []),
      `setblock ${home.x} 208 1 chest`,
      "setblock -1 208 0 crafting_table",
      "setblock 0 208 -2 furnace[facing=south]",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      ...(far
        ? ["shears 1", "white_wool 2", "oak_planks 3"]
        : ["raw_iron 2", "coal 1", "white_wool 2", "oak_planks 3"]
      ).map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(900);
    // Passive mobs under the raised pad can still be tracked. Relocate
    // sheep to a separate grass platform in this disposable scene only.
    await r.command("gamerule minecraft:spawn_mobs false");
    await r.command("forceload add 512 512");
    await delay(450);
    await r.command("fill 512 207 512 527 207 527 grass_block");
    await r.command("tp @e[type=sheep] 520 208 520");
    await delay(650);
    const room = makeRoom(client, store);
    const start = w.context().stock;
    checkpoint(
      [
        "first-shears-initial",
        w.beds().length,
        sheep().length,
        start.shears ?? 0,
        start.iron_ingot ?? 0,
        start.raw_iron ?? 0,
        start.coal ?? 0,
        start.white_wool ?? 0,
        start.oak_planks ?? 0,
        Number(w.block(furnace) === "furnace"),
      ].join("-"),
    );
    if (
      w.beds().length ||
      sheep().length ||
      (far
        ? start.shears !== 1
        : start.shears || start.raw_iron !== 2 || start.coal !== 1) ||
      start.iron_ingot ||
      start.white_wool !== 2 ||
      start.oak_planks !== 3 ||
      w.block(furnace) !== "furnace"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let loaded = false,
      recovered = false;
    let target: string | undefined;
    const addSheep = async () => {
      await r.command(
        'summon sheep 2.8 208 0.5 {NoAI:1b,PersistenceRequired:1b,Color:0b,Age:0,Tags:["wool_target"]}',
      );
      await delay(650);
      target = sheep().find(
        (a) =>
          a.age === "adult" &&
          a.fleece?.item === "white_wool" &&
          !a.fleece.sheared,
      )?.uuid;
      if (!target) throw new SmokeError("WORLD_FIXTURE_FAILED");
    };
    if (far) await addSheep();
    for (let turn = 0; turn < 16; turn++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op || (!target && sheep().length)) return false;
      const op = step.op;
      checkpoint("first-shears-" + op.kind);
      if (op.kind === "dig" || op.kind === "attack") return false;
      if (op.kind === "use") {
        if (!target || step.shear?.uuid !== target) return false;
        await room.supply(
          step,
          async (act, _phase, item, guard) => {
            if (act.kind !== "use" || item !== "shears" || !guard) return null;
            const result = await body.execute(act, undefined, false, {
              confirmFeed: (hand) => hand === item && guard(),
            });
            checkpoint("first-shears-use-" + result.status);
            return result.status === "successful" ? body.observe() : null;
          },
          () => true,
        );
        await delay(550);
        const shorn = sheep().some(
          (a) => a.uuid === target && a.fleece?.sheared,
        );
        const tools = await held("shears");
        checkpoint(`first-shears-verified-${Number(shorn)}-${tools}`);
        if (!shorn || tools !== 1) return false;
        if (!far) return true;
        const pickup = room.provision(await body.observe(), () => false);
        if (pickup?.op?.kind === "collect_item") {
          await executeRepairStep(
            room,
            body,
            w.context().dimension,
            pickup,
            "wool",
          );
          await delay(550);
        }
        const count = await held("white_wool");
        const back = room.provision(await body.observe(), () => false);
        checkpoint(`far-sheep-wool-${count}-${back?.op?.kind ?? "none"}`);
        return (
          count >= 3 &&
          sheep().some((a) => a.uuid === target && a.fleece?.sheared) &&
          back?.op?.kind === "move_to" &&
          Math.abs(back.op.position.x - home.x) < 2
        );
      }
      if (op.kind === "craft" && (!recovered || op.item !== "shears" || target))
        return false;
      await executeRepairStep(
        room,
        body,
        w.context().dimension,
        step,
        "shears",
      );
      await delay(550);
      const { smelting } = roomSchema.parse(store.readRoom());
      if (smelting) {
        if (!loaded) {
          await r.command(
            "execute store success score #hot fixture run execute if block 0 208 -2 furnace[lit=true] if items block 0 208 -2 container.0 raw_iron",
          );
          if (
            key(smelting.position) !== key(furnace) ||
            smelting.ore !== "raw_iron" ||
            smelting.count !== 2 ||
            (await readScore(r, "#hot", "fixture")) !== 1 ||
            (await held("raw_iron")) !== 0 ||
            (await held("coal")) !== 0
          )
            return false;
          loaded = true;
          checkpoint("first-shears-loaded-two");
        }
        await delay(Math.max(0, smelting.check - Date.now()) + 400);
      } else if (loaded && !recovered) {
        await r.command(
          "execute store success score #empty fixture run execute if block 0 208 -2 furnace unless data block 0 208 -2 Items[0]",
        );
        if (
          (await readScore(r, "#empty", "fixture")) !== 1 ||
          (await held("iron_ingot")) !== 2
        )
          return false;
        recovered = true;
        checkpoint("first-shears-recovered-two");
      } else if (op.kind === "craft") {
        if (
          (await held("shears")) !== 1 ||
          (await held("iron_ingot")) !== 0 ||
          sheep().length
        )
          return false;
        checkpoint("first-shears-before-sheep");
        await addSheep();
      }
    }
    return false;
  } finally {
    if (far) await r.command("forceload remove -103 1");
    await r.command("forceload remove 512 512");
    await r.command("gamerule minecraft:spawn_mobs true");
    store.close();
    checkpoint("first-shears-finished");
  }
}

export async function firstBedTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  near: boolean | "no-table" | "yard" | "wood" | "work-bed" = false,
) {
  const camp = near === "work-bed";
  const wood = near === "wood";
  const yard = near === "yard" || wood;
  const noTable = near === "no-table";
  const store = CompanionStore.open(":memory:");
  const home = yard ? { x: 2, y: 208, z: 5 } : { x: -2, y: 208, z: 1 };
  const base = { x: -32, y: 208, z: 0 };
  const forest = {
    dimension: "overworld",
    work: { x: 0, y: 208, z: 0 },
    chest: { x: -1, y: 208, z: 1 },
    furnace: { x: -1, y: 208, z: 0 },
    crafting_table: { x: -1, y: 208, z: -1 },
  };
  store.writeRoom(
    roomSchema.parse(
      camp
        ? { landmarks: { home: base, bed: { ...base, z: 2 } }, forest }
        : { landmarks: { home } },
    ),
  );
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 14000",
      "fill -8 207 -8 10 207 8 " + (noTable ? "iron_block" : "oak_planks"),
      ...(camp
        ? [
            "gamerule minecraft:advance_time true",
            "fill -34 207 -2 -30 207 4 oak_planks",
            "setblock -32 208 0 chest",
            "setblock -32 208 3 red_bed[facing=north,part=foot] strict",
            "setblock -32 208 2 red_bed[facing=north,part=head] strict",
            "setblock -1 208 1 chest",
            "setblock -1 208 0 furnace",
            "setblock -1 208 -1 crafting_table",
          ]
        : yard
          ? [
              "fill -3 207 0 3 211 6 oak_planks hollow",
              "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
              "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
              "setblock -1 209 -1 stone_button[face=wall,facing=north]",
              "setblock 1 209 1 stone_button[face=wall,facing=south]",
              "setblock 2 208 5 chest",
              ...(wood
                ? [
                    "setblock -2 208 5 crafting_table",
                    "fill -6 207 -16 6 207 -2 grass_block",
                    "fill 0 208 -12 0 210 -12 oak_log",
                    "setblock 0 211 -12 oak_leaves[persistent=true]",
                  ]
                : ["setblock -2 208 -7 crafting_table"]),
            ]
          : noTable
            ? [
                "setblock -3 208 1 chest[facing=north,type=left]",
                "setblock -2 208 1 chest[facing=north,type=right]",
                "setblock -3 208 1 chest[facing=north,type=left]",
                "setblock -3 208 0 furnace",
              ]
            : [
                "setblock -2 208 1 chest",
                near
                  ? "setblock -1 208 0 crafting_table"
                  : "setblock -3 208 0 crafting_table",
              ]),
      "tp " +
        bot +
        (wood
          ? " 0.5 208 1.5 180 0"
          : yard
            ? " 0.5 208 -0.5 180 0"
            : " 0.5 208 0.5 -90 0"),
      "clear " + bot,
      ...(camp
        ? [
            "iron_ingot 2",
            "white_wool 2",
            "oak_planks 3",
            "oak_log",
            "iron_axe",
            "bread 12",
            "torch 32",
          ]
        : wood
          ? ["white_wool 4", "netherite_axe", "birch_planks 1"]
          : yard
            ? ["white_wool 4", "oak_planks 4"]
            : noTable
              ? ["white_wool 3", "oak_log 2"]
              : ["iron_ingot 2", "white_wool 2", "oak_planks 3"]
      ).map((i) => "give " + bot + " " + i),
      ...(noTable || yard
        ? []
        : [
            'summon sheep 2.8 208 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["wool_target"]}',
          ]),
    ])
      await r.command(cmd);
    await delay(1000);
    const room = makeRoom(client, store),
      w = client.survey;
    if (
      w.beds().length !== (camp ? 1 : 0) ||
      (wood
        ? w.context().stock.white_wool !== 4 ||
          w.context().stock.oak_log ||
          w.context().stock.oak_planks
        : yard
          ? w.context().stock.white_wool !== 4 ||
            w.context().stock.oak_planks !== 4
          : noTable
            ? w.chestMate(home)?.x !== -3 ||
              w.craftingTables().length ||
              w.context().stock.white_wool !== 3 ||
              w.context().stock.oak_log !== 2 ||
              Object.keys(w.context().stock).some(
                (k) => k !== "white_wool" && k !== "oak_log",
              )
            : w.context().stock.white_wool !== 2 ||
              w.context().stock.iron_ingot !== 2) ||
      room.ready()
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let table: Point | undefined;
    let madeTable = false,
      sheared = false,
      picked = false,
      crafted = false,
      placed = false;
    let logs = 0;
    for (let turn = 0; turn < (wood ? 36 : 18); turn++) {
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) {
        checkpoint("bedding-idle");
        return false;
      }
      const op = step.op;
      checkpoint(
        "bedding-" + op.kind + ("item" in op ? "-" + (op.item ?? "none") : ""),
      );
      if (
        wood &&
        op.kind === "dig" &&
        (op.position.x !== 0 || op.position.z !== -12 || ++logs > 3)
      )
        return false;
      if (yard && !wood && step.workshopDoor?.cross && !crafted) return false;
      if (yard && !wood && op.kind === "craft" && w.context().position.z >= 0)
        return false;
      if (yard && op.kind === "place" && op.position.z <= 0) return false;
      if (op.kind === "attack" || (noTable && op.kind === "dig")) return false;
      await room.supply(
        step,
        async (act, _phase, item, guard) => {
          const p =
            act.kind === "place" || act.kind === "sleep"
              ? act.position
              : act.kind === "open_window" && act.target.kind === "block"
                ? act.target.position
                : undefined;
          if (p)
            await body.execute({
              kind: "look",
              target: {
                x: p.x + 0.5,
                y: p.y + (act.kind === "place" ? 0 : 0.5),
                z: p.z + 0.5,
              },
            });
          const result = await body.execute(
            act,
            undefined,
            false,
            yard && act.kind === "move_to"
              ? {
                  stopOnStall: true,
                  ...(step.workshopDoor
                    ? { workshopDoor: step.workshopDoor }
                    : {}),
                  securePassage: (p) =>
                    room.permits(
                      { kind: "use", target: { kind: "block", position: p } },
                      "overworld",
                    ),
                }
              : guard
                ? act.kind === "place"
                  ? { confirmPlacement: guard }
                  : { confirmFeed: (held) => held === item && guard() }
                : undefined,
          );
          checkpoint("bedding-result-" + result.status);
          if (act.kind === "craft" && result.status !== "successful")
            checkpoint(
              "bedding-miss-" +
                (result.detail?.includes("missing ingredient")
                  ? "materials"
                  : result.detail?.includes("recipe")
                    ? "recipe"
                    : result.detail?.includes("window")
                      ? "window"
                      : "other"),
            );
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      if (op.kind === "sleep") {
        const bed = w.beds().find((b) => b.head.x !== base.x);
        checkpoint(
          [
            "bedding-check",
            Number(!!bed),
            Number(placed),
            Number(sheared),
            Number(picked),
            Number(crafted),
          ].join("-"),
        );
        if (
          !bed ||
          !placed ||
          !crafted ||
          (!noTable && !yard && (!sheared || !picked))
        )
          return false;
        const { head: h, foot: f } = bed;
        let check = " if entity @e[type=sheep,tag=wool_target]";
        if (camp)
          check =
            " if block -32 208 0 chest if block -32 208 2 red_bed if block -1 208 1 chest if block -1 208 0 furnace if block -1 208 -1 crafting_table if block 0 208 0 air";
        if (yard) {
          if (w.context().position.z <= 0 || h.z <= 0 || f.z <= 0) return false;
          if (wood && logs !== 3) return false;
          check = wood
            ? " if block 0 208 0 iron_door if block -2 208 5 crafting_table if block 0 208 -12 air if block 0 209 -12 air if block 0 210 -12 air"
            : " if block 0 208 0 iron_door if block -2 208 -7 crafting_table";
        }
        if (noTable) {
          if (!table) return false;
          check =
            ` if block ${table.x} ${table.y} ${table.z} crafting_table` +
            [table, h, f]
              .map((p) => ` if block ${p.x} ${p.y - 1} ${p.z} iron_block`)
              .join("");
        }
        await r.command(
          `execute store success score #rest fixture run execute if block ${h.x} ${h.y} ${h.z} white_bed[part=head,occupied=true] if block ${f.x} ${f.y} ${f.z} white_bed[part=foot]${check}`,
        );
        const occupied = await readScore(r, "#rest", "fixture");
        checkpoint(`bedding-occupied-${occupied}`);
        if (camp) {
          const start = w.context();
          if (
            occupied !== 1 ||
            !(await body.observe()).self.sleeping ||
            w.beds().length !== 2 ||
            start.stock.white_bed ||
            start.stock.oak_planks ||
            start.stock.oak_log !== 1
          )
            return false;
          for (
            let i = 0;
            i < 16 &&
            (w.context().day === start.day ||
              (await body.observe()).self.sleeping);
            i++
          )
            await delay(500);
          const state = roomSchema.parse(store.readRoom());
          if (
            w.context().day <= start.day ||
            (await body.observe()).self.sleeping ||
            !state.landmarks?.home ||
            key(state.landmarks.home) !== key(base) ||
            !state.forest ||
            key(state.forest.work) !== key(forest.work)
          )
            return false;
          checkpoint("work-bed-morning");
          for (let turn = 0; turn < 5; turn++) {
            const resume = room.provision(await body.observe(), () => false);
            checkpoint("work-bed-next-" + (resume?.op?.kind ?? "idle"));
            if (
              !resume?.op ||
              resume.bedding ||
              (resume.op.kind !== "equip" &&
                resume.op.kind !== "move_to" &&
                (resume.op.kind !== "craft" || resume.op.item !== "oak_planks"))
            )
              return false;
            await room.supply(
              resume,
              async (act) =>
                (await body.execute(act)).status === "successful"
                  ? body.observe()
                  : null,
              () => true,
            );
            if (resume.op.kind === "craft") break;
            await delay(500);
          }
          const boards = await readInventoryCount(
            r,
            bot,
            "oak_planks",
            "#wood",
            "fixture",
          );
          checkpoint(`work-bed-boards-${boards}`);
          return boards === 4 && w.beds().length === 2;
        }
        return (
          occupied === 1 &&
          (await body.observe()).self.sleeping &&
          w.beds().length === 1 &&
          !w.context().stock.white_bed
        );
      }
      await delay(550);
      const stock = w.context().stock;
      if (op.kind === "use" && step.shear)
        sheared =
          w
            .herd()
            .animals.some(
              (a) => a.uuid === step.shear?.uuid && a.fleece?.sheared,
            ) &&
          stock.shears === 1 &&
          !stock.iron_ingot;
      if (sheared && (stock.white_wool ?? 0) >= 3) picked = true;
      if (noTable && op.kind === "craft" && op.item === "crafting_table")
        madeTable = stock.crafting_table === 1;
      if (noTable && op.kind === "place" && op.item === "crafting_table") {
        if (
          !madeTable ||
          stock.crafting_table ||
          w.block(op.position) !== op.item
        )
          return false;
        table = op.position;
        checkpoint("bedding-table-placed");
      }
      if (op.kind === "craft" && op.item === "white_bed")
        crafted = stock.white_bed === 1 && (!noTable || !!table);
      checkpoint(
        [
          "bedding-stock",
          stock.white_wool ?? 0,
          stock.shears ?? 0,
          stock.white_bed ?? 0,
          stock.iron_ingot ?? 0,
        ].join("-"),
      );
      const head = step.bedHead;
      if (op.kind === "place" && head) {
        const found = w.beds().find((b) => key(b.head) === key(head));
        checkpoint(
          [
            "bedding-site",
            key(op.position),
            key(head),
            found ? key(found.foot) : "missing",
            found ? key(found.head) : "missing",
          ]
            .join("-")
            .replaceAll(",", "_"),
        );
        placed =
          !!found &&
          key(found.head) === key(head) &&
          key(found.foot) === key(op.position);
      }
    }
    return false;
  } finally {
    if (camp) await r.command("gamerule minecraft:advance_time false");
    store.close();
  }
}
