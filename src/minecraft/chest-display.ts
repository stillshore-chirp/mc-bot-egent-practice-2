import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import type { Point } from "./survey.js";
import {
  entityEyeHeight,
  raycastHitPosition,
} from "./player-body-observation.js";

export const displayNames = {
  rock: "石材",
  crop: "農作物",
  drop: "ドロップ品",
  animal: "飼育用品",
  wood: "木材",
  ore: "鉱物",
  fuel: "燃料",
  food: "食料",
  tool: "道具",
  gear: "武具",
  light: "照明",
} as const;
export type Category = keyof typeof displayNames;
export function category(item: string): Category | undefined {
  if (
    /^(?:(?:cobbled_)?deepslate|cobblestone|stone|stone_bricks|granite|diorite|andesite|gravel|tuff|sand|dirt|calcite|flint|sandstone|clay|netherrack|basalt|blackstone)$/u.test(
      item,
    )
  )
    return "rock";
  if (
    /_seeds$|^(wheat|carrot|potato|beetroot|hay_block|sugar_cane|pumpkin|melon_slice|bamboo|cocoa_beans)$/u.test(
      item,
    )
  )
    return "crop";
  if (
    /^(rotten_flesh|bone|string|spider_eye|gunpowder|slime_ball|ender_pearl|feather|leather|blaze_rod)$/u.test(
      item,
    )
  )
    return "drop";
  if (/^(lead|saddle|name_tag|shears)$/u.test(item)) return "animal";
  if (
    /_(log|planks|wood|stem|hyphae|sapling)$|^(stick|bamboo_planks)$/u.test(
      item,
    )
  )
    return "wood";
  if (item === "charcoal") return "fuel";
  if (
    /_ore$|_ingot$|_nugget$|^raw_|^(diamond|redstone|emerald|lapis_lazuli|coal|quartz|amethyst_shard)$/u.test(
      item,
    )
  )
    return "ore";
  if (
    /^cooked_|^(bread|apple|beef|porkchop|chicken|baked_potato|golden_carrot|cookie|cod|salmon)$/u.test(
      item,
    )
  )
    return "food";
  if (
    /_(pickaxe|axe|shovel|hoe)$|^(fishing_rod|flint_and_steel|bucket)$/u.test(
      item,
    )
  )
    return "tool";
  if (
    /_(sword|helmet|chestplate|leggings|boots)$|^(shield|bow|arrow|crossbow)$/u.test(
      item,
    )
  )
    return "gear";
  if (/^(torch|lantern|soul_torch|soul_lantern)$/u.test(item)) return "light";
}

export const isFrame = (name: string) =>
  name === "item_frame" || name === "glow_item_frame";
export const isSign = (name: string) =>
  /^(?:oak|birch|spruce|acacia|jungle|dark_oak|mangrove|cherry|bamboo|crimson|warped|pale_oak)_sign$/u.test(
    name,
  );
export const wallSign = (name: string) => name.replace(/_sign$/u, "_wall_sign");

const sides = {
  north: new Vec3(0, 0, -1),
  south: new Vec3(0, 0, 1),
  west: new Vec3(-1, 0, 0),
  east: new Vec3(1, 0, 0),
};
export type Side = keyof typeof sides;
export function frameAt(bot: Bot, p: Vec3) {
  return Object.values(bot.entities).find(
    (e) => e.isValid && isFrame(e.name ?? "") && e.position.floored().equals(p),
  );
}
export function frameItem(bot: Bot, p: Vec3) {
  const e = frameAt(bot, p);
  if (!e?.name) return;
  const index =
    bot.registry.entitiesByName[e.name]?.metadataKeys?.indexOf("item");
  if (index === undefined || index < 0) return;
  const slot = e.metadata[index] as
    { itemCount?: number; itemId?: number } | undefined;
  if (slot?.itemCount)
    return slot.itemId === undefined
      ? undefined
      : bot.registry.items[slot.itemId]?.name;
  return slot === undefined || slot.itemCount === 0 ? null : undefined;
}

// Only a sole, blank frame flush with this chest is eligible for a
// sample. A sign, another frame or an unknown item prevents any edits.
export function chestDisplay(bot: Bot, p: Point) {
  const mate = chestMate(bot, p);
  const points = (mate ? [p, mate] : [p]).map((b) => new Vec3(b.x, b.y, b.z));
  const eye = bot.entity.position.offset(0, entityEyeHeight(bot.entity), 0);
  let blank: { id: number; item: string; pos: Vec3 } | undefined;
  for (const q of points) {
    const chest = bot.blockAt(q, false);
    if (
      chest?.name !== "chest" ||
      (chest.getProperties().type !== "single") !== !!mate
    )
      return;
    for (const offset of Object.values(sides)) {
      const pos = q.plus(offset);
      const b = bot.blockAt(pos, false);
      if (!b || b.name.endsWith("_sign")) return;
      const e = frameAt(bot, pos);
      if (!e) continue;
      const center = q.offset(0.5, 0.5, 0.5).plus(offset.scaled(0.53125));
      if (
        blank ||
        !e.name ||
        frameItem(bot, pos) !== null ||
        e.position.distanceTo(center) > 0.01
      )
        return;
      blank = { id: e.id, item: e.name, pos };
    }
  }
  for (const q of points) {
    const facing = bot.blockAt(q, false)?.getProperties().facing;
    const order = (Object.keys(sides) as Side[]).sort(
      (a, b) => Number(b === facing) - Number(a === facing),
    );
    for (const face of order) {
      const normal = sides[face],
        pos = q.plus(normal);
      const center = q.offset(0.5, 0.5, 0.5);
      if (
        (blank && !blank.pos.equals(pos)) ||
        eye.minus(center).dot(normal) <= 0.5 ||
        bot.blockAt(pos, false)?.name !== "air"
      )
        continue;
      const delta = center.plus(normal.scaled(0.4)).minus(eye);
      if (delta.norm() > 4.4) continue;
      const hit = bot.world.raycast(eye, delta.unit(), delta.norm() + 0.03);
      if (
        raycastHitPosition(hit)?.equals(q) &&
        Number(hit?.face) === { north: 2, south: 3, west: 4, east: 5 }[face]
      )
        return {
          face,
          ...(blank ? { emptyFrame: { id: blank.id, item: blank.item } } : {}),
          position: { x: pos.x, y: pos.y, z: pos.z },
          support: { x: q.x, y: q.y, z: q.z },
        };
    }
  }
}

export function chestMate(bot: Bot, p: Point): Point | undefined {
  const pos = new Vec3(p.x, p.y, p.z);
  const a = bot.blockAt(pos, false);
  if (!a || !["chest", "trapped_chest"].includes(a.name)) return;
  const { type, facing } = a.getProperties();
  if (type !== "left" && type !== "right") return;
  const sign = type === "left" ? 1 : -1;
  const dx = facing === "north" ? sign : facing === "south" ? -sign : 0;
  const dz = facing === "east" ? sign : facing === "west" ? -sign : 0;
  const q = pos.offset(dx, 0, dz),
    b = bot.blockAt(q, false);
  if (b?.name !== a.name) return;
  const peer = b.getProperties();
  if (
    peer.facing === facing &&
    peer.type === (type === "left" ? "right" : "left")
  )
    return { x: q.x, y: q.y, z: q.z };
}
