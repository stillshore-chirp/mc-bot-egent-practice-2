import { expect, it, vi } from "vitest";
import { CompanionStore } from "../../src/player/store.js";
import {
  createRuntime,
  deferred,
  emptyDecision,
  eventually,
  FakeAgent,
  FakeBody,
  freshStore,
  hostileEntity,
  makeNearbyHostiles,
  makeObservation,
  stores,
} from "./runtime-fixture.js";

function retreatBody(store: CompanionStore) {
  return Object.assign(new FakeBody(store), {
    worksite: () => ({
      cell: ({ y }: { y: number }) => (y === 63 ? "stone" : "air"),
      targets: () => [],
    }),
  });
}

function hit(body: FakeBody) {
  body.emit({
    type: "bot_damaged",
    at: new Date().toISOString(),
    source: null,
    confidence: "unknown",
  });
}

it.each(["moving", "recheck queued"] as const)(
  "keeps an owner stop across a late retreat success and SQLite reopen (%s)",
  async (phase) => {
    vi.useFakeTimers();
    const { store, path } = freshStore();
    const body = retreatBody(store);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);
    const danger = makeObservation({
      health: 15,
      nearbyHostiles: makeNearbyHostiles([
        hostileEntity(15, 3),
        hostileEntity(16, 4),
      ]),
    });
    body.observation = danger;
    const arrived = deferred<undefined>();
    let movement: AbortSignal | undefined;
    body.executeHandler = async (op, signal) => {
      const before = body.observation;
      if (op.kind !== "move_to") throw Error("Expected an escape move");
      movement = signal;
      // The server completed the move but its confirmation is still in flight.
      await arrived.promise;
      body.observation = {
        ...before,
        self: {
          ...before.self,
          position: { ...before.self.position, ...op.position },
        },
      };
      return body.result(
        op,
        "late-arrival",
        "successful",
        body.observation,
        before,
      );
    };
    hit(body);
    await eventually(() => body.executed.length === 1);
    const active = store.snapshot().activeOperation;
    // A concurrent hunger tick must not cancel a real escape or
    // postpone a later hit from a different source.
    await vi.advanceTimersByTimeAsync(2100);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
      starvation: true,
    });
    expect(movement?.aborted).toBe(false);
    if (phase === "recheck queued") {
      hit(body);
    }
    const alreadyCancelled = movement?.aborted;
    const stopping = runtime.stop("Builder");
    const stopped = store.snapshot();
    const cancelled = movement?.aborted;
    hit(body);
    arrived.resolve(undefined);
    expect(await stopping).toBe(true);
    expect(alreadyCancelled).toBe(phase === "recheck queued");
    expect(cancelled).toBe(true);
    expect(active?.operation.kind).toBe("move_to");
    const interruption = {
      operationId: active?.operationId,
      operation: active?.operation,
      status: "interrupted",
      bodyEvidence: { source: "owner_stop" },
    };
    const paused = {
      stopped: true,
      activeOperation: null,
      plan: null,
      lastOutcome: interruption,
    };
    expect(stopped).toMatchObject(paused);
    await vi.advanceTimersByTimeAsync(5500);
    expect(body.executed).toEqual([active?.operation]);
    expect(agent.inputs).toHaveLength(1);
    expect(runtime.status().nextWakeAt).toBeNull();
    expect(store.snapshot()).toMatchObject(paused);
    await runtime.shutdown();
    store.close();

    const reopened = CompanionStore.open(path, { ownerUsername: "Builder" });
    stores.push(reopened);
    const next = retreatBody(reopened);
    next.observation = danger;
    const nextAgent = new FakeAgent([emptyDecision()]);
    const restarted = createRuntime(reopened, next, nextAgent);
    await restarted.start();
    expect(await restarted.resume("Impostor")).toBe(false);
    hit(next);
    await vi.advanceTimersByTimeAsync(5500);
    expect(next.executed).toEqual([]);
    expect(nextAgent.inputs).toHaveLength(0);
    expect(reopened.snapshot()).toMatchObject(paused);
    // The late result is historical evidence, not authority to resume the plan.
    expect(reopened.readRecentOutcomes()).toMatchObject([
      {
        operationId: active?.operationId,
        status: "successful",
        bodyEvidence: { source: "body_result" },
      },
      interruption,
    ]);
    // A later owner resume starts from a safe scene, without replaying the exit.
    next.observation = makeObservation();
    expect(await restarted.resume("Builder")).toBe(true);
    expect(next.executed).toEqual([]);
    expect(nextAgent.inputs).toHaveLength(1);
  },
);
