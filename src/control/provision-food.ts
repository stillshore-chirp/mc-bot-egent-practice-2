import { recoveryHealth } from "../minecraft/food.js";
import { canReceive } from "../minecraft/pickup-space.js";
import type { BodyItemStack } from "../minecraft/player-body-observation.js";
import { key, type Point } from "../minecraft/survey.js";
import { gardenLost, hoes, sowFromBank, type Garden } from "./garden.js";
import { offset, reservedSite } from "./homestead.js";
import { type RoomState } from "./model.js";
import {
  allowed,
  approach,
  availableStock,
  move,
  offLimits,
  supportTable,
  type Context,
  type Step,
  type World,
} from "./planning.js";
import { shelterLeg, surfaceRoutes } from "./prospect.js";
import type { Action } from "./provision-action.js";
import type {
  Eligible,
  FindDrop,
  FindMaterial,
  PlanDig,
  SupplyMemory,
  TotalStock,
  Withdraw,
} from "./provision-context.js";
import { type SupplyContext } from "./provision-context.js";
import { food } from "./provision-needs.js";
import { range } from "./provision-policy.js";
import type { leavingContestedLoss } from "./recovery.js";
import { surfaceBase } from "./relay.js";
import { workshopAccess } from "./workshop-access.js";

export function wheatSearch({
  s,
  c,
  w,
  restricted,
  eligible,
}: SupplyContext): (free: Context["stock"]) => Action | undefined {
  const replantWheat = (free: Context["stock"]) => {
    const replant = s.replant;
    if (replant?.dimension === c.dimension) {
      const p = replant.position;
      const cell = w.block(p),
        soil = w.block({ ...p, y: p.y - 1 });
      if ((cell && cell !== "air") || (soil && soil !== "farmland")) {
        s.replant = s.seedPlot;
        delete s.seedPlot;
      } else if (
        cell === "air" &&
        soil === "farmland" &&
        free.wheat_seeds &&
        !restricted(p)
      ) {
        const phase = "収穫した小麦を植え直す";
        const plant = {
          phase,
          op: { kind: "place", position: p, item: "wheat_seeds", face: "up" },
          expectedBlock: "air",
        } as const;
        // Check the interaction even when the first action will be a walk.
        // Leaving the field must not bypass a failed sow or a placement lock.
        if (restricted(offset(p, 0, -1)) || !eligible(plant)) return;
        return sowFromBank(w, c, p, plant, restricted, eligible);
      }
    }
  };
  return replantWheat;
}

export function berrySearch(
  { s, w, restricted, threatened, risk, c, eligible }: SupplyContext,
  {
    needMeal,
    breakingOff,
    weakened,
  }: {
    needMeal: boolean;
    breakingOff: ReturnType<typeof leavingContestedLoss>;
    weakened: boolean;
  },
): () => Action | undefined {
  // A workshop return cannot restore health without food. Check nearby
  // food before starting another trip, even without a remembered field.
  const gatherBerries = () => {
    if (s.locks.includes("use")) return;
    for (const bush of w.ripeBerries?.() ?? []) {
      if (
        restricted(bush) ||
        (needMeal && (breakingOff || threatened)) ||
        (weakened && risk(bush))
      )
        continue;
      const use = {
        kind: "use",
        target: { kind: "block", position: bush },
      } as const;
      const phase = "熟した実を摘む";
      const step = {
        ...approach(c, bush, use, phase),
        expectedBlock: "sweet_berry_bush",
      };
      if (eligible({ op: use, phase }) && eligible(step)) return step;
    }
  };
  return gatherBerries;
}

// Camp stock is separate from ordinary storage. Only use remembered
// supplies. A fruitless field visit can justify returning to the relay.
export function storedMeal(
  { s, w, c, v, stores, restricted, eligible, front }: SupplyContext,
  kind: "ordinary" | "reserve",
  reach: "nearby" | "return" = "nearby",
): Action | undefined {
  const reserve = kind === "reserve",
    returning = reach === "return";
  if (s.locks.includes("open_window")) return;
  // The player can leave irrigation water for a known meal. Recheck
  // footing at the box before fetching the emergency portion.
  if (reserve && v.self.inWater && !returning) return;
  const items = reserve ? ["rotten_flesh"] : food;
  const count = reserve ? 1 : 4;
  for (const site of returning ? [front] : [s.relay, s.forest]) {
    if (
      site?.dimension !== c.dimension ||
      w.block(site.chest) !== "chest" ||
      restricted(site.chest)
    )
      continue;
    const stock = stores.cacheAt(site.chest, c.dimension);
    for (const item of items) {
      if (!stock?.[item] || !canReceive(v.self.inventory, item)) continue;
      const take = stores.takeAtCamp(s, w, c, site.chest, item, count);
      if (!take) continue;
      // A short approach can end on a furnace beside a stack. The
      // upper chest then hides the lower one even one block up.
      // Approach the landing we used to access this relay instead.
      if (
        site === front &&
        (returning ||
          (take.op?.kind === "open_window" &&
            (Math.floor(c.position.y) > front.work.y ||
              Math.floor(c.position.y) < front.work.y - 1)))
      ) {
        const { op, phase } = move(
          front.work,
          "前線の食料を受け取れる作業位置に戻る",
          0.45,
        );
        if (op?.kind !== "move_to") continue;
        const approach = { ...take, op, phase };
        if (eligible(approach)) return approach;
      } else if (
        !returning &&
        take.op?.kind === "open_window" &&
        eligible(take)
      )
        return take;
    }
  }
  if (!returning && reserve && canReceive(v.self.inventory, "rotten_flesh")) {
    const take = stores.fetch(c, items, count);
    if (take?.op?.kind === "open_window" && eligible(take)) return take;
  }
}

// A remembered portion only justifies a trip. The window observation
// replaces that memory, even if the box has since been emptied.
export function fieldReserve(
  { c, v, stores, w, eligible, risk }: SupplyContext,
  allowDistant: boolean,
): Action | undefined {
  if (!canReceive(v.self.inventory, "rotten_flesh")) return;
  const meal = stores.fetch(c, ["rotten_flesh"], 1);
  if (
    eligible(meal) &&
    (allowDistant || range(c.position, meal.storage.position) <= 24) &&
    !risk(meal.storage.position) &&
    w.safeApproach?.(meal.storage.position, "supply") === true
  )
    return meal;
}

export function nearbyFood(
  { threatened, front, s, c, risk, v, eligible, choose }: SupplyContext,
  {
    needMeal,
    breakingOff,
    drop,
    gatherBerries,
  }: {
    needMeal: boolean;
    breakingOff: ReturnType<typeof leavingContestedLoss>;
    drop: FindDrop;
    gatherBerries: () => Action | undefined;
  },
): Action | undefined {
  if (
    needMeal &&
    !breakingOff &&
    !threatened &&
    !front &&
    allowed({ kind: "consume" }, s, c.dimension)
  ) {
    const ready = drop(
      food,
      false,
      (d) =>
        !risk(d.position) &&
        !!d.droppedItem &&
        canReceive(v.self.inventory, d.droppedItem.name),
    );
    if (eligible(ready))
      return choose(ready, "食料の補充", "回復用の食料を回収");
    if (canReceive(v.self.inventory, "sweet_berries")) {
      const berries = gatherBerries();
      if (berries) return choose(berries, "食料の補充", "回復用の実を採取");
    }
  }
}

// Pack for the first loaf (three plants and one spare) only when a
// food trip is already due. A stale memory never justifies a seed trip.
function departureSeeds(
  {
    s,
    w,
    c,
    v,
    stores,
    front,
    threatened,
    restricted,
    eligible,
  }: SupplyContext,
  bag: Context["stock"],
) {
  const held = bag.wheat_seeds ?? 0;
  const count = 4 - (bag.wheat ?? 0) - held;
  const item = "wheat_seeds";
  if (
    !front ||
    threatened ||
    count <= 0 ||
    s.replant ||
    s.locks.includes("open_window") ||
    s.locks.includes("use") ||
    !hoes.some((h) => bag[h]) ||
    !canReceive(v.self.inventory, item, count)
  )
    return;
  const local = stores.fetch(c, [item], count);
  const camp =
    !restricted(front.chest) && w.block(front.chest) === "chest"
      ? stores.takeAtCamp(s, w, c, front.chest, item, count)
      : undefined;
  for (const trip of [local, camp]) {
    if (trip?.op?.kind !== "open_window" || !eligible(trip)) continue;
    const stock =
      stores.cacheAt(trip.storage.position, c.dimension)?.[item] ?? 0;
    if (stock > 0 && stock + held >= 2 && trip.take) {
      trip.take.count = Math.min(count, stock);
      return trip;
    }
  }
}

export function recoveryCrops(
  context: SupplyContext,
  {
    recoveryField,
    mealInReach,
    needMeal,
    breakingOff,
    growing,
    replantWheat,
    drop,
    packedForFood,
    feedCrop,
    forage,
    recoveryBase,
    outsideRecovery,
    fieldCheck,
    interruptedLeg,
  }: {
    recoveryField: Point | undefined;
    mealInReach: boolean;
    needMeal: boolean;
    breakingOff: ReturnType<typeof leavingContestedLoss>;
    growing: RoomState["jobs"];
    replantWheat: (free: Context["stock"]) => Action | undefined;
    drop: FindDrop;
    packedForFood: boolean;
    feedCrop: (plot: Point) => Step | undefined;
    forage: boolean;
    recoveryBase: Point | undefined;
    outsideRecovery: (p: Point) => boolean | undefined;
    fieldCheck: number;
    interruptedLeg: { plant: Point; via: Point } | undefined;
  },
): Action | undefined {
  const {
    front,
    threatened,
    s,
    c,
    w,
    choose,
    eligible,
    zones,
    restricted,
    risk,
    now,
    stores,
  } = context;
  if (
    (recoveryField || (needMeal && !front && !threatened)) &&
    !breakingOff &&
    !growing.length
  ) {
    const bag = availableStock(s, c, w);
    const sow = replantWheat(bag);
    if (sow) return choose(sow, "畑を維持");
    const fallen = drop(["wheat", "wheat_seeds", "hay_block"], true);
    if (eligible(fallen))
      return choose(fallen, "食料の補充", "足元の収穫物を回収");
    if ((bag.wheat ?? 0) >= 3 || bag.hay_block) {
      const item = (bag.wheat ?? 0) >= 3 ? "bread" : "wheat";
      const recipe = w.recipe(item, bag);
      if (recipe && !recipe.missing) {
        const craft: Step = {
          phase: "食料の補充・" + item,
          op: { kind: "craft", item, count: recipe.count },
        };
        const task =
          (recipe.table
            ? supportTable({ ...c, stock: bag }, w, zones)
            : undefined) ?? craft;
        if (eligible(craft) && eligible(task))
          return choose(task, "食料の補充", "手持ちの材料を加工");
      }
    } else if (
      !packedForFood &&
      (!s.replant || (!bag.wheat_seeds && !s.seedPlot))
    ) {
      const immature: Point[] = [];
      for (const p of w.foodCrops?.() ?? []) {
        const soil = offset(p, 0, -1);
        if (
          restricted(p) ||
          restricted(soil) ||
          (!recoveryField && risk(p)) ||
          w.block(p) !== "wheat" ||
          w.block(soil) !== "farmland"
        )
          continue;
        const age = w.cropAge?.(p);
        if (age !== 7) {
          if ((age ?? 7) < 7) immature.push(p);
          continue;
        }
        const op = { kind: "dig", position: p } as const;
        const phase = "食料用に成熟した小麦を収穫";
        const harvest = {
          ...approach(c, p, op, phase),
          expectedBlock: "wheat",
        };
        if (eligible({ phase, op }) && eligible(harvest))
          return choose(harvest, "食料の補充", "成熟した小麦");
      }
      // A return trip can preempt ordinary farming. Check every ripe
      // plant first, then use local supplies before leaving the field.
      if (
        !s.replant &&
        !s.locks.includes("dig") &&
        !s.locks.includes("place")
      ) {
        for (const p of immature) {
          const boost = feedCrop(p);
          if (eligible(boost))
            return choose(boost, "食料の補充", "小麦を育てる");
        }
      }
      // Surface-only waypoints cannot lead up a buried staircase. Let
      // navigation find the ascent to the actual field, not its projection.
      if (
        recoveryField &&
        !mealInReach &&
        now >= fieldCheck &&
        recoveryField.y - c.position.y >= 8 &&
        (!interruptedLeg ||
          key(interruptedLeg.plant) !== key(offset(recoveryField))) &&
        !restricted(recoveryField)
      ) {
        const plant = offset(recoveryField);
        const visit = {
          ...move(plant, "地下から食料のある畑へ戻る", 2),
          visitField: true,
        };
        if (!restricted(plant) && eligible(visit)) {
          const seed = departureSeeds(context, bag);
          if (seed) return choose(seed, "食料の補充", "出発前に畑の種を補充");
          return choose(visit, "食料の補充", "畑へ復帰");
        }
      }
    }
  }
  // Without a known food source, check an uninspected box on the
  // way home before spending a turn on lighting or repairs.
  if (
    needMeal &&
    !forage &&
    !front &&
    !threatened &&
    !breakingOff &&
    recoveryBase &&
    !outsideRecovery(c.position) &&
    !s.locks.includes("open_window")
  ) {
    const box = stores.inspect(c);
    if (eligible(box) && !outsideRecovery(box.storage.position))
      return choose(box, "食料の補充", "拠点内の未確認の収納を調べる");
  }
}

export function firstFieldSearch(
  {
    overworld,
    front,
    s,
    threatened,
    indoors,
    v,
    w,
    c,
    restricted,
    risk,
    eligible,
    checks,
  }: SupplyContext,
  {
    planting,
    growing,
    miningJob,
    breakingOff,
    tight,
    free,
    drop,
    memory,
    garden,
  }: {
    planting: (step: Step) => boolean;
    growing: RoomState["jobs"];
    miningJob: RoomState["jobs"][number] | undefined;
    breakingOff: ReturnType<typeof leavingContestedLoss>;
    tight: boolean;
    free: Context["stock"];
    drop: FindDrop;
    memory: Pick<SupplyMemory, "timberTrip">;
    garden: Garden;
  },
) {
  return (prepareHoe?: () => Step | undefined): Action | undefined => {
    if (prepareHoe) {
      // Only a confirmed washout can replace a remembered field.
      // Leave established crops and larger seed stocks to local recovery.
      const plan = s.garden;
      if (
        plan?.dimension !== c.dimension ||
        !(
          plan.starting ||
          (c.food < 18 &&
            (free.wheat_seeds ?? 0) < 2 &&
            (range(c.position, plan.anchor) <= 32 || garden.atCandidate(c)) &&
            gardenLost(w, plan) &&
            !w.foodCrops?.().length)
        )
      )
        return;
    }
    if (
      overworld &&
      (prepareHoe || (!front && !s.smelting)) &&
      !s.replant &&
      !growing.length &&
      !memory.timberTrip &&
      !miningJob &&
      !threatened &&
      !breakingOff &&
      !indoors &&
      !v.self.inWater &&
      !v.self.onFire &&
      !v.self.inLava &&
      !tight &&
      !food.some((item) => (prepareHoe ? c.stock[item] : free[item])) &&
      !free.hay_block &&
      (free.wheat ?? 0) < 3
    ) {
      const home = surfaceBase(s);
      if (home) {
        return garden.start(
          s,
          w,
          c,
          v,
          free,
          home,
          (p) =>
            restricted(p) ||
            risk(p) ||
            (!!prepareHoe && w.safeApproach?.(offset(p), "supply") === false),
          prepareHoe ? planting : eligible,
          drop(["wheat_seeds"], false, (d) => !risk(d.position)),
          prepareHoe
            ? {
                prepareHoe,
                reject: (reason) => checks.reject("畑の再建", reason),
              }
            : undefined,
        );
      }
    }
  };
}

export function fieldMaintenance(
  {
    s,
    c,
    front,
    threatened,
    indoors,
    w,
    risk,
    choose,
    eligible,
  }: SupplyContext,
  {
    upkeep,
    growing,
    underground,
    miningJob,
    weakened,
    breakingOff,
    drop,
    carriedSlots,
    workEligible,
    tight,
    free,
    memory,
  }: {
    upkeep: boolean;
    growing: RoomState["jobs"];
    underground: boolean;
    miningJob: RoomState["jobs"][number] | undefined;
    weakened: boolean;
    breakingOff: ReturnType<typeof leavingContestedLoss>;
    drop: FindDrop;
    carriedSlots: BodyItemStack[];
    workEligible: Eligible;
    tight: boolean;
    free: Context["stock"];
    memory: Pick<SupplyMemory, "timberTrip">;
  },
): () => Action | undefined {
  // A full pantry does not remove the value of a ripe crop. Use only
  // an already tended plot, after urgent work and before either idle exit.
  const tendField = () => {
    const garden = s.garden;
    if (
      !upkeep ||
      garden?.dimension !== c.dimension ||
      growing.length ||
      s.replant ||
      s.smelting ||
      memory.timberTrip ||
      front ||
      underground ||
      miningJob ||
      threatened ||
      weakened ||
      indoors ||
      breakingOff
    )
      return;
    const availablePlot = (soil: Point) =>
      !reservedSite(s, c.dimension, soil) &&
      !reservedSite(s, c.dimension, offset(soil)) &&
      w.block(soil) === "farmland";
    // The last seed may already be back in the ground while the drops
    // are still beside the new plant.
    const pickup = drop(
      ["wheat", "wheat_seeds"],
      true,
      (d) =>
        !!d.droppedItem &&
        canReceive(carriedSlots, d.droppedItem.name) &&
        !risk(d.position) &&
        garden.plots.some(
          (soil) => range(d.position, offset(soil)) <= 2 && availablePlot(soil),
        ),
    );
    if (workEligible(pickup))
      return choose(pickup, "農地の維持", "収穫物を回収");
    if (
      tight ||
      !free.wheat_seeds ||
      !canReceive(carriedSlots, "wheat") ||
      s.locks.includes("dig") ||
      s.locks.includes("place") ||
      s.locks.includes("move_to")
    )
      return;
    for (const soil of [...garden.plots].sort(
      (a, b) => range(c.position, a) - range(c.position, b),
    )) {
      const p = offset(soil);
      if (
        range(c.position, p) > 64 ||
        !availablePlot(soil) ||
        w.block(p) !== "wheat" ||
        w.cropAge?.(p) !== 7
      )
        continue;
      const op = { kind: "dig" as const, position: p };
      const phase = "手入れした畑の成熟小麦を収穫";
      if (!eligible({ phase, op })) continue;
      const harvest: Step = {
        ...approach(c, p, op, phase),
        expectedBlock: "wheat",
      };
      if (workEligible(harvest)) {
        const exit =
          harvest.op?.kind === "move_to" && workshopAccess(s, w, c, harvest.op);
        if (exit)
          return workEligible(exit) ? choose(exit, "農地の維持") : undefined;
        return choose(harvest, "農地の維持", "収穫と植え直し");
      }
    }
  };
  return tendField;
}

// A switchback can start by moving away from the field. Accept that
// detour only when the observed floor connects all the way to the plot.
// Rebuild the short leg on arrival rather than remembering a clear route.
function fieldClimb(
  w: World,
  from: Point,
  plant: Point,
  restricted: (p: Point) => boolean,
) {
  // Allow two legs of lateral detour without surveying unrelated caves.
  const legSteps = 18;
  const distance = range(from, plant);
  const prev = new Map<string, Point>();
  let edge: Point | undefined;
  let nearest = 4;
  const reaches = surfaceRoutes(
    w,
    from,
    (p) =>
      restricted(p) ||
      range(from, p) + range(p, plant) > distance + 2 * legSteps,
    96,
    (p, parent) => {
      prev.set(key(p), parent);
      // A washout can isolate the remembered tile while the bank is
      // still accessible. Keep the closest connected observation point.
      // Allow a raised bank, but not the floor of a tunnel far below.
      if (Math.abs(p.y - plant.y) > 2) return;
      const gap = range(p, plant);
      if (gap <= nearest && !w.block(p)?.endsWith("_door")) {
        edge = p;
        nearest = gap;
      }
    },
    (name) =>
      name.endsWith("_stairs") ||
      name === "farmland" ||
      name === "tuff" ||
      name === "deepslate",
  );
  const end = reaches(plant) ? plant : edge;
  if (!end) return;
  const path: Point[] = [];
  let q = prev.get(key(end));
  while (q) {
    path.push(q);
    q = prev.get(key(q));
  }
  // The start is last. Skip the first five steps so a short approach
  // cannot count as another arrival within the movement tolerance.
  return path
    .slice(-legSteps - 1, -5)
    .find((p) => range(p, from) >= 4 && !w.block(p)?.endsWith("_door"));
}

export function fieldRoute(
  context: SupplyContext,
  {
    detour,
    packedForFood,
    seedDemand,
    recoverSeed,
    hungry,
    provisionMeals,
    growing,
    drop,
    dig,
    fieldMeals,
    materials,
    free,
    feedCrop,
    take,
    total,
    forage,
    deferField,
    fieldCheck,
    interruptedLeg,
  }: {
    detour: Point | undefined;
    packedForFood: boolean;
    seedDemand: boolean | undefined;
    recoverSeed: boolean;
    hungry: boolean;
    provisionMeals: boolean;
    growing: RoomState["jobs"];
    drop: FindDrop;
    dig: PlanDig;
    fieldMeals: boolean;
    materials: FindMaterial;
    free: Context["stock"];
    feedCrop: (plot: Point) => Step | undefined;
    take: Withdraw;
    total: TotalStock;
    forage: boolean;
    deferField: (reason: string, visit?: Action) => void;
    fieldCheck: number;
    interruptedLeg: { plant: Point; via: Point } | undefined;
  },
): Action | "immature" | undefined {
  const {
    v,
    threatened,
    s,
    eligible,
    choose,
    w,
    restricted,
    zones,
    checks,
    now,
    front,
    c,
  } = context;
  if (
    (!packedForFood || seedDemand || recoverSeed) &&
    (hungry || provisionMeals || seedDemand || recoverSeed) &&
    (!s.replant || recoverSeed) &&
    !growing.length
  ) {
    const pickup = drop(["wheat", "hay_block"]);
    if (eligible(pickup)) return choose(pickup, "食料の補充", "収穫物の回収");
    const plots = (w.foodCrops?.() ?? []).filter(
      (p) =>
        !restricted(p) &&
        !offLimits(offset(p, 0, -1), zones) &&
        w.block(p) === "wheat" &&
        w.block({ ...p, y: p.y - 1 }) === "farmland",
    );
    checks.add(
      "食料",
      "接近条件を通過した小麦 " + String(plots.length) + " 株",
      !plots.length,
    );
    if (!plots.length && fieldCheck > now)
      checks.reject("食料", "畑の再訪間隔", fieldCheck);
    for (const p of plots) {
      if (w.cropAge?.(p) !== 7) {
        checks.reject("食料", "成熟を確認できない小麦");
        continue;
      }
      const harvest = dig(
        p,
        "wheat",
        seedDemand
          ? "種を増やすため成熟した小麦を収穫"
          : "食料用に成熟した小麦を収穫",
      );
      if (eligible(harvest))
        return seedDemand
          ? choose(harvest, "農地の拡張", "植え直しと採種")
          : choose(harvest, "食料の補充", "パンの材料");
    }
    // Once no more ripe plants are available, the departure supply
    // takes precedence over waiting to fill the larger reserve.
    if (fieldMeals && !s.replant && !seedDemand) {
      const bread = materials("bread", 1);
      if (eligible(bread) && bread.op?.kind === "craft")
        return choose(bread, "食料の補充", "生育待ちの間に遠征分を加工");
      if (
        front &&
        w.block(front.crafting_table) === "crafting_table" &&
        range(c.position, front.work) > 3 &&
        !restricted(front.work)
      ) {
        const back = move(front.work, "前線の作業台で遠征用のパンを補充", 0.45);
        if (eligible(back))
          return choose(back, "食料の補充", "収穫済みの小麦を前線へ");
      }
      if (eligible(bread))
        return choose(bread, "食料の補充", "生育待ちの間に遠征分を加工");
    }
    const plot = plots.find((p) => (w.cropAge?.(p) ?? 7) < 7);
    if (plot && !s.locks.includes("use")) {
      const boost = free.bone_meal
        ? feedCrop(plot)
        : (take(["bone_meal"], 3) ??
          (total("bone") ? materials("bone_meal", 1) : undefined));
      if (eligible(boost)) return choose(boost, "食料の補充", "小麦を育てる");
    }
    // From the water even adjacent wheat may be obscured.
    // Step onto one visible plant's soil, then let normal sight and age
    // checks decide what to harvest. Never infer yield from the plot list.
    if (
      plot &&
      v.self.inWater &&
      !threatened &&
      !s.locks.includes("move_to") &&
      !s.locks.includes("dig") &&
      !s.locks.includes("place") &&
      s.garden?.dimension === c.dimension
    ) {
      const seen = new Set(plots.map(key));
      const known = s.garden.plots;
      const edge = plots
        .filter(
          (p) =>
            w.cropAge?.(p) !== 7 &&
            p.y === Math.floor(c.position.y) + 1 &&
            range(c.position, p) <= 4 &&
            known.some((q) => key(offset(q)) === key(p)) &&
            known.some(
              (q) =>
                q.y === p.y - 1 &&
                Math.abs(q.x - p.x) + Math.abs(q.z - p.z) === 1 &&
                !seen.has(key(offset(q))) &&
                !restricted(q) &&
                !restricted(offset(q)),
            ) &&
            w.block(offset(p)) === "air" &&
            ![offset(p, 0, -1), p, offset(p)].some(
              (q) => reservedSite(s, c.dimension, q) || restricted(q),
            ) &&
            w.safeApproach?.(p, "supply") !== false,
        )
        .sort((a, b) => range(a, c.position) - range(b, c.position))[0];
      if (edge) {
        const inspect: Action = {
          ...move(edge, "用水から畑に上がり隣の列を確認", 0.55),
          visitField: false,
          walkOnly: true,
        };
        if (eligible(inspect))
          return choose(inspect, "食料の補充", "隣の畝を確認");
      }
    }
    if (plot) return "immature";
    // Remember a plot the companion actually tended. Its current yield
    // and maturity can only be used after observing the plant on site.
    if (
      !plots.length &&
      // A low pantry is a stock target. Let the meal restore health
      // at the workshop before another blind trip to the surface.
      !(
        front &&
        c.health < recoveryHealth &&
        c.food >= 18 &&
        range(c.position, front.work) <= 8
      ) &&
      // Leaving sight of the field is expected on the way back to a
      // crafting table. Count only unreserved ingredients in the bag.
      !(forage && ((free.wheat ?? 0) >= 3 || free.hay_block)) &&
      now >= fieldCheck &&
      !s.locks.includes("dig") &&
      !s.locks.includes("place")
    ) {
      const known = s.jobs.flatMap((j) =>
        j.status === "done" &&
        j.dimension === c.dimension &&
        j.intent.kind === "farm" &&
        j.intent.crop === "wheat"
          ? (j.field?.plots ?? [])
          : [],
      );
      // A fully observed washout cannot replenish a stocked-up player.
      // Retain its location for replanting, hunger and unloaded terrain.
      if (
        s.garden?.dimension === c.dimension &&
        (c.food < 18 || free.wheat_seeds || !gardenLost(w, s.garden))
      )
        known.push(s.garden.anchor);
      if (known.length) deferField("畑までの安全な経路を再確認");
      known.sort((a, b) => range(c.position, a) - range(c.position, b));
      if (detour && s.garden?.dimension === c.dimension) {
        // A remembered row is a viewpoint, not evidence of a meal.
        const rows = s.garden.plots.filter((p) => {
          const plant = offset(p);
          return (
            range(plant, detour) > 2 &&
            range(plant, c.position) <= 24 &&
            w.block(p) === "farmland" &&
            !context.risk(plant) &&
            w.safeApproach?.(plant, "supply") === true
          );
        });
        known.unshift(
          ...rows.sort((a, b) => range(c.position, a) - range(c.position, b)),
        );
      }
      for (const soil of known) {
        const plant = { ...soil, y: soil.y + 1 };
        const d = range(c.position, plant);
        if (
          d < 5 ||
          // A remembered field can outlive the home landmark. When
          // hungry and injured, bound each walk, not the whole return.
          (d > 56 && !forage) ||
          restricted(plant) ||
          offLimits(soil, zones) ||
          offLimits(plant, zones)
        )
          continue;
        const leg = forage && d > 24;
        if (leg) deferField("畑までの安全な中継地点を再確認");
        // Recompute the connected route around an interrupted waypoint.
        // Never convert this short detour into a crop maturity observation.
        const via =
          interruptedLeg && key(interruptedLeg.plant) === key(plant)
            ? interruptedLeg.via
            : undefined;
        const avoid = via
          ? (p: Point) => restricted(p) || range(via, p) <= 2
          : restricted;
        const climb =
          leg && front && plant.y - front.work.y >= 8
            ? fieldClimb(w, c.position, plant, avoid)
            : undefined;
        const dest = leg
          ? (climb ?? shelterLeg(w, c.position, plant, avoid, "supply"))
          : plant;
        if (!dest) continue;
        const visit = {
          ...move(dest, "栽培した畑へ戻って生育を確認", 2),
          visitField: !leg,
          ...(leg ? { fieldDestination: plant } : {}),
        };
        if (eligible(visit)) {
          // The ordinary food trip also needs a way to replant. Waiting
          // for severe injury spends the remaining food on empty walks.
          const seed =
            (forage ||
              (c.food < 18 &&
                !food.some((name) => c.stock[name]) &&
                (free.wheat ?? 0) < 3 &&
                !free.hay_block)) &&
            departureSeeds(context, free);
          if (seed) return choose(seed, "食料の補充", "出発前に畑の種を補充");
          return choose(visit, "食料の補充", "畑の確認");
        }
        deferField("畑への移動を再試行するまで待機", visit);
      }
    }
  }
}
