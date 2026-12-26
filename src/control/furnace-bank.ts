import { key, type Point } from "../minecraft/survey.js";
import { distance, offset, reservedSite } from "./homestead.js";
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
export function furnaceDemand(quantity: number, fuel: string, stock: Stock) {
  const funded = Math.min(
    quantity,
    (stock[fuel] ?? 0) * (fuel.endsWith("_planks") ? 1.5 : 8),
  );
  const active = Math.min(3, Math.floor(funded / 8));
  return active < 2 ? undefined : { active, spare: 1 };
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
    if (
      !demand ||
      !workshop ||
      distance(c.position, workshop) > 8 ||
      s.smelting ||
      s.locks.includes("open_window")
    )
      return;
    const { active, spare } = demand;
    const target = active + spare;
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
      if (!eligible(heat(c, p))) continue;
      const seen = this.checked.get(c.dimension + ":" + key(p));
      if (seen?.kind !== kind || now - seen.at >= 60000) unknown.push(p);
      else if (seen.fuel === undefined || seen.fuel === input.fuel)
        ready.push(p);
    }
    checks.add(
      "加工能力",
      "必要 " +
        String(active) +
        "・予備 " +
        String(spare) +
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
        if (!spaces.length)
          checks.reject("加工能力", "通路を保てる増設場所なし");
      }
    }
    const first = ready[0];
    return first ? heat(c, first, input) : undefined;
  }
}
