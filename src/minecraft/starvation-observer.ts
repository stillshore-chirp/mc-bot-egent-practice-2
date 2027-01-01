import type { Bot } from "mineflayer";

// Mineflayer emits entityHurt synchronously from damage_event, dropping
// the type and direct entity. Keep bounded metadata for that notification.
// Starvation still requires the dedicated registry check and both ids absent.
export const damageKinds = [
  "arrow",
  "trident",
  "mob_attack",
  "mob_projectile",
  "starve",
  "fall",
  "drown",
  "in_fire",
  "on_fire",
  "lava",
  "explosion",
  "player_explosion",
  "in_wall",
  "magic",
  "cactus",
  "out_of_world",
  "other",
] as const;
type DamageKind = (typeof damageKinds)[number];
export interface Hit {
  method: DamageKind | null;
  cause: number | null;
  direct: number | null;
}
const hits = new WeakMap<Bot, Hit>();
export function consumeHit(bot: Bot) {
  const hit = hits.get(bot);
  hits.delete(bot);
  return hit;
}
function entity(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value - 1
    : null;
}
const starving = new WeakSet<Bot>();

export function watchStarvation(bot: Bot) {
  let index = -1;
  let kinds: DamageKind[] = [];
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
    kinds = [];
    if (!("entries" in packet) || !Array.isArray(packet.entries)) return;
    kinds = packet.entries.slice(0, 1024).map((e: unknown) => {
      if (!e || typeof e !== "object" || !("key" in e)) return "other";
      return (
        damageKinds.find((name) => "minecraft:" + name === e.key) ?? "other"
      );
    });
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
    hits.delete(bot);
    if (
      !packet ||
      typeof packet !== "object" ||
      !("entityId" in packet) ||
      !(bot as Partial<Bot>).entity ||
      packet.entityId !== bot.entity.id ||
      !("sourceTypeId" in packet) ||
      !("sourceCauseId" in packet) ||
      !("sourceDirectId" in packet)
    )
      return;
    const hit: Hit = {
      method:
        typeof packet.sourceTypeId === "number"
          ? (kinds[packet.sourceTypeId] ?? null)
          : null,
      cause: entity(packet.sourceCauseId),
      direct: entity(packet.sourceDirectId),
    };
    hits.set(bot, hit);
    queueMicrotask(() => {
      if (hits.get(bot) === hit) hits.delete(bot);
    });
    if (
      index < 0 ||
      packet.sourceTypeId !== index ||
      packet.sourceCauseId !== 0 ||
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
