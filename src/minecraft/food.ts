import type { Bot } from "mineflayer";

// Recovery trips and the final check of held emergency food must agree
// about when an injured player can resume a supply trip.
export const recoveryHealth = 12;

// minecraft-data lists live fish in buckets with the nutrition of the fish.
// Using one releases water and a mob. Only known edible items can reach the
// use-item packet, even when metadata or a stale equipment observation disagrees.
const meals = new Set([
  "apple",
  "mushroom_stew",
  "bread",
  "porkchop",
  "cooked_porkchop",
  "golden_apple",
  "enchanted_golden_apple",
  "cod",
  "salmon",
  "tropical_fish",
  "pufferfish",
  "cooked_cod",
  "cooked_salmon",
  "cookie",
  "melon_slice",
  "dried_kelp",
  "beef",
  "cooked_beef",
  "chicken",
  "cooked_chicken",
  "rotten_flesh",
  "spider_eye",
  "carrot",
  "potato",
  "baked_potato",
  "poisonous_potato",
  "golden_carrot",
  "pumpkin_pie",
  "rabbit",
  "cooked_rabbit",
  "rabbit_stew",
  "mutton",
  "cooked_mutton",
  "chorus_fruit",
  "beetroot",
  "beetroot_soup",
  "suspicious_stew",
  "sweet_berries",
  "glow_berries",
  "honey_bottle",
]);
const unsafe = new Set([
  "pufferfish",
  "poisonous_potato",
  "spider_eye",
  "chorus_fruit",
  "suspicious_stew",
]);

export function edible(name: string) {
  return meals.has(name);
}
export function routineFood(name: string) {
  return edible(name) && name !== "rotten_flesh" && !unsafe.has(name);
}
export function consumeHeld(bot: Bot, expected: string) {
  const item = bot.heldItem;
  if (
    item?.name !== expected ||
    !edible(item.name) ||
    !bot.registry.foodsByName[item.name] ||
    item.count < 1
  )
    throw Error("Held food changed before consumption");
  return bot.consume();
}
