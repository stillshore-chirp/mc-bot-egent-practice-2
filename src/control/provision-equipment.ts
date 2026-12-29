import type { Action } from "./provision-action.js";
import type { FindMaterial, TotalStock } from "./provision-context.js";
import { type SupplyContext } from "./provision-context.js";

export function ironEquipment(
  { eligible, choose }: SupplyContext,
  {
    packed,
    batchWork,
    finishingArmour,
    needs,
    total,
    materials,
    upgrades,
    reserveArmour,
    shortBatch,
    pickFirst,
    wantIron,
  }: {
    packed: boolean;
    batchWork: boolean;
    finishingArmour: boolean;
    needs: { items: string[]; count: number }[];
    total: TotalStock;
    materials: FindMaterial;
    upgrades: { item: string; n: number }[];
    reserveArmour: boolean;
    shortBatch: boolean;
    pickFirst: { item: string; n: number } | undefined;
    wantIron: number;
  },
): Action | undefined {
  // Torch stockpiling can spend the last furnace fuel or start a logging trip.
  const lighting = needs.find((n) => n.items[0] === "torch");
  if (
    !packed &&
    !finishingArmour &&
    lighting &&
    (total("charcoal") || total("coal"))
  ) {
    const a = materials("torch", batchWork ? lighting.count : 1);
    if (eligible(a)) return choose(a, "照明を補充");
  }
  for (const { item, n } of upgrades) {
    if (reserveArmour && /_(pickaxe|shovel|axe|hoe)$/u.test(item)) continue;
    if (
      (finishingArmour || (shortBatch && total("iron_ingot") < 4)) &&
      (item === "iron_pickaxe" ||
        item === "shield" ||
        /_(axe|shovel|hoe)$/u.test(item))
    )
      continue;
    if (n > total("iron_ingot")) continue;
    if (
      pickFirst &&
      item !== "iron_pickaxe" &&
      total("iron_ingot") < pickFirst.n &&
      wantIron > 0
    )
      continue;
    const a = materials(item, 1);
    if (eligible(a))
      return choose({ ...a, phase: "鉄装備・" + item + " / " + a.phase });
  }
}
