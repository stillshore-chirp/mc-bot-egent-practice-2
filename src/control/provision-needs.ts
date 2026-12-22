import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import type { Context } from "./planning.js";

export const food = [
  "bread",
  "cooked_beef",
  "cooked_porkchop",
  "golden_carrot",
  "cooked_mutton",
  "cooked_chicken",
  "baked_potato",
  "cooked_salmon",
  "cooked_cod",
  "apple",
  "carrot",
  "beetroot",
  "sweet_berries",
  "melon_slice",
  "pumpkin_pie",
  "cooked_rabbit",
  "cookie",
  "glow_berries",
];
const equipment = (part: string, materials: string[]) =>
  materials.map((m) => m + "_" + part);
export const tool = (item: string) =>
  equipment(item, ["netherite", "diamond", "iron"]);
const armor = tool;
const categories = [
  food,
  tool("sword"),
  tool("pickaxe"),
  ["shield"],
  armor("chestplate"),
  armor("leggings"),
  armor("helmet"),
  armor("boots"),
  tool("axe"),
  ["torch"],
  tool("shovel"),
  tool("hoe"),
];

export function shortages(
  c: Pick<Context, "stock">,
  v: { self: Pick<View["self"], "equipment"> },
) {
  const equipped = Object.values(v.self.equipment).filter(
    (i) => i && i.durability !== 0,
  );
  return categories.flatMap((items) => {
    const target = items === food ? 4 : items[0] === "torch" ? 8 : 1;
    const held = items.reduce((n, i) => n + (c.stock[i] ?? 0), 0);
    if (target === 1 && equipped.some((i) => i && items.includes(i.name)))
      return [];
    return held >= target ? [] : [{ items, count: target - held }];
  });
}
