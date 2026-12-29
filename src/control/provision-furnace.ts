import { type Point } from "../minecraft/survey.js";
import { retrace } from "./gallery.js";
import { reservedSite } from "./homestead.js";
import { type RoomState } from "./model.js";
import { move, placeStation, type Context } from "./planning.js";
import type { Prospect } from "./prospect.js";
import { type Walk } from "./prospect.js";
import type { Action } from "./provision-action.js";
import type {
  FindDrop,
  FindMaterial,
  FurnaceCapacity,
  TotalStock,
  Withdraw,
} from "./provision-context.js";
import { protectedWall, type SupplyContext } from "./provision-context.js";
import { range } from "./provision-policy.js";
import { surfaceBase } from "./relay.js";
import { earliestReceipt, heat, nextLoad } from "./smelting.js";

export function resumeFiring(
  {
    s,
    c,
    restricted,
    w,
    eligible,
    now,
    choose,
    stores,
    commit,
    checks,
  }: SupplyContext,
  { free }: { free: Context["stock"] },
): Action | undefined {
  if (s.firing?.dimension === c.dimension && !s.locks.includes("open_window")) {
    earliestReceipt(
      s,
      (b) =>
        !restricted(b.position) &&
        !!w.block(b.position) &&
        eligible(heat(c, b.position, undefined, b.ore)),
    );
    const order = s.firing;
    const load = nextLoad(s, w, c, free, eligible);
    if (load && (!s.smelting || now < s.smelting.check))
      return choose(load, "製錬", "未投入の原料を配分");
    const stopped = [s.smelting, ...order.others].find(
      (b) => b?.stalled && now - b.stalled.since >= 12000,
    );
    const need = stopped?.stalled?.count ?? Math.min(8, order.outstanding);
    const short =
      (order.fuel.endsWith("_planks")
        ? Math.ceil(need / 1.5)
        : Math.ceil(need / 8)) - (free[order.fuel] ?? 0);
    if (short > 0 && (!s.smelting || now < s.smelting.check)) {
      stores.refresh(s, w, c, restricted);
      const refill = stores.fetch(c, [order.fuel], short);
      if (
        eligible(refill) &&
        order.sites.some((p) => range(p, refill.storage.position) <= 8)
      )
        return choose(refill, "製錬", "不足した燃料を補給");
    }
    // No confirmed inputs remain if every receipt has been settled.
    // Discard an impossible allocation so that a new workshop or a new
    // supply of ore can be considered. Do not discard a loaded receipt.
    if (
      !s.smelting &&
      !load &&
      commit &&
      ((free[order.ore] ?? 0) < Math.min(8, order.outstanding) ||
        order.sites.every(
          (p) =>
            !["furnace", "blast_furnace"].includes(w.block(p) ?? "") ||
            reservedSite(s, c.dimension, p),
        ))
    ) {
      checks.add("加工能力", "未投入分を現在の設備と所持品から再計画");
      delete s.firing;
    }
  }
}

export function supplyFurnace(
  { eligible, w, c, choose }: SupplyContext,
  {
    fieldTrip,
    gathering,
    carried,
    fuel,
    atWork,
    free,
    liveStation,
    foundFurnace,
    drop,
    rawTypes,
    capacity,
    armourShortfall,
    denyBay,
  }: {
    fieldTrip: boolean | undefined;
    gathering: boolean;
    carried: string | undefined;
    fuel: string | undefined;
    atWork: boolean | undefined;
    free: Context["stock"];
    liveStation: RoomState["relay"];
    foundFurnace: Point | undefined;
    drop: FindDrop;
    rawTypes: string[];
    capacity: FurnaceCapacity;
    armourShortfall: number;
    denyBay: (p: Point) => boolean;
  },
): Action | undefined {
  if (!fieldTrip || !liveStation) return;
  if (
    !gathering &&
    carried &&
    (fuel ||
      (!atWork &&
        [free, liveStation.cache?.stock ?? {}].some((items) =>
          Object.keys(items).some(
            (k) =>
              items[k] &&
              /^(coal|charcoal|[a-z_]+_planks|[a-z_]+_log)$/u.test(k),
          ),
        ))) &&
    foundFurnace &&
    // Only interrupt delivery for a pickup we can actually attempt
    // on this level. A short distance can include the floor below.
    !eligible(drop(rawTypes, true, (d) => d.distance <= 4)) &&
    !w
      .ironSites?.()
      .some(
        (p) =>
          /^(?:deepslate_)?iron_ore$/u.test(w.block(p) ?? "") &&
          range(p, c.position) <= 4,
      )
  ) {
    const localHeat = (kind: string, furnace: Point, ore: string) => {
      const plank = kind.endsWith("_planks");
      const count = Math.min(
        free[ore] ?? 0,
        plank ? Math.floor((free[kind] ?? 0) * 1.5) : 8,
        8,
      );
      const input = {
        ore,
        count,
        fuel: kind,
        units: plank ? Math.ceil(count / 1.5) : 1,
      };
      return capacity(input, free[ore] ?? 0) ?? heat(c, furnace, input);
    };
    const action =
      atWork && fuel
        ? localHeat(fuel, foundFurnace, carried)
        : {
            ...move(liveStation.work, "前線の炉へ原料を運ぶ", 0.45),
            deliveryFurnace: foundFurnace,
            survey: liveStation.work,
            gallery: true as const,
            relayEntry: liveStation.entry,
            returning: false,
          };
    if (eligible(action)) return choose(action, "地下中継拠点", "現地製錬");
  }
  if (
    foundFurnace &&
    carried &&
    !fuel &&
    atWork &&
    (!gathering || armourShortfall > 0)
  ) {
    const log = Object.keys(free).find((k) => k.endsWith("_log") && free[k]);
    if (log) {
      const item = log.replace(/_log$/u, "_planks");
      const task: Action = {
        op: { kind: "craft", item, count: 1 },
        phase: "前線で製錬用の板材を作る",
      };
      if (eligible(task)) return choose(task, "地下中継拠点", "燃料を補給");
    }
    const stored = liveStation.cache?.stock ?? {};
    const item = Object.keys(stored).find(
      (k) =>
        stored[k] && /^(coal|charcoal|[a-z_]+_planks|[a-z_]+_log)$/u.test(k),
    );
    if (item) {
      const task: Action = {
        relay: liveStation,
        storage: { position: liveStation.chest },
        take: { item, count: 1 },
        op: {
          kind: "open_window",
          target: { kind: "block", position: liveStation.chest },
        },
        phase: "地下備蓄から製錬燃料を補給",
        relayGuard: () =>
          w.block(liveStation.chest) === "chest" && !denyBay(liveStation.chest),
      };
      if (eligible(task)) return choose(task, "地下中継拠点", "燃料を補給");
    }
  }
}

export function deliverOre(
  { s, front, c, w, restricted, eligible, zones }: SupplyContext,
  {
    raw,
    delivering,
    ore,
    exp,
    iron,
    pause,
    wantIron,
    free,
    take,
    nearby,
    returnForWorkshop,
    choices,
    total,
    materials,
    capacity,
    smeltable,
    prospecting,
  }: {
    raw: string | undefined;
    delivering: boolean;
    ore: Point | undefined;
    exp: RoomState["experience"];
    iron: (a: Action, ...via: string[]) => Action;
    pause: (reason: string, delay?: number) => undefined;
    wantIron: number;
    free: Context["stock"];
    take: Withdraw;
    nearby: Point[];
    returnForWorkshop: () => Action | undefined;
    choices: Context["stock"];
    total: TotalStock;
    materials: FindMaterial;
    capacity: FurnaceCapacity;
    smeltable: number;
    prospecting: Prospect;
  },
): Action | null | undefined {
  const base = surfaceBase(s);
  if (
    !front &&
    (raw || delivering) &&
    !ore &&
    base &&
    base.y - c.position.y >= 8 &&
    !s.locks.includes("move_to")
  ) {
    const mouth = retrace(
      w,
      c,
      exp,
      (q) => restricted(q) || protectedWall(s, c.dimension, q),
    );
    if (mouth) {
      const via: Walk = {
        ...move(mouth, "鉄を持ち水平坑道から階段の踊り場へ戻る", 0.55),
        survey: mouth,
        via: true,
        returning: true,
        retrace: true,
      };
      if (eligible(via)) return iron(via, "取得した鉄を持ち帰る");
    }
    if (range(base, c.position) > 32) {
      const back = prospecting.returnLeg(w, c, base, restricted, eligible);
      if (back) return iron(back, "取得した鉄を持ち帰る");
      {
        pause("製錬の帰路が制限対象または直近に失敗");
        return null;
      }
    }
  }
  if (raw && !s.locks.includes("open_window")) {
    const count = Math.min(wantIron, free[raw] ?? 0, 8);
    const a = take([raw], count - (free[raw] ?? 0));
    if ((free[raw] ?? 0) < count && eligible(a)) return iron(a, "製錬の原料");
    if (
      !nearby.some((p) =>
        ["furnace", "blast_furnace"].includes(w.block(p) ?? ""),
      )
    ) {
      const home = returnForWorkshop();
      if (home) return iron(home, "製錬のため帰宅");
    }
    const fuel = [
      "coal",
      "charcoal",
      ...Object.keys(choices).filter((i) => i.endsWith("_planks")),
    ].find((i) => total(i) > 0);
    if (!fuel) {
      const prep = materials("oak_planks", 1);
      if (eligible(prep)) return iron(prep, "製錬の燃料");
    } else {
      const coal = fuel === "coal" || fuel === "charcoal";
      const n = coal ? count : Math.min(count, Math.floor(total(fuel) * 1.5));
      const units = coal ? 1 : Math.ceil(n / 1.5);
      const missing = units - (free[fuel] ?? 0);
      if (missing > 0) {
        const next = take([fuel], missing);
        if (eligible(next)) return iron(next, "製錬の燃料");
      }
      const furnace = nearby.find(
        (p) =>
          ["furnace", "blast_furnace"].includes(w.block(p) ?? "") &&
          eligible(heat(c, p)),
      );
      if ((free[raw] ?? 0) >= n && missing <= 0) {
        const next = capacity(
          { ore: raw, count: n, fuel, units },
          Math.min(wantIron, smeltable),
        );
        if (next) return iron(next, "製錬", "加工能力を確保");
      }
      if (furnace && (free[raw] ?? 0) >= n && missing <= 0)
        return iron(
          heat(c, furnace, { ore: raw, count: n, fuel, units }),
          "製錬",
        );
      if (
        !nearby.some((p) =>
          ["furnace", "blast_furnace"].includes(w.block(p) ?? ""),
        )
      ) {
        const next = free.furnace
          ? placeStation(c, w, zones, "furnace")
          : materials("furnace", 1);
        if (eligible(next)) return iron(next, "製錬の設備");
      }
    }
  }
}
