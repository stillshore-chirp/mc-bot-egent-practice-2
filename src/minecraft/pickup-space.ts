import type { BodyItemStack } from "./player-body-observation.js";

// The crafting grid, armour and offhand cannot accept a ground pickup.
export function canReceive(inventory: readonly BodyItemStack[], name: string) {
  let used = 0;
  for (const i of inventory) {
    if (i.slot < 9 || i.slot >= 45) continue;
    if (
      i.name === name &&
      i.count < (i.stackSize ?? (i.maxDurability ? 1 : 64))
    )
      return true;
    used++;
  }
  return used < 36;
}
