import type { BodyVisibleEntity } from "../minecraft/player-body-observation.js";
import { offLimits, type Step } from "./planning.js";
import {
  minerals,
  quickPickup,
  type SupplyContext,
} from "./provision-context.js";
import { food } from "./provision-needs.js";

export function pickupSearch(
  { v, unsafe, c, restricted, zones, risk, w, indoors }: SupplyContext,
  {
    tight,
    fitsMineral,
    weakened,
    failures,
  }: {
    tight: boolean;
    fitsMineral: (name: string, count: number) => boolean;
    weakened: boolean;
    failures: ReadonlyMap<string, number>;
  },
): (
  items: string[],
  incidental?: boolean,
  accept?: (entity: BodyVisibleEntity) => boolean,
) => Step | undefined {
  // Reaching an intermediate retreat waypoint does not satisfy hunger.
  // Keep food ahead of the material order on both sides of the retreat
  // threshold, including the harvest and crafting steps on arrival.
  const drop = (
    items: string[],
    incidental = false,
    accept?: (entity: BodyVisibleEntity) => boolean,
  ): Step | undefined => {
    const itemsInReach = v.perception.nearbyDroppedItems?.entities.filter(
      (d) =>
        d.droppedItem &&
        items.includes(d.droppedItem.name) &&
        (!incidental ||
          !tight ||
          !minerals.includes(d.droppedItem.name) ||
          fitsMineral(d.droppedItem.name, d.droppedItem.count)) &&
        !(
          weakened &&
          food.includes(d.droppedItem.name) &&
          unsafe(d.position)
        ) &&
        !failures.has(
          JSON.stringify({ kind: "collect_item", entityId: d.id }),
        ) &&
        d.distance <= 24 &&
        (!accept || accept(d)) &&
        (!incidental || quickPickup(c.position, d.position)) &&
        (!indoors || c.food < 12 || indoors(d.position)) &&
        d.position.dimension === c.dimension &&
        !restricted(d.position) &&
        !offLimits(
          {
            x: Math.floor(d.position.x),
            y: Math.floor(d.position.y),
            z: Math.floor(d.position.z),
          },
          zones,
        ),
    );
    const e =
      itemsInReach?.find(
        (d) =>
          !risk(d.position) && w.safeApproach?.(d.position, "supply") !== false,
      ) ?? itemsInReach?.[0];
    if (e)
      return {
        phase: "必需品の回収・" + String(e.droppedItem?.name),
        op: { kind: "collect_item", entityId: e.id },
      };
  };
  return drop;
}
