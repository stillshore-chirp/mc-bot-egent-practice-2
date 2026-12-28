import { visibleThreats } from "../../src/player/field-defense.js";
import { setTimeout as delay } from "node:timers/promises";
import { CompanionStore } from "../../src/player/store.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readScore,
  readInventoryCount,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";
import { ControlRoom } from "../../src/control/room.js";

export interface RespawnEvidence {
  deaths: number;
  serverDeaths: number | null;
  firstDispatchMs: number | null;
  threatsAtSpawn: number | null;
  meals: number;
  storedBread: number | null;
  carriedBread: number | null;
  health: number | null;
  foodAfter: number | null;
  recoveredLogs: number | null;
  respawns: number;
  firstMoveMs: number | null;
  safeGapMs: number | null;
  firstGap: number | null;
  minHealth: number | null;
  survivedMs: number | null;
  resumedLife: boolean;
  resumeMs: number | null;
  maxHomeDistance: number | null;
}

// A server reply can arrive after a second death. Commit no readings across
// that boundary, even when the final scenario result would already be unmet.
export async function confirmFirstLife<T>(
  active: () => boolean,
  read: () => Promise<T>,
  commit: (value: T) => void,
) {
  if (!active()) return;
  const value = await read();
  if (active()) commit(value);
}

// Disposable server only. The first death starts the clock. Neither the player
// nor the pursuers receive any intervention during the survival interval.
export async function respawnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: (
    body: PlayerBody,
    owner: string,
    store: CompanionStore,
    room: ControlRoom,
  ) => CompanionRuntime,
  mirror: boolean,
  publish: (e: RespawnEvidence) => void,
  record: (life: () => "waiting" | "active" | "ended") => Promise<void>,
) {
  const e: RespawnEvidence = {
    deaths: 0,
    serverDeaths: null,
    firstDispatchMs: null,
    threatsAtSpawn: null,
    meals: 0,
    storedBread: null,
    carriedBread: null,
    health: null,
    foodAfter: null,
    recoveredLogs: null,
    respawns: 0,
    firstMoveMs: null,
    safeGapMs: null,
    firstGap: null,
    minHealth: null,
    survivedMs: null,
    resumedLife: false,
    resumeMs: null,
    maxHomeDistance: null,
  };
  publish(e);
  const side = mirror ? -1 : 1;
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const room = new ControlRoom(store, client.survey, {
    consult: () => {
      throw Error("Unexpected consultation");
    },
    status: () => ({
      requests: 0,
      usageResponses: 0,
      missingUsageRequests: 0,
      errors: 0,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      lastErrorCode: null,
    }),
  });
  room.rememberLandmarks({ home: { x: 0, y: 70, z: 0 } });
  const runtime = create(body, owner, store, room);
  let born = 0;
  const firstLife = () =>
    born > 0 && e.deaths === 1 && e.respawns === 1 && client.isConnected;
  const detach = body.onEvent((event) => {
    if (
      process.env.COMPANION_SMOKE_PROGRESS === "1" &&
      event.type !== "state_changed" &&
      (!born || Date.now() - born < 5000)
    ) {
      process.stderr.write(
        JSON.stringify({
          after: born ? Date.now() - born : null,
          type: event.type,
          operation: "operation" in event ? event.operation : undefined,
          path:
            event.type === "operation_path_updated" ? event.status : undefined,
        }) + "\n",
      );
    }
    if (
      event.type === "operation_dispatched" &&
      event.operation === "move_to" &&
      e.respawns === 1 &&
      e.deaths === 1
    )
      e.firstDispatchMs ??= Date.now() - born;
    if (
      e.respawns === 1 &&
      e.deaths === 1 &&
      event.type === "operation_completed" &&
      event.operation === "consume" &&
      event.status === "successful"
    )
      e.meals++;
    if (event.type === "bot_death") {
      if (born && e.deaths === 1) e.survivedMs = Date.now() - born;
      e.deaths++;
    }
    if (event.type === "bot_respawn") {
      e.respawns++;
      born ||= Date.now();
    }
  });
  try {
    await r.command("difficulty normal");
    // Start before dawn and let the world clock run normally. No cleanup of
    // enemies or supplies during the trial. Fallen wood must be mined here.
    const rule = await r.command("gamerule minecraft:advance_time true");
    if (/incorrect|unknown|invalid/i.test(rule))
      await expectRconSuccess(r, "gamerule doDaylightCycle true");
    await expectRconSuccess(r, "time set 22000");
    await r.command("fill -34 69 -34 34 69 34 grass_block");
    await r.command("fill -34 70 -34 34 73 34 air");
    for (const cmd of [
      "scoreboard objectives add lives deathCount",
      "scoreboard objectives add timber minecraft.mined:minecraft.birch_log",
      "scoreboard players set " + bot + " timber 0",
      "fill -17 74 5 -13 75 9 birch_leaves[persistent=true]",
      "fill -15 70 7 -15 74 7 birch_log",
      "fill 13 74 5 17 75 9 birch_leaves[persistent=true]",
      "fill 15 70 7 15 74 7 birch_log",
      "scoreboard players set " + bot + " lives 0",
      // Recovery must be possible even after sprinting depletes hunger.
      // No inventory injection or replenishment after the initial kill.
      "setblock 0 70 5 chest[facing=south]",
      "item replace block 0 70 5 container.0 with minecraft:bread 8",
      "fill -4 70 2 4 72 2 stone_bricks",
      `fill ${2 * side} 70 -3 ${2 * side} 72 1 oak_planks`,
      "fill -5 70 -4 5 72 -4 stone_bricks",
      `fill ${-side} 70 2 ${-side} 71 2 air`,
      "fill -5 73 -4 5 73 2 oak_planks",
      "spawnpoint " + bot + " 0 70 1",
      "tp " + bot + " 12.5 70 12.5",
    ])
      await expectRconSuccess(r, cmd);
    await delay(400);
    await record(() =>
      e.deaths > 1
        ? "ended"
        : born && client.isConnected
          ? "active"
          : "waiting",
    );
    await runtime.start();
    if (Object.keys(client.survey.context().stock).length)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (const [i, x] of [side, -side, 0].entries()) {
      await expectRconSuccess(
        r,
        `summon zombie ${x + 0.5} 70 ${i === 2 ? -1.5 : 0.5} {PersistenceRequired:1b,Tags:["siege${i}"]}`,
      );
      await expectRconSuccess(
        r,
        `item replace entity @e[tag=siege${i},limit=1] weapon.mainhand with minecraft:iron_axe`,
      );
    }
    await expectRconSuccess(r, "kill " + bot);
    const start = Date.now();
    let lastReport = 0;
    let lastContact = 0;
    // Include the full five-minute death-site avoidance interval and the
    // next check. Keep early recovery latency separate from eventual success.
    while (Date.now() - start < 420000) {
      await delay(100);
      // Observe a second loss for the negative control. A later life must
      // never contribute movement, health or survival to the first life.
      if (
        e.deaths >= 3 ||
        e.respawns >= 3 ||
        (e.deaths > 1 && born && Date.now() - born > 15000)
      )
        break;
      if (!firstLife()) continue;
      const view = client.survey.live(),
        p = view.position;
      const elapsed = Date.now() - born;
      if (
        process.env.COMPANION_SMOKE_PROGRESS === "1" &&
        elapsed - lastContact >= 500
      ) {
        lastContact = elapsed;
        const sight = visibleThreats(await body.observe(), owner).filter(
          (m) => m.name === "zombie",
        );
        if (!firstLife()) continue;
        const active = store.snapshot().activeOperation;
        const target =
          active?.operation.kind === "move_to"
            ? active.operation.position
            : null;
        process.stderr.write(
          JSON.stringify({
            contact: elapsed,
            x: Math.round(p.x),
            z: Math.round(p.z),
            goal: target ? [Math.round(target.x), Math.round(target.z)] : null,
            task: active?.purpose?.includes("離脱")
              ? "escape"
              : (active?.operation.kind ?? "idle"),
            hp: Math.round(view.health * 100) / 100,
            wood: view.stock.birch_log ?? 0,
            gaps: view.entities
              .filter((m) => m.name === "zombie")
              .map(
                (m) => Math.round(Math.hypot(m.x - p.x, m.z - p.z) * 10) / 10,
              ),
            seen: sight.map((m) => [
              Math.round(m.distance * 10) / 10,
              Math.round(m.position.x),
              Math.round(m.position.z),
            ]),
          }) + "\n",
        );
      }
      const gap = Math.min(
        ...view.entities
          .filter((m) => m.name === "zombie")
          .map((m) => Math.hypot(m.x - p.x, m.z - p.z)),
      );
      if (elapsed < 2000)
        e.threatsAtSpawn = Math.max(
          e.threatsAtSpawn ?? 0,
          view.entities.filter(
            (m) => m.name === "zombie" && Math.hypot(m.x - 0.5, m.z - 1.5) <= 5,
          ).length,
        );
      if (Number.isFinite(gap) && elapsed < 2000)
        e.firstGap ??= Math.round(gap * 10) / 10;
      if (
        Math.hypot(p.x - 0.5, p.z - 1.5) > 1 &&
        e.firstGap !== null &&
        e.firstDispatchMs !== null
      )
        e.firstMoveMs ??= elapsed;
      if (
        e.firstMoveMs !== null &&
        e.safeGapMs === null &&
        gap >= 8 &&
        Number.isFinite(gap)
      ) {
        await confirmFirstLife(
          firstLife,
          () => readServerPosition(r, bot),
          (server) => {
            if (Math.hypot(server.x - 0.5, server.z - 1.5) > 6)
              e.safeGapMs = Date.now() - born;
          },
        );
        if (!firstLife()) continue;
      }
      const dist = Math.ceil(Math.hypot(p.x, p.z));
      e.maxHomeDistance = Math.max(e.maxHomeDistance ?? 0, dist);
      e.foodAfter = view.food;
      e.health = view.health;
      e.minHealth = Math.min(e.minHealth ?? 20, view.health);
      e.survivedMs = elapsed;
      if (
        process.env.COMPANION_SMOKE_PROGRESS === "1" &&
        elapsed - lastReport > (elapsed < 4500 ? 80 : 2000)
      ) {
        lastReport = elapsed;
        process.stderr.write(
          JSON.stringify({
            elapsed,
            dist,
            ...(elapsed < 4500
              ? { x: Math.round(p.x * 10), z: Math.round(p.z * 10) }
              : {}),
            hp: view.health,
            food: view.food,
            gap: Math.round(gap),
            op: runtime.status().currentOperation?.kind,
          }) + "\n",
        );
      }
      if (
        e.safeGapMs !== null &&
        !e.resumedLife &&
        gap >= 8 &&
        (view.stock.birch_log ?? 0) > 0
      ) {
        const since = born + e.safeGapMs;
        const dug = store
          .readRecentOutcomes()
          .some(
            (o) =>
              Date.parse(o.observedAt) > since &&
              o.status === "successful" &&
              o.operation.kind === "dig",
          );
        if (dug && (await readScore(r, bot, "timber")) > 0 && firstLife()) {
          await r.command("scoreboard players set #clear fixture 0");
          if (!firstLife()) continue;
          await r.command(
            `execute at ${bot} unless entity @e[type=zombie,distance=..8] run scoreboard players set #clear fixture 1`,
          );
          if (!firstLife() || (await readScore(r, "#clear", "fixture")) !== 1)
            continue;
          await confirmFirstLife(
            firstLife,
            () => readInventoryCount(r, bot, "birch_log", "#timber", "fixture"),
            (count) => {
              e.recoveredLogs = count;
              e.resumedLife = count > 0;
              if (e.resumedLife) e.resumeMs = Date.now() - born;
            },
          );
          if (!firstLife()) continue;
        }
      }
      if (
        (elapsed >= 120000 && e.resumedLife) ||
        (e.safeGapMs === null && elapsed >= 15000)
      )
        break;
    }
    // Read both stocks before accepting a meal. A missing chest must not
    // look like an empty chest, and a later life cannot supply either count.
    await confirmFirstLife(
      firstLife,
      async () => {
        await r.command("scoreboard players set #pantry fixture -1");
        await r.command(
          "execute if block 0 70 5 chest store result score #pantry fixture if items block 0 70 5 container.* minecraft:bread",
        );
        const stored = await readScore(r, "#pantry", "fixture");
        const carried = await readInventoryCount(
          r,
          bot,
          "bread",
          "#held",
          "fixture",
        );
        return { stored, carried };
      },
      ({ stored, carried }) => {
        if (stored < 0 || stored + carried + e.meals !== 8)
          throw new SmokeError("SERVER_READBACK_MISMATCH");
        e.storedBread = stored;
        e.carriedBread = carried;
      },
    );
    const deaths = await readScore(r, bot, "lives");
    if (firstLife() && deaths === 1) e.survivedMs = Date.now() - born;
    e.serverDeaths = deaths;
    if (
      deaths !== 1 ||
      e.storedBread === null ||
      !client.isConnected ||
      e.firstDispatchMs === null ||
      (e.threatsAtSpawn ?? 0) < 2 ||
      e.deaths !== 1 ||
      e.respawns !== 1 ||
      e.firstGap === null ||
      e.firstGap > 4 ||
      e.safeGapMs === null ||
      e.safeGapMs > 15000 ||
      (e.survivedMs ?? 0) < 120000 ||
      !e.resumedLife ||
      (e.minHealth ?? 0) <= 0 ||
      (e.maxHomeDistance ?? Infinity) > 32
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    detach();
    await runtime.shutdown();
    store.close();
  }
}
