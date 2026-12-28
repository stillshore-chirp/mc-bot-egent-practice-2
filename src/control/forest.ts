import { key, type Point } from "../minecraft/survey.js";
import { forestSite, forestValid, type ForestSite } from "./forest-site.js";
import { distance, offset, reservedSite } from "./homestead.js";
import type { RoomState, Stock } from "./model.js";
import {
  move,
  timberStep,
  type Context,
  type Step,
  type World,
} from "./planning.js";
import { heat, type Heat } from "./smelting.js";
import type { Trip } from "./storage.js";

type Local = (Step | Trip | Heat) & { grove: ForestSite };
export function noteCut(
  s: RoomState,
  dimension: string,
  root: Point,
  now: number,
) {
  const last = s.woodcut;
  s.woodcut = {
    dimension,
    root,
    until: now + 120000,
    repeated:
      !!last &&
      last.dimension === dimension &&
      distance(root, last.root) <= 20 &&
      (last.repeated || key(root) !== key(last.root)),
  };
}

const equipment = ["crafting_table", "chest", "furnace"] as const;
export function forestWork(
  s: RoomState,
  w: World,
  c: Context,
  home: Point,
  free: Stock,
  now: number,
): Local | undefined {
  const cut = s.woodcut;
  if (
    cut?.dimension !== c.dimension ||
    cut.until <= now ||
    !cut.repeated ||
    distance(cut.root, c.position) > 18 ||
    distance(home, c.position) <= 32 ||
    s.firing ||
    s.deferredBatch ||
    s.locks.includes("open_window") ||
    s.locks.includes("craft")
  )
    return;
  const log = Object.keys(free)
    .filter((k) => k.endsWith("_log") && free[k])
    .sort((a, b) => (free[b] ?? 0) - (free[a] ?? 0))[0];
  const light = (free.torch ?? 0) < 8;
  if (!log || (!s.forest && !light && (free[log] ?? 0) < 8)) return;
  const site = s.forest ?? forestSite(s, w, c, home);
  if (
    !site ||
    distance(site.work, c.position) > 18 ||
    !forestValid(s, w, c, site) ||
    w.chestMate?.(site.chest)
  )
    return;
  const batch = s.smelting;
  if (
    batch &&
    (batch.dimension !== c.dimension ||
      !batch.ore.endsWith("_log") ||
      key(batch.position) !== key(site.furnace))
  )
    return;
  const local = (step: Step | Trip | Heat): Local => ({ ...step, grove: site });
  const missing = equipment.filter((item) => w.block(site[item]) !== item);
  if (
    missing.length &&
    (batch || s.locks.includes("place") || s.locks.includes("equip"))
  )
    return;
  const need = (item: (typeof equipment)[number]) =>
    missing.includes(item) && !free[item];
  if (need("furnace") && w.recipe("furnace", free)?.missing !== 0) return;
  const boards = log.replace(/_log$/u, "_planks");
  const burn = light && !batch && !free.coal && !free.charcoal;
  const planks =
    (need("crafting_table") ? 4 : 0) +
    (need("chest") ? 8 : 0) +
    (burn ? 1 : 0) +
    (light && !free.stick ? 2 : 0);
  const convert = Math.max(0, Math.ceil((planks - (free[boards] ?? 0)) / 4));
  // Keep wood for the original trip, the local tools and the next furnace load.
  const held = free[log] ?? 0;
  const spare = held - 3 - convert - Number(burn);
  if (!batch && spare < (missing.length ? 1 : 0)) {
    if (!missing.length) {
      const stock = s.storageMemory?.find(
        (m) =>
          m.dimension === c.dimension && key(m.position) === key(site.chest),
      )?.stock;
      if (!burn || (stock?.[log] ?? 0) < -spare) return;
      if (distance(c.position, offset(site.work, 0.5, 0, 0.5)) > 0.72)
        return local(move(site.work, "林の貯蔵場所に立つ", 0.62));
      return local({
        phase: "林の備蓄から加工分を取り出す",
        storage: { position: site.chest },
        forestStore: true,
        take: { item: log, count: -spare, leave: 0 },
        op: {
          kind: "open_window",
          target: { kind: "block", position: site.chest },
        },
      });
    }
    if (s.locks.includes("dig")) return;
    // Finish the next trunk through the ordinary harvest/pickup planner.
    const next = timberStep(
      w,
      c,
      "林の拠点に必要な原木を追加で採取",
      (p) => distance(p, site.work) < 10 && !reservedSite(s, c.dimension, p),
      site.work,
    );
    return next ? local(next) : undefined;
  }
  if (distance(c.position, offset(site.work, 0.5, 0, 0.5)) > 0.72)
    return local(move(site.work, "林の作業場所に立つ", 0.62));
  if (batch && now >= batch.check)
    return local(heat(c, site.furnace, undefined, batch.ore));
  const craft = (item: string, phase: string) => {
    const recipe = w.recipe(item, free);
    if (recipe && !recipe.missing)
      return local({ phase, op: { kind: "craft", item, count: recipe.count } });
  };
  if (convert && !batch) return craft(boards, "林で設備と燃料の板材を作る");
  for (const item of missing) {
    if (!free[item]) return craft(item, "林の貯蔵・加工設備を作る");
    return local({
      phase: "林の貯蔵・加工設備を設置",
      expectedBlock: "air",
      op: { kind: "place", item, position: site[item], face: "up" },
    });
  }
  if (!batch && spare > 0)
    return local({
      phase: "林の箱に余剰の原木を保管",
      storage: { position: site.chest },
      forestStore: true,
      deposit: { item: log, count: spare },
      op: {
        kind: "open_window",
        target: { kind: "block", position: site.chest },
      },
    });
  if (!light) return;
  if (burn)
    return local(
      heat(c, site.furnace, { ore: log, count: 1, fuel: boards, units: 1 }),
    );
  if (!free.stick) return craft("stick", "林で松明用の棒を作る");
  if (!batch) return craft("torch", "林で松明を補充");
}
