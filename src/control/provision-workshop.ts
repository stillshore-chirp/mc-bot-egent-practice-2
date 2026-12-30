import { offset, reservedByJob } from "./homestead.js";
import { type Point } from "../minecraft/survey.js";
import { type RoomState } from "./model.js";
import {
  availableStock,
  fieldPlanks,
  move,
  type Context,
  type Step,
} from "./planning.js";
import type { Prospect } from "./prospect.js";
import type { Action } from "./provision-action.js";
import { type SupplyContext } from "./provision-context.js";
import { range } from "./provision-policy.js";
import type { RelayWork } from "./relay.js";
import { fitFurnace, prepareHandles } from "./relay.js";
import { heat, type Heat } from "./smelting.js";

// Both the initial kiln and a later expansion use the same available pick.
export function furnacePick(v: SupplyContext["v"], stock: Context["stock"]) {
  const hand = v.self.equipment.hand;
  const usable = (i: typeof hand) =>
    !!i && i.name.endsWith("_pickaxe") && stock[i.name] && i.durability !== 0;
  if (usable(hand)) return true;
  const pick = v.self.inventory.find(usable);
  if (pick)
    return {
      phase: "前線の炉の設営準備",
      op: { kind: "equip", item: pick.name, destination: "hand" },
    } satisfies Step;
}

// The work cell faces a recessed chest. Attach a second box to the
// rear wall, leaving the passage and both lids usable without digging.
function upperChest(
  s: RoomState,
  w: SupplyContext["w"],
  c: Context,
  site: NonNullable<RoomState["relay"]>,
  free: Context["stock"],
  reject: (p: Point) => boolean,
): RelayWork | undefined {
  const { work, chest } = site;
  const dx = work.x - chest.x,
    dz = work.z - chest.z;
  const p = offset(chest);
  const wall = offset(p, -dx, 0, -dz);
  if (
    s.mode !== "auto" ||
    s.smelting ||
    s.replant ||
    s.locks.includes("place") ||
    s.locks.includes("open_window") ||
    c.dimension !== site.dimension ||
    Math.floor(c.position.x) !== work.x ||
    Math.floor(c.position.y) !== work.y ||
    Math.floor(c.position.z) !== work.z ||
    Math.abs(dx) + Math.abs(dz) !== 1 ||
    w.block(chest) !== "chest" ||
    w.block(site.crafting_table) !== "crafting_table" ||
    [p, offset(p), wall].some(reject) ||
    ![p, offset(p)].every((q) => /^(air|cave_air)$/u.test(w.block(q) ?? "")) ||
    !/^(stone|andesite|granite|diorite|deepslate|tuff|cobblestone)$/u.test(
      w.block(wall) ?? "",
    ) ||
    [
      offset(p, 0, 0, -1),
      offset(p, 0, 0, 1),
      offset(p, -1, 0, 0),
      offset(p, 1, 0, 0),
    ].some((q) => w.block(q) === "chest")
  )
    return;
  if (free.chest)
    return {
      relay: site,
      phase: "前線の収納を上段に増設",
      op: {
        kind: "place",
        item: "chest",
        position: p,
        face:
          dx === 1 ? "east" : dx === -1 ? "west" : dz === 1 ? "south" : "north",
      },
    };
  if (s.locks.includes("craft")) return;
  const recipe = w.recipe("chest", free);
  if (recipe && !recipe.missing)
    return {
      relay: site,
      phase: "前線の収納用にチェストを製作",
      op: { kind: "craft", item: "chest", count: 1 },
    };
  const boards = Object.entries(free).reduce(
    (n, [k, v]) =>
      n + (k.endsWith("_log") ? 4 * v : k.endsWith("_planks") ? v : 0),
    0,
  );
  if (boards < 8) return;
  const prep = fieldPlanks(w, free, 8);
  if (prep) return { ...prep, relay: site };
}

export function relaySupplies(
  {
    front,
    v,
    c,
    s,
    stores,
    w,
    restricted,
    eligible,
    choose,
    distantBase,
  }: SupplyContext,
  {
    siteKey,
    atWork,
    tight,
    sorting,
    clearSpace,
    cargo,
    free,
    liveStation,
    foundFurnace,
    denyBay,
    prospecting,
  }: {
    siteKey: string | undefined;
    atWork: boolean | undefined;
    tight: boolean;
    sorting: boolean;
    clearSpace: boolean;
    cargo: (
      site: NonNullable<RoomState["relay"]>,
      ctx: Context,
    ) => RelayWork | undefined;
    free: Context["stock"];
    liveStation: RoomState["relay"];
    foundFurnace: Point | undefined;
    denyBay: (p: Point) => boolean;
    prospecting: Prospect;
  },
): Action | undefined {
  if (
    front &&
    siteKey &&
    (atWork || ((tight || sorting) && range(c.position, front.work) <= 16)) &&
    !s.smelting &&
    !s.replant &&
    !s.locks.includes("open_window")
  ) {
    if (clearSpace && (!atWork || !cargo(front, c))) {
      stores.refresh(s, w, c, restricted);
      const deposit = stores.unload(c, free, true, front.work);
      if (eligible(deposit))
        return choose(
          { ...deposit, sortingAt: siteKey },
          "地下中継拠点",
          "周辺の箱にまとめて収納",
        );
    }
    if (atWork && clearSpace && liveStation && !cargo(front, c)) {
      const capacity = stores.relayCapacity(c, front, free);
      if (capacity === "full") {
        const plan = () => {
          const live = w.context();
          const available = availableStock(s, live, w);
          if (stores.relayCapacity(live, front, available) !== "full") return;
          if (stores.unload(live, available, true, front.work)) return;
          return upperChest(s, w, live, front, available, denyBay);
        };
        const step = plan();
        if (step && eligible(step))
          return choose(
            {
              ...step,
              sortingAt: siteKey,
              relayGuard: () =>
                JSON.stringify(plan()?.op) === JSON.stringify(step.op),
            },
            "地下中継拠点",
            "収納を増設",
          );
      } else if (eligible(capacity))
        return choose(
          { ...capacity, sortingAt: siteKey },
          "地下中継拠点",
          "収納の空きを確認",
        );
    }
    if (sorting && !atWork) {
      const back = {
        ...move(front.work, "整理後に作業場から掘進を再開", 0.45),
        survey: front.work,
        gallery: true as const,
        returning: false,
        relayEntry: front.entry,
      };
      if (eligible(back)) return choose(back, "地下中継拠点");
    }
  }
  // The approach to the furnace can end one block off the work cell.
  // Only use carried stock here. Never start a fuel trip from the gallery.
  if (
    front &&
    range(c.position, front.work) <= 2 &&
    !tight &&
    !s.smelting &&
    !s.replant &&
    (free.torch ?? 0) < 8
  ) {
    const furnace = front.furnace;
    const light = (): Step | Heat | undefined => {
      const fuel = (free.coal ?? 0) + (free.charcoal ?? 0) > 0;
      if (
        !fuel &&
        (!furnace ||
          w.block(furnace) !== "furnace" ||
          restricted(furnace) ||
          reservedByJob(s, c.dimension, furnace, "kiln") ||
          s.locks.includes("open_window"))
      )
        return;
      const prep = free.stick ? undefined : prepareHandles(w, free);
      const stock = prep?.stock ?? free;
      const log = Object.keys(stock).find(
        (k) => k.endsWith("_log") && stock[k],
      );
      if (!fuel && !log) return;
      if (!free.stick)
        return (
          prep && {
            phase: "前線で松明の棒を準備",
            op: { kind: "craft", item: prep.first, count: 1 },
          }
        );
      if (fuel) {
        const recipe = w.recipe("torch", free);
        if (recipe && !recipe.missing && !recipe.table)
          return {
            phase: "前線で松明を製作",
            op: { kind: "craft", item: "torch", count: recipe.count },
          };
        return;
      }
      if (!log || !furnace) return;
      const planks = Object.keys(free).find(
        (k) => k.endsWith("_planks") && free[k],
      );
      if (!planks)
        return (free[log] ?? 0) > 1 ? fieldPlanks(w, free) : undefined;
      const count = Math.min(
        2,
        free[log] ?? 0,
        Math.floor((free[planks] ?? 0) * 1.5),
      );
      return heat(c, furnace, {
        ore: log,
        count,
        fuel: planks,
        units: Math.ceil(count / 1.5),
      });
    };
    const action = light();
    if (eligible(action)) return choose(action, "地下中継拠点", "照明を補充");
  }
  if (liveStation && atWork && !s.smelting && !s.replant) {
    if (
      distantBase &&
      (front || (foundFurnace && !prospecting.returningToBase))
    )
      prospecting.resumeWorkshop(c, distantBase, liveStation.entry);
    const install = (): RelayWork | undefined => {
      const ctx = w.context();
      if (ctx.dimension !== liveStation.dimension) return;
      const unload = clearSpace ? cargo(liveStation, ctx) : undefined;
      if (unload) return unload;
      const stock = availableStock(s, ctx, w);
      const step = fitFurnace(w, ctx, liveStation, stock, denyBay);
      if (step?.op?.kind !== "dig") return step;
      if (s.locks.includes("place") || s.locks.includes("dig")) return;
      const pick = furnacePick(v, stock);
      return pick === true ? step : pick && { relay: liveStation, ...pick };
    };
    const task = install();
    if (eligible(task)) {
      stores.refresh(s, w, c, restricted);
      const guard = () =>
        JSON.stringify(install()?.op) === JSON.stringify(task.op);
      return choose(
        {
          ...task,
          relayGuard: guard,
          ...(task.deposit && siteKey ? { sortingAt: siteKey } : {}),
        },
        "地下中継拠点",
        task.deposit ? "採掘用の空きを確保" : "製錬設備を整備",
      );
    }
  }
}
