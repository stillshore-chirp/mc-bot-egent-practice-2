export const oreTiers: Readonly<Record<string, number>> = {
  coal_ore: 1,
  nether_gold_ore: 1,
  nether_quartz_ore: 1,
  iron_ore: 2,
  copper_ore: 2,
  lapis_ore: 2,
  redstone_ore: 3,
  diamond_ore: 3,
  emerald_ore: 3,
  gold_ore: 3,
  ancient_debris: 4,
};
export function oreTier(name: string) {
  return oreTiers[name.replace(/^deepslate_/u, "")] ?? 0;
}

// Largest ordinary drop per block, before Fortune. Plan for a whole
// drop when filling an existing stack would otherwise spill into iron space.
const yields: Readonly<Record<string, readonly [string, number]>> = {
  coal_ore: ["coal", 1],
  copper_ore: ["raw_copper", 5],
  iron_ore: ["raw_iron", 1],
  gold_ore: ["raw_gold", 1],
  nether_gold_ore: ["gold_nugget", 6],
  nether_quartz_ore: ["quartz", 1],
  diamond_ore: ["diamond", 1],
  emerald_ore: ["emerald", 1],
  lapis_ore: ["lapis_lazuli", 9],
  redstone_ore: ["redstone", 5],
};

export function mineralYield(
  name: string,
  enchantments: readonly { name: string; level: number }[] = [],
): readonly [string, number] {
  const base = name.replace(/^deepslate_/u, "");
  const drop = yields[base];
  if (!drop || enchantments.some((e) => e.name === "silk_touch"))
    return [name, 1];
  const level = enchantments.find((e) => e.name === "fortune")?.level ?? 0;
  return [
    drop[0],
    base === "redstone_ore" ? drop[1] + level : drop[1] * (1 + level),
  ];
}
