import { randomUUID } from "node:crypto";
import { it, expect, afterEach, vi } from "vitest";
import { CompanionStore } from "../../src/player/store.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import type { CompanionAgent } from "../../src/player/agent.js";
import { DashboardHttpServer } from "../../src/dashboard/http-server.js";
import { loadConfig } from "../../src/config/load-config.js";
import { roomSchema } from "../../src/control/model.js";
import { estimate, order } from "../../src/control/planning.js";

const origin = { x: 0, y: 70, z: 0 },
  target = { ...origin, x: 2 };
const view = {
  dimension: "overworld",
  perception: { placementCandidates: [] },
  self: { equipment: {}, inventory: [] },
} as unknown as PlayerBodyObservation;
const stores: CompanionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
function setup() {
  const store = CompanionStore.open(":memory:");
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
    dispatch = vi.fn(async (data: unknown) => {
      await room.command(data, operator);
    });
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
