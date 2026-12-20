import type { Bot } from "mineflayer";
import type { Point } from "./survey.js";

export interface LostBlock {
  position: Point;
  item: string;
}
export interface Blast {
  center: Point;
  cells: LostBlock[];
  dimension: string;
  at: number;
}
interface Moment {
  position: Point;
  at: number;
}
const distance = (p: Point, q: Point) =>
  Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);

function centerOf(data: unknown): Point | undefined {
  if (!data || typeof data !== "object") return;
  const p = "center" in data ? data.center : data;
  if (!p || typeof p !== "object" || !("x" in p && "y" in p && "z" in p))
    return;
  const { x, y, z } = p;
  if (
    typeof x === "number" &&
    typeof y === "number" &&
    typeof z === "number" &&
    [x, y, z].every(Number.isFinite)
  )
    return { x, y, z };
}

// Recent Java servers send the explosion centre and ordinary block updates
// separately. Either can arrive first, and the entity may already be gone.
export function watchBlasts(bot: Bot, report: (event: Blast) => void) {
  const removed: (LostBlock & { at: number })[] = [];
  const sources: (Moment & { creeper: boolean })[] = [];
  const pending = new Set<ReturnType<typeof setTimeout>>();
  const reset = () => {
    for (const timer of pending) clearTimeout(timer);
    pending.clear();
    removed.length = sources.length = 0;
  };
  bot.on("respawn", reset);
  bot.once("end", reset);
  bot.on("entityGone", (e) => {
    if (
      ![
        "creeper",
        "tnt",
        "tnt_minecart",
        "end_crystal",
        "fireball",
        "wither_skull",
      ].includes(e.name ?? "")
    )
      return;
    sources.push({
      position: e.position.clone(),
      at: Date.now(),
      creeper: e.name === "creeper",
    });
    if (sources.length > 32) sources.shift();
  });
  bot.on("blockUpdate", (old, current) => {
    if (current.name !== "air" || old?.boundingBox !== "block") return;
    const { x, y, z } = old.position;
    removed.push({ position: { x, y, z }, item: old.name, at: Date.now() });
    if (removed.length > 256) removed.splice(0, 64);
  });
  bot._client.on("explosion", (data: unknown) => {
    const center = centerOf(data);
    if (!center || pending.size >= 8) return;
    const dimension = bot.game.dimension,
      at = Date.now();
    const live = Object.values(bot.entities)
      .filter((e) => distance(e.position, center) <= 2.25)
      .map((e) => e.name);
    if (
      live.some((n) =>
        [
          "tnt",
          "tnt_minecart",
          "end_crystal",
          "fireball",
          "wither_skull",
        ].includes(n ?? ""),
      )
    )
      return;
    const timer = setTimeout(() => {
      pending.delete(timer);
      if (dimension !== bot.game.dimension) return;
      const nearby = sources.filter(
        (e) =>
          Math.abs(e.at - at) <= 1000 && distance(e.position, center) <= 2.25,
      );
      if (
        nearby.some((e) => !e.creeper) ||
        (!live.includes("creeper") && !nearby.length)
      )
        return;
      const cells = removed
        .filter(
          (b) =>
            Math.abs(b.at - at) <= 800 &&
            distance(
              {
                x: b.position.x + 0.5,
                y: b.position.y + 0.5,
                z: b.position.z + 0.5,
              },
              center,
            ) <= 5,
        )
        .map(({ position, item }) => ({ position, item }));
      if (cells.length) report({ center, dimension, at, cells });
    }, 800);
    timer.unref();
    pending.add(timer);
  });
}
