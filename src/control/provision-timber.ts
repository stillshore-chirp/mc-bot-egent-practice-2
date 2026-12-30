import { canReceive } from "../minecraft/pickup-space.js";
import type { BodyItemStack } from "../minecraft/player-body-observation.js";
import { key, type Point } from "../minecraft/survey.js";
import { offset } from "./homestead.js";
import { type RoomState } from "./model.js";
import { address, beyondBank, rememberBank } from "./outcomes.js";
import {
  allowed,
  availableStock,
  continueTree,
  fieldPlanks,
  move,
  offLimits,
  timberStep,
  type Context,
} from "./planning.js";
import type { Prospect } from "./prospect.js";
import { closerLeg, shelterLeg } from "./prospect.js";
import type { Action } from "./provision-action.js";
import type {
  Eligible,
  FindDrop,
  FindTree,
  PlanDig,
  SupplyMemory,
  TotalStock,
} from "./provision-context.js";
import {
  protectedHarvest,
  quickPickup,
  type SupplyContext,
} from "./provision-context.js";
import { range } from "./provision-policy.js";
import { canPlant, plantStep } from "./reforestation.js";
import { surfaceBase } from "./relay.js";

export function resumeTree(
  {
    c,
    checks,
    now,
    w,
    eligible,
    choose,
    restricted,
    s,
    commit,
    threatened,
    v,
    risk,
  }: SupplyContext,
  {
    pauseHarvest,
    weakened,
    drop,
    free,
    carriedSlots,
    memory,
  }: {
    pauseHarvest: boolean;
    weakened: boolean;
    drop: FindDrop;
    free: Context["stock"];
    carriedSlots: BodyItemStack[];
    memory: Pick<SupplyMemory, "interruptedTree" | "trunk" | "lastLog">;
  },
): Action | undefined {
  // Resume only on a local return after recovery. A remembered crown
  // is not a reason to start a second long trip.
  const saved = memory.interruptedTree;
  const t = pauseHarvest
    ? undefined
    : (memory.trunk ??
      (!weakened &&
      saved?.dimension === c.dimension &&
      range(c.position, saved.root) <= 6
        ? saved
        : undefined));
  if (t) {
    if (c.dimension === t.dimension && range(c.position, t.root) <= 24) {
      checks.add(
        "原木",
        "伐採対象の残り " +
          String(t.logs.length) +
          " 個・仮設足場 " +
          String(t.scaffold.length) +
          " 個",
      );
      // The last drop can still be above the ordinary pickup band
      // when the return leg is chosen. Only follow this tree's log
      // down an open column directly over its freshly cleared stump.
      const last = memory.lastLog;
      const falling = (p: Point) => {
        if (
          last?.tree !== t ||
          now >= last.until ||
          t.logs.length > 0 ||
          (c.stock[t.log] ?? 0) >= last.expected ||
          Math.abs(c.position.y - t.root.y) > 0.5 ||
          p.y <= c.position.y + 1.5 ||
          range(c.position, p) > 6 ||
          Math.floor(p.x) !== t.root.x ||
          Math.floor(p.z) !== t.root.z
        )
          return false;
        for (let y = t.root.y; y <= Math.floor(p.y); y++)
          if (w.block({ ...t.root, y }) !== "air") return false;
        return true;
      };
      const pickup = !t.scaffold.length
        ? drop(
            [t.log],
            false,
            (e) => quickPickup(c.position, e.position) || falling(e.position),
          )
        : undefined;
      // Let drops at the stump accumulate while we can cut the same
      // column in place. Collect before moving, clearing leaves or climbing.
      const collect = eligible(pickup) ? pickup : undefined;
      if (collect) {
        const op = collect.op;
        const local = v.perception.nearbyDroppedItems?.entities.filter(
          (e) =>
            e.droppedItem?.name === t.log &&
            e.position.dimension === t.dimension &&
            range(e.position, offset(t.root, 0.5, 0, 0.5)) <= 2,
        );
        if (
          op?.kind !== "collect_item" ||
          !local?.some((e) => e.id === op.entityId) ||
          t !== memory.trunk ||
          t.stump ||
          !t.logs.length ||
          weakened ||
          threatened ||
          !w.visibleFloor ||
          !canReceive(
            carriedSlots,
            t.log,
            local.reduce((n, e) => n + (e.droppedItem?.count ?? 0), 1),
          )
        )
          return choose(collect, "原木の回収");
      }
      const next = continueTree(
        w,
        c,
        t,
        (p) => restricted(p) || protectedHarvest(s, w, t, p),
        eligible,
      );
      if (
        collect &&
        (next?.op?.kind !== "dig" ||
          next.expectedBlock !== t.log ||
          next.op.position.x !== t.root.x ||
          next.op.position.z !== t.root.z)
      )
        return choose(collect, "原木の回収");
      if (next) {
        if (commit && t === saved) {
          memory.trunk = t;
          memory.interruptedTree = undefined;
        }
        return choose(next, "備蓄の材料");
      }
    }
    if (commit) {
      if (t === saved) memory.interruptedTree = undefined;
      else memory.trunk = undefined;
    }
  }
  // Revisit only while passing within reach. The last log, any scaffold
  // and urgent needs have priority; never wait for a leaf to drop a seed.
  if (
    s.stumps?.length &&
    !pauseHarvest &&
    !weakened &&
    !threatened &&
    !s.replant &&
    !s.locks.includes("place")
  ) {
    for (const stump of s.stumps) {
      const { sapling, root } = stump;
      if (!canPlant(s, w, c, stump)) continue;
      if (free[sapling]) {
        // A failed pickup is on cooldown. If we need to step aside
        // anyway, prefer the side where the last log landed.
        const landed =
          t && key(root) === key(t.root) && t.dimension === c.dimension
            ? v.perception.nearbyDroppedItems?.entities.find(
                (e) =>
                  e.droppedItem?.name === t.log &&
                  e.position.dimension === c.dimension &&
                  range(e.position, offset(root, 0.5, 0, 0.5)) <= 2 &&
                  !risk(e.position),
              )
            : undefined;
        const plant = plantStep(s, w, c, stump, landed?.position);
        if (eligible(plant)) return choose({ ...plant, stump }, "植え直し");
      } else if (!stump.collected && canReceive(carriedSlots, sapling)) {
        const seed = drop(
          [sapling],
          true,
          (e) => range(root, e.position) <= 4 && !risk(e.position),
        );
        if (eligible(seed)) return choose({ ...seed, stump }, "苗木の回収");
      }
    }
  }
}

export function timberRoute(
  {
    front,
    eligible,
    choose,
    restricted,
    c,
    w,
    s,
    commit,
    now,
    checks,
  }: SupplyContext,
  {
    drop,
    fallenLogs,
    returnFromCoast,
    memory,
  }: {
    drop: FindDrop;
    fallenLogs: string[];
    returnFromCoast: (home: Point) => Action | undefined;
    memory: Pick<SupplyMemory, "deferTree" | "timberTrip">;
  },
): (journey: NonNullable<SupplyMemory["timberTrip"]>) => Action | undefined {
  const timberReturn = (journey: NonNullable<SupplyMemory["timberTrip"]>) => {
    const home =
      journey.surfaceFuel || journey.fieldTimber
        ? journey.home
        : (front?.work ?? journey.home);
    const pickup = drop(
      journey.repairWood ? [journey.repairWood.log] : fallenLogs,
      true,
    );
    if (eligible(pickup)) return choose(pickup, "原木の回収");

    const reject = (p: Point) => restricted(p);
    const returnStep = (p: Point, phase: string, radius: number): Action => ({
      ...move(p, phase, radius),
      timberReturn: journey.target,
      ...(journey.fieldTimber ? { fieldTimber: true as const } : {}),
      ...(journey.surfaceFuel ? { surfaceFuel: true as const } : {}),
    });
    const leg =
      range(c.position, home) <= 24 && !reject(home)
        ? home
        : shelterLeg(w, c.position, home, reject);
    if (leg) {
      const back = returnStep(leg, "原木の調達から拠点へ戻る", 2);
      if (eligible(back)) return choose(back, "資材の調達");
    }
    const coast = returnFromCoast(home);
    if (coast) return { ...coast, timberReturn: journey.target };
    const shorter = closerLeg(w, c.position, home, reject);
    if (shorter) {
      const approach = returnStep(
        shorter,
        "原木の調達後に通行可能な足場から帰宅",
        1,
      );
      if (eligible(approach))
        return choose(approach, "資材の調達", "帰路の再選択");
    }
    // The short surface search cannot see every detour. Let ordinary
    // navigation try the destination, respecting its failure cooldown.
    if (!reject(home) && leg !== home) {
      const direct = returnStep(home, "伐採後の帰路を地形に合わせて開通", 2);
      if (eligible(direct)) return choose(direct, "資材の調達");
    }
    const local =
      journey.fuel || journey.repairWood
        ? undefined
        : fieldPlanks(w, availableStock(s, c, w));
    if (commit) {
      memory.deferTree(c.dimension, journey.target, now);
      memory.timberTrip = undefined;
    }
    if (eligible(local)) return choose(local, "原木の現地利用");
    checks.reject("帰路", "伐採の往復を打ち切り現地で再計画");
  };
  return timberReturn;
}

export function treeSearch(
  {
    front,
    overworld,
    s,
    w,
    c,
    now,
    zones,
    restricted,
    eligible,
    checks,
    commit,
  }: SupplyContext,
  {
    underground,
    fieldTimber,
    needWood,
    surfaceFuel,
    departure,
    timberSearches,
    exp,
    reversesWork,
    workshopBreak,
    fitsBreak,
    dig,
    workEligible,
    memory,
    prospecting,
  }: {
    underground: boolean;
    fieldTimber: boolean;
    needWood: boolean;
    surfaceFuel: boolean;
    departure: () => Action | undefined;
    timberSearches: Map<string, Action | undefined>;
    exp: RoomState["experience"];
    reversesWork: (p: Point) => boolean | undefined;
    workshopBreak: boolean | "" | undefined;
    fitsBreak: (p: Point, home: Point) => boolean;
    dig: PlanDig;
    workEligible: Eligible;
    memory: Pick<SupplyMemory, "timberTrip" | "failedTimber">;
    prospecting: Prospect;
  },
): (
  spare?: boolean,
  stalledSurface?: boolean,
  log?: string,
) => Action | undefined {
  const tree = (spare = false, stalledSurface = false, log?: string) => {
    // A missed return also sets homebound above ground. Allow the
    // workshop fallback and its outbound legs, never a new mine detour.
    const surfaceTrip =
      (!front &&
        prospecting.returningToBase &&
        (stalledSurface || !!memory.timberTrip)) ||
      // The 8-block depth heuristic also covers valleys. Continue a
      // confirmed outbound leg in the open, never start a mine detour.
      (underground &&
        memory.timberTrip?.surfaceDeparture &&
        (!front || c.position.y > front.work.y + 5) &&
        !prospecting.undergroundWork &&
        !prospecting.returningToBase);
    if (
      (underground && !needWood && !surfaceTrip && !fieldTimber) ||
      memory.timberTrip?.returning
    )
      return;
    // An empty oak search says nothing about timber usable for tools.
    const search = log ?? (spare ? "spare" : "any");
    if (timberSearches.has(search)) return timberSearches.get(search);
    const home = overworld ? surfaceBase(s) : undefined;
    const phase = "生活用の原木を採取";
    let skipped = 0;
    const repeated = exp?.supply;
    // The bank may lie in a valley below the home. Keep its timber
    // separate from deliveries to the underground workshop.
    const purpose = (step: Action | undefined): Action | undefined =>
      fieldTimber && step?.timber
        ? { ...step, fieldTimber: true }
        : surfaceFuel && step?.timber
          ? { ...step, surfaceFuel: true }
          : step;
    const step = timberStep(
      w,
      c,
      phase,
      (p, name) => {
        if (log && log !== name) return false;
        if (
          exp &&
          home &&
          range(p, c.position) > 5 &&
          beyondBank(exp, home, p, now, (q) => w.block(q))
        ) {
          skipped++;
          return false;
        }
        if (
          offLimits(p, zones) ||
          restricted(p) ||
          // While looking for food, avoid starting a trip that retreat()
          // would immediately reverse on arrival. Local timber stays usable.
          reversesWork(p) ||
          (memory.failedTimber.get(c.dimension + ":" + key(p)) ?? 0) > now ||
          (spare && home && range(p, home) > 32) ||
          (workshopBreak &&
            !memory.timberTrip &&
            !needWood &&
            home &&
            !fitsBreak(p, home)) ||
          !eligible(purpose(dig(p, name, phase)))
        )
          return false;
        if (
          memory.timberTrip &&
          range(p, memory.timberTrip.home) > memory.timberTrip.limit
        )
          return false;
        return true;
      },
      home,
      [],
      (detail, blocked, bank) => {
        checks.add("原木", detail, blocked);
        if (bank && exp && commit) rememberBank(exp, bank, now);
      },
      // Check the actual waypoint before committing to a tree. This
      // lets timberStep try another tree if only the detour is too far.
      (p) => {
        if (reversesWork(offset(p, 0.5, 0, 0.5))) return false;
        if (!repeated) return true;
        const goal = address("timber", p);
        const until =
          repeated.hold === goal
            ? repeated.until
            : repeated.previous?.find((h) => h.key === goal)?.until;
        return (
          !until ||
          until <= now ||
          checks.reject("原木", "資材を得ずに往復した中継点を見送り", until)
        );
      },
      departure,
      (a) =>
        !!a.harvest &&
        !!a.openingLog &&
        a.op?.kind === "dig" &&
        !offLimits(a.op.position, zones) &&
        !restricted(a.op.position) &&
        !protectedHarvest(s, w, a.harvest, a.op.position) &&
        !protectedHarvest(s, w, a.harvest, a.openingLog) &&
        eligible(purpose(a)),
      s.mode === "auto" && !s.locks.includes("use")
        ? (position) =>
            allowed(
              { kind: "use", target: { kind: "block", position } },
              s,
              c.dimension,
            )
        : undefined,
    );
    if (skipped)
      checks.add(
        "原木",
        "対岸未確認の経路を一時回避 ・ " + String(skipped) + " 本",
      );
    const candidate = purpose(step);
    const timber = workEligible(candidate) ? candidate : undefined;
    timberSearches.set(search, timber);
    if (!timber) {
      checks.reject("原木", "採取条件を通る木なし");
      if (commit && memory.timberTrip) memory.timberTrip.returning = true;
    }
    return timber;
  };
  return tree;
}

export function gatherFuel(
  { eligible, choose, s, now, c, restricted, checks, commit }: SupplyContext,
  {
    bedTimber,
    needsRelayFuel,
    drop,
    fallenLogs,
    tree,
    upkeep,
    total,
    free,
    wood,
    timberReturn,
    pause,
    memory,
  }: {
    bedTimber: boolean;
    needsRelayFuel: boolean;
    drop: FindDrop;
    fallenLogs: string[];
    tree: FindTree;
    upkeep: boolean;
    total: TotalStock;
    free: Context["stock"];
    wood: string[];
    timberReturn: (
      journey: NonNullable<SupplyMemory["timberTrip"]>,
    ) => Action | undefined;
    pause: (reason: string, delay?: number) => undefined;
    memory: Pick<SupplyMemory, "timberTrip" | "deferTree">;
  },
): Action | null | undefined {
  // A furnace can fall outside the 32-block observation radius en route.
  // Retain the purpose, never a permission to fell a particular tree.
  // Actionable sowing and seed retrieval were considered above. A plot
  // still waiting for seeds or a retry must not cancel a timber leg that
  // could be started again immediately under the very same conditions.
  if (bedTimber) {
    const pickup = drop(fallenLogs, true);
    const step = eligible(pickup) ? pickup : tree();
    if (step)
      return choose(
        { ...step, bedding: true },
        "寝床の確保",
        "板材のため原木を調達",
      );
  }
  const tripFuel = memory.timberTrip;
  if (
    tripFuel &&
    !tripFuel.returning &&
    !tripFuel.spareUntil &&
    !tripFuel.fuel
  ) {
    // A hoe trip starts while a remote furnace is pending. The same
    // furnace is not a reason to turn back at the first waypoint.
    const ready =
      upkeep &&
      (!s.smelting || tripFuel.fieldTimber) &&
      !s.locks.includes("move_to") &&
      !s.locks.includes("dig") &&
      now < tripFuel.until &&
      tripFuel.legs < 14;
    const repair = tripFuel.repairWood;
    const needsLog = repair
      ? !total(repair.log) &&
        !free[repair.item] &&
        !s.locks.includes("place") &&
        s.repairs.some(
          (r) =>
            r.dimension === c.dimension &&
            r.item === repair.item &&
            !restricted(r.position),
        )
      : !wood.length && (!tripFuel.relayFuel || needsRelayFuel);
    if (ready && needsLog) {
      const pickup = drop(repair ? [repair.log] : fallenLogs, true);
      if (eligible(pickup)) return choose(pickup, "原木の回収");
      const leg = tree(false, false, repair?.log);
      if (leg) {
        checks.add("原木", "安全な中継から採木を継続");
        return choose(leg, "採取前の調達を継続");
      }
    }
    if (commit && needsLog) memory.deferTree(c.dimension, tripFuel.target, now);
    if (tripFuel.interruptedReturn && needsLog) {
      if (commit) memory.timberTrip = undefined;
      checks.reject("原木", "退避後の採木候補なし・帰路を固定せず再計画");
      return;
    }
    if (commit) tripFuel.returning = true;
    checks.reject("原木", "往路の条件が変化したため採取を中断");
    if (range(c.position, tripFuel.home) > 12) {
      const back = timberReturn(tripFuel);
      if (back) return back;
    }
  }
  if (tripFuel?.spareUntil && !tripFuel.returning) {
    const until = tripFuel.spareUntil;
    if (
      upkeep &&
      now < until &&
      !s.locks.includes("dig") &&
      !s.locks.includes("move_to") &&
      (free.stick ?? 0) < 4 &&
      !wood.length &&
      !s.smelting
    ) {
      const pickup = drop(fallenLogs, true);
      if (eligible(pickup)) return choose(pickup, "予備の道具の材料回収");
      const leg = tree(true);
      if (leg?.timber && !leg.timberWater?.length)
        return choose(
          { ...leg, spareUntil: until, alternativeDimension: c.dimension },
          "予備の道具の材料調達",
        );
    }
    tripFuel.returning = true;
    {
      pause("材料調達を切り上げて帰路を再確認");
      return null;
    }
  }
  if (tripFuel?.fuel && !tripFuel.returning) {
    const { units } = tripFuel.fuel;
    const needed = s.repairs.some(
      (r) =>
        r.dimension === c.dimension &&
        ["glass", "stone", "smooth_stone", "stone_bricks"].includes(r.item) &&
        !free[r.item],
    );
    if (
      !upkeep ||
      !needed ||
      now >= tripFuel.fuel.until ||
      s.smelting ||
      s.locks.some((lock) =>
        ["dig", "place", "open_window", "move_to"].includes(lock),
      ) ||
      Object.keys(free).some(
        (k) =>
          free[k] &&
          (k.endsWith("_log") ||
            (k.endsWith("_planks") && (free[k] ?? 0) >= units) ||
            k === "charcoal" ||
            k === "coal"),
      )
    ) {
      tripFuel.returning = true;
    } else {
      const pick = drop(fallenLogs, true);
      if (eligible(pick)) return choose(pick, "拠点の修繕", "焼成燃料の回収");
      const leg = tree();
      if (leg) {
        checks.add("修繕", "焼成燃料の調達を継続", false, tripFuel.fuel.until);
        return choose(
          { ...leg, kilnFuel: tripFuel.fuel.units },
          "拠点の修繕",
          "焼成燃料の調達",
        );
      }
    }
  }
}
