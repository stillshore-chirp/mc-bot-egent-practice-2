import {
  workshopAccess,
  workshopButton,
} from "../../src/control/workshop-access.js";
import { localTask } from "../../src/control/dialogue.js";
import { standingCell } from "../../src/control/gallery.js";
import { initial as initialExperience } from "../../src/control/outcomes.js";
import { prepare, remaining } from "../../src/control/expedition.js";
import { EventEmitter } from "node:events";
import { watchFootfalls } from "../../src/minecraft/footfalls.js";
import { questionHealth } from "../../src/control/question-health.js";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, it, expect, afterEach, vi, onTestFinished } from "vitest";
import { CompanionStore } from "../../src/player/store.js";
import { recordWork } from "../../src/control/provision-policy.js";
import { availableStock } from "../../src/control/provision.js";
import { Prospect } from "../../src/control/prospect.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";
import type { CompanionAgent } from "../../src/player/agent.js";
import { DashboardHttpServer } from "../../src/dashboard/http-server.js";
import { loadConfig } from "../../src/config/load-config.js";
import { roomSchema } from "../../src/control/model.js";
import {
  estimate,
  materialQuestion,
  order,
  timberStep,
  step as missionStep,
} from "../../src/control/planning.js";

const origin = { x: 0, y: 70, z: 0 },
  target = { ...origin, x: 2 };
const view = {
  dimension: "overworld",
  perception: { blocks: [], entities: [], placementCandidates: [] },
  self: { equipment: {}, inventory: [] },
} as unknown as PlayerBodyObservation;
const stores: CompanionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
function setup(path = ":memory:") {
  const store = CompanionStore.open(path);
  stores.push(store);
  const blocks = new Map<string, string>();
  const world = {
    block: (p: Point) => blocks.get(key(p)) ?? "air",
    recipe: () => undefined,
    context: () => ({
      dimension: "overworld" as const,
      position: origin,
      stock: { dirt: 1 },
      day: 1,
      tick: 100,
      away: true,
      health: 20,
      food: 20,
      rain: false,
    }),
  };
  const agent = {
    consult: vi.fn<CompanionAgent["consult"]>(),
    status: vi.fn<CompanionAgent["status"]>(),
  };
  const room = new ControlRoom(store, world, agent);
  const operator = {
    interrupted: vi.fn(),
    stop: async () => store.stop().stopped,
    resume: async () => false,
    stopped: () => store.snapshot().stopped,
  };
  const send = (command: unknown, request = randomUUID()) =>
    room.command(
      { command, request, dimension: world.context().dimension },
      operator,
    );
  const add = (
    intent: unknown,
    schedule: unknown = { when: "now" },
    priority = 50,
  ) =>
    send({
      op: "add",
      plan: {
        intent,
        schedule,
        priority,
        goal: "",
        title: "test",
        deadline: null,
      },
      urgent: false,
    });
  const state = () => roomSchema.parse(store.readRoom());
  const run = (ok = true) => {
    const j = room.ready();
    if (!j) throw Error();
    return room.run(
      j,
      view,
      async () => (ok ? view : null),
      () => true,
    );
  };
  return { room, world, agent, store, send, add, state, run, blocks, operator };
}
it("only ranks the confirmed routine crossing in a mixed sequence of supply moves", async () => {
  const { room, store, world } = setup();
  const bot = Object.assign(new EventEmitter(), {
    health: 20,
    game: { dimension: "overworld" },
    entity: { onGround: true, position: new Vec3(0.5, 70, 0.5) },
    blockAt: () => ({ boundingBox: "block", name: "stone" }),
  });
  let now = 100;
  Object.assign(world, {
    watchFootfalls: () => watchFootfalls(bot as unknown as Bot, () => now),
  });
  let far = false;
  const move = async (
    kind: "flat" | "retreat" | "gap" | "normal" | "cancel",
  ) => {
    bot.entity.position = new Vec3(0.5, 70, 0.5);
    far = !far;
    const y = kind === "flat" ? 70 : 71;
    await room.supply(
      {
        phase: "通行確認",
        op: {
          kind: "move_to",
          position: { x: far ? 3.5 : 2.5, y, z: 0.5 },
          range: 0.5,
        },
        ...(kind === "retreat" ? { retreat: true as const } : {}),
      },
      async () => {
        const tick = (ms: number) => {
          now += ms;
          bot.emit("physicsTick");
        };
        for (let i = 0; i < 4; i++) tick(100);
        bot.entity.position = new Vec3(1.5, y, 0.5);
        tick(kind === "gap" ? 500 : 100);
        bot.entity.position = new Vec3(2.5, y, 0.5);
        tick(200);
        if (far) {
          bot.entity.position = new Vec3(3.5, y, 0.5);
          tick(200);
        }
        return kind === "cancel" ? null : view;
      },
      () => true,
    );
    expect(bot.eventNames()).toEqual([]);
  };
  await move("flat");
  await move("flat");
  await move("retreat");
  await move("gap");
  await move("cancel");
  await move("normal");
  expect(store.traffic.read(view.dimension)).toMatchObject({
    legs: 4,
    gaps: 1,
    candidates: [],
  });
  await move("normal");
  expect(store.traffic.read(view.dimension)).toMatchObject({
    legs: 5,
    gaps: 1,
    candidates: [{ kind: "step", forward: 2, reverse: 0, ms: 1000 }],
  });
});
it("checks protected zones, nearby pens and uninspected storage before treating animals as wild", async () => {
  const { room, send, blocks } = setup();
  const inspect = () => room.animalContext(origin, "overworld");
  expect(inspect()).toEqual({ managed: false, stores: "empty" });
  blocks.set(key(target), "oak_fence_gate");
  expect(inspect().managed).toBe(true);
  blocks.clear();
  blocks.set(key({ ...origin, x: 8 }), "chest");
  await send({
    op: "zone",
    zone: { kind: "supply", a: { ...origin, x: 8 }, b: { ...origin, x: 8 } },
  });
  expect(inspect().stores).toBe("unchecked");
  await send({ op: "zone", zone: { kind: "protect", a: origin, b: target } });
  expect(inspect().managed).toBe(true);
});
it("rejects stale coordinates, storage failures and dispatch after durable stop", async () => {
  const { room, store, send, operator, add, state } = setup();
  await expect(
    room.command(
      {
        request: randomUUID(),
        command: { op: "zone", zone: { kind: "supply", a: origin, b: target } },
        dimension: "nether",
      },
      operator,
    ),
  ).rejects.toThrow();
  vi.spyOn(store, "writeRoom").mockImplementationOnce(() => {
    throw Error();
  });
  await expect(add({ kind: "move", target })).rejects.toThrow();
  expect(operator.interrupted).not.toHaveBeenCalled();
  expect(room.ready()).toBeUndefined();
  expect(state().zones).toHaveLength(0);
  const receipt = await add({ kind: "move", target });
  const job = room.ready();
  expect(receipt?.jobId).toEqual(job?.id);
  if (!job) throw Error();
  await send({ op: "stop" });
  expect(room.ready()).toBeUndefined();
  const execute = vi.fn();
  await room.run(job, view, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  expect(state().jobs[0]?.status).toBe("queued");
});
it("estimates batch yields, intermediate stock and furnace fuel after accounting for the site", () => {
  const { world, blocks } = setup();
  blocks.set(key(origin), "glass");
  const cells = Array.from({ length: 17 }, (_, x) => ({
    ...origin,
    x,
    item: x < 11 ? "glass" : "oak_planks",
    stage: x < 11 ? ("shell" as const) : ("base" as const),
  }));
  const plan = estimate(
    cells,
    {
      ...world,
      recipe: (name) =>
        name === "oak_planks"
          ? { input: { oak_log: 1 }, table: false, count: 4, missing: 1 }
          : undefined,
    },
    { glass: 1, sand: 2, oak_planks: 1, oak_log: 1 },
  );
  expect(plan).toMatchObject({
    phases: [
      { stage: "support", total: {}, remaining: {} },
      { stage: "base", total: { oak_planks: 6 }, remaining: { oak_planks: 6 } },
      { stage: "shell", total: { glass: 11 }, remaining: { glass: 10 } },
      { stage: "inside", total: {}, remaining: {} },
    ],
    total: 17,
    matched: 1,
    smelts: 9,
    coal: 2,
    raw: { sand: 7, oak_log: 1 },
    craft: { oak_planks: 2 },
    tools: ["furnace"],
  });
});
it("unblocks only a confirmed dependency, and stops an overdue patrol before movement", async () => {
  const { send, add, state, run, room } = setup();
  await add({ kind: "move", target: origin });
  await add({ kind: "move", target }, { when: "after", id: 1 }, 90);
  expect(room.ready()?.id).toBe(1);
  await run();
  expect(room.ready()?.id).toBe(2);
  await send({
    op: "job",
    action: "edit",
    id: 2,
    priority: 75,
    deadline: Date.now() - 1,
  });
  await run();
  expect(state().jobs[0]?.status).toBe("waiting");
  expect(room.ready()).toBeUndefined();
});
const design = {
  title: "sample",
  cells: [{ ...target, item: "dirt", stage: "base" }],
};
it("checks actual cells before completion even if dispatch claims success, then repairs after restart", async () => {
  const { room, store, send, add, state, run, blocks, world, agent } = setup();
  await send({ op: "save", design });
  await add({ kind: "build", version: 1 });
  await run();
  expect(state().jobs[0]?.status).toBe("working");
  blocks.set(key(target), "dirt");
  const restored = new ControlRoom(store, world, agent);
  expect(restored.ready()).toBeUndefined();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 501);
  const j = restored.ready();
  clock.mockRestore();
  if (!j) throw Error();
  const dispatch = vi.fn();
  await restored.run(j, view, dispatch, () => true);
  expect(dispatch).not.toHaveBeenCalled();
  expect(state().jobs[0]).toMatchObject({ matched: 1, status: "done" });
  expect(room.snapshot(-1).allocations).toHaveLength(1);
});
it("keeps a documented foundation but retires ordinary ground across reload and blast", async () => {
  const { store, send, add, state, run, blocks, world, agent } = setup();
  await send({ op: "save", design });
  await add({ kind: "build", version: 1 });
  blocks.set(key(target), "dirt");
  await run();
  expect(state().jobs[0]?.status).toBe("done");
  blocks.delete(key(target));
  const before = state();
  before.landmarks = { home: origin };
  const cells = [
    { position: target, item: "dirt" },
    { position: { ...target, x: 3 }, item: "dirt" },
    { position: { ...target, x: 4 }, item: "stone" },
    { position: { ...target, x: 5 }, item: "glass" },
  ];
  const at = Date.now();
  const dimension = "overworld";
  before.repairs = cells.map((cell) => ({
    ...cell,
    at,
    dimension,
    evidence: "blast",
  }));
  before.repairs.push({
    position: { ...target, x: 6 },
    item: "dirt",
    dimension,
    at,
    evidence: "yard",
  });
  store.writeRoom(before);
  const fresh = new ControlRoom(store, world, agent);
  const expected = [
    expect.objectContaining({ position: target, evidence: "design" }),
    expect.objectContaining({ item: "glass", evidence: "blast" }),
  ];
  expect(state().repairs).toEqual(expected);
  fresh.noteBlast({ center: target, cells, dimension, at });
  expect(state().repairs).toEqual(expected);
  store.writeRoom({ ...state(), repairs: [] });
  new ControlRoom(store, world, agent).noteBlast({
    center: target,
    cells,
    dimension,
    at,
  });
  expect(state().repairs).toEqual(expected);
});
it("stops only conflicted work, persists an approval and never grants it to a changed block", async () => {
  const { send, add, state, run, blocks } = setup();
  blocks.set(key(target), "stone");
  await send({ op: "save", design });
  await add({ kind: "build", version: 1 });
  await add({ kind: "move", target: origin }, { when: "now" }, 1);
  await run();
  const q = state().messages[0];
  expect(q?.approval).toContain("stone");
  await run();
  expect(state().jobs[0]?.status).toBe("done");
  await send({ op: "message", action: "accept", id: q?.id });
  blocks.set(key(target), "chest");
  await run();
  expect(state().messages[0]?.approval).toContain("chest");
  expect(state().jobs[1]?.status).toBe("waiting");
});
it("reserves limited stock once, validates dependencies and scopes policy to the dimension", async () => {
  const { send, room, add } = setup();
  const id = randomUUID();
  await send({ op: "save", design }, id);
  await send({ op: "save", design }, id);
  await add({ kind: "build", version: 1 });
  await add({ kind: "build", version: 1 }, { when: "after", id: 2 }, 10);
  expect(room.snapshot(-1).allocations.map((a) => a.reserved.dirt)).toEqual([
    1, 0,
  ]);
  await send({ op: "zone", zone: { kind: "protect", a: origin, b: target } });
  expect(room.permits({ kind: "dig", position: target }, "overworld")).toBe(
    false,
  );
  expect(room.permits({ kind: "dig", position: target }, "nether")).toBe(true);
  await expect(
    add({ kind: "move", target }, { when: "after", id: 50 }),
  ).rejects.toThrow();
  await expect(
    send({
      op: "save",
      design: { ...design, cells: [...design.cells, ...design.cells] },
    }),
  ).rejects.toThrow();
});
it("gates eligibility, makes recurrence explicit and holds manual operation behind stop", async () => {
  const { send, room, add, run, state, store } = setup();
  for (const schedule of [
    { when: "game", tick: 99 },
    { when: "at", time: Date.now() + 500000 },
    { when: "stock", item: "dirt", count: 8 },
    { when: "event", event: "rain" },
  ])
    await add({ kind: "move", target }, schedule);
  expect(room.ready()).toBeUndefined();
  for (const when of ["theme", "repeat"])
    await add({ kind: "move", target: origin }, { when, seconds: 20 });
  await run();
  await run();
  expect(room.ready()).toBeUndefined();
  await add({ kind: "move", target }, { when: "event", event: "away" }, 80);
  expect(room.ready()?.priority).toBe(80);
  const entries = state().jobs.sort(order);
  expect(entries[0]?.priority).toBe(80);
  await send({ op: "mode", mode: "pause", locks: [] });
  expect(room.ready()).toBeUndefined();
  await send({ op: "stop" });
  expect(store.snapshot().stopped).toBe(true);
  await expect(send({ op: "resume" })).rejects.toThrow();
});
it("requires opt-in, exact origin, bearer and JSON and rejects extra authority fields", async () => {
  const { room, operator } = setup();
  const token = randomUUID(),
    dispatch = vi.fn((data: unknown) => room.command(data, operator));
  const server = new DashboardHttpServer({
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    getSnapshot: () => {
      throw Error();
    },
    control: { read: () => ({}), send: dispatch },
  });
  await server.start();
  try {
    const root = `http://127.0.0.1:${server.address()?.port ?? 0}`;
    const post = async (
      origin: string,
      auth: string,
      command: unknown = { op: "seen" },
    ) =>
      (
        await fetch(root + "/api/control", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: origin,
            Authorization: "Bearer " + auth,
          },
          body: JSON.stringify({ request: randomUUID(), command }),
        })
      ).status;
    expect(await post(root, "invalid")).toBe(403);
    expect(await post("https://example.org", token)).toBe(403);
    expect(dispatch).not.toHaveBeenCalled();
    expect(await post(root, token, { op: "stop", actor: "owner" })).toBe(409);
    expect(await post(root, token)).toBe(200);
  } finally {
    await server.close();
  }
  expect(() =>
    loadConfig({
      DASHBOARD_CONTROL_ENABLED: "true",
      OWNER_USERNAME: "owner",
      MINECRAFT_USERNAME: "bot",
      OPENAI_API_KEY: "test-key",
      MINECRAFT_HOST: "localhost",
    }),
  ).toThrow(/control requires dashboard authentication/u);
});
it("validates dashboard effort before writing and forwards it only for consultations", async () => {
  const { send, agent, store, state } = setup();
  try {
    const post = {
      op: "post",
      topic: "general",
      text: "試験相談",
      thread: null,
      important: false,
      consult: true,
      version: null,
    };
    await expect(send({ ...post, effort: "invalid" })).rejects.toThrow();
    expect(state().messages).toHaveLength(0);
    await send({ ...post, consult: false, effort: "high" });
    expect(agent.consult).not.toHaveBeenCalled();
    agent.consult.mockResolvedValue({
      text: "試験結果",
      proposal: null,
      design: null,
      question: false,
    });
    await send({ ...post, effort: "xhigh" });
    expect(agent.consult.mock.calls[0]?.[2]).toBe("xhigh");
    await vi.waitFor(() => expect(state().messages[0]?.from).toBe("bot"));
  } finally {
    store.close();
  }
});

it("keeps proposals private and requires explicit approval before activating a version", async () => {
  const { send, agent, state, room, store } = setup();
  agent.consult.mockResolvedValue({
    text: "試験設計",
    question: true,
    proposal: null,
    design: {
      title: "案",
      parts: [
        {
          a: origin,
          b: { x: 2, y: 72, z: 2 },
          item: "stone",
          stage: "shell",
          hollow: true,
        },
        { a: origin, b: origin, item: "air", stage: "base", hollow: false },
      ],
    },
  });
  await send({
    op: "post",
    topic: "design",
    text: "試験",
    thread: null,
    important: false,
    consult: true,
    version: null,
  });
  await vi.waitFor(() => expect(state().versions.length).toBe(1));
  const suggestion = state().messages[0];
  expect(suggestion).toMatchObject({
    topic: "question",
    from: "bot",
    read: false,
  });
  expect(state().versions[0]?.design.cells).toHaveLength(25);
  const id = state().versions[0]?.id;
  await expect(send({ op: "discard", id })).rejects.toThrow();
  expect(room.ready()).toBeUndefined();
  expect(store.recentMessages()).toHaveLength(0);
  await send({ op: "message", id: suggestion?.id, action: "read" });
  expect(room.ready()).toBeUndefined();
  await send({ op: "message", id: suggestion?.id, action: "accept" });
  await send({ op: "message", id: suggestion?.id, action: "accept" });
  expect(state().jobs).toHaveLength(1);
  expect(room.ready()?.intent).toEqual(suggestion?.proposal);
  await expect(send({ op: "discard", id })).rejects.toThrow();
  await send({
    op: "job",
    id: room.ready()?.id,
    action: "cancel",
    priority: 50,
    deadline: null,
  });
  await send({ op: "discard", id });
  expect(state().versions).toHaveLength(0);
});
it("never releases a late suggestion after stop", async () => {
  const { send, agent, state } = setup();
  let finish: () => void = () => {
    throw Error();
  };
  agent.consult.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => {
          resolve({
            text: "test",
            question: false,
            design: null,
            proposal: { kind: "move", target },
          });
        };
      }),
  );
  await send({
    op: "post",
    topic: "mission",
    thread: null,
    text: "test",
    consult: true,
    important: true,
    version: null,
  });
  await send({ op: "stop" });
  finish();
  await Promise.resolve();
  expect(state().messages).toHaveLength(1);
  expect(state().jobs).toHaveLength(0);
});
const postRequest = (
  text: string,
  thread: number | null = null,
  consult = true,
) => ({
  op: "post",
  text,
  consult,
  thread,
  topic: "general",
  version: null,
  important: false,
});
const fieldRequest = {
  kind: "farm",
  crop: "wheat",
  count: 1,
  finish: "mature",
  target: null,
  store: false,
} as const;
const answer = {
  text: "場所を任せますか",
  question: true,
  proposal: fieldRequest,
  design: null,
};
it("inspects the actual room and journal writers without combining channels", async () => {
  const dir = mkdtempSync(join(tmpdir(), "conversation-test-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "history.sqlite");
  const { send, state, room, agent, operator, store } = setup(path);
  const start = new Date().toISOString();
  agent.consult.mockResolvedValue({
    ...answer,
    question: false,
    proposal: null,
  });
  await send(postRequest("記録用", null, false));
  await send(postRequest("畑の条件を教えて"));
  await vi.waitFor(() => expect(state().messages[0]?.from).toBe("bot"));
  expect(store.recentMessages()).toHaveLength(0);
  await room.gameRequest("畑の条件を教えて", operator);
  store.recordMessage("owner", "畑の条件を教えて");
  store.recordMessage("companion", answer.text);
  const output = execFileSync(
    "python3",
    [
      "scripts/conversation_monitor.py",
      path,
      start,
      new Date(Date.now() + 1000).toISOString(),
    ],
    { encoding: "utf8" },
  );
  const report = JSON.parse(output) as {
    room: { counts: Record<string, unknown> };
  };
  // Every channel the product can write must have a round-trip example.
  const channels = roomSchema.shape.messages
    .unwrap()
    .element.shape.channel.unwrap().options;
  for (const channel of channels)
    expect(report.room.counts).toHaveProperty(channel);
  expect(report).toMatchObject({
    room: {
      status: "ok",
      counts: {
        dashboard: { owner: 1, bot: 1 },
        note: { owner: 1 },
        game: { owner: 1, bot: 1 },
      },
    },
    journal: { status: "ok", counts: { message: { owner: 1, companion: 1 } } },
  });
  expect(output).not.toContain(answer.text);
});
const direction = {
  id: null,
  other: null,
  schedule: null,
  title: null,
  priority: null,
  action: "start" as const,
};
it("keeps a targeted mission question across long replies and rejects unrelated construction", async () => {
  const { store, world, agent, add, state, operator } = setup();
  await add({ kind: "equip", item: "iron_helmet", slot: "head" });
  const data = state();
  const job = data.jobs[0];
  if (!job) throw Error();
  job.status = "waiting";
  job.phase = "指定の防具がありません";
  const root = ++data.seq;
  data.messages.unshift({
    id: root,
    job: job.id,
    topic: "question",
    text: job.phase,
    at: Date.now(),
    from: "system",
    thread: null,
    important: true,
    read: false,
    resolved: false,
    approval: null,
    proposal: null,
    proposalDimension: null,
    version: null,
  });
  const base = data.messages[0];
  if (!base) throw Error();
  for (let n = 0; n < 14; n++)
    data.messages.unshift({
      ...base,
      id: ++data.seq,
      thread: root,
      job: null,
      from: "bot",
      text: "補足" + String(n),
    });
  data.messages.unshift({ ...base, id: ++data.seq, text: "対象外" });
  store.writeRoom(data);
  const room = new ControlRoom(store, world, agent);
  agent.consult.mockResolvedValueOnce({
    ...answer,
    proposal: null,
    question: false,
    decision: direction,
    design: {
      title: "試験",
      parts: [
        { a: origin, b: origin, item: "stone", stage: "base", hollow: false },
      ],
    },
  });
  await room.command(
    {
      command: postRequest("材料は何が必要", root),
      request: randomUUID(),
      dimension: "overworld",
    },
    operator,
  );
  await vi.waitFor(() => expect(state().messages[0]?.from).toBe("bot"));
  const input = agent.consult.mock.calls[0]?.[0] as {
    thread: { id: number }[];
  };
  expect(input.thread).toHaveLength(12);
  expect(input.thread[0]).toMatchObject({
    id: root,
    from: "system",
    job: job.id,
  });
  expect(input.thread.some((x) => x.id === data.seq)).toBe(false);
  expect(input).toMatchObject({
    replyTo: {
      id: root,
      job: { id: job.id, intent: job.intent, status: "waiting" },
    },
  });
  expect(state().versions).toHaveLength(0);
  expect(state().jobs).toEqual(data.jobs);
  expect(state().messages.find((m) => m.id === root)?.resolved).toBe(false);
  await room.command(
    {
      command: postRequest("クラフトしてください", root),
      request: randomUUID(),
      dimension: "overworld",
    },
    operator,
  );
  await vi.waitFor(() => expect(state().jobs).toHaveLength(2));
  expect(room.ready()).toMatchObject({
    parent: job.id,
    intent: { kind: "supply", item: "iron_helmet", count: 1 },
  });
  expect(state().messages.find((m) => m.id === root)?.resolved).toBe(true);
  expect(state().jobs.find((x) => x.id === job.id)?.approved).toEqual([]);
});
it("preserves dialogue turns, supersedes a clarification and starts once, ignoring notes and private channels", async () => {
  const { send, state, room, agent, operator } = setup();
  await send(postRequest("記録用の覚え書き", null, false));
  agent.consult.mockResolvedValueOnce(answer).mockResolvedValueOnce({
    ...answer,
    text: "広さも任せますか",
    proposal: { ...fieldRequest, count: 2 },
  });
  await send(postRequest("農地の相談をしたい"));
  await vi.waitFor(() => expect(state().messages[0]?.draft).toBe(true));
  const thread = state().messages[0]?.thread;
  await send(postRequest("二株に変更", thread));
  await vi.waitFor(() =>
    expect(state().messages[0]?.text).toBe("広さも任せますか"),
  );
  expect(agent.consult.mock.calls[1]?.[0]).toMatchObject({
    thread: [{ from: "owner" }, { from: "bot", text: answer.text }],
  });
  expect(state().jobs).toHaveLength(0);
  await send(postRequest("今すぐ進めて"));
  await send(postRequest("そのまま進めて"));
  expect(state().jobs).toHaveLength(1);
  expect(room.ready()?.intent).toEqual({ ...fieldRequest, count: 2 });
  expect(state().messages.filter((m) => m.draft && !m.resolved)).toHaveLength(
    0,
  );
  agent.consult.mockResolvedValueOnce({
    ...answer,
    question: false,
    text: "説明します",
    proposal: null,
  });
  await room.gameRequest("畑の条件を教えて", operator);
  expect(agent.consult.mock.calls.at(-1)?.[0]).toMatchObject({
    thread: [],
    memories: [],
    pending: [],
    relationship: "",
  });
});
it("does not dispatch a question, an abandoned proposal, a stopped command or a stale decision", async () => {
  const { send, room, state, agent, operator } = setup();
  agent.consult.mockResolvedValueOnce({
    ...answer,
    question: false,
    decision: direction,
  });
  await send(postRequest("小麦を育てることはできますか？"));
  await vi.waitFor(() => expect(state().messages[0]?.from).toBe("bot"));
  expect(room.ready()).toBeUndefined();
  const id = state().messages[0]?.id;
  await send(postRequest("#" + String(id) + "を却下"));
  await send(postRequest("#" + String(id) + "を承認"));
  expect(state().jobs).toHaveLength(0);
  await send({ op: "stop" });
  await room.gameRequest("畑を作って", operator);
  await expect(send(postRequest("小麦を育てて"))).rejects.toThrow();
  expect(state().jobs).toHaveLength(0);
});
it("uses one plan for local tasks and structured chat edits, and keeps superseded work out of the queue", async () => {
  const { send, state, agent, room, operator, store, world } = setup();
  await room.gameRequest("ベッドを作って", operator);
  const id = room.ready()?.id;
  if (!id) throw Error();
  expect(room.ready()?.intent.kind).toBe("supply");
  agent.consult.mockResolvedValueOnce({
    ...answer,
    question: false,
    decision: { ...direction, action: "replace", id },
  });
  await send(postRequest("対象を小麦栽培に訂正"));
  await vi.waitFor(() => expect(room.ready()?.intent).toEqual(fieldRequest));
  await room.gameRequest("小麦を育てて", operator);
  expect(state().jobs).toHaveLength(1);
  await room.gameRequest("#" + String(id) + "を保留", operator);
  expect(room.ready()).toBeUndefined();
  await send(postRequest("#" + String(id) + "を再開"));
  const restored = new ControlRoom(store, world, agent);
  expect(restored.ready()?.intent.kind).toBe("farm");
  await restored.gameRequest("#" + String(id) + "を中止", operator);
  expect(restored.ready()).toBeUndefined();
  expect(state().jobs[0]?.status).toBe("cancelled");
});
it("shares ordering, dependencies, insertion and split, rejects cycles atomically and resumes the original cursor", async () => {
  const { send, state, add, room, operator, run } = setup();
  await add({ kind: "patrol", route: [origin, target] });
  await run();
  expect(room.ready()?.cursor).toBe(1);
  await add({ kind: "move", target: origin });
  await add({ kind: "look", target });
  await send({ op: "arrange", action: "before", id: 3, other: 1 });
  expect(room.ready()?.id).toBe(3);
  await room.gameRequest("#2を#1の途中に挿入", operator);
  expect(state().jobs.find((j) => j.id === 2)?.parent).toBe(1);
  await send({ op: "arrange", action: "after", id: 3, other: 1 });
  const before = state();
  await expect(
    send({ op: "arrange", action: "after", id: 2, other: 1 }),
  ).rejects.toThrow();
  await expect(
    send({ op: "arrange", action: "insert", id: 3, other: 2 }),
  ).rejects.toThrow();
  expect(state()).toEqual(before);
  await room.gameRequest("#2を分割", operator);
  expect(state().jobs.find((j) => j.id === 2)?.parent).toBeUndefined();
  await send({ op: "arrange", action: "insert", id: 2, other: 1 });
  await room.gameRequest("#1を保留", operator);
  expect(room.ready()).toBeUndefined();
  await room.gameRequest("#1を再開", operator);
  expect(room.ready()?.id).toBe(2);
  await run();
  expect(room.ready()).toMatchObject({ id: 1, cursor: 1 });
  await room.gameRequest("#3を最優先", operator);
  expect(room.ready()?.id).toBe(1);
  expect(state().changes.length).toBeGreaterThan(5);
});
it("accepts an explicit numbered question once and never reuses consent after a world change", async () => {
  const { send, room, state, add, blocks, run } = setup();
  blocks.set(key(target), "stone");
  await send({ op: "save", design });
  await add({ kind: "build", version: 1 });
  await run();
  const id = state().messages[0]?.id;
  await send(postRequest("#" + String(id) + "を承認"));
  expect(room.ready()?.approved).toHaveLength(1);
  blocks.set(key(target), "chest");
  await run();
  await send(postRequest("#" + String(id) + "を承認"));
  expect(room.ready()).toBeUndefined();
  expect(state().jobs[0]?.approved).toHaveLength(1);
});
it("collects dropped bones, crafts, equips and applies meal only until the observed plant matures", async () => {
  const { world, store, agent, add, blocks } = setup();
  const plot = { ...target, y: 69 };
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  await add({ ...fieldRequest, target: plot });
  let age = 2;
  const stock: Record<string, number> = {};
  const farm = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      cropAge: () => age,
      recipe: () => ({
        input: { bone: 1 },
        count: 3,
        missing: stock.bone ? 0 : 1,
        table: false,
      }),
    },
    agent,
  );
  const job = farm.ready();
  if (!job) throw Error();
  let held = false;
  const ops: string[] = [];
  const drop = {
    id: 33,
    position: { ...target, dimension: "overworld" },
    distance: 2,
    droppedItem: { name: "bone", count: 1 },
  };
  const run = async () => {
    job.next = 0;
    const v = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: { entities: [drop] },
      },
      self: {
        ...view.self,
        equipment: { hand: held ? { name: "bone_meal" } : null },
      },
    } as unknown as PlayerBodyObservation;
    await farm.run(
      job,
      v,
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "collect_item") stock.bone = 1;
        if (op.kind === "craft") {
          stock.bone = 0;
          stock.bone_meal = 3;
        }
        if (op.kind === "equip") held = true;
        if (op.kind === "use") {
          expect(op.target).toEqual({ kind: "block", position: target });
          age = 7;
        }
        return v;
      },
      () => true,
    );
  };
  for (let i = 0; i < 4; i++) await run();
  expect(job.status).not.toBe("done");
  await run();
  expect(job.status).toBe("done");
  expect(ops).toEqual(["collect_item", "craft", "equip", "use"]);
});

it("works backwards from tool and food recipes, protects reservations and yields to new owner work", async () => {
  const { world, store, agent, blocks, add } = setup();
  const plot = { ...origin, x: 3 };
  const ctx = world.context();
  const stock: Record<string, number> = { birch_log: 1 };
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const w = {
    ...world,
    context: () => ({ ...ctx, stock }),
    recipe: survey.recipe.bind(survey),
    trees: () => [plot],
  };
  const room = new ControlRoom(store, w, agent);
  const next = () => room.provision(view, () => false);
  blocks.set(key(target), "crafting_table");
  const starter = next();
  expect(starter?.trace?.route).toContain("wooden_sword");
  expect(starter?.trace?.route.at(-1)).toMatch(/_planks$/);
  expect(starter?.op).toMatchObject({
    kind: "craft",
    item: "birch_planks",
    count: 4,
  });
  delete stock.birch_log;
  stock.birch_planks = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stick" });
  stock.birch_planks = 2;
  stock.stick = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "wooden_sword" });
  stock.wheat = 3;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "bread" });
  await add(
    { kind: "supply", item: "wheat", count: 3 },
    { when: "at", time: Date.now() + 100000 },
  );
  const reserved = new ControlRoom(store, w, agent);
  expect(reserved.provision(view, () => false)?.op).toMatchObject({
    kind: "craft",
    item: "wooden_sword",
  });
  delete stock.birch_planks;
  delete stock.stick;
  delete stock.wheat;
  blocks.set(key(plot), "spruce_log");
  blocks.set(key({ ...plot, y: 69 }), "grass_block");
  blocks.set(key({ ...plot, y: 71 }), "spruce_log");
  blocks.set(key({ ...plot, y: 72 }), "spruce_leaves");
  const pending = next();
  if (!pending) throw Error();
  expect(pending.op).toMatchObject({ kind: "dig", position: plot });
  await room.command(
    {
      command: {
        op: "add",
        plan: {
          title: "move",
          goal: "",
          priority: 50,
          schedule: { when: "now" },
          deadline: null,
          intent: { kind: "move", target },
        },
        urgent: true,
      },
      request: randomUUID(),
      dimension: ctx.dimension,
    },
    {
      interrupted: vi.fn(),
      stop: async () => false,
      resume: async () => false,
      stopped: () => false,
    },
  );
  const exec = vi.fn();
  await room.supply(pending, exec, () => true);
  expect(exec).not.toHaveBeenCalled();
  expect(next()).toBeUndefined();
  expect(agent.consult).not.toHaveBeenCalled();
});

it("rests in the safer room without a queued job and verifies sleep once per day", async () => {
  const { world, store, agent } = setup();
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x: 0.5, z: 0.5 },
      tick: 14500,
    }),
    beds: () =>
      [origin, target].map((head) => ({
        head,
        foot: head,
        indoor: head === target,
        occupied: false,
        unsafe: false,
      })),
  };
  const room = new ControlRoom(store, w, agent);
  const pending = room.provision(view, () => false);
  if (!pending) throw Error();
  expect(pending.op).toEqual({ kind: "sleep", position: target });
  await room.supply(
    pending,
    async () => ({ ...view, self: { ...view.self, sleeping: true } }),
    () => true,
  );
  expect(
    new ControlRoom(store, w, agent).provision(view, () => false),
  ).toBeUndefined();
  expect(agent.consult).not.toHaveBeenCalled();
});
it("weighs value, duplicate gear, distance, health and a repeated loss before returning", async () => {
  const { world, store, agent } = setup();
  const drops = ["wooden_pickaxe", "iron_pickaxe", "diamond_sword"].map(
    (name, id) => ({
      id,
      distance: 20,
      position: { ...origin, dimension: "overworld" },
      droppedItem: { name, count: 1 },
    }),
  );
  const nearby = {
    ...view,
    perception: { ...view.perception, nearbyDroppedItems: { entities: drops } },
  } as unknown as PlayerBodyObservation;
  let clear = true,
    health = 20;
  const stock: Record<string, number> = {};
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x: 20 },
      health,
      stock,
    }),
    safeApproach: () => clear,
  };
  const record = () => new ControlRoom(store, world, agent).life("死亡", true);
  record();
  const age = () => {
    const state = roomSchema.parse(store.readRoom());
    for (const loss of state.losses) loss.at -= 10000;
    store.writeRoom(state);
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(nearby, () => false);
  expect(next()?.op?.kind).toBe("collect_item");
  age();
  expect(next()?.op).toEqual({ kind: "collect_item", entityId: 2 });
  drops.pop();
  clear = false;
  expect(next()?.op).toEqual({ kind: "collect_item", entityId: 1 });
  clear = true;
  health = 6;
  expect(next()?.op).toEqual({ kind: "collect_item", entityId: 1 });
  health = 20;
  stock.iron_pickaxe = 1;
  expect(next()).toBeUndefined();
  delete stock.iron_pickaxe;
  const room = new ControlRoom(store, w, agent);
  const a = room.provision(nearby, () => false);
  expect(a?.op).toEqual({ kind: "collect_item", entityId: 1 });
  if (!a) throw Error();
  await room.supply(
    a,
    async () => null,
    () => true,
  );
  expect(room.provision(nearby, () => false)).toBeUndefined();
  record();
  age();
  expect(next()?.op).toEqual({ kind: "collect_item", entityId: 1 });
});
it("keeps iron as the floor for tools and armor; preserves stronger gear and never duplicates starter tools", () => {
  const { world, store, agent, blocks } = setup();
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  blocks.set(key(target), "crafting_table");
  let stock: Record<string, number> = {
    stick: 64,
    iron_ingot: 36,
    wooden_pickaxe: 1,
    stone_pickaxe: 1,
    golden_pickaxe: 1,
    copper_pickaxe: 1,
    wooden_sword: 1,
    copper_helmet: 1,
    diamond_boots: 1,
    netherite_shovel: 1,
  };
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false)?.op;
  for (const item of [
    "iron_sword",
    "shield",
    "iron_chestplate",
    "iron_leggings",
    "iron_helmet",
    "iron_pickaxe",
    "iron_axe",
    "iron_hoe",
  ]) {
    if (item === "shield") {
      stock.shield = 1;
      continue;
    }
    const op = new ControlRoom(store, w, agent).provision(
      {
        ...view,
        self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
      } as unknown as PlayerBodyObservation,
      () => false,
    )?.op;
    expect(op).toMatchObject({ kind: "craft", item });
    stock[item] = 1;
  }
  stock = {
    copper_ingot: 99,
    gold_ingot: 99,
    oak_planks: 64,
    stick: 64,
    wooden_sword: 1,
    wooden_pickaxe: 1,
    stone_axe: 1,
    wooden_shovel: 1,
    stone_hoe: 1,
  };
  expect(next()).toBeUndefined();
  stock.iron_ingot = 2;
  expect(next()).toBeUndefined();
  stock.iron_ingot = 3;
  expect(next()).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
});
it("leaves an occupied furnace untouched and checks a prior batch before withdrawing", async () => {
  const { world, store, agent, blocks } = setup();
  blocks.set(key(target), "furnace");
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock: { raw_iron: 24, coal: 1 } }),
    ironSites: () => [target],
  };
  const room = new ControlRoom(store, w, agent);
  const pending = room.provision(view, () => false);
  if (!pending) throw Error();
  expect(pending.trace?.iron?.map((x) => x.item)).toContain("iron_pickaxe");
  expect(pending.trace?.route).toEqual(["鉄の確保", "製錬"]);
  const kinds: string[] = [];
  await room.supply(
    pending,
    async (op) => {
      kinds.push(op.kind);
      return {
        ...view,
        window:
          op.kind === "open_window"
            ? {
                type: "minecraft:furnace",
                inventoryStart: 3,
                selectedItem: null,
                slots: [null, null, { name: "iron_ingot", count: 2 }],
              }
            : null,
      } as unknown as PlayerBodyObservation;
    },
    () => true,
  );
  expect(kinds).toEqual(["open_window", "window_close"]);
  expect(roomSchema.parse(store.readRoom()).smelting).toBeUndefined();
});
it("bounds a resource search in any weather, evaluates each approach and returns to known storage", () => {
  const { world } = setup();
  const w = {
    ...world,
    block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
    safeApproach: (p: Point) => p.x <= 0,
  };
  const c = world.context();
  const trip = new Prospect();
  const next = () => trip.plan(w, c, origin, () => false);
  expect(trip.plan(w, c, undefined, () => false)).toBeUndefined();
  expect(trip.plan(w, c, origin, () => true)).toBeUndefined();
  expect(
    trip.plan(w, { ...c, tick: 14000, rain: true }, origin, () => false),
  ).toEqual(next());
  for (let i = 0; i < 3; i++) {
    const a = next();
    if (!a) throw Error("expected a bounded trip");
    expect(a.returning).toBe(false);
    expect(a.survey.x).toBeLessThanOrEqual(0);
    expect(next()?.survey).toEqual(a.survey);
    trip.recordResult(a, true);
    c.position = a.survey;
  }
  const home = next();
  if (!home) throw Error();
  expect(home.survey).toEqual(origin);
  expect(home.returning).toBe(true);
  trip.recordResult(home, true);
  expect(next()).toBeUndefined();
});
it("separates failed survey attempts from retained arrivals, even when a stale result is returned", async () => {
  const { world, store, agent } = setup();
  const c = world.context();
  const w = {
    ...world,
    context: () => c,
    block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
    safeApproach: () => true,
  };
  const trip = new Prospect();
  const first = trip.plan(w, c, origin, () => false);
  if (!first) throw Error();
  const room = new ControlRoom(store, w, agent);
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).prospect).toEqual([]);
  await room.supply(
    first,
    async () => view,
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).prospect).toEqual([]);
  c.position = {
    ...first.survey,
    x: first.survey.x - 1,
    z: first.survey.z - 1,
  };
  await room.supply(
    first,
    async () => view,
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).prospect).toEqual([first.survey]);
});

it("requires a connected alternative after a miss and caps even an empty trip", () => {
  const { world } = setup();
  const c = world.context();
  const w = {
    ...world,
    block: (p: Point) =>
      p.y === 69 ? (p.x === -3 ? "water" : "grass_block") : "air",
    safeApproach: () => true,
  };
  const recent: Point[] = [];
  const trip = new Prospect();
  const next = () => trip.plan(w, c, origin, () => false, recent);
  const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
  try {
    for (let i = 0; i < 3; i++) {
      const leg = next();
      if (!leg || leg.returning) throw Error();
      expect(leg.survey.x).toBeGreaterThan(-3);
      trip.recordResult(leg, false, recent);
    }
    expect(next()).toBeUndefined();
    expect(recent).toEqual([]);
    clock.mockReturnValue(69000);
    expect(next()).toBeUndefined();
    clock.mockReturnValue(70001);
    c.tick = 13000;
    expect(next()).toBeDefined();
    c.tick = 3000;
    expect(next()).toBeDefined();
  } finally {
    clock.mockRestore();
  }
});

it.each(["preview", "selection"] as const)(
  "chooses indoor supplies during a pursuit and releases the same trip afterwards (%s)",
  (stage) => {
    const { world, store, agent } = setup();
    const outside = { ...origin, x: 14 };
    let food = 20;
    const w = {
      ...world,
      context: () => ({ ...world.context(), food }),
      ripeBerries: () => [outside, target],
    };
    const next = (indoors?: (p: Point) => boolean) =>
      new ControlRoom(store, w, agent).provision(
        view,
        () => false,
        stage,
        indoors,
      )?.op;
    expect(next(() => false)).toMatchObject({
      kind: "use",
      target: { position: target },
    });
    expect(next(() => true)).toMatchObject({
      kind: "move_to",
      position: { x: 14.5 },
    });
    expect(next()).toMatchObject({ kind: "move_to", position: { x: 14.5 } });
    food = 8;
    expect(next(() => false)).toMatchObject({
      kind: "move_to",
      position: { x: 14.5 },
    });
  },
);

it("uses ripe food without destroying its source despite recent danger", () => {
  const { world, store, agent } = setup();
  const w = { ...world, ripeBerries: () => [target] };
  expect(
    new ControlRoom(store, w, agent).provision(view, () => false)?.op,
  ).toEqual({ kind: "use", target: { kind: "block", position: target } });
  expect(
    new ControlRoom(store, w, agent).provision(view, () => true),
  ).toHaveProperty("op.kind", "use");
});

it("does not treat an isolated structural log, protected chest or locked equipment as available", async () => {
  const { world, store, agent, blocks, send } = setup();
  blocks.set(key(origin), "chest");
  blocks.set(key(target), "spruce_log");
  blocks.set(key({ ...target, y: 69 }), "dirt");
  await send({ op: "zone", zone: { kind: "protect", a: origin, b: origin } });
  const w = {
    ...world,
    trees: () => [target],
    baseChests: () => [origin],
    context: () => ({ ...world.context(), stock: { shield: 1 } }),
  };
  const s = roomSchema.parse(store.readRoom());
  s.locks = ["equip"];
  store.writeRoom(s);
  const room = new ControlRoom(store, w, agent);
  expect(room.provision(view, () => false)).toBeUndefined();
  s.mode = "manual";
  s.locks = [];
  store.writeRoom(s);
  expect(
    new ControlRoom(store, w, agent).provision(view, () => false),
  ).toBeUndefined();
});

it("keeps growth pending across restarts, releases the body, verifies actual age and respects protected plots", async () => {
  const { world, store, add, agent, blocks, room, run } = setup();
  const plot = { ...target, y: 69 };
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  await add({ ...fieldRequest, target: plot });
  await run();
  expect(room.ready()).toBeUndefined();
  const saved = roomSchema.parse(store.readRoom());
  const first = saved.jobs[0];
  if (!first) throw Error();
  expect(first.field?.sown).toEqual([0]);
  first.next = 0;
  store.writeRoom(saved);
  let age = 6;
  const restored = new ControlRoom(
    store,
    { ...world, cropAge: () => age },
    agent,
  );
  const j = restored.ready();
  if (!j) throw Error();
  const exec = vi.fn();
  await restored.run(j, view, exec, () => true);
  expect(j.status).toBe("queued");
  expect(restored.progress()?.phase).toContain("生育段階 6 / 7");
  age = 7;
  j.next = 0;
  await restored.run(j, view, exec, () => true);
  expect(j.status).toBe("done");
  expect(j.field?.ageSum).toBe(7);
  expect(roomSchema.parse(store.readRoom()).jobs[0]?.field?.ageSum).toBe(7);
  expect(exec).not.toHaveBeenCalled();
  const s = setup();
  s.blocks.set(key(plot), "dirt");
  await s.send({ op: "zone", zone: { kind: "protect", a: plot, b: plot } });
  await s.add({ ...fieldRequest, target: plot });
  await s.run();
  expect(s.state().jobs[0]?.status).toBe("waiting");
});
it("reports the growing task ahead of older unanswered high-priority controls", async () => {
  const { world, store, agent, add, blocks, operator } = setup();
  const plot = { ...target, y: 69 };
  const ctx = world.context();
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  await add({ kind: "move", target }, { when: "now" }, 100);
  await add({ ...fieldRequest, target: plot });
  const db = roomSchema.parse(store.readRoom());
  const past = db.jobs[1];
  if (!past) throw Error();
  past.intent = { kind: "control", key: "forward" };
  past.status = "waiting";
  store.writeRoom(db);
  const active = new ControlRoom(
    store,
    { ...world, context: () => ctx, cropAge: () => 3 },
    agent,
  );
  const j = active.ready();
  if (!j) throw Error();
  await active.run(j, view, vi.fn(), () => true);
  expect(active.progress()?.id).toBe(j.id);
  expect(await active.gameRequest("作業状況", operator)).toContain(
    "生育段階 3 / 7",
  );
  expect(await active.gameRequest("そのまま進めて", operator)).toContain(
    "#" + String(j.id),
  );
});
it("checks base storage for fertilizer, limits the withdrawal and keeps growing after a failed use", async () => {
  const { world, store, agent, add, blocks } = setup();
  const plot = { ...target, y: 69 };
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  blocks.set(key(origin), "chest");
  await add({ ...fieldRequest, target: plot });
  let held = 0,
    inChest = 8;
  const room = new ControlRoom(
    store,
    {
      ...world,
      cropAge: () => 2,
      baseChests: () => [origin],
      context: () => ({ ...world.context(), stock: { bone_meal: held } }),
    },
    agent,
  );
  const j = room.ready();
  if (!j) throw Error();
  let hand = false;
  const ops: string[] = [];
  const observation = (open: boolean) =>
    ({
      ...view,
      self: {
        ...view.self,
        equipment: { hand: hand ? { name: "bone_meal" } : null },
      },
      window: open
        ? {
            type: "chest",
            inventoryStart: 27,
            inventoryEnd: 63,
            id: 1,
            slots: [
              { name: "bone_meal", count: inChest },
              ...Array<null>(62).fill(null),
            ],
          }
        : null,
    }) as unknown as PlayerBodyObservation;
  for (let i = 0; i < 4; i++) {
    j.next = 0;
    await room.run(
      j,
      observation(false),
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "window_transfer") {
          held += op.count;
          inChest -= op.count;
        }
        if (op.kind === "equip") hand = true;
        if (op.kind === "use") return null;
        return observation(
          op.kind === "open_window" || op.kind === "window_transfer",
        );
      },
      () => true,
    );
  }
  expect(ops).toEqual([
    "open_window",
    "window_close",
    "open_window",
    "window_transfer",
    "window_close",
    "equip",
    "use",
  ]);
  expect(inChest).toBe(5);
  expect(j.phase).toContain("自然成長");
  expect(j.status).toBe("queued");
  expect(j.tries).toBe(0);
});
it("requires container-side stock evidence, closes the window and does not deposit twice", async () => {
  const { world, store, add, agent, blocks, send } = setup();
  const plot = { ...target, y: 69 };
  await send({ op: "zone", zone: { kind: "supply", a: origin, b: origin } });
  await add({ ...fieldRequest, target: plot, finish: "harvest", store: true });
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  blocks.set(key(origin), "chest");
  let wheat = 0;
  const active = new ControlRoom(
    store,
    {
      ...world,
      cropAge: () => 7,
      context: () => ({ ...world.context(), stock: { wheat } }),
    },
    agent,
  );
  const j = active.ready();
  if (!j) throw Error();
  const operations: string[] = [];
  const execute: Parameters<ControlRoom["run"]>[2] = async (op) => {
    operations.push(op.kind);
    if (op.kind === "dig") {
      blocks.set(key(target), "air");
      wheat++;
    }
    if (op.kind === "window_transfer") wheat--;
    return {
      ...view,
      window: {
        id: 1,
        type: "minecraft:generic_9x3",
        inventoryStart: 27,
        inventoryEnd: 63,
        selectedItem: null,
        slots: Array.from({ length: 63 }, (_, i) =>
          i === 0 && !wheat ? { name: "wheat", count: 1 } : null,
        ),
      },
    } as unknown as PlayerBodyObservation;
  };
  for (let i = 0; i < 3; i++) await active.run(j, view, execute, () => true);
  expect(j.status).toBe("done");
  expect(operations).toEqual([
    "dig",
    "open_window",
    "window_transfer",
    "window_close",
  ]);
  expect(j.field?.deposited).toBe(1);
  const snapshot = roomSchema.parse(store.readRoom()).storageMemory?.[0];
  expect(snapshot?.stock).toEqual({ wheat: 1 });
  expect(snapshot?.space).toMatchObject({
    bread: 26 * 64,
    torch: 26 * 64,
    stick: 26 * 64,
    charcoal: 26 * 64,
    coal: 26 * 64,
  });
});
it("retries a missed fourth log after walking under a birch", async () => {
  const { world, blocks, agent, store } = setup();
  const root = { ...origin, x: 3 };
  const at = (n: number) => ({ ...root, y: root.y + n });
  blocks.set(key(at(-1)), "grass_block");
  for (let i = 0; i < 6; i++) blocks.set(key(at(i)), "birch_log");
  blocks.set(key(at(6)), "birch_leaves");
  let position = origin,
    cut = 0,
    miss = false;
  const w = {
    ...world,
    trees: () => [root],
    context: () => ({ ...world.context(), position }),
    visibleFloor: (p: Point) => p.y === root.y + cut + 1,
  };
  const room = new ControlRoom(store, w, agent);
  const first = timberStep(w, w.context(), "tree", () => true);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (let i = 0; i < 8; i++) {
      const a = i ? room.provision(view, () => false) : first;
      if (!a?.op) throw Error("tree abandoned");
      await room.supply(
        a,
        async (op) => {
          if (op.kind === "move_to") {
            position = op.position;
            return view;
          }
          if (op.kind !== "dig") throw Error("tree abandoned");
          expect(op.position).toEqual(at(cut));
          if (cut === 3 && !miss) {
            miss = true;
            return null;
          }
          if (miss) expect(Math.floor(position.x)).toBe(root.x);
          blocks.delete(key(op.position));
          cut++;
          return view;
        },
        () => true,
      );
      vi.setSystemTime(Date.now() + 600);
    }
    expect(cut).toBe(6);
  } finally {
    vi.useRealTimers();
  }
});
it.each([5, 7, 9])(
  "finishes a %i-log tree and branch before leaving, without a torch order",
  async (height) => {
    const { world, blocks, agent, store } = setup();
    const root = { ...origin, x: 3 };
    const put = (dx: number, dy: number, item: string, z = 0) =>
      blocks.set(key({ x: root.x + dx, y: root.y + dy, z }), item);
    for (const x of [0, 2]) {
      put(x, -1, "grass_block");
      for (let y = 0; y < height; y++) put(x, y, "oak_log");
      put(x, height, "oak_leaves");
    }
    put(1, height - 1, "oak_log");
    put(1, height, "oak_leaves");
    put(0, 3, "oak_log", 1);
    put(0, 4, "oak_leaves", 1);
    put(0, 3, "oak_planks", 2);
    put(1, -1, "dirt");
    let position = origin;
    const stock = { dirt: 8, oak_log: 0 };
    const w = {
      ...world,
      trees: () => [root],
      context: () => ({ ...world.context(), position, stock }),
      visibleFloor: (p: Point) => world.block({ ...p, y: p.y - 1 }) !== "air",
    };
    const room = new ControlRoom(store, w, agent);
    const first = timberStep(w, w.context(), "tree", () => true);
    if (!first) throw Error();
    const cuts: Point[] = [];
    for (let i = 0; i < 40; i++) {
      const action = i ? room.provision(view, () => false) : first;
      if (!action?.op || (!action.harvest && i && action.op.kind !== "move_to"))
        break;
      await room.supply(
        action,
        async (op, _, expected, confirm) => {
          if (op.kind === "dig") {
            expect(world.block(op.position)).toBe(expected);
            expect(confirm).toBeDefined();
            if (expected === "oak_log") {
              cuts.push(op.position);
              stock.oak_log++;
            }
            blocks.delete(key(op.position));
            if (
              position.y === op.position.y + 1 &&
              Math.floor(position.x) === op.position.x
            )
              position = { ...position, y: position.y - 1 };
          } else if (op.kind === "move_to") {
            position = op.position;
          } else if (op.kind === "place") {
            blocks.set(key(op.position), op.item);
            stock.dirt--;
          }
          return view;
        },
        () => true,
      );
      if (cuts.length === height + 1) break;
    }
    expect(cuts).toHaveLength(height + 1);
    expect(cuts.every((p) => p.x < 5 && p.z === 0)).toBe(true);
    expect(
      Array.from(blocks.values()).filter((n) => n === "oak_log"),
    ).toHaveLength(height + 1);
    expect(
      Array.from(blocks.values()).filter((n) => n === "dirt"),
    ).toHaveLength(1);
    if (height >= 7) expect(cuts.at(-1)).toEqual(root);
  },
);
it("makes hoe materials from available tree species instead of demanding the first recipe", async () => {
  const { store, agent, add, world, blocks } = setup();
  const plot = { ...target, y: 69 };
  blocks.set(key(plot), "dirt");
  blocks.set(key(origin), "birch_log");
  blocks.set(key({ ...origin, y: 69 }), "dirt");
  blocks.set(key({ ...origin, y: 71 }), "birch_log");
  blocks.set(key({ ...origin, y: 72 }), "birch_leaves");
  const stock: Record<string, number> = { wheat_seeds: 1 };
  const materials: Record<string, string> = {
    wooden_hoe: "cherry_planks",
    cherry_planks: "cherry_log",
    birch_planks: "birch_log",
  };
  await add({ ...fieldRequest, target: plot });
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      recipe: (item) => {
        const k = materials[item];
        if (!k) return;
        return {
          input: { [k]: 1 },
          missing: stock[k] ? 0 : 1,
          count: item.endsWith("_planks") ? 4 : 1,
          table: false,
        };
      },
    },
    agent,
  );
  const job = room.ready();
  if (!job) throw Error();
  const execute: Parameters<ControlRoom["run"]>[2] = async (
    op,
    _,
    expected,
  ) => {
    if (op.kind === "dig") {
      expect(expected).toBe("birch_log");
      blocks.set(key(op.position), "air");
      stock.birch_log = 1;
    } else if (op.kind === "craft") {
      expect(op.item).toBe("birch_planks");
      stock.birch_planks = 4;
    }
    return view;
  };
  await room.run(job, view, execute, () => true);
  await room.run(job, view, execute, () => true);
  expect(world.block({ ...origin, y: 71 })).toBe("air");
  await room.run(job, view, execute, () => true);
  expect(stock.birch_planks).toBe(4);
});
it("answers sleep questions without starting work and distinguishes requests from acquiring a bed", async () => {
  const { room, operator, state, send, agent } = setup();
  expect(await room.gameRequest("ベッドで寝れる？", operator)).toContain(
    "夜か雷雨",
  );
  expect(state().jobs).toHaveLength(0);
  await room.gameRequest("毎晩ベッドで寝て", operator);
  expect(state().jobs[0]?.schedule.when).toBe("repeat");
  await send(postRequest("ベッドを作って"));
  expect(state().jobs[0]?.intent).toMatchObject({
    kind: "supply",
    item: "white_bed",
  });
  expect(agent.consult).not.toHaveBeenCalled();
});
it("prefers a more distant covered bed and rejects it if threatened", async () => {
  const { world, store, agent, add } = setup();
  await add({ kind: "sleep" });
  const bed = {
    head: { ...origin, x: 1 },
    foot: target,
    occupied: false,
    unsafe: false,
    indoor: false,
  };
  const shelter = {
    ...bed,
    head: { ...origin, x: 8 },
    foot: { ...origin, x: 9 },
    indoor: true,
  };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), tick: 14000 }),
      beds: () => [bed, shelter],
    },
    agent,
  );
  const j = room.ready();
  if (!j) throw Error();
  const run = vi.fn(async () => view);
  await room.run(j, view, run, () => true);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "move_to",
      position: { x: 8.5, y: 70, z: 0.5 },
    }),
    expect.anything(),
    undefined,
  );
  j.next = 0;
  shelter.unsafe = true;
  await room.run(j, view, run, () => true);
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "sleep", position: bed.head }),
    expect.anything(),
    undefined,
  );
});
it("rechecks occupied, hostile and missing beds, refuses unsafe dimensions and requires actual sleep", async () => {
  const { world, store, agent, add } = setup();
  const bed = {
    head: { ...origin, x: 1 },
    foot: target,
    occupied: true,
    unsafe: false,
    indoor: false,
  };
  let beds = [bed];
  await add({ kind: "sleep" });
  const active = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), tick: 14000 }),
      beds: () => beds,
    },
    agent,
  );
  const j = active.ready();
  if (!j) throw Error();
  const dispatch = vi.fn(async () => view);
  await active.run(j, view, dispatch, () => true);
  expect(j.phase).toContain("使用中");
  bed.occupied = false;
  bed.unsafe = true;
  j.next = 0;
  await active.run(j, view, dispatch, () => true);
  expect(j.phase).toContain("就寝");
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(j.status).not.toBe("done");
  expect(j.tries).toBe(1);
  beds = [];
  j.next = 0;
  await active.run(j, view, dispatch, () => true);
  expect(j.status).toBe("waiting");
  expect(j.phase).toContain("96");
  const other = setup();
  const job = other.room;
  const ctx = other.world.context();
  Object.assign(other.world, {
    context: () => ({ ...ctx, dimension: "the_nether", tick: 14000 }),
  });
  await other.add({ kind: "sleep" });
  const n = job.ready();
  if (!n) throw Error();
  await job.run(n, { ...view, dimension: "the_nether" }, dispatch, () => true);
  expect(n.phase).toContain("次元");
  expect(dispatch).toHaveBeenCalledTimes(1);
});
it("limits unsuccessful gathering across different targets and successful walks, even after restarting", async () => {
  const { add, world, store, agent, blocks, room } = setup();
  const plot = { ...origin, y: 69 };
  blocks.set(key(plot), "dirt");
  for (const x of [1, 6, 11, 16, 30])
    blocks.set(key({ ...origin, x }), "short_grass");
  await add({ ...fieldRequest, target: plot });
  let position = origin;
  const attempts: number[] = [];
  const execute: Parameters<ControlRoom["run"]>[2] = async (op) => {
    if (op.kind === "move_to") {
      position = op.position;
      return view;
    }
    if (op.kind === "dig") attempts.push(op.position.x);
    return null;
  };
  const j = room.ready();
  if (!j) throw Error();
  await room.run(j, view, execute, () => true);
  const active = new ControlRoom(
    store,
    { ...world, context: () => ({ ...world.context(), position }) },
    agent,
  );
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    for (let n = 0; n < 6; n++) {
      now += 1000;
      const job = active.ready();
      if (!job) break;
      await active.run(job, view, execute, () => true);
    }
  } finally {
    clock.mockRestore();
  }
  const saved = roomSchema.parse(store.readRoom());
  expect(attempts).toEqual([1, 6, 11]);
  expect(saved.jobs[0]?.status).toBe("waiting");
  expect(saved.messages.filter((m) => m.topic === "question")).toHaveLength(1);
  expect(saved.jobs[0]?.phase).toContain("採取制限");
});
it("tries a different safe stance once after failed tilling and never mistakes walking for progress", async () => {
  const { add, send, blocks, store, agent, world } = setup();
  const plot = { ...target, y: 69 };
  for (const x of [1, 2, 3]) blocks.set(key({ ...plot, x }), "dirt");
  const banned = { ...plot, x: 1 };
  await send({ op: "zone", zone: { kind: "protect", a: banned, b: banned } });
  await add({ ...fieldRequest, target: plot });
  const equipped: PlayerBodyObservation = {
    ...view,
    self: {
      ...view.self,
      equipment: {
        ...view.self.equipment,
        hand: {
          name: "wooden_hoe",
          slot: 36,
          itemId: 1,
          count: 1,
          metadata: 0,
          durability: 59,
          maxDurability: 59,
          customName: null,
          enchantments: [],
        },
      },
    },
  };
  let position = origin;
  const observed = {
    ...world,
    context: () => ({
      ...world.context(),
      position,
      stock: { wooden_hoe: 1, wheat_seeds: 1 },
    }),
  };
  const actions: string[] = [];
  const run: Parameters<ControlRoom["run"]>[2] = async (op) => {
    actions.push(op.kind);
    if (op.kind !== "move_to") return null;
    expect(op.position).toEqual({ x: 3.5, y: 70, z: 0.5 });
    position = op.position;
    return equipped;
  };
  for (let n = 0; n < 5; n++) {
    const saved = roomSchema.parse(store.readRoom());
    if (!saved.jobs[0]) throw Error();
    saved.jobs[0].next = 0;
    store.writeRoom(saved);
    const room = new ControlRoom(store, observed, agent);
    const current = room.ready();
    if (!current) throw Error();
    await room.run(current, equipped, run, () => true);
  }
  expect(actions).toEqual(["use", "move_to", "use", "use", "use"]);
  expect(roomSchema.parse(store.readRoom()).jobs[0]?.status).toBe("waiting");
});
it("bounds false successes with no movement and exposes an actionable wait", async () => {
  const { add, run, state, room } = setup();
  await add({ kind: "move", target });
  for (let n = 0; n < 5; n++) await run();
  expect(state().jobs[0]?.phase).toContain("経路");
  expect(room.ready()).toBeUndefined();
});

it("stores only unreserved mining surplus up to the free stack space and checks the receipt", async () => {
  const { world, agent, store, blocks, add } = setup();
  blocks.set(key(target), "chest");
  await add(
    { kind: "supply", item: "cobblestone", count: 12 },
    { when: "at", time: Date.now() + 60000 },
  );
  let n = 50;
  const stock = { cobblestone: 60, diamond_pickaxe: 1, raw_iron: 2 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      baseChests: () => [target],
      context: () => ({ ...world.context(), stock }),
    },
    agent,
  );
  const next = (slots = 34) =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: Array.from({ length: slots }, (_, i) => ({
            slot: i + 9,
            name: "stone",
            count: 1,
          })),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  const step = async (received = true) => {
    const a = next();
    if (!a) throw Error();
    const ops: string[] = [];
    await room.supply(
      a,
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "window_transfer") {
          expect(op).toMatchObject({
            direction: "inventory_to_window",
            item: "cobblestone",
            count: 14,
          });
          if (received) {
            n += 14;
            stock.cobblestone -= 14;
          }
        }
        const slots = Array.from({ length: 63 }, (_, i) =>
          i === 0
            ? { name: "cobblestone", count: n }
            : i < 27
              ? { name: "stone", count: 64 }
              : null,
        );
        return {
          ...view,
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            slots,
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
    return ops;
  };
  expect(await step()).toEqual(["open_window", "window_close"]);
  expect(next()?.deposit).toEqual({ item: "cobblestone", count: 14 });
  expect(await step()).toEqual([
    "open_window",
    "window_transfer",
    "window_close",
  ]);
  expect(stock).toEqual({ cobblestone: 46, diamond_pickaxe: 1, raw_iron: 2 });
  expect(next()?.deposit).toBeUndefined();
});

it("leaves the safety reserve and job materials in place even without any other tools", async () => {
  const { world, agent, store, blocks, add } = setup();
  await add(
    { kind: "supply", item: "cobblestone", count: 12 },
    { when: "at", time: Date.now() + 60000 },
  );
  blocks.set(key(target), "chest");
  const stock = { cobblestone: 45 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      baseChests: () => [target],
      context: () => ({ ...world.context(), stock }),
    },
    agent,
  );
  const next = (slots = 34) =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: Array.from({ length: slots }, (_, i) => ({
            slot: i + 9,
            name: "stone",
            count: 1,
          })),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  const scan = next();
  if (!scan) throw Error();
  const exec = vi.fn(
    async () =>
      ({
        ...view,
        window: {
          id: 1,
          type: "minecraft:generic_9x3",
          slots: Array.from({ length: 63 }, () => null),
          selectedItem: null,
          inventoryStart: 27,
          inventoryEnd: 63,
        },
      }) as unknown as PlayerBodyObservation,
  );
  await room.supply(scan, exec, () => true);
  const deposit = next();
  expect(deposit?.deposit).toEqual({ item: "cobblestone", count: 1 });
  stock.cobblestone = 44;
  if (!deposit) throw Error();
  await room.supply(deposit, exec, () => true);
  expect(exec.mock.calls.flat()).not.toContainEqual(
    expect.objectContaining({ kind: "window_transfer" }),
  );
  expect(next()?.deposit).toBeUndefined();
});

it.each([
  "near",
  "roomy",
  "distant",
  "unknown",
  "full",
  "locked",
  "reserved",
  "last",
])(
  "stows duplicate armor during ordinary life only within reach (%s)",
  async (mode) => {
    const { store, world, agent, blocks, add } = setup();
    const p = mode === "distant" ? { ...target, x: 12 } : target;
    blocks.set(key(p), "chest");
    if (mode === "reserved")
      await add(
        { kind: "supply", item: "netherite_leggings", count: 2 },
        { when: "at", time: Date.now() + 60000 },
      );
    const state = roomSchema.parse(store.readRoom());
    if (mode !== "unknown")
      state.storageMemory = [
        {
          dimension: "overworld",
          position: p,
          at: Date.now(),
          stock: {},
          space: { bow: mode === "full" ? 0 : 10 },
        },
      ];
    if (mode === "locked") state.locks.push("open_window");
    store.writeRoom(state);
    const n = mode === "last" ? 1 : 3;
    const size = mode === "roomy" ? 34 : 35;
    const stock = { netherite_leggings: n, saddle: size - n };
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [p],
        context: () => ({ ...world.context(), stock }),
      },
      agent,
    );
    const step = room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: Array.from({ length: size }, (_, i) => ({
            slot: i + 9,
            name: i < n ? "netherite_leggings" : "saddle",
            count: 1,
          })),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    if (mode === "near") {
      expect(step?.op?.kind).toBe("open_window");
      expect(step?.deposit).toEqual({ item: "netherite_leggings", count: 2 });
      if (!step) throw Error();
      blocks.set(key({ ...p, x: p.x + 1, y: p.y - 1 }), "stone");
      const attempts: string[] = [];
      await room.supply(
        step,
        async (op) => {
          attempts.push(op.kind);
          return null;
        },
        () => true,
      );
      expect(attempts).toEqual(["open_window"]);
    } else expect(step?.deposit).toBeUndefined();
  },
);

it.each([
  "near",
  "roomy",
  "last",
  "fragile",
  "other",
  "equipped",
  "reserved",
  "needed",
  "distant",
  "changed",
  "wear",
] as const)(
  "stows a wooden starter only with a usable replacement (%s)",
  async (mode) => {
    const { store, world, agent, blocks, add } = setup();
    const p = mode === "distant" ? { ...target, x: 10 } : target;
    blocks.set(key(p), "chest");
    const starter = "wooden_pickaxe";
    const replacement = mode === "other" ? "iron_axe" : "iron_pickaxe";
    if (mode === "reserved" || mode === "needed")
      await add(
        {
          kind: "supply",
          item: mode === "reserved" ? starter : replacement,
          count: 1,
        },
        { when: "at", time: Date.now() + 60000 },
      );
    const state = roomSchema.parse(store.readRoom());
    state.storageMemory = [
      {
        dimension: "overworld",
        position: p,
        at: Date.now(),
        stock: {},
        space: { bow: 2 },
      },
    ];
    store.writeRoom(state);
    const used = mode === "roomy" ? 34 : 36;
    const wood = { slot: 9, name: starter, durability: 58, count: 1 };
    const better = {
      slot: 10,
      name: replacement,
      durability: mode === "fragile" ? 1 : 120,
      count: 1,
    };
    const bag = [wood, ...(mode === "last" ? [] : [better])];
    while (bag.length < used)
      bag.push({
        slot: bag.length + 9,
        name: "saddle",
        count: 1,
        durability: 0,
      });
    const stock: Record<string, number> = {
      [starter]: 1,
      [replacement]: mode === "last" ? 0 : 1,
      saddle: used - bag.filter((i) => i.name !== "saddle").length,
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [p],
        context: () => ({ ...world.context(), stock }),
      },
      agent,
    );
    const observe = () =>
      ({
        ...view,
        self: {
          ...view.self,
          inventory: bag,
          equipment: { hand: mode === "equipped" ? wood : undefined },
        },
      }) as unknown as PlayerBodyObservation;
    const plan = room.provision(observe(), () => false);
    if (mode !== "near" && mode !== "changed" && mode !== "wear") {
      expect(plan?.deposit).toBeUndefined();
      return;
    }
    expect(plan?.deposit).toEqual({ item: starter, count: 1 });
    if (!plan) throw Error();
    const actions: string[] = [];
    await room.supply(
      plan,
      async (op) => {
        actions.push(op.kind);
        if (op.kind !== "open_window") return null;
        if (mode === "changed") stock[replacement] = 0;
        if (mode === "wear") better.durability = 1;
        return {
          ...observe(),
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            title: "",
            slots: Array.from({ length: 63 }, () => null),
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
          },
        };
      },
      () => true,
    );
    expect(actions.includes("window_transfer")).toBe(mode === "near");
  },
);

const passingItems = [
  "dirt",
  "egg",
  "string",
  "raw_copper",
  "birch_sapling",
  "spruce_sapling",
] as const;
describe.each(passingItems)("nearby cargo %s", (item) => {
  const dirt = item === "dirt";
  const copper = item === "raw_copper";
  const sapling = item.endsWith("_sapling");
  // Transfers drain the first matching slot before touching the second.
  const stacks = [
    { mode: "stack", piles: [64, 62], reserved: 0, count: 64 },
    { mode: "partial", piles: [62, 64], reserved: 64, count: 62 },
    { mode: "no slot", piles: [62, 64], reserved: 65, count: 0 },
    { mode: "full first", piles: [64, 62], reserved: 64, count: 0 },
    { mode: "reordered", piles: [62, 64], reserved: 64, count: 62 },
  ] as const;
  it.each([
    "near",
    "roomy",
    "reserved",
    "distant",
    "occluded",
    "small",
    "locked",
    "less",
    "changed",
    "stale",
    "freed",
    ...(copper ? stacks.map((s) => s.mode) : []),
    ...(sapling
      ? ([
          "full bag",
          "stump",
          "other stump",
          "cutting",
          "partial fit",
        ] as const)
      : []),
  ] as const)(
    "puts away surplus only at a known nearby chest under pressure (%s)",
    async (mode) => {
      const { store, world, blocks, agent, add } = setup();
      const p = mode === "distant" ? { ...target, x: 10 } : target;
      blocks.set(key(p), "chest");
      const stack = stacks.find((s) => s.mode === mode);
      const count =
        stack?.count ??
        {
          dirt: 64,
          egg: 2,
          string: 7,
          raw_copper: 24,
          birch_sapling: 3,
          spruce_sapling: 2,
        }[item];
      const reserved = stack?.reserved ?? Number(mode === "reserved");
      if (reserved)
        await add(
          { kind: "supply", item, count: reserved },
          { when: "at", time: Date.now() + 60000 },
        );
      const state = roomSchema.parse(store.readRoom());
      if (mode === "locked") state.locks.push("open_window");
      if (mode === "cutting")
        state.woodcut = {
          dimension: "overworld",
          root: { ...origin, x: 6 },
          repeated: true,
          until: Date.now() + 120000,
        };
      state.storageMemory = [
        {
          dimension: "overworld",
          position: p,
          at: Date.now(),
          stock: { [item]: 5 },
          space: { [item]: stack ? 64 : mode === "small" ? count - 1 : count },
        },
      ];
      store.writeRoom(state);
      const used = mode === "roomy" ? 33 : mode === "full bag" ? 36 : 34;
      const less = mode === "less";
      const amount = stack
        ? 126
        : (dirt ? 96 : count) - Number(less && (dirt || copper));
      const name = less && !dirt && !copper ? "bone" : item;
      const slots = Math.ceil(amount / 64);
      const stock: Record<string, number> = {
        [name]: amount,
        saddle: used - slots,
      };
      let bag = Array.from({ length: used }, (_, n) => ({
        slot: n + 9,
        name: n < slots ? name : "saddle",
        count:
          stack?.piles[n] ?? (n < slots ? Math.min(64, amount - 64 * n) : 1),
      }));
      // visibleFloor tests the block immediately below the supplied point.
      const above = { ...p, y: p.y + 1 };
      const visibleFloor = vi.fn(
        (q: Point) => mode !== "occluded" || key(q) !== key(above),
      );
      const room = new ControlRoom(
        store,
        {
          ...world,
          visibleFloor,
          baseChests: () => [p],
          context: () => ({ ...world.context(), stock }),
        },
        agent,
      );
      // A saved stump outside planting reach still needs its own species.
      if (mode === "stump" || mode === "other stump")
        room.rememberCut(
          "overworld",
          { ...origin, x: 6 },
          mode === "stump" ? item.replace("_sapling", "_log") : "oak_log",
        );
      const observe = () =>
        ({
          ...view,
          self: { ...view.self, inventory: bag },
        }) as unknown as PlayerBodyObservation;
      const step = room.provision(observe(), () => false);
      if (mode === "occluded") expect(visibleFloor).toHaveBeenCalledWith(above);
      const transfer =
        mode === "near" ||
        mode === "full bag" ||
        mode === "other stump" ||
        !!stack?.count;
      if (
        !transfer &&
        !["changed", "stale", "freed", "partial fit"].includes(mode)
      ) {
        expect(step?.deposit).toBeUndefined();
        return;
      }
      expect(step?.deposit).toEqual({ item, count });
      if (!step) throw Error();
      const transfers: PlayerOperation[] = [];
      await room.supply(
        step,
        async (op) => {
          if (op.kind === "window_transfer") transfers.push(op);
          const moved = sapling && op.kind === "window_transfer";
          if (op.kind !== "open_window" && !moved) return null;
          if (moved) {
            stock[item] = amount - op.count;
            bag = bag.filter((slot) => slot.name !== item);
          }
          if (mode === "reordered")
            bag = bag.map((slot, i) =>
              i < 2 ? { ...slot, count: i === 0 ? 64 : 62 } : slot,
            );
          if (mode === "changed") stock[item] = amount - 1;
          if (mode === "freed") bag.pop();
          return {
            ...observe(),
            window: {
              id: 1,
              type: "minecraft:generic_9x3",
              title: "",
              slots: Array.from({ length: 63 }, (_, n) => {
                if (n >= 27) return null;
                if (moved && n === 0)
                  return { slot: n, name: item, count: op.count };
                if (mode === "partial fit" && n === 0)
                  return { slot: n, name: item, count: 63 };
                if (mode === "stale" && item === "egg" && n === 0)
                  return { slot: n, name: "egg", count: 15 };
                return mode === "stale" || mode === "partial fit"
                  ? { slot: n, name: "stone", count: 64 }
                  : null;
              }),
              selectedItem: null,
              inventoryStart: 27,
              inventoryEnd: 63,
            },
          } as unknown as PlayerBodyObservation;
        },
        () => true,
      );
      expect(transfers).toEqual(
        transfer && mode !== "reordered"
          ? [
              {
                kind: "window_transfer",
                direction: "inventory_to_window",
                item,
                count,
              },
            ]
          : [],
      );
      if (sapling && transfer)
        expect(
          roomSchema.parse(store.readRoom()).storageMemory?.[0]?.stock[item],
        ).toBe(count);
    },
  );
});

it("makes room before gathering food only when the yield cannot fit", async () => {
  const { store, world, blocks, agent } = setup();
  blocks.set(key(target), "chest");
  const state = roomSchema.parse(store.readRoom());
  state.garden = {
    dimension: "overworld",
    anchor: origin,
    plots: [0, 1, 2, 3].map((z) => ({ ...origin, z })),
  };
  state.storageMemory = [
    {
      dimension: "overworld",
      position: target,
      at: Date.now(),
      stock: {},
      space: { bow: 2 },
    },
  ];
  store.writeRoom(state);
  const stock: Record<string, number> = { netherite_leggings: 5, saddle: 31 };
  const w = {
    ...world,
    baseChests: () => [target],
    context: () => ({ ...world.context(), stock, health: 5, food: 16 }),
  };
  const plan = (size: number, wheat: number) => {
    stock.saddle = size - 5 - (wheat ? 1 : 0);
    stock.wheat = wheat;
    const room = new ControlRoom(store, w, agent);
    const next = room.provision(
      {
        ...view,
        self: {
          ...view.self,
          position: origin,
          inventory: Array.from({ length: size }, (_, i) => ({
            slot: i + 9,
            name:
              i < 5
                ? "netherite_leggings"
                : i === 5 && wheat
                  ? "wheat"
                  : "saddle",
            count: i === 5 && wheat ? wheat : 1,
            stackSize: i === 5 && wheat ? 64 : 1,
          })),
        },
        perception: {
          ...view.perception,
          nearbyDroppedItems: {
            entities: [
              {
                id: 17,
                position: { ...origin, x: 1, dimension: "overworld" },
                distance: 1,
                droppedItem: { name: "wheat", count: 3 },
              },
            ],
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    return { room, next };
  };
  expect(plan(35, 0).next?.op).toEqual({ kind: "collect_item", entityId: 17 });
  expect(plan(36, 1).next?.op).toEqual({ kind: "collect_item", entityId: 17 });
  const { room, next } = plan(36, 0);
  expect(next?.deposit).toEqual({ item: "netherite_leggings", count: 2 });
  if (!next) throw Error();
  stock.netherite_leggings = 1;
  const ops: string[] = [];
  await room.supply(
    next,
    async (op) => {
      ops.push(op.kind);
      return {
        ...view,
        window: {
          id: 1,
          type: "minecraft:generic_9x3",
          slots: Array.from({ length: 63 }, () => null),
          selectedItem: null,
          inventoryStart: 27,
          inventoryEnd: 63,
        },
      } as unknown as PlayerBodyObservation;
    },
    () => true,
  );
  expect(ops).not.toContain("window_transfer");
});

it("uses dropped bone meal for recovery only after checking ready food and ripe wheat", () => {
  const { blocks, store, world, agent, state } = setup();
  const s = state();
  s.landmarks = { home: { ...origin, x: -12 } };
  const ripe = { ...target, z: 1 };
  const soil = { ...target, y: 69 };
  for (const p of [target, ripe]) {
    blocks.set(key(p), "wheat");
    blocks.set(key({ ...p, y: 69 }), "farmland");
  }
  const stock: Record<string, number> = { wheat: 2 };
  const item = {
    id: 35,
    distance: 3,
    position: { ...origin, x: 3, dimension: "overworld" },
    droppedItem: { name: "bone_meal", count: 1 },
  };
  const collect = { kind: "collect_item", entityId: item.id };
  let mature = false,
    age: number | null = 6;
  const w = {
    ...world,
    context: () => ({ ...world.context(), health: 7, food: 16, stock }),
    foodCrops: () => (mature ? [target, ripe] : [target]),
    cropAge: (p: Point) => (p.z === 1 ? 7 : age),
  };
  const plan = (drops = [item], held = false) => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(
      {
        ...view,
        self: {
          ...view.self,
          equipment: { hand: held ? { name: "bone_meal" } : null },
        },
        perception: {
          ...view.perception,
          nearbyDroppedItems: { entities: drops },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
      "preview",
    )?.op;
  };
  expect(plan()).toEqual(collect);
  expect(
    plan([item, { ...item, id: 36, droppedItem: { name: "bread", count: 1 } }]),
  ).toEqual({ ...collect, entityId: 36 });
  mature = true;
  expect(plan()).toEqual({ kind: "dig", position: ripe });
  mature = false;
  age = 7;
  expect(plan()).toEqual({ kind: "dig", position: target });
  age = null;
  expect(plan()).not.toEqual(collect);
  age = 6;
  stock.bread = 1;
  expect(plan()).not.toEqual(collect);
  delete stock.bread;
  expect(
    plan([{ ...item, distance: 21, position: { ...item.position, x: 21 } }]),
  ).not.toEqual(collect);
  expect(
    plan([
      { ...item, position: { ...item.position, dimension: "the_nether" } },
    ]),
  ).not.toEqual(collect);
  for (const point of [target, soil, { ...origin, x: 3 }]) {
    s.zones = [
      { id: 1, dimension: "overworld", kind: "protect", a: point, b: point },
    ];
    expect(plan()).not.toEqual(collect);
  }
  s.zones = [];
  for (const lock of ["use", "equip", "move_to", "dig", "place"] as const) {
    s.locks = [lock];
    expect(plan(), lock).not.toEqual(collect);
  }
  stock.bone_meal = 1;
  s.locks = ["use"];
  expect(plan()?.kind).not.toBe("equip");
  s.locks = [];
  expect(plan()).toMatchObject({ kind: "equip", item: "bone_meal" });
  expect(plan([], true)).toEqual({
    kind: "use",
    target: { kind: "block", position: target },
  });
});

it("prefers mature wheat, replants after harvest across restarts and skips protected crops", async () => {
  const { blocks, store, world, agent, send } = setup();
  blocks.set(key(target), "wheat");
  blocks.set(key({ ...target, y: 69 }), "farmland");
  const stock: Record<string, number> = {};
  let age = 6;
  const w = {
    ...world,
    foodCrops: () => [target],
    cropAge: () => age,
    context: () => ({ ...world.context(), stock }),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false);
  expect(next()?.op?.kind).not.toBe("dig");
  age = 7;
  const room = new ControlRoom(store, w, agent),
    harvest = room.provision(view, () => false);
  expect(harvest?.op).toEqual({ kind: "dig", position: target });
  if (!harvest) throw Error();
  await room.supply(
    harvest,
    async () => {
      blocks.set(key(target), "air");
      stock.wheat_seeds = 1;
      stock.wheat = 1;
      return view;
    },
    () => true,
  );
  expect(next()?.op).toMatchObject({
    kind: "place",
    position: target,
    item: "wheat_seeds",
  });
  blocks.set(key(target), "wheat");
  await send({ op: "zone", zone: { kind: "protect", a: target, b: target } });
  expect(next()?.op?.kind).not.toBe("dig");
});

it.each([0, 1, 2, 3])(
  "reserves the furnace with %i planks left and uses only verified charcoal for torches",
  async (left) => {
    const { world, store, agent, blocks } = setup();
    blocks.set(key(target), "furnace");
    const stock: Record<string, number> = {
      stick: 4,
      birch_log: 2,
      birch_planks: 2,
      stone_axe: 1,
      stone_sword: 1,
      stone_pickaxe: 1,
    };
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock }),
      ironSites: () => [target],
      recipe: survey.recipe.bind(survey),
    };
    const room = new ControlRoom(store, w, agent);
    const fire = room.provision(view, () => false);
    expect(fire).toMatchObject({
      input: { ore: "birch_log", fuel: "birch_planks", count: 2, units: 2 },
    });
    if (!fire) throw Error();
    const slots: ({ name: string; count: number } | null)[] = [
      null,
      left ? { name: "birch_planks", count: left } : null,
      null,
    ];
    const added: number[] = [];
    const execute = async (op: PlayerOperation) => {
      if (op.kind === "window_transfer") {
        if (op.direction === "inventory_to_window") {
          if (op.item === "birch_planks") added.push(op.count);
          slots[op.item === "birch_log" ? 0 : 1] = {
            name: op.item,
            count: op.count + (op.item === "birch_planks" ? left : 0),
          };
          stock[op.item] = (stock[op.item] ?? 0) - op.count;
        } else {
          stock[op.item] = op.count;
          slots[3] = slots[2] ?? null;
          slots[2] = null;
        }
      }
      return {
        ...view,
        window: {
          type: "minecraft:furnace",
          id: 3,
          inventoryStart: 3,
          selectedItem: null,
          slots: [...slots],
        },
      } as unknown as PlayerBodyObservation;
    };
    await room.supply(fire, execute, () => true);
    expect(added).toEqual(left < 2 ? [2 - left] : []);
    expect(room.awaitingSmelt).toBe(true);
    expect(room.provision(view, () => false)).toBeUndefined();
    const saved = roomSchema.parse(store.readRoom());
    if (!saved.smelting) throw Error();
    saved.smelting.check = 0;
    store.writeRoom(saved);
    slots.splice(0, 3, null, null, { name: "charcoal", count: 2 });
    const resumed = new ControlRoom(store, w, agent),
      take = resumed.provision(view, () => false);
    if (!take) throw Error();
    await resumed.supply(take, execute, () => true);
    expect(stock.charcoal).toBe(2);
    expect(resumed.provision(view, () => false)?.op).toMatchObject({
      kind: "craft",
      item: "torch",
    });
  },
);

it("requires solid cover along the whole resupply corridor before discounting a buried skeleton", () => {
  const start = new Vec3(0, 70, 0);
  let gaps = false;
  const map = new Survey(
    () =>
      ({
        entity: { position: start },
        registry: minecraftData("1.21.11"),
        entities: {
          1: {
            name: "skeleton",
            type: "hostile",
            health: 20,
            height: 2,
            position: new Vec3(3, 62, 0),
          },
        },
        world: {
          raycast: (_: Vec3, d: Vec3, range: number) =>
            range > 6 && !(gaps && d.x > 0) ? {} : null,
        },
      }) as unknown as Bot,
    "test",
  );
  const end = { ...origin, x: 15 };
  expect(map.safeApproach(end)).toBe(false);
  expect(map.safeApproach(end, "supply")).toBe(true);
  expect(map.safeApproach({ ...end, y: 65 }, "supply")).toBe(false);
  gaps = true;
  expect(map.safeApproach(end, "supply")).toBe(false);
});

it("uses a completed wheat plot as a destination only, with an observation and a revisit delay", async () => {
  const { store, state, world, agent, add } = setup();
  await add(fieldRequest);
  const s = state(),
    j = s.jobs[0];
  if (!j) throw Error("missing field");
  const soil = { ...origin, x: 39, y: 69 };
  j.status = "done";
  j.field = {
    plots: [soil],
    stage: "replant",
    sown: [0],
    harvested: [0],
    baseline: 0,
    check: 0,
  };
  store.writeRoom(s);
  let clear = false;
  const w = { ...world, foodCrops: () => [], safeApproach: () => clear };
  const room = () => new ControlRoom(store, w, agent);
  const next = (r = room()) => r.provision(view, () => false);
  expect(next()?.op?.kind).toBe("move_to");
  clear = true;
  const r = room(),
    visit = next(r);
  expect(visit?.op).toMatchObject({
    kind: "move_to",
    position: { x: 39.5, y: 70 },
  });
  if (!visit) throw Error();
  await r.supply(
    visit,
    async () => view,
    () => true,
  );
  expect(next(r)?.op).toBeUndefined();
  s.zones = [
    { id: 1, a: soil, b: soil, kind: "protect", dimension: "overworld" },
  ];
  store.writeRoom(s);
  expect(next()?.op).toBeUndefined();
});

it("targets an observed missing diamond tool beyond 48 blocks after a recent loss even with a risky approach", () => {
  const { world, store, agent } = setup();
  const prior = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock: { diamond_pickaxe: 1 } }),
    },
    { ...agent, status: () => ({ requests: 0 }) } as unknown as typeof agent,
  );
  prior.sample();
  prior.life("死亡", true);
  const s = roomSchema.parse(store.readRoom()),
    loss = s.losses[0];
  if (!loss) throw Error();
  loss.at -= 12000;
  store.writeRoom(s);
  let safe = true,
    tick = 500;
  const drops = [
    {
      id: 71,
      distance: 57,
      position: { ...origin, dimension: "overworld" },
      droppedItem: { name: "diamond_pickaxe", count: 1 },
    },
  ];
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      tick,
      position: { ...origin, x: 57 },
    }),
    safeApproach: () => safe,
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(
      {
        ...view,
        perception: {
          ...view.perception,
          nearbyDroppedItems: { entities: drops },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    )?.op;
  expect(next()).toEqual({ kind: "collect_item", entityId: 71 });
  safe = false;
  expect(next()).toEqual({ kind: "collect_item", entityId: 71 });
  safe = true;
  tick = 14000;
  expect(next()).toEqual({ kind: "collect_item", entityId: 71 });
  tick = 300;
  delete loss.carried;
  store.writeRoom(s);
  expect(next()).toBeUndefined();
  drops.pop();
  expect(next()).toBeUndefined();
});

it("keeps safe supply trips available at dusk and sleeps at an available bed at night", () => {
  const { store, world, agent } = setup();
  let tick = 4000,
    position = origin,
    safe = true;
  const head = { ...origin, x: -17 };
  const chest = { ...origin, x: 54 };
  const w = {
    ...world,
    context: () => ({ ...world.context(), tick, position }),
    block: (p: Point) => (key(p) === key(chest) ? "chest" : "air"),
    baseChests: () => [chest],
    safeApproach: () => safe,
    beds: () => [
      { head, foot: head, indoor: true, occupied: false, unsafe: false },
    ],
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false);
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 54.5 } });
  for (tick of [10000, 10100, 10800, 12000]) {
    expect(next()?.op).toMatchObject({
      kind: "move_to",
      position: { x: 54.5 },
    });
  }
  position = head;
  expect(next()?.op?.kind).not.toBe("sleep");
  tick = 14000;
  safe = false;
  expect(next()?.op?.kind).toBe("sleep");
  safe = true;
  expect(next()?.op).toEqual({ kind: "sleep", position: head });
});

it("brings charcoal supplies back to shelter, then requires an observed furnace", () => {
  const { store, world, agent, blocks } = setup();
  const stock = {
    birch_log: 1,
    birch_planks: 1,
    stick: 2,
    stone_axe: 1,
    iron_pickaxe: 1,
    iron_sword: 1,
    wooden_shovel: 1,
    wooden_hoe: 1,
  };
  let position = { ...origin, x: 76 };
  let safe = true;
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock, position }),
    safeApproach: () => safe,
    beds: () => [
      {
        head: origin,
        foot: origin,
        indoor: true,
        occupied: false,
        unsafe: false,
      },
    ],
    ironSites: () => (blocks.has(key(target)) ? [target] : []),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false);
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 0.5 } });
  safe = false;
  expect(next()?.op?.kind).toBe("move_to");
  const detour = (blocked: boolean, thunder = false) =>
    new ControlRoom(
      store,
      {
        ...w,
        context: () => ({ ...w.context(), rain: true }),
        thunderstorm: () => thunder,
        block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
        safeApproach: (p: Point) => p.z > 3 && p.x > 40,
      },
      agent,
    ).provision(view, (p) => blocked && p.x < 75 && p.x > 71);
  const leg = detour(false)?.op;
  expect(leg?.kind).toBe("move_to");
  if (leg?.kind !== "move_to") throw Error();
  expect(leg.position.x).toBeLessThan(position.x - 5);
  expect(leg.position.z).toBeGreaterThan(3);
  expect(detour(true)).toHaveProperty("op.kind", "move_to");
  expect(detour(false, true)).toHaveProperty("op.kind", "move_to");
  safe = true;
  position = origin;
  expect(next()).toBeUndefined();
  blocks.set(key(target), "furnace");
  expect(next()?.op).toMatchObject({
    kind: "open_window",
    target: { position: target },
  });
});

it("turns withdrawn deepslate into a missing axe rather than returning it as surplus", async () => {
  const { world, store, agent, blocks } = setup();
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const stock: Record<string, number> = {
    bread: 1,
    iron_sword: 1,
    iron_pickaxe: 1,
    stick: 2,
  };
  blocks.set(key(target), "chest");
  blocks.set(key({ ...origin, z: 2 }), "crafting_table");
  const w = {
    ...world,
    baseChests: () => [target],
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
  };
  const room = new ControlRoom(store, w, agent);
  const next = () => room.provision(view, () => false);
  let stored = 60;
  const step = async () => {
    const a = next();
    if (!a) throw Error();
    await room.supply(
      a,
      async (op) => {
        if (op.kind === "window_transfer") {
          expect(op).toMatchObject({
            direction: "window_to_inventory",
            item: "cobbled_deepslate",
            count: 3,
          });
          stored -= op.count;
          stock.cobbled_deepslate = op.count;
        }
        return {
          ...view,
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            slots: Array.from({ length: 63 }, (_, i) =>
              i === 0 ? { name: "cobbled_deepslate", count: stored } : null,
            ),
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
  };
  await step();
  await step();
  expect(stock.cobbled_deepslate).toBe(3);
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stone_axe" });
  stock.cobbled_deepslate = 27;
  expect(next()?.deposit).toBeUndefined();
  const full = {
    ...view,
    self: {
      ...view.self,
      inventory: Array.from({ length: 34 }, (_, i) => ({
        slot: i + 9,
        name: "stone",
        count: 64,
      })),
    },
  } as unknown as PlayerBodyObservation;
  expect(room.provision(full, () => false)?.deposit).toEqual({
    item: "cobbled_deepslate",
    count: 4,
  });
});

it("does not shuttle between a failed recipe and a failed tree while both cool down", async () => {
  const { world, store, agent, blocks } = setup();
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const tree = { ...origin, x: 8 };
  blocks.set(key(target), "crafting_table");
  blocks.set(key(tree), "birch_log");
  blocks.set(key({ ...tree, y: 69 }), "dirt");
  blocks.set(key({ ...tree, y: 71 }), "birch_leaves");
  const stock = {
    bread: 4,
    iron_sword: 1,
    iron_pickaxe: 1,
    stick: 4,
    cobbled_deepslate: 3,
    stone_hoe: 1,
    stone_shovel: 1,
  };
  let position = origin;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock, position }),
      recipe: survey.recipe.bind(survey),
      trees: () => [tree],
    },
    agent,
  );
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const next = () => room.provision(view, () => false);
  const fail = async (op: Partial<PlayerOperation>) => {
    const a = next();
    expect(a?.op).toMatchObject(op);
    if (!a) throw Error();
    await room.supply(
      a,
      async () => null,
      () => true,
    );
    now += 1000;
  };
  try {
    await fail({ kind: "craft", item: "stone_axe" });
    expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 8.5 } });
    position = { ...origin, x: 7 };
    await fail({ kind: "dig", position: tree });
    expect(next()?.op).toBeUndefined();
    position = origin;
    now += 21000;
    expect(next()?.op).toBeUndefined();
    now += 61000;
    expect(next()?.op).toMatchObject({ kind: "craft", item: "stone_axe" });
  } finally {
    clock.mockRestore();
  }
});

it("harvests a ripe neighbour, yields to a different mission, then resumes the unfinished row", async () => {
  const { store, blocks, agent, add, world } = setup();
  const p = { ...target, y: 69 },
    q = { ...p, z: 1 };
  for (const plot of [p, q]) {
    blocks.set(key(plot), "farmland");
    blocks.set(key({ ...plot, y: 70 }), "wheat");
  }
  await add({ ...fieldRequest, target: p, count: 2, finish: "replant" });
  await add({ kind: "look", target }, { when: "now" }, 10);
  let ripe = false;
  const stock = { wheat: 0, wheat_seeds: 2 };
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    cropAge: (at: Point) => (at.z === 0 && !ripe ? 2 : 7),
  };
  const room = new ControlRoom(store, w, agent);
  const job = room.ready();
  if (!job) throw Error();
  const exec: Parameters<ControlRoom["run"]>[2] = async (op) => {
    if (op.kind === "dig") {
      blocks.set(key(op.position), "air");
      stock.wheat++;
    } else if (op.kind === "place") {
      blocks.set(key(op.position), "wheat");
      stock.wheat_seeds--;
    }
    return view;
  };
  await room.run(job, view, exec, () => true);
  expect(job.field?.harvested).toEqual([1]);
  await room.run(job, view, exec, () => true);
  await room.run(job, view, exec, () => true);
  expect(job.status).toBe("queued");
  expect(room.ready()?.intent.kind).toBe("look");
  const other = room.ready();
  if (!other) throw Error();
  await room.run(other, view, exec, () => true);
  expect(room.ready()).toBeUndefined();
  ripe = true;
  const saved = roomSchema.parse(store.readRoom());
  const savedJob = saved.jobs.find((j) => j.id === job.id);
  if (!savedJob) throw Error();
  savedJob.next = 0;
  store.writeRoom(saved);
  const resumed = new ControlRoom(store, w, agent);
  for (let n = 0; n < 3; n++) {
    const next = resumed.ready();
    if (!next) throw Error();
    await resumed.run(next, view, exec, () => true);
  }
  expect(stock).toEqual({ wheat: 2, wheat_seeds: 0 });
  expect(
    roomSchema.parse(store.readRoom()).jobs.every((j) => j.status === "done"),
  ).toBe(true);
});
it("makes room for the whole furnace output only if it cannot stack", () => {
  const { world, store, blocks, agent, state } = setup(),
    chest = { ...origin, x: -2 };
  blocks.set(key(chest), "chest");
  blocks.set(key(target), "furnace");
  const s = state();
  s.smelting = {
    dimension: "overworld",
    position: target,
    ore: "cobblestone",
    count: 4,
    check: 0,
  };
  s.storageMemory = [
    {
      dimension: "overworld",
      position: chest,
      at: Date.now(),
      stock: {},
      space: { bow: 1 },
    },
  ];
  store.writeRoom(s);
  const plan = (count: number) => {
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [chest],
        context: () => ({
          ...world.context(),
          stock: { stone: count, mace: 2, saddle: 33 },
        }),
      },
      agent,
    );
    return room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: Array.from({ length: 36 }, (_, i) => ({
            slot: i + 9,
            name: i === 0 ? "stone" : i < 3 ? "mace" : "saddle",
            count: i === 0 ? count : 1,
            stackSize: i === 0 ? 64 : 1,
          })),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  };
  expect(plan(60)?.op).toMatchObject({
    kind: "open_window",
    target: { position: target },
  });
  expect(plan(61)?.deposit).toEqual({ item: "mace", count: 1 });
});

it("uses furnace time to prepare torch handles but never consumes reserved boards or misses a ready batch", async () => {
  const { store, agent, world, blocks, add } = setup();
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock: { birch_planks: 2 } }),
    recipe: survey.recipe.bind(survey),
  };
  blocks.set(key(target), "furnace");
  const state = roomSchema.parse(store.readRoom());
  state.smelting = {
    dimension: "overworld",
    position: target,
    ore: "birch_log",
    count: 1,
    check: Date.now() + 9000,
  };
  store.writeRoom(state);
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false);
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stick" });
  state.smelting.ore = "raw_iron";
  store.writeRoom(state);
  const logs = {
    ...w,
    context: () => ({ ...world.context(), stock: { birch_log: 1 } }),
  };
  expect(
    new ControlRoom(store, logs, agent).provision(view, () => false)?.op,
  ).toMatchObject({ kind: "craft", item: "birch_planks" });
  state.smelting.ore = "birch_log";
  store.writeRoom(state);
  await add(
    { kind: "supply", item: "birch_planks", count: 2 },
    { when: "at", time: Date.now() + 30000 },
  );
  state.jobs = roomSchema.parse(store.readRoom()).jobs;
  store.writeRoom(state);
  expect(next()).toBeUndefined();
  state.smelting.check = 0;
  store.writeRoom(state);
  expect(next()?.op).toMatchObject({ kind: "open_window" });
});

it("backs off across the whole village after failed sleep and retries on recovery", async () => {
  const { store, world, agent } = setup();
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  try {
    const beds = Array.from({ length: 18 }, (_, i) => {
      const head = { ...origin, x: (i % 3) - 1, z: Math.floor(i / 3) - 1 };
      return { head, foot: head, indoor: true, occupied: false, unsafe: false };
    });
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), tick: 14000 }),
        beds: () => beds,
        safeApproach: () => true,
      },
      agent,
    );
    let attempts = 0;
    for (let i = 0; i < 40; i++) {
      clock.mockReturnValue(start + i * 6000);
      const step = room.provision(view, () => false);
      if (step?.op?.kind === "sleep") {
        attempts++;
        await room.supply(
          step,
          async () => null,
          () => true,
        );
      }
    }
    expect(attempts).toBe(3);
    clock.mockReturnValue(start + 360000);
    const retry = room.provision(view, () => false);
    expect(retry?.op?.kind).toBe("sleep");
    if (retry)
      await room.supply(
        retry,
        async () => ({ ...view, self: { ...view.self, sleeping: true } }),
        () => true,
      );
    expect(roomSchema.parse(store.readRoom()).rested).toBe(1);
  } finally {
    clock.mockRestore();
  }
});

it("does not interrupt work for unchanged storage every two minutes and refreshes after restocking", async () => {
  const { store, world, agent, blocks } = setup();
  blocks.set(key(target), "chest");
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  try {
    const room = new ControlRoom(
      store,
      { ...world, baseChests: () => [target] },
      agent,
    );
    const check = async (minute: number, stock = false) => {
      clock.mockReturnValue(start + minute * 60000);
      const trip = room.provision(view, () => false);
      if (trip?.op?.kind !== "open_window") return false;
      await room.supply(
        trip,
        async () =>
          ({
            ...view,
            window: {
              id: 1,
              type: "minecraft:generic_9x3",
              selectedItem: null,
              inventoryStart: 27,
              inventoryEnd: 63,
              slots: Array.from({ length: 63 }, (_, i) =>
                stock && i === 0 ? { name: "iron_helmet", count: 1 } : null,
              ),
            },
          }) as unknown as PlayerBodyObservation,
        () => true,
      );
      return true;
    };
    expect(room.observedEmpty(target, "overworld")).toBe(false);
    expect(await check(0)).toBe(true);
    expect(room.observedEmpty(target, "overworld")).toBe(true);
    expect(room.observedEmpty(origin, "overworld")).toBe(false);
    expect(room.observedEmpty(target, "the_nether")).toBe(false);
    clock.mockReturnValue(start + 120000);
    expect(room.observedEmpty(target, "overworld")).toBe(true);
    for (const minute of [2, 4, 6, 8, 10, 30])
      expect(await check(minute)).toBe(false);
    const restarted = new ControlRoom(
      store,
      { ...world, baseChests: () => [target] },
      agent,
    );
    expect(restarted.observedEmpty(target, "overworld")).toBe(true);
    expect(restarted.provision(view, () => false)?.op?.kind).not.toBe(
      "open_window",
    );
    const window = {
      id: 1,
      type: "minecraft:generic_9x3",
      selectedItem: null,
      inventoryStart: 27,
      inventoryEnd: 63,
      slots: Array.from({ length: 63 }, () => null),
    };
    const inspect = (dimension: string, p: Point) =>
      room.noteInspection(p, {
        ...view,
        dimension,
        window,
      } as unknown as PlayerBodyObservation);
    inspect("the_nether", target);
    inspect("overworld", origin);
    expect(room.observedEmpty(target, "overworld")).toBe(true);
    room.noteInspection(target, {
      ...view,
      window: {
        ...window,
        slots: [{ name: "iron_helmet", count: 1 }, ...window.slots.slice(1)],
      },
    } as unknown as PlayerBodyObservation);
    expect(room.observedEmpty(target, "overworld")).toBe(false);
    clock.mockReturnValue(start + 32 * 60000);
    expect(room.provision(view, () => false)).toMatchObject({
      take: { item: "iron_helmet" },
    });
    inspect("overworld", target);
    expect(await check(34)).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

it("retains explored ground across restarts and widens a dry search without using a buried ore map", () => {
  const { world } = setup();
  const map = {
    ...world,
    safeApproach: () => true,
    block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
  };
  const c = world.context();
  const recent = [20, 22, 24].map((x) => ({ ...origin, x }));
  const trip = new Prospect();
  const first = trip.plan(map, c, origin, () => false, recent);
  if (!first) throw Error("Expected a new bearing");
  expect(first.survey.z).not.toBe(0);
  trip.recordResult(first, true, recent);
  c.position = first.survey;
  const outer = trip.plan(map, c, origin, () => false, recent);
  if (!outer) throw Error("Expected a longer second leg");
  expect(Math.hypot(outer.survey.x, outer.survey.z)).toBeGreaterThan(40);
  const saved = roomSchema.parse({ prospect: recent });
  const other = new Prospect().plan(
    map,
    world.context(),
    origin,
    () => false,
    saved.prospect,
  );
  expect(other?.survey).not.toEqual(first.survey);
});

it("prefers recovery to more starter tools after a severe hit", () => {
  const { store, world, agent, blocks } = setup();
  const reg = minecraftData("1.21.11");
  const survey = new Survey(
    () => ({ registry: reg }) as unknown as Bot,
    "test",
  );
  const stock = { oak_planks: 8, stick: 5 };
  let health = 7;
  const w = {
    ...world,
    safeApproach: () => true,
    context: () => ({ ...world.context(), stock, health, food: 17 }),
    recipe: survey.recipe.bind(survey),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(
      { ...view, perception: { ...view.perception, blocks: [], entities: [] } },
      () => false,
    );
  blocks.set(key(target), "crafting_table");
  expect(next()?.op?.kind).toBe("craft");
  store.writeRoom(
    roomSchema.parse({ landmarks: { home: { ...origin, x: 20 } } }),
  );
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 20.5 } });
  health = 20;
  expect(next()?.op).toMatchObject({ kind: "craft" });
});

it.each(["clear", "flat", "closed", "locked", "seagrass"])(
  "rechecks the raised lip of a short wading exit (%s)",
  async (mode) => {
    const { world, blocks, room, send } = setup();
    const ctx = world.context();
    const position = { x: 0.774, y: 70.062, z: 0.7 };
    Object.assign(world, { context: () => ({ ...ctx, position }) });
    const wet = {
      ...view,
      self: { ...view.self, inWater: true, oxygen: null },
    };
    for (const z of [0, -1, 1]) {
      blocks.set(key({ ...origin, z, y: 69 }), "stone");
      blocks.set(
        key({ ...origin, z }),
        z === 1 && mode === "flat"
          ? "air"
          : z === 0
            ? mode === "seagrass"
              ? "seagrass"
              : "water"
            : "stone",
      );
    }
    const lip = { ...origin, z: 1 };
    if (mode === "locked")
      await send({ op: "mode", mode: "auto", locks: ["move_to"] });
    if (mode === "closed")
      await send({
        op: "zone",
        zone: { kind: "deny", a: lip, b: { ...lip, y: 72 } },
      });
    const first = room.provision(wet, () => false);
    if (mode === "locked") {
      expect(first?.op?.kind).not.toBe("move_to");
      return;
    }
    if (mode === "flat") {
      expect(first?.op).toMatchObject({
        kind: "move_to",
        position: { y: 70, z: 1.5 },
      });
      expect(first?.swim).toBeUndefined();
      return;
    }
    if (mode === "closed") {
      expect(first?.swim).toEqual({ ...origin, z: -1, y: 71 });
      return;
    }
    expect(first?.swim).toEqual({ ...lip, y: 71 });
    expect(first?.guardSwim?.()).toBe(true);
    blocks.set(key({ ...lip, y: 72 }), "stone");
    expect(first?.guardSwim?.()).toBe(false);
    if (!first) throw Error();
    await room.supply(
      first,
      async () => null,
      () => true,
    );
    blocks.delete(key({ ...lip, y: 72 }));
    expect(room.provision(wet, () => false)?.swim).toEqual({
      ...origin,
      z: -1,
      y: 71,
    });
  },
);

it.each(["shallow", "deep", "oxygen", "protected", "locked", "enemy"])(
  "finishes a storage approach only on a usable shelf (%s)",
  async (mode) => {
    const { world, blocks, send, room } = setup();
    const chest = { x: 5, y: 70, z: 0 };
    const landing = { x: 3, y: 70, z: 0 };
    const wet = {
      ...view,
      self: { ...view.self, inWater: true, oxygen: mode === "oxygen" ? 4 : 20 },
      perception: {
        ...view.perception,
        nearbyHostiles: {
          entities: mode === "enemy" ? [{ health: 20, distance: 4 }] : [],
        },
      },
    } as unknown as PlayerBodyObservation;
    let position = origin;
    for (let x = 0; x <= 5; x++) blocks.set(key({ x, y: 69, z: 0 }), "stone");
    for (const x of [2, 3, 4]) blocks.set(key({ x, y: 70, z: 0 }), "water");
    if (mode === "deep") {
      blocks.set(key({ ...landing, y: 69 }), "water");
      blocks.set(key({ ...landing, x: 1 }), "stone");
    }
    blocks.set(key(chest), "chest");
    const ctx = world.context();
    Object.assign(world, {
      baseChests: () => [chest],
      context: () => ({ ...ctx, position, stock: {} }),
    });
    const start = room.provision(view, () => false);
    if (!start || !("storage" in start) || start.op?.kind !== "move_to")
      throw Error("storage trip");
    await room.supply(
      start,
      async () => {
        position = landing;
        return wet;
      },
      () => true,
    );
    if (mode === "locked")
      await send({ op: "mode", mode: "auto", locks: ["open_window"] });
    if (mode === "protected")
      await send({ op: "zone", zone: { kind: "protect", a: chest, b: chest } });
    const decision = room.provision(wet, () => false);
    if (mode === "shallow") {
      expect(decision?.op).toMatchObject({
        kind: "open_window",
        target: { position: chest },
      });
      return;
    }
    expect(decision?.op?.kind).toBe("move_to");
    if (!decision) throw Error();
    await room.supply(
      decision,
      async () => {
        position = origin;
        return view;
      },
      () => true,
    );
    expect(room.provision(view, () => false)?.op).not.toEqual(start.op);
    if (mode === "oxygen") {
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61000);
      try {
        expect(room.provision(view, () => false)?.op).toEqual(start.op);
      } finally {
        clock.mockRestore();
      }
    }
  },
);

it("does not commute to a locked, protected or cooling plot and resumes after the retry interval", async () => {
  const { store, world, blocks, agent, state } = setup();
  const plot = { x: 18, y: 72, z: 0 };
  const soil = { ...plot, y: 71 };
  const bank = { ...plot, x: 17 };
  blocks.set(key(soil), "farmland");
  blocks.set(key({ ...bank, y: 71 }), "dirt");
  const dimension = "overworld";
  let position = origin;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position,
      stock: { wheat_seeds: 1, iron_pickaxe: 1 },
    }),
  };
  const plan = () => new ControlRoom(store, w, agent);
  const ore = { x: 1, y: 70, z: 1 };
  blocks.set(key(ore), "iron_ore");
  const sight = {
    ...view,
    self: {
      ...view.self,
      equipment: { hand: { name: "iron_pickaxe", durability: 100 } },
    },
    perception: {
      ...view.perception,
      blocks: [{ name: "iron_ore", position: { ...ore, dimension } }],
    },
  } as unknown as PlayerBodyObservation;
  const next = (room = plan()) =>
    room.provision(position === origin ? sight : view, () => false);
  const s = state();
  s.replant = { position: plot, dimension };
  s.locks = ["place"];
  store.writeRoom(s);
  expect(next()?.op).toMatchObject({ kind: "dig", position: ore });
  s.locks = [];
  for (const a of [plot, soil]) {
    s.zones = [{ id: 1, dimension, kind: "protect", a, b: a }];
    store.writeRoom(s);
    expect(next()?.op).toMatchObject({ kind: "dig", position: ore });
  }
  s.zones = [];
  store.writeRoom(s);
  const leg = {
    kind: "move_to",
    position: { x: 17.5, y: 72, z: 0.5 },
    range: 0.65,
  };
  expect(next()?.op).toMatchObject(leg);
  position = { ...bank, y: 70 };
  expect(next()?.op).toMatchObject(leg);
  position = bank;
  for (let i = 0; i < 2; i++) {
    const room = plan();
    const sow = next(room);
    expect(sow?.op).toMatchObject({
      kind: "place",
      item: "wheat_seeds",
      position: plot,
    });
    if (!sow) throw Error();
    await room.supply(
      sow,
      async () => null,
      () => true,
    );
  }
  position = origin;
  for (let i = 0; i < 3; i++)
    expect(next()?.op).toMatchObject({ kind: "dig", position: ore });
  const saved = state();
  expect(saved.replant?.position).toEqual(plot);
  const miss = saved.workMisses?.find((m) => m.count === 2);
  if (!miss) throw Error();
  miss.at -= 301000;
  store.writeRoom(saved);
  expect(next()?.op).toMatchObject(leg);
});

it("resumes food work after losing seeds without losing either unplanted cell on restart", async () => {
  const { store, world, agent, state } = setup();
  const empty = { ...origin, x: 48 };
  const ripe = { ...empty, z: 1 };
  const anchor = { ...empty, y: 69 };
  const s = state();
  s.landmarks = { home: origin };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  s.replant = { dimension: "overworld", position: empty };
  store.writeRoom(s);
  const planted = new Set([key(ripe)]);
  let x = 0,
    seeds = 0,
    safe = true,
    tick = 400;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x },
      tick,
      health: 9.5,
      food: 17,
      stock: { wheat_seeds: seeds, stone_hoe: 1, rotten_flesh: 1 },
    }),
    block: (p: Point) =>
      p.y === 69
        ? p.x === 48
          ? "farmland"
          : "grass_block"
        : planted.has(key(p))
          ? "wheat"
          : "air",
    foodCrops: () => (x > 40 && planted.has(key(ripe)) ? [ripe] : []),
    safeApproach: (_p: Point, purpose?: string) => safe && purpose === "supply",
    cropAge: () => 7,
  };
  const room = () => new ControlRoom(store, w, agent);
  const observed = {
    ...view,
    perception: {
      ...view.perception,
      nearbyHostiles: {
        entities: [],
        candidateSearchMayBeTruncated: false,
        omittedEntityCandidates: 0,
      },
    },
  } as unknown as PlayerBodyObservation;
  const next = (r = room()) => r.provision(observed, () => false);
  safe = false;
  expect(next()?.op?.kind).toBe("move_to");
  safe = true;
  tick = 15000;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  tick = 400;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  x = 46;
  const r = room(),
    harvest = next(r);
  expect(harvest?.op).toEqual({ kind: "dig", position: ripe });
  if (!harvest) throw Error();
  await r.supply(
    harvest,
    async () => {
      planted.clear();
      seeds = 2;
      return view;
    },
    () => true,
  );
  for (const position of [empty, ripe]) {
    const after = room(),
      sow = next(after);
    expect(sow?.op).toMatchObject({
      kind: "place",
      position,
      item: "wheat_seeds",
    });
    if (!sow) throw Error();
    await after.supply(
      sow,
      async () => {
        planted.add(key(position));
        seeds--;
        return view;
      },
      () => true,
    );
  }
  expect(state().replant).toBeUndefined();
});

it("uses short safe legs to return to known crops when rest cannot restore health", () => {
  const { store, world, agent, state } = setup();
  const anchor = { x: 44, y: 69, z: 0 };
  const s = state();
  s.landmarks = { home: origin };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  store.writeRoom(s);
  let wheat = 0,
    x = 0,
    tick = 400,
    food = 17,
    health = 7,
    rain = false,
    thunder = false,
    safe = true,
    seen = false;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x },
      stock: { wheat },
      rain,
      tick,
      food,
      health,
    }),
    block: (p: Point) =>
      p.x === 44 && seen
        ? p.y === 70
          ? "wheat"
          : "farmland"
        : p.y === 69
          ? "grass_block"
          : "air",
    foodCrops: () => (seen ? [{ ...anchor, y: 70 }] : []),
    cropAge: () => 7,
    safeApproach: () => safe,
    thunderstorm: () => thunder,
  };
  const observed = {
    ...view,
    perception: {
      ...view.perception,
      nearbyHostiles: {
        entities: [],
        candidateSearchMayBeTruncated: false,
        omittedEntityCandidates: 0,
      },
    },
  } as unknown as PlayerBodyObservation;
  const next = () =>
    new ControlRoom(store, w, agent).provision(observed, () => false);
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  rain = true;
  expect(
    new ControlRoom(store, w, agent).provision(view, () => false),
  ).toHaveProperty("op.kind", "move_to");
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  thunder = true;
  expect(next()?.op?.kind).toBe("move_to");
  thunder = false;
  const danger = {
    ...view,
    perception: {
      ...view.perception,
      nearbyHostiles: {
        ...observed.perception.nearbyHostiles,
        entities: [{ health: 20, distance: 14 }],
      },
    },
  } as unknown as PlayerBodyObservation;
  expect(
    new ControlRoom(store, w, agent).provision(danger, () => false),
  ).toHaveProperty("op.kind", "move_to");
  safe = false;
  expect(next()?.op?.kind).toBe("move_to");
  safe = true;
  tick = 14000;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  tick = 400;
  food = 19;
  expect(next()?.op?.kind).toBe("move_to");
  food = 17;
  health = 3;
  expect(next()?.op?.kind).toBe("move_to");
  health = 7;
  s.zones = [
    { id: 1, dimension: "overworld", kind: "protect", a: anchor, b: anchor },
  ];
  store.writeRoom(s);
  const detour = next();
  expect(detour?.op?.kind).toBe("move_to");
  expect(detour).toHaveProperty("survey");
  expect(detour?.visitField).not.toBe(true);
  s.zones = [];
  store.writeRoom(s);
  x = 22;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 44.5 } });
  wheat = 17;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 0.5 } });
  wheat = 2;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 44.5 } });
  x = 42;
  seen = true;
  expect(next()?.op).toMatchObject({ kind: "dig", position: { x: 44, y: 70 } });
  food = 20;
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { x: 20.5 },
  });
});

it.each([0, 2, 3])(
  "resumes iron work with a packed kit and %i ingots during a torch order",
  (ingots) => {
    const { store, world, agent, state } = setup();
    const observed = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
    } as unknown as PlayerBodyObservation;
    const s = state();
    s.landmarks = { home: origin };
    s.experience = initialExperience("overworld", Date.now());
    if (ingots) s.experience.method = "装備の製作";
    else s.experience.alarm = "鉄の工程が15分停滞";
    prepare(s, { ...world.context(), stock: {} }, Date.now());
    expect(remaining(s)).toBe(128);
    store.writeRoom(s);
    const stock = {
      bread: 10,
      iron_ingot: ingots,
      stone_pickaxe: 1,
      iron_sword: 1,
      stone_axe: 1,
      stick: 4,
      torch: 63,
      charcoal: 2,
      oak_planks: 2,
    };
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position: { ...origin, x: 17 },
        stock,
      }),
      block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
      safeApproach: () => true,
      recipe: survey.recipe.bind(survey),
    };
    const next = () =>
      new ControlRoom(store, w, agent).provision(observed, () => false);
    for (const charcoal of [2, 0]) {
      stock.charcoal = charcoal;
      const leg = next();
      expect(leg?.op?.kind).toBe("move_to");
      expect(leg?.trace?.route).toContain("防具の材料を探索");
    }
    stock.charcoal = 2;
    expect(remaining(state())).toBe(128);
    stock.torch = 3;
    expect(next()?.op).toMatchObject({ kind: "craft", item: "torch" });
  },
);

it("searches beyond completed work for armour before making a spare wooden shovel", () => {
  const { store, world, agent, state } = setup();
  const observed = {
    ...view,
    perception: { ...view.perception, blocks: [], entities: [] },
    self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
  } as unknown as PlayerBodyObservation;
  const s = state();
  s.landmarks = { home: origin };
  store.writeRoom(s);
  const stock = {
    bread: 4,
    iron_pickaxe: 1,
    iron_sword: 1,
    stone_axe: 1,
    stick: 4,
    torch: 8,
    oak_planks: 2,
  };
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x: 17 },
      stock,
    }),
    block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
    safeApproach: () => true,
    recipe: survey.recipe.bind(survey),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(observed, () => false);
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 32.5 } });
  Object.assign(stock, { raw_iron: 24, iron_ingot: 3, shield: 1 });
  const furnace = { ...origin, x: 18 };
  const batch = new ControlRoom(
    store,
    {
      ...w,
      ironSites: () => [furnace],
      block: (p) => (key(p) === key(furnace) ? "furnace" : w.block(p)),
    },
    agent,
  ).provision(observed, () => false);
  expect(batch?.op).toMatchObject({ kind: "open_window" });
});

it.each([
  [true, "iron_pickaxe"],
  [false, "iron_pickaxe"],
  [true, "stone_pickaxe"],
  [false, "stone_pickaxe"],
] as const)(
  "finishes a split smelt before upgrading tools or mining again (shield=%s, pick=%s)",
  (shield, pick) => {
    const { store, world, agent } = setup();
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const ore = { ...origin, x: 13 };
    const table = { ...origin, z: 12 };
    const stock = {
      bread: 4,
      torch: 8,
      [pick]: 1,
      iron_sword: 1,
      stone_axe: 1,
      stick: 6,
      oak_planks: 4,
      raw_iron: 24,
      iron_ingot: 3,
      ...(shield ? { shield: 1 } : {}),
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock }),
        block: (p) =>
          key(p) === key(target)
            ? "furnace"
            : key(p) === key(ore)
              ? "iron_ore"
              : key(p) === key(table)
                ? "crafting_table"
                : "air",
        safeApproach: () => true,
        recipe: survey.recipe.bind(survey),
        ironSites: () => [ore, target],
      },
      agent,
    );
    const observed = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: {
        ...view.self,
        equipment: shield ? { "off-hand": { name: "shield" } } : {},
      },
    } as unknown as PlayerBodyObservation;
    expect(room.provision(observed, () => false)).toMatchObject({
      op: { kind: "open_window" },
      input: { ore: "raw_iron", count: 6, fuel: "oak_planks", units: 4 },
    });
  },
);

it("keeps the last coal for armour instead of making more torches", () => {
  const { store, world, agent, blocks } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  blocks.set(key(target), "furnace");
  const stock = {
    bread: 12,
    torch: 1,
    coal: 1,
    stick: 2,
    iron_ingot: 2,
    raw_iron: 24,
    stone_pickaxe: 1,
    iron_sword: 1,
    stone_axe: 1,
  };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      recipe: survey.recipe.bind(survey),
      ironSites: () => [target],
    },
    agent,
  );
  expect(room.provision(view, () => false)).toMatchObject({
    op: { kind: "open_window" },
    input: { ore: "raw_iron", count: 8, fuel: "coal", units: 1 },
  });
});

it("reserves iron for successive armour pieces while a serviceable pick remains", () => {
  const { store, world, agent, blocks } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  blocks.set(key(target), "crafting_table");
  const stock: Record<string, number> = {
    stick: 4,
    stone_pickaxe: 1,
    iron_sword: 1,
    iron_ingot: 4,
    bread: 4,
    torch: 8,
  };
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false)?.op;
  expect(next()).toMatchObject({ kind: "craft", item: "iron_boots" });
  stock.iron_boots = 1;
  stock.stone_shovel = 1;
  for (const count of [1, 2, 3, 4]) {
    stock.iron_ingot = count;
    const op = next();
    if (op?.kind === "craft")
      expect(op.item).not.toMatch(/^iron_(pickaxe|shovel|hoe|axe)$/u);
  }
  stock.iron_ingot = 5;
  expect(next()).toMatchObject({ kind: "craft", item: "iron_helmet" });
  Object.assign(stock, {
    iron_helmet: 1,
    iron_chestplate: 1,
    iron_leggings: 1,
  });
  expect(next()).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
  delete stock.iron_boots;
  delete stock.stone_pickaxe;
  expect(next()).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
});

it.each([
  { x: 5, y: 0, safe: true, pickup: true },
  { x: 17, y: -6, safe: true, pickup: false },
  { x: 12, y: 0, safe: true, pickup: false },
  { x: 3, y: -3, safe: true, pickup: false },
  { x: 4, y: 0, safe: false, pickup: true },
])(
  "keeps mining unless a spare stick is on a short detour ($x, $y, $safe)",
  ({ x, y, safe, pickup }) => {
    const { store, world, agent } = setup();
    const stock = {
      iron_pickaxe: 1,
      iron_sword: 1,
      bread: 4,
      raw_iron: 1,
      torch: 5,
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock }),
        block: (p) => (key(p) === key(target) ? "iron_ore" : "air"),
        ironSites: () => [target],
        safeApproach: (p) => key(p) === key(target) || safe,
      },
      agent,
    );
    const position = { ...origin, x, y: origin.y + y, dimension: "overworld" };
    const observed = {
      ...view,
      self: { ...view.self, equipment: { hand: { name: "iron_pickaxe" } } },
      perception: {
        ...view.perception,
        entities: [],
        blocks: [],
        nearbyDroppedItems: {
          entities: [
            {
              id: 17,
              position,
              distance: Math.hypot(x, y),
              droppedItem: { name: "stick", count: 2 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    expect(room.provision(observed, () => false)?.op).toMatchObject(
      pickup
        ? { kind: "collect_item", entityId: 17 }
        : { kind: "dig", position: target },
    );
  },
);

it("keeps carried ore on the way to the furnace after a failed pickup expires", async () => {
  const { store, world, agent } = setup();
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  const stock = {
    bread: 4,
    torch: 8,
    iron_pickaxe: 1,
    iron_sword: 1,
    stone_axe: 1,
    stick: 6,
    oak_planks: 4,
    raw_iron: 24,
    shield: 1,
  };
  let position = { ...origin, x: 12, y: origin.y - 10 };
  let safe = true;
  let health = 20;
  const protectedDrop = { ...origin, x: 4 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { ...origin, x: 16 } },
      zones: [
        {
          id: 1,
          dimension: "overworld",
          kind: "protect",
          a: protectedDrop,
          b: protectedDrop,
        },
      ],
    }),
  );
  const distantChest = { ...origin, y: origin.y - 70 };
  let discovered = false;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock, position, health }),
      ironSites: () => [target],
      baseChests: () => (discovered ? [distantChest] : []),
      block: (p) =>
        key(p) === key(distantChest)
          ? "chest"
          : key(p) === key(target)
            ? "furnace"
            : "air",
      safeApproach: (p) => key(p) === key(target) || safe,
    },
    agent,
  );
  const below = { ...position, x: 13 };
  const next = (...points: Point[]) =>
    room.provision(
      {
        ...view,
        self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
        perception: {
          ...view.perception,
          entities: [],
          blocks: [],
          nearbyDroppedItems: {
            entities: points.map((p) => ({
              id: p === below ? 17 : 18,
              position: { ...p, dimension: "overworld" },
              distance: Math.hypot(p.x - position.x, p.y - position.y),
              droppedItem: { name: "raw_iron", count: 1 },
            })),
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  try {
    const missed = next(below);
    expect(missed?.op).toEqual({ kind: "collect_item", entityId: 17 });
    if (!missed) throw Error();
    await room.supply(
      missed,
      async () => null,
      () => true,
    );
    clock.mockReturnValue(start + 10000);
    expect(next(below)?.op?.kind).not.toBe("collect_item");
    await room.supply(
      {
        survey: origin,
        via: true,
        returning: true,
        phase: "製錬の帰路",
        op: { kind: "move_to", position: origin, range: 1.5 },
      },
      async () => {
        position = origin;
        return view;
      },
      () => true,
    );
    discovered = true;
    clock.mockReturnValue(start + 73000);
    expect(next(below)?.op?.kind).toBe("open_window");
    expect(room.decisions[0]?.checks).toContainEqual(
      expect.objectContaining({
        detail: "階下の原料・拾得失敗後の逆行を回避",
        blocked: true,
      }),
    );
    const near = { ...origin, x: 3 };
    expect(next(below, near)?.op).toEqual({
      kind: "collect_item",
      entityId: 18,
    });
    safe = false;
    expect(next(near)?.op?.kind).toBe("collect_item");
    safe = true;
    expect(next(protectedDrop)?.op?.kind).toBe("open_window");
    health = 9;
    expect(next(near)?.op).toMatchObject({
      kind: "move_to",
      position: { x: 16.5 },
    });
    health = 20;
    // Once out of sight the old miss is no longer evidence. The return
    // itself still rules out descending to a newly observed item.
    expect(next(below)?.op?.kind).toBe("open_window");
    expect(room.decisions[0]?.checks).toContainEqual(
      expect.objectContaining({ detail: "階下の原料・携行分の持ち帰りを優先" }),
    );
    stock.raw_iron = 2;
    expect(next(below)?.op?.kind).not.toBe("collect_item");
    expect(room.decisions[0]?.checks).toContainEqual(
      expect.objectContaining({ detail: "階下の原料・携行分の持ち帰りを優先" }),
    );
    stock.raw_iron = 0;
    clock.mockReturnValue(start + 80000);
    expect(next(below)?.op).toMatchObject({
      kind: "move_to",
      position: { y: distantChest.y },
    });
    discovered = false;
    clock.mockReturnValue(start + 110000);
    expect(next(below)?.op).toEqual({ kind: "collect_item", entityId: 17 });
  } finally {
    clock.mockRestore();
  }
});

it.each([12541, 14000])(
  "stops rotating distant beds after two failed routes from a repaired hollow at tick %i",
  async (tick) => {
    const { store, world, agent, blocks } = setup();
    const clock = vi.spyOn(Date, "now");
    const start = Date.now();
    let position = { ...origin, x: 0.5, z: 0.5 };
    const beds = Array.from({ length: 18 }, (_, i) => {
      const head = { x: -8, y: origin.y + 2, z: -14 - i };
      return { head, foot: head, indoor: true, occupied: false, unsafe: false };
    });
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, tick }),
        beds: () => beds,
        safeApproach: (p) => p.x !== -1,
      },
      agent,
    );
    const set = (x: number, y: number, z: number, b: string) =>
      blocks.set(key({ x, y: origin.y + y, z }), b);
    set(1, 0, 0, "dirt");
    set(1, 0, 1, "dirt");
    set(0, 0, -1, "grass_block");
    set(-1, 0, 0, "dirt");
    set(0, 0, 1, "water");
    set(0, 2, -1, "oak_fence");
    try {
      for (let k = 0; k < 2; k++) {
        clock.mockReturnValue(start + 1000 * k);
        const a = room.provision(view, () => false);
        expect(a?.op).toMatchObject({ kind: "move_to", position: { x: -7.5 } });
        if (!a) throw Error();
        await room.supply(
          a,
          async () => null,
          () => true,
        );
      }
      clock.mockReturnValue(start + 3000);
      const step = room.provision(view, () => false);
      expect(step?.op).toMatchObject({
        kind: "move_to",
        position: { x: 1.5, y: origin.y + 1, z: 0.5 },
        range: 0.65,
      });
      if (!step) throw Error();
      await room.supply(
        step,
        async () => null,
        () => true,
      );
      clock.mockReturnValue(start + 5000);
      expect(room.provision(view, () => false)?.op).toMatchObject({
        kind: "move_to",
        position: { x: -0.5, y: origin.y + 1 },
      });
      clock.mockReturnValue(start + 27000);
      const nearby = beds[3];
      if (!nearby) throw Error();
      position = { ...nearby.head, x: -7.5 };
      tick = 14000;
      expect(room.provision(view, () => false)?.op).toMatchObject({
        kind: "sleep",
        position: nearby.head,
      });
    } finally {
      clock.mockRestore();
    }
  },
);

it.each(["arrival", "short", "elsewhere", "interrupted"] as const)(
  "saves a witnessed patrol visit before retreat (%s)",
  async (condition) => {
    const { room, add, state } = setup();
    const end = { ...origin, x: 12 };
    await add({ kind: "patrol", route: [end, { ...origin, x: 5 }] });
    const job = room.ready();
    if (!job) throw Error();
    const captured: Point[] = [];
    const run = () =>
      room.run(
        job,
        view,
        async (op) => {
          if (op.kind !== "move_to") throw Error();
          captured.push(op.position);
          const dimension =
            condition === "elsewhere" ? "the_nether" : "overworld";
          return condition === "interrupted"
            ? null
            : {
                ...view,
                dimension,
                self: {
                  ...view.self,
                  position: {
                    ...op.position,
                    dimension,
                    x: condition === "short" ? 10 : op.position.x,
                  },
                },
              };
        },
        () => true,
      );
    await run();
    expect(state().jobs[0]?.cursor).toBe(condition === "arrival" ? 1 : 0);
    // The next observation already puts the player back at the origin.
    if (condition === "arrival") {
      await run();
      expect(captured.map((p) => p.x)).toEqual([12.5, 5.5]);
      expect(state().jobs[0]?.cursor).toBe(2);
    }
  },
);
it("preserves a patrol through repeated defensive interruptions without hiding a real stall", async () => {
  const { room, add, state } = setup();
  await add({ kind: "patrol", route: [{ ...origin, x: 12 }, target] });
  const j = room.ready();
  if (!j) throw Error();
  for (let i = 0; i < 6; i++) {
    let current = true;
    await room.run(
      j,
      view,
      async () => {
        current = false;
        return null;
      },
      () => current,
    );
  }
  expect(state().jobs[0]).toMatchObject({
    cursor: 0,
    tries: 0,
    status: "working",
  });
  // A move that completes without making any progress still counts.
  const stationary = vi.fn(async () => view);
  for (let i = 0; i < 4; i++) await room.run(j, view, stationary, () => true);
  expect(state().jobs[0]?.status).toBe("working");
  await room.run(j, view, stationary, () => true);
  expect(stationary).toHaveBeenCalledTimes(4);
  expect(state().jobs[0]).toMatchObject({ cursor: 0, status: "waiting" });
});
it("pauses at the exact unvisited patrol point when a fence cuts off the route", async () => {
  const { room, add, state, blocks } = setup();
  for (let x = 0; x <= 46; x++)
    blocks.set(key({ x, y: 69, z: 0 }), "grass_block");
  blocks.set(key({ ...origin, x: 1 }), "oak_fence");
  await add({ kind: "patrol", route: [origin, { ...origin, x: 45 }] });
  const job = room.ready();
  if (!job) throw Error();
  const execute = vi.fn(async () => null);
  for (let i = 0; i < 3; i++) await room.run(job, view, execute, () => true);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(state().jobs[0]).toMatchObject({ cursor: 1, status: "waiting" });
  expect(state().jobs[0]?.phase).toContain("2地点目");
  expect(room.ready()).toBeUndefined();
});

it.each(["clear", "blocked", "denied", "hazard"] as const)(
  "checks a bounded patrol detour and preserves the route order (%s)",
  async (condition) => {
    const { room, add, state, blocks, world, send } = setup();
    const end = { ...origin, x: 12 };
    for (let x = 0; x <= 12; x++)
      for (let z = 0; z <= 2; z++)
        blocks.set(key({ x, y: 69, z }), "grass_block");
    for (let z = 0; z <= 1; z++)
      blocks.set(key({ x: 1, y: 70, z }), "cobblestone_wall");
    if (condition === "denied")
      await send({
        op: "zone",
        zone: {
          kind: "deny",
          a: { ...origin, x: 1, z: 2 },
          b: { ...origin, x: 1, z: 2 },
        },
      });
    Object.assign(world, { safeApproach: () => condition !== "hazard" });
    await add({ kind: "patrol", route: [end, target] });
    const j = room.ready();
    if (!j) throw Error();
    const calls: Point[] = [];
    const execute = async (op: PlayerOperation) => {
      if (op.kind !== "move_to") throw Error();
      calls.push(op.position);
      if (calls.length === 1 || condition === "blocked") return null;
      const ctx = world.context();
      world.context = () => ({ ...ctx, position: op.position });
      return view;
    };
    const run = () => room.run(j, view, execute, () => true);
    await run();
    await run();
    expect(state().jobs[0]?.cursor).toBe(0);
    if (condition === "denied") {
      expect(calls).toHaveLength(1);
      expect(state().jobs[0]?.status).toBe("waiting");
      return;
    }
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toEqual(calls[0]);
    if (condition === "blocked") {
      expect(state().jobs[0]?.status).toBe("waiting");
      return;
    }
    await run();
    expect(calls[2]).toEqual(calls[0]);
    await run();
    expect(state().jobs[0]).toMatchObject({ cursor: 1, tries: 0 });
    await run();
    await run();
    await run();
    expect(state().jobs[0]?.status).toBe("done");
  },
);

it.each([
  "recent loss",
  "occupied",
  "approach",
  "hostile",
  "thunder",
  "outward step",
])(
  "does not leave the base for a distant free bed at night after %s",
  (reason) => {
    const { store, world, agent } = setup();
    const state = roomSchema.parse(store.readRoom());
    state.landmarks = { home: origin };
    if (reason === "recent loss")
      state.losses = [
        { dimension: "overworld", at: Date.now(), site: origin, failed: false },
      ];
    store.writeRoom(state);
    const bed = (x: number) => ({
      head: { ...origin, x },
      foot: { ...origin, x, z: 1 },
      indoor: true,
      unsafe: false,
      occupied: false,
    });
    const near = bed(1),
      far = bed(reason === "outward step" ? 33 : 61);
    near.unsafe = reason === "hostile";
    near.occupied = reason === "occupied";
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position: { ...origin, x: 13 },
        tick: reason === "thunder" ? 4000 : 19340,
      }),
      beds: () => [far, near],
      thunderstorm: () => reason === "thunder",
      safeApproach: (p: Point) => p.x > 10 || reason !== "approach",
    };
    const next = () =>
      new ControlRoom(store, w, agent).provision(
        view,
        (p) => (reason === "thunder" || reason === "outward step") && p.x < 10,
      );
    expect(next()?.op ?? {}).not.toMatchObject({
      kind: "move_to",
      position: { x: far.head.x + 0.5 },
    });
    near.occupied = near.unsafe = false;
    state.losses = [];
    store.writeRoom(state);
    w.safeApproach = () => true;
    expect(
      new ControlRoom(store, w, agent).provision(view, () => false)?.op,
    ).toMatchObject({ kind: "move_to", position: { x: 1.5 } });
  },
);

it.each([20, 11])(
  "starts a riverside field without a farming order or a remembered crop at health %i",
  (health) => {
    const { store, world, blocks, state, agent } = setup();
    const s = state();
    const water = { ...origin, x: 5, y: 69 },
      grass = { ...origin, x: 1 };
    s.landmarks = { home: { ...origin, x: -6 } };
    blocks.set(key(water), "water");
    blocks.set(key(grass), "short_grass");
    blocks.set(key({ ...grass, y: 69 }), "grass_block");
    const plots: Point[] = [];
    for (const x of [2, 3])
      for (const z of [0, 1]) {
        const p = { x, y: 69, z };
        plots.push(p);
        blocks.set(key(p), "grass_block");
      }
    let position = origin;
    const stock = { stone_hoe: 1, wheat_seeds: 0 };
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position,
        food: 10,
        health,
        stock,
      }),
      fieldWater: () => [water],
      seedGrass: () => [grass],
    };
    const next = (danger = false) => {
      store.writeRoom(s);
      return new ControlRoom(store, w, agent).provision(view, () => danger);
    };
    const first = plots[0];
    if (!first) throw Error("Missing first plot");
    const cut = { kind: "dig", position: grass };
    expect(next()?.op).toEqual(cut);
    s.landmarks = { home: { ...origin, x: -6, y: 87 } };
    expect(next()?.op).toEqual(cut);
    expect(store.readRoom()).not.toHaveProperty("garden");
    expect(next(true)?.op).not.toEqual(cut);
    s.locks = ["place"];
    expect(next()?.op).not.toEqual(cut);
    s.locks = [];
    blocks.set(key(water), "air");
    expect(next()?.op).not.toEqual(cut);
    blocks.set(key(water), "water");
    blocks.set(key(first), "dirt_path");
    expect(next()?.op).not.toEqual(cut);
    blocks.set(key(first), "grass_block");
    s.zones = [
      {
        kind: "protect",
        dimension: "overworld",
        a: { x: 2, y: 69, z: 0 },
        b: { x: 3, y: 70, z: 1 },
        id: 1,
      },
    ];
    expect(next()?.op).not.toEqual(cut);
    s.zones = [];
    stock.wheat_seeds = 1;
    expect(next()?.op).toMatchObject({ kind: "move_to", range: 1 });
    position = { ...origin, x: 1 };
    expect(next()?.op).toMatchObject({ kind: "equip", item: "stone_hoe" });
    // Reaching the bank beyond the return radius must not cancel tilling.
    position = { ...origin, x: 3 };
    expect(next()?.op).toMatchObject({ kind: "equip", item: "stone_hoe" });
    s.garden = { dimension: "overworld", anchor: first, plots };
    stock.wheat_seeds = 0;
    expect(next()?.op).not.toEqual(cut);
  },
);

it.each([false, true])(
  "avoids blind travel while hurt but follows visible food (return %s)",
  async (returned) => {
    const { store, world, agent, state } = setup();
    const s = state();
    s.landmarks = { home: origin };
    store.writeRoom(s);
    const crop = { ...origin, x: 13 };
    let position = origin,
      food = 13,
      health = 20,
      ripe = false;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, health, food }),
        safeApproach: () => true,
        block: (p: Point) =>
          ripe && p.x === crop.x && p.z === 0 && p.y === 70
            ? "wheat"
            : p.y === 69
              ? p.x === crop.x && p.z === 0
                ? "farmland"
                : "grass_block"
              : "air",
        foodCrops: () => (ripe ? [crop] : []),
        cropAge: () => 7,
      },
      agent,
    );
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => {
      clock.mockRestore();
    });
    const next = () => room.provision(view, () => false);
    if (returned) {
      for (const back of [false, true]) {
        const step = next();
        if (!step || step.op?.kind !== "move_to") throw Error("missing trip");
        expect(step).toMatchObject({ returning: back });
        const to = step.op.position;
        await room.supply(
          step,
          async () => {
            position = to;
            return view;
          },
          () => true,
        );
      }
      clock.mockReturnValue(Date.now() + 25000);
    }
    health = 7.3;
    food = 18;
    expect(next()?.op?.kind).not.toBe("move_to");
    clock.mockReturnValue(Date.now() + 6000);
    health = 5;
    food = 8;
    expect(next()?.op?.kind).not.toBe("move_to");
    clock.mockReturnValue(Date.now() + 6000);
    ripe = true;
    expect(next()).toMatchObject({
      expectedBlock: "wheat",
      op: { kind: "move_to" },
    });
    position = { ...origin, x: 11 };
    expect(next()?.op).toMatchObject({ kind: "dig", position: crop });
    ripe = false;
    health = food = 20;
    position = origin;
    clock.mockReturnValue(Date.now() + 200000);
    expect(next()).toMatchObject({ returning: false });
  },
);

it("forages without a known field before leaving shelter for an iron tool", () => {
  const { store, world, blocks, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const home = origin,
    table = { ...origin, x: -9 },
    bush = { ...origin, x: 3 };
  const s = state();
  s.landmarks = { home };
  blocks.set(key(table), "crafting_table");
  blocks.set(key(bush), "sweet_berry_bush");
  let health = 4,
    food = 6,
    berries = true;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      health,
      food,
      stock: { iron_ingot: 3, stick: 2, torch: 16 },
    }),
    recipe: survey.recipe.bind(survey),
    ripeBerries: () => (berries ? [bush] : []),
  };
  const next = (danger = false) => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => danger);
  };
  const outside = { kind: "move_to", position: { x: -8.5, y: 70, z: 0.5 } };
  const first = next();
  expect(first?.op).toMatchObject({ kind: "use", target: { position: bush } });
  s.locks = ["use"];
  expect(next()?.op?.kind).not.toBe("use");
  s.locks = [];
  expect(next(true)?.op?.kind).not.toBe("use");
  berries = false;
  expect(next()?.op ?? {}).not.toMatchObject(outside);
  food = health = 20;
  expect(next()?.op).toMatchObject(outside);
});

it("rechecks the existing surface bench after stepping past the local scan to eat", () => {
  const { store, world, blocks, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const s = state();
  s.landmarks = { home: origin };
  let position = { ...origin, x: 2.5, z: 0.5 };
  const table = { ...origin, x: -9 };
  blocks.set(key(table), "crafting_table");
  let food = 17;
  let benches = [table];
  const next = () => {
    store.writeRoom(s);
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          food,
          health: 5,
          stock: { iron_ingot: 3, stick: 2, torch: 16 },
        }),
        recipe: survey.recipe.bind(survey),
        craftingTables: () => benches,
      },
      agent,
    );
    return room.provision(view, () => false)?.op ?? {};
  };
  const go = { kind: "move_to", position: { ...table, x: -8.5, z: 0.5 } };
  expect(next()).not.toMatchObject(go);
  food = 20;
  expect(next()).toMatchObject(go);
  // Already in reach of the table, just outside the retreat radius.
  position = { ...origin, x: -8.5, z: 0.5 };
  expect(next()).toMatchObject({ kind: "craft" });
  food = 17;
  expect(next()).toMatchObject({ kind: "move_to", position: { x: 0.5 } });
  food = 20;
  position = { ...origin, x: 2.5, z: 0.5 };
  s.locks = ["move_to"];
  expect(next()).not.toMatchObject(go);
  s.locks = [];
  s.zones = [
    { kind: "protect", dimension: "overworld", a: table, b: table, id: 1 },
  ];
  expect(next()).not.toMatchObject(go);
  s.zones = [];
  blocks.delete(key(table));
  expect(next()).not.toMatchObject(go);
  const far = { ...origin, x: -58 };
  blocks.set(key(far), "crafting_table");
  benches = [far];
  expect(next()).not.toMatchObject({ kind: "move_to", position: { x: -57.5 } });
});

it.each(["ground", "scaffold", "away"])(
  "interrupts a live harvest for a distant food plot after injury (%s)",
  async (mode) => {
    const raised = mode === "scaffold";
    const { store, state, world, blocks, agent } = setup();
    const anchor = { x: 127, y: 69, z: 0 };
    const s = state();
    s.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    if (mode === "away") s.landmarks = { home: { ...origin, x: -92 } };
    store.writeRoom(s);
    const crop = { ...origin, x: 12 };
    const root = { ...origin, x: 3 };
    const at = (dy: number) => ({ ...root, y: root.y + dy });
    for (let i = 0; i < 9; i++) blocks.set(key(at(i)), "oak_log");
    blocks.set(key(at(9)), "oak_leaves");
    blocks.set(key({ ...origin, z: 2 }), "crafting_table");
    const survey = new Survey(
      () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
      "test",
    );
    const stock = { dirt: 8, oak_log: 0, wooden_axe: 1, stick: 2 };
    let position = origin,
      health = 20;
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position,
        health,
        food: 16,
        stock: { ...stock },
      }),
      recipe: survey.recipe.bind(survey),
      block: (p: Point) =>
        p.y === 69
          ? p.x === crop.x
            ? "farmland"
            : "grass_block"
          : world.block(p),
      visibleFloor: (p: Point) =>
        p.y === 70 || world.block({ ...p, y: p.y - 1 }) !== "air",
      trees: () => [root],
      foodCrops: () => (blocks.has(key(crop)) ? [crop] : []),
      cropAge: () => 7,
    };
    const room = new ControlRoom(store, w, agent);
    const next = () => room.provision(view, () => false);
    const run = async (a: ReturnType<typeof next>) => {
      if (!a?.harvest) throw Error("Expected a live harvest");
      await room.supply(
        a,
        async (op, _, expected, confirm) => {
          if (op.kind === "move_to") position = op.position;
          else if (op.kind === "place") {
            expect(op.item).toBe("dirt");
            blocks.set(key(op.position), op.item);
            stock.dirt--;
          } else if (op.kind === "dig") {
            expect(confirm?.()).toBe(true);
            expect(w.block(op.position)).toBe(expected);
            if (expected === "oak_log") stock.oak_log++;
            blocks.delete(key(op.position));
          } else throw Error("Unexpected harvest operation");
          return view;
        },
        () => true,
      );
    };
    await run(timberStep(w, w.context(), "tree", () => true));
    expect(stock.oak_log).toBe(1);
    if (raised) {
      for (let i = 0; i < 12 && stock.dirt === 8; i++) await run(next());
      expect(stock.dirt).toBe(7);
    }
    // With the very same hunger, a healthy player would continue the crown.
    const ready = room.provision(view, () => false, "preview");
    expect(ready?.harvest?.root).toEqual(root);
    expect(ready?.op?.kind).toBe(raised ? "place" : "dig");
    health = 5;
    if (raised) {
      blocks.set(key(crop), "wheat");
      const foot = { ...root, x: root.x + 1 };
      const recover = next();
      expect(recover?.op).toEqual({ kind: "dig", position: foot });
      await run(recover);
      expect(w.block(foot)).toBe("air");
      expect(room.provision(view, () => false, "preview")?.expectedBlock).toBe(
        "wheat",
      );
      blocks.delete(key(crop));
    }
    const leg = next();
    expect(leg).toMatchObject({ visitField: false, op: { kind: "move_to" } });
    if (leg?.op?.kind !== "move_to") throw Error("Missing recovery leg");
    expect(leg.op.position.x - position.x).toBeGreaterThanOrEqual(5);
    expect(w.block(at(8))).toBe("oak_log");
    expect(w.block(root)).toBe("oak_log");
    const site = position;
    position = { ...origin, x: 125 };
    health = 20;
    expect(next()?.harvest).toBeUndefined();
    position = site;
    const resumed = next();
    expect(resumed?.harvest?.root).toEqual(root);
    expect(resumed?.op?.kind).toBe(raised ? "place" : "dig");
  },
);

it.each([
  "selection",
  "preview",
  "changed",
  "late-change",
  "filled",
  "blocked",
  "interrupted",
  "inspect",
  "short",
] as const)(
  "keeps the first reserve goal through the last face check (%s)",
  async (mode) => {
    const { store, world, blocks, agent, state } = setup();
    const s = state();
    const bed = { ...origin, x: -2 };
    const position = { x: 18, y: 52, z: 0 };
    const face = { x: 19, y: 53, z: 0 };
    const e = initialExperience("overworld", Date.now());
    e.alarm = "無収穫の調査が継続";
    s.landmarks = { home: origin, bed };
    s.experience = e;
    if (mode === "blocked") s.locks = ["dig"];
    store.writeRoom(s);
    blocks.set(key(bed), "red_bed");
    blocks.set(key(origin), "chest");
    blocks.set(key(position), "torch");
    for (let x = 18; x <= 21; x++)
      for (
        let y = 50;
        y <= (x === 18 || (mode === "inspect" && x === 19) ? 51 : 55);
        y++
      )
        blocks.set(key({ x, y, z: 0 }), "stone");
    const stock = {
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_sword: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      torch: 128,
      bread: 24,
      iron_ingot: 4,
      raw_iron: 9,
      iron_block: 8,
    };
    const w = {
      ...world,
      blockLight: () => 12,
      visibleFloor: () => true,
      safeApproach: () => true,
      context: () => ({ ...world.context(), position, stock }),
    };
    const room = new ControlRoom(store, w, agent);
    const gear = (name: string) => ({ name, count: 1, durability: 100 });
    const v = {
      ...view,
      self: {
        ...view.self,
        position,
        equipment: {
          hand: gear("iron_pickaxe"),
          "off-hand": gear("shield"),
          head: gear("iron_helmet"),
          torso: gear("iron_chestplate"),
          legs: gear("iron_leggings"),
          feet: gear("iron_boots"),
        },
      },
    } as unknown as PlayerBodyObservation;
    await room.supply(
      {
        phase: "survey",
        survey: position,
        restartFrom: origin,
        stairSteps: 18,
        returning: false,
        op: {
          kind: "move_to",
          position: { ...position, x: 18.5, z: 0.5 },
          range: 0.45,
        },
      },
      async () => v,
      () => true,
    );
    if (mode === "preview") room.provision(v, () => false, "preview");
    if (mode === "filled") stock.iron_ingot += 43;
    if (mode === "short") stock.iron_ingot += 42;
    const action = room.provision(v, () => false, "selection");
    if (mode === "blocked" || mode === "filled") {
      expect(action?.probe).toBeUndefined();
      if (mode === "filled") expect(state().experience?.alarm).toBe("");
      return;
    }
    if (mode === "inspect")
      expect(action).toMatchObject({
        inspectFace: true,
        survey: { ...position, x: 19 },
        op: { kind: "move_to" },
      });
    else expect(action?.op).toEqual({ kind: "dig", position: face });
    if (!action) throw Error();
    if (mode === "changed") blocks.set(key(face), "glass");
    const dispatch = vi.fn<Parameters<ControlRoom["supply"]>[1]>(
      async (op, _phase, _expected, confirmDig) => {
        if (op.kind === "dig") {
          expect(confirmDig?.()).toBe(true);
          if (mode === "late-change") {
            blocks.set(key(face), "glass");
            expect(confirmDig?.()).toBe(false);
            return null;
          }
        }
        return v;
      },
    );
    await room.supply(action, dispatch, () => mode !== "interrupted");
    expect(dispatch).toHaveBeenCalledTimes(
      mode === "changed" || mode === "interrupted" ? 0 : 1,
    );
  },
);

it("starts a first iron trip only with a stocked kit, a bed and a real reserve shortfall", async () => {
  const { store, world, blocks, agent, state, add } = setup();
  const s = state();
  const bed = { ...origin, x: -2 };
  const ore = { ...origin, x: 15 };
  s.landmarks = { home: origin, bed };
  blocks.set(key(origin), "chest");
  blocks.set(key(bed), "red_bed");
  blocks.set(key(ore), "iron_ore");
  blocks.set(key({ ...origin, y: 69 }), "iron_block");
  const stock = {
    iron_pickaxe: 1,
    iron_sword: 1,
    iron_shovel: 1,
    iron_hoe: 1,
    iron_axe: 1,
    torch: 128,
    bread: 24,
    iron_ingot: 3,
    iron_block: 1,
  };
  const observation = {
    ...view,
    self: {
      ...view.self,
      equipment: {
        hand: { name: "iron_pickaxe", durability: 100 },
        "off-hand": { name: "shield", durability: 100 },
        head: { name: "iron_helmet", durability: 100 },
        torso: { name: "iron_chestplate", durability: 100 },
        legs: { name: "iron_leggings", durability: 100 },
        feet: { name: "iron_boots", durability: 100 },
      },
    },
  } as unknown as PlayerBodyObservation;
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock }),
        ironSites: () => [ore],
      },
      agent,
    ).provision(observation, () => false);
  };
  const trip = () => next()?.op;
  expect(trip()).toMatchObject({
    kind: "move_to",
    position: { ...ore, x: 15.5, z: 0.5 },
  });
  for (const lock of ["dig", "move_to"] as const) {
    s.locks = [lock];
    expect(trip()).toBeUndefined();
  }
  s.locks = [];
  blocks.delete(key(bed));
  expect(trip()).toBeUndefined();
  blocks.set(key(bed), "red_bed");
  s.storageMemory = [
    {
      dimension: "overworld",
      position: origin,
      stock: { raw_iron: 64, iron_ingot: 52 },
      space: {},
      at: Date.now(),
    },
  ];
  expect(trip()).toBeUndefined();
  stock.iron_ingot = 2;
  expect(trip()).toMatchObject({
    kind: "move_to",
    position: { ...ore, x: 15.5, z: 0.5 },
  });
  await add({ kind: "supply", item: "cobblestone", count: 2 });
  s.jobs = state().jobs;
  expect(s.jobs).toHaveLength(1);
  expect(trip()).toBeUndefined();
});

it.each([true, false])(
  "harvests a ripe tended plot when stocked (pending patch %s) and collects after the last seed",
  async (pending) => {
    const { store, world, blocks, agent, state, add } = setup();
    const s = state();
    const soil = { x: 2, y: 69, z: 0 };
    const plant = { ...soil, y: 70 };
    const stock = {
      iron_sword: 1,
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      bread: 24,
      torch: 128,
      wheat_seeds: 1,
    };
    s.landmarks = { home: origin };
    s.garden = {
      anchor: soil,
      dimension: "overworld",
      plots: [0, 1, 2, 3].map((z) => ({ ...soil, z })),
    };
    if (pending)
      s.repairs.push({
        position: { ...origin, z: 3 },
        item: "bamboo_fence",
        evidence: "blast",
        at: Date.now() - 20000,
        dimension: "overworld",
      });
    blocks.set(key(soil), "farmland");
    blocks.set(key(plant), "wheat");
    blocks.set(key({ ...origin, y: 69, z: 3 }), "iron_block");
    let age = 7;
    const plan = (obs = view) => {
      const equipment = Object.fromEntries(
        [
          "iron_helmet",
          "iron_chestplate",
          "iron_leggings",
          "iron_boots",
          "shield",
        ].map((name, i) => [
          ["head", "torso", "legs", "feet", "off-hand"][i] ?? "off-hand",
          {
            name,
            slot: i === 4 ? 45 : 5 + i,
            itemId: i,
            count: 1,
            metadata: 0,
            durability: 100,
            maxDurability: 100,
            customName: null,
            enchantments: [],
          },
        ]),
      );
      obs = { ...obs, self: { ...obs.self, equipment } };
      store.writeRoom(s);
      return new ControlRoom(
        store,
        {
          ...world,
          context: () => ({ ...world.context(), stock }),
          cropAge: () => age,
        },
        agent,
      ).provision(obs, () => false);
    };
    expect(plan()?.op).toMatchObject({ kind: "dig", position: plant });
    age = 5;
    expect(plan()?.expectedBlock).not.toBe("wheat");
    age = 7;
    for (const lock of ["dig", "place", "move_to"] as const) {
      s.locks = [lock];
      expect(plan()?.expectedBlock).not.toBe("wheat");
    }
    s.locks = [];
    s.zones = [
      { id: 1, a: soil, b: soil, kind: "protect", dimension: "overworld" },
    ];
    expect(plan()?.expectedBlock).not.toBe("wheat");
    s.zones = [];
    stock.wheat_seeds = 0;
    expect(plan()?.expectedBlock).not.toBe("wheat");
    age = 0;
    const drops = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 22,
              position: { ...plant, dimension: "overworld" },
              distance: 2,
              droppedItem: { name: "wheat", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    expect(plan(drops)?.op).toEqual({ kind: "collect_item", entityId: 22 });
    expect(plan()?.op?.kind).not.toBe("move_to");
    age = 7;
    stock.wheat_seeds = 1;
    await add({ kind: "supply", item: "cobblestone", count: 2 });
    s.jobs = state().jobs;
    expect(s.jobs).toHaveLength(1);
    expect(plan()).toBeUndefined();
  },
);

it("reacquires a distant garden in legs without a home or a claim about crop maturity", () => {
  const { store, world, agent, state } = setup();
  const s = state();
  const anchor = { x: 127, y: 69, z: 0 };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  store.writeRoom(s);
  const plan = (x: number, food = 13, bread = 0) =>
    new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position: { ...origin, x },
          health: 5,
          food,
          stock: { bread },
        }),
        block: (p) => (p.y === 69 ? "grass_block" : "air"),
        foodCrops: () => [],
      },
      agent,
    ).provision(view, () => false, "preview");
  for (const x of [0, 43, 86]) {
    const next = plan(x);
    expect(next).toMatchObject({ visitField: false, op: { kind: "move_to" } });
    if (next?.op?.kind !== "move_to") throw Error("Missing supply leg");
    expect(next.op.position.x - x).toBeGreaterThanOrEqual(5);
    expect(Math.floor(next.op.position.x) - x).toBeLessThanOrEqual(22);
  }
  expect(plan(112)).toMatchObject({
    visitField: true,
    op: { kind: "move_to", position: { x: 127.5 } },
  });
  expect(plan(0, 19)?.visitField).toBeUndefined();
  expect(plan(0, 13, 1)?.visitField).toBeUndefined();
  s.locks.push("move_to");
  store.writeRoom(s);
  expect(plan(0)?.visitField).toBeUndefined();
});

it("chooses food and a tended field before a distant blind inspection and resumes checking after recovery", () => {
  const { store, world, agent, blocks, state } = setup();
  const chest = { ...origin, x: -28 };
  const s = state();
  const anchor = { x: 10, y: 69, z: 0 };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z: anchor.z + z })),
  };
  s.landmarks = { home: origin };
  store.writeRoom(s);
  blocks.set(key(chest), "chest");
  let health = 0.7,
    food = 17;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), health, food }),
      baseChests: () => [chest],
      foodCrops: () => [],
      safeApproach: () => true,
    },
    agent,
  );
  const next = (threat = false) =>
    room.provision(
      threat
        ? ({
            ...view,
            perception: {
              ...view.perception,
              nearbyHostiles: {
                entities: [
                  {
                    health: 20,
                    distance: 9.8,
                    position: { ...origin, x: -10, dimension: "overworld" },
                  },
                ],
              },
            },
          } as unknown as PlayerBodyObservation)
        : view,
      () => threat,
    );
  expect(next(true)).toMatchObject({ visitField: true });
  expect(next()).toMatchObject({ visitField: true });
  health = food = 20;
  expect(next(true)).not.toHaveProperty("storage");
  expect(next()).toMatchObject({ storage: { position: chest } });
});

it.each(["in reach", "known food", "only lead", "alternate"])(
  "keeps recovery options when an inspection competes with a meal (%s)",
  (mode) => {
    const { store, world, agent, blocks, state } = setup();
    const chest = { ...origin, x: mode === "in reach" ? 2 : 7 };
    const s = state();
    const anchor = { x: -10, y: 69, z: 0 };
    if (mode !== "only lead")
      s.garden = {
        dimension: "overworld",
        anchor,
        plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
      };
    s.landmarks = { home: origin };
    s.losses = [
      {
        site: { ...origin, x: 30 },
        dimension: "overworld",
        at: Date.now() - 35000,
        failed: false,
      },
    ];
    if (mode === "known food")
      s.storageMemory = [
        {
          position: chest,
          dimension: "overworld",
          at: Date.now(),
          stock: { bread: 4 },
          space: {},
        },
      ];
    store.writeRoom(s);
    blocks.set(key(chest), "chest");
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), health: 7, food: 17 }),
        baseChests: () => [chest],
        foodCrops: () => [],
      },
      agent,
    );
    const next = room.provision(view, () => false);
    if (mode === "alternate") expect(next).toMatchObject({ visitField: true });
    else if (mode === "known food")
      expect(next).toMatchObject({ take: { item: "bread" } });
    else
      expect(next).toMatchObject({
        storage: { position: chest },
        op: { kind: mode === "in reach" ? "open_window" : "move_to" },
      });
  },
);

it.each([false, true])(
  "avoids a timber round trip while recovering and resumes after eating (field %s)",
  async (field) => {
    const { store, world, agent, blocks, state } = setup();
    const s = state();
    const anchor = { x: 16, y: 69, z: 0 };
    if (field)
      s.garden = {
        dimension: "overworld",
        anchor,
        plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
      };
    s.landmarks = { home: origin };
    store.writeRoom(s);
    const trunk = { ...origin, x: 13 };
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    blocks.set(key(trunk), "birch_log");
    blocks.set(key({ ...trunk, y: 69 }), "dirt");
    blocks.set(key({ ...trunk, y: 71 }), "birch_leaves");
    let position = origin,
      health = 8,
      food = 12;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          health,
          food,
          stock: { cobblestone: 3, wheat: 2, stone_sword: 1 },
        }),
        recipe: survey.recipe.bind(survey),
        trees: () => [trunk],
        foodCrops: () => [],
        safeApproach: () => true,
      },
      agent,
    );
    const next = () => room.provision(view, () => false);
    if (field) {
      const visit = next();
      expect(visit?.visitField).toBe(true);
      if (!visit) throw Error();
      await room.supply(
        visit,
        async () => {
          position = { ...origin, x: 16 };
          return view;
        },
        () => true,
      );
    } else position = { ...origin, x: 16 };
    expect(next()?.retreat).toBe(true);
    position = origin;
    expect(next()?.timber).toBeUndefined();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6000);
    onTestFinished(() => {
      clock.mockRestore();
    });
    health = 18;
    food = 20;
    expect(next()?.timber).toEqual(trunk);
  },
);

it("checks the timber destination before crossing the hungry return boundary", () => {
  const { store, world, agent, blocks, state } = setup();
  const s = state();
  s.landmarks = { home: origin };
  store.writeRoom(s);
  const trunk = { ...origin, x: 66 };
  for (let x = 0; x < 70; x++)
    for (let z = -2; z <= 2; z++)
      blocks.set(key({ x, y: origin.y - 1, z }), "grass_block");
  for (const x of [52, 55, 56, 66]) {
    blocks.set(key({ ...trunk, x }), "birch_log");
    blocks.set(key({ ...trunk, x, y: origin.y + 1 }), "birch_leaves");
  }
  const plan = (
    health: number,
    food: number,
    x = 44,
    local = false,
    detour = false,
  ) =>
    new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          health,
          food,
          position: { ...origin, x },
          stock: { cobblestone: 3, wheat: 2, stone_sword: 1 },
        }),
        trees: () =>
          local
            ? [trunk, { ...trunk, x: detour ? 52 : 56 }, { ...trunk, x: 55 }]
            : [trunk],
        timberRoute: ([target]) =>
          target
            ? {
                target,
                ...(detour && target.x === 52
                  ? { via: { ...origin, x: 60 } }
                  : {}),
              }
            : undefined,
        foodCrops: () => [],
        safeApproach: () => true,
      },
      agent,
    ).provision(view, () => false);
  expect(plan(12.9, 13, 66)?.retreat).toBe(true);
  expect(plan(12.9, 13)?.timber).toBeUndefined();
  // The block at x=56 sends the walker to 56.5. A closer tree may
  // still have its only approach past the return boundary.
  for (const detour of [false, true])
    expect(plan(12.9, 13, 44, true, detour)?.timber).toEqual({
      ...trunk,
      x: 55,
    });
  expect(plan(14, 13)?.timber).toEqual(trunk);
  expect(plan(12.9, 18)?.timber).toEqual(trunk);
});

it("breaks a long low-health return into observed steps toward the base at night", () => {
  const { store, world, agent, blocks } = setup();
  const state = roomSchema.parse(store.readRoom());
  state.landmarks = { home: origin };
  store.writeRoom(state);
  for (let x = -4; x <= 60; x++)
    for (let z = -5; z <= 5; z++)
      blocks.set(key({ x, y: origin.y - 1, z }), "grass_block");
  const step = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({
        ...world.context(),
        tick: 19000,
        health: 11,
        position: { ...origin, x: 49 },
      }),
      safeApproach: () => true,
      beds: () =>
        [origin, { ...origin, x: 69 }].map((head) => ({
          head,
          foot: head,
          indoor: true,
          occupied: false,
          unsafe: false,
        })),
    },
    agent,
  ).provision(view, () => false);
  expect(step?.op?.kind).toBe("move_to");
  if (step?.op?.kind === "move_to") {
    expect(step.op.position.x).toBeGreaterThanOrEqual(25);
    expect(step.op.position.x).toBeLessThan(49);
  }
});

it.each([
  [40, true, 1, false],
  [80, true, 1, false],
  [40, false, 1, false],
  [120, true, 1, true],
  [40, true, 0, true],
  [14000, false, 1, true],
] as const)(
  "distinguishes dawn after rest at %i, storm %s, last rest %i",
  (tick, thunder, rested, canSleep) => {
    const { world, store, agent } = setup();
    store.writeRoom(roomSchema.parse({ rested }));
    const w = {
      ...world,
      context: () => ({ ...world.context(), day: 2, tick, rain: thunder }),
      thunderstorm: () => thunder,
      beds: () =>
        [origin, target].map((head) => ({
          head,
          foot: head,
          indoor: true,
          unsafe: false,
          occupied: false,
        })),
    };
    const room = new ControlRoom(store, w, agent);
    expect(room.provision(view, () => false)?.op?.kind === "sleep").toBe(
      canSleep,
    );
  },
);

it("keeps an explicit dawn storm request and a sustained storm on a frozen clock eligible", async () => {
  const { world, store, agent, add } = setup();
  store.writeRoom(roomSchema.parse({ rested: 1 }));
  const w = {
    ...world,
    context: () => ({ ...world.context(), day: 2, tick: 40, rain: true }),
    thunderstorm: () => true,
    beds: () => [
      {
        head: origin,
        foot: origin,
        indoor: true,
        unsafe: false,
        occupied: false,
      },
    ],
  };
  const room = new ControlRoom(store, w, agent);
  const clock = vi.spyOn(Date, "now").mockReturnValue(50000);
  try {
    expect(room.provision(view, () => false)?.op?.kind).not.toBe("sleep");
    clock.mockReturnValue(57000);
    expect(room.provision(view, () => false)?.op?.kind).toBe("sleep");
  } finally {
    clock.mockRestore();
  }
  await add({ kind: "sleep" });
  const explicit = new ControlRoom(store, w, agent);
  const job = explicit.ready();
  if (!job) throw Error("expected owner request");
  const run = vi.fn(async () => view);
  await explicit.run(job, view, run, () => true);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "sleep" }),
    expect.anything(),
    undefined,
  );
});

it.each([
  "safe",
  "outdoor",
  "unsafe",
  "occupied",
  "unknown",
  "blocked",
  "walk",
  "reappeared",
  "moved",
] as const)(
  "treats past loss and current danger as advisory while rechecking bed use (%s)",
  async (mode) => {
    const { store, world, agent } = setup();
    const state = roomSchema.parse(store.readRoom());
    state.losses = [
      {
        dimension: "overworld",
        at: Date.now() - 60000,
        site: origin,
        failed: false,
      },
    ];
    store.writeRoom(state);
    let x = 0.5;
    const head = { ...origin, x: mode === "walk" ? 3 : 2 };
    const bed = {
      head,
      foot: { ...head, z: 1 },
      indoor: mode !== "outdoor",
      unsafe: mode === "unsafe",
      occupied: mode === "occupied",
    };
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position: { ...origin, x, z: 0.5 },
        tick: 15500,
      }),
      beds: () => [bed],
      ...(mode === "unknown" ? {} : { safeApproach: () => mode !== "blocked" }),
    };
    const room = new ControlRoom(store, w, agent);
    const action = room.provision(view, () => true);
    if (mode === "walk") {
      expect(action?.op?.kind).toBe("move_to");
      return;
    }
    if (mode === "occupied") {
      expect(action?.op?.kind).not.toBe("sleep");
      expect(action?.op?.kind).not.toBe("move_to");
      return;
    }
    expect(action?.op).toEqual({ kind: "sleep", position: head });
    if (!action) throw Error();
    if (mode === "reappeared") bed.unsafe = true;
    if (mode === "moved") x = -1;
    const run = vi.fn(async () => ({
      ...view,
      self: { ...view.self, sleeping: true },
    }));
    await room.supply(action, run, () => true);
    expect(run).toHaveBeenCalledTimes(mode === "moved" ? 0 : 1);
    expect(roomSchema.parse(store.readRoom()).losses).toHaveLength(1);
    expect(agent.consult).not.toHaveBeenCalled();
  },
);

it("leaves repeated survey rings for a visible connected rock bench without following buried ore", () => {
  const { world } = setup(),
    c = world.context();
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -16 - i,
    y: 70,
    z: -14,
  }));
  let visible = true,
    cut = false;
  const map = {
    ...world,
    safeApproach: () => true,
    visibleFloor: () => visible,
    block: (p: Point) => {
      const rocky = p.x >= 10 && p.x <= 15 && p.z >= 4 && p.z <= 8;
      if (p.y === 69)
        return cut && p.x === 8 ? "water" : rocky ? "andesite" : "grass_block";
      return p.y < 69 ? "iron_ore" : "air";
    },
  };
  const trip = new Prospect();
  const next = (rain = false, blocked = false) =>
    trip.plan(
      map,
      { ...c, rain },
      origin,
      (p) => blocked && p.x >= 9,
      recent,
      undefined,
      true,
    );
  const first = next();
  expect(first?.survey.y).toBe(70);
  const onRock = (w: ReturnType<typeof next>) =>
    w && map.block({ ...w.survey, y: w.survey.y - 1 }) === "andesite";
  expect(onRock(first)).toBe(true);
  expect(recent).toHaveLength(12);
  expect(next()).toEqual(first);
  cut = true;
  expect(onRock(next())).not.toBe(true);
  cut = false;
  visible = false;
  expect(onRock(next())).not.toBe(true);
  visible = true;
  expect(onRock(next(false, true))).not.toBe(true);
  expect(onRock(next(true))).toBe(true);
  if (first) trip.recordResult(first, true, recent);
  expect(onRock(next())).not.toBe(true);
});

it("keeps the actual range of a ray across level ground and checks the first hit", () => {
  const p = new Vec3(18, 69, 0);
  let first = p;
  const ray = vi.fn((_origin: Vec3, _direction: Vec3, distance: number) =>
    distance >= 18 ? { position: first } : null,
  );
  const bot = {
    entity: { position: new Vec3(0.5, 70, 0.5), eyeHeight: 1.62 },
    blockAt: () => ({ position: p, boundingBox: "block" }),
    canSeeBlock: () => false,
    world: { raycast: ray },
  } as unknown as Bot;
  const w = new Survey(() => bot, "test");
  const feet = p.offset(0, 1, 0);
  expect(w.visibleFloor(feet)).toBe(false);
  expect(w.visibleFloor(feet, true)).toBe(true);
  expect(ray.mock.calls[0]?.[1].norm()).toBeCloseTo(1);
  first = new Vec3(9, 70, 0);
  expect(w.visibleFloor(feet, true)).toBe(false);
});

it.each([
  [0, "iron_ore"],
  [1, "coal"],
  [2, "glass"],
] as const)(
  "keeps reserved materials and leaves occupied kiln slot %i alone",
  async (index, name) => {
    const { world, store, blocks, agent, add } = setup();
    const stock: Record<string, number> = {
      sand: 1,
      birch_planks: 1,
      torch: 8,
      stone_pickaxe: 1,
      bread: 4,
      stone_sword: 1,
    };
    const site = { ...origin, x: -1 };
    blocks.set(key(target), "furnace");
    blocks.set(key({ ...site, y: site.y - 1 }), "stone");
    await add(
      { kind: "supply", item: "sand", count: 1 },
      { when: "at", time: Date.now() + 300000 },
    );
    await add(
      { kind: "supply", item: "birch_planks", count: 1 },
      { when: "at", time: Date.now() + 300000 },
    );
    const s = roomSchema.parse(store.readRoom());
    s.landmarks = { ...s.landmarks, home: origin };
    s.repairs = [
      {
        position: site,
        item: "glass",
        dimension: "overworld",
        evidence: "blast",
        at: Date.now() - 25000,
      },
    ];
    store.writeRoom(s);
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock }),
      safeApproach: () => true,
      ironSites: () => [target],
    };
    const room = () => new ControlRoom(store, w, agent);
    const next = (r: ControlRoom) =>
      r.provision(
        {
          ...view,
          perception: { ...view.perception, entities: [], blocks: [] },
        },
        () => false,
      );
    const kiln = { input: { ore: "sand" } };
    expect(next(room())).not.toMatchObject(kiln);
    stock.sand = 2;
    expect(next(room())).not.toMatchObject(kiln);
    stock.birch_planks = 2;
    const active = room();
    const a = next(active);
    expect(a).toMatchObject(kiln);
    if (!a) throw Error();
    const ops: string[] = [];
    await active.supply(
      a,
      async (op) => {
        ops.push(op.kind);
        return {
          ...view,
          window: {
            type: "minecraft:furnace",
            inventoryStart: 3,
            selectedItem: null,
            slots: [0, 1, 2].map((i) =>
              i === index ? { name, count: 1 } : null,
            ),
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
    expect(ops).toEqual(["open_window", "window_close"]);
    expect(roomSchema.parse(store.readRoom()).smelting).toBeUndefined();
  },
);

it("keeps working when a high repair has no visible support, then rechecks the route", async () => {
  const { world, store, agent, state } = setup();
  const site = { ...origin, x: 27, y: 73 };
  const repair = {
    position: site,
    item: "glass",
    dimension: "overworld",
    evidence: "blast",
    at: Date.now() - 40000,
  };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { ...origin, x: 24 } },
      repairs: [repair],
    }),
  );
  let glass = 1,
    side = false,
    closed = true,
    loaded = true;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      stock: {
        glass,
        torch: 8,
        bread: 4,
        stone_sword: 1,
        stone_pickaxe: 1,
      },
    }),
    safeApproach: (p: Point) => key(p) !== key(site),
    block: (p: Point) => {
      if (!loaded && p.x === 29) return null;
      if (p.y < 70) return "stone";
      if (p.x === 27 && !p.z && p.y < 73) return "stone";
      if (side && p.x === 28 && !p.z && p.y === 73) return "stone";
      if (closed && p.x === 16 && p.y === 70) return "obsidian";
      return "air";
    },
    repairFace: (feet: Point) => side && feet.x < 27 && feet.y === 70,
  };
  let room = new ControlRoom(store, w, agent);
  const next = () =>
    room.provision(
      { ...view, perception: { ...view.perception, entities: [], blocks: [] } },
      () => false,
    );
  const detour = "修繕箇所の手前まで移動";
  expect(next()?.phase).not.toBe(detour);
  expect(state().repairs).toEqual([repair]);
  loaded = false;
  expect(next()?.phase).toBe(detour);
  const first = next();
  if (!first || !("repair" in first)) throw Error("missing repair target");
  expect(first.repair).toEqual(repair);
  // The material can disappear after selection or between two waypoints.
  glass = 0;
  const run = vi.fn(async () => null);
  await room.supply(first, run, () => true);
  expect(run).not.toHaveBeenCalled();
  expect(next()?.phase).not.toBe(detour);
  expect(state().repairs).toEqual([repair]);
  glass = 1;
  loaded = true;
  side = true;
  expect(next()?.phase).toBe(detour);
  // The final placement failed with the same supports. Neither a
  // disconnected stance nor an unloaded column should restart the trip.
  const saved = state();
  const op = { kind: "place" as const, position: site, item: "glass" };
  for (let i = 0; i < 2; i++)
    recordWork(saved, w, w.context(), op, false, Date.now());
  store.writeRoom(saved);
  room = new ControlRoom(store, w, agent);
  expect(next()?.phase).not.toBe(detour);
  loaded = false;
  expect(next()?.phase).not.toBe(detour);
  loaded = true;
  closed = false;
  expect(next()?.phase).not.toBe("修繕箇所の脇に足場を確保");
  saved.workMisses = [];
  store.writeRoom(saved);
  room = new ControlRoom(store, w, agent);
  expect(next()?.phase).toBe("修繕箇所の脇に足場を確保");
  side = false;
  expect(next()?.phase).not.toBe(detour);
  expect(state().repairs).toEqual([repair]);
});

it("routes a lower repair from a workshop bed through a controlled exit and down stairs", () => {
  const { world, blocks, store, state, agent } = setup();
  const s = state(),
    home = { ...origin, z: 5 },
    pane = { x: 1, y: 62, z: -12 },
    bed = { x: 1, y: 70, z: 3 };
  s.landmarks = { home, bed };
  s.repairs = [
    {
      position: pane,
      item: "glass",
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 20000,
    },
  ];
  const put = (x: number, y: number, z: number, n: string) =>
    blocks.set(key({ x, y, z }), n);
  for (let x = -3; x <= 3; x++)
    for (let z = 0; z <= 6; z++) {
      put(x, 69, z, "iron_block");
      if (z === 0 || z === 6 || Math.abs(x) === 3)
        for (const y of [70, 71]) put(x, y, z, "oak_planks");
    }
  blocks.set(key(home), "chest");
  blocks.set(key(bed), "red_bed");
  put(2, 70, 3, "red_bed");
  for (const y of [70, 71]) put(0, y, 0, "iron_door");
  put(-1, 71, -1, "stone_button");
  put(1, 71, 1, "stone_button");
  for (let x = -1; x <= 1; x++) put(x, 69, -1, "oak_planks");
  for (let j = 1; j <= 8; j++) put(0, 69 - j, -1 - j, "oak_stairs");
  for (let z = -10; z >= -13; z--)
    for (let x = -1; x <= 1; x++) put(x, 61, z, "iron_block");
  put(1, 63, -12, "glass");
  let position = { x: 1.5, y: 70.6875, z: 3.5 };
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position,
      stock: {
        glass: 1,
        iron_ingot: 40,
        torch: 8,
        bread: 16,
        stone_pickaxe: 1,
        stone_sword: 1,
      },
    }),
  };
  const plan = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(plan()?.workshopDoor).toMatchObject({ door: origin, cross: false });
  put(0, 65, -5, "air");
  expect(plan()?.workshopDoor).toBeUndefined();
  put(0, 65, -5, "oak_stairs");
  s.locks = ["use"];
  expect(plan()?.workshopDoor).toBeUndefined();
  s.locks = [];
  position = { x: 0.5, y: 70, z: 1.5 };
  expect(plan()?.workshopDoor?.cross).toBe(true);
  const landing = { x: 0, y: 70, z: -1 };
  put(0, 70, -1, "dirt");
  expect(plan()?.workshopDoor).toMatchObject({ cross: true, clearDirt: true });
  s.locks = ["dig"];
  expect(plan()?.workshopDoor).toBeUndefined();
  s.locks = [];
  s.zones.push({
    id: 1,
    kind: "protect",
    a: landing,
    b: landing,
    dimension: "overworld",
  });
  expect(plan()?.workshopDoor).toBeUndefined();
  s.zones = [];
  put(0, 71, -1, "dirt");
  expect(plan()?.workshopDoor).toBeUndefined();
  put(0, 71, -1, "air");
  put(0, 70, -1, "chest");
  expect(plan()?.workshopDoor).toBeUndefined();
  put(0, 70, -1, "air");
  position.z = -0.5;
  const walk = plan();
  if (!walk || !("stance" in walk) || walk.op?.kind !== "move_to")
    throw Error("missing stance");
  expect(walk.op.position.y).toBe(62);
  position = walk.op.position;
  expect(plan()?.op).toMatchObject({
    kind: "place",
    position: pane,
    item: "glass",
  });
});

it("surveys sand beyond a controlled workshop only with a usable exit and a dry destination", () => {
  const { world, blocks, store, state, agent } = setup();
  const s = state();
  const home = { ...origin, z: 5 },
    kiln = { ...home, x: 1 },
    sand = { ...origin, z: -15, y: 69 };
  s.landmarks = { home };
  s.repairs = [
    {
      position: { ...home, x: 2, y: 71 },
      item: "glass",
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 25000,
    },
  ];
  for (let x = -3; x <= 3; x++)
    for (let z = 0; z <= 6; z++) {
      if (z === 0 || z === 6 || Math.abs(x) === 3)
        for (const y of [70, 71]) blocks.set(key({ x, y, z }), "oak_planks");
    }
  blocks.set(key(home), "chest");
  blocks.set(key(kiln), "furnace");
  blocks.set(key({ ...home, x: 2 }), "oak_planks");
  for (const y of [70, 71]) blocks.set(key({ ...origin, y }), "iron_door");
  const outer = { x: -1, y: 71, z: -1 };
  blocks.set(key(outer), "stone_button");
  blocks.set(key({ x: 1, y: 71, z: 1 }), "stone_button");
  const stock: Record<string, number> = {
    iron_ingot: 40,
    torch: 8,
    bread: 16,
    stone_pickaxe: 1,
    stone_sword: 1,
    birch_planks: 2,
  };
  const position = { x: 0.5, y: 70, z: 3.5 };
  let visible = false;
  const w = {
    ...world,
    context: () => ({ ...world.context(), position, stock }),
    ironSites: () => [kiln],
    visibleFloor: () => visible,
    block: (p: Point) =>
      blocks.get(key(p)) ??
      (p.y < 69 ? "stone" : p.y === 69 && p.z !== -16 ? "grass_block" : "air"),
  };
  const plan = () => {
    store.writeRoom(s);
    const room = new ControlRoom(store, w, agent);
    return room.provision(
      { ...view, self: { ...view.self, eyeHeight: 1.62 } },
      () => false,
    );
  };
  expect(plan()?.workshopDoor).toBeUndefined();
  blocks.set(key(sand), "sand");
  expect(plan()?.workshopDoor).toMatchObject({ door: origin, cross: false });
  blocks.delete(key(outer));
  expect(plan()?.workshopDoor).toBeUndefined();
  blocks.set(key(outer), "stone_button");
  s.locks = ["use"];
  expect(plan()?.workshopDoor).toBeUndefined();
  s.locks = [];
  position.z = 1.5;
  expect(plan()?.workshopDoor?.cross).toBe(true);
  position.z = -0.5;
  expect(plan()?.shore).toBeDefined();
  position.z = -13.5;
  visible = true;
  expect(plan()?.op).toEqual({ kind: "dig", position: sand });
  stock.sand = 1;
  blocks.delete(key(sand));
  expect(plan()?.workshopDoor).toMatchObject({ door: origin, cross: false });
  position.z = -0.5;
  expect(plan()?.workshopDoor?.cross).toBe(true);
  position.z = 3.5;
  expect(plan()?.op?.kind).toBe("open_window");
});

it.each([34, 56, 63])(
  "scouts a connected beach at %i, rechecks the exposed edge beyond kiln range and carries sand back",
  checkSandTrip,
);

async function checkSandTrip(distance: number) {
  const { world, store, agent, operator } = setup();
  const stock: Record<string, number> = {
    torch: 8,
    bread: 4,
    stone_pickaxe: 1,
    stone_sword: 1,
    birch_planks: 2,
  };
  let position = origin,
    visible = false,
    river = true,
    retreat = true,
    intact = true,
    approachBlocked = false,
    filled = false;
  const site = { ...origin, x: -1, y: 73 },
    sand = { ...origin, x: distance, y: 69 };
  const s = roomSchema.parse({});
  s.landmarks = { home: origin };
  s.repairs = [
    {
      position: site,
      item: "glass",
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 25000,
    },
  ];
  store.writeRoom(s);
  const w = {
    ...world,
    context: () => ({ ...world.context(), position, stock }),
    safeApproach: (p: Point) =>
      position.x < 30 ||
      !retreat ||
      (key(p) !== key(site) && !(approachBlocked && key(p) === key(sand))),
    visibleFloor: () => visible,
    ironSites: () => (position.x < 30 ? [target] : []),
    block: (p: Point) => {
      if (p.x === site.x && p.z === site.z && p.y < site.y && p.y >= origin.y)
        return "stone";
      if (filled && key(p) === key(site)) return "glass";
      if (key(p) === key(target)) return intact ? "furnace" : "air";
      if (p.y < 69) return "stone";
      if (p.y > 69) return "air";
      if (p.x === 15 && river) return "water";
      if (p.x === distance + 1) return "air";
      return p.x === distance && p.z === 0 ? "sand" : "grass_block";
    },
  };
  const next = (r: ControlRoom) =>
    r.provision(
      {
        ...view,
        self: { ...view.self, eyeHeight: 1.62 },
        perception: { ...view.perception, entities: [], blocks: [] },
      },
      () => false,
    );
  expect(next(new ControlRoom(store, w, agent))?.phase).not.toContain("砂浜");
  river = false;
  const unknown = {
    ...w,
    block: (p: Point) => (p.x === 15 ? null : w.block(p)),
  };
  expect(next(new ControlRoom(store, unknown, agent))?.shore).toBeUndefined();
  const room = new ControlRoom(store, w, agent);
  const walk = next(room);
  if (!walk?.shore || walk.op?.kind !== "move_to") throw Error();
  expect(next(room)?.op).toEqual(walk.op);
  river = true;
  expect(next(room)?.shore).toBeUndefined();
  river = false;
  const stand = walk.shore;
  expect(Math.hypot(stand.x - sand.x, stand.z - sand.z)).toBe(1);
  expect(walk.op.position).toEqual({
    ...stand,
    x: stand.x + 0.5,
    z: stand.z + 0.5,
  });
  await room.supply(
    walk,
    async () => {
      position = stand;
      return view;
    },
    () => true,
  );
  // The repair is three blocks higher and the direct route is blocked.
  // Without glass, neither a new planner nor the arriving one should
  // head for the window. A reservation must also prevent digging.
  const detour = "修繕箇所の手前まで移動";
  expect(next(room)?.phase).not.toBe(detour);
  visible = true;
  expect(next(new ControlRoom(store, w, agent))?.phase).not.toBe(detour);
  // No approach to the sand itself is needed from this adjacent cell.
  approachBlocked = true;
  expect(next(room)?.op?.kind).toBe("dig");
  approachBlocked = false;
  expect(next(room)).toMatchObject({ op: { kind: "dig", position: sand } });

  // A new reservation after the walk takes precedence over the arrival.
  await room.command(
    {
      command: { op: "zone", zone: { kind: "source", a: sand, b: sand } },
      request: randomUUID(),
      dimension: "overworld",
    },
    operator,
  );
  const reserved = roomSchema.parse(store.readRoom()).zones[0];
  if (!reserved) throw Error("missing reservation");
  expect(reserved).toMatchObject({ kind: "source", a: sand, b: sand });
  const blocked = next(room);
  expect(blocked?.phase).not.toBe(detour);
  expect(blocked?.op).not.toEqual({ kind: "dig", position: sand });
  await room.command(
    {
      command: { op: "remove", id: reserved.id },
      request: randomUUID(),
      dimension: "overworld",
    },
    operator,
  );
  expect(next(room)?.op).toEqual({ kind: "dig", position: sand });
  stock.sand = 1;
  retreat = false;
  expect(next(room)).toMatchObject({
    op: { kind: "move_to", position: { ...origin, x: 0.5, z: 0.5 } },
  });
  intact = false;
  expect(next(room)?.phase).not.toContain("かまどに戻る");
  intact = true;
  stock.sand = 0;
  filled = true;
  expect(next(room)?.op?.kind).not.toBe("dig");
}

it("reaches a dry step by walking around a pond and ignores a nearer flat beach", () => {
  const { world, store, agent } = setup();
  const s = roomSchema.parse({
    landmarks: { home: origin },
    repairs: [
      {
        position: { ...origin, x: -1 },
        item: "glass",
        dimension: "overworld",
        evidence: "blast",
        at: Date.now() - 20000,
      },
    ],
  });
  store.writeRoom(s);
  const stock = { torch: 8, bread: 4, stone_pickaxe: 1, stone_sword: 1 };
  let bridge = true;
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    safeApproach: () => true,
    visibleFloor: () => false,
    ironSites: () => [target],
    block: (p: Point) => {
      if (key(p) === key(target)) return "furnace";
      if (p.y < 69) return "stone";
      if (p.y > 69) return "air";
      if (p.x === 14) return bridge && p.z === 16 ? "birch_stairs" : "water";
      if (p.x === 35) return "air";
      return (p.x === 10 || p.x === 34) && p.z === 0 ? "sand" : "grass_block";
    },
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(
      { ...view, perception: { ...view.perception, entities: [], blocks: [] } },
      () => false,
    );
  const approach = next();
  expect(approach?.shore?.x).toBeGreaterThan(30);
  expect(approach?.op?.kind).toBe("move_to");
  bridge = false;
  expect(next()?.shore).toBeUndefined();
});
it("prefers cover on a revisited route and uses other valid routes without it", () => {
  const { world } = setup();
  const recent = [
    { ...origin, x: 18 },
    ...Array.from({ length: 8 }, (_, i) => ({ ...origin, x: -35, z: i })),
  ];
  let cover = true,
    water = false;
  const w = {
    ...world,
    block: (p: Point) =>
      p.y === 69 ? (water && p.x === 8 ? "water" : "grass_block") : "air",
    safeApproach: (p: Point, purpose?: string) =>
      purpose !== "travel" ||
      (cover && p.x > 14 && p.x <= 21 && Math.abs(p.z) < 2),
  };
  const next = (trip = new Prospect(), blocked = false) =>
    trip.plan(w, world.context(), origin, (p) => blocked && p.x > 10, recent);
  expect(next()?.survey).toEqual({ x: 18, y: 70, z: 0 });
  expect(next(new Prospect(), true)?.survey.x ?? 0).toBeLessThanOrEqual(10);
  cover = false;
  expect(next()?.survey).toBeDefined();
  cover = true;
  water = true;
  expect(next()?.survey).not.toEqual({ x: 18, y: 70, z: 0 });
  water = false;
  const trip = new Prospect();
  const first = next(trip);
  if (!first) throw Error();
  trip.recordResult(first, false, recent);
  expect(next(trip)?.survey).not.toEqual(first.survey);
  expect(recent).toHaveLength(9);
});
it("follows connected stone descents in low light without using a hidden resource as a beacon", () => {
  const { world } = setup();
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -18 - i,
    y: 70,
    z: 0,
  }));
  let torches = true,
    broken = false,
    buried = "iron_ore",
    exposed = false,
    covered = true,
    lit = true;
  const w = {
    ...world,
    blockLight: () => (lit ? 8 : 0),
    safeApproach: (p: Point, purpose?: string) =>
      covered && (purpose === "travel" ? p.x > 16 : !(exposed && p.x === 10)),
    visibleFloor: () => false,
    block: (p: Point) => {
      const floor = 69 - Math.min(12, Math.max(0, p.x - 10));
      if (p.z !== 0) return p.y === 69 ? "water" : "air";
      if (p.y < floor) return buried;
      if (p.y === floor) return broken && p.x === 13 ? "lava" : "stone";
      if (p.y === floor + 1 && p.x === 22 && torches) return "torch";
      return "air";
    },
  };
  const next = (rain = false, blocked = false) =>
    new Prospect().plan(
      w,
      { ...world.context(), rain },
      origin,
      (p) => blocked && p.x === 14,
      recent,
      undefined,
      true,
    );
  expect(next()?.survey).toEqual({ x: 22, y: 58, z: 0 });
  exposed = true;
  expect(next()?.survey.y).toBe(58);
  exposed = false;
  buried = "stone";
  expect(next()?.survey.y).toBe(58);
  expect(next(true)?.survey.y).toBe(58);
  expect(next(false, true)?.survey.y).not.toBe(58);
  covered = false;
  expect(next()?.survey.y).toBe(58);
  covered = true;
  lit = false;
  expect(next()?.survey.y).toBe(58);
  lit = true;
  broken = true;
  expect(next()?.survey.y).not.toBe(58);
  broken = false;
  torches = false;
  expect(next()?.survey.y).not.toBe(58);
});
it("climbs a lit return leg after restart and never records it as a survey or a completed return", () => {
  const { world } = setup();
  const low = { x: 58, y: 54, z: 0 };
  const history = [low];
  let gap = false,
    exposed = false,
    dark = false;
  const w = {
    ...world,
    blockLight: () => (dark ? 0 : 6),
    block: (p: Point) =>
      p.z !== 0 || (gap && p.x === 55)
        ? "air"
        : p.y === 69 - Math.min(16, Math.max(0, p.x - 42))
          ? "stone"
          : "air",
    safeApproach: (p: Point) => !(exposed && p.x === 54),
  };
  const trip = new Prospect();
  const next = () =>
    trip.plan(
      w,
      { ...world.context(), position: low },
      origin,
      () => false,
      history,
    );
  gap = true;
  expect(next()).toMatchObject({
    survey: origin,
    returning: true,
    op: { kind: "move_to" },
  });
  gap = false;
  dark = true;
  expect(next()?.returning).toBe(true);
  dark = false;
  exposed = true;
  expect(next()?.returning).toBe(true);
  exposed = false;
  const leg = next();
  if (!leg?.via) throw Error();
  expect(leg.returning).toBe(true);
  expect(leg.survey.y).toBeGreaterThan(60);
  expect(leg.phase).not.toContain("拠点に戻る");
  trip.recordResult(leg, true, history);
  expect(history).toEqual([low]);
  const home = trip.plan(
    { ...w, safeApproach: () => true },
    { ...world.context(), position: leg.survey },
    origin,
    () => false,
    history,
  );
  expect(home).toMatchObject({ returning: true, survey: origin });
  if (!home) throw Error();
  trip.recordResult(home, true, history);
  expect(history).toEqual([low]);
});
it("continues along lit steps from the third waypoint with a safe return route regardless of time", () => {
  const { world } = setup();
  const recent = Array.from({ length: 12 }, (_, i) => ({
    x: -18 - i,
    y: 70,
    z: 0,
  }));

  const w = {
    ...world,
    blockLight: () => 8,
    safeApproach: () => true,
    block: (p: Point) => {
      const floor = 69 - Math.max(0, p.x - 38);
      if (p.z !== 0) return "air";
      if (p.y === floor) return "stone";
      if (p.y === floor + 1 && [55, 90].includes(p.x)) return "torch";
      return "air";
    },
  };
  const trip = new Prospect();
  const next = (position: Point, tick = 200) =>
    trip.plan(
      w,
      { ...world.context(), position, tick },
      origin,
      () => false,
      recent,
      undefined,
      true,
    );
  let deep: Point = origin;
  for (const x of [30, 55, 85]) {
    const leg = next(deep);
    expect(leg?.survey.x).toBe(x);
    if (!leg) throw Error();
    trip.recordResult(leg, true, recent);
    deep = leg.survey;
  }
  expect(next(deep, 16400)).toEqual(next(deep));
  const last = next(deep);
  expect(last?.survey).toEqual({ x: 90, y: 18, z: 0 });
  if (!last) throw Error();
  trip.recordResult(last, true, recent);
  expect(next(last.survey)?.via).toBe(true);
});

it("uses a blocked repair's outstanding material count during a real prospect pause", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { world, store, agent } = setup();
    const c = world.context();
    Object.assign(c.stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      bread: 6,
      torch: 4,
    });
    const w = {
      ...world,
      context: () => c,
      safeApproach: () => true,
      visibleFloor: () => true,
      block: (p: Point) => {
        if (p.x === 8 && (p.z === 5 || p.z === 6) && p.y >= 65 && p.y <= 67)
          return "air";
        if (p.y === 70 && p.x >= 28 && p.x <= 31 && Math.abs(p.z) <= 2)
          return "dirt";
        return p.y < 70 ? "dirt" : "air";
      },
    };
    const repairs = [5, 6].flatMap((z) =>
      [65, 66, 67].map((y) => ({
        position: { x: 8, y, z },
        item: "dirt",
        dimension: c.dimension,
        at: Date.now(),
        evidence: "design",
      })),
    );
    store.writeRoom(roomSchema.parse({ landmarks: { home: origin }, repairs }));
    const room = new ControlRoom(store, w, agent);
    const observation = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: { ...view.self, eyeHeight: 1.62 },
    };
    const next = () => room.provision(observation, () => false);
    for (let n = 0; n < 4; n++) {
      const a = next();
      if (a?.op?.kind !== "move_to" || !("survey" in a))
        throw Error("missing survey leg");
      await room.supply(
        a,
        async (op) => {
          if (op.kind === "move_to") c.position = op.position;
          return view;
        },
        () => true,
      );
    }
    const preview = room.provision(observation, () => false, "preview");
    const alt = next();
    expect(preview?.op).toEqual(alt?.op);
    expect(alt?.phase).toContain("補修用の土");
    if (!alt) throw Error();
    await room.supply(
      alt,
      async (op) => {
        if (op.kind === "move_to") c.position = { x: 26, y: 70, z: 0 };
        return view;
      },
      () => true,
    );
    const dig = next();
    expect(dig?.op?.kind).toBe("dig");
    if (!dig) throw Error();
    await room.supply(
      dig,
      async () => {
        c.stock.dirt = 6;
        return view;
      },
      () => true,
    );
    const back = next();
    expect(back?.phase).toContain("拠点に戻り");
    if (!back) throw Error();
    await room.supply(
      back,
      async (op) => {
        if (op.kind === "move_to") c.position = op.position;
        return view;
      },
      () => true,
    );
    expect(next()).toBeUndefined();
    vi.advanceTimersByTime(21000);
    const newTrip = next();
    expect(newTrip).toHaveProperty("restartFrom");
    if (!newTrip) throw Error();
    const wounded = vi.fn(async () => view);
    c.health = 13;
    await room.supply(newTrip, wounded, () => true);
    c.health = 20;
    expect(wounded).toHaveBeenCalledOnce();
    c.tick = 16000;
    c.rain = true;
    if (!("restartFrom" in newTrip)) throw Error();
    const execute = vi.fn(async () => view);
    await room.supply({ ...newTrip, stairStart: true }, execute, () => true);
    expect(execute).toHaveBeenCalledOnce();
    c.rain = false;
    c.tick = 200;

    vi.advanceTimersByTime(181000);
    expect(next()).toHaveProperty("survey");
  } finally {
    vi.useRealTimers();
  }
});

it("persists a stall detected without an action exactly once across reconnects", () => {
  const { store, world, agent, state } = setup();
  const clock = vi.spyOn(Date, "now").mockReturnValue(2_000_000);
  try {
    const exp = initialExperience("overworld", Date.now() - 900_000);
    exp.last = Date.now() - 5000;
    store.writeRoom({ ...state(), experience: exp });
    const room = new ControlRoom(store, world, agent);
    const write = vi.spyOn(store, "writeRoom");
    expect(room.provision(view, () => false, "preview")).toBeUndefined();
    expect(state().experience).toMatchObject({
      alarm: "鉄の工程が15分停滞",
      switched: 2_000_000,
    });
    expect(write).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(2_010_000);
    const reopened = new ControlRoom(store, world, agent);
    expect(reopened.provision(view, () => false, "preview")).toBeUndefined();
    expect(state().experience?.switched).toBe(2_000_000);
    expect(write).toHaveBeenCalledTimes(1);
    const stocked = {
      ...world,
      context: () => ({
        ...world.context(),
        stock: {
          iron_sword: 1,
          iron_pickaxe: 1,
          iron_axe: 1,
          iron_shovel: 1,
          iron_hoe: 1,
          iron_chestplate: 1,
          iron_helmet: 1,
          iron_leggings: 1,
          iron_boots: 1,
          bread: 8,
          torch: 12,
          shield: 1,
        },
      }),
    };
    clock.mockReturnValue(2_020_000);
    new ControlRoom(store, stocked, agent).provision(
      view,
      () => false,
      "preview",
    );
    expect(state().experience?.alarm).toBe("");
    expect(write).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(2_030_000);
    new ControlRoom(store, world, agent).provision(
      view,
      () => false,
      "preview",
    );
    expect(state().experience?.alarm).toBe("");
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});

it("retains confirmed local inspections through a reload without blacklisting changed ground", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { world } = setup();
    let ground = "andesite";
    const w = {
      ...world,
      safeApproach: () => true,
      block: (p: Point) =>
        p.y !== 69 ? "air" : p.x === 10 && p.z === 0 ? ground : "grass_block",
    };
    const c = w.context();
    const memory = initialExperience(c.dimension, Date.now());
    const pause = () => {
      const trip = new Prospect();
      const outbound = trip.plan(w, c, origin, () => false);
      if (!outbound) throw Error();
      trip.recordResult(outbound, true);
      const back = trip.plan(
        w,
        { ...c, position: outbound.survey, food: 13 },
        origin,
        () => false,
      );
      if (!back?.returning) throw Error();
      trip.recordResult(back, true);
      return trip;
    };
    const next = (trip: Prospect, e = memory) =>
      trip.inspect(
        w,
        c,
        origin,
        () => false,
        [],
        true,
        false,
        () => true,
        e,
      );
    const first = pause();
    const site = next(first);
    if (!site) throw Error();
    expect(next(first)).toEqual(site);
    first.recordInspection(site.inspection, false, w, memory);
    const retry = pause();
    expect(next(retry)).toEqual(site);
    retry.recordInspection(site.inspection, true, w, memory);
    const restored = roomSchema.parse(
      JSON.parse(JSON.stringify({ experience: memory })),
    ).experience;
    if (!restored) throw Error();
    expect(next(pause(), restored)).toBeUndefined();
    expect(next(pause(), { ...restored, dimension: "the_nether" })).toEqual(
      site,
    );
    ground = "granite";
    expect(next(pause(), restored)).toEqual(site);
    ground = "andesite";
    vi.advanceTimersByTime(900001);
    expect(next(pause(), restored)).toEqual(site);
  } finally {
    vi.useRealTimers();
  }
});

it("changes direction after a missed outcrop at the same footing without banning the only exit", () => {
  const { world } = setup();
  const w = {
    ...world,
    block: (p: Point) =>
      p.y !== 69
        ? "air"
        : p.z === 0 && [7, 16, -21].includes(p.x)
          ? "andesite"
          : "grass_block",
  };
  const c = w.context();
  const memory = initialExperience(c.dimension, Date.now());
  const trip = new Prospect();
  trip.plan(w, c, origin, () => false);
  trip.recordResult({ returning: true, survey: origin, phase: "return" }, true);
  const deadline = trip.resumeAt;
  const next = (position = origin, west = true) =>
    trip.inspect(
      w,
      { ...c, position },
      origin,
      () => false,
      [],
      true,
      false,
      (step) => west || (step.op?.kind === "move_to" && step.op.position.x > 0),
      memory,
    );
  const first = next();
  if (first?.inspection.x !== 7) throw Error();
  trip.recordInspection(first.inspection, false, w, memory);
  expect(memory.inspections ?? []).toHaveLength(0);
  expect(next(origin, false)?.inspection.x).toBe(16);
  expect(next({ ...origin, x: 3 })?.inspection.x).toBe(16);
  const other = next({ ...origin, z: 0.8 });
  expect(other?.inspection.x).toBe(-21);
  if (!other) throw Error();
  expect(next()).toEqual(other);
  trip.recordInspection(other.inspection, true, w, memory);
  expect(memory.inspections?.map((p) => p.x)).toEqual([-21]);
  expect(next()?.inspection.x).toBe(16);
  expect(trip.resumeAt).toBe(deadline);
});

it("keeps an interrupted return, failed inspection and real survey arrival distinct", () => {
  const { world } = setup();
  const w = {
    ...world,
    safeApproach: () => true,
    block: (p: Point) =>
      p.y !== 69 ? "air" : p.x === 10 && p.z === 0 ? "andesite" : "grass_block",
  };
  const c = w.context();
  const trip = new Prospect();
  const recent: Point[] = [];
  const outbound = trip.plan(w, c, origin, () => false, recent);
  if (!outbound) throw Error();
  trip.recordResult(outbound, true, recent);
  const back = trip.plan(
    w,
    { ...c, position: outbound.survey, food: 13 },
    origin,
    () => false,
    recent,
  );
  if (!back?.returning) throw Error();
  const inspect = (avoid = (p: Point) => p.x > 15) =>
    trip.inspect(
      w,
      c,
      origin,
      avoid,
      recent,
      true,
      false,
      () => true,
      undefined,
    );
  trip.recordResult(back, false, recent);
  expect(inspect()).toBeUndefined();
  trip.recordResult(back, true, recent);
  expect(inspect((p) => p.x === 4)).toBeUndefined();
  expect(inspect((p) => p.x === 10)).toBeUndefined();
  const site = inspect();
  expect(site?.inspection).toEqual({ ...origin, x: 10 });
  if (!site) throw Error();
  expect(inspect()).toEqual(site);
  trip.recordInspection(site.inspection, false, w, undefined);
  expect(inspect()).toBeUndefined();
  expect(recent).toEqual([outbound.survey]);
});

it.each([true, false])(
  "uses fresh sectors across stairs and commits only after arrival (%s)",
  (arrived) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { world } = setup();
      const c = world.context();
      const w = {
        ...world,
        block: (p: Point): string => (p.y === 69 ? "grass_block" : "air"),
        safeApproach: () => true,
      };
      const recent: Point[] = [];
      const trip = new Prospect();
      const start = trip.plan(w, c, origin, () => false, recent);
      if (!start) throw Error();
      trip.recordResult(start, true, recent);
      const back = trip.plan(
        w,
        { ...c, position: start.survey, food: 13 },
        origin,
        () => false,
        recent,
      );
      if (!back?.returning) throw Error();
      trip.recordResult(back, true, recent);
      const fresh = () =>
        trip.reconsider(
          w,
          c,
          origin,
          () => false,
          recent,
          () => true,
        );
      expect(fresh()).toBeUndefined();
      vi.advanceTimersByTime(22000);
      expect(
        trip.reconsider(
          w,
          c,
          origin,
          () => true,
          recent,
          () => true,
        ),
      ).toBeUndefined();
      expect(
        trip.reconsider(
          w,
          c,
          origin,
          () => false,
          recent,
          () => false,
        ),
      ).toBeUndefined();
      c.rain = true;
      expect(fresh()).toBeDefined();
      c.rain = false;
      const flat = w.block;
      const exit = (p: Point) => Math.abs(p.x) + Math.abs(p.z) === 1;
      w.block = (p) => (exit(p) && p.y === 69 ? "water" : flat(p));
      expect(fresh()).toBeUndefined();
      const stairs = (p: Point) =>
        exit(p) && p.y === 69 ? "birch_stairs" : flat(p);
      w.block = (p) => (exit(p) && p.y === 71 ? "stone" : stairs(p));
      expect(fresh()).toBeUndefined();
      w.block = stairs;
      w.safeApproach = () => false;
      expect(fresh()?.op?.kind).toBe("move_to");
      w.safeApproach = () => true;
      const blocked = fresh();
      if (!blocked) throw Error();
      trip.recordInspection(blocked.survey, false, w, undefined);
      const step = fresh();
      expect(step).toBeDefined();
      if (!step) throw Error();
      expect(
        Math.hypot(
          step.survey.x - blocked.survey.x,
          step.survey.z - blocked.survey.z,
        ),
      ).toBeGreaterThanOrEqual(10);
      expect(step.survey).not.toEqual(start.survey);
      expect(fresh()).toEqual(step);
      trip.recordResult(step, arrived, recent);
      if (arrived) {
        expect(recent).toEqual([start.survey, step.survey]);
        expect(trip.localWork(Date.now(), c.dimension)).toBe(false);
        return;
      }
      expect(recent).toEqual([start.survey]);
      expect(fresh()).toBeUndefined();
      expect(trip.localWork(Date.now(), c.dimension)).toBe(true);
      vi.advanceTimersByTime(160000);
      expect(trip.localWork(Date.now(), c.dimension)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("finds a connected surface spur between bearings during rest without spending it on preview", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { world } = setup();
    const c = world.context();
    let open = false,
      spur = false;
    const w = {
      ...world,
      block: (p: Point): string => {
        if (p.y !== 69) return "air";
        if (!spur) return "grass_block";
        if (p.x !== 0 || p.z > 0 || p.z < -26) return "air";
        return p.z === -26 ? (open ? "dirt" : "air") : "cobblestone";
      },
      safeApproach: () => true,
    };
    const trip = new Prospect();
    const recent: Point[] = [];
    const start = trip.plan(w, c, origin, () => false, recent);
    if (!start) throw Error();
    trip.recordResult(start, true, recent);
    const back = trip.plan(
      w,
      { ...c, position: start.survey, food: 13 },
      origin,
      () => false,
      recent,
    );
    if (!back?.returning) throw Error();
    trip.recordResult(back, true, recent);
    const pending = initialExperience(c.dimension, Date.now());
    pending.surfacePending = true;
    pending.until = trip.resumeAt;
    spur = true;
    const next = (avoid = (p: Point) => p.y < 0, eligible = () => true) =>
      trip.reconsider(
        w,
        c,
        origin,
        avoid,
        recent,
        eligible,
        true,
        undefined,
        false,
        pending,
      );
    open = true;
    expect(next()).toBeUndefined();
    vi.advanceTimersByTime(63000);
    open = false;
    expect(next()).toBeUndefined();
    open = true;
    expect(next((p) => p.z === -6)).toBeUndefined();
    expect(next(undefined, () => false)).toBeUndefined();
    const reserved = next();
    expect(reserved?.survey).toEqual({ x: 0, y: 70, z: -26 });
    // After an ordinary surface return the planner is resting without
    // an outstanding change of method from an underground trip.
    delete pending.surfacePending;
    pending.until = 0;
    expect(next()).toEqual(reserved);
    expect(next((p) => p.z === -6)).toBeUndefined();
    expect(next(undefined, () => false)).toBeUndefined();
    open = false;
    expect(next()).toBeUndefined();
    open = true;
    const site = next();
    expect(site?.survey).toEqual({ x: 0, y: 70, z: -26 });
    if (!site) throw Error();
    expect(next()).toEqual(site);
    expect(trip.localWork(Date.now(), c.dimension)).toBe(true);
    expect(recent).toEqual([start.survey]);
    trip.recordResult(site, true, recent);
    expect(recent.at(-1)).toEqual(site.survey);
    expect(trip.localWork(Date.now(), c.dimension)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

async function ironQueue() {
  const env = setup();
  await env.add({ kind: "supply", item: "iron_ingot", count: 3 });
  await env.run();
  const parent = env.state().jobs[0];
  if (!parent) throw Error();
  expect(parent.status).toBe("waiting");
  await env.add({ kind: "supply", item: "iron_ore", count: 3 });
  const child = env.state().jobs[0];
  if (!child) throw Error();
  return { ...env, parent, child };
}

it("releases a material question and its blocked supply parent until retry, without touching other reservations", async () => {
  const { send, child, parent, state, run, room, world, add, store, agent } =
    await ironQueue();
  await send({
    op: "arrange",
    action: "insert",
    id: child.id,
    other: parent.id,
  });
  await run();
  const before = state();
  const question = before.messages.find(
    (m) => m.job === child.id && !m.resolved,
  );
  expect(question).toBeDefined();
  const current = world.context();
  const stock = Object.assign(current.stock, { iron_ingot: 3, iron_ore: 1 });
  vi.spyOn(world, "context").mockReturnValue(current);
  await add({ kind: "supply", item: "iron_ingot", count: 1 });
  const free = () => availableStock(state(), current, world);
  expect(free()).toMatchObject({ iron_ingot: 2, iron_ore: 1 });
  expect(
    new ControlRoom(store, world, agent)
      .snapshot(-1)
      .allocations.filter((a) => [parent.id, child.id].includes(a.id))
      .every((a) => Object.keys(a.reserved).length === 0),
  ).toBe(true);
  expect(state().messages.find((m) => m.id === question?.id)).toEqual(question);
  stock.iron_ingot = 2;
  await send({ op: "message", id: question?.id, action: "retry" });
  expect(free()).toMatchObject({ iron_ingot: 0, iron_ore: 0 });
  const rows = room.snapshot(-1).allocations;
  expect(rows.reduce((n, a) => n + (a.reserved.iron_ingot ?? 0), 0)).toBe(2);
  expect(rows.find((a) => a.id === parent.id)?.reserved.iron_ingot).toBe(1);
});

it("keeps ordinary waiting, paused and already cycled dependencies distinct from a missing material", async () => {
  const { world, child, parent, state } = await ironQueue();
  const s = state();
  const ctx = world.context();
  Object.assign(ctx.stock, { iron_ingot: 2, iron_ore: 1 });
  const top = { ...parent, status: "queued" as const };
  const input = {
    ...child,
    parent: top.id,
    status: "waiting" as const,
    phase: materialQuestion("iron_ore"),
  };
  s.jobs = [top, input];
  const free = () => availableStock(s, ctx, world);
  expect(free()).toMatchObject({ iron_ingot: 2, iron_ore: 1 });
  s.jobs = [top, { ...input, cycles: 1 }];
  expect(free()).toMatchObject({ iron_ingot: 0, iron_ore: 1 });
  s.jobs = [top, { ...input, phase: "retry" }];
  expect(free()).toMatchObject({ iron_ingot: 0, iron_ore: 0 });
  s.jobs = [{ ...top, status: "paused" }, input];
  expect(free()).toMatchObject({ iron_ingot: 0, iron_ore: 1 });
});

it("retains the material goal but retires its source question when a matching child is inserted", async () => {
  const { send, child, parent, state, run, room, store, agent, world } =
    await ironQueue();
  await send({
    op: "arrange",
    action: "insert",
    id: child.id,
    other: parent.id,
  });
  expect(state().messages.find((m) => m.job === parent.id)?.resolved).toBe(
    true,
  );
  expect(room.ready()?.id).toBe(child.id);
  await run();
  expect(room.ready()).toBeUndefined();
  expect(room.progress()).toMatchObject({ id: child.id, status: "waiting" });
  const snapshot = state();
  expect(snapshot.jobs.find((j) => j.id === parent.id)).toMatchObject({
    status: "queued",
    cycles: 0,
    approved: [],
  });
  expect(
    snapshot.messages
      .filter((m) => !m.resolved && m.topic === "question")
      .map((m) => m.job),
  ).toEqual([child.id]);
  const reload = new ControlRoom(store, world, agent);
  expect(reload.ready()).toBeUndefined();
  await reload.command(
    {
      command: {
        op: "message",
        id: snapshot.messages.find((m) => m.job === child.id)?.id,
        action: "retry",
      },
      request: randomUUID(),
      dimension: "overworld",
    },
    {
      interrupted: vi.fn(),
      stop: async () => false,
      resume: async () => false,
      stopped: () => false,
    },
  );
  const context = world.context();
  Object.assign(context.stock, { iron_ore: 3 });
  vi.spyOn(world, "context").mockReturnValue(context);
  const ready = reload.ready();
  if (!ready) throw Error();
  await reload.run(ready, view, vi.fn(), () => true);
  expect(reload.ready()?.id).toBe(parent.id);
  expect(state().jobs.find((j) => j.id === parent.id)?.cycles).toBe(0);
});

it("reconciles legacy questions once on restart, without approving unrelated or ambiguous requests", async () => {
  const { child, parent, state, store, agent, world } = await ironQueue();
  const saved = state();
  const input = saved.jobs.find((j) => j.id === child.id);
  const job = saved.jobs.find((j) => j.id === parent.id);
  const question = saved.messages.find((x) => x.job === parent.id);
  if (!input || !job || !question) throw Error();
  input.parent = job.id;
  for (const change of [
    { ...input, dimension: "the_nether" },
    {
      ...input,
      intent: { kind: "supply" as const, item: "gold_ore", count: 3 },
    },
    {
      ...input,
      intent: { kind: "supply" as const, item: "iron_ore", count: 1 },
    },
    { ...input, status: "cancelled" as const },
    { ...input, parent: undefined },
  ]) {
    store.writeRoom({ ...saved, jobs: [job, change] });
    expect(new ControlRoom(store, world, agent).questionHealth.waiting).toBe(1);
    expect(state().messages.find((m) => m.job === parent.id)?.resolved).toBe(
      false,
    );
  }
  for (const messages of [
    [{ ...question, approval: "block" }],
    [{ ...question, id: child.id + 1 }],
    [question, { ...question, id: child.id + 2 }],
  ]) {
    store.writeRoom({ ...saved, messages });
    const reload = new ControlRoom(store, world, agent);
    expect(reload.questionHealth.waiting).toBe(1);
    expect(reload.questionHealth.broken).toBe(messages.length - 1);
    expect(state().messages[0]?.resolved).toBe(false);
  }
  store.writeRoom(saved);
  expect(new ControlRoom(store, world, agent).ready()?.id).toBe(child.id);
  const recovered = state();
  expect(recovered.messages.find((m) => m.job === parent.id)?.resolved).toBe(
    true,
  );
  expect(new ControlRoom(store, world, agent).ready()?.id).toBe(child.id);
  expect(state()).toEqual(recovered);
});

it("counts actual reissues separately from stale, missing and orphan questions even without a browser", async () => {
  const { state, parent } = await ironQueue();
  const saved = state(),
    m = saved.messages.find((q) => q.job === parent.id);
  if (!m) throw Error();
  const now = m.at + 900_000;
  const read = () => questionHealth(saved, now);
  expect(questionHealth(saved, now - 1).stale).toBe(0);
  expect(read()).toMatchObject({
    waiting: 1,
    stale: 1,
    repeated: 0,
    broken: 0,
  });
  expect(read()).toEqual(read());
  saved.messages.push({
    ...m,
    id: m.id + 10,
    resolved: true,
    at: now - 3600001,
  });
  expect(read().repeated).toBe(0);
  saved.messages.push({
    ...m,
    id: m.id + 11,
    resolved: true,
    at: now - 3600000,
  });
  expect(read().repeated).toBe(1);
  expect(JSON.stringify(read())).not.toContain(m.text);
  m.resolved = true;
  expect(read()).toMatchObject({ waiting: 1, stale: 0, broken: 1 });
  saved.jobs = [];
  m.resolved = false;
  expect(read()).toMatchObject({ waiting: 0, broken: 1 });
});

it("checks the return stair before leaving a descent for a lit gallery and turns back after one stop", () => {
  const { world } = setup();
  for (const mode of [
    "open",
    "screened",
    "dark",
    "protected",
    "unsafe",
    "cut",
    "visited",
    "noClimb",
    "expired",
    "failed",
  ]) {
    const w = {
      ...world,
      blockLight: (p: Point) =>
        Number.isInteger(p.x) &&
        Number.isInteger(p.z) &&
        !(mode === "dark" && p.x === 30)
          ? 7
          : 0,
      safeApproach: (p: Point) => !(mode === "unsafe" && p.x === 29),
      block: (p: Point) => {
        if (p.z !== 0) return "air";
        const floor = 69 - Math.min(16, Math.max(0, p.x - 1));
        if (p.y < floor) return mode === "screened" ? "iron_ore" : "stone";
        if (p.y === floor)
          return mode === "cut" && p.x === 27 ? "lava" : "stone";
        return p.y === floor + 1 && [17, 26, 36].includes(p.x)
          ? "torch"
          : "air";
      },
    };
    const history = Array.from({ length: 12 }, (_, i) => ({
      x: -10 - i,
      y: 70,
      z: 0,
    }));
    const trip = new Prospect();
    const next = (position: Point, back = false) =>
      trip.plan(
        w,
        {
          ...world.context(),
          position,
          tick: mode === "expired" && position !== origin ? 7000 : 100,
        },
        origin,
        (p) =>
          position !== origin &&
          !back &&
          ((mode === "noClimb" && p.x === 15) ||
            (mode === "protected" && p.x === 31)),
        history,
        undefined,
        true,
      );
    const slope = next(origin);
    if (slope?.survey.x !== 17) throw Error(mode);
    trip.recordResult(slope, true, history);
    if (mode === "visited") history.unshift({ x: 36, y: 54, z: 0 });
    const stop = next({ x: 17.4, y: 54, z: 0.45 });
    if (
      ![
        "open",
        "screened",
        "failed",
        "expired",
        "dark",
        "unsafe",
        "noClimb",
      ].includes(mode)
    ) {
      expect(stop?.gallery, mode).toBeUndefined();
      continue;
    }
    expect(stop?.gallery, mode).toBe(true);
    if (!stop) throw Error();
    expect(stop.survey).toEqual({ x: 36, y: 54, z: 0 });
    trip.recordResult(stop, mode !== "failed", history);
    expect(history.includes(stop.survey)).toBe(mode !== "failed");
    const back = next(mode === "failed" ? slope.survey : stop.survey, true);
    expect(back?.returning).toBe(true);
    if (mode !== "failed") expect(back?.via).toBe(true);
  }
});

it.each(["iron_ore", "deepslate_iron_ore"])(
  "requires visible %s within a supply mission's source on every observation",
  async (item) => {
    const { world, send, blocks, add, state } = setup();
    const hidden = { ...origin, x: 4 },
      visible = { ...origin, x: 7 },
      outside = { ...origin, x: 9 };
    for (const p of [hidden, visible, outside]) blocks.set(key(p), item);
    await send({ op: "zone", zone: { kind: "source", a: hidden, b: visible } });
    await add({ kind: "supply", item, count: 1 });
    const s = state(),
      job = s.jobs[0];
    if (!job) throw Error();
    const context = world.context();
    const read = vi.fn(world.block);
    const check = (sites: Point[]) =>
      missionStep(
        s,
        job,
        view,
        { ...world, block: read, ironSites: () => sites },
        context,
      );
    expect(missionStep(s, job, view, world, context).op).toBeUndefined();
    expect(check([outside]).op).toBeUndefined();
    expect(check([outside, visible]).op).toMatchObject({
      kind: "move_to",
      position: { ...visible, x: 7.5, z: 0.5 },
    });
    context.position = { ...visible, x: 6 };
    expect(check([]).op).toBeUndefined();
    expect(check([visible]).op).toEqual({ kind: "dig", position: visible });
    s.zones.push({
      kind: "protect",
      dimension: context.dimension,
      id: 101,
      a: visible,
      b: visible,
    });
    expect(check([visible]).op).toBeUndefined();
    expect(read).not.toHaveBeenCalledWith(hidden);
    s.zones.push({
      kind: "supply",
      dimension: context.dimension,
      id: 102,
      a: origin,
      b: origin,
    });
    blocks.set(key(origin), "chest");
    context.position = origin;
    expect(check([visible]).op?.kind).toBe("open_window");
    Object.assign(context.stock, { [item]: 1 });
    expect(check([visible]).done).toBe(true);
  },
);

it("filters by requested material, source and protection before limiting visible ore", async () => {
  const { world, send, add, state, blocks } = setup();
  const ores = Array.from({ length: 73 }, (_, i) => ({
    position: new Vec3(1 + (i % 9), 70, Math.floor(i / 9)),
    name: i >= 48 && i < 72 ? "deepslate_iron_ore" : "iron_ore",
  }));
  const bot = {
    canSeeBlock: () => true,
    findBlocks: ({
      matching,
      count,
    }: {
      matching: (block: (typeof ores)[number]) => boolean;
      count: number;
    }) =>
      ores
        .filter(matching)
        .slice(0, count)
        .map((b) => b.position),
  } as unknown as Bot;
  for (const b of ores) blocks.set(key(b.position), b.name);
  const survey = new Survey(() => bot, "test");
  expect(survey.ironSites()).toHaveLength(12);
  const a = { x: 1, y: 70, z: 2 },
    b = { x: 9, y: 70, z: 8 };
  await send({ op: "zone", zone: { kind: "source", a, b } });
  await add({ kind: "supply", item: "iron_ore", count: 1 });
  const s = state(),
    job = s.jobs[0];
  if (!job) throw Error();
  s.zones.push({
    kind: "protect",
    dimension: "overworld",
    id: 103,
    a,
    b: { ...b, z: 5 },
  });
  const result = missionStep(
    s,
    job,
    view,
    { ...world, ironSites: survey.ironSites.bind(survey) },
    world.context(),
  );
  expect(result.op).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 70, z: 8.5 },
  });
});

it.each([
  ["arrived", false],
  ["failed", false],
  ["arrived", true],
  ["failed", true],
  ["surface", false],
  ["gallery", false],
] as const)(
  "starts a rested iron trip along the lit stair with the original leg budget (%s, missed inspection %s)",
  (outcome, missed) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { world } = setup();
      const c = {
        ...world.context(),
        position: origin,
        tick: 100,
        health: 20,
        food: 20,
        rain: false,
      };
      const w = {
        ...world,
        safeApproach: () => true,
        blockLight: () => 9,
        block: (p: Point) => {
          if (p.z !== 0 && p.x > 45) return "air";
          const floor = 69 - Math.min(15, Math.max(0, p.x - 45));
          if (p.y <= floor) return "stone";
          return p.x === 60 && p.y === floor + 1 ? "torch" : "air";
        },
      };
      const trip = new Prospect();
      const history = Array.from({ length: 12 }, (_, i) => ({
        x: -25 - i,
        y: 70,
        z: 0,
      }));
      history[0] = { x: 55, y: 60, z: 0 };
      const start = trip.plan(w, c, origin, () => false, history);
      if (!start) throw Error();
      trip.recordResult(start, true, history);
      const back = trip.plan(
        w,
        { ...c, position: start.survey, food: 13 },
        origin,
        () => false,
        history,
      );
      if (!back?.returning) throw Error();
      trip.recordResult(back, true, history);
      const memory = initialExperience(c.dimension, Date.now());
      const fresh = (
        changes: Partial<typeof c> = {},
        worldChanges: Partial<typeof w> = {},
        iron = true,
        avoid = (p: Point) => p.x > 70,
        allowed = true,
      ) =>
        trip.reconsider(
          { ...w, ...worldChanges },
          { ...c, ...changes },
          origin,
          avoid,
          history,
          () => allowed,
          iron,
          undefined,
          false,
          memory,
        );
      if (missed)
        trip.recordInspection({ ...origin, z: 12 }, false, w, undefined);
      expect(fresh()).toBeUndefined();
      vi.advanceTimersByTime(20000);
      const step = fresh();
      expect(step?.phase).toContain("照明をたどる");
      if (!step) throw Error();
      expect(step.survey).toEqual({ x: 30, y: 70, z: 0 });
      expect(fresh()).toEqual(step);
      expect(history).toHaveLength(13);
      expect(fresh({ rain: true, tick: 15000 })).toEqual(step);
      for (const cond of [{ food: 15 }, { health: 17 }])
        expect(fresh(cond)).toEqual(step);
      expect(fresh({ tick: 6000 })?.phase).toContain("照明");
      expect(fresh({}, {}, false)?.phase).not.toContain("照明");
      expect(fresh({}, { blockLight: () => 0 })?.phase).toContain("照明");
      expect(fresh({}, { safeApproach: () => false })).toEqual(step);
      expect(fresh({}, {}, true, (p) => p.x === 46)?.phase).not.toContain(
        "照明",
      );
      expect(fresh({}, {}, true, undefined, false)).toBeUndefined();
      const nearby = { ...step.survey, z: 4 };
      trip.recordInspection(nearby, true, w, memory);
      expect(memory.inspections?.[0]).toMatchObject(nearby);
      expect(fresh()).toEqual(step);
      const surface = () => fresh({}, {}, false)?.survey;
      const previous = surface();
      if (!previous) throw Error();
      trip.recordInspection(previous, true, w, memory);
      const different = surface();
      if (!different) throw Error();
      expect(
        Math.hypot(different.x - previous.x, different.z - previous.z),
      ).toBeGreaterThanOrEqual(10);
      expect(fresh()).toEqual(step);
      const blocked = new Prospect();
      blocked.plan(w, c, origin, () => false);
      blocked.recordResult(back, true);
      blocked.recordInspection(nearby, false, w, undefined);
      vi.advanceTimersByTime(20000);
      expect(
        blocked.reconsider(
          w,
          c,
          origin,
          () => false,
          history,
          () => true,
          true,
        )?.stairStart,
      ).toBeFalsy();
      expect(fresh({}, {}, true, (p) => p.x === 46)?.stairStart).toBeFalsy();
      if (outcome === "surface" || outcome === "gallery") {
        // During the initial rest a temporary deferral can leave only
        // the surface branch. When that move fails the stair may be
        // usable again before the original pause ends.
        memory.until = Date.now() + 10000;
        const detour = fresh();
        expect(detour?.restartFrom).toEqual(origin);
        if (!detour || detour.stairStart) throw Error();
        if (outcome === "gallery") {
          trip.recordResult(
            { ...detour, gallery: true, resumeFace: true },
            false,
            history,
          );
          vi.advanceTimersByTime(20000);
          expect(fresh()).toBeUndefined();
          return;
        }
        trip.recordResult(detour, false, history);
        vi.advanceTimersByTime(19999);
        expect(fresh()).toBeUndefined();
        vi.advanceTimersByTime(1);
        expect(fresh({}, {}, false)).toBeUndefined();
        expect(fresh()?.stairStart).toBe(true);
        return;
      }
      history.push(step.survey);
      expect(fresh()?.phase).not.toContain("照明");
      history.pop();
      trip.recordResult(step, outcome === "arrived", history);
      expect(fresh()).toBeUndefined();
      if (outcome === "failed") {
        expect(history).toHaveLength(13);
        expect(trip.localWork(Date.now(), c.dimension)).toBe(true);
        // A failed restart stays excluded. A second lit stair can open
        // during the same pause, outside the old deep visit's search cone.
        const both = {
          block: (p: Point) =>
            Math.abs(p.z) > 5 ? "air" : w.block({ ...p, x: Math.abs(p.x) }),
        };
        vi.advanceTimersByTime(19999);
        expect(fresh({}, both)).toBeUndefined();
        vi.advanceTimersByTime(1);
        expect(fresh()).toBeUndefined();
        expect(fresh({}, both, false)).toBeUndefined();
        // Failing the first leg does not cancel useful local work.
        const inspection = trip.inspect(
          w,
          c,
          origin,
          () => false,
          history,
          true,
          false,
          () => true,
          memory,
        );
        expect(inspection?.op?.kind).toBe("move_to");
        if (!inspection) throw Error();
        trip.recordInspection(inspection.inspection, true, w, memory);
        expect(fresh()).toBeUndefined();
        expect(fresh({}, both, true, (p) => p.x === -46)).toBeUndefined();
        expect(fresh({}, both, true, undefined, false)).toBeUndefined();
        const alternate = fresh({}, both);
        expect(alternate?.survey).toEqual({ x: -30, y: 70, z: 0 });
        if (!alternate?.stairStart) throw Error();
        expect(history).toHaveLength(13);
        trip.recordResult(alternate, !missed, history);
        if (missed) {
          vi.advanceTimersByTime(21000);
          expect(fresh({}, both)).toBeUndefined();
          expect(trip.localWork(Date.now(), c.dimension)).toBe(true);
          expect(history).toHaveLength(13);
        } else {
          expect(trip.localWork(Date.now(), c.dimension)).toBe(false);
          expect(history).toHaveLength(14);
          const lower = trip.plan(
            { ...w, ...both },
            { ...c, position: alternate.survey },
            origin,
            () => false,
            history,
            undefined,
            true,
          );
          expect(lower?.survey).toEqual({ x: -60, y: 55, z: 0 });
        }
        return;
      }
      const lower = trip.plan(
        w,
        { ...c, position: step.survey },
        origin,
        () => false,
        history,
        undefined,
        true,
      );
      expect(lower?.survey).toEqual({ x: 60, y: 55, z: 0 });
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  "lower",
  "failed",
  "blocked",
  "gap",
  "flat",
  "diverted",
  "not iron",
  "unconfirmed",
  "late",
  "spent",
])(
  "continues a witnessed descent instead of counting waypoints (%s)",
  (mode) => {
    const { world } = setup();
    const trip = new Prospect();
    const history = Array.from({ length: 12 }, (_, i) => ({
      ...origin,
      x: -20 - i,
    }));
    const at = (x: number) => ({ ...origin, x, y: origin.y - x });
    const w = {
      ...world,
      blockLight: () => 12,
      safeApproach: () => true,
      block: (p: Point) => {
        if (p.z !== 0 || p.x < 0 || p.x > 48 || (mode === "gap" && p.x === 32))
          return "air";
        const y = at(p.x).y;
        if (p.y < y) return "stone";
        return p.y === y && p.x % 6 === 0 ? "torch" : "air";
      },
    };
    const plan = (position: Point, stop?: Point) =>
      trip.plan(
        w,
        { ...world.context(), position, tick: mode === "late" ? 16000 : 100 },
        origin,
        (p) => mode === "blocked" && p.x === 34,
        history,
        undefined,
        mode !== "not iron",
        undefined,
        stop,
      );
    for (let x = 6; x <= 30; x += 6) {
      const survey = at(x);
      const leg = { survey, stairSteps: 6, phase: "survey", returning: false };
      if (x === 24 && mode === "flat") leg.survey = { ...survey, y: at(30).y };
      if (x === 30 && mode === "unconfirmed")
        Reflect.deleteProperty(leg, "stairSteps");
      if (x === 6)
        trip.plan(
          w,
          world.context(),
          origin,
          () => false,
          history,
          undefined,
          true,
        );
      trip.recordResult(leg, !(mode === "failed" && x === 24), history);
    }
    const leg = plan(
      mode === "diverted" ? at(20) : at(30),
      mode === "spent" ? undefined : at(36),
    );
    if (!["lower", "late", "spent"].includes(mode)) {
      expect(leg?.stairSteps).toBeUndefined();
      return;
    }
    expect(leg).toMatchObject({
      returning: false,
      survey: at(mode === "spent" ? 48 : 36),
    });
    if (!leg) throw Error();
    trip.recordResult(leg, true, history);
    if (mode === "spent") {
      expect(plan(leg.survey)?.stairSteps).toBeUndefined();
      return;
    }
    expect(plan(leg.survey)).toMatchObject({
      returning: false,
      survey: at(48),
    });
  },
);

it.each([
  "fit",
  "short",
  "failed",
  "unknown",
  "over",
  "dark",
  "late",
  "diverted",
])(
  "only spends verified spare stair steps once on a short gallery (%s)",
  (mode) => {
    const { world } = setup();
    const w = {
      ...world,
      blockLight: (p: Point) => (mode === "dark" && p.x === 23 ? 0 : 10),
      safeApproach: () => true,
      block: (p: Point) => {
        if (p.z !== 0) return "air";
        const floor = 69 - Math.min(16, Math.max(0, p.x - 1));
        if (p.y <= floor) return "stone";
        return p.y === floor + 1 && [17, 29, 38].includes(p.x)
          ? "torch"
          : "air";
      },
    };
    const trip = new Prospect();
    const history = Array.from({ length: 12 }, (_, i) => ({
      x: -10 - i,
      y: 70,
      z: 0,
    }));
    const plan = (position: Point) =>
      trip.plan(
        w,
        {
          ...world.context(),
          position,
          tick: mode === "late" && position !== origin ? 6000 : 100,
        },
        origin,
        () => false,
        history,
        undefined,
        true,
      );
    const descent = plan(origin);
    if (!descent) throw Error();
    for (let i = 0; i < 5; i++) {
      const leg = {
        ...descent,
        survey: i === 4 ? descent.survey : { x: -1 - i, y: 70, z: 0 },
        stairSteps:
          i < 4 ? 30 : mode === "short" ? 19 : mode === "over" ? 0 : 18,
      };
      if (mode === "unknown" && i === 3)
        Reflect.deleteProperty(leg, "stairSteps");
      trip.recordResult(leg, !(i === 3 && mode === "failed"), history);
    }
    const here =
      mode === "diverted" ? { ...descent.survey, x: 21 } : descent.survey;
    const next = plan(here);
    if (mode !== "fit" && mode !== "late" && mode !== "dark") {
      expect(next?.gallery).toBeUndefined();
      return;
    }
    expect(next?.gallery).toBe(true);
    if (!next) throw Error();
    expect(next.survey.x).toBe(29);
    trip.recordResult(next, true, history);
    expect(plan(next.survey)?.returning).toBe(true);
  },
);

it.each(["arrival", "short", "different"])(
  "matches covered approaches to the selected survey only (%s)",
  async (mode) => {
    const { world, store, agent } = setup();
    const c = world.context();
    Object.assign(c.stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      bread: 6,
      torch: 4,
    });
    const shooter = {
      name: "pillager",
      type: "hostile",
      height: 1.95,
      position: new Vec3(-8, 67, 0),
    };
    const survey = new Survey(
      () =>
        ({
          registry: { entitiesByName: {} },
          entity: { position: new Vec3(0.5, 70, 0.5) },
          entities: [shooter],
          world: { raycast: () => ({}) },
        }) as unknown as Bot,
      "test",
    );
    const w = {
      ...world,
      context: () => c,
      block: (p: Point) => (p.y < 70 ? "dirt" : "air"),
      safeApproach: (p: Point) =>
        survey.safeApproach(mode === "different" ? { ...p } : p),
      observeApproaches: survey.observeApproaches.bind(survey),
    };
    store.writeRoom(roomSchema.parse({ landmarks: { home: origin } }));
    const room = new ControlRoom(store, w, agent);
    const viewNow = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: { ...view.self, eyeHeight: 1.62 },
    };
    room.provision(viewNow, () => false, "preview");
    const action = room.provision(viewNow, () => false);
    if (!action || !("survey" in action)) throw Error("expected a prospect");
    const old = room.decisions[0]?.approach;
    expect(old?.covered).toBeGreaterThan(0);
    expect(old?.arrival).toBe(mode === "different" ? null : "pending");
    await room.supply(
      action,
      async (op) => {
        if (op.kind === "move_to" && mode !== "short") c.position = op.position;
        return view;
      },
      () => true,
    );
    expect(room.decisions[0]?.approach?.arrival).toBe(
      mode === "different" ? null : mode === "short" ? "missed" : "confirmed",
    );
    expect(old?.arrival).toBe(mode === "different" ? null : "pending");
    expect(room.decisions[1]?.approach?.arrival).toBeNull();
  },
);
it.each([
  "air",
  "lava",
  "dark",
  "protected",
  "exposed",
  "enemy",
  "no exit",
  "weather",
  "hunger",
  "injury",
  "late",
  "foreign",
  "short",
  "unseen",
  "chest",
  "failure",
  "limit",
  "restart",
])("samples only visible rock from a reached stair (%s)", (mode) => {
  const { world } = setup();
  const trip = new Prospect();
  const h = { x: 0, y: 70, z: 0 },
    p = { x: 41, y: 30, z: 0 };
  const history = Array.from({ length: 12 }, (_, i) => ({
    x: -10 - i,
    y: 70,
    z: 0,
  }));
  const mined = new Set<number>();
  let hidden = "stone",
    opened = false,
    arrived = false;
  const w = {
    ...world,
    blockLight: () => (arrived && mode === "dark" ? 1 : 12),
    safeApproach: (q: Point) => !(mode === "enemy" && q.z !== 0),
    visibleFloor: () => mode !== "unseen",
    block: (q: Point) => {
      if (q.z === 0) {
        if (arrived && mode === "no exit" && q.x === 37) return "lava";
        const floor = 69 - Math.min(40, Math.max(0, q.x - 1));
        return q.y < floor
          ? "stone"
          : q.y === floor
            ? "andesite"
            : q.y === floor + 1 && q.x === 41
              ? "torch"
              : "air";
      }
      if (mode === "limit" && q.x === 41 && q.y === 31 && mined.has(q.z))
        return "air";
      if (q.z < 0 && mode !== "limit") return "air";
      if (q.x === 41 && q.y === 31 && q.z === 1)
        return opened ? "air" : mode === "exposed" ? "iron_ore" : "stone";
      if (q.x === 41 && q.y === 31 && q.z === 2)
        return ["air", "lava", "chest"].includes(mode) ? mode : hidden;
      return "stone";
    },
  };
  const c = { ...world.context(), position: h, tick: 500 };
  const first = trip.plan(w, c, h, () => false, history, undefined, true);
  if (!first) throw Error("expected first approach");
  trip.recordResult(first, true, history);
  const last = trip.plan(
    w,
    { ...c, position: first.survey },
    h,
    () => false,
    history,
    undefined,
    true,
  );
  if (last?.survey.x !== 41) throw Error("expected wall approach");
  trip.recordResult(last, mode !== "short", history);
  arrived = true;
  const check = () =>
    (mode === "restart" ? new Prospect() : trip).sampleWall(
      w,
      {
        ...c,
        position: mode === "limit" ? { ...p, x: p.x + 0.5, z: p.z + 0.5 } : p,
        health: mode === "injury" ? 15 : 20,
        food: mode === "hunger" ? 12 : 20,
        tick: mode === "late" ? 18000 : 100,
        rain: mode === "weather",
        dimension: mode === "foreign" ? "the_end" : c.dimension,
      },
      (q) => mode === "protected" && q.z !== 0,
    );
  if (
    ["foreign", "short", "restart", "unseen", "protected", "exposed"].includes(
      mode,
    )
  ) {
    expect(check()).toBeUndefined();
    return;
  }
  const before = check();
  expect(before).toEqual({ position: { x: 41, y: 31, z: 1 }, rock: "stone" });
  hidden = "iron_ore";
  expect(check()).toEqual(before);
  if (mode === "failure") {
    trip.recordSample(false);
    expect(check()).toBeUndefined();
    return;
  }
  opened = true;
  trip.recordSample(true);
  if (mode === "air") {
    expect(check()?.position.z).toBe(3);
    return;
  }
  if (mode === "lava" || mode === "chest") {
    expect(check()).toBeUndefined();
    return;
  }
  if (mode === "limit") expect(check()?.position.z).toBe(-1);
  else expect(check()).toBeUndefined();
  hidden = "stone";
  if (mode === "limit") {
    for (const z of [-1, 2, -2, 3, -3, 4, -4]) {
      expect(check()?.position.z).toBe(z);
      mined.add(z);
      trip.recordSample(true);
    }
    expect(check()).toBeUndefined();
    return;
  }
  expect(check()?.position.z).toBe(2);
  hidden = "lava";
  expect(check()).toBeUndefined();
});
const sampleCases = [
  "arrive",
  "veto",
  "reserve",
  "exposure",
  "worn hand",
  "empty hand",
  "late equip",
];
it.each(sampleCases)(
  "rechecks a small sample before digging in the live supply path (%s)",
  async (mode) => {
    const { world, store, agent, operator } = setup();
    let blocked = false,
      opened = false;
    const c = {
      ...world.context(),
      stock: { stone_pickaxe: 1, bread: 5, stone_sword: 1, torch: 8 },
    };
    const w = {
      ...world,
      context: () => c,
      blockLight: () => 12,
      safeApproach: (q: Point) => !(blocked && q.z !== 0),
      visibleFloor: () => true,
      ironSites: () => (opened ? [{ x: 41, y: 31, z: 2 }] : []),
      block: (q: Point) => {
        if (q.z === 0) {
          const floor = 69 - Math.min(40, Math.max(0, q.x - 1));
          return q.y < floor
            ? "stone"
            : q.y === floor
              ? "andesite"
              : q.y === floor + 1 && q.x === 41
                ? "torch"
                : "air";
        }
        if (q.z < 0) return "air";
        if (q.x === 41 && q.y === 31 && q.z === 1)
          return opened ? "air" : "stone";
        if (q.x === 41 && q.y === 31 && q.z === 2) return "iron_ore";
        return "stone";
      },
    };
    const v = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: {
        ...view.self,
        inventory: [],
        equipment: {
          hand: {
            name: "stone_pickaxe",
            durability: mode === "reserve" ? 0 : 120,
          },
        },
      },
    } as unknown as PlayerBodyObservation;
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: origin },
        prospect: Array.from({ length: 12 }, (_, i) => ({
          x: -10 - i,
          y: 70,
          z: 0,
        })),
      }),
    );
    const room = new ControlRoom(store, w, agent);
    const next = () => room.provision(v, () => false);
    // A shortage informs preparation but cannot veto the first descent.
    expect(next()?.op?.kind).toBe("move_to");
    expect(c.position.y).toBe(70);
    c.stock.torch = 24;
    c.stock.bread = 8;
    for (let i = 0; i < 2; i++) {
      const step = next();
      if (!step || step.op?.kind !== "move_to") throw Error("approach");
      await room.supply(
        step,
        async (op) => {
          if (op.kind === "move_to") c.position = op.position;
          return v;
        },
        () => true,
      );
    }
    expect(c.position.y).toBe(30);
    if (
      mode === "worn hand" ||
      mode === "empty hand" ||
      mode === "late equip"
    ) {
      c.stock.stone_pickaxe = 3;
      const worn = { name: "stone_pickaxe", durability: 1 };
      const spare = { name: "stone_pickaxe", durability: 12 };
      const fresh = { name: "stone_pickaxe", durability: 131 };
      Object.assign(v.self, {
        inventory: [fresh, spare, worn],
        equipment: { hand: mode === "worn hand" ? worn : null },
      });
      if (mode !== "worn hand") {
        const equip = next();
        expect(equip).toMatchObject({
          op: { kind: "equip", item: "stone_pickaxe", destination: "hand" },
          probe: { pick: "stone_pickaxe", minimumDurability: 1 },
        });
        if (mode === "late equip") {
          if (!equip) throw Error("missing equip");
          await room.supply(
            equip,
            async () => null,
            () => true,
          );
          const clock = vi
            .spyOn(Date, "now")
            .mockReturnValue(Date.now() + 5000);
          onTestFinished(() => {
            clock.mockRestore();
          });
          // Past the dispatch delay, the unconfirmed operation is still suppressed.
          expect(next()?.op).not.toEqual(equip.op);
          expect(
            room.decisions[0]?.checks.some(
              (check) =>
                check.area === "再試行" && check.detail.includes("equip"),
            ),
          ).toBe(true);
          clock.mockReturnValue(Date.now() + 5000);
        }
        Object.assign(v.self.equipment, { hand: worn });
      }
      const last = next();
      expect(last).toMatchObject({
        op: { kind: "dig" },
        probe: { minimumDurability: 1 },
      });
      if (!last) throw Error("missing last cut");
      await room.supply(
        last,
        async () => {
          opened = true;
          Object.assign(v.self, {
            inventory: [fresh, spare],
            equipment: { hand: null },
          });
          c.stock.stone_pickaxe = 2;
          return v;
        },
        () => true,
      );
      expect(next()?.op).toMatchObject({
        kind: "equip",
        item: "stone_pickaxe",
        destination: "hand",
      });
      if (mode === "late equip") {
        await room.command(
          {
            command: { op: "mode", mode: "auto", locks: ["equip"] },
            request: randomUUID(),
            dimension: c.dimension,
          },
          operator,
        );
        expect(roomSchema.parse(store.readRoom()).locks).toEqual(["equip"]);
        expect(next()?.op?.kind).not.toBe("equip");
      }
      Object.assign(v.self.equipment, { hand: spare });
      expect(next()?.op).toMatchObject({
        kind: "dig",
        position: { x: 41, y: 31, z: 2 },
      });
      return;
    }
    const cut = next();
    if (mode === "reserve") {
      expect(cut?.op?.kind).not.toBe("dig");
      return;
    }
    if (!cut?.probe) throw Error("missing sample");
    expect(cut.op).toMatchObject({
      kind: "dig",
      position: { x: 41, y: 31, z: 1 },
    });
    let invoked = false;
    await room.supply(
      cut,
      async (_op, _phase, _expected, confirm) => {
        invoked = true;
        expect(confirm?.()).toBe(true);
        if (mode === "veto") blocked = true;
        if (mode === "exposure") opened = true;
        expect(confirm?.()).toBe(mode !== "exposure");
        if (mode !== "arrive") return null;
        opened = true;
        return v;
      },
      () => true,
    );
    expect(invoked).toBe(true);
    if (mode === "arrive")
      expect(next()?.op).toMatchObject({
        kind: "dig",
        position: { x: 41, y: 31, z: 2 },
      });
  },
);

it.each([
  "falling",
  "lower",
  "other",
  "held",
  "near",
  "blocked",
  "far",
  "lost",
  "expired",
] as const)(
  "handles the last falling log without chasing unrelated drops (%s)",
  async (variant) => {
    const { world, store, agent, blocks } = setup();
    store.writeRoom(roomSchema.parse({ landmarks: { home: origin } }));
    const root = { ...origin, x: 46 },
      upper = { ...root, y: 73 };
    blocks.set(key(upper), "birch_log");
    blocks.set(key({ ...root, y: 69 }), "dirt");
    const stock = { birch_log: 3, bread: 4, stone_axe: 1 };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          stock: { ...stock },
          position: { ...origin, x: 45 },
        }),
      },
      agent,
    );
    const harvest = {
      dimension: "overworld",
      root,
      log: "birch_log",
      logs: [upper],
      stump: false,
      scaffold: [],
    };
    await room.supply(
      {
        phase: "伐採",
        timber: root,
        harvest,
        op: { kind: "dig", position: upper },
        expectedBlock: "birch_log",
      },
      async () => {
        blocks.delete(key(upper));
        if (variant === "blocked") blocks.set(key({ ...root, y: 71 }), "stone");
        if (variant === "held") stock.birch_log++;
        return view;
      },
      () => true,
    );
    if (variant === "expired") {
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3000);
      onTestFinished(() => {
        clock.mockRestore();
      });
    }
    const item = {
      id: 11,
      distance: 3.4,
      position: {
        dimension: "overworld",
        x: variant === "far" ? 50 : 46.5,
        y: variant === "lower" ? 67 : variant === "near" ? 70 : 73.1,
        z: 0.5,
      },
      droppedItem: {
        name: variant === "other" ? "oak_log" : "birch_log",
        count: 1,
      },
    };
    const observed = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: { entities: variant === "lost" ? [] : [item] },
      },
    } as unknown as PlayerBodyObservation;
    const next = () => room.provision(observed, () => false);
    const picked = next();
    if (variant === "falling" || variant === "near") {
      expect(picked?.op).toEqual({ kind: "collect_item", entityId: 11 });
      if (!picked) throw Error();
      await room.supply(
        picked,
        async () => null,
        () => true,
      );
      expect(next()?.op?.kind).not.toBe("collect_item");
    } else expect(picked?.op?.kind).not.toBe("collect_item");
  },
);

it("replans a blocked timber return and processes one log after navigation fails", async () => {
  const { world, store, agent, blocks } = setup();
  store.writeRoom(roomSchema.parse({ landmarks: { home: origin } }));
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const trunk = { ...origin, x: 46 };
  blocks.set(key(trunk), "birch_log");
  const stock = { birch_log: 0, bread: 4, stone_axe: 1 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({
        ...world.context(),
        stock,
        position: { ...origin, x: 45 },
      }),
      recipe: survey.recipe.bind(survey),
    },
    agent,
  );
  await room.supply(
    {
      phase: "伐採",
      timber: trunk,
      op: { kind: "dig", position: trunk },
      expectedBlock: "birch_log",
    },
    async () => {
      blocks.delete(key(trunk));
      stock.birch_log = 2;
      return view;
    },
    () => true,
  );
  const next = (stage: "selection" | "preview" = "selection") =>
    room.provision(view, () => false, stage);
  const back = next();
  expect(back?.op).toMatchObject({ kind: "move_to", position: { x: 0.5 } });
  if (!back) throw Error();
  await room.supply(
    back,
    async () => null,
    () => true,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  onTestFinished(() => {
    clock.mockRestore();
  });
  const craft = { kind: "craft", item: "birch_planks", count: 4 };
  expect(next("preview")?.op).toEqual(craft);
  expect(next()?.op).toEqual(craft);
});

it.each([
  "early",
  "shelter",
  "interrupted",
  "deadline",
  "late crossing",
  "miss with neighbor",
  "miss alone",
  "far",
  "available",
  "gone",
  "expired",
  "no seeds",
  "sowing locked",
  "seeds recovered",
] as const)(
  "rechecks a nearby timber approach past the workshop boundary during the exploration pause (%s)",
  async (condition) => {
    const { store, world, agent, blocks, state, operator } = setup();
    const s = state();
    s.landmarks = { home: origin };
    s.experience = initialExperience("overworld", Date.now());
    s.experience.alarm = "鉄の工程が15分停滞";
    const timed = [
      "early",
      "shelter",
      "interrupted",
      "deadline",
      "late crossing",
      "far",
    ].includes(condition);
    if (!timed)
      s.experience.side = { since: 1, until: 2, reason: "照明", steps: 10 };
    prepare(s, { ...world.context(), stock: {} }, Date.now());
    if (!s.expedition) throw Error();
    Object.assign(s.expedition, { made: 68, used: 9, frequent: true });
    const plot = { ...origin, z: 2 };
    if (
      condition === "no seeds" ||
      condition === "sowing locked" ||
      condition === "seeds recovered"
    ) {
      s.replant = { dimension: "overworld", position: plot };
      blocks.set(key({ ...plot, y: 69 }), "farmland");
    }
    if (condition === "sowing locked") s.locks.push("place");
    store.writeRoom(s);
    const stock = {
      bread: 10,
      torch: 59,
      stone_pickaxe: 1,
      stone_sword: 1,
      stone_axe: 1,
      stone_shovel: 1,
      stone_hoe: 1,
      stick: 10,
      raw_iron: 22,
      wheat_seeds: condition === "sowing locked" ? 1 : 0,
    };
    const trunk = { ...origin, x: condition === "far" ? 90 : 20 };
    blocks.set(key(trunk), "birch_log");
    blocks.set(key({ ...trunk, y: 69 }), "dirt");
    blocks.set(key({ ...trunk, y: 71 }), "birch_leaves");
    const neighbor = { ...trunk, z: 2 };
    const trees = [trunk];
    let position = origin;
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock, position }),
      trees: () => trees,
    };
    const room = new ControlRoom(store, w, agent);
    // Seed a completed return so the real exploration pause and replan run.
    // eslint-disable-next-line @typescript-eslint/dot-notation
    const trip = room["provisioner"]["prospect"];
    trip.resumeWorkshop(w.context(), origin, origin);
    trip.recordResult(
      { survey: origin, phase: "return", returning: true },
      true,
    );
    const next = () => room.provision(view, () => false);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => {
      clock.mockRestore();
    });
    if (condition === "deadline") clock.mockReturnValue(trip.resumeAt - 11000);
    if (condition === "late crossing")
      clock.mockReturnValue(trip.resumeAt - 90000);
    if (condition === "shelter") {
      const inside = room.provision(
        view,
        () => false,
        "selection",
        (p) => p.x < 5,
      );
      expect(inside?.timber).toBeUndefined();
      clock.mockReturnValue(trip.resumeAt - 120000);
    }
    const start = next();
    if (condition === "deadline" || condition === "far") {
      expect(start?.timber).toBeUndefined();
      clock.mockReturnValue(trip.resumeAt + 1);
      expect(next()?.timber).toEqual(trunk);
      return;
    }
    expect(start?.phase).toContain("原木を採取");
    if (!start || start.op?.kind !== "move_to") throw Error();
    if (condition === "interrupted") {
      const send = (command: unknown) =>
        room.command(
          { command, request: randomUUID(), dimension: "overworld" },
          operator,
        );
      for (const priority of [50, 80]) {
        await send({
          op: "add",
          plan: {
            title: "move",
            goal: "",
            priority,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "move", target },
          },
          urgent: false,
        });
      }
      expect(room.ready()?.priority).toBe(80);
      const execute = vi.fn();
      await room.supply(start, execute, () => true);
      expect(execute).not.toHaveBeenCalled();
      await send({ op: "stop" });
      const restored = new ControlRoom(store, w, agent);
      expect(store.snapshot().stopped).toBe(true);
      expect(restored.provision(view, () => false)).toBeUndefined();
      expect(state().expedition?.made).toBe(68);
      expect(
        state()
          .jobs.map((j) => j.priority)
          .sort(),
      ).toEqual([50, 80]);
      return;
    }
    await room.supply(
      start,
      async () => {
        position = { ...origin, x: 18 };
        return view;
      },
      () => true,
    );
    if (condition === "gone") {
      blocks.delete(key(trunk));
      room.provision(view, () => false, "preview");
      blocks.set(key(trunk), "birch_log");
      expect(room.provision(view, () => false, "preview")?.timber).toEqual(
        trunk,
      );
      blocks.delete(key(trunk));
    }
    if (condition === "expired") {
      clock.mockReturnValue(Date.now() + 121000);
    }
    if (condition === "seeds recovered") stock.wheat_seeds = 1;
    if (condition === "late crossing")
      clock.mockReturnValue(trip.resumeAt - 11000);
    const after = next();
    if (condition === "miss with neighbor" || condition === "miss alone") {
      if (!after || after.op?.kind !== "dig") throw Error("expected first cut");
      await room.supply(
        after,
        async () => null,
        () => true,
      );
      if (condition === "miss with neighbor") {
        trees.push(neighbor);
        blocks.set(key(neighbor), "birch_log");
        blocks.set(key({ ...neighbor, y: 69 }), "dirt");
        blocks.set(key({ ...neighbor, y: 71 }), "birch_leaves");
        clock.mockReturnValue(Date.now() + 800);
        const retry = next();
        expect(retry).toMatchObject({
          timber: neighbor,
          op: { kind: "dig", position: neighbor },
        });
        if (!retry) throw Error();
        await room.supply(
          retry,
          async () => null,
          () => true,
        );
      }
      clock.mockReturnValue(Date.now() + 800);
      expect(next()?.op).toMatchObject({
        kind: "move_to",
        position: { x: 0.5, z: 0.5 },
      });
      position = origin;
      clock.mockReturnValue(Date.now() + 61000);
      expect(next()?.timber).toBeUndefined();
      clock.mockReturnValue(Date.now() + 121000);
      expect(next()?.timber).toEqual(trunk);
      return;
    }
    if (condition === "seeds recovered") {
      expect(after?.phase).toContain("植え直す");
      expect(after?.op).toMatchObject({
        kind: "move_to",
        position: { z: 2.5 },
      });
    } else if (condition === "expired" || condition === "gone") {
      expect(after?.op).toMatchObject({
        kind: "move_to",
        position: { x: 0.5, z: 0.5 },
      });
    } else {
      expect(after?.op).toMatchObject({ kind: "dig", position: trunk });
    }
    if (s.replant) expect(state().replant).toEqual(s.replant);
    expect(remaining(state())).toBe(60);
  },
);

it.each(["continue", "blocked", "late", "expired", "no route"] as const)(
  "rechecks the timber leg when the shovel recipe competes with charcoal (%s)",
  async (condition) => {
    const { world, store, agent, blocks } = setup();
    store.writeRoom(roomSchema.parse({ landmarks: { home: origin } }));
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const trunk = { ...origin, x: 46 },
      via = { ...origin, x: 13 };
    const stock = {
      bread: 4,
      stone_axe: 1,
      stone_pickaxe: 1,
      stone_sword: 1,
      stick: 3,
    };
    let position = origin,
      tick = 300,
      blocked = false;
    for (const [p, n] of [
      [trunk, "birch_log"],
      [{ ...trunk, y: 69 }, "dirt"],
      [{ ...trunk, y: 71 }, "birch_leaves"],
      [target, "chest"],
      [{ ...origin, z: 2 }, "crafting_table"],
    ] as const)
      blocks.set(key(p), n);
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock, position, tick }),
        recipe: survey.recipe.bind(survey),
        baseChests: () => [target],
        trees: () => [trunk],
        safeApproach: (p) => !blocked || p.x < 20,
        timberRoute: () =>
          condition === "no route" && position.x > 0
            ? undefined
            : {
                target: trunk,
                via: position.x === 0 ? via : { ...via, x: 26 },
              },
      },
      agent,
    );
    const next = () =>
      room.provision(
        { ...view, perception: { ...view.perception, blocks: [] } },
        () => false,
      );
    async function perform(kind: string) {
      const a = next();
      expect(a?.op?.kind).toBe(kind);
      if (!a) throw Error();
      await room.supply(
        a,
        async (op) => {
          if (op.kind === "move_to") position = { ...op.position };
          return {
            ...view,
            window: {
              id: 1,
              type: "minecraft:generic_9x3",
              slots: Array.from({ length: 63 }, (_, i) =>
                i === 0 ? { name: "cobblestone", count: 1 } : null,
              ),
              inventoryStart: 27,
              inventoryEnd: 63,
            },
          } as unknown as PlayerBodyObservation;
        },
        () => true,
      );
    }
    await perform("open_window");
    expect(next()?.op).toMatchObject({
      kind: "move_to",
      position: { x: 13.5 },
    });
    await perform("move_to");
    blocked = condition === "blocked";

    if (condition === "late") tick = 11300;
    if (condition === "expired" || condition === "no route") {
      if (condition === "expired") {
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(Date.now() + 121000);
        onTestFinished(() => {
          clock.mockRestore();
        });
      }
      expect(next()?.op).toMatchObject({
        kind: "move_to",
        position: { x: 0.5 },
      });
      return;
    }
    expect(next()?.op).toMatchObject({
      kind: "move_to",
      position: { x: 26.5 },
    });
  },
);

it("requires an actual ray to the supporting floor beside the torch", () => {
  const p = new Vec3(1, 69, 0),
    t = p.offset(0, 1, 0);
  let covered = false;
  const bot = {
    entity: { position: new Vec3(0.5, 70, 0.5), eyeHeight: 1.62 },
    blockAt: (v: Vec3) =>
      v.equals(t) ? { name: "torch" } : { position: p, boundingBox: "block" },
    world: {
      raycast: (_eye: Vec3, d: Vec3) => ({
        position: covered || Math.abs(d.z) < 0.05 ? t : p,
      }),
    },
  } as unknown as Bot;
  const survey = new Survey(() => bot, "test");
  expect(survey.visibleFloor(t, true)).toBe(true);
  covered = true;
  expect(survey.visibleFloor(t, true)).toBe(false);
});

it("dispatches a newly reachable supply route from unchanged feet after repeated cooldowns", async () => {
  const { room, world } = setup();
  const now = vi.spyOn(Date, "now");
  try {
    let at = Date.now();
    now.mockImplementation(() => at);
    const back = {
      phase: "return",
      op: { kind: "move_to" as const, position: target, range: 0.5 },
      survey: target,
      returning: true,
    };
    const execute = vi.fn(async () => null as PlayerBodyObservation | null);
    for (let n = 0; n < 4; n++) {
      await room.supply(back, execute, () => true);
      at += 60001;
    }
    expect(execute).toHaveBeenCalledTimes(4);
    const state = world.context();
    execute.mockImplementation(async () => {
      world.context = () => ({ ...state, position: target });
      return view;
    });
    await room.supply(back, execute, () => false);
    expect(execute).toHaveBeenCalledTimes(4);
    await room.supply(back, execute, () => true);
    expect(execute).toHaveBeenCalledTimes(5);
    expect(world.context().position).toEqual(target);
  } finally {
    now.mockRestore();
  }
});
it("keeps rapid repeated movement bounded until the failure deadline", async () => {
  const { room } = setup();
  const step = {
    phase: "approach",
    op: { kind: "move_to" as const, position: target, range: 0.5 },
  };
  const execute = vi.fn(async () => null);
  for (let n = 0; n < 6; n++) await room.supply(step, execute, () => true);
  expect(execute).toHaveBeenCalledTimes(3);
});

it("switches away from submerged losses for both gear and ordinary supplies", () => {
  const { world, store, agent } = setup();
  const state = roomSchema.parse(store.readRoom());
  state.losses = [
    {
      dimension: "overworld",
      site: origin,
      at: Date.now() - 15000,
      failed: false,
    },
  ];
  const drops = ["iron_sword", "bread"].map((name, id) => ({
    id,
    distance: 5,
    position: { ...origin, dimension: "overworld" },
    droppedItem: { name, count: 1 },
  }));
  const nearby = {
    ...view,
    perception: { ...view.perception, nearbyDroppedItems: { entities: drops } },
  } as unknown as PlayerBodyObservation;
  const next = (water: boolean) => {
    store.writeRoom(state);
    return new ControlRoom(
      store,
      {
        ...world,
        block: (p) =>
          water && p.x === origin.x && p.z === origin.z
            ? "water"
            : world.block(p),
        context: () => ({ ...world.context(), stock: {} }),
      },
      agent,
    ).provision(nearby, () => false)?.op?.kind;
  };
  expect(next(true)).not.toBe("collect_item");
  expect(next(false)).toBe("collect_item");
  if (state.losses[0]) state.losses[0].failed = true;
  expect(next(true)).not.toBe("collect_item");
  expect(next(false)).toBe("collect_item");
});

function relayWorkshop() {
  const { store, world, blocks, agent } = setup();
  const entry = { ...origin, x: -1 },
    chest = { ...origin, z: -1 },
    table = { ...origin, z: 1 },
    furnace = { ...chest, x: 1 };
  const state = roomSchema.parse(store.readRoom());
  state.landmarks = { home: chest, bed: entry, respawn: { ...origin, y: 86 } };
  state.experience = initialExperience("overworld", 1);
  state.experience.depart = 1;
  state.experience.descended = true;
  state.relay = {
    dimension: "overworld",
    work: origin,
    entry,
    chest,
    crafting_table: table,
    placed: ["chest", "crafting_table"],
    visits: 1,
    furnace,
  };
  store.writeRoom(state);
  blocks.set(key(chest), "chest");
  blocks.set(key(table), "crafting_table");
  blocks.set(key(furnace), "furnace");
  blocks.set(key(target), "chest");
  blocks.set(key({ ...origin, x: 1, y: 69 }), "cobblestone");
  const stock: Record<string, number> = {
    iron_sword: 1,
    bread: 8,
    torch: 16,
    stone_pickaxe: 2,
    raw_iron: 24,
    coal: 1,
  };
  const w = {
    ...world,
    visibleFloor: () => true,
    blockLight: () => 10,
    baseChests: () => [target],
    context: () => ({ ...world.context(), stock }),
  };
  const v = {
    ...view,
    self: {
      ...view.self,
      inventory: [{ name: "stone_pickaxe", durability: 100, count: 1 }],
    },
  } as unknown as PlayerBodyObservation;
  return { store, state, blocks, agent, stock, w, v, furnace };
}

it.each([
  "stocked",
  "empty",
  "blocked",
  "dry tip",
  "distant",
  "previous trip",
  "unsupported",
])("reassesses the bank after leaving a flooded heading (%s)", (mode) => {
  const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
  const base = { x: 65, y: 70, z: 0 };
  const position = { x: 12, y: 17, z: 0 };
  const face = { x: 13, y: 18, z: 0 };
  const tip = { x: 11, y: 16, z: 0 };
  const axis = {
    origin: { ...tip, x: mode === "distant" ? 1 : 7 },
    dx: 1,
    dz: 0,
  };
  const e = state.experience;
  if (!e || !state.relay) throw Error();
  state.landmarks = { home: base };
  state.prospect = [tip];
  e.alarm = "無収穫の調査が継続";
  e.passage = { ...axis, at: Date.now(), walked: true, walkedTo: 4 };
  if (mode === "previous trip") e.depart = e.passage.at + 1;
  for (const k of [
    "work",
    "entry",
    "chest",
    "crafting_table",
    "furnace",
  ] as const) {
    const p = state.relay[k];
    if (!p) throw Error();
    const q = { ...p, y: 52 };
    state.relay[k] = q;
    if (k !== "work" && k !== "entry") blocks.set(key(q), k);
  }
  state.relay.stay = { depart: 1, probes: e.probes };
  store.writeRoom(state);
  blocks.delete(key(target));
  stock.raw_iron = 4;
  if (mode === "empty") delete stock.stone_pickaxe;
  const world = {
    ...w,
    context: () => ({ ...w.context(), position }),
    block: (p: Point) => {
      if (p.y >= 20) return w.block(p);
      if (mode === "unsupported" && p.x === 12 && p.z === 0 && p.y === 16)
        return "air";
      if (p.x === 11 && p.z === 0 && p.y >= 16)
        return p.y === 16 && mode !== "dry tip" ? "water" : "air";
      if (p.x === 12 && p.z === 0 && p.y >= 17) return "air";
      if (p.x === 13 && p.z === 0 && mode !== "blocked") return "stone";
      return "cobblestone";
    },
  };
  const room = new ControlRoom(store, world, agent);
  // eslint-disable-next-line @typescript-eslint/dot-notation
  const trip = room["provisioner"]["prospect"];
  trip.resumeLevel({ ...world.context(), position: tip }, base);
  trip.rememberBranch(axis, true);
  const held =
    mode === "empty"
      ? view
      : ({
          ...v,
          self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
        } as PlayerBodyObservation);
  const next = room.provision(held, () => false);
  if (mode === "stocked") {
    expect(next).toMatchObject({
      op: { kind: "dig", position: face },
      branch: { origin: position },
    });
  } else if (mode === "dry tip") {
    expect(next).toMatchObject({ survey: tip, returning: false });
  } else {
    expect(next).toMatchObject({
      op: { kind: "move_to", position: { x: 0.5, y: 52, z: 0.5 } },
    });
  }
});

it("restores workshop lighting locally without pulling a miner back from the gallery", () => {
  const { store, agent, stock, w, v, furnace, blocks } = relayWorkshop();
  delete stock.coal;
  delete stock.raw_iron;
  Object.assign(stock, { torch: 0, birch_log: 4, birch_planks: 4 });
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const plan = (position = origin) =>
    new ControlRoom(
      store,
      {
        ...w,
        recipe: survey.recipe.bind(survey),
        ironSites: () => [furnace],
        context: () => ({ ...w.context(), position }),
      },
      agent,
    ).provision(v, () => false);
  expect(plan({ ...origin, y: 58 }) ?? {}).not.toHaveProperty("furnace");
  stock.torch = 8;
  expect(plan() ?? {}).not.toHaveProperty("input");
  stock.torch = 0;
  blocks.set(key(furnace), "air");
  expect(plan() ?? {}).not.toHaveProperty("input");
  blocks.set(key(furnace), "furnace");
  expect(plan()?.op).toMatchObject({ kind: "craft", item: "stick" });
  Object.assign(stock, { stick: 4, birch_planks: 2 });
  expect(plan()).toMatchObject({
    furnace,
    input: { ore: "birch_log", fuel: "birch_planks", count: 2, units: 2 },
  });
  Object.assign(stock, {
    stick: 0,
    charcoal: 2,
    birch_log: 0,
    birch_planks: 2,
  });
  expect(plan()?.op).toMatchObject({ kind: "craft", item: "stick" });
  Object.assign(stock, { stick: 4, birch_planks: 0 });
  expect(plan()?.op).toMatchObject({ kind: "craft", item: "torch" });
});

it("rechecks a fresh ore tread as a descent after switching back to a pick", async () => {
  const { store, state, blocks, agent, stock, w, v } = relayWorkshop();
  const e = state.experience;
  if (!e) throw Error();
  const foot = { ...origin, x: 1 };
  const tread = { ...foot, y: 69 };
  const support = { ...foot, y: 68 };
  e.passage = { origin, dx: 1, dz: 0, at: Date.now() };
  e.probes = 1;
  e.sites.push({
    key: "probe/1/70/0",
    result: "新しい岩面",
    at: Date.now(),
    retry: 0,
    cost: 0,
    food: 0,
    wear: 1,
    gained: 0,
    visits: 1,
    dry: 0,
  });
  store.writeRoom(state);
  stock.raw_iron = 4;
  blocks.set(key(tread), "copper_ore");
  blocks.set(key(support), "copper_ore");
  const position = { ...origin, x: 0.5, z: 0.5 };
  const room = new ControlRoom(
    store,
    { ...w, context: () => ({ ...w.context(), position }) },
    agent,
  );
  const held = {
    ...v,
    self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
  } as PlayerBodyObservation;
  const step = room.provision(held, () => false);
  expect(step?.op).toEqual({ kind: "dig", position: tread });
  if (!step) throw Error();
  const execute = vi.fn(async () => held);
  blocks.set(key(support), "air");
  await room.supply(step, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  blocks.set(key(support), "copper_ore");
  await room.supply(
    step,
    async (_op, _phase, _expected, confirm) => {
      expect(confirm?.()).toBe(true);
      position.x = 0.95;
      expect(confirm?.()).toBe(false);
      position.x = 0.5;
      blocks.set(key(support), "lava");
      expect(confirm?.()).toBe(false);
      blocks.set(key(support), "stone");
      blocks.set(key(tread), "air");
      return execute();
    },
    () => true,
  );
  expect(execute).toHaveBeenCalledTimes(1);
});

it("rechecks a remembered unloaded workshop before searching a distant bed for a furnace", async () => {
  const { store, state, stock, w, agent, v, furnace, blocks } = relayWorkshop();
  const relay = state.relay;
  if (!relay) throw Error();
  state.landmarks = {
    home: relay.chest,
    bed: relay.entry,
    respawn: relay.entry,
  };
  store.writeRoom(state);
  delete stock.stone_pickaxe;
  stock.stick = 5;
  stock.cobblestone = 303;
  stock.birch_planks = 1;
  delete stock.coal;
  stock.raw_iron = 42;
  const head = { x: 64, y: 84, z: 5 };
  let position = { x: 85, y: 34, z: 0 };
  let loaded = false;
  const world = {
    ...w,
    context: () => ({ ...w.context(), position }),
    block: (p: Point) => (!loaded && p.x < 4 ? null : w.block(p)),
    beds: () => [
      { head, foot: head, indoor: true, occupied: false, unsafe: false },
    ],
  };
  const room = new ControlRoom(store, world, agent);
  const plan = () => room.provision(v, () => false);
  const next = plan();
  expect(next).toMatchObject({
    op: { kind: "move_to", position: { x: 0.5, y: 70, z: 0.5 } },
  });
  if (!next) throw Error();
  await room.supply(
    next,
    async () => {
      position = origin;
      loaded = true;
      return v;
    },
    () => true,
  );
  expect(plan()).toMatchObject({ furnace, input: { ore: "raw_iron" } });
  blocks.set(key(furnace), "air");
  const after = plan();
  expect(after).not.toMatchObject({ furnace });
});

it("smelts at the relay and resumes through the passage without inspecting the surface", () => {
  const { store, agent, stock, w, v, furnace } = relayWorkshop();
  const next = () => new ControlRoom(store, w, agent).provision(v, () => false);
  stock.raw_iron = 23;
  expect(next()?.op?.kind).toBe("move_to");
  stock.raw_iron = 24;
  expect(next()).toMatchObject({
    furnace,
    input: { ore: "raw_iron", count: 8, units: 1, fuel: "coal" },
  });
  delete stock.coal;
  stock.birch_log = 1;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "birch_planks" });
  delete stock.raw_iron;
  expect(next()).toMatchObject({
    op: { kind: "move_to" },
    phase: "水平坑道の新しい面へ前進",
  });
});

it.each([33, 34, 35, 36])(
  "counts only backpack and hotbar slots before depositing (%i occupied)",
  (slots) => {
    const { store, world, agent, blocks } = setup();
    blocks.set(key(target), "chest");
    const stock = {
      cobblestone: 96,
      iron_sword: 1,
      iron_pickaxe: 1,
      bread: 12,
      torch: 24,
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [target],
        context: () => ({ ...world.context(), stock }),
      },
      agent,
    );
    room.noteInspection(target, {
      ...view,
      window: {
        id: 1,
        title: "Chest",
        type: "generic_9x3",
        inventoryStart: 27,
        inventoryEnd: 63,
        selectedItem: null,
        slots: Array.from({ length: 63 }, () => null),
      },
    });
    const inventory = [
      5,
      6,
      7,
      8,
      45,
      ...Array.from({ length: slots }, (_, i) => i + 9),
    ].map((slot) => ({ slot, name: "stone", count: 1 }));
    const step = room.provision(
      {
        ...view,
        self: { ...view.self, inventory },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    expect(!!step?.deposit).toBe(slots >= 34);
  },
);

it.each(["progress", "obscured", "stationary", "no path"])(
  "changes route after a failed ore climb without cycling adjacent targets (%s)",
  async (scenario) => {
    const stairs = scenario !== "no path";
    const { store, world, agent, blocks } = setup();
    const p = { ...origin, x: 42, y: 81 },
      q = { ...p, z: 1 };
    for (const ore of [p, q]) blocks.set(key(ore), "iron_ore");
    if (stairs)
      for (let x = 0; x <= 12; x++)
        blocks.set(key({ x, y: 69 + Math.floor(x / 3), z: 0 }), "stone");
    const stock = { stone_pickaxe: 1, bread: 4, torch: 16, iron_sword: 1 };
    let position = origin;
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock, position }) },
      agent,
    );
    const plan = (visible = [p, q]) =>
      room.provision(
        {
          ...view,
          self: {
            ...view.self,
            inventory: [{ name: "stone_pickaxe", slot: 12, durability: 50 }],
            equipment: { hand: { name: "stone_pickaxe", durability: 50 } },
          },
          perception: {
            ...view.perception,
            blocks: visible.map((position) => ({
              name: "iron_ore",
              position: { ...position, dimension: "overworld" },
              distance: 44,
            })),
          },
        } as unknown as PlayerBodyObservation,
        () => false,
      );
    const first = plan();
    if (first?.op?.kind !== "move_to") throw Error();
    expect(first.op.position.x).toBe(42.5);
    await room.supply(
      first,
      async () => null,
      () => true,
    );
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    try {
      const next = plan();
      if (stairs) {
        expect(next).toMatchObject({
          veinTarget: p,
          expectedBlock: "iron_ore",
        });
        expect(next?.op).toMatchObject({
          kind: "move_to",
          position: { x: 10.5, y: 73, z: 0.5 },
        });
        if (next?.op?.kind !== "move_to") throw Error();
        const foothold = next.op.position;
        await room.supply(
          next,
          async () => {
            if (scenario !== "stationary") position = foothold;
            return view;
          },
          () => true,
        );
        const retry = plan(scenario === "obscured" ? [] : [p]);
        if (scenario === "progress") expect(retry?.op).toEqual(first.op);
        else expect(retry?.op).not.toEqual(first.op);
      } else if (next?.op?.kind === "move_to")
        expect(next.op.position.x).not.toBe(42.5);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.each([true, false])(
  "looks back once after an ore approach and requires a fresh sighting (visible %s)",
  async (visible) => {
    const { store, world, agent, blocks } = setup();
    const p = { ...origin, x: 6 };
    blocks.set(key(p), "coal_ore");
    let position = origin;
    const stock = { stone_pickaxe: 1, bread: 4, torch: 16, iron_sword: 1 };
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), position, stock }) },
      agent,
    );
    const observation = (seen: boolean) =>
      ({
        ...view,
        self: {
          ...view.self,
          inventory: [{ name: "stone_pickaxe", slot: 12, durability: 50 }],
          equipment: { hand: { name: "stone_pickaxe", durability: 50 } },
        },
        perception: {
          ...view.perception,
          blocks: seen
            ? [
                {
                  name: "coal_ore",
                  position: { ...p, dimension: "overworld" },
                  distance: p.x - position.x,
                },
              ]
            : [],
        },
      }) as unknown as PlayerBodyObservation;
    const plan = (seen: boolean) =>
      room.provision(observation(seen), () => false);
    const walk = plan(true);
    if (walk?.op?.kind !== "move_to") throw Error("expected ore approach");
    await room.supply(
      walk,
      async () => {
        position = { ...origin, x: 4 };
        return observation(false);
      },
      () => true,
    );
    const look = plan(false);
    expect(room.decisions[0]?.ores).toEqual({});
    expect(look?.op).toEqual({
      kind: "look",
      target: { x: 6.5, y: 70.5, z: 0.5 },
    });
    if (!look) throw Error();
    await room.supply(
      look,
      async () => observation(visible),
      () => true,
    );
    const next = plan(visible);
    expect(next?.op?.kind).not.toBe("look");
    if (visible) expect(next?.op).toEqual({ kind: "dig", position: p });
    else expect(next?.op).not.toEqual({ kind: "dig", position: p });
  },
);

it.each(["visible", "hidden", "gone", "tool", "preview"])(
  "remembers a vein seen during pickup for one local look (%s)",
  async (mode) => {
    const { store, world, agent, blocks } = setup();
    const p = { ...origin, x: 2 };
    blocks.set(key(p), "gold_ore");
    const stock = {
      stone_pickaxe: 1,
      iron_pickaxe: mode === "tool" ? 0 : 1,
      bread: 4,
      torch: 16,
      iron_sword: 1,
    };
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock }) },
      agent,
    );
    const observe = (seen: boolean, pickup = false) => {
      const hand = {
        name: stock.iron_pickaxe ? "iron_pickaxe" : "stone_pickaxe",
        slot: 12,
        durability: 50,
      };
      return {
        ...view,
        self: { ...view.self, inventory: [hand], equipment: { hand } },
        perception: {
          ...view.perception,
          blocks: seen
            ? [
                {
                  name: "gold_ore",
                  position: { ...p, dimension: "overworld" },
                  distance: 2,
                },
              ]
            : [],
          nearbyDroppedItems: {
            entities: pickup
              ? [
                  {
                    id: 17,
                    position: { ...origin, dimension: "overworld" },
                    distance: 1,
                    droppedItem: { name: "raw_copper", count: 1 },
                  },
                ]
              : [],
          },
        },
      } as unknown as PlayerBodyObservation;
    };
    const pickup = room.provision(
      observe(true, true),
      () => false,
      mode === "preview" ? "preview" : "selection",
    );
    expect(pickup?.op?.kind).toBe("collect_item");
    if (!pickup) throw Error();
    if (mode !== "preview")
      await room.supply(
        pickup,
        async () => observe(false),
        () => true,
      );
    const plan = (seen = false) => room.provision(observe(seen), () => false);
    if (mode === "gone") blocks.set(key(p), "stone");
    if (mode === "tool") {
      expect(plan()?.op?.kind).not.toBe("look");
      stock.iron_pickaxe = 1;
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 65000);
      onTestFinished(() => {
        clock.mockRestore();
      });
    }
    const look = plan();
    if (mode === "gone" || mode === "preview") {
      expect(look?.op?.kind).not.toBe("look");
      return;
    }
    expect(look?.op).toEqual({
      kind: "look",
      target: { x: 2.5, y: 70.5, z: 0.5 },
    });
    if (!look) throw Error();
    await room.supply(
      look,
      async () => observe(mode !== "hidden"),
      () => true,
    );
    const next = plan(mode !== "hidden");
    expect(next?.op?.kind).not.toBe("look");
    if (mode !== "hidden")
      expect(next?.op).toEqual({ kind: "dig", position: p });
    else expect(next?.op).not.toEqual({ kind: "dig", position: p });
  },
);

it.each([
  [34, "coal_ore", "none", 0, "plain", true],
  [35, "coal_ore", "none", 0, "plain", false],
  [35, "coal_ore", "coal", 63, "plain", true],
  [35, "coal_ore", "coal", 64, "plain", false],
  [35, "coal_ore", "raw_iron", 63, "plain", true],
  [35, "coal_ore", "raw_iron", 64, "plain", false],
  [35, "coal_ore", "coal", 63, "fortune", false],
  [35, "coal_ore", "coal_ore", 63, "silk_touch", true],
  [35, "deepslate_copper_ore", "raw_copper", 59, "plain", true],
  [35, "deepslate_copper_ore", "raw_copper", 60, "plain", false],
  [36, "coal_ore", "coal", 63, "plain", false],
  [36, "coal_ore", "coal", 63, "both", true],
  [36, "coal_ore", "coal", 64, "both", false],
  [35, "coal", "none", 0, "drop", false],
  [35, "coal", "coal", 63, "drop", true],
  [35, "coal", "coal", 63, "pair", false],
  [34, "coal_ore", "none", 0, "iron", false],
] as const)(
  "reserves iron capacity with %i slots used: %s and %s x%i (%s)",
  (used, name, item, count, mode, ok) => {
    const { store, world, agent, blocks } = setup();
    const pick = {
      name: "stone_pickaxe",
      slot: 9,
      count: 1,
      durability: 50,
      enchantments:
        mode === "fortune" || mode === "silk_touch"
          ? [{ name: mode, level: 1 }]
          : [],
    };
    const extras = [
      ...(count ? [{ name: item, count }] : []),
      ...(mode === "both" ? [{ name: "raw_iron", count: 12 }] : []),
    ];
    const carried = [
      pick,
      ...[
        ...extras,
        ...Array.from({ length: used - extras.length - 1 }, () => ({
          name: "saddle",
          count: 1,
        })),
      ].map((i, j) => ({ ...i, slot: j + 10 })),
    ];
    const stock = {
      stone_pickaxe: 1,
      bread: 4,
      torch: 16,
      iron_sword: 1,
      ...Object.fromEntries(extras.map((i) => [i.name, i.count])),
    };
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock }) },
      agent,
    );
    const loose = mode === "drop" || mode === "pair";
    const ore = (name: string, p: Point) => {
      blocks.set(key(p), name);
      return { name, position: { ...p, dimension: "overworld" }, distance: 2 };
    };
    const iron = { ...target, z: 1 };
    const step = room.provision(
      {
        ...view,
        self: { ...view.self, inventory: carried, equipment: { hand: pick } },
        perception: {
          ...view.perception,
          blocks: loose
            ? []
            : [
                ore(name, target),
                ...(mode === "iron" ? [ore("iron_ore", iron)] : []),
              ],
          nearbyDroppedItems: {
            entities: loose
              ? [
                  {
                    id: 41,
                    distance: 2,
                    position: { ...target, dimension: "overworld" },
                    droppedItem: { name, count: mode === "pair" ? 2 : 1 },
                  },
                ]
              : [],
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    const action = loose
      ? { kind: "collect_item", entityId: 41 }
      : { kind: "dig", position: target };
    if (ok) expect(step?.op).toEqual(action);
    else expect(step?.op).not.toEqual(action);
    if (mode === "iron")
      expect(step?.op).toEqual({ kind: "dig", position: iron });
    if (!ok && !loose && mode !== "iron" && used < 36)
      expect(room.decisions[0]?.ores).toEqual({
        [name]: { seen: 1, capacity: 1 },
      });
  },
);

it("counts the unexamined ore tail without probing it or recording positions", () => {
  const { store, world, agent, blocks } = setup();
  const tail = { ...target, x: 37 };
  blocks.set(key(target), "coal_ore");
  const stock = { stone_pickaxe: 1, bread: 4, torch: 16, iron_sword: 1 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      block: (p) => {
        expect(p).not.toEqual(tail);
        return world.block(p);
      },
    },
    agent,
  );
  const pick = { name: "stone_pickaxe", durability: 50, slot: 12 };
  const step = room.provision(
    {
      ...view,
      self: { ...view.self, inventory: [pick], equipment: { hand: pick } },
      perception: {
        ...view.perception,
        blocks: [
          {
            name: "coal_ore",
            position: { ...target, dimension: "overworld" },
            distance: 2,
          },
          {
            name: "coal_ore",
            position: { ...tail, dimension: "overworld" },
            distance: 37,
          },
          {
            name: "iron_ore",
            position: { ...tail, dimension: "other" },
            distance: 37,
          },
        ],
      },
    } as unknown as PlayerBodyObservation,
    () => false,
  );
  expect(step?.op).toEqual({ kind: "dig", position: target });
  expect(room.decisions[0]?.ores).toEqual({
    coal_ore: { seen: 2, selected: 1 },
  });
});

it.each([
  ["coal_ore", "stone_pickaxe", true, 30],
  ["coal_ore", "stone_pickaxe", false, 3],
  ["diamond_ore", "stone_pickaxe", false, 30],
  ["coal_ore", "wooden_pickaxe", true, undefined],
  ["deepslate_copper_ore", "stone_pickaxe", true, undefined],
  ["diamond_ore", "stone_pickaxe", false, undefined],
  ["diamond_ore", "iron_pickaxe", true, undefined],
  ["ancient_debris", "iron_pickaxe", false, undefined],
  ["nether_quartz_ore", "golden_pickaxe", true, undefined],
] as const)(
  "harvests visible %s only with a suitable %s (expected %s, repair distance %s)",
  (name, pick, ok, repairDistance) => {
    const { store, world, agent, blocks } = setup();
    blocks.set(key(target), name);
    if (repairDistance) {
      const position = { ...origin, x: repairDistance };
      blocks.set(key({ ...position, y: 69 }), "stone");
      store.writeRoom(
        roomSchema.parse({
          landmarks: { home: origin },
          repairs: [
            {
              position,
              item: "stone",
              dimension: "overworld",
              at: Date.now() - 15000,
              evidence: "design",
            },
          ],
        }),
      );
    }
    const stock = { [pick]: 1, bread: 4, torch: 16, iron_sword: 1 };
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock }) },
      agent,
    );
    const step = (held: boolean) =>
      room.provision(
        {
          ...view,
          self: {
            ...view.self,
            inventory: [{ name: pick, slot: 12, durability: 1 }],
            equipment: {
              hand: held ? { name: pick, durability: 1 } : undefined,
            },
          },
          perception: {
            ...view.perception,
            blocks: [
              {
                name,
                position: { ...target, dimension: "overworld" },
                distance: 2,
              },
            ],
          },
        } as unknown as PlayerBodyObservation,
        () => false,
      );
    if (ok) {
      expect(step(false)?.op).toMatchObject({ kind: "equip", item: pick });
      expect(step(true)?.op).toEqual({ kind: "dig", position: target });
      blocks.set(key(target), "air");
    }
    expect(step(true)?.op).not.toEqual({ kind: "dig", position: target });
    expect(room.decisions[0]?.ores).toEqual({
      [name]: {
        seen: 1,
        ...(ok ? { changed: 1 } : repairDistance === 3 ? {} : { tool: 1 }),
      },
    });
    if (repairDistance === 3) expect(room.decisions[0]?.orePass).toBe("repair");
  },
);

it.each([
  [0, "intact"],
  [4, "intact"],
  [4, "removed"],
  [4, "water"],
  [4, "lava"],
  [4, "magma_block"],
] as const)(
  "returns to the workshop after an exhausted heading with %i raw iron (%s)",
  (n, condition) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    stock.raw_iron = n;
    const position = { ...origin, x: 12 };
    state.prospect = [position];
    state.landmarks = { home: { ...origin, y: 86, x: 65 } };
    const e = state.experience;
    if (!e || !state.relay || !state.landmarks.home) throw Error();
    e.alarm = "無収穫の調査が継続";
    state.relay.stay = { depart: 1, probes: e.probes };
    store.writeRoom(state);
    const intact = condition === "intact";
    if (condition === "removed") blocks.delete(key(state.relay.chest));
    else if (!intact) {
      const floor = condition === "magma_block";
      for (const p of [state.relay.work, state.relay.entry])
        blocks.set(key({ ...p, y: p.y - Number(floor) }), condition);
    }
    blocks.delete(key(target));
    const room = new ControlRoom(
      store,
      { ...w, context: () => ({ ...w.context(), position }) },
      agent,
    );
    // Seed the observed return leg without replacing any planning methods.
    // eslint-disable-next-line @typescript-eslint/dot-notation
    const trip = room["provisioner"]["prospect"];
    trip.resumeWorkshop(w.context(), state.landmarks.home, state.relay.entry);
    trip.recordResult(
      { survey: position, phase: "return", returning: true, via: true },
      true,
    );
    const plan = room.provision(v, () => false);
    if (!intact) {
      expect(plan).toMatchObject({
        survey: state.landmarks.home,
        returning: true,
      });
      return;
    }
    expect(plan).toMatchObject({
      survey: origin,
      returning: false,
      relayEntry: state.relay.entry,
    });
  },
);

it.each([
  [8, 8, 20],
  [3, 8, 20],
  [2, 8, 20],
  [1, 8, 20],
  [1, 29, 20],
  [1, 4, 20],
  [0, 8, 13],
  [0, 16, 15],
  [0, 16, 14],
  [2, 4, 20],
  [0, 4, 12],
  [0, 4, 20],
  [4, 4, 20],
  [4, 8, 20],
])(
  "rechecks the iron face with %i bread and %i torches at %i food",
  async (bread, torches, food) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    const e = state.experience;
    if (!e) throw Error();
    stock.raw_iron = 4;
    // Keep the workshop below the surface, with the lower tunnel in range.
    state.landmarks = { home: { ...origin, y: 78, x: 40 } };
    const end = { x: 7, y: 24, z: 1 };
    e.galleries = [
      { y: 55, line: 1, alongX: true, low: 1, high: 4 },
      { y: 24, line: 1, alongX: true, low: 7, high: 12 },
    ];
    store.writeRoom(state);
    let position = origin;
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({
          ...w.context(),
          position,
          food: position === origin ? 20 : food,
        }),
      },
      agent,
    );
    const held = {
      ...v,
      self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
    } as PlayerBodyObservation;
    const plan = () => room.provision(held, () => false);
    const step = plan();
    expect(step).toMatchObject({ survey: end, returning: false });
    if (!step) throw Error();
    const wall = { ...end, x: 6, y: 25 };
    if (bread === 1 || bread === 2 || bread === 4) {
      // A spent torch marker has no wall left. Approach a fresh face instead.
      wall.x = 4;
      blocks.set(key({ ...end, x: 6, y: 23 }), "stone");
      blocks.set(key({ ...end, x: 5, y: 23 }), "stone");
    }
    blocks.set(key(wall), "stone");
    blocks.set(key({ ...end, y: 23 }), "stone");
    await room.supply(
      step,
      async () => {
        position = bread === 4 ? { ...end, x: 6 } : end;
        stock.bread = bread;
        stock.torch = torches;
        return held;
      },
      () => true,
    );
    if (bread === 1 || bread === 2 || bread === 4) {
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 501);
      onTestFinished(() => {
        clock.mockRestore();
      });
      const shift = plan();
      const side = { ...end, x: 5 };
      expect(shift).toMatchObject({ survey: side, returning: false });
      if (!shift) throw Error();
      await room.supply(
        shift,
        async () => {
          position = side;
          return held;
        },
        () => true,
      );
    }
    if (food < 14) expect(plan()?.op?.kind).not.toBe("dig");
    else expect(plan()?.op).toEqual({ kind: "dig", position: wall });
  },
);

it.each([
  [34, 6, true],
  [35, 0, true],
  [36, 6, true],
  [36, 0, false],
  [36, 64, false],
] as const)(
  "checks iron pickup space with %i occupied slots and %i raw iron",
  async (used, count, fits) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    if (!state.experience) throw Error();
    stock.raw_iron = 6;
    state.landmarks = { home: { ...origin, y: 78, x: 40 } };
    const end = { x: 7, y: 24, z: 1 };
    state.experience.galleries = [
      { y: 55, line: 1, alongX: true, low: 1, high: 4 },
      { y: 24, line: 1, alongX: true, low: 7, high: 12 },
    ];
    store.writeRoom(state);
    let position = origin;
    const wall = { ...end, x: 6, y: 25 };
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({ ...w.context(), position }),
        ironSites: () => [wall],
      },
      agent,
    );
    const held = {
      ...v,
      self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
    } as PlayerBodyObservation;
    const step = room.provision(held, () => false);
    if (!step) throw Error();
    blocks.set(key(wall), "stone");
    blocks.set(key({ ...end, y: 23 }), "stone");
    await room.supply(
      step,
      async () => {
        position = end;
        return held;
      },
      () => true,
    );
    stock.raw_iron = count;
    const packed = {
      ...held,
      self: {
        ...held.self,
        inventory: Array.from({ length: used }, (_, i) => ({
          ...(i === 0
            ? v.self.inventory[0]
            : i === 1 && count
              ? { name: "raw_iron", count, stackSize: 64 }
              : { name: "saddle", count: 1 }),
          slot: i + 9,
        })),
      },
    } as PlayerBodyObservation;
    const plan = () => room.provision(packed, () => false)?.op;
    expect.soft(plan()?.kind === "dig").toBe(fits);
    blocks.set(key(wall), "iron_ore");
    expect.soft(plan()?.kind === "dig").toBe(fits);
    const visible = {
      ...packed,
      perception: {
        ...packed.perception,
        blocks: [
          {
            name: "iron_ore",
            stateId: 1,
            distance: 1.5,
            properties: {},
            position: { ...wall, dimension: "overworld" },
          },
        ],
      },
    } as PlayerBodyObservation;
    expect(room.provision(visible, () => false)?.op?.kind === "dig").toBe(fits);
  },
);

it("clears a slot before leaving the workshop if a short cut will fill the next stack", () => {
  const { store, stock, w, agent, v } = relayWorkshop();
  delete stock.coal;
  Object.assign(stock, { raw_iron: 38, andesite: 64, cobblestone: 505 });
  const plan = (n: number, position = origin) =>
    new ControlRoom(
      store,
      { ...w, context: () => ({ ...w.context(), position }) },
      agent,
    ).provision(
      {
        ...v,
        self: {
          ...v.self,
          inventory: Array.from({ length: n }, (_, i) => ({
            ...v.self.inventory[0],
            slot: i + 9,
            ...(i < 8
              ? {
                  name: "cobblestone",
                  count: i === 7 ? (stock.cobblestone ?? 0) - 448 : 64,
                }
              : {}),
          })),
        },
      } as PlayerBodyObservation,
      () => false,
    );
  expect(plan(32)?.deposit).toBeUndefined();
  expect(plan(33, { ...origin, y: 58 })?.deposit).toBeUndefined();
  stock.cobblestone = 504;
  expect(plan(33)?.deposit).toBeUndefined();
  stock.cobblestone = 505;
  expect(plan(33)).toMatchObject({
    deposit: { item: "andesite", count: 64 },
    sortingAt: "overworld/" + key(origin),
  });
});

it("chooses workshop overflow when the relay cannot take a complete stack", () => {
  const { store, state, stock, w, agent, v } = relayWorkshop();
  if (!state.relay) throw Error();
  Object.assign(stock, { raw_iron: 4, gravel: 1, cobblestone: 119 });
  state.storageMemory = [state.relay.chest, target].map((position, i) => ({
    dimension: "overworld",
    position,
    at: Date.now(),
    stock: {},
    space: { gravel: i ? 64 : 0, cobblestone: i ? 64 : 14 },
  }));
  store.writeRoom(state);
  const room = new ControlRoom(store, w, agent);
  const plan = (n: number) =>
    room.provision(
      {
        ...v,
        self: {
          ...v.self,
          inventory: Array.from({ length: n }, (_, i) => ({
            ...v.self.inventory[0],
            slot: i + 9,
          })),
        },
      } as PlayerBodyObservation,
      () => false,
    );
  expect(plan(33)?.deposit).toBeUndefined();
  expect(plan(34)).toMatchObject({
    storage: { position: target },
    deposit: { item: "cobblestone", count: 64 },
    sortingAt: "overworld/" + key(origin),
  });
});

it.each(["new", "returned"])(
  "resumes a flooded iron landing from a displaced camp (%s)",
  async (mode) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    const e = state.experience;
    if (!e || !state.relay) throw Error();
    const start = { x: -10, y: 51, z: 0 };
    const chest = { ...start, x: -5 };
    const tip = { x: 11, y: 16, z: 0 };
    const bank = { ...tip, x: 12, y: 17 };
    const face = { ...bank, x: 13, y: 18 };
    for (const k of [
      "work",
      "entry",
      "chest",
      "crafting_table",
      "furnace",
    ] as const) {
      const p = state.relay[k];
      if (!p) throw Error();
      state.relay[k] = { ...p, y: 52 };
    }
    state.landmarks = { home: chest, bed: start, respawn: start };
    state.relay.stay = { depart: 1, probes: e.probes };
    delete e.depart;
    delete e.descended;
    e.galleries = [{ y: 16, line: 0, alongX: true, low: 11, high: 21 }];
    blocks.delete(key(target));
    blocks.set(key(chest), "chest");
    blocks.set(key(state.relay.crafting_table), "crafting_table");
    blocks.set(key(tip), "water");
    blocks.set(key({ ...tip, y: 15 }), "stone");
    blocks.set(key({ ...bank, y: 16 }), "stone");
    blocks.set(key(face), "stone");
    Object.assign(stock, {
      iron_helmet: 1,
      iron_chestplate: 1,
      iron_leggings: 1,
      iron_boots: 1,
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      shield: 1,
      raw_iron: 16,
      torch: 81,
      bread: 12,
    });
    store.writeRoom(state);
    let position = start;
    const room = new ControlRoom(
      store,
      { ...w, context: () => ({ ...w.context(), position }) },
      agent,
    );
    const held = {
      ...v,
      self: {
        ...v.self,
        equipment: {
          hand: v.self.inventory[0],
          "off-hand": { ...v.self.inventory[0], name: "shield" },
        },
      },
    } as PlayerBodyObservation;
    const plan = () => room.provision(held, () => false);
    if (mode === "returned") {
      // eslint-disable-next-line @typescript-eslint/dot-notation
      const trip = room["provisioner"]["prospect"];
      trip.resumeLevel({ ...w.context(), position: tip }, chest);
      trip.recordResult(
        { phase: "帰還", returning: true, survey: chest },
        true,
      );
    }
    const lower = plan();
    expect(lower).toMatchObject({ survey: tip, returning: false });
    if (!lower) throw Error();
    const wet = { ...held, self: { ...held.self, inWater: true } };
    await room.supply(
      lower,
      async () => {
        position = tip;
        return wet;
      },
      () => true,
    );
    const exit = room.provision(wet, () => false);
    expect(exit?.op).toMatchObject({
      kind: "move_to",
      position: { x: 12.5, y: 17, z: 0.5 },
    });
    if (!exit) throw Error();
    await room.supply(
      exit,
      async () => {
        position = bank;
        return held;
      },
      () => true,
    );
    expect(plan()?.op).toEqual({ kind: "dig", position: face });
  },
);

it("continues gathering at an established iron mine after the last equipment upgrade", () => {
  const { store, state, stock, w, agent, v } = relayWorkshop();
  if (!state.experience) throw Error();

  const end = { x: 7, y: 24, z: 1 };
  state.landmarks = { home: { ...origin, y: 78, x: 40 } };
  state.experience.galleries = [
    { y: end.y, line: 1, alongX: true, low: 7, high: 12 },
  ];
  const equipped = {
    ...v,
    self: {
      ...v.self,
      equipment: {
        ...v.self.equipment,
        "off-hand": {
          name: "shield",
          count: 1,
          durability: 100,
          slot: 45,
          metadata: 0,
          itemId: 1,
          customName: null,
          maxDurability: 336,
          enchantments: [],
        },
      },
    },
  };
  Object.assign(stock, {
    iron_helmet: 1,
    iron_chestplate: 1,
    iron_leggings: 1,
    iron_boots: 1,
    iron_pickaxe: 1,
    iron_axe: 1,
    iron_shovel: 1,
    iron_hoe: 1,
    shield: 1,
    raw_iron: 32,
  });
  store.writeRoom(state);
  expect(
    new ControlRoom(store, w, agent).provision(equipped, () => false),
  ).toMatchObject({ survey: end });
  expect(roomSchema.parse(store.readRoom()).experience?.depart).toBe(1);
  const stranded = roomSchema.parse(state);
  if (!stranded.experience) throw Error();
  delete stranded.experience.depart;
  store.writeRoom(stranded);
  const underground = new ControlRoom(
    store,
    { ...w, context: () => ({ ...w.context(), position: end }) },
    agent,
  );
  underground.provision(equipped, () => false);
  expect(roomSchema.parse(store.readRoom()).experience?.depart).toBeGreaterThan(
    1,
  );
  const choose = () => {
    store.writeRoom(state);
    return new ControlRoom(store, w, agent).provision(equipped, () => false);
  };
  stock.torch = 27;
  stock.coal = 3;
  expect(choose()).toMatchObject({
    input: { ore: "raw_iron", fuel: "coal", count: 8, units: 1 },
  });
  delete stock.coal;
  stock.birch_log = 5;
  stock.birch_planks = 2;
  expect(choose()).toMatchObject({
    input: { ore: "raw_iron", fuel: "birch_planks", count: 3, units: 2 },
  });
  delete stock.birch_planks;
  expect(choose()?.op).toMatchObject({ kind: "craft", item: "birch_planks" });
  stock.birch_log = 1;
  expect(choose()).toMatchObject({ survey: end });
  delete stock.birch_log;
  stock.coal = 3;
  stock.iron_ingot = 8;
  expect(choose()).toMatchObject({ survey: end });
  delete stock.iron_ingot;
  stock.raw_iron = 23;
  expect(choose()).toMatchObject({ survey: end });
  stock.raw_iron = 32;
  stock.torch = 16;
  stock.coal = 1;
  if (!state.relay) throw Error();
  state.landmarks = {
    home: state.relay.chest,
    bed: state.relay.entry,
    respawn: state.relay.entry,
  };
  const low = { ...end, y: 16 };
  state.experience.passage = {
    origin: low,
    dx: 1,
    dz: 0,
    at: Date.now(),
    walked: true,
    walkedTo: 2,
    refill: [{ ...low, x: 9 }],
  };
  state.relay.stay = { depart: 1, probes: state.experience.probes };
  state.experience.galleries = [
    { y: 16, line: 1, alongX: true, low: 7, high: 12 },
  ];
  store.writeRoom(state);
  expect(
    new ControlRoom(store, w, agent).provision(equipped, () => false),
  ).toMatchObject({ survey: low });
  const returned = roomSchema.parse(state);
  if (!returned.experience || !returned.relay) throw Error();
  delete returned.experience.depart;
  delete returned.experience.descended;
  const resume = () => {
    store.writeRoom(returned);
    const action = new ControlRoom(store, w, agent).provision(
      equipped,
      () => false,
    );
    return {
      action,
      depart: roomSchema.parse(store.readRoom()).experience?.depart,
    };
  };
  const resumed = resume();
  expect(resumed.action).toMatchObject({ survey: low });
  expect(resumed.depart).toBeGreaterThan(1);
  // The bed and replacement chest are away from the old bench. The
  // original chest and furnace were lost, but the gallery still exists.
  const displaced = roomSchema.parse(returned);
  stock.raw_iron = 19;
  if (!displaced.relay) throw Error();
  const bed = { ...origin, x: -10, y: origin.y - 1 };
  const chest = { ...origin, x: -5, y: origin.y - 1 };
  displaced.landmarks = { home: chest, bed, respawn: bed };
  const old = displaced.relay;
  const world = {
    ...w,
    block: (p: Point) =>
      key(p) === key(chest)
        ? "chest"
        : key(p) === key(old.crafting_table)
          ? "crafting_table"
          : "air",
    context: () => ({ ...w.context(), position: bed }),
  };
  const wake = () => {
    store.writeRoom(displaced);
    const room = new ControlRoom(store, world, agent);
    expect(room.provision(equipped, () => false, "preview")).toMatchObject({
      survey: low,
    });
    expect(
      roomSchema.parse(store.readRoom()).experience?.depart,
    ).toBeUndefined();
    return room.provision(equipped, () => false);
  };
  expect(wake()).toMatchObject({ survey: low, op: { kind: "move_to" } });
  expect(roomSchema.parse(store.readRoom()).experience?.depart).toBeGreaterThan(
    1,
  );
  stock.raw_iron = 32;
  expect(wake()).toMatchObject({ survey: low });
  displaced.locks = ["move_to"];
  store.writeRoom(displaced);
  expect(
    new ControlRoom(store, world, agent).provision(equipped, () => false)?.op
      ?.kind,
  ).not.toBe("move_to");
  displaced.locks = [];
  old.visits = 0;
  store.writeRoom(displaced);
  new ControlRoom(store, world, agent).provision(equipped, () => false);
  expect(roomSchema.parse(store.readRoom()).experience?.depart).toBeUndefined();
  stock.raw_iron = 32;
  returned.relay.visits = 0;
  expect(resume().depart).toBeUndefined();
  returned.relay.visits = 1;
  delete stock.iron_pickaxe;
  expect(resume().depart).toBeUndefined();
  stock.iron_pickaxe = 1;
  stock.raw_iron = 128;
  expect(resume().depart).toBeUndefined();
  store.writeRoom(state);
  expect(
    new ControlRoom(store, w, agent).provision(equipped, () => false),
  ).not.toMatchObject({ survey: low });
  state.landmarks = { home: { ...origin, y: 78, x: 40 } };
  state.experience.galleries = [
    { y: end.y, line: 1, alongX: true, low: 7, high: 12 },
  ];
  store.writeRoom(state);
  expect(
    new ControlRoom(store, w, agent).provision(equipped, () => false),
  ).not.toMatchObject({ survey: end });
});

it("revisits a recent iron haul outside tracking range before routine work", () => {
  const { store, world, agent } = setup();
  const state = roomSchema.parse(store.readRoom());
  const loss = {
    dimension: "overworld",
    at: Date.now() - 60000,
    site: { ...origin, y: origin.y - 63 },
    failed: false,
    carried: ["raw_iron"],
  };
  state.losses = [loss];
  const next = () => {
    store.writeRoom(state);
    return new ControlRoom(store, world, agent).provision(view, () => false);
  };
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { y: loss.site.y },
  });
  loss.failed = true;
  expect(next()?.phase ?? "").not.toContain("失った原石");
});

it("sources handles instead of pursuing excess stone when the last pick breaks", () => {
  const { store, agent, stock, w, v, blocks } = relayWorkshop();
  delete stock.stone_pickaxe;
  delete stock.coal;
  stock.raw_iron = 26;
  stock.cobblestone = 319;
  stock.wooden_pickaxe = 1;
  delete stock.torch;
  delete stock.bread;
  const root = { ...origin, x: 12, y: 78 };
  blocks.set(key({ ...root, y: 77 }), "grass_block");
  blocks.set(key(root), "birch_log");
  blocks.set(key({ ...root, y: 79 }), "birch_leaves");
  const fresh = {
    ...v,
    self: { ...v.self, inventory: [] },
    perception: {
      ...v.perception,
      nearbyDroppedItems: {
        entities: [
          {
            id: 8,
            distance: 1,
            droppedItem: { name: "cobblestone", count: 1 },
            position: { ...origin, dimension: "overworld" },
          },
        ],
      },
    },
  } as unknown as PlayerBodyObservation;
  expect(
    new ControlRoom(
      store,
      { ...w, baseChests: () => [], trees: () => [root] },
      agent,
    ).provision(fresh, () => false),
  ).toMatchObject({ timber: root });
});

it("restocks at a visited workshop after the previous stay expires", () => {
  const { store, state, stock, w, agent, v } = relayWorkshop();
  if (!state.relay || !state.experience) throw Error();
  state.relay.stay = { depart: 1, probes: 2 };
  state.experience.depart = Date.now();
  state.relay.cache = {
    at: 1,
    stock: { bread: 4, torch: 16, cobblestone: 64 },
  };
  store.writeRoom(state);
  delete stock.stone_pickaxe;
  delete stock.raw_iron;
  delete stock.torch;
  delete stock.coal;
  stock.wooden_pickaxe = 1;
  stock.bread = 1;
  expect(
    new ControlRoom(store, w, agent).provision(v, () => false),
  ).toMatchObject({
    op: { kind: "open_window", target: { position: state.relay.chest } },
  });
});

it("uses the relay furnace when only a wooden pick remains on an iron trip", () => {
  const { store, state, stock, w, agent, v, furnace } = relayWorkshop();
  if (!state.experience) throw Error();
  state.landmarks = { home: { ...origin, y: 78, x: 40 } };
  state.experience.galleries = [
    { y: 24, line: 1, alongX: true, low: 7, high: 12 },
  ];
  store.writeRoom(state);
  stock.raw_iron = 41;
  Object.assign(stock, {
    iron_helmet: 1,
    iron_chestplate: 1,
    iron_leggings: 1,
    iron_boots: 1,
  });
  stock.torch = 5;
  delete stock.coal;
  stock.birch_planks = 2;
  const plan = (name: string) =>
    new ControlRoom(store, w, agent).provision(
      {
        ...v,
        self: {
          ...v.self,
          inventory: v.self.inventory.map((item) => ({ ...item, name })),
        },
      },
      () => false,
    );
  expect(plan("stone_pickaxe") ?? {}).not.toHaveProperty("furnace");
  delete stock.stone_pickaxe;
  stock.wooden_pickaxe = 1;
  expect(plan("wooden_pickaxe")).toMatchObject({
    furnace,
    input: { ore: "raw_iron", count: 3, units: 2, fuel: "birch_planks" },
  });
  stock.raw_iron = 23;
  expect(plan("wooden_pickaxe") ?? {}).not.toHaveProperty("furnace");
});

it.each([
  "unchanged",
  "late",
  "materials",
  "removed",
  "pending",
  "restocked",
  "unrelated",
])(
  "replans a missed table craft using the live inventory and table (%s)",
  async (variant) => {
    vi.useFakeTimers();
    try {
      const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
      if (!state.relay || !state.experience) throw Error();
      state.relay.cache = { at: Date.now(), stock: {} };
      state.relay.stay = { depart: 1, probes: 2 };
      state.experience.depart = Date.now();
      state.storageMemory = [
        {
          position: state.relay.chest,
          dimension: "overworld",
          at: Date.now(),
          stock: {},
          space: {},
        },
      ];
      store.writeRoom(state);
      delete stock.raw_iron;
      delete stock.stone_pickaxe;
      Object.assign(stock, { stick: 2, cobblestone: 6, torch: 24 });
      const room = new ControlRoom(
        store,
        {
          ...w,
          recipe: (item) =>
            item === "stone_pickaxe"
              ? {
                  input: { stick: 2, cobblestone: 3 },
                  table: true,
                  count: 1,
                  missing: Math.max(0, 2 - (stock.stick ?? 0)),
                }
              : undefined,
        },
        agent,
      );
      const plan = () => room.provision(v, () => false);
      const first = plan();
      if (!first || first.op?.kind !== "craft") throw Error(first?.phase);
      expect(first.op.item).toBe("stone_pickaxe");
      const snapshot = store.snapshot.bind(store);
      let calls = 0;
      vi.spyOn(store, "snapshot").mockImplementation(() => {
        const live = snapshot();
        if (!calls) return live;
        return {
          ...live,
          lastOutcome: {
            operationId: String(calls),
            operation: first.op,
            status: "unverified",
            bodyEvidence: {
              sameLife: true,
              recoveryRequired: variant === "pending",
            },
          },
        } as typeof live;
      });
      const execute = async () => {
        calls++;
        if (variant === "materials") stock.stick = 0;
        if (variant === "removed" && state.relay)
          blocks.delete(key(state.relay.crafting_table));
        return null;
      };
      await room.supply(first, execute, () => true);
      vi.advanceTimersByTime(2100);
      if (variant === "unrelated") stock.dirt = 1;
      if (variant === "late") stock.stone_pickaxe = 1;
      expect(plan()?.op).not.toEqual(first.op);
      expect(calls).toBe(1);
      if (variant === "restocked" || variant === "unchanged") {
        if (variant === "restocked") stock.stick = 4;
        else vi.advanceTimersByTime(60000);
        const renewed = plan();
        expect(renewed?.op).toEqual(first.op);
        if (!renewed) throw Error();
        stock.stone_pickaxe = 1;
        await room.supply(renewed, execute, () => true);
        expect(calls).toBe(1);
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

it("does not turn back for another visible item after losing a pursuer", () => {
  const { world, agent, store } = setup();
  const state = roomSchema.parse(store.readRoom());
  const site = { ...origin, x: 7 };
  const loss = {
    dimension: "overworld",
    at: Date.now() - 30000,
    site,
    failed: false,
    carried: ["iron_sword"],
  };
  state.losses = [loss];
  store.writeRoom(state);
  const room = new ControlRoom(store, world, agent);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => {
    clock.mockRestore();
  });
  const clear = {
    ...view,
    self: { ...view.self, health: 16, position: origin },
    perception: {
      ...view.perception,
      nearbyHostiles: { entities: [] },
      nearbyDroppedItems: {
        entities: [
          {
            id: 5,
            distance: 7,
            position: { ...site, dimension: "overworld" },
            droppedItem: { name: "iron_sword", count: 1 },
          },
        ],
      },
    },
  } as unknown as PlayerBodyObservation;
  const chase = {
    ...clear,
    perception: {
      ...clear.perception,
      nearbyHostiles: {
        entities: [
          {
            health: 20,
            distance: 3,
            position: { ...site, x: 3, dimension: "overworld" },
          },
        ],
      },
    },
  } as unknown as PlayerBodyObservation;
  room.noteContestedLoss(chase);
  clock.mockReturnValue(Date.now() + 1000);
  room.noteContestedLoss(clear);
  expect(room.contestedPickup(clear, site)).toBe(true);
  expect(room.provision(clear, () => false, "preview")?.op?.kind).not.toBe(
    "collect_item",
  );
  expect(room.contestedPickup(clear, origin)).toBe(false);
  expect(room.contestedPickup(clear, { ...origin, x: -7 })).toBe(false);
  clock.mockReturnValue(Date.now() + 5501);
  expect(room.provision(clear, () => false, "preview")?.op).toEqual({
    kind: "collect_item",
    entityId: 5,
  });
});

it("tries a new repair stance after successful arrivals that never expose the face", async () => {
  const { world, blocks, agent, store, state } = setup();
  const target = { ...origin, x: 7, y: 69 };
  const s = state();
  s.landmarks = { home: origin };
  s.repairs = [
    {
      dimension: "overworld",
      position: target,
      item: "dirt",
      at: Date.now(),
      evidence: "design",
    },
  ];
  store.writeRoom(s);
  for (let x = -2; x <= 11; x++)
    for (let z = -4; z <= 4; z++)
      blocks.set(key({ x, y: 69, z }), "grass_block");
  blocks.set(key(target), "air");
  blocks.set(key({ ...target, y: 68 }), "dirt");
  let position = origin;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), position, stock: { dirt: 2 } }),
      safeApproach: () => true,
      // A centre ray can succeed even when a walk stops 0.2 blocks short.
      repairFace: (feet: Point) =>
        (feet.x === 6.5 && feet.z === 0.5) ||
        (feet.x === 7.5 && feet.z === 1.5) ||
        (Math.floor(feet.x) === 8 && feet.z === -0.5),
    },
    agent,
  );
  const visited = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const a = room.provision(view, () => false);
    if (a?.op?.kind === "place") {
      expect(a.op.position).toEqual(target);
      expect(visited.size).toBe(3);
      return;
    }
    if (!a || a.op?.kind !== "move_to") throw Error("missing approach");
    const dest = a.op.position;
    expect(visited.has(key(dest))).toBe(false);
    visited.add(key(dest));
    await room.supply(
      a,
      async () => {
        position = { ...dest, x: dest.x - 0.2 };
        return {
          ...view,
          self: {
            ...view.self,
            position: { ...view.self.position, ...position },
          },
        };
      },
      () => true,
    );
    expect(state().repairs).toHaveLength(1);
  }
  throw Error("did not reach placement");
});

it("remembers a contested repair approach after retreat and resumes it when clear", () => {
  const { store, world, agent, blocks, state } = setup();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => {
    clock.mockRestore();
  });
  const site = { ...origin, x: 13 };
  const s = state();
  s.landmarks = { home: origin };
  s.losses = [
    {
      dimension: "overworld",
      site,
      at: Date.now() - 30000,
      failed: false,
      carried: ["iron_sword"],
    },
  ];
  for (let x = -23; x <= 20; x++)
    for (let z = -5; z <= 5; z++)
      blocks.set(key({ x, y: 69, z }), "grass_block");
  for (const x of [14, -18]) {
    const position = { ...origin, x, y: 69 };
    blocks.set(key(position), "air");
    blocks.set(key({ ...position, y: 68 }), "dirt");
    s.repairs.push({
      dimension: "overworld",
      position,
      item: "dirt",
      evidence: "design",
      at: Date.now(),
    });
  }
  store.writeRoom(s);
  let position = site;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({
        ...world.context(),
        position,
        health: 13,
        food: 15,
        stock: { iron_sword: 1, dirt: 21 },
      }),
      safeApproach: () => true,
    },
    agent,
  );
  const plan = (danger: boolean, preview = false) =>
    room.provision(
      {
        ...view,
        self: { ...view.self, position, health: 13 },
        perception: {
          ...view.perception,
          nearbyHostiles: {
            entities: danger
              ? [
                  {
                    health: 20,
                    distance: 4,
                    position: { ...site, x: 17, dimension: "overworld" },
                  },
                ]
              : [],
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
      preview ? "preview" : "selection",
    );
  expect(plan(true, true)?.retreat).toBe(true);
  position = origin;
  expect(plan(false)).toMatchObject({ repair: { position: { x: 14 } } });
  position = site;
  expect(plan(true)?.retreat).toBe(true);
  position = origin;
  clock.mockReturnValue(Date.now() + 9000);
  expect(plan(false)).toMatchObject({ repair: { position: { x: -18 } } });
  expect(state().repairs).toHaveLength(2);
  clock.mockReturnValue(Date.now() + 30000);
  expect(plan(false)).toMatchObject({ repair: { position: { x: 14 } } });
});

it.each([
  "arrived",
  "far",
  "same",
  "gone",
  "wall",
  "ledge",
  "water",
  "enemy",
  "protected",
  "outside",
  "second miss",
] as const)(
  "limits alternate recovery after a failed pickup to reachable gear (%s)",
  async (mode) => {
    const { world, store, agent, state, blocks } = setup();
    const dimension = "overworld";
    const site = { ...origin, x: 10 };
    const alternate = { ...origin, x: 13 };
    const data = state();
    data.losses = [
      {
        site,
        dimension,
        at: Date.now() - 30000,
        failed: false,
        carried: [
          "netherite_pickaxe",
          "diamond_chestplate",
          "diamond_leggings",
        ],
      },
    ];
    if (mode === "protected")
      data.zones = [
        { id: 1, kind: "protect", dimension, a: alternate, b: alternate },
      ];
    store.writeRoom(data);
    let position = origin;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position }),
        block: (p) => blocks.get(key(p)) ?? (p.y === 69 ? "stone" : "air"),
      },
      agent,
    );
    function plan(first = false, third = false) {
      const item = (name: string, id: number, point: Point) => ({
        id,
        position: { ...point, dimension },
        distance: Math.hypot(position.x - point.x, position.y - point.y),
        droppedItem: { name, count: 1 },
      });
      const observed = {
        ...view,
        self: {
          ...view.self,
          health: 20,
          position,
          equipment: {
            torso: { name: "iron_chestplate", durability: 100 },
            legs: { name: "iron_leggings", durability: 100 },
          },
        },
        perception: {
          ...view.perception,
          nearbyHostiles: {
            entities:
              mode === "enemy" && !first
                ? [
                    {
                      position: { ...site, dimension },
                      health: 20,
                      distance: 3,
                    },
                  ]
                : [],
          },
          nearbyDroppedItems: {
            entities: [
              ...(first || mode !== "gone"
                ? [item("netherite_pickaxe", 51, site)]
                : []),
              ...(mode === "same" || mode === "gone"
                ? []
                : [item("diamond_chestplate", 52, alternate)]),
              ...(third
                ? [item("diamond_leggings", 53, { ...site, x: 11 })]
                : []),
            ],
          },
        },
      } as unknown as PlayerBodyObservation;
      return room.provision(observed, () => false);
    }
    const initial = plan(true);
    if (!initial || !("loss" in initial))
      throw Error("missing initial recovery");
    expect(initial.op).toEqual({ kind: "collect_item", entityId: 51 });
    await room.supply(
      initial,
      async () => {
        if (mode !== "far") position = site;
        return null;
      },
      () => true,
    );
    expect(state().losses[0]?.failed).toBe(true);
    if (mode === "wall") blocks.set(key({ ...site, x: 11 }), "stone");
    if (mode === "water") blocks.set(key(alternate), "water");
    if (mode === "ledge") alternate.y--;
    if (mode === "outside") position = { ...origin, x: 16 };
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600);
    try {
      const next = plan();
      if (mode === "arrived" || mode === "second miss") {
        if (!next || !("loss" in next)) throw Error("missed reachable gear");
        expect(next.op).toEqual({ kind: "collect_item", entityId: 52 });
        if (mode === "second miss") {
          await room.supply(
            next,
            async () => null,
            () => true,
          );
          clock.mockReturnValue(Date.now() + 600);
          const again = plan(false, true);
          expect(again && "loss" in again).not.toBe(true);
        }
      } else {
        expect(next && "loss" in next).not.toBe(true);
        expect(next?.op?.kind).not.toBe("collect_item");
      }
    } finally {
      clock.mockRestore();
    }
  },
);

it("breaks off contested recovery across sword, supplies and blind iron search", () => {
  const { world, agent, store } = setup();
  const state = roomSchema.parse(store.readRoom());
  const site = { ...origin, x: 15 };
  const loss = {
    dimension: "overworld",
    at: Date.now() - 30000,
    site,
    failed: false,
    carried: ["raw_iron", "iron_sword"],
  };
  state.losses = [loss];
  const plan = (
    name: string | null,
    enemy: number | null,
    health = 20,
    remember = false,
  ) => {
    store.writeRoom(state);
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), health }) },
      agent,
    );
    const observed = {
      ...view,
      self: { ...view.self, position: origin },
      perception: {
        ...view.perception,
        nearbyHostiles: {
          entities:
            enemy === null
              ? []
              : [
                  {
                    health: 20,
                    distance: enemy,
                    position: { ...origin, x: enemy, dimension: "overworld" },
                  },
                ],
        },
        nearbyDroppedItems: {
          entities: name
            ? [
                {
                  id: 5,
                  distance: Math.hypot(15, site.y - origin.y),
                  position: { ...site, dimension: "overworld" },
                  droppedItem: { name, count: 1 },
                },
              ]
            : [],
        },
      },
    } as unknown as PlayerBodyObservation;
    if (remember) {
      room.noteContestedLoss(observed);
      state.losses = roomSchema.parse(store.readRoom()).losses;
    }
    expect(room.contestedPickup(observed, { ...origin, x: -24 })).toBe(false);
    return room.provision(observed, () => false);
  };
  for (const name of ["iron_sword", "bread", null]) {
    const a = plan(name, 9, 2);
    expect(a?.op?.kind).not.toBe("collect_item");
    expect(a?.phase ?? "").not.toContain("失った原石");
  }
  expect(plan("iron_sword", 16)?.op?.kind).not.toBe("collect_item");
  expect(plan(null, 7)?.phase ?? "").not.toContain("失った原石");
  // After escape the enemy is gone but the trip is still too long.
  for (const name of ["iron_sword", "raw_iron", "bread"])
    expect(plan(name, null, 0.3)?.op?.kind).not.toBe("collect_item");
  expect(plan("iron_sword", null, 12)?.op?.kind).toBe("collect_item");
  const hurt = {
    ...view,
    self: { ...view.self, position: origin, health: 0.3 },
    perception: { ...view.perception, nearbyHostiles: { entities: [] } },
  } as unknown as PlayerBodyObservation;
  const choice = new ControlRoom(store, world, agent);
  expect(choice.contestedPickup(hurt, site)).toBe(true);
  expect(choice.contestedPickup(hurt, { ...origin, x: 3 })).toBe(false);
  expect(choice.contestedPickup(hurt, { ...origin, x: -20 })).toBe(false);
  expect(plan(null, null, 2)?.phase ?? "").not.toContain("失った原石");
  expect(plan(null, null)?.phase).toContain("失った原石");
  expect(plan("iron_sword", null, 6)?.op?.kind).toBe("collect_item");
  plan(null, 7, 20, true);
  expect(plan("iron_sword", null, 6)?.op?.kind).not.toBe("collect_item");
  expect(plan("iron_sword", null, 12)?.op?.kind).toBe("collect_item");
  expect(plan(null, null)?.phase ?? "").not.toContain("失った原石");
  expect(plan("iron_sword", null)?.op).toEqual({
    kind: "collect_item",
    entityId: 5,
  });
  // The drop remains tracked from the gallery above the fight.
  const upper = { ...origin, y: origin.y + 14 };
  const room = new ControlRoom(store, world, agent);
  const above = {
    ...view,
    self: { ...view.self, position: upper },
    perception: { ...view.perception, nearbyHostiles: { entities: [] } },
  } as unknown as PlayerBodyObservation;
  expect(room.contestedPickup(above, site)).toBe(true);
  expect(room.contestedPickup(above, { ...site, y: upper.y })).toBe(false);
  expect(room.contestedPickup(above, { ...site, x: site.x + 20 })).toBe(false);
  const previousY = site.y;
  site.y -= 14;
  state.losses = [{ ...loss, site, contested: true }];
  for (const name of ["raw_iron", "iron_sword", "bread"])
    expect(plan(name, null)?.op?.kind).not.toBe("collect_item");
  state.losses = [loss];
  expect(plan("iron_sword", null)?.op?.kind).toBe("collect_item");
  site.y = previousY;
  state.losses = [loss];
  loss.failed = true;
  expect(plan(null, null)?.phase ?? "").not.toContain("失った原石");
  loss.failed = false;
  state.losses.push({ ...loss, at: loss.at - 30000 });
  expect(plan(null, null)?.phase ?? "").not.toContain("失った原石");
  expect(plan("iron_sword", null)?.op).toEqual({
    kind: "collect_item",
    entityId: 5,
  });
});

it.each(["at death", "after death", "never"])(
  "remembers a bread pile under a ledge only when threatened %s",
  (when) => {
    const { world, store, agent, room } = setup();
    const site = { ...origin, y: origin.y - 14 };
    const dimension = view.dimension;
    room.life("死亡", true, {
      position: site,
      dimension,
      carried: ["bread"],
      initial: undefined,
      hostileDistance: when === "at death" ? 1.7 : 18,
    });
    if (when === "after death") {
      room.noteContestedLoss({
        ...view,
        self: { ...view.self, position: site, health: 10 },
        perception: {
          ...view.perception,
          nearbyHostiles: {
            entities: [
              { health: 20, distance: 2, position: { ...site, dimension } },
            ],
          },
        },
      } as unknown as PlayerBodyObservation);
    }
    const above = {
      ...view,
      self: { ...view.self, position: origin, health: 20 },
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 5,
              distance: 14,
              position: { ...site, dimension },
              droppedItem: { name: "bread", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const restored = new ControlRoom(store, world, agent);
    expect(restored.contestedPickup(above, site)).toBe(when !== "never");
    if (when !== "never")
      expect(restored.provision(above, () => false)?.op?.kind).not.toBe(
        "collect_item",
      );
    const level = {
      ...above,
      self: { ...above.self, position: { ...above.self.position, y: site.y } },
    };
    expect(restored.contestedPickup(level, site)).toBe(false);
    const state = roomSchema.parse(store.readRoom());
    const loss = state.losses[0];
    if (!loss) throw new Error("expected a saved loss");
    loss.at -= 300001;
    store.writeRoom(state);
    expect(
      new ControlRoom(store, world, agent).contestedPickup(above, site),
    ).toBe(false);
  },
);

it("descends toward a loss and shares a failed ledge across pickup sources", async () => {
  const { world, store, agent, blocks } = setup();
  const site = { x: 5, y: 64, z: 0 };
  const state = roomSchema.parse(store.readRoom());
  state.losses = [
    {
      site,
      dimension: "overworld",
      at: Date.now() - 60000,
      failed: false,
      carried: ["raw_iron", "iron_helmet"],
    },
  ];
  store.writeRoom(state);
  const drop = (id: number, name: string, position: Point) => ({
    id,
    position: { ...position, dimension: "overworld" },
    distance: Math.hypot(position.x, position.y - origin.y),
    droppedItem: { name, count: 1 },
  });
  const helmet = drop(1, "iron_helmet", site);
  const food = drop(2, "bread", { ...site, x: 4 });
  const observe = (...entities: (typeof food)[]) =>
    ({
      ...view,
      self: { ...view.self, position: origin, health: 20 },
      perception: {
        ...view.perception,
        nearbyHostiles: { entities: [] },
        nearbyDroppedItems: { entities },
      },
    }) as unknown as PlayerBodyObservation;
  const open = () => new ControlRoom(store, world, agent);
  const room = open();
  for (let x = 1; x <= 3; x++) blocks.set(key({ x, y: 69 - x, z: 0 }), "stone");
  const first = room.provision(observe(helmet, food), () => false);
  expect(first?.op).toMatchObject({
    kind: "move_to",
    position: { x: 3.5, y: 67, z: 0.5 },
  });
  if (!first) throw Error();
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  const again = open();
  expect(again.contestedPickup(observe(food), food.position)).toBe(true);
  expect(again.provision(observe(food), () => false)?.op?.kind).not.toBe(
    "collect_item",
  );
  const bank = drop(3, "bread", { ...origin, x: 2 });
  expect(again.contestedPickup(observe(bank), bank.position)).toBe(false);
  expect(open().provision(observe(food, bank), () => false)?.op).toEqual({
    kind: "collect_item",
    entityId: 3,
  });
  expect(again.contestedPickup(observe(food), { ...site, x: 15 })).toBe(false);
  const expired = roomSchema.parse(store.readRoom());
  if (!expired.losses[0]) throw Error();
  expired.losses[0].at -= 300000;
  store.writeRoom(expired);
  expect(open().contestedPickup(observe(food), food.position)).toBe(false);
});

it("does not re-enter a flooded pit via a second supply or an iron search", async () => {
  const { world, store, agent, blocks } = setup();
  const state = roomSchema.parse(store.readRoom());
  const site = { ...origin, y: origin.y - 10 };
  const loss = {
    dimension: "overworld",
    site,
    at: Date.now() - 15000,
    failed: false,
    carried: ["raw_iron", "iron_sword"],
  };
  state.losses = [loss];
  blocks.set(key(site), "water");
  store.writeRoom(state);
  const near = (name: string) =>
    ({
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: name === "iron_sword" ? 1 : 2,
              distance: 10,
              position: { ...site, x: 1, dimension: "overworld" },
              droppedItem: { name, count: 1 },
            },
          ],
        },
      },
    }) as unknown as PlayerBodyObservation;
  const room = new ControlRoom(store, world, agent);
  const first = room.provision(near("iron_sword"), () => false);
  if (!first || first.op?.kind !== "collect_item") throw Error();
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  const next = (v: PlayerBodyObservation, position = origin) =>
    new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position }),
      },
      agent,
    ).provision(v, () => false);
  expect(next(near("bread"))?.op?.kind).not.toBe("collect_item");
  expect(next(view)?.phase ?? "").not.toContain("失った原石");
  expect(next(near("bread"), site)?.op?.kind).toBe("collect_item");
  state.losses.push({
    ...loss,
    site: { ...site, x: 4, z: 14 },
    at: Date.now() - 45000,
  });
  store.writeRoom(state);
  expect(next(near("iron_sword"))?.op?.kind).not.toBe("collect_item");
  expect(next(view)?.phase ?? "").not.toContain("失った原石");
  blocks.clear();
  expect(next(near("iron_sword"))?.op?.kind).toBe("collect_item");
});

it("keeps the relay furnace ahead of a drop three blocks below its floor", () => {
  const { store, state, stock, w, agent, v, furnace } = relayWorkshop();
  state.landmarks = { home: { ...origin, y: 86, x: 40 } };
  store.writeRoom(state);
  stock.torch = 32;
  const room = new ControlRoom(store, w, agent);
  const plan = (dy: number) =>
    room.provision(
      {
        ...v,
        perception: {
          ...v.perception,
          nearbyDroppedItems: {
            entities: [
              {
                id: 23,
                position: {
                  ...origin,
                  x: 2,
                  y: origin.y + dy,
                  dimension: "overworld",
                },
                distance: Math.hypot(2, dy),
                droppedItem: { name: "raw_iron", count: 1 },
              },
            ],
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  expect(plan(-10)).toMatchObject({ furnace });
  expect(plan(0)?.op).toEqual({ kind: "collect_item", entityId: 23 });
  expect(plan(-1.5)?.op?.kind).toBe("collect_item");
  expect(plan(-1.6)).toMatchObject({ furnace });
  expect(plan(-3)).toMatchObject({
    furnace,
    input: { ore: "raw_iron", count: 8 },
  });
  // A short burn leaves less than another batch at the same furnace.
  stock.raw_iron = 23;
  stock.iron_ingot = 1;
  delete stock.coal;
  expect(plan(-3)?.op?.kind).not.toBe("collect_item");
  expect(plan(0)?.op?.kind).toBe("collect_item");
  stock.raw_iron = 0;
  stock.iron_ingot = 0;
  expect(plan(-3)?.op?.kind).toBe("collect_item");
});

it("uses an existing stop to process iron for missing armour before descending", () => {
  const { store, state, stock, w, agent, v, furnace } = relayWorkshop();
  if (!state.experience) throw Error();
  state.landmarks = { home: { ...origin, y: 78, x: 40 } };
  state.experience.galleries = [
    { y: 24, line: 1, alongX: true, low: 7, high: 12 },
  ];
  store.writeRoom(state);
  Object.assign(stock, { iron_chestplate: 1, iron_leggings: 1, raw_iron: 31 });
  const next = () => new ControlRoom(store, w, agent).provision(v, () => false);
  expect(next()).toMatchObject({
    furnace,
    input: { ore: "raw_iron", count: 8, units: 1, fuel: "coal" },
  });
  stock.raw_iron = 23;
  expect(next() ?? {}).not.toHaveProperty("furnace");
  stock.raw_iron = 64;
  stock.iron_ingot = 9;
  expect(next() ?? {}).not.toHaveProperty("furnace");
});

it("filters submerged repair drops once while keeping shore alternatives and the original observation", () => {
  const { world, store, agent, blocks } = setup();
  const site = { ...origin, y: origin.y - 6 };
  const state = roomSchema.parse(store.readRoom());
  state.landmarks = { home: origin };
  state.repairs = [
    {
      position: { ...origin, x: -1 },
      item: "glass",
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 25000,
    },
  ];
  blocks.set(key({ ...origin, x: -1, y: origin.y - 1 }), "stone");
  const loss = {
    dimension: "overworld",
    site,
    at: Date.now() - 15000,
    failed: true,
  };
  state.losses = [loss];
  store.writeRoom(state);
  blocks.set(key(site), "water");
  const entities = [site, { ...site, x: 1 }, { ...origin, x: 3 }].map(
    (p, id) => ({
      id: id + 1,
      distance: id === 2 ? 3 : 7,
      position: { ...p, dimension: "overworld" },
      droppedItem: { name: "glass", count: 1 },
    }),
  );
  const v = {
    ...view,
    perception: { ...view.perception, nearbyDroppedItems: { entities } },
  } as unknown as PlayerBodyObservation;
  const room = new ControlRoom(store, world, agent);
  expect(room.provision(v, () => false)?.op).toEqual({
    kind: "collect_item",
    entityId: 3,
  });
  expect(room.decisions[0]?.checks).toContainEqual(
    expect.objectContaining({
      area: "回収",
      detail: "死亡地点の水没品を見送り",
      count: 2,
    }),
  );
  expect(v.perception.nearbyDroppedItems?.entities).toHaveLength(3);
  loss.at -= 300000;
  store.writeRoom(state);
  expect(
    new ControlRoom(store, world, agent).provision(v, () => false)?.op,
  ).toEqual({ kind: "collect_item", entityId: 1 });
});

it("sources workshop fuel for armour even with spare picks and uses local supplies first", () => {
  const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
  state.landmarks = { home: { ...origin, y: 86, x: 40 } };
  store.writeRoom(state);
  Object.assign(stock, { iron_ingot: 1, raw_iron: 30, stick: 1 });
  delete stock.coal;
  const root = { ...origin, x: 12, y: 78 };
  blocks.set(key({ ...root, y: 77 }), "grass_block");
  blocks.set(key(root), "birch_log");
  blocks.set(key({ ...root, y: 79 }), "birch_leaves");
  const next = () =>
    new ControlRoom(store, { ...w, trees: () => [root] }, agent).provision(
      v,
      () => false,
    );
  expect(next()).toMatchObject({ timber: root });
  stock.birch_log = 1;
  expect(next()).toMatchObject({ op: { kind: "craft", item: "birch_planks" } });
  delete stock.birch_log;
  stock.raw_iron = 23;
  expect(next() ?? {}).not.toHaveProperty("timber");
});

it.each([
  [23, "cobblestone", false],
  [14, "cobblestone", false],
  [3, "cobblestone", true],
  [23, "coal", true],
] as const)(
  "checks carried stone before chasing loose cobblestone (%i, %s)",
  (count, name, pickup) => {
    const { store, agent, stock, w, v, state } = relayWorkshop();
    state.landmarks = { home: { ...origin, y: 86 } };
    store.writeRoom(state);
    stock.cobblestone = count;
    stock.raw_iron = 3;
    const position = { ...origin, y: 32 };
    const world = { ...w, context: () => ({ ...w.context(), position }) };
    const observed = {
      ...v,
      perception: {
        ...v.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 12,
              distance: 3,
              position: {
                ...position,
                x: position.x + 3,
                dimension: "overworld",
              },
              droppedItem: { name, count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const step = new ControlRoom(store, world, agent).provision(
      observed,
      () => false,
    );
    expect(step?.op?.kind === "collect_item").toBe(pickup);
  },
);

it.each([
  "gain",
  "unchanged",
  "death",
  "pending",
  "interrupted",
  "coal",
  "missing",
  "dimension",
] as const)(
  "records iron balance separately from an unsuccessful pickup (%s)",
  async (variant) => {
    const { store, stock, w, v, agent } = relayWorkshop();
    stock.raw_iron = 20;
    let done = false;
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({
          ...w.context(),
          dimension:
            done && variant === "dimension" ? "the_nether" : "overworld",
        }),
      },
      agent,
    );
    const observed = {
      ...v,
      perception: {
        ...v.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 17,
              distance: 1,
              position: { ...origin, dimension: "overworld" },
              droppedItem: {
                name: variant === "coal" ? "coal" : "raw_iron",
                count: 1,
              },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const step = room.provision(observed, () => false);
    if (step?.op?.kind !== "collect_item") throw Error("expected pickup");
    const snapshot = store.snapshot.bind(store);
    vi.spyOn(store, "snapshot").mockImplementation(() => {
      const live = snapshot();
      if (!done) return live;
      return {
        ...live,
        lastOutcome: {
          operationId: "attempt",
          operation: step.op,
          status: variant === "interrupted" ? "interrupted" : "failed",
          bodyEvidence:
            variant === "missing"
              ? undefined
              : {
                  sameLife: variant !== "death",
                  recoveryRequired: variant === "pending",
                },
        },
      } as typeof live;
    });
    await room.supply(
      step,
      async () => {
        done = true;
        if (variant !== "unchanged") stock.raw_iron = 21;
        return null;
      },
      () => true,
    );
    const exp = roomSchema.parse(store.readRoom()).experience;
    expect(exp?.result).toBe(variant === "gain" ? "鉄の在庫増加" : "回収失敗");
    expect(exp?.sites[0]?.gained).toBe(variant === "gain" ? 1 : 0);
    expect(exp?.sites[0]?.retry).toBeGreaterThan(0);
  },
);

it("reserves workshop fuel beside the bed after topping up the travel kit", () => {
  const { state, store, w, stock, agent, v } = relayWorkshop();
  state.landmarks = { home: { ...origin, y: 78 } };
  if (!state.experience) throw Error();
  state.experience.galleries = [
    { y: 25, alongX: true, line: 1, low: 4, high: 7 },
  ];
  state.expedition = {
    started: 1,
    initial: 23,
    made: 0,
    withdrawn: 0,
    used: 0,
    uncertain: 0,
    deposited: 0,
    returned: 0,
    frequent: true,
  };
  Object.assign(stock, {
    iron_chestplate: 1,
    iron_boots: 1,
    iron_leggings: 1,
    iron_helmet: 1,
    coal: 4,
    raw_iron: 32,
    stick: 8,
    torch: 23,
  });
  const near = {
    ...w,
    baseChests: () => [],
    context: () => ({
      ...w.context(),
      position: { ...origin, y: origin.y + 1, x: 3 },
    }),
    recipe: (name: string) =>
      name === "torch"
        ? { input: { stick: 1, coal: 1 }, count: 4, missing: 0, table: false }
        : undefined,
  };
  const next = () => {
    store.writeRoom(state);
    return new ControlRoom(store, near, agent).provision(v, () => false);
  };
  expect(next()?.op).toMatchObject({ kind: "craft", item: "torch" });
  stock.torch = 27;
  stock.coal = 3;
  expect(next()?.phase).toBe("前線の炉へ原料を運ぶ");
});

it("reconsiders the shelter chest after pursuit clears without requiring a bed", () => {
  const { store, world, agent, blocks } = setup();
  const chest = { ...origin, x: 5 };
  blocks.set(key(chest), "chest");
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: origin },
      losses: [
        {
          site: origin,
          dimension: "overworld",
          at: Date.now() - 35000,
          failed: false,
        },
      ],
    }),
  );
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), health: 14.17, food: 17 }),
      baseChests: (home?: Point) => (home ? [chest] : []),
    },
    agent,
  );
  const enemy = {
    health: 20,
    distance: 5,
    position: { ...chest, dimension: "overworld" },
  };
  const risk = {
    ...view,
    perception: { ...view.perception, nearbyHostiles: { entities: [enemy] } },
  } as unknown as PlayerBodyObservation;
  expect(room.provision(risk, () => false)).not.toMatchObject({
    storage: { position: chest },
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6000);
  onTestFinished(() => {
    clock.mockRestore();
  });
  expect(room.provision(view, () => false)).toMatchObject({
    storage: { position: chest },
  });
});

it.each(["ripe", "ready", "short", "reserve", "front"])(
  "uses the field yield for departure before waiting on growth (%s)",
  (variant) => {
    const { store, state, stock, w, v, agent, blocks } = relayWorkshop();
    const anchor = { ...origin, x: 2, y: 69 };
    state.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    state.provisionUntil = Date.now() + 60000;
    delete state.experience;
    if (variant !== "front") delete state.relay;
    else {
      if (!state.relay) throw Error();
      state.relay.work = { ...origin, y: 52 };
      for (const part of ["chest", "crafting_table"] as const) {
        blocks.delete(key(state.relay[part]));
        state.relay[part] = { ...state.relay[part], y: 52 };
        blocks.set(key(state.relay[part]), part);
      }
      state.landmarks = { home: { ...origin, x: 25 } };
    }
    store.writeRoom(state);
    const crop = { ...anchor, y: 70 };
    blocks.set(key(anchor), "farmland");
    blocks.set(key(crop), "wheat");
    delete stock.raw_iron;
    Object.assign(stock, {
      bread: variant === "reserve" ? 8 : 4,
      wheat: variant === "short" ? 11 : variant === "reserve" ? 9 : 15,
      wheat_seeds: 6,
      torch: 32,
    });
    const room = new ControlRoom(
      store,
      {
        ...w,
        foodCrops: () => [crop],
        cropAge: () => (variant === "ripe" ? 7 : 4),
        recipe: (item) =>
          item === "bread"
            ? { input: { wheat: 3 }, count: 1, missing: 0, table: true }
            : undefined,
      },
      agent,
    );
    const op = room.provision(v, () => false)?.op;
    if (variant === "ripe")
      expect(op).toMatchObject({ kind: "dig", position: crop });
    else if (variant === "ready")
      expect(op).toMatchObject({ kind: "craft", item: "bread" });
    else if (variant === "front")
      expect(op).toMatchObject({ kind: "move_to", position: { y: 52 } });
    else expect(op).not.toMatchObject({ kind: "craft", item: "bread" });
  },
);

it.each(["raw_iron", "iron_chestplate", "unrelated"] as const)(
  "checks reclaimed %s before descending for ore when pursuit breaks sight",
  (cargo) => {
    const { store, agent, world, blocks } = setup();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => {
      clock.mockRestore();
    });
    const home = { ...origin, x: -15 };
    const ore = { ...origin, x: 8, y: 66 };
    for (const x of [7, 8]) blocks.set(key({ ...ore, x, y: 65 }), "stone");
    blocks.set(key(ore), "iron_ore");
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        losses: [
          {
            dimension: "overworld",
            site: ore,
            at: Date.now() - 20000,
            failed: false,
            carried: [cargo === "raw_iron" ? cargo : "iron_chestplate"],
          },
        ],
      }),
    );
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          stock: { raw_iron: cargo === "raw_iron" ? 17 : 0, stone_pickaxe: 1 },
        }),
        ironSites: () => [ore],
      },
      agent,
    );
    const clear = {
      ...view,
      self: {
        ...view.self,
        health: 20,
        position: origin,
        equipment: {
          hand: { name: "stone_pickaxe", durability: 50 },
          torso:
            cargo === "iron_chestplate"
              ? { name: "iron_chestplate" }
              : undefined,
        },
      },
      perception: {
        ...view.perception,
        nearbyHostiles: { entities: [] },
        blocks: [
          { name: "iron_ore", position: { ...ore, dimension: "overworld" } },
        ],
      },
    } as unknown as PlayerBodyObservation;
    const plan = () => room.provision(clear, () => false, "preview");
    expect(plan()?.op).toMatchObject({ kind: "move_to", position: { x: 8.5 } });
    room.noteContestedLoss({
      ...clear,
      perception: {
        ...clear.perception,
        nearbyHostiles: {
          entities: [
            {
              distance: 4,
              health: 20,
              position: { ...ore, dimension: "overworld" },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation);
    clock.mockReturnValue(Date.now() + 1000);
    if (cargo === "unrelated") {
      expect(plan()?.op).toMatchObject({
        kind: "move_to",
        position: { x: 8.5 },
      });
      return;
    }
    expect(plan()).toMatchObject({
      retreat: true,
      op: { kind: "move_to", position: { x: -14.5 } },
    });
    clock.mockReturnValue(Date.now() + 5600);
    expect(plan()?.op).toMatchObject({ kind: "move_to", position: { x: 8.5 } });
  },
);

it("keeps an unchanged supply shortage on one thread and clears it when delivered", async () => {
  const { add, run, send, state, world } = setup();
  await add({ kind: "supply", item: "iron_ore", count: 3 });
  await run();
  const m = state().messages.find((m) => m.topic === "question");
  if (!m) throw Error();
  const retry = () => send({ op: "message", id: m.id, action: "retry" });
  const current = world.context();
  Object.assign(current.stock, { raw_iron: 3 });
  vi.spyOn(world, "context").mockReturnValue(current);
  for (let i = 0; i < 2; i++) {
    await retry();
    await run();
    expect(state().jobs[0]?.status).toBe("waiting");
    expect(state().messages.find((x) => x.id === m.id)?.recheckedAt).toBeTypeOf(
      "number",
    );
    expect(
      state().messages.filter((x) => x.job === m.job && x.topic === "question"),
    ).toMatchObject([{ id: m.id, resolved: false }]);
  }
  Object.assign(current.stock, { iron_ore: 3 });
  await retry();
  await run();
  expect(state().jobs[0]?.status).toBe("done");
  expect(state().messages.find((x) => x.id === m.id)?.resolved).toBe(true);
});

it.each([false, true])(
  "starts the field visit interval only on arrival (reported success: %s)",
  async (reported) => {
    const { store, world, agent, state } = setup();
    const start = Date.now(),
      clock = vi.spyOn(Date, "now").mockReturnValue(start);
    onTestFinished(() => {
      clock.mockRestore();
    });
    const s = state(),
      anchor = { x: 16, y: 69, z: 0 };
    s.landmarks = { home: origin };
    s.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    store.writeRoom(s);
    let x = 0;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position: { ...origin, x },
          food: 13,
          health: 17,
          stock: { wheat: 2 },
        }),
        block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
        foodCrops: () => [],
        safeApproach: () => true,
      },
      agent,
    );
    const next = () => room.provision(view, () => false);
    const miss = next();
    expect(miss?.visitField).toBe(true);
    if (!miss) throw Error();
    await room.supply(
      miss,
      async () => (reported ? view : null),
      () => true,
    );
    clock.mockReturnValue(start + 1000);
    expect(next()?.visitField).not.toBe(true);
    clock.mockReturnValue(start + 61000);
    const retry = next();
    expect(retry?.visitField).toBe(true);
    if (!retry) throw Error();
    await room.supply(
      retry,
      async () => {
        x = 15;
        return view;
      },
      () => true,
    );
    x = 0;
    clock.mockReturnValue(start + 125000);
    expect(next()?.visitField).not.toBe(true);
    clock.mockReturnValue(start + 242000);
    expect(next()?.visitField).toBe(true);
  },
);

it.each([
  [4, 3, 3],
  [2, 3, 2],
  [4, 1, 1],
])(
  "batches distinct repair sites with %i cobble and %i planks",
  (cobblestone, planks, count) => {
    const { world, store, blocks, agent, state } = setup();
    const stock = {
      cobblestone,
      birch_planks: planks,
      stone_pickaxe: 1,
      torch: 8,
      bread: 4,
      stone_sword: 1,
    };
    blocks.set(key(target), "furnace");
    const s = state();
    s.landmarks = { home: origin };
    const denied = { ...origin, x: -4 };
    s.zones = [
      { id: 1, kind: "deny", dimension: "overworld", a: denied, b: denied },
    ];
    s.repairs = [-1, -1, -2, -3, -4, -5].map((x) => {
      blocks.set(key({ x, y: 69, z: 0 }), "stone");
      return {
        position: { ...origin, x },
        item: "stone",
        dimension: "overworld",
        evidence: "design" as const,
        at: Date.now() - 25000,
      };
    });
    blocks.set(key({ ...origin, x: -5 }), "dirt");
    store.writeRoom(s);
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock }),
      safeApproach: () => true,
      ironSites: () => [target],
    };
    const room = new ControlRoom(store, w, agent);
    const plan = room.provision(view, () => false);
    expect(plan).toMatchObject({
      input: {
        ore: "cobblestone",
        count,
        fuel: "birch_planks",
        units: Math.ceil(count / 1.5),
      },
    });
  },
);

it.each([0, 8])(
  "recovers locally after a stalled ore delivery but preserves an advancing climb (%i)",
  async (progress) => {
    const { state, store, blocks, w, agent, stock, furnace, v } =
      relayWorkshop();
    delete stock.stone_pickaxe;
    Object.assign(stock, {
      stick: 2,
      cobblestone: 12,
      raw_iron: 30,
      torch: 32,
    });
    state.landmarks = { home: { ...origin, y: 86 } };
    store.writeRoom(state);
    let position = { ...origin, y: 34 };
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({ ...w.context(), position }),
        baseChests: () => [],
        ironSites: () => [furnace],
        recipe: survey.recipe.bind(survey),
      },
      agent,
    );
    const next = () =>
      room.provision({ ...v, self: { ...v.self, inventory: [] } }, () => false);
    const trip = next();
    expect(trip?.phase).toBe("前線の炉へ原料を運ぶ");
    if (!trip) throw Error();
    await room.supply(
      trip,
      async () => {
        position = { ...position, y: position.y + progress };
        return null;
      },
      () => true,
    );
    blocks.set(key({ ...position, x: 1 }), "crafting_table");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 750);
    try {
      expect(next()?.op).toMatchObject(
        progress
          ? { kind: "move_to" }
          : { kind: "craft", item: "stone_pickaxe" },
      );
    } finally {
      clock.mockRestore();
    }
  },
);

it("keeps the requested material instead of crafting it back into its own input", async () => {
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  for (const [item, block, held, count] of [
    ["iron_ingot", "iron_block", 26, 30],
    ["diamond", "diamond_block", 9, 10],
    ["gold_ingot", "gold_block", 12, 14],
  ] as const) {
    const { world, blocks, add, state, room, run } = setup();
    blocks.set(key(target), "crafting_table");
    const ctx = world.context();
    const stock: Record<string, number> = { [item]: held };
    Object.assign(world, {
      recipe: survey.recipe.bind(survey),
      context: () => ({ ...ctx, stock }),
    });
    await add({ kind: "supply", item, count });
    const job = room.ready();
    if (!job) throw Error();
    const decide = () =>
      missionStep(state(), job, view, world, world.context());
    expect(decide().ask).toBe(materialQuestion(item));
    stock[block] = 1;
    expect(decide().op).toMatchObject({ kind: "craft", item });
    stock[block] = 0;
    await add({ kind: "supply", item: "dirt", count: 1 });
    await run();
    expect(state().jobs.find((j) => j.id === job.id)?.status).toBe("waiting");
    expect(room.ready()?.intent).toMatchObject({ item: "dirt" });
  }
});

it("breaks a longer recipe cycle but still allows an explicit compression job", async () => {
  const { world, add, room, state } = setup();
  const ctx = world.context();
  const stock: Record<string, number> = { a: 9 };
  Object.assign(world, {
    context: () => ({ ...ctx, stock }),
    recipe: (name: string) => {
      const part = ({ a: "b", b: "c", c: "a" } as Record<string, string>)[name];
      if (!part) return;
      return {
        input: { [part]: 1 },
        count: 1,
        missing: stock[part] ? 0 : 1,
        table: false,
      };
    },
  });
  await add({ kind: "supply", item: "a", count: 10 });
  const job = room.ready();
  if (!job) throw Error();
  expect(missionStep(state(), job, view, world, world.context()).ask).toBe(
    materialQuestion("a"),
  );
  job.intent = { kind: "supply", item: "c", count: 1 };
  expect(
    missionStep(state(), job, view, world, world.context()).op,
  ).toMatchObject({ kind: "craft", item: "c" });
});

async function swordOrder() {
  const env = setup(),
    registry = minecraftData("26.1");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const stock: Record<string, number> = { stick: 1 };
  const c = env.world.context();
  Object.assign(env.world, {
    recipe: survey.recipe.bind(survey),
    context: () => ({ ...c, stock }),
  });
  env.blocks.set(key(target), "crafting_table");
  env.agent.status.mockReturnValue({ requests: 0 } as ReturnType<
    CompanionAgent["status"]
  >);
  await env.add({ kind: "supply", item: "diamond_sword", count: 1 });
  await env.run();
  const question = env.state().messages[0];
  if (!question?.job) throw Error();
  return { ...env, stock, question };
}

it("answers material questions against the recipe without creating a packing job, wakes after delivery", async () => {
  const { question, state, agent, send, stock, room } = await swordOrder();
  expect(question.text).toContain(materialQuestion("diamond"));
  agent.consult.mockResolvedValue({
    ...answer,
    question: false,
    proposal: { kind: "supply", item: "diamond_block", count: 1 },
    decision: { ...direction, action: "insert", other: question.job },
  });
  for (const text of [
    "材料はあと何個必要ですか？",
    "原料の必要数を確認したい",
    "続けて",
    "調達の手順を見直して",
  ]) {
    await send(postRequest(text, question.id));
    await vi.waitFor(() => expect(state().messages[0]?.from).toBe("bot"));
    expect(state().messages[0]?.text).toContain("ダイヤモンドがあと2個");
    expect(state().jobs).toHaveLength(1);
  }
  stock.diamond = 1;
  room.sample();
  expect(room.ready()).toBeUndefined();
  stock.diamond = 2;
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
  try {
    room.sample();
  } finally {
    time.mockRestore();
  }
  expect(room.ready()?.id).toBe(question.job);
  expect(state().messages.find((x) => x.id === question.id)?.resolved).toBe(
    true,
  );
});

it.each([true, false])(
  "only releases a proven circular chat dependency when the product can proceed (chat=%s)",
  async (chat) => {
    const { store, state, world, agent, stock, question, send, add, run } =
      await swordOrder();
    await send({ op: "message", id: question.id, action: "retry" });
    await add({ kind: "supply", item: "diamond_block", count: 1 });
    const child = state().jobs[0];
    if (!child) throw Error();
    await send({
      op: "arrange",
      action: "insert",
      id: child.id,
      other: question.job,
    });
    await run();
    const s = state();
    const old = s.messages.find((x) => x.id === question.id);
    if (!old) throw Error();
    old.text = "test ・ " + materialQuestion("diamond_block");
    if (chat)
      s.changes.unshift({
        at: Date.now(),
        text:
          "#" +
          String(child.id) +
          " 会話・#" +
          String(question.job) +
          "へ工程を挿入 ",
      });
    store.writeRoom(s);
    const reboot = new ControlRoom(store, world, agent);
    reboot.sample();
    expect(reboot.ready()).toBeUndefined();
    if (chat)
      expect(state().jobs.find((j) => j.id === question.job)?.phase).toContain(
        "ダイヤモンドがあと2個",
      );
    stock.diamond = 2;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
    try {
      reboot.sample();
    } finally {
      clock.mockRestore();
    }
    expect(reboot.ready()?.id).toBe(chat ? question.job : undefined);
    expect(state().jobs.find((j) => j.id === child.id)).toMatchObject({
      status: "waiting",
      intent: child.intent,
    });
    expect(state().messages.find((m) => m.job === child.id)?.resolved).toBe(
      false,
    );
  },
);

it("does not turn a delivered item into approval or bypass pause", async () => {
  const { state, store, world, agent, stock, question } = await swordOrder();
  for (const approval of [null, "review"]) {
    const s = state();
    const q = s.messages.find((m) => m.id === question.id);
    if (!q) throw Error();
    q.approval = approval;
    s.mode = approval ? "auto" : "pause";
    store.writeRoom(s);
    stock.diamond_sword = 1;
    const room = new ControlRoom(store, world, agent);
    room.sample();
    expect(room.ready()).toBeUndefined();
    expect(state().messages.find((m) => m.id === question.id)?.resolved).toBe(
      false,
    );
  }
});

it.each([
  "ready",
  "legacy",
  "absent",
  "denied",
  "locked",
  "stopped",
  "unrelated",
])(
  "uses an existing distant table for a supplied recipe (%s)",
  async (mode) => {
    const { store, world, agent, state, stock, blocks } = await swordOrder();
    const table = { ...origin, x: 18 };
    blocks.delete(key(target));
    Object.assign(stock, { diamond: 5, stick: 2 });
    Object.assign(world, { craftingTables: () => [table] });
    if (mode === "ready") blocks.set(key(table), "crafting_table");
    const initialRoom = new ControlRoom(store, world, agent);
    initialRoom.sample();
    const job = initialRoom.ready();
    if (!job) throw Error("recipe not ready");
    const exec = vi.fn(async (_op: unknown) => view);
    await initialRoom.run(job, view, exec, () => true);
    const travel = {
      kind: "move_to",
      position: { x: 18.5, y: origin.y, z: origin.z + 0.5 },
    };
    if (mode === "ready") {
      expect(exec.mock.calls[0]?.[0]).toMatchObject(travel);
      return;
    }
    const saved = state();
    const order = saved.jobs[0],
      q = saved.messages.find((m) => !m.resolved && m.topic === "question");
    if (!order || !q) throw Error("expected a material question");
    expect(order.phase).toMatch(/_(log|planks) が不足/u);
    if (mode !== "absent") blocks.set(key(table), "crafting_table");
    if (mode === "denied")
      saved.zones = [
        { id: 1, dimension: "overworld", kind: "deny", a: table, b: table },
      ];
    if (mode === "locked") saved.locks = ["move_to"];
    if (mode === "stopped") store.stop();
    if (mode === "unrelated") {
      order.phase = materialQuestion("coal");
      q.text = order.title + " ・ " + order.phase;
    }
    store.writeRoom(saved);
    const resumed = new ControlRoom(store, world, agent);
    resumed.sample();
    expect(state().messages.find((m) => m.id === q.id)?.resolved).toBe(
      mode === "legacy",
    );
    const next = resumed.ready();
    if (mode !== "legacy") {
      expect(next).toBeUndefined();
      return;
    }
    if (!next) throw Error("no table selected");
    await resumed.run(next, view, exec, () => true);
    expect(exec.mock.calls.at(-1)?.[0]).toMatchObject(travel);
  },
);

it("keeps falls, water and partial steps distinct from a field surface", () => {
  const { world, blocks } = setup();
  const foot = { x: -2, y: -20, z: 5 };
  const at = { x: -1.3, y: -19.0625, z: 5.5 };
  for (const support of ["air", "water", "stone_slab"]) {
    blocks.set(key(foot), support);
    expect(standingCell(world, at)).toEqual(foot);
  }
  blocks.set(key(foot), "farmland");
  expect(standingCell(world, { ...at, y: -19.5 })).toEqual(foot);
  expect(standingCell(world, at)).toEqual({ ...foot, y: -19 });
});

it.each([
  ["farmland", 69.9375],
  ["dirt_path", 69.9375],
  ["stone", 70],
] as const)(
  "resumes the mining order across the path beside %s after eating",
  async (ground, y) => {
    const { stock, world, room, blocks } = await swordOrder();
    const c = world.context();
    const position = { x: 0.5, y, z: 0.5 };
    blocks.delete(key(target));
    blocks.set(key({ x: 1, y: 70, z: 1 }), "crafting_table");
    blocks.set(key({ x: 0, y: 69, z: 0 }), ground);
    for (const x of [1, 2, 3]) blocks.set(key({ x, y: 69, z: 0 }), "stone");
    blocks.set(key({ x: 3, y: 70, z: 0 }), "stone");
    Object.assign(world, {
      visibleFloor: () => true,
      context: () => ({
        ...c,
        position,
        health: 11,
        food: 20,
        stock: { ...stock },
      }),
    });
    Object.assign(stock, { stick: 3, iron_ingot: 3 });
    room.sample();
    expect(room.provision(view, () => false)?.op).toMatchObject({
      kind: "craft",
      item: "iron_pickaxe",
    });
    Object.assign(stock, { iron_ingot: 0, stick: 1, iron_pickaxe: 1 });
    const hand = { name: "iron_pickaxe", durability: 250 };
    const equipped = {
      ...view,
      self: { ...view.self, position, equipment: { hand } },
    } as unknown as PlayerBodyObservation;
    const next = room.provision(equipped, () => false);
    expect(next?.miningJob).toBeDefined();
    expect(next?.op).toMatchObject({
      kind: "move_to",
      position: { x: 2.5, y: 70, z: 0.5 },
    });
  },
);

it("reserves working slots for a supplied mining order even after eating", async () => {
  const { world, stock, state, room, store, agent, blocks, question, add } =
    await swordOrder();
  const chest = { ...origin, x: -2 };
  blocks.set(key(chest), "chest");
  const ore = { x: 1, y: 71, z: 0 };
  blocks.set(key(ore), "diamond_ore");
  Object.assign(world, { baseChests: () => [chest], visibleFloor: () => true });
  Object.assign(stock, { bread: 8, iron_pickaxe: 1, netherite_boots: 5 });
  room.sample();
  const s = state();
  s.storageMemory = [
    {
      dimension: "overworld",
      position: chest,
      at: Date.now(),
      stock: {},
      space: { bow: 4 },
    },
  ];
  store.writeRoom(s);
  const plan = (size: number, diamond = false, durability = 120) => {
    const v = {
      ...view,
      self: {
        ...view.self,
        position: origin,
        equipment: { hand: { name: "iron_pickaxe", durability } },
        inventory: Array.from({ length: size }, (_, i) => ({
          slot: i + 9,
          name:
            i < 5
              ? "netherite_boots"
              : i === 5
                ? "iron_pickaxe"
                : i === 6
                  ? "bread"
                  : i === 7
                    ? "stick"
                    : i === 8 && diamond
                      ? "diamond"
                      : "saddle",
          count: i === 6 ? 8 : 1,
          ...(i === 5 ? { durability } : {}),
        })),
      },
      perception: {
        ...view.perception,
        blocks: [
          { name: "diamond_ore", position: { ...ore, dimension: "overworld" } },
        ],
      },
    } as unknown as PlayerBodyObservation;
    return new ControlRoom(store, world, agent).provision(v, () => false);
  };
  expect(plan(34)?.miningJob).toBe(question.job);
  expect(plan(36)?.deposit).toEqual({ item: "netherite_boots", count: 4 });
  expect(plan(35)?.deposit).toEqual({ item: "netherite_boots", count: 3 });
  // Away from storage, the last slot and the rest of a diamond stack
  // remain useful. Filling the same slot with a saddle must stop the cut.
  blocks.delete(key(chest));
  Object.assign(world, { baseChests: () => [] });
  expect(plan(35)?.op).toEqual({ kind: "dig", position: ore });
  expect(plan(36)?.miningJob).toBeUndefined();
  stock.diamond = 1;
  expect(plan(36, true)?.op).toEqual({ kind: "dig", position: ore });
  expect(plan(36, true, 0)?.miningJob).toBeUndefined();
  delete stock.diamond;
  blocks.set(key(chest), "chest");
  Object.assign(world, { baseChests: () => [chest] });
  await add(
    { kind: "supply", item: "netherite_boots", count: 2 },
    { when: "after", id: question.job },
    1,
  );
  store.writeRoom({ ...state(), storageMemory: s.storageMemory });
  expect(plan(36)?.deposit).toEqual({ item: "netherite_boots", count: 2 });
});

it("adopts an existing diamond shortage, preserves partial gains and resumes the same sword", async () => {
  const { world, stock, question, state, room, store, agent, blocks } =
    await swordOrder();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { ...stock },
      position: { x: 0.5, y: 70, z: 0.5 },
    }),
  });
  stock.iron_pickaxe = 1;
  const ore = { x: 1, y: 71, z: 0 };
  blocks.set(key(ore), "deepslate_diamond_ore");
  const seen = {
    ...view,
    self: {
      ...view.self,
      equipment: { hand: { name: "iron_pickaxe", durability: 30 } },
    },
    perception: {
      ...view.perception,
      blocks: [
        {
          name: "deepslate_diamond_ore",
          position: { ...ore, dimension: "overworld" },
        },
      ],
    },
  } as unknown as PlayerBodyObservation;
  room.sample();
  expect(state().messages.find((m) => m.id === question.id)?.resolved).toBe(
    true,
  );
  expect(state().jobs[0]).toMatchObject({
    status: "queued",
    sourcingDiamond: true,
  });
  const active = new ControlRoom(store, world, agent);
  const choice = active.provision(seen, () => false);
  expect(choice?.miningJob).toBe(question.job);
  expect(choice?.op).toEqual({ kind: "dig", position: ore });
  if (!choice) throw Error();
  await active.supply(
    choice,
    async () => {
      blocks.delete(key(ore));
      return seen;
    },
    () => true,
  );
  expect(active.ready()).toBeUndefined();
  stock.diamond = 1;
  expect(active.ready()).toBeUndefined();
  stock.diamond = 2;
  const resumed = active.ready();
  expect(resumed?.id).toBe(question.job);
  if (!resumed) throw Error();
  expect(
    missionStep(state(), resumed, seen, world, world.context()).op?.kind,
  ).toBe("craft");
  await active.run(
    resumed,
    seen,
    async (op) => {
      expect(op).toMatchObject({ kind: "craft", item: "diamond_sword" });
      stock.diamond = 0;
      stock.diamond_sword = 1;
      return seen;
    },
    () => true,
  );
  expect(resumed.status).toBe("working");
  const verify = active.ready();
  expect(verify?.id).toBe(question.job);
  if (verify)
    await active.run(
      verify,
      seen,
      async () => seen,
      () => true,
    );
  expect(state().jobs).toHaveLength(1);
  expect(state().jobs[0]?.status).toBe("done");
});
it("supplies a new diamond order without a prompt and drops a stale dig after cancellation", async () => {
  const { add, run, world, blocks, state, room, send } = setup();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { iron_pickaxe: 1 },
      position: { x: 0.5, y: 70, z: 0.5 },
    }),
  });
  const hand = { name: "iron_pickaxe", durability: 20 };
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand } },
  } as unknown as PlayerBodyObservation;
  const face = { x: 1, y: 71, z: 0 };
  blocks.set(key(face), "stone");
  await add({ kind: "supply", item: "diamond", count: 5 });
  await run();
  const job = state().jobs[0];
  if (!job) throw Error();
  expect(job.sourcingDiamond).toBe(true);
  expect(state().messages.some((m) => m.topic === "question")).toBe(false);
  const action = room.provision(equipped, () => false);
  expect(action?.op).toEqual({ kind: "dig", position: face });
  if (!action) throw Error();
  await send({
    op: "job",
    id: job.id,
    action: "cancel",
    priority: 50,
    deadline: null,
  });
  const execute = vi.fn(async () => equipped);
  await room.supply(action, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
});
it("keeps locked diamond mining out of automatic dispatch", async () => {
  const { world, room, send, state } = await swordOrder();
  Object.assign(world, { visibleFloor: () => true });
  await send({ op: "mode", mode: "auto", locks: ["dig"] });
  room.sample();
  expect(state().jobs[0]?.status).toBe("waiting");
  expect(
    state().messages.filter((m) => !m.resolved && m.topic === "question"),
  ).toHaveLength(1);
});

it("builds the first tools for a diamond order from local wood, then uses iron", async () => {
  const { stock, world, room, blocks } = await swordOrder();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({ ...c, stock: { ...stock } }),
  });
  Object.assign(stock, { stick: 0, birch_log: 5, birch_planks: 4 });
  room.sample();
  const action = () => room.provision(view, () => false)?.op;
  expect(action()).toMatchObject({ kind: "craft", item: "stick" });
  Object.assign(stock, { stick: 4, birch_planks: 2 });
  expect(action()).toMatchObject({ kind: "craft", item: "birch_planks" });
  Object.assign(stock, { birch_log: 4, birch_planks: 6 });
  expect(action()).toMatchObject({ kind: "craft", item: "wooden_pickaxe" });
  stock.cobblestone = 3;
  expect(action()).toMatchObject({ kind: "craft", item: "stone_pickaxe" });
  stock.iron_ingot = 3;
  expect(action()).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
  blocks.delete(key(target));
  stock.birch_planks = 1;
  expect(action()).toMatchObject({ kind: "craft", item: "birch_planks" });
});
it("finishes a passage to a diamond vein and descends only on an observed landing", async () => {
  const { stock, world, room, blocks } = await swordOrder();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { ...stock },
      position: { x: 0.5, y: 70, z: 0.5 },
    }),
  });
  stock.iron_pickaxe = 1;
  const hand = { name: "iron_pickaxe", durability: 20 };
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand } },
  } as unknown as PlayerBodyObservation;
  const point = (y: number) => ({ x: 1, y, z: 0 });
  for (const y of [71, 70, 69, 68]) blocks.set(key(point(y)), "stone");
  room.sample();
  const action = () => room.provision(equipped, () => false)?.op;
  expect(action()).toEqual({ kind: "dig", position: point(71) });
  blocks.delete(key(point(71)));
  const ore = { x: 2, y: 71, z: 0 };
  blocks.set(key(ore), "diamond_ore");
  Object.assign(world, { diamondSites: () => [ore] });
  expect(action()).toEqual({ kind: "dig", position: point(70) });
  blocks.delete(key(point(70)));
  expect(action()).toEqual({ kind: "dig", position: ore });
  blocks.delete(key(ore));
  expect(action()).toEqual({ kind: "dig", position: point(69) });
  blocks.delete(key(point(69)));
  expect(action()).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 69, z: 0.5 },
  });
});

it("keeps a remote masonry receipt while a diamond request makes tools and smelts locally", async () => {
  const { stock, world, store, blocks, agent, room, state } =
    await swordOrder();
  const remote = { x: 12, y: 105, z: 0 },
    local = { x: 1, y: 70, z: 1 };
  blocks.set(key(remote), "furnace");
  blocks.set(key(local), "furnace");
  const prior = {
    ore: "cobblestone",
    position: remote,
    count: 6,
    check: 0,
    dimension: "overworld",
  };
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    ironSites: () => [remote, local],
    context: () => ({ ...c, stock: { ...stock } }),
  });
  Object.assign(stock, { stick: 0, birch_log: 5, birch_planks: 4 });
  room.sample();
  store.writeRoom({ ...state(), smelting: prior });
  const active = new ControlRoom(store, world, agent);
  blocks.set(key(origin), "water");
  blocks.set(key({ ...origin, y: 69 }), "stone");
  const wading = { ...view, self: { ...view.self, inWater: true } };
  expect(active.provision(wading, () => false)?.op).toMatchObject({
    kind: "craft",
    item: "stick",
  });
  Object.assign(stock, { raw_iron: 3, stick: 4, birch_planks: 2 });
  const fire = active.provision(view, () => false);
  expect(fire).toMatchObject({
    furnace: local,
    input: { ore: "raw_iron", count: 3 },
  });
  if (!fire) throw Error();
  const slots: ({ name: string; count: number } | null)[] = [null, null, null];
  const execute = async (op: PlayerOperation) => {
    if (op.kind === "window_transfer") {
      if (op.direction === "inventory_to_window") {
        slots[op.item === "raw_iron" ? 0 : 1] = {
          name: op.item,
          count: op.count,
        };
        stock[op.item] = 0;
      } else {
        stock[op.item] = op.count;
        slots[3] = slots[2] ?? null;
        slots[2] = null;
      }
    }
    return {
      ...view,
      window: {
        type: "minecraft:furnace",
        id: 3,
        inventoryStart: 3,
        selectedItem: null,
        slots: [...slots],
      },
    } as unknown as PlayerBodyObservation;
  };
  await active.supply(fire, execute, () => true);
  const saved = state();
  expect(saved.deferredBatch).toEqual(prior);
  expect(saved.smelting?.ore).toBe("raw_iron");
  if (!saved.smelting) throw Error();
  saved.smelting.check = 0;
  store.writeRoom(saved);
  slots.splice(0, 3, null, null, { name: "iron_ingot", count: 3 });
  const resumed = new ControlRoom(store, world, agent);
  const take = resumed.provision(view, () => false);
  if (!take) throw Error();
  await resumed.supply(take, execute, () => true);
  expect(stock.iron_ingot).toBe(3);
  expect(state().smelting).toEqual(prior);
  expect(state().deferredBatch).toBeUndefined();
  expect(resumed.provision(view, () => false)?.op).toMatchObject({
    kind: "craft",
    item: "iron_pickaxe",
  });
});

it("bridges to an exposed diamond search face without trusting an unconfirmed placement", async () => {
  const { world, room, blocks, stock, store, agent } = await swordOrder();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { ...stock },
      position: { x: 0.98, y: 70, z: 0.4 },
    }),
  });
  Object.assign(stock, { cobblestone: 9, stone_pickaxe: 1 });
  const hand = { name: "stone_pickaxe", durability: 80 };
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand } },
  } as unknown as PlayerBodyObservation;
  const water = { x: 1, y: 69, z: 0 };
  blocks.set(key(water), "water");
  blocks.set(key({ ...water, x: 2 }), "stone");
  blocks.set(key(target), "stone");
  blocks.set(key({ ...target, y: 71 }), "stone");
  room.sample();
  const plan = () => room.provision(equipped, () => false);
  const first = plan();
  expect(first?.op).toMatchObject({
    kind: "place",
    position: water,
    item: "cobblestone",
  });
  if (!first) throw Error();
  expect(plan()?.op?.kind).toBe("place");
  blocks.set(key(water), "lava");
  const execute = vi.fn(async () => equipped);
  await room.supply(first, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  expect(plan()?.miningJob).toBeUndefined();
  blocks.set(key(water), "cobblestone");
  const resumed = new ControlRoom(store, world, agent);
  expect(resumed.provision(equipped, () => false)?.op).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 70, z: 0.5 },
  });
});

it("crosses open ground to a visible diamond search face, then cuts instead of circling", async () => {
  const { world, room, blocks, stock } = await swordOrder();
  const c = world.context();
  let x = 0.98;
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { ...stock },
      position: { x, y: 70, z: 0.5 },
    }),
  });
  stock.stone_pickaxe = 1;
  const hand = { name: "stone_pickaxe", durability: 74 };
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand } },
  } as unknown as PlayerBodyObservation;
  blocks.delete(key(target));
  for (let i = -1; i <= 8; i++)
    blocks.set(key({ x: i, y: 69, z: 0 }), "granite");
  const rock = { x: 8, y: 71, z: 0 };
  blocks.set(key(rock), "stone");
  blocks.set(key({ ...rock, y: 70 }), "stone");
  room.sample();
  const plan = () => room.provision(equipped, () => false)?.op;
  blocks.set(key({ x: 4, y: 69, z: 0 }), "lava");
  expect(plan()).not.toMatchObject({ kind: "move_to", position: { x: 7.5 } });
  blocks.set(key({ x: 4, y: 69, z: 0 }), "granite");
  expect(plan()).toMatchObject({
    kind: "move_to",
    position: { x: 7.5, y: 70, z: 0.5 },
  });
  x = 7.5;
  expect(plan()).toEqual({ kind: "dig", position: rock });
});

async function junction() {
  const { world, room, blocks, stock, store, agent, send, state } =
    await swordOrder();
  const c = world.context();
  stock.stone_pickaxe = 1;
  const equipped = {
    ...view,
    self: {
      ...view.self,
      equipment: { hand: { name: "stone_pickaxe", durability: 74 } },
    },
  } as unknown as PlayerBodyObservation;
  let position = { x: -0.5, y: 16, z: 0.5 };
  const point = (x: number, z: number, y = 16) => ({ x, y, z });
  blocks.clear();
  for (const x of [-1, 0, 1]) blocks.set(key(point(x, 0, 15)), "stone");
  blocks.set(key(point(0, 1, 15)), "stone");
  const wall = point(0, 2, 17);
  blocks.set(key(wall), "stone");
  Object.assign(world, {
    visibleFloor: (p: Point) => p.z < 2 || position.z > 1,
    context: () => ({ ...c, stock: { ...stock }, position }),
  });
  room.sample();
  const plan = (stage: "selection" | "preview" = "selection") =>
    room.provision(equipped, () => false, stage);
  const walk = (p: Point) => {
    position = p;
  };
  const reload = () => {
    const other = new ControlRoom(store, world, agent);
    other.sample();
    return { other, next: () => other.provision(equipped, () => false) };
  };
  return {
    blocks,
    wall,
    point,
    plan,
    walk,
    room,
    equipped,
    world,
    reload,
    store,
    state,
    send,
  };
}

async function mineBeforeRefill(removed = true) {
  const env = await junction();
  const { point, blocks, plan, walk, room, equipped } = env;
  const face = point(0, 0, 17);
  blocks.set(key(face), "stone");
  const dig = plan();
  if (dig?.op?.kind !== "dig") throw Error("missing cut");
  await room.supply(
    dig,
    async () => {
      if (removed) blocks.delete(key(face));
      return equipped;
    },
    () => true,
  );
  // A workshop one storey above, with a tempting fresh rock wall.
  walk(point(20, 0, 42));
  blocks.set(key(point(20, 0, 41)), "stone");
  blocks.set(key(point(21, 0, 43)), "stone");
  return env;
}

it("rechecks a reloaded mine and remembers partial progress across restarts", async () => {
  const { point, walk, reload, blocks } = await mineBeforeRefill();
  const target = { kind: "move_to", position: point(-0.5, 0.5) };
  for (let i = 0; i < 2; i++) {
    walk(point(20, 0, 42));
    const { other, next } = reload();
    const trip = next();
    expect(trip?.op).toMatchObject(target);
    if (!trip) throw Error();
    await other.supply(
      trip,
      async () => {
        walk(point(1, 0, 18));
        return null;
      },
      () => true,
    );
  }
  blocks.set(key(point(2, 0, 19)), "stone");
  expect(reload().next()?.op).toEqual({
    kind: "dig",
    position: point(2, 0, 19),
  });
});

it.each(["cancel", "replace", "stopped", "lava"])(
  "does not reuse a stored mine after %s",
  async (mode) => {
    const { point, blocks, reload, send, store, state } =
      await mineBeforeRefill();
    const id = state().jobs[0]?.id;
    if (mode === "cancel")
      await send({
        op: "job",
        action: "cancel",
        id,
        priority: 50,
        deadline: null,
      });
    if (mode === "replace")
      await send({
        op: "arrange",
        action: "replace",
        id,
        intent: { kind: "supply", item: "diamond", count: 2 },
      });
    if (mode === "stopped") store.stop();
    if (mode === "lava") blocks.set(key(point(-1, 0)), "lava");
    const step = reload().next();
    expect(step?.op ?? {}).not.toMatchObject({
      kind: "move_to",
      position: point(-0.5, 0.5),
    });
    if (mode === "cancel" || mode === "replace")
      expect(state().jobs[0]).not.toHaveProperty("miningFace");
  },
);

it("uses a visited gallery once when an old save has no work face and the workshop has no exposed rock", async () => {
  const { point, blocks, walk, reload, store, state } = await junction();
  const s = state();
  s.experience = initialExperience("overworld", 1);
  s.experience.passage = {
    origin: point(-1, 0),
    dx: 1,
    dz: 0,
    walked: true,
    walkedTo: 1,
    at: 2,
  };
  store.writeRoom(s);
  walk(point(20, 0, 42));
  for (const x of [20, 21]) blocks.set(key(point(x, 0, 41)), "stone");
  const { other, next } = reload();
  const trip = next();
  expect(trip?.op).toMatchObject({
    kind: "move_to",
    position: point(0.5, 0.5),
  });
  if (!trip) throw Error();
  await other.supply(
    trip,
    async () => null,
    () => true,
  );
  expect(reload().next()?.op).toMatchObject({
    kind: "move_to",
    position: point(21.5, 0.5, 42),
  });
});

it.each(["pass", "wall", "zone", "gap"])(
  "walks past repairs without changing the site or crossing exclusions (%s)",
  async (mode) => {
    const { point, walk, blocks, store, state, reload } = await junction();
    const s = state();
    walk(point(20, 0, 42));
    const next = point(21, 0, 42);
    const tread = point(21, 0, 41);
    if (mode !== "gap") blocks.set(key(tread), "stone");
    if (mode === "wall") blocks.set(key(next), "stone");
    s.repairs = [
      {
        dimension: "overworld",
        item: "stone",
        position: point(22, 0, 41),
        evidence: "design",
        at: Date.now(),
      },
    ];
    if (mode === "zone")
      s.zones = [
        { id: 1, kind: "deny", dimension: "overworld", a: next, b: next },
      ];
    store.writeRoom(s);
    const step = reload().next();
    if (mode === "pass") {
      expect(step?.op).toMatchObject({
        kind: "move_to",
        position: point(21.5, 0.5, 42),
      });
      expect(step?.miningJob).toBe(s.jobs[0]?.id);
    } else expect(step?.miningJob).toBeUndefined();
  },
);

it.each(["lost", "blocked", "local", "unwalked", "same", "arrive"])(
  "uses a distinct gallery entrance once after exhausting a deeper return (%s)",
  async (mode) => {
    const { point, walk, blocks, store, state, reload, equipped } =
      await junction();
    const s = state();
    const job = s.jobs[0];
    if (!job) throw Error();
    const entrance = point(-1, 0);
    job.miningFace = {
      stance: mode === "same" ? entrance : point(214, 0, -54),
      route: "spent",
    };
    s.experience = initialExperience("overworld", 1);
    s.experience.passage = {
      origin: entrance,
      dx: 1,
      dz: 0,
      walked: true,
      ...(mode === "unwalked" ? {} : { walkedTo: 1 }),
      at: 2,
    };
    store.writeRoom(s);
    walk(point(20, 0, 42));
    for (const x of [20, 21]) blocks.set(key(point(x, 0, 41)), "stone");
    const local = point(21, 0, 43);
    if (mode === "blocked") blocks.set(key(entrance), "lava");
    if (mode === "local") blocks.set(key(local), "stone");
    const { other, next } = reload();
    const trip = next();
    const corridor = { kind: "move_to", position: point(21.5, 0.5, 42) };
    if (mode === "local") {
      expect(trip?.op).toEqual({ kind: "dig", position: local });
      return;
    }
    if (!["lost", "arrive"].includes(mode)) {
      expect(trip?.op).toMatchObject(corridor);
      return;
    }
    expect(trip?.op).toMatchObject({
      kind: "move_to",
      position: point(-0.5, 0.5),
    });
    if (!trip) throw Error();
    await other.supply(
      trip,
      async () => {
        if (mode === "lost") return null;
        walk(point(-0.5, 0.5));
        return equipped;
      },
      () => true,
    );
    if (mode === "lost") {
      expect(reload().next()?.op).toMatchObject(corridor);
    } else {
      const face = point(0, 0, 17);
      blocks.set(key(face), "stone");
      expect(reload().next()?.op).toMatchObject({
        kind: "dig",
        position: face,
      });
    }
  },
);

it.each(["near", "level", "above", "fresh", "spent", "blocked"])(
  "resumes from the deeper walked gallery with a workshop cut (%s)",
  async (mode) => {
    const { point, walk, blocks, store, state, reload } = await junction();
    const s = state();
    const job = s.jobs[0];
    if (!job) throw Error();
    job.miningFace = {
      stance: point(15, 0, mode === "level" ? 42 : mode === "above" ? 43 : 40),
      ...(mode === "spent" ? { route: "spent" as const } : {}),
    };
    s.experience = initialExperience("overworld", 1);
    s.experience.passage = {
      origin: point(-1, 0),
      dx: 1,
      dz: 0,
      walked: true,
      walkedTo: 1,
      at: 2,
    };
    store.writeRoom(s);
    walk(point(20, 0, 42));
    for (const x of [20, 21]) blocks.set(key(point(x, 0, 41)), "stone");
    if (mode === "fresh") blocks.set(key(point(21, 0, 43)), "stone");
    if (mode === "blocked") blocks.set(key(point(0, 0)), "lava");
    const { other, next } = reload();
    const action = next();
    if (mode === "fresh") {
      expect(action?.op).toEqual({ kind: "dig", position: point(21, 0, 43) });
      return;
    }
    const corridor = { kind: "move_to", position: point(21.5, 0.5, 42) };
    if (mode === "blocked" || mode === "spent") {
      expect(action?.op).toMatchObject(corridor);
      return;
    }
    expect(action?.op).toMatchObject({
      kind: "move_to",
      position: point(0.5, 0.5),
    });
    if (!action) throw Error();
    await other.supply(
      action,
      async () => null,
      () => true,
    );
    expect(reload().next()?.op).toMatchObject(corridor);
  },
);

it.each(["arrive", "blocked", "lost"])(
  "uses an intermediate mine after a failed direct return (%s)",
  async (mode) => {
    const { point, walk, reload, blocks, state, store, equipped } =
      await mineBeforeRefill();
    const s = state();
    const landing = point(6, 0, 27);
    blocks.set(key(point(6, 0, 26)), "stone");
    s.experience = initialExperience("overworld", 1);
    s.experience.passage = {
      origin: landing,
      dx: 1,
      dz: 0,
      walked: true,
      at: 2,
    };
    store.writeRoom(s);
    const { other, next } = reload();
    const trip = next();
    if (trip?.op?.kind !== "move_to") throw Error("expected return");
    expect(trip.op.position.y).toBe(16);
    await other.supply(
      trip,
      async () => null,
      () => true,
    );
    if (mode === "blocked") blocks.set(key(landing), "lava");
    const again = reload();
    const via = again.next();
    if (mode === "blocked") {
      expect(via?.op).toMatchObject({
        kind: "dig",
        position: point(21, 0, 43),
      });
      return;
    }
    expect(via?.op).toMatchObject({
      kind: "move_to",
      position: point(6.5, 0.5, 27),
    });
    if (!via) throw Error();
    await again.other.supply(
      via,
      async () => {
        if (mode === "lost") return null;
        walk(landing);
        return equipped;
      },
      () => true,
    );
    if (mode === "lost") {
      expect(reload().next()?.op).toMatchObject({
        kind: "dig",
        position: point(21, 0, 43),
      });
      return;
    }
    const last = reload();
    const finish = last.next();
    expect(finish?.op).toEqual(trip.op);
    if (!finish) throw Error();
    await last.other.supply(
      finish,
      async () => {
        walk(point(-0.5, 0.5));
        return equipped;
      },
      () => true,
    );
    blocks.set(key(point(0, 0)), "stone");
    expect(last.next()?.op).toEqual({ kind: "dig", position: point(0, 0) });
  },
);

it("returns from a workshop to the last confirmed diamond work face, but not twice after a failed walk", async () => {
  const { point, plan, room } = await mineBeforeRefill();
  const target = { kind: "move_to", position: point(-0.5, 0.5) };
  expect(plan("preview")?.op).toMatchObject(target);
  const trip = plan();
  expect(trip?.op).toMatchObject(target);
  if (!trip) throw Error();
  await room.supply(
    trip,
    async () => null,
    () => true,
  );
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  try {
    expect(plan()?.op).toEqual({ kind: "dig", position: point(21, 0, 43) });
  } finally {
    time.mockRestore();
  }
});

it("continues a partial descent only while it closes the remaining distance", async () => {
  const { point, plan, room, walk, blocks } = await mineBeforeRefill();
  const trip = plan();
  if (trip?.op?.kind !== "move_to") throw Error("missing first leg");
  await room.supply(
    trip,
    async () => {
      walk(point(1, 0, 18));
      return null;
    },
    () => true,
  );
  const second = plan();
  expect(second?.op).toEqual(trip.op);
  if (!second) throw Error();
  // Another interruption takes us back upstairs. Descending to the
  // same intermediate landing must not renew the route forever.
  walk(point(20, 0, 42));
  await room.supply(
    second,
    async () => {
      walk(point(1, 0, 18));
      return null;
    },
    () => true,
  );
  blocks.set(key(point(2, 0, 19)), "stone");
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  try {
    expect(plan()?.op).toEqual({ kind: "dig", position: point(2, 0, 19) });
  } finally {
    time.mockRestore();
  }
});

it("resumes cutting after returning from the workshop", async () => {
  const { point, plan, room, blocks, walk, equipped } =
    await mineBeforeRefill();
  const trip = plan();
  if (trip?.op?.kind !== "move_to") throw Error("lost work face");
  const dest = trip.op.position;
  await room.supply(
    trip,
    async () => {
      walk(dest);
      return equipped;
    },
    () => true,
  );
  blocks.set(key(point(0, 0)), "stone");
  expect(plan()?.op).toEqual({ kind: "dig", position: point(0, 0) });
});

it.each(["blocked", "unconfirmed", "visible ore"])(
  "rechecks a diamond return hint: %s",
  async (mode) => {
    const { point, plan, blocks, world } = await mineBeforeRefill(
      mode !== "unconfirmed",
    );
    if (mode === "blocked") blocks.set(key(point(-1, 0)), "lava");
    if (mode === "visible ore") {
      blocks.set(key(point(21, 0, 43)), "iron_ore");
      Object.assign(world, { ironSites: () => [point(21, 0, 43)] });
    }
    expect(plan()?.op).toEqual({ kind: "dig", position: point(21, 0, 43) });
  },
);

it("leaves a spent diamond passage through the side branch after a successful retreat", async () => {
  const { blocks, wall, point, plan, walk } = await junction();
  const first = point(0, 0, 17);
  blocks.set(key(first), "stone");
  expect(plan()?.op).toEqual({ kind: "dig", position: first });
  blocks.delete(key(first));
  const steps: string[] = [];
  for (let i = 0; i < 9; i++) {
    const next = plan();
    if (next?.op?.kind === "dig") {
      expect(next.op.position).toEqual(wall);
      expect(steps).toContain("0,16,1");
      return;
    }
    if (next?.op?.kind !== "move_to") throw Error("lost order");
    const p = next.op.position;
    steps.push(key({ x: Math.floor(p.x), y: p.y, z: Math.floor(p.z) }));
    walk(p);
  }
  throw Error("cyclic walk " + steps.join(" / "));
});

it("does not renew an exhausted diamond search by moving between the same three tiles", async () => {
  const { blocks, point, plan, walk } = await junction();
  blocks.delete(key(point(0, 1, 15)));
  for (let i = 0; i < 7; i++) {
    const action = plan();
    if (!action?.miningJob) return;
    if (action.op?.kind !== "move_to") throw Error("unexpected action");
    walk(action.op.position);
  }
  throw Error("no remaining branch");
});

it("does not consume a diamond search branch on preview or a move without arrival", async () => {
  const { plan, walk, point, blocks } = await junction();
  walk(point(0, 0));
  plan("preview");
  walk(point(-1, 0));
  const expected = { kind: "move_to", position: { x: 0.5, y: 16, z: 0.5 } };
  expect(plan()?.op).toMatchObject(expected);
  expect(plan()?.op).toMatchObject(expected);
  walk(expected.position);
  const opened = point(-1, 0, 17);
  blocks.set(key(opened), "stone");
  expect(plan()?.op).toEqual({ kind: "dig", position: opened });
});

it("keeps a hungry miner on the food route after a retreat leg and restores the order after recovery", async () => {
  const { store, state, world, agent, stock, blocks } = await swordOrder();
  const s = state();
  const anchor = { x: 0, y: 69, z: 0 };
  s.landmarks = { home: origin };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((x) => ({ ...anchor, x })),
  };
  store.writeRoom(s);
  stock.stone_pickaxe = 1;
  const context = world.context();
  let position = { x: 0.5, y: 16, z: 46.5 },
    health = 1,
    food = 0;
  const crop = { ...origin };
  const rock = { x: 1, y: 71, z: 1 };
  const w = {
    ...world,
    context: () => ({
      ...context,
      stock,
      position,
      health,
      food,
      tick: health < 12 ? 15000 : 100,
    }),
    beds: () => [
      {
        head: target,
        foot: { ...target, x: 3 },
        indoor: true,
        occupied: false,
        unsafe: false,
      },
    ],
    cropAge: () => 7,
    foodCrops: () => (position.y === 70 && blocks.has(key(crop)) ? [crop] : []),
    visibleFloor: () => true,
  };
  for (let z = 0; z <= 47; z++) blocks.set(key({ x: 0, y: 15, z }), "stone");
  blocks.set(key({ x: 0, y: 17, z: 47 }), "stone");
  const room = new ControlRoom(store, w, agent);
  const plan = () =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          equipment: { hand: { name: "stone_pickaxe", durability: 55 } },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  room.sample();
  for (const z of [46.5, 22.5]) {
    position.z = z;
    const step = plan();
    expect(step?.miningJob).toBeUndefined();
    expect(step?.op?.kind).toBe("move_to");
    if (step?.op?.kind === "move_to")
      expect(step.op.position.z).toBeLessThan(z);
  }
  position = { x: 0.5, y: 70, z: 1.5 };
  blocks.set(key(crop), "wheat");
  blocks.set(key(anchor), "farmland");
  blocks.set(key(rock), "stone");
  expect(plan()?.op).toMatchObject({ kind: "dig", position: crop });
  blocks.delete(key(crop));
  stock.wheat = 3;
  expect(plan()?.op).toMatchObject({ kind: "craft", item: "bread" });
  delete stock.wheat;
  health = 17;
  food = 20;
  expect(plan()?.miningJob).toBeDefined();
});

it("does not travel back to a furnace that failed to open and selects the next available furnace", async () => {
  const { world, stock, blocks, room } = await swordOrder();
  const first = { x: 2, y: 70, z: 1 },
    other = { x: 2, y: 70, z: -1 };
  const c = world.context();
  let position = origin;
  for (const p of [first, other]) blocks.set(key(p), "furnace");
  Object.assign(stock, { raw_iron: 3, birch_planks: 3, stone_pickaxe: 1 });
  Object.assign(world, {
    visibleFloor: () => true,
    ironSites: () => [first, other],
    context: () => ({ ...c, position, stock }),
  });
  room.sample();
  const next = () => room.provision(view, () => false);
  const attempt = next();
  expect(attempt).toMatchObject({
    furnace: first,
    op: { kind: "open_window" },
  });
  if (!attempt) throw Error();
  await room.supply(
    attempt,
    async () => null,
    () => true,
  );
  position = { x: 9, y: 70, z: 0 };
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  onTestFinished(() => {
    time.mockRestore();
  });
  expect(next()).toMatchObject({ furnace: other, op: { kind: "move_to" } });
  position = origin;
  expect(next()).toMatchObject({ furnace: other, op: { kind: "open_window" } });
});

it("keeps an inaccessible stacked batch, prepares handles and resumes without charging twice", async () => {
  const { store, agent, world, blocks, state } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const stock: Record<string, number> = { birch_planks: 2 };
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      stock,
      position: { x: 1.5, y: 70, z: -0.5 },
    }),
    recipe: survey.recipe.bind(survey),
  };
  const batch = {
    dimension: "overworld",
    position: target,
    ore: "birch_log",
    count: 4,
    check: 0,
  };
  store.writeRoom({ ...state(), smelting: batch });
  for (const y of [70, 71]) blocks.set(key({ ...target, y }), "furnace");
  blocks.set(key({ x: 1, y: 69, z: 0 }), "stone");
  blocks.set(key({ ...target, y: 69, z: 2 }), "diorite");
  const wall = { ...target, y: 71, z: 1 };
  blocks.set(key(wall), "stone");
  const room = new ControlRoom(store, w, agent),
    next = () => room.provision(view, () => false, "selection");
  const clock = vi.spyOn(Date, "now"),
    start = Date.now();
  onTestFinished(() => {
    clock.mockRestore();
  });
  clock.mockReturnValue(start);
  const ops: PlayerOperation[] = [];
  const attempt = async () => {
    const step = next();
    if (!step?.op) throw Error("missing recovery");
    let moved = false,
      taken = false;
    await room.supply(
      step,
      async (op) => {
        ops.push(op);
        if (op.kind === "craft") {
          stock.stick = 4;
          delete stock.birch_planks;
          return view;
        }
        if (op.kind === "move_to") {
          moved = true;
          return view;
        }
        if (!moved) return null;
        if (op.kind === "window_transfer") {
          taken = true;
          stock.charcoal = op.count;
        }
        const output = { name: "charcoal", count: 4 };
        return {
          ...view,
          window: {
            id: 3,
            type: "minecraft:furnace",
            inventoryStart: 3,
            selectedItem: null,
            slots: [null, null, taken ? null : output, taken ? output : null],
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
  };
  await attempt();
  expect(ops.map((o) => o.kind)).toEqual(["open_window"]);
  expect(state().smelting).toEqual(batch);
  clock.mockReturnValue(start + 1000);
  expect(next()?.op).toMatchObject({ kind: "craft", item: "stick" });
  await attempt();
  expect(state().smelting).toEqual(batch);
  // Failure backoff must survive previews. Once it expires, even three
  // identical failures must not make the next real open unreachable.
  for (const minutes of [1, 2, 3]) {
    clock.mockReturnValue(start + minutes * 60000 + 1000);
    await attempt();
    expect(ops.at(-1)?.kind).toBe("open_window");
    expect(state().smelting).toEqual(batch);
    clock.mockReturnValue(start + minutes * 60000 + 2000);
    expect(next()?.op?.kind).not.toBe("open_window");
  }
  blocks.delete(key(wall));
  clock.mockReturnValue(start + 241000);
  await attempt();
  expect(ops.map((o) => o.kind)).toEqual([
    "open_window",
    "craft",
    "open_window",
    "open_window",
    "open_window",
    "open_window",
    "move_to",
    "open_window",
    "window_transfer",
    "window_close",
  ]);
  expect(ops.at(-4)).toMatchObject({ position: { x: 2.5, y: 70, z: 2.5 } });
  expect(ops.at(-2)).toMatchObject({
    direction: "window_to_inventory",
    item: "charcoal",
    count: 4,
  });
  expect(state().smelting).toBeUndefined();
  expect(next()?.op).toMatchObject({ kind: "craft", item: "torch" });
});

it("uses a torch beside a blocked furnace as standing space without breaking it", async () => {
  const { world, stock, blocks, room } = await swordOrder();
  const furnace = { x: 2, y: 70, z: 1 },
    stand = { ...furnace, x: 3 };
  blocks.set(key(furnace), "furnace");
  blocks.set(key(stand), "torch");
  blocks.set(key({ ...stand, y: 69 }), "stone");
  Object.assign(stock, { raw_iron: 3, birch_planks: 3, stone_pickaxe: 1 });
  Object.assign(world, {
    visibleFloor: () => true,
    ironSites: () => [furnace],
  });
  room.sample();
  const step = room.provision(view, () => false);
  if (!step) throw Error();
  const ops: PlayerOperation[] = [];
  await room.supply(
    step,
    async (op) => {
      ops.push(op);
      return op.kind === "move_to" ? view : null;
    },
    () => true,
  );
  expect(ops.map((v) => v.kind)).toEqual([
    "open_window",
    "move_to",
    "open_window",
  ]);
  expect(ops[1]).toMatchObject({ position: { x: 3.5, y: 70, z: 1.5 } });
  expect(blocks.get(key(stand))).toBe("torch");
});

it.each(["stone", "air", "chest", "descent", "existing"])(
  "keeps three shared cells across fresh diamond tunnel steps (%s)",
  async (mode) => {
    const { walk, plan, blocks, point } = await junction();
    const y = mode === "descent" ? 24 : 16;
    walk(point(-1, 0, y));
    for (const h of [y - 1, y - 2]) blocks.set(key(point(0, 0, h)), "stone");
    const high = point(0, 0, y + 2);
    blocks.set(
      key(high),
      mode === "chest" ? "chest" : mode === "air" ? "air" : "stone",
    );
    if (mode !== "existing") {
      for (const h of [y + 1, y]) blocks.set(key(point(0, 0, h)), "stone");
      for (const h of [y + 1, y]) {
        const p = point(0, 0, h);
        expect(plan()?.op).toEqual({ kind: "dig", position: p });
        blocks.delete(key(p));
      }
    }
    if (mode === "stone" || mode === "descent") {
      expect(plan()?.op).toEqual({ kind: "dig", position: high });
      blocks.delete(key(high));
    }
    if (mode === "descent") {
      const p = point(0, 0, y - 1);
      expect(plan()?.op).toEqual({ kind: "dig", position: p });
      blocks.delete(key(p));
    }
    expect(plan()?.op).toMatchObject({
      kind: "move_to",
      position: point(0.5, 0.5, mode === "descent" ? y - 1 : y),
    });
  },
);

it.each([
  { light: 22, bread: 12, target: "ore" },
  { light: 24, bread: 12, target: "ore" },
  { light: 24, bread: 7, target: "ore" },
  { light: 7, bread: 12, target: "return" },
  { light: 22, bread: 2, target: "return" },
  { light: 8, bread: 4, target: "ore" },
  { light: 22, bread: 12, target: "supplies" },
])(
  "does not reverse a lit approach solely for a travel margin ($light/$bread/$target)",
  ({ light, bread, target: goal }) => {
    const { store, world, agent, blocks, state } = setup();
    const home = { ...origin, x: -42 };
    const s = state();
    s.landmarks = { home };
    s.provisionUntil = Date.now() + 1800000;
    const chest = { ...origin, x: 2 };
    if (goal === "supplies") {
      blocks.set(key(chest), "chest");
      s.storageMemory = [
        {
          position: chest,
          dimension: "overworld",
          stock: { torch: 8 },
          space: {},
          at: Date.now(),
        },
      ];
    }
    store.writeRoom(s);
    const stock = {
      stone_pickaxe: 1,
      stone_sword: 1,
      bread,
      raw_iron: 23,
      torch: light,
    };
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock }),
      baseChests: () => (goal === "supplies" ? [chest] : []),
    };
    const room = new ControlRoom(store, w, agent);
    const position = { ...origin, x: 10, dimension: "overworld" };
    const observed = {
      ...view,
      perception: {
        ...view.perception,
        blocks: [],
        nearbyDroppedItems: {
          entities: [
            {
              id: 17,
              position,
              distance: 10,
              droppedItem: { name: "raw_iron", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const step = room.provision(observed, () => false);
    if (goal === "return")
      expect(step?.op).toMatchObject({
        kind: "move_to",
        position: { x: -41.5 },
      });
    else if (goal === "supplies") {
      expect(step).toMatchObject({
        op: { kind: "open_window" },
        take: { item: "torch", count: 2 },
      });
      stock.torch = 24;
      expect(room.provision(observed, () => false)?.op).toMatchObject({
        kind: "collect_item",
        entityId: 17,
      });
    } else
      expect(step?.op).toMatchObject({ kind: "collect_item", entityId: 17 });
  },
);

it("establishes the first workshop after crafting wooden tools without a chest or bed", () => {
  const { store, world, agent, state, blocks } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const stock: Record<string, number> = {
    wooden_pickaxe: 1,
    wooden_axe: 1,
    wooden_hoe: 1,
    wooden_shovel: 1,
    wooden_sword: 1,
    oak_log: 2,
    oak_planks: 3,
    stick: 3,
  };
  const w = {
    ...world,
    block: (p: Point) => (p.y === 69 ? "grass_block" : world.block(p)),
    context: () => ({ ...world.context(), stock }),
    recipe: survey.recipe.bind(survey),
    safeApproach: () => true,
    craftingTables: () => [target],
    baseChests: () => [] as Point[],
  };
  blocks.set(key(target), "crafting_table");
  const s = state();
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false)?.op;
  };
  expect(next()).toMatchObject({ kind: "craft", item: "oak_planks" });
  stock.oak_log = 0;
  stock.oak_planks = 11;
  expect(next()).toMatchObject({ kind: "craft", item: "chest" });
  stock.oak_planks = 3;
  stock.chest = 1;
  const chest = next();
  expect(chest).toMatchObject({ kind: "place", item: "chest" });
  if (chest?.kind !== "place") throw Error();
  expect(chest.position).not.toEqual(target);
  for (const z of [-1, 0, 1])
    for (const x of [1, 2, 3])
      blocks.set(key({ ...target, x, z, y: 71 }), "stone");
  expect(next()?.kind).toBe("move_to");
  blocks.clear();
  blocks.set(key(target), "crafting_table");
  s.locks = ["place"];
  expect(next()?.kind).toBe("move_to");
  s.locks.push("move_to");
  expect(next()).toBeUndefined();
  s.locks = [];
  s.landmarks = { bed: { ...origin, z: 3 } };
  expect(next()?.kind).toBe("move_to");
  delete s.landmarks;
  stock.chest = 0;
  expect(next()?.kind).toBe("move_to");
  expect(state().landmarks?.home).toBeUndefined();
});

it("uses shears for missing bed wool and requires an actual pickup", async () => {
  const { world, add, room, state, blocks } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const stock: Record<string, number> = {
    oak_planks: 3,
    white_wool: 2,
    iron_ingot: 2,
  };
  const sheep = {
    id: 17,
    uuid: "sheep-a",
    name: "sheep",
    height: 1.4,
    age: "adult" as const,
    kept: false,
    close: true,
    value: "",
    position: target,
    fleece: { item: "white_wool", sheared: false },
  };
  const animals = [
    { ...sheep, id: 13, age: "young" as const },
    { ...sheep, id: 14, fleece: { item: "red_wool", sheared: false } },
    { ...sheep, id: 15, fleece: { item: "white_wool", sheared: true } },
    { ...sheep, id: 16, kept: true },
    sheep,
  ];
  const w = {
    ...world,
    herd: () => ({ animals, danger: false }),
    recipe: survey.recipe.bind(survey),
  };
  await add({ kind: "supply", item: "white_bed", count: 1 });
  const job = room.ready();
  if (!job) throw Error();
  const next = (v = view) =>
    missionStep(state(), job, v, w, { ...world.context(), stock });
  expect(next().op).toMatchObject({ kind: "craft", item: "shears" });
  stock.shears = 1;
  delete stock.iron_ingot;
  sheep.close = false;
  expect(next().op).toMatchObject({ kind: "move_to" });
  sheep.close = true;
  expect(next().op).toMatchObject({ kind: "equip", item: "shears" });
  const held = {
    ...view,
    self: { ...view.self, equipment: { hand: { name: "shears" } } },
  } as unknown as PlayerBodyObservation;
  expect(next(held).op?.kind).toBe("look");
  const seen = {
    ...held,
    perception: { ...held.perception, entities: [sheep] },
  } as unknown as PlayerBodyObservation;
  expect(next(seen).op).toMatchObject({
    kind: "use",
    target: { kind: "entity", entityId: 17 },
  });
  sheep.fleece.sheared = true;
  expect(next(seen).op).toBeUndefined();
  expect(next(seen).done).not.toBe(true);
  const nearbyDroppedItems = {
    entities: [{ id: 31, droppedItem: { name: "white_wool" } }],
  };
  expect(
    next({
      ...seen,
      perception: { ...seen.perception, nearbyDroppedItems },
    } as unknown as PlayerBodyObservation).op,
  ).toEqual({ kind: "collect_item", entityId: 31 });
  stock.white_wool = 3;
  blocks.set(key(target), "crafting_table");
  expect(next(seen).op).toMatchObject({ kind: "craft", item: "white_bed" });
});

it("routes wool orders to supply but leaves questions and cancellations alone", () => {
  expect(localTask("赤い羊毛を３個集めて")).toEqual({
    kind: "supply",
    item: "red_wool",
    count: 3,
  });
  expect(localTask("白い羊毛をハサミで刈って")).toMatchObject({
    item: "white_wool",
    count: 1,
  });
  expect(localTask("羊毛を集めてほしい？")).toBeUndefined();
  expect(localTask("羊毛を刈らないで")).toBeUndefined();
});

it("continues a survey return across the entrance even if the outside wall is within range", async () => {
  const { world, blocks, state, agent, store } = setup();
  const s = state();
  const chest = { x: -1, y: 70, z: 1 };
  const put = (x: number, y: number, z: number, name: string) =>
    blocks.set(key({ x, y, z }), name);
  s.landmarks = { home: { x: 0, y: 70, z: 5 } };
  for (let x = -3; x <= 3; x++)
    for (let z = -1; z <= 6; z++) {
      put(x, 69, z, "iron_block");
      if (z >= 0 && (z === 0 || z === 6 || Math.abs(x) === 3))
        for (const y of [70, 71]) put(x, y, z, "iron_block");
    }
  put(-1, 70, 1, "chest");
  put(-1, 71, 1, "hopper");
  put(0, 70, 5, "chest");
  put(0, 70, 0, "iron_door");
  put(0, 71, 0, "iron_door");
  put(-1, 71, -1, "stone_button");
  put(1, 71, 1, "stone_button");
  let position = { x: 40.5, y: 67, z: -20.5 };
  const live = { ...world, context: () => ({ ...world.context(), position }) };
  store.writeRoom(s);
  const room = new ControlRoom(store, live, agent);
  const arrive = async (
    step: Parameters<ControlRoom["supply"]>[0],
    x: number,
    z: number,
  ) => {
    await room.supply(
      step,
      async () => {
        position = { x: x + 0.5, y: 70, z: z + 0.5 };
        return view;
      },
      () => true,
    );
  };
  const step = {
    survey: chest,
    returning: true,
    phase: "return",
    op: {
      kind: "move_to" as const,
      position: { x: -0.5, y: 70, z: 1.5 },
      range: 2.8,
    },
  };
  await arrive(step, -2, -1);
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(700);
    const near = room.provision(view, () => false);
    expect(near).toMatchObject({
      workshopDoor: { cross: false },
      via: true,
      returning: true,
    });
    if (!near) throw Error();
    await arrive(near, 0, -1);
    const cross = room.provision(view, () => false);
    expect(cross).toMatchObject({
      workshopDoor: { cross: true },
      returning: true,
    });
    if (!cross) throw Error();
    await arrive(cross, 0, 1);
    expect(room.provision(view, () => false)?.workshopDoor?.cross).not.toBe(
      true,
    );
  } finally {
    vi.useRealTimers();
  }
});

it.each(["open route", "locked", "missing button", "no landing", "outside"])(
  "restarts an iron survey during a raised workshop pause (%s)",
  async (mode) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { world, blocks, state, agent, store, operator } = setup();
      const home = { x: 0, y: 70, z: 5 };
      const visited = { x: 26, y: 64, z: -8 };
      const put = (x: number, y: number, z: number, name: string) =>
        blocks.set(key({ x, y, z }), name);
      for (let x = -3; x <= 3; x++)
        for (let z = -1; z <= 6; z++) {
          put(x, 69, z, "oak_planks");
          if (z >= 0 && (z === 0 || z === 6 || Math.abs(x) === 3))
            for (const y of [70, 71]) put(x, y, z, "oak_planks");
        }
      put(0, 70, 5, "chest");
      put(0, 70, 0, "iron_door");
      put(0, 71, 0, "iron_door");
      put(-1, 71, -1, "stone_button");
      put(1, 71, 1, "stone_button");
      for (let z = -2; z >= -7; z--) put(0, 70 + z, z, "oak_planks");
      if (mode !== "no landing")
        for (let z = -8; z >= -32; z--) put(0, 63, z, "grass_block");
      const c = world.context();
      Object.assign(c.stock, {
        stone_pickaxe: 2,
        stone_sword: 1,
        bread: 8,
        torch: 12,
        stick: 8,
      });
      store.writeRoom({ ...state(), landmarks: { home } });
      const room = new ControlRoom(
        store,
        { ...world, context: () => c, safeApproach: () => true },
        agent,
      );
      const walk = (a: Parameters<ControlRoom["supply"]>[0]) =>
        room.supply(
          a,
          async (op) => {
            if (op.kind !== "move_to") throw Error("expected a walk");
            c.position = op.position;
            return view;
          },
          () => true,
        );
      const next = () => room.provision(view, () => false);
      // Establish a real visit and return on the same prospect clock.
      await walk({
        phase: "survey",
        survey: visited,
        restartFrom: home,
        returning: false,
        op: { kind: "move_to", position: visited, range: 1.5 },
      });
      await walk({
        phase: "return",
        survey: home,
        returning: true,
        op: {
          kind: "move_to",
          position: { x: 0.5, y: 70, z: 1.5 },
          range: 0.65,
        },
      });
      if (mode === "locked") {
        await room.command(
          {
            command: { op: "mode", mode: "auto", locks: ["use"] },
            request: randomUUID(),
            dimension: c.dimension,
          },
          operator,
        );
        expect(state().locks).toContain("use");
      }
      if (mode === "missing button") blocks.delete(key({ x: 1, y: 71, z: 1 }));
      if (mode === "outside") c.position = { x: 0.5, y: 70, z: -0.5 };
      expect(state().prospect).toEqual([visited]);
      vi.advanceTimersByTime(1000);
      expect(next()?.op).toBeUndefined();
      vi.advanceTimersByTime(20000);
      if (mode !== "open route" && mode !== "outside") {
        expect(next()?.op).toBeUndefined();
        return;
      }
      if (mode === "open route") {
        const exit = next();
        expect(exit).toMatchObject({
          workshopDoor: { cross: true },
          op: { kind: "move_to", position: { x: 0.5, y: 70, z: -0.5 } },
        });
        if (!exit) throw Error("missing exit");
        await walk(exit);
        expect(state().prospect).toEqual([visited]);
      }
      const fresh = next();
      expect(fresh).toMatchObject({
        restartFrom: home,
        returning: false,
        survey: { x: 0, y: 64 },
      });
      if (!fresh || !("survey" in fresh) || fresh.op?.kind !== "move_to")
        throw Error("missing survey");
      expect(fresh.op.position.z).toBeLessThan(-7);
      expect(state().prospect).toEqual([visited]);
      await walk(fresh);
      expect(state().prospect).toEqual([visited, fresh.survey]);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("approaches the controlled workshop from below, crosses and leaves without bypassing a lock", () => {
  const { world, blocks, state, agent, store } = setup();
  const s = state();
  const chest = { x: 2, y: 70, z: 5 };
  const put = (x: number, y: number, z: number, name: string) =>
    blocks.set(key({ x, y, z }), name);
  s.landmarks = { home: chest };
  for (let x = -3; x <= 3; x++)
    for (let z = -1; z <= 6; z++) {
      put(x, 69, z, "oak_planks");
      if (z >= 0 && (z === 0 || z === 6 || Math.abs(x) === 3))
        for (const y of [70, 71]) put(x, y, z, "oak_planks");
    }
  put(2, 70, 5, "chest");
  put(0, 70, 0, "iron_door");
  put(0, 71, 0, "iron_door");
  put(-1, 71, -1, "stone_button");
  put(1, 71, 1, "stone_button");
  const leg = (x: number, y: number, z: number, leave = false) =>
    workshopAccess(
      s,
      world,
      { ...world.context(), position: { x: x + 0.5, y, z: z + 0.5 } },
      leave
        ? { kind: "move_to", position: { x: 18, y: 70, z: -5 }, range: 2 }
        : { kind: "open_window", target: { kind: "block", position: chest } },
    );
  expect(leg(2, 64, 5)?.op).toMatchObject({
    kind: "move_to",
    position: { x: 0.5, y: 70, z: -0.5 },
  });
  for (let x = -2; x <= 2; x++) put(x, 69, 3, "iron_block");
  expect(leg(2, 64, 5)?.workshopDoor.cross).toBe(false);
  expect(leg(4, 70, 5)?.workshopDoor.cross).toBe(false);
  expect(leg(2, 70, -42)?.op).toMatchObject({ position: { z: -0.5 } });
  expect(
    workshopAccess(
      s,
      world,
      { ...world.context(), position: { x: 34, y: 70, z: -29 } },
      { kind: "move_to", position: { x: 2.5, y: 70, z: 5.5 }, range: 2.8 },
    )?.op,
  ).toMatchObject({ position: { z: -0.5 } });
  expect(leg(0, 70, -1)?.op).toMatchObject({ position: { z: 1.5 } });
  expect(leg(0, 70, 1)).toBeUndefined();
  expect(leg(1, 70, 3, true)?.op).toMatchObject({ position: { z: 1.5 } });
  expect(leg(0, 70, 1, true)?.op).toMatchObject({ position: { z: -0.5 } });
  const yardTable = { x: -2, y: 64, z: -8 };
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  put(-2, 64, -8, "crafting_table");
  put(-1, 63, -8, "grass_block");
  const work = (position: Point, stock: Record<string, number>) => {
    store.writeRoom(s);
    return new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock, position }),
        recipe: survey.recipe.bind(survey),
        beds: () => [],
        craftingTables: () => [yardTable],
        visibleFloor: () => true,
      },
      agent,
    ).provision(view, () => false);
  };
  const boards = { light_gray_wool: 4, oak_planks: 4 };
  const outside = { x: 0.5, y: 70, z: -0.5 };
  const go = work(outside, boards);
  expect(go?.workshopDoor).toBeUndefined();
  expect(go?.op).toMatchObject({ kind: "move_to", position: { y: 64 } });
  expect(work({ x: -0.5, y: 64, z: -7.5 }, boards)?.op).toMatchObject({
    kind: "craft",
    item: "light_gray_bed",
  });
  expect(work(outside, { light_gray_bed: 1 })?.workshopDoor?.cross).toBe(true);
  blocks.delete(key(yardTable));
  const under = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { x: 2.5, y: 64, z: 5.5 },
      stock: {
        cooked_beef: 3,
        netherite_sword: 1,
        netherite_pickaxe: 1,
        torch: 64,
      },
    }),
    baseChests: () => [chest],
  };
  s.storageMemory = [
    {
      dimension: "overworld",
      position: chest,
      at: Date.now(),
      stock: {},
      space: {},
    },
  ];
  const failedReturn = {
    kind: "move_to" as const,
    position: { x: 2.5, y: 70, z: 5.5 },
    range: 2.8,
  };
  for (let i = 0; i < 2; i++)
    recordWork(s, under, under.context(), failedReturn, false, Date.now());
  store.writeRoom(s);
  expect(
    new ControlRoom(store, under, agent).provision(view, () => false)
      ?.workshopDoor,
  ).toMatchObject({ cross: false });
  s.locks = ["use"];
  expect(leg(0, 70, -1)).toBeUndefined();
  s.locks = ["move_to"];
  expect(leg(2, 64, 5)).toBeUndefined();
  s.locks = [];
  put(1, 71, -1, "stone_button");
  expect(leg(0, 70, -1)).toBeUndefined();
  put(1, 71, -1, "air");
  put(1, 71, 1, "air");
  expect(leg(0, 70, -1)).toBeUndefined();
  const repair = (
    z: number,
    stock: Record<string, number> = { oak_button: 1 },
  ) =>
    workshopButton(
      s,
      world,
      { ...world.context(), position: { x: 0.5, y: 70, z: z + 0.5 } },
      stock,
    );
  // Workshop food may be the only way to end a shortage.
  for (const health of [20, 9]) {
    const hungry = {
      ...under,
      context: () => ({
        ...under.context(),
        food: 5,
        health,
        stock: { oak_button: 1, wooden_sword: 1, wooden_pickaxe: 1 },
      }),
    };
    store.writeRoom(s);
    expect(
      new ControlRoom(store, hungry, agent).provision(view, () => false)
        ?.workshopDoor,
    ).toMatchObject({ cross: false });
  }
  // A repair loop can cross the yard without a decision near its centre.
  for (const [x, y, z] of [
    [-16, 68, 0],
    [12, 66, -11],
  ] as const) {
    const yard = {
      ...under,
      context: () => ({
        ...under.context(),
        food: 10,
        position: { x, y, z },
        stock: { oak_button: 1 },
      }),
    };
    store.writeRoom(s);
    expect(
      new ControlRoom(store, yard, agent).provision(view, () => false)
        ?.workshopDoor,
    ).toMatchObject({ cross: false });
  }
  expect(repair(-42)).toBeUndefined();
  // Equipping a button can move it behind the spare in inventory order.
  expect(repair(1, { oak_button: 1, stone_button: 1 })?.op).toEqual(
    repair(1, { stone_button: 1, oak_button: 1 })?.op,
  );
  expect(repair(-1, {})).toBeUndefined();
  expect(repair(-1)?.op).toMatchObject({
    kind: "move_to",
    position: { z: 1.5 },
  });
  expect(repair(1)?.op).toEqual({
    kind: "place",
    item: "oak_button",
    position: { x: 1, y: 71, z: 1 },
    face: "south",
  });
  for (const lock of ["place", "use", "move_to", "equip"] as const) {
    s.locks = [lock];
    expect(repair(-1)).toBeUndefined();
    expect(repair(1)).toBeUndefined();
  }
  s.locks = [];
  for (const item of ["lever", "redstone_wire", "stone_button"]) {
    put(1, 71, 1, item);
    expect(repair(-1)).toBeUndefined();
    expect(repair(1)).toBeUndefined();
  }
  put(1, 71, 1, "air");
  put(-1, 71, -1, "air");
  expect(repair(-1)).toBeUndefined();
});

it("requests natural timber when a first bed still needs boards after making the bench", () => {
  const { world, blocks, state, agent, store } = setup();
  const s = state(),
    home = { x: -2, y: 70, z: 1 },
    log = { x: 3, y: 70, z: 0 };
  s.landmarks = { home };
  blocks.set(key(home), "chest");
  blocks.set(key({ ...log, y: 69 }), "grass_block");
  blocks.set(key(log), "oak_log");
  blocks.set(key({ ...log, y: 71 }), "oak_leaves");
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const w = {
    ...world,
    beds: () => [],
    craftingTables: () => [home],
    trees: () => [log],
    recipe: survey.recipe.bind(survey),
    context: () => ({
      ...world.context(),
      stock: {
        netherite_axe: 1,
        light_gray_wool: 4,
        birch_planks: 1,
        torch: 128,
        cooked_beef: 12,
      },
    }),
  };
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()).toMatchObject({
    bedding: true,
    op: { kind: "dig", position: log },
  });
  s.locks = ["dig"];
  expect(next()?.bedding).not.toBe(true);
  s.locks = [];
  blocks.set(key({ ...log, y: 69 }), "oak_planks");
  expect(next()?.bedding).not.toBe(true);
  blocks.set(key({ ...log, y: 69 }), "grass_block");
  s.landmarks.bed = target;
  blocks.set(key(target), "white_bed");
  expect(next()?.bedding).not.toBe(true);
});

it("finishes a fleece trip across the survey boundary even when home unloads", () => {
  const { world, store, state, agent } = setup();
  const home = { x: -103, y: 62, z: 1 },
    s = state();
  s.landmarks = { home };
  const stock: Record<string, number> = { shears: 1, white_wool: 2 };
  const sheep = {
    id: 18,
    uuid: "outside",
    name: "sheep",
    age: "adult" as const,
    height: 1.4,
    kept: false,
    close: true,
    value: "",
    position: target,
    fleece: { item: "white_wool", sheared: false },
  };
  const w = {
    ...world,
    block: (p: Point) => (p.x === home.x ? null : world.block(p)),
    beds: () => [],
    herd: () => ({ animals: [sheep], danger: false }),
    context: () => ({ ...world.context(), stock }),
  };
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()?.op).toMatchObject({ kind: "equip", item: "shears" });
  s.locks = ["use"];
  expect(next()?.bedding).not.toBe(true);
  s.locks = [];
  stock.white_wool = 3;
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { x: home.x + 0.5 },
  });
  delete stock.shears;
  delete stock.white_wool;
  expect(next()?.bedding).not.toBe(true);
});

it("funds the first shears before seeing sheep and limits the furnace exception to the deficit", () => {
  const { world, blocks, store, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const home = { x: -2, y: 70, z: 1 },
    furnace = { x: 0, y: 70, z: -2 },
    s = state();
  s.landmarks = { home };
  const stock: Record<string, number> = {
    netherite_pickaxe: 1,
    netherite_sword: 1,
    coal: 1,
    raw_iron: 5,
  };
  const w = {
    ...world,
    beds: () => [],
    ironSites: () => [furnace],
    herd: () => ({ animals: [], danger: false }),
    recipe: survey.recipe.bind(survey),
    context: () => ({
      ...world.context(),
      stock,
      position: { x: 0.5, y: 70, z: 0.5 },
    }),
  };
  blocks.set(key(home), "chest");
  blocks.set(key(furnace), "furnace");
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()).toMatchObject({
    bedding: true,
    furnace,
    input: { ore: "raw_iron", count: 2, fuel: "coal", units: 1 },
  });
  stock.iron_ingot = 1;
  expect(next()).toMatchObject({ bedding: true, input: { count: 1 } });
  for (const lock of [
    "use",
    "equip",
    "place",
    "open_window",
    "craft",
  ] as const) {
    s.locks = [lock];
    expect(next()?.bedding).not.toBe(true);
  }
  s.locks = [];
  stock.iron_ingot = 2;
  expect(next()).toMatchObject({
    bedding: true,
    op: { kind: "craft", item: "shears", count: 1 },
  });
  stock.shears = 1;
  expect(next()?.bedding).not.toBe(true);
  delete stock.shears;
  stock.white_wool = 3;
  expect(next()?.op).not.toMatchObject({ kind: "craft", item: "shears" });
  delete stock.white_wool;
  blocks.set(key(target), "white_bed");
  s.landmarks.bed = target;
  expect(next()?.bedding).not.toBe(true);
});

it("furnishes a bare iron floor for a first bed and keeps the door clear", () => {
  const { world, blocks, store, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const home = { x: -2, y: 70, z: 1 },
    s = state();
  s.landmarks = { home };
  const stock: Record<string, number> = { white_wool: 3, oak_log: 2 };
  const tables: Point[] = [];
  const w = {
    ...world,
    craftingTables: () => tables,
    recipe: survey.recipe.bind(survey),
    context: () => ({
      ...world.context(),
      position: { x: 0.5, y: 70, z: 0.5 },
      stock,
    }),
    visibleFloor: () => true,
    beds: () => [],
  };
  for (let x = -5; x < 6; x++)
    for (let z = -5; z < 6; z++) blocks.set(key({ x, y: 69, z }), "iron_block");
  blocks.set(key(home), "chest");
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()).toMatchObject({
    bedding: true,
    op: { kind: "craft", item: "oak_planks" },
  });
  stock.oak_log = 1;
  stock.oak_planks = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "crafting_table" });
  delete stock.oak_planks;
  stock.crafting_table = 1;
  const first = next()?.op;

  if (first?.kind !== "place" || first.item !== "crafting_table")
    throw Error("expected a workbench");
  const door = {
    ...first.position,
    x: first.position.x + Math.sign(first.position.x || 1),
  };
  blocks.set(key(door), "iron_door");
  const second = next()?.op;
  if (second?.kind !== "place" || second.item !== "crafting_table")
    throw Error("expected an alternate site");
  expect(second.position).not.toEqual(first.position);
  s.locks = ["place"];
  expect(next()?.bedding).not.toBe(true);
  s.locks = [];
  tables.push(second.position);
  blocks.set(key(second.position), "crafting_table");
  delete stock.crafting_table;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "oak_planks" });
  delete stock.oak_log;
  stock.oak_planks = 4;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "white_bed" });
  delete stock.white_wool;
  stock.white_bed = 1;
  const place = next();
  expect(place?.op).toMatchObject({ kind: "place", item: "white_bed" });
  expect(place?.bedHead).toBeDefined();
  expect(place?.bedHead).not.toEqual(first.position);
  expect(place?.op).not.toMatchObject({ position: first.position });
});

it("prepares one sleeping place without an order and leaves missing materials to other work", () => {
  const { world, blocks, store, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const home = { x: -2, y: 70, z: 1 };
  const s = state();
  s.landmarks = { home };
  const stock: Record<string, number> = {
    white_wool: 2,
    iron_ingot: 2,
    oak_planks: 3,
  };
  const sheep = {
    id: 17,
    uuid: "first-sheep",
    name: "sheep",
    age: "adult" as const,
    height: 1.4,
    kept: false,
    close: true,
    value: "",
    position: target,
    fleece: { item: "white_wool", sheared: false },
  };
  const w = {
    ...world,
    herd: () => ({ animals: [sheep], danger: false }),
    craftingTables: () => [origin],
    recipe: survey.recipe.bind(survey),
    context: () => ({
      ...world.context(),
      position: { x: 0.5, y: 70, z: 0.5 },
      stock,
    }),
    visibleFloor: () => true,
    beds: () => [],
  };
  for (let x = -5; x < 6; x++)
    for (let z = -5; z < 6; z++) blocks.set(key({ x, y: 69, z }), "oak_planks");
  blocks.set(key(home), "chest");
  const next = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(next()?.op).toMatchObject({ kind: "craft", item: "shears" });
  delete stock.iron_ingot;
  const alternative = next();
  expect(alternative?.bedding).not.toBe(true);
  expect(alternative?.op?.kind).toBeDefined();
  stock.shears = 1;
  expect(next()?.op).toMatchObject({ kind: "equip", item: "shears" });
  sheep.fleece.sheared = true;
  expect(next()?.bedding).not.toBe(true);
  stock.white_wool = 3;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "white_bed" });
  delete stock.white_wool;
  stock.white_bed = 1;
  const place = next();
  expect(place?.op).toMatchObject({ kind: "place", item: "white_bed" });
  const head = place?.bedHead;
  if (!head) throw Error();
  blocks.set(key(head), "oak_door");
  expect(next()?.bedHead).not.toEqual(head);
  blocks.delete(key(head));
  s.locks = ["place"];
  expect(next()?.bedding).not.toBe(true);
  s.locks = [];
  const existing = {
    head,
    foot: target,
    occupied: false,
    unsafe: false,
    indoor: true,
  };
  Object.assign(w, { beds: () => [existing] });
  expect(next()?.bedding).not.toBe(true);
  delete stock.white_bed;
  stock.white_wool = 3;
  expect(next()?.bedding).not.toBe(true);
});

it("uses a nearby trunk during a stalled return without dropping the repair or ignoring a lock", async () => {
  const { world, blocks, agent, store, state } = setup();
  const home = { x: 0, y: 76, z: 0 },
    p = { x: 3, y: 70, z: 0 },
    hole = { x: 6, y: 74, z: 1 };
  const s = state(),
    now = Date.now();
  s.landmarks = { home };
  s.repairs = [
    {
      item: "dirt",
      at: now,
      dimension: "overworld",
      position: hole,
      evidence: "design",
    },
  ];
  s.experience = {
    ...initialExperience("overworld", now),
    alarm: "日中の待機超過",
    repeats: 12,
    idle: now - 80000,
  };
  s.storageMemory = [
    { position: home, dimension: "overworld", at: now, stock: {}, space: {} },
  ];
  blocks.set(key(home), "chest");
  for (let x = 5; x <= 7; x++)
    for (let y = 73; y <= 75; y++)
      for (let z = 0; z <= 2; z++)
        if (key({ x, y, z }) !== key(hole))
          blocks.set(key({ x, y, z }), "dirt");
  blocks.set(key({ ...p, y: 69 }), "grass_block");
  blocks.set(key(p), "oak_log");
  blocks.set(key({ ...p, y: 71 }), "oak_leaves");
  const w = {
    ...world,
    baseChests: () => [home],
    trees: () => [p],
    context: () => ({
      ...world.context(),
      position: { x: 0.5, y: 70, z: 0.5 },
      stock: {
        dirt: 1,
        cooked_beef: 2,
        torch: 118,
        netherite_pickaxe: 1,
        netherite_sword: 1,
        netherite_axe: 1,
      },
    }),
  };
  for (let i = 0; i < 2; i++)
    recordWork(
      s,
      w,
      w.context(),
      { kind: "move_to", position: { x: 0.5, y: 76, z: 0.5 }, range: 2.8 },
      false,
      now,
    );
  const plan = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(plan()?.op).toEqual({ kind: "dig", position: p });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(1);
  const active = new ControlRoom(store, w, agent);
  await active.supply(
    {
      phase: "帰還",
      returning: true,
      survey: home,
      op: { kind: "move_to", position: { x: 0.5, y: 76, z: 0.5 }, range: 2.8 },
    },
    async () => null,
    () => true,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 501);
  try {
    expect(active.provisionDue).toBe(true);
    expect(active.provision(view, () => false)?.op).toEqual({
      kind: "dig",
      position: p,
    });
  } finally {
    clock.mockRestore();
  }
  s.locks = ["dig"];
  expect(plan()?.timber).toBeUndefined();
  s.locks = [];
  s.repairs = [];
  expect(plan()?.op).toEqual({ kind: "dig", position: p });
  // A stocked workshop can be surrounded by a cleared area.
  p.x = 104;
  for (const [y, item] of [
    [69, "grass_block"],
    [70, "oak_log"],
    [71, "oak_leaves"],
  ] as const)
    blocks.set(key({ ...p, y }), item);
  expect(plan()?.timber).toEqual(p);
  p.x = 204;
  for (const [y, item] of [
    [69, "grass_block"],
    [70, "oak_log"],
    [71, "oak_leaves"],
  ] as const)
    blocks.set(key({ ...p, y }), item);
  expect(plan()?.timber).toBeUndefined();
  p.x = 3;
  s.repairs = [
    {
      item: "dirt",
      at: now,
      dimension: "overworld",
      position: { x: 1, y: 70, z: 1 },
      evidence: "design",
    },
  ];
  blocks.set(key({ x: 1, y: 69, z: 1 }), "dirt");
  expect(plan()?.op?.kind).toBe("place");
});

it("distinguishes a recorded trunk from the actual protected or repaired cell before digging", async () => {
  for (const kind of ["nearby", "reserved", "repair", "changed"]) {
    const { world, blocks, agent, store, state } = setup(),
      s = state();
    const root = { ...origin, x: 2 };
    blocks.set(key({ ...root, y: 69 }), "grass_block");
    blocks.set(key(root), "oak_log");
    blocks.set(key({ ...root, y: 71 }), "oak_leaves");
    const tree = timberStep(
      { ...world, trees: () => [root] },
      world.context(),
      "tree",
      () => true,
    );
    if (tree?.op?.kind !== "dig") throw Error("missing trunk");
    s.repairs = [
      {
        item: "dirt",
        at: Date.now(),
        dimension: "overworld",
        position: kind === "repair" ? root : { ...root, y: 72 },
        evidence: "design",
      },
    ];
    if (kind === "reserved")
      s.zones = [
        { a: root, b: root, dimension: "overworld", kind: "protect", id: 1 },
      ];
    if (kind === "changed") blocks.set(key(root), "oak_planks");
    store.writeRoom(s);
    const room = new ControlRoom(store, world, agent);
    let cut = false;
    await room.supply(
      tree,
      async (op, _p, _e, check) => {
        if (op.kind === "dig" && check?.()) {
          cut = true;
          blocks.delete(key(root));
        }
        return view;
      },
      () => true,
    );
    expect(cut, kind).toBe(kind === "nearby");
    expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(1);
  }
});
function restockedHome(
  mode: "return" | "stale" | "fresh" | "stocked" | "far" | "known",
) {
  const { store, world, agent, blocks, state } = setup();
  const near = { ...origin, x: mode === "far" ? 20 : 3 };
  const mate = { ...near, z: 1 };
  const other = { ...origin, x: -3, z: 1 };
  const boxes = mode === "known" ? [mate, near, other] : [mate, near];
  for (const p of boxes) blocks.set(key(p), "chest");
  const s = state();
  s.landmarks = { home: origin };
  const at = Date.now() - (mode === "fresh" ? 1000 : 30 * 60_000);
  const dimension = "overworld";
  s.storageMemory = [
    { position: mate, mate: near, dimension, at, stock: {}, space: {} },
  ];
  if (mode === "known")
    s.storageMemory.push({
      position: other,
      dimension,
      at: Date.now(),
      stock: { bread: 12 },
      space: {},
    });
  store.writeRoom(s);
  let position = mode === "return" ? { ...origin, y: 65, x: -3 } : origin;
  const stock: Record<string, number> =
    mode === "stocked"
      ? {
          bread: 4,
          torch: 24,
          shield: 1,
          iron_sword: 1,
          iron_pickaxe: 1,
          iron_axe: 1,
          iron_shovel: 1,
          iron_hoe: 1,
          iron_helmet: 1,
          iron_chestplate: 1,
          iron_leggings: 1,
          iron_boots: 1,
        }
      : { wooden_sword: 1, wooden_pickaxe: 1 };
  const room = () =>
    new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          ...(mode === "return" ? { health: 11, food: 17 } : {}),
          stock: { ...stock },
        }),
        baseChests: () => (mode === "stale" || mode === "return" ? [] : boxes),
        chestMate: (p) =>
          key(p) === key(near) ? mate : key(p) === key(mate) ? near : undefined,
      },
      agent,
    );
  return {
    room,
    near,
    mate,
    other,
    stock,
    state,
    at,
    switchSide: () => {
      position = { ...origin, z: 1 };
    },
  };
}

it.each([0, 12])(
  "refreshes an old double chest once and takes only the bread deficit (%i available)",
  async (initial) => {
    const f = restockedHome("stale");
    const room = f.room();
    const first = room.provision(view, () => false);
    expect(first).toMatchObject({
      op: { kind: "open_window", target: { kind: "block", position: f.near } },
      storage: { position: f.near },
    });
    if (!first) throw Error();
    let bread = initial;
    const operations: string[] = [];
    const execute: Parameters<ControlRoom["supply"]>[1] = async (op) => {
      operations.push(op.kind);
      if (op.kind === "window_close") return view;
      if (op.kind === "window_transfer") {
        expect(op).toMatchObject({
          direction: "window_to_inventory",
          item: "bread",
          count: 4,
        });
        bread -= op.count;
        f.stock.bread = (f.stock.bread ?? 0) + op.count;
      }
      return {
        ...view,
        window: {
          id: 1,
          type: "minecraft:generic_9x6",
          inventoryStart: 54,
          inventoryEnd: 90,
          selectedItem: null,
          slots: Array.from({ length: 90 }, (_, i) =>
            i === 53 && bread ? { name: "bread", count: bread } : null,
          ),
        },
      } as unknown as PlayerBodyObservation;
    };
    await room.supply(first, execute, () => true);
    expect(operations).toEqual(["open_window", "window_close"]);
    const memory = f.state().storageMemory;
    expect(memory).toHaveLength(1);
    expect(memory?.[0]?.at).toBeGreaterThan(f.at);
    expect(memory?.[0]).toMatchObject({
      position: f.near,
      mate: f.mate,
      stock: initial ? { bread: initial } : {},
    });
    f.switchSide();
    const reloaded = f.room();
    const next = reloaded.provision(view, () => false);
    if (initial) {
      expect(next).toMatchObject({
        storage: { position: f.mate },
        take: { item: "bread", count: 4 },
      });
      if (!next) throw Error();
      await reloaded.supply(next, execute, () => true);
      expect(f.stock.bread).toBe(4);
      expect(f.state().storageMemory?.[0]?.stock.bread).toBe(8);
    } else expect(next && "storage" in next).toBeFalsy();
    const again = f.room().provision(view, () => false);
    expect(again && "storage" in again).toBeFalsy();
  },
);

it.each(["fresh", "stocked", "far", "known"] as const)(
  "avoids a blind resupply check when the home chest is %s or another source is known",
  (mode) => {
    const f = restockedHome(mode);
    const step = f.room().provision(view, () => false);
    if (mode === "known")
      expect(step).toMatchObject({
        storage: { position: f.other },
        take: { item: "bread", count: 4 },
      });
    else expect(step && "storage" in step).toBeFalsy();
  },
);

it("checks a nearby empty supply box after a failed climb back to a damaged workshop", async () => {
  const f = restockedHome("return");
  const room = f.room();
  await room.supply(
    {
      phase: "return",
      returning: true,
      survey: origin,
      op: {
        kind: "move_to",
        position: { ...origin, x: 0.5, z: 0.5 },
        range: 2.8,
      },
    },
    async () => null,
    () => true,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 501);
  try {
    expect(room.provisionDue).toBe(true);
    expect(room.provision(view, () => false)).toMatchObject({
      storage: { position: f.near },
      op: { kind: "move_to" },
    });
  } finally {
    clock.mockRestore();
  }
});

function nursery(variant: string) {
  const { world, store, agent, blocks } = setup();
  const dimension = "overworld";
  const root = { ...origin, x: 2 };
  const soil = { ...root, y: 69 };
  const stock = {
    birch_log: 4,
    bread: 8,
    stone_axe: 1,
    birch_sapling: variant === "missing" ? 0 : 2,
    oak_sapling: 2,
  };
  blocks.set(key(soil), "dirt");
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const position = { ...origin };
  const w = {
    ...world,
    context: () => ({ ...world.context(), position, stock: { ...stock } }),
    recipe: survey.recipe.bind(survey),
  };
  if (variant === "protected")
    store.writeRoom(
      roomSchema.parse({
        zones: [{ id: 1, dimension, kind: "protect", a: root, b: root }],
      }),
    );
  if (variant === "path") blocks.set(key({ ...soil, x: 1 }), "dirt_path");
  if (variant === "roof") blocks.set(key({ ...root, y: 76 }), "stone");
  if (variant === "chest") blocks.set(key({ ...root, z: 1 }), "chest");
  if (variant === "grown") blocks.set(key(root), "birch_log");
  if (variant === "occupied") blocks.set(key(root), "birch_sapling");
  const room = new ControlRoom(store, w, agent);
  room.rememberCut(
    dimension,
    root,
    variant === "dark" ? "dark_oak_log" : "birch_log",
  );
  const resume = () => new ControlRoom(store, w, agent);
  return { room, root, stock, blocks, resume, store, position };
}

it.each([
  "protected",
  "path",
  "roof",
  "chest",
  "grown",
  "occupied",
  "missing",
  "dark",
])("continues making planks when planting is unsuitable (%s)", (variant) => {
  const { room } = nursery(variant);
  expect(room.provision(view, () => false)?.op).toMatchObject({
    kind: "craft",
    item: "birch_planks",
  });
});

it("remembers the species across restarts and takes a late local drop before planting once", async () => {
  const { root, stock, blocks, resume, store } = nursery("missing");
  const room = resume();
  const drops = {
    ...view,
    perception: {
      ...view.perception,
      nearbyDroppedItems: {
        entities: ["oak_sapling", "birch_sapling"].map((name, id) => ({
          id: id + 1,
          distance: 2,
          position: { ...root, dimension: "overworld" },
          droppedItem: { name, count: 1 },
        })),
      },
    },
  } as unknown as PlayerBodyObservation;
  const take = room.provision(drops, () => false);
  expect(take?.op).toEqual({ kind: "collect_item", entityId: 2 });
  if (!take) throw Error();
  await room.supply(
    take,
    async () => {
      stock.birch_sapling = 2;
      return view;
    },
    () => true,
  );
  const plant = room.provision(view, () => false);
  expect(plant?.op).toMatchObject({
    kind: "place",
    item: "birch_sapling",
    position: root,
    face: "up",
  });
  if (!plant) throw Error();
  await room.supply(
    plant,
    async (_op, _phase, _expected, guard) => {
      expect(guard?.()).toBe(true);
      blocks.set(key(root), "birch_sapling");
      stock.birch_sapling--;
      return view;
    },
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).stumps).toEqual([]);
  blocks.delete(key(root));
  expect(resume().provision(view, () => false)?.op?.kind).toBe("craft");
});

it("checks the site at dispatch and yields to work after a failed placement", async () => {
  const { room, blocks, root, resume } = nursery("held");
  const next = () => room.provision(view, () => false);
  const plant = next();
  if (!plant) throw Error();
  expect(plant.op?.kind).toBe("place");
  blocks.set(key(root), "stone");
  const reject = vi.fn(async () => null);
  await room.supply(plant, reject, () => true);
  expect(reject).not.toHaveBeenCalled();
  blocks.delete(key(root));
  await room.supply(plant, reject, () => true);
  expect(reject).toHaveBeenCalledTimes(1);
  expect(resume().provision(view, () => false)?.op?.kind).toBe("craft");
});

it("steps off a harvested spot only once, even after a reconnect", async () => {
  const { room, root, position, blocks, resume } = nursery("held");
  Object.assign(position, { x: root.x + 0.5, z: root.z + 0.5 });
  blocks.set(key({ ...root, x: root.x - 1, y: root.y - 1 }), "dirt");
  const step = room.provision(view, () => false);
  expect(step?.op).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 70, z: 0.5 },
  });
  if (!step) throw Error();
  await room.supply(
    step,
    async () => null,
    () => true,
  );
  expect(resume().provision(view, () => false)?.op?.kind).toBe("craft");
  position.x--;
  expect(resume().provision(view, () => false)?.op?.kind).toBe("place");
});

it("uses the side of the missed log for the one planting step without retrying pickup", async () => {
  const { room, root, position, blocks } = nursery("held");
  const upper = { ...root, y: root.y + 3 };
  const dimension = "overworld";
  blocks.set(key(upper), "birch_log");
  for (const dx of [-1, 1])
    blocks.set(key({ ...root, x: root.x + dx, y: root.y - 1 }), "grass_block");
  const cut = {
    dimension,
    root,
    log: "birch_log",
    logs: [upper],
    stump: false,
    scaffold: [],
  };
  await room.supply(
    {
      phase: "伐採",
      harvest: cut,
      expectedBlock: cut.log,
      op: { kind: "dig", position: upper },
    },
    async () => {
      blocks.delete(key(upper));
      return view;
    },
    () => true,
  );
  const observed = {
    ...view,
    perception: {
      ...view.perception,
      nearbyDroppedItems: {
        entities: [
          {
            id: 17,
            distance: 3,
            position: { ...root, dimension, x: 3.8, z: 0.5 },
            droppedItem: { name: "birch_log", count: 1 },
          },
        ],
      },
    },
  } as unknown as PlayerBodyObservation;
  const next = () => room.provision(observed, () => false);
  const pickup = next();
  expect(pickup?.op).toEqual({ kind: "collect_item", entityId: 17 });
  if (!pickup) throw Error();
  await room.supply(
    pickup,
    async () => null,
    () => true,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 800);
  onTestFinished(() => {
    clock.mockRestore();
  });
  Object.assign(position, { x: 2.5, z: 0.5 });
  const step = next();
  expect(step?.op).toMatchObject({
    kind: "move_to",
    position: { x: 3.5, y: 70, z: 0.5 },
  });
  if (!step) throw Error();
  const move = vi.fn(async () => view);
  await room.supply(step, move, () => true);
  expect(move).toHaveBeenCalledTimes(1);
});
