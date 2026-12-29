import { expect, it } from "vitest";
import { canReceiveCraft } from "../../src/minecraft/pickup-space.js";
import type { BodyItemStack } from "../../src/minecraft/player-body-observation.js";

function stack(slot: number, name: string, count: number): BodyItemStack {
  return {
    slot,
    name,
    count,
    itemId: 0,
    stackSize: name === "saddle" ? 1 : 64,
    metadata: 0,
    durability: null,
    maxDurability: null,
    customName: null,
    enchantments: [],
  };
}

function pack(boards: number, sticks: number, extra: number) {
  const slots = Array.from({ length: 36 }, (_, i) => stack(i + 9, "saddle", 1));
  slots[0] = stack(9, "oak_planks", boards);
  slots[1] = stack(10, "stick", sticks);
  if (extra) slots[2] = stack(11, "oak_planks", extra);
  slots.push(stack(45, "stick", 1));
  return slots;
}

it.each([
  [3, 61, 0, false],
  [3, 60, 0, true],
  [2, 64, 0, true],
  [1, 64, 1, true],
  [2, 64, 5, false],
] as const)(
  "checks room for all four sticks with %i boards, %i sticks and %i extra boards",
  (boards, sticks, extra, fits) => {
    // The offhand stack at slot 45 never supplies destination space.
    expect(
      canReceiveCraft(pack(boards, sticks, extra), "stick", {
        count: 4,
        input: { oak_planks: 2 },
      }),
    ).toBe(fits);
  },
);
