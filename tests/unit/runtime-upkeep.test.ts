import { Vec3 } from "vec3";
import { initial, recordAutomaticPickup } from "../../src/control/outcomes.js";
import { roomSchema } from "../../src/control/model.js";
import { Recorder } from "../../src/dashboard/recorder.js";
import { ControlRoom } from "../../src/control/room.js";
import type { CompanionAgent } from "../../src/player/agent.js";

import { describe, expect, it, vi } from "vitest";

import { CompanionRuntime } from "../../src/player/runtime.js";
import type {
  PlayerBody,
  PlayerBodyObservation,
  PlayerOperationResult,
} from "../../src/minecraft/player-body.js";
import type {
  BodyVisibleBlock,
  PlayerBodyLookSweep,
} from "../../src/minecraft/player-body-observation.js";

import {
  runtimes,
  freshStore,
  makeObservation,
  gearItem,
  foodItem,
  chestWindow,
  droppedItemEntity,
  makeNearbyDroppedItems,
  hostileEntity,
  equipmentChestBlock,
  emptyLookSweep,
  makeNearbyHostiles,
  makeDecision,
  emptyDecision,
  interleavedReplyDecision,
  deferred,
  eventually,
  eventuallyWithFakeTimers,
  FakeAgent,
  FakeBody,
  createRuntime,
  look,
} from "./runtime-fixture.js";
describe("CompanionRuntime", () => {
  it("attributes fallback iron pickup to its own confirmed operation after a miss", async () => {
    const { store } = freshStore();
    const experience = initial("overworld", 1);
    experience.sites = [
      {
        key: "pickup/2/64/0",
        at: 1,
        visits: 1,
        dry: 1,
        cost: 0,
        food: 0,
        wear: 0,
        gained: 0,
        retry: 60001,
        result: "回収失敗",
      },
    ];
    const wall = { x: 1, y: 64, z: 1 };
    store.writeRoom(
      roomSchema.parse({
        zones: [
          { id: 1, dimension: "overworld", kind: "protect", a: wall, b: wall },
        ],
        experience: {
          ...experience,
          lastId: "miss",
          probes: 22,
          alarm: "停滞",
        },
      }),
    );
    const body = new FakeBody(store);
    const drop = droppedItemEntity(91, 2, "raw_iron", 2);
    body.observation = makeObservation({
      inventory: [foodItem("raw_iron", 9, 7)],
      entities: [drop],
      nearbyDroppedItems: makeNearbyDroppedItems([drop]),
    });
    const room = new ControlRoom(
      store,
      {
        block: () => "air",
        recipe: () => undefined,
        context: () => ({
          dimension: "overworld",
          position: { x: 0, y: 64, z: 0 },
          stock: {},
          day: 1,
          tick: 1,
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

    vi.spyOn(room, "provision").mockReturnValue(undefined);
    const dispatch = vi.spyOn(body as PlayerBody, "execute");
    let permitted: (boolean | undefined)[] = [];
    body.executeHandler = async (op) => {
      const checks = dispatch.mock.calls.at(-1)?.[3];
      const access = checks?.terrain?.();
      permitted = [
        access?.dig(new Vec3(1, 64, 0)),
        access?.dig(new Vec3(1, 64, 1)),
        checks?.securePassage?.(wall),
      ];
      const before = body.observation;
      body.observation = makeObservation({
        inventory: [foodItem("raw_iron", 9, 9)],
      });
      return {
        ...body.result(op, "pickup", "successful", body.observation, before),
        itemCollectionOutcome: "collected",
        observedEffect: { type: "item_collected", entityId: 91 },
      };
    };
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
    await eventually(
      () => store.snapshot().lastOutcome?.status === "successful",
    );
    expect(permitted).toEqual([true, false, false]);
    const saved = roomSchema.parse(store.readRoom()).experience;
    const id = store.snapshot().lastOutcome?.operationId;
    expect(saved).toMatchObject({
      lastId: id,
      recentIds: [id, "miss"],
      probes: 0,
      alarm: "",
      result: "鉄を取得",
    });
    expect(saved?.sites.map((s) => [s.result, s.gained])).toEqual([
      ["鉄を取得", 2],
      ["回収失敗", 0],
    ]);
    expect(saved?.progress).toBe(
      Date.parse(body.results[0]?.completedAt ?? ""),
    );
  });

  it("only credits the matching drop in a settled same-life observation pair once", () => {
    const before = makeObservation({
      nearbyDroppedItems: makeNearbyDroppedItems([
        droppedItemEntity(91, 2, "iron_ore"),
      ]),
    });
    const after = makeObservation({ inventory: [foodItem("iron_ore", 10)] });
    const valid: PlayerOperationResult = {
      operationId: "body-id",
      operation: { kind: "collect_item", entityId: 91 },
      status: "successful",
      observedEffect: { type: "item_collected", entityId: 91 },
      itemCollectionOutcome: "collected",
      before,
      after,
      sameLife: true,
      recoveryRequired: false,
      startedAt: new Date(2).toISOString(),
      completedAt: new Date(3).toISOString(),
    };
    const rejected: Partial<PlayerOperationResult>[] = [
      { status: "failed" },
      { before: null },
      { after: null },
      { after: before },
      { sameLife: null },
      { sameLife: false },
      { recoveryRequired: true },
      { after: { ...after, dimension: "nether" } },
      { after: { ...after, self: { ...after.self, health: 0 } } },
      { observedEffect: { type: "item_collected", entityId: 92 } },
      {
        before: makeObservation({
          nearbyDroppedItems: makeNearbyDroppedItems([
            droppedItemEntity(91, 2, "bread"),
          ]),
        }),
      },
      { after: makeObservation({ inventory: [foodItem("raw_iron", 10)] }) },
      { after: makeObservation({ inventory: [foodItem("iron_ore", 45)] }) },
    ];
    const original = initial("overworld", 1);
    for (const changes of rejected) {
      expect(
        recordAutomaticPickup(original, "invalid", { ...valid, ...changes }),
      ).toBeUndefined();
      expect(original).toEqual(initial("overworld", 1));
    }
    const saved = recordAutomaticPickup(undefined, "first", valid);
    expect(saved?.progress).toBe(3);
    const reloaded = roomSchema.parse({ experience: saved }).experience;
    expect(recordAutomaticPickup(reloaded, "first", valid)).toBeUndefined();
    expect(reloaded).toEqual(saved);
    expect(
      recordAutomaticPickup(reloaded, "second", valid)?.sites[0]?.gained,
    ).toBe(2);
    expect(recordAutomaticPickup(reloaded, "first", valid)).toBeUndefined();
    expect(reloaded?.sites[0]?.gained).toBe(2);
  });

  it("autonomously equips a better item after an inventory observation changes", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    const equipped = gearItem("iron_helmet", 5, 60);
    const candidate = gearItem("diamond_helmet", 9);

    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: {
          ...before.self,
          inventory: [],
          equipment: {
            ...before.self.equipment,
            head: { ...candidate, slot: 5 },
          },
        },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "automatic-equipment-upgrade",
        "successful",
        after,
        before,
      );
    };

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.observation = makeObservation({
      inventory: [candidate],
      equipment: { ...body.observation.self.equipment, head: equipped },
    });
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "inventory",
    });

    await eventually(() => body.executed.length === 1, 4_000);
    expect(body.executed).toEqual([
      { kind: "equip", item: "diamond_helmet", destination: "head" },
    ]);
    expect(body.results[0]?.before?.self.equipment.head?.name).toBe(
      "iron_helmet",
    );
    expect(body.results[0]?.after?.self.equipment.head?.name).toBe(
      "diamond_helmet",
    );
    expect(agent.inputs).toHaveLength(1);
  });

  it("autonomously retrieves and equips armor when surrounding danger is unknown", async () => {
    const { store } = freshStore();
    const block: BodyVisibleBlock = {
      name: "minecraft:chest",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const current = gearItem("iron_chestplate", 5, 60);
    const candidate = gearItem("diamond_chestplate", 0);
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    body.observation = makeObservation({
      inLava: null,
      onFire: null,
      suffocating: null,
      blocks: [block],
      equipment: { torso: current },
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after: PlayerBodyObservation;
      switch (operation.kind) {
        case "open_window":
          after = { ...before, window: chestWindow(candidate) };
          break;
        case "window_transfer": {
          const owned = gearItem(candidate.name, 9);
          after = {
            ...before,
            self: { ...before.self, inventory: [owned] },
            window: chestWindow(null, owned),
          };
          break;
        }
        case "window_close":
          after = { ...before, window: null };
          break;
        case "equip": {
          const owned = before.self.inventory.find(
            (item) => item.name === operation.item,
          );
          if (owned === undefined)
            throw new Error("Expected chest armor in inventory");
          after = {
            ...before,
            self: {
              ...before.self,
              inventory: before.self.inventory.filter(
                (item) => item.name !== operation.item,
              ),
              equipment: {
                ...before.self.equipment,
                [operation.destination]: { ...owned, slot: 5 },
              },
            },
          };
          break;
        }
        default:
          throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `unknown-hazard-equipment-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };

    await runtime.start();
    await eventually(() => body.executed.length === 4, 4_000);

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "open_window",
      "window_transfer",
      "window_close",
      "equip",
    ]);
    expect(body.results[0]?.before?.self).toMatchObject({
      health: 20,
      inLava: null,
      onFire: null,
      suffocating: null,
    });
    expect(body.results[0]?.before?.perception.nearbyHostiles).toBeUndefined();
    expect(body.results[3]?.after?.self.equipment.torso?.name).toBe(
      "diamond_chestplate",
    );
    expect(agent.inputs).toHaveLength(0);
  });

  it("uses all directions from one automatic sweep to acquire and equip a chest upgrade", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    const candidate = gearItem("diamond_helmet", 0);
    const chest = equipmentChestBlock(3);
    const emptySweep = emptyLookSweep();
    const lookSweep: PlayerBodyLookSweep = {
      ...emptySweep,
      directions: emptySweep.directions.map((view, directionIndex) => ({
        ...view,
        visibleBlocks:
          directionIndex === 0
            ? [
                {
                  name: chest.name,
                  position: {
                    x: chest.position.x,
                    y: chest.position.y,
                    z: chest.position.z,
                  },
                  distance: chest.distance,
                },
              ]
            : [],
      })),
    };
    body.observation = makeObservation({
      equipment: { head: null },
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after = before;
      switch (operation.kind) {
        case "look_sweep":
          return {
            ...fakeBody.result(
              operation,
              `automatic-equipment-sweep-${fakeBody.executed.length}`,
              "successful",
              after,
              before,
            ),
            lookSweep,
          };
        case "look":
          after = {
            ...before,
            perception: { ...before.perception, blocks: [chest] },
          };
          break;
        case "open_window":
          after = { ...before, window: chestWindow(candidate) };
          break;
        case "window_transfer": {
          const owned = gearItem(candidate.name, 9);
          after = {
            ...before,
            self: { ...before.self, inventory: [owned] },
            window: chestWindow(null, owned),
          };
          break;
        }
        case "window_close":
          after = { ...before, window: null };
          break;
        case "equip": {
          const owned = before.self.inventory.find(
            (item) => item.name === operation.item,
          );
          if (owned === undefined)
            throw new Error("Expected chest helmet in inventory");
          after = {
            ...before,
            self: {
              ...before.self,
              inventory: before.self.inventory.filter(
                (item) => item.name !== operation.item,
              ),
              equipment: {
                ...before.self.equipment,
                head: { ...owned, slot: 5 },
              },
            },
          };
          break;
        }
        default:
          throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `automatic-equipment-operation-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };

    await runtime.start();
    await eventually(() => body.executed.length > 0 || agent.inputs.length > 0);

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "look_sweep",
      "look",
      "open_window",
      "window_transfer",
      "window_close",
      "equip",
    ]);
    expect(body.executed[1]).toEqual({
      kind: "look",
      target: { x: 3.5, y: 64.5, z: 0.5 },
    });
    expect(body.observation.window).toBeNull();
    expect(body.observation.self.equipment.head?.name).toBe("diamond_helmet");
    expect(agent.inputs).toHaveLength(0);
  });

  it.each([
    ["empty hand", null],
    ["broken known weapon", gearItem("wooden_sword", 0, 0)],
  ] as const)(
    "starts a bounded sweep for an unowned weapon with complete armor (%s)",
    async (_gap, hand) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const agent = new FakeAgent([]);
      const runtime = createRuntime(store, body, agent);
      body.observation = makeObservation({ equipment: { hand } });
      body.executeHandler = async (operation, _signal, fakeBody) => {
        if (operation.kind !== "look_sweep")
          throw new Error(`Unexpected operation: ${operation.kind}`);
        return {
          ...fakeBody.result(
            operation,
            "unowned-weapon-equipment-sweep",
            "successful",
            fakeBody.observation,
            fakeBody.observation,
          ),
          lookSweep: emptyLookSweep(),
        };
      };

      await runtime.start();
      await eventually(() => body.executed.length > 0);

      expect(body.executed).toEqual([{ kind: "look_sweep" }]);
      expect(agent.inputs).toHaveLength(1);
    },
  );

  it("keeps a held tool out of the automatic equipment-gap sweep", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    body.observation = makeObservation({
      equipment: { hand: gearItem("diamond_pickaxe", 0) },
    });
    body.executeHandler = async (operation) => {
      throw new Error(`Unexpected operation: ${operation.kind}`);
    };

    await runtime.start();
    await eventually(() => agent.inputs.length > 0);

    expect(body.executed).toEqual([]);
  });

  it("fences repeated automatic miss sweeps but processes a newly visible gear drop immediately", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 60_000 }]);
    const runtime = createRuntime(store, body, agent);
    const candidate = gearItem("diamond_helmet", 9);
    body.observation = makeObservation({ equipment: { head: null } });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after = before;
      if (operation.kind === "look_sweep") {
        return {
          ...fakeBody.result(
            operation,
            `equipment-miss-sweep-${fakeBody.executed.length}`,
            "successful",
            after,
            before,
          ),
          lookSweep: emptyLookSweep(),
        };
      }
      if (operation.kind === "collect_item") {
        after = {
          ...before,
          self: { ...before.self, inventory: [candidate] },
          perception: {
            ...before.perception,
            entities: [],
            nearbyDroppedItems: makeNearbyDroppedItems([]),
          },
        };
      } else if (operation.kind === "equip") {
        after = {
          ...before,
          self: {
            ...before.self,
            inventory: before.self.inventory.filter(
              (item) => item.name !== operation.item,
            ),
            equipment: {
              ...before.self.equipment,
              head: { ...candidate, slot: 5 },
            },
          },
        };
      } else {
        throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `equipment-miss-operation-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };

    await runtime.start();
    await eventuallyWithFakeTimers(
      () => body.executed.length === 1 && agent.inputs.length === 1,
    );
    await vi.advanceTimersByTimeAsync(50_000);
    expect(body.executed).toEqual([{ kind: "look_sweep" }]);

    const drop = droppedItemEntity(91, 2, "diamond_helmet");
    body.observation = makeObservation({
      equipment: { head: null },
      entities: [drop],
      nearbyDroppedItems: makeNearbyDroppedItems([drop]),
    });
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "entities",
    });
    await vi.advanceTimersByTimeAsync(1_500);
    await eventuallyWithFakeTimers(() => body.executed.length === 3);

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "look_sweep",
      "collect_item",
      "equip",
    ]);
    expect(body.observation.self.equipment.head?.name).toBe("diamond_helmet");
    expect(agent.inputs).toHaveLength(1);
  });

  it("aborts an automatic equipment sweep immediately on owner stop", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    body.observation = makeObservation({ equipment: { head: null } });
    let sweepSignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (operation.kind !== "look_sweep")
        throw new Error(`Unexpected operation: ${operation.kind}`);
      sweepSignal = signal;
      return await new Promise((resolve) => {
        const finish = (): void =>
          resolve(
            fakeBody.result(
              operation,
              "stopped-equipment-sweep",
              "failed",
              fakeBody.observation,
            ),
          );
        if (signal?.aborted) finish();
        else signal?.addEventListener("abort", finish, { once: true });
      });
    };

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    await runtime.stop("Builder");

    expect(sweepSignal?.aborted).toBe(true);
    expect(body.executed).toEqual([{ kind: "look_sweep" }]);
    expect(store.snapshot().stopped).toBe(true);
    expect(agent.inputs).toHaveLength(0);
  });

  it("lets owner follow supersede a periodic equipment sweep before a found chest is rechecked", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 60_000 }]);
    const runtime = createRuntime(store, body, agent, undefined, 60_000);
    const pendingSweep = deferred<PlayerOperationResult>();
    let sweepSignal: AbortSignal | undefined;
    let sweepReleased = false;
    const emptySweep = emptyLookSweep();
    const candidateSweep: PlayerBodyLookSweep = {
      ...emptySweep,
      directions: emptySweep.directions.map((view, index) =>
        index === 2
          ? { ...view, visibleBlocks: [equipmentChestBlock(3, 3)] }
          : view,
      ),
    };
    const releaseSweep = (): void => {
      if (sweepReleased) return;
      sweepReleased = true;
      pendingSweep.resolve({
        ...body.result(
          { kind: "look_sweep" },
          "periodic-owner-race-sweep",
          "successful",
          body.observation,
        ),
        lookSweep: candidateSweep,
      });
    };
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (operation.kind === "look_sweep") {
        sweepSignal = signal;
        return pendingSweep.promise;
      }
      if (operation.kind === "follow_owner")
        return fakeBody.result(
          operation,
          "periodic-owner-race-follow",
          "successful",
          fakeBody.observation,
        );
      return fakeBody.result(
        operation,
        `unexpected-periodic-owner-race-${fakeBody.executed.length}`,
        "failed",
        null,
      );
    };

    try {
      await runtime.start();
      await eventuallyWithFakeTimers(
        () => agent.inputs.length === 1 && !runtime.status().thinking,
      );
      body.observation = makeObservation({ equipment: { head: null } });
      await vi.advanceTimersByTimeAsync(5_000);
      await eventuallyWithFakeTimers(
        () => body.executed[0]?.kind === "look_sweep",
      );

      const ownerTurn = runtime.receiveChat("Builder", "こっち来て");
      expect(sweepSignal?.aborted).toBe(true);
      releaseSweep();
      await ownerTurn;
      await eventuallyWithFakeTimers(() =>
        body.executed.some((operation) => operation.kind === "follow_owner"),
      );

      expect(body.executed.map((operation) => operation.kind)).toEqual([
        "look_sweep",
        "follow_owner",
      ]);
      expect(
        body.executed.some((operation) =>
          ["open_window", "window_transfer", "equip"].includes(operation.kind),
        ),
      ).toBe(false);
      expect(agent.inputs).toHaveLength(1);
    } finally {
      releaseSweep();
    }
  });

  it("lets owner follow interrupt a periodic food drop collection", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.foodNames.add("bread");
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 60_000 }]);
    const runtime = createRuntime(store, body, agent, undefined, 60_000);
    let collectSignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (operation.kind === "collect_item") {
        collectSignal = signal;
        return await new Promise<PlayerOperationResult>((resolve) => {
          const interrupted = (): void =>
            resolve(
              fakeBody.result(
                operation,
                "periodic-food-collection-interrupted",
                "interrupted",
                null,
              ),
            );
          if (signal?.aborted) interrupted();
          else signal?.addEventListener("abort", interrupted, { once: true });
        });
      }
      if (operation.kind === "follow_owner")
        return fakeBody.result(
          operation,
          "periodic-food-owner-follow",
          "successful",
          fakeBody.observation,
        );
      return fakeBody.result(
        operation,
        `unexpected-periodic-food-${fakeBody.executed.length}`,
        "failed",
        null,
      );
    };

    await runtime.start();
    await eventuallyWithFakeTimers(
      () => agent.inputs.length === 1 && !runtime.status().thinking,
    );
    body.observation = makeObservation({
      food: 12,
      nearbyDroppedItems: makeNearbyDroppedItems([
        droppedItemEntity(31, 1, "bread"),
      ]),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await eventuallyWithFakeTimers(() =>
      body.executed.some((operation) => operation.kind === "collect_item"),
    );

    const ownerTurn = runtime.receiveChat("Builder", "こっち来て");
    expect(collectSignal?.aborted).toBe(true);
    await ownerTurn;

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "collect_item",
      "follow_owner",
    ]);
    expect(agent.inputs).toHaveLength(1);
    expect(store.snapshot().goal?.title).toBe("オーナーに追従する");
  });

  it("does not start autonomous equipment upkeep when self health is unknown", async () => {
    const { store } = freshStore();
    const block: BodyVisibleBlock = {
      name: "minecraft:chest",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    body.observation = makeObservation({ health: null, blocks: [block] });

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);

    expect(body.executed).toHaveLength(0);
  });

  it("samples Body every five seconds during an active operation and stops polling on owner stop", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const pending = deferred<PlayerOperationResult>();
    body.executeHandler = async () => pending.promise;
    const agent = new FakeAgent([
      { ...emptyDecision(), plan: makeDecision([look]).plan, waitMs: 60_000 },
      { ...emptyDecision(), waitMs: 60_000 },
    ]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventuallyWithFakeTimers(() => body.executed.length === 1);
    const observationsBeforeTick = body.observeCalls;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(body.observeCalls).toBeGreaterThan(observationsBeforeTick);
    expect(body.executed).toHaveLength(1);
    expect(agent.inputs).toHaveLength(1);
    expect(agent.signals[0]?.aborted).toBe(false);

    const operation = body.executed[0];
    if (operation === undefined) throw new Error("Expected active operation");
    pending.resolve(
      body.result(operation, "active-look", "successful", body.observation),
    );
    await eventuallyWithFakeTimers(
      () => runtime.status().currentOperation === null,
    );
    await runtime.stop("Builder");
    const observationsAfterStop = body.observeCalls;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(body.observeCalls).toBe(observationsAfterStop);
    expect(await runtime.resume("Impostor")).toBe(false);
    expect(await runtime.resume("Builder")).toBe(true);
    const observationsAfterResume = body.observeCalls;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(body.observeCalls).toBeGreaterThan(observationsAfterResume);
    expect(agent.inputs).toHaveLength(2);
  });

  it.each(["open", "periodic", "periodic reserve", "dead end", "starving"])(
    "rechecks a visible zombie before an armored miner starts a meal (%s)",
    async (route) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      // The zombie remains visible down the tunnel even at a dead end.
      const cell = ({ x, y, z }: { x: number; y: number; z: number }) =>
        z === 0 && (y === 64 || y === 65) && (route !== "dead end" || x >= 0)
          ? "air"
          : "stone";
      const base = new FakeBody(store);
      const body = Object.assign(base, {
        trackContact:
          (id: number, within = 16) =>
          () =>
            base.observation.perception.nearbyHostiles?.entities.some(
              (m) => m.id === id && m.distance <= within,
            ) ?? false,
        worksite: () => ({ cell, targets: () => [] }),
      });
      const reserve = route === "periodic reserve";
      const periodic = route === "periodic" || reserve;
      const item = reserve ? "rotten_flesh" : "bread";
      const nutrition = reserve ? 4 : 5;
      body.foodNames.add(item);
      const zombie = hostileEntity(4, reserve ? 10 : 4.73);
      const food = route === "starving" ? 6 : reserve ? 15 : 19;
      const hungry = makeObservation({
        health: reserve ? 6 : 19,
        food,
        inventory: [foodItem(item, 9, 2)],
        equipment: {
          head: gearItem("iron_helmet", 5),
          torso: gearItem("iron_chestplate", 6),
          legs: gearItem("iron_leggings", 7),
          feet: gearItem("iron_boots", 8),
        },
        nearbyHostiles: makeNearbyHostiles([zombie]),
      });
      body.observation = periodic
        ? makeObservation({
            ...hungry.self,
            food: 20,
            nearbyHostiles: makeNearbyHostiles([]),
          })
        : hungry;
      const room = new ControlRoom(
        store,
        {
          block: cell,
          recipe: () => undefined,
          context: () => ({
            dimension: "overworld",
            position: body.observation.self.position,
            stock: { [item]: body.observation.self.inventory[0]?.count ?? 0 },
            day: 1,
            tick: 6000,
            away: true,
            health: body.observation.self.health ?? 0,
            food: body.observation.self.food ?? 0,
            rain: false,
          }),
        },
        {
          consult: vi.fn<CompanionAgent["consult"]>(),
          status: () =>
            ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
        },
      );
      vi.spyOn(room, "provision").mockReturnValue(undefined);
      body.executeHandler = async (op, _signal, fake) => {
        const before = fake.observation;
        const self = { ...before.self };
        if (op.kind === "move_to")
          self.position = { ...self.position, ...op.position };
        if (op.kind === "consume") {
          self.food = Math.min(20, food + nutrition);
          self.inventory = [foodItem(item, 9)];
        }
        const distance = Math.hypot(
          zombie.position.x - self.position.x,
          zombie.position.z - self.position.z,
        );
        fake.observation = {
          ...before,
          self,
          perception: {
            ...before.perception,
            nearbyHostiles: makeNearbyHostiles([{ ...zombie, distance }]),
          },
        };
        return fake.result(
          op,
          "meal-" + String(fake.executed.length),
          "successful",
          fake.observation,
          before,
        );
      };
      const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 20_000 }]);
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
      if (periodic) {
        await eventuallyWithFakeTimers(
          () =>
            agent.inputs.length === 1 &&
            !runtime.status().thinking &&
            runtime.status().nextWakeAt !== null,
        );
        expect(body.executed).toEqual([]);
        body.observation = hungry;
        await vi.advanceTimersByTimeAsync(5000);
        expect(agent.inputs).toHaveLength(1);
      }
      await vi.advanceTimersByTimeAsync(100);
      if (route === "starving") {
        expect(body.executed[0]?.kind).toBe("consume");
      } else if (route === "dead end") {
        expect(body.executed.map((op) => op.kind)).not.toContain("consume");
        expect(body.executed.map((op) => op.kind)).not.toContain("move_to");
      } else {
        expect(body.executed[0]?.kind).toBe("move_to");
        expect(body.observation.self.position.x).toBeLessThan(0);
      }
      await vi.advanceTimersByTimeAsync(6000);
      const meal = body.results.find((r) => r.operation.kind === "consume");
      expect(meal?.status).toBe("successful");
      if (route === "open" || periodic)
        expect(
          meal?.before?.perception.nearbyHostiles?.entities[0]?.distance,
        ).toBeGreaterThan(reserve ? 10 : 5);
      expect(meal?.after?.self.food).toBe(Math.min(20, food + nutrition));
      expect(meal?.after?.self.inventory[0]?.count).toBe(1);
    },
  );

  it.each([
    "first meal",
    "following",
    "gone",
    "replacement",
    "dead end",
    "locked",
    "starving",
  ])("limits extra escapes after a meal interruption (%s)", async (mode) => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const base = new FakeBody(store);
    let walks = 0;
    const cell = ({ x, y, z }: { x: number; y: number; z: number }) =>
      z === 0 &&
      (y === 64 || y === 65) &&
      (mode !== "dead end" ||
        !walks ||
        x >= Math.floor(base.observation.self.position.x))
        ? "air"
        : "stone";
    const body = Object.assign(base, {
      trackContact:
        (id: number, within = 16) =>
        () =>
          base.observation.perception.nearbyHostiles?.entities.some(
            (m) => m.id === id && m.distance <= within,
          ) ?? false,
      worksite: () => ({ cell, targets: () => [] }),
    });
    body.foodNames.add("bread");
    const zombie = hostileEntity(4, 7.5);
    body.observation = makeObservation({
      health: 19,
      food: mode === "starving" ? 7 : 19,
      inventory: [foodItem("bread", 9, 2)],
      equipment: {
        head: gearItem("iron_helmet", 5),
        torso: gearItem("iron_chestplate", 6),
        legs: gearItem("iron_leggings", 7),
        feet: gearItem("iron_boots", 8),
      },
      nearbyHostiles: makeNearbyHostiles([zombie]),
    });
    const room = new ControlRoom(
      store,
      {
        block: cell,
        recipe: () => undefined,
        context: () => ({
          dimension: "overworld",
          position: body.observation.self.position,
          stock: { bread: body.observation.self.inventory[0]?.count ?? 0 },
          day: 1,
          tick: 6000,
          away: true,
          health: 19,
          food: body.observation.self.food ?? 0,
          rain: false,
        }),
      },
      {
        consult: vi.fn<CompanionAgent["consult"]>(),
        status: () => ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
      },
    );
    vi.spyOn(room, "provision").mockReturnValue(undefined);
    const permits = room.permits.bind(room);
    vi.spyOn(room, "permits").mockImplementation((op, dimension) =>
      mode === "locked" && walks > 0 && op.kind === "move_to"
        ? false
        : permits(op, dimension),
    );
    const dispatch = vi.spyOn(body as PlayerBody, "execute");
    let interrupted = false;
    body.executeHandler = async (op, signal, fake) => {
      const before = fake.observation;
      const self = { ...before.self };
      const id = "meal-" + String(fake.executed.length);
      let nearbyHostiles = before.perception.nearbyHostiles;
      if (op.kind === "consume" && !interrupted && mode !== "first meal") {
        const watch = dispatch.mock.calls.at(-1)?.[3]?.watchMeal;
        const close = hostileEntity(zombie.id, 4.73);
        // Install the active operation before simulating the next physics tick.
        await Promise.resolve();
        fake.observation = {
          ...before,
          perception: {
            ...before.perception,
            nearbyHostiles: makeNearbyHostiles([close]),
          },
        };
        if (watch?.accept(close.name, close.distance, 0))
          watch.interrupt(close.id);
        interrupted = signal?.aborted === true;
        if (interrupted)
          return fake.result(op, id, "interrupted", null, before);
      }
      if (op.kind === "move_to") {
        walks++;
        self.position = { ...self.position, ...op.position };
        if (mode === "starving") self.food = 6;
        // The same gap even after a second escape must not starve the miner.
        const mob = {
          ...zombie,
          id: mode === "replacement" ? 5 : zombie.id,
          position: { ...self.position, x: self.position.x + 7.5 },
        };
        nearbyHostiles = makeNearbyHostiles(mode === "gone" ? [] : [mob]);
      }
      if (op.kind === "consume") {
        self.food = Math.min(20, (self.food ?? 0) + 5);
        self.inventory = [foodItem("bread", 9)];
      }
      fake.observation = {
        ...before,
        self,
        perception: { ...before.perception, nearbyHostiles },
      };
      return fake.result(op, id, "successful", fake.observation, before);
    };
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
    const finish = body.results.findIndex(
      (r) => r.operation.kind === "consume" && r.status === "successful",
    );
    const meal = body.results[finish];
    expect(meal?.after?.self.inventory[0]?.count).toBe(1);
    expect(meal?.after?.self.food).toBe(mode === "starving" ? 11 : 20);
    const sequence = body.results.slice(0, finish + 1);
    const moves = sequence.filter((r) => r.operation.kind === "move_to");
    expect(sequence[0]?.operation.kind).toBe("consume");
    expect(sequence[0]?.status).toBe(
      mode === "first meal" ? "successful" : "interrupted",
    );
    expect(sequence.filter((r) => r.operation.kind === "consume")).toHaveLength(
      mode === "first meal" ? 1 : 2,
    );
    expect(moves).toHaveLength(
      mode === "first meal" ? 0 : mode === "following" ? 2 : 1,
    );
    for (const move of moves) {
      expect(move.status).toBe("successful");
      expect(move.after?.self.position.x).toBeLessThan(
        move.before?.self.position.x ?? -Infinity,
      );
    }
  });

  it("makes space before eating when a pack is already in reach, then resumes the meal", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), {
      trackContact: () => () => true,
    });
    body.foodNames.add("bread");
    const hungry = {
      health: 9.3,
      food: 17,
      inventory: [foodItem("bread", 9, 2)],
    };
    body.observation = makeObservation({
      ...hungry,
      nearbyHostiles: makeNearbyHostiles([
        hostileEntity(4, 2.9),
        hostileEntity(3, 1.8),
      ]),
    });
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([emptyDecision()]),
    );
    await runtime.start();
    await vi.advanceTimersByTimeAsync(300);
    expect(body.executed[0]).toEqual({ kind: "attack", entityId: 3 });
    expect(body.executed.map((a) => a.kind)).not.toContain("consume");
    body.observation = makeObservation(hungry);
    await vi.advanceTimersByTimeAsync(1500);
    expect(body.executed.map((a) => a.kind)).toContain("consume");
  });
  it.each(["skeleton", "pillager", "witch", "zombie"])(
    "eats even while exposed to %s when defense has no action",
    async (name) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      const body = new FakeBody(store);
      body.foodNames.add("bread");
      const hungry = {
        health: 7.3,
        food: 17,
        inventory: [foodItem("bread", 9, 2)],
      };
      body.observation = makeObservation({
        ...hungry,
        nearbyHostiles: makeNearbyHostiles([
          { ...hostileEntity(3, name === "zombie" ? 3 : 12), name },
        ]),
      });
      const agent = new FakeAgent([emptyDecision()]);
      const runtime = createRuntime(store, body, agent);
      await runtime.start();
      await vi.advanceTimersByTimeAsync(5100);
      expect(body.executed.map((a) => a.kind)).toContain("consume");
      body.observation = makeObservation(hungry);
      await vi.advanceTimersByTimeAsync(5100);
      expect(body.executed.map((a) => a.kind)).toContain("consume");
      await runtime.shutdown();
    },
  );
  it.each([2, 18])(
    "only checks gear in reach while healing after eating (%i blocks)",
    async (distance) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      const body = new FakeBody(store);
      body.foodNames.add("bread");
      body.observation = makeObservation({
        health: 6,
        food: 15,
        inventory: [foodItem("bread", 9)],
      });
      body.executeHandler = async (op, _signal, fake) => {
        const before = fake.observation;
        const after = makeObservation({
          health: 6,
          food: 20,
          blocks: [equipmentChestBlock(distance)],
        });
        fake.observation = after;
        return fake.result(op, "meal-chest", "successful", after, before);
      };
      const runtime = createRuntime(
        store,
        body,
        new FakeAgent([emptyDecision()]),
      );
      await runtime.start();
      await vi.advanceTimersByTimeAsync(3000);
      const sequence = body.executed.map((op) => op.kind);
      expect(sequence[0]).toBe("consume");
      expect(sequence.includes("open_window")).toBe(distance === 2);
      expect(sequence).not.toContain("move_to");
      await runtime.shutdown();
    },
  );

  it("consumes known inventory food below full hunger and avoids model judgment", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.foodNames.add("bread");
    body.observation = makeObservation({
      food: 12,
      inventory: [foodItem("bread", 9, 2)],
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      if (operation.kind !== "consume")
        throw new Error("Expected one food consume operation");
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: {
          ...before.self,
          food: 16,
          inventory: [foodItem("bread", 9, 1)],
        },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "food-consume",
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.results.length === 1);

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "consume",
    ]);
    expect(body.observation.self.food).toBe(16);
    expect(body.observation.self.inventory[0]?.count).toBe(1);
    expect(agent.inputs).toHaveLength(0);
  });

  it("reassesses and resumes eating when a shooter appears during food pickup", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const apple = droppedItemEntity(98, 2, "apple", 1);
    body.foodNames.add("apple");
    body.observation = makeObservation({
      health: 14,
      food: 17,
      entities: [apple],
      nearbyDroppedItems: makeNearbyDroppedItems([apple]),
    });
    body.executeHandler = async (operation, _signal, b) => {
      const before = b.observation;
      b.observation = makeObservation({
        health: 14,
        food: 17,
        inventory: [foodItem("apple", 9)],
        nearbyHostiles: makeNearbyHostiles([
          { ...hostileEntity(3, 10), name: "skeleton" },
        ]),
      });
      return b.result(
        operation,
        "pickup-exposed",
        "successful",
        b.observation,
        before,
      );
    };
    const observation = vi.spyOn(body, "observe");
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([emptyDecision()]),
      undefined,
      10000,
    );
    await runtime.start();
    await vi.advanceTimersByTimeAsync(20);
    expect(body.executed.map((o) => o.kind)).toEqual(["collect_item"]);
    observation.mockClear();
    await vi.advanceTimersByTimeAsync(350);
    expect(observation).toHaveBeenCalled();
    expect(body.executed.map((o) => o.kind)).toContain("consume");
    await runtime.shutdown();
  });

  it("collects a nearby known food drop before consuming it", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const apple = droppedItemEntity(98, 2, "apple", 1);
    body.foodNames.add("apple");
    body.observation = makeObservation({
      food: 12,
      entities: [apple],
      nearbyDroppedItems: makeNearbyDroppedItems([apple]),
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after =
        operation.kind === "collect_item"
          ? {
              ...before,
              self: {
                ...before.self,
                inventory: [foodItem("apple", 9)],
              },
              perception: {
                ...before.perception,
                entities: [],
                nearbyDroppedItems: makeNearbyDroppedItems([]),
              },
            }
          : operation.kind === "consume"
            ? {
                ...before,
                self: {
                  ...before.self,
                  food: 16,
                  inventory: [],
                },
              }
            : undefined;
      if (after === undefined)
        throw new Error(`Unexpected operation: ${operation.kind}`);
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `food-drop-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 2);

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "collect_item",
      "consume",
    ]);
    expect(body.observation.self.food).toBe(16);
    expect(agent.inputs).toHaveLength(0);
    await runtime.stop("Builder");
  });

  it("changes source after a pickup injury even when the next fruit has another id", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const first = new FakeBody(store);
    first.observation = makeObservation({
      entities: [droppedItemEntity(8, 2)],
    });
    first.executeHandler = async (op, _, b) =>
      b.result(op, "hurt", "interrupted", makeObservation({ health: 3 }));
    const a = createRuntime(store, first, new FakeAgent([emptyDecision()]));
    await a.start();
    await eventuallyWithFakeTimers(() => first.results.length > 0);
    await a.shutdown();

    const choose = async (food: number, health: number, other = false) => {
      const body = new FakeBody(store);
      body.foodNames.add("sweet_berries");
      body.foodNames.add("rotten_flesh");
      body.observation = makeObservation({
        food,
        health,
        inventory: [foodItem("rotten_flesh", 9, 6)],
        nearbyDroppedItems: makeNearbyDroppedItems([
          droppedItemEntity(91, 2, "sweet_berries"),
          ...(other ? [droppedItemEntity(92, 8, "sweet_berries")] : []),
        ]),
      });
      const agent = new FakeAgent([emptyDecision()]);
      const runtime = createRuntime(store, body, agent);
      await runtime.start();
      await eventuallyWithFakeTimers(
        () => body.executed.length > 0 || agent.inputs.length > 0,
      );
      await runtime.shutdown();
      return body.executed[0];
    };
    expect(await choose(17, 3, true)).toEqual({
      kind: "collect_item",
      entityId: 92,
    });
    expect(await choose(17, 3)).toEqual({
      kind: "consume",
      item: "rotten_flesh",
    });
    expect(await choose(20, 3)).toBeUndefined();
    expect(await choose(17, 15)).toEqual({
      kind: "collect_item",
      entityId: 91,
    });
    await vi.advanceTimersByTimeAsync(301000);
    expect(await choose(17, 3)).toEqual({ kind: "collect_item", entityId: 91 });
  });

  it.each([4, 9.3, 11.9])(
    "rechecks held emergency food at %s health with unchanged inventory and hunger",
    async (health) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      const body = new FakeBody(store);
      body.foodNames.add("rotten_flesh");
      const hunger = { food: 15, inventory: [foodItem("rotten_flesh", 9, 6)] };
      body.observation = makeObservation({ ...hunger, health: 12 });
      body.executeHandler = async (operation, _signal, fake) => {
        const before = fake.observation;
        fake.observation = makeObservation({
          health,
          food: 19,
          inventory: [foodItem("rotten_flesh", 9, 5)],
        });
        return fake.result(
          operation,
          "emergency",
          "successful",
          fake.observation,
          before,
        );
      };
      const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 60000 }]);
      const runtime = createRuntime(store, body, agent);
      await runtime.start();
      await eventuallyWithFakeTimers(() => agent.inputs.length === 1);
      expect(body.executed).toEqual([]);
      const injured = makeObservation({ ...hunger, health });
      body.observation = {
        ...injured,
        self: { ...injured.self, inWater: true },
      };
      await vi.advanceTimersByTimeAsync(5100);
      expect(body.executed).toEqual([]);
      body.observation = makeObservation({
        ...hunger,
        health,
        nearbyHostiles: makeNearbyHostiles([hostileEntity(3, 3)]),
      });
      await vi.advanceTimersByTimeAsync(5100);
      expect(body.executed).toEqual([]);
      body.observation = injured;
      await vi.advanceTimersByTimeAsync(5100);
      expect(body.executed).toEqual([
        { kind: "consume", item: "rotten_flesh" },
      ]);
      await vi.advanceTimersByTimeAsync(5100);
      expect(body.executed).toHaveLength(1);
      await runtime.shutdown();
    },
  );

  it("searches ordinary food before consuming held rotten flesh", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const rotten = foodItem("rotten_flesh", 9);
    const appleDrop = droppedItemEntity(98, 2, "apple", 1);
    body.foodNames.add("rotten_flesh");
    body.foodNames.add("apple");
    body.observation = makeObservation({
      food: 12,
      health: 4,
      inventory: [rotten],
      entities: [appleDrop],
      nearbyDroppedItems: makeNearbyDroppedItems([appleDrop]),
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after: PlayerBodyObservation;
      if (operation.kind === "collect_item") {
        after = {
          ...before,
          self: {
            ...before.self,
            inventory: [rotten, foodItem("apple", 10)],
          },
          perception: {
            ...before.perception,
            entities: [],
            nearbyDroppedItems: makeNearbyDroppedItems([]),
          },
        };
      } else if (operation.kind === "consume") {
        after = {
          ...before,
          self: { ...before.self, food: 16, inventory: [rotten] },
        };
      } else {
        throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `food-rotten-drop-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };
    const runtime = createRuntime(store, body, new FakeAgent([]));

    await runtime.start();
    await eventually(() => body.results.length === 2);

    expect(body.executed).toEqual([
      { kind: "collect_item", entityId: 98 },
      { kind: "consume" },
    ]);
    expect(body.observation.self.food).toBe(16);
    expect(body.observation.self.inventory).toContainEqual(rotten);
    await runtime.stop("Builder");
  });

  it("uses held rotten flesh only after a bounded low-hunger search and records why", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const rotten = foodItem("rotten_flesh", 9);
    body.foodNames.add("rotten_flesh");
    body.observation = makeObservation({ food: 6, inventory: [rotten] });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: { ...before.self, food: 10, inventory: [] },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "rotten-last-resort",
        "successful",
        after,
        before,
      );
    };
    const runtime = createRuntime(store, body, new FakeAgent([]));

    await runtime.start();
    await eventually(() => body.results.length === 1);

    expect(body.executed).toEqual([{ kind: "consume", item: "rotten_flesh" }]);
    expect(store.snapshot().lastOutcome?.expectedOutcome).toContain(
      "bounded ordinary-food search",
    );
    expect(store.snapshot().lastOutcome?.expectedOutcome).toContain("food=6");
    expect(store.snapshot().lastOutcome?.expectedOutcome).toContain(
      "health=20",
    );
    expect(store.snapshot().lastOutcome?.expectedOutcome).toContain(
      "truncated=false",
    );
    await runtime.stop("Builder");
  });

  it.each(["water", "low oxygen", "above threshold"] as const)(
    "uses hunger to decide on held rotten flesh with %s",
    async (condition) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      body.foodNames.add("rotten_flesh");
      const base = makeObservation({
        food: condition === "above threshold" ? 7 : 6,
        inventory: [foodItem("rotten_flesh", 9)],
      });
      body.observation = {
        ...base,
        self: {
          ...base.self,
          ...(condition === "water"
            ? { inWater: true }
            : condition === "low oxygen"
              ? { oxygen: 5 }
              : {}),
        },
      };
      const agent = new FakeAgent([emptyDecision()]);
      const runtime = createRuntime(store, body, agent);

      await runtime.start();
      await eventually(() => agent.inputs.length === 1);

      expect(body.executed.map((op) => op.kind)).toEqual(
        condition === "above threshold" ? [] : ["consume"],
      );
      await runtime.stop("Builder");
    },
  );

  it("leaves live fish in their chest even when the registry claims nutrition", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.foodNames.add("cod_bucket");
    body.observation = makeObservation({
      food: 17,
      blocks: [equipmentChestBlock(1)],
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        window:
          operation.kind === "open_window"
            ? chestWindow(foodItem("cod_bucket", 0))
            : null,
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "fish-" + String(fakeBody.executed.length),
        "successful",
        after,
        before,
      );
    };
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([emptyDecision()]),
    );
    await runtime.start();
    await eventually(() =>
      body.executed.some((op) => op.kind === "window_close"),
    );
    // Food and equipment may independently inspect the same container.
    expect(
      body.executed.every(
        (op) => op.kind === "open_window" || op.kind === "window_close",
      ),
    ).toBe(true);
    expect(body.observation.window).toBeNull();
    await runtime.stop("Builder");
  });

  it("uses the shared reachable-chest path to acquire and consume food", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const apple = foodItem("apple", 0);
    const rotten = foodItem("rotten_flesh", 9);
    body.foodNames.add("apple");
    body.foodNames.add("rotten_flesh");
    body.observation = makeObservation({
      food: 12,
      inventory: [rotten],
      blocks: [equipmentChestBlock(1)],
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after: PlayerBodyObservation;
      switch (operation.kind) {
        case "open_window":
          after = { ...before, window: chestWindow(apple) };
          break;
        case "window_transfer": {
          const owned = foodItem("apple", 9);
          after = {
            ...before,
            self: { ...before.self, inventory: [rotten, owned] },
            window: chestWindow(null, owned),
          };
          break;
        }
        case "window_close":
          after = { ...before, window: null };
          break;
        case "consume":
          after = {
            ...before,
            self: {
              ...before.self,
              food: 16,
              inventory: [rotten],
            },
          };
          break;
        default:
          throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `food-chest-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 4);

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "open_window",
      "window_transfer",
      "window_close",
      "consume",
    ]);
    expect(body.observation.window).toBeNull();
    expect(body.observation.self.food).toBe(16);
    expect(body.observation.self.inventory).toContainEqual(rotten);
    expect(agent.inputs).toHaveLength(0);
    await runtime.stop("Builder");
  });

  it("stops food upkeep when chest cleanup is unconfirmed, then retries after a fresh closed-window observation", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const apple = foodItem("apple", 0);
    body.foodNames.add("apple");
    body.observation = makeObservation({
      food: 12,
      blocks: [equipmentChestBlock(1)],
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after = before;
      let status: "successful" | "failed" = "successful";
      switch (operation.kind) {
        case "open_window":
          after = { ...before, window: chestWindow(apple) };
          break;
        case "window_transfer": {
          const owned = foodItem("apple", 9);
          after = {
            ...before,
            self: { ...before.self, inventory: [owned] },
            window: chestWindow(null, owned),
          };
          break;
        }
        case "window_close":
          status = "failed";
          break;
        case "consume":
          after = {
            ...before,
            self: { ...before.self, food: 16, inventory: [] },
            window: null,
          };
          break;
        default:
          throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `food-cleanup-${fakeBody.executed.length}`,
        status,
        after,
        before,
      );
    };
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(
      () => body.executed.length >= 4 && !runtime.status().thinking,
    );

    expect(
      body.executed.filter(
        (operation) =>
          operation.kind === "collect_item" || operation.kind === "consume",
      ),
    ).toEqual([]);
    expect(body.observation.window).not.toBeNull();
    expect(body.observation.self.inventory).toContainEqual(
      foodItem("apple", 9),
    );

    body.observation = { ...body.observation, window: null };
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "inventory",
    });
    await eventually(
      () => body.executed.some((operation) => operation.kind === "consume"),
      5_000,
    );

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "open_window",
      "window_transfer",
      "window_close",
      "window_close",
      "consume",
    ]);
    expect(body.observation.self.food).toBe(16);
    expect(body.observation.window).toBeNull();
    await runtime.stop("Builder");
  });

  it("tries the sixth food drop after five visible targets fail once", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const drops = Array.from({ length: 6 }, (_, index) =>
      droppedItemEntity(301 + index, index + 1, "apple"),
    );
    const visibleDrops = [...drops, droppedItemEntity(399, 0.25, "stone")];
    body.foodNames.add("apple");
    body.observation = makeObservation({
      food: 12,
      entities: visibleDrops,
      nearbyDroppedItems: makeNearbyDroppedItems(visibleDrops),
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      if (operation.kind === "collect_item" && operation.entityId !== 306)
        return fakeBody.result(
          operation,
          `food-drop-failed-${operation.entityId}`,
          "failed",
          before,
          before,
        );
      let after: PlayerBodyObservation;
      if (operation.kind === "collect_item") {
        const remaining = drops.filter(
          (drop) => drop.id !== operation.entityId,
        );
        after = {
          ...before,
          self: { ...before.self, inventory: [foodItem("apple", 9)] },
          perception: {
            ...before.perception,
            entities: remaining,
            nearbyDroppedItems: makeNearbyDroppedItems(remaining),
          },
        };
      } else if (operation.kind === "consume") {
        after = {
          ...before,
          self: { ...before.self, food: 16, inventory: [] },
        };
      } else {
        throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `food-drop-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent, undefined, 10_000);

    await runtime.start();
    const collectedIds = () =>
      body.executed
        .filter((operation) => operation.kind === "collect_item")
        .map((operation) => operation.entityId);
    for (let attempt = 0; attempt < 1_000; attempt += 1) {
      if (collectedIds().length >= 6 && !runtime.status().thinking) break;
      await Promise.resolve();
    }
    expect(collectedIds()).toEqual([301, 302, 303, 304, 305, 399]);

    await vi.advanceTimersByTimeAsync(5_000);
    await eventuallyWithFakeTimers(() => collectedIds().includes(306));

    expect(collectedIds()).toEqual([301, 302, 303, 304, 305, 399, 306]);
    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "collect_item",
      "collect_item",
      "collect_item",
      "collect_item",
      "collect_item",
      "collect_item",
      "collect_item",
      "consume",
    ]);
    expect(body.observation.self.food).toBe(16);
    await runtime.stop("Builder");
  });

  it("schedules the normal wake after startup food upkeep without model polling", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.foodNames.add("bread");
    body.observation = makeObservation({
      food: 12,
      inventory: [foodItem("bread", 9)],
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: { ...before.self, food: 16, inventory: [] },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "food-wake",
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 20_000 }]);
    const runtime = createRuntime(store, body, agent, undefined, 10_000);

    await runtime.start();
    await vi.advanceTimersByTimeAsync(0);
    for (let attempt = 0; attempt < 100 && body.results.length === 0; attempt++)
      await Promise.resolve();
    expect(body.results).toHaveLength(1);
    expect(runtime.status().wakeReason).toBe(
      "food upkeep completed; continue after a fresh observation",
    );
    expect(agent.inputs).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(agent.inputs).toHaveLength(0);
    expect(body.executed).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000);
    await eventuallyWithFakeTimers(() => agent.inputs.length === 1);

    expect(agent.inputs).toHaveLength(1);
    await runtime.stop("Builder");
  });

  it.each([
    { meal: "bread", health: 10, food: 17, lock: "", cover: true },
    { meal: "bread", health: 12, food: 17, lock: "", cover: true },
    { meal: "rotten_flesh", health: 12, food: 17, lock: "", cover: false },
    { meal: "rotten_flesh", health: 11, food: 17, lock: "", cover: true },
    { meal: "rotten_flesh", health: 10, food: 17, lock: "", cover: true },
    { meal: "rotten_flesh", health: 10, food: 18, lock: "", cover: false },
    { meal: "rotten_flesh", health: 10, food: 17, lock: "place", cover: false },
    { meal: "rotten_flesh", health: 10, food: 17, lock: "equip", cover: false },
  ])(
    "screens a dead-end meal from an archer ($meal, health $health, food $food, lock '$lock')",
    async ({ meal, health, food, lock, cover }) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      store.writeRoom(roomSchema.parse({ locks: lock ? [lock] : [] }));
      // The only open corridor leads straight towards the shooter.
      let height = 0;
      const block = ({ x, y, z }: { x: number; y: number; z: number }) => {
        if (z !== 0 || x < 0 || y < 64 || y > 65) return "stone";
        return x === 2 && y < 64 + height ? "cobblestone" : "air";
      };
      const body = Object.assign(new FakeBody(store), {
        worksite: () => ({ cell: block, targets: () => [] }),
      });
      body.foodNames.add(meal);
      body.foodNames.add("rotten_flesh");
      const view = () =>
        makeObservation({
          health,
          food,
          inventory: [
            foodItem(meal, 9),
            ...(meal === "bread" ? [foodItem("rotten_flesh", 11)] : []),
            ...(height < 2 ? [foodItem("cobblestone", 10, 2 - height)] : []),
          ],
          nearbyHostiles: makeNearbyHostiles(
            height < 2 ? [{ ...hostileEntity(3, 9), name: "skeleton" }] : [],
          ),
        });
      body.observation = view();
      const room = new ControlRoom(
        store,
        {
          block,
          recipe: () => undefined,
          context: () => ({
            dimension: "overworld",
            position: { x: 0, y: 64, z: 0 },
            stock: { rotten_flesh: 1, [meal]: 1, cobblestone: 2 - height },
            day: 1,
            tick: 1,
            away: true,
            health,
            food,
            rain: false,
          }),
        },
        {
          consult: vi.fn<CompanionAgent["consult"]>(),
          status: () =>
            ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
        },
      );
      vi.spyOn(room, "provision").mockReturnValue(undefined);
      body.executeHandler = async (op) => {
        const before = body.observation;
        if (op.kind === "place") {
          height++;
          body.observation = view();
        }
        return body.result(
          op,
          "cover-" + String(body.executed.length),
          "successful",
          body.observation,
          before,
        );
      };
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
      await vi.advanceTimersByTimeAsync(1200);
      expect(body.observeCalls).toBeGreaterThan(0);
      expect(body.executed.filter((op) => op.kind === "place")).toEqual(
        cover
          ? [64, 65].map((y) => ({
              kind: "place",
              item: "cobblestone",
              face: "up",
              position: { x: 2, y, z: 0 },
            }))
          : [],
      );
      if (cover) {
        const actions = body.executed.filter(
          (op) =>
            op.kind === "consume" ||
            op.kind === "place" ||
            op.kind === "move_to",
        );
        expect(actions.slice(0, 2).map((op) => op.kind)).toEqual([
          "place",
          "place",
        ]);
        expect(actions[2]).toEqual(
          meal === "bread"
            ? { kind: "consume" }
            : { kind: "consume", item: "rotten_flesh" },
        );
      }
      await runtime.shutdown();
    },
  );

  it.each([
    "near",
    "gone",
    "blocked",
    "full",
    "empty",
    "empty-gone",
    "empty-fed",
    "empty-spawn",
    "empty-spawn-gone",
  ])(
    "distinguishes a blind bend from the end of a melee pursuit before eating (%s)",
    async (mode) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      const base = new FakeBody(store);
      const body = Object.assign(base, {
        trackContact: () => () => !mode.endsWith("gone"),
        worksite: () => ({
          cell: ({ x, y, z }: { x: number; y: number; z: number }) =>
            y === 63 ||
            (mode === "blocked" &&
              base.executed.length > 0 &&
              (x !== -6 || z !== 0))
              ? "stone"
              : "air",
          targets: () => [],
        }),
      });
      const recovered = mode === "empty-fed" || mode.startsWith("empty-spawn");
      const hungry = {
        health: recovered ? 20 : 11,
        food: mode === "full" || recovered ? 20 : 17,
        inventory: mode.startsWith("empty") ? [] : [foodItem("bread", 9, 2)],
      };
      body.foodNames.add("bread");
      body.observation = makeObservation({
        ...hungry,
        nearbyHostiles: makeNearbyHostiles([hostileEntity(4, 2)]),
      });
      const room = new ControlRoom(
        store,
        {
          block: () => "air",
          recipe: () => undefined,
          context: () => ({
            dimension: "overworld",
            position: { x: 0, y: 64, z: 0 },
            stock: {},
            day: 1,
            tick: 1,
            away: true,
            health: recovered ? 20 : 11,
            food: hungry.food,
            rain: false,
          }),
        },
        {
          consult: vi.fn<CompanionAgent["consult"]>(),
          status: () =>
            ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
        },
      );
      vi.spyOn(room, "provision").mockReturnValue(undefined);
      body.executeHandler = async (op) => {
        const before = body.observation;
        const next = makeObservation(
          op.kind === "consume"
            ? { food: 20, inventory: [foodItem("bread", 9)] }
            : hungry,
        );
        body.observation = {
          ...next,
          self: {
            ...next.self,
            position: {
              ...next.self.position,
              x: body.executed.length === 1 ? -6 : -12,
            },
          },
        };
        return body.result(
          op,
          "turn-" + String(body.executed.length),
          "successful",
          body.observation,
          before,
        );
      };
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
      if (mode.startsWith("empty-spawn")) {
        const at = new Date().toISOString();
        body.emit({ type: "bot_respawn", at, deathAt: at });
      }
      await vi.advanceTimersByTimeAsync(1800);
      const kinds = body.executed.map((op) => op.kind);
      expect(kinds).toEqual(
        mode === "near"
          ? ["move_to", "move_to", "consume"]
          : mode === "empty" || mode === "empty-spawn"
            ? ["move_to", "move_to"]
            : mode === "full" || mode.startsWith("empty")
              ? ["move_to"]
              : ["move_to", "consume"],
      );
      await runtime.shutdown();
    },
  );

  it.each(["contact lost", "time elapsed", "owner request", "open wall"])(
    "resumes after a sheltered escape on %s",
    async (reason) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      let live = true;
      const wall = reason === "open wall";
      const body = Object.assign(new FakeBody(store), {
        worksite: () => ({
          cell: ({ x, y }: { x: number; y: number }) =>
            y === 63 || (wall && x === -3) ? "stone" : "air",
          targets: () => [],
          sheltered: () => !wall,
        }),
        trackContact: vi.fn(() => () => live),
      });
      body.observation = makeObservation({
        nearbyHostiles: makeNearbyHostiles([
          { ...hostileEntity(55, 9), name: "witch" },
        ]),
      });
      const agent = new FakeAgent([emptyDecision()]);
      const room = new ControlRoom(
        store,
        {
          block: () => "air",
          recipe: () => undefined,
          context: () => ({
            dimension: "overworld",
            position: { x: 0, y: 64, z: 0 },
            stock: {},
            day: 1,
            tick: 1,
            away: true,
            health: 20,
            food: 20,
            rain: false,
          }),
        },
        {
          consult: vi.fn<CompanionAgent["consult"]>(),
          status: () =>
            ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
        },
      );
      const supply = vi.spyOn(room, "provision").mockReturnValue(undefined);
      body.executeHandler = async (op) => {
        const before = body.observation;
        body.observation = makeObservation();
        if (wall) Object.assign(body.observation.self.position, { x: -5.5 });
        return body.result(
          op,
          "escape",
          "successful",
          body.observation,
          before,
        );
      };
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
      expect(body.trackContact).toHaveBeenCalledWith(55, 16);
      expect(body.executed.map((op) => op.kind)).toEqual(["move_to"]);
      expect(supply.mock.calls.some((call) => call[3])).toBe(true);
      expect(agent.inputs).toHaveLength(0);
      if (reason === "owner request") {
        await runtime.receiveChat("Builder", "木材を集めて");
        expect(store.work()?.owner).toBe(true);
      } else {
        if (wall || reason === "contact lost") live = false;
        await vi.advanceTimersByTimeAsync(
          wall || reason === "contact lost" ? 3000 : 56000,
        );
        expect(agent.inputs.length).toBeGreaterThan(0);
      }
      await runtime.stop("Builder");
    },
  );

  it.each([
    { mode: "manual", locks: [], uses: 0 },
    { mode: "pause", locks: [], uses: 0 },
    { mode: "queue", locks: [], uses: 0 },
    { mode: "auto", locks: ["use"], uses: 0 },
    { mode: "auto", locks: [], uses: 1 },
  ])(
    "honors indoor interaction permissions in $mode with locks $locks",
    async ({ mode, locks, uses }) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      store.writeRoom({ mode, locks });
      const body = new FakeBody(store);
      const position = { x: 1, y: 64, z: 0 };
      const room = new ControlRoom(
        store,
        {
          block: () => "air",
          recipe: () => undefined,
          context: () => ({
            dimension: "overworld",
            position,
            stock: {},
            day: 1,
            tick: 1,
            away: true,
            health: 20,
            food: 20,
            rain: false,
          }),
        },
        {
          consult: vi.fn<CompanionAgent["consult"]>(),
          status: () =>
            ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
        },
      );
      let open = true;
      body.indoorDoor = (permit) => {
        if (!open || !permit(position)) return;
        open = false;
        return { position, canClose: () => true, closed: () => true };
      };
      const recorder = new Recorder();
      const events = vi.spyOn(recorder, "event");
      const runtime = new CompanionRuntime({
        recorder,
        ownerUsername: "Builder",
        store,
        body,
        room,
        agent: new FakeAgent([{ ...emptyDecision(), waitMs: 20000 }]),
        say: async () => undefined,
      });
      runtimes.push(runtime);
      await runtime.start();
      await vi.advanceTimersByTimeAsync(5500);
      expect(body.executed.map((op) => op.kind)).toEqual(uses ? ["use"] : []);
      expect(
        events.mock.calls.some(([, label]) => label.includes("閉鎖を選択")),
      ).toBe(uses === 1);
      expect(
        events.mock.calls.some(([, label]) => label.includes("閉鎖を確認")),
      ).toBe(uses === 1);
      await runtime.stop("Builder");
      recorder.close();
    },
  );

  it("closes a newly opened entrance during idle time without inference or rescheduling and respects stop", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 20_000 }]);
    const runtime = createRuntime(store, body, agent, undefined, 10_000);
    await runtime.start();
    await eventuallyWithFakeTimers(
      () =>
        agent.inputs.length === 1 &&
        !runtime.status().thinking &&
        runtime.status().nextWakeAt !== null,
    );
    const wake = runtime.status().nextWakeAt;
    const position = { x: 1, y: 64, z: 0 };
    body.indoorDoor = (permit) =>
      permit(position)
        ? { position, canClose: () => true, closed: () => true }
        : undefined;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(body.executed).toEqual([
      { kind: "use", target: { kind: "block", position } },
    ]);
    expect(agent.inputs).toHaveLength(1);
    expect(runtime.status().nextWakeAt).toBe(wake);
    expect(store.snapshot().lastOutcome?.status).toBe("successful");
    await runtime.stop("Builder");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(body.executed).toHaveLength(1);
  });

  it("preserves the pending normal wake across periodic food maintenance", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.foodNames.add("bread");
    body.observation = makeObservation({
      food: 20,
      inventory: [foodItem("bread", 9)],
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: { ...before.self, food: 16, inventory: [] },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "periodic-food-wake",
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([
      { ...emptyDecision(), waitMs: 20_000 },
      emptyDecision(),
    ]);
    const runtime = createRuntime(store, body, agent, undefined, 10_000);

    await runtime.start();
    await eventuallyWithFakeTimers(
      () =>
        agent.inputs.length === 1 &&
        !runtime.status().thinking &&
        runtime.status().nextWakeAt !== null,
    );
    const originalWakeAt = runtime.status().nextWakeAt;
    if (originalWakeAt === null) throw new Error("Expected scheduled wake");
    body.observation = makeObservation({
      food: 12,
      inventory: [foodItem("bread", 9)],
    });

    await vi.advanceTimersByTimeAsync(5_000);
    for (let attempt = 0; attempt < 100 && body.results.length === 0; attempt++)
      await Promise.resolve();
    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "consume",
    ]);
    expect(agent.inputs).toHaveLength(1);
    expect(runtime.status().nextWakeAt).toBe(originalWakeAt);

    const remainingWait = Date.parse(originalWakeAt) - Date.now();
    await vi.advanceTimersByTimeAsync(Math.max(0, remainingWait - 1));
    expect(agent.inputs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await eventuallyWithFakeTimers(() => agent.inputs.length === 2);
    expect(agent.inputs).toHaveLength(2);
    await runtime.stop("Builder");
  });

  it("preserves the pending normal wake across periodic equipment maintenance", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const current = gearItem("iron_helmet", 5, 60);
    const upgrade = gearItem("diamond_helmet", 9);
    body.observation = makeObservation({
      food: 20,
      equipment: { ...body.observation.self.equipment, head: current },
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      if (operation.kind !== "equip")
        throw new Error(`Unexpected operation: ${operation.kind}`);
      const after = {
        ...before,
        self: {
          ...before.self,
          inventory: [],
          equipment: {
            ...before.self.equipment,
            head: { ...upgrade, slot: 5 },
          },
        },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "periodic-equipment-wake",
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([
      { ...emptyDecision(), waitMs: 20_000 },
      emptyDecision(),
    ]);
    const runtime = createRuntime(store, body, agent, undefined, 10_000);

    await runtime.start();
    await eventuallyWithFakeTimers(
      () =>
        agent.inputs.length === 1 &&
        !runtime.status().thinking &&
        runtime.status().nextWakeAt !== null,
    );
    const originalWakeAt = runtime.status().nextWakeAt;
    if (originalWakeAt === null) throw new Error("Expected scheduled wake");
    body.observation = makeObservation({
      food: 20,
      inventory: [upgrade],
      equipment: { ...body.observation.self.equipment, head: current },
    });

    await vi.advanceTimersByTimeAsync(5_000);
    for (let attempt = 0; attempt < 100 && body.results.length === 0; attempt++)
      await Promise.resolve();
    expect(body.executed.map((operation) => operation.kind)).toEqual(["equip"]);
    expect(agent.inputs).toHaveLength(1);
    expect(runtime.status().nextWakeAt).toBe(originalWakeAt);

    const remainingWait = Date.parse(originalWakeAt) - Date.now();
    await vi.advanceTimersByTimeAsync(Math.max(0, remainingWait - 1));
    expect(agent.inputs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await eventuallyWithFakeTimers(() => agent.inputs.length === 2);
    expect(agent.inputs).toHaveLength(2);
    await runtime.stop("Builder");
  });

  it("defers periodic actions while a coalesced world-change wake is pending", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.foodNames.add("bread");
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: { ...before.self, food: 20, inventory: [] },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "coalesced-world-food",
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 30_000 }]);
    const runtime = createRuntime(store, body, agent, undefined, 10_000);

    await runtime.start();
    await eventuallyWithFakeTimers(
      () =>
        agent.inputs.length === 1 &&
        !runtime.status().thinking &&
        runtime.status().nextWakeAt !== null,
    );
    const normalWakeAt = runtime.status().nextWakeAt;
    if (normalWakeAt === null) throw new Error("Expected scheduled wake");
    const observationsBeforeRace = body.observeCalls;

    await vi.advanceTimersByTimeAsync(4_900);
    body.observation = makeObservation({
      food: 5,
      inventory: [foodItem("bread", 10)],
    });
    const worldChangeObservedAt = Date.now();
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "inventory",
    });
    await vi.advanceTimersByTimeAsync(100);
    for (let attempt = 0; attempt < 100; attempt++) await Promise.resolve();

    expect(body.observeCalls).toBeGreaterThan(observationsBeforeRace);
    expect(body.executed).toHaveLength(0);
    expect(agent.inputs).toHaveLength(1);
    expect(runtime.status().nextWakeAt).toBe(normalWakeAt);

    await vi.advanceTimersByTimeAsync(1_399);
    expect(agent.inputs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    for (let attempt = 0; attempt < 100; attempt++) await Promise.resolve();
    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "consume",
    ]);
    expect(body.observation.self.food).toBeGreaterThan(5);
    expect(body.observation.self.inventory).toHaveLength(0);
    expect(Date.now() - worldChangeObservedAt).toBeLessThanOrEqual(1_500);
    expect(Date.now()).toBeLessThan(Date.parse(normalWakeAt));
    expect(agent.inputs).toHaveLength(1);
    await runtime.stop("Builder");
  });

  it("keeps one periodic food action fenced across ticks and requires fresh hunger increase", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.foodNames.add("bread");
    body.observation = makeObservation();
    const pending = deferred<PlayerOperationResult>();
    body.executeHandler = async () => pending.promise;
    const agent = new FakeAgent([{ ...emptyDecision(), waitMs: 60_000 }]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventuallyWithFakeTimers(
      () => agent.inputs.length === 1 && !runtime.status().thinking,
    );
    await Promise.resolve();
    await Promise.resolve();
    body.observation = makeObservation({
      food: 12,
      inventory: [foodItem("bread", 9, 2)],
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await eventuallyWithFakeTimers(() => body.executed.length === 1);
    const observationCount = body.observeCalls;

    await vi.advanceTimersByTimeAsync(5_000);
    expect(body.observeCalls).toBeGreaterThan(observationCount);
    expect(body.executed).toHaveLength(1);
    expect(agent.inputs).toHaveLength(1);

    const operation = body.executed[0];
    if (operation === undefined) throw new Error("Expected food action");
    const before = body.observation;
    const after = {
      ...before,
      self: {
        ...before.self,
        inventory: [foodItem("bread", 9, 1)],
      },
    };
    body.observation = after;
    pending.resolve(
      body.result(
        operation,
        "food-no-hunger-change",
        "successful",
        after,
        before,
      ),
    );
    await eventuallyWithFakeTimers(
      () => runtime.status().currentOperation === null,
    );
    await vi.advanceTimersByTimeAsync(5_000);

    expect(body.executed).toHaveLength(1);
    expect(agent.inputs).toHaveLength(1);
  });

  it.each(["open", "stairs", "sealed", "locked", "starving"])(
    "resumes a meal after unseen damage (escape route: %s)",
    async (route) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      if (route === "locked")
        store.writeRoom(roomSchema.parse({ locks: ["move_to"] }));
      const steps = route === "stairs";
      const escape = steps || route === "open";
      const hits = steps ? 2 : 1;
      const cell = ({ x, y, z }: { x: number; y: number; z: number }) =>
        steps
          ? z === 0 && x >= 0 && y >= 64 + x && y <= 66 + x
            ? "air"
            : "stone"
          : y < 64 || (route === "sealed" && (x !== 0 || z !== 0))
            ? "stone"
            : "air";
      const body = Object.assign(new FakeBody(store), {
        worksite: () => ({ cell, targets: () => [] }),
      });
      const hungry = {
        food: route === "starving" ? 6 : 17,
        inventory: [foodItem("bread", 9, 2)],
        nearbyHostiles: makeNearbyHostiles([]),
      };
      body.foodNames.add("bread");
      body.observation = makeObservation({ ...hungry, health: 18 });
      const room = new ControlRoom(
        store,
        {
          block: cell,
          recipe: () => undefined,
          context: () => ({
            dimension: "overworld",
            position: body.observation.self.position,
            stock: { bread: body.observation.self.inventory[0]?.count ?? 0 },
            day: 1,
            tick: 6000,
            away: true,
            health: body.observation.self.health ?? 0,
            food: body.observation.self.food ?? 0,
            rain: false,
          }),
        },
        {
          consult: vi.fn<CompanionAgent["consult"]>(),
          status: () =>
            ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
        },
      );
      // A supply errand must not count as an escape.
      vi.spyOn(room, "provision").mockReturnValue(undefined);
      let attempts = 0;
      body.executeHandler = async (op, signal, fake) => {
        const before = fake.observation;
        if (op.kind === "consume" && ++attempts <= hits)
          return new Promise<PlayerOperationResult>((resolve) => {
            const finish = () =>
              resolve(
                fake.result(
                  op,
                  "hit-" + String(attempts),
                  "interrupted",
                  null,
                  before,
                ),
              );
            if (signal?.aborted) finish();
            else signal?.addEventListener("abort", finish, { once: true });
          });
        const self = { ...before.self };
        if (
          op.kind === "move_to" &&
          cell({
            x: Math.floor(op.position.x),
            y: Math.floor(op.position.y),
            z: Math.floor(op.position.z),
          }) === "air"
        )
          self.position = { ...self.position, ...op.position };
        if (op.kind === "consume") {
          self.food = 20;
          self.inventory = [foodItem("bread", 9)];
        }
        fake.observation = { ...before, self };
        return fake.result(
          op,
          "step-" + String(fake.executed.length),
          "successful",
          fake.observation,
          before,
        );
      };
      const runtime = new CompanionRuntime({
        ownerUsername: "Builder",
        store,
        room,
        body,
        agent: new FakeAgent([emptyDecision(), emptyDecision()]),
        say: async () => undefined,
      });
      runtimes.push(runtime);
      await runtime.start();
      for (let i = 1; i <= hits; i++) {
        await eventuallyWithFakeTimers(() => attempts === i);
        body.observation = {
          ...body.observation,
          self: { ...body.observation.self, health: 18 - i * 2 },
        };
        body.emit({
          type: "bot_damaged",
          at: new Date().toISOString(),
          source: null,
          confidence: "unknown",
        });
      }
      await vi.advanceTimersByTimeAsync(12000);
      const meals = body.results.filter((r) => r.operation.kind === "consume");
      expect(meals.map((r) => r.status)).toEqual([
        ...Array.from({ length: hits }, () => "interrupted"),
        "successful",
      ]);
      for (let i = 1; i <= hits; i++) {
        const first = meals[i - 1],
          retry = meals[i];
        if (!first?.before || !retry?.before)
          throw Error("missing meal observation");
        const between = body.results.slice(
          body.results.indexOf(first) + 1,
          body.results.indexOf(retry),
        );
        expect(between.some((r) => r.operation.kind === "move_to")).toBe(
          escape,
        );
        const p = first.before.self.position,
          q = retry.before.self.position;
        expect(Math.hypot(q.x - p.x, q.z - p.z) >= 2).toBe(escape);
        if (steps) expect(q.y).toBeGreaterThan(p.y);
      }
      expect(meals.at(-1)?.after?.self.food).toBe(20);
      await runtime.shutdown();
    },
  );
  it.each([10, 14])(
    "retries an interrupted meal with the shooter still visible when reported health is %i",
    async (reportedHealth) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      const body = new FakeBody(store);
      body.foodNames.add("bread");
      const supplies = { food: 17, inventory: [foodItem("bread", 9, 2)] };
      body.observation = makeObservation({ ...supplies, health: 14 });
      const agent = new FakeAgent([emptyDecision(), emptyDecision()]);
      let attempts = 0;
      body.executeHandler = async (op, signal, fake) => {
        if (op.kind === "consume" && ++attempts === 1)
          return new Promise<PlayerOperationResult>((resolve) => {
            const finish = () =>
              resolve(fake.result(op, "hit", "interrupted", null));
            if (signal?.aborted) finish();
            else signal?.addEventListener("abort", finish, { once: true });
          });
        if (op.kind === "consume")
          fake.observation = makeObservation({
            health: 10,
            food: 20,
            inventory: [foodItem("bread", 9)],
          });
        return fake.result(op, "after-hit", "successful", fake.observation);
      };
      const runtime = createRuntime(store, body, agent);
      await runtime.start();
      await eventuallyWithFakeTimers(() => attempts === 1);
      body.observation = makeObservation({
        ...supplies,
        health: reportedHealth,
        nearbyHostiles: makeNearbyHostiles([
          { ...hostileEntity(3, 10), name: "skeleton" },
        ]),
      });
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await vi.advanceTimersByTimeAsync(5300);
      expect(attempts).toBe(2);
      expect(body.observation.self.food).toBe(20);
      await vi.advanceTimersByTimeAsync(11000);
      expect(attempts).toBe(2);
      expect(body.observation.self.food).toBe(20);
      await runtime.shutdown();
    },
  );
  it("does not consume at full hunger and suppresses an unchanged failed food attempt", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.foodNames.add("bread");
    body.observation = makeObservation({
      food: 20,
      inventory: [foodItem("bread", 9)],
    });
    const agent = new FakeAgent([
      { ...emptyDecision(), waitMs: 60_000 },
      { ...emptyDecision(), waitMs: 60_000 },
    ]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventuallyWithFakeTimers(() => agent.inputs.length === 1);
    expect(body.executed).toHaveLength(0);

    body.observation = makeObservation({
      food: 12,
      inventory: [foodItem("bread", 9)],
    });
    body.executeHandler = async (operation, _signal, fakeBody) =>
      fakeBody.result(
        operation,
        "failed-food-consume",
        "failed",
        fakeBody.observation,
      );
    const chat = runtime.receiveChat("Builder", "check once");
    await eventuallyWithFakeTimers(() => agent.inputs.length === 2);
    await chat;
    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "consume",
    ]);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(body.executed).toHaveLength(1);
    expect(agent.inputs).toHaveLength(2);
  });

  it("suppresses an unconfirmed gear candidate until equipment state changes", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    const firstCandidate = gearItem("diamond_helmet", 9);
    const improvedCandidate = gearItem("netherite_helmet", 10);
    body.observation = makeObservation({
      inventory: [firstCandidate],
      equipment: {
        "off-hand": null,
        head: gearItem("iron_helmet", 5),
        torso: null,
        legs: null,
        feet: null,
      },
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      if (operation.kind !== "equip")
        throw new Error("Expected equipment candidate");
      const after = {
        ...before,
        self: { ...before.self, health: 19 },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `failed-gear-${fakeBody.executed.length}`,
        "failed",
        after,
        before,
      );
    };

    await runtime.start();
    await eventuallyWithFakeTimers(() => agent.inputs.length === 1);

    expect(body.executed).toHaveLength(1);
    expect(body.executed[0]).toMatchObject({
      kind: "equip",
      item: "diamond_helmet",
    });
    expect(agent.inputs[0]?.observation.self.inventory).toContainEqual(
      firstCandidate,
    );
    expect(agent.inputs[0]?.observation.self.health).toBe(19);

    body.observation = makeObservation({
      inventory: [improvedCandidate],
      equipment: body.observation.self.equipment,
    });
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "inventory",
    });
    await eventuallyWithFakeTimers(() => body.executed.length === 2);

    expect(body.executed[1]).toMatchObject({
      kind: "equip",
      item: "netherite_helmet",
    });
    expect(agent.inputs).toHaveLength(1);
  });

  it("keeps an owner-latched stop effective after inventory changes and gear requests", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    const equipped = gearItem("iron_helmet", 5);
    const candidate = gearItem("diamond_helmet", 9);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    await runtime.stop("Builder");
    body.observation = makeObservation({
      inventory: [candidate],
      equipment: { head: equipped },
    });
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "inventory",
    });
    await runtime.receiveChat("Builder", "装備を探して");

    expect(store.snapshot().stopped).toBe(true);
    expect(runtime.status().stopped).toBe(true);
    expect(body.executed).toHaveLength(0);
    expect(agent.inputs).toHaveLength(1);
  });

  it("searches a visible chest, withdraws one upgrade, closes it, then equips without the agent", async () => {
    const { store } = freshStore();
    const block: BodyVisibleBlock = {
      name: "minecraft:chest",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const candidate = gearItem("diamond_helmet", 0);
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const messages: string[] = [];
    const runtime = createRuntime(store, body, agent, async (message) => {
      messages.push(message);
    });
    body.observation = makeObservation({ blocks: [block] });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after: PlayerBodyObservation;
      switch (operation.kind) {
        case "open_window":
          after = { ...before, window: chestWindow(candidate) };
          break;
        case "window_transfer": {
          const owned = gearItem(candidate.name, 9);
          after = {
            ...before,
            self: { ...before.self, inventory: [owned] },
            window: chestWindow(null, owned),
          };
          break;
        }
        case "window_close":
          after = { ...before, window: null };
          break;
        case "equip": {
          const owned = before.self.inventory.find(
            (item) => item.name === operation.item,
          );
          if (owned === undefined)
            throw new Error("Expected chest item in inventory");
          after = {
            ...before,
            self: {
              ...before.self,
              inventory: before.self.inventory.filter(
                (item) => item.name !== operation.item,
              ),
              equipment: {
                ...before.self.equipment,
                [operation.destination]: { ...owned, slot: 5 },
              },
            },
          };
          break;
        }
        default:
          throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `equipment-operation-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };

    await runtime.receiveChat("Builder", "装備を自分で探して");

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "open_window",
      "window_transfer",
      "window_close",
      "equip",
    ]);
    expect(body.executed[1]).toMatchObject({
      item: "diamond_helmet",
      count: 1,
      direction: "window_to_inventory",
    });
    expect(body.results.every((result) => result.status === "successful")).toBe(
      true,
    );
    expect(
      body.results.find((result) => result.operation.kind === "equip")?.after
        ?.self.equipment.head?.name,
    ).toBe("diamond_helmet");
    expect(body.observation.window).toBeNull();
    expect(agent.inputs).toHaveLength(0);
    expect(messages.some((message) => message.includes("diamond_helmet"))).toBe(
      true,
    );
  });

  it("does not treat an equipment question or negation as a direct command", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision(), emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.receiveChat("Builder", "装備を探してもいい？");
    await runtime.receiveChat("Builder", "装備を探さないで");

    expect(body.executed).toHaveLength(0);
    expect(agent.inputs).toHaveLength(2);
  });

  it("does not dispatch chest cleanup after an owner stop changes the generation", async () => {
    const { store } = freshStore();
    const block: BodyVisibleBlock = {
      name: "minecraft:chest",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const candidate = gearItem("diamond_helmet", 0);
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const messages: string[] = [];
    const runtime = createRuntime(store, body, agent, async (message) => {
      messages.push(message);
    });
    let stopping: Promise<boolean> | undefined;
    body.observation = makeObservation({ blocks: [block] });
    body.observeHandler = (fakeBody) => {
      if (fakeBody.observation.window !== null && stopping === undefined)
        stopping = runtime.stop("Builder");
    };
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after =
        operation.kind === "open_window"
          ? { ...before, window: chestWindow(candidate) }
          : operation.kind === "window_close"
            ? { ...before, window: null }
            : before;
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `cleanup-operation-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };

    await runtime.receiveChat("Builder", "装備を探して");
    await stopping;

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "open_window",
    ]);
    expect(body.observation.window).not.toBeNull();
    expect(store.snapshot().stopped).toBe(true);
    expect(store.snapshot().plan).toBeNull();
    expect(
      messages.some((message) => message.startsWith("装備を更新したよ")),
    ).toBe(false);
    expect(agent.inputs).toHaveLength(0);
  });

  it.each([
    { slots: 54, linked: true, opens: 1 },
    { slots: 27, linked: true, opens: 2 },
    { slots: 54, linked: false, opens: 2 },
    { slots: 27, linked: false, opens: 2 },
  ])(
    "inspects each physical chest once per gear request ($slots slots, linked=$linked)",
    async ({ slots, linked, opens }) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const agent = new FakeAgent([]);
      const room = new ControlRoom(
        store,
        {
          block: () => "chest",
          recipe: () => undefined,
          chestMate: (p) =>
            linked ? { x: 3 - p.x, y: p.y, z: p.z } : undefined,
          context: () => ({
            dimension: "overworld",
            position: { x: 0, y: 64, z: 0 },
            stock: {},
            day: 1,
            tick: 1,
            away: true,
            health: 20,
            food: 20,
            rain: false,
          }),
        },
        {
          consult: vi.fn<CompanionAgent["consult"]>(),
          status: () =>
            ({ requests: 0 }) as ReturnType<CompanionAgent["status"]>,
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
      body.observation = makeObservation({
        blocks: [equipmentChestBlock(1), equipmentChestBlock(2)],
      });
      const win = {
        ...chestWindow(null),
        type: slots === 54 ? "minecraft:generic_9x6" : "minecraft:generic_9x3",
        inventoryStart: slots,
        inventoryEnd: slots + 36,
        slots: Array<null>(slots + 36).fill(null),
      };
      body.executeHandler = async (op, _signal, fake) => {
        const before = fake.observation;
        const after = {
          ...before,
          window: op.kind === "open_window" ? win : null,
        };
        fake.observation = after;
        return fake.result(
          op,
          "inspect-" + String(fake.executed.length),
          "successful",
          after,
          before,
        );
      };
      for (let request = 1; request <= 2; request++) {
        await runtime.receiveChat("Builder", "gear up");
        expect(
          body.executed.filter((op) => op.kind === "open_window"),
        ).toHaveLength(request * opens);
        expect(body.observation.window).toBeNull();
      }
    },
  );

  it("does not reopen an inspected empty chest after it leaves and re-enters view", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const block: BodyVisibleBlock = {
      name: "minecraft:chest",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision(), emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    body.observation = makeObservation({ blocks: [block] });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after =
        operation.kind === "open_window"
          ? { ...before, window: chestWindow(null) }
          : operation.kind === "window_close"
            ? { ...before, window: null }
            : before;
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `empty-chest-operation-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };

    await runtime.start();
    await eventually(() => body.executed.length === 2);
    body.observation = makeObservation();
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "blocks",
    });
    await eventually(() => agent.inputs.length === 1);
    body.observation = makeObservation({ blocks: [block] });
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "blocks",
    });
    await eventually(() => agent.inputs.length === 2);

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "open_window",
      "window_close",
    ]);
  });

  it("does not report an unobserved transfer as success when chest cleanup also fails", async () => {
    const { store } = freshStore();
    const block: BodyVisibleBlock = {
      name: "minecraft:chest",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const candidate = gearItem("diamond_helmet", 0);
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const messages: string[] = [];
    const runtime = createRuntime(store, body, agent, async (message) => {
      messages.push(message);
    });
    body.observation = makeObservation({ blocks: [block] });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after =
        operation.kind === "open_window"
          ? { ...before, window: chestWindow(candidate) }
          : before;
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `unconfirmed-operation-${fakeBody.executed.length}`,
        operation.kind === "window_close" ? "failed" : "successful",
        after,
        before,
      );
    };

    await runtime.receiveChat("Builder", "装備を探して");

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "open_window",
      "window_transfer",
      "window_close",
      "window_close",
    ]);
    const history = store.readOutcomeHistory({
      from: "2000-01-01T00:00:00.000Z",
      to: "2100-01-01T00:00:00.000Z",
      limit: 10,
    });
    const closeOutcomes = history.records.filter(
      (record) => record.operation.kind === "window_close",
    );
    expect(closeOutcomes).toHaveLength(2);
    expect(closeOutcomes[1]).toMatchObject({
      purpose:
        "Close the equipment window after inspection and record the cleanup Body result.",
      status: "failed",
      bodyEvidence: { source: "body_result" },
    });
    expect(body.observation.window).not.toBeNull();
    expect(
      messages.some((message) => message.includes("成功とは言えない")),
    ).toBe(false);
    expect(
      messages.some((message) => message.includes("成功は報告できない")),
    ).toBe(true);
    expect(
      messages.some((message) => message.startsWith("装備を更新したよ")),
    ).toBe(false);
    expect(agent.inputs).toHaveLength(0);
  });

  it("does not retry fallback cleanup after a post-commit close outcome failure", async () => {
    const { store } = freshStore();
    const block: BodyVisibleBlock = {
      name: "minecraft:chest",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const candidate = gearItem("diamond_helmet", 0);
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    body.observation = makeObservation({ blocks: [block] });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after = before;
      let status: PlayerOperationResult["status"] = "successful";
      switch (operation.kind) {
        case "open_window":
          after = { ...before, window: chestWindow(candidate) };
          break;
        case "window_transfer": {
          const owned = gearItem(candidate.name, 9);
          after = {
            ...before,
            self: { ...before.self, inventory: [owned] },
            window: chestWindow(null, owned),
          };
          break;
        }
        case "window_close":
          status = "failed";
          break;
        default:
          throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `post-commit-cleanup-${fakeBody.executed.length}`,
        status,
        after,
        before,
      );
    };
    const recordOutcome = store.recordOutcome.bind(store);
    let failCloseAfterCommit = true;
    store.recordOutcome = (input) => {
      const committed = recordOutcome(input);
      if (input.operation.kind === "window_close" && failCloseAfterCommit) {
        failCloseAfterCommit = false;
        throw new Error("Synthetic post-commit cleanup response failure");
      }
      return committed;
    };

    await runtime.receiveChat("Builder", "装備を自分で探して");

    expect(body.executed.map((operation) => operation.kind)).toEqual([
      "open_window",
      "window_transfer",
      "window_close",
    ]);
    expect(body.runtimeMarkerIds).toHaveLength(3);
    expect(store.snapshot().activeOperation).toBeNull();
    const history = store.readOutcomeHistory({
      from: "2000-01-01T00:00:00.000Z",
      to: "2100-01-01T00:00:00.000Z",
      limit: 10,
    });
    expect(
      history.records.filter(
        (record) => record.operation.kind === "window_close",
      ),
    ).toHaveLength(1);
    expect(agent.inputs).toHaveLength(0);
  });

  it("skips nearby rotten flesh and collects a normal visible drop autonomously", async () => {
    const { store } = freshStore();
    store.save({
      goal: {
        title: "Gather nearby supplies",
        successCondition: "Pick up useful nearby items.",
        source: "owner",
      },
    });
    const body = new FakeBody(store);
    const rotten = droppedItemEntity(30, 1, "rotten_flesh", 1);
    const item = droppedItemEntity(31, 2, "oak_log", 1);
    body.observation = makeObservation({ entities: [rotten, item] });
    const agent = new FakeAgent([emptyDecision()]);
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: {
          ...before.self,
          inventory: [
            {
              slot: 36,
              itemId: 17,
              name: "oak_log",
              count: 1,
              metadata: 0,
              durability: null,
              maxDurability: null,
              customName: null,
              enchantments: [],
            },
          ],
        },
        perception: { ...before.perception, entities: [] },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "automatic-pickup",
        "successful",
        after,
      );
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(
      () => store.snapshot().lastOutcome?.operation.kind === "collect_item",
    );

    expect(body.executed).toEqual([{ kind: "collect_item", entityId: 31 }]);
    expect(body.observation.self.inventory).toHaveLength(1);
    expect(body.observation.perception.entities).toHaveLength(0);
    expect(store.snapshot().lastOutcome).toMatchObject({
      status: "successful",
      summary: "Body observed the requested world effect.",
      operation: { kind: "collect_item", entityId: 31 },
    });
    expect(agent.inputs).toHaveLength(0);
  });

  it("collects a received drop outside the view and then equips its armor", async () => {
    const { store } = freshStore();
    const current = gearItem("iron_helmet", 5, 60);
    const candidate = gearItem("diamond_helmet", 9);
    const body = new FakeBody(store);
    body.observation = makeObservation({
      equipment: {
        "off-hand": null,
        head: current,
      },
      entities: [],
      nearbyDroppedItems: makeNearbyDroppedItems([
        droppedItemEntity(41, 12, "diamond_helmet", 1),
      ]),
    });
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      if (operation.kind === "collect_item") {
        const after = {
          ...before,
          self: { ...before.self, inventory: [candidate] },
          perception: {
            ...before.perception,
            nearbyDroppedItems: makeNearbyDroppedItems([]),
          },
        };
        fakeBody.observation = after;
        return fakeBody.result(
          operation,
          "received-drop-collected",
          "successful",
          after,
          before,
        );
      }
      if (operation.kind === "equip") {
        const owned = before.self.inventory.find(
          (item) => item.name === operation.item,
        );
        if (owned === undefined)
          throw new Error("Expected collected armor in inventory");
        const after = {
          ...before,
          self: {
            ...before.self,
            inventory: before.self.inventory.filter(
              (item) => item.name !== operation.item,
            ),
            equipment: {
              ...before.self.equipment,
              [operation.destination]: { ...owned, slot: 5 },
            },
          },
        };
        fakeBody.observation = after;
        return fakeBody.result(
          operation,
          "collected-armor-equipped",
          "successful",
          after,
          before,
        );
      }
      throw new Error(`Unexpected operation: ${operation.kind}`);
    };

    await runtime.start();
    await eventually(
      () => body.executed.length === 2 && !runtime.status().thinking,
      4_000,
    );

    expect(body.executed).toEqual([
      { kind: "collect_item", entityId: 41 },
      { kind: "equip", item: "diamond_helmet", destination: "head" },
    ]);
    expect(agent.inputs).toHaveLength(0);
    expect(body.observation.self.inventory).toHaveLength(0);
    expect(body.observation.self.equipment.head?.name).toBe("diamond_helmet");
  });

  it.each([25, 32])(
    "prioritizes a nearby equipment drop at %i blocks over a chest and ordinary drops",
    async (dropDistance) => {
      const { store } = freshStore();
      const candidate = gearItem("diamond_helmet", 9);
      const body = new FakeBody(store);
      body.observation = makeObservation({
        equipment: {
          ...body.observation.self.equipment,
          head: gearItem("iron_helmet", 5, 60),
        },
        blocks: [equipmentChestBlock(20)],
        nearbyDroppedItems: makeNearbyDroppedItems([
          droppedItemEntity(71, dropDistance, "diamond_helmet", 1),
          droppedItemEntity(72, 1, "oak_log", 1),
        ]),
      });
      const runtime = createRuntime(store, body, new FakeAgent([]));
      body.executeHandler = async (operation, _signal, fakeBody) => {
        const before = fakeBody.observation;
        let after: PlayerBodyObservation;
        switch (operation.kind) {
          case "collect_item":
            after = {
              ...before,
              self: { ...before.self, inventory: [candidate] },
              perception: {
                ...before.perception,
                nearbyDroppedItems: makeNearbyDroppedItems(
                  before.perception.nearbyDroppedItems?.entities.filter(
                    (entity) => entity.id !== operation.entityId,
                  ) ?? [],
                ),
              },
            };
            break;
          case "equip":
            after = {
              ...before,
              self: {
                ...before.self,
                inventory: [],
                equipment: {
                  ...before.self.equipment,
                  [operation.destination]: { ...candidate, slot: 5 },
                },
              },
            };
            break;
          case "move_to":
            after = {
              ...before,
              self: {
                ...before.self,
                position: { x: 18, y: 64, z: 0, dimension: "overworld" },
              },
              perception: {
                ...before.perception,
                blocks: [equipmentChestBlock(20, 2)],
              },
            };
            break;
          case "open_window":
            after = { ...before, window: chestWindow(null) };
            break;
          case "window_close":
            after = { ...before, window: null };
            break;
          default:
            throw new Error(`Unexpected operation: ${operation.kind}`);
        }
        fakeBody.observation = after;
        return fakeBody.result(
          operation,
          `equipment-priority-${fakeBody.executed.length}`,
          "successful",
          after,
          before,
        );
      };

      await runtime.start();
      await eventually(() => body.executed.length >= 4, 4_000);

      expect(body.executed.slice(0, 2)).toEqual([
        { kind: "collect_item", entityId: 71 },
        { kind: "equip", item: "diamond_helmet", destination: "head" },
      ]);
      expect(
        body.executed.some(
          (operation) =>
            operation.kind === "collect_item" && operation.entityId === 72,
        ),
      ).toBe(false);
      expect(body.observation.self.equipment.head?.name).toBe("diamond_helmet");
      expect(body.results[1]?.after?.self.equipment.head?.name).toBe(
        "diamond_helmet",
      );
    },
  );

  it.each([20, 32])(
    "approaches a nearby chest at %i blocks and verifies it before searching ahead of distant equipment",
    async (chestDistance) => {
      const { store } = freshStore();
      const candidate = gearItem("diamond_helmet", 0);
      const distantDrop = droppedItemEntity(73, -50, "netherite_sword", 1);
      const body = new FakeBody(store);
      body.observation = makeObservation({
        equipment: {
          ...body.observation.self.equipment,
          head: gearItem("iron_helmet", 5, 60),
        },
        blocks: [equipmentChestBlock(chestDistance)],
        nearbyDroppedItems: makeNearbyDroppedItems([distantDrop]),
      });
      const runtime = createRuntime(store, body, new FakeAgent([]));
      let openPositionX: number | undefined;
      let openChestDistance: number | undefined;
      body.executeHandler = async (operation, _signal, fakeBody) => {
        const before = fakeBody.observation;
        let after: PlayerBodyObservation;
        switch (operation.kind) {
          case "move_to":
            after = {
              ...before,
              self: {
                ...before.self,
                position: {
                  x: chestDistance - 2,
                  y: 64,
                  z: 0,
                  dimension: "overworld",
                },
              },
              perception: {
                ...before.perception,
                blocks: [equipmentChestBlock(chestDistance, 2)],
                nearbyDroppedItems: makeNearbyDroppedItems([
                  { ...distantDrop, distance: chestDistance + 48 },
                ]),
              },
            };
            break;
          case "open_window":
            openPositionX = before.self.position.x;
            openChestDistance = before.perception.blocks[0]?.distance;
            after = { ...before, window: chestWindow(candidate) };
            break;
          case "window_transfer": {
            const owned = gearItem(candidate.name, 9);
            after = {
              ...before,
              self: { ...before.self, inventory: [owned] },
              window: chestWindow(null, owned),
            };
            break;
          }
          case "window_close":
            after = { ...before, window: null };
            break;
          case "equip": {
            const owned = before.self.inventory.find(
              (item) => item.name === operation.item,
            );
            if (owned === undefined)
              throw new Error("Expected chest equipment in inventory");
            after = {
              ...before,
              self: {
                ...before.self,
                inventory: [],
                equipment: {
                  ...before.self.equipment,
                  [operation.destination]: { ...owned, slot: 5 },
                },
              },
            };
            break;
          }
          default:
            throw new Error(`Unexpected operation: ${operation.kind}`);
        }
        fakeBody.observation = after;
        return fakeBody.result(
          operation,
          `chest-priority-${fakeBody.executed.length}`,
          "successful",
          after,
          before,
        );
      };

      await runtime.start();
      await eventually(() => body.executed.length === 5, 4_000);

      expect(body.executed).toEqual([
        {
          kind: "move_to",
          position: { x: chestDistance, y: 64, z: 0 },
          range: 2.5,
        },
        {
          kind: "open_window",
          target: {
            kind: "block",
            position: { x: chestDistance, y: 64, z: 0 },
          },
        },
        {
          kind: "window_transfer",
          item: "diamond_helmet",
          count: 1,
          direction: "window_to_inventory",
        },
        { kind: "window_close" },
        { kind: "equip", item: "diamond_helmet", destination: "head" },
      ]);
      expect(openPositionX).toBe(chestDistance - 2);
      expect(openChestDistance).toBe(2);
      expect(body.observation.self.equipment.head?.name).toBe("diamond_helmet");
    },
  );

  it("collects equipment at 50 blocks before a chest beyond the 32-block priority range", async () => {
    const { store } = freshStore();
    const candidate = gearItem("diamond_helmet", 9);
    const body = new FakeBody(store);
    body.observation = makeObservation({
      equipment: {
        ...body.observation.self.equipment,
        head: gearItem("iron_helmet", 5, 60),
      },
      blocks: [equipmentChestBlock(33)],
      nearbyDroppedItems: makeNearbyDroppedItems([
        droppedItemEntity(74, 50, "diamond_helmet", 1),
      ]),
    });
    const runtime = createRuntime(store, body, new FakeAgent([]));
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      let after: PlayerBodyObservation;
      switch (operation.kind) {
        case "collect_item":
          after = {
            ...before,
            self: { ...before.self, inventory: [candidate] },
            perception: {
              ...before.perception,
              nearbyDroppedItems: makeNearbyDroppedItems([]),
            },
          };
          break;
        case "equip":
          after = {
            ...before,
            self: {
              ...before.self,
              inventory: [],
              equipment: {
                ...before.self.equipment,
                [operation.destination]: { ...candidate, slot: 5 },
              },
            },
          };
          break;
        default:
          throw new Error(`Unexpected operation: ${operation.kind}`);
      }
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `far-equipment-priority-${fakeBody.executed.length}`,
        "successful",
        after,
        before,
      );
    };

    await runtime.start();
    await eventually(
      () => body.executed.length === 2 && !runtime.status().thinking,
      4_000,
    );

    expect(body.executed).toEqual([
      { kind: "collect_item", entityId: 74 },
      { kind: "equip", item: "diamond_helmet", destination: "head" },
    ]);
    expect(body.observation.self.equipment.head?.name).toBe("diamond_helmet");
  });

  it("does not open a chest when the owner stops during its approach", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.observation = makeObservation({ blocks: [equipmentChestBlock(20)] });
    const runtime = createRuntime(store, body, new FakeAgent([]));
    let moveSignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (operation.kind !== "move_to")
        throw new Error(`Unexpected operation: ${operation.kind}`);
      moveSignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        const finish = (): void =>
          resolve(
            fakeBody.result(
              operation,
              "chest-approach-stopped",
              "interrupted",
              null,
            ),
          );
        if (signal?.aborted) finish();
        else signal?.addEventListener("abort", finish, { once: true });
      });
    };

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    await runtime.stop("Builder");

    expect(moveSignal?.aborted).toBe(true);
    expect(body.executed).toEqual([
      { kind: "move_to", position: { x: 20, y: 64, z: 0 }, range: 2.5 },
    ]);
    expect(store.snapshot().stopped).toBe(true);
  });

  it("does not collect a candidate beyond the observation range", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.observation = makeObservation({
      entities: [],
      nearbyDroppedItems: makeNearbyDroppedItems(
        [droppedItemEntity(42, 65, "oak_log", 1)],
        64,
      ),
    });
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);

    expect(body.executed).toHaveLength(0);
  });

  it("continues ordinary judgment when no client-received drop is in range", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.observation = makeObservation({
      entities: [droppedItemEntity(32, 65, "oak_log", 1)],
    });
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);

    expect(body.executed).toHaveLength(0);
  });

  it("suppresses an unavailable drop on later wakes while collecting a new nearby drop", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const unavailable = droppedItemEntity(33, 1, "oak_log", 1);
    body.observation = makeObservation({ entities: [unavailable] });
    const agent = new FakeAgent([emptyDecision()]);
    body.executeHandler = async (operation, _signal, fakeBody) => {
      if (operation.kind === "collect_item" && operation.entityId === 33)
        return fakeBody.result(operation, "unavailable-drop", "failed", null);
      const after = makeObservation({ entities: [unavailable] });
      fakeBody.observation = after;
      return fakeBody.result(operation, "new-drop", "successful", after);
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => store.snapshot().lastOutcome?.status === "failed");
    await eventually(() => !runtime.status().thinking);
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "entities",
    });
    await eventually(() => agent.inputs.length === 1, 4_000);
    expect(body.executed).toEqual([{ kind: "collect_item", entityId: 33 }]);

    const newItem = droppedItemEntity(34, 2, "apple", 1);
    body.observation = makeObservation({ entities: [unavailable, newItem] });
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "entities",
    });
    await eventually(() => body.executed.length === 2, 4_000);

    expect(body.executed[1]).toEqual({ kind: "collect_item", entityId: 34 });
  });

  it("caps visible failed targets and reuses a cleared slot for a new drop", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const visibleDrops = Array.from({ length: 33 }, (_, index) =>
      droppedItemEntity(100 + index, (index + 1) / 10, "oak_log", 1),
    );
    body.observation = makeObservation({ entities: visibleDrops });
    const agent = new FakeAgent([]);
    body.executeHandler = async (operation, _signal, fakeBody) => {
      if (operation.kind === "collect_item" && operation.entityId === 133) {
        const after = {
          ...fakeBody.observation,
          self: {
            ...fakeBody.observation.self,
            inventory: [
              {
                slot: 36,
                itemId: 17,
                name: "apple",
                count: 1,
                metadata: 0,
                durability: null,
                maxDurability: null,
                customName: null,
                enchantments: [],
              },
            ],
          },
          perception: {
            ...fakeBody.observation.perception,
            entities: fakeBody.observation.perception.entities.filter(
              (entity) => entity.id !== 133,
            ),
          },
        };
        fakeBody.observation = after;
        return fakeBody.result(operation, "new-drop", "successful", after);
      }
      return fakeBody.result(operation, "unavailable-drop", "failed", null);
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventuallyWithFakeTimers(() => body.results.length === 32, 2_500);
    for (let attempt = 0; attempt < 100; attempt++) await Promise.resolve();
    const attemptedItemIds = body.executed.flatMap((operation) =>
      operation.kind === "collect_item" ? [operation.entityId] : [],
    );
    expect(attemptedItemIds).toHaveLength(32);
    expect(agent.inputs).toHaveLength(0);
    expect(new Set(attemptedItemIds).size).toBe(32);

    const newDrop = droppedItemEntity(133, 0.1, "apple", 1);
    body.observation = makeObservation({
      entities: [...visibleDrops.slice(1), newDrop],
    });
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "entities",
    });
    await eventuallyWithFakeTimers(() => body.executed.length === 33);

    expect(body.executed[32]).toEqual({ kind: "collect_item", entityId: 133 });
    expect(store.snapshot().lastOutcome).toMatchObject({
      status: "successful",
      operation: { kind: "collect_item", entityId: 133 },
    });
    expect(agent.inputs).toHaveLength(0);
  });

  it("lets authenticated owner input supersede an automatic pickup", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.observation = makeObservation({
      entities: [droppedItemEntity(35, 2, "apple", 1)],
    });
    const agent = new FakeAgent([
      interleavedReplyDecision(null, "update_goal"),
      emptyDecision(),
    ]);
    let pickupSignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      pickupSignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        const finish = (): void =>
          resolve(
            fakeBody.result(
              operation,
              "pickup-interrupted",
              "interrupted",
              null,
            ),
          );
        if (signal?.aborted) finish();
        else signal?.addEventListener("abort", finish, { once: true });
      });
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    await runtime.receiveChat("Builder", "少し待って");

    expect(pickupSignal?.aborted).toBe(true);
    expect(body.executed).toHaveLength(1);
    expect(agent.inputs).toHaveLength(2);
    expect(agent.inputs[0]).toMatchObject({
      ownerMessage: "少し待って",
      ownerReplyContext: { pendingOwnerRequest: null },
    });
    expect(agent.inputs[1]?.ownerMessage).toBe("少し待って");
    expect(store.snapshot().lastOutcome?.status).toBe("interrupted");
  });

  it("lets owner stop cancel an automatic pickup before it can continue", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.observation = makeObservation({
      entities: [droppedItemEntity(36, 2, "apple", 1)],
    });
    const agent = new FakeAgent([emptyDecision()]);
    let pickupSignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      pickupSignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        const finish = (): void =>
          resolve(
            fakeBody.result(operation, "pickup-stopped", "interrupted", null),
          );
        if (signal?.aborted) finish();
        else signal?.addEventListener("abort", finish, { once: true });
      });
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    await runtime.stop("Builder");

    expect(pickupSignal?.aborted).toBe(true);
    expect(store.snapshot().stopped).toBe(true);
    expect(body.executed).toHaveLength(1);
    expect(agent.inputs).toHaveLength(0);
  });

  it("remembers pickup damage across respawns and restarts without blocking distant drops or waiting indefinitely", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const first = new FakeBody(store);
    first.observation = makeObservation({
      entities: [droppedItemEntity(8, 2)],
    });
    first.executeHandler = async (op, _, b) =>
      b.result(op, "hurt", "interrupted", makeObservation({ health: 0 }));
    const a = createRuntime(store, first, new FakeAgent([emptyDecision()]));
    await a.start();
    await eventuallyWithFakeTimers(() => first.results.length > 0);
    await a.shutdown();
    const check = async (alternative = true) => {
      const body = new FakeBody(store);
      body.observation = makeObservation({
        nearbyDroppedItems: makeNearbyDroppedItems([
          droppedItemEntity(91, 2),
          ...(alternative ? [droppedItemEntity(92, 22)] : []),
        ]),
      });
      const runtime = createRuntime(
        store,
        body,
        new FakeAgent([emptyDecision()]),
      );
      await runtime.start();
      await eventuallyWithFakeTimers(() => body.executed.length > 0);
      await runtime.shutdown();
      return body.executed[0];
    };
    expect(await check()).toEqual({ kind: "collect_item", entityId: 92 });
    expect(await check(false)).toEqual({ kind: "collect_item", entityId: 91 });
    await vi.advanceTimersByTimeAsync(301000);
    expect(await check()).toEqual({ kind: "collect_item", entityId: 91 });
  });
  it("gives a damage reflex priority over an automatic pickup", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const target = hostileEntity(38, 2);
    body.observation = makeObservation({
      entities: [droppedItemEntity(37, 1, "apple", 1), target],
      nearbyHostiles: makeNearbyHostiles([target]),
    });
    const agent = new FakeAgent([emptyDecision()]);
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (operation.kind === "collect_item")
        return await new Promise<PlayerOperationResult>((resolve) => {
          const finish = (): void =>
            resolve(
              fakeBody.result(operation, "pickup-damaged", "interrupted", null),
            );
          if (signal?.aborted) finish();
          else signal?.addEventListener("abort", finish, { once: true });
        });
      return fakeBody.result(
        operation,
        "damage-reflex",
        "successful",
        fakeBody.observation,
      );
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    body.observation = makeObservation({
      health: 10,
      entities: [droppedItemEntity(37, 1, "apple", 1), target],
      nearbyHostiles: makeNearbyHostiles([target]),
    });
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => body.executed.length === 2);

    expect(body.executed[0]).toEqual({ kind: "collect_item", entityId: 37 });
    expect(body.executed[1]).toEqual({ kind: "attack", entityId: 38 });
    expect(agent.inputs).toHaveLength(0);
  });

  it("does not preempt a persisted plan with automatic item pickup", async () => {
    const { store } = freshStore();
    store.save({
      goal: {
        title: "Follow the current task",
        successCondition: "Complete the planned step.",
        source: "owner",
      },
      plan: {
        purpose: "Continue the explicit owner task after a fresh judgment.",
        steps: [
          {
            operation: look,
            expectedOutcome: "The current area is observed.",
          },
        ],
      },
    });
    const body = new FakeBody(store);
    body.observation = makeObservation({
      entities: [droppedItemEntity(39, 1, "apple", 1)],
    });
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);

    expect(body.executed).toHaveLength(0);
  });
});
