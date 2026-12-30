import { startWork } from "../../src/player/fieldwork.js";

import { describe, expect, it, vi } from "vitest";

import { type CompanionDecision } from "../../src/player/agent.js";
import {
  playerOperationSchema,
  type PlayerOperation,
} from "../../src/minecraft/player-body-schema.js";
import type {
  PlayerBody,
  PlayerBodyEvent,
  PlayerOperationResult,
} from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";

import {
  stores,
  freshStore,
  makeObservation,
  gearItem,
  visibleEntity,
  droppedItemEntity,
  makeNearbyDroppedItems,
  hostileEntity,
  makeNearbyHostiles,
  makeDecision,
  emptyDecision,
  ownerGoalDecision,
  interleavedReplyDecision,
  eventually,
  FakeAgent,
  FakeBody,
  createRuntime,
  look,
  jump,
} from "./runtime-fixture.js";
describe("CompanionRuntime", () => {
  it("records a single dry recovery frame as unverified and remembers the interrupted goal", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const move: Extract<PlayerOperation, { kind: "move_to" }> = {
      kind: "move_to",
      position: { x: 8, y: 64, z: 8 },
      range: 2,
    };
    body.observation = {
      ...body.observation,
      self: { ...body.observation.self, inWater: true, oxygen: 4 },
    };
    const initial: CompanionDecision = {
      ...makeDecision([move]),
      goal: {
        title: "Collect wood for the cabin",
        successCondition: "Gather enough wood to continue building.",
        source: "owner" as const,
      },
      plan: {
        purpose: "Reach the trees and collect wood for the cabin.",
        steps: [
          {
            operation: move,
            expectedOutcome: "Reach the work area before collecting wood.",
          },
        ],
      },
    };
    const agent = new FakeAgent([initial]);
    let moveSignal: AbortSignal | undefined;
    let recoverySignal: AbortSignal | undefined;
    let finishRecovery: (() => void) | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (operation.kind === "move_to") {
        moveSignal = signal;
        return await new Promise<PlayerOperationResult>((resolve) => {
          signal?.addEventListener(
            "abort",
            () =>
              resolve(
                fakeBody.result(
                  operation,
                  "move-interrupted",
                  "interrupted",
                  null,
                ),
              ),
            { once: true },
          );
        });
      }
      if (operation.kind === "control") {
        recoverySignal = signal;
        return await new Promise<PlayerOperationResult>((resolve) => {
          finishRecovery = () => {
            const before = fakeBody.observation;
            const after = {
              ...before,
              self: { ...before.self, inWater: false, oxygen: 20 },
            };
            fakeBody.observation = after;
            resolve(
              fakeBody.result(
                operation,
                "water-recovery",
                "successful",
                after,
                before,
              ),
            );
          };
          signal?.addEventListener(
            "abort",
            () =>
              resolve(
                fakeBody.result(
                  operation,
                  "recovery-interrupted",
                  "interrupted",
                  null,
                ),
              ),
            { once: true },
          );
        });
      }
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
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => body.executed.length === 2);
    expect(moveSignal?.aborted).toBe(true);
    expect(body.executed).toEqual([move, jump]);
    expect(recoverySignal?.aborted).toBe(false);

    for (let index = 0; index < 3; index += 1) {
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
    }
    expect(recoverySignal?.aborted).toBe(false);
    expect(body.executed).toHaveLength(2);
    finishRecovery?.();
    await eventually(
      () =>
        store.snapshot().lastOutcome?.operation.kind === "control" &&
        store.snapshot().lastOutcome?.status === "unverified",
    );
    expect(store.snapshot().lastOutcome?.summary).toContain(
      "water_recovery:dry_observed",
    );

    await runtime.receiveChat("Builder", "水の中に行った理由は？");

    const recalled = agent.inputs[1]?.memories ?? [];
    expect(
      recalled.some(
        (memory) =>
          memory.source === "bot_inferred" &&
          memory.kind === "episode" &&
          memory.content.includes("Collect wood for the cabin") &&
          memory.content.includes("Reach the trees and collect wood"),
      ),
    ).toBe(true);
    expect(body.executed).toEqual([move, jump]);
  });

  it("does not count post-respawn dry observation as same-life recovery", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.observation = {
      ...body.observation,
      self: { ...body.observation.self, inWater: true, oxygen: 4 },
    };
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: { ...before.self, inWater: false, oxygen: 20 },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "synthetic-post-respawn-dry",
        "successful",
        after,
        before,
        false,
      );
    };
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([emptyDecision()]),
    );

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(
      () => store.snapshot().lastOutcome?.operation.kind === "control",
    );

    expect(body.executed).toEqual([jump]);
    expect(store.snapshot().lastOutcome?.status).toBe("unverified");
    expect(store.snapshot().lastOutcome?.summary).toContain(
      "water_recovery:unresolved",
    );
    expect(store.snapshot().lastOutcome?.summary).not.toContain(
      "water_recovery:surface_reached",
    );
    await runtime.shutdown();
  });

  it.each(
    [
      "stale timestamp",
      "unknown water state",
      "different dimension",
      "different life",
      "vertical movement",
      "nonpositive health",
      "low oxygen",
      "unstable height",
    ].map((caseName) => ({ caseName })),
  )(
    "does not reset a water recovery attempt from a dry candidate with $caseName evidence",
    async ({ caseName }) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      body.observation = {
        ...body.observation,
        self: { ...body.observation.self, inWater: true, oxygen: 4 },
      };
      body.executeHandler = async (operation, _signal, fakeBody) => {
        if (operation.kind !== "control" || operation.controls.jump !== true)
          return fakeBody.result(
            operation,
            `dry-candidate-${fakeBody.executed.length}`,
            "successful",
            fakeBody.observation,
          );
        const before = fakeBody.observation;
        const after = {
          ...before,
          observedAt: new Date(Date.now() - 3_500).toISOString(),
          self: { ...before.self, inWater: false, oxygen: 20 },
        };
        fakeBody.observation = after;
        return fakeBody.result(
          operation,
          "dry-candidate-recovery",
          "successful",
          after,
          before,
        );
      };
      const runtime = createRuntime(
        store,
        body,
        new FakeAgent([emptyDecision(), emptyDecision(), emptyDecision()]),
      );
      const emitAndWaitForObservation = async (event: PlayerBodyEvent) => {
        const previousObserveCalls = body.observeCalls;
        body.emit(event);
        await eventually(() => body.observeCalls > previousObserveCalls);
        await eventually(() => !runtime.status().thinking);
      };

      await runtime.start();
      await eventually(() => runtime.status().nextWakeAt !== null);
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(
        () => store.snapshot().lastOutcome?.operation.kind === "control",
      );
      await eventually(() => !runtime.status().thinking);

      await emitAndWaitForObservation({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });

      if (caseName === "stale timestamp") {
        body.observation = {
          ...body.observation,
          observedAt: new Date(Date.now() - 12_000).toISOString(),
        };
      } else if (caseName === "unknown water state") {
        body.observation = {
          ...body.observation,
          observedAt: new Date().toISOString(),
          self: { ...body.observation.self, inWater: null, oxygen: 20 },
        };
      } else if (caseName === "different dimension") {
        body.observation = {
          ...body.observation,
          observedAt: new Date().toISOString(),
          dimension: "nether",
          self: {
            ...body.observation.self,
            position: {
              ...body.observation.self.position,
              dimension: "nether",
            },
          },
        };
      } else if (caseName === "vertical movement") {
        body.observation = {
          ...body.observation,
          observedAt: new Date().toISOString(),
          self: {
            ...body.observation.self,
            velocity: { ...body.observation.self.velocity, y: 0.051 },
          },
        };
      } else if (caseName === "nonpositive health") {
        body.observation = {
          ...body.observation,
          observedAt: new Date().toISOString(),
          self: { ...body.observation.self, health: 0 },
        };
      } else if (caseName === "low oxygen") {
        body.observation = {
          ...body.observation,
          observedAt: new Date().toISOString(),
          self: { ...body.observation.self, oxygen: 5 },
        };
      } else if (caseName === "unstable height") {
        body.observation = {
          ...body.observation,
          observedAt: new Date().toISOString(),
          self: {
            ...body.observation.self,
            position: {
              ...body.observation.self.position,
              y: body.observation.self.position.y + 0.11,
            },
          },
        };
      } else {
        body.observation = {
          ...body.observation,
          observedAt: new Date().toISOString(),
        };
      }
      await emitAndWaitForObservation(
        caseName === "different life"
          ? { type: "bot_death", at: new Date().toISOString() }
          : {
              type: "bot_damaged",
              at: new Date().toISOString(),
              source: null,
              confidence: "unknown",
            },
      );

      body.observation = {
        ...body.observation,
        observedAt: new Date().toISOString(),
        self: { ...body.observation.self, inWater: true, oxygen: 4 },
      };
      await emitAndWaitForObservation({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });

      expect(
        body.executed.filter(
          (operation) =>
            operation.kind === "control" && operation.controls.jump === true,
        ),
      ).toHaveLength(1);
      await runtime.shutdown();
    },
  );

  it("keeps owner stop immediate during bounded water recovery", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.observation = {
      ...body.observation,
      self: { ...body.observation.self, inWater: true, oxygen: 4 },
    };
    const agent = new FakeAgent([emptyDecision()]);
    let recoverySignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      recoverySignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        signal?.addEventListener(
          "abort",
          () =>
            resolve(
              fakeBody.result(
                operation,
                "recovery-stopped",
                "interrupted",
                null,
              ),
            ),
          { once: true },
        );
      });
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => body.executed.length === 1);

    await runtime.stop("Builder");

    expect(recoverySignal?.aborted).toBe(true);
    expect(body.executed).toEqual([jump]);
    expect(runtime.status().stopped).toBe(true);
  });

  it("preserves queued damage context when an older reflex is superseded", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const move: Extract<PlayerOperation, { kind: "move_to" }> = {
      kind: "move_to",
      position: { x: 8, y: 64, z: 8 },
      range: 2,
    };
    const agent = new FakeAgent([makeDecision([move])]);
    let finishOldReflex: (() => void) | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (operation.kind === "move_to") {
        return await new Promise<PlayerOperationResult>((resolve) => {
          signal?.addEventListener(
            "abort",
            () =>
              resolve(
                fakeBody.result(
                  operation,
                  "move-interrupted",
                  "interrupted",
                  null,
                ),
              ),
            { once: true },
          );
        });
      }
      if (operation.kind === "look_sweep") {
        return await new Promise<PlayerOperationResult>((resolve) => {
          finishOldReflex = () =>
            resolve(
              fakeBody.result(
                operation,
                "old-reflex-interrupted",
                "interrupted",
                null,
              ),
            );
        });
      }
      return fakeBody.result(
        operation,
        "queued-water-recovery",
        "successful",
        fakeBody.observation,
      );
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(
      () => body.executed.length === 2 && finishOldReflex !== undefined,
    );

    body.emit({ type: "bot_death", at: new Date().toISOString() });
    body.observation = {
      ...body.observation,
      self: { ...body.observation.self, inWater: true, oxygen: 4 },
    };
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    finishOldReflex?.();

    await eventually(() => body.executed.length === 3);
    await eventually(
      () =>
        store.snapshot().lastOutcome?.operation.kind === "control" &&
        store.snapshot().lastOutcome?.status === "unverified",
    );
    expect(store.snapshot().lastOutcome?.summary).toContain(
      "water_recovery:unresolved",
    );
    const recalled = store.recall("水の中に行った理由は？", 7);

    expect(body.executed).toEqual([move, look, jump]);
    expect(
      recalled.some((memory) =>
        memory.content.includes(
          "plan.purpose=React once to damage using fresh Body-visible information.",
        ),
      ),
    ).toBe(true);
  });

  it.each([
    { label: "oxygen unknown", inWater: true, oxygen: null },
    { label: "not in water", inWater: false, oxygen: 4 },
  ] as const)(
    "keeps the existing damage reflex when recovery evidence is incomplete ($label)",
    async ({ inWater, oxygen }) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      body.observation = {
        ...body.observation,
        self: { ...body.observation.self, inWater, oxygen },
      };
      const agent = new FakeAgent([emptyDecision()]);
      const runtime = createRuntime(store, body, agent);

      await runtime.start();
      await eventually(() => runtime.status().nextWakeAt !== null);
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(() => store.snapshot().lastOutcome !== null);

      expect(body.executed).toEqual([look]);
    },
  );

  it.each([
    { label: "unchanged water observation", afterWater: true },
    { label: "unknown post-recovery water state", afterWater: null },
  ] as const)(
    "reobserves after bounded jump and leaves $label unresolved",
    async ({ afterWater }) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      body.observation = {
        ...body.observation,
        self: { ...body.observation.self, inWater: true, oxygen: 4 },
      };
      body.executeHandler = async (operation, _signal, fakeBody) => {
        const before = fakeBody.observation;
        const after = {
          ...before,
          self: { ...before.self, inWater: afterWater },
        };
        return fakeBody.result(
          operation,
          "water-recovery-unresolved",
          "successful",
          after,
          before,
        );
      };
      const agent = new FakeAgent([emptyDecision(), emptyDecision()]);
      const runtime = createRuntime(store, body, agent);

      await runtime.start();
      await eventually(() => runtime.status().nextWakeAt !== null);
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(
        () => store.snapshot().lastOutcome?.operation.kind === "control",
      );
      await runtime.receiveChat("Builder", "状況を教えて");

      expect(agent.inputs).toHaveLength(2);
      expect(agent.inputs[1]?.observation.self).toMatchObject({
        inWater: true,
        oxygen: 4,
      });
      expect(body.executed).toEqual([jump]);
      expect(store.snapshot().lastOutcome?.status).toBe("unverified");
      expect(store.snapshot().lastOutcome?.summary).toContain(
        "water_recovery:unresolved",
      );
      expect(store.snapshot().lastOutcome?.expectedOutcome).toContain(
        "does not establish surfacing",
      );
      expect(store.snapshot().lastOutcome?.expectedOutcome).toContain(
        "continued water or low oxygen as unresolved",
      );
    },
  );

  it("keeps the failed target blocked after a transient dry frame and stable escape", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const target = 44;
    const collect: PlayerOperation = { kind: "collect_item", entityId: target };
    const otherTarget = 48;
    const goal = {
      title: "Collect the submerged item",
      successCondition: "Bring the item to safety.",
      source: "owner" as const,
    };
    const rewordedGoal = {
      title: "Gather the oak log",
      successCondition: "Add the oak log to inventory.",
      source: "self" as const,
    };
    body.observation = {
      ...body.observation,
      self: { ...body.observation.self, inWater: true, oxygen: 7 },
    };
    const initial = {
      ...makeDecision([collect]),
      goal,
      plan: {
        purpose: "Collect the requested item.",
        steps: [
          {
            operation: collect,
            expectedOutcome: "The observed item is collected.",
          },
        ],
      },
    };
    const agent = new FakeAgent([
      initial,
      { ...makeDecision([collect]), goal: rewordedGoal },
      { ...makeDecision([collect]), goal: rewordedGoal },
      ownerGoalDecision([collect], "Collect the submerged item again"),
    ]);
    let finishRecovery: (() => void) | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      const before = fakeBody.observation;
      if (operation.kind === "collect_item") {
        const count = fakeBody.executed.filter(
          (candidate) => candidate.kind === "collect_item",
        ).length;
        if (count > 1)
          return fakeBody.result(
            operation,
            `later-${fakeBody.executed.length}`,
            "successful",
            fakeBody.observation,
            before,
          );
        return await new Promise<PlayerOperationResult>((resolve) => {
          signal?.addEventListener(
            "abort",
            () =>
              resolve(
                fakeBody.result(
                  operation,
                  "water-collection-interrupted",
                  "interrupted",
                  fakeBody.observation,
                  before,
                ),
              ),
            { once: true },
          );
        });
      }
      if (operation.kind === "control")
        return await new Promise<PlayerOperationResult>((resolve) => {
          finishRecovery = () => {
            const after = {
              ...fakeBody.observation,
              observedAt: new Date().toISOString(),
              self: {
                ...fakeBody.observation.self,
                oxygen: 20,
                inWater: false,
              },
            };
            fakeBody.observation = after;
            resolve(
              fakeBody.result(
                operation,
                "water-recovery-progress",
                "successful",
                after,
                before,
              ),
            );
          };
        });
      return fakeBody.result(
        operation,
        `later-${fakeBody.executed.length}`,
        "successful",
        fakeBody.observation,
        fakeBody.observation,
      );
    };
    const runtime = createRuntime(store, body, agent, undefined, 10_000);

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    body.observation = {
      ...body.observation,
      self: { ...body.observation.self, inWater: true, oxygen: 4 },
    };
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "vitals",
    });
    await eventually(() => body.executed.length === 2);
    await eventually(
      () => store.snapshot().lastOutcome?.operation.kind === "collect_item",
    );
    expect(store.snapshot().lastOutcome?.status).toBe("interrupted");
    expect(store.snapshot().lastOutcome?.summary).toContain(
      "water_recovery:acquisition_interrupted; trigger=inWater:true,oxygen:4",
    );
    expect(body.executed[1]).toEqual(jump);

    finishRecovery?.();
    await eventually(
      () =>
        store.snapshot().lastOutcome?.operation.kind === "control" &&
        store
          .snapshot()
          .lastOutcome?.summary.includes("water_recovery:dry_observed") ===
          true,
    );
    expect(store.snapshot().lastOutcome?.status).toBe("unverified");
    expect(store.snapshot().lastOutcome?.summary).toContain(
      "stable escape remains unconfirmed",
    );

    const sameTarget = droppedItemEntity(target, 1, "oak_log");
    body.observation = {
      ...body.observation,
      observedAt: new Date().toISOString(),
      self: { ...body.observation.self, inWater: true, oxygen: 20 },
      perception: {
        ...body.observation.perception,
        entities: [sameTarget],
        nearbyDroppedItems: makeNearbyDroppedItems([sameTarget]),
      },
    };
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "entities",
    });
    await vi.advanceTimersByTimeAsync(1_600);
    await eventually(() => agent.inputs.length >= 2);
    expect(agent.inputs[1]?.observation.self).toMatchObject({
      inWater: true,
      oxygen: 20,
    });
    expect(store.snapshot().goal).toEqual(rewordedGoal);
    expect(body.executed).toHaveLength(2);

    body.observation = {
      ...body.observation,
      observedAt: new Date().toISOString(),
      self: { ...body.observation.self, inWater: false, oxygen: 20 },
    };
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "position",
    });
    await vi.advanceTimersByTimeAsync(1_600);
    await eventually(() => agent.inputs.length >= 3);
    expect(body.executed).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(2_100);
    const safeOtherTarget = droppedItemEntity(otherTarget, 2, "birch_log");
    body.observation = {
      ...body.observation,
      observedAt: new Date().toISOString(),
      perception: {
        ...body.observation.perception,
        entities: [sameTarget, safeOtherTarget],
        nearbyDroppedItems: makeNearbyDroppedItems([
          sameTarget,
          safeOtherTarget,
        ]),
      },
    };
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "entities",
    });
    await eventually(() => body.executed.length === 3);
    expect(body.executed[2]).toMatchObject({
      kind: "collect_item",
      entityId: otherTarget,
    });

    await eventually(() => !runtime.status().thinking);
    await runtime.receiveChat("Builder", "同じアイテムも回収して");
    await eventually(() => body.executed.length === 4);
    expect(body.executed[3]).toMatchObject({
      kind: "collect_item",
      entityId: target,
    });
    await eventually(() => {
      const outcome = store.snapshot().lastOutcome;
      return (
        outcome?.operation.kind === "collect_item" &&
        outcome.operation.entityId === target &&
        outcome.status === "successful"
      );
    });

    body.observation = {
      ...body.observation,
      observedAt: new Date().toISOString(),
      self: { ...body.observation.self, inWater: true, oxygen: 4 },
    };
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(
      () =>
        body.executed.filter(
          (operation) =>
            operation.kind === "control" && operation.controls.jump === true,
        ).length === 2,
    );
    finishRecovery?.();
    await eventually(() => {
      const outcome = store.snapshot().lastOutcome;
      return (
        outcome?.operation.kind === "control" &&
        outcome.summary.includes("water_recovery:dry_observed")
      );
    });
    await eventually(() => !runtime.status().thinking);
  });

  it("lets owner stop supersede a pending low-oxygen collection observation", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const collect: PlayerOperation = { kind: "collect_item", entityId: 45 };
    const agent = new FakeAgent([makeDecision([collect])]);
    let holdObservation = false;
    let releaseObservation: (() => void) | undefined;
    body.observeHandler = async () => {
      if (!holdObservation) return;
      await new Promise<void>((resolve) => {
        releaseObservation = resolve;
      });
    };
    body.executeHandler = async (operation, signal, fakeBody) =>
      await new Promise<PlayerOperationResult>((resolve) => {
        signal?.addEventListener(
          "abort",
          () =>
            resolve(
              fakeBody.result(
                operation,
                "owner-stopped-collection",
                "interrupted",
                null,
              ),
            ),
          { once: true },
        );
      });
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    holdObservation = true;
    body.observation = {
      ...body.observation,
      self: { ...body.observation.self, inWater: true, oxygen: 4 },
    };
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "vitals",
    });
    await eventually(() => body.observeCalls >= 2);

    await runtime.stop("Builder");
    releaseObservation?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(runtime.status().stopped).toBe(true);
    expect(body.executed).toHaveLength(1);
    await runtime.shutdown();
  });

  it.each([
    { label: "water state unknown", inWater: null, oxygen: 4 },
    { label: "oxygen unknown", inWater: true, oxygen: null },
  ] as const)(
    "does not interrupt collection for incomplete water evidence ($label)",
    async ({ inWater, oxygen }) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const agent = new FakeAgent([
        makeDecision([{ kind: "collect_item", entityId: 46 }]),
      ]);
      let collectSignal: AbortSignal | undefined;
      body.executeHandler = async (operation, signal, fakeBody) =>
        await new Promise<PlayerOperationResult>((resolve) => {
          collectSignal = signal;
          signal?.addEventListener(
            "abort",
            () =>
              resolve(
                fakeBody.result(
                  operation,
                  "incomplete-water-evidence",
                  "interrupted",
                  null,
                ),
              ),
            { once: true },
          );
        });
      const runtime = createRuntime(store, body, agent);

      await runtime.start();
      await eventually(() => body.executed.length === 1);
      body.observation = {
        ...body.observation,
        self: { ...body.observation.self, inWater, oxygen },
      };
      body.emit({
        type: "state_changed",
        at: new Date().toISOString(),
        reason: "vitals",
      });
      await eventually(() => body.observeCalls >= 2);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(collectSignal?.aborted).toBe(false);
      expect(body.executed).toHaveLength(1);
      await runtime.stop("Builder");
      expect(runtime.status().stopped).toBe(true);
    },
  );

  it.each([
    [20, false, "sand", "move_to"],
    [17, false, "sand", "move_to"],
    [14, false, "grass_block", "move_to"],
    [6, true, "stone", "move_to"],
    [17, true, "stone", "attack"],
    [4, false, "lava", "attack"],
    [4, false, "water", "attack"],
    [4, false, null, "attack"],
  ] as const)(
    "reassesses a water melee with air remaining (hp %i, armed %s, bank %s)",
    async (health, armed, bank, kind) => {
      const { store } = freshStore();
      const body = Object.assign(new FakeBody(store), {
        worksite: () => ({
          cell: ({ x, y }: { x: number; y: number }) =>
            y > 64 ? "air" : y < 64 ? "clay" : x <= -3 ? bank : "water",
          rangedHazards: () => [{ x: 2, y: 64, z: 0 }],
          targets: () => [],
        }),
      });
      const v = makeObservation({
        health,
        equipment: {
          ...body.observation.self.equipment,
          hand: armed ? gearItem("iron_sword", 0) : null,
        },
        nearbyHostiles: makeNearbyHostiles([
          { ...hostileEntity(55, 2), name: "drowned" },
        ]),
      });
      const runtime = createRuntime(
        store,
        body,
        new FakeAgent([emptyDecision()]),
      );
      await runtime.start();
      await eventually(() => runtime.status().nextWakeAt !== null);
      body.observation = { ...v, self: { ...v.self, inWater: true } };
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(() => body.executed.length > 0);
      expect(body.executed[0]).toMatchObject(
        kind === "attack"
          ? { kind, entityId: 55 }
          : { kind, position: { x: -2.5, y: 65, z: 0.5 } },
      );
      await runtime.shutdown();
    },
  );

  it.each([
    ["drowned", 8, 20, true, "move_to"],
    ["skeleton", 8, 20, true, "move_to"],
    ["witch", 9.5, 20, true, "move_to"],
    ["witch", 9.5, 20, false, "look_sweep"],
    ["drowned", 8, 20, false, "look_sweep"],
    ["zombie", 8, 20, true, "look_sweep"],
    ["zombie", 2, 6, true, "move_to"],
    ["zombie", 2, 6, false, "attack"],
    ["zombie", 2, 20, true, "attack"],
  ] as const)(
    "reacts once to %s at %i blocks while idle (health %i, known ground %s)",
    async (name, range, health, loaded, kind) => {
      const { store } = freshStore();
      const body = Object.assign(new FakeBody(store), {
        worksite: () => ({
          cell: ({ y }: { y: number }) =>
            !loaded ? null : y === 63 ? "grass_block" : "air",
          targets: () => [],
        }),
      });
      body.observation = makeObservation({
        health,
        nearbyHostiles: makeNearbyHostiles([
          { ...hostileEntity(55, range), name },
        ]),
      });
      const agent = new FakeAgent([emptyDecision()]);
      const runtime = createRuntime(store, body, agent);
      await runtime.start();
      await eventually(() => runtime.status().nextWakeAt !== null);
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(
        () => store.snapshot().lastOutcome?.operation.kind === kind,
      );
      expect(body.executed).toHaveLength(1);
      if (kind === "move_to")
        expect(body.executed[0]).toMatchObject({
          kind,
          position: { x: -6.5, y: 64, z: 0.5 },
          range: 0.5,
        });
      expect(agent.inputs).toHaveLength(1);
    },
  );

  it("uses the last projectile death and received hazards for movement only, without an attack ray", async () => {
    // Respawn retries also use real asynchronous I/O. Keep this clock live.
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), {
      worksite: () => ({
        cell: ({ y }: { y: number }) => (y === 63 ? "stone" : "air"),
        rangedHazards: () => [{ x: 0, y: 60, z: 18 }],
        targets: () => [],
      }),
    });
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    const at = new Date().toISOString();
    body.emit({
      type: "bot_death",
      at,
      cause: {
        confidence: "observed",
        source: null,
        provenance: "death_notification",
        causeKey: "death.attack.trident",
      },
    });
    let attempts = 0;
    body.observeHandler = () => {
      if (attempts++ < 2) throw Error("Spawn chunks not ready");
    };
    body.emit({ type: "bot_respawn", at, deathAt: at });
    await eventually(() => body.executed.length > 0, 3500);
    expect(attempts).toBeGreaterThan(2);
    expect(body.executed[0]).toMatchObject({
      kind: "move_to",
      position: { z: -6.5 },
    });
    await runtime.shutdown();
  });
  it.each(["wounded", "arrived", "stop"])(
    "rechecks a prolonged wounded escape without overlapping actions (%s)",
    async (mode) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      const body = Object.assign(new FakeBody(store), {
        worksite: () => ({
          cell: ({ y }: { y: number }) => (y === 63 ? "stone" : "air"),
          targets: () => [],
        }),
      });
      const runtime = createRuntime(
        store,
        body,
        new FakeAgent([emptyDecision()]),
      );
      await runtime.start();
      await vi.advanceTimersByTimeAsync(10);
      const hit = () =>
        body.emit({
          type: "bot_damaged",
          at: new Date().toISOString(),
          source: null,
          confidence: "unknown",
        });
      body.observation = makeObservation({
        health: 15,
        nearbyHostiles: makeNearbyHostiles([
          hostileEntity(15, 3),
          hostileEntity(16, 4),
        ]),
      });
      let first: AbortSignal | undefined;
      let arrive: (() => void) | undefined;
      let busy = 0,
        overlap = 0;
      body.executeHandler = async (op, signal) => {
        if (busy++) overlap++;
        try {
          if (body.executed.length === 1) {
            first = signal;
            return await new Promise<PlayerOperationResult>((resolve) => {
              arrive = () =>
                resolve(
                  body.result(op, "escaped", "successful", body.observation),
                );
              signal?.addEventListener(
                "abort",
                () => resolve(body.result(op, "recheck", "interrupted", null)),
                { once: true },
              );
            });
          }
          return body.result(op, "other", "successful", body.observation);
        } finally {
          busy--;
        }
      };
      hit();
      await vi.advanceTimersByTimeAsync(1000);
      hit();
      expect(body.executed[0]?.kind).toBe("move_to");
      expect(first?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1100);
      if (mode === "stop") await runtime.stop("Builder");
      if (mode === "arrived") {
        body.observation = makeObservation();
        arrive?.();
      } else {
        hit();
        hit();
      }
      await vi.advanceTimersByTimeAsync(90);
      expect(overlap).toBe(0);
      expect(first?.aborted).toBe(mode !== "arrived");
      expect(body.executed).toHaveLength(mode === "wounded" ? 2 : 1);
      if (mode === "wounded") {
        const [first, second] = body.executed;
        if (first?.kind !== "move_to" || second?.kind !== "move_to")
          throw Error("missing exit");
        expect(
          Math.hypot(
            first.position.x - second.position.x,
            first.position.z - second.position.z,
          ),
        ).toBeGreaterThanOrEqual(1.8);
      }
      await runtime.shutdown();
    },
  );

  it("changes direction after a lethal first move on the same respawn tile", async () => {
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), {
      worksite: () => ({
        cell: ({ y }: { y: number }) => (y === 63 ? "stone" : "air"),
        targets: () => [],
      }),
    });
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([emptyDecision()]),
    );
    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.observation = makeObservation({
      health: 20,
      nearbyHostiles: makeNearbyHostiles([hostileEntity(15, 2)]),
    });
    body.executeHandler = async (op) => {
      if (body.executed.length === 1) {
        const at = new Date().toISOString();
        body.emit({ type: "bot_death", at });
        body.emit({ type: "bot_respawn", at, deathAt: at });
        return body.result(
          op,
          "lost",
          "interrupted",
          null,
          body.observation,
          false,
        );
      }
      return body.result(op, "escaped", "successful", body.observation);
    };
    const at = new Date().toISOString();
    body.emit({ type: "bot_respawn", at, deathAt: at });
    await eventually(() => body.executed.length >= 2);
    const [first, second] = body.executed;
    if (first?.kind !== "move_to" || second?.kind !== "move_to")
      throw Error("missing escape");
    expect(Math.abs(first.position.z)).toBeLessThan(1);
    expect(Math.abs(second.position.z)).toBeGreaterThan(3);
    await runtime.shutdown();
  });

  it.each([false, true])(
    "keeps the spawn sprint only during continuous pursuit (lost contact: %s)",
    async (lost) => {
      vi.useFakeTimers();
      const { store } = freshStore();
      const body = Object.assign(new FakeBody(store), {
        worksite: () => ({
          cell: ({ y }: { y: number }) => (y === 63 ? "stone" : "air"),
          targets: () => [],
        }),
      });
      const execute = vi.spyOn(body as PlayerBody, "execute");
      const runtime = createRuntime(
        store,
        body,
        new FakeAgent([emptyDecision(), emptyDecision()]),
      );
      await runtime.start();
      await vi.advanceTimersByTimeAsync(10);
      const contact = (id: number) =>
        makeObservation({
          health: 14,
          nearbyHostiles: makeNearbyHostiles([hostileEntity(id, 5)]),
        });
      body.observation = contact(15);
      const at = new Date().toISOString();
      body.emit({ type: "bot_respawn", at, deathAt: at });
      await vi.advanceTimersByTimeAsync(250);
      expect(execute.mock.calls.at(-1)?.[3]?.escapeSprint).toBe(true);
      // Keep the last escape inside the 6.5 s chase window as spawn grace ends.
      vi.setSystemTime(Date.now() + 13500);
      await vi.advanceTimersByTimeAsync(200);
      vi.setSystemTime(Date.now() + 1500);
      if (lost) body.observation = makeObservation({ health: 14 });
      await vi.advanceTimersByTimeAsync(200);
      execute.mockClear();
      body.observation = contact(lost ? 16 : 15);
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await vi.advanceTimersByTimeAsync(350);
      expect(execute.mock.calls[0]?.[0].kind).toBe("move_to");
      expect(!!execute.mock.calls[0]?.[3]?.escapeSprint).toBe(!lost);
      await runtime.shutdown();
    },
  );

  it("leaves a respawn site at full health before damage, turning around a wall and climbing a step", async () => {
    const { store } = freshStore();
    const body = Object.assign(new FakeBody(store), {
      worksite: () => ({
        cell: ({ x, y, z }: { x: number; y: number; z: number }) => {
          if (z < 0 || z > 2 || x > 0 || (x < 0 && z === 0)) return null;
          if (z === 0) return y === 63 ? "stone" : "air";
          return y === 64 ? "dirt" : y === 65 ? "short_grass" : "air";
        },
        targets: () => [],
      }),
    });
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.observation = makeObservation({
      health: 20,
      nearbyHostiles: makeNearbyHostiles([hostileEntity(15, 2)]),
    });
    const at = new Date().toISOString();
    body.emit({ type: "bot_respawn", at, deathAt: at });
    await eventually(() => body.executed.length > 0);
    expect(body.executed[0]).toMatchObject({
      kind: "move_to",
      position: { x: -5.5, y: 65, z: 1.5 },
    });
    expect(agent.inputs).toHaveLength(1);
    await runtime.shutdown();
  });

  it("attacks one nearby unoccluded hostile from a fresh observation when damage source is unknown", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const owner = {
      ...visibleEntity(16, 1),
      name: "Builder",
      kind: "player",
      username: "Builder",
      isPlayer: true,
    };
    const nearest = hostileEntity(17, 2);
    const farther = hostileEntity(18, 3);
    body.observation = makeObservation({
      entities: [owner, nearest, farther],
      nearbyHostiles: makeNearbyHostiles([owner, nearest, farther]),
    });
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(
      () => store.snapshot().lastOutcome?.operation.kind === "attack",
    );

    expect(body.executed).toEqual([
      playerOperationSchema.parse({ kind: "attack", entityId: 17 }),
    ]);
    expect(agent.inputs).toHaveLength(1);
    expect(store.snapshot().lastOutcome?.status).toBe("successful");
  });

  it("returns to work after a single contact even when the hit leaves a visible live mob", async () => {
    const { store } = freshStore();
    const repeated = vi.fn(() => false);
    const body = Object.assign(new FakeBody(store), {
      hasRepeatedDamageFrom: repeated,
    });
    const target = hostileEntity(17, 2);
    body.observation = makeObservation({
      nearbyHostiles: makeNearbyHostiles([target]),
    });
    body.executeHandler = async (operation) => ({
      ...body.result(
        operation,
        "single-contact",
        "successful",
        body.observation,
      ),
      observedEffect: { type: "entity_hit", entityId: target.id },
    });
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([emptyDecision()]),
    );
    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    store.saveWork(startWork("camp", body.observation, true));
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: { kind: "mob", name: "zombie", category: "Hostile mobs" },
      confidence: "observed",
    });
    await eventually(
      () =>
        repeated.mock.calls.length > 0 && runtime.status().nextWakeAt !== null,
    );
    expect(repeated).toHaveBeenCalledWith(target.id);
    expect(body.executed).toEqual([{ kind: "attack", entityId: target.id }]);
    expect(store.work()?.status).toBe("active");
    expect(store.snapshot().plan).toBeNull();
  });

  it("equips the ranked owned weapon before retaliation and passes the observed hand to the next provider input", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const heldTool = gearItem("diamond_pickaxe", 36);
    const weapon = gearItem("iron_sword", 9);
    const target = hostileEntity(17, 2);
    body.observation = makeObservation({
      inventory: [weapon, heldTool],
      equipment: { ...body.observation.self.equipment, hand: heldTool },
      entities: [],
      nearbyHostiles: makeNearbyHostiles([target]),
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      if (operation.kind !== "equip")
        return fakeBody.result(
          operation,
          "retaliation-attack",
          "successful",
          fakeBody.observation,
        );
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: {
          ...before.self,
          equipment: { ...before.self.equipment, hand: weapon },
        },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "retaliation-equip",
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(
      () => store.snapshot().lastOutcome?.operation.kind === "attack",
    );

    expect(body.executed).toEqual([
      { kind: "equip", item: "iron_sword", destination: "hand" },
      { kind: "attack", entityId: target.id },
    ]);
    expect(body.results[0]?.after?.self.equipment.hand?.name).toBe(
      "iron_sword",
    );
    expect(body.results[1]?.before?.self.equipment.hand?.name).toBe(
      "iron_sword",
    );
    expect(agent.inputs).toHaveLength(1);

    await runtime.receiveChat("Builder", "いま何を持っている？");

    expect(agent.inputs).toHaveLength(2);
    expect(agent.inputs[1]?.observation.self.equipment.hand?.name).toBe(
      "iron_sword",
    );
  });

  it("attacks directly when the best weapon is already held or no weapon is owned", async () => {
    for (const inventoryCase of ["best-held", "none"] as const) {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const target = hostileEntity(17, 2);
      const heldWeapon = gearItem("netherite_sword", 36);
      body.observation = makeObservation({
        inventory:
          inventoryCase === "best-held"
            ? [heldWeapon, gearItem("iron_sword", 9)]
            : [gearItem("apple", 9)],
        equipment: {
          ...body.observation.self.equipment,
          hand: inventoryCase === "best-held" ? heldWeapon : null,
        },
        entities: [target],
        nearbyHostiles: makeNearbyHostiles([target]),
      });
      const agent = new FakeAgent([emptyDecision()]);
      const runtime = createRuntime(store, body, agent);

      await runtime.start();
      await eventually(() => runtime.status().nextWakeAt !== null);
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(
        () => store.snapshot().lastOutcome?.operation.kind === "attack",
      );

      expect(body.executed).toEqual(
        inventoryCase === "best-held"
          ? [{ kind: "attack", entityId: target.id }]
          : [{ kind: "look_sweep" }, { kind: "attack", entityId: target.id }],
      );
      expect(agent.inputs).toHaveLength(1);
    }
  });

  it("equips an owned enchanted sword through the bounded fallback before retaliation", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const heldTool = gearItem("stick", 36);
    const enchantedWeapon = {
      ...gearItem("diamond_sword", 9),
      enchantments: [{ name: "sharpness", level: 2 }],
    };
    const target = hostileEntity(17, 2);
    body.observation = makeObservation({
      inventory: [enchantedWeapon, heldTool],
      equipment: { ...body.observation.self.equipment, hand: heldTool },
      entities: [],
      nearbyHostiles: makeNearbyHostiles([target]),
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      if (operation.kind !== "equip")
        return fakeBody.result(
          operation,
          "enchanted-retaliation-attack",
          "successful",
          fakeBody.observation,
        );
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: {
          ...before.self,
          equipment: {
            ...before.self.equipment,
            hand: enchantedWeapon,
          },
        },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "enchanted-retaliation-equip",
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(
      () => store.snapshot().lastOutcome?.operation.kind === "attack",
    );

    expect(body.executed).toEqual([
      { kind: "equip", item: "diamond_sword", destination: "hand" },
      { kind: "attack", entityId: target.id },
    ]);
    expect(body.results[0]?.after?.self.equipment.hand?.enchantments).toEqual([
      { name: "sharpness", level: 2 },
    ]);
    expect(agent.inputs).toHaveLength(1);
  });

  it("keeps the owner stop authoritative while retaliation weapon equip is in flight", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const heldTool = gearItem("diamond_pickaxe", 36);
    const weapon = gearItem("iron_sword", 9);
    const target = hostileEntity(17, 2);
    body.observation = makeObservation({
      inventory: [weapon, heldTool],
      equipment: { ...body.observation.self.equipment, hand: heldTool },
      entities: [],
      nearbyHostiles: makeNearbyHostiles([target]),
    });
    const agent = new FakeAgent([emptyDecision()]);
    let equipSignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      equipSignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        const finish = (): void =>
          resolve(
            fakeBody.result(
              operation,
              "retaliation-equip-stopped",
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
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => body.executed.length === 1);
    await runtime.stop("Builder");

    expect(equipSignal?.aborted).toBe(true);
    expect(store.snapshot().stopped).toBe(true);
    expect(body.executed).toEqual([
      { kind: "equip", item: "iron_sword", destination: "hand" },
    ]);
    expect(agent.inputs).toHaveLength(1);
  });

  it("does not attack after weapon equip fails or the hostile is no longer attackable", async () => {
    for (const outcome of [
      "failed",
      "target-disappeared",
      "target-occluded",
      "target-far",
    ] as const) {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const heldTool = gearItem("diamond_pickaxe", 36);
      const weapon = gearItem("iron_sword", 9);
      const target = hostileEntity(17, 2);
      body.observation = makeObservation({
        inventory: [weapon, heldTool],
        equipment: { ...body.observation.self.equipment, hand: heldTool },
        entities: [],
        nearbyHostiles: makeNearbyHostiles([target]),
      });
      body.executeHandler = async (operation, _signal, fakeBody) => {
        if (operation.kind !== "equip")
          return fakeBody.result(
            operation,
            "retaliation-attack",
            "successful",
            fakeBody.observation,
          );
        if (outcome === "failed")
          return fakeBody.result(
            operation,
            "retaliation-equip",
            "failed",
            null,
          );
        const updatedTarget = hostileEntity(
          target.id,
          outcome === "target-far" ? 4 : 2,
        );
        const after = makeObservation({
          inventory: [weapon, heldTool],
          equipment: {
            ...fakeBody.observation.self.equipment,
            hand: weapon,
          },
          entities: outcome === "target-disappeared" ? [] : [updatedTarget],
          nearbyHostiles:
            outcome === "target-disappeared"
              ? makeNearbyHostiles([])
              : outcome === "target-occluded"
                ? makeNearbyHostiles([], 1)
                : makeNearbyHostiles([updatedTarget]),
        });
        fakeBody.observation = after;
        return fakeBody.result(
          operation,
          "retaliation-equip",
          "successful",
          after,
        );
      };
      const agent = new FakeAgent([emptyDecision()]);
      const runtime = createRuntime(store, body, agent);

      await runtime.start();
      await eventually(() => runtime.status().nextWakeAt !== null);
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(() => body.executed.length === 1);
      if (outcome !== "failed")
        await eventually(() => runtime.status().nextWakeAt !== null);

      expect(body.executed).toEqual([
        { kind: "equip", item: "iron_sword", destination: "hand" },
      ]);
      expect(agent.inputs).toHaveLength(1);
      expect(store.snapshot().lastOutcome?.operation.kind).toBe("equip");
    }
  });

  it("uses one bounded sweep when only occluded or non-hostile nearby information is available", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.observation = makeObservation({
      entities: [visibleEntity(17, 1)],
      nearbyHostiles: makeNearbyHostiles([], 1),
    });
    body.executeHandler = async (operation, _signal, fakeBody) =>
      fakeBody.result(operation, "reflex-unverified", "unverified", null);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => store.snapshot().lastOutcome !== null);

    expect(body.executed).toEqual([{ kind: "look_sweep" }]);
    expect(store.snapshot().lastOutcome?.status).toBe("unverified");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(agent.inputs).toHaveLength(1);
  });

  it("lets owner stop and ordinary authenticated owner input supersede a damage reflex", async () => {
    const evaluation = vi.fn();
    const stopped = {
      store: CompanionStore.open(":memory:", {
        evaluation,
        ownerUsername: "Builder",
      }),
    };
    stores.push(stopped.store);
    const stoppedBody = new FakeBody(stopped.store);
    const stoppedAgent = new FakeAgent([emptyDecision()]);
    const stoppedRuntime = createRuntime(
      stopped.store,
      stoppedBody,
      stoppedAgent,
    );
    await stoppedRuntime.start();
    await eventually(() => stoppedRuntime.status().nextWakeAt !== null);
    await stoppedRuntime.stop("Builder");
    stoppedBody.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    expect(stoppedBody.executed).toHaveLength(0);
    expect(evaluation).not.toHaveBeenCalled();
    expect(stoppedAgent.inputs).toHaveLength(1);

    const { store } = freshStore();
    const body = new FakeBody(store);
    const attackTarget = hostileEntity(19, 2);
    body.observation = makeObservation({
      entities: [attackTarget],
      nearbyHostiles: makeNearbyHostiles([attackTarget]),
    });
    const agent = new FakeAgent([
      emptyDecision(),
      interleavedReplyDecision(null, "update_goal"),
      ownerGoalDecision([], "敵から離れる"),
    ]);
    const runtime = createRuntime(store, body, agent);
    let attackSignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      attackSignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        signal?.addEventListener(
          "abort",
          () =>
            resolve(
              fakeBody.result(
                operation,
                "reflex-cancelled",
                "interrupted",
                null,
              ),
            ),
          { once: true },
        );
      });
    };

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => body.executed.length === 1);
    await runtime.receiveChat("Builder", "この敵から離れて");

    expect(attackSignal?.aborted).toBe(true);
    expect(agent.inputs).toHaveLength(3);
    expect(agent.inputs[1]?.ownerMessage).toBe("この敵から離れて");
    expect(agent.inputs[2]?.ownerMessage).toBe("この敵から離れて");
    expect(store.snapshot().lastOutcome?.status).toBe("interrupted");
  });

  it("coalesces repeated damage while an attack is already running", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const target = hostileEntity(23, 2);
    body.observation = makeObservation({
      entities: [target],
      nearbyHostiles: makeNearbyHostiles([target]),
    });
    const agent = new FakeAgent([
      makeDecision([
        playerOperationSchema.parse({ kind: "attack", entityId: 23 }),
      ]),
    ]);
    let attackSignal: AbortSignal | undefined;
    let finishAttack: (() => void) | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      attackSignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        finishAttack = () =>
          resolve(
            fakeBody.result(
              operation,
              "planned-attack",
              "successful",
              fakeBody.observation,
            ),
          );
      });
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    for (let index = 0; index < 3; index += 1)
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });

    expect(attackSignal?.aborted).toBe(false);
    expect(agent.inputs).toHaveLength(1);
    finishAttack?.();
    await eventually(
      () => store.snapshot().lastOutcome?.status === "successful",
    );
    expect(body.executed).toHaveLength(1);
    expect(agent.inputs).toHaveLength(1);
  });

  it("preserves queued owner chat when a damage burst arrives as a reflex is cancelled", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([
      emptyDecision(),
      interleavedReplyDecision(null, "update_goal"),
      ownerGoalDecision([], "危険から離れる"),
    ]);
    const runtime = createRuntime(store, body, agent);
    let reflexSignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      reflexSignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        signal?.addEventListener(
          "abort",
          () => {
            for (let index = 0; index < 3; index += 1)
              body.emit({
                type: "bot_damaged",
                at: new Date().toISOString(),
                source: null,
                confidence: "unknown",
              });
            resolve(
              fakeBody.result(operation, "old-reflex", "interrupted", null),
            );
          },
          { once: true },
        );
      });
    };

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => body.executed.length === 1);
    await runtime.receiveChat("Builder", "危険から離れて");

    expect(reflexSignal?.aborted).toBe(true);
    expect(agent.inputs).toHaveLength(3);
    expect(agent.inputs[1]?.ownerMessage).toBe("危険から離れて");
    expect(agent.inputs[2]?.ownerMessage).toBe("危険から離れて");
    expect(store.snapshot().lastOutcome?.status).toBe("interrupted");
    expect(body.executed).toHaveLength(1);
  });
});

it.each([true, false])(
  "leaves lava on the first anonymous hit even if physics contact lags (%s)",
  async (inLava) => {
    const { store } = freshStore();
    let hot = false;
    const body = Object.assign(new FakeBody(store), {
      worksite: () => ({
        cell: ({ x, y, z }: { x: number; y: number; z: number }) =>
          y < 64 || y > 65 || z !== 0 || x < 0 || x > 4
            ? "stone"
            : hot && x === 0 && y === 64
              ? "lava"
              : "air",
        targets: () => [],
      }),
    });
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([emptyDecision()]),
    );
    await runtime.start();
    try {
      await eventually(() => runtime.status().nextWakeAt !== null);
      hot = true;
      const v = makeObservation({ health: 18 });
      body.observation = { ...v, self: { ...v.self, inLava } };
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(() => body.executed.length > 0);
      expect(body.executed[0]).toMatchObject({
        kind: "move_to",
        position: { x: 4.5, y: 64, z: 0.5 },
      });
    } finally {
      await runtime.shutdown();
    }
  },
);

it.each(["burn", "attacker", "stop", "blocked"])(
  "keeps a guarded lava exit through repeated burn ticks but yields to a new threat or stop (%s)",
  async (mode) => {
    vi.useFakeTimers();
    const { store } = freshStore();
    let hot = false,
      blocked = false;
    const body = Object.assign(new FakeBody(store), {
      worksite: () => ({
        cell: ({ x, y, z }: { x: number; y: number; z: number }) =>
          y < 64 || y > 65 || z !== 0 || x < 0 || x > 6 || (blocked && x === 3)
            ? "stone"
            : hot && x === 0 && y === 64
              ? "lava"
              : "air",
        targets: () => [],
      }),
    });
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([emptyDecision()]),
    );
    await runtime.start();
    try {
      await vi.advanceTimersByTimeAsync(10);
      hot = true;
      const v = makeObservation({ health: 18 });
      body.observation = { ...v, self: { ...v.self, inLava: true } };
      let active: AbortSignal | undefined;
      body.executeHandler = async (op, signal) => {
        if (active)
          return body.result(op, "other", "successful", body.observation);
        active = signal;
        return await new Promise<PlayerOperationResult>((resolve) => {
          signal?.addEventListener(
            "abort",
            () => resolve(body.result(op, "interrupted", "interrupted", null)),
            { once: true },
          );
        });
      };
      const hit = (mob = false) =>
        body.emit({
          type: "bot_damaged",
          at: new Date().toISOString(),
          source: mob
            ? { kind: "mob", name: "zombie", category: "Hostile mobs" }
            : null,
          confidence: mob ? "observed" : "unknown",
        });
      hit();
      await vi.advanceTimersByTimeAsync(2100);
      expect(body.executed[0]).toMatchObject({
        kind: "move_to",
        position: { x: 6.5 },
      });
      expect(active?.aborted).toBe(false);
      blocked = mode === "blocked";
      if (mode === "stop") await runtime.stop("Builder");
      else hit(mode === "attacker");
      await vi.advanceTimersByTimeAsync(90);
      expect(active?.aborted).toBe(mode !== "burn");
      if (mode === "burn") expect(body.executed).toHaveLength(1);
    } finally {
      await runtime.shutdown();
    }
  },
);
