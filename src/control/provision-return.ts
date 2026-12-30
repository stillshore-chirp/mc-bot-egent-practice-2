import { key, type Point } from "../minecraft/survey.js";
import { cell, retrace } from "./gallery.js";
import { fieldExit } from "./garden.js";
import { reservedSite } from "./homestead.js";
import { lightStep, torchReaches } from "./lighting.js";
import { type RoomState } from "./model.js";
import { move, supportTable, type Context } from "./planning.js";
import type { Prospect } from "./prospect.js";
import { closerLeg, shelterLeg, surfaceRoutes, type Walk } from "./prospect.js";
import type { Action } from "./provision-action.js";
import type {
  Eligible,
  FindDrop,
  FindMaterial,
  FindSoil,
  FindTree,
  SupplyMemory,
  TotalStock,
  Withdraw,
} from "./provision-context.js";
import {
  protectedWall,
  workshopRecheckRadius,
  type SupplyContext,
} from "./provision-context.js";
import { food, shortages, tool } from "./provision-needs.js";
import { range, workRetry } from "./provision-policy.js";
import type { leavingContestedLoss } from "./recovery.js";
import { workshopAccess, workshopExit } from "./workshop-access.js";

export function retreatSearch(
  {
    overworld,
    c,
    s,
    front,
    threatened,
    v,
    w,
    zones,
    restricted,
    eligible,
    choose,
  }: SupplyContext,
  {
    free,
    weakened,
    stranded,
    breakingOff,
    recoveryBase,
    outsideRecovery,
  }: {
    free: Context["stock"];
    weakened: boolean;
    stranded: boolean;
    breakingOff: ReturnType<typeof leavingContestedLoss>;
    recoveryBase: Point | undefined;
    outsideRecovery: (p: Point) => boolean | undefined;
  },
): () => Action | undefined {
  const retreat = () => {
    if ((!weakened && !stranded && !breakingOff) || !overworld) return;
    // Seek food and shelter before risking another harvest trip.
    // The next observation must reconfirm every intermediate leg.
    const base = recoveryBase;
    if (base && outsideRecovery(c.position) && !s.locks.includes("move_to")) {
      // A fed player can regenerate during a stationary craft. Do not
      // turn back at the last step of a short workshop approach.
      if (
        !front &&
        !breakingOff &&
        !threatened &&
        !v.self.inWater &&
        c.food >= 18 &&
        range(c.position, base) <= 16 &&
        !s.locks.includes("craft") &&
        !supportTable({ ...c, stock: free }, w, zones) &&
        shortages(c, v).some(({ items }) =>
          items.some((item) => {
            const recipe = w.recipe(item, free);
            return recipe?.table && !recipe.missing;
          }),
        )
      )
        return;
      const reject = (p: Point) => restricted(p);
      const mouth = retrace(
        w,
        c,
        s.experience,
        (q) => reject(q) || protectedWall(s, c.dimension, q),
      );
      if (mouth) {
        const step: Walk = {
          ...move(mouth, "退避・水平坑道から階段の踊り場へ戻る", 0.55),
          survey: mouth,
          via: true,
          returning: true,
          retrace: true,
        };
        if (eligible(step)) return choose(step, "帰路", "採掘区間から退出");
      }
      const dest =
        range(base, c.position) <= 24 && !reject(base)
          ? base
          : shelterLeg(w, c.position, base, reject);
      if (dest) {
        const step = {
          ...move(
            dest,
            weakened
              ? "体力の回復を優先して拠点に戻る"
              : "安全な足場を経由して拠点に戻る",
            2,
          ),
          bed: base,
        };
        if (eligible(step)) return choose(step, "安全な場所で回復");
      }
    }
  };
  return retreat;
}

export function supplyExit(
  { front, indoors, threatened, v, s, w, c, risk }: SupplyContext,
  fedForWork: boolean,
  blocked: (p: Point) => boolean,
  eligible: Eligible,
) {
  if (
    (front && c.position.y < front.work.y + 8) ||
    indoors ||
    threatened ||
    v.self.inWater ||
    !fedForWork ||
    s.mode !== "auto"
  )
    return;
  const gate = workshopExit(s, w, c);
  if (
    !gate ||
    blocked(gate.outside) ||
    risk(gate.outside) ||
    w.block(gate.outside) === "dirt"
  )
    return;
  // Only an inside-to-outside passage can bypass the return restriction.
  const step = { ...gate.step, leavingWorkshop: true as const };
  if (eligible(step)) return { outside: gate.outside, step };
}

export function fallbackSearch(
  context: SupplyContext,
  {
    upkeep,
    free,
    drop,
    take,
    workEligible,
    available,
    bank,
    noFoodLead,
    restock,
    hungry,
    choices,
    total,
    materials,
    wood,
    fallenLogs,
    tree,
    exp,
    landing,
    needMeal,
    fedForWork,
    memory,
    prospecting,
    recentTorches,
  }: {
    upkeep: boolean;
    free: Context["stock"];
    drop: FindDrop;
    take: Withdraw;
    workEligible: Eligible;
    available: Context["stock"];
    bank: FindSoil;
    noFoodLead: boolean;
    restock: boolean | "" | undefined;
    hungry: boolean;
    choices: Context["stock"];
    total: TotalStock;
    materials: FindMaterial;
    wood: string[];
    fallenLogs: string[];
    tree: FindTree;
    exp: RoomState["experience"];
    landing: Point | undefined;
    needMeal: boolean;
    fedForWork: boolean;
    memory: Pick<SupplyMemory, "timberTrip">;
    prospecting: Prospect;
    recentTorches: Point[];
  },
): (iron: boolean) => Action | undefined {
  const {
    front,
    distantBase,
    s,
    c,
    w,
    restricted,
    eligible,
    choose,
    now,
    checks,
  } = context;
  const replan = (iron: boolean) => {
    const home = front?.work ?? distantBase;
    if (!home || !upkeep || s.smelting || s.replant || memory.timberTrip)
      return;
    if (range(c.position, home) > 40) {
      const leg = fieldExit(
        s,
        w,
        c,
        home,
        (p) => restricted(p) || reservedSite(s, c.dimension, p),
      );
      if (leg) {
        const back = move(leg, "畑の副作業を終えて陸路で拠点へ戻る", 1);
        if (eligible(back))
          return choose(
            { ...back, alternativeDimension: c.dimension },
            "探索の再開準備",
            "畑から帰宅",
          );
      }
      return;
    }
    const held = free.dirt ?? 0;
    const target = Math.min(
      12,
      s.repairs.filter(
        (r) =>
          r.dimension === c.dimension &&
          r.item === "dirt" &&
          range(r.position, home) <= 40 &&
          !reservedSite(s, c.dimension, r.position) &&
          !restricted(r.position) &&
          w.block(r.position) === "air",
      ).length,
    );
    const cooling = prospecting.localWork(now, c.dimension);
    const substitute = (step: Action, reason: string) =>
      choose(
        { ...step, alternativeDimension: c.dimension },
        "生活作業を再計画",
        reason,
      );
    if ((held > 0 || cooling) && held < target && !s.locks.includes("place")) {
      checks.add(
        "再計画",
        "補修用の土 " + String(held) + " / " + String(target) + " 個",
      );
      const loose = drop(["dirt"], true);
      if (eligible(loose)) return substitute(loose, "補修材の回収");
      if (!s.locks.includes("open_window")) {
        const stock = take(["dirt"], target - held);
        if (workEligible(stock))
          return substitute(stock, "不足分を収納から補充");
      }
      if (!available.dirt) {
        const soil = bank(40, true);
        if (soil) return substitute(soil, "補修材の不足分を先に確保");
      }
    }
    // Switching direction does not make a blind trip a meal. A visible
    // crop, a remembered food source or a return leg is handled separately.
    if (!cooling || s.locks.includes("move_to")) return;
    const localSearch = noFoodLead ? workEligible : eligible;
    const light =
      (free.torch ?? 0) > 4 &&
      !s.locks.includes("place") &&
      !!w.blockLight &&
      !!w.visibleFloor;
    const blocked = (q: Point) =>
      restricted(q) || reservedSite(s, c.dimension, q);
    if (light && s.repairs.length) {
      const step = lightStep(
        s,
        w,
        c,
        (q) => blocked(q) || recentTorches.some((t) => torchReaches(w, t, q)),
        localSearch,
        false,
      );
      if (
        step &&
        step.op?.kind === "move_to" &&
        surfaceRoutes(w, c.position, blocked, 12)(step.lighting)
      )
        return substitute(step, "修繕待ちに暗所へ接近");
    }
    if (
      restock &&
      iron &&
      !hungry &&
      (free.stick ?? 0) < 4 &&
      (free.stone_pickaxe ?? 0) < 2 &&
      !s.locks.includes("dig") &&
      prospecting.resumeAt - now > 85000
    ) {
      const planks = Object.keys(choices).find(
        (k) => k.endsWith("_planks") && total(k) >= 2,
      );
      const prep = planks
        ? materials("stick", 4)
        : wood.length
          ? materials("oak_planks", 2)
          : (drop(fallenLogs, true) ?? tree(true));
      if (eligible(prep) && !prep.timberWater?.length)
        return substitute(
          prep.timber
            ? { ...prep, spareUntil: prospecting.resumeAt - 35000 }
            : prep,
          "採掘具の予備に必要な木材を確保",
        );
    }
    if (exp?.alarm && iron && !hungry && exp.until <= now) {
      const retry = prospecting.reconsider(
        w,
        c,
        home,
        blocked,
        s.prospect,
        localSearch,
        true,
        checks,
        true,
        exp,
        landing,
      );
      if (retry && "stairStart" in retry)
        return substitute(retry, "空振り後に別の岩面へ");
    }
    if (restock && prospecting.resumeAt - now > 18000) {
      for (const [item, count] of [
        ["stick", 8],
        ["stone_pickaxe", 2],
        ["bread", 8],
      ] as const) {
        if (
          (needMeal && item !== "bread") ||
          (free[item] ?? 0) >= count ||
          (item === "bread" && (free.wheat ?? 0) < 3)
        )
          continue;
        const r = w.recipe(item, free);
        if (
          !r ||
          r.missing ||
          !Object.entries(r.input).every(([k, n]) => (free[k] ?? 0) >= n)
        )
          continue;
        const prep = materials(item, 1);
        if (
          eligible(prep) &&
          (prep.op?.kind === "craft" ||
            (prep.op?.kind === "move_to" &&
              range(c.position, prep.op.position) <= 6 &&
              prospecting.resumeAt - now > 45000))
        )
          return substitute(prep, "遠征再開までに予備を準備");
      }
    }
    const site = prospecting.inspect(
      w,
      c,
      home,
      blocked,
      s.prospect,
      iron,
      light,
      localSearch,
      exp,
    );
    if (site) {
      checks.add("再計画", "遠征の休止中に未調査の作業候補を確認");
      return substitute(site, "拠点周辺を現地調査");
    }
    if (!noFoodLead && (iron || hungry)) {
      const restart = (from: Context) =>
        prospecting.reconsider(
          w,
          from,
          home,
          blocked,
          s.prospect,
          localSearch,
          iron && !hungry,
          checks,
          false,
          exp,
        );
      const fresh = restart(c);
      if (fresh) return substitute(fresh, "経路を再確認して探索再開");
      // The surface flood cannot operate an iron door. Probe from the
      // verified threshold, then replan on the real side after crossing.
      const exit =
        !hungry && supplyExit(context, fedForWork, blocked, workEligible);
      if (exit && restart({ ...c, position: exit.outside }))
        return substitute(exit.step, "別方面を確認して作業場から出発");
    }
    if (range(c.position, home) > workshopRecheckRadius && !blocked(home)) {
      const back = move(home, "拠点に戻り補給と修繕を再確認", 2.8);
      if (eligible(back)) return substitute(back, "拠点で次の作業を再確認");
    }
    checks.reject("再計画", "安全に追加調査できる地点なし");
  };
  return replan;
}

export function prospectSearch(
  context: SupplyContext,
  {
    firstStore,
    table,
    wantIron,
    shortOnFood,
    fedForWork,
    smeltable,
    free,
    exp,
    landing,
    noFoodLead,
    workEligible,
    shelter,
    canProbe,
    workshopReturn,
    prospecting,
  }: {
    firstStore: Point | undefined;
    table: Point | undefined;
    wantIron: number;
    shortOnFood: boolean;
    fedForWork: boolean;
    smeltable: number;
    free: Context["stock"];
    exp: RoomState["experience"];
    landing: Point | undefined;
    noFoodLead: boolean;
    workEligible: Eligible;
    shelter: RoomState["relay"];
    canProbe: boolean | undefined;
    workshopReturn: () => (Walk & Action) | undefined;
    prospecting: Prospect;
  },
): () => Action | undefined {
  const { w, c, front, distantBase, stores, restricted, s, checks, eligible } =
    context;
  const exit = () => supplyExit(context, fedForWork, restricted, workEligible);
  const prospect = (): Action | undefined => {
    const leg: Action | undefined = prospecting.plan(
      w,
      c,
      front
        ? distantBase
        : (stores.base() ?? distantBase ?? firstStore ?? table),
      (p) => restricted(p),
      s.prospect,
      checks,
      wantIron > 0 &&
        (!shortOnFood || fedForWork) &&
        !smeltable &&
        [...tool("pickaxe"), "stone_pickaxe"].some((name) => free[name]),
      exp,
      landing,
      front ? undefined : eligible,
      exit,
    );
    if (leg?.workshopDoor) return leg;
    if (leg && !leg.returning && noFoodLead && !workEligible(leg)) return;
    if (front && leg?.returning && !leg.retrace) {
      // Arrival is a position fact even if the chest is unusable.
      if (key(cell(c.position)) === key(front.work)) return;
      const stay: Walk = {
        ...move(front.work, "前線で次の採掘を準備", 0.45),
        survey: front.work,
        gallery: true,
        relayEntry: front.entry,
        returning: false,
      };
      if (eligible(stay)) return stay;
      // The homeward leg was redirected to the relay, so look for
      // connected intermediate steps toward that same destination.
      if (
        !stay.op ||
        !workRetry(s, w, c, stay.op, context.now) ||
        context.v.self.inWater ||
        context.threatened ||
        context.indoors ||
        s.locks.includes("move_to")
      )
        return;
      const via = prospecting.returnLeg(
        w,
        c,
        front.work,
        (p) => restricted(p) || reservedSite(s, c.dimension, p),
        eligible,
        checks,
        "relay",
      );
      return via?.via ? { ...via, relayWaypointFor: front.work } : undefined;
    }
    if (
      !shelter ||
      !leg?.returning ||
      leg.retrace ||
      wantIron <= 0 ||
      smeltable ||
      !canProbe ||
      (free.torch ?? 0) <= 4 ||
      ![...tool("pickaxe"), "stone_pickaxe"].some((k) => free[k])
    )
      return leg;
    return workshopReturn() ?? leg;
  };
  return prospect;
}

export function alternateRoute(
  {
    overworld,
    front,
    indoors,
    threatened,
    v,
    s,
    distantBase,
    c,
    w,
    now,
    eligible,
    choose,
    restricted,
  }: SupplyContext,
  {
    fedForWork,
    exp,
    supplyTurn,
    atOre,
    patch,
    prepareRepair,
    free,
    drop,
    fallenLogs,
    tree,
    wantIron,
    needs,
    prospect,
    iron,
    prospecting,
  }: {
    fedForWork: boolean;
    exp: RoomState["experience"];
    supplyTurn: boolean;
    atOre: boolean | undefined;
    patch: () => Action | undefined;
    prepareRepair: () => Action | undefined;
    free: Context["stock"];
    drop: FindDrop;
    fallenLogs: string[];
    tree: FindTree;
    wantIron: number;
    needs: { items: string[]; count: number }[];
    prospect: () => Action | undefined;
    iron: (a: Action, ...via: string[]) => Action;
    prospecting: Prospect;
  },
): Action | undefined {
  // A failed return does not start the ordinary exploration cooldown.
  // Try an accessible entrance or local materials before another leg
  // towards a position under the workshop. Preserve pending repairs.
  if (
    overworld &&
    !front &&
    !indoors &&
    !threatened &&
    fedForWork &&
    !v.self.inWater &&
    !s.smelting &&
    !s.replant &&
    distantBase &&
    range(c.position, distantBase) <= workshopRecheckRadius &&
    c.position.y >= distantBase.y - 7 &&
    exp?.alarm
  ) {
    const direct = move(distantBase, "拠点への帰路").op;
    if (
      direct &&
      (prospecting.returningToBase || workRetry(s, w, c, direct, now))
    ) {
      const entry = workshopAccess(s, w, c, direct);
      if (eligible(entry)) return choose(entry, "帰路の再選択");
      if (supplyTurn || atOre) {
        const ready = patch() ?? prepareRepair();
        if (ready) return ready;
      }
      if (
        !s.locks.includes("dig") &&
        !Object.keys(free).some((k) => free[k] && /_(log|planks)$/u.test(k))
      ) {
        const log = drop(fallenLogs, true) ?? tree(false, true);
        if (
          eligible(log) &&
          (!log.timber || !reservedSite(s, c.dimension, log.timber))
        )
          return choose(
            log,
            "生活作業を再計画",
            "帰路の停滞中に現地の原木を確保",
          );
      }
    }
  }
  if (
    !s.smelting &&
    !s.locks.includes("move_to") &&
    (wantIron > 0 || needs.some((n) => n.items === food))
  ) {
    const walk = prospect();
    const selectable: (step: Action) => boolean = eligible;
    if (
      walk?.returning &&
      !walk.via &&
      !selectable(walk) &&
      c.position.y > walk.survey.y - 8
    ) {
      const via = closerLeg(w, c.position, walk.survey, (q) => restricted(q));
      if (via) {
        const retry = {
          ...walk,
          ...move(via, "帰宅に失敗したため近い中継点から再接近", 1),
          survey: via,
          via: true as const,
        };
        if (eligible(retry)) return choose(retry, "帰路を再選択");
      }
    }
    if (eligible(walk))
      return wantIron > 0
        ? iron(
            walk,
            needs.some((n) => n.items === food)
              ? "食料と鉄の探索"
              : "資源の探索",
          )
        : choose(walk, "食料の探索");
  }
}
