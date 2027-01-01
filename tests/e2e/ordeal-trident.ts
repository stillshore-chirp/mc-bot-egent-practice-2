import { setTimeout as delay } from "node:timers/promises";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { CompanionStore } from "../../src/player/store.js";
import { visibleThreats } from "../../src/player/field-defense.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";
import { type Create, checkpoint, makeRoom } from "./ordeal-shared.js";

// Replay a fixed shot down the original waiting lane. The launch is
// scripted, not an assertion about the AI or aim of a natural drowned.
export async function fieldTridentTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  mode: "trident" | "bare" | "clear",
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey,
    dimension = w.context().dimension;
  const anchor = { x: 0, y: 207, z: 2 },
    work = { x: 6, y: 176, z: -16 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { x: 34, y: 230, z: -13 } },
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
        plots: [0, 1, 2, 3].map((i) => ({ ...anchor, z: 2 + i })),
      },
    }),
  );
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const armed = mode === "trident";
  const guard = "@e[tag=shore_guard,limit=1]";
  let contact = 0;
  const events = { received: false, died: false };
  const alive = () => !events.died && w.context().health > 0;
  const waiting = () => room.awaitingHarvest;
  const stop = body.onEvent((e) => {
    if (e.type === "bot_death") events.died = true;
    if (!contact) return;
    if (e.type === "projectile_received" && e.kind === "trident") {
      events.received = true;
      checkpoint("shore-received-" + String(Date.now() - contact));
    }
    if (e.type === "state_changed" && e.sample?.trident)
      checkpoint("shore-sighted-" + String(Date.now() - contact));
  });
  try {
    for (const cmd of [
      "difficulty normal",
      "time set 14000",
      "fill -10 207 -9 17 207 10 stone",
      "fill -10 208 -9 17 212 10 air",
      "setblock 6 176 -15 chest",
      "setblock 6 176 -17 crafting_table",
      "fill 0 207 2 0 207 4 farmland[moisture=7]",
      "fill 0 208 2 0 208 4 wheat[age=6]",
      "fill 1 207 2 1 207 4 water",
      "setblock -1 208 3 crafting_table",
      "fill 2 208 1 2 210 8 stone",
      "fill 13 207 -1 15 207 1 water",
      "tp " + bot + " 0.5 208 0.5 -90 0",
      "clear " + bot,
      "give " + bot + " wheat 2",
      "give " + bot + " wheat_seeds 3",
      "effect give " + bot + " hunger 8 255 true",
    ])
      await r.command(cmd);
    await delay(8250);
    await r.command("damage " + bot + " 19 minecraft:generic");
    await delay(650);
    const initial = await body.observe();
    room.provision(initial, () => false, "preview");
    checkpoint(
      [
        "shore-start",
        initial.self.health,
        initial.self.food,
        Number(room.awaitingHarvest),
      ].join("-"),
    );
    if (
      initial.self.health !== 1 ||
      initial.self.food !== 0 ||
      !room.awaitingHarvest ||
      w.cropAge({ ...anchor, y: 208 }) !== 6
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await runtime.start();
    await delay(950);
    if (!waiting()) throw new SmokeError("WORLD_FIXTURE_FAILED");
    contact = Date.now();
    if (mode !== "clear") {
      await expectRconSuccess(
        r,
        'summon drowned 14.5 207 0.5 {NoAI:1b,IsBaby:0b,PersistenceRequired:1b,Tags:["shore_guard"]}',
      );
      await r.command(
        "item replace entity " +
          guard +
          " weapon.mainhand with " +
          (armed ? "trident" : "air"),
      );
    }
    await delay(350);
    const visible = visibleThreats(await body.observe(), owner).find(
      (m) => m.name === "drowned",
    );
    checkpoint(
      "shore-visible-" +
        String(Math.floor(visible?.distance ?? 0)) +
        "-" +
        String(Number(visible?.equipment?.mainHand === "trident")),
    );
    if (
      mode === "clear"
        ? visible
        : !visible ||
          visible.distance < 12 ||
          (visible.equipment?.mainHand === "trident") !== armed
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    let moving = false,
      ripe = false,
      last = 0;
    for (let i = 0; i < 220; i++) {
      await delay(150);
      const elapsed = Date.now() - contact;
      if (!alive()) {
        checkpoint("shore-death-" + String(elapsed));
        return false;
      }
      if (
        !moving &&
        store.snapshot().activeOperation?.operation.kind === "move_to"
      ) {
        moving = true;
        checkpoint("shore-moving-" + String(elapsed));
      }
      if (i === 9 && armed) {
        await expectRconSuccess(
          r,
          'summon trident 13.5 209.2 0.5 {Motion:[-1.4d,0.0d,0.0d],NoGravity:1b,Tags:["shore_shot"]}',
        );
        checkpoint("shore-shot-" + String(elapsed));
      }
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 80,
      }).records;
      for (const o of ops.slice(last)) {
        checkpoint("shore-" + o.operation.kind + "-" + o.status);
        if (!o.bodyEvidence.sameLife) return false;
      }
      last = ops.length;
      if (!ripe && elapsed >= 4200) {
        const p = await readServerPosition(r, bot);
        checkpoint(
          [
            "shore-at",
            Math.floor(p.x),
            Math.floor(p.z),
            Number(events.received),
          ].join("-"),
        );
        const exposed = visibleThreats(await body.observe(), owner).some(
          (m) => m.id === visible?.id,
        );
        if (
          armed
            ? !events.received || !moving || exposed || p.z < 2 || p.x > 2
            : moving || Math.hypot(p.x - 0.5, p.z - 0.5) > 1
        )
          return false;
        if (visible) await r.command("kill " + guard);
        await r.command("setblock 0 208 2 wheat[age=7]");
        ripe = true;
      }
      if (
        ripe &&
        ops.some(
          (o) => o.operation.kind === "consume" && o.status === "successful",
        )
      ) {
        await r.command(
          "execute store result score #fed fixture run data get entity " +
            bot +
            " foodLevel",
        );
        const food = await readScore(r, "#fed", "fixture");
        await r.command(
          "execute store success score #plot fixture if block 0 208 2 wheat[age=0] if block 0 208 3 wheat[age=6] if block 0 208 4 wheat[age=6]",
        );
        checkpoint("shore-fed-" + String(food));
        return (
          alive() &&
          food > 0 &&
          (await readScore(r, "#plot", "fixture")) === 1 &&
          w.cropAge({ ...anchor, y: 208 }) === 0 &&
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
    stop();
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=shore_guard]");
    await r.command("kill @e[tag=shore_shot]");
  }
}
