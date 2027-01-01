import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { CompanionStore } from "../../src/player/store.js";
import { deathReport } from "../../src/player/death-report.js";
import {
  makeObservation,
  makeNearbyHostiles,
  hostileEntity,
} from "./runtime-fixture.js";

const iso = (n: number) => new Date(n).toISOString();
const correction = {
  provenance: "death_notification",
  confidence: "observed",
  causeKey: "death.attack.arrow",
  source: { kind: "mob", name: "skeleton", category: null },
} as const;
describe("death evidence", () => {
  let root: string, path: string, store: CompanionStore;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "death-report-"));
    path = join(root, "test.sqlite");
    store = CompanionStore.open(path, { ownerUsername: "Example" });
  });
  afterEach(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  function read(t: number) {
    const result = deathReport(path, t);
    if (result.status !== "found") throw new Error("Missing test death");
    return result;
  }
  it("separates the idle decision, occlusion, missing scan and an observed empty list", () => {
    const d = store.deaths;
    d.assess(makeObservation(), [], false, false);
    d.assess(
      makeObservation({ nearbyHostiles: makeNearbyHostiles([], 1) }),
      [],
      false,
      false,
    );
    d.assess(
      makeObservation({ nearbyHostiles: makeNearbyHostiles([]) }),
      [],
      false,
      false,
    );
    const t = Date.now();
    d.supply(
      { at: t, health: 1, food: 0, stage: "selection", retry: t + 5000 },
      undefined,
      true,
    );
    d.body({
      type: "bot_damaged",
      at: iso(t),
      source: null,
      confidence: "unknown",
    });
    d.body({ type: "bot_death", at: iso(t + 1) });
    expect(read(t + 1)).toMatchObject({
      initial: null,
      during: null,
      incomplete: false,
      entries: [
        { type: "assess", visible: null, scan: "absent" },
        { type: "assess", received: 1, occluded: 1, visible: 0 },
        { type: "assess", received: 0, visible: 0 },
        {
          type: "supply",
          action: null,
          retry: t + 5000,
          decision: null,
          awaitingHarvest: true,
          food: 0,
        },
        { type: "damage", during: null, source: null, relativeMs: -1 },
      ],
    });
  });
  it("does not identify an attacker by proximity or turn an interrupted walk into a success", () => {
    const d = store.deaths;
    const mobs = [
      hostileEntity(50, 2),
      { ...hostileEntity(60, 6), name: "skeleton" },
    ];
    d.assess(
      makeObservation({
        nearbyHostiles: {
          ...makeNearbyHostiles(mobs),
          candidateSearchMayBeTruncated: true,
        },
      }),
      mobs,
      false,
      true,
    );
    const t = Date.now() + 1;
    const move = {
      operation: "move_to",
      operationId: "unpublished-id",
    } as const;
    d.body({
      type: "operation_started",
      at: iso(t),
      ...move,
      target: { x: 5, y: 68, z: 1 },
    });
    d.body({ type: "operation_dispatched", at: iso(t + 1), ...move });
    d.body({
      type: "bot_damaged",
      at: iso(t + 1),
      source: null,
      confidence: "unknown",
    });
    d.body({
      type: "bot_death",
      at: iso(t + 2),
      cause: {
        provenance: "damage_event",
        source: null,
        confidence: "unknown",
      },
    });
    d.body({ type: "bot_respawn", at: iso(t + 3), deathAt: iso(t + 2) });
    d.body({
      type: "bot_death_cause_updated",
      at: iso(t + 4),
      deathAt: iso(t + 2),
      cause: correction,
    });
    d.body({
      type: "operation_completed",
      at: iso(t + 5),
      ...move,
      status: "successful",
    });
    d.body({ type: "bot_death", at: iso(t + 6) });
    d.body({
      type: "bot_death_cause_updated",
      at: iso(t + 7),
      deathAt: iso(t + 2),
      cause: { ...correction, causeKey: "death.attack.mob" },
    });
    const first = read(t + 2);
    expect(first).toMatchObject({
      during: 1,
      active: { action: "move_to", started: t },
      respawn: t + 3,
      initial: { evidence: "damage_event", source: null },
      correction: {
        cause: { evidence: "death_notification", method: "arrow" },
      },
      entries: [
        {
          type: "assess",
          scan: "partial",
          nearest: { kind: "zombie", ref: 1 },
          ranged: { kind: "skeleton", ref: 2 },
        },
        { type: "operation", stage: "started", ref: 1, target: [5, 68, 1] },
        { type: "operation", stage: "dispatched", ref: 1 },
        { type: "damage", during: 1, source: null },
      ],
    });
    expect(JSON.stringify(first)).not.toContain(move.operationId);
    expect(read(t + 6)).toMatchObject({
      during: null,
      entries: [],
      correction: null,
    });
  });
  it("discards the previous connection and a replaced runtime; keeps long actions separate from expired events", () => {
    const d = store.deaths;
    const hit = {
      type: "bot_damaged",
      at: iso(40001),
      source: null,
      confidence: "unknown",
    } as const;
    d.body(hit);
    d.body({ type: "disconnected", at: iso(40002), reason: "private" });
    d.body({ type: "reconnected", at: iso(40003) });
    d.body({ type: "bot_death", at: iso(40004) });
    expect(read(40004).entries).toEqual([]);
    d.begin();
    d.body(hit);
    d.begin();
    d.body({
      type: "operation_started",
      at: iso(50000),
      operationId: "one",
      operation: "move_to",
    });
    d.body({ type: "bot_death", at: iso(80001) });
    expect(read(80001)).toMatchObject({
      active: { started: 50000, action: "move_to" },
      entries: [],
      incomplete: false,
    });
  });
  it("matches an attributed impact to the received projectile and the distant mob only within that life", () => {
    const d = store.deaths;
    const mobs = [
      hostileEntity(107, 2),
      { ...hostileEntity(206, 9), name: "drowned" },
    ];
    d.assess(
      makeObservation({ nearbyHostiles: makeNearbyHostiles(mobs) }),
      mobs,
      false,
      false,
    );
    const t = Date.now();
    d.body({
      type: "projectile_received",
      kind: "trident",
      at: iso(t),
      position: { x: 3, y: 64, z: 0 },
      range: 3,
      id: 304,
    });
    d.body({
      type: "bot_damaged",
      at: iso(t + 1),
      confidence: "unknown",
      source: null,
      hit: { method: "trident", cause: 206, direct: 304 },
    });
    d.body({ type: "bot_death", at: iso(t + 2) });
    expect(read(t + 2)).toMatchObject({
      initial: null,
      entries: [
        { type: "assess", nearest: { ref: 1 }, ranged: { ref: 2 } },
        { type: "projectile", ref: 3 },
        { type: "damage", hit: { method: "trident", cause: 2, direct: 3 } },
      ],
    });
  });
  it("bounds the window and retention, and reports capacity loss", () => {
    const d = store.deaths;
    for (let i = 0; i < 65; i++) {
      d.add({ type: "reaction", at: 1, step: "wake" });
      if (i === 64)
        for (let k = 0; k < 193; k++)
          d.add({ type: "reaction", at: 40000 + k, step: "wake" });
      const at = iso(41000 + i * 2);
      d.body({ type: "bot_death", at });
      d.body({ type: "bot_respawn", at: iso(41001 + i * 2), deathAt: at });
    }
    expect(deathReport(path, 41000).status).toBe("missing");
    expect(read(41002)).toMatchObject({ entries: [], incomplete: false });
    const latest = read(41128);
    expect(latest.entries).toHaveLength(192);
    expect(latest.incomplete).toBe(true);
    const summary = deathReport(path);
    expect(summary.status === "index" && summary.deaths.length).toBe(64);
  });
  it("does not expose extra fields or substitute a different case on read", () => {
    const db = new Database(path);
    try {
      store.deaths.body({ type: "bot_death", at: iso(10) });
      db.exec(
        "UPDATE death_evidence SET payload=json_set(payload,'$.text','unpublished')",
      );
      expect(JSON.stringify(read(10))).not.toContain("unpublished");
      db.exec("UPDATE death_evidence SET payload=json_set(payload,'$.at',11)");
      expect(deathReport(path, 10).status).toBe("invalid");
      db.exec("DROP TABLE death_evidence");
      expect(deathReport(path, 10).status).toBe("unavailable");
      store.deaths.body({ type: "bot_respawn", deathAt: iso(10), at: iso(12) });
      store.deaths.body({ type: "bot_death", at: iso(13) });
      expect(store.deaths.writeFailures).toBe(2);
      expect(store.snapshot().stopped).toBe(false);
    } finally {
      db.close();
    }
  });
});
