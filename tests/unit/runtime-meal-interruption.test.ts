import { expect, it, vi } from "vitest";
import { CompanionStore } from "../../src/player/store.js";
import {
  createRuntime,
  droppedItemEntity,
  emptyDecision,
  equipmentChestBlock,
  eventually,
  FakeAgent,
  FakeBody,
  foodItem,
  freshStore,
  makeNearbyDroppedItems,
  makeObservation,
  stores,
} from "./runtime-fixture.js";

it.each([16, 20])(
  "keeps the pickup across owner stop and SQLite reopen, then rechecks hunger (%i) before eating",
  async (hunger) => {
    vi.useFakeTimers();
    const { store, path } = freshStore();
    const body = new FakeBody(store);
    const drop = droppedItemEntity(81, 2, "apple", 2);
    const apples = foodItem("apple", 9, 2);
    body.foodNames.add("apple");
    body.observation = makeObservation({
      food: 16,
      entities: [drop],
      nearbyDroppedItems: makeNearbyDroppedItems([drop]),
    });
    const runtime = createRuntime(store, body, new FakeAgent([]));
    body.executeHandler = async (op) => {
      const before = body.observation;
      body.observation = makeObservation({ food: 16, inventory: [apples] });
      return body.result(op, "pickup", "successful", body.observation, before);
    };
    // Stop on the fresh world read after the pickup has been committed.
    // The stop itself waits for the running decision to drain.
    let stopping: Promise<boolean> | undefined;
    body.observeHandler = () => {
      if (store.snapshot().lastOutcome?.operation.kind === "collect_item")
        stopping ??= runtime.stop("Builder");
    };
    await runtime.start();
    await eventually(() => stopping !== undefined);
    expect(await stopping).toBe(true);
    expect(body.executed).toEqual([{ kind: "collect_item", entityId: 81 }]);
    expect(body.observation.self.inventory).toEqual([apples]);
    expect(store.snapshot()).toMatchObject({
      stopped: true,
      activeOperation: null,
      plan: null,
      lastOutcome: {
        status: "successful",
        operation: { kind: "collect_item" },
      },
    });
    await runtime.shutdown();
    store.close();

    const reopened = CompanionStore.open(path, { ownerUsername: "Builder" });
    stores.push(reopened);
    const next = new FakeBody(reopened);
    next.foodNames.add("apple");
    next.observation = makeObservation({ food: hunger, inventory: [apples] });
    next.executeHandler = async (op) => {
      const before = next.observation;
      next.observation = makeObservation({
        food: 20,
        inventory: [foodItem("apple", 9)],
      });
      return next.result(op, "eat", "successful", next.observation, before);
    };
    const resumed = createRuntime(reopened, next, new FakeAgent([]));
    await resumed.start();
    expect(await resumed.resume("Impostor")).toBe(false);
    await vi.advanceTimersByTimeAsync(5500);
    expect(reopened.snapshot().stopped).toBe(true);
    expect(next.executed).toEqual([]);

    expect(await resumed.resume("Builder")).toBe(true);
    expect(await resumed.resume("Builder")).toBe(false);
    await vi.advanceTimersByTimeAsync(5500);
    expect(next.executed).toEqual(hunger < 20 ? [{ kind: "consume" }] : []);
    expect(next.observation.self.food).toBe(20);
    expect(next.observation.self.inventory).toEqual([
      foodItem("apple", 9, hunger < 20 ? 1 : 2),
    ]);
    expect(reopened.readRecentOutcomes().map((o) => o.operation.kind)).toEqual(
      hunger < 20 ? ["consume", "collect_item"] : ["collect_item"],
    );
  },
);

it.each([
  ["gone", "periodic"],
  ["interrupted", "periodic"],
  ["interrupted", "normal"],
  ["blocked", "periodic"],
  ["gone", "normal"],
  ["blocked", "normal"],
] as const)(
  "abandons a %s food chest in %s upkeep and notices a later ordinary drop at unchanged hunger",
  async (failure, mode) => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const rotten = foodItem("rotten_flesh", 9);
    const apple = foodItem("apple", 10);
    body.foodNames.add("apple");
    body.foodNames.add("rotten_flesh");
    const initial = { food: 16, inventory: [rotten] };
    const gone = failure !== "blocked";
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 60_000 }]);
    const runtime = createRuntime(store, body, agent, undefined, 10_000);
    const begin = async () => {
      await runtime.start();
      await eventually(() => runtime.status().nextWakeAt !== null);
    };
    if (mode === "periodic") await begin();
    body.observation = makeObservation({
      ...initial,
      blocks: [equipmentChestBlock(gone ? 12 : 1)],
    });
    body.executeHandler = async (op) => {
      const before = body.observation;
      const position =
        op.kind === "move_to"
          ? { ...before.self.position, x: 11 }
          : before.self.position;
      const after = {
        ...before,
        self: {
          ...before.self,
          position,
          food: op.kind === "consume" ? 20 : 16,
          inventory: op.kind === "collect_item" ? [rotten, apple] : [rotten],
        },
        perception: {
          ...before.perception,
          blocks: [],
          entities: [],
          nearbyDroppedItems: makeNearbyDroppedItems([]),
        },
      };
      body.observation = after;
      return body.result(
        op,
        "step-" + String(body.executed.length),
        op.kind === "open_window" ||
          (op.kind === "move_to" && failure === "interrupted")
          ? "failed"
          : "successful",
        after,
        before,
      );
    };
    if (mode === "normal") await begin();
    else await vi.advanceTimersByTimeAsync(5000);
    const first = gone ? "move_to" : "open_window";
    expect(body.executed.map((op) => op.kind)).toEqual([first]);
    expect(body.observation.self.inventory).toEqual([rotten]);
    expect(body.observation.window).toBeNull();

    const drop = {
      ...droppedItemEntity(82, body.observation.self.position.x + 2, "apple"),
      distance: 2,
    };
    body.observation = {
      ...body.observation,
      perception: {
        ...body.observation.perception,
        entities: [drop],
        nearbyDroppedItems: makeNearbyDroppedItems([drop]),
      },
    };
    await vi.advanceTimersByTimeAsync(5000);
    expect(body.observation.self.food).toBe(20);
    expect(agent.inputs).toHaveLength(
      mode === "normal" && failure === "interrupted" ? 0 : 1,
    );
    expect(body.executed.map((op) => op.kind)).toEqual([
      first,
      "collect_item",
      "consume",
    ]);
    expect(body.executed.slice(1)).toEqual([
      { kind: "collect_item", entityId: 82 },
      { kind: "consume" },
    ]);
    expect(body.observation.self.inventory).toEqual([rotten]);
    expect(store.snapshot().lastOutcome).toMatchObject({
      status: "successful",
      operation: { kind: "consume" },
    });
  },
);

it.each([1, 3])(
  "tries the visible chest at %i after a failed food inspection",
  async (x) => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const rotten = foodItem("rotten_flesh", 9);
    body.foodNames.add("rotten_flesh");
    const initial = { food: 16, inventory: [rotten] };
    body.observation = makeObservation({
      ...initial,
      blocks: [equipmentChestBlock(1)],
    });
    const runtime = createRuntime(store, body, new FakeAgent([]));
    const opened: number[] = [];
    body.executeHandler = async (op) => {
      const before = body.observation;
      if (op.kind === "open_window" && op.target.kind === "block")
        opened.push(op.target.position.x);
      body.observation = makeObservation({
        ...initial,
        blocks: [equipmentChestBlock(x)],
      });
      return body.result(
        op,
        "chest-" + String(opened.length),
        "failed",
        body.observation,
        before,
      );
    };
    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    expect(opened).toEqual([1, x]);
    expect(body.observation.window).toBeNull();
    expect(body.observation.self.inventory).toEqual([rotten]);
  },
);
