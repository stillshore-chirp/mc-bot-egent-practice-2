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
