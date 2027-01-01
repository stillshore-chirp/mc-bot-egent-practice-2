import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deathReport } from "../../src/player/death-report.js";
import { initial } from "../../src/control/outcomes.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionRuntime } from "../../src/player/runtime.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  readInventoryCount,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";
import { type Create, checkpoint, makeRoom } from "./ordeal-shared.js";

// The owner is absent. Reaching the waypoint confirms the movement only.
// Let the runtime execute a fresh decision, never replay a saved plan.
export async function goalHandoffTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const goal = {
    source: "owner" as const,
    title: "Approach the owner",
    successCondition: "Observe the owner within two blocks",
  };
  const target = { x: 10.5, y: 208, z: -16.5 };
  const plot = { x: 12, y: 208, z: -17 };
  const saved = () => {
    const value = store.snapshot().goal;
    return (
      value?.source === goal.source &&
      value.title === goal.title &&
      value.successCondition === goal.successCondition
    );
  };
  let issued = false;
  let runtime = new CompanionRuntime({
    ownerUsername: owner,
    body,
    store,
    agent: {
      async decide() {
        const first = !issued;
        issued = true;
        return {
          speech: null,
          goal,
          plan: first
            ? {
                purpose: "Walk toward the last known meeting point",
                steps: [
                  {
                    operation: {
                      kind: "move_to" as const,
                      position: target,
                      range: 0.45,
                    },
                    expectedOutcome: "Reach the meeting point",
                  },
                ],
              }
            : null,
          memoryUpdates: [],
          relationshipSummary: null,
          waitMs: 60000,
          knowledgeQuery: null,
        };
      },
    },
    say: async () => undefined,
  });
  try {
    for (const cmd of [
      "difficulty peaceful",
      "time set 3000",
      "fill -3 207 -20 15 207 -14 stone",
      "fill -3 208 -20 15 211 -14 air",
      "setblock 12 208 -17 dirt",
      "clear " + bot,
      "give " + bot + " bread 4",
      "tp " + bot + " 0.5 208 -16.5 -90 0",
    ])
      await r.command(cmd);
    await delay(800);
    const start = await readServerPosition(r, bot);
    if (
      Math.abs(start.x - 0.5) > 0.5 ||
      start.y !== 208 ||
      client.survey.block(plot) !== "dirt"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("goal-approach");
    await runtime.start();
    let witnessed = false;
    for (let i = 0; i < 500; i++) {
      await delay(50);
      const state = store.snapshot();
      if (state.activeOperation?.operation.kind === "move_to") {
        const status = runtime.recordingStatus();
        witnessed ||= status.executingHead && status.goal?.title === goal.title;
      }
      if (state.lastOutcome?.operation.kind === "move_to") break;
    }
    const arrived = await readServerPosition(r, bot);
    const move = store.snapshot();
    checkpoint(
      [
        "goal-move",
        Number(witnessed),
        move.lastOutcome?.status,
        Number(saved()),
        Number(runtime.status().goal?.title === goal.title),
      ].join("-"),
    );
    if (
      !witnessed ||
      move.lastOutcome?.operation.kind !== "move_to" ||
      move.lastOutcome.status !== "successful" ||
      move.plan ||
      runtime.status().goal?.title === goal.title ||
      runtime.recordingStatus().savedGoal?.title !== goal.title ||
      !saved() ||
      Math.hypot(
        arrived.x - target.x,
        arrived.y - target.y,
        arrived.z - target.z,
      ) > 0.6
    )
      return false;
    checkpoint("goal-waypoint");
    if (!(await runtime.stop(owner)) || !store.snapshot().stopped || !saved())
      return false;
    await runtime.shutdown();
    await client.disconnect("goal handoff");
    await delay(700);
    await client.connect(AbortSignal.timeout(30000));
    await delay(700);
    const room = makeRoom(client, store);
    runtime = create(body, owner, store, room);
    await runtime.start();
    const stopped = runtime.status();
    if (
      !stopped.stopped ||
      stopped.currentOperation ||
      stopped.goal ||
      !saved() ||
      client.survey.block(plot) !== "dirt"
    )
      return false;
    checkpoint("goal-stopped");
    const title = "Clear a soil sample";
    await room.command(
      {
        request: randomUUID(),
        dimension: client.survey.context().dimension,
        command: {
          op: "add",
          urgent: false,
          plan: {
            title,
            goal: "",
            priority: 50,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "clear", a: plot, b: plot },
          },
        },
      },
      {
        interrupted: () => undefined,
        stopped: () => store.snapshot().stopped,
        stop: async () => false,
        resume: async () => false,
      },
    );
    // resume() waits for the turn. Inspect the active dig before it settles.
    const resumed = runtime.resume(owner).catch(() => false);
    let local = false;
    let mixed = false;
    for (let i = 0; i < 400; i++) {
      await delay(25);
      const state = store.snapshot();
      const active = state.activeOperation;
      if (active?.operation.kind === "dig") {
        const status = runtime.recordingStatus();
        mixed ||= !saved() || status.goal?.title === goal.title;
        local ||=
          status.currentOperation?.kind === "dig" &&
          status.mission?.title === title &&
          status.executingHead &&
          key(active.operation.position) === key(plot);
      }
      if (state.lastOutcome?.operation.kind === "dig") break;
    }
    const ok = await resumed;
    const result = store.snapshot().lastOutcome;
    if (
      !ok ||
      !local ||
      mixed ||
      !saved() ||
      result?.operation.kind !== "dig" ||
      key(result.operation.position) !== key(plot) ||
      result.status !== "successful"
    )
      return false;
    checkpoint("goal-local-dig");
    await r.command(
      "execute store success score #handoff fixture run execute if block 12 208 -17 air",
    );
    return (await readScore(r, "#handoff", "fixture")) === 1;
  } finally {
    await runtime.shutdown();
    store.close();
    if (client.isConnected) {
      await r.command("clear " + bot);
      await r.command("tp " + bot + " 0.5 70 0.5");
    }
    await r.command("fill -3 207 -20 15 211 -14 air");
  }
}

// Controlled attribution. The stationary arrow tests receipt, not flight.
export async function deathEvidenceTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const dir = mkdtempSync(join(tmpdir(), "companion-evidence-"));
  const path = join(dir, "trial.sqlite");
  const store = CompanionStore.open(path, { ownerUsername: owner });
  const runtime = create(body, owner, store, makeRoom(client, store));
  let at: number | undefined,
    respawn = false,
    seen = false;
  const off = body.onEvent((event) => {
    if (event.type === "bot_death") at = Date.parse(event.at);
    if (event.type === "bot_respawn") respawn = true;
    if (event.type === "projectile_received" && event.kind === "arrow")
      seen = true;
  });
  try {
    for (const cmd of [
      "time set 16000",
      "difficulty normal",
      "fill -18 69 -18 18 69 18 stone",
      "fill -18 70 -18 18 79 18 air",
      "scoreboard objectives add forensic deathCount",
      "scoreboard players set " + bot + " forensic 0",
      "spawnpoint " + bot + " 0 70 0",
      "tp " + bot + " 0.5 70 0.5",
      'summon skeleton 8 70 0 {Tags:["witness"],NoAI:1b,Silent:1b,Invulnerable:1b}',
      'summon arrow 4 71 0 {Tags:["test_arrow"],NoGravity:1b}',
    ])
      await r.command(cmd);
    const observed = () => ({ seen, respawn });
    for (let i = 0; i < 30 && !observed().seen; i++) await delay(100);
    if (!observed().seen) throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("received-arrow");
    const hit =
      " minecraft:arrow by @e[tag=test_arrow,limit=1] from @e[tag=witness,limit=1]";
    await r.command("damage " + bot + " 3" + hit);
    await delay(200);
    await runtime.start();
    await delay(1400);
    await r.command("damage " + bot + " 100" + hit);
    for (let i = 0; i < 100 && !observed().respawn; i++) await delay(100);
    if (
      !at ||
      !observed().respawn ||
      (await readScore(r, bot, "forensic")) !== 1
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("server-death");
    await delay(1100);
    const result = deathReport(path, at);
    if (
      result.status !== "found" ||
      !result.respawn ||
      result.incomplete ||
      store.deaths.writeFailures
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const cause = result.correction?.cause ?? result.initial;
    if (cause?.method !== "arrow" || cause.evidence !== "death_notification")
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("arrow-notification");
    const arrow = result.entries.find(
      (item) => item.type === "projectile" && item.kind === "arrow",
    );
    if (
      arrow?.type !== "projectile" ||
      !arrow.ref ||
      !result.entries.some(
        (item) =>
          item.type === "damage" &&
          item.hit?.method === "arrow" &&
          item.hit.direct === arrow.ref &&
          item.hit.cause !== null &&
          item.hit.cause !== arrow.ref,
      )
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("direct-impact");
    for (const type of [
      "projectile",
      "damage",
      "assess",
      "risk",
      "escape",
      "operation",
    ] as const) {
      if (!result.entries.some((item) => item.type === type))
        throw new SmokeError("SERVER_READBACK_MISMATCH");
      checkpoint("saved-" + type);
    }
  } finally {
    off();
    await runtime.shutdown();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// Disposable probe only. Keep gameplay inactive until the restart has
// delivered its first death, terrain and inventory, as on process startup.
export async function reconnectLossTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const experience = initial(client.survey.context().dimension, Date.now());
  const held = { key: "branch/0/42/0/0/-1", retry: Date.now() + 900000 };
  experience.dryPassages = [held];
  experience.depart = Date.now();
  store.writeRoom(roomSchema.parse({ experience }));
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  const losses = () => roomSchema.parse(store.readRoom()).losses;
  let joined = 0,
    deaths = 0,
    respawns = 0,
    beforeReady = false;
  let kill: Promise<boolean> | undefined;
  const off = body.onEvent((event) => {
    if (event.type === "reconnected" && ++joined === 2)
      kill = r.command("kill " + bot).then(
        () => true,
        () => false,
      );
    if (event.type === "bot_death") {
      deaths++;
      beforeReady = !client.isConnected;
    }
    if (event.type === "bot_respawn") respawns++;
  });
  const observed = () => ({ joined, deaths, respawns, beforeReady });
  const login = async () => {
    await client.disconnect("reconnect trial");
    await delay(700);
    await client.connect(AbortSignal.timeout(30000));
  };
  try {
    for (const cmd of [
      "time set 3000",
      "fill -5 69 -9 30 69 10 grass_block",
      "fill -5 70 -9 30 80 10 air",
      "fill 24 74 4 28 75 8 birch_leaves[persistent=true]",
      "fill 26 70 6 26 74 6 birch_log",
      "scoreboard objectives add lives deathCount",
      "scoreboard players set " + bot + " lives 0",
      "spawnpoint " + bot + " 0 70 0",
      "tp " + bot + " 18.5 70 0.5",
      "give " + bot + " raw_iron 12",
      "item replace entity " + bot + " armor.head with iron_helmet",
    ])
      await r.command(cmd);
    await delay(600);
    await login();
    if (
      joined !== 1 ||
      losses().length ||
      client.survey.context().stock.raw_iron !== 12
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("login-alive");
    await login();
    if (!(await kill)) throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 100 && (!respawns || !client.isConnected); i++)
      await delay(100);
    const loss = losses()[0];
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log(
        "loss checks",
        joined,
        deaths,
        respawns,
        beforeReady,
        losses().length,
        loss?.site.x,
        loss?.site.y,
        loss?.carried?.includes("raw_iron"),
        loss?.carried?.includes("iron_helmet"),
      );
    if (
      observed().joined !== 2 ||
      !observed().beforeReady ||
      !loss ||
      losses().length !== 1 ||
      observed().deaths !== 1 ||
      respawns !== 1 ||
      key(loss.site) !== "18,70,0" ||
      !loss.carried?.includes("raw_iron") ||
      !loss.carried.includes("iron_helmet") ||
      client.survey.context().stock.raw_iron ||
      Math.abs(client.survey.context().position.x) > 3
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("login-loss");
    await delay(Math.max(0, loss.at + 8100 - Date.now()));
    const live = await body.observe();
    if (room.contestedPickup(live, loss.site))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const next = room.provision(live, () => false, "preview");
    if (!next || !("loss" in next))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    checkpoint("login-rescue");
    await runtime.start();
    for (let i = 0; i < 450 && observed().deaths === 1; i++) {
      await delay(100);
      const stock = client.survey.context().stock;
      if (
        stock.raw_iron === 12 &&
        (stock.birch_log || stock.birch_planks || stock.stick)
      )
        break;
    }
    const raw = await readInventoryCount(r, bot, "raw_iron", "#raw", "fixture");
    let timber = 0;
    for (const name of ["birch_log", "birch_planks", "stick"])
      timber += await readInventoryCount(r, bot, name, "#timber", "fixture");
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log("loss result", raw, timber, deaths);
    if (
      raw !== 12 ||
      !timber ||
      observed().deaths !== 1 ||
      (await readScore(r, bot, "lives")) !== 1
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const saved = roomSchema.parse(store.readRoom()).experience;
    if (
      !saved ||
      saved.oreCutAt !== undefined ||
      saved.dryPassages?.[0]?.key !== held.key ||
      saved.dryPassages[0].retry !== held.retry
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    checkpoint("login-reclaimed-12");
    checkpoint("login-resumed");
  } finally {
    off();
    await runtime.shutdown();
    store.close();
  }
}

export async function visitTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const store = CompanionStore.open(":memory:");
  try {
    await r.command("fill -20 70 -16 -6 75 -4 air");
    await r.command("fill -20 69 -16 -6 69 -4 stone");
    await r.command("tp " + bot + " -14.5 70 -5.5");
    await delay(600);
    const room = makeRoom(client, store);
    const first = { x: -15, y: 70, z: -14 },
      second = { x: -8, y: 70, z: -14 };
    await room.command(
      {
        request: randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "退避を挟んだ巡回",
            priority: 50,
            goal: "",
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "patrol", route: [first, second] },
          },
        },
      },
      {
        interrupted: () => undefined,
        stopped: () => store.snapshot().stopped,
        stop: async () => store.stop().stopped,
        resume: async () => false,
      },
    );
    const read = () => roomSchema.parse(store.readRoom()).jobs[0];
    // The server position can briefly lag the client action result.
    const at = async (p: Point) => {
      for (let tick = 0; tick < 10; tick++) {
        const q = await readServerPosition(r, bot);
        if (Math.hypot(q.x - p.x - 0.5, q.y - p.y, q.z - p.z - 0.5) <= 1.45)
          return true;
        await delay(100);
      }
      return false;
    };
    const visits: number[] = [];
    const run = async () => {
      const j = room.ready();
      if (!j) throw new SmokeError("JOURNEY_INCOMPLETE");
      await room.run(
        j,
        await body.observe(),
        async (op) => {
          if (op.kind !== "move_to") throw new SmokeError("MOVE_NOT_CONFIRMED");
          visits.push(Math.floor(op.position.x));
          const result = await body.execute(op);
          return result.status === "successful" ? await body.observe() : null;
        },
        () => true,
      );
    };

    await run();
    if (!(await at(first))) throw new SmokeError("MOVE_NOT_CONFIRMED");
    checkpoint("visit-arrival-" + String(read()?.cursor));
    // Only the timing of the interruption is scripted. Walk away with the
    // same body, then let the actual scheduler choose the next waypoint.
    const away = { x: -15, y: 70, z: -8 };
    const step = await body.execute({
      kind: "move_to",
      position: { x: -14.5, y: 70, z: -7.5 },
      range: 0.5,
    });
    if (step.status !== "successful" || !(await at(away)))
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    await run();
    checkpoint("visit-route-" + visits.join("-"));
    if (
      visits.length !== 2 ||
      visits[0] !== first.x ||
      visits[1] !== second.x ||
      !(await at(second)) ||
      read()?.cursor !== 2
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    await run();
    if (read()?.status !== "done" || read()?.cycles !== 1)
      throw new SmokeError("JOURNEY_INCOMPLETE");
    checkpoint("visit-done");
  } finally {
    store.close();
  }
}

// Change the fixture between a real interaction and the runtime's next
// observation. Do not replace movement, inventories or operation outcomes.
export async function vanishedChestTrial(
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
) {
  for (const cmd of [
    "time set 3000",
    "difficulty normal",
    "fill -3 207 -4 12 207 4 stone",
    "clear " + bot,
    "tp " + bot + " 0.5 208 0.5 -90 12",
    "give " + bot + " rotten_flesh",
    "effect give " + bot + " hunger 2 170 true",
  ])
    await r.command(cmd);
  await delay(2400);
  const count = (item: string) =>
    readInventoryCount(r, bot, item, "#meal", "fixture");
  const hunger = async () => {
    await r.command(
      "execute store result score #meal fixture run data get entity " +
        bot +
        " foodLevel",
    );
    return readScore(r, "#meal", "fixture");
  };
  for (const x of [8, 7, 3, 2]) {
    const periodic = x === 7 || x === 3;
    const first = x > 4 ? "move_to" : "open_window";
    const target = x.toString() + " 208 0";
    await r.command("tp " + bot + " 0.5 208 0.5 -90 12");
    await r.command("setblock " + target + " chest");
    await delay(500);
    const before = await body.observe();
    checkpoint("chest-food-" + String(before.self.food));
    if (
      !before.perception.blocks.some(
        (b) => b.name.endsWith("chest") && b.position.x === x,
      ) ||
      before.self.food !== (await hunger()) ||
      before.self.food >= 20
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const targets = (op: Parameters<PlayerBody["execute"]>[0]) => {
      const p =
        op.kind === "move_to"
          ? op.position
          : op.kind === "open_window" && op.target.kind === "block"
            ? op.target.position
            : undefined;
      return (
        p &&
        Math.floor(p.x) === x &&
        Math.floor(p.y) === 208 &&
        Math.floor(p.z) === 0
      );
    };
    const fixture = { removed: false };
    let attempts = 0;
    const ops: string[] = [];
    const execute: PlayerBody["execute"] = async (op, ...args) => {
      ops.push(op.kind);
      if (targets(op)) attempts++;

      const remove = async () => {
        await r.command("setblock " + target + " air");
        await delay(250);
        fixture.removed = true;
      };
      if (
        !fixture.removed &&
        targets(op) &&
        first === "open_window" &&
        op.kind === first
      )
        await remove();
      const result = await body.execute(op, ...args);
      if (
        !fixture.removed &&
        targets(op) &&
        first === "move_to" &&
        op.kind === first
      )
        await remove();
      checkpoint("chest-" + op.kind + "-" + result.status);
      return result;
    };
    const watched = new Proxy(body, {
      get(target, key): unknown {
        // Isolate upkeep from the independent fallback exploration walk.
        if (key === "worksite") return undefined;
        // The fixture's block updates can trigger an ordinary decision
        // before the five-second maintenance tick. Isolate that tick only.
        if (periodic && key === "onEvent") {
          const subscribe: PlayerBody["onEvent"] = (listener) =>
            body.onEvent((event) => {
              if (event.type !== "state_changed") listener(event);
            });
          return subscribe;
        }
        if (key === "execute") return execute;
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const store = CompanionStore.open(":memory:", { ownerUsername: owner });
    const runtime = create(watched, owner, store);
    try {
      if (periodic) {
        await r.command("setblock " + target + " air");
        await delay(350);
      }
      await runtime.start();
      let scheduled: string | null = null;
      if (periodic) {
        // Introduce the chest only after the ordinary turn goes to sleep.
        for (let i = 0; i < 80 && !runtime.status().nextWakeAt; i++)
          await delay(100);
        scheduled = runtime.status().nextWakeAt;
        if (!scheduled || attempts) return false;
        await r.command("setblock " + target + " chest");
      }
      for (
        let i = 0;
        i < 150 && (!fixture.removed || !runtime.status().nextWakeAt);
        i++
      )
        await delay(100);
      if (periodic) {
        await delay(700);
        if (runtime.status().nextWakeAt !== scheduled) {
          checkpoint("chest-replaced-timer");
          return false;
        }
      }
      const observed = await body.observe();
      const past = store
        .readRecentOutcomes()
        .filter((o) => targets(o.operation));
      checkpoint(
        "chest-history-" +
          String(past.length) +
          "-" +
          String(attempts) +
          "-" +
          String(observed.self.food) +
          "-" +
          String(observed.self.position.x),
      );
      if (
        !fixture.removed ||
        !runtime.status().nextWakeAt ||
        past.length !== 1 ||
        (first === "move_to"
          ? past[0]?.status !== "successful"
          : past[0]?.status !== "failed") ||
        attempts !== 1 ||
        past[0]?.operation.kind !== first ||
        observed.window ||
        observed.self.food !== before.self.food ||
        (await hunger()) !== before.self.food ||
        (await count("rotten_flesh")) !== 1 ||
        observed.perception.blocks.some(
          (b) => b.name.endsWith("chest") && b.position.x === x,
        )
      )
        return false;
      const pos = await readServerPosition(r, bot);
      if (
        Math.abs(observed.self.position.x - pos.x) > 0.4 ||
        (x > 4 ? pos.x < 4 : pos.x > 1)
      )
        return false;
      if (!(await runtime.stop(owner))) return false;
      if (x !== 2) continue;
      const stopped = ops.length;

      await r.command("tp " + bot + " 0.5 208 0.5 -90 15");
      await r.command("setblock 3 208 0 chest");
      await r.command("item replace block 3 208 0 container.0 with bread 2");
      await delay(5300);
      if (
        ops.length !== stopped ||
        !store.snapshot().stopped ||
        (await count("bread")) !== 0 ||
        !(await runtime.resume(owner))
      )
        return false;
      for (
        let i = 0;
        i < 100 && store.snapshot().lastOutcome?.operation.kind !== "consume";
        i++
      )
        await delay(100);
      const after = await body.observe();
      checkpoint("chest-resumed-" + String(after.self.food));
      const actions = store.readRecentOutcomes().map((o) => o.operation.kind);
      await r.command(
        "execute store result score #meal fixture run data get block 3 208 0 Items[0].count",
      );
      if (
        (await readScore(r, "#meal", "fixture")) !== 1 ||
        (await count("bread")) !== 0 ||
        after.window ||
        after.self.food !== 20 ||
        (await hunger()) !== 20 ||
        !actions.includes("window_transfer") ||
        !actions.includes("consume")
      )
        return false;
    } finally {
      await runtime.shutdown();
      store.close();
    }
  }
  return true;
}
