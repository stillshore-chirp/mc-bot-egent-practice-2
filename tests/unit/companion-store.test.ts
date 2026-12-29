import {
  gearItem,
  hostileEntity,
  makeNearbyHostiles,
  makeObservation,
} from "./runtime-fixture.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { CompanionStore } from "../../src/player/store.js";
import type {
  CompanionOutcomeInput,
  MemoryUpdate,
} from "../../src/player/contracts.js";
import { playerOperationSchema } from "../../src/minecraft/player-body-schema.js";
import type {
  PlayerHomePoi,
  PlayerHomePoiScan,
} from "../../src/minecraft/player-body.js";

const directories: string[] = [];
const fixedNow = () => "2026-10-10T00:00:00.000Z";

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function freshDatabase(): {
  readonly directory: string;
  readonly path: string;
} {
  const directory = mkdtempSync(join(tmpdir(), "companion-store-test-"));
  directories.push(directory);
  return { directory, path: join(directory, "companion.sqlite3") };
}

const look = playerOperationSchema.parse({ kind: "look_sweep" });
const move = playerOperationSchema.parse({
  kind: "move_to",
  position: { x: 4, y: 64, z: 8 },
  range: 1,
});

function outcome(
  overrides: Partial<CompanionOutcomeInput> = {},
): CompanionOutcomeInput {
  return {
    operationId: "op-1",
    operation: look,
    status: "successful",
    summary: "The target area was visible.",
    expectedOutcome: "The area is checked.",
    observedAt: fixedNow(),
    ...overrides,
  };
}

describe("CompanionStore", () => {
  it("keeps close contacts private and distinguishes missing sight from a widening gap", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, {
      now: fixedNow,
      ownerUsername: "Builder",
    });
    const view = (id: number, x: number) =>
      makeObservation({
        equipment: { head: null, torso: null, legs: null, feet: null },
        nearbyHostiles: makeNearbyHostiles([hostileEntity(id, x)]),
      });
    const before = view(88, 5);
    const record = (
      id: string,
      after: typeof before,
      sameLife = true,
      start = before,
    ) =>
      store.recordOutcome(outcome({ operationId: id, operation: move }), {
        operationId: id,
        operation: move,
        status: "successful",
        startedAt: fixedNow(),
        completedAt: fixedNow(),
        before: start,
        after,
        sameLife,
        recoveryRequired: false,
      });
    const toward = view(88, 2);
    record("toward", {
      ...toward,
      self: { ...toward.self, position: { ...toward.self.position, x: -6 } },
      perception: {
        ...toward.perception,
        nearbyHostiles: makeNearbyHostiles([
          { ...hostileEntity(88, 2), distance: 8 },
        ]),
      },
    });
    record("other", view(99, 3));
    record("respawn", view(88, 3), false);
    const shooters = [
      { ...hostileEntity(91, 9), name: "stray" },
      {
        ...hostileEntity(92, 4),
        name: "skeleton",
        equipment: { mainHand: "iron_sword" },
      },
      { ...hostileEntity(93, 6), name: "pillager" },
    ];
    const rangedOnly = makeObservation({
      nearbyHostiles: makeNearbyHostiles(shooters),
    });
    const mixed = makeObservation({
      equipment: {
        hand: null,
        torso: gearItem("iron_chestplate", 6),
        legs: gearItem("iron_leggings", 7),
      },
      nearbyHostiles: makeNearbyHostiles([hostileEntity(88, 2), ...shooters]),
    });
    const later = makeObservation({
      nearbyHostiles: makeNearbyHostiles([
        ...shooters,
        { ...hostileEntity(94, 3), name: "skeleton" },
      ]),
    });
    const clear = makeObservation({ nearbyHostiles: makeNearbyHostiles([]) });
    record("ranged", clear, true, rangedOnly);
    record("mixed", later, true, mixed);
    record("appeared", later, true, clear);
    record("death", later, false, mixed);
    record("incomplete", before, true, {
      ...before,
      self: { ...before.self, equipment: {} },
    });
    store.close();
    const db = new Database(path, { readonly: true });
    try {
      const rows = db
        .prepare<[], { id: string; detail: string }>(
          "SELECT json_extract(metadata_json, '$.outcome.operationId') id, json_remove(metadata_json, '$.outcome') detail FROM companion_memories WHERE kind='episode'",
        )
        .all();
      const sight = (id: string) =>
        JSON.parse(rows.find((r) => r.id === id)?.detail ?? "null") as unknown;
      const close = {
        species: "zombie",
        armor: 0,
        armedBefore: true,
        protectedBefore: false,
        before: 5,
      };
      expect(sight("toward")).toEqual({
        melee: { ...close, after: 8, toOrigin: 2 },
      });
      expect(sight("other")).toEqual({
        melee: { ...close, after: null, toOrigin: null },
      });
      expect(sight("respawn")).toEqual({});
      expect(sight("death")).toEqual({});
      const pillager = { species: "pillager", distance: 6 };
      const skeleton = { species: "skeleton", distance: 3 };
      expect(sight("ranged")).toEqual({
        ranged: { before: pillager, after: null },
      });
      expect(sight("appeared")).toEqual({
        ranged: { before: null, after: skeleton },
      });
      expect(sight("mixed")).toEqual({
        melee: {
          species: "zombie",
          visibleBefore: 4,
          distantMeleeBefore: 0,
          armor: 4,
          armedBefore: false,
          protectedBefore: true,
          before: 2,
          after: null,
          toOrigin: null,
        },
        ranged: { before: pillager, after: skeleton },
      });
      expect(sight("incomplete")).toEqual({
        melee: {
          species: "zombie",
          armor: null,
          armedBefore: null,
          protectedBefore: null,
          before: 5,
          after: 5,
          toOrigin: 5,
        },
      });
      expect(
        db
          .prepare(
            "SELECT 1 FROM companion_journal WHERE payload_json LIKE '%toOrigin%' OR payload_json LIKE '%armedBefore%' OR payload_json LIKE '%protectedBefore%' OR payload_json LIKE '%pillager%'",
          )
          .get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("retires only verified single-step self rest across a restart", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const operation = playerOperationSchema.parse({
      kind: "sleep",
      position: { x: 1, y: 64, z: 2 },
    });
    const before = {
      source: "minecraft" as const,
      observedAt: fixedNow(),
      dimension: "overworld",
      position: { x: 1, y: 64, z: 2 },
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
    const step = { operation, expectedOutcome: "Rest" };
    const base = {
      title: "ベッドで休む",
      successCondition: "入眠したことを観測で確認",
      source: "self" as const,
    };
    let n = 0;
    function attempt(
      goal: typeof base | (Omit<typeof base, "source"> & { source: "owner" }),
      overrides: Partial<CompanionOutcomeInput> = {},
      sleeping = true,
      more = false,
    ) {
      const operationId = "rest-" + String(++n);
      store.save({
        goal,
        plan: { purpose: "Rest", steps: more ? [step, step] : [step] },
        activeOperation: { operationId, ...step },
      });
      return store.recordOutcome(
        outcome({
          ...step,
          operationId,
          bodyEvidence: {
            source: "body_result",
            startedAt: fixedNow(),
            completedAt: fixedNow(),
            sameLife: true,
            recoveryRequired: false,
            reasonCode: null,
            before,
            after: { ...before, sleeping },
          },
          ...overrides,
        }),
      ).goal;
    }
    expect(attempt({ ...base, source: "owner" })).toBeTruthy();
    expect(
      attempt({ ...base, successCondition: "入眠した後に収穫する" }),
    ).toBeTruthy();
    expect(attempt(base, { status: "failed" })).toBeTruthy();
    expect(attempt(base, {}, false)).toBeTruthy();
    expect(attempt(base, {}, true, true)).toBeTruthy();
    expect(attempt(base)).toBeNull();
    store.close();
    const reopened = CompanionStore.open(path, { now: fixedNow });
    expect(reopened.snapshot().goal).toBeNull();
    expect(reopened.snapshot().lastOutcome?.bodyEvidence?.after.sleeping).toBe(
      true,
    );
    reopened.close();
  });

  it("persists owner stop, gates resume by generation, and rejects writes while stopped", () => {
    const { path } = freshDatabase();
    let store = CompanionStore.open(path, { now: fixedNow });
    const goal = {
      title: "Explore the nearby forest",
      successCondition: "Map a safe path home.",
      source: "owner" as const,
    };
    store.save({ goal, interests: ["探索"] });

    const stopped = store.stop();
    expect(stopped.stopped).toBe(true);
    expect(stopped.stopGeneration).toBe(1);
    expect(stopped.goal).toEqual(goal);
    expect(stopped.plan).toBeNull();
    expect(() => store.save({ goal: null })).toThrow(
      expect.objectContaining({ code: "STOPPED" }),
    );
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });
    expect(store.snapshot().stopped).toBe(true);
    expect(() => store.resume(0)).toThrow(
      expect.objectContaining({ code: "STOP_GENERATION_MISMATCH" }),
    );
    const resumed = store.resume(1);
    expect(resumed.stopped).toBe(false);
    expect(resumed.stopGeneration).toBe(2);
    expect(resumed.goal).toEqual(goal);
    expect(resumed.plan).toBeNull();
    store.close();
  });

  it("returns the latest 24 messages in chronological order by default", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const messages = Array.from({ length: 30 }, (_, index) => ({
      role: index % 2 === 0 ? "owner" : "companion",
      text: `synthetic-message-${index + 1}`,
    }));

    for (const message of messages) {
      store.recordMessage(message.role, message.text);
    }

    expect(store.recentMessages()).toHaveLength(24);
    expect(
      store.recentMessages().map(({ role, text }) => ({ role, text })),
    ).toEqual(messages.slice(6));
    store.close();
  });

  it("persists HOME POIs across reopen and retains a verified relation while a door is open", () => {
    const { path } = freshDatabase();
    let store = CompanionStore.open(path, { now: fixedNow });
    const firstObservedAt = "2026-10-10T00:00:00.000Z";
    const firstHome: PlayerHomePoi = {
      bedName: "minecraft:white_bed",
      bedHead: { x: 20, y: 64, z: 10 },
      observedAt: firstObservedAt,
      doorRelationStatus: "verified",
      doorRelationReason: "verified_flat_room_boundary",
      connectedRoomCellCount: 7,
      roomSearchTruncated: false,
      doorSearchMayBeTruncated: false,
      doors: [
        {
          position: { x: 22, y: 64, z: 10 },
          facing: "east",
          observedState: "closed",
          relation: "verified",
          reason: "closed_flat_room_boundary",
          insideCell: { x: 21, y: 64, z: 10 },
          outsideCell: { x: 23, y: 64, z: 10 },
          relationObservedAt: firstObservedAt,
          observedAt: firstObservedAt,
        },
      ],
    };
    const firstScan: PlayerHomePoiScan = {
      source: "loaded_home_poi_scan",
      observedAt: firstObservedAt,
      dimension: "overworld",
      center: { x: 20, y: 64, z: 10 },
      radius: 128,
      coverage: "loaded_blocks_only",
      candidateLimit: 8,
      omittedCandidatesAtLeast: 0,
      candidateSearchMayBeTruncated: false,
      worldAbsenceEstablished: false,
      homes: [firstHome],
    };
    const initial = store.rememberObservedHomePoiScan(firstScan);
    expect(initial).toHaveLength(1);
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });
    expect(store.latestObservedHomePois()).toHaveLength(1);
    const secondObservedAt = "2026-10-10T00:05:00.000Z";
    const firstDoor = firstHome.doors[0];
    if (firstDoor === undefined)
      throw new Error("Expected a home door fixture");
    const currentOpenHome: PlayerHomePoi = {
      ...firstHome,
      observedAt: secondObservedAt,
      doorRelationStatus: "unknown",
      doorRelationReason: "no_supported_closed_wood_door_boundary",
      doors: [
        {
          ...firstDoor,
          observedState: "open",
          relation: "unknown",
          reason: "door_open",
          insideCell: null,
          outsideCell: null,
          relationObservedAt: null,
          observedAt: secondObservedAt,
        },
      ],
    };
    store.rememberObservedHomePoiScan({
      ...firstScan,
      observedAt: secondObservedAt,
      homes: [currentOpenHome],
    });

    const current = store.latestObservedHomePois();
    expect(current).toHaveLength(1);
    expect(current[0]?.metadata).toMatchObject({
      homeMemory: {
        scan: { observedAt: secondObservedAt },
        home: {
          doorRelationStatus: "verified",
          doors: [
            {
              observedState: "open",
              relation: "verified",
              relationObservedAt: firstObservedAt,
              observedAt: secondObservedAt,
            },
          ],
        },
      },
    });
    store.close();
  });

  it("retains multiple HOME POIs while bounding readback to eight newest rows", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const makeHome = (index: number, observedAt: string): PlayerHomePoi => ({
      bedName: "minecraft:white_bed",
      bedHead: { x: 30 + index, y: 64, z: 10 },
      observedAt,
      doorRelationStatus: "unknown",
      doorRelationReason: "no_supported_closed_wood_door_boundary",
      connectedRoomCellCount: 0,
      roomSearchTruncated: false,
      doorSearchMayBeTruncated: false,
      doors: [],
    });
    const makeScan = (
      index: number,
      observedAt: string,
    ): PlayerHomePoiScan => ({
      source: "loaded_home_poi_scan",
      observedAt,
      dimension: "overworld",
      center: { x: 30 + index, y: 64, z: 10 },
      radius: 128,
      coverage: "loaded_blocks_only",
      candidateLimit: 8,
      omittedCandidatesAtLeast: 0,
      candidateSearchMayBeTruncated: false,
      worldAbsenceEstablished: false,
      homes: [makeHome(index, observedAt)],
    });
    const firstScanAt = "2026-10-10T00:00:00.000Z";
    const firstEight: PlayerHomePoiScan = {
      ...makeScan(0, firstScanAt),
      homes: Array.from({ length: 8 }, (_, index) =>
        makeHome(index, firstScanAt),
      ),
    };
    store.rememberObservedHomePoiScan(firstEight);
    store.rememberObservedHomePoiScan(makeScan(8, "2026-10-10T00:01:00.000Z"));

    expect(store.latestObservedHomePois(20)).toHaveLength(8);
    expect(store.latestObservedHomePois(3)).toHaveLength(3);
    store.close();
  });

  it("recovers interrupted replies as evidence without replay and keeps durable stop", () => {
    const { path } = freshDatabase();
    let store = CompanionStore.open(path, { now: fixedNow });
    const sendingSequence = store.recordMessage(
      "owner",
      "synthetic first request",
    );
    store.recordReplyLifecycleEvent(sendingSequence, "received");
    store.recordReplyLifecycleEvent(sendingSequence, "generation_started");
    store.recordReplyLifecycleEvent(sendingSequence, "generated");
    store.recordReplyLifecycleEvent(sendingSequence, "send_started");

    const generatingSequence = store.recordMessage(
      "owner",
      "synthetic second request",
    );
    store.recordReplyLifecycleEvent(generatingSequence, "received");
    store.recordReplyLifecycleEvent(generatingSequence, "generation_started");
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });
    expect(
      store.replyLifecycleFor(sendingSequence)?.events.at(-1),
    ).toMatchObject({
      state: "send_unknown",
      reasonCode: "process_restart_during_send",
    });
    expect(
      store.replyLifecycleFor(generatingSequence)?.events.at(-1),
    ).toMatchObject({
      state: "interrupted",
      reasonCode: "process_restart_with_generation_unresolved",
    });
    expect(store.messageBySequence(sendingSequence)?.text).toBe(
      "synthetic first request",
    );

    const stoppedSequence = store.recordMessage(
      "owner",
      "synthetic stop target",
    );
    store.recordReplyLifecycleEvent(stoppedSequence, "received");
    store.stop();
    expect(store.replyLifecycleFor(stoppedSequence)?.events.at(-1)?.state).toBe(
      "durable_stop",
    );
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });
    expect(store.snapshot().stopped).toBe(true);
    expect(store.replyLifecycleFor(stoppedSequence)?.events.at(-1)?.state).toBe(
      "durable_stop",
    );
    expect(store.replyLifecycleFor(sendingSequence)?.events.at(-1)?.state).toBe(
      "send_unknown",
    );
    store.close();
  });

  it("keeps question order when an evicted older send completes late", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const olderSequence = store.recordMessage("owner", "synthetic request 1");
    store.recordReplyLifecycleEvent(olderSequence, "received");
    store.recordReplyLifecycleEvent(olderSequence, "generation_started");
    store.recordReplyLifecycleEvent(olderSequence, "generated");
    store.recordReplyLifecycleEvent(olderSequence, "send_started");

    for (let index = 2; index <= 13; index += 1) {
      const sequence = store.recordMessage(
        "owner",
        `synthetic request ${index}`,
      );
      store.recordReplyLifecycleEvent(sequence, "received");
    }

    const newestSequence = store.recordMessage("owner", "synthetic request 14");
    store.recordReplyLifecycleEvent(newestSequence, "received");
    store.recordReplyLifecycleEvent(newestSequence, "generation_started");
    store.recordReplyLifecycleEvent(newestSequence, "generated");
    store.recordReplyLifecycleEvent(
      newestSequence,
      "send_unknown",
      "say_call_rejected",
    );

    store.recordReplyLifecycleEvent(olderSequence, "send_call_resolved");

    expect(
      store
        .snapshot()
        .replyLifecycle.map(({ ownerMessageSequence }) => ownerMessageSequence),
    ).toEqual(Array.from({ length: 12 }, (_, index) => index + 3));
    expect(store.latestReplyLifecycle()?.ownerMessageSequence).toBe(
      newestSequence,
    );
    expect(store.latestReplyLifecycle()?.events.at(-1)).toMatchObject({
      state: "send_unknown",
      reasonCode: "say_call_rejected",
    });
    store.close();
  });

  it("retains a generated event when recovery marks a generation as interrupted", () => {
    const { path } = freshDatabase();
    let store = CompanionStore.open(path, { now: fixedNow });
    const sequence = store.recordMessage(
      "owner",
      "synthetic generated request",
    );
    store.recordReplyLifecycleEvent(sequence, "received");
    store.recordReplyLifecycleEvent(sequence, "generation_started");
    store.recordReplyLifecycleEvent(sequence, "generated");
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });
    expect(store.replyLifecycleFor(sequence)?.events).toMatchObject([
      { state: "received" },
      { state: "generation_started" },
      { state: "generated" },
      {
        state: "interrupted",
        reasonCode: "process_restart_with_generation_unresolved",
      },
    ]);
    store.close();
  });

  it("reads a pre-lifecycle runtime snapshot with an empty evidence list", () => {
    const { path } = freshDatabase();
    let store = CompanionStore.open(path, { now: fixedNow });
    store.close();

    const database = new Database(path);
    const row = database
      .prepare<[], { readonly payload_json: string }>(
        "SELECT payload_json FROM companion_runtime_state WHERE singleton_id = 1",
      )
      .get();
    if (row === undefined) throw new Error("Runtime state row missing.");
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    delete payload.replyLifecycle;
    database
      .prepare(
        "UPDATE companion_runtime_state SET payload_json = ? WHERE singleton_id = 1",
      )
      .run(JSON.stringify(payload));
    database.close();

    store = CompanionStore.open(path, { now: fixedNow });
    expect(store.snapshot().replyLifecycle).toEqual([]);
    store.close();
  });

  it("retains message and outcome rows independently and reports history gaps", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, {
      now: fixedNow,
      maxJournalEntries: 2,
    });
    for (const message of ["first", "second", "third"])
      store.recordMessage("owner", message);
    for (const hour of [1, 2, 3]) {
      store.recordOutcome(
        outcome({
          operationId: `history-${hour}`,
          observedAt: `2026-10-10T0${hour}:00:00.000Z`,
        }),
      );
    }

    const history = store.readOutcomeHistory({
      from: "2026-10-10T00:00:00.000Z",
      to: "2026-10-11T00:00:00.000Z",
      limit: 10,
    });
    expect(store.recentMessages(100)).toHaveLength(2);
    expect(history.records.map(({ operationId }) => operationId)).toEqual([
      "history-2",
      "history-3",
    ]);
    expect(history.records[0]).toMatchObject({
      purpose: null,
      preActionObservation: {
        source: "unknown",
        observedAt: null,
        position: null,
        inWater: null,
      },
      bodyEvidence: {
        source: "unknown",
        reasonCode: "unknown",
        before: { source: "unknown", position: null, health: null },
        after: { source: "unknown", position: null, health: null },
      },
    });
    expect(history).toMatchObject({
      matchedCount: 2,
      truncatedByLimit: false,
      unavailableBefore: true,
      complete: false,
      retained: {
        count: 2,
        evictedCount: 1,
        evictedThrough: "2026-10-10T01:00:00.000Z",
        oldestAt: "2026-10-10T02:00:00.000Z",
        newestAt: "2026-10-10T03:00:00.000Z",
      },
    });
    expect(
      store.readOutcomeHistory({
        from: "2026-10-10T00:00:00.000Z",
        to: "2026-10-11T00:00:00.000Z",
        limit: 1,
      }).truncatedByLimit,
    ).toBe(true);
    expect(() =>
      store.readOutcomeHistory({
        from: "2026-10-10T00:00:00Z",
        to: "2026-10-11T00:00:00.000Z",
        limit: 1,
      }),
    ).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    store.close();
  });

  it("exposes the newest five outcomes and recalls declared purpose beyond that window", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const before = {
      source: "minecraft" as const,
      observedAt: fixedNow(),
      dimension: "overworld",
      position: { x: 1, y: 64, z: 2 },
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
    for (let index = 0; index < 7; index += 1) {
      store.recordOutcome(
        outcome({
          operationId: `recent-${index}`,
          observedAt: `2026-10-10T00:00:0${index}.000Z`,
          purpose:
            index === 1
              ? "Find the amber beetle archive beyond the newest window."
              : `Inspect synthetic area ${index}.`,
          preActionObservation: before,
        }),
      );
    }

    const recent = store.readRecentOutcomes();
    expect(recent.map(({ operationId }) => operationId)).toEqual([
      "recent-6",
      "recent-5",
      "recent-4",
      "recent-3",
      "recent-2",
    ]);
    expect(recent[0]).toMatchObject({
      purpose: "Inspect synthetic area 6.",
      preActionObservation: { source: "minecraft", inWater: false },
    });
    expect(
      store
        .recall("amber beetle archive", 8)
        .some(({ content }) =>
          content.includes(
            "Declared purpose: Find the amber beetle archive beyond the newest window.",
          ),
        ),
    ).toBe(true);
    store.close();
  });

  it("uses the active marker purpose and pre-action observation when owner stop settles it", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const before = {
      source: "minecraft" as const,
      observedAt: fixedNow(),
      dimension: "overworld",
      position: { x: 3, y: 64, z: 4 },
      yaw: 0,
      pitch: 0,
      health: 17,
      food: 16,
      oxygen: 20,
      inWater: false,
      inLava: false,
      onFire: false,
      suffocating: false,
      sleeping: false,
    };
    store.save({
      plan: {
        purpose: "A later plan purpose must not replace the declared purpose.",
        steps: [{ operation: look, expectedOutcome: "The area is observed." }],
      },
      activeOperation: {
        operationId: "stop-purpose-test",
        operation: look,
        expectedOutcome: "The area is observed.",
        purpose: "Declared before dispatch: check the shoreline.",
        preActionObservation: before,
        bodyStartedAt: fixedNow(),
      },
    });

    const stopped = store.stop();

    expect(stopped.lastOutcome).toMatchObject({
      purpose: "Declared before dispatch: check the shoreline.",
      preActionObservation: { source: "minecraft", inWater: false, food: 16 },
      bodyEvidence: { source: "owner_stop", startedAt: null },
    });
    store.close();
  });

  it("uses the persisted purpose and pre-action observation during restart recovery", () => {
    const { path } = freshDatabase();
    let store = CompanionStore.open(path, { now: fixedNow });
    const before = {
      source: "minecraft" as const,
      observedAt: fixedNow(),
      dimension: "overworld",
      position: { x: 2, y: 64, z: 6 },
      yaw: 15,
      pitch: 0,
      health: 18,
      food: 15,
      oxygen: 20,
      inWater: false,
      inLava: false,
      onFire: false,
      suffocating: false,
      sleeping: false,
    };
    store.save({
      goal: {
        title: "Reach the island garden.",
        successCondition: "The garden path has been checked.",
        source: "owner",
      },
      plan: {
        purpose: "A later plan must not overwrite the active marker.",
        steps: [{ operation: look, expectedOutcome: "The route is visible." }],
      },
      activeOperation: {
        operationId: "restart-declared-purpose-test",
        operation: look,
        expectedOutcome: "The route is visible.",
        purpose: "Declared before dispatch: inspect the island shoreline.",
        preActionObservation: before,
        bodyStartedAt: fixedNow(),
      },
    });
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });

    expect(store.snapshot()).toMatchObject({
      goal: {
        title: "Reach the island garden.",
        source: "owner",
      },
      plan: null,
      activeOperation: null,
      lastOutcome: {
        status: "unverified",
        purpose: "Declared before dispatch: inspect the island shoreline.",
        preActionObservation: {
          source: "minecraft",
          inWater: false,
          food: 15,
        },
        bodyEvidence: { source: "process_restart", startedAt: null },
      },
    });
    store.close();
  });

  it("advances only the successful matching plan head and clears a failed plan", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const firstExpected = "The area is checked.";
    const secondExpected = "The destination is reached.";
    const plan = {
      purpose: "Reach the forest edge safely.",
      steps: [
        { operation: look, expectedOutcome: firstExpected },
        { operation: move, expectedOutcome: secondExpected },
      ],
    };
    store.save({
      plan,
      activeOperation: {
        operationId: "op-1",
        operation: look,
        expectedOutcome: firstExpected,
      },
    });

    const advanced = store.recordOutcome(outcome());
    expect(advanced.activeOperation).toBeNull();
    expect(advanced.plan).toEqual({
      purpose: plan.purpose,
      steps: [{ operation: move, expectedOutcome: secondExpected }],
    });
    expect(advanced.lastOutcome?.status).toBe("successful");

    store.save({
      activeOperation: {
        operationId: "op-2",
        operation: move,
        expectedOutcome: secondExpected,
      },
    });
    const failed = store.recordOutcome(
      outcome({
        operationId: "op-2",
        operation: move,
        status: "failed",
        summary: "The route was blocked.",
        expectedOutcome: secondExpected,
      }),
    );
    expect(failed.plan).toBeNull();
    expect(failed.activeOperation).toBeNull();
    expect(failed.lastOutcome?.status).toBe("failed");
    store.close();
  });

  it("keeps a newer active operation when a stale result arrives, but clears its plan", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    store.save({
      plan: {
        purpose: "Inspect the route.",
        steps: [{ operation: look, expectedOutcome: "The route is visible." }],
      },
      activeOperation: {
        operationId: "current-op",
        operation: look,
        expectedOutcome: "The route is visible.",
      },
    });

    const snapshot = store.recordOutcome(outcome({ operationId: "stale-op" }));
    expect(snapshot.plan).toBeNull();
    expect(snapshot.activeOperation?.operationId).toBe("current-op");
    expect(snapshot.lastOutcome).toBeNull();
    store.close();
  });

  it("verifies owner quotes, recalls Japanese text, and keeps a short message journal", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const ownerMessage =
      "前に言った通り、建築より探索が好きです。遠くへ行く前は計画を共有してください。";
    const [ownerMemory, inferredMemory] = store.remember(
      [
        {
          kind: "preference",
          content: "建築より探索を好み、遠くへ行く前に計画共有を望む。",
          importance: 5,
          ownerQuote: "建築より探索が好きです。",
        },
        {
          kind: "episode",
          content: "The owner may enjoy distant exploration.",
          importance: 2,
          ownerQuote: "The owner wants a castle.",
        },
      ],
      { ownerMessage },
    );
    expect(ownerMemory?.source).toBe("player_stated");
    expect(inferredMemory?.source).toBe("bot_inferred");

    const recalled = store.recall(ownerMessage, 5);
    expect(recalled[0]?.id).toBe(ownerMemory?.id);
    expect(recalled.some(({ id }) => id === inferredMemory?.id)).toBe(true);

    store.recordMessage("owner", ownerMessage);
    store.recordMessage("companion", "わかりました。計画を共有します。");
    expect(store.recentMessages(2).map(({ role }) => role)).toEqual([
      "owner",
      "companion",
    ]);
    store.close();
  });

  it("keeps chest locations across restart and expires or refreshes only observed contents", () => {
    const { path } = freshDatabase();
    let now = "2026-10-10T00:00:00.000Z";
    let store = CompanionStore.open(path, { now: () => now });
    const observation = {
      dimension: "overworld",
      position: { x: 12, y: 64, z: -3 },
      observedAt: now,
    };
    const initial = store.rememberObservedChest({
      ...observation,
      contents: [{ slot: 0, name: "diamond", count: 3 }],
    });
    const locationId = initial[0]?.id;
    expect(initial[0]).toMatchObject({
      source: "minecraft_observed",
      metadata: {
        chestMemory: {
          kind: "location",
          observedAt: now,
        },
      },
    });
    expect(initial[1]).toMatchObject({
      source: "minecraft_observed",
      metadata: {
        chestMemory: {
          kind: "contents",
          expiresAt: "2026-10-10T01:00:00.000Z",
          contents: [{ slot: 0, name: "diamond", count: 3 }],
        },
      },
    });

    now = "2026-10-10T00:59:00.000Z";
    const recalledBeforeExpiry = store.recall("diamond", 8);
    const activeContents = recalledBeforeExpiry.find(
      (memory) => memory.id === initial[1]?.id,
    );
    expect(activeContents?.metadata).toMatchObject({
      chestMemory: {
        kind: "contents",
        observedAt: "2026-10-10T00:00:00.000Z",
        contents: [{ slot: 0, name: "diamond", count: 3 }],
      },
    });
    store.close();

    now = "2026-10-10T01:00:00.000Z";
    store = CompanionStore.open(path, { now: () => now });
    expect(
      store.recall("diamond", 8).some((memory) => memory.id === initial[1]?.id),
    ).toBe(false);
    expect(store.latestObservedChestLocation()?.id).toBe(locationId);

    now = "2026-10-10T01:01:00.000Z";
    const refreshed = store.rememberObservedChest({
      ...observation,
      observedAt: now,
      contents: [],
    });
    expect(refreshed[0]?.id).toBe(locationId);
    expect(refreshed[0]?.metadata).toMatchObject({
      chestMemory: { kind: "location", observedAt: now },
    });
    expect(refreshed[1]?.metadata).toMatchObject({
      chestMemory: {
        kind: "contents",
        observedAt: now,
        expiresAt: "2026-10-10T02:01:00.000Z",
        contents: [],
      },
    });
    expect(
      store.recall("diamond", 8).some((memory) => memory.id === initial[1]?.id),
    ).toBe(false);
    expect(
      store
        .recall("チェスト中身", 8)
        .some((memory) => memory.content.includes("空")),
    ).toBe(true);
    store.close();

    now = "2026-10-10T02:01:00.000Z";
    store = CompanionStore.open(path, { now: () => now });
    expect(
      store
        .recall("チェスト", 8)
        .some((memory) => memory.id === refreshed[1]?.id),
    ).toBe(false);
    expect(store.latestObservedChestLocation()?.id).toBe(locationId);
    store.close();

    const database = new Database(path, { readonly: true });
    try {
      expect(
        database
          .prepare<[], { readonly status: string; readonly content: string }>(
            "SELECT status, content FROM companion_memories WHERE content LIKE '%diamond%'",
          )
          .get(),
      ).toMatchObject({ status: "superseded" });
    } finally {
      database.close();
    }
  });

  it("persists and refreshes a body-observed bed location across reopen", () => {
    const { path } = freshDatabase();
    let now = "2026-10-10T00:00:00.000Z";
    let store = CompanionStore.open(path, { now: () => now });
    const first = store.rememberObservedBedLocation({
      dimension: "overworld",
      position: { x: 12, y: 64, z: -3 },
      observedAt: now,
    });
    expect(first).toMatchObject({
      kind: "world",
      source: "minecraft_observed",
      status: "active",
      metadata: {
        bedMemory: {
          version: 1,
          kind: "location",
          dimension: "overworld",
          position: { x: 12, y: 64, z: -3 },
          observedAt: now,
        },
      },
    });
    store.close();

    now = "2026-10-12T00:00:00.000Z";
    store = CompanionStore.open(path, { now: () => now });
    const refreshed = store.rememberObservedBedLocation({
      dimension: "overworld",
      position: { x: 12, y: 64, z: -3 },
      observedAt: now,
    });
    expect(refreshed.id).toBe(first.id);
    expect(refreshed.updatedAt).toBe(now);
    expect(refreshed.metadata).toMatchObject({
      bedMemory: { observedAt: now, position: { x: 12, y: 64, z: -3 } },
    });
    store.close();

    now = "2030-10-12T00:00:00.000Z";
    store = CompanionStore.open(path, { now: () => now });
    expect(store.latestObservedBedLocation()?.id).toBe(first.id);
    expect(store.latestObservedBedLocation()?.metadata).toMatchObject({
      bedMemory: { observedAt: "2026-10-12T00:00:00.000Z" },
    });
    store.close();
  });

  it("keeps only eight confirmed life episodes and updates exact death anchors while stopped", () => {
    const { path } = freshDatabase();
    let store = CompanionStore.open(path, { now: fixedNow });
    const stopped = store.stop();
    const deaths = Array.from({ length: 9 }, (_, index) =>
      new Date(
        Date.parse("2026-10-01T00:00:00.000Z") + index * 60_000,
      ).toISOString(),
    );

    for (const at of deaths) {
      store.recordObservedLifeEvent({ type: "bot_death", at });
    }
    const deathAt = deaths[8];
    if (deathAt === undefined) throw new Error("expected synthetic death time");
    store.recordObservedLifeEvent({
      type: "bot_respawn",
      at: "2026-10-01T00:09:30.000Z",
      deathAt,
    });
    store.recordObservedLifeEvent({
      type: "bot_respawn",
      at: "2026-10-01T00:09:45.000Z",
      deathAt,
    });
    store.recordObservedLifeEvent({
      type: "bot_death_cause_updated",
      at: "2026-10-01T00:09:20.000Z",
      deathAt,
      cause: {
        source: { kind: "mob", name: "zombie", category: "Hostile mobs" },
        confidence: "observed",
        provenance: "death_notification",
        causeKey: "death.attack.mob",
      },
    });
    store.recordObservedLifeEvent({
      type: "bot_death_cause_updated",
      at: "2026-10-01T00:09:21.000Z",
      deathAt: deaths[0] ?? "2026-10-01T00:00:00.000Z",
      cause: {
        source: { kind: "mob", name: "skeleton", category: "Hostile mobs" },
        confidence: "observed",
        provenance: "death_notification",
        causeKey: "death.attack.arrow",
      },
    });
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });
    const memory = store.latestObservedLifeMemory();
    expect(store.snapshot()).toMatchObject({
      stopped: true,
      stopGeneration: stopped.stopGeneration,
      activeOperation: null,
    });
    expect(memory).toMatchObject({
      kind: "life",
      source: "minecraft_observed",
      metadata: {
        observedLifeEpisodes: {
          version: 1,
          episodes: [
            { deathAt: deaths[1] },
            { deathAt: deaths[2] },
            { deathAt: deaths[3] },
            { deathAt: deaths[4] },
            { deathAt: deaths[5] },
            { deathAt: deaths[6] },
            { deathAt: deaths[7] },
            {
              deathAt,
              deathSource: "minecraft_observed",
              cause: {
                source: {
                  kind: "mob",
                  name: "zombie",
                  category: "Hostile mobs",
                },
                provenance: "death_notification",
              },
              causeObservedAt: "2026-10-01T00:09:20.000Z",
              respawnAt: "2026-10-01T00:09:30.000Z",
              respawnSource: "minecraft_observed",
            },
          ],
        },
      },
    });
    expect(memory?.content).toContain("死因: zombie");
    expect(memory?.content).toContain("2026-10-01T00:09:30.000Z");
    const content = memory?.content ?? "";
    expect(content.indexOf(deathAt)).toBeLessThan(
      content.indexOf(deaths[7] ?? ""),
    );
    expect(memory?.content).not.toContain("skeleton");
    store.close();
  });

  it("upgrades legacy indexes without losing stop state, identity or provenance", () => {
    const { path } = freshDatabase();
    const original = CompanionStore.open(path, { now: fixedNow });
    const [memory] = original.remember(
      [
        {
          kind: "fact",
          content: "Stone road",
          importance: 5,
          ownerQuote: "Stone road",
        },
      ],
      { ownerMessage: "Stone road" },
    );
    const stopped = original.stop();
    original.close();

    const legacy = new Database(path);
    legacy.exec(`
      DROP INDEX companion_memories_recall_idx;
      DROP INDEX companion_memories_observed_idx;
      CREATE INDEX companion_memories_status_updated_idx
        ON companion_memories(status, updated_at DESC);
    `);
    legacy.close();

    const store = CompanionStore.open(path, { now: fixedNow });
    try {
      expect(store.snapshot()).toEqual(stopped);
      expect(store.recall("stone")).toEqual([memory]);
      store.resume(stopped.stopGeneration);
      const [merged] = store.remember([
        {
          kind: "fact",
          content: "STONE   ROAD",
          importance: 1,
          ownerQuote: null,
        },
      ]);
      expect(merged).toEqual(memory);
      expect(store.recall("stone")).toEqual([memory]);
    } finally {
      store.close();
    }
    const upgraded = new Database(path, { readonly: true });
    try {
      expect(upgraded.pragma("integrity_check", { simple: true })).toBe("ok");
      const indexes = upgraded
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'companion_memories'",
        )
        .pluck()
        .all();
      expect(indexes).not.toContain("companion_memories_status_updated_idx");
      expect(indexes).toContain("companion_memories_fingerprint_idx");
      expect(indexes).toContain("companion_memories_recall_idx");
      expect(indexes).toContain("companion_memories_observed_idx");
    } finally {
      upgraded.close();
    }
  });

  it("keeps fallback ties, literal phrases and query-term weights on reopen", () => {
    const { path } = freshDatabase();
    const initial = CompanionStore.open(path, { now: fixedNow });
    const entries: MemoryUpdate[] = [
      {
        kind: "episode",
        content: "common first",
        importance: 5,
        ownerQuote: null,
      },
      {
        kind: "episode",
        content: "common second",
        importance: 5,
        ownerQuote: null,
      },
      {
        kind: "episode",
        content: "common third",
        importance: 5,
        ownerQuote: null,
      },
      { kind: "episode", content: "rare A!", importance: 1, ownerQuote: null },
    ];
    initial.remember(entries);
    initial.close();

    const store = CompanionStore.open(path, { now: fixedNow });
    try {
      const recall = (query: string) =>
        store.recall(query, 2).map(({ content }) => content);
      expect(recall("")).toEqual(["common first", "common second"]);
      expect(recall("  ! ")).toEqual(["rare A!", "common first"]);
      expect(recall("common rare common")).toEqual(["rare A!", "common first"]);
      expect(recall("  COMMON SECOND ")).toEqual([
        "common second",
        "common first",
      ]);
    } finally {
      store.close();
    }
  });

  it("escapes underscores before applying the SQL candidate limit", () => {
    const store = CompanionStore.open(":memory:", { now: fixedNow });
    try {
      for (let offset = 0; offset < 260; offset += 20) {
        store.remember(
          Array.from({ length: 20 }, (_, i) => ({
            kind: "episode" as const,
            content: `snowXfox ${offset + i}`,
            importance: 5,
            ownerQuote: null,
          })),
        );
      }
      store.remember([
        {
          kind: "episode",
          content: "snow_fox",
          importance: 1,
          ownerQuote: null,
        },
      ]);
      expect(store.recall("snow_fox", 1)[0]?.content).toBe("snow_fox");
    } finally {
      store.close();
    }
  });

  it("finds a rare old memory among a large recent set with a bounded recall pool", () => {
    const { path } = freshDatabase();
    const store = CompanionStore.open(path, { now: fixedNow });
    const updates: MemoryUpdate[] = [
      ...Array.from({ length: 300 }, (_, index) => ({
        kind: "episode" as const,
        content: `A routine forest walk note ${index}.`,
        importance: 1,
        ownerQuote: null,
      })),
      {
        kind: "preference",
        content: "The owner prefers a violet route through the ancient grove.",
        importance: 4,
        ownerQuote: null,
      },
    ];
    for (let index = 0; index < updates.length; index += 20) {
      store.remember(updates.slice(index, index + 20));
    }

    expect(
      store
        .recall("violet preference ancient grove", 5)
        .some(({ content }) => content.includes("violet route")),
    ).toBe(true);
    store.close();
  });

  it("imports legacy memories additively, preserves stop and retractions, and is idempotent", () => {
    const { path } = freshDatabase();
    const legacy = new Database(path);
    createLegacyFixture(legacy);
    const originalCounts = legacyCounts(legacy);
    legacy.close();

    let store = CompanionStore.open(path, {
      now: fixedNow,
      ownerUsername: "Owner",
    });
    const snapshot = store.snapshot();
    expect(snapshot.stopped).toBe(true);
    expect(snapshot.stopGeneration).toBe(7);
    expect(snapshot.goal).toEqual({
      title: "Find a safe route home",
      successCondition: "Return before night.",
      source: "owner",
    });
    expect(snapshot.plan).toBeNull();
    expect(snapshot.activeOperation).toBeNull();
    expect(snapshot.lastOutcome?.status).toBe("unverified");
    expect(snapshot.relationshipSummary).toBe(
      "The owner values cautious exploration.",
    );
    expect(snapshot.interests).toEqual(["探索", "洞窟"]);

    const rows = readImportedRows(path);
    expect(
      rows.filter((row) => row.kind === "fact").map((row) => row.status),
    ).toEqual(expect.arrayContaining(["active", "superseded", "retracted"]));
    expect(
      rows.some((row) => row.content.includes("other-player-private-fact")),
    ).toBe(false);
    expect(
      rows
        .filter((row) => row.kind === "skill_lesson")
        .map((row) => row.status),
    ).toEqual(expect.arrayContaining(["archived", "active"]));
    expect(
      store
        .recall("retracted unique legacy fact", 20)
        .some(({ content }) =>
          content.includes("retracted unique legacy fact"),
        ),
    ).toBe(false);
    expect(
      store
        .recall("current latest navigation lesson", 20)
        .some(
          ({ kind, status }) => kind === "skill_lesson" && status === "active",
        ),
    ).toBe(true);
    const countBeforeReopen = rows.length;
    store.close();

    store = CompanionStore.open(path, {
      now: fixedNow,
      ownerUsername: "Owner",
    });
    expect(readImportedRows(path)).toHaveLength(countBeforeReopen);
    expect(store.snapshot().stopped).toBe(true);
    store.close();

    const verify = new Database(path, { readonly: true });
    expect(legacyCounts(verify)).toEqual(originalCounts);
    const importedActive = verify
      .prepare<[], { readonly count: number }>(
        "SELECT COUNT(*) AS count FROM companion_memories WHERE status = 'active'",
      )
      .get()?.count;
    expect(importedActive).toBeGreaterThan(0);
    verify.close();
  });

  it("fails closed on corrupt legacy stop state without changing the source row", () => {
    const { path } = freshDatabase();
    const legacy = new Database(path);
    legacy.exec(`
      CREATE TABLE player_runtime_state(singleton_id INTEGER PRIMARY KEY, payload_json TEXT, updated_at TEXT);
    `);
    legacy
      .prepare("INSERT INTO player_runtime_state VALUES(1, ?, ?)")
      .run("not-json", fixedNow());
    legacy.close();

    expect(() => CompanionStore.open(path, { now: fixedNow })).toThrow(
      expect.objectContaining({ code: "LEGACY_STATE_INVALID" }),
    );
    const verify = new Database(path, { readonly: true });
    expect(
      verify
        .prepare<[], { readonly payload_json: string }>(
          "SELECT payload_json FROM player_runtime_state WHERE singleton_id = 1",
        )
        .get()?.payload_json,
    ).toBe("not-json");
    verify.close();
  });

  it("quarantines unsafe legacy state, memory, metadata, and outcomes", () => {
    const { path } = freshDatabase();
    const credentialMarker = "API_KEY=legacy-test-placeholder";
    const legacy = new Database(path);
    createLegacyFixture(legacy);
    legacy
      .prepare("UPDATE facts SET value_json = ? WHERE id = 'fact-active'")
      .run(JSON.stringify(`Owner preference ${credentialMarker}`));
    legacy
      .prepare("INSERT INTO facts VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        "fact-metadata-only",
        "owner-id",
        "owner",
        "likes",
        JSON.stringify("cautious paths"),
        "player_stated",
        "active",
        "metadata-only",
        null,
        credentialMarker,
        "2026-10-01T00:00:00.000Z",
        "2026-10-01T00:00:00.000Z",
      );
    legacy
      .prepare(
        "UPDATE relationships SET state_json = ? WHERE player_id = 'owner-id'",
      )
      .run(JSON.stringify({ summary: `Relationship ${credentialMarker}` }));
    legacy
      .prepare(
        "UPDATE life_states SET current_interests_json = ? WHERE singleton_id = 1",
      )
      .run(JSON.stringify(["探索", credentialMarker]));
    const oldStateRow = legacy
      .prepare<[], { readonly payload_json: string }>(
        "SELECT payload_json FROM player_runtime_state WHERE singleton_id = 1",
      )
      .get();
    if (oldStateRow === undefined)
      throw new Error("Legacy fixture runtime state missing.");
    const oldState = JSON.parse(oldStateRow.payload_json) as {
      goals: { title: string }[];
      activeOperation: { expectedOutcome: string };
    };
    const activeGoal = oldState.goals[0];
    if (activeGoal === undefined)
      throw new Error("Legacy fixture goal missing.");
    activeGoal.title = `Find route ${credentialMarker}`;
    oldState.activeOperation.expectedOutcome = credentialMarker;
    legacy
      .prepare(
        "UPDATE player_runtime_state SET payload_json = ? WHERE singleton_id = 1",
      )
      .run(JSON.stringify(oldState));
    const originalFact = legacy
      .prepare<[], { readonly value_json: string }>(
        "SELECT value_json FROM facts WHERE id = 'fact-active'",
      )
      .get()?.value_json;
    legacy.close();

    const store = CompanionStore.open(path, {
      now: fixedNow,
      ownerUsername: "Owner",
    });
    const snapshot = store.snapshot();
    expect(snapshot.goal).toBeNull();
    expect(snapshot.relationshipSummary).toBe("");
    expect(snapshot.interests).toEqual(["探索"]);
    expect(snapshot.lastOutcome).toBeNull();
    const verify = new Database(path, { readonly: true });
    const containsMarker = (rows: readonly object[]) =>
      rows.some((row) => JSON.stringify(row).includes(credentialMarker));
    const memoryCredentialFlags = verify
      .prepare<
        [],
        {
          readonly kind: string;
          readonly status: string;
          readonly content: string;
          readonly metadata_json: string;
        }
      >("SELECT kind, status, content, metadata_json FROM companion_memories")
      .all()
      .map(({ kind, status, content, metadata_json }) => ({
        kind,
        status,
        content: content.includes(credentialMarker),
        metadata: metadata_json.includes(credentialMarker),
      }))
      .filter(({ content, metadata }) => content || metadata);
    expect(memoryCredentialFlags, "memory content or metadata").toEqual([]);
    expect(
      containsMarker(
        verify
          .prepare<
            [],
            { readonly content: string; readonly payload_json: string }
          >("SELECT content, payload_json FROM companion_journal")
          .all(),
      ),
      "journal content or payload",
    ).toBe(false);
    expect(
      containsMarker(
        verify
          .prepare<[], { readonly payload_json: string }>(
            "SELECT payload_json FROM companion_runtime_state",
          )
          .all(),
      ),
      "runtime snapshot",
    ).toBe(false);
    expect(
      verify
        .prepare<[], { readonly status: string; readonly content: string }>(
          "SELECT status, content FROM companion_memories WHERE legacy_source_key = 'legacy:facts:id:fact-active'",
        )
        .get(),
    ).toEqual({
      status: "archived",
      content: "Legacy content quarantined for credential safety.",
    });
    const metadataOnlyMemory = verify
      .prepare<
        [],
        {
          readonly status: string;
          readonly content: string;
          readonly metadata_json: string;
        }
      >(
        "SELECT status, content, metadata_json FROM companion_memories WHERE legacy_source_key = 'legacy:facts:id:fact-metadata-only'",
      )
      .get();
    expect(metadataOnlyMemory?.status).toBe("active");
    expect(metadataOnlyMemory?.content).toContain("cautious paths");
    expect(metadataOnlyMemory?.metadata_json).toContain(
      '"legacyCredentialRedacted":true',
    );
    expect(metadataOnlyMemory?.metadata_json).not.toContain(credentialMarker);
    expect(
      verify
        .prepare<[], { readonly value_json: string }>(
          "SELECT value_json FROM facts WHERE id = 'fact-active'",
        )
        .get()?.value_json,
    ).toBe(originalFact);
    verify.close();
    store.close();
  });

  it("records a pending operation as unverified on reopen without replay", () => {
    const { path } = freshDatabase();
    let store = CompanionStore.open(path, { now: fixedNow });
    const goal = {
      title: "Check the nearby path",
      successCondition: "The route is observed safely.",
      source: "owner" as const,
    };
    store.save({
      goal,
      plan: {
        purpose: "Observe before moving.",
        steps: [{ operation: look, expectedOutcome: "The path is visible." }],
      },
      waitUntil: "2026-10-10T00:01:00.000Z",
      activeOperation: {
        operationId: "restart-op-1",
        operation: look,
        expectedOutcome: "The path is visible.",
      },
    });
    const stateDatabase = new Database(path);
    const stateRow = stateDatabase
      .prepare<[], { readonly payload_json: string }>(
        "SELECT payload_json FROM companion_runtime_state WHERE singleton_id = 1",
      )
      .get();
    if (stateRow === undefined) throw new Error("Runtime state row missing.");
    const state = JSON.parse(stateRow.payload_json) as {
      stopped: boolean;
      stopGeneration: number;
    };
    state.stopped = true;
    state.stopGeneration = 3;
    stateDatabase
      .prepare(
        "UPDATE companion_runtime_state SET payload_json = ? WHERE singleton_id = 1",
      )
      .run(JSON.stringify(state));
    stateDatabase.close();
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });
    const recovered = store.snapshot();
    expect(recovered.stopped).toBe(true);
    expect(recovered.stopGeneration).toBe(3);
    expect(recovered.goal).toEqual(goal);
    expect(recovered.plan).toBeNull();
    expect(recovered.waitUntil).toBeNull();
    expect(recovered.activeOperation).toBeNull();
    expect(recovered.lastOutcome).toMatchObject({
      operationId: "restart-op-1",
      status: "unverified",
      purpose: null,
      preActionObservation: { source: "unknown", inWater: null },
    });
    store.close();

    store = CompanionStore.open(path, { now: fixedNow });
    expect(store.snapshot().lastOutcome?.status).toBe("unverified");
    const verify = new Database(path, { readonly: true });
    expect(
      verify
        .prepare<[], { readonly count: number }>(
          "SELECT COUNT(*) AS count FROM companion_journal WHERE event_key LIKE 'restart-recovery:%'",
        )
        .get()?.count,
    ).toBe(1);
    expect(
      verify
        .prepare<[], { readonly count: number }>(
          "SELECT COUNT(*) AS count FROM companion_memories WHERE legacy_source_key LIKE 'restart-recovery:%'",
        )
        .get()?.count,
    ).toBe(1);
    verify.close();
    store.close();
  });
});

function createLegacyFixture(database: Database.Database): void {
  database.exec(`
    CREATE TABLE players(id TEXT PRIMARY KEY, external_name TEXT NOT NULL);
    CREATE TABLE facts(id TEXT PRIMARY KEY, player_id TEXT, subject TEXT, predicate TEXT, value_json TEXT, source TEXT, status TEXT, dedupe_key TEXT, superseded_by_id TEXT, retraction_reason TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE relationships(player_id TEXT PRIMARY KEY, trust INTEGER, intimacy INTEGER, state_json TEXT, updated_at TEXT);
    CREATE TABLE episodes(id TEXT PRIMARY KEY, player_id TEXT, summary TEXT, importance INTEGER, source TEXT, details_json TEXT, observed_at TEXT, created_at TEXT);
    CREATE TABLE life_states(singleton_id INTEGER PRIMARY KEY, current_interests_json TEXT, long_term_goals_json TEXT, home_base_json TEXT, possessions_json TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE world_memories(id TEXT PRIMARY KEY, kind TEXT, name TEXT, description TEXT, dimension TEXT, x REAL, y REAL, z REAL, source TEXT, status TEXT, dedupe_key TEXT, superseded_by_id TEXT, retraction_reason TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE behavior_memories(id TEXT PRIMARY KEY, player_id TEXT, category TEXT, slot TEXT, value TEXT, summary TEXT, source TEXT, confidence TEXT, scope TEXT, support_count INTEGER, status TEXT, superseded_by_id TEXT, retraction_reason TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE player_runtime_state(singleton_id INTEGER PRIMARY KEY, payload_json TEXT, updated_at TEXT);
    CREATE TABLE mc_bot_skills(id TEXT PRIMARY KEY, category TEXT, title TEXT, purpose TEXT, conditions_json TEXT, body TEXT, operation_refs_json TEXT, expected_outcome TEXT, confidence REAL, version INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE mc_bot_skill_revisions(skill_id TEXT, version INTEGER, category TEXT, title TEXT, purpose TEXT, conditions_json TEXT, body TEXT, operation_refs_json TEXT, expected_outcome TEXT, confidence REAL, change_kind TEXT, change_note TEXT, created_at TEXT, PRIMARY KEY(skill_id, version));
    CREATE TABLE mc_bot_skill_outcomes(skill_id TEXT, run_id TEXT, proposed_outcome TEXT, status TEXT, summary TEXT, evidence_receipt_id TEXT, skill_version_at_use INTEGER, success_hypothesis INTEGER, recorded_at TEXT);

    INSERT INTO players VALUES('owner-id', 'Owner');
    INSERT INTO players VALUES('visitor-id', 'Visitor');
    INSERT INTO relationships VALUES('owner-id', 80, 40, '{"summary":"The owner values cautious exploration."}', '2026-10-01T00:00:00.000Z');
    INSERT INTO relationships VALUES('visitor-id', 20, 10, '{"summary":"Other relationship."}', '2026-10-01T00:00:00.000Z');
    INSERT INTO facts VALUES('fact-active', 'owner-id', 'owner', 'prefers', '"short plans"', 'player_stated', 'active', 'active', NULL, NULL, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
    INSERT INTO facts VALUES('fact-old', 'owner-id', 'owner', 'preferred', '"old plan"', 'player_stated', 'superseded', 'old', 'fact-active', NULL, '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z');
    INSERT INTO facts VALUES('fact-forgotten', 'owner-id', 'owner', 'retracted', '"retracted unique legacy fact"', 'player_stated', 'retracted', 'forgotten', NULL, 'owner corrected it', '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z');
    INSERT INTO facts VALUES('fact-other', 'visitor-id', 'visitor', 'has', '"other-player-private-fact"', 'player_stated', 'active', 'other', NULL, NULL, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
    INSERT INTO episodes VALUES('episode-1', 'owner-id', 'Observed a safe forest route.', 4, 'minecraft_observed', '{"event":"route"}', '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z');
    INSERT INTO life_states VALUES(1, '["探索","洞窟"]', '["Find a safe route home"]', NULL, '[]', '2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
    INSERT INTO world_memories VALUES('world-1', 'hazard', 'lava ravine', 'A lava ravine blocks the eastern path.', 'overworld', 12, 63, 4, 'minecraft_observed', 'active', 'lava', NULL, NULL, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
    INSERT INTO behavior_memories VALUES('behavior-1', 'owner-id', 'planning', 'owner_preference_planning', 'share before distant travel', 'The owner wants a short plan first.', 'owner_explicit', 'explicit', 'owner_global', 1, 'active', NULL, NULL, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
    INSERT INTO mc_bot_skills VALUES('nav', 'navigation', 'current latest navigation lesson', 'Find and verify a safe route.', '[]', 'Use observed paths.', '["look","move_to"]', 'Arrive safely.', 0.7, 2, '2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
    INSERT INTO mc_bot_skill_revisions VALUES('nav', 1, 'navigation', 'old navigation lesson', 'Older purpose.', '[]', 'Older body.', '["look"]', 'Older expected result.', 0.2, 'create', 'initial', '2026-09-01T00:00:00.000Z');
    INSERT INTO mc_bot_skill_revisions VALUES('nav', 2, 'navigation', 'current latest navigation lesson', 'Find and verify a safe route.', '[]', 'Use observed paths.', '["look","move_to"]', 'Arrive safely.', 0.7, 'revise', 'verified improvement', '2026-10-01T00:00:00.000Z');
    INSERT INTO mc_bot_skill_outcomes VALUES('nav', 'run-1', 'successful', 'successful', 'Reached the ridge safely.', 'receipt-1', 2, 1, '2026-10-02T00:00:00.000Z');
  `);
  const legacyState = {
    stopped: true,
    stopGeneration: 7,
    goals: [
      {
        id: "goal-1",
        title: "Find a safe route home",
        status: "active",
        source: "owner",
        priority: 5,
        changeReason: "Return before night.",
        updatedAt: "2026-10-02T00:00:00.000Z",
      },
      {
        id: "goal-2",
        title: "A paused goal",
        status: "paused",
        source: "self",
        priority: 2,
        changeReason: "Wait for daylight.",
        updatedAt: "2026-10-02T00:00:00.000Z",
      },
    ],
    actionPlan: {
      id: "plan-1",
      purpose: "Inspect the forest route.",
      steps: [
        {
          sequence: 0,
          operation: { kind: "look_sweep" },
          expectedOutcome: "The route is checked.",
          status: "pending",
        },
      ],
    },
    activeOperation: {
      operationId: "old-op-1",
      kind: "look_sweep",
      actionRevision: 2,
      startedAt: "2026-10-03T00:00:00.000Z",
      expectedOutcome: "The route is checked.",
    },
    recentOutcomes: [],
    stateFacts: [],
    uncertainties: [],
    proposals: [],
    lastOutcome: null,
  };
  database
    .prepare("INSERT INTO player_runtime_state VALUES(1, ?, ?)")
    .run(JSON.stringify(legacyState), "2026-10-03T00:00:00.000Z");
}

function legacyCounts(database: Database.Database): Record<string, number> {
  const tables = [
    "players",
    "facts",
    "relationships",
    "episodes",
    "life_states",
    "world_memories",
    "behavior_memories",
    "player_runtime_state",
    "mc_bot_skills",
    "mc_bot_skill_revisions",
    "mc_bot_skill_outcomes",
  ];
  return Object.fromEntries(
    tables.map((table) => [
      table,
      database
        .prepare<[], { readonly count: number }>(
          `SELECT COUNT(*) AS count FROM "${table}"`,
        )
        .get()?.count ?? 0,
    ]),
  );
}

function readImportedRows(
  path: string,
): { kind: string; status: string; content: string }[] {
  const database = new Database(path, { readonly: true });
  try {
    return database
      .prepare<
        [],
        {
          readonly kind: string;
          readonly status: string;
          readonly content: string;
        }
      >(
        "SELECT kind, status, content FROM companion_memories ORDER BY kind, memory_id",
      )
      .all();
  } finally {
    database.close();
  }
}
