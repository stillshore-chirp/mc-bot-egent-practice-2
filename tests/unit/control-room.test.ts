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
import { order } from "../../src/control/planning.js";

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
    consult: vi.fn(),
    status: vi.fn(),
  } as unknown as CompanionAgent;
  const room = new ControlRoom(store, world, agent);
  const operator = {
    interrupted: vi.fn(),
    stop: async () => store.stop().stopped,
    resume: async () => false,
    stopped: () => store.snapshot().stopped,
  };
  const send = (command: unknown, request = randomUUID()) =>
    room.command({ command, request }, operator);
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
