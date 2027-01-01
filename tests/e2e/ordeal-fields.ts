import { fieldExit } from "../../src/control/garden.js";
import type { Execute } from "../../src/control/room.js";
import { initial } from "../../src/control/outcomes.js";
import { setTimeout as delay } from "node:timers/promises";
import { key } from "../../src/minecraft/survey.js";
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
import {
  type Create,
  checkpoint,
  executeRepairStep,
  makeRoom,
} from "./ordeal-shared.js";

export async function fieldExitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const home = { x: -34, y: 210, z: -15 };
  const plots = [10, 9, 8, 7].map((x) => ({ x, y: 209, z: -15 }));
  const dimension = client.survey.context().dimension;
  const experience = initial(dimension, Date.now());
  experience.side = {
    since: Date.now(),
    until: Date.now() + 180000,
    steps: 9,
    reason: "探索休止",
  };
  const state = roomSchema.parse({
    experience,
    garden: { dimension, anchor: plots[0], plots },
    landmarks: { home },
  });
  try {
    for (const cmd of [
      "fill -10 209 -15 10 209 -15 stone",
      "fill 7 209 -15 10 209 -15 farmland[moisture=7]",
      "fill 7 210 -15 10 210 -15 wheat[age=1]",
      "tp " + bot + " 10.5 210 -14.5 90 0",
    ])
      await r.command(cmd);
    await delay(750);
    const start = await readServerPosition(r, bot);
    if (Math.abs(start.y - 209.9375) > 0.01)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const next = () =>
      fieldExit(
        state,
        client.survey,
        client.survey.context(),
        home,
        () => false,
      );
    state.replant = { position: { x: 9, y: 210, z: -15 }, dimension };
    if (next()) throw new SmokeError("MOVE_NOT_CONFIRMED");
    delete state.replant;
    const leg = next();
    checkpoint(leg ? "field-exit-leg" : "field-exit-stalled");
    if (
      !leg ||
      (await body.execute({ kind: "move_to", position: leg, range: 1 }))
        .status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const end = await readServerPosition(r, bot);
    if (end.x - home.x > 40 || end.y !== 210)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await r.command(
      "execute store success score #rows fixture run execute " +
        plots
          .map(
            (p) =>
              "if block " +
              String(p.x) +
              " 209 -15 farmland if block " +
              String(p.x) +
              " 210 -15 wheat",
          )
          .join(" "),
    );
    if ((await readScore(r, "#rows", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("field-exit-intact-" + String(Math.round(end.x - home.x)));
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -10 209 -15 10 210 -15 air");
  }
}

export async function sowLedgeTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const position = { x: 10, y: 210, z: -15 };
  const dimension = client.survey.context().dimension;
  store.writeRoom(roomSchema.parse({ replant: { position, dimension } }));
  try {
    // The usual 2.8-block approach finishes below the field. A stair on
    // the right leads to its edge without jumping on the tilled block.
    for (const cmd of [
      "time set 3000",
      "fill 6 207 -21 16 207 -12 stone",
      "fill 6 208 -21 10 209 -12 dirt",
      "fill 11 208 -14 11 208 -12 dirt",
      "fill 9 209 -15 10 209 -15 farmland[moisture=7]",
      "setblock 8 209 -15 water",
      "setblock 9 210 -15 wheat[age=1]",
      "fill 9 210 -17 9 211 -17 iron_ore",
      "tp " + bot + " 11.5 208 -15.5 90 0",
      "clear " + bot,
      "item replace entity " + bot + " weapon.mainhand with iron_pickaxe",
      ...["iron_sword", "bread 4", "torch 5", "raw_iron", "wheat_seeds"].map(
        (item) => "give " + bot + " " + item,
      ),
    ])
      await r.command(cmd);
    await delay(850);
    const room = makeRoom(client, store);
    const seeds = () =>
      readInventoryCount(r, bot, "wheat_seeds", "#seed", "fixture");
    if (
      (await seeds()) !== 1 ||
      (await readServerPosition(r, bot)).y !== 208 ||
      client.survey.block({ ...position, y: 209 }) !== "farmland"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Allow a hand change after sowing and then the pickaxe, but
    // require the ore to be removed before any further trip.
    for (let i = 0; i < 5; i++) {
      const step = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      const op = step?.op;
      checkpoint("sow-plan-" + (op?.kind ?? "none"));
      if (op?.kind === "equip") checkpoint("sow-equipped-" + op.item);
      if (
        !step ||
        !op ||
        (i === 0
          ? op.kind !== "move_to"
          : i === 1
            ? op.kind !== "place"
            : op.kind !== "dig" && op.kind !== "equip") ||
        (op.kind === "place" && op.item !== "wheat_seeds") ||
        (op.kind === "dig" && client.survey.block(op.position) !== "iron_ore")
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      await executeRepairStep(room, body, dimension, step, "sow-" + op.kind);
      await delay(550);
      const feet = await readServerPosition(r, bot);
      checkpoint(`sow-height-${Math.round(feet.y * 100)}`);
      if (feet.y < 209.9) throw new SmokeError("MOVE_NOT_CONFIRMED");
      if (op.kind === "place") {
        await r.command(
          "execute store success score #sown fixture run execute if block 10 210 -15 wheat",
        );
        const crop = await readScore(r, "#sown", "fixture");
        const count = await seeds();
        const pending = !!roomSchema.parse(store.readRoom()).replant;
        checkpoint(
          `sow-crop-${crop}-seeds-${count}-pending-${Number(pending)}`,
        );
        if (crop !== 1 || count !== 0 || pending)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("sow-wheat");
      }
      if (op.kind === "dig") {
        const { x, y, z } = op.position;
        await r.command(
          `execute store success score #mined fixture run execute if block ${x} ${y} ${z} air`,
        );
        if (
          (await readScore(r, "#mined", "fixture")) !== 1 ||
          client.survey.block(position) !== "wheat"
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("sow-mined");
        return;
      }
    }
    throw new SmokeError("MOVE_NOT_CONFIRMED");
  } finally {
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 6 207 -21 16 211 -12 air");
  }
}

export async function tillBankTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const home = { x: -18, y: 226, z: -20 };
  try {
    for (const cmd of [
      "time set 1000",
      "fill -9 207 -9 9 207 9 stone",
      "fill -1 207 0 0 207 1 grass_block",
      "setblock 1 207 1 water",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      "item replace entity " + bot + " hotbar.0 with wooden_hoe",
      "item replace entity " + bot + " hotbar.1 with netherite_sword",
      "item replace entity " + bot + " hotbar.3 with wheat_seeds",
      "item replace entity " + bot + " weapon.offhand with shield",
      "effect give " + bot + " minecraft:hunger 2 205 true",
    ])
      await r.command(cmd);
    await delay(2300);
    await r.command("damage " + bot + " 9 minecraft:generic");
    await delay(500);
    store.writeRoom(roomSchema.parse({ landmarks: { home } }));
    const room = makeRoom(client, store);
    if (
      (
        await body.execute({
          kind: "equip",
          item: "netherite_sword",
          destination: "hand",
        })
      ).status !== "successful"
    )
      return false;
    for (let i = 0; i < 5; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("bank-" + (op?.kind ?? "none"));
      if (!step || !op) return false;
      if (op.kind === "use" && op.target.kind === "block") {
        const p = op.target.position;
        const before = client.survey.block(p);
        await body.execute({
          kind: "look",
          target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
        });
        const hand = await r.command(
          "data get entity " + bot + " SelectedItem.id",
        );
        checkpoint(
          "bank-hand-" + (hand.includes("wooden_hoe") ? "hoe" : "other"),
        );
        await room.supply(
          step,
          async (a) => {
            const result = await body.execute(a, undefined, false, {
              confirmTilling: () => client.survey.block(p) === before,
            });
            checkpoint("bank-till-" + result.status);
            return result.status === "successful" ? body.observe() : null;
          },
          () => true,
        );
        await r.command(
          `execute store success score #land fixture run execute if block ${p.x} ${p.y} ${p.z} farmland`,
        );
        if (
          !hand.includes("wooden_hoe") ||
          (await readScore(r, "#land", "fixture")) !== 1 ||
          client.survey.block(p) !== "farmland" ||
          client.requireBot().getControlState("sneak")
        )
          return false;
      } else
        await executeRepairStep(
          room,
          body,
          client.survey.context().dimension,
          step,
          "bank-step",
        );
      if (op.kind === "place") {
        const p = op.position;
        await r.command(
          `execute store success score #bank fixture run execute if block ${p.x} ${p.y} ${p.z} wheat`,
        );
        await r.command(
          `execute store success score #shield fixture run execute if items entity ${bot} weapon.offhand minecraft:shield`,
        );
        return (
          (await readScore(r, "#bank", "fixture")) === 1 &&
          (await readScore(r, "#shield", "fixture")) === 1
        );
      }
    }
    return false;
  } finally {
    store.close();
  }
}

// Fill all four remembered plots. An empty one would trigger a separate
// harvest for seed expansion when the player carries just one seed.
export async function stockedFieldTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  const w = client.survey,
    dimension = w.context().dimension;
  const anchor = { x: 12, y: 207, z: -19 },
    crop = { ...anchor, y: 208 },
    gap = { x: 15, y: 208, z: -16 };
  const plots = [0, 1, 2, 3].map((i) => ({ ...anchor, x: anchor.x + i }));
  try {
    store.writeRoom(
      roomSchema.parse({
        landmarks: {
          home: { x: 12, y: 208, z: -14 },
          bed: { x: 9, y: 208, z: -15 },
        },
        garden: { dimension, anchor, plots },
        repairs: [
          {
            position: gap,
            dimension,
            item: "bamboo_fence",
            evidence: "blast",
            at: Date.now() - 30000,
          },
        ],
      }),
    );
    for (const cmd of [
      "time set 3000",
      "difficulty peaceful",
      "fill 7 207 -23 19 207 -11 grass_block",
      "fill 12 206 -20 15 206 -19 dirt",
      "setblock 12 207 -20 water",
      "fill 12 207 -19 15 207 -19 farmland[moisture=7]",
      "fill 13 208 -19 15 208 -19 wheat[age=1]",
      "setblock 12 208 -19 wheat[age=7]",
      "setblock 9 208 -14 red_bed[facing=north,part=foot] strict",
      "setblock 9 208 -15 red_bed[facing=north,part=head] strict",
      "setblock 15 208 -17 bamboo_fence",
      "setblock 15 208 -15 bamboo_fence",
      "clear " + bot,
      "tp " + bot + " 12.5 208 -14.5 180 15",
      ...[
        "wheat_seeds",
        "bread 24",
        "torch 128",
        "iron_ingot 3",
        "stick 8",
        "oak_planks 24",
        "coal 8",
        "iron_sword",
        "iron_pickaxe",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "shield",
        "iron_helmet",
        "iron_chestplate",
        "iron_leggings",
        "iron_boots",
      ].map((item) => "give " + bot + " " + item),
    ])
      await r.command(cmd);
    await delay(1100);
    const room = makeRoom(client, store);
    const state = () => roomSchema.parse(store.readRoom());
    const held = (item: string) =>
      readInventoryCount(r, bot, item, "#fieldHeld", "fixture");
    const check = async (plant: string, fence = "air") => {
      await r.command(
        "execute store success score #stockedField fixture run execute " +
          `if block 12 207 -19 farmland if block 12 208 -19 ${plant} if block 15 208 -16 ${fence} ` +
          "if block 15 208 -17 bamboo_fence if block 15 208 -15 bamboo_fence " +
          plots
            .slice(1)
            .map(
              (p) =>
                `if block ${p.x} 207 -19 farmland if block ${p.x} 208 -19 wheat`,
            )
            .join(" "),
      );
      return (await readScore(r, "#stockedField", "fixture")) === 1;
    };
    const start = w.context();
    if (
      start.health !== 20 ||
      start.food < 18 ||
      start.stock.bread !== 24 ||
      start.stock.iron_ingot !== 3 ||
      start.stock.torch !== 128 ||
      start.stock.wheat_seeds !== 1 ||
      (await held("wheat")) !== 0 ||
      (await held("bamboo_fence")) !== 0 ||
      !w.foodCrops().some((p) => key(p) === key(crop)) ||
      !(await check("wheat[age=7]"))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let harvested = false,
      sown = false,
      supplied = false;
    for (let i = 0; i < 18; i++) {
      const step = room.provision(await body.observe(), () => false);
      const op = step?.op;
      checkpoint("stocked-field-" + (op?.kind ?? "none"));
      if (!step || !op) return false;
      if (op.kind === "dig") {
        if (
          harvested ||
          key(op.position) !== key(crop) ||
          step.expectedBlock !== "wheat" ||
          w.cropAge(crop) !== 7
        )
          return false;
      } else if (op.kind === "place") {
        if (
          supplied
            ? op.item !== "bamboo_fence" ||
              key(op.position) !== key(gap) ||
              !("repair" in step)
            : !harvested ||
              sown ||
              op.item !== "wheat_seeds" ||
              key(op.position) !== key(crop)
        )
          return false;
      } else if (
        op.kind !== "equip" &&
        op.kind !== "move_to" &&
        op.kind !== "collect_item"
      )
        return false;
      await executeRepairStep(room, body, dimension, step, "stocked-field");
      await delay(550);
      const current = state();
      if (supplied && op.kind === "place")
        return (
          !current.repairs.length &&
          !current.replant &&
          (await held("bamboo_fence")) === 0 &&
          (await held("wheat")) === 1 &&
          (await check("wheat", "bamboo_fence"))
        );
      if (
        current.repairs.length !== 1 ||
        !current.repairs.some(
          (r) => key(r.position) === key(gap) && r.item === "bamboo_fence",
        )
      )
        return false;
      if (op.kind === "dig") {
        if (
          !current.replant ||
          key(current.replant.position) !== key(crop) ||
          !(await check("air"))
        )
          return false;
        harvested = true;
      }
      if (op.kind === "place") {
        if (current.replant || !(await check("wheat")) || w.cropAge(crop) === 7)
          return false;
        sown = true;
      }
      if (!supplied && sown && (await held("wheat")) === 1) {
        checkpoint("stocked-field-replanted-and-held");
        await r.command("give " + bot + " bamboo_fence");
        await delay(350);
        if ((await held("bamboo_fence")) !== 1)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        supplied = true;
      }
    }
    return false;
  } finally {
    store.close();
  }
}

export async function firstFieldTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  injured = false,
  rebuild: boolean | "bank" | "ridge" = false,
  converted?: { owner: string; create: Create },
) {
  const ridge = rebuild === "ridge";
  const bank = ridge || rebuild === "bank";
  const treeX = ridge ? -30 : 2;
  const lost = !!rebuild;
  // Keep the old marker within 32 blocks at departure, but outside
  // that radius when the miner reaches the replacement bank.
  const oldX = converted ? -31 : 9;
  const store = CompanionStore.open(
    ":memory:",
    converted ? { ownerUsername: converted.owner } : undefined,
  );
  const w = client.survey;
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 1000",
      "fill -12 207 -12 12 207 12 grass_block",
      "fill -10 208 -9 1 208 9 short_grass",
      "setblock 0 208 0 air",
      "setblock 7 207 0 water",
      "setblock -4 225 0 stone",
      "tp " + bot + " -3.5 226 0.5 -90 0",
      "clear " + bot,
      ...(lost
        ? [
            "setblock 0 208 -1 crafting_table",
            "setblock 0 156 -1 crafting_table",
            "setblock 0 156 1 chest",
            "setblock 1 156 0 furnace",
            ...(bank
              ? [
                  "fill 3 207 -5 12 207 6 stone",
                  "fill 4 207 0 7 207 0 dirt",
                  "setblock 7 207 1 water",
                  ...(ridge
                    ? [
                        "fill -32 207 -4 -13 207 4 grass_block",
                        "fill -32 208 -1 -1 208 1 air",
                      ]
                    : []),
                  `setblock ${treeX} 208 0 birch_log`,
                  `setblock ${treeX} 209 0 birch_leaves[persistent=true]`,
                  "give " + bot + " stone_pickaxe",
                ]
              : ["give " + bot + " stick 3"]),
            "give " + bot + " cobblestone 4",
            ...(converted
              ? [
                  `setblock ${oldX} 207 1 glass`,
                  `setblock ${oldX + 1} 207 1 grass_block`,
                  "give " + bot + " stone_hoe",
                ]
              : ["fill 9 207 1 10 207 2 water"]),
          ]
        : ["give " + bot + " stone_hoe"]),
    ])
      await r.command(cmd);
    await delay(1000);
    // Check the survey from the high ground before starting the farming trial.
    if (
      w.context().position.y !== 226 ||
      !w.fieldWater().some((p) => key(p) === (bank ? "7,207,1" : "7,207,0"))
    )
      return false;
    checkpoint("sow-bank-below");
    await r.command("tp " + bot + " 0.5 208 0.5 -90 0");
    await delay(500);
    store.writeRoom(
      roomSchema.parse({
        // The chosen bank is inside the home radius. The player is just outside.
        landmarks: {
          home: { x: ridge ? -38 : lost ? 26 : -4, y: bank ? 226 : 208, z: 0 },
        },
        ...(lost
          ? {
              ...(bank
                ? {
                    experience: {
                      ...initial(w.context().dimension, Date.now()),
                      depart: 1,
                      descended: true,
                    },
                  }
                : {}),
              relay: {
                dimension: w.context().dimension,
                work: { x: 0, y: 156, z: 0 },
                entry: { x: -1, y: 156, z: 0 },
                chest: { x: 0, y: 156, z: 1 },
                crafting_table: { x: 0, y: 156, z: -1 },
                placed: ["chest", "crafting_table"],
                visits: 1,
              },
              smelting: converted
                ? undefined
                : {
                    dimension: w.context().dimension,
                    position: { x: 1, y: 156, z: 0 },
                    ore: "birch_log",
                    count: 2,
                    check: Date.now() - 1000,
                  },
              garden: {
                dimension: w.context().dimension,
                anchor: { x: oldX, y: 207, z: 1 },
                plots: [1, 2].flatMap((z) =>
                  [oldX, oldX + 1].map((x) => ({ x, y: 207, z })),
                ),
              },
            }
          : {}),
      }),
    );
    if (lost) {
      const full = makeRoom(client, store).provision(
        await body.observe(),
        () => false,
        "preview",
      );
      checkpoint("sow-fed-" + (full?.visitField ? "old" : "other"));
      if (w.context().food < 18 || (!converted && full?.visitField))
        return false;
    }
    if (injured || lost) {
      await r.command("difficulty normal");
      await r.command(
        "effect give " +
          bot +
          (converted
            ? " minecraft:hunger 5 255 true"
            : lost
              ? " minecraft:hunger 2 220 true"
              : " minecraft:hunger 2 205 true"),
      );
      await delay(converted ? 5250 : 2300);
      if (converted) await r.command("damage " + bot + " 19 minecraft:generic");
      if (injured) await r.command("damage " + bot + " 9 minecraft:generic");
      await delay(500);
      if (lost)
        checkpoint(
          "sow-setup-" +
            String(w.context().health) +
            "-" +
            String(w.context().food),
        );
      if (
        converted
          ? w.context().health !== 1 || w.context().food !== 0
          : w.context().health !== (lost ? 20 : 11) || w.context().food >= 18
      )
        return false;
      checkpoint(lost ? "sow-lost" : "sow-injured");
    }
    let room = makeRoom(client, store);
    let succeeded = false;
    let firstAnchor: string | undefined;
    const dispatch: Execute = async (op, _phase, _expected, guard) => {
      const p =
        op.kind === "use" && op.target.kind === "block"
          ? op.target.position
          : op.kind === "dig" || op.kind === "place"
            ? op.position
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
      const result = await body.execute(
        op,
        undefined,
        op.kind === "dig",
        guard
          ? op.kind === "place"
            ? { confirmPlacement: guard }
            : { confirmDig: guard }
          : undefined,
      );
      succeeded = result.status === "successful";
      if (!succeeded && op.kind === "use" && p) {
        const pos = w.context().position;
        const reason = result.detail?.includes("occluded")
          ? "occluded"
          : result.detail?.includes("field of view")
            ? "view"
            : "other";
        checkpoint(
          `sow-${reason}-dx${Math.round(p.x + 0.5 - pos.x)}-dz${Math.round(p.z + 0.5 - pos.z)}`,
        );
      }
      checkpoint("sow-" + op.kind + "-" + result.status);
      return result.status === "successful" ? body.observe() : null;
    };
    const legs = new Map<string, number>();
    let walks = 0,
      longest = 0;
    let cuts = 0,
      seen = false,
      reloaded = false;
    if (w.context().stock.wheat_seeds || w.foodCrops().length) return false;
    for (let turn = 0; turn < 90; turn++) {
      await delay(550);
      const step = room.provision(await body.observe(), () => false);
      if (!step?.op) {
        checkpoint("sow-idle");
        return false;
      }
      if (w.context().stock.wheat_seeds && step.op.kind === "move_to") {
        longest = Math.max(longest, ++walks);
        if (walks > 4) {
          checkpoint("sow-repeated-travel");
          return false;
        }
      }
      if (ridge && step.op.kind === "move_to") {
        const role = step.timberReturn
          ? "return"
          : step.timber
            ? "wood"
            : "furnace" in step
              ? "furnace"
              : "other";
        const x = Math.floor(step.op.position.x);
        const leg = `${role}-x${x}-logs${w.context().stock.birch_log ?? 0}-hoe${w.context().stock.stone_hoe ?? 0}`;
        checkpoint("sow-leg-" + leg);
        if (!w.context().stock.stone_hoe) {
          legs.set(leg, (legs.get(leg) ?? 0) + 1);
          if ((legs.get(leg) ?? 0) > 2) return false;
        }
      }
      if (ridge && step.op.kind === "move_to" && step.op.position.y < 200) {
        checkpoint("sow-diverted-underground");
        return false;
      }
      if (lost && step.visitField) {
        checkpoint("sow-returned-to-lost-plot");
        return false;
      }
      if (
        step.op.kind === "dig" &&
        step.expectedBlock !== "short_grass" &&
        !(
          bank &&
          step.expectedBlock === "birch_log" &&
          key(step.op.position) === `${treeX},208,0`
        )
      )
        return false;
      await room.supply(step, dispatch, () => true);
      if (
        step.op.kind === "dig" &&
        step.expectedBlock === "short_grass" &&
        w.block(step.op.position) === "air"
      )
        cuts++;
      if (w.context().stock.wheat_seeds) seen = true;
      if (step.op.kind === "place" && w.block(step.op.position) === "wheat")
        walks = 0;
      const g = roomSchema.parse(store.readRoom()).garden;
      if (!g) {
        if (lost) return false;
        continue;
      }
      if (lost && g.anchor.x === oldX && g.anchor.z === 1) {
        if (
          w.block(g.anchor) !== (converted ? "glass" : "water") ||
          (step.op.kind === "use" &&
            step.op.target.kind === "block" &&
            w.block(step.op.target.position) === "farmland")
        )
          return false;
        continue;
      }
      if (!cuts || !seen || w.block(g.anchor) !== "farmland") return false;
      const planted = g.plots.filter(
        (p) => w.block({ ...p, y: p.y + 1 }) === "wheat",
      );
      if (!planted.length) continue;
      if (!reloaded) {
        firstAnchor = key(g.anchor);
        checkpoint("sow-first");
        room = makeRoom(client, store);
        reloaded = true;
      }
      if (key(g.anchor) !== firstAnchor) return false;
      if (planted.length < 3) continue;
      if (g.starting) return false;
      for (const p of planted) {
        await r.command(
          `execute store success score #planted fixture run execute if block ${p.x} ${p.y} ${p.z} farmland if block ${p.x} ${p.y + 1} ${p.z} wheat`,
        );
        if ((await readScore(r, "#planted", "fixture")) !== 1) return false;
      }
      checkpoint(`sow-cuts-${cuts}-plants-${planted.length}-walks-${longest}`);
      if (converted) {
        // Advance only the plants whose placement Paper just confirmed.
        for (const { x, y, z } of planted)
          await r.command(`setblock ${x} ${y + 1} ${z} wheat[age=7]`);
        await delay(500);
        const runtime = converted.create(body, converted.owner, store, room);
        const from = new Date().toISOString();
        try {
          await runtime.start();
          let last = 0,
            harvested = 0,
            baked = false;
          for (let i = 0; i < 160; i++) {
            await delay(250);
            const ops = store.readOutcomeHistory({
              from,
              to: new Date().toISOString(),
              limit: 80,
            }).records;
            for (const a of ops.slice(last)) {
              const op = a.operation;
              checkpoint("sow-meal-" + op.kind + "-" + a.status);
              if (!a.bodyEvidence.sameLife) return false;
              if (a.status !== "successful") continue;
              if (
                op.kind === "dig" &&
                planted.some(
                  (p) => key({ ...p, y: p.y + 1 }) === key(op.position),
                )
              )
                harvested++;
              if (op.kind === "craft" && op.item === "bread" && harvested >= 3)
                baked = true;
              if (op.kind === "consume" && baked) {
                await r.command(
                  "execute store result score #fed fixture run data get entity " +
                    bot +
                    " foodLevel",
                );
                const fed = await readScore(r, "#fed", "fixture");
                const rows = planted
                  .map(
                    ({ x, y, z }) =>
                      ` if block ${x} ${y + 1} ${z} wheat[age=0]`,
                  )
                  .join("");
                await r.command(
                  `execute store success score #sown fixture if block ${oldX} 207 1 glass` +
                    rows,
                );
                checkpoint("sow-fed-" + String(fed));
                return (
                  fed > 0 && (await readScore(r, "#sown", "fixture")) === 1
                );
              }
            }
            last = ops.length;
          }
          return false;
        } finally {
          await runtime.shutdown();
        }
      }
      await delay(500);
      const next = room.provision(await body.observe(), () => false);
      if (injured) {
        checkpoint(
          `sow-after-${w.context().health}-${w.context().food}-${next?.op?.kind ?? "none"}-${next?.retreat ? "return" : "local"}`,
        );
        return (
          w.context().health === 11 &&
          w.context().food < 18 &&
          !(next && "firstField" in next) &&
          next?.expectedBlock !== "short_grass"
        );
      }
      if (lost)
        return (
          (!bank ||
            (w.block({ x: treeX, y: 208, z: 0 }) === "air" &&
              planted.every((p) => p.z === 0 && p.x >= 4 && p.x <= 7))) &&
          !!w.context().stock.stone_hoe &&
          !!roomSchema.parse(store.readRoom()).smelting
        );
      if (!next?.op || "garden" in next || next.expectedBlock === "short_grass")
        return false;
      succeeded = false;
      await room.supply(next, dispatch, () => true);
      return succeeded;
    }
    return false;
  } finally {
    store.close();
  }
}
