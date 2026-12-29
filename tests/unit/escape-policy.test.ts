import { it, expect } from "vitest";
import { EscapePolicy } from "../../src/player/escape-policy.js";
import { hostileEntity, makeObservation } from "./runtime-fixture.js";

it("retains three failed exits and only extends the pursuit for interruption", () => {
  const policy = new EscapePolicy();
  for (const x of [1, 2, 3, 4]) policy.noteFailedExit({ x, z: 2 });
  expect(policy.failedExits.map((p) => p.x)).toEqual([2, 3, 4]);
  expect(policy.active(100)).toBe(false);
  policy.noteFailedExit({ x: 5, z: 2 }, 100);
  expect(policy.active(6599)).toBe(true);
  expect(policy.active(6600)).toBe(false);
  policy.newLife(7000);
  expect(policy.failedExits).toEqual([]);
});
it("continues blast avoidance through sixteen blocks, and drops pursuit on the next life", () => {
  const v = makeObservation();
  const policy = new EscapePolicy();
  policy.begin(100, false);
  policy.blastTurn(v, 100);
  const chased = (distance: number) =>
    policy.isPursued(
      v,
      [{ ...hostileEntity(1, distance), name: "creeper", distance }],
      200,
      false,
      false,
    );
  expect(chased(16)).toBe(true);
  expect(chased(16.1)).toBe(false);
  policy.newLife(200);
  expect(chased(4)).toBe(false);
  expect(policy.avoidingBlast(200)).toBe(false);
});
