import type { Item } from "prismarine-item";
import type { BodyItemStack } from "./player-body-observation.js";

type Stack = Item | BodyItemStack;

export function workTool(name: string): boolean {
  return /_(pickaxe|axe|shovel|hoe)$|^(shears|fishing_rod|flint_and_steel|brush)$/u.test(
    name,
  );
}

function remaining(item: Stack): number {
  if ("durability" in item) return item.durability ?? 0;
  return item.maxDurability - item.durabilityUsed;
}

function plain(item: Stack): boolean {
  return (
    item.customName == null &&
    ("enchantments" in item
      ? item.enchantments.length === 0
      : item.enchants.length === 0)
  );
}

// Preserve tool type, tier and special items. Damage identifies the
// in-progress copy even after a slot change, tool swap or restart.
export function workToolCopy<T extends Stack>(
  first: T,
  items: readonly (T | null)[],
  minimum = 1,
  heldSlot?: number,
): T {
  if (!workTool(first.name) || !plain(first)) return first;
  let best = first;
  for (const item of items) {
    if (
      !item ||
      item.name !== first.name ||
      item.maxDurability !== first.maxDurability ||
      item.metadata !== first.metadata ||
      !plain(item)
    )
      continue;
    const left = remaining(item);
    if (
      left >= minimum &&
      (!(remaining(best) >= minimum) ||
        left < remaining(best) ||
        (left === remaining(best) && item.slot === heldSlot))
    )
      best = item;
  }
  return best;
}
