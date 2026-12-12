import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import type { BodyBlockCoordinates as Point } from "./player-body-observation.js";

export interface Worksite {
  // Short range readback of cells in the received chunk, for footing and
  // construction only. Never included in the model's observation.
  cell(point: Point): string | null;
  // Unoccluded targets in a bounded radius, independent of head direction.
  targets(kind: "log" | "stone"): { position: Point; name: string }[];
}

export function observeWorksite(bot: Bot): Worksite {
  const origin = bot.entity.position.clone();
  return {
    cell({ x, y, z }) {
      const p = new Vec3(x, y, z);
      return p.distanceTo(origin) <= 8 ? (bot.blockAt(p)?.name ?? null) : null;
    },
    targets(kind) {
      const ids = Object.values(bot.registry.blocksByName)
        .filter((b) =>
          kind === "log"
            ? /^[a-z_]+_log$/.test(b.name) && !b.name.startsWith("stripped_")
            : b.name === "stone",
        )
        .map((b) => b.id);
      const found = bot.findBlocks({
        matching: ids,
        maxDistance: 18,
        count: 96,
      });
      const result: { position: Point; name: string }[] = [];
      for (const p of found) {
        if (p.y > origin.y + 5 || p.y < origin.y - 2) continue;
        const b = bot.blockAt(p);
        if (!b || !bot.canSeeBlock(b)) continue;
        if (kind === "log") {
          // Don't harvest isolated logs in buildings. Require a leafy crown
          // or the base of a trunk on natural soil.
          const crown = [1, 2, 3, 4, 5, 6].some((d) =>
            bot.blockAt(p.offset(0, d, 0))?.name.endsWith("_leaves"),
          );
          if (
            !crown &&
            !(
              bot.blockAt(p.offset(0, 1, 0))?.name === b.name &&
              ["dirt", "grass_block", "podzol"].includes(
                bot.blockAt(p.offset(0, -1, 0))?.name ?? "",
              )
            )
          )
            continue;
        }
        result.push({ name: b.name, position: { x: p.x, y: p.y, z: p.z } });
        if (result.length >= 16) break;
      }
      return result;
    },
  };
}
