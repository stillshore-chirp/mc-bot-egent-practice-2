import type { PlayerBody } from "../../src/minecraft/player-body.js";
import {
  recoverWork,
  startWork,
  recordWork,
  nextWork,
  onwardHeading,
  workSchema,
} from "../../src/player/fieldwork.js";
import { ControlRoom } from "../../src/control/room.js";
import type { CompanionAgent } from "../../src/player/agent.js";
import { InferenceBlocked } from "../../src/player/inference-budget.js";

import { describe, expect, it, vi } from "vitest";

import { CompanionRuntime } from "../../src/player/runtime.js";
import { CompanionStore } from "../../src/player/store.js";

import {
  runtimes,
  stores,
  freshStore,
  makeObservation,
  chestWindow,
  equipmentChestBlock,
  foodItem,
  droppedItemEntity,
  makeNearbyDroppedItems,
  hostileEntity,
  makeNearbyHostiles,
  makeDecision,
  emptyDecision,
  interleavedReplyDecision,
  deferred,
  eventually,
  FakeAgent,
  FakeBody,
  createRuntime,
} from "./runtime-fixture.js";
function treeAt(y: number, z: number, ...columns: number[]) {
  return ({ x, y: level, z: at }: { x: number; y: number; z: number }) =>
    at !== z || !columns.includes(x)
      ? "air"
      : level === y - 1
        ? "dirt"
        : level === y
          ? "oak_log"
          : level === y + 1
            ? "oak_leaves"
            : "air";
}
describe("persistent fieldwork", () => {
  const ground = () => ({ cell: () => null, targets: () => [] });
  it("notifies the room once after the last cut and keeps collecting the logs", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const root = { x: 2, y: 64, z: 0 };
    let base = root.y;
    const map = {
      cell: ({ x, y, z }: typeof root) =>
        x !== root.x || z !== root.z
          ? "air"
          : y === 63
            ? "dirt"
            : y === 66
              ? "birch_leaves"
              : y >= base && y < 66
                ? "birch_log"
                : "air",
      targets: () => [{ position: root, name: "birch_log" }],
    };
    const body = Object.assign(new FakeBody(store), { worksite: () => map });
    body.executeHandler = async (op) => {
      const before = body.observation;
      if (op.kind === "dig") {
        base = op.position.y + 1;
        if (base === 66)
          body.observation = makeObservation({
            entities: [droppedItemEntity(8, 2, "birch_log", 2)],
          });
      }
      return body.result(
        op,
        String(body.executed.length),
        "successful",
        body.observation,
        before,
      );
    };
    const room = new ControlRoom(
      store,
      {
        block: map.cell,
        recipe: () => undefined,
        context: () => ({
          dimension: "overworld",
          position: body.observation.self.position,
          stock: {},
          day: 1,
          tick: 1000,
          away: true,
          health: 20,
          food: 20,
          rain: false,
        }),
      },
      {
        consult: vi.fn(),
        status: () => ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
      },
    );
    const remember = vi.fn();
    room.rememberCut = remember;
    store.saveWork(startWork("timber", body.observation, true));
    const runtime = new CompanionRuntime({
      ownerUsername: "Builder",
      store,
      body,
      room,
      agent: new FakeAgent([]),
      say: async () => undefined,
    });
    runtimes.push(runtime);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(body.executed[0]).toEqual({ kind: "dig", position: root });
    expect(remember).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(remember).toHaveBeenCalledWith("overworld", root, "birch_log");
    expect(store.work()?.harvest?.logs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(body.executed[2]).toEqual({ kind: "collect_item", entityId: 8 });
    expect(remember).toHaveBeenCalledTimes(1);
  });
  it("continues work under a sustained threat when no defense can run, and honors stop", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), { worksite: ground });
    const mob = { ...hostileEntity(13, 9), name: "witch" };
    body.observation = makeObservation({
      health: 8,
      entities: [mob],
      nearbyHostiles: makeNearbyHostiles([mob]),
    });
    const runtime = createRuntime(store, body, new FakeAgent([]));
    await runtime.receiveChat("Builder", "木材を集めて");
    expect(body.executed[0]?.kind).toBe("move_to");
    expect(store.work()?.activity).toBe("timber");
    await vi.advanceTimersByTimeAsync(700);
    expect(body.executed.length).toBeGreaterThan(1);
    await runtime.stop("Builder");
    const count = body.executed.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(body.executed).toHaveLength(count);
  });
  it("keeps working through conversation and rechecks inventory after a durable stop", async () => {
    vi.useFakeTimers();
    const { store, path } = freshStore();
    const body = Object.assign(new FakeBody(store), { worksite: ground });
    const agent = new FakeAgent([
      interleavedReplyDecision("了解", "answer_only"),
    ]);
    const runtime = createRuntime(store, body, agent);
    await runtime.receiveChat("Guest", "木材を集めて");
    expect(store.work()).toBeNull();
    await runtime.receiveChat("Builder", "木材を集めて");
    expect(body.executed[0]?.kind).toBe("move_to");
    await runtime.receiveChat("Builder", "進み具合は？");
    expect(agent.inputs[0]?.work?.activity).toBe("timber");
    await vi.advanceTimersByTimeAsync(300);
    expect(body.executed.length).toBeGreaterThan(1);
    await runtime.stop("Builder");
    await runtime.shutdown();
    const db = CompanionStore.open(path);
    stores.push(db);
    const other = Object.assign(new FakeBody(db), { worksite: ground });
    other.observation = makeObservation({
      inventory: [foodItem("birch_log", 9, 4)],
    });
    const resumed = createRuntime(db, other, agent);
    await resumed.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(other.executed).toHaveLength(0);
    expect(db.snapshot().stopped).toBe(true);
    await resumed.receiveChat("Builder", "再開");
    expect(db.work()?.status).toBe("complete");
    expect(other.executed).toHaveLength(0);
    expect(agent.inputs).toHaveLength(1);
  });
  it("chooses a first project without a paid request and responds to local status queries", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), {
      worksite: () => ({
        cell: () => null,
        targets: (kind: string) => [
          { name: kind, position: { x: 2, y: 64, z: 1 } },
        ],
      }),
    });
    const agent = new FakeAgent([]);
    const say = vi.fn(async () => undefined);
    const runtime = createRuntime(store, body, agent, say);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(store.work()).toMatchObject({
      activity: "camp",
      owner: false,
      status: "active",
    });
    await runtime.receiveChat("Builder", "作業状況");
    expect(say).toHaveBeenCalledWith(expect.stringContaining("進行中"));
    expect(agent.inputs).toHaveLength(0);
  });

  it("keeps the original quantity on a repeated order and sees pickups between actions", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), { worksite: ground });
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    await runtime.receiveChat("Builder", "木材を集めて");
    body.observation = makeObservation({
      inventory: [foodItem("oak_log", 9, 3)],
    });
    await runtime.receiveChat("Builder", "木材を集めて");
    expect(body.executed).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(store.work()).toMatchObject({ targetLogs: 4, changes: 1 });
    body.observation = makeObservation({
      inventory: [foodItem("oak_log", 9, 4)],
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(store.work()?.status).toBe("complete");
    expect(agent.inputs).toHaveLength(0);
  });

  it("approaches a fallen stack when tracking its pickup failed", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), { worksite: ground });
    body.observation = makeObservation({
      nearbyDroppedItems: makeNearbyDroppedItems([droppedItemEntity(31, 3)]),
    });
    body.executeHandler = async (op) =>
      body.result(op, "fake", "failed", body.observation);
    const runtime = createRuntime(store, body, new FakeAgent([]));
    await runtime.receiveChat("Builder", "原木を集めて");
    await vi.advanceTimersByTimeAsync(1250);
    expect(body.executed).toMatchObject([
      { kind: "collect_item", entityId: 31 },
      { kind: "move_to", position: { x: 3.5 } },
    ]);
  });

  it("bounds re-plans across restarts and still dispatches authorized room work after no progress", async () => {
    vi.useFakeTimers();
    const { store } = freshStore(),
      body = Object.assign(new FakeBody(store), { worksite: ground });
    const w = startWork("explore", body.observation, false);
    for (const n of [1, 2]) {
      w.status = "blocked";
      expect(recoverWork(w, body.observation)).toBe(true);
      expect(w.direction).toBe(n);
    }
    w.status = "blocked";
    store.saveWork(w);
    expect(recoverWork(workSchema.parse(store.work()), body.observation)).toBe(
      false,
    );
    const agent = new FakeAgent([
      async () => {
        throw new InferenceBlocked("no_progress");
      },
    ]);
    const room = new ControlRoom(
      store,
      {
        block: () => "air",
        recipe: () => undefined,
        context: () => ({
          dimension: "overworld",
          position: body.observation.self.position,
          stock: {},
          day: 1,
          tick: 10,
          away: true,
          health: 20,
          food: 20,
          rain: false,
        }),
      },
      {
        consult: vi.fn<CompanionAgent["consult"]>(),
        status: () => ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
      },
    );
    const runtime = new CompanionRuntime({
      ownerUsername: "Builder",
      store,
      body,
      room,
      agent,
      say: async () => undefined,
    });
    runtimes.push(runtime);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(agent.inputs).toHaveLength(1);
    await runtime.receiveChat("Visitor", "周りを見回して");
    expect(room.progress()).toBeNull();
    await runtime.receiveChat("Builder", "周りを見回して");
    await vi.advanceTimersByTimeAsync(200);
    expect(body.executed.map((o) => o.kind)).toContain("look_sweep");
    expect(room.progress()?.status).toBe("done");
    await runtime.stop("Builder");
    await runtime.receiveChat("Builder", "小麦を育てて");
    expect(room.progress()?.status).toBe("done");
  });
  it("can leave an established home to explore on an exhausted inference budget", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), { worksite: ground });
    body.observation = makeObservation({ inventory: [foodItem("apple", 9)] });
    const agent = new FakeAgent([
      async () => {
        throw new InferenceBlocked("day");
      },
    ]);
    const runtime = createRuntime(store, body, agent);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(400);
    expect(store.work()).toMatchObject({
      activity: "explore",
      owner: false,
      status: "active",
    });
    expect(agent.inputs).toHaveLength(1);
    expect(body.executed.length).toBeGreaterThan(1);
  });

  it("starts an autonomous dusk trip and honors an explicit round trip without inference", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), { worksite: ground });
    const start = makeObservation({ inventory: [foodItem("apple", 9)] });
    const dusk = { ...start, time: { ...start.time, timeOfDay: 11800 } };
    body.observation = dusk;
    const agent = new FakeAgent([
      async () => {
        throw new InferenceBlocked("day");
      },
    ]);
    const runtime = createRuntime(store, body, agent);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(400);
    expect(store.work()).toMatchObject({ activity: "explore", owner: false });
    expect(body.executed.some((op) => op.kind === "move_to")).toBe(true);
    const prior = agent.inputs.length;
    await runtime.receiveChat("Builder", "探索して");
    expect(store.work()).toMatchObject({
      activity: "explore",
      owner: true,
      status: "active",
    });
    expect(body.executed.at(-1)?.kind).toBe("move_to");
    body.observation = {
      ...dusk,
      self: { ...dusk.self, position: { ...dusk.self.position, x: 26 } },
    };
    await vi.advanceTimersByTimeAsync(200);
    expect(store.work()?.returning).toBe(true);
    body.observation = dusk;
    await vi.advanceTimersByTimeAsync(200);
    expect(store.work()?.status).toBe("complete");
    expect(agent.inputs.length).toBe(prior);
  });
  it("requires both an outward trip and a return to finish exploration", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), { worksite: ground });
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    await runtime.receiveChat("Builder", "探索して");
    const start = body.observation;
    body.observation = {
      ...start,
      self: { ...start.self, position: { ...start.self.position, x: 26 } },
    };
    await vi.advanceTimersByTimeAsync(200);
    expect(store.work()).toMatchObject({ status: "active", returning: true });
    expect(body.executed.at(-1)).toMatchObject({
      kind: "move_to",
      position: { x: 0.5 },
    });
    body.observation = start;
    await vi.advanceTimersByTimeAsync(200);
    expect(store.work()?.status).toBe("complete");
    expect(agent.inputs).toHaveLength(0);
  });
  it("changes routes and yields when successful movement fails to deliver any logs", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), { worksite: ground });
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    await runtime.receiveChat("Builder", "原木を集めて");
    await vi.advanceTimersByTimeAsync(6000);
    expect(store.work()).toMatchObject({
      status: "blocked",
      changes: 0,
      attempts: 12,
    });
    expect(body.executed[4]).not.toEqual(body.executed[0]);
    expect(agent.inputs).toHaveLength(0);
  });
  it("handles a planning decision locally and skips a failed resource target", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), {
      worksite: () => ({
        cell: treeAt(64, 1, 1, 2),
        targets: () =>
          [1, 2].map((x) => ({
            name: "oak_log",
            position: { x, y: 64, z: 1 },
          })),
      }),
    });
    body.executeHandler = async (op) =>
      body.result(op, "fake", "failed", body.observation);
    body.observation = makeObservation({ inventory: [foodItem("apple", 9)] });
    const agent = new FakeAgent([{ ...makeDecision(), activity: "camp" }]);
    const runtime = createRuntime(store, body, agent);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(1550);
    expect(body.executed.slice(0, 2)).toMatchObject([
      { kind: "dig", position: { x: 1 } },
      { kind: "dig", position: { x: 2 } },
    ]);
    expect(agent.inputs).toHaveLength(1);
  });
});

describe("exploration across terrain", () => {
  function at(x: number, y = 70, z = 0.5) {
    const v = makeObservation();
    return {
      ...v,
      self: { ...v.self, position: { x, y, z, dimension: v.dimension } },
    };
  }
  const unknown = { cell: () => null, targets: () => [] };
  it("records observed shared material costs, persists the choice, and clears stale branches", () => {
    const view = at(0.5);
    const empty = { ...view, self: { ...view.self, inventory: [] } };
    const work = startWork("camp", empty, false, "建築の準備");
    nextWork(work, empty, unknown);
    const stored = workSchema.parse(JSON.parse(JSON.stringify(work)));
    expect(stored).toMatchObject({
      objective: "建築の準備",
      method: "search",
      resource: "log",
      needs: { wood: 16, table: true, pick: true, walls: 7 },
    });
    const tree = {
      ...unknown,
      cell: treeAt(70, 0, 1),
      targets: () => [{ position: { x: 1, y: 70, z: 0 }, name: "oak_log" }],
    };
    nextWork(stored, empty, tree);
    expect(stored.method).toBe("extract");
    nextWork(
      stored,
      {
        ...empty,
        self: { ...empty.self, inventory: [foodItem("oak_log", 9, 4)] },
      },
      unknown,
    );
    expect(stored.method).toBeUndefined();
    expect(
      workSchema.parse(startWork("timber", empty, true)).objective,
    ).toBeUndefined();
  });
  it.each(["timber", "camp"] as const)(
    "finishes a selected tree across a saved %s work step",
    (activity) => {
      const v = at(0.5);
      const bare = { ...v, self: { ...v.self, inventory: [] } };
      const work = startWork(activity, bare, true);
      let bottom = 70;
      const map = {
        cell: ({ x, y, z }: { x: number; y: number; z: number }) =>
          x !== 2 || z !== 0
            ? "air"
            : y === 69
              ? "dirt"
              : y === 75
                ? "oak_leaves"
                : y >= bottom && y < 75
                  ? "oak_log"
                  : "air",
        targets: () => [{ position: { x: 2, y: 70, z: 0 }, name: "oak_log" }],
      };
      expect(nextWork(work, bare, map)).toMatchObject({
        kind: "dig",
        position: { y: 70 },
      });
      bottom = 74;
      const saved = workSchema.parse(JSON.parse(JSON.stringify(work)));
      const stocked = {
        ...v,
        self: { ...v.self, inventory: [foodItem("oak_log", 9, 4)] },
      };
      expect(nextWork(saved, stocked, map)).toMatchObject({
        kind: "dig",
        position: { y: 74 },
      });
      bottom = 75;
      expect(nextWork(saved, stocked, map)?.kind).not.toBe("dig");
      expect(saved.harvest).toBeUndefined();
    },
  );
  it.each(["camp", "timber"] as const)(
    "does not dig an unverified column during %s",
    (activity) => {
      const v = at(0.5);
      const bare = { ...v, self: { ...v.self, inventory: [] } };
      const work = startWork(activity, bare, true);
      const post = {
        cell: ({ y }: { y: number }) =>
          y === 69 ? "dirt" : y === 70 || y === 71 ? "oak_log" : "air",
        targets: () => [{ position: { x: 2, y: 70, z: 0 }, name: "oak_log" }],
      };
      expect(nextWork(work, bare, post)?.kind).toBe("move_to");
      expect(work.method).toBe("search");
      expect(work.harvest).toBeUndefined();
      expect(work.timberReturn).toBeUndefined();
    },
  );
  it("only reports a verified cut with a clear planting site", () => {
    const view = at(0.5);
    const root = { x: 2, y: 70, z: 0 };
    const op = { kind: "dig", position: root } as const;
    let base: string | null = "oak_log",
      side = "air",
      soil = "dirt";
    const map = {
      cell: ({ x, y, z }: typeof root) => {
        if (x === 3 && z === 0 && y === 70) return side;
        if (x !== 2 || z !== 0) return "air";
        return y === 69
          ? soil
          : y === 70
            ? base
            : y === 71
              ? "oak_leaves"
              : "air";
      },
      targets: () => [{ position: root, name: "oak_log" }],
    };
    const work = startWork("camp", view, false);
    side = "oak_planks";
    expect(nextWork(work, view, map)?.kind).not.toBe("dig");
    base = "air";
    expect(recordWork(work, op, true, view, view, map)).toBeUndefined();
    side = "air";
    base = "oak_log";
    expect(nextWork(work, view, map)).toEqual(op);
    const saved = () => workSchema.parse(work);
    expect(recordWork(saved(), op, true, view, view, map)).toBeUndefined();
    base = null;
    expect(recordWork(saved(), op, true, view, view, map)).toBeUndefined();
    base = "air";
    expect(recordWork(saved(), op, false, view, view, map)).toBeUndefined();
    expect(
      recordWork(
        saved(),
        op,
        true,
        view,
        { ...view, dimension: "the_nether" },
        map,
      ),
    ).toBeUndefined();
    side = "oak_planks";
    expect(recordWork(saved(), op, true, view, view, map)).toBeUndefined();
    side = "air";
    soil = "stone";
    expect(recordWork(saved(), op, true, view, view, map)).toBeUndefined();
    soil = "dirt";
    expect(recordWork(work, op, true, view, view, map)).toEqual({
      dimension: view.dimension,
      root,
      log: "oak_log",
    });
    expect(recordWork(saved(), op, true, view, view, map)).toBeUndefined();
  });
  it("rechecks a missed trunk only after another segment is gone", () => {
    const v = at(0.5);
    const w = startWork("timber", v, true);
    const root = { x: 2, y: 70, z: 0 };
    const low = { kind: "dig", position: root } as const;
    const high = { kind: "dig", position: { ...root, y: 71 } } as const;
    let upper = "oak_log",
      lower = "oak_log",
      side = "air";
    const map = {
      cell: ({ x, y, z }: typeof root) => {
        if (x === 3 && z === 0 && y === 70) return side;
        if (x !== 2 || z !== 0) return "air";
        return ["dirt", lower, upper, "oak_leaves"][y - 69] ?? "air";
      },
      targets: () => [{ position: root, name: "oak_log" }],
    };
    w.rejected.push("drop7", "9,70,3");
    expect(nextWork(w, v, map)).toEqual(low);
    recordWork(w, low, false, v, v, map);
    expect(nextWork(w, v, map)).toEqual(high);
    recordWork(w, high, true, v, v, map);
    expect(nextWork(w, v, map)).toEqual(high);
    upper = "air";
    recordWork(w, high, true, v, v, map);
    const resume = () => workSchema.parse(JSON.parse(JSON.stringify(w)));
    const retry = resume();
    expect(nextWork(retry, v, map)).toEqual(low);
    expect(retry.rejected).toEqual(["drop7", "9,70,3"]);
    recordWork(retry, low, false, v, v, map);
    expect(nextWork(retry, v, map)?.kind).not.toBe("dig");
    side = "oak_planks";
    expect(nextWork(resume(), v, map)?.kind).not.toBe("dig");
    side = "air";
    lower = "birch_log";
    expect(nextWork(resume(), v, map)?.kind).not.toBe("dig");
  });
  it("does not select a missed trunk base again through a visible higher segment", () => {
    const v = at(0.5);
    const w = startWork("timber", v, true);
    const top = { x: 2, y: 71, z: 0 };
    const map = {
      cell: ({ x, y, z }: typeof top) =>
        x === 2 && z === 0
          ? (["dirt", "oak_log", "oak_log", "oak_leaves"][y - 69] ?? "air")
          : "air",
      targets: () => [{ position: top, name: "oak_log" }],
    };
    w.rejected.push("2,70,0");
    expect(nextWork(w, v, map)).toEqual({ kind: "dig", position: top });
    recordWork(w, { kind: "dig", position: top }, false, v, v, map);
    expect(nextWork(w, v, map)?.kind).not.toBe("dig");
  });
  it("returns to interrupted timber work once without digging a stale block", () => {
    const tree = {
      ...unknown,
      cell: treeAt(70, 0, 6),
      targets: () => [{ position: { x: 6, y: 70, z: 0 }, name: "oak_log" }],
    };
    const w = startWork("timber", at(0.5), true);
    expect(nextWork(w, at(4.3), tree)?.kind).toBe("dig");
    expect(w.site).toBeNull();
    expect(w.timberReturn?.x).toBe(4);
    const resumed = workSchema.parse(JSON.parse(JSON.stringify(w)));
    expect(resumed.workId).toBe(w.workId);
    expect(resumed.workId).not.toBe(startWork("timber", at(0.5), true).workId);
    const legacy = workSchema.parse({
      ...w,
      workId: undefined,
      site: w.timberReturn,
      timberReturn: undefined,
    });
    expect(nextWork(legacy, at(31), unknown)).toMatchObject({
      kind: "move_to",
      position: { x: 4.5 },
    });
    expect(legacy.site).toBeNull();
    expect(nextWork(resumed, at(31), unknown)).toMatchObject({
      kind: "move_to",
      position: { x: 4.5, z: 0.5 },
      range: 2,
    });
    expect(resumed.site).toBeNull();
    expect(resumed.timberReturn).toBeUndefined();
    const finishedDig = workSchema.parse(w);
    recordWork(
      finishedDig,
      { kind: "dig", position: { x: 6, y: 70, z: 0 } },
      true,
      at(4.3),
      at(4.3),
    );
    expect(finishedDig.timberReturn).toBeUndefined();
    expect(finishedDig.workId).toBe(w.workId);
    expect(nextWork(resumed, at(31), unknown)).not.toMatchObject({
      position: { x: 4.5, z: 0.5 },
    });
    expect(nextWork(resumed, at(4.3), unknown)?.kind).not.toBe("dig");
    expect(nextWork(resumed, at(4.3), tree)?.kind).toBe("dig");
    expect(nextWork(w, at(1024), unknown)).not.toMatchObject({
      position: { x: 4.5, z: 0.5 },
    });
  });
  it("does not turn at 23.83 or stall near the origin after the actual turn", () => {
    const w = workSchema.parse(startWork("explore", at(0.5), true));
    nextWork(w, at(24.33), unknown);
    expect(w.returning).toBe(false);
    expect(nextWork(w, at(24.5), unknown)).toMatchObject({
      position: { x: 0.5, z: 0.5 },
      range: 1,
    });
    expect(w.returning).toBe(true);
    expect(nextWork(w, at(2.5, 70, 0.54), unknown)).toBeNull();
    expect(w.status).toBe("complete");
  });
  it("counts only movement toward the active leg and preserves the idle bound", () => {
    const w = startWork("explore", at(-0.3), true);
    const move = nextWork(w, at(-25), unknown);
    if (!move) throw Error("missing return");
    expect(move).toMatchObject({ position: { x: -0.5 } });
    recordWork(w, move, true, at(-25), at(-19));
    expect([w.changes, w.idle]).toEqual([1, 0]);
    recordWork(w, move, true, at(-19), at(-24));
    expect([w.changes, w.idle]).toEqual([1, 1]);
    for (let i = 0; i < 11; i++) recordWork(w, move, true, at(-24), at(-24));
    expect(nextWork(w, at(-24), unknown)).toBeNull();
    expect(w.status).toBe("blocked");
  });

  it("prefers a supported side route over retracing the firing lane and does not spend attempts in a dead end", () => {
    const v = at(0.5),
      work = startWork("explore", v, false);
    const from = { x: 7.5, y: 70, z: 0.5 };
    const map = (branch: number) => ({
      ...unknown,
      cell: ({ x, y, z }: typeof from) =>
        y === 69 && ((x > 0 && z === 0) || (x === 0 && z * branch > 0))
          ? "stone"
          : "air",
    });
    expect(onwardHeading(work, v, map(1), from)).toBe(1);
    expect(onwardHeading(work, v, map(-1), from)).toBe(3);
    expect(onwardHeading(work, v, map(0), from)).toBeUndefined();
    expect(work).toMatchObject({ direction: 0, attempts: 0, idle: 0 });
  });
  it.each([2, 4, 5])(
    "aims for the turn on a %i block ledge without assuming a way across the void",
    (length) => {
      const v = at(0.5);
      const work = startWork("explore", v, false);
      const ordinary = nextWork(work, v, unknown);
      for (const mode of [
        "turn",
        "unknown",
        "gap",
        "low",
        "dead end",
        "level",
      ]) {
        const terrain = {
          ...unknown,
          cell: ({ x, y, z }: { x: number; y: number; z: number }) => {
            if (mode === "unknown" && x > length) return null;
            if (mode === "gap" && x === 1) return "air";
            if (mode === "low" && x === 1 && y === 71) return "stone";
            if (y !== 69) return "air";
            return (z === 0 && (x <= length || mode === "level")) ||
              (mode !== "dead end" && x === length && z === 1)
              ? "stone"
              : "air";
          },
        };
        const next = nextWork(work, v, terrain);
        if (mode === "turn")
          expect(next).toMatchObject({
            position: { x: length + 0.5, y: 70, z: 0.5 },
            range: 0.4,
          });
        else expect(next).toEqual(ordinary);
      }
    },
  );
  it.each([3, -3])("aims at the supported level on a slope (%i)", (dy) => {
    const v = at(0.5);
    const terrain = {
      ...unknown,
      cell: ({ y }: { y: number }) => (y < 70 + dy ? "stone" : "cave_air"),
    };
    expect(nextWork(startWork("explore", v, true), v, terrain)).toMatchObject({
      position: { x: 6.5, y: 70 + dy },
      range: 1,
    });
  });
  it("keeps the normal navigation target when headroom or support is unknown", () => {
    const v = at(0.5);
    const terrain = {
      ...unknown,
      cell: ({ y }: { y: number }) =>
        y === 71 ? "stone" : y === 72 ? "air" : null,
    };
    expect(nextWork(startWork("explore", v, true), v, terrain)).toEqual(
      nextWork(startWork("explore", v, true), v, unknown),
    );
  });
});

it("keeps the expedition exclusive, honors owner stop and never wakes inference", async () => {
  const { store } = freshStore();
  const agent = new FakeAgent([]),
    runtime = createRuntime(store, new FakeBody(store), agent);
  let signal: AbortSignal | undefined;
  await runtime.start({
    async run(s, report) {
      signal = s;
      report("採掘中");
      await new Promise<void>((resolve) =>
        s.addEventListener("abort", () => resolve(), { once: true }),
      );
    },
  });
  await runtime.receiveChat("Builder", "状況を確認");
  expect(runtime.recordingStatus().dailyTask?.phase).toBe("採掘中");
  expect(await runtime.stop("Other")).toBe(false);
  expect(signal?.aborted).toBe(false);
  expect(await runtime.stop("Builder")).toBe(true);
  expect(signal?.aborted).toBe(true);
  expect(store.snapshot().stopped).toBe(true);
  const next = createRuntime(store, new FakeBody(store), agent);
  let ran = false;
  await next.start({
    async run() {
      ran = true;
    },
  });
  expect(ran).toBe(false);
  expect(agent.inputs).toEqual([]);
});

it("releases the body once after expedition cleanup and secures the room before a supply trip", async () => {
  vi.useFakeTimers();
  const { store } = freshStore(),
    body = new FakeBody(store),
    agent = new FakeAgent([]);
  const position = { x: 1, y: 64, z: 0 };
  let open = true;
  body.indoorDoor = (permit, walk) => {
    if (!open || !walk || !permit(position)) return;
    open = false;
    return { position, canClose: () => true, closed: () => true };
  };
  const room = new ControlRoom(
    store,
    {
      block: () => "chest",
      recipe: () => undefined,
      baseChests: () => [position],
      context: () => ({
        dimension: "overworld",
        position,
        stock: {},
        day: 1,
        tick: 1,
        away: false,
        health: 20,
        food: 20,
        rain: false,
      }),
    },
    {
      consult: vi.fn(),
      status: () => ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
    },
  );
  const runtime = new CompanionRuntime({
    ownerUsername: "Builder",
    store,
    room,
    body,
    agent,
    say: async () => undefined,
  });
  runtimes.push(runtime);
  const done = deferred<undefined>();
  await runtime.start({ run: () => done.promise });
  body.emit({
    type: "state_changed",
    reason: "inventory",
    at: new Date().toISOString(),
  });
  await vi.advanceTimersByTimeAsync(5100);
  expect(body.executed).toEqual([]);
  done.resolve(undefined);
  await vi.advanceTimersByTimeAsync(100);
  expect(runtime.recordingStatus().expedition).toBeUndefined();
  expect(body.executed.map((x) => x.kind)).toEqual(["use"]);
  await vi.advanceTimersByTimeAsync(1300);
  expect(body.executed.map((x) => x.kind)).toContain("open_window");
  expect(agent.inputs).toHaveLength(0);
});

it.each(["bot_death", "disconnected"] as const)(
  "waits for a new observation after expedition %s",
  async (type) => {
    const { store } = freshStore(),
      body = new FakeBody(store),
      agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    const at = new Date().toISOString();
    const done = deferred<undefined>();
    await runtime.start({ run: () => done.promise });
    body.emit(
      type === "bot_death" ? { type, at } : { type, at, reason: "lost" },
    );
    done.reject(Error("interrupted"));
    await Promise.resolve();
    expect(agent.inputs).toEqual([]);
    body.emit(
      type === "bot_death"
        ? { type: "bot_respawn", at, deathAt: at }
        : { type: "reconnected", at },
    );
    await eventually(() => agent.inputs.length === 1);
    expect(runtime.recordingStatus().dailyTask).toBeUndefined();
  },
);

it("does not wake on late expedition completion after shutdown", async () => {
  const { store } = freshStore(),
    body = new FakeBody(store),
    agent = new FakeAgent([]);
  const runtime = createRuntime(store, body, agent),
    done = deferred<undefined>();
  await runtime.start({ run: () => done.promise });
  await runtime.shutdown();
  done.resolve(undefined);
  await Promise.resolve();
  expect(agent.inputs).toHaveLength(0);
  expect(body.executed).toEqual([]);
});

it.each(["auto", "manual", "pause"])(
  "respects %s storage dispatch when a distant archer leaves no retreat",
  async (mode) => {
    vi.useFakeTimers();
    const start = Date.now();
    const { store } = freshStore();
    store.writeRoom({ mode });
    const body = Object.assign(new FakeBody(store), {
      worksite: () => ({ cell: () => null, targets: () => [] }),
    });
    const chest = { x: 6, y: 64, z: 0 };
    const observe = (x: number, opened = false) => {
      const archer = {
        ...hostileEntity(13, 15.73),
        name: "skeleton",
        distance: 15.73 - x,
      };
      const view = makeObservation({
        entities: [archer],
        nearbyHostiles: makeNearbyHostiles([archer]),
        window: opened ? chestWindow(null) : null,
      });
      return {
        ...view,
        self: { ...view.self, position: { ...view.self.position, x } },
      };
    };
    body.observation = observe(0);
    body.executeHandler = async (op, _signal, self) => {
      const before = self.observation;
      self.observation = observe(
        op.kind === "move_to" ? 4 : before.self.position.x,
        op.kind === "open_window",
      );
      return self.result(
        op,
        String(self.executed.length),
        "successful",
        self.observation,
        before,
      );
    };
    const room = new ControlRoom(
      store,
      {
        block: (p) =>
          p.x === chest.x && p.y === chest.y && p.z === chest.z
            ? "chest"
            : "air",
        baseChests: () => [chest],
        recipe: () => undefined,
        context: () => ({
          dimension: "overworld",
          position: body.observation.self.position,
          stock: {},
          day: 1,
          tick: 6000,
          away: false,
          health: 20,
          food: 20,
          rain: false,
        }),
      },
      {
        consult: vi.fn(),
        status: () => ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
      },
    );
    const runtime = new CompanionRuntime({
      ownerUsername: "Builder",
      store,
      room,
      body,
      agent: new FakeAgent([emptyDecision()]),
      say: async () => undefined,
    });
    runtimes.push(runtime);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(6000);
    const decisions = store.life
      .read(start)
      .entries.filter((d) => d.stage === "selection" && d.op);
    if (mode !== "auto") {
      expect(room.mode).toBe(mode);
      expect(decisions).toEqual([]);
      expect(
        body.executed.some(
          (op) => op.kind === "move_to" || op.kind === "open_window",
        ),
      ).toBe(false);
      expect(room.observedEmpty(chest, "overworld")).toBe(false);
      return;
    }
    expect(decisions.map((d) => d.op).slice(0, 2)).toEqual([
      "move_to",
      "open_window",
    ]);
    expect(decisions[0]?.operations).toContainEqual({
      kind: "move_to",
      status: "successful",
    });
    expect(decisions[1]?.operations).toContainEqual({
      kind: "open_window",
      status: "successful",
    });
    expect(body.executed.map((op) => op.kind)).toContain("window_close");
    expect(room.observedEmpty(chest, "overworld")).toBe(true);
    await runtime.stop("Builder");
    const count = body.executed.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(body.executed).toHaveLength(count);
  },
);

it.each([
  ["creeper", "dig", false],
  ["zombie", "look", false],
  ["zombie", "dig", false],
  ["zombie", "dig", true],
  ["zombie", "dig", "one step"],
] as const)(
  "responds to a %s approaching during %s in autonomous supply (cornered %s)",
  async (name, stage, cornered) => {
    vi.useFakeTimers();
    const gap = cornered === "one step" ? 1.3 : cornered ? 2.8 : 5;
    const { store } = freshStore(),
      body = Object.assign(new FakeBody(store), {
        trackContact: vi.fn(() => () => true),
        worksite: () => ({
          cell: (p: { x: number; y: number; z: number }) =>
            p.y < 64 ||
            (cornered &&
              (p.x < (cornered === "one step" ? -1 : 0) ||
                p.z !== 0 ||
                p.x > 3))
              ? "stone"
              : "air",
          targets: () => [],
        }),
      }),
      agent = new FakeAgent([emptyDecision()]);
    const pick = {
      ...foodItem("stone_pickaxe", 12),
      durability: 1,
      maxDurability: 131,
    };
    body.observation = makeObservation({
      inventory: [pick],
      equipment: { ...makeObservation().self.equipment, hand: pick },
      blocks: [{ ...equipmentChestBlock(2), name: "coal_ore" }],
    });
    let canceled = false;
    vi.spyOn(body as PlayerBody, "execute").mockImplementation(
      async (op, signal, _close, checks) => {
        body.executed.push(op);
        const before = body.observation;
        if (op.kind === stage) {
          const enemy = { ...hostileEntity(88, gap), name };
          body.observation = makeObservation({
            entities: [enemy],
            nearbyHostiles: makeNearbyHostiles([enemy]),
          });
          if (stage === "look")
            return body.result(
              op,
              "aim",
              "successful",
              body.observation,
              before,
            );
          await Promise.resolve();
          if (checks?.watchDig?.accept(name, gap, 0))
            checks.watchDig.interrupt();
          await Promise.resolve();
          canceled = signal?.aborted === true;
          return body.result(
            op,
            "cut",
            "interrupted",
            body.observation,
            before,
          );
        }
        return body.result(
          op,
          "escape",
          "successful",
          body.observation,
          before,
        );
      },
    );
    const room = new ControlRoom(
      store,
      {
        block: (p) =>
          p.x === 2 && p.y === 64 && p.z === 0
            ? "coal_ore"
            : p.y < 64
              ? "stone"
              : "air",
        recipe: () => undefined,
        safeApproach: () => true,
        context: () => ({
          dimension: "overworld",
          position: { x: 0, y: 64, z: 0 },
          stock: { stone_pickaxe: 1, bread: 4, torch: 16, iron_sword: 1 },
          day: 1,
          tick: 1000,
          away: false,
          health: 20,
          food: 20,
          rain: false,
        }),
      },
      {
        consult: vi.fn(),
        status: () => ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
      },
    );
    const runtime = new CompanionRuntime({
      ownerUsername: "Builder",
      store,
      room,
      body,
      agent,
      say: async () => undefined,
    });
    runtimes.push(runtime);
    await runtime.start();
    await vi.advanceTimersByTimeAsync(1500);
    const cut = body.executed.findIndex((op) => op.kind === stage);
    expect(cut).toBeGreaterThanOrEqual(0);
    if (stage === "look")
      expect(body.executed.some((op) => op.kind === "dig")).toBe(false);
    else expect(canceled).toBe(true);
    if (cornered) {
      expect(body.executed[cut + 1]).toEqual({ kind: "attack", entityId: 88 });
      expect(
        body.executed.filter((op) => op.kind === "attack").length,
      ).toBeLessThanOrEqual(3);
      return;
    }
    // After actually breaking off work, follow the same contact across
    // a bend over the full pursuit range, not just the interrupt range.
    if (name === "creeper")
      expect(body.trackContact).toHaveBeenCalledWith(88, 16);
    const retreats = store
      .readOutcomeHistory({
        from: new Date(Date.now() - 5000).toISOString(),
        to: new Date(Date.now() + 1).toISOString(),
        limit: 30,
      })
      .records.filter((o) => o.operation.kind === "move_to");
    expect(
      retreats.some((o) =>
        o.purpose?.includes("クリーパーを視認して退避（視認時 5.0 ブロック）"),
      ),
    ).toBe(name === "creeper");
    expect(
      body.executed
        .slice(cut + 1)
        .some((op) => op.kind === "move_to" && op.position.x < 0),
    ).toBe(true);
  },
);

it("shares a failed autonomous supply pickup with the subsequent idle pass", async () => {
  vi.useFakeTimers();
  const { store } = freshStore(),
    body = new FakeBody(store),
    agent = new FakeAgent([emptyDecision()]);
  const item = droppedItemEntity(91, 1, "iron_pickaxe", 1);
  body.observation = makeObservation({
    entities: [item],
    nearbyDroppedItems: makeNearbyDroppedItems([item]),
  });
  body.executeHandler = async (operation, _signal, self) =>
    self.result(operation, "drop", "failed", null);
  const room = new ControlRoom(
    store,
    {
      block: () => "air",
      recipe: () => undefined,
      safeApproach: () => true,
      context: () => ({
        dimension: "overworld",
        position: { x: 0, y: 64, z: 0 },
        stock: {},
        day: 1,
        tick: 1000,
        away: false,
        health: 20,
        food: 20,
        rain: false,
      }),
    },
    {
      consult: vi.fn(),
      status: () => ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
    },
  );
  const runtime = new CompanionRuntime({
    ownerUsername: "Builder",
    store,
    room,
    body,
    agent,
    say: async () => undefined,
  });
  runtimes.push(runtime);
  await runtime.start();
  await vi.advanceTimersByTimeAsync(6000);
  expect(body.executed.filter((op) => op.kind === "collect_item")).toHaveLength(
    1,
  );
});
