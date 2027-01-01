import { initial } from "../../src/control/outcomes.js";
import {
  travelContact,
  visibleThreats,
} from "../../src/player/field-defense.js";
import type { Execute } from "../../src/control/room.js";
import { timberStep } from "../../src/control/planning.js";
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

// An empty row is future stock, not a meal. Start at the relay with
// enough seeds and a meal, then observe the whole trip through planting.
export async function gardenRecoveryTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  stocked: boolean,
  remote = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey;
  const anchor = { x: -5, y: 207, z: -16 };
  const pantry = { x: 10, y: 208, z: -16 };
  const work = remote ? { ...pantry, x: -8 } : pantry;
  const dimension = w.context().dimension;
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { ...pantry, y: 225 } },
      relay: {
        dimension,
        work,
        entry: { ...work, x: work.x - 1 },
        chest: { ...work, z: -15 },
        crafting_table: { ...work, z: -17 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
      garden: {
        dimension,
        anchor,
        plots: [0, 1, 2, 3].map((n) => ({ ...anchor, z: anchor.z + n })),
      },
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "fill -10 207 -20 18 207 -12 grass_block",
      "fill -10 208 -20 18 212 -12 air",
      "setblock -6 207 -16 water",
      "fill -5 207 -16 -5 207 -13 farmland[moisture=7]",
      "setblock 10 208 -15 chest",
      "setblock 10 208 -17 crafting_table",
      ...(remote
        ? ["setblock -8 208 -15 chest", "setblock -8 208 -17 crafting_table"]
        : []),
      "tp " + bot + " 10.5 208 -15.5 90 0",
      "clear " + bot,
      "give " + bot + " wheat_seeds 8",
      "give " + bot + " cooked_beef 1",
      "give " + bot + " torch 12",
      "give " + bot + " stone_pickaxe 1",
      ...(stocked
        ? [
            "give " + bot + " stone_axe 1",
            "give " + bot + " oak_log 4",
            "give " + bot + " stick 5",
            "give " + bot + " cobblestone 64",
          ]
        : []),
    ])
      await r.command(cmd);
    await delay(2500);
    await r.command("effect give " + bot + " minecraft:hunger 2 205 true");
    await delay(2250);
    await r.command("damage " + bot + " 14 minecraft:generic");
    await delay(600);
    const start = w.context();
    if (
      start.food !== 15 ||
      start.health !== 6 ||
      start.stock.wheat_seeds !== 8 ||
      w.block(anchor) !== "farmland"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await runtime.start();
    let last = 0;
    for (let i = 0; i < 120; i++) {
      await delay(250);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 80,
      }).records;
      for (const a of ops.slice(last)) {
        if (!a.bodyEvidence.sameLife) return false;
        if (remote && a.operation.kind === "move_to") {
          checkpoint(
            a.expectedOutcome?.includes("observed chest")
              ? "garden-equipment"
              : a.expectedOutcome?.includes("回復を優先")
                ? "garden-return"
                : "garden-other",
          );
        }
        const { before, after } = a.bodyEvidence;
        checkpoint(
          "garden-" +
            a.operation.kind +
            (a.expectedOutcome?.includes("次の列へ")
              ? "-sow"
              : a.expectedOutcome?.includes("原木")
                ? "-wood"
                : a.expectedOutcome?.includes("採掘")
                  ? "-mine"
                  : "") +
            "-" +
            a.status +
            "-hp" +
            String(Math.floor(before.health ?? 0)) +
            "-food" +
            String(after.food) +
            (a.operation.kind === "move_to"
              ? "-x" +
                String(Math.floor(a.operation.position.x)) +
                "-z" +
                String(Math.floor(a.operation.position.z))
              : ""),
        );
        if (
          a.operation.kind === "move_to" &&
          Math.hypot(
            a.operation.position.x - pantry.x - 0.5,
            a.operation.position.y - pantry.y,
            a.operation.position.z - pantry.z - 0.5,
          ) > 8 &&
          (before.health ?? 0) < 12
        )
          return false;
      }
      last = ops.length;
      const planted = ops.find(
        (a) =>
          a.operation.kind === "place" &&
          a.operation.item === "wheat_seeds" &&
          a.status === "successful",
      );
      if (planted?.operation.kind !== "place") continue;
      const meal = ops.find(
        (a) => a.operation.kind === "consume" && a.status === "successful",
      );
      const trip = ops.find(
        (a) =>
          a.operation.kind === "move_to" &&
          a.operation.position.x < 0 &&
          a.status === "successful",
      );
      const p = planted.operation.position;
      return (
        !!meal &&
        !!trip &&
        ops.indexOf(meal) < ops.indexOf(trip) &&
        ops.indexOf(trip) < ops.indexOf(planted) &&
        (meal.bodyEvidence.after.food ?? 0) >= 18 &&
        p.x === anchor.x &&
        w.block(p) === "wheat" &&
        (await readInventoryCount(r, bot, "wheat_seeds", "#seeds", "fixture")) <
          8
      );
    }
    throw new SmokeError("JOURNEY_INCOMPLETE");
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

// The stairs initially run away from the remembered field. Only the
// connected walking surface leads to the upper turn and the crop.
export async function fieldClimbTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  stage:
    | "ripe"
    | "contact"
    | "unripe"
    | "alarm"
    | "stairs-alarm"
    | "margin"
    | "edge"
    | "starving"
    | "flooded"
    | "screened"
    | "replacement"
    | "washout"
    | "deficit"
    | "restock"
    | "supplied"
    | "lost"
    | "trampled" = "ripe",
) {
  const margin = stage === "margin",
    starving = stage === "starving",
    restock = stage === "restock",
    supplied = stage === "supplied" || restock,
    lost = stage === "lost" || supplied,
    trampled = stage === "trampled" || lost,
    replacement = stage === "replacement",
    deficit = replacement || stage === "deficit" || trampled,
    screened = stage === "screened",
    washout = screened || stage === "washout" || stage === "flooded",
    edge = stage === "edge",
    stairsAlarm = stage === "stairs-alarm",
    alarm = stage === "alarm" || stairsAlarm,
    unripe = stage === "unripe" || alarm,
    delayed = margin || unripe;
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey,
    dimension = w.context().dimension;
  const anchor = { x: edge ? 20 : 17, y: 207, z: -13 },
    crop = { ...anchor, x: 17, y: 208 },
    work = { x: 6, y: 176, z: -16 };
  // The first turn crosses the 56-block surface retreat boundary.
  const home = { x: 34, y: 230, z: -13 };
  const chest = { ...work, z: -15 },
    upper = { ...chest, y: 177 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home },
      relay: {
        dimension,
        work,
        entry: { ...work, x: 5 },
        chest,
        crafting_table: { ...work, z: -17 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
      ...(supplied
        ? {
            extraChests: [{ dimension, anchor: chest, position: upper }],
            storageMemory: [
              {
                dimension,
                position: upper,
                stock: { wheat_seeds: 10 },
                space: {},
                at: Date.now(),
              },
            ],
          }
        : {}),
      ...(replacement
        ? {
            expedition: {
              started: Date.now(),
              initial: 8,
              made: 0,
              withdrawn: 0,
              used: 0,
              deposited: 0,
              returned: 0,
              frequent: true,
            },
          }
        : {}),
      garden: {
        dimension,
        anchor:
          lost || replacement || stage === "flooded"
            ? { ...anchor, z: -14 }
            : anchor,
        plots: screened
          ? [
              anchor,
              { ...anchor, z: -12 },
              { ...anchor, x: 18, z: -11 },
              { ...anchor, x: 18, z: -12 },
            ]
          : [0, 1, 2, 3].map((n) => ({
              ...anchor,
              x: washout || deficit ? 19 : anchor.x,
              z: anchor.z + n,
            })),
      },
      repairs: [
        {
          dimension,
          position: { ...home, y: 211 },
          item: "cobblestone",
          evidence: "blast",
          at: Date.now(),
        },
      ],
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "time set 3000",
      "fill -12 174 -18 20 212 -9 air",
      "fill 6 175 -17 7 175 -15 granite",
      "setblock 6 176 -15 chest",
      ...(supplied
        ? [
            "setblock 6 177 -15 chest",
            "item replace block 6 177 -15 container.0 with wheat_seeds 10",
          ]
        : []),
      "setblock 6 176 -17 crafting_table",
      ...Array.from(
        { length: 16 },
        (_, i) => `setblock ${5 - i} ${176 + i} -16 stone`,
      ),
      "fill -10 191 -15 -10 191 -13 stone",
      ...Array.from(
        { length: 16 },
        (_, i) => `setblock ${i - 9} ${192 + i} -13 stone`,
      ),
      "fill 6 207 -15 20 207 -10 grass_block",
      ...(stage === "alarm"
        ? [
            "fill 6 207 -22 21 207 -16 stone",
            "fill 6 207 -9 21 207 -4 stone",
            "fill 4 206 -12 5 206 -5 stone",
            "fill 4 206 -21 5 206 -14 stone",
          ]
        : []),
      // The remembered anchor survives across an impassable gap.
      // Wheat on the near bank must be observed and harvested locally.
      ...(edge
        ? [
            "fill 18 207 -15 19 207 -10 air",
            "setblock 20 207 -13 farmland[moisture=7]",
          ]
        : []),
      "setblock 17 207 -14 water",
      "setblock 17 207 -13 farmland[moisture=7]",
      ...(deficit
        ? [
            "fill 14 207 -15 20 207 -10 stone replace grass_block",
            "fill 19 207 -13 19 207 -10 air",
            "fill 15 207 -13 16 207 -13 grass_block",
            trampled || replacement
              ? "setblock 17 207 -13 dirt"
              : "setblock 17 208 -13 wheat[age=6]",
          ]
        : washout
          ? ["fill 19 207 -13 19 207 -10 air"]
          : margin
            ? ["setblock 17 208 -13 wheat[age=6]"]
            : delayed
              ? [
                  "fill 17 207 -13 17 207 -11 farmland[moisture=7]",
                  "fill 17 208 -13 17 208 -11 wheat[age=6]",
                ]
              : ["setblock 17 208 -13 wheat[age=7]"]),
      ...(replacement
        ? [
            "setblock 17 207 -13 grass_block",
            "fill 15 207 -13 16 207 -13 farmland[moisture=7]",
            "fill 15 208 -13 16 208 -13 wheat[age=0]",
            "setblock 16 207 -14 farmland[moisture=7]",
            "setblock 16 208 -14 wheat[age=0]",
          ]
        : []),
      ...(screened
        ? [
            "setblock 18 208 -12 cobblestone",
            "setblock 17 207 -12 farmland[moisture=7]",
            "setblock 17 208 -12 wheat[age=0]",
            "setblock 18 207 -11 farmland[moisture=7]",
            "setblock 18 208 -11 wheat[age=0]",
          ]
        : []),
      "setblock 16 208 -12 crafting_table",
      "clear " + bot,
      "tp " +
        bot +
        (deficit && !supplied
          ? " 16.5 208 -13.5 -90 0"
          : screened
            ? " 18.31 208 -10.5 180 0"
            : margin || washout
              ? " 15.5 208 -12.5 -90 0"
              : " 6.5 176 -15.5 90 0"),
      ...[
        deficit ? "stone_hoe" : unripe ? "rotten_flesh 4" : "wheat 2",
        ...(supplied ? [] : ["wheat_seeds 4"]),
        "torch 8",
        "stone_pickaxe",
      ].map((i) => "give " + bot + " " + i),
      "effect give " +
        bot +
        (starving
          ? " hunger 5 255 true"
          : margin || replacement
            ? " hunger 2 220 true"
            : " hunger 2 180 true"),
    ])
      await r.command(cmd);
    await delay(starving ? 5250 : 2250);
    if (!margin && !replacement)
      await r.command(
        "damage " +
          bot +
          (restock ? " 3" : supplied ? " 10" : " 7") +
          " minecraft:generic",
      );
    await delay(600);
    const start = w.context();
    const sight = await body.observe();
    checkpoint(
      "field-check-" +
        [
          start.health,
          start.food,
          sight.self.foodSaturation,
          w.foodCrops().length,
        ].join("-"),
    );
    if (
      ((stage === "flooded" || replacement || lost) &&
        w.block({ ...anchor, z: -14 }) !== "water") ||
      (supplied &&
        ((start.stock.wheat_seeds ?? 0) !== 0 ||
          start.position.y !== work.y)) ||
      start.health !==
        (restock ? 17 : supplied ? 10 : margin || replacement ? 20 : 13) ||
      start.food !== (starving ? 0 : margin || replacement ? 14 : 16) ||
      (margin && sight.self.foodSaturation !== 0) ||
      (start.stock.wheat ?? 0) !== (deficit || unripe ? 0 : 2) ||
      w.cropAge(crop) !==
        (washout || trampled || replacement
          ? null
          : delayed || deficit
            ? 6
            : 7) ||
      w.foodCrops().length !==
        (replacement
          ? 3
          : screened
            ? 2
            : margin || (deficit && !trampled)
              ? 1
              : 0)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const first = room.provision(sight, () => false, "preview");
    checkpoint("field-climb-start-" + (first?.op?.kind ?? "idle"));
    if (
      !margin &&
      !washout &&
      !deficit &&
      (first?.op?.kind !== "move_to" ||
        first.visitField !== false ||
        first.op.position.y <= work.y)
    )
      return false;
    if (screened) {
      checkpoint("field-visible-" + String(w.visibleFloor(crop)));
      if (w.visibleFloor(crop)) throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    if (
      washout &&
      !screened &&
      (first?.op?.kind !== "place" ||
        first.op.item !== "wheat_seeds" ||
        key(first.op.position) !== key(crop))
    )
      return false;
    if (
      supplied
        ? first?.op?.kind !== "open_window"
        : deficit && first?.op?.kind !== "equip" && first?.op?.kind !== "use"
    )
      return false;
    if (stage === "contact") {
      if (!first || first.op?.kind !== "move_to") return false;
      const watch = travelContact(sight, owner);
      let active = true;
      await room.supply(
        first,
        async (op) => {
          const cancel = new AbortController();
          await expectRconSuccess(
            r,
            'summon husk 3.5 179 -15.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["climb_route"]}',
          );
          try {
            await delay(400);
            const result = await body.execute(op, cancel.signal, false, {
              travelContact: watch,
              onTravelThreat: () => {
                active = false;
                cancel.abort();
              },
            });
            if (active || result.status !== "interrupted" || !result.sameLife)
              throw new SmokeError("WORLD_FIXTURE_FAILED");
            checkpoint("climb-contact-interrupted");
            return null;
          } finally {
            await r.command("kill @e[tag=climb_route]");
          }
        },
        () => active,
        () => !active,
      );
      await delay(1000);
      const immediate = room.provision(
        await body.observe(),
        () => false,
        "preview",
      );
      if (JSON.stringify(immediate?.op) === JSON.stringify(first.op)) {
        checkpoint("climb-repeated-waypoint");
        return false;
      }
      await delay(10000);
      const again = room.provision(
        await body.observe(),
        () => false,
        "preview",
      );
      if (
        again?.visitField !== false ||
        again.op?.kind !== "move_to" ||
        again.op.position.y <= work.y
      )
        return false;
      checkpoint("climb-waypoint-retried");
    }
    const from = new Date().toISOString();
    await runtime.start();
    let low = start.health;
    let last = 0,
      reached = 0,
      ripened = false,
      loaded = false,
      high = (deficit && !supplied) || margin || washout ? 208 : work.y,
      harvested = false,
      crafted = false;
    let contact: Point | undefined;
    let escaped = false;
    let threat: Point | undefined;
    for (let i = 0; i < (supplied ? 240 : 160); i++) {
      await delay(250);
      if (alarm && !escaped) {
        if (!contact && room.awaitingHarvest && w.context().position.y >= 207) {
          contact = { ...w.context().position };
          await expectRconSuccess(
            r,
            "execute at " +
              bot +
              ' run summon husk ~4 208 ~ {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["field_alarm"]}',
          );
          await delay(350);
          const enemy = (
            await body.observe()
          ).perception.nearbyHostiles?.entities.find((m) => m.name === "husk");
          if (!enemy || enemy.distance > 6 || w.cropAge(crop) !== 6)
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          threat = enemy.position;
          checkpoint("field-contact-" + String(Math.round(enemy.distance)));
        }
        if (contact && threat) {
          const p = w.context().position;
          const danger = threat;
          const gap = (q: Point) =>
            Math.hypot(q.x - danger.x, q.y - danger.y, q.z - danger.z);
          if (
            Math.hypot(p.x - contact.x, p.z - contact.z) >= 3 &&
            gap(p) > gap(contact) + 0.5
          ) {
            await r.command("kill @e[tag=field_alarm]");
            escaped = true;
            reached = 0;
            checkpoint("field-escaped-y" + String(Math.floor(p.y)));
          }
        }
      }
      if (
        delayed &&
        !ripened &&
        (!alarm || escaped) &&
        w.context().position.y >= 207 &&
        w.foodCrops().length
      ) {
        if (!reached) {
          reached = Date.now();
          checkpoint("field-unripe-seen");
        }
        // Keep all three plants unripe across a full idle decision.
        if (Date.now() - reached >= 5500) {
          if (
            w.cropAge(crop) !== 6 ||
            (w.context().stock.wheat ?? 0) !== (margin ? 2 : 0)
          )
            return false;
          await r.command(
            margin
              ? "setblock 17 208 -13 wheat[age=7]"
              : "fill 17 208 -13 17 208 -11 wheat[age=7]",
          );
          ripened = true;
          checkpoint("field-ripened");
        }
      }
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 80,
      }).records;
      for (const a of ops.slice(last)) {
        if (!a.bodyEvidence.sameLife) return false;
        const op = a.operation,
          y = Math.floor(a.bodyEvidence.after.position?.y ?? 0);
        checkpoint(
          "field-climb-" + op.kind + "-" + a.status + "-y" + String(y),
        );
        if (starving) {
          low = Math.min(low, a.bodyEvidence.after.health ?? low);
          if (op.kind === "move_to" && a.status === "interrupted") return false;
        }
        if (
          screened &&
          op.kind === "place" &&
          op.item === "wheat_seeds" &&
          a.status !== "successful"
        )
          return false;
        if (
          contact &&
          op.kind === "move_to" &&
          op.position.y < (stairsAlarm ? 198 : 206)
        ) {
          checkpoint("field-empty-descent");
          return false;
        }
        if (a.status !== "successful") continue;
        if (
          supplied &&
          op.kind === "window_transfer" &&
          op.item === "wheat_seeds"
        ) {
          if (
            loaded ||
            op.direction !== "window_to_inventory" ||
            op.count !== 4 ||
            y !== work.y
          )
            return false;
          await r.command(
            'execute store result score #left fixture run data get block 6 177 -15 Items[{id:"minecraft:wheat_seeds"}].count',
          );
          if (
            (await readScore(r, "#left", "fixture")) !== 6 ||
            (await readInventoryCount(
              r,
              bot,
              "wheat_seeds",
              "#seeds",
              "fixture",
            )) !== 4
          )
            return false;
          checkpoint("field-supplied-four");
          loaded = true;
        }
        if (op.kind === "move_to") {
          if (supplied && !loaded) return false;
          if (y < high - 2 && !(stairsAlarm && contact && !reached && y >= 198))
            return false;
          high = Math.max(high, y);
        }
        if (
          deficit &&
          !ripened &&
          op.kind === "place" &&
          op.item === "wheat_seeds"
        ) {
          const remaining = await readInventoryCount(
            r,
            bot,
            "wheat_seeds",
            "#seeds",
            "fixture",
          );
          if (remaining === (replacement ? 3 : trampled ? 1 : 2)) {
            await r.command(
              "execute store success score #sown fixture if block 15 208 -13 wheat[age=0] if block 16 208 -13 wheat[age=0] if block 17 208 -13 wheat[age=" +
                (trampled || replacement ? "0" : "6") +
                "]" +
                (replacement ? " if block 16 208 -14 wheat[age=0]" : ""),
            );
            if ((await readScore(r, "#sown", "fixture")) !== 1) return false;
            // Leave the new crop unripe across an idle decision. Immediate
            // growth masks an unrelated exploration trip when injured.
            if (supplied) {
              const sown = new Date().toISOString();
              let waited = false;
              for (let tick = 0; tick < 22; tick++) {
                await delay(250);
                if (room.awaitingHarvest) waited = true;
              }
              const during = store.readOutcomeHistory({
                from: sown,
                to: new Date().toISOString(),
                limit: 80,
              }).records;
              if (
                !waited ||
                during.some((e) => e.operation.kind === "move_to")
              ) {
                checkpoint(waited ? "field-left" : "field-no-wait");
                return false;
              }
              checkpoint("field-waited");
            }
            await r.command("fill 15 208 -13 17 208 -13 wheat[age=7]");
            checkpoint("field-three-crops");
            ripened = true;
          }
        }
        // Only advance growth after the companion restored a real plant.
        if (
          washout &&
          !ripened &&
          op.kind === "place" &&
          op.item === "wheat_seeds" &&
          key(op.position) === key(crop)
        ) {
          if (
            w.cropAge(crop) !== 0 ||
            (await readInventoryCount(
              r,
              bot,
              "wheat_seeds",
              "#seeds",
              "fixture",
            )) !== 3
          )
            return false;
          if (screened) {
            await r.command(
              "execute store success score #sown fixture if block 17 208 -13 wheat[age=0] if block 17 208 -12 wheat if block 18 208 -11 wheat if block 18 208 -12 cobblestone",
            );
            if (
              (await readScore(r, "#sown", "fixture")) !== 1 ||
              first?.op?.kind !== "move_to"
            )
              return false;
          }
          await r.command("setblock 17 208 -13 wheat[age=7]");
          checkpoint("field-restored");
          ripened = true;
        }
        if (op.kind === "dig" && key(op.position) === key(crop) && high >= 206)
          harvested = true;
        if (harvested && op.kind === "craft" && op.item === "bread")
          crafted = true;
        if (op.kind === "consume") {
          await r.command(
            "execute store result score #fed fixture run data get entity " +
              bot +
              " foodLevel",
          );
          const fed = await readScore(r, "#fed", "fixture");
          checkpoint("field-climb-fed-" + String(fed));
          if (starving) {
            checkpoint("field-low-" + String(low));
            if (low > start.health - 2) return false;
          }
          if (!crafted || fed <= start.food || w.cropAge(crop) === 7)
            return false;
          if (deficit) {
            await r.command(
              "execute store success score #sown fixture if block 15 208 -13 wheat[age=0] if block 16 208 -13 wheat[age=0] if block 17 208 -13 wheat[age=0]" +
                (replacement ? " if block 16 208 -14 wheat[age=0]" : ""),
            );
            return ripened && (await readScore(r, "#sown", "fixture")) === 1;
          }
          if (!delayed && !washout) return true;
          if (margin || washout) {
            await r.command(
              "execute store success score #sown fixture if block 17 208 -13 wheat[age=0]",
            );
            return ripened && (await readScore(r, "#sown", "fixture")) === 1;
          }
          await r.command(
            "execute store success score #sown fixture if block 17 208 -13 wheat[age=0] if block 17 208 -12 wheat[age=0] if block 17 208 -11 wheat[age=0]",
          );
          return (
            ripened &&
            (await readScore(r, "#sown", "fixture")) === 1 &&
            (await readInventoryCount(
              r,
              bot,
              "rotten_flesh",
              "#reserve",
              "fixture",
            )) === 4
          );
        }
      }
      last = ops.length;
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    if (alarm) await r.command("kill @e[tag=field_alarm]");
  }
}

export async function fieldReserveTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  empty: boolean,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey,
    dimension = w.context().dimension;
  const box = { x: 17, y: 208, z: -16 },
    work = { x: 7, y: 166, z: -16 };
  const crop = { x: 7, y: 208, z: -14 },
    anchor = { ...crop, y: 207 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { ...box, y: 228 } },
      relay: {
        dimension,
        work,
        entry: { ...work, x: 6 },
        chest: { ...work, z: -15 },
        crafting_table: { ...work, z: -17 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
      garden: {
        dimension,
        anchor,
        plots: [0, 1, 2, 3].map((i) => ({ ...anchor, x: anchor.x + i })),
      },
      zones: [{ id: 1, dimension, kind: "supply", a: box, b: box }],
      storageMemory: [
        {
          position: box,
          dimension,
          stock: { rotten_flesh: 6 },
          space: {},
          at: Date.now() - 7200000,
        },
      ],
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "fill 5 165 -18 9 165 -14 stone",
      "setblock 7 166 -15 chest",
      "setblock 7 166 -17 crafting_table",
      "fill 2 207 -20 21 207 -10 grass_block",
      "fill 2 208 -20 21 212 -10 air",
      "fill 7 207 -14 10 207 -14 farmland[moisture=7]",
      "fill 7 208 -14 10 208 -14 wheat[age=3]",
      "setblock 17 208 -16 chest",
      ...(empty
        ? []
        : ["item replace block 17 208 -16 container.0 with rotten_flesh 6"]),
      "tp " + bot + " 7.5 208 -15.5 0 0",
      "clear " + bot,
      "give " + bot + " wheat 2",
      "give " + bot + " wheat_seeds 6",
      "effect give " + bot + " hunger 8 255 true",
    ])
      await r.command(cmd);
    await delay(8250);
    await r.command("damage " + bot + " 10 minecraft:generic");
    await delay(500);
    const start = w.context();
    if (
      start.food !== 0 ||
      start.health <= 0 ||
      start.health >= 12 ||
      start.stock.rotten_flesh ||
      start.stock.wheat !== 2 ||
      w.cropAge(crop) !== 3
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const step = room.provision(await body.observe(), () => false);
    checkpoint(
      "field-reserve-" +
        (step?.op?.kind ?? "wait") +
        "-" +
        (step?.take?.item === "rotten_flesh" ? "yes" : "no"),
    );
    if (
      step?.op?.kind !== "move_to" ||
      step.take?.item !== "rotten_flesh" ||
      step.take.count !== 1
    )
      return false;
    const from = new Date().toISOString();
    await runtime.start();
    let checked = 0;
    for (let i = 0; i < 100; i++) {
      await delay(250);
      const moves = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      if (
        w.context().health <= 0 ||
        moves.some(
          (m) => !m.bodyEvidence.sameLife || m.operation.kind === "dig",
        )
      )
        return false;
      const opened = moves.filter(
        (m) =>
          m.operation.kind === "open_window" &&
          m.operation.target.kind === "block" &&
          key(m.operation.target.position) === key(box) &&
          m.status === "successful",
      );
      if (!opened.length) continue;
      const take = moves.findIndex(
        (m) =>
          m.operation.kind === "window_transfer" && m.status === "successful",
      );
      const remembered = roomSchema
        .parse(store.readRoom())
        .storageMemory?.find((m) => key(m.position) === key(box));
      if (empty) {
        if (opened.length > 1 || take >= 0 || w.context().stock.rotten_flesh)
          return false;
        if (!remembered || remembered.stock.rotten_flesh) continue;
        if (!checked) {
          checked = Date.now();
          checkpoint("field-reserve-empty-updated");
        }
        if (Date.now() - checked < 6000) continue;
        checkpoint("field-reserve-empty-once");
      } else {
        const eaten = moves.findIndex(
          (m) =>
            m.operation.kind === "consume" &&
            m.operation.item === "rotten_flesh" &&
            m.status === "successful",
        );
        if (eaten < 0) continue;
        if (
          take < 0 ||
          take >= eaten ||
          moves
            .slice(take + 1, eaten)
            .some((m) => m.operation.kind === "move_to")
        )
          return false;
        await r.command(
          "execute store result score #fed fixture run data get entity " +
            bot +
            " foodLevel",
        );
        await r.command(
          "execute store result score #left fixture run data get block 17 208 -16 Items[0].count",
        );
        const fed = await readScore(r, "#fed", "fixture"),
          left = await readScore(r, "#left", "fixture");
        checkpoint(
          "field-reserve-fed-" + String(fed) + "-left-" + String(left),
        );
        if (
          fed <= start.food ||
          left !== 5 ||
          remembered?.stock.rotten_flesh !== 5
        )
          return false;
      }
      await r.command(
        "execute store success score #sown fixture if block 7 208 -14 wheat[age=3] if block 8 208 -14 wheat[age=3] if block 9 208 -14 wheat[age=3] if block 10 208 -14 wheat[age=3]",
      );
      return (
        (await readScore(r, "#sown", "fixture")) === 1 &&
        moves.some(
          (m) => m.operation.kind === "move_to" && m.status === "successful",
        )
      );
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

// The plot was already visited before a bone was found behind a wall.
// No more natural growth, teleports or inventory grants after departure.
export async function fieldMealTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  interruption?:
    | "hurt"
    | "contact"
    | "starving"
    | "detour"
    | "distant"
    | "depleted"
    | "injured",
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey;
  const anchor = { x: -5, y: 207, z: -16 },
    crop = { ...anchor, y: 208 };
  const home = { x: 12, y: 208, z: -16 };
  const dimension = w.context().dimension;
  const depleted = interruption === "depleted";
  const injured = interruption === "injured";
  const distant = interruption === "distant" || depleted || injured;
  const starving = interruption === "starving" || distant;
  const detour = interruption === "detour";
  const contact = interruption === "contact" || starving || detour;
  const pantry = { x: distant ? 54 : 24, y: 208, z: -16 };
  const work = { x: 7, y: 166, z: -16 };
  const relay = {
    dimension,
    work,
    entry: { ...work, x: 6 },
    chest: { ...work, z: -15 },
    crafting_table: { ...work, z: -17 },
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  const experience = initial(dimension, Date.now());
  experience.descended = true;
  experience.depart = Date.now();
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: contact ? { ...home, x: 49, y: 226 } : home },
      ...(contact ? { relay, experience } : {}),
      ...(starving
        ? {
            zones: [{ id: 1, dimension, kind: "supply", a: pantry, b: pantry }],
            storageMemory: [
              {
                position: pantry,
                dimension,
                stock: { rotten_flesh: 27 },
                space: {},
                at: Date.now(),
              },
            ],
          }
        : {}),
      garden: {
        dimension,
        anchor,
        plots: [0, 1, 2, 3].map((n) => ({ ...anchor, z: anchor.z + n })),
      },
      repairs: [
        {
          dimension,
          position: { x: 10, y: 211, z: -13 },
          item: "cobblestone",
          evidence: "blast",
          at: Date.now(),
        },
      ],
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      ...(contact
        ? [
            "fill 5 165 -18 9 165 -14 stone",
            "setblock 7 166 -15 chest",
            "setblock 7 166 -17 crafting_table",
          ]
        : []),
      "fill -10 207 -20 18 207 -12 grass_block",
      "fill -10 208 -20 18 212 -12 air",
      "fill 1 208 -17 1 210 -15 stone",
      "setblock -5 207 -15 water",
      distant
        ? "fill -5 207 -16 -5 207 -13 water"
        : "setblock -5 207 -16 farmland[moisture=7]",
      ...(detour ? ["setblock -5 207 -13 farmland[moisture=7]"] : []),
      ...(distant ? [] : ["setblock -5 208 -16 wheat[age=6]"]),
      "setblock -2 208 -14 crafting_table",
      ...(starving
        ? [
            `fill 19 207 -20 ${pantry.x + 2} 207 -12 grass_block`,
            `fill 19 208 -20 ${pantry.x + 2} 212 -12 air`,
            `setblock ${pantry.x} 208 -16 chest`,
            `item replace block ${pantry.x} 208 -16 container.0 with rotten_flesh 27`,
          ]
        : []),
      "tp " + bot + " 7.5 208 -15.5 90 0",
      "clear " + bot,
      ...(distant
        ? []
        : ["give " + bot + " wheat 2", "give " + bot + " wheat_seeds 1"]),
      ...(starving
        ? []
        : [
            'summon item 12.5 208 -15.5 {Item:{id:"minecraft:bone",count:1},Motion:[0.0d,0.0d,0.0d]}',
          ]),
      "effect give " +
        bot +
        (injured
          ? " hunger 2 220 true"
          : depleted
            ? " hunger 4 205 true"
            : starving
              ? " hunger 8 255 true"
              : " hunger 2 180 true"),
    ])
      await r.command(cmd);
    await delay(depleted ? 4250 : starving && !injured ? 8250 : 2250);
    const initialFood = w.context().food;
    if (injured) checkpoint("field-initial-food-" + String(initialFood));
    if (
      starving &&
      (injured
        ? initialFood < 7 || initialFood >= 18
        : depleted
          ? initialFood < 1 || initialFood > 6
          : initialFood !== 0)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await r.command(
      "damage " +
        bot +
        (injured
          ? " 17"
          : depleted
            ? " 7"
            : detour
              ? " 3"
              : contact
                ? " 9"
                : " 4") +
        " minecraft:generic",
    );
    await delay(600);
    const first = room.provision(await body.observe(), () => false);
    checkpoint(
      "field-initial-" +
        (first?.op?.kind ?? "none") +
        "-" +
        String(Number(first?.visitField === true)),
    );
    if (
      !first?.visitField ||
      first.op?.kind !== "move_to" ||
      w.context().stock.bone ||
      w.foodCrops().length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (interruption) {
      const dispatch = { live: true, contact: false };
      await room.supply(
        first,
        async (operation) => {
          if (operation.kind !== "move_to")
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          const cancel = new AbortController();
          const hp = w.context().health;
          const interrupted = await (async () => {
            if (contact) {
              const watch = travelContact(await body.observe(), owner);
              await expectRconSuccess(
                r,
                'summon husk 3.5 208 -14.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["field_route"]}',
              );
              try {
                await delay(400);
                return await body.execute(operation, cancel.signal, false, {
                  travelContact: watch,
                  onTravelThreat: () => {
                    dispatch.contact = true;
                    dispatch.live = false;
                    cancel.abort();
                  },
                });
              } finally {
                if (!starving) await r.command("kill @e[tag=field_route]");
              }
            }
            const walking = body.execute(operation, cancel.signal);
            try {
              for (let i = 0; i < 24 && w.context().position.x > 6.5; i++)
                await delay(50);
              if (w.context().position.x > 6.5)
                throw new SmokeError("MOVE_NOT_CONFIRMED");
              await r.command("damage " + bot + " 2 minecraft:generic");
              for (let i = 0; i < 10 && w.context().health >= hp; i++)
                await delay(50);
            } finally {
              dispatch.live = false;
              cancel.abort();
            }
            return walking;
          })();
          checkpoint("field-" + interruption + "-" + interrupted.status);
          if (
            interrupted.status !== "interrupted" ||
            !interrupted.sameLife ||
            (contact
              ? !dispatch.contact || (!starving && w.context().health !== hp)
              : w.context().health >= hp) ||
            w.context().health <= 0 ||
            w.foodCrops().length
          )
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          return null;
        },
        () => dispatch.live,
        () => dispatch.contact,
      );
      if (starving) {
        // Reproduce a completed retreat on foot. Leave the original
        // hostile on the field side, beyond the immediate danger radius.
        const retreat = await body.execute({
          kind: "move_to",
          position: { x: 17.5, y: 208, z: -15.5 },
          range: 0.5,
        });
        const afterRetreat = w.context().food;
        checkpoint(
          "field-after-retreat-" +
            retreat.status +
            "-" +
            String(w.context().health) +
            "-" +
            String(afterRetreat),
        );
        if (
          retreat.status !== "successful" ||
          (injured
            ? afterRetreat < 7 || afterRetreat >= 18 || w.context().health !== 3
            : depleted
              ? afterRetreat < 1 ||
                afterRetreat > 6 ||
                w.context().health !== 13
              : afterRetreat !== 0)
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        const plan = room.provision(
          await body.observe(),
          () => false,
          "preview",
        );
        checkpoint(
          "starving-choice-" +
            (plan?.take?.item === "rotten_flesh" ? "reserve" : "other"),
        );
        if (
          !plan ||
          plan.op?.kind !== "move_to" ||
          plan.take?.item !== "rotten_flesh" ||
          plan.take.count !== 1
        )
          return false;
        const from = new Date().toISOString();
        await runtime.start();
        for (let i = 0; i < 100; i++) {
          await delay(250);
          const moves = store.readOutcomeHistory({
            from,
            to: new Date().toISOString(),
            limit: 60,
          }).records;
          const took = moves.findIndex(
            (a) =>
              a.operation.kind === "window_transfer" &&
              a.status === "successful",
          );
          const firstAfter =
            took < 0
              ? undefined
              : moves
                  .slice(took + 1)
                  .find(
                    (a) =>
                      a.operation.kind === "move_to" ||
                      a.operation.kind === "consume",
                  );
          if (firstAfter?.operation.kind === "move_to") {
            checkpoint("starving-left-before-meal");
            return false;
          }
          if (w.context().health <= 0) return false;
          if (w.context().food === 0) continue;
          const eaten = moves.findIndex(
            (a) =>
              a.operation.kind === "consume" &&
              a.operation.item === "rotten_flesh" &&
              a.status === "successful",
          );
          if (eaten < 0) continue;
          await r.command(
            "execute store result score #fed fixture run data get entity " +
              bot +
              " foodLevel",
          );
          await r.command(
            `execute store result score #left fixture run data get block ${pantry.x} 208 -16 Items[0].count`,
          );
          await r.command(
            "execute store result score #mob fixture run data get entity @e[tag=field_route,limit=1] Health 10",
          );
          const fed = await readScore(r, "#fed", "fixture"),
            left = await readScore(r, "#left", "fixture");
          checkpoint(
            "starving-fed-" + String(fed) + "-remaining-" + String(left),
          );
          return (
            fed > afterRetreat &&
            took >= 0 &&
            took < eaten &&
            left === 26 &&
            (await readScore(r, "#mob", "fixture")) > 0 &&
            moves
              .slice(0, eaten)
              .some(
                (a) =>
                  a.operation.kind === "open_window" &&
                  a.status === "successful",
              ) &&
            moves.every((a) => a.bodyEvidence.sameLife)
          );
        }
        return false;
      }
      if (detour) {
        await delay(1000);
        const after = w.context();
        const retry = room.provision(await body.observe(), () => false);
        const other = { ...crop, z: -13 };
        checkpoint(
          "detour-" +
            String(after.health) +
            "-" +
            String(after.food) +
            "-" +
            (retry?.visitField ? "field" : "other"),
        );
        if (
          dispatch.live ||
          after.health !== 17 ||
          after.food >= 18 ||
          !retry?.visitField ||
          retry.op?.kind !== "move_to" ||
          retry.op.position.x !== other.x + 0.5 ||
          retry.op.position.y !== other.y ||
          retry.op.position.z !== other.z + 0.5 ||
          room.awaitingHarvest
        )
          return false;
        await executeRepairStep(room, body, dimension, retry, "field-detour");
        const pos = await readServerPosition(r, bot);
        checkpoint("detour-arrived");
        return (
          Math.hypot(
            pos.x - other.x - 0.5,
            pos.y - other.y,
            pos.z - other.z - 0.5,
          ) <= 2.5 &&
          w.block({ ...other, y: other.y - 1 }) === "farmland" &&
          w.context().stock.wheat === 2 &&
          w.context().health > 0
        );
      }
      const stoppedAt = Date.now();
      await delay(1000);
      if (
        dispatch.live ||
        room.provision(await body.observe(), () => false, "preview")?.visitField
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      checkpoint("field-" + interruption + "-deferred");
      if (contact) {
        await delay(56000 - (Date.now() - stoppedAt));
        const pending = room.provision(await body.observe(), () => false);
        checkpoint(
          "field-contact-retry-" +
            (pending?.op?.kind ?? "none") +
            "-" +
            String(Number(room.awaitingHarvest)),
        );
        if (pending || !room.awaitingHarvest)
          throw new SmokeError("MOVE_NOT_CONFIRMED");
      }
      await delay(61500 - (Date.now() - stoppedAt));
      const retry = room.provision(
        await body.observe(),
        () => false,
        "selection",
      );
      if (!retry?.visitField || retry.op?.kind !== "move_to")
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      checkpoint("field-" + interruption + "-retried");
      await executeRepairStep(room, body, dimension, retry, "field");
    } else await executeRepairStep(room, body, dimension, first, "field");
    if (
      w.cropAge(crop) !== 6 ||
      !w.foodCrops().some((p) => key(p) === key(crop))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Dispatch the actual return leg so the prospect pause and field
    // interval overlap before the autonomous planner resumes.
    await executeRepairStep(
      room,
      body,
      dimension,
      {
        phase: "return",
        returning: true,
        survey: home,
        op: {
          kind: "move_to",
          position: { x: 12.5, y: 208, z: -15.5 },
          range: 0.5,
        },
      },
      "field-return",
    );
    await delay(600);
    const before = w.context();
    if (
      Math.floor(before.position.x) !== home.x ||
      Math.floor(before.position.z) !== home.z ||
      before.stock.bone !== 1 ||
      before.stock.wheat !== 2 ||
      before.food >= 18 ||
      w.foodCrops().length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const next = room.provision(await body.observe(), () => false, "preview");
    checkpoint(
      "field-revisit-" +
        (next?.op?.kind ?? "none") +
        "-" +
        String(Number(next?.visitField === true)),
    );
    if (!next?.visitField) throw new SmokeError("MOVE_NOT_CONFIRMED");
    const from = new Date().toISOString();
    await runtime.start();
    let last = 0;
    for (let i = 0; i < 160; i++) {
      await delay(250);
      const moves = store
        .readOutcomeHistory({ from, to: new Date().toISOString(), limit: 80 })
        .records.filter((a) => a.status === "successful");
      if (moves.length > last) {
        checkpoint(
          "field-" +
            moves
              .slice(last)
              .map((a) => a.operation.kind)
              .join("-") +
            "-food-" +
            String(w.context().food),
        );
        last = moves.length;
      }
      const eaten = moves.findIndex((a) => a.operation.kind === "consume");
      if (eaten < 0) continue;
      const follow = moves
        .slice(eaten + 1)
        .find((a) => !["look", "look_sweep"].includes(a.operation.kind));
      if (!follow) continue;
      const order = [
        moves.findIndex((a) => a.operation.kind === "move_to"),
        moves.findIndex(
          (a) =>
            a.operation.kind === "craft" && a.operation.item === "bone_meal",
        ),
        moves.findIndex(
          (a) =>
            a.operation.kind === "use" &&
            a.operation.target.kind === "block" &&
            key(a.operation.target.position) === key(crop),
        ),
        moves.findIndex(
          (a) =>
            a.operation.kind === "dig" &&
            key(a.operation.position) === key(crop),
        ),
        moves.findIndex(
          (a) =>
            a.operation.kind === "place" &&
            key(a.operation.position) === key(crop) &&
            a.operation.item === "wheat_seeds",
        ),
        moves.findIndex(
          (a) => a.operation.kind === "craft" && a.operation.item === "bread",
        ),
        eaten,
      ];
      await r.command(
        "execute store result score #fed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#fed", "fixture");
      checkpoint(
        "field-meal-" +
          order.join("-") +
          "-fed-" +
          String(fed) +
          "-next-" +
          follow.operation.kind,
      );
      return (
        order.every((n, j) => n > (order[j - 1] ?? -1)) &&
        fed > before.food &&
        moves.every((a) => a.bodyEvidence.sameLife) &&
        roomSchema.parse(store.readRoom()).repairs.length === 1 &&
        (await readInventoryCount(r, bot, "bone", "#bones", "fixture")) === 0 &&
        w.block(crop) === "wheat"
      );
    }
    throw new SmokeError("JOURNEY_INCOMPLETE");
  } finally {
    await runtime.shutdown();
    if (starving) await r.command("kill @e[tag=field_route]");
    store.close();
  }
}

// The crop lies outside the recovery radius and is not a saved field.
// All supplies are present before dispatch. A blind return loses the meal.
export async function recoveryCropTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  mode: boolean | "harvest" | "bone-meal" = false,
) {
  const fertilize = mode === "bone-meal";
  const distant = mode === "bone-meal" ? false : mode;
  const counters = [
    ["mealPickup", "picked_up:minecraft.bone_meal"],
    ["mealApplied", "used:minecraft.bone_meal"],
    ["mealWheat", "picked_up:minecraft.wheat"],
    ["mealBread", "crafted:minecraft.bread"],
    ["mealEaten", "used:minecraft.bread"],
  ] as const;
  const added: string[] = [];
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: 12, y: 208, z: -16 };
  const crop = { x: -5, y: 208, z: -16 };
  const anchor = { ...crop, y: crop.y - 1 };
  store.writeRoom(
    roomSchema.parse(
      distant
        ? {
            garden: {
              dimension: client.survey.context().dimension,
              anchor,
              plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z: anchor.z + z })),
            },
          }
        : { landmarks: { home } },
    ),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      ...(distant
        ? [
            "forceload add -10 -20 127 -12",
            "fill -10 207 -20 127 207 -12 grass_block",
          ]
        : ["fill -10 207 -20 18 207 -12 grass_block"]),
      "setblock -5 207 -15 water",
      "setblock -5 207 -16 farmland[moisture=7]",
      fertilize
        ? "setblock -5 208 -16 wheat[age=6]"
        : "setblock -5 208 -16 wheat[age=7]",
      "setblock -2 208 -14 crafting_table",
      "tp " +
        bot +
        (distant === "harvest"
          ? " 120.5 208 -15.5 -90 20"
          : distant
            ? " 122.5 208 -15.5 90 10"
            : " 1.5 208 -15.5 90 10"),
      "clear " + bot,
      "give " + bot + " wheat 2",
      // Replanting should not depend on the random seed yield.
      ...(fertilize ? ["give " + bot + " wheat_seeds 1"] : []),
      ...(distant === "harvest"
        ? [
            "fill 123 208 -16 123 211 -16 birch_log",
            "setblock 123 212 -16 birch_leaves[persistent=true]",
            "give " + bot + " stone_axe",
          ]
        : []),
    ])
      await r.command(cmd);
    await delay(2500);
    const w = client.survey;
    if (distant === "harvest") {
      const root = { x: 123, y: 208, z: -16 };
      await body.execute({
        kind: "look",
        target: { x: 123.5, y: 208.5, z: -15.5 },
      });
      const cut = timberStep(
        w,
        w.context(),
        "採木",
        (p) => key(p) === key(root),
      );
      if (w.context().health !== 20 || cut?.op?.kind !== "dig" || !cut.harvest)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const dispatch: Execute = async (op, _phase, _expected, guard) => {
        const result = await body.execute(
          op,
          undefined,
          true,
          guard ? { confirmDig: guard } : undefined,
        );
        if (result.status !== "successful")
          throw new SmokeError("JOURNEY_INCOMPLETE");
        return body.observe();
      };
      await room.supply(cut, dispatch, () => true);
      await delay(800);
      const preview = async () =>
        room.provision(await body.observe(), () => false, "preview");
      let healthy = await preview();
      if (healthy?.op?.kind === "collect_item") {
        await room.supply(healthy, dispatch, () => true);
        await delay(400);
        healthy = await preview();
      }
      if (
        w.block(root) !== "air" ||
        healthy?.op?.kind !== "dig" ||
        healthy.harvest !== cut.harvest ||
        healthy.expectedBlock !== "birch_log"
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("harvest-would-continue");
    }
    if (fertilize) {
      for (const [name, stat] of counters) {
        await expectRconSuccess(
          r,
          `scoreboard objectives add ${name} minecraft.${stat}`,
        );
        added.push(name);
        await r.command(`scoreboard players set ${bot} ${name} 0`);
        if ((await readScore(r, bot, name)) !== 0)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
      }
      await r.command(
        "execute store success score #unripe fixture run execute if block -5 208 -16 wheat[age=6]",
      );
      if ((await readScore(r, "#unripe", "fixture")) !== 1)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
    }
    await r.command("effect give " + bot + " minecraft:hunger 2 180 true");
    await delay(2250);
    await r.command("damage " + bot + " 13 minecraft:generic");
    if (fertilize)
      await r.command(
        'summon item -0.5 208 -15.5 {Item:{id:"minecraft:bone_meal",count:1},Motion:[0.0d,0.0d,0.0d]}',
      );
    await delay(600);
    const start = await body.observe();
    const drop = start.perception.nearbyDroppedItems?.entities.find(
      (d) => d.droppedItem?.name === "bone_meal" && d.droppedItem.count === 1,
    );
    if (
      fertilize &&
      (!drop ||
        w.context().stock.bone_meal ||
        w.context().stock.bread ||
        w.context().stock.wheat_seeds !== 1 ||
        w.cropAge(crop) !== 6)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (
      start.self.health !== 7 ||
      start.self.food !== 16 ||
      w.context().stock.wheat !== 2 ||
      Boolean(distant) === w.foodCrops().some((p) => key(p) === key(crop))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const first = room.provision(start, () => false, "preview");
    checkpoint("crop-first-" + (first?.op?.kind ?? "none"));
    if (fertilize) {
      if (first?.op?.kind !== "collect_item" || first.op.entityId !== drop?.id)
        return false;
    } else if (
      first?.op?.kind !== "move_to" ||
      (distant
        ? first.visitField !== false ||
          first.op.position.x < 99 ||
          first.op.position.x > 117
        : first.expectedBlock !== "wheat")
    )
      return false;
    const from = new Date().toISOString();
    await runtime.start();
    let last = "";
    for (let i = 0; i < (distant ? 240 : 120); i++) {
      await delay(250);
      const c = w.context();
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      const op = ops.at(-1)?.operation.kind;
      if (op && op !== last) {
        checkpoint("crop-" + op);
        last = op;
      }
      if (c.health <= 0 || (c.food < 18 && c.position.x > (distant ? 123 : 3)))
        return false;
      if (
        c.food >= 18 &&
        c.health > 7 &&
        ops.some(
          (e) =>
            e.status === "successful" &&
            e.operation.kind === "dig" &&
            key(e.operation.position) === key(crop),
        ) &&
        ops.some(
          (e) =>
            e.status === "successful" &&
            e.operation.kind === "craft" &&
            e.operation.item === "bread",
        ) &&
        ops.some(
          (e) => e.status === "successful" && e.operation.kind === "consume",
        )
      ) {
        await r.command(
          "execute store result score #meal fixture run data get entity " +
            bot +
            " foodLevel",
        );
        await r.command(
          "execute store result score #healed fixture run data get entity " +
            bot +
            " Health 10",
        );
        if (fertilize) {
          if (ops.some((e) => !e.bodyEvidence.sameLife)) return false;
          const actions = ops
            .filter((e) => e.status === "successful")
            .map((e) => e.operation);
          const order = [
            actions.findIndex(
              (a) => a.kind === "collect_item" && a.entityId === drop?.id,
            ),
            actions.findIndex(
              (a) =>
                a.kind === "use" &&
                a.target.kind === "block" &&
                key(a.target.position) === key(crop),
            ),
            actions.findIndex(
              (a) => a.kind === "dig" && key(a.position) === key(crop),
            ),
            actions.findIndex(
              (a) =>
                a.kind === "place" &&
                a.item === "wheat_seeds" &&
                key(a.position) === key(crop),
            ),
            actions.findIndex((a) => a.kind === "craft" && a.item === "bread"),
            actions.findIndex(
              (a) => a.kind === "consume" && (!a.item || a.item === "bread"),
            ),
          ];
          checkpoint("crop-order-" + order.join("-"));
          if (order.some((n, i) => n <= (order[i - 1] ?? -1))) return false;
          // With random growth disabled, the third grain must come from
          // the treated crop. Counters survive actions between observations.
          for (const [name] of counters) {
            const count = await readScore(r, bot, name);
            checkpoint("crop-" + name + "-" + String(count));
            if (count !== 1) return false;
          }
          await r.command(
            "execute store success score #replanted fixture run execute if block -5 208 -16 wheat[age=0] if block -5 207 -16 farmland",
          );
          if (
            (await readScore(r, "#replanted", "fixture")) !== 1 ||
            (await readInventoryCount(
              r,
              bot,
              "bone_meal",
              "#mealLeft",
              "fixture",
            )) !== 0
          )
            return false;
        }
        const hp = await readScore(r, "#healed", "fixture");
        const fed = await readScore(r, "#meal", "fixture");
        checkpoint("crop-fed-" + String(fed) + "-hp-" + String(hp));
        if (distant === "harvest") {
          await r.command(
            "execute store success score #uncut fixture run execute if block 123 208 -16 air if block 123 209 -16 birch_log if block 123 210 -16 birch_log if block 123 211 -16 birch_log",
          );
          if ((await readScore(r, "#uncut", "fixture")) !== 1) return false;
          checkpoint("harvest-paused");
        }
        if (distant) {
          const at = await readServerPosition(r, bot);
          checkpoint("garden-arrival-" + String(Math.floor(at.x)));
          if (Math.abs(at.x - crop.x) > 8) return false;
        }
        return (
          fed >= 18 &&
          hp > 70 &&
          w.block(crop) === "wheat" &&
          w.cropAge(crop) !== 7
        );
      }
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    for (const name of added)
      await r.command("scoreboard objectives remove " + name);
    if (distant) await r.command("forceload remove -10 -20 127 -12");
  }
}

export async function mealReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  source:
    | "bread"
    | "berries"
    | "pantry"
    | "furnace"
    | "sighting"
    | "reserve"
    | "recovering"
    | "choice"
    | "second"
    | "work" = "bread",
) {
  const wild = source !== "bread",
    sighting = source === "sighting",
    work = source === "work",
    recovering = source === "recovering",
    onFurnace = source === "furnace",
    pantry = source === "pantry" || onFurnace,
    reserve = sighting || source === "reserve" || recovering || pantry,
    second = source === "second",
    emergency = reserve || source === "choice" || second;
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: sighting ? -10 : wild ? 10 : 16, y: 208, z: -16 },
    anchor = { x: 18, y: pantry ? 224 : 207, z: -16 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: pantry ? { ...home, y: 225 } : home },
      relay: pantry
        ? {
            dimension: client.survey.context().dimension,
            work: home,
            entry: { ...home, x: 9 },
            chest: { ...home, z: -15 },
            crafting_table: { ...home, z: -17 },
            furnace: { ...home, x: 11, z: -15 },
            placed: ["crafting_table", "chest"],
            visits: 1,
          }
        : undefined,
      storageMemory: pantry
        ? [
            {
              position: { ...home, z: -15 },
              dimension: client.survey.context().dimension,
              stock: { rotten_flesh: 23 },
              space: {},
              at: Date.now(),
            },
          ]
        : [],
      repairs: work
        ? [
            {
              dimension: client.survey.context().dimension,
              position: { x: -6, y: 207, z: -16 },
              at: Date.now(),
              item: "dirt",
              evidence: "design",
            },
          ]
        : [],
      garden:
        wild && !pantry
          ? undefined
          : {
              dimension: client.survey.context().dimension,
              anchor,
              plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z: anchor.z + z })),
            },
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "fill -18 207 -20 22 207 -12 cobblestone",
      ...(wild
        ? [
            pantry
              ? "setblock 10 208 -17 crafting_table"
              : second
                ? "setblock 0 208 -16 crafting_table"
                : "setblock 1 208 -16 crafting_table",
            ...(work
              ? [
                  "setblock -6 207 -16 air",
                  "setblock -6 206 -16 dirt",
                  "setblock 13 208 -16 chest",
                  "item replace block 13 208 -16 container.0 with bread 5",
                ]
              : reserve
                ? []
                : [
                    "fill 13 207 -18 13 207 -14 grass_block",
                    "fill 13 208 -18 13 208 -14 sweet_berry_bush[age=3]",
                  ]),
          ]
        : [
            "setblock -12 208 -16 chest",
            "setblock -13 208 -16 crafting_table",
          ]),
      "tp " +
        bot +
        (work ? " -2.5 208 -15.5 -90 10" : " 10.5 208 -15.5 -90 10"),
      "clear " + bot,
      ...(work ? ["give " + bot + " dirt 1"] : []),
      ...(pantry
        ? [
            "setblock 10 208 -15 chest",
            "setblock 11 208 -15 furnace",
            ...(onFurnace
              ? [
                  "setblock 10 209 -15 chest",
                  "tp " + bot + " 11.5 209 -14.5 90 20",
                ]
              : []),
            "item replace block 10 208 -15 container.0 with rotten_flesh 23",
            "give " + bot + " spruce_planks 6",
            "give " + bot + " stick 5",
            "give " + bot + " cobblestone 64",
            "give " + bot + " torch 8",
          ]
        : emergency
          ? ["give " + bot + " rotten_flesh 6"]
          : []),
      ...(wild && !pantry
        ? [
            "give " + bot + " iron_ingot 3",
            "give " + bot + " stick 2",
            "give " + bot + " torch 16",
          ]
        : []),
    ])
      await r.command(cmd);
    await delay(2500);
    await r.command(
      "effect give " +
        bot +
        (emergency
          ? " minecraft:hunger 2 205 true"
          : " minecraft:hunger 2 180 true"),
    );
    await delay(2250);
    await r.command(
      "damage " +
        bot +
        (sighting
          ? " 9 minecraft:generic"
          : recovering
            ? " 11 minecraft:generic"
            : emergency
              ? " 16 minecraft:generic"
              : " 13 minecraft:generic"),
    );
    if (sighting)
      await r.command(
        'summon husk 20.5 208 -15.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,Tags:["meal_sighting"]}',
      );
    if (second)
      await r.command(
        'summon item 12.5 208 -15.5 {Item:{id:"minecraft:sweet_berries",count:1},Motion:[0.0d,0.0d,0.0d]}',
      );
    if (!wild)
      await r.command(
        'summon item 16.5 208 -15.5 {Item:{id:"minecraft:bread",count:5},Motion:[0.0d,0.0d,0.0d]}',
      );
    await delay(600);
    const start = await body.observe();
    if (
      (start.self.health ?? 20) >= 12 ||
      (start.self.food ?? 20) >= 18 ||
      (emergency &&
        (start.self.food !== 15 ||
          start.self.health !== (sighting ? 11 : recovering ? 9 : 4) ||
          (client.survey.context().stock.rotten_flesh ?? 0) !==
            (pantry ? 0 : 6))) ||
      (wild
        ? client.survey.ripeBerries().length > 0 === (reserve || work)
        : !start.perception.nearbyDroppedItems?.entities.some(
            (d) => d.droppedItem?.name === "bread",
          ) || !client.survey.baseChests().some((p) => p.x === -12))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (sighting) {
      const [enemy, other] = visibleThreats(start, owner);
      if (
        other ||
        enemy?.name !== "husk" ||
        Math.abs(enemy.distance - 10) > 0.1
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      // With no held meal to recheck, the same view should lead home.
      const back = room.provision(start, () => false, "preview");
      if (
        !back?.retreat ||
        back.op?.kind !== "move_to" ||
        back.op.position.x >= 0
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      checkpoint("recover-visible-10");
    }
    if (work) {
      const back = room.provision(start, () => false);
      if (!back?.retreat || back.op?.kind !== "move_to") return false;
      await executeRepairStep(room, body, start.dimension, back, "recover");
      const here = client.survey.context();
      if (here.position.x < 8 || here.stock.dirt !== 1 || here.food >= 18)
        return false;
      checkpoint("recover-home-wounded");
    }
    if (pantry) {
      if (
        onFurnace &&
        (Math.floor(start.self.position.x) !== 11 ||
          start.self.position.y !== 209 ||
          Math.floor(start.self.position.z) !== -15)
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const first = room.provision(start, () => false, "preview");
      checkpoint("recover-pantry-" + (first?.op?.kind ?? "none"));
      if (
        (!onFurnace && first?.op?.kind !== "open_window") ||
        !first ||
        !("take" in first) ||
        first.take.item !== "rotten_flesh" ||
        first.take.count !== 1
      )
        throw new SmokeError("JOURNEY_INCOMPLETE");
    } else if (!reserve) {
      const first = room.provision(
        work ? await body.observe() : start,
        () => false,
        "preview",
      );
      checkpoint(
        "recover-first-" +
          (first && "storage" in first
            ? "inspect"
            : (first?.op?.kind ?? "none")),
      );
      if (
        work
          ? !(first && "storage" in first)
          : first?.op?.kind !== (wild && !second ? "use" : "collect_item")
      )
        return false;
    } else checkpoint("recover-reserve-start");
    const from = new Date().toISOString();
    await runtime.start();
    let fed = false,
      craftedAtTable = false,
      priorHealth = start.self.health ?? 20,
      injuries = 0;
    let hurtBeforeReserve = false;
    for (let i = 0; i < 120; i++) {
      await delay(250);
      const c = client.survey.context();
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      if (sighting && !fed) {
        const meal = ops.find(
          (e) => e.operation.kind === "consume" && e.status === "successful",
        );
        if (!meal && c.position.x < 10) {
          checkpoint("recover-left-before-meal");
          return false;
        }
        if (meal) {
          const pos = meal.bodyEvidence.before.position;
          if (
            !pos ||
            Math.floor(pos.x) !== 10 ||
            Math.floor(pos.z) !== -16 ||
            meal.operation.kind !== "consume" ||
            meal.operation.item !== "rotten_flesh" ||
            c.food < 18
          )
            return false;
          checkpoint("recover-fed-at-origin");
        }
      }
      if (onFurnace) {
        const open = ops.find((o) => o.operation.kind === "open_window");
        if (open) {
          const feet = open.bodyEvidence.before.position;
          if (
            open.status !== "successful" ||
            !feet ||
            Math.floor(feet.y) !== home.y
          ) {
            checkpoint("pantry-open-" + open.status + "-y" + String(feet?.y));
            return false;
          }
        }
      }
      if (pantry && i % 32 === 0)
        checkpoint(
          "pantry-" +
            String(Math.floor(c.health)) +
            "-" +
            String(c.food) +
            "-x" +
            String(Math.floor(c.position.x)) +
            "-" +
            ops
              .slice(-6)
              .map((o) => o.operation.kind)
              .join("-"),
        );
      if (emergency && c.health <= 0) return false;
      if (emergency && c.health < priorHealth) {
        if (++injuries > 1) return false;
        if (
          second &&
          fed &&
          c.food === 17 &&
          c.stock.rotten_flesh === 6 &&
          ops.some(
            (e) => e.operation.kind === "use" && e.status === "successful",
          )
        ) {
          hurtBeforeReserve = true;
          checkpoint("recover-hurt-after-fruit");
        }
      }
      priorHealth = c.health;
      if (!fed) {
        if (c.position.x < (work ? 8 : 9) || c.health <= 0) return false;
        if (
          !ops.some(
            (e) => e.operation.kind === "consume" && e.status === "successful",
          )
        )
          continue;
        if (
          (work &&
            !ops.some(
              (e) =>
                e.operation.kind === "window_transfer" &&
                e.operation.item === "bread" &&
                e.operation.direction === "window_to_inventory" &&
                e.status === "successful",
            )) ||
          (pantry &&
            (!ops.some(
              (e) =>
                e.operation.kind === "window_transfer" &&
                e.operation.item === "rotten_flesh" &&
                e.operation.count === 1 &&
                e.operation.direction === "window_to_inventory" &&
                e.status === "successful",
            ) ||
              ops
                .slice(
                  0,
                  ops.findIndex(
                    (e) =>
                      e.operation.kind === "consume" &&
                      e.status === "successful",
                  ),
                )
                .some((e) => e.operation.kind === "craft"))) ||
          (!reserve &&
            !work &&
            !ops.some(
              (e) =>
                e.operation.kind === "collect_item" &&
                e.status === "successful",
            )) ||
          (wild &&
            !work &&
            !second &&
            !reserve &&
            !ops.some(
              (e) => e.operation.kind === "use" && e.status === "successful",
            )) ||
          c.food <= (start.self.food ?? 20)
        )
          return false;
        await r.command(
          "execute store result score #meal fixture run data get entity " +
            bot +
            " foodLevel",
        );
        if ((await readScore(r, "#meal", "fixture")) <= (start.self.food ?? 20))
          return false;
        if (
          second &&
          (Math.floor(c.position.x) <= 10 ||
            c.food !== 17 ||
            c.stock.rotten_flesh !== 6 ||
            ops.some((e) => e.operation.kind === "use"))
        )
          return false;
        fed = true;
        checkpoint(second ? "recover-one-berry-17" : "recover-fed");
      }
      // Regeneration may cross the starting health after leaving the table.
      if (
        wild &&
        (pantry
          ? Math.hypot(c.position.x - 10.5, c.position.z + 16.5) < 4
          : c.position.x < 4) &&
        ops.some(
          (e) => e.operation.kind === "craft" && e.status === "successful",
        )
      )
        craftedAtTable = true;
      if (
        c.health > (start.self.health ?? 20) &&
        (wild
          ? craftedAtTable
          : c.position.x < -8 &&
            ops.some(
              (e) =>
                e.operation.kind === "open_window" && e.status === "successful",
            ))
      ) {
        if (wild) {
          await r.command(
            "execute store result score #healed fixture run data get entity " +
              bot +
              " Health 10",
          );
          const hp = await readScore(r, "#healed", "fixture");
          if (hp <= 10 * (start.self.health ?? 20)) return false;
          checkpoint(
            "recover-vitals-" +
              String(start.self.food) +
              "-" +
              String(c.food) +
              "-" +
              String(start.self.health) +
              "-" +
              String(hp),
          );
        }
        if (emergency) {
          await r.command(
            "execute store result score #remaining fixture run clear " +
              bot +
              " rotten_flesh 0",
          );
          const left = await readScore(r, "#remaining", "fixture");
          checkpoint("recover-reserve-left-" + String(left));
          if (
            (pantry
              ? left !== 0
              : (left !== 6 &&
                  !(left === 5 && (reserve || hurtBeforeReserve))) ||
                (reserve && left !== 5)) ||
            (second &&
              (!ops.some(
                (e) => e.operation.kind === "use" && e.status === "successful",
              ) ||
                ops.filter(
                  (e) =>
                    e.operation.kind === "consume" && e.status === "successful",
                ).length < 2)) ||
            (reserve &&
              (ops.filter((e) => e.operation.kind === "consume").length !== 1 ||
                ops.some((e) => e.operation.kind === "collect_item")))
          )
            return false;
        }
        if (
          work &&
          (client.survey.block({ x: -6, y: 207, z: -16 }) !== "air" ||
            c.stock.dirt !== 1)
        )
          return false;
        checkpoint("recover-resumed");
        return true;
      }
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    if (sighting) await r.command("kill @e[tag=meal_sighting]");
  }
}

export async function mealContactTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  armored: boolean | "pursuit" = false,
) {
  const pursuit = armored === "pursuit";
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const from = new Date().toISOString();
  const history = () =>
    store.readOutcomeHistory({ from, to: new Date().toISOString(), limit: 40 })
      .records;
  const bread = () => readInventoryCount(r, bot, "bread", "#loaves", "fixture");
  const food = async () => {
    await r.command(
      "execute store result score #fed fixture run data get entity " +
        bot +
        " foodLevel",
    );
    return readScore(r, "#fed", "fixture");
  };
  try {
    for (const cmd of [
      ...(armored
        ? ["fill -26 230 -26 26 230 26 stone"]
        : [
            "fill -4 230 -1 1 233 4 stone",
            "fill -2 231 0 0 232 0 air",
            "fill 0 231 1 0 232 1 air",
            "fill -2 231 3 -2 232 3 air",
          ]),
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      ...(armored
        ? [
            `item replace entity ${bot} armor.head with iron_helmet`,
            `item replace entity ${bot} armor.chest with iron_chestplate`,
            `item replace entity ${bot} armor.legs with iron_leggings`,
            `item replace entity ${bot} armor.feet with iron_boots`,
            `item replace entity ${bot} weapon.mainhand with iron_sword`,
            `summon husk ${pursuit ? "-7.0" : "-3.5"} 231 0.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,Tags:["meal_contact_fixture"]}`,
          ]
        : []),
      "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    const hungry = await food();
    if (hungry <= 6 || hungry >= (armored ? 20 : 18) || (await bread()) !== 5)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    if (armored) {
      const view = await body.observe();
      const [mob, other] = visibleThreats(view, owner);
      const armor = client.survey.wornArmor();
      if (
        mob?.name !== "husk" ||
        other ||
        Math.abs(mob.distance - (pursuit ? 7.5 : 4)) > 0.2 ||
        view.self.food !== hungry ||
        (view.self.health ?? 0) < 16 ||
        view.self.equipment.hand?.name !== "iron_sword" ||
        !armor.includes("iron_chestplate") ||
        !armor.includes("iron_leggings") ||
        armor.length !== 4
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const selector = "@e[tag=meal_contact_fixture,limit=1]";
      if (pursuit) {
        const live = body.trackContact?.(mob.id);
        if (!live || hungry !== 16 || view.self.health !== 20)
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        const close = async (distance: number) => {
          await expectRconSuccess(
            r,
            `execute at ${bot} run tp ${selector} ~-${distance} ~ ~`,
          );
          const origin = await readServerPosition(r, selector);
          for (let i = 0; i < 12; i++) {
            const [near, extra] = visibleThreats(await body.observe(), owner);
            if (
              live() &&
              near?.id === mob.id &&
              !extra &&
              Math.abs(near.distance - distance) < 0.25
            ) {
              checkpoint("meal-pursuit-gap-" + near.distance.toFixed(2));
              return (p: Point) => Math.hypot(p.x - origin.x, p.z - origin.z);
            }
            await delay(15);
          }
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        };
        await runtime.start();
        const eating = () =>
          store.snapshot().activeOperation?.operation.kind === "consume";
        for (let i = 0; i < 100 && !eating(); i++) await delay(40);
        await delay(250);
        if (!eating() || history().some((a) => a.operation.kind === "move_to"))
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("meal-pursuit-start");
        // Reposition only the original husk. Never damage the player or
        // interrupt an operation from the fixture.
        const firstGap = await close(4.6);
        let gap: ((p: Point) => number) | undefined;
        let minimum = Infinity;
        for (let i = 0; i < 400; i++) {
          await delay(40);
          const ops = history();
          const meals = ops.filter((a) => a.operation.kind === "consume");
          const first = meals[0];
          if (!first) continue;
          if (
            first.status !== "interrupted" ||
            !live() ||
            ops.some(
              (a) => !a.bodyEvidence.sameLife || a.operation.kind === "attack",
            )
          )
            return false;
          const moves = ops.filter(
            (a) =>
              a.operation.kind === "move_to" &&
              a.status === "successful" &&
              a.purpose === "包囲・復活地点の危険から離脱",
          );
          if (!gap) {
            const at = moves[0]?.bodyEvidence.after.position;
            if (!at) continue;
            if (moves.length !== 1 || firstGap(at) <= 7.5 || meals.length !== 1)
              throw new SmokeError("MOVE_NOT_CONFIRMED");
            // Restore the original distance before the next decision.
            gap = await close(7.5);
            checkpoint("meal-pursuit-first-" + firstGap(at).toFixed(2));
            if ((await bread()) !== 5 || (await food()) !== hungry)
              throw new SmokeError("SERVER_READBACK_MISMATCH");
          }
          if (eating()) {
            const d = gap(await readServerPosition(r, bot));
            if (minimum === Infinity)
              checkpoint(
                `meal-pursuit-retry-${moves.length}-gap-${d.toFixed(2)}`,
              );
            minimum = Math.min(minimum, d);
            if (moves.length < 2 || minimum < 9) return false;
          }
          const meal = meals[1];
          if (!meal) continue;
          const start = meal.bodyEvidence.before.position;
          const fed = await food();
          checkpoint(`meal-pursuit-${meal.status}-fed-${fed}`);
          return (
            meals.length === 2 &&
            meal.status === "successful" &&
            moves.length >= 2 &&
            !!start &&
            gap(start) >= 9 &&
            Number.isFinite(minimum) &&
            gap(await readServerPosition(r, selector)) < 0.1 &&
            (await bread()) === 4 &&
            fed > hungry &&
            client.survey.context().health === 20
          );
        }
        return false;
      }
      // Isolate the first meal decision from damage and pursuit. Neither
      // the contact nor the player is relocated once the runtime starts.
      const origin = await readServerPosition(r, selector);
      const gap = (p: Point) => Math.hypot(p.x - origin.x, p.z - origin.z);
      checkpoint(`armored-start-${hungry}-gap-${mob.distance.toFixed(2)}`);
      await runtime.start();
      let walking = 0;
      let eating = Infinity;
      for (let i = 0; i < 180; i++) {
        await delay(80);
        const kind = store.snapshot().activeOperation?.operation.kind;
        if (kind === "move_to" || kind === "consume") {
          const distance = gap(await readServerPosition(r, bot));
          if (kind === "move_to") walking = Math.max(walking, distance);
          else {
            if (eating === Infinity)
              checkpoint(
                `armored-walk-${walking.toFixed(2)}-eat-${distance.toFixed(2)}`,
              );
            eating = Math.min(eating, distance);
            if (eating < 5) return false;
          }
        }
        const ops = history();
        const meal = ops.find((a) => a.operation.kind === "consume");
        if (!meal) continue;
        const start = meal.bodyEvidence.before.position;
        const fed = await food();
        checkpoint(`armored-min-eating-${eating.toFixed(2)}-fed-${fed}`);
        return (
          meal.status === "successful" &&
          !!start &&
          gap(start) >= 5 &&
          Number.isFinite(eating) &&
          walking > mob.distance &&
          ops.some(
            (a) => a.operation.kind === "move_to" && a.status === "successful",
          ) &&
          ops.every((a) => a.bodyEvidence.sameLife) &&
          gap(await readServerPosition(r, selector)) < 0.1 &&
          (await bread()) === 4 &&
          fed > hungry
        );
      }
      return false;
    }
    await runtime.start();
    for (
      let i = 0;
      i < 100 && store.snapshot().activeOperation?.operation.kind !== "consume";
      i++
    )
      await delay(40);
    await delay(250);
    if (store.snapshot().activeOperation?.operation.kind !== "consume")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("meal-start-" + String(hungry));
    // Bring a stationary enemy into reach without an attack or damage wake.
    await expectRconSuccess(
      r,
      'summon husk -1.5 231 0.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["meal_contact_fixture"]}',
    );
    let hit = false;
    for (let i = 0; i < 150; i++) {
      await delay(80);
      const ops = history();
      const meal = ops.find(
        (a) => a.operation.kind === "consume" && a.status === "successful",
      );
      if (!hit) {
        if (meal) {
          checkpoint("meal-exposed");
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        }
        if (
          !ops.some(
            (a) => a.operation.kind === "attack" && a.status === "successful",
          )
        )
          continue;
        await r.command(
          "execute store result score #mob fixture run data get entity @e[tag=meal_contact_fixture,limit=1] Health 10",
        );
        const hp = await readScore(r, "#mob", "fixture");
        if (
          hp <= 0 ||
          hp >= 200 ||
          !ops.some(
            (a) => a.operation.kind === "consume" && a.status === "interrupted",
          ) ||
          (await bread()) !== 5 ||
          (await food()) !== hungry
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("meal-push-" + String(hp));
        hit = true;
        await r.command("tp @e[tag=meal_contact_fixture] -1.5 231 3.5");
      } else if (meal) {
        const fed = await food();
        if (
          (await bread()) !== 4 ||
          fed < 19 ||
          ops.some((a) => !a.bodyEvidence.sameLife) ||
          client.survey.context().health !== 20
        )
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        checkpoint("meal-resumed-" + String(fed));
        return true;
      }
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=meal_contact_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command(
      armored ? "fill -26 230 -26 26 230 26 air" : "fill -4 230 -1 1 233 4 air",
    );
  }
}

// Isolate a single magic hit from potion choice, flight and pursuit. The
// shooter remains in place; only rounding the bend can break sight.
export async function witchCornerTrial(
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
  const selector = "@e[type=witch,tag=corner_fixture,limit=1]";
  const volume = "-1 230 -1 4 234 9";
  const covered = (p: Point) =>
    p.x >= 2.5 && p.x < 4 && Math.floor(p.z) === 1 && Math.floor(p.y) === 231;
  try {
    for (const cmd of [
      "fill " + volume + " stone",
      "fill 0 231 0 0 233 8 air",
      "fill 1 231 1 3 233 1 air",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5 0 0",
      "effect give " + bot + " instant_health 1 4 true",
      "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    const start = await body.observe();
    if (
      start.self.health !== 20 ||
      (start.self.food ?? 20) >= 18 ||
      (start.self.food ?? 0) < 13 ||
      visibleThreats(start, owner).length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await runtime.start();
    const active = () => store.snapshot().activeOperation;
    for (let i = 0; i < 100 && active()?.operation.kind !== "consume"; i++)
      await delay(40);
    await delay(250);
    const first = active();
    if (first?.operation.kind !== "consume")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("corner-eating");
    // A visible witch would prevent the initial meal from starting.
    await expectRconSuccess(
      r,
      'summon witch 0.5 231 8.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["corner_fixture"]}',
    );
    await expectRconSuccess(
      r,
      `damage ${bot} 4 minecraft:magic by ${selector}`,
    );
    let hit = false;
    let hidden = false;
    let looks = 0;
    const end = Date.now() + 16000;
    while (Date.now() < end) {
      await delay(60);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 40,
      }).records;
      if (ops.some((o) => !o.bodyEvidence.sameLife)) return false;
      const meals = ops.filter((o) => o.operation.kind === "consume");
      const live = active();
      if (!hit) {
        const view = await body.observe();
        const [witch, other] = visibleThreats(view, owner);
        if (
          witch?.name !== "witch" ||
          other ||
          Math.abs(witch.distance - 8) > 0.3 ||
          (view.self.health ?? 20) >= 20
        )
          continue;
        hit = true;
        checkpoint("corner-hit-" + String(view.self.health));
      }
      if (!hidden) {
        looks = ops.filter((o) => o.operation.kind === "look_sweep").length;
        if (
          looks > 1 ||
          meals.length > 1 ||
          (live?.operation.kind === "consume" &&
            live.operationId !== first.operationId &&
            !covered(client.survey.context().position))
        ) {
          checkpoint("corner-exposed-looks-" + String(looks));
          return false;
        }
        const walk = ops.find((o) => o.operation.kind === "move_to");
        if (!walk) continue;
        if (walk.status !== "successful") return false;
        const at = await readServerPosition(r, bot);
        const view = await body.observe();
        const shooter = await readServerPosition(r, selector);
        checkpoint("corner-move-x-" + at.x.toFixed(2));
        if (
          meals[0]?.status !== "interrupted" ||
          !walk.bodyEvidence.after.position ||
          !covered(walk.bodyEvidence.after.position) ||
          !covered(at) ||
          !view.perception.nearbyHostiles ||
          visibleThreats(view, owner).length ||
          shooter.x !== 0.5 ||
          shooter.z !== 8.5
        )
          return false;
        checkpoint(
          "corner-hidden-" + at.x.toFixed(2) + "-looks-" + String(looks),
        );
        hidden = true;
      }
      const retry = meals[1];
      if (!retry) continue;
      const p = retry.bodyEvidence.before.position;
      await r.command(
        `execute store result score #fed fixture run data get entity ${bot} foodLevel`,
      );
      const fed = await readScore(r, "#fed", "fixture");
      checkpoint("corner-meal-" + retry.status + "-fed-" + String(fed));
      return (
        retry.status === "successful" &&
        !!p &&
        covered(p) &&
        covered(await readServerPosition(r, bot)) &&
        fed >= 18 &&
        (await readInventoryCount(r, bot, "bread", "#loaves", "fixture")) === 4
      );
    }
    checkpoint("corner-timeout-looks-" + String(looks));
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=corner_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill " + volume + " air");
  }
}

export async function blindMealTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  empty = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  try {
    for (const cmd of [
      "fill -4 230 -1 3 233 17 stone",
      "fill -3 231 0 2 232 0 air",
      "fill 2 231 0 2 232 16 air",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      empty
        ? 'summon item 2.5 231 12.5 {Tags:["bend_fixture"],Item:{id:"minecraft:bread",count:5},Motion:[0.0d,0.0d,0.0d]}'
        : "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    await expectRconSuccess(
      r,
      'summon husk -1.5 231 0.5 {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["bend_fixture"]}',
    );
    await expectRconSuccess(
      r,
      "damage " +
        bot +
        " 8 minecraft:mob_attack by @e[tag=bend_fixture,limit=1]",
    );
    await delay(500);
    const start = await body.observe();
    const contact = visibleThreats(start, owner).find((m) => m.name === "husk");
    if (
      !contact ||
      (empty && start.self.inventory.length > 0) ||
      contact.distance > 4 ||
      (start.self.food ?? 20) >= 18 ||
      (start.self.health ?? 20) > 13
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const close = body.trackContact?.(contact.id, 7);
    const from = new Date().toISOString();
    checkpoint("bend-contact");
    await runtime.start();
    let screened = false;
    for (let i = 0; i < 160; i++) {
      await delay(100);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 20,
      }).records;
      const legs = ops.filter(
        (a) => a.operation.kind === "move_to" && a.status === "successful",
      );
      if (
        empty &&
        ops.some(
          (o) =>
            o.operation.kind === "collect_item" ||
            (o.operation.kind === "move_to" &&
              o.purpose !== "包囲・復活地点の危険から離脱"),
        ) &&
        legs.filter((o) => o.purpose === "包囲・復活地点の危険から離脱")
          .length < 2
      ) {
        checkpoint("bend-early-supply");
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      if (!screened && legs.length === 1) {
        const view = await body.observe();
        if (visibleThreats(view, owner).length || !close?.())
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        checkpoint("bend-hidden-" + String(Math.floor(view.self.position.z)));
        screened = true;
      }
      if (
        store.snapshot().activeOperation?.operation.kind === "consume" &&
        legs.length < 2
      ) {
        checkpoint("bend-early");
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      }
      const meal = ops.find(
        (a) => a.operation.kind === "consume" && a.status === "successful",
      );
      if (!meal) continue;
      const p = await readServerPosition(r, bot);
      const bread = await readInventoryCount(
        r,
        bot,
        "bread",
        "#loaves",
        "fixture",
      );
      await r.command(
        "execute store result score #fed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#fed", "fixture");
      if (
        !screened ||
        legs.length < 2 ||
        (meal.bodyEvidence.before.position?.z ?? 0) < 10 ||
        p.z < 10 ||
        bread !== 4 ||
        fed < 19 ||
        ops.some((a) => !a.bodyEvidence.sameLife)
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      if (client.survey.context().health <= (start.self.health ?? 20)) continue;
      checkpoint(
        "bend-fed-" +
          String(fed) +
          "-health-" +
          String(Math.floor(client.survey.context().health)),
      );
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=bend_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -4 230 -1 3 233 17 air");
  }
}

// Two scripted hits from stationary mobs isolate cancellation from natural
// attack timing. Paper holds the player at the start of the first retreat,
// then releases them just before the second hit. All walks use real navigation.
// An attack can interrupt eating before a source is visible. Damage is
// injected only during distinct meals, never during the intervening walk.
export async function interruptedMealTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  stairs = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  const from = new Date().toISOString();
  try {
    for (const cmd of [
      ...(stairs
        ? [
            "fill -1 230 -1 22 255 1 stone",
            ...Array.from(
              { length: 22 },
              (_, x) =>
                "fill " + [x, 231 + x, 0, x, 233 + x, 0].join(" ") + " air",
            ),
          ]
        : ["fill -26 230 -26 26 230 26 stone"]),
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    const start = await body.observe();
    if (
      (start.self.food ?? 20) >= 18 ||
      (start.self.food ?? 0) <= 6 ||
      visibleThreats(start, owner).length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("hit-hunger-" + String(start.self.food));
    await runtime.start();
    let lastId: string | undefined;
    let previous: Point | undefined;
    const hits = 3;
    let count = 0;
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      await delay(60);
      const live = store.snapshot().activeOperation;
      if (live?.operation.kind === "consume" && live.operationId !== lastId) {
        const p = await readServerPosition(r, bot);
        const moved = previous
          ? Math.hypot(p.x - previous.x, p.z - previous.z)
          : 0;
        checkpoint(
          "hit-attempt-" +
            String(count + 1) +
            "-distance-" +
            String(Math.floor(moved)) +
            "-level-" +
            String(Math.floor(p.y)),
        );
        if (previous && (moved < 2 || (stairs && p.y <= previous.y)))
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        previous = p;
        lastId = live.operationId;
        if (count < hits) {
          await delay(350);
          if (store.snapshot().activeOperation?.operationId !== lastId)
            throw new SmokeError("WORLD_FIXTURE_FAILED");
          await expectRconSuccess(r, "damage " + bot + " 2 minecraft:generic");
          count++;
        }
      }
      if (count < hits) continue;
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 40,
      }).records;
      const ate = ops.find(
        (o) => o.operation.kind === "consume" && o.status === "successful",
      );
      if (!ate) continue;
      const health = client.survey.context().health;
      if (health <= (ate.bodyEvidence.before.health ?? 20)) continue;
      const bread = await readInventoryCount(
        r,
        bot,
        "bread",
        "#hitBread",
        "fixture",
      );
      await r.command(
        "execute store result score #hitFed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#hitFed", "fixture");
      const interruptions = ops.filter(
        (o) => o.operation.kind === "consume" && o.status === "interrupted",
      ).length;
      const walks = ops.filter(
        (o) => o.operation.kind === "move_to" && o.status === "successful",
      ).length;
      checkpoint(
        "hit-finish-" +
          [interruptions, walks, bread, fed, Math.floor(health)].join("-"),
      );
      return (
        interruptions === hits &&
        walks >= hits &&
        bread === 4 &&
        fed >= 18 &&
        ops.every((o) => o.bodyEvidence.sameLife)
      );
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command(
      stairs ? "fill -1 230 -1 22 255 1 air" : "fill -26 230 -26 26 230 26 air",
    );
  }
}

export async function woundedTrial(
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
    store.readOutcomeHistory({ from, to: new Date().toISOString(), limit: 40 })
      .records;
  const hit = () =>
    expectRconSuccess(
      r,
      "damage " +
        bot +
        " 3 minecraft:mob_attack by @e[tag=wounded_fixture,limit=1]",
    );
  try {
    for (const cmd of [
      "fill -27 230 -27 27 230 27 stone",
      "clear " + bot,
      "tp " + bot + " 0.5 231 0.5",
      "effect give " + bot + " instant_health 1 4 true",
      "give " + bot + " bread 5",
      "effect give " + bot + " hunger 2 180 true",
    ])
      await r.command(cmd);
    await delay(2600);
    const hungry = client.survey.context().food;
    if (hungry >= 18) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("wounded-hungry-" + String(hungry));
    await runtime.start();
    for (
      let i = 0;
      i < 100 && store.snapshot().activeOperation?.operation.kind !== "consume";
      i++
    )
      await delay(40);
    if (store.snapshot().activeOperation?.operation.kind !== "consume")
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("wounded-eating");
    for (const z of [-0.5, 1.5])
      await expectRconSuccess(
        r,
        "summon husk -2.5 231 " +
          String(z) +
          ' {NoAI:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Tags:["wounded_fixture"]}',
      );
    await hit();
    checkpoint("wounded-hit");
    for (
      let i = 0;
      i < 50 && store.snapshot().activeOperation?.operation.kind !== "move_to";
      i++
    )
      await delay(40);
    const first = store.snapshot().activeOperation;
    const meal = history().find((a) => a.operation.kind === "consume");
    if (
      first?.operation.kind !== "move_to" ||
      meal?.status !== "interrupted" ||
      meal.bodyEvidence.reasonCode === "recovery_required"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("wounded-start");
    const until = Date.now() + 2100;
    while (Date.now() < until) {
      await r.command("tp " + bot + " 0.5 231 0.5");
      await delay(110);
    }
    const here = await readServerPosition(r, bot);
    if (
      Math.hypot(here.x - 0.5, here.z - 0.5) > 1.5 ||
      store.snapshot().activeOperation?.operationId !== first.operationId
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const again = Date.now();
    await hit();
    let turned = false;
    for (let i = 0; i < 100; i++) {
      await delay(50);
      const second = store.snapshot().activeOperation;
      if (
        second?.operation.kind !== "move_to" ||
        second.operationId === first.operationId
      )
        continue;
      const a = first.operation.position,
        b = second.operation.position;
      if (Math.hypot(a.x - b.x, a.z - b.z) < 1.8 || Date.now() - again > 1500)
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      checkpoint("wounded-turn-" + String(Date.now() - again));
      turned = true;
      break;
    }
    if (
      !turned ||
      !history().some(
        (a) =>
          a.operationId === first.operationId && a.status === "interrupted",
      )
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    for (let i = 0; i < 80; i++) {
      await delay(250);
      const ops = history();
      if (
        !ops.some(
          (a) => a.operation.kind === "consume" && a.status === "successful",
        )
      )
        continue;
      const p = await readServerPosition(r, bot);
      await r.command(
        "execute store result score #fed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#fed", "fixture");
      if (
        !ops.some(
          (a) => a.operation.kind === "move_to" && a.status === "successful",
        ) ||
        Math.hypot(p.x + 2.5, p.z - 0.5) < 7 ||
        fed <= hungry ||
        ops.some((a) => !a.bodyEvidence.sameLife) ||
        client.survey.context().health <= 0
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint(
        "wounded-fed-" +
          String(fed) +
          "-distance-" +
          String(Math.floor(Math.hypot(p.x + 2.5, p.z - 0.5))) +
          "-health-" +
          String(Math.floor(client.survey.context().health)),
      );
      return true;
    }
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=wounded_fixture]");
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("clear " + bot);
    await r.command("fill -27 230 -27 27 230 27 air");
  }
}

// Only part of the field is visible from the irrigation water. Freeze
// growth so moving to a better observation point is necessary.
export async function fieldViewTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey,
    dimension = w.context().dimension;
  const anchor = { x: -3, y: 207, z: 1 },
    crop = { x: -4, y: 208, z: 1 };
  const plots = [-3, -4].flatMap((x) =>
    [1, 2, 3].map((z) => ({ x, y: 207, z })),
  );
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { x: 9, y: 225, z: -22 } },
      relay: {
        dimension,
        work: { x: -25, y: 171, z: -19 },
        entry: { x: -24, y: 171, z: -19 },
        chest: { x: -25, y: 171, z: -18 },
        crafting_table: { x: -25, y: 171, z: -20 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
      garden: { dimension, anchor, plots },
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "time set 3000",
      "fill -8 206 -4 3 207 7 grass_block",
      "fill -8 208 -4 3 214 7 air",
      "fill -26 170 -20 -24 170 -18 stone",
      "setblock -25 171 -18 chest",
      "setblock -25 171 -20 crafting_table",
      "fill -6 208 0 -4 210 0 dirt",
      "fill -6 208 1 -5 209 1 dirt",
      "setblock -5 208 2 grass_block",
      "fill -1 208 0 -1 210 3 dirt",
      "fill -3 208 -1 -3 211 -1 dirt",
      "fill -2 208 2 -2 210 2 dirt",
      "fill -2 209 -2 -2 210 -1 dirt",
      "setblock -2 208 -2 dirt",
      "fill -2 207 -1 -2 207 1 water",
      "setblock -3 208 0 crafting_table",
      "fill -3 210 0 -3 210 1 grass_block",
      "setblock -2 210 1 grass_block",
      "fill -4 207 4 -3 207 6 air",
      "fill -4 207 1 -3 207 3 farmland[moisture=7]",
      "fill -4 208 1 -3 208 3 wheat[age=5]",
      "setblock -3 208 1 wheat[age=6]",
      "setblock -4 208 1 wheat[age=7]",
      "clear " + bot,
      "tp " + bot + " -1.6 207.25 0.49 90 0",
      "give " + bot + " wheat 2",
      "give " + bot + " wheat_seeds 5",
      "give " + bot + " stone_pickaxe",
      "give " + bot + " torch 8",
      "give " + bot + " wooden_hoe",
      "give " + bot + " raw_iron 13",
    ])
      await r.command(cmd);
    await delay(850);
    const visible = w.foodCrops(),
      start = w.context();
    checkpoint(
      "view-seen-" +
        String(visible.length) +
        "-ripe-" +
        String(visible.some((p) => w.cropAge(p) === 7)),
    );
    if (
      visible.length !== 3 ||
      visible.some((p) => w.cropAge(p) === 7) ||
      w.cropAge(crop) !== 7 ||
      start.stock.wheat !== 2
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const first = room.provision(await body.observe(), () => false, "preview");
    checkpoint("view-first-" + (first?.op?.kind ?? "idle"));
    if (first?.op?.kind === "move_to")
      checkpoint(
        "view-dest-" +
          [first.op.position.x, first.op.position.y, first.op.position.z].join(
            "-",
          ),
      );
    if (
      first?.op?.kind !== "move_to" ||
      first.op.position.y !== 208 ||
      !first.walkOnly
    )
      return false;
    const from = new Date().toISOString();
    await runtime.start();
    let last = 0,
      moved = false,
      cut = false,
      sown = false;
    for (let i = 0; i < 80; i++) {
      await delay(250);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 60,
      }).records;
      for (const entry of ops.slice(last)) {
        const op = entry.operation;
        checkpoint("view-" + op.kind + "-" + entry.status);

        if (!entry.bodyEvidence.sameLife || entry.status !== "successful")
          return false;
        if (op.kind === "move_to" && !cut) {
          const at = entry.bodyEvidence.after.position;
          if (
            moved ||
            !at ||
            !plots.some(
              (p) =>
                p.x === Math.floor(at.x) &&
                p.z === Math.floor(at.z) &&
                p.y + 15 / 16 === at.y,
            )
          )
            return false;
          moved = true;
        }
        if (op.kind === "dig") {
          if (!moved || key(op.position) !== key(crop)) return false;
          cut = true;
        }
        if (cut && op.kind === "place" && op.item === "wheat_seeds")
          sown = true;
        if (sown && op.kind === "craft" && op.item === "bread") {
          await r.command(
            "execute store success score #row fixture if block -4 208 1 wheat[age=0] if block -3 208 1 wheat[age=6]",
          );
          return (
            (await readScore(r, "#row", "fixture")) === 1 &&
            (await readInventoryCount(r, bot, "bread", "#loaf", "fixture")) ===
              1
          );
        }
      }
      last = ops.length;
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
  }
}

// The player stands 1/16 below the cell, surrounded by wheat. The
// distant relay has no food. Trigger a real blast before the first wake.
export async function fieldBlastTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey,
    dimension = w.context().dimension;
  const anchor = { x: 15, y: 207, z: -13 },
    work = { x: 6, y: 176, z: -16 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { x: 34, y: 230, z: -13 } },
      repairs: [
        {
          dimension,
          position: { x: 34, y: 211, z: -13 },
          item: "cobblestone",
          evidence: "blast",
          at: Date.now(),
        },
      ],
      relay: {
        dimension,
        work,
        entry: { ...work, x: 5 },
        chest: { ...work, z: -15 },
        crafting_table: { ...work, z: -17 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
      garden: {
        dimension,
        anchor,
        plots: [-1, 0, 1].flatMap((x) =>
          [-1, 0, 1].map((z) => ({ ...anchor, x: 15 + x, z: -13 + z })),
        ),
      },
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "time set 3000",
      "fill 6 175 -17 7 175 -15 granite",
      "setblock 6 176 -15 chest",
      "setblock 6 176 -17 crafting_table",
      "fill 4 206 -17 21 212 -9 air",
      "fill 5 206 -16 20 207 -10 stone",
      "fill 12 207 -15 18 207 -11 farmland[moisture=7]",
      "fill 12 208 -15 18 208 -11 wheat[age=6]",
      "fill 12 207 -16 18 207 -16 water",
      "fill 12 207 -10 18 207 -10 water",
      "setblock 6 207 -13 farmland[moisture=7]",
      "setblock 6 208 -13 wheat[age=6]",
      "setblock 6 208 -15 crafting_table",
      "clear " + bot,
      "tp " + bot + " 15.5 208 -12.5 -90 0",
      ...["wheat 2", "wheat_seeds 4", "torch 8", "stone_pickaxe"].map(
        (i) => "give " + bot + " " + i,
      ),
      "effect give " + bot + " hunger 2 220 true",
    ])
      await r.command(cmd);
    await delay(2850);
    const start = await body.observe();
    const first = room.provision(start, () => false, "preview");
    checkpoint(
      "crop-check-" +
        String(w.foodCrops().length) +
        "-" +
        (first?.op?.kind ?? "idle"),
    );
    checkpoint(
      "crop-start-" +
        String(start.self.position.y) +
        "-" +
        String(start.self.food) +
        "-" +
        String(room.awaitingHarvest),
    );
    if (
      !room.awaitingHarvest ||
      start.self.position.y !== 207.9375 ||
      start.self.food !== 14
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await expectRconSuccess(
      r,
      'summon creeper 17.4 208 -12.5 {NoAI:1b,PersistenceRequired:1b,Tags:["field_blast"]}',
    );
    await delay(350);
    const threat = visibleThreats(await body.observe(), owner)[0];
    if (threat?.name !== "creeper" || Math.abs(threat.distance - 1.9) > 0.1)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await expectRconSuccess(
      r,
      "data merge entity @e[tag=field_blast,limit=1] {ignited:1b,NoAI:0b}",
    );
    await runtime.start();
    let ripened = false,
      last = 0;
    for (let i = 0; i < 160; i++) {
      await delay(200);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 80,
      }).records;
      for (const o of ops.slice(last)) {
        checkpoint(
          "crop-" +
            o.operation.kind +
            "-" +
            o.status +
            "-" +
            String(Math.floor(o.bodyEvidence.after.position?.x ?? 0)),
        );
        if (!o.bodyEvidence.sameLife) return false;
      }
      last = ops.length;
      if (w.context().health <= 0) return false;
      if (!ripened && i >= 8) {
        await r.command(
          "execute store success score #gone fixture unless entity @e[tag=field_blast]",
        );
        const at = await readServerPosition(r, bot);
        checkpoint(
          "crop-exit-" + String(at.x) + "-" + String(w.context().health),
        );
        const escape = ops.find((o) => o.operation.kind === "move_to");
        if (
          (await readScore(r, "#gone", "fixture")) !== 1 ||
          at.x > 11.5 ||
          at.y < 207 ||
          escape?.status !== "successful" ||
          !escape.purpose?.includes("クリーパー")
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        // Make a single meal possible only after a confirmed escape.
        await r.command("setblock 6 208 -13 wheat[age=7]");
        ripened = true;
      }
      if (
        ripened &&
        ops.some(
          (o) => o.operation.kind === "consume" && o.status === "successful",
        )
      ) {
        await r.command(
          "execute store result score #fed fixture run data get entity " +
            bot +
            " foodLevel",
        );
        const fed = await readScore(r, "#fed", "fixture");
        checkpoint("crop-fed-" + String(fed));
        await r.command(
          "execute store success score #sown fixture if block 6 208 -13 wheat[age=0]",
        );
        return (
          fed > 14 &&
          (await readScore(r, "#sown", "fixture")) === 1 &&
          w.cropAge({ x: 6, y: 208, z: -13 }) === 0 &&
          ops.some(
            (o) =>
              o.operation.kind === "craft" &&
              o.operation.item === "bread" &&
              o.status === "successful",
          )
        );
      }
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command(
      "execute if entity @e[tag=field_blast] run kill @e[tag=field_blast]",
    );
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill 4 206 -17 21 212 -9 air");
    await delay(550);
  }
}

export async function fieldDropTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey,
    dimension = w.context().dimension;
  const anchor = { x: 15, y: 207, z: -14 };
  store.writeRoom(
    roomSchema.parse({
      garden: {
        dimension,
        anchor,
        plots: [0, 1, 2, 3].map((x) => ({ ...anchor, x: 15 + x })),
      },
      landmarks: { home: { ...anchor, y: 210 } },
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    for (const cmd of [
      "time set 3000",
      "fill 6 208 -18 21 212 -12 air",
      "fill 6 207 -18 21 207 -12 grass_block",
      "setblock 15 207 -13 water",
      "setblock 15 207 -14 farmland[moisture=7]",
      "setblock 15 208 -14 wheat[age=0]",
      "setblock 17 208 -17 crafting_table",
      "tp " + bot + " 11.5 208 -15.5 -90 0",
      "clear " + bot,
      "give " + bot + " wheat 2",
      "give " + bot + " stone_pickaxe",
      "give " + bot + " torch 8",
      "effect give " + bot + " hunger 2 180 true",
      'summon item 15.5 208 -15.5 {Tags:["wet_crop"],PickupDelay:32767s,Item:{id:"minecraft:wheat",count:1},Motion:[0.0d,0.0d,0.0d]}',
    ])
      await r.command(cmd);
    await delay(2300);
    await r.command("damage " + bot + " 7 minecraft:generic");
    await delay(550);
    const wheat = () => readInventoryCount(r, bot, "wheat", "#crop", "fixture");
    const start = await body.observe();
    const target = start.perception.nearbyDroppedItems?.entities.find(
      (d) => d.droppedItem?.name === "wheat",
    );
    const first = room.provision(start, () => false);
    checkpoint(
      [
        "field-drop-check",
        target?.distance.toFixed(1) ?? "absent",
        first?.op?.kind ?? "none",
        await wheat(),
        start.self.food,
      ].join("-"),
    );
    if (
      !target ||
      first?.op?.kind !== "collect_item" ||
      first.op.entityId !== target.id ||
      (await wheat()) !== 2 ||
      start.self.food !== 16
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await executeRepairStep(room, body, dimension, first, "field-drop-first");
    if ((await wheat()) !== 2) return false;
    // Preserve identity. Move the missed item to another dry cell and
    // release the fixture delay, without giving the player any wheat.
    await r.command(
      "data merge entity @e[type=item,tag=wet_crop,limit=1] {Motion:[0.67d,0.1d,0.0d]}",
    );
    await delay(1200);
    await r.command(
      "data merge entity @e[type=item,tag=wet_crop,limit=1] {PickupDelay:0s}",
    );
    await delay(750);
    const near = await body.observe();
    const shifted = near.perception.nearbyDroppedItems?.entities.find(
      (d) => d.id === target.id,
    );
    checkpoint(
      [
        "field-drop-shift",
        Math.round(w.context().position.x * 10),
        shifted?.distance.toFixed(1) ?? "absent",
        Math.floor(shifted?.position.x ?? 0),
        await wheat(),
        near.perception.nearbyDroppedItems?.entities.length,
      ].join("-"),
    );
    if (
      !shifted ||
      shifted.distance > 6 ||
      Math.floor(shifted.position.x) < 17 ||
      Math.floor(shifted.position.x) > 20 ||
      (await wheat()) !== 2
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const next = room.provision(near, () => false);
    checkpoint("field-drop-next-" + (next?.op?.kind ?? "none"));
    if (next?.op?.kind !== "collect_item" || next.op.entityId !== target.id)
      return false;
    await executeRepairStep(room, body, dimension, next, "field-drop-shifted");
    if ((await wheat()) !== 3) return false;
    checkpoint("field-drop-three");
    const from = new Date().toISOString();
    await runtime.start();
    for (let i = 0; i < 60; i++) {
      await delay(250);
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 25,
      }).records;
      if (
        !ops.some(
          (a) => a.operation.kind === "consume" && a.status === "successful",
        )
      )
        continue;
      if (
        !ops.some(
          (a) =>
            a.operation.kind === "craft" &&
            a.operation.item === "bread" &&
            a.status === "successful",
        )
      )
        return false;
      await r.command(
        "execute store result score #fed fixture run data get entity " +
          bot +
          " foodLevel",
      );
      const fed = await readScore(r, "#fed", "fixture");
      checkpoint("field-drop-fed-" + String(fed));
      return (
        fed > 16 &&
        w.cropAge({ ...anchor, y: 208 }) === 0 &&
        ops.every((a) => a.bodyEvidence.sameLife)
      );
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[type=item,tag=wet_crop]");
  }
}
