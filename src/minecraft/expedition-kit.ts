// Short iron runs bootstrap the equipment needed for a deep descent.
// Material costs exclude the three fresh ingots reserved for the pickaxe.
export const provisions = [
  "bread",
  "cooked_beef",
  "cooked_porkchop",
  "cooked_chicken",
  "cooked_mutton",
  "cooked_rabbit",
  "cooked_cod",
  "cooked_salmon",
  "golden_carrot",
  "baked_potato",
  "carrot",
  "apple",
  "potato",
  "sweet_berries",
  "melon_slice",
  "beetroot",
  "pumpkin_pie",
];
const tiers = (part: string) =>
  ["netherite", "diamond", "iron"].map((m) => m + "_" + part);
export const protectiveGear = [
  { slot: "off-hand", names: ["shield"], cost: 1 },
  { slot: "torso", names: tiers("chestplate"), cost: 8 },
  { slot: "head", names: tiers("helmet"), cost: 0 },
  { slot: "legs", names: tiers("leggings"), cost: 0 },
  { slot: "feet", names: tiers("boots"), cost: 0 },
] as const;
export const swords = tiers("sword");
export type Slot = (typeof protectiveGear)[number]["slot"];
export type Resource = "raw_iron" | "diamond";
export function kit(
  count: (name: string) => number,
  worn: (slot: Slot) => string | undefined,
) {
  const meals = provisions.reduce((n, name) => n + count(name), 0);
  const sword = swords.some((n) => count(n) > 0);
  const protection = protectiveGear.filter(
    (g) => g.cost && !g.names.some((n) => n === worn(g.slot)),
  );
  const needed = protection.filter((g) => !g.names.some((n) => count(n) > 0));
  const craft = [
    ...needed.map((g) => g.names.at(-1) ?? ""),
    ...(sword ? [] : ["iron_sword"]),
  ];
  const iron = 3 + needed.reduce((n, g) => n + g.cost, 0) + (sword ? 0 : 2);
  const ready = (item: Resource, departing: boolean) =>
    meals >= (departing ? (item === "diamond" ? 4 : 2) : 1) &&
    count("torch") >= (departing ? 12 : 4) &&
    (item === "raw_iron"
      ? (sword || count("stone_sword") > 0) && count("stone_pickaxe") > 0
      : sword && protection.length === 0 && count("iron_pickaxe") > 0);
  return { iron, craft, meals, ready, sword };
}
