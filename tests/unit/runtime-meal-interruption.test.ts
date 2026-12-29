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

it.each(["gone", "blocked"] as const)(
  "abandons a %s food chest and notices a later ordinary drop at unchanged hunger",
  async (failure) => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const rotten = foodItem("rotten_flesh", 9);
    const apple = foodItem("apple", 10);
    body.foodNames.add("apple");
    body.foodNames.add("rotten_flesh");
    const initial = { food: 16, inventory: [rotten] };
    const gone = failure === "gone";
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 60_000 }]);
    const runtime = createRuntime(store, body, agent, undefined, 10_000);
    await runtime.start();
    await eventually(
      () => agent.inputs.length === 1 && runtime.status().nextWakeAt !== null,
    );
    // The normal decision is waiting. Let the periodic check alone inspect
    // the chest and re-observe the scene before any equipment search.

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
        op.kind === "open_window" ? "failed" : "successful",
        after,
        before,
      );
    };
    await vi.advanceTimersByTimeAsync(5000);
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
    expect(agent.inputs).toHaveLength(1);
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
