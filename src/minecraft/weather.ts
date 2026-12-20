import type { Bot } from "mineflayer";

// Mineflayer can toggle isRaining during the intensity transition, even
// while Paper still reports rain. Its numeric intensity is not in Bot.d.ts.
export function observedRain(bot: Bot): boolean | null {
  const level: unknown = Reflect.get(bot, "rainState");
  if (typeof level === "number" && level >= 0 && level <= 1) return level > 0;
  return typeof bot.isRaining === "boolean" ? bot.isRaining : null;
}
