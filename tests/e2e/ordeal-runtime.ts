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
