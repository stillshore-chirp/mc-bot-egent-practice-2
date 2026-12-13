import { describe, expect, it } from "vitest";
import { coverage, type TrialResult } from "../e2e/route-coverage.js";
import { Passage } from "../e2e/route-trial.js";
import {
  gatesFor,
  isRoute,
  routeNames,
  routes,
  selectRoutes,
  treeLocation,
  type RouteName,
} from "../e2e/routes.js";
import { Journey, isJourney } from "../e2e/journey.js";
import { LocalRcon } from "../e2e/local-rcon.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";

describe("continuous route design", () => {
  it("holds the goal, terrain and initial supplies constant for paired controls", () => {
    const variants = [
      "route-wood",
      "route-open",
      "route-lever",
      "route-button",
      "route-plate",
    ] as const;
    const mechanisms = variants.map((name) => {
      const { mechanism, ...rest } = routes[name];
      expect({ ...rest, mechanism: "wood" }).toEqual(routes["route-wood"]);
      return mechanism;
    });
    expect(new Set(mechanisms).size).toBe(5);
    expect(routes["route-wire"]).toMatchObject({
      mechanism: "wire",
      layout: "offset",
      surroundings: "night",
      threat: "separated",
    });
    expect(gatesFor(routes["route-airlock"]).map((g) => g.kind)).toEqual([
      "wood",
      "plate",
    ]);
    expect(treeLocation(routes["route-north"])[1]).toBeLessThan(-3);
    expect(gatesFor(routes["route-fork"])[0]?.z).not.toBe(0);
  });
  it("partitions playable cases and keeps equipment controls and calibration distinct", () => {
    expect(
      ["routes-access", "routes-context", "routes-supply"]
        .flatMap((g) => selectRoutes(g) ?? [])
        .sort(),
    ).toEqual([...routeNames].sort());
    expect(routeNames.every((name) => isJourney(name) && isRoute(name))).toBe(
      true,
    );
    expect(selectRoutes("toString")).toBeUndefined();
    expect(isJourney("indoor")).toBe(true);
    expect(isJourney("route-fixtures")).toBe(false);
    expect(selectRoutes("route-fixtures")).toBeUndefined();
    expect(routes["route-choice"].supplies).not.toBe(
      routes["route-spare"].supplies,
    );
  });
});

const pos = (x: number, z = 0.5, y = 70) => ({ x, y, z });
const gate = { kind: "button", x: 3, z: 0, north: false } as const;
function point(
  p: Passage,
  x: number,
  open: boolean,
  z = 0.5,
  y = 70,
  body = pos(x, z, y),
) {
  p.sample({ open, position: pos(x, z, y) }, body);
}

describe("server and Body passage evidence", () => {
  it("requires approach, open threshold and confirmation on the other side", () => {
    const p = new Passage(gate);
    point(p, 2, false);
    point(p, 2, true);
    expect(p.evidence.threshold).toBe(false);
    point(p, 3.2, true);
    point(p, 4.3, false, 0.5, 70, pos(3.6));
    expect(p.evidence.crossed).toBe(false);
    point(p, 4.5, false);
    expect(p.evidence).toMatchObject({
      crossed: true,
      closedAfterOpening: true,
    });
    expect(p.automatic).toBe(true);
  });
  it.each(["miss", "closed", "bypass", "above", "retreat"])(
    "rejects an invalid crossing (%s)",
    (kind) => {
      const p = new Passage(gate);
      point(p, 2.5, true);
      if (kind === "miss") p.sample(undefined, pos(3.5));
      else
        point(
          p,
          3.5,
          kind !== "closed",
          kind === "bypass" ? 2.5 : 0.5,
          kind === "above" ? 73 : 70,
        );
      if (kind === "retreat") point(p, 2.5, false);
      point(p, 4.6, true);
      expect(p.evidence.crossed).toBe(false);
      if (kind === "miss") expect(p.evidence.closedAfterOpening).toBe(false);
    },
  );
  it("checks northbound movement and an independent return in reverse", () => {
    const north = new Passage({ kind: "wood", north: true, x: 1, z: -3 });
    for (const z of [-1.5, -2.5, -3.5]) point(north, 1.5, true, z);
    expect(north.evidence.crossed).toBe(true);
    const inbound = new Passage(gate, true);
    for (const x of [2, 3.3, 4.6]) point(inbound, x, true);
    expect(inbound.evidence.crossed).toBe(false);
    for (const x of [4.5, 3.6, 2]) point(inbound, x, true);
    expect(inbound.evidence.crossed).toBe(true);
  });
});

describe("coverage denominators", () => {
  it("keeps setup, blocked exits, unreached contacts, later failures and skipped cases visible", () => {
    const selected: RouteName[] = [
      "route-lever",
      "route-fork",
      "route-contact",
      "route-plate",
      "route-wood",
      "route-return",
      "route-open",
    ];
    const attempts = new Map<RouteName, TrialResult>();
    selected.slice(0, 6).forEach((name, i) => {
      const journey = new Journey(
        name,
        new LocalRcon(0, ""),
        "Fixture",
        {} as PlayerBody,
      ).evidence;
      const r = journey.route;
      if (!r) throw new Error("Missing route");
      r.setupVerified = i >= 2;
      r.exitVerified = i >= 3;
      r.objectiveVerified = i >= 4;
      attempts.set(name, { prepared: i !== 0, journey, passed: i === 4 });
    });
    const rows = coverage(selected, attempts);
    expect(rows.map((r) => r.outcome)).toEqual([
      "fixture",
      "before-task",
      "exit",
      "after-exit",
      "complete",
      "verification",
      "not-run",
    ]);
    expect(rows[2]).toMatchObject({ taskReached: false, threats: false });
    expect(rows[5]?.returned).toBe(false);
  });
});

describe("contact evidence", () => {
  function trial() {
    const journey = new Journey(
      "pressure",
      new LocalRcon(0, ""),
      "Test",
      {} as PlayerBody,
    );
    journey.evidence.milestones.push({ stage: "nearby", ms: 0 });
    return journey;
  }
  const at = new Date().toISOString();
  const damage = {
    type: "bot_damaged" as const,
    at,
    source: null,
    confidence: "unknown" as const,
  };
  const action = { at, operationId: "first", operation: "attack" as const };
  const response = {
    ...action,
    type: "operation_dispatched" as const,
    entityId: 4,
  };
  const hit = {
    ...action,
    type: "operation_completed" as const,
    status: "successful" as const,
    observedEffect: { type: "entity_hit" as const, entityId: 4 },
  };
  it("rejects a pre-emptive response, unconfirmed contact or changed target", () => {
    const before = trial();
    before.record(response);
    expect(before.evidence.failure).toBe("unexpected-response");
    for (const kind of ["single", "miss", "other", "dead", "confirmed"]) {
      const j = trial();
      j.record(damage);
      if (kind !== "single") {
        j.record(response);
        j.record(hit);
        j.record(damage);
      }
      j.record(response);
      if (kind === "dead")
        j.record({
          ...hit,
          observedEffect: { type: "entity_died", entityId: 4 },
        });
      else if (kind !== "miss") j.record(hit);
      j.record({
        ...response,
        operationId: "next",
        entityId: kind === "other" ? 5 : 4,
      });
      expect(j.evidence.failure).toBe(
        kind === "confirmed" ? undefined : "unexpected-response",
      );
    }
  });
});
