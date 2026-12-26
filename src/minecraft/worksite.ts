import { indoors } from "./indoor-doors.js";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { findBlocksByName } from "./block-search.js";
import type { BodyBlockCoordinates as Point } from "./player-body-observation.js";

export interface Worksite {
  // Short range readback of cells in the received chunk, for footing and
  // construction only. Never included in the model's observation.
  cell(point: Point): string | null;
  // Readback near the chosen tree, including the crown outside the view cone.
  treeBlock?(point: Point): string | null;
  treeVisible?(point: Point): boolean;
  // Escape only, along a cardinal line at the water surface.
  bankCell?(point: Point): string | null;
  // For defensive movement only. A received mob behind terrain is neither
  // a confirmed shooter nor a target for an attack.
  sheltered?(point?: Point): boolean;
  rangedHazards?(): Point[];
  trackFootsteps?(remember: (point: Point) => void): () => void;
  // Unoccluded targets in a bounded radius, independent of head direction.
  targets(kind: "log" | "stone"): { position: Point; name: string }[];
}

export function observeWorksite(bot: Bot): Worksite {
  const origin = bot.entity.position.clone();
  return {
    sheltered: (p) => indoors(bot, p && new Vec3(p.x, p.y, p.z).floored()),
    rangedHazards() {
      return Object.values(bot.entities)
        .filter(
          (e) =>
            e.type !== "player" &&
            e.username === undefined &&
            e.health !== 0 &&
            [
              "drowned",
              "skeleton",
              "stray",
              "bogged",
              "pillager",
              "witch",
            ].includes(e.name ?? "") &&
            Math.abs(e.position.y - origin.y) <= 8 &&
            e.position.distanceTo(origin) <= 24,
        )
        .sort(
          (a, b) =>
            a.position.distanceTo(origin) - b.position.distanceTo(origin),
        )
        .slice(0, 8)
        .map(({ position: { x, y, z } }) => ({ x, y, z }));
    },
    trackFootsteps(remember) {
      let previous: Vec3 | undefined;
      const sample = () => {
        const p = bot.entity.position.floored();
        if (previous?.equals(p)) return;
        previous = p;
        if (
          [p, p.offset(0, 1, 0)].every((pos) => {
            const name = bot.blockAt(pos, false)?.name;
            return name === "air" || name === "cave_air";
          })
        )
          remember({ x: p.x, y: p.y, z: p.z });
      };
      sample();
      bot.on("move", sample);
      return () => bot.removeListener("move", sample);
    },
    cell({ x, y, z }) {
      const p = new Vec3(x, y, z);
      return p.distanceTo(origin) <= 8 ? (bot.blockAt(p)?.name ?? null) : null;
    },
    treeBlock({ x, y, z }) {
      const p = new Vec3(x, y, z);
      return p.distanceTo(origin) <= 18
        ? (bot.blockAt(p, false)?.name ?? null)
        : null;
    },
    treeVisible({ x, y, z }) {
      const b = bot.blockAt(new Vec3(x, y, z), false);
      return !!b && bot.canSeeBlock(b);
    },
    bankCell({ x, y, z }) {
      const dx = x - Math.floor(origin.x),
        dz = z - Math.floor(origin.z),
        dy = y - Math.floor(origin.y);
      if (
        ![dx, dy, dz].every(Number.isInteger) ||
        (dx !== 0 && dz !== 0) ||
        Math.abs(dx) + Math.abs(dz) > 48 ||
        dy < -1 ||
        dy > 2
      )
        return null;
      return bot.blockAt(new Vec3(x, y, z), false)?.name ?? null;
    },
    targets(kind) {
      const found = findBlocksByName(bot, {
        matchesName: (name) =>
          kind === "log"
            ? /^[a-z_]+_log$/.test(name) && !name.startsWith("stripped_")
            : name === "stone",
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
