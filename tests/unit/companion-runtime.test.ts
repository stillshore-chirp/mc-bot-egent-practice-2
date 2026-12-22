import { InferenceBlocked } from "../../src/player/inference-budget.js";

import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";

import {
  companionDecisionSchema,
  type CompanionDecision,
} from "../../src/player/agent.js";
import { playerOperationSchema } from "../../src/minecraft/player-body-schema.js";
import type {
  PlayerBodyObservation,
  PlayerOperationResult,
} from "../../src/minecraft/player-body.js";
import type { BodyVisibleBlock } from "../../src/minecraft/player-body-observation.js";
import { CompanionStore } from "../../src/player/store.js";
import { isImmediateStopCommand } from "../../src/player/stop-command.js";

import {
  stores,
  freshStore,
  makeHomePoiScan,
  failStopPersistence,
  makeObservation,
  gearItem,
  chestWindow,
  visibleEntity,
  droppedItemEntity,
  makeNearbyDroppedItems,
  makeDecision,
  emptyDecision,
  ownerGoalDecision,
  interleavedReplyDecision,
  deferred,
  eventually,
  FakeAgent,
  FakeBody,
  createRuntime,
  look,
  scanHome,
  jump,
} from "./runtime-fixture.js";
describe("CompanionRuntime", () => {
  it("persists declared purpose and allowlisted pre-action observation before Body dispatch", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const purpose =
      "Find the shoreline and confirm whether the path is flooded.";
    const base = makeDecision([look]);
    const decision = companionDecisionSchema.parse({
      ...base,
      plan: { ...base.plan, purpose },
    });
    const agent = new FakeAgent([decision]);
    const runtime = createRuntime(store, body, agent);
    body.observation = {
      ...makeObservation(),
      observedAt: "2026-10-10T00:00:00.000Z",
      self: { ...makeObservation().self, inWater: true, oxygen: 7 },
    };
    body.executeHandler = async (operation, _signal, fakeBody) => {
      expect(store.snapshot().activeOperation).toMatchObject({
        operation,
        purpose,
        preActionObservation: {
          source: "minecraft",
          observedAt: "2026-10-10T00:00:00.000Z",
          inWater: true,
          oxygen: 7,
        },
      });
      return fakeBody.result(
        operation,
        "synthetic-purpose-result",
        "successful",
        fakeBody.observation,
      );
    };

    await runtime.receiveChat("Builder", "周囲を確認して");

    expect(store.snapshot().lastOutcome).toMatchObject({
      purpose,
      preActionObservation: {
        observedAt: "2026-10-10T00:00:00.000Z",
        inWater: true,
        oxygen: 7,
      },
      bodyEvidence: { source: "body_result" },
    });
    expect(store.snapshot().lastOutcome?.bodyEvidence?.startedAt).toBe(
      body.results[0]?.startedAt,
    );
  });

  it("persists a successful HOME scan and supplies it to a later Agent decision", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([makeDecision([scanHome]), emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    const scan = makeHomePoiScan();
    body.executeHandler = async (operation, _signal, fakeBody) => ({
      ...fakeBody.result(
        operation,
        "synthetic-home-scan",
        "successful",
        fakeBody.observation,
      ),
      homePoiScan: scan,
    });

    await runtime.receiveChat("Builder", "近くのベッドを探して");

    expect(body.executed).toEqual([{ kind: "scan_home" }]);
    expect(store.latestObservedHomePois()).toHaveLength(1);
    expect(agent.inputs[0]?.homePoiMemories).toEqual([]);

    await runtime.receiveChat("Builder", "前に記録したベッドの場所を教えて");

    expect(agent.inputs.at(-1)?.homePoiMemories).toHaveLength(1);
    expect(agent.inputs.at(-1)?.homePoiMemories?.[0]?.metadata).toMatchObject({
      homeMemory: {
        dimension: "overworld",
        home: {
          bedName: "minecraft:white_bed",
          bedHead: { x: 8, y: 64, z: 4 },
        },
      },
    });
  });

  it("does not persist a late successful HOME scan after owner stop", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([makeDecision([scanHome]), emptyDecision()]);
    const pendingResult = deferred<PlayerOperationResult>();
    body.executeHandler = async () => pendingResult.promise;
    const runtime = createRuntime(store, body, agent);

    const ownerTurn = runtime.receiveChat("Builder", "近くのベッドを探して");
    await eventually(() => body.executed.length === 1);
    const stopping = runtime.stop("Builder");
    await eventually(() => runtime.status().stopped);
    expect(store.snapshot().stopped).toBe(true);

    pendingResult.resolve({
      ...body.result(
        scanHome,
        "late-owner-stopped-home-scan",
        "successful",
        body.observation,
      ),
      homePoiScan: makeHomePoiScan(),
    });
    await Promise.all([ownerTurn, stopping]);

    expect(body.executed).toEqual([scanHome]);
    expect(store.latestObservedHomePois()).toHaveLength(0);
    expect(store.snapshot().stopped).toBe(true);
    await runtime.shutdown();
  });

  it("does not persist HOME evidence when the before and after dimensions differ", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after: PlayerBodyObservation = {
        ...before,
        dimension: "nether",
        self: {
          ...before.self,
          position: { ...before.self.position, dimension: "nether" },
        },
      };
      return {
        ...fakeBody.result(
          operation,
          "dimension-changed-home-scan",
          "successful",
          after,
          before,
        ),
        homePoiScan: makeHomePoiScan(before.dimension),
      };
    };
    const runtime = createRuntime(
      store,
      body,
      new FakeAgent([makeDecision([scanHome]), emptyDecision()]),
    );

    await runtime.receiveChat("Builder", "近くのベッドを探して");

    expect(body.executed).toEqual([scanHome]);
    expect(store.latestObservedHomePois()).toHaveLength(0);
    await runtime.shutdown();
  });

  it("provides declared purpose and post-action evidence to a later question after synthetic respawn", async () => {
    const { store } = freshStore();
    const before = {
      source: "minecraft" as const,
      observedAt: "2026-10-10T00:00:00.000Z",
      dimension: "overworld",
      position: { x: 12, y: 64, z: 4 },
      yaw: 0,
      pitch: 0,
      health: 20,
      food: 20,
      oxygen: 20,
      inWater: false,
      inLava: false,
      onFire: false,
      suffocating: false,
      sleeping: false,
    };
    store.recordOutcome({
      operationId: "synthetic-water-purpose",
      operation: look,
      status: "successful",
      summary: "Body observed a water entry after the movement attempt.",
      expectedOutcome: "Reach the shoreline and inspect the route.",
      observedAt: "2026-10-10T00:00:02.000Z",
      purpose: "Reach the shoreline to inspect the underwater entrance.",
      preActionObservation: before,
      bodyEvidence: {
        source: "body_result",
        startedAt: "2026-10-10T00:00:00.500Z",
        completedAt: "2026-10-10T00:00:02.000Z",
        sameLife: true,
        recoveryRequired: false,
        reasonCode: null,
        before,
        after: {
          ...before,
          observedAt: "2026-10-10T00:00:02.000Z",
          inWater: true,
        },
      },
    });
    const answer = companionDecisionSchema.parse({
      speech:
        "記録された実行前の目的は水中の入口を調べることだったよ。実行前の観測では水中ではなく、Body結果では水中が観測されたよ。今は水中ではないよ。水へ入ったさらに前の理由は記録されていないよ。",
      ownerMessageDisposition: null,
      goal: null,
      plan: null,
      memoryUpdates: [],
      relationshipSummary: null,
      waitMs: 5_000,
      knowledgeQuery: null,
    });
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision(), emptyDecision(), answer]);
    const say = vi.fn(async () => undefined);
    const runtime = createRuntime(store, body, agent, say);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    await eventually(() => !runtime.status().thinking);
    body.emit({ type: "bot_death", at: "2026-10-10T00:00:03.000Z" });
    body.observation = {
      ...body.observation,
      observedAt: "2026-10-10T00:00:04.000Z",
      self: { ...body.observation.self, inWater: false, oxygen: 20 },
    };
    await eventually(() => agent.inputs.length === 2);
    await eventually(() => !runtime.status().thinking);

    await runtime.receiveChat("Builder", "復活した今、なぜ水へ行ったの？");

    expect(agent.inputs[2]?.recentOutcomes?.[0]).toMatchObject({
      purpose: "Reach the shoreline to inspect the underwater entrance.",
      preActionObservation: { inWater: false },
      bodyEvidence: { after: { inWater: true } },
    });
    expect(agent.inputs[2]?.observation.self.inWater).toBe(false);
    expect(say).toHaveBeenCalledWith(answer.speech);
  });

  it("prioritizes confirmed life history for a later question alongside current health and owner reports", async () => {
    const { store, path } = freshStore();
    const ownerReport = "前に洞窟で死亡したと報告した";
    store.remember(
      [
        {
          kind: "fact",
          content: ownerReport,
          importance: 4,
          ownerQuote: ownerReport,
        },
      ],
      { ownerMessage: ownerReport },
    );
    expect(store.latestObservedLifeMemory()).toBeNull();
    const body = new FakeBody(store);
    body.observation = {
      ...body.observation,
      self: { ...body.observation.self, health: 20 },
    };
    const answer = companionDecisionSchema.parse({
      ...emptyDecision(),
      speech:
        "Minecraftで確認した過去の死亡と復活は記録にあるよ。今の体力は現在の観測だよ。洞窟での死亡はownerからの報告として分けているよ。",
    });
    const agent = new FakeAgent([emptyDecision(), emptyDecision(), answer]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    await eventually(() => !runtime.status().thinking);
    body.emit({ type: "bot_death", at: "2026-10-10T00:00:03.000Z" });
    await eventually(() => agent.inputs.length === 2);
    await eventually(() => !runtime.status().thinking);
    body.emit({
      type: "bot_respawn",
      at: "2026-10-10T00:00:04.000Z",
      deathAt: "2026-10-10T00:00:03.000Z",
    });

    await runtime.shutdown();
    store.close();
    const reopened = CompanionStore.open(path, { ownerUsername: "Builder" });
    stores.push(reopened);
    const laterBody = new FakeBody(reopened);
    laterBody.observation = {
      ...laterBody.observation,
      self: { ...laterBody.observation.self, health: 20 },
    };
    const laterAgent = new FakeAgent([answer]);
    const laterRuntime = createRuntime(reopened, laterBody, laterAgent);

    await laterRuntime.receiveChat("Builder", "前の死亡と復活について教えて");

    const input = laterAgent.inputs[0];
    const lifeMemory = input?.memories.find((memory) => memory.kind === "life");
    const ownerMemory = input?.memories.find(
      (memory) => memory.source === "player_stated",
    );
    expect(input?.observation.self.health).toBe(20);
    expect(lifeMemory?.source).toBe("minecraft_observed");
    expect(lifeMemory?.content).toContain("2026-10-10T00:00:03.000Z");
    expect(lifeMemory?.content).toContain("2026-10-10T00:00:04.000Z");
    expect(lifeMemory?.content).toContain("死因: 未確認");
    expect(ownerMemory).toMatchObject({
      source: "player_stated",
      content: ownerReport,
    });
  });

  it("records observed life events during durable owner stop without waking or dispatching", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    await eventually(() => !runtime.status().thinking);
    await runtime.stop("Builder");
    body.emit({ type: "bot_death", at: "2026-10-10T00:00:03.000Z" });
    body.emit({
      type: "bot_respawn",
      at: "2026-10-10T00:00:04.000Z",
      deathAt: "2026-10-10T00:00:03.000Z",
    });

    expect(store.snapshot()).toMatchObject({ stopped: true, plan: null });
    expect(store.latestObservedLifeMemory()?.content).toContain(
      "Minecraftで確認 (2026-10-10T00:00:04.000Z)",
    );
    expect(agent.inputs).toHaveLength(1);
    expect(body.executed).toEqual([]);
  });

  it("does not wake or dispatch when observed life-event persistence fails", async () => {
    const { store, path } = freshStore();
    const database = new Database(path);
    try {
      database.exec(`
        CREATE TRIGGER reject_observed_life_memory
        BEFORE INSERT ON companion_memories
        WHEN NEW.kind = 'life' AND NEW.source = 'minecraft_observed'
        BEGIN
          SELECT RAISE(FAIL, 'synthetic life memory write failure');
        END;
      `);
    } finally {
      database.close();
    }
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    await eventually(() => !runtime.status().thinking);
    body.emit({ type: "bot_death", at: "2026-10-10T00:00:03.000Z" });

    expect(agent.inputs).toHaveLength(1);
    expect(body.executed).toEqual([]);
    expect(store.snapshot()).toMatchObject({
      stopped: false,
      activeOperation: null,
    });
    expect(store.latestObservedLifeMemory()).toBeNull();
  });

  it("does not dispatch when active-marker save throws after committing; reopen records unknown completion without replay", async () => {
    const { store, path } = freshStore();
    const originalSave = store.save.bind(store);
    store.save = (patch) => {
      const updated = originalSave(patch);
      if (patch.activeOperation !== undefined && patch.activeOperation !== null)
        throw new Error("Synthetic post-commit marker failure");
      return updated;
    };
    const body = new FakeBody(store);
    const base = makeDecision([look]);
    const purpose = "Inspect the path before choosing a route.";
    const agent = new FakeAgent([
      companionDecisionSchema.parse({
        ...base,
        plan: { ...base.plan, purpose },
      }),
    ]);
    const runtime = createRuntime(store, body, agent);

    await runtime.receiveChat("Builder", "周囲を確認して");

    expect(body.executed).toHaveLength(0);
    expect(store.snapshot().activeOperation).toMatchObject({ purpose });
    await runtime.shutdown();
    store.close();
    const reopened = CompanionStore.open(path, { ownerUsername: "Builder" });
    stores.push(reopened);
    expect(reopened.snapshot().activeOperation).toBeNull();
    expect(reopened.snapshot().lastOutcome).toMatchObject({
      purpose,
      status: "unverified",
      preActionObservation: { source: "minecraft" },
      bodyEvidence: { source: "process_restart", startedAt: null },
    });
    expect(body.executed).toHaveLength(0);
  });

  describe("autonomous storage", () => {
    function inspection(mode = "inspect") {
      vi.useFakeTimers();
      const { store } = freshStore();
      const body = new FakeBody(store);
      const target = { x: 1, y: 64, z: 0 };
      const chest = {
        name: "chest",
        stateId: 1,
        position: { ...target, dimension: "overworld" },
        distance: 1,
        properties: {},
      };
      const item = gearItem("diamond", 0);
      const open = playerOperationSchema.parse({
        kind: "open_window",
        target: { kind: "block", position: target },
      });
      const transfer = playerOperationSchema.parse({
        kind: "window_transfer",
        direction: "window_to_inventory",
        item: "diamond",
        count: 1,
      });
      const decision = makeDecision(
        mode.startsWith("transfer") ? [open, transfer] : [open],
      );
      const agent = new FakeAgent([
        mode === "retry" ? { ...decision, waitMs: 30000 } : decision,
        async () => {
          throw new InferenceBlocked("day");
        },
      ]);
      if (mode === "existing")
        body.observation = { ...body.observation, window: chestWindow(null) };
      body.executeHandler = async (op, _signal, b) => {
        const before = {
          ...makeObservation({ blocks: [chest] }),
          window: b.observation.window,
        };
        const failed =
          (mode === "retry" &&
            op.kind === "window_close" &&
            b.executed.length === 2) ||
          (mode === "transfer-failed" && op.kind === "window_transfer");
        const window =
          op.kind === "open_window"
            ? chestWindow(item)
            : op.kind === "window_close" && !failed
              ? null
              : failed
                ? before.window
                : chestWindow(null, gearItem("diamond", 27));
        const after = { ...before, window };
        b.observation = { ...after, perception: b.observation.perception };
        if (window && mode === "changed")
          b.observation = { ...after, window: { ...window, id: 11 } };
        if (window && mode === "cursor")
          b.observation = {
            ...after,
            window: { ...window, selectedItem: item },
          };
        return b.result(
          op,
          "inspection",
          failed ? "failed" : "successful",
          after,
          before,
          mode !== "respawn",
        );
      };
      return { store, body, agent, runtime: createRuntime(store, body, agent) };
    }
    it.each(["inspect", "transfer", "transfer-failed"])(
      "releases after %s before the next blocked judgment",
      async (mode) => {
        const { body, agent, runtime, store } = inspection(mode);
        await runtime.start();
        await vi.advanceTimersByTimeAsync(500);
        expect(body.executed.map((op) => op.kind)).toEqual([
          "open_window",
          ...(mode.startsWith("transfer") ? ["window_transfer"] : []),
          "window_close",
        ]);
        expect(body.observation.window).toBeNull();
        expect(store.snapshot().plan).toBeNull();
        expect(agent.inputs).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(30000);
        expect(agent.inputs).toHaveLength(2);
      },
    );
    it("rechecks the window before retrying a rejected close", async () => {
      const { body, runtime, agent } = inspection("retry");
      const start = Date.now();
      await runtime.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(body.executed.map((op) => op.kind)).toEqual([
        "open_window",
        "window_close",
        "window_close",
      ]);
      expect(body.observation.window).toBeNull();
      expect(runtime.status().nextWakeAt).toBe(
        new Date(start + 30000).toISOString(),
      );
      await vi.advanceTimersByTimeAsync(29000);
      expect(agent.inputs).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(600);
      expect(agent.inputs).toHaveLength(2);
    });
    it.each(["existing", "changed", "cursor", "respawn", "owner", "stop"])(
      "does not release after %s",
      async (mode) => {
        const { body, runtime } = inspection(mode);
        if (mode === "owner")
          await runtime.receiveChat("Builder", "収納を調べて");
        else {
          if (mode === "stop")
            body.observeHandler = (b) => {
              if (b.observation.window) void runtime.stop("Builder");
            };
          await runtime.start();
        }
        await vi.advanceTimersByTimeAsync(3000);
        expect(body.executed.map((op) => op.kind)).toEqual(["open_window"]);
      },
    );
  });

  it("saves only a successful chest window's container slots as past observation", async () => {
    const { store } = freshStore();
    const chest: BodyVisibleBlock = {
      name: "minecraft:trapped_chest",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const chestItem = gearItem("diamond", 0);
    const playerSlotItem = gearItem("gold_ingot", 27);
    const openedAt = new Date().toISOString();
    const body = new FakeBody(store);
    const agent = new FakeAgent([
      makeDecision([
        playerOperationSchema.parse({
          kind: "open_window",
          target: { kind: "block", position: { x: 1, y: 64, z: 0 } },
        }),
      ]),
    ]);
    const runtime = createRuntime(store, body, agent);
    body.observation = makeObservation({ blocks: [chest] });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        observedAt: openedAt,
        window: chestWindow(chestItem, playerSlotItem),
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "observed-chest-open",
        "successful",
        after,
        before,
      );
    };

    await runtime.receiveChat("Builder", "チェストの中身を確認して");

    expect(body.executed).toHaveLength(1);
    const location = store.latestObservedChestLocation();
    expect(location).toMatchObject({
      source: "minecraft_observed",
      metadata: {
        chestMemory: {
          kind: "location",
          dimension: "overworld",
          position: { x: 1, y: 64, z: 0 },
        },
      },
    });
    const contentMemories = store
      .recall("diamond", 8)
      .filter(
        (memory) =>
          memory.source === "minecraft_observed" &&
          typeof memory.metadata === "object" &&
          memory.metadata !== null &&
          "chestMemory" in memory.metadata &&
          typeof memory.metadata.chestMemory === "object" &&
          memory.metadata.chestMemory !== null &&
          "kind" in memory.metadata.chestMemory &&
          memory.metadata.chestMemory.kind === "contents",
      );
    expect(contentMemories).toHaveLength(1);
    expect(contentMemories[0]?.metadata).toMatchObject({
      chestMemory: {
        observedAt: openedAt,
        contents: [{ slot: 0, name: "diamond", count: 1 }],
      },
    });
    expect(JSON.stringify(contentMemories[0]?.metadata)).not.toContain(
      "gold_ingot",
    );
  });

  it("passes a remembered chest location into an ownerless autonomous move decision", async () => {
    const { store } = freshStore();
    const position = { x: 12, y: 64, z: -3 };
    store.rememberObservedChest({
      dimension: "overworld",
      position,
      observedAt: "2026-10-10T00:00:00.000Z",
    });
    const move = playerOperationSchema.parse({
      kind: "move_to",
      position,
      range: 2.5,
    });
    const body = new FakeBody(store);
    const agent = new FakeAgent([makeDecision([move])]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 1);

    expect(agent.inputs[0]?.ownerMessage).toBeUndefined();
    expect(agent.inputs[0]?.observation.perception.blocks).toEqual([]);
    const rememberedLocation = agent.inputs[0]?.memories.find(
      (memory) => memory.source === "minecraft_observed",
    );
    expect(rememberedLocation?.metadata).toMatchObject({
      chestMemory: { kind: "location", position },
    });
    expect(body.executed[0]).toEqual(move);
  });

  it("blocks the next plan wake after outcome persistence reports a post-commit failure and keeps owner stop available", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([
      makeDecision([look, jump]),
      makeDecision([jump]),
    ]);
    const runtime = createRuntime(store, body, agent);
    const recordOutcome = store.recordOutcome.bind(store);
    let failAfterCommit = true;
    store.recordOutcome = (input) => {
      const committed = recordOutcome(input);
      if (failAfterCommit) {
        failAfterCommit = false;
        throw new Error("Synthetic post-commit store response failure");
      }
      return committed;
    };

    await runtime.start();
    await eventually(
      () =>
        body.executed.length === 1 &&
        store.snapshot().activeOperation === null &&
        store.snapshot().plan?.steps[0]?.operation.kind === "control" &&
        !runtime.status().thinking,
    );
    const committedHistory = store.readOutcomeHistory({
      from: "2000-01-01T00:00:00.000Z",
      to: "2100-01-01T00:00:00.000Z",
      limit: 10,
    });
    expect(committedHistory.records[0]).toMatchObject({
      purpose: "Inspect the area and continue from observed results.",
      bodyEvidence: {
        source: "body_result",
        reasonCode: null,
        before: {
          source: "minecraft",
          position: { x: 0, y: 64, z: 0 },
          health: 20,
          food: 20,
          oxygen: 20,
        },
        after: { source: "minecraft", position: { x: 0, y: 64, z: 0 } },
      },
    });
    expect(JSON.stringify(committedHistory.records[0])).not.toContain(
      '"username"',
    );
    expect(JSON.stringify(committedHistory.records[0])).not.toContain(
      '"inventory"',
    );

    body.emit({ type: "reconnected", at: new Date().toISOString() });
    await eventually(
      () =>
        runtime.status().wakeReason ===
        "Body reconnected; observe before acting",
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(agent.inputs).toHaveLength(1);
    expect(body.executed).toHaveLength(1);
    expect(store.snapshot().plan?.steps[0]?.operation.kind).toBe("control");

    expect(await runtime.stop("Builder")).toBe(true);
    expect(store.snapshot()).toMatchObject({
      stopped: true,
      plan: null,
      activeOperation: null,
    });
  });

  it("records bed locations only from the current visible Body block subset", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const observedAt = "2026-10-10T00:00:00.000Z";
    const ordinaryBlock: BodyVisibleBlock = {
      name: "minecraft:stone",
      stateId: 1,
      position: { x: 1, y: 64, z: 0, dimension: "overworld" },
      distance: 1,
      properties: {},
    };
    const visibleBed: BodyVisibleBlock = {
      name: "minecraft:white_bed",
      stateId: 2,
      position: { x: 2, y: 64, z: 0, dimension: "overworld" },
      distance: 2,
      properties: {},
    };
    body.observation = {
      ...makeObservation({ blocks: [ordinaryBlock, visibleBed] }),
      observedAt,
    };
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);

    expect(store.latestObservedBedLocation()).toMatchObject({
      kind: "world",
      source: "minecraft_observed",
      metadata: {
        bedMemory: {
          kind: "location",
          dimension: "overworld",
          position: { x: 2, y: 64, z: 0 },
          observedAt,
        },
      },
    });
  });

  it("uses a remembered bed location for an out-of-sight move input", async () => {
    const { store } = freshStore();
    const position = { x: 12, y: 64, z: -3 };
    store.rememberObservedBedLocation({
      dimension: "overworld",
      position,
      observedAt: "2026-10-10T00:00:00.000Z",
    });
    const move = playerOperationSchema.parse({
      kind: "move_to",
      position,
      range: 1,
    });
    const body = new FakeBody(store);
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const after = {
        ...before,
        self: {
          ...before.self,
          position: {
            ...before.self.position,
            ...position,
          },
        },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        "bed-move",
        "successful",
        after,
        before,
      );
    };
    const agent = new FakeAgent([makeDecision([move])]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 1);

    expect(agent.inputs[0]?.observation.perception.blocks).toEqual([]);
    expect(agent.inputs[0]?.observation.dimension).toBe("overworld");
    expect(
      agent.inputs[0]?.memories.find(
        (memory) => memory.id === store.latestObservedBedLocation()?.id,
      )?.metadata,
    ).toMatchObject({
      bedMemory: { kind: "location", dimension: "overworld", position },
    });
    expect(body.observation.self.position).toMatchObject(position);
    expect(body.executed[0]).toEqual(move);
  });

  it("passes the latest 24 chronological owner and companion messages to judgment", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent);
    const messages = Array.from({ length: 30 }, (_, index) => ({
      role: index % 2 === 0 ? "owner" : "companion",
      text: `synthetic-message-${index + 1}`,
    }));
    for (const message of messages) {
      store.recordMessage(message.role, message.text);
    }

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);

    const recentMessages = agent.inputs[0]?.messages ?? [];
    expect(recentMessages).toHaveLength(24);
    expect(recentMessages.map(({ role, text }) => ({ role, text }))).toEqual(
      messages.slice(6),
    );
  });
});
describe("CompanionRuntime", () => {
  it("suppresses routine status speech while preserving replies to owner chat", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const agent = new FakeAgent([
      companionDecisionSchema.parse({
        ...emptyDecision(),
        speech: "周りを見ながら歩いているよ。",
      }),
      companionDecisionSchema.parse({
        ...emptyDecision(),
        speech: "うん、今の状況を確認するね。",
      }),
    ]);
    const runtime = createRuntime(store, body, agent, say);

    await runtime.start();
    await eventually(
      () => !runtime.status().thinking && runtime.status().nextWakeAt !== null,
    );
    expect(say).not.toHaveBeenCalled();

    await runtime.receiveChat("Builder", "状況を教えて");

    expect(say).toHaveBeenCalledTimes(1);
    expect(say).toHaveBeenCalledWith("うん、今の状況を確認するね。");
    expect(body.observeOptions.length).toBeGreaterThan(0);
    expect(
      body.observeOptions.every(
        (options) => options?.ownerPositionException === true,
      ),
    ).toBe(true);
  });

  it("runs owner follow directly, ignores movement wakes, and keeps stop authenticated", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const agent = new FakeAgent([
      interleavedReplyDecision("今の状態を確認しているよ。", "answer_only"),
    ]);
    const runtime = createRuntime(store, body, agent, say);
    const followSignals: AbortSignal[] = [];
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (operation.kind !== "follow_owner")
        return fakeBody.result(
          operation,
          `body-${fakeBody.executed.length}`,
          "successful",
          fakeBody.observation,
        );
      if (signal !== undefined) followSignals.push(signal);
      return await new Promise<PlayerOperationResult>((resolve) => {
        const finish = (): void =>
          resolve(
            fakeBody.result(
              operation,
              `body-follow-${fakeBody.executed.length}`,
              "interrupted",
              null,
            ),
          );
        if (signal?.aborted) finish();
        else signal?.addEventListener("abort", finish, { once: true });
      });
    };

    await runtime.receiveChat("Builder", "こっち来て");
    await eventually(() => body.executed.length === 1);
    expect(body.executed[0]).toEqual({ kind: "follow_owner" });
    expect(runtime.status().currentOperation?.kind).toBe("follow_owner");
    expect(runtime.recordingStatus()).toMatchObject({
      executingHead: true,
      interrupting: false,
      currentOperation: { kind: "follow_owner" },
    });
    expect(agent.inputs).toHaveLength(0);

    await runtime.receiveChat("Builder", "ついてきて");
    expect(body.executed).toHaveLength(1);
    expect(say).toHaveBeenCalledTimes(1);

    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "position",
    });
    await vi.advanceTimersByTimeAsync(1_600);
    expect(agent.inputs).toHaveLength(0);

    await runtime.receiveChat("Builder", "状況を教えて");
    expect(followSignals[0]?.aborted).toBe(false);
    expect(agent.inputs).toHaveLength(1);
    expect(say).toHaveBeenCalledWith("今の状態を確認しているよ。");

    await runtime.receiveChat("Builder", "ついてきて");
    await runtime.receiveChat("Impostor", "緊急停止命令");
    expect(followSignals[0]?.aborted).toBe(false);
    await runtime.receiveChat("Builder", "緊急停止命令");

    expect(followSignals[0]?.aborted).toBe(true);
    expect(store.snapshot().stopped).toBe(true);
    expect(agent.inputs).toHaveLength(1);
    expect(body.executed.map(({ kind }) => kind)).toEqual(["follow_owner"]);
  });

  it("accepts kana approach wording and active same-purpose follow nudges", async () => {
    for (const command of ["こっちきて", "こっち来て！"]) {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const say = vi.fn(async () => undefined);
      const agent = new FakeAgent([
        interleavedReplyDecision(null, "update_goal"),
        ownerGoalDecision([], "石を集める"),
      ]);
      const followSignals: AbortSignal[] = [];
      body.executeHandler = async (operation, signal, fakeBody) => {
        if (operation.kind !== "follow_owner")
          throw new Error(`Unexpected operation: ${operation.kind}`);
        if (signal !== undefined) followSignals.push(signal);
        return await new Promise<PlayerOperationResult>((resolve) => {
          const finish = (): void =>
            resolve(
              fakeBody.result(
                operation,
                `follow-${fakeBody.executed.length}`,
                "interrupted",
                null,
              ),
            );
          if (signal?.aborted) finish();
          else signal?.addEventListener("abort", finish, { once: true });
        });
      };
      const runtime = createRuntime(store, body, agent, say);

      await runtime.receiveChat("Builder", command);
      await eventually(() => body.executed.length === 1);
      expect(body.executed[0]).toEqual({ kind: "follow_owner" });
      expect(agent.inputs).toHaveLength(0);

      for (const reminder of [
        "こっちきて。",
        "早く来て！",
        "はやくきて",
        "早く",
        "急いで。",
      ]) {
        await runtime.receiveChat("Builder", reminder);
        expect(body.executed).toHaveLength(1);
        expect(followSignals[0]?.aborted).toBe(false);
        expect(agent.inputs).toHaveLength(0);
      }
      expect(say).toHaveBeenCalledTimes(1);

      await runtime.receiveChat("Builder", "早く石を集めて");
      expect(followSignals[0]?.aborted).toBe(true);
      expect(agent.inputs).toHaveLength(2);
      expect(agent.inputs[0]?.ownerMessage).toBe("早く石を集めて");
      expect(agent.inputs[0]?.ownerReplyContext).toEqual({
        pendingOwnerRequest: null,
      });
      expect(agent.inputs[1]?.ownerMessage).toBe("早く石を集めて");
      expect(body.executed).toHaveLength(1);
      expect(store.snapshot().goal?.title).toBe("石を集める");

      await runtime.shutdown();
    }
  });

  it("gives an empty owner decision one fallback and does not repeat it on a timer wake", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const agent = new FakeAgent([
      companionDecisionSchema.parse({ ...emptyDecision(), waitMs: 5_000 }),
      emptyDecision(),
    ]);
    const runtime = createRuntime(store, body, agent, say, 1_000);

    await runtime.receiveChat("Builder", "今の様子を教えて");

    expect(say).toHaveBeenCalledExactlyOnceWith(
      "現在の状況は確認したけれど、返答を確定できなかったよ。詳しい理由はまだ分からないよ。",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(agent.inputs).toHaveLength(2);
    expect(agent.inputs[1]?.ownerMessage).toBeUndefined();
    expect(say).toHaveBeenCalledTimes(1);
  });

  it("keeps an unknown send attached to its original question and never auto-retries it", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    let sayCalls = 0;
    const say = vi.fn(async (_text: string) => {
      sayCalls += 1;
      if (sayCalls === 1) throw new Error("synthetic say rejection");
    });
    const agent = new FakeAgent([emptyDecision(), emptyDecision()]);
    const runtime = createRuntime(store, body, agent, say, 1_000);

    await runtime.receiveChat("Builder", "周囲を確認して");

    const originalSequence = store
      .snapshot()
      .replyLifecycle.at(-1)?.ownerMessageSequence;
    expect(originalSequence).toBeDefined();
    expect(store.messageBySequence(originalSequence ?? -1)?.text).toBe(
      "周囲を確認して",
    );
    expect(
      store.replyLifecycleFor(originalSequence ?? -1)?.events.at(-1),
    ).toMatchObject({
      state: "send_unknown",
      reasonCode: "say_call_rejected",
    });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(agent.inputs).toHaveLength(2);
    expect(agent.inputs[1]?.ownerMessage).toBeUndefined();
    expect(agent.inputs[1]?.pendingOwnerRequest).toBeUndefined();
    expect(say).toHaveBeenCalledTimes(1);

    await runtime.receiveChat("Builder", "返事が来なかった理由を教えて。");
    expect(agent.inputs).toHaveLength(2);
    expect(say).toHaveBeenCalledTimes(2);
    expect(say.mock.calls[1]?.[0]).toContain("もう一度依頼して");
    expect(store.messageBySequence(originalSequence ?? -1)?.text).toBe(
      "周囲を確認して",
    );
  });

  it("does not feed an unknown prior reply into a later goal-turn answer", async () => {
    const { store } = freshStore();
    store.save({
      goal: {
        title: "Continue the synthetic task",
        successCondition: "Observe the current area.",
        source: "owner",
      },
      plan: {
        purpose: "Keep the active task context for a separate owner question.",
        steps: [{ operation: look, expectedOutcome: "The area is observed." }],
      },
      activeOperation: {
        operationId: "synthetic-active-operation",
        operation: look,
        expectedOutcome: "The area is observed.",
      },
    });
    const body = new FakeBody(store);
    let sayCalls = 0;
    const say = vi.fn(async () => {
      sayCalls += 1;
      if (sayCalls === 1) throw new Error("synthetic say rejection");
    });
    const agent = new FakeAgent([
      interleavedReplyDecision("最初の返信", "answer_only"),
      interleavedReplyDecision("次の質問への返信", "answer_only"),
    ]);
    const runtime = createRuntime(store, body, agent, say);

    await runtime.receiveChat("Builder", "最初の質問");
    const originalSequence = store
      .snapshot()
      .replyLifecycle.at(-1)?.ownerMessageSequence;
    expect(
      store.replyLifecycleFor(originalSequence ?? -1)?.events.at(-1)?.state,
    ).toBe("send_unknown");

    await runtime.receiveChat("Builder", "次の質問");
    expect(agent.inputs[1]?.ownerReplyContext).toEqual({
      pendingOwnerRequest: null,
    });
    expect(agent.inputs[1]?.pendingOwnerRequest).toBeUndefined();
    expect(say).toHaveBeenCalledTimes(2);
  });

  it("does not repeat speech when persisting a resolved send fails", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const agent = new FakeAgent([emptyDecision(), emptyDecision()]);
    const recordLifecycleEvent = store.recordReplyLifecycleEvent.bind(store);
    store.recordReplyLifecycleEvent = (sequence, state, reasonCode) => {
      if (state === "send_call_resolved")
        throw new Error("synthetic lifecycle persistence failure");
      return recordLifecycleEvent(sequence, state, reasonCode);
    };
    const runtime = createRuntime(store, body, agent, say, 1_000);

    await runtime.receiveChat("Builder", "合成の確認依頼");
    expect(say).toHaveBeenCalledTimes(1);
    expect(store.snapshot().replyLifecycle.at(-1)?.events.at(-1)?.state).toBe(
      "send_started",
    );

    await vi.advanceTimersByTimeAsync(5_000);
    expect(agent.inputs).toHaveLength(2);
    expect(agent.inputs[1]?.pendingOwnerRequest).toBeUndefined();
    expect(say).toHaveBeenCalledTimes(1);
  });

  it("does not treat generic why, reply, or water-reason questions as reply-status requests", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async (_text: string) => undefined);
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent, say);

    for (const message of ["なぜ？", "返事", "水の中に行った理由は？"]) {
      await runtime.receiveChat("Builder", message);
    }
    expect(agent.inputs.map(({ ownerMessage }) => ownerMessage)).toEqual([
      "なぜ？",
      "返事",
      "水の中に行った理由は？",
    ]);

    const decisionsBeforeReplyStatus = agent.inputs.length;
    await runtime.receiveChat("Builder", "返事が来なかった理由を教えて。");
    expect(agent.inputs).toHaveLength(decisionsBeforeReplyStatus);
    expect(say.mock.calls.at(-1)?.[0]).toContain("say呼び出しが戻った");

    for (const message of [
      "返事が遅い理由を教えて",
      "返信が遅れたのはなぜ？",
    ]) {
      await runtime.receiveChat("Builder", message);
      expect(agent.inputs).toHaveLength(decisionsBeforeReplyStatus);
      expect(say.mock.calls.at(-1)?.[0]).toContain(
        "元の質問は履歴に残っているよ",
      );
    }
  });

  it("diagnoses the newest owner question after an older send completes late", async () => {
    const { store } = freshStore();
    const olderSequence = store.recordMessage(
      "owner",
      "synthetic older request",
    );
    store.recordReplyLifecycleEvent(olderSequence, "received");
    store.recordReplyLifecycleEvent(olderSequence, "generation_started");
    store.recordReplyLifecycleEvent(olderSequence, "generated");
    store.recordReplyLifecycleEvent(olderSequence, "send_started");

    const newestSequence = store.recordMessage(
      "owner",
      "synthetic newer request",
    );
    store.recordReplyLifecycleEvent(newestSequence, "received");
    store.recordReplyLifecycleEvent(newestSequence, "generation_started");
    store.recordReplyLifecycleEvent(newestSequence, "generated");
    store.recordReplyLifecycleEvent(
      newestSequence,
      "send_unknown",
      "say_call_rejected",
    );
    store.recordReplyLifecycleEvent(olderSequence, "send_call_resolved");

    const say = vi.fn(async (_text: string) => undefined);
    const runtime = createRuntime(
      store,
      new FakeBody(store),
      new FakeAgent([]),
      say,
    );

    await runtime.receiveChat("Builder", "返信が遅れたのはなぜ？");

    expect(store.latestReplyLifecycle()?.ownerMessageSequence).toBe(
      newestSequence,
    );
    expect(say.mock.calls.at(-1)?.[0]).toContain(
      "say呼び出しの失敗が記録されているよ",
    );
  });

  it("explains a recorded generated result separately from an unresolved generation restart", async () => {
    const { store, path } = freshStore();
    const sequence = store.recordMessage(
      "owner",
      "synthetic generated request",
    );
    store.recordReplyLifecycleEvent(sequence, "received");
    store.recordReplyLifecycleEvent(sequence, "generation_started");
    store.recordReplyLifecycleEvent(sequence, "generated");
    store.close();
    stores.splice(stores.indexOf(store), 1);

    const reopened = CompanionStore.open(path, { ownerUsername: "Builder" });
    stores.push(reopened);
    const say = vi.fn(async (_text: string) => undefined);
    const runtime = createRuntime(
      reopened,
      new FakeBody(reopened),
      new FakeAgent([]),
      say,
    );

    await runtime.receiveChat("Builder", "返事が来なかった理由を教えて。");

    expect(say.mock.calls.at(-1)?.[0]).toContain(
      "再起動前に返答生成の完了を記録しているよ",
    );
    expect(say.mock.calls.at(-1)?.[0]).toContain(
      "送信開始とゲーム内表示は未確認",
    );
    expect(say.mock.calls.at(-1)?.[0]).toContain("再起動の原因も分からないよ");
    expect(say.mock.calls.at(-1)?.[0]).not.toContain("生成完了の記録がない");
  });

  it("does not speak a late owner reply after durable stop and resumes only on an explicit owner command", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const pending = deferred<CompanionDecision>();
    const say = vi.fn(async () => undefined);
    const agent = new FakeAgent([() => pending.promise, makeDecision([look])]);
    const runtime = createRuntime(store, body, agent, say);

    const ownerTurn = runtime.receiveChat("Builder", "周囲を見て");
    await eventually(() => runtime.status().thinking);
    const sequence = store
      .snapshot()
      .replyLifecycle.at(-1)?.ownerMessageSequence;
    const stopping = runtime.stop("Builder");
    expect(store.snapshot().stopped).toBe(true);
    pending.resolve(makeDecision([look]));
    await stopping;
    await ownerTurn;

    expect(store.replyLifecycleFor(sequence ?? -1)?.events.at(-1)?.state).toBe(
      "durable_stop",
    );
    expect(say).not.toHaveBeenCalled();
    expect(body.executed).toHaveLength(0);

    await runtime.receiveChat("Builder", "再開して");
    expect(store.snapshot().stopped).toBe(false);
    const resumedSequence = store
      .snapshot()
      .replyLifecycle.at(-1)?.ownerMessageSequence;
    expect(store.messageBySequence(resumedSequence ?? -1)?.text).toBe(
      "再開して",
    );
    expect(agent.inputs.at(-1)?.ownerMessage).toBe("再開して");
    expect(body.executed).toEqual([look]);
    expect(say).toHaveBeenCalled();
    expect(
      store.replyLifecycleFor(resumedSequence ?? -1)?.events.at(-1)?.state,
    ).toBe("send_call_resolved");
    expect(store.replyLifecycleFor(sequence ?? -1)?.events.at(-1)?.state).toBe(
      "durable_stop",
    );
  });

  it("explains the unfinished pre-stop question after quiet status inquiry and explicit resume", async () => {
    const { store } = freshStore();
    const originalSequence = store.recordMessage("owner", "元の未完了依頼");
    store.recordReplyLifecycleEvent(originalSequence, "received");
    store.recordReplyLifecycleEvent(originalSequence, "generation_started");
    const body = new FakeBody(store);
    const say = vi.fn(async (_text: string) => undefined);
    const agent = new FakeAgent([emptyDecision()]);
    const runtime = createRuntime(store, body, agent, say);

    await runtime.receiveChat("Builder", "緊急停止命令");
    expect(
      store.replyLifecycleFor(originalSequence)?.events.at(-1)?.state,
    ).toBe("durable_stop");
    const stoppedSpeechCount = say.mock.calls.length;

    await runtime.receiveChat("Builder", "返事が来なかった理由を教えて。");
    expect(agent.inputs).toHaveLength(0);
    expect(body.executed).toHaveLength(0);
    expect(say).toHaveBeenCalledTimes(stoppedSpeechCount);

    await runtime.receiveChat("Builder", "再開して");
    expect(runtime.status().stopped).toBe(false);
    expect(agent.inputs).toHaveLength(1);
    const resumeSequence = store
      .snapshot()
      .replyLifecycle.at(-1)?.ownerMessageSequence;
    expect(store.messageBySequence(resumeSequence ?? -1)?.text).toBe(
      "再開して",
    );

    await runtime.receiveChat("Builder", "返事が来なかった理由を教えて。");

    expect(say.mock.calls.at(-1)?.[0]).toContain(
      "永続停止で元の返答処理を止めた記録があるよ",
    );
    expect(agent.inputs).toHaveLength(1);
    expect(body.executed).toHaveLength(0);
  });

  it("gives an owner a fixed reply when the Agent fails", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async (_text: string) => undefined);
    const agent = new FakeAgent([
      async () => {
        throw new Error("synthetic decision failure");
      },
    ]);
    const runtime = createRuntime(store, body, agent, say);

    await runtime.receiveChat("Builder", "いま何をしているの？");

    expect(say).toHaveBeenCalledExactlyOnceWith(
      "依頼は受け取ったけれど、現在の状態と返答は確認できていないよ。詳しい原因はまだ分からないよ。",
    );
    expect(runtime.status().recentErrors).toHaveLength(1);
    expect(store.snapshot().replyLifecycle.at(-1)?.events).toMatchObject([
      { state: "received" },
      { state: "generation_started" },
      { state: "generation_failed", reasonCode: "judgment_failed" },
      { state: "send_started" },
      { state: "send_call_resolved" },
    ]);
  });

  it("describes an observed plan step without claiming its larger goal was achieved", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const planDecision = makeDecision([look]);
    const decision = companionDecisionSchema.parse({
      ...planDecision,
      speech: null,
      goal: {
        title: "Gather 64 oak logs",
        successCondition: "The inventory contains 64 oak logs.",
        source: "owner",
      },
    });
    const runtime = createRuntime(store, body, new FakeAgent([decision]), say);

    await runtime.receiveChat("Builder", "Gather 64 oak logs");

    expect(body.executed).toEqual([{ kind: "look_sweep" }]);
    expect(body.observation.self.inventory).toEqual([]);
    expect(store.snapshot().goal?.title).toBe("Gather 64 oak logs");
    expect(say).toHaveBeenNthCalledWith(
      1,
      "依頼を受け取ったよ。結果を確認してから伝えるね。",
    );
    expect(say).toHaveBeenNthCalledWith(
      2,
      "いま実行した操作の結果を確認できたよ。",
    );
    expect(say).not.toHaveBeenCalledWith("64本集められたよ。");
  });

  it("speaks planned owner replies only after confirmation and falls back when results are unconfirmed", async () => {
    for (const outcome of [
      "successful",
      "failed",
      "fresh-observation-failed",
    ] as const) {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const say = vi.fn(async () => undefined);
      const decision = companionDecisionSchema.parse({
        ...makeDecision([look]),
        speech: "もう完了したよ。",
      });
      const agent = new FakeAgent([decision]);
      const runtime = createRuntime(store, body, agent, say);
      let observations = 0;
      if (outcome === "fresh-observation-failed") {
        body.observeHandler = async () => {
          observations += 1;
          if (observations === 2)
            throw new Error("synthetic observation failure");
        };
      }
      const result = deferred<PlayerOperationResult>();
      body.executeHandler = async () => result.promise;

      const ownerTurn = runtime.receiveChat("Builder", "周囲を確認して");
      await eventually(() => body.executed.length === 1);
      expect(say).toHaveBeenCalledExactlyOnceWith(
        "依頼を受け取ったよ。結果を確認してから伝えるね。",
      );
      expect(say).not.toHaveBeenCalledWith("もう完了したよ。");

      const operation = body.executed[0];
      if (operation === undefined) throw new Error("Expected a Body operation");
      result.resolve(
        body.result(
          operation,
          `synthetic-${outcome}`,
          outcome === "failed" ? "failed" : "successful",
          outcome === "failed" ? null : body.observation,
        ),
      );
      await ownerTurn;

      if (outcome === "successful") {
        expect(say).toHaveBeenCalledTimes(2);
        expect(say).toHaveBeenNthCalledWith(
          1,
          "依頼を受け取ったよ。結果を確認してから伝えるね。",
        );
        expect(say).toHaveBeenNthCalledWith(2, "もう完了したよ。");
      } else {
        expect(say).toHaveBeenCalledTimes(2);
        expect(say).toHaveBeenNthCalledWith(
          1,
          "依頼を受け取ったよ。結果を確認してから伝えるね。",
        );
        expect(say).toHaveBeenNthCalledWith(
          2,
          "行動結果はまだ確認できず、完了とは言えないよ。詳しい原因はまだ分からないよ。",
        );
        expect(say).not.toHaveBeenCalledWith("もう完了したよ。");
      }
    }
  });

  it("defers a dream while the original owner request is still pending", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const originalDecision = deferred<CompanionDecision>();
    const agent = new FakeAgent([
      () => originalDecision.promise,
      async () =>
        interleavedReplyDecision(
          "その夢は今の依頼の後に一緒に考えよう。まず周囲を確認するね。",
          "answer_only",
        ),
      async () =>
        interleavedReplyDecision("依頼を続けているよ。", "answer_only"),
    ]);
    const runtime = createRuntime(store, body, agent, say);

    const originalTurn = runtime.receiveChat("Builder", "周囲を確認して");
    try {
      await eventually(() => agent.inputs.length === 1);
      expect(agent.inputs[0]?.ownerMessage).toBe("周囲を確認して");
      expect(agent.signals[0]?.aborted).toBe(false);

      await runtime.receiveChat(
        "Builder",
        "いつか海辺に灯台を作りたい。今の依頼の後に考えられる？",
      );
      await runtime.receiveChat("Builder", "元の依頼は進んでいる？");

      expect(agent.inputs).toHaveLength(3);
      expect(agent.inputs[1]).toMatchObject({
        ownerMessage: "いつか海辺に灯台を作りたい。今の依頼の後に考えられる？",
        ownerReplyContext: { pendingOwnerRequest: "周囲を確認して" },
      });
      expect(agent.inputs[2]).toMatchObject({
        ownerMessage: "元の依頼は進んでいる？",
        ownerReplyContext: { pendingOwnerRequest: "周囲を確認して" },
      });
      expect(agent.signals[0]?.aborted).toBe(false);
      expect(body.executed).toHaveLength(0);
      expect(store.snapshot().goal).toBeNull();
      expect(say).toHaveBeenNthCalledWith(
        1,
        "その夢は今の依頼の後に一緒に考えよう。まず周囲を確認するね。",
      );
      expect(say).toHaveBeenNthCalledWith(2, "依頼を続けているよ。");

      originalDecision.resolve(ownerGoalDecision([look], "周囲を確認する"));
      await originalTurn;

      expect(agent.inputs).toHaveLength(3);
      expect(agent.signals[0]?.aborted).toBe(false);
      expect(body.executed).toEqual([look]);
      expect(store.snapshot().goal?.title).toBe("周囲を確認する");
      expect(say).toHaveBeenCalledWith(
        "依頼を受け取ったよ。結果を確認してから伝えるね。",
      );
    } finally {
      originalDecision.resolve(ownerGoalDecision([look], "周囲を確認する"));
      await originalTurn;
    }
  });

  it("keeps an unfinished owner goal for factual and dream replies", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const move = playerOperationSchema.parse({
      kind: "move_to",
      position: { x: 8, y: 64, z: 8 },
      range: 2,
    });
    const agent = new FakeAgent([
      ownerGoalDecision([look], "周囲を確認する"),
      interleavedReplyDecision("いま確認中だよ。", "answer_only"),
      interleavedReplyDecision(
        "その大きな目標は、周囲の確認が終わってから一緒に考えよう。",
        "answer_only",
      ),
      interleavedReplyDecision(null, "update_goal"),
      ownerGoalDecision([move], "木を集める"),
    ]);
    let originalBodySignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) =>
      fakeBody.executed.length > 1
        ? fakeBody.result(
            operation,
            "synthetic-new-goal-operation",
            "successful",
            fakeBody.observation,
          )
        : await new Promise<PlayerOperationResult>((resolve) => {
            originalBodySignal = signal;
            const interrupted = (): void =>
              resolve(
                fakeBody.result(
                  operation,
                  "synthetic-replaced-operation",
                  "interrupted",
                  null,
                ),
              );
            if (signal?.aborted) interrupted();
            else signal?.addEventListener("abort", interrupted, { once: true });
          });
    const runtime = createRuntime(store, body, agent, say);

    const originalTurn = runtime.receiveChat("Builder", "周囲を確認して");
    await eventually(() => body.executed.length === 1);
    const originalGoal = store.snapshot().goal;
    const originalOperation = store.snapshot().activeOperation;
    expect(originalGoal?.title).toBe("周囲を確認する");
    expect(originalOperation).not.toBeNull();

    await runtime.receiveChat("Builder", "いまはどこを見ている？");
    await runtime.receiveChat(
      "Builder",
      "いつか大きな目標に挑戦したい。一緒に考えてくれる？",
    );
    expect(originalBodySignal?.aborted).toBe(false);
    expect(store.snapshot().goal).toEqual(originalGoal);
    expect(store.snapshot().activeOperation).toEqual(originalOperation);
    expect(body.executed).toHaveLength(1);

    await runtime.receiveChat("Builder", "木を集めて");
    await originalTurn;

    expect(originalBodySignal?.aborted).toBe(true);
    expect(agent.inputs[1]).toMatchObject({
      ownerMessage: "いまはどこを見ている？",
      ownerReplyContext: { pendingOwnerRequest: null },
    });
    expect(agent.inputs[2]).toMatchObject({
      ownerMessage: "いつか大きな目標に挑戦したい。一緒に考えてくれる？",
      ownerReplyContext: { pendingOwnerRequest: null },
      snapshot: {
        goal: originalGoal,
        activeOperation: originalOperation,
      },
    });
    expect(agent.inputs[3]).toMatchObject({
      ownerMessage: "木を集めて",
      ownerReplyContext: { pendingOwnerRequest: null },
    });
    expect(agent.inputs[4]?.ownerMessage).toBe("木を集めて");
    expect(agent.inputs).toHaveLength(5);
    expect(body.executed).toEqual([look, move]);
    expect(store.snapshot().goal?.title).toBe("木を集める");
    expect(say).toHaveBeenCalledWith("いま確認中だよ。");
    expect(say).toHaveBeenCalledWith(
      "その大きな目標は、周囲の確認が終わってから一緒に考えよう。",
    );
  });

  it("promotes an unblocked dream through update-goal and a fresh normal judgment", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const body = new FakeBody(store);
    const title = "海辺に灯台を作る";
    const successCondition = "灯台の完成をBody観測で確かめる";
    const dreamDecision = (): CompanionDecision =>
      companionDecisionSchema.parse({
        ...ownerGoalDecision([look], title),
        goal: { title, successCondition, source: "owner" },
        plan: {
          purpose:
            "海辺の場所を確認し、資材を集めて灯台を建て、Body観測で完成を確かめる。まず現在の観測から候補地を調べ、結果を見て次の段階を決める。",
          steps: [
            {
              operation: look,
              expectedOutcome: "新しいBody観測で周囲の候補地を確認する",
            },
          ],
        },
        waitMs: 5_000,
      });
    const agent = new FakeAgent([
      (_input, signal) =>
        new Promise<CompanionDecision>((_resolve, reject) => {
          const abort = (): void => reject(new Error("aborted"));
          if (signal?.aborted) abort();
          else signal?.addEventListener("abort", abort, { once: true });
        }),
      interleavedReplyDecision(null, "update_goal"),
      dreamDecision(),
      dreamDecision(),
    ]);
    const runtime = createRuntime(store, body, agent);
    let observationNumber = 0;
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      observationNumber += 1;
      const after = {
        ...before,
        observedAt: `2026-10-12T00:00:0${observationNumber}.000Z`,
        time: { ...before.time, timeOfDay: 7_000 + observationNumber * 1_000 },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `dream-flow-${observationNumber}`,
        "successful",
        after,
        before,
      );
    };

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    expect(agent.inputs[0]?.ownerMessage).toBeUndefined();
    expect(agent.inputs[0]?.snapshot.goal).toBeNull();

    const dreamQuestion =
      "いつか海辺に灯台を作りたい。大きな目標にできるかな？";
    await runtime.receiveChat("Builder", dreamQuestion);

    expect(agent.signals[0]?.aborted).toBe(true);
    expect(agent.inputs[1]).toMatchObject({
      ownerMessage: dreamQuestion,
      ownerReplyContext: { pendingOwnerRequest: null },
      snapshot: { goal: null, activeOperation: null },
    });
    expect(agent.inputs[2]?.ownerMessage).toBe(dreamQuestion);
    expect(store.snapshot().goal).toMatchObject({
      title,
      successCondition,
      source: "owner",
    });
    await eventually(() => body.executed.length === 1);
    expect(body.executed).toEqual([look]);
    expect(body.results[0]?.after?.time.timeOfDay).toBe(8_000);

    body.emit({
      type: "state_changed",
      at: "2026-10-12T00:00:02.000Z",
      reason: "position",
    });
    await eventually(() => agent.inputs.length === 4, 4_000);

    expect(agent.inputs[3]?.snapshot.goal).toMatchObject({
      title,
      successCondition,
      source: "owner",
    });
    expect(agent.inputs[3]?.observation.time.timeOfDay).toBe(8_000);
    await eventually(() => body.executed.length === 2);
    expect(store.snapshot().goal).toMatchObject({ title, successCondition });
  });

  it("suppresses a superseded or stopped interleaved reply", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const supersededReply = deferred<CompanionDecision>();
    const stoppedReply = deferred<CompanionDecision>();
    const agent = new FakeAgent([
      ownerGoalDecision([look], "周囲を確認する"),
      () => supersededReply.promise,
      interleavedReplyDecision("最新の質問に答えたよ。", "answer_only"),
      () => stoppedReply.promise,
    ]);
    body.executeHandler = async (operation, signal, fakeBody) =>
      await new Promise<PlayerOperationResult>((resolve) => {
        const interrupted = (): void =>
          resolve(
            fakeBody.result(
              operation,
              "synthetic-stopped-operation",
              "interrupted",
              null,
            ),
          );
        if (signal?.aborted) interrupted();
        else signal?.addEventListener("abort", interrupted, { once: true });
      });
    const runtime = createRuntime(store, body, agent, say);
    const originalTurn = runtime.receiveChat("Builder", "周囲を確認して");
    await eventually(() => body.executed.length === 1);

    const staleTurn = runtime.receiveChat("Builder", "古い質問");
    await eventually(() => agent.inputs.length === 2);
    const staleSignal = agent.signals[1];
    await runtime.receiveChat("Builder", "新しい質問");
    expect(staleSignal?.aborted).toBe(true);
    expect(say).toHaveBeenCalledWith("最新の質問に答えたよ。");
    supersededReply.resolve(
      interleavedReplyDecision("古い返事を出さないで", "answer_only"),
    );
    await staleTurn;
    expect(say).not.toHaveBeenCalledWith("古い返事を出さないで");

    const stoppedTurn = runtime.receiveChat("Builder", "停止前の質問");
    await eventually(() => agent.inputs.length === 4);
    const stoppedSignal = agent.signals[3];
    await runtime.stop("Builder");
    expect(stoppedSignal?.aborted).toBe(true);
    stoppedReply.resolve(
      interleavedReplyDecision("停止後の古い返事", "answer_only"),
    );
    await stoppedTurn;
    await originalTurn;
    expect(say).not.toHaveBeenCalledWith("古い返事を出さないで");
    expect(say).not.toHaveBeenCalledWith("停止後の古い返事");
    expect(runtime.status().stopped).toBe(true);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["invalid", "unexpected"],
  ] as const)(
    "keeps active work and uses an unknown fallback for a %s reply disposition",
    async (_caseName, disposition) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const say = vi.fn(async () => undefined);
      const undecidedReply = {
        ...interleavedReplyDecision("誤って確定した返答", "answer_only"),
        ownerMessageDisposition: disposition,
      } as unknown as CompanionDecision;
      const agent = new FakeAgent([
        ownerGoalDecision([look], "周囲を確認する"),
        undecidedReply,
      ]);
      let originalBodySignal: AbortSignal | undefined;
      body.executeHandler = async (operation, signal, fakeBody) =>
        await new Promise<PlayerOperationResult>((resolve) => {
          originalBodySignal = signal;
          const interrupted = (): void =>
            resolve(
              fakeBody.result(
                operation,
                "synthetic-unknown-reply-interruption",
                "interrupted",
                null,
              ),
            );
          if (signal?.aborted) interrupted();
          else signal?.addEventListener("abort", interrupted, { once: true });
        });
      const runtime = createRuntime(store, body, agent, say);
      const originalTurn = runtime.receiveChat("Builder", "周囲を確認して");
      await eventually(() => body.executed.length === 1);
      const originalGoal = store.snapshot().goal;
      const originalOperation = store.snapshot().activeOperation;

      await runtime.receiveChat("Builder", "いま何が見える？");

      expect(originalBodySignal?.aborted).toBe(false);
      expect(store.snapshot().goal).toEqual(originalGoal);
      expect(store.snapshot().activeOperation).toEqual(originalOperation);
      expect(body.executed).toHaveLength(1);
      expect(say).toHaveBeenCalledWith(
        "依頼は受け取ったけれど、現在の状態と返答は確認できていないよ。詳しい原因はまだ分からないよ。",
      );

      await runtime.shutdown();
      await originalTurn;
    },
  );

  it("keeps idle nudges, new goals, and quoted questions in the owner-message path", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);

    for (const message of [
      "早く",
      "急いで",
      "早く石を集めて",
      "『こっちきて』の意味は？",
    ]) {
      await runtime.receiveChat("Builder", message);
      expect(agent.inputs.at(-1)?.ownerMessage).toBe(message);
      expect(body.executed).toHaveLength(0);
    }
    expect(agent.inputs).toHaveLength(4);

    await runtime.shutdown();
  });

  it("keeps an internal follow operation from a nonconforming Agent port out of Body", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const injected = {
      ...emptyDecision(),
      plan: {
        purpose: "Attempt to follow the owner.",
        steps: [
          {
            operation: playerOperationSchema.parse({ kind: "follow_owner" }),
            expectedOutcome: "The owner remains nearby.",
          },
        ],
      },
    } as unknown as CompanionDecision;
    const agent = new FakeAgent([injected]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => runtime.status().nextWakeAt !== null);

    expect(body.executed).toHaveLength(0);
    expect(store.snapshot().plan).toBeNull();
    expect(runtime.status().recentErrors).toHaveLength(0);
  });

  it("continues a verified two-step plan with one model call and correlates Body outcomes to runtime markers", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([makeDecision([look, look])]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 2);

    expect(agent.inputs).toHaveLength(1);
    expect(body.runtimeMarkerIds).toHaveLength(2);
    expect(body.runtimeMarkerIds[0]).not.toBe(body.bodyResultIds[0]);
    expect(body.runtimeMarkerIds[1]).not.toBe(body.bodyResultIds[1]);
    expect(store.snapshot().plan).toBeNull();
    expect(store.snapshot().lastOutcome?.operationId).toBe(
      body.runtimeMarkerIds[1],
    );
    expect(runtime.status().lastOutcome?.status).toBe("successful");
  });

  it("continues a natural owner goal from a fresh Body observation", async () => {
    vi.useFakeTimers();
    const { store } = freshStore();
    const title = "海辺に灯台を作る";
    const successCondition =
      "安全な海辺の場所を見つけ、灯台の完成をBody観測で確かめる";
    const dreamDecision = (): CompanionDecision =>
      companionDecisionSchema.parse({
        ...ownerGoalDecision([look], title),
        goal: { title, successCondition, source: "owner" },
        plan: {
          purpose: "まず周囲を確認し、観測後に同じ目標を続ける",
          steps: [
            {
              operation: look,
              expectedOutcome: "周囲の状態をBody観測で確認する",
            },
          ],
        },
        waitMs: 5_000,
      });
    const body = new FakeBody(store);
    const agent = new FakeAgent([dreamDecision(), dreamDecision()]);
    const runtime = createRuntime(store, body, agent);
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      const observationNumber = fakeBody.executed.length;
      if (observationNumber === 1) {
        expect(store.snapshot().goal).toMatchObject({
          title,
          successCondition,
          source: "owner",
        });
        expect(store.snapshot().plan).toMatchObject({
          purpose: "まず周囲を確認し、観測後に同じ目標を続ける",
          steps: [
            {
              operation: look,
              expectedOutcome: "周囲の状態をBody観測で確認する",
            },
          ],
        });
      }
      const timeOfDay = observationNumber === 1 ? 8_000 : 10_000;
      const after = {
        ...before,
        observedAt:
          observationNumber === 1
            ? "2026-10-11T00:00:01.000Z"
            : "2026-10-11T00:00:03.000Z",
        time: { ...before.time, timeOfDay },
      };
      fakeBody.observation = after;
      return fakeBody.result(
        operation,
        `dream-step-${observationNumber}`,
        "successful",
        after,
        before,
      );
    };

    const ownerMessage =
      "いつか海辺に灯台を作りたい。安全な場所を見つけて、完成したか確かめたい。";
    await runtime.receiveChat("Builder", ownerMessage);

    expect(agent.inputs).toHaveLength(1);
    expect(agent.inputs[0]?.ownerMessage).toBe(ownerMessage);
    expect(store.snapshot().goal).toMatchObject({
      title,
      successCondition,
      source: "owner",
    });
    expect(body.results[0]?.after?.time.timeOfDay).toBe(8_000);

    body.emit({
      type: "state_changed",
      at: "2026-10-11T00:00:02.000Z",
      reason: "position",
    });
    await eventually(() => agent.inputs.length === 2, 4_000);

    expect(agent.inputs[1]?.snapshot.goal).toMatchObject({
      title,
      successCondition,
      source: "owner",
    });
    expect(agent.inputs[1]?.observation.time.timeOfDay).toBe(8_000);
    await eventually(() => body.executed.length === 2);
    expect(body.results[1]?.after?.time.timeOfDay).toBe(10_000);
    expect(store.snapshot().goal).toMatchObject({ title, successCondition });
  });

  it("continues a plan to collect a received drop outside the visible entity list", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const drop = droppedItemEntity(43, 12, "oak_log", 1);
    body.observation = makeObservation({
      entities: [],
      nearbyDroppedItems: makeNearbyDroppedItems([drop]),
    });
    const collect = playerOperationSchema.parse({
      kind: "collect_item",
      entityId: drop.id,
    });
    store.save({
      plan: {
        purpose: "Protect the received drop while choosing the next action.",
        steps: [
          {
            operation: look,
            expectedOutcome: "The current observation is refreshed.",
          },
          {
            operation: collect,
            expectedOutcome: "The received drop is collected.",
          },
        ],
      },
    });
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const before = fakeBody.observation;
      if (operation.kind === "collect_item") {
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
          perception: {
            ...before.perception,
            nearbyDroppedItems: makeNearbyDroppedItems([]),
          },
        };
        fakeBody.observation = after;
        return fakeBody.result(
          operation,
          "planned-drop-collected",
          "successful",
          after,
          before,
        );
      }
      return fakeBody.result(
        operation,
        "plan-observation-refreshed",
        "successful",
        before,
        before,
      );
    };
    const agent = new FakeAgent([makeDecision([look, collect])]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => body.executed.length === 2);

    expect(body.executed).toEqual([
      look,
      { kind: "collect_item", entityId: drop.id },
    ]);
    expect(agent.inputs).toHaveLength(1);
    expect(store.snapshot().plan).toBeNull();
  });

  it("preserves the relationship summary on null and persists a meaningful update", async () => {
    const { store } = freshStore();
    store.save({ relationshipSummary: "以前から一緒に探索している。" });
    const body = new FakeBody(store);
    const agent = new FakeAgent([
      makeDecision(),
      makeDecision([], "森で迷った経験から、慎重な相談を大切にしている。"),
    ]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(
      () => !runtime.status().thinking && runtime.status().nextWakeAt !== null,
    );
    expect(store.snapshot().relationshipSummary).toBe(
      "以前から一緒に探索している。",
    );

    await runtime.receiveChat("Builder", "あの森で一緒に迷ったね");
    expect(store.snapshot().relationshipSummary).toBe(
      "森で迷った経験から、慎重な相談を大切にしている。",
    );
  });

  it("uses one follow-up judgment only when registry information is needed", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([
      companionDecisionSchema.parse({
        ...emptyDecision(),
        knowledgeQuery: "oak planks",
      }),
      emptyDecision(),
    ]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 2);

    expect(agent.inputs).toHaveLength(2);
    expect(body.knowledgeCalls).toEqual(["oak planks"]);
    expect(agent.inputs[1]?.knowledge?.query).toBe("oak planks");
    expect(body.knowledgeCalls).toHaveLength(1);
  });

  it("clears a failed plan and waits for a new judgment instead of running its stale next step", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([makeDecision([look, look]), emptyDecision()]);
    body.executeHandler = async (operation, _signal, fakeBody) =>
      fakeBody.result(operation, "body-failed", "failed", fakeBody.observation);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => store.snapshot().lastOutcome?.status === "failed");
    expect(store.snapshot().plan).toBeNull();

    await runtime.receiveChat("Builder", "状況を教えて");

    expect(agent.inputs).toHaveLength(2);
    expect(body.executed).toHaveLength(1);
    expect(store.snapshot().plan).toBeNull();
  });

  it("durably stops across restart, fences a late model response, and authorizes resume only for the owner", async () => {
    const { store, path } = freshStore();
    const body = new FakeBody(store);
    const pending = deferred<CompanionDecision>();
    const agent = new FakeAgent([() => pending.promise]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    expect(await runtime.stop("Impostor")).toBe(false);
    const stopping = runtime.stop("Builder");
    expect(store.snapshot().stopped).toBe(true);
    pending.resolve(makeDecision([look]));
    await stopping;
    expect(body.executed).toHaveLength(0);
    await runtime.shutdown();
    store.close();

    const reopened = CompanionStore.open(path, { ownerUsername: "Builder" });
    stores.push(reopened);
    expect(reopened.snapshot().stopped).toBe(true);
    const resumedRuntime = createRuntime(
      reopened,
      new FakeBody(reopened),
      new FakeAgent([emptyDecision()]),
    );
    await resumedRuntime.receiveChat("Impostor", "再開");
    expect(reopened.snapshot().stopped).toBe(true);
    await resumedRuntime.receiveChat("Builder", "再開");
    expect(reopened.snapshot().stopped).toBe(false);
    expect(resumedRuntime.status().running).toBe(true);
  });

  it("prioritizes an authenticated stop over message persistence and stays paused when stop persistence fails", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const pending = deferred<CompanionDecision>();
    const agent = new FakeAgent([() => pending.promise]);
    const runtime = createRuntime(store, body, agent);
    failStopPersistence(store);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    await runtime.receiveChat("Impostor", "緊急停止命令");
    expect(runtime.status().stopped).toBe(false);

    const stopping = runtime.receiveChat("Builder", "緊急停止命令");
    await eventually(() => agent.signals[0]?.aborted === true);
    expect(runtime.status()).toMatchObject({ stopped: true, running: false });
    expect(store.snapshot().stopped).toBe(false);
    pending.resolve(emptyDecision());
    await stopping;

    await runtime.receiveChat("Builder", "続けて");
    expect(await runtime.resume("Builder", "再開")).toBe(false);
    expect(agent.inputs).toHaveLength(1);
    expect(body.executed).toHaveLength(0);
    expect(runtime.status().stopped).toBe(true);
    expect(runtime.status().recentErrors[0]?.code).toBe(
      "owner_stop_persistence_failed",
    );
  });

  it("cancels an active Body operation even when the durable stop transaction throws", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([makeDecision([look, look])]);
    let bodySignal: AbortSignal | undefined;
    body.executeHandler = async (operation, signal, fakeBody) => {
      bodySignal = signal;
      return await new Promise<PlayerOperationResult>((resolve) => {
        signal?.addEventListener(
          "abort",
          () =>
            resolve(
              fakeBody.result(
                operation,
                "body-cancelled-on-stop",
                "interrupted",
                null,
              ),
            ),
          { once: true },
        );
      });
    };
    const runtime = createRuntime(store, body, agent);
    failStopPersistence(store);

    await runtime.start();
    await eventually(() => body.executed.length === 1);
    await runtime.receiveChat("Builder", "緊急停止命令");

    expect(bodySignal?.aborted).toBe(true);
    expect(body.stopActiveCalls).toBe(1);
    expect(body.executed).toHaveLength(1);
    expect(store.snapshot().stopped).toBe(false);
    expect(store.snapshot().activeOperation).toBeNull();
    expect(runtime.status()).toMatchObject({ stopped: true, running: false });
  });

  it("lets authenticated owner chat interrupt an active action and discards the old plan", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([
      makeDecision([look, look]),
      interleavedReplyDecision(null, "update_goal"),
      ownerGoalDecision([look], "安全な場所へ戻る"),
    ]);
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (fakeBody.executed.length > 1)
        return fakeBody.result(
          operation,
          "body-new-intent",
          "successful",
          fakeBody.observation,
        );
      return await new Promise<PlayerOperationResult>((resolve) => {
        signal?.addEventListener(
          "abort",
          () =>
            resolve(
              fakeBody.result(
                operation,
                "body-interrupted",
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
    await eventually(() => body.executed.length === 1);
    expect(runtime.status().currentOperation?.kind).toBe("look_sweep");
    await runtime.receiveChat("Builder", "今は戻ろう");

    expect(agent.inputs).toHaveLength(3);
    expect(agent.inputs[1]).toMatchObject({
      ownerMessage: "今は戻ろう",
      ownerReplyContext: { pendingOwnerRequest: null },
    });
    expect(agent.inputs[2]?.ownerMessage).toBe("今は戻ろう");
    expect(body.executed).toHaveLength(2);
    expect(store.snapshot().lastOutcome?.status).toBe("successful");
    expect(store.snapshot().plan).toBeNull();
  });

  it("coalesces benign events during judgment and tolerates incidental target movement", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const cow = visibleEntity(17, 1);
    body.observation = makeObservation({ entities: [cow] });
    const pending = deferred<CompanionDecision>();
    const agent = new FakeAgent([
      () => pending.promise,
      makeDecision([
        look,
        playerOperationSchema.parse({ kind: "attack", entityId: 17 }),
      ]),
    ]);
    body.executeHandler = async (operation, _signal, fakeBody) => {
      const result = fakeBody.result(
        operation,
        `body-world-${fakeBody.executed.length}`,
        "successful",
        fakeBody.observation,
      );
      if (fakeBody.executed.length === 1)
        fakeBody.observation = makeObservation({
          entities: [visibleEntity(17, 4)],
        });
      return result;
    };
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "entities",
    });
    body.emit({
      type: "state_changed",
      at: new Date().toISOString(),
      reason: "blocks",
    });
    pending.resolve(
      makeDecision([
        look,
        playerOperationSchema.parse({ kind: "attack", entityId: 17 }),
      ]),
    );
    await eventually(() => body.executed.length === 2);

    expect(agent.inputs).toHaveLength(1);
    expect(body.executed[1]).toMatchObject({ kind: "attack", entityId: 17 });
  });

  it("reacts to damage from fresh Body information without a model rejudgment", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const pending = deferred<CompanionDecision>();
    const agent = new FakeAgent([
      async (_input, signal) => {
        signal?.addEventListener(
          "abort",
          () => pending.resolve(makeDecision([look])),
          {
            once: true,
          },
        );
        return pending.promise;
      },
      emptyDecision(),
    ]);
    const runtime = createRuntime(store, body, agent);

    await runtime.start();
    await eventually(() => agent.inputs.length === 1);
    body.observation = makeObservation({ health: 10 });
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => body.executed.length === 1);

    expect(agent.inputs).toHaveLength(1);
    expect(body.executed[0]).toEqual({ kind: "look_sweep" });
    expect(store.snapshot().lastOutcome?.status).toBe("successful");
  });

  it("explains a damage interruption once without blocking the reflex action", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const interruptionReply =
      "ダメージ対応を優先して、元の返答を中断したよ。元の返答はまだ届けられておらず、実行中の操作があれば結果も未確認だよ。";
    const pendingSpeech = deferred<undefined>();
    const damageAction = deferred<PlayerOperationResult>();
    const say = vi.fn(async (text: string) => {
      if (text === interruptionReply) await pendingSpeech.promise;
    });
    const agent = new FakeAgent([
      companionDecisionSchema.parse({
        ...makeDecision([look]),
        speech: "依頼は完了したよ。",
      }),
    ]);
    body.executeHandler = async (operation, signal, fakeBody) => {
      if (fakeBody.executed.length === 1)
        return await new Promise<PlayerOperationResult>((resolve) => {
          const interrupted = (): void =>
            resolve(
              fakeBody.result(
                operation,
                "synthetic-owner-action-interrupted",
                "interrupted",
                null,
              ),
            );
          if (signal?.aborted) interrupted();
          else signal?.addEventListener("abort", interrupted, { once: true });
        });
      return damageAction.promise;
    };
    const runtime = createRuntime(store, body, agent, say);

    const ownerTurn = runtime.receiveChat("Builder", "周囲を確認して");
    await eventually(() => body.executed.length === 1);
    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    await eventually(() => body.executed.length === 2);

    expect(say).toHaveBeenCalledWith(
      "依頼を受け取ったよ。結果を確認してから伝えるね。",
    );
    expect(say).toHaveBeenCalledWith(interruptionReply);
    expect(say).toHaveBeenCalledTimes(2);
    expect(say).not.toHaveBeenCalledWith("依頼は完了したよ。");

    body.emit({
      type: "bot_damaged",
      at: new Date().toISOString(),
      source: null,
      confidence: "unknown",
    });
    expect(body.executed).toHaveLength(2);
    expect(say).toHaveBeenCalledTimes(2);

    pendingSpeech.resolve(undefined);
    await eventually(() =>
      store
        .recentMessages(24)
        .some((message) => message.text === interruptionReply),
    );
    const damageOperation = body.executed[1];
    if (damageOperation === undefined)
      throw new Error("Expected a damage-reflex operation");
    damageAction.resolve(
      body.result(
        damageOperation,
        "synthetic-damage-action",
        "successful",
        body.observation,
      ),
    );
    await ownerTurn;

    expect(say).toHaveBeenCalledTimes(2);
    expect(
      store
        .recentMessages(24)
        .filter((message) => message.text === interruptionReply),
    ).toHaveLength(1);
    await runtime.shutdown();
  });

  it.each(["new owner message", "owner stop"] as const)(
    "suppresses a pending damage interruption explanation after %s supersedes it",
    async (supersedingAction) => {
      const { store } = freshStore();
      const body = new FakeBody(store);
      const say = vi.fn(async () => undefined);
      const agent = new FakeAgent([
        companionDecisionSchema.parse({
          ...makeDecision([look]),
          speech: "前の依頼は完了したよ。",
        }),
        interleavedReplyDecision("最新の質問へ返答したよ。", "answer_only"),
      ]);
      const pendingDamageObservation = deferred<undefined>();
      body.observeHandler = async (fakeBody) => {
        if (fakeBody.observeCalls === 2) await pendingDamageObservation.promise;
      };
      body.executeHandler = async (operation, signal, fakeBody) => {
        if (fakeBody.executed.length > 1)
          return fakeBody.result(
            operation,
            "synthetic-damage-reflex",
            "successful",
            fakeBody.observation,
          );
        return await new Promise<PlayerOperationResult>((resolve) => {
          const interrupted = (): void =>
            resolve(
              fakeBody.result(
                operation,
                "synthetic-superseded-owner-action",
                "interrupted",
                null,
              ),
            );
          if (signal?.aborted) interrupted();
          else signal?.addEventListener("abort", interrupted, { once: true });
        });
      };
      const runtime = createRuntime(store, body, agent, say);

      const ownerTurn = runtime.receiveChat("Builder", "周囲を確認して");
      await eventually(() => body.executed.length === 1);
      body.emit({
        type: "bot_damaged",
        at: new Date().toISOString(),
        source: null,
        confidence: "unknown",
      });
      await eventually(() => body.observeCalls === 2);

      const supersedingTurn =
        supersedingAction === "new owner message"
          ? runtime.receiveChat("Builder", "いま何が見える？")
          : runtime.receiveChat("Builder", "緊急停止命令");
      if (supersedingAction === "owner stop")
        await eventually(() => runtime.status().stopped);
      pendingDamageObservation.resolve(undefined);
      await Promise.all([ownerTurn, supersedingTurn]);

      expect(say).not.toHaveBeenCalledWith(
        "ダメージ対応を優先して、元の返答を中断したよ。元の返答はまだ届けられておらず、実行中の操作があれば結果も未確認だよ。",
      );
      if (supersedingAction === "new owner message") {
        expect(agent.inputs.at(-1)?.ownerMessage).toBe("いま何が見える？");
        expect(say).toHaveBeenCalledWith("最新の質問へ返答したよ。");
        expect(body.executed).toHaveLength(2);
        expect(store.snapshot().lastOutcome?.status).toBe("successful");
      } else {
        expect(runtime.status().stopped).toBe(true);
        expect(agent.inputs).toHaveLength(1);
        expect(body.executed).toHaveLength(1);
      }

      await runtime.shutdown();
    },
  );
});
describe("owner stop command", () => {
  it("matches only the complete unmodified stop token", () => {
    expect(isImmediateStopCommand("緊急停止命令")).toBe(true);
    expect(isImmediateStopCommand(" 緊急停止命令 ")).toBe(false);
    expect(isImmediateStopCommand("『緊急停止命令』")).toBe(false);
    expect(isImmediateStopCommand("緊急停止命令！")).toBe(false);
    expect(isImmediateStopCommand("緊急停止命令の意味は？")).toBe(false);
    expect(isImmediateStopCommand("通常会話のあとに止まって")).toBe(false);
  });

  it("checks raw owner input before trimming or truncation", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const agent = new FakeAgent([]);
    const runtime = createRuntime(store, body, agent);
    const stopToken = "緊急停止命令";
    const longPrefix = `${stopToken}${" ".repeat(2_000 - stopToken.length)}x`;
    const ordinaryMessages = [
      ` ${stopToken} `,
      `『${stopToken}』`,
      `${stopToken}！`,
      `${stopToken}の意味は？`,
      longPrefix,
    ];

    await runtime.receiveChat("Impostor", stopToken);
    expect(runtime.status().stopped).toBe(false);
    expect(agent.inputs).toHaveLength(0);

    for (const message of ordinaryMessages) {
      await runtime.receiveChat("Builder", message);
      expect(runtime.status().stopped).toBe(false);
      expect(body.executed).toHaveLength(0);
      expect(agent.inputs.at(-1)?.ownerMessage).toBe(
        message.trim().slice(0, 2_000),
      );
    }
    expect(agent.inputs).toHaveLength(ordinaryMessages.length);

    await runtime.receiveChat("Builder", stopToken);
    expect(runtime.status().stopped).toBe(true);
    expect(agent.inputs).toHaveLength(ordinaryMessages.length);
    expect(
      store
        .recentMessages(100)
        .filter((entry) => entry.role === "owner")
        .at(-1)?.text,
    ).toBe(stopToken);
  });

  it("stores ordinary owner chat while stopped and wakes only for authenticated resume forms", async () => {
    const { store } = freshStore();
    const body = new FakeBody(store);
    const say = vi.fn(async () => undefined);
    const agent = new FakeAgent([
      companionDecisionSchema.parse({
        ...emptyDecision(),
        speech: "自律を再開したよ。",
      }),
      companionDecisionSchema.parse({
        ...emptyDecision(),
        speech: "自律を再開したよ。",
      }),
    ]);
    const runtime = createRuntime(store, body, agent, say);

    await runtime.receiveChat("Builder", "緊急停止命令");
    expect(runtime.status().stopped).toBe(true);
    expect(agent.inputs).toHaveLength(0);

    await runtime.receiveChat("Builder", "停止中に保存する通常メッセージ");
    expect(store.recentMessages(100).at(-1)).toMatchObject({
      role: "owner",
      text: "停止中に保存する通常メッセージ",
    });
    expect(agent.inputs).toHaveLength(0);
    expect(body.executed).toHaveLength(0);

    await runtime.receiveChat("Impostor", "再開しろ");
    expect(runtime.status().stopped).toBe(true);
    expect(agent.inputs).toHaveLength(0);

    await runtime.receiveChat("Builder", "再開しろ");
    expect(runtime.status().running).toBe(true);
    expect(agent.inputs[0]?.ownerMessage).toBe("再開しろ");
    expect(say).toHaveBeenCalledWith("自律を再開したよ。");
    expect(body.executed).toHaveLength(0);

    await runtime.receiveChat("Builder", "緊急停止命令");
    expect(runtime.status().stopped).toBe(true);
    await runtime.receiveChat("Builder", "再開して");
    expect(runtime.status().running).toBe(true);
    expect(agent.inputs[1]?.ownerMessage).toBe("再開して");
    expect(say).toHaveBeenCalledTimes(4);
    expect(body.executed).toHaveLength(0);
  });
});

it("respects the durable owner stop when arming water recovery", async () => {
  const { store } = freshStore();
  store.stop();
  const setWaterRecoveryEnabled = vi.fn();
  const body = Object.assign(new FakeBody(store), { setWaterRecoveryEnabled });
  const runtime = createRuntime(store, body, new FakeAgent([makeDecision([])]));
  await runtime.start();
  expect(await runtime.resume("Visitor")).toBe(false);
  expect(setWaterRecoveryEnabled).not.toHaveBeenCalled();
  await runtime.resume("Builder");
  expect(setWaterRecoveryEnabled).toHaveBeenLastCalledWith(true);
  await runtime.stop("Builder");
  expect(setWaterRecoveryEnabled).toHaveBeenLastCalledWith(false);
  await runtime.shutdown();
  expect(store.snapshot().stopped).toBe(true);
});
