import { type Point } from "../minecraft/survey.js";
import { findInventoryEquipmentUpgrade } from "../player/equipment-upkeep.js";
import { type Step } from "./planning.js";
import type { Action } from "./provision-action.js";
import { type SupplyContext } from "./provision-context.js";
import { food } from "./provision-needs.js";
import { range } from "./provision-policy.js";
import { recovery } from "./recovery.js";

export function urgentRecovery(
  {
    overworld,
    distantBase,
    front,
    c,
    s,
    now,
    v,
    restricted,
    stores,
    w,
    eligible,
    choose,
    risk,
  }: SupplyContext,
  { urgentField }: { urgentField: boolean },
): Action | undefined {
  // A recently respawned player may only have a shelter and a chest.
  // Re-check current threats before inspecting it or taking food.
  if (
    overworld &&
    distantBase &&
    !front &&
    c.health < 18 &&
    c.food < 18 &&
    range(c.position, distantBase) <= 32 &&
    s.losses.some((l) => l.dimension === c.dimension && now - l.at < 300000) &&
    !food.some((k) => c.stock[k]) &&
    !s.locks.includes("open_window")
  ) {
    const threats =
      v.perception.nearbyHostiles?.entities.filter(
        (m) => m.health !== 0 && m.position.dimension === c.dimension,
      ) ?? [];
    const excluded = (p: Point) =>
      restricted(p) ||
      range(p, distantBase) > 8 ||
      threats.some((m) => m.distance <= 12 || range(m.position, p) <= 12);
    stores.refresh(s, w, c, excluded, distantBase);
    const meal = stores.fetch(c, food, 4) ?? stores.inspect(c);
    // Known food still has priority. Leave distant unknown boxes to the
    // ordinary scan below when we can get back to a tended field.
    if (
      eligible(meal) &&
      (meal.take || !urgentField || meal.op?.kind !== "move_to")
    )
      return choose(meal, "復活後の食料補給");
  }
  const rescue = recovery(s, w, c, v, food, risk);
  if (eligible(rescue)) return choose(rescue);
  const upgrade = findInventoryEquipmentUpgrade(v);
  if (upgrade) {
    const equip: Step = {
      phase: "装備を整える",
      op: {
        kind: "equip",
        item: upgrade.item.name,
        destination: upgrade.destination,
      },
    };
    if (eligible(equip)) return choose(equip);
  }
  if (c.stock.shield && !v.self.equipment["off-hand"]) {
    const equip: Step = {
      phase: "盾を構える",
      op: { kind: "equip", item: "shield", destination: "off-hand" },
    };
    if (eligible(equip)) return choose(equip);
  }
}
