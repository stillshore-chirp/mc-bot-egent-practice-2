import { key, type Point } from "../minecraft/survey.js";
import { distance, offset, reservedSite } from "./homestead.js";
import { furnaceRecess } from "./relay.js";
import { storageFront } from "./storehouse.js";
import type { RoomState, Stock } from "./model.js";
import type { Context, World, Step } from "./planning.js";
import { move } from "./planning.js";
import { heat, product, type Heat } from "./smelting.js";
import type { DecisionChecks } from "./decision.js";

type Input = NonNullable<Heat["input"]>;
type Installation = Step & { workshop: Point };

// The supply planner normally issues at most one fuel unit at a time.
// Size a local line from the complete funded order, not that first unit.
// Each receipt fits one coal or six planks. Rounding plank units happens
// at each furnace, so eleven planks cover 8 + 7, not two full batches.
function fundedOrder(quantity: number, fuel: string, stock: Stock) {
  const n = stock[fuel] ?? 0;
  const capacity = fuel.endsWith("_planks")
    ? 8 * Math.floor(n / 6) + Math.floor((n % 6) * 1.5)
    : 8 * n;
  return Math.min(24, quantity, capacity);
}
export function furnaceDemand(quantity: number, fuel: string, stock: Stock) {
  const count = fundedOrder(quantity, fuel, stock);
  if (count < 16) return;
  return { active: Math.ceil(count / 8), spare: 1 };
}

// Prepare one recipe at a time. Recheck free materials and both furnaces
// before each craft. Never count logs as fuel in an actual firing order.
function preparePair(
  w: World,
  free: Stock,
  input: Input,
  quantity: number,
): Step | undefined {
  const { fuel, ore } = input;
  if (
    product(ore) !== "iron_ingot" ||
    quantity < 16 ||
    (free[ore] ?? 0) < 16 ||
    !fuel.endsWith("_planks")
  )
    return;
  const log = fuel.replace(/_planks$/u, "_log");
  const available = (free[log] ?? 0) - 1; // keep a log for replacement handles
  if (available <= 0) return;
  const recipe = w.recipe(fuel, free);
  if (
    !recipe ||
    recipe.missing ||
    recipe.table ||
    recipe.input[log] !== 1 ||
    Object.keys(recipe.input).length !== 1
  )
    return;
  const possible = (free[fuel] ?? 0) + available * recipe.count;
  if (!furnaceDemand(quantity, fuel, { [fuel]: possible })) return;
  return {
    phase: "並行製錬の燃料を準備",
    op: { kind: "craft", item: fuel, count: recipe.count },
  };
}

export class FurnaceBank {
  // Availability is only a hint. Every load rechecks the live slots.
  private checked = new Map<
    string,
    { at: number; fuel: string | null | undefined; kind: string }
  >();
  forget(c: Context, p: Point) {
    this.checked.delete(c.dimension + ":" + key(p));
  }
  plan(
    s: RoomState,
    w: World,
    c: Context,
    workshop: Point | undefined,
    free: Stock,
    input: Input,
    quantity: number,
    checks: DecisionChecks,
    eligible: (a: Step) => boolean,
    supply: () => Step | undefined,
    now: number,
  ): Heat | Installation | Step | undefined {
    const demand = furnaceDemand(quantity, input.fuel, free);
    const preparation =
      !demand && !s.firing ? preparePair(w, free, input, quantity) : undefined;
    if (!demand && (!preparation || !eligible(preparation))) {
      checks.add("加工能力", "2台分の原料または燃料に満たないため1台を使用");
      return;
    }
    if (
      !workshop ||
      distance(c.position, workshop) > 8 ||
      s.smelting ||
      s.locks.includes("open_window")
    )
      return;
    const target = demand ? demand.active + demand.spare : 2;
    const iron = product(input.ore) === "iron_ingot";
    const ready: Point[] = [];
    const unknown: Point[] = [];
    let installed = 0;
    const rank = (p: Point) => distance(c.position, offset(p, 0.5, 0, 0.5));
    const sites = (w.ironSites?.() ?? [])
      .filter((p) => distance(p, workshop) <= 8)
      .sort((a, b) => rank(a) - rank(b));
    for (const p of sites) {
      const kind = w.block(p);
      if (kind !== "furnace" && !(iron && kind === "blast_furnace")) continue;
      if (reservedSite(s, c.dimension, p)) continue;
      installed++;
      // A relay resupply first walks back to its work tile. Walking off
      // that tile just to check an extra furnace can repeat indefinitely.
      const visit = heat(c, p);
      if (
        s.relay?.dimension === c.dimension &&
        key(s.relay.work) === key(workshop) &&
        visit.op?.kind === "move_to"
      )
        continue;
      if (!eligible(visit)) continue;
      const seen = this.checked.get(c.dimension + ":" + key(p));
      if (seen?.kind !== kind || now - seen.at >= 60000) unknown.push(p);
      else if (seen.fuel === undefined || seen.fuel === input.fuel)
        ready.push(p);
    }
    // The optional preparation must not require construction or an
    // extra trip. Do not split wood just because two sites are listed.
    if (!demand && ready.length + unknown.length < target) return;
    checks.add(
      "加工能力",
      "必要 " +
        String(demand?.active ?? target) +
        "・予備 " +
        String(demand?.spare ?? 0) +
        "・利用確認 " +
        String(ready.length),
    );
    if (ready.length < target) {
      const p = unknown[0];
      if (p) {
        const step = heat(c, p);
        const kind = w.block(p);
        if (kind)
          return {
            ...step,
            phase:
              step.op?.kind === "move_to"
                ? "空き炉の確認に向かう"
                : "加工前に炉の空きを確認",
            inspect: (fuel) => {
              for (const [id, old] of this.checked)
                if (now - old.at >= 60000) this.checked.delete(id);
              this.checked.set(c.dimension + ":" + key(p), {
                at: now,
                fuel,
                kind,
              });
            },
          };
      }
      if (!demand) return;
      // Allow one extra site when one furnace is busy. A row of occupied
      // or inaccessible furnaces must not grow on each restart.
      if (installed < target + 1 && !s.locks.includes("place")) {
        const spaces: Point[] = [];
        for (let x = -5; x <= 5; x++)
          for (let z = -5; z <= 5; z++) {
            const spot = offset(workshop, x, 0, z);
            const aisle = storageFront(s, w, c, spot, workshop);
            if (
              rank(spot) >= 0.81 &&
              aisle &&
              distance(aisle, workshop) < distance(spot, workshop)
            )
              spaces.push(spot);
          }
        for (const spot of spaces.sort((a, b) => rank(a) - rank(b))) {
          const place: Installation = {
            workshop,
            phase: "加工用のかまどを増設",
            op: { kind: "place", position: spot, item: "furnace", face: "up" },
          };
          if (!eligible(place)) continue;
          if (!free.furnace) {
            const next = supply();
            if (next && eligible(next)) return next;
            checks.reject("加工能力", "増設用の予備資材なし");
            break;
          }
          if (rank(spot) <= 3.2 && w.visibleFloor?.(spot, true) !== false)
            return place;
          const front = storageFront(s, w, c, spot, workshop);
          if (front && rank(front) > 0.8) {
            const approach = move(front, "増設する壁際へ移動", 0.45);
            if (eligible(approach)) return approach;
          }
        }
        if (!spaces.length) {
          const recess =
            iron && ready.length === 1 && demand.active > 1
              ? furnaceRecess(s, w, c, workshop, free)
              : undefined;
          if (recess && eligible(recess)) {
            // Secure the furnace before opening the wall.
            if (free.furnace) return recess;
            const next = supply();
            if (next && eligible(next)) return next;
            checks.reject("加工能力", "増設用の予備資材なし");
          } else checks.reject("加工能力", "通路を保てる増設場所なし");
        }
      }
    }
    if (!demand) return preparation;
    // Use the fastest local stations first. Preserve the spare for a
    // conflict, rather than spending another unit of fuel on a short tail.
    ready.sort(
      (a, b) =>
        Number(w.block(b) === "blast_furnace") -
        Number(w.block(a) === "blast_furnace"),
    );
    const first = ready[0];
    if (!first) return;
    const outstanding = fundedOrder(quantity, input.fuel, free);
    return {
      ...heat(c, first, input),
      order: {
        ore: input.ore,
        fuel: input.fuel,
        dimension: c.dimension,
        sites: ready.slice(0, target),
        outstanding,
        others: [],
      },
    };
  }
}
