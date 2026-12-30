import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";

// Mineflayer's short findBlock search skips diagonally adjacent chunk
// sections. Keep its floored origin and radius, scanning only loaded cells
// in increasing distance order. Cache offsets, never the blocks themselves.
const radius = 4.5;
const offsets: Vec3[] = [];
const edge = Math.floor(radius);
for (let x = -edge; x <= edge; x++)
  for (let y = -edge; y <= edge; y++)
    for (let z = -edge; z <= edge; z++) {
      const p = new Vec3(x, y, z);
      if (p.norm() <= radius) offsets.push(p);
    }
offsets.sort((a, b) => a.norm() - b.norm());

export function craftingTableInReach(bot: Bot, tableId: number) {
  const origin = bot.entity.position.floored();
  for (const offset of offsets) {
    const block = bot.blockAt(origin.plus(offset), false);
    if (block?.type === tableId) return block;
  }
  return null;
}
