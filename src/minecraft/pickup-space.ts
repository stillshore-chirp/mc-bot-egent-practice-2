import type { BodyItemStack } from "./player-body-observation.js";

// The crafting grid, armour and offhand cannot accept a ground pickup.
// Ground drops may be partially collected. A furnace transfer needs
// the entire output stack to fit in one or more inventory slots.
export function canReceive(
  inventory: readonly BodyItemStack[],
  name: string,
  count = 1,
) {
  let used = 0;
  for (const i of inventory) {
    if (i.slot < 9 || i.slot >= 45) continue;
    if (i.name === name) {
      count -= Math.max(
        0,
        (i.stackSize ?? (i.maxDurability ? 1 : 64)) - i.count,
      );
      if (count <= 0) return true;
    }
    used++;
  }
  return used < 36;
}

// One recipe execution can free a slot even in a full pack. Count actual
// carried stacks, including reserved items, not just unallocated materials.
export function canReceiveCraft(
  inventory: readonly BodyItemStack[],
  item: string,
  recipe: { count: number; input: Record<string, number> },
) {
  if (canReceive(inventory, item, recipe.count)) return true;
  return Object.entries(recipe.input).some(([name, needed]) => {
    let held = 0;
    for (const stack of inventory)
      if (stack.slot >= 9 && stack.slot < 45 && stack.name === name)
        held += stack.count;
    return held === needed;
  });
}
