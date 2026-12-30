import { cell } from "./gallery.js";
import { type Point } from "../minecraft/survey.js";
import { offset, reservedByJob, reservedSite } from "./homestead.js";
import {
  consumedGoal,
  furnaceInputs,
  move,
  placeStation,
  supportTable,
  type Context,
  type Step,
} from "./planning.js";
import type { Action } from "./provision-action.js";
import type {
  FindDrop,
  FindMaterial,
  FindTree,
  FurnaceCapacity,
  PlanDig,
  SupplyMemory,
  TotalStock,
  Withdraw,
} from "./provision-context.js";
import { equipPick, type SupplyContext } from "./provision-context.js";
import { food, tool } from "./provision-needs.js";
import { range } from "./provision-policy.js";
import { processingMinimum, surfaceBase } from "./relay.js";
import { heat } from "./smelting.js";

export function recipeSearch(
  {
    s,
    w,
    restricted,
    eligible,
    c,
    now,
    checks,
    v,
    zones,
    overworld,
    front,
    distantBase,
  }: SupplyContext,
  {
    take,
    drop,
    free,
    gatherSand,
    choices,
    total,
    capacity,
    sources,
    naturalStone,
    dig,
    tree,
    wood,
    fallenLogs,
    needMeal,
    outsideRecovery,
    memory,
  }: {
    take: Withdraw;
    drop: FindDrop;
    free: Context["stock"];
    gatherSand: () => Action | undefined;
    choices: Context["stock"];
    total: TotalStock;
    capacity: FurnaceCapacity;
    sources: Point[];
    naturalStone: () => Point | undefined;
    dig: PlanDig;
    tree: FindTree;
    wood: string[];
    fallenLogs: string[];
    needMeal: boolean;
    outsideRecovery: (p: Point) => boolean | undefined;
    memory: Pick<SupplyMemory, "kilnSeen">;
  },
): (
  name: string,
  n: number,
  path?: string[],
  repairItem?: string,
) => Action | undefined {
  let surfaceBenches: Point[] | undefined;
  // Fields beside water may be well below the workshop on a hill.
  const atSurface = (p: Point, base: Point) =>
    p.y > base.y - 8 ||
    (s.garden?.dimension === c.dimension &&
      range(p, s.garden.anchor) < 12 &&
      w.block(s.garden.anchor) === "farmland");
  // Attach only the successful recursion branch to the chosen action.
  // Failed recipe searches cannot leave dependencies on the next candidate.
  const materials = (
    name: string,
    n: number,
    path: string[] = [],
    repairItem?: string,
  ): Action | undefined => {
    const result = resolveMaterial(name, n, path, repairItem);
    if (!result) return;
    return {
      ...result,
      ...(repairItem && result.timber && name.endsWith("_log")
        ? { repairWood: { item: repairItem, log: name } }
        : {}),
      trace: { route: [name, ...(result.trace?.route ?? [])] },
    };
  };
  const resolveMaterial = (
    name: string,
    n: number,
    path: string[] = [],
    repairItem?: string,
  ): Action | undefined => {
    if (path.length >= 6 || path.includes(name)) return;
    const found = take([name], n) ?? drop([name]);
    if (found) return found;
    // Use the same input chain as the construction estimate, including
    // cobblestone -> stone -> smooth stone. Replan after each withdrawal.
    if (["glass", "smooth_stone", "stone"].includes(name)) {
      const ore = furnaceInputs[name];
      if (!ore || s.smelting || s.locks.includes("open_window")) return;
      const furnace = w
        .ironSites?.()
        .find(
          (p) =>
            w.block(p) === "furnace" &&
            !restricted(p) &&
            !reservedByJob(s, c.dimension, p, "kiln") &&
            eligible(heat(c, p)),
        );
      const base = surfaceBase(s);
      if (furnace && base && range(base, furnace) <= 16 && ore === "sand")
        memory.kilnSeen = {
          position: furnace,
          dimension: c.dimension,
          until: now + 180000,
        };
      if (!furnace) {
        const seen = memory.kilnSeen;
        if (
          ore === "sand" &&
          base &&
          seen?.dimension === c.dimension &&
          seen.until > now &&
          range(base, seen.position) <= 16 &&
          range(c.position, seen.position) > 32 &&
          w.block(seen.position) === "furnace" &&
          !restricted(seen.position) &&
          !reservedByJob(s, c.dimension, seen.position, "kiln")
        ) {
          checks.add(
            "修繕",
            "拠点の通常炉は観測圏外・帰着して再確認",
            false,
            seen.until,
          );
          if (!free.sand) return drop(["sand"], true) ?? gatherSand();
          if (!restricted(base))
            return move(base, "採砂を終えて拠点のかまどに戻る", 2.5);
        }
        checks.reject("修繕", "利用できる通常のかまどなし");
        return;
      }
      const count = Math.min(8, n);
      const missing = count - (free[ore] ?? 0);
      if (missing > 0) {
        if (ore === "sand") {
          const sand = take([ore], missing) ?? drop([ore]) ?? gatherSand();
          if (!sand) checks.reject("修繕", "ガラス用の砂を確保できない");
          return sand;
        }
        return materials(ore, missing, [...path, name]);
      }
      const fuels = [
        ...Object.keys(choices).filter((k) => k.endsWith("_planks")),
        "charcoal",
        "coal",
      ];
      const units = (item: string) =>
        item.endsWith("_planks") ? Math.ceil(count / 1.5) : 1;
      const fuel =
        fuels.find((k) => (free[k] ?? 0) >= units(k)) ??
        fuels.find((k) => total(k) >= units(k));
      if (!fuel) {
        checks.reject("修繕", "焼成用の燃料が不足");
        const wood = materials("oak_planks", Math.ceil(count / 1.5), [
          ...path,
          name,
        ]);
        return wood?.timber
          ? { ...wood, kilnFuel: Math.ceil(count / 1.5) }
          : wood;
      }
      const need = units(fuel) - (free[fuel] ?? 0);
      if (need > 0) return take([fuel], need);
      const input = { ore, count, fuel, units: units(fuel) };
      return (
        capacity(input, Math.min(n, free[ore] ?? 0)) ?? heat(c, furnace, input)
      );
    }
    const designated = sources.find(
      (p) =>
        w.block(p) === name ||
        (name === "cobblestone" && w.block(p) === "stone"),
    );
    const source =
      designated ?? (name === "cobblestone" ? naturalStone() : undefined);
    if (source) {
      const block = w.block(source);
      if (block === "stone" || block === "cobblestone") {
        const pick = [
          ...tool("pickaxe"),
          "stone_pickaxe",
          "wooden_pickaxe",
        ].find((t) => free[t]);
        if (!pick) return;
        if (v.self.equipment.hand?.name !== pick)
          return {
            phase: "採石の準備",
            op: equipPick(pick),
          };
      }
      if (block && block !== "wheat")
        return dig(
          source,
          block,
          designated ? "指定範囲で資材を採取" : "露出した自然石を採取",
        );
    }
    // A patch must match the original block. Follow its actual recipe
    // (including bamboo blocks), without turning generic fuel or handles
    // into a request for the registry's default plank species.
    if (repairItem && name.endsWith("_log")) return tree(false, false, name);
    if (!repairItem && name.endsWith("_planks")) {
      const log = wood[0];
      if (log) {
        const item = log.replace(/_log$/u, "_planks");
        const r = w.recipe(item, free);
        if (r?.input[log]) {
          if (!r.missing)
            return {
              phase: "原木を板材に加工",
              op: { kind: "craft", item, count: r.count },
            };
          return take([log], Math.ceil(n / r.count));
        }
      }
      return drop(fallenLogs, true) ?? tree();
    }
    const recipe = w.recipe(name, choices);
    if (!recipe || consumedGoal(recipe.input, path)) return;
    const craft: Step = {
      phase: "必需品を加工・" + name,
      op: { kind: "craft", item: name, count: recipe.count },
    };
    if (!eligible(craft)) return;
    const branch = [...path, name];
    let batches = Math.ceil(n / recipe.count);
    // Pool only the direct inputs of a lighting order. Leave one craft
    // possible when an input still has to be made (e.g. sticks from logs).
    // A torch order is credited only from the resulting inventory change.
    if (name === "torch" && !path.length && batches > 1) {
      for (const [ingredient, qty] of Object.entries(recipe.input))
        batches = Math.min(
          batches,
          Math.max(1, Math.floor(total(ingredient) / qty)),
        );
    }
    for (const [ingredient, qty] of Object.entries(recipe.input)) {
      const missing = qty * batches - (free[ingredient] ?? 0);
      if (missing > 0)
        return materials(
          ingredient,
          missing,
          branch,
          /_(planks|log)$/u.test(ingredient) ? repairItem : undefined,
        );
    }
    if (recipe.table) {
      let table = supportTable({ ...c, stock: free }, w, zones);
      // A carried bench is not a usable bench on crops, paving or water.
      // When the last pick breaks on the surface, prefer local placement,
      // then the closest observed workshop, including one near home. Don't
      // pull a miner away from a closer underground relay for this.
      if (
        name === "iron_pickaxe" &&
        (table?.ask ||
          table?.op?.kind === "move_to" ||
          (table?.op?.kind === "place" && !eligible(table))) &&
        ![...tool("pickaxe"), "stone_pickaxe"].some((item) => free[item]) &&
        overworld &&
        !needMeal &&
        !s.locks.includes("move_to") &&
        distantBase &&
        range(c.position, distantBase) <= 48 &&
        atSurface(c.position, distantBase) &&
        (!front ||
          (c.position.y > front.work.y + 5 &&
            range(c.position, distantBase) <
              range(c.position, front.crafting_table)))
      ) {
        const benches =
          table.op?.kind === "move_to"
            ? [cell(table.op.position)]
            : (surfaceBenches ??= w.craftingTables?.() ?? []);
        for (const bench of benches.toSorted(
          (a, b) => range(a, c.position) - range(b, c.position),
        )) {
          if (
            range(bench, c.position) > 48 ||
            !atSurface(bench, distantBase) ||
            (front &&
              (bench.y <= front.work.y + 5 ||
                range(bench, c.position) >=
                  range(c.position, front.crafting_table))) ||
            restricted(bench) ||
            reservedSite(s, c.dimension, bench) ||
            w.block(bench) !== "crafting_table"
          )
            continue;
          const visit: Action = {
            ...move(bench, "採掘具を補うため既設の作業台へ", 1.5),
            replacePickAtBench: true,
          };
          if (eligible(visit)) return visit;
        }
      }
      // A short food pickup can leave a nearby bench just beyond the
      // local scan. Recheck loaded benches once per decision, before
      // applying the same recovery and movement rules as a local craft.
      if (
        table?.ask &&
        overworld &&
        !front &&
        distantBase &&
        range(c.position, distantBase) <= 16 &&
        !s.locks.includes("move_to")
      ) {
        const bench = (surfaceBenches ??= w.craftingTables?.() ?? []).find(
          (p) =>
            range(p, c.position) <= 16 &&
            range(p, distantBase) <= 16 &&
            !restricted(p) &&
            w.block(p) === "crafting_table",
        );
        if (bench) table = move(bench, "観測した作業台へ", 1.5);
      }
      // A non-food craft outside the recovery area would trigger
      // retreat on the very next decision, before using the table.
      if (
        needMeal &&
        !front &&
        distantBase &&
        table?.op?.kind === "move_to" &&
        outsideRecovery(table.op.position) &&
        branch[0] !== "bread"
      ) {
        checks.add("食料", "回復の帰路と競合する作業台への移動を見送り");
        return;
      }
      if (table?.ask && !free.crafting_table) {
        // Local search has a ten-block limit. When the ingredients are
        // ready, check the workshop before leaving for more timber.
        const base = surfaceBase(s);
        if (
          base &&
          overworld &&
          range(base, c.position) <= 48 &&
          !s.locks.includes("move_to")
        ) {
          for (let x = -5; x <= 5; x++)
            for (let z = -5; z <= 5; z++)
              for (const y of [0, 1, -1, 2, -2]) {
                const p = offset(base, x, y, z);
                if (
                  w.block(p) !== "crafting_table" ||
                  reservedSite(s, c.dimension, p) ||
                  restricted(p)
                )
                  continue;
                const home = move(p, "拠点の作業台で加工するために戻る", 1.5);
                if (eligible(home)) return home;
              }
        }
        return materials("crafting_table", 1, branch);
      }
      if (table) return table;
    }
    if (w.recipe(name, free)?.missing === 0) return craft;
  };
  return materials;
}

export function essentialSupplies(
  { w, eligible, choose, s, restricted, c, zones, front }: SupplyContext,
  {
    needs,
    distantReceipt,
    total,
    sources,
    drop,
    gatherBerries,
    wood,
    choices,
    batchWork,
    free,
    take,
    materials,
    tree,
    cobble,
    stoneSource,
    naturalStone,
    returnForWorkshop,
  }: {
    needs: { items: string[]; count: number }[];
    distantReceipt: boolean;
    total: TotalStock;
    sources: Point[];
    drop: FindDrop;
    gatherBerries: () => Action | undefined;
    wood: string[];
    choices: Context["stock"];
    batchWork: boolean;
    free: Context["stock"];
    take: Withdraw;
    materials: FindMaterial;
    tree: FindTree;
    cobble: number;
    stoneSource: boolean;
    naturalStone: () => Point | undefined;
    returnForWorkshop: () => Action | undefined;
  },
): Action | undefined {
  let missingFurnace = false;
  for (const { items } of needs) {
    let craft: string[] = [];
    if (items === food) {
      if (
        total("wheat") >= 3 ||
        total("hay_block") ||
        sources.some((p) => w.block(p) === "hay_block")
      )
        craft = ["bread"];
      else {
        const wheat = drop(["wheat", "hay_block"]);
        if (eligible(wheat)) return choose(wheat, "食料の補充", "パンの材料");
        const berries = gatherBerries();
        if (berries) return choose(berries, "食料の補充");
      }
    } else if (
      s.smelting &&
      !(distantReceipt && items.includes("iron_sword"))
    ) {
      // An active furnace normally takes precedence. After a distant
      // respawn, recover a basic weapon before retracing the route.
      continue;
    } else if (items[0] === "torch") {
      if (!total("charcoal") && !total("coal")) {
        const log = wood[0];
        const planks = Object.keys(choices).find(
          (k) => k.endsWith("_planks") && total(k) > 0,
        );
        const units = Math.min(batchWork ? 6 : 2, log ? total(log) : 0);
        const a =
          log && !free[log]
            ? take([log], units)
            : planks && !free[planks]
              ? take([planks], 2)
              : !planks && log
                ? materials(log.replace(/_log$/u, "_planks"), 1)
                : !log
                  ? tree()
                  : undefined;
        if (eligible(a)) return choose(a, "照明を補充", "木炭の材料");
        if (
          log &&
          planks &&
          free[log] &&
          free[planks] &&
          (free[log] >= processingMinimum || (free.torch ?? 0) < 8)
        ) {
          const count = Math.min(
            batchWork ? 6 : 2,
            free[log],
            Math.floor(free[planks] * 1.5),
          );
          // Screen the same funded action that we intend to execute.
          // A trip to inspect an empty furnace is not a charcoal delivery.
          const input = {
            ore: log,
            count,
            fuel: planks,
            units: Math.ceil(count / 1.5),
          };
          const usable = (p: Point) =>
            w.block(p) === "furnace" &&
            !restricted(p) &&
            !reservedByJob(s, c.dimension, p, "kiln") &&
            eligible(heat(c, p, input));
          const site = w.ironSites?.().find(usable);
          const fire = site
            ? heat(c, site, input)
            : free.furnace
              ? placeStation(c, w, zones, "furnace", eligible)
              : materials("furnace", 1);
          if (eligible(fire)) return choose(fire, "照明を補充", "木炭の準備");
          // A carried furnace may have no usable site. A confirmed relay
          // can be outside the local scan even while its chunk is loaded.
          const kiln = front?.furnace;
          if (kiln && usable(kiln))
            return choose(
              heat(c, kiln, input),
              "照明を補充",
              "前線で木炭を焼く",
            );
          missingFurnace =
            !site &&
            (!free.furnace ||
              (!!kiln &&
                w.block(kiln) == null &&
                !reservedByJob(s, c.dimension, kiln, "kiln")));
        }
      }
    } else {
      const tier = items.find((i) => i.startsWith("iron_"));
      if (!tier) continue;
      const part = tier.slice(5);
      if (!["pickaxe", "sword", "axe", "shovel", "hoe"].includes(part))
        continue;
      const stone = "stone_" + part,
        wooden = "wooden_" + part;
      // A wooden pick can gather its own upgrade material but cannot
      // harvest iron. Never fetch or craft another copy while upgrading.
      if (free[stone] || (free[wooden] && part !== "pickaxe")) continue;
      const starters = free[wooden] ? [stone] : [stone, wooden];
      const starter = take(starters, 1) ?? drop(starters);
      if (eligible(starter)) return choose(starter, "道具の準備");
      if (cobble || stoneSource || naturalStone()) {
        const recipe = w.recipe(stone, {
          ...choices,
          cobblestone: Math.max(1, total("cobblestone")),
        });
        if (
          recipe &&
          Object.entries(recipe.input).every(
            ([k, n]) =>
              k === "stick" || total(k) >= n || stoneSource || !!naturalStone(),
          )
        ) {
          if (!cobble) choices.cobblestone = 1;
          craft.push(stone);
        }
      }
      if (!free[wooden]) craft.push(wooden);
    }
    for (const name of craft) {
      const a = materials(name, 1);
      if (eligible(a))
        return choose(
          { ...a, phase: "準備・" + name + " / " + a.phase },
          items === food ? "食料の補充" : "必需品の準備",
        );
    }
  }
  // Chained gathering trips can move beyond the furnace and storage
  // searches. A bed is a landmark, never proof that a furnace exists.
  if (missingFurnace && !s.smelting && !s.locks.includes("open_window")) {
    const home = returnForWorkshop();
    if (home) return choose(home, "照明を補充", "木炭の準備");
  }
}
