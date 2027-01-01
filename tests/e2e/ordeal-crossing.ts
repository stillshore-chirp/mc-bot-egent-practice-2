import { setTimeout as delay } from "node:timers/promises";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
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

// The first arrow crosses the original path and the second crosses the
// exposed end of the bypass. Scripted trajectories do not model natural aim.
// The control keeps only the staircase and removes the archer early.
export async function fieldCrossingTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  narrow = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const w = client.survey,
    dimension = w.context().dimension;
  const work = { x: 0, y: 176, z: 0 },
    anchor = { x: 36, y: 191, z: 0 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { x: 34, y: 230, z: -13 } },
      relay: {
        dimension,
        work,
        entry: { ...work, x: 1 },
        chest: { ...work, z: -1 },
        crafting_table: { ...work, x: -1 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      },
      garden: {
        dimension,
        anchor,
        plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
      },
    }),
  );
  const room = makeRoom(client, store),
    runtime = create(body, owner, store, room);
  let contact = 0;
  const events = { died: false, received: 0 };
  const elapsed = () => Date.now() - contact;
  const stop = body.onEvent((e) => {
    if (e.type === "bot_death") events.died = true;
    if (contact && e.type === "bot_damaged")
      checkpoint(
        ["lane-hit", elapsed(), Number(e.source?.name === "arrow")].join("-"),
      );
    if (e.type === "projectile_received" && e.kind === "arrow") {
      events.received++;
      checkpoint("lane-receive-" + String(elapsed()));
    }
  });
  const guard = "@e[tag=lane_guard,limit=1]";
  try {
    for (const cmd of [
      "difficulty normal",
      "time set 14000",
      "fill -5 175 -4 40 197 10 air",
      narrow
        ? "fill -2 175 -1 18 175 0 stone"
        : "fill -2 175 -1 18 175 8 stone",
      "fill -2 179 -1 17 179 8 stone",
      "setblock 0 176 -1 chest",
      "setblock -1 176 0 crafting_table",
      ...(narrow ? [] : ["fill 5 176 2 6 178 2 stone"]),
      ...Array.from(
        { length: 16 },
        (_, i) => `setblock ${18 + i} ${176 + i} 0 stone`,
      ),
      "fill 34 191 -1 39 191 5 grass_block",
      "fill 36 191 0 36 191 3 farmland[moisture=7]",
      "fill 36 192 0 36 192 0 wheat[age=7]",
      "setblock 37 191 1 water",
      "setblock 35 192 -1 crafting_table",
      "clear " + bot,
      "tp " + bot + " 0.5 176 0.5 -90 0",
      "give " + bot + " wheat 2",
      "give " + bot + " wheat_seeds 4",
      "give " + bot + " stone_pickaxe",
      "effect give " +
        bot +
        (narrow ? " hunger 5 255 true" : " hunger 2 180 true"),
    ])
      await r.command(cmd);
    await delay(narrow ? 5300 : 2300);
    await r.command("damage " + bot + " 11 minecraft:generic");
    await delay(600);
    const start = await body.observe(),
      first = room.provision(start, () => false, "preview");
    checkpoint(
      [
        "lane-start",
        start.self.health,
        start.self.food,
        first?.op?.kind,
        first?.op?.kind === "move_to" ? first.op.position.x : 0,
        Number(!!first?.fieldDestination),
        Number(first?.visitField),
        w.foodCrops().length,
      ].join("-"),
    );
    if (
      (!first?.fieldDestination && !first?.visitField) ||
      w.foodCrops().length !== 0 ||
      start.self.health !== 9 ||
      start.self.food !== (narrow ? 0 : 16)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await runtime.start();
    let last = 0,
      retreated = false,
      cleared = false,
      exposures = 0,
      sighted = false,
      hidden = false,
      min = 9,
      shot = 0;
    for (let i = 0; i < 470; i++) {
      await delay(125);
      const p = w.context().position;
      if (events.died || w.context().health <= 0) {
        checkpoint("lane-death-" + String(elapsed()));
        return false;
      }
      min = Math.min(min, w.context().health);
      const active = store.snapshot().activeOperation?.operation;
      if (!contact && active?.kind === "move_to") {
        contact = Date.now();
        await expectRconSuccess(
          r,
          'summon skeleton 10.5 176 0.5 {NoAI:1b,PersistenceRequired:1b,Tags:["lane_guard"],DeathLootTable:"minecraft:empty"}',
        );
        await r.command(
          "item replace entity " + guard + " weapon.mainhand with bow",
        );
      }
      if (!contact) continue;
      const t = elapsed();
      const ops = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 100,
      }).records;
      for (const o of ops.slice(last)) {
        const op = o.operation;
        checkpoint(
          [
            "lane",
            t,
            op.kind,
            o.status,
            Number(o.bodyEvidence.sameLife),
            ...(op.kind === "move_to"
              ? [Math.floor(op.position.x), Math.floor(op.position.z)]
              : []),
          ].join("-"),
        );
        if (o.bodyEvidence.sameLife !== true) return false;
        if (op.kind === "move_to" && o.status === "successful" && !cleared)
          retreated = true;
      }
      last = ops.length;
      if (!cleared) {
        const visible = visibleThreats(await body.observe(), owner).some(
          (m) => m.name === "skeleton",
        );
        if (visible) sighted = true;
        if (retreated && sighted && !visible) hidden = true;
        if (hidden && visible) exposures++;
        if (i % 3 === 0)
          checkpoint(
            [
              "lane-at",
              t,
              Math.floor(p.x),
              Math.floor(p.z),
              Number(visible),
              min,
              active?.kind === "move_to"
                ? Math.floor(active.position.x)
                : "none",
            ].join("-"),
          );
        if (!narrow && shot < 2 && t >= (shot === 0 ? 1300 : 3800)) {
          await expectRconSuccess(
            r,
            shot === 0
              ? 'summon arrow 9.5 177.2 0.5 {Motion:[-1.5d,0.0d,0.0d],NoGravity:1b,Tags:["lane_shot"]}'
              : 'summon arrow 10.0 177.2 1.25 {Motion:[-0.55d,0.0d,1.4d],NoGravity:1b,Tags:["lane_shot"]}',
          );
          shot++;
        }
        if (t >= (narrow ? 800 : 6500)) {
          await r.command("kill " + guard);
          cleared = true;
          checkpoint(
            [
              "lane-clear",
              t,
              Number(hidden),
              exposures,
              min,
              events.received,
            ].join("-"),
          );
        }
      }
      const ate = ops.findIndex(
        (o) => o.operation.kind === "consume" && o.status === "successful",
      );
      const next =
        ate < 0
          ? undefined
          : ops
              .slice(ate + 1)
              .find(
                (o) =>
                  o.status === "successful" && o.operation.kind === "place",
              )?.operation;
      if (next?.kind === "place" && next.item === "wheat_seeds") {
        const { x, y, z } = next.position;
        await r.command(
          `execute store success score #sown fixture if block ${x} ${y} ${z} wheat[age=0] if block 36 192 0 wheat[age=0]`,
        );
        const pos = await readServerPosition(r, bot);
        await r.command(
          "execute store result score #fed fixture run data get entity " +
            bot +
            " foodLevel",
        );
        const food = await readScore(r, "#fed", "fixture");
        checkpoint(
          ["lane-done", food, Math.floor(pos.x), Math.floor(pos.y), min].join(
            "-",
          ),
        );
        return (
          cleared &&
          sighted &&
          retreated &&
          (await readScore(r, "#sown", "fixture")) === 1 &&
          ops.some(
            (o) =>
              o.operation.kind === "craft" &&
              o.operation.item === "bread" &&
              o.status === "successful",
          ) &&
          food > start.self.food &&
          ops.some(
            (o) => o.status === "interrupted" && o.operation.kind === "move_to",
          ) &&
          (narrow ||
            (hidden && exposures === 0 && min >= 9 && events.received === 2))
        );
      }
    }
    return false;
  } finally {
    stop();
    await runtime.shutdown();
    store.close();
    await r.command("kill @e[tag=lane_guard]");
    await r.command("kill @e[tag=lane_shot]");
  }
}
