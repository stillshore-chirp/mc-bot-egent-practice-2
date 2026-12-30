import type { Bot } from "mineflayer";

// Mineflayer emits entityHurt synchronously from damage_event, dropping
// the damage type. Keep just the starvation bit for that one notification.
const starving = new WeakSet<Bot>();

export function watchStarvation(bot: Bot) {
  let index = -1;
  const client = bot._client;
  client.on("registry_data", (packet: unknown) => {
    if (
      !packet ||
      typeof packet !== "object" ||
      !("id" in packet) ||
      packet.id !== "minecraft:damage_type"
    )
      return;
    index = -1;
    if (!("entries" in packet) || !Array.isArray(packet.entries)) return;
    index = packet.entries.findIndex(
      (entry: unknown) =>
        !!entry &&
        typeof entry === "object" &&
        "key" in entry &&
        entry.key === "minecraft:starve",
    );
  });
  client.prependListener("damage_event", (packet: unknown) => {
    starving.delete(bot);
    if (
      index < 0 ||
      !packet ||
      typeof packet !== "object" ||
      !("entityId" in packet) ||
      packet.entityId !== bot.entity.id ||
      !("sourceTypeId" in packet) ||
      packet.sourceTypeId !== index ||
      !("sourceCauseId" in packet) ||
      packet.sourceCauseId !== 0 ||
      !("sourceDirectId" in packet) ||
      packet.sourceDirectId !== 0
    )
      return;
    starving.add(bot);
    queueMicrotask(() => starving.delete(bot));
  });
}

export function consumeStarvation(bot: Bot): boolean {
  return starving.delete(bot);
}
