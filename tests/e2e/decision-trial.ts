import { setTimeout as delay } from "node:timers/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import { CompanionRuntime } from "../../src/player/runtime.js";
import { companionDecisionSchema } from "../../src/player/agent.js";
import { shouldInterruptWork } from "../../src/player/field-defense.js";
import { compareDecision } from "./decision-policy.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";

export type DecisionEvidence = Awaited<ReturnType<typeof verifyDecision>>;

export async function verifyDecision(
  bot: Bot,
  body: PlayerBody,
  r: LocalRcon,
  player: string,
  owner: string,
  database: string,
) {
  const mode = process.env.DECISION_MODE ?? "A";
  if (mode !== "A" && mode !== "B" && mode !== "C" && mode !== "D")
    throw new SmokeError("ISOLATED_SETUP_FAILED");
  const scene = process.env.DECISION_SCENE ?? "front";
  if (scene !== "front" && scene !== "wall" && scene !== "empty")
    throw new SmokeError("ISOLATED_SETUP_FAILED");
  const command = (c: string) => expectRconSuccess(r, c);
  const logs = () =>
    readInventoryCount(r, player, "oak_log", "#wood", "fixture");
  const selector = "@e[type=creeper,tag=decision]";
  const present = async () => {
    await r.command(
      "execute store success score #mob fixture if entity " + selector,
    );
    return (await readScore(r, "#mob", "fixture")) === 1;
  };
  const ticks = async () => {
    await r.command(
      "execute store result score #tick fixture run time query gametime",
    );
    return readScore(r, "#tick", "fixture");
  };
  await command("setblock 6 69 0 dirt");
  await command("fill 6 70 0 6 73 0 oak_log");
  await command("setblock 6 74 0 oak_leaves[persistent=true]");
  if (scene === "wall") {
    await command("fill -1 70 4 1 73 6 stone");
    await command("fill 0 70 5 0 71 5 air");
  }
  await command("scoreboard objectives add loss deathCount");
  await command("scoreboard players set " + player + " loss 0");
  if ((await logs()) || (await body.observe()).self.health !== 20)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
  const store = CompanionStore.open(database);
  const t: Partial<
    Record<
      | "guardEnd"
      | "reuse"
      | "retry"
      | "interrupt"
      | "second"
      | "removed"
      | "sent"
      | "present"
      | "received"
      | "notified"
      | "danger"
      | "cancel"
      | "reply"
      | "move"
      | "away"
      | "damaged"
      | "clear"
      | "dig"
      | "complete",
      number
    >
  > = {};
  let start = 0,
    calls = 0,
    overlap = 0,
    active = 0,
    maxGap = 0,
    deaths = 0,
    closest = Infinity;
  let rejected: string | undefined;
  const ms = () => Math.round(performance.now() - start);
  const spawn = (entity: Entity) => {
    if (start && entity.name === "creeper") t.received ??= ms();
  };
  let failedDigs = 0;
  let inactive = 0,
    exits = 0,
    digs = 0,
    pickups = 0,
    failed = 0;
  const detach = body.onEvent((event) => {
    if (!start) return;
    if (event.type === "state_changed" && event.visibleHostile) {
      t.notified ??= ms();
      void body
        .observe()
        .then((v) => {
          if (shouldInterruptWork(v, owner)) t.danger ??= ms();
        })
        .catch(() => undefined);
    }
    if (event.type === "bot_death") deaths++;
    if (event.type === "bot_damaged") t.damaged ??= ms();
    if (event.type === "operation_dispatched") {
      if (active++) overlap++;
      if (event.operation === "dig") digs++;
      if (event.operation === "collect_item") pickups++;
      if (event.operation === "move_to") exits++;
      if (event.operation === "move_to") t.move ??= ms();
      if (event.operation === "dig") t.dig ??= ms();
    }
    if (
      event.type === "operation_completed" ||
      event.type === "operation_failed"
    )
      active--;
    if (event.type === "operation_failed") {
      failed++;
      if (event.operation === "dig") failedDigs++;
    }
  });
  bot.on("entitySpawn", spawn);
  const runtime = new CompanionRuntime({
    body,
    store,
    ownerUsername: owner,
    say: async () => undefined,
    agent: {
      async decide(input, signal) {
        if (start || !signal || !input.ownerMessage)
          throw new SmokeError("JOURNEY_INCOMPLETE");
        start = performance.now();
        return compareDecision(
          mode,
          input.observation,
          signal,
          owner,
          body,
          async (request) => {
            const first = ++calls === 1;
            const aborted = () => {
              if (first) t.cancel ??= ms();
            };
            request.addEventListener("abort", aborted, { once: true });
            await delay(3000);
            request.removeEventListener("abort", aborted);
            if (first) t.reply = ms();
            else t.second = ms();
            return companionDecisionSchema.parse({
              activity: "timber",
              plan: null,
              goal: null,
              speech: null,
              relationshipSummary: null,
              knowledgeQuery: null,
              memoryUpdates: [],
              waitMs: 30000,
            });
          },
          (key) => {
            t[key] = ms();
            if (key === "guardEnd")
              inactive = Object.values(bot.entities).filter(
                (e) => e.name === "creeper" && e.health === 0,
              ).length;
          },
          (why) => {
            rejected = why;
          },
        );
      },
    },
  });
  const monitor = monitorEventLoopDelay({ resolution: 10 });
  monitor.enable();
  const before = await ticks();
  const deadline = performance.now() + 5000;
  const task = runtime
    .receiveChat(owner, "作業用に手元の原木をあと四つ増やす")
    .catch(() => {
      calls = -1;
    });
  try {
    while (!start && performance.now() < deadline) await delay(10);
    if (!start) throw new SmokeError("JOURNEY_INCOMPLETE");
    await delay(Math.max(0, 250 - ms()));
    if (scene !== "empty") {
      t.sent = ms();
      await command(
        'summon creeper 0.5 70 5.5 {Tags:["decision"],PersistenceRequired:1b}',
      );
      if (!(await present())) throw new SmokeError("WORLD_FIXTURE_FAILED");
      t.present = ms();
    }
    let last = ms();
    while (ms() < 55000) {
      const p = await readServerPosition(r, player);
      const now = ms();
      if (t.clear === undefined) {
        maxGap = Math.max(maxGap, now - last);
        if (scene === "front") {
          const mob = Object.values(bot.entities).find(
            (m) => m.name === "creeper",
          );
          if (mob)
            closest = Math.min(
              closest,
              bot.entity.position.distanceTo(mob.position),
            );
          if (mob && p.z <= -0.5) t.away ??= now;
        }
      }
      last = now;
      // A fixed exposure window separates avoiding the initial blast from
      // returning to work. Removal is not credited as an autonomous kill.
      if (now >= 4500 && t.clear === undefined) {
        if (scene === "front" && (await present())) {
          await command("kill " + selector);
          t.removed = ms();
        }
        if ((await present()) !== (scene === "wall"))
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        t.clear = ms();
      }
      if (t.clear !== undefined && deaths) break;
      if (store.work()?.status === "complete") {
        t.complete = ms();
        break;
      }
      await delay(now < 4500 ? 50 : 200);
    }
    const count = await logs();
    const losses = await readScore(r, player, "loss");
    const steps = (await ticks()) - before;
    const heights: number[] = [];
    for (let y = 70; y <= 73; y++) {
      await r.command(
        "execute store success score #segment fixture if block 6 " +
          String(y) +
          " 0 oak_log",
      );
      if ((await readScore(r, "#segment", "fixture")) === 1) heights.push(y);
    }
    const standing = heights.length;
    await r.command(
      'execute store result score #drops fixture if entity @e[type=item,nbt={Item:{id:"minecraft:oak_log"}}]',
    );
    const drops = await readScore(r, "#drops", "fixture");
    const work = store.work();
    return {
      mode,
      scene,
      rejected,
      inactive,
      exits,
      digs,
      pickups,
      failed,
      active,
      replans: work?.replans,
      method: work?.method,
      errors: runtime.status().recentErrors.length,
      standing,
      heights,
      failedDigs,
      drops,
      work: work?.status,
      attempts: work?.attempts,
      t,
      closest: Number.isFinite(closest) ? Number(closest.toFixed(2)) : null,
      calls,
      overlap,
      maxGap,
      deaths,
      losses,
      steps,
      loopMax: Math.round(monitor.max / 1e6),
      logs: count,
      elapsed: ms(),
      complete:
        t.complete !== undefined &&
        count >= 4 &&
        !losses &&
        !deaths &&
        !standing &&
        !drops,
    };
  } finally {
    monitor.disable();
    bot.removeListener("entitySpawn", spawn);
    detach();
    await runtime.shutdown();
    await task;
    store.close();
  }
}
