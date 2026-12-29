import { expect, it, vi } from "vitest";
import {
  chestWindow,
  createRuntime,
  droppedItemEntity,
  emptyDecision,
  equipmentChestBlock,
  eventuallyWithFakeTimers,
  FakeAgent,
  FakeBody,
  foodItem,
  freshStore,
  gearItem,
  makeNearbyDroppedItems,
  makeObservation,
} from "./runtime-fixture.js";

async function waitingRuntime() {
  vi.useFakeTimers();
  const { store } = freshStore();
  const body = new FakeBody(store);
  const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 60_000 }]);
  const runtime = createRuntime(store, body, agent, undefined, 10_000);
  await runtime.start();
  await eventuallyWithFakeTimers(
    () =>
      agent.inputs.length === 1 &&
      !runtime.status().thinking &&
      runtime.status().nextWakeAt !== null,
  );
  return { store, body, agent, runtime };
}

it("equips only the best helmet actually held after collecting food and gear together", async () => {
  const { store, body, agent, runtime } = await waitingRuntime();
  const wake = runtime.status().nextWakeAt;
  const iron = gearItem("iron_helmet", 9);
  const diamond = gearItem("diamond_helmet", 10);
  const apple = foodItem("apple", 11);
  const drops = [
    droppedItemEntity(81, 2, "apple"),
    droppedItemEntity(82, 2, diamond.name),
  ];
  body.foodNames.add("apple");
  body.observation = makeObservation({
    food: 16,
    inventory: [iron],
    entities: drops,
    nearbyDroppedItems: makeNearbyDroppedItems(drops),
  });
  body.executeHandler = async (op) => {
    const before = body.observation;
    if (op.kind === "collect_item") {
      // Walking to the apple also picked up the adjacent helmet.
      body.observation = makeObservation({
        food: 16,
        inventory: [iron, diamond, apple],
      });
    } else if (op.kind === "consume") {
      body.observation = makeObservation({ inventory: [iron, diamond] });
    } else if (op.kind === "equip") {
      body.observation = makeObservation({
        inventory: [iron, gearItem("leather_helmet", 10)],
        equipment: { head: { ...diamond, slot: 5 } },
      });
    }
    return body.result(
      op,
      "step-" + String(body.executed.length),
      "successful",
      body.observation,
      before,
    );
  };
  await vi.advanceTimersByTimeAsync(5000);
  const steps = [
    { kind: "collect_item", entityId: 81 },
    { kind: "consume" },
    { kind: "equip", item: diamond.name, destination: "head" },
  ];
  expect(body.executed).toEqual(steps);
  await vi.advanceTimersByTimeAsync(5000);
  expect(body.executed).toEqual(steps);
  expect(
    store
      .readRecentOutcomes()
      .map((o) => o.operation)
      .reverse(),
  ).toEqual(steps);
  expect(runtime.status().nextWakeAt).toBe(wake);
  expect(agent.inputs).toHaveLength(1);
});

it.each([
  ["open_window", true, false],
  ["window_transfer", true, false],
  ["open_window", false, false],
  ["window_transfer", false, false],
  ["open_window", false, true],
  ["window_transfer", false, true],
] as const)(
  "leaves a new window untouched after %s (owner stop %s, damage %s)",
  async (boundary, stop, damage) => {
    const { store, body, agent, runtime } = await waitingRuntime();
    const blocks = [equipmentChestBlock(1)];
    const helmet = gearItem("diamond_helmet", 0);
    const owned = gearItem(helmet.name, 9);
    const another = gearItem("diamond_boots", 0);
    const replacement = { ...chestWindow(another), id: 8 };
    body.observation = makeObservation({ blocks });
    body.executeHandler = async (op) => {
      const before = body.observation;
      if (op.kind === "open_window") {
        body.observation = makeObservation({
          blocks,
          window: chestWindow(helmet),
        });
      } else if (op.kind === "window_transfer") {
        body.observation = makeObservation({
          blocks,
          inventory: [owned],
          window: chestWindow(null, { ...owned, slot: 27 }),
        });
      } else if (op.kind === "window_close") {
        body.observation = { ...before, window: null };
      }
      return body.result(
        op,
        "step-" + String(body.executed.length),
        "successful",
        body.observation,
        before,
      );
    };
    // Stop on the first fresh read after the outcome has been persisted.
    // Waiting here would block the very maintenance task that stop drains.
    let stopping: Promise<boolean> | undefined;
    let replaced = false;
    body.observeHandler = () => {
      if (replaced || store.snapshot().lastOutcome?.operation.kind !== boundary)
        return;
      replaced = true;
      if (stop) stopping = runtime.stop("Builder");
      body.observation = { ...body.observation, window: replacement };
      if (damage) {
        body.observation = {
          ...body.observation,
          self: { ...body.observation.self, health: 14 },
        };
        body.emit({
          type: "bot_damaged",
          at: new Date().toISOString(),
          source: null,
          confidence: "unknown",
        });
      }
    };
    await vi.advanceTimersByTimeAsync(5000);
    expect(replaced).toBe(true);
    if (stop) {
      expect(await stopping).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
    }
    const expected =
      boundary === "open_window"
        ? ["open_window"]
        : ["open_window", "window_transfer"];
    if (damage) expected.push("look_sweep");
    expect(body.executed.map((op) => op.kind)).toEqual(expected);
    if (boundary === "window_transfer")
      expect(body.executed[1]).toMatchObject({
        item: helmet.name,
        direction: "window_to_inventory",
        count: 1,
      });
    expect(body.observation.window).toEqual(replacement);
    expect(body.observation.self.inventory).toEqual(
      boundary === "open_window" ? [] : [owned],
    );
    expect(
      store
        .readRecentOutcomes()
        .map((o) => o.operation.kind)
        .reverse(),
    ).toEqual(expected);
    expect(store.snapshot()).toMatchObject({
      stopped: stop,
      plan: null,
      activeOperation: null,
      lastOutcome: {
        status: "successful",
        operation: { kind: damage ? "look_sweep" : boundary },
      },
    });
    expect(agent.inputs).toHaveLength(1);
  },
);
