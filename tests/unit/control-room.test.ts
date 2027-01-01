import { localTask } from "../../src/control/dialogue.js";
import { questionHealth } from "../../src/control/question-health.js";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { it, expect, vi, onTestFinished } from "vitest";
import { availableStock } from "../../src/control/provision.js";
import { ControlRoom } from "../../src/control/room.js";
import { key } from "../../src/minecraft/survey.js";
import { DashboardHttpServer } from "../../src/dashboard/http-server.js";
import { loadConfig } from "../../src/config/load-config.js";
import { roomSchema } from "../../src/control/model.js";
import {
  estimate,
  materialQuestion,
  order,
  step as missionStep,
} from "../../src/control/planning.js";
import {
  origin,
  target,
  view,
  setup,
  postRequest,
  fieldRequest,
  answer,
  direction,
} from "./control-room-fixture.js";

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

it.each(["east", "north", "ceiling", "denied", "water", "none"])(
  "vacates the build cell before placing (%s)",
  async (mode) => {
    const { send, add, state, blocks, world } = setup();
    await send({
      op: "save",
      design: {
        ...design,
        cells: [{ ...origin, item: "dirt", stage: "base" }],
      },
    });
    await add({ kind: "build", version: 1 });
    const east = { ...origin, x: 1 },
      north = { ...origin, z: -1 };
    if (mode !== "none") blocks.set(key({ ...north, y: 69 }), "stone");
    if (mode !== "north" && mode !== "none")
      blocks.set(key({ ...east, y: 69 }), mode === "water" ? "water" : "stone");
    if (mode === "ceiling") blocks.set(key({ ...east, y: 71 }), "stone");
    if (mode === "denied")
      await send({ op: "zone", zone: { kind: "deny", a: east, b: east } });
    const room = state(),
      job = room.jobs[0];
    if (!job) throw Error();
    const decision = missionStep(room, job, view, world, world.context());
    if (mode === "none") {
      expect(decision.op).toBeUndefined();
      return;
    }
    const at = mode === "east" ? east : north;
    expect(decision.op).toMatchObject({
      kind: "move_to",
      position: { x: at.x + 0.5, z: at.z + 0.5 },
    });
    expect(
      missionStep(room, job, view, world, { ...world.context(), position: at })
        .op,
    ).toMatchObject({ kind: "place", position: origin });
  },
);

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
