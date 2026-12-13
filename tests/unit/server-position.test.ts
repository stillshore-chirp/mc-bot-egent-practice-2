import { describe, it, expect } from "vitest";
import { parseServerPosition } from "../e2e/server-checks.js";

describe("server position readback", () => {
  it("preserves NBT doubles and exponent notation on either side of an axis", () => {
    expect(parseServerPosition("Pos: [-1.25E-4d, 280.0d, 5.0e-5d]")).toEqual({
      x: -0.000125,
      y: 280,
      z: 0.00005,
    });
    expect(parseServerPosition("[7d, -4, 9.125d]")).toEqual({
      x: 7,
      y: -4,
      z: 9.125,
    });
  });
  it.each([
    "[1e,2,3]",
    "[1,NaN,3]",
    "[1, 2, 3e9999d]",
    "[1, 2]",
    "[0, 1, 2, 3]",
    "[1, 2, 3x]",
  ])("rejects malformed or non-finite positions %s", (input) => {
    expect(() => parseServerPosition(input)).toThrow(
      "SERVER_READBACK_MISMATCH",
    );
  });
});
