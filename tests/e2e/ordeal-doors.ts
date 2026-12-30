import { initial } from "../../src/control/outcomes.js";
import { cell } from "../../src/control/gallery.js";
import { setTimeout as delay } from "node:timers/promises";
import { key } from "../../src/minecraft/survey.js";
import type { ControlRoom } from "../../src/control/room.js";
import { workshopAccess } from "../../src/control/workshop-access.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";
import { checkpoint, makeRoom } from "./ordeal-shared.js";

export async function bedExitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    // Two closer beds across a gap. A third is on the same bank, one step up.
    for (const cmd of [
      "clear " + bot,
      "time set 14000",
      "fill -10 208 -21 -6 208 -18 stone",
      "fill 1 208 -21 15 208 -18 stone",
      "setblock 0 207 -20 stone",
      ...[-7, -9, 12].flatMap((x) => [
        `setblock ${x} 209 -19 red_bed[facing=north,part=foot] strict`,
        `setblock ${x} 209 -20 red_bed[facing=north,part=head] strict`,
      ]),
      "tp " + bot + " 0.5 208 -19.5 -90 0",
    ])
      await r.command(cmd);
    await delay(1250);
    const room = makeRoom(client, store);
    const s = client.survey;
    const start = s.context();
    checkpoint(`beds-found-${s.beds().length}`);
    if (s.beds().length !== 3 || start.tick < 12541 || start.health !== 20)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (const [i, x] of [-7, -9, 1, 12, 12].entries()) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint(`beds-${i}-${op?.kind ?? "none"}`);
      if (
        !step ||
        op?.kind !== (i === 4 ? "sleep" : "move_to") ||
        Math.floor(op.position.x) !== x
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      const results: boolean[] = [];
      await room.supply(
        step,
        async (action) => {
          // Match the normal dispatcher's facing check before using a bed.
          if (action.kind === "sleep") {
            const p = action.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const res = await body.execute(action);
          checkpoint("beds-" + res.status);
          results.push(res.status === "successful");
          return res.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      const success = i >= 2;
      if (
        results.length !== 1 ||
        results[0] !== success ||
        s.context().health !== 20
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      if (i < 4) {
        // Normal supply pauses for 500 ms after a failed move.
        // Read the landing after the jump rather than its apex.
        await delay(room.provisionDue ? 450 : 550);
        const pos = await readServerPosition(r, bot);
        checkpoint(`beds-pos-${Math.floor(pos.x)}-${Math.round(pos.y * 100)}`);
        if (
          i < 2
            ? Math.floor(pos.x) !== 0 || pos.y !== 208
            : i === 2
              ? pos.y !== 209 || Math.floor(pos.x) !== 1
              : pos.x < 10 || pos.y < 209 || pos.y > 209.6
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
    }
    await r.command(
      "execute store success score #rest fixture run execute if block 12 209 -20 red_bed[occupied=true]",
    );
    if (
      (await readScore(r, "#rest", "fixture")) !== 1 ||
      !(await body.observe()).self.sleeping
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("beds-slept");
  } finally {
    store.close();
    await r.command("time set 3000");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -10 207 -21 15 210 -18 air");
  }
}

export async function twinDoorsTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const s = client.survey;
  try {
    const room = makeRoom(client, store);
    const dimension = s.context().dimension;
    const wall = (block: string) =>
      r.command("fill 1 208 -20 1 209 -20 " + block);
    for (const scene of ["clear", "brief", "blocked", "clear-again"]) {
      checkpoint("twin-" + scene);
      for (const cmd of [
        "clear " + bot,
        "fill -25 207 -26 9 207 -14 bedrock",
        "fill -20 207 -23 0 211 -17 bedrock hollow",
        ...[0, -20].flatMap((x) =>
          ["lower", "upper"].map(
            (half, i) =>
              `setblock ${x} ${208 + i} -20 oak_door[half=${half},facing=${x === 0 ? "east" : "west"},hinge=right,open=false,powered=false] strict`,
          ),
        ),
        "setblock 6 208 -20 oak_log",
        "give " + bot + " stone_axe",
        "tp " + bot + " -4.5 208 -19.5 -90 0",
      ])
        await r.command(cmd);
      await wall(scene === "blocked" ? "bedrock" : "air");
      await delay(550);
      const start = await readServerPosition(r, bot);
      if (
        Math.abs(start.x + 4.5) > 0.05 ||
        start.y !== 208 ||
        s.block({ x: -1, y: 208, z: -20 }) !== "air" ||
        s.context().health !== 20 ||
        ![0, -20].every((x) => s.block({ x, y: 208, z: -20 }) === "oak_door")
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const trail = s.watchFootfalls();
      const t = Date.now();
      const route = { detour: false };
      const stop = body.onEvent((e) => {
        if (e.type !== "operation_path_updated") return;
        if (e.pathLength >= 30) route.detour = true;
        checkpoint(`twin-${e.status.toLowerCase()}-${e.pathLength}`);
      });
      let done = false;
      const interrupt = async () => {
        if (scene !== "brief") return;
        while (!done && s.context().position.x < -2.3) await delay(25);
        if (done) return;
        await wall("bedrock");
        checkpoint("twin-closed");
        await delay(450);
        await wall("air");
        checkpoint("twin-open");
      };
      const [result] = await Promise.all([
        body
          .execute(
            {
              kind: "move_to",
              position: { x: 5.5, y: 208, z: -19.5 },
              range: 0.6,
            },
            undefined,
            false,
            {
              securePassage: (p) =>
                room.permits(
                  { kind: "use", target: { kind: "block", position: p } },
                  dimension,
                ),
              terrain: () => room.navigation(dimension),
            },
          )
          .finally(() => {
            done = true;
            stop();
          }),
        interrupt(),
      ]);
      const steps = trail()?.steps ?? [];
      const west = Math.min(0, ...steps.map((p) => p[0]));
      checkpoint(
        `twin-${scene}-${result.status}-west${Math.abs(west)}-steps${steps.length}-ms${Date.now() - t}`,
      );
      const end = await readServerPosition(r, bot);
      if (
        (scene === "brief" && !route.detour) ||
        (scene !== "blocked" && (west < -5 || steps.length > 18)) ||
        result.status !== "successful" ||
        Math.abs(end.x - 5.5) > 0.7 ||
        end.y !== 208 ||
        !steps.some(
          ([x, , z]) => x === (scene === "blocked" ? -20 : 0) && z === -20,
        ) ||
        s.context().health !== 20
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      if (
        (
          await body.execute({
            kind: "dig",
            position: { x: 6, y: 208, z: -20 },
          })
        ).status !== "successful"
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      await delay(600);
      if (!s.context().stock.oak_log) {
        const drop = (
          await body.observe()
        ).perception.nearbyDroppedItems?.entities.find(
          (d) => d.droppedItem?.name === "oak_log",
        );
        if (drop)
          await body.execute({ kind: "collect_item", entityId: drop.id });
      }
      await delay(300);
      if (
        (await readInventoryCount(r, bot, "oak_log", "#wood", "fixture")) !== 1
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("twin-wood");
    }
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -25 207 -26 9 211 -14 air");
  }
}

export async function doorwayTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    const room = makeRoom(client, store);
    for (const cmd of [
      "clear " + bot,
      "fill -7 207 -22 7 207 -18 stone_bricks",
      "fill 0 208 -22 0 210 -18 stone_bricks",
      "setblock 0 208 -20 oak_door[half=lower,facing=east,hinge=right,open=false,powered=false] strict",
      "setblock 0 209 -20 oak_door[half=upper,facing=east,hinge=right,open=false,powered=false] strict",
      "tp " + bot + " 0.4875 208 -19.5967 90 0",
    ])
      await r.command(cmd);
    await delay(500);
    const initial = await readServerPosition(r, bot);
    const dimension = client.survey.context().dimension;
    if (
      Math.abs(initial.x - 0.4875) > 0.02 ||
      initial.y !== 208 ||
      client.survey.block({ x: 0, y: 208, z: -20 }) !== "oak_door" ||
      !room.navigation(dimension)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("doorway-start");
    const walk = async (x: number) => {
      const result = await body.execute(
        { kind: "move_to", position: { x, y: 208, z: -19.5 }, range: 0.6 },
        undefined,
        false,
        {
          securePassage: (position) =>
            room.permits(
              { kind: "use", target: { kind: "block", position } },
              dimension,
            ),
          terrain: () => room.navigation(dimension),
        },
      );
      const here = await readServerPosition(r, bot);
      checkpoint("doorway-" + result.status);
      if (
        result.status !== "successful" ||
        Math.abs(here.x - x) > 0.7 ||
        here.y !== 208
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    };
    await walk(-3.5);
    await walk(-5.5);
    await walk(3.5);
    checkpoint("doorway-return");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -7 207 -22 7 210 -18 air");
  }
}

// A long return can be selected before the entrance loads. The ordinary
// move ends within the chest radius while still outside the button wall.
export async function resumeOutsideTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  mode:
    | "mine"
    | "signed"
    | "pause"
    | "interrupted"
    | "relay"
    | "reserve"
    | "night-timber"
    | "timber"
    | "fuel" = "pause",
) {
  const mine = mode !== "pause";
  const fuel = mode === "fuel";
  const night = mode === "night-timber";
  const timber = mode === "timber" || night || fuel;
  const reserve = mode === "reserve";
  const relay = mode === "relay" || timber || reserve;
  const interrupted = mode === "interrupted";
  const signed = mode === "signed" || interrupted;
  // Leave a fresh working face beyond the visited treads.
  const depth = interrupted ? 25 : 19;
  const bottom = 209 - depth;
  const labels = async () => {
    for (const y of [208, 209]) {
      await r.command(
        `execute store success score #label fixture run execute if block 0 ${y} 5 chest if block 0 ${y} 4 oak_wall_sign[facing=north] if data block 0 ${y} 4 {front_text:{messages:['','資材','','']}}`,
      );
      if ((await readScore(r, "#label", "fixture")) !== 1)
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    checkpoint("signed-exit-intact");
  };
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 208, z: relay ? 7 : 5 };
  const dimension = "overworld";
  const entry = { x: 0, y: bottom, z: -depth };
  const work = { ...entry, x: 4 };
  const chest = { ...work, z: work.z - 1 };
  const table = { ...work, z: work.z + 1 };
  const repair = { x: 4, y: 208, z: 5 };
  const memory = (position: typeof home) => ({
    dimension,
    position,
    at: Date.now(),
    stock: {},
    space: {},
  });
  store.writeRoom(
    roomSchema.parse({
      // Isolate route selection from the independent lighting survey.
      locks: mine ? [] : ["place"],
      ...(mine
        ? {
            experience: {
              ...initial(dimension, Date.now()),
              ...(reserve
                ? {
                    depart: Date.now(),
                    descended: true,
                    galleries: [
                      {
                        y: 154,
                        line: entry.z,
                        alongX: true,
                        low: 40,
                        high: 45,
                      },
                    ],
                  }
                : fuel
                  ? {}
                  : { alarm: "無収穫の調査が継続" }),
            },
          }
        : {}),
      prospect: mine
        ? Array.from({ length: 12 }, (_, i) => ({ x: 21 + i, y: 208, z: -8 }))
        : [],
      landmarks:
        reserve || night ? { home, bed: { x: -2, y: 208, z: 5 } } : { home },
      storageMemory: relay ? [memory(home), memory(chest)] : [memory(home)],
      ...(relay
        ? {
            relay: {
              dimension,
              work,
              entry,
              chest,
              crafting_table: table,
              placed: ["chest", "crafting_table"],
              visits: 1,
              cache: { at: Date.now(), stock: {} },
            },
            repairs:
              fuel || reserve
                ? []
                : [
                    {
                      dimension,
                      position: repair,
                      item: "cobblestone",
                      evidence: "blast",
                      at: Date.now() - 30000,
                    },
                  ],
          }
        : {}),
    }),
  );
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      ...(mine ? [] : ["fill -34 207 -35 34 207 -2 grass_block"]),
      `fill -3 207 -1 3 207 ${home.z + 1} iron_block`,
      `fill -3 207 0 3 211 ${home.z + 1} iron_block hollow`,
      "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
      "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
      "setblock -1 209 -1 stone_button[face=wall,facing=north]",
      "setblock 1 209 1 stone_button[face=wall,facing=south]",
      `setblock 0 208 ${home.z} chest`,
      // Keep the bot on the workshop floor while the extended staircase
      // is under construction. The outdoor landing is still air here.
      "tp " + bot + (reserve ? " 0.5 208 1.5 180 0" : " 0.5 208 -6.5 0 0"),
      "clear " + bot,
      ...[
        ...(mode === "timber" || night ? [] : ["iron_pickaxe"]),
        "iron_sword",
        "iron_shovel",
        "iron_axe",
        ...(fuel
          ? ["raw_iron 25", "iron_ingot", "stone_pickaxe 2", "stick"]
          : ["iron_hoe"]),
        "bread 12",
        fuel || reserve ? "torch 148" : "torch 48",
        ...(reserve ? ["raw_iron 23"] : []),
        ...(timber ? [] : ["stick 8", "stone_pickaxe 2"]),
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    if (signed) {
      // The only adjacent approach to the stacked store has a label
      // at both foot and head height. A route around it cannot seed the room.
      for (const y of [208, 209]) {
        await r.command(`setblock 0 ${y} 5 chest[facing=north]`);
        await r.command(
          `setblock 0 ${y} 4 oak_wall_sign[facing=north]{front_text:{messages:['','資材','','']}}`,
        );
      }
      for (const x of [-1, 1]) await r.command(`setblock ${x} 208 5 furnace`);
      await labels();
    }
    if (mine) {
      for (let i = 2; i <= depth; i++) {
        const y = 209 - i;
        await r.command(`fill -1 ${y - 3} ${-i} 1 ${y - 1} ${-i} stone`);
        if ((i - 1) % 6 === 0) await r.command(`setblock 0 ${y} ${-i} torch`);
      }
      await r.command(
        `fill -2 ${bottom - 5} ${-depth - 6} 2 ${bottom + 4} ${-depth - 1} stone`,
      );
      if (relay) {
        // The old workshop is still usable but has no furnace or supplies.
        // Its two alcoves flank a short, level branch off the lowest tread.
        for (const cmd of [
          `fill 2 ${bottom - 3} ${entry.z} 4 ${bottom - 1} ${entry.z} stone`,
          `fill 4 ${bottom - 1} ${chest.z} 4 ${bottom - 1} ${table.z} stone`,
          ...(reserve
            ? []
            : [
                `fill 5 ${bottom - 4} ${entry.z - 2} 9 ${bottom + 4} ${entry.z + 2} stone`,
              ]),
          `setblock 4 ${bottom} ${chest.z} chest`,
          `setblock 4 ${bottom} ${table.z} crafting_table`,
          `setblock 3 ${bottom} ${entry.z} torch`,
          "setblock 2 208 5 crafting_table",
          "setblock 4 207 5 stone",
        ])
          await r.command(cmd);
      }
      if (night) {
        await r.command(
          "setblock -2 208 6 red_bed[facing=north,part=foot] strict",
        );
        await r.command(
          "setblock -2 208 5 red_bed[facing=north,part=head] strict",
        );
        await r.command("gamerule minecraft:advance_time true");
        await r.command("time set 14000");
      }
      if (timber) {
        // The tree is reachable from the west side of the landing. Keep
        // the lit descent open so that it remains an alternative route.
        await r.command("fill -12 207 -12 -2 207 -2 grass_block");
        await r.command("fill -7 208 -6 -7 210 -6 oak_log");
        await r.command("fill -8 211 -7 -6 211 -5 oak_leaves[persistent=true]");
      }
      if (reserve) {
        // Continue east from the relay to the remembered iron-level gallery.
        for (let x = 5; x <= 40; x++) {
          const y = bottom - (x - work.x);
          await r.command(`fill ${x} ${y - 3} -20 ${x} ${y - 1} -18 stone`);
          if ((x - work.x) % 6 === 0)
            await r.command(`setblock ${x} ${y} -19 torch`);
        }
        for (const cmd of [
          "fill 41 151 -21 49 158 -17 stone",
          "fill 41 154 -19 45 156 -19 air",
          "setblock 44 154 -19 torch",
          "setblock -2 208 6 red_bed[facing=north,part=foot] strict",
          "setblock -2 208 5 red_bed[facing=north,part=head] strict",
          `item replace entity ${bot} weapon.offhand with shield`,
        ])
          await r.command(cmd);
      }
      if (fuel || reserve) {
        // A usable surface furnace and a full mining kit isolate the
        // missing fuel from the independent pickaxe and repair errands.
        for (const cmd of [
          "setblock -2 208 4 furnace[facing=east]",
          ...(fuel ? ["setblock -5 207 -6 sea_lantern"] : []),
          `item replace entity ${bot} armor.head with iron_helmet`,
          `item replace entity ${bot} armor.chest with iron_chestplate`,
          `item replace entity ${bot} armor.legs with iron_leggings`,
          `item replace entity ${bot} armor.feet with iron_boots`,
        ])
          await r.command(cmd);
      }
      if (!reserve)
        await r.command(
          `tp ${bot} 0.5 208 ${night ? -0.5 : relay ? 1.5 : 3.5} 180 0`,
        );
      if (!timber)
        await r.command(
          "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
        );
      await r.command("setblock 0 210 3 sea_lantern");
    }
    await delay(700);
    const room = makeRoom(client, store);
    type Work = Parameters<ControlRoom["supply"]>[0];
    const next = async () => room.provision(await body.observe(), () => false);
    const walk = async (step: Work) => {
      const result = { moved: false };
      await room.supply(
        step,
        async (op) => {
          if (op.kind !== "move_to") return null;
          const res = await body.execute(op, undefined, false, {
            ...(step.timberWater
              ? { timberWater: step.timberWater }
              : { terrain: () => room.navigation(dimension) }),
            ...(step.workshopDoor ? { workshopDoor: step.workshopDoor } : {}),
            securePassage: (position) =>
              room.permits(
                { kind: "use", target: { kind: "block", position } },
                dimension,
              ),
          });
          result.moved = res.status === "successful";
          return result.moved ? body.observe() : null;
        },
        () => true,
      );
      if (!result.moved) throw new SmokeError("MOVE_NOT_CONFIRMED");
      return cell(await readServerPosition(r, bot));
    };
    if (mine) {
      const visits = () => roomSchema.parse(store.readRoom()).prospect;
      if (interrupted) {
        for (const cross of [false, true]) {
          const step = await next();
          checkpoint("interrupted-start-" + (step?.op?.kind ?? "idle"));
          if (step?.workshopDoor?.cross !== cross || "survey" in step)
            return false;
          await walk(step);
          await delay(500);
          const at = cell(await readServerPosition(r, bot));
          if (at.x !== 0 || at.z !== (cross ? -1 : 1)) return false;
        }
        // Supply the interrupted itinerary only. The same live room must
        // record each real arrival and later choose its own way out again.
        const treads = [200, 197, 192].map((y) => ({ x: 0, y, z: y - 209 }));
        let previous = 208;
        for (const survey of treads) {
          await walk({
            phase: "survey",
            survey,
            returning: false,
            stairSteps: previous - survey.y,
            op: {
              kind: "move_to",
              position: { x: 0.5, y: survey.y, z: survey.z + 0.5 },
              range: 0.45,
            },
          });
          await delay(350);
          const at = cell(await readServerPosition(r, bot));
          checkpoint("interrupted-tread-" + String(at.y));
          if (key(at) !== key(survey)) return false;
          previous = at.y;
        }
        const retained = () =>
          visits().slice(-3).map(key).join(";") === treads.map(key).join(";");
        if (!retained()) return false;
        await r.command("give " + bot + " oak_log 1");
        await r.command("give " + bot + " oak_planks 4");
        await r.command("setblock 2 208 3 crafting_table");
        checkpoint("interrupted-supply");
        // A supply errand uses the workshop entrance without completing
        // the iron survey. Never mark these movements as survey returns.
        for (const cross of [false, true]) {
          const step = workshopAccess(
            roomSchema.parse(store.readRoom()),
            client.survey,
            client.survey.context(),
            { kind: "move_to", position: home, range: 2 },
          );
          checkpoint(
            "interrupted-back-" +
              (step?.workshopDoor.cross ? "cross" : step ? "approach" : "none"),
          );
          if (step?.workshopDoor.cross !== cross) return false;
          await walk(step);
          await delay(500);
          const at = cell(await readServerPosition(r, bot));
          if (at.x !== 0 || at.z !== (cross ? 1 : -1)) return false;
        }
        await walk({
          phase: "workshop",
          op: {
            kind: "move_to",
            position: { x: 0.5, y: 208, z: 3.5 },
            range: 0.45,
          },
        });
        await delay(350);
        if (key(cell(await readServerPosition(r, bot))) !== "0,208,3")
          return false;
        const count = (item: string) =>
          readInventoryCount(r, bot, item, "#errand", "fixture");
        if (
          (await count("oak_log")) !== 1 ||
          (await count("oak_planks")) !== 4 ||
          (await count("chest")) !== 0
        )
          return false;
        for (const item of ["oak_planks", "chest"]) {
          await room.supply(
            {
              phase: "workshop",
              op: { kind: "craft", item, count: 1 },
            },
            async (op) => {
              const result = await body.execute(op);
              checkpoint("interrupted-craft-" + item + "-" + result.status);
              if (result.status !== "successful")
                throw new SmokeError("CRAFT_NOT_CONFIRMED");
              await delay(500);
              return body.observe();
            },
            () => true,
          );
        }
        if (
          (await count("chest")) !== 1 ||
          (await count("oak_log")) !== 0 ||
          (await count("oak_planks")) !== 0 ||
          !retained()
        )
          return false;
        checkpoint("interrupted-workshop");
        await labels();
      }
      if (relay) {
        const c = client.survey.context();
        await r.command(
          `execute store success score #relay fixture run execute if block 4 ${bottom} ${chest.z} chest unless data block 4 ${bottom} ${chest.z} Items[0] if block 4 ${bottom} ${table.z} crafting_table if block 0 208 0 iron_door[open=false] if block 4 208 5 air`,
        );
        if (
          (await readScore(r, "#relay", "fixture")) !== 1 ||
          key(cell(await readServerPosition(r, bot))) !==
            (night ? "0,208,-1" : "0,208,1") ||
          c.health !== 20 ||
          c.food !== 20 ||
          (timber
            ? !c.stock.iron_axe ||
              (!fuel &&
                (c.stock.stick ||
                  Object.keys(c.stock).some((name) =>
                    name.endsWith("_pickaxe"),
                  ))) ||
              Object.keys(c.stock).some((name) =>
                /_(?:log|planks)$/u.test(name),
              ) ||
              client.survey.block({ x: -7, y: 208, z: -6 }) !== "oak_log"
            : !c.stock.iron_pickaxe) ||
          (c.stock.bread ?? 0) < 8 ||
          (c.stock.torch ?? 0) < 24 ||
          (c.stock.raw_iron ?? 0) !== (fuel ? 25 : reserve ? 23 : 0) ||
          (c.stock.iron_ingot ?? 0) !== (fuel ? 1 : 0) ||
          c.stock.cobblestone
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        if (
          fuel &&
          (c.stock.stick !== 1 ||
            c.stock.stone_pickaxe !== 2 ||
            c.stock.iron_pickaxe !== 1 ||
            c.stock.torch !== 148 ||
            c.stock.bread !== 12 ||
            c.stock.coal ||
            c.stock.charcoal ||
            c.stock.shield ||
            c.stock.iron_hoe ||
            client.survey.wornArmor().length !== 4 ||
            client.survey.block({ x: -2, y: 208, z: 4 }) !== "furnace")
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        if (reserve) {
          if (
            !c.stock.iron_sword ||
            !c.stock.iron_axe ||
            !c.stock.iron_shovel ||
            !c.stock.iron_hoe ||
            client.survey.wornArmor().length !== 4 ||
            client.survey.block({ x: -2, y: 208, z: 4 }) !== "furnace" ||
            (await readInventoryCount(
              r,
              bot,
              "raw_iron",
              "#ore",
              "fixture",
            )) !== 23
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          checkpoint("reserve-exit-ready");
        } else if (fuel) checkpoint("fuel-exit-ready");
        else checkpoint(timber ? "timber-exit-ready" : "relay-departure-ready");
      }
      if (night) {
        const start = client.survey.context();
        if (
          start.tick < 12541 ||
          !client.survey
            .beds()
            .some((b) => key(b.head) === "-2,208,5" && !b.occupied)
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const enter = await next();
        checkpoint(
          `night-timber-start-${start.tick}-${enter?.workshopDoor?.cross ? "enter" : (enter?.op?.kind ?? "idle")}`,
        );
        if (!enter?.workshopDoor?.cross) return false;
        await walk(enter);
        await delay(500);
        if (key(cell(await readServerPosition(r, bot))) !== "0,208,1")
          return false;
        const approach = await next();
        if (
          approach?.op?.kind !== "move_to" ||
          !("bed" in approach) ||
          key(approach.bed) !== "-2,208,5"
        )
          return false;
        await walk(approach);
        await delay(500);
        const rest = await next();
        if (rest?.op?.kind !== "sleep" || key(rest.op.position) !== "-2,208,5")
          return false;
        await room.supply(
          rest,
          async (op) => {
            if (op.kind !== "sleep") return null;
            const p = op.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
            return (await body.execute(op)).status === "successful"
              ? body.observe()
              : null;
          },
          () => true,
        );
        await r.command(
          "execute store success score #rest fixture run execute if block -2 208 5 red_bed[occupied=true]",
        );
        if (
          (await readScore(r, "#rest", "fixture")) !== 1 ||
          !(await body.observe()).self.sleeping ||
          roomSchema.parse(store.readRoom()).rested !== start.day
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("night-timber-asleep");
        for (
          let i = 0;
          i < 16 &&
          (client.survey.context().tick >= 12541 ||
            (await body.observe()).self.sleeping);
          i++
        )
          await delay(500);
        const morning = client.survey.context();
        checkpoint("night-timber-morning-" + String(morning.tick));
        if (
          morning.day <= start.day ||
          morning.tick >= 12541 ||
          (await body.observe()).self.sleeping
        )
          return false;
      }
      const before = visits().length;
      for (const cross of relay && !night ? [true] : [false, true]) {
        const step = await next();
        checkpoint(
          "mine-exit-" +
            (step?.workshopDoor
              ? step.workshopDoor.cross
                ? "cross"
                : "approach"
              : (step?.op?.kind ?? "none")),
        );
        if (reserve) {
          const row = room.decisions[0];
          if (
            !row ||
            row.needs.length ||
            row.nearest !== null ||
            !roomSchema.parse(store.readRoom()).experience?.depart
          )
            return false;
          if (
            !row.checks.some((check) => check.detail === "備蓄まで残り 105 個")
          )
            return false;
          checkpoint("reserve-exit-equipped");
        }
        if (step?.workshopDoor?.cross !== cross || "survey" in step)
          return false;
        await walk(step);
        // Read the settled body, not the server tick immediately after
        // the movement packet. The next decision uses this same position.
        await delay(500);
        const at = cell(await readServerPosition(r, bot));
        checkpoint(
          "mine-exit-cell-" +
            key(at).replaceAll(",", "-") +
            "-visits-" +
            String(visits().length - before),
        );
        if (
          at.x !== 0 ||
          at.z !== (cross ? -1 : 1) ||
          visits().length !== before
        )
          return false;
      }
      if (timber) {
        const logs = () =>
          readInventoryCount(r, bot, "oak_log", "#timber", "fixture");
        if (await logs()) throw new SmokeError("WORLD_FIXTURE_FAILED");
        let cuts = 0;
        const batch = { processed: false };
        for (let i = 0; i < (fuel ? 18 : 12); i++) {
          const step = await next();
          checkpoint("timber-exit-" + (step?.op?.kind ?? "idle"));
          if (
            !step?.op ||
            (step.workshopDoor && !(fuel && cuts === 3)) ||
            step.survey
          )
            return false;
          if (step.op.kind === "move_to") {
            const at = await walk(step);
            if (fuel && at.y < 207) return false;
          } else {
            await room.supply(
              step,
              async (op, _phase, expected, confirmDig) => {
                if (op.kind === "dig") {
                  const p = op.position;
                  if (
                    p.x !== -7 ||
                    p.z !== -6 ||
                    expected !== "oak_log" ||
                    !confirmDig
                  )
                    throw new SmokeError("WORLD_FIXTURE_FAILED");
                  // Match the runtime's aim before checking the actual log.
                  await body.execute({
                    kind: "look",
                    target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
                  });
                } else if (fuel && op.kind === "craft") {
                  if (op.item !== "oak_planks" || cuts !== 3 || !(await logs()))
                    throw new SmokeError("JOURNEY_INCOMPLETE");
                } else if (op.kind !== "equip" && op.kind !== "collect_item")
                  throw new SmokeError("JOURNEY_INCOMPLETE");
                const result = await body.execute(
                  op,
                  undefined,
                  op.kind === "dig",
                  confirmDig ? { confirmDig } : undefined,
                );
                if (result.status !== "successful") {
                  // A falling log can be picked up before collection starts.
                  if (op.kind === "collect_item") return null;
                  throw new SmokeError("JOURNEY_INCOMPLETE");
                }
                if (op.kind === "dig") cuts++;
                if (op.kind === "craft") batch.processed = true;
                return body.observe();
              },
              () => true,
            );
          }
          await delay(650);
          if (cuts !== 3 || (fuel && !batch.processed)) continue;
          const held = await logs();
          if (fuel) {
            const count = (item: string) =>
              readInventoryCount(r, bot, item, "#fuel", "fixture");
            const boards = await count("oak_planks");
            checkpoint(`fuel-exit-logs-${held}-planks-${boards}`);
            if (
              boards !== 4 ||
              (await count("raw_iron")) !== 25 ||
              (await count("iron_ingot")) !== 1
            )
              return false;
          } else {
            if (!held) continue;
            const follow = await next();
            checkpoint(
              `timber-exit-logs-${held}-next-${follow?.op?.kind ?? "idle"}`,
            );
            if (!follow?.op) return false;
          }
          await r.command(
            `execute store success score #intact fixture run execute if block -7 208 -6 air if block -7 209 -6 air if block -7 210 -6 air if block 0 208 0 iron_door[open=false] if block 0 209 0 iron_door if block -1 209 -1 stone_button if block 1 209 1 stone_button if block -1 208 0 iron_block if block 1 208 0 iron_block if block 0 208 ${home.z} chest if block 2 208 5 crafting_table if block 4 ${bottom} ${chest.z} chest if block 4 ${bottom} ${table.z} crafting_table${fuel ? " if block -2 208 4 furnace" : ""}`,
          );
          return (await readScore(r, "#intact", "fixture")) === 1;
        }
        return false;
      }
      let cut: Awaited<ReturnType<typeof next>>;
      if (reserve) {
        let y = home.y;
        for (let leg = 0; leg < 7; leg++) {
          cut = await next();
          if (cut?.op?.kind !== "move_to") break;
          if (cut.returning || cut.workshopDoor) return false;
          const at = await walk(cut);
          checkpoint("reserve-exit-depth-" + String(at.y));
          if (at.y > y || at.y < 154) return false;
          y = at.y;
          await delay(550);
        }
        if (y > bottom) return false;
      } else {
        const down = await next();
        checkpoint(
          "mine-exit-plan-" +
            (down?.survey ? String(down.survey.y) : (down?.op?.kind ?? "none")),
        );
        if (
          !down?.survey ||
          (!("stairSteps" in down) &&
            !(relay && key(down.survey) === key(work))) ||
          down.returning ||
          down.survey.y !== bottom
        )
          return false;
        const at = await walk(down);
        checkpoint("mine-exit-depth-" + String(at.y));
        if (
          at.y !== bottom ||
          at.z !== -depth ||
          (relay && (at.x !== down.survey.x || at.x < 0 || at.x > work.x)) ||
          visits().length !== before + 1 ||
          visits().at(-1)?.y !== bottom
        )
          return false;
        await delay(550);
        cut = await next();
      }
      if (cut?.op?.kind === "equip") {
        checkpoint("mine-exit-equip");
        await room.supply(
          cut,
          async (op) =>
            (await body.execute(op)).status === "successful"
              ? body.observe()
              : null,
          () => true,
        );
        await delay(550);
        cut = await next();
      }
      checkpoint("mine-exit-cut-" + (cut?.op?.kind ?? "none"));
      if (cut?.op?.kind !== "dig") {
        checkpoint(
          "mine-exit-stop-" +
            (cut?.returning ? "return" : cut?.survey ? "survey" : "other"),
        );
        return false;
      }
      const p = cut.op.position;
      const sideFace = relay && p.x === work.x + 1 && p.z === work.z;
      if (
        (reserve
          ? p.y > bottom + 2 || !cut.probe
          : !sideFace && p.z !== -depth - 1) ||
        client.survey.block(p) !== "stone"
      )
        return false;
      const evidence = { dug: false };
      await room.supply(
        cut,
        async (op, _phase, _expected, confirmDig) => {
          const result = await body.execute(
            op,
            undefined,
            false,
            confirmDig ? { confirmDig } : undefined,
          );
          if (result.status !== "successful") return null;
          if (op.kind === "dig" && key(op.position) === key(p))
            evidence.dug = true;
          return body.observe();
        },
        () => true,
      );
      await delay(550);
      await r.command(
        `execute store success score #mine fixture run execute if block ${p.x} ${p.y} ${p.z} air if block 0 208 0 iron_door if block -1 209 -1 stone_button if block 1 209 1 stone_button`,
      );
      const intact = await readScore(r, "#mine", "fixture");
      const follow = await next();
      checkpoint(
        "mine-exit-" +
          (evidence.dug ? "dug" : "missed") +
          "-" +
          String(intact) +
          "-" +
          (follow?.op?.kind ?? "none"),
      );
      if (signed) await labels();
      if (relay) {
        const state = roomSchema.parse(store.readRoom());
        await r.command(
          `execute store success score #relay fixture run execute if block 4 ${bottom} ${chest.z} chest if block 4 ${bottom} ${table.z} crafting_table if block 0 208 ${home.z} chest if block 4 208 5 air`,
        );
        if (
          (await readScore(r, "#relay", "fixture")) !== 1 ||
          !state.relay ||
          key(state.relay.work) !== key(work) ||
          (reserve
            ? state.repairs.length > 0
            : !state.repairs.some((job) => key(job.position) === key(repair)))
        )
          return false;
      }
      if (reserve) {
        await r.command(
          "execute store success score #intact fixture run execute if block 0 208 0 iron_door[open=false] if block 0 209 0 iron_door if block -1 208 0 iron_block if block 1 208 0 iron_block if block -2 208 4 furnace if block 2 208 5 crafting_table if block -2 208 5 red_bed",
        );
        const ore = await readInventoryCount(
          r,
          bot,
          "raw_iron",
          "#ore",
          "fixture",
        );
        checkpoint("reserve-exit-ore-" + String(ore));
        if (ore !== 23 || (await readScore(r, "#intact", "fixture")) !== 1)
          return false;
      }
      return evidence.dug && intact === 1 && !!follow?.op && !follow.returning;
    }
    // Initialize a real prospect, then exercise a completed return through
    // the travel executor. No further destinations are supplied by the test.
    const start = await next();
    checkpoint("resume-start-" + (start?.op?.kind ?? "none"));
    if (
      !start ||
      !("survey" in start) ||
      !("returning" in start) ||
      start.returning
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const arrived = await walk({
      phase: "return",
      survey: home,
      returning: true,
      op: {
        kind: "move_to",
        position: { x: 0.5, y: 208, z: 3.5 },
        range: 0.45,
      },
    });
    if (arrived.z !== 3) throw new SmokeError("WORLD_FIXTURE_FAILED");
    const back = Date.now();
    const visits = () => roomSchema.parse(store.readRoom()).prospect.length;
    const count = visits();
    await delay(1500);
    const early = await next();
    checkpoint("resume-early-" + (early?.op?.kind ?? "none"));
    if (early?.op) return false;
    await delay(20100);
    for (const cross of [false, true]) {
      const step = await next();
      checkpoint(
        "resume-" +
          (step?.workshopDoor
            ? step.workshopDoor.cross
              ? "cross"
              : "approach"
            : (step?.op?.kind ?? "none")),
      );
      if (step?.workshopDoor?.cross !== cross || "survey" in step) return false;
      const actual = await walk(step);
      checkpoint(
        "resume-position-" +
          key(actual).replaceAll(",", "-") +
          "-visits-" +
          String(visits() - count),
      );
      if (actual.x !== 0 || actual.z !== (cross ? -1 : 1) || visits() !== count)
        return false;
      await delay(500);
    }
    const retry = await next();
    checkpoint(
      "resume-retry-" +
        (retry?.op?.kind ?? "none") +
        (retry && "restartFrom" in retry
          ? "-restart"
          : retry?.inspection
            ? "-inspect"
            : retry?.workshopDoor
              ? "-door"
              : "-other"),
    );
    if (
      !retry ||
      !("restartFrom" in retry) ||
      !("survey" in retry) ||
      retry.op?.kind !== "move_to" ||
      retry.op.position.z >= -1
    )
      return false;
    const target = cell(retry.op.position);
    const actual = await walk(retry);
    const elapsed = Date.now() - back;
    checkpoint("resume-arrived-" + String(Math.round(elapsed / 1000)));
    if (
      elapsed >= 180000 ||
      Math.hypot(
        actual.x - target.x,
        actual.y - target.y,
        actual.z - target.z,
      ) > retry.op.range ||
      !roomSchema
        .parse(store.readRoom())
        .prospect.some((p) => key(p) === key(target))
    )
      return false;
    await delay(650);
    const follow = await next();
    checkpoint(
      "resume-follow-" +
        (follow?.workshopDoor
          ? "door"
          : follow && "returning" in follow
            ? follow.returning
              ? "return"
              : "survey"
            : (follow?.op?.kind ?? "none")),
    );
    await r.command(
      "execute store success score #restart fixture run execute if block 0 208 0 iron_door[open=false] if block -1 209 -1 stone_button if block 1 209 1 stone_button",
    );
    const intact = await readScore(r, "#restart", "fixture");
    checkpoint("resume-door-" + String(intact));
    return (
      follow?.op?.kind === "move_to" &&
      "returning" in follow &&
      !follow.returning &&
      !follow.workshopDoor &&
      intact === 1
    );
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    if (night) {
      await r.command("gamerule minecraft:advance_time false");
      await r.command("time set 3000");
    }
    if (reserve) await r.command("fill 5 151 -21 49 191 -17 air");
    if (timber)
      await r.command("kill @e[type=item,x=-12,y=207,z=-12,dx=10,dy=5,dz=10]");
    if (mine)
      await r.command(`fill -2 ${bottom - 5} ${-depth - 6} 2 208 -2 air`);
    if (relay)
      await r.command(
        `fill 3 ${bottom - 4} ${entry.z - 2} 9 ${bottom + 4} ${entry.z + 2} air`,
      );
    await r.command(`fill -34 207 -35 34 211 ${home.z + 1} air`);
  }
}

export async function surveyDoorTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: 0, y: 208, z: 5 },
    survey = { x: -1, y: 208, z: 1 };
  store.writeRoom(roomSchema.parse({ landmarks: { home } }));
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      "fill -3 207 -7 3 207 6 iron_block",
      "fill -3 207 0 3 211 6 iron_block hollow",
      "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
      "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
      "setblock -1 209 -1 stone_button[face=wall,facing=north]",
      "setblock 1 209 1 stone_button[face=wall,facing=south]",
      "setblock -1 208 1 chest",
      "setblock -1 209 1 hopper",
      "setblock 1 208 2 crafting_table",
      "setblock 0 208 5 chest",
      "item replace block 0 208 5 container.0 with bread 6",
      "tp " + bot + " -1.5 208 -5.5 0 0",
      "clear " + bot,
      "give " + bot + " wooden_pickaxe",
      "give " + bot + " wooden_sword",
    ])
      await r.command(cmd);
    await delay(700);
    const room = makeRoom(client, store);
    let crossed = false;
    for (let turn = 0; turn < 10; turn++) {
      const step: Parameters<ControlRoom["supply"]>[0] | undefined =
        turn === 0
          ? {
              phase: "資材の探索を終え拠点に戻る",
              op: {
                kind: "move_to",
                position: { x: -0.5, y: 208, z: 1.5 },
                range: 2.8,
              },
              survey,
              returning: true,
            }
          : room.provision(await body.observe(), () => false);
      if (!step?.op) {
        checkpoint("survey-door-no-step");
        return false;
      }
      const gate = step.workshopDoor;
      if (turn === 1 && !gate) {
        checkpoint("survey-door-other-" + step.op.kind);
        return false;
      }
      if (crossed && gate) return false;
      await room.supply(
        step,
        async (op) => {
          if (op.kind === "open_window" && op.target.kind === "block") {
            if (!crossed) return null;
            const p = op.target.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const result = await body.execute(
            op,
            undefined,
            false,
            op.kind === "move_to"
              ? {
                  ...(gate ? { workshopDoor: gate } : {}),
                  securePassage: (p) =>
                    room.permits(
                      { kind: "use", target: { kind: "block", position: p } },
                      "overworld",
                    ),
                }
              : undefined,
          );
          checkpoint(
            "survey-door-" +
              (gate ? (gate.cross ? "cross" : "approach") : op.kind) +
              "-" +
              result.status,
          );
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      const actual = cell(await readServerPosition(r, bot));
      if (turn === 0) {
        checkpoint("survey-door-outside-" + String(actual.z));
        if (actual.z !== -1) return false;
        const live = workshopAccess(
          roomSchema.parse(store.readRoom()),
          client.survey,
          client.survey.context(),
          step.op,
        );
        checkpoint(
          "survey-door-leg-" +
            (live?.workshopDoor
              ? live.workshopDoor.cross
                ? "cross"
                : "approach"
              : "none"),
        );
      }
      if (gate?.cross) {
        if (actual.z !== 1 || actual.x !== 0 || actual.y !== 208) return false;
        crossed = true;
      }
      if (
        crossed &&
        (await readInventoryCount(r, bot, "bread", "#doorFood", "fixture")) > 0
      ) {
        await delay(1300);
        await r.command(
          "execute store success score #doorFood fixture run execute if block 0 208 0 iron_door[open=false] if block -1 209 -1 stone_button if block 1 209 1 stone_button",
        );
        return (
          actual.z >= 1 && (await readScore(r, "#doorFood", "fixture")) === 1
        );
      }
      await delay(650);
    }
    return false;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -3 207 -7 3 211 6 air");
  }
}

export async function raisedTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  distant = false,
  broken = false,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: 2, y: 208, z: 5 };
  store.writeRoom(roomSchema.parse({ landmarks: { home } }));
  try {
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      "fill -12 201 -12 12 201 12 grass_block",
      ...Array.from(
        { length: 6 },
        (_, i) => `fill -9 202 ${-7 + i} 9 ${202 + i} -2 dirt`,
      ),
      "fill -3 207 -1 3 207 6 oak_planks",
      "fill -3 207 0 3 211 6 oak_planks hollow",
      ...(!distant && !broken ? ["fill -2 207 3 2 207 3 iron_block"] : []),
      "setblock 0 208 0 iron_door[half=lower,facing=south,hinge=left]",
      "setblock 0 209 0 iron_door[half=upper,facing=south,hinge=left]",
      "setblock -1 209 -1 stone_button[face=wall,facing=north]",
      ...(broken
        ? []
        : ["setblock 1 209 1 stone_button[face=wall,facing=south]"]),
      "setblock -2 208 5 crafting_table",
      "setblock 2 208 5 chest",
      "item replace block 2 208 5 container.0 with bread 6",
      ...(distant ? ["fill -4 207 -46 4 207 -2 grass_block"] : []),
      "tp " +
        bot +
        (distant
          ? broken
            ? " 2.5 208 -17.5 0 0"
            : " 2.5 208 -41.5 0 0"
          : " 2.5 202 5.5 180 0"),
      "clear " + bot,
      "give " + bot + " wooden_pickaxe",
      "give " + bot + " wooden_sword",
      ...(broken ? ["give " + bot + " oak_log"] : []),
    ])
      await r.command(cmd);
    await delay(1100);
    const room = makeRoom(client, store),
      w = client.survey;
    if (
      !w.baseChests().some((p) => key(p) === key(home)) ||
      w.block({ x: 0, y: 208, z: 0 }) !== "iron_door" ||
      w.context().stock.bread ||
      w.context().position.y !== (distant ? 208 : 202) ||
      (distant && w.context().position.z > (broken ? -17 : -41))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let entered = false;
    let approached = false;
    let supplied = false,
      exited = false,
      placed = 0;
    for (let turn = 0; turn < (broken ? 22 : 12); turn++) {
      // After taking food, request an outside leg then a second entry.
      const step = supplied
        ? workshopAccess(roomSchema.parse(store.readRoom()), w, w.context(), {
            kind: "move_to",
            position: exited ? home : { x: 0, y: 208, z: -10 },
            range: 2,
          })
        : room.provision(await body.observe(), () => false);
      if (!step?.op) return false;
      const gate = step.workshopDoor;
      checkpoint(
        "raised-" + (gate ? (gate.cross ? "cross" : "approach") : step.op.kind),
      );
      await room.supply(
        step,
        async (op, _phase, _expected, guard) => {
          if (op.kind === "place") {
            if (!entered || op.item !== "oak_button" || ++placed > 1)
              return null;
            const p = op.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 },
            });
          }
          if (op.kind === "open_window" && op.target.kind === "block") {
            if (!entered) throw new SmokeError("WORLD_FIXTURE_FAILED");
            const p = op.target.position;
            await body.execute({
              kind: "look",
              target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
            });
          }
          const result = await body.execute(
            op,
            undefined,
            false,
            op.kind === "move_to"
              ? {
                  stopOnStall: true,
                  ...(gate ? { workshopDoor: gate } : {}),
                  securePassage: (p) =>
                    room.permits(
                      { kind: "use", target: { kind: "block", position: p } },
                      "overworld",
                    ),
                }
              : op.kind === "place" && guard
                ? { confirmPlacement: guard }
                : undefined,
          );
          checkpoint("raised-" + op.kind + "-" + result.status);
          return result.status === "successful" ? body.observe() : null;
        },
        () => true,
      );
      await delay(500);
      const { position: q, stock } = w.context();
      checkpoint(
        `raised-at-${Math.floor(q.x)}-${Math.floor(q.y)}-${Math.floor(q.z)}`,
      );
      if (gate && q.y === 208 && Math.floor(q.x) === 0) {
        if (!gate.cross && Math.floor(q.z) === -1) approached = true;
        if (approached && gate.cross && Math.floor(q.z) === 1) {
          if (broken && distant && !entered) {
            // The old control can be picked up on arrival, after crafting.
            await r.command("give " + bot + " stone_button");
            await delay(350);
            if (
              !w.context().stock.stone_button ||
              !w.context().stock.oak_button
            )
              throw new SmokeError("WORLD_FIXTURE_FAILED");
          }
          entered = true;
        }
      }
      if (supplied && gate?.cross && q.y === 208 && Math.floor(q.x) === 0) {
        if (Math.floor(q.z) === -1) {
          if (exited) return false;
          exited = true;
          // Verify a new use of the outside control after the pulse ends.
          await delay(1600);
          await r.command(
            "execute store success score #closed fixture run execute if block 0 208 0 iron_door[open=false] if block 1 209 1 oak_button[powered=false]",
          );
          if ((await readScore(r, "#closed", "fixture")) !== 1) return false;
        } else if (exited && Math.floor(q.z) === 1)
          return (
            placed === 1 &&
            (!distant || stock.stone_button === 1) &&
            w.block({ x: 1, y: 209, z: 1 }) === "oak_button"
          );
      }
      if (stock.bread && entered && !supplied) {
        const got = await readInventoryCount(
          r,
          bot,
          "bread",
          "#loaf",
          "fixture",
        );
        await r.command(
          "execute store success score #gate fixture run execute if block 0 208 0 iron_door if block -1 209 -1 stone_button if block 1 209 1 " +
            (broken ? "oak_button[face=wall,facing=south]" : "stone_button") +
            " if block 2 207 5 oak_planks if block 2 208 0 oak_planks if block 3 208 5 oak_planks",
        );
        const intact = await readScore(r, "#gate", "fixture");
        checkpoint(`raised-supplied-${got}-${intact}`);
        if (!got || got !== stock.bread || intact !== 1) return false;
        if (
          !distant &&
          !broken &&
          w.block({ x: 0, y: 207, z: 3 }) !== "iron_block"
        )
          return false;
        if (!broken) return true;
        supplied = true;
      }
    }
    return false;
  } finally {
    store.close();
  }
}

export async function offsetEntranceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const volume = "-7 207 -6 7 211 8";
  const matches = async (condition: string) => {
    await r.command(
      "execute store success score #entry fixture run execute " + condition,
    );
    return (await readScore(r, "#entry", "fixture")) === 1;
  };
  try {
    for (const cmd of [
      "difficulty peaceful",
      "fill -7 207 -6 7 207 -1 iron_block",
      "fill -7 207 0 7 211 8 oak_planks hollow",
      "fill 0 208 0 0 210 0 iron_block",
      "setblock 5 208 0 iron_door[half=lower,facing=south,hinge=left] strict",
      "setblock 5 209 0 iron_door[half=upper,facing=south,hinge=left] strict",
      "setblock 4 209 -1 stone_button[face=wall,facing=north]",
      "setblock 6 209 1 stone_button[face=wall,facing=south]",
      "clear " + bot,
      "give " + bot + " iron_pickaxe",
      "give " + bot + " iron_axe",
      "give " + bot + " cobblestone 12",
      "tp " + bot + " 0.5 208 4.5 180 0",
    ])
      await r.command(cmd);
    await delay(700);
    // Keep a pristine copy far below the route, including air and both controls.
    await r.command("clone " + volume + " -7 159 -6");
    const intact = "if blocks " + volume + " -7 159 -6 all";
    const start = cell(await readServerPosition(r, bot));
    if (
      start.x !== 0 ||
      start.y !== 208 ||
      start.z !== 4 ||
      !(await matches(
        "if block 0 208 0 iron_block if block 5 208 0 iron_door[open=false] " +
          "if block 4 209 -1 stone_button[powered=false] " +
          "if block 6 209 1 stone_button[powered=false] " +
          intact,
      ))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const room = makeRoom(client, store);
    const dimension = client.survey.context().dimension;
    for (const z of [-4, 4]) {
      const button = z < 0 ? "6 209 1" : "4 209 -1";
      let done = false;
      const observe = async () => {
        let attempts = 0;
        while (!done && attempts < 3) {
          const p = client.survey.context().position;
          // The closed south-facing panel occupies the north edge of its cell.
          // Sample only as the player overlaps that edge, not while waiting.
          if (
            Math.abs(p.x - 5.5) < 0.5 &&
            Math.abs(p.y - 208) < 0.4 &&
            Math.abs(p.z - 0.1) < 0.35
          ) {
            attempts++;
            if (
              await matches(
                "if block 5 208 0 iron_door[open=true] if block " +
                  button +
                  " stone_button[powered=true]",
              )
            )
              return true;
          }
          await delay(40);
        }
        return false;
      };
      const [res, opened] = await Promise.all([
        body
          .execute(
            {
              kind: "move_to",
              position: { x: 0.5, y: 208, z: z + 0.5 },
              range: 0.45,
            },
            undefined,
            false,
            {
              terrain: () => room.navigation(dimension),
              securePassage: (position) =>
                room.permits(
                  { kind: "use", target: { kind: "block", position } },
                  dimension,
                ),
            },
          )
          .finally(() => {
            done = true;
          }),
        observe(),
      ]);
      const actual = cell(await readServerPosition(r, bot));
      const held = await readInventoryCount(
        r,
        bot,
        "cobblestone",
        "#entry",
        "fixture",
      );
      let unchanged = await matches(intact);
      if (!unchanged) {
        // Allow the stone button to release before comparing block states.
        await delay(1100);
        unchanged = await matches(intact);
      }
      checkpoint(
        `entry-${z < 0 ? "out" : "in"}-${res.status}-open-${opened}-intact-${unchanged}-held-${held}`,
      );
      if (
        res.status !== "successful" ||
        actual.x !== 0 ||
        actual.y !== 208 ||
        actual.z !== z ||
        !opened ||
        !unchanged ||
        held !== 12
      )
        return false;
    }
    // An explicit workshop approach used to bypass gate interaction.
    await r.command("fill -7 208 -3 7 209 -3 bamboo_fence");
    await r.command("setblock 2 209 -3 air");
    await r.command(
      "setblock 2 208 -3 spruce_fence_gate[facing=north,open=false]",
    );
    await r.command("tp " + bot + " 0.5 208 -5.5 0 0");
    await delay(500);
    await r.command("clone " + volume + " -7 159 -6");
    const approach = await body.execute(
      {
        kind: "move_to",
        position: { x: 5.5, y: 208, z: -0.5 },
        range: 0.45,
      },
      undefined,
      false,
      {
        terrain: () => room.navigation(dimension),
        workshopDoor: { door: { x: 5, y: 208, z: 0 }, cross: false },
        securePassage: (position) =>
          room.permits(
            { kind: "use", target: { kind: "block", position } },
            dimension,
          ),
      },
    );
    const landing = cell(await readServerPosition(r, bot));
    // Opening a gate from behind can reverse its facing. Check it
    // separately, then compare all surrounding blocks to the original.
    const closed = await matches(
      "if block 2 208 -3 spruce_fence_gate[open=false,powered=false]",
    );
    checkpoint("entry-yard-closed-" + String(closed));
    if (closed) await r.command("clone 2 208 -3 2 208 -3 2 160 -3");
    const restored = closed && (await matches(intact));
    checkpoint("entry-yard-" + approach.status + "-intact-" + String(restored));
    if (
      approach.status !== "successful" ||
      landing.x !== 5 ||
      landing.z !== -1 ||
      landing.y !== 208 ||
      !restored
    )
      return false;
    return true;
  } finally {
    store.close();
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill " + volume + " air");
    await r.command("fill -7 159 -6 7 163 8 air");
  }
}

export async function yardGateTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    for (const cmd of [
      "difficulty peaceful",
      "fill 7 207 -22 13 207 -12 iron_block",
      "fill 7 208 -17 13 209 -17 bamboo_fence",
      "setblock 10 209 -17 air",
      "setblock 10 208 -17 spruce_fence_gate[facing=north,open=false]",
      "clear " + bot,
      "give " + bot + " cobblestone 12",
      "tp " + bot + " 9.5 208 -13.5 180 0",
    ])
      await r.command(cmd);
    await delay(700);
    const room = makeRoom(client, store);
    const dimension = client.survey.context().dimension;
    for (const [z, height, open] of [
      [-21, 2, false],
      [-14, 2, false],
      [-21, 1, false],
      [-14, 1, true],
    ] as const) {
      if (height === 1) {
        if (open)
          await r.command(
            "setblock 10 208 -17 spruce_fence_gate[facing=north,open=true]",
          );
        else await r.command("fill 7 209 -17 13 209 -17 air");
        await delay(300);
      }
      const res = await body.execute(
        {
          kind: "move_to",
          position: { x: 9.5, y: 208, z: z + 0.5 },
          range: 0.45,
        },
        undefined,
        false,
        {
          terrain: () => room.navigation(dimension),
          securePassage: (position) =>
            room.permits(
              { kind: "use", target: { kind: "block", position } },
              dimension,
            ),
        },
      );
      const actual = cell(await readServerPosition(r, bot));
      const held = await readInventoryCount(
        r,
        bot,
        "cobblestone",
        "#yard",
        "fixture",
      );
      checkpoint(
        "yard-" +
          res.status +
          "-held-" +
          String(held) +
          "-z-" +
          String(actual.z),
      );
      if (res.status !== "successful" || actual.z !== z || held !== 12)
        return false;
      await r.command(
        "execute store success score #yard fixture run execute if block 10 208 -17 spruce_fence_gate[open=false]",
      );
      if ((await readScore(r, "#yard", "fixture")) !== 1) return false;
      for (let x = 7; x <= 13; x++)
        for (let y = 208; y < 208 + height; y++)
          if (
            x !== 10 &&
            client.survey.block({ x, y, z: -17 }) !== "bamboo_fence"
          )
            return false;
      checkpoint("yard-closed");
    }
    return true;
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 7 207 -22 13 210 -12 air");
  }
}
