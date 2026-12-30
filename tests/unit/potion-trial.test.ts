import { it, expect } from "vitest";
import {
  patrolVisits,
  updateCover,
  type PotionEvidence,
} from "../e2e/potion-trial.js";

const turn = { x: -17, y: 70, z: -1 },
  home = { x: -13, y: 70, z: 0 };
function visit(at: number, point: typeof home) {
  return {
    operation: { kind: "move_to" },
    status: "successful",
    purpose: "Dashboard mission 2",
    bodyEvidence: {
      sameLife: true,
      after: {
        source: "minecraft",
        dimension: "overworld",
        observedAt: new Date(at).toISOString(),
        position: { x: point.x + 0.5, y: point.y, z: point.z + 0.5 },
      },
    },
  };
}
const turnMove = visit(11920, turn),
  homeMove = visit(12230, home);
it("keeps a real return between samples even after the next escape has begun", () => {
  const escape = { ...visit(12450, { ...home, x: -18 }), purpose: "escape" };
  expect(
    patrolVisits([turnMove, homeMove, escape], 2, 5100, turn, home),
  ).toEqual({ turnedAt: 11920, homeAt: 12230 });
});
it("requires the approach, ordered visits and the same patrol", () => {
  const both = [turnMove, homeMove];
  for (const rows of [
    [homeMove, turnMove],
    [turnMove, visit(11919, home)],
    [turnMove, visit(11920, home)],
    [turnMove, { ...homeMove, status: "interrupted" }],
    [turnMove, { ...homeMove, purpose: "escape" }],
    [turnMove, { ...homeMove, purpose: "Dashboard mission 1" }],
    [turnMove, { ...homeMove, operation: { kind: "look" } }],
    [turnMove, visit(12230, { ...home, y: 72 })],
    [turnMove, visit(12230, { ...home, z: -2 })],
  ]) {
    expect(patrolVisits(rows, 2, 5100, turn, home).homeAt).toBeUndefined();
  }
  for (const time of [0, 11921])
    expect(patrolVisits(both, 2, time, turn, home).turnedAt).toBeUndefined();
});
it("ignores missing, uncertain and cross-life samples", () => {
  for (const after of [
    { source: "unknown" },
    { position: null },
    { dimension: "the_nether" },
    { observedAt: null },
    { observedAt: "invalid" },
  ]) {
    const record = {
      ...homeMove,
      bodyEvidence: {
        ...homeMove.bodyEvidence,
        after: { ...homeMove.bodyEvidence.after, ...after },
      },
    };
    expect(
      patrolVisits([turnMove, record], 2, 5100, turn, home).homeAt,
    ).toBeUndefined();
  }
  expect(
    patrolVisits(
      [
        turnMove,
        {
          ...homeMove,
          bodyEvidence: { ...homeMove.bodyEvidence, sameLife: false },
        },
      ],
      2,
      5100,
      turn,
      home,
    ).homeAt,
  ).toBeUndefined();
});
it("starts the clock at a fresh sample and clears it on renewed exposure", () => {
  const e: PotionEvidence = {
    potionEffect: true,
    withdrewMs: 1400,
    clearOfWitch: true,
    patrolFinished: true,
    exitThreat: true,
    earlyExit: false,
    deaths: 0,
    minHealth: 20,
    guardMs: 0,
  };
  expect(updateCover(e, 0, 0, 12000)).toBe(0);
  expect(updateCover(e, 0, 12230, 12200)).toBe(0);
  let since = updateCover(e, 0, 12230, 12450);
  expect(since).toBe(12450);
  since = updateCover(e, since, 12230, 17449);
  expect(e.guardMs).toBe(4999);
  e.clearOfWitch = false;
  since = updateCover(e, since, 12230, 17450);
  expect(e).toMatchObject({ lostCover: 1, guardMs: 0, longestGuardMs: 4999 });
  e.clearOfWitch = true;
  since = updateCover(e, since, 12230, 18000);
  updateCover(e, since, 12230, 23000);
  expect(e.guardMs).toBe(5000);
});
