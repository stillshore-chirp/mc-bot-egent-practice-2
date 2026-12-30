import { cell, standingCell, galleryFloor } from "./gallery.js";
import { offset } from "./homestead.js";
import type { Point } from "../minecraft/survey.js";
import type { BodyVisibleEntity } from "../minecraft/player-body-observation.js";
import { offLimits, type Step } from "./planning.js";
import {
  minerals,
  quickPickup,
  type SupplyContext,
  type Conditions,
} from "./provision-context.js";
import { food } from "./provision-needs.js";

export function pickupSearch(
  { v, unsafe, c, restricted, zones, risk, w }: SupplyContext,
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

// Keep the original cell only while tracking a missed harvest. A grain
// carried to a different bank can be close enough for one fresh pickup.
// The caller never arms this again for an already missed entity.
export class HarvestRetry {
  private grain?: { id: number; dimension: string; position: Point };

  observe(v: Conditions["v"], id: number) {
    const item = v.perception.nearbyDroppedItems?.entities.find(
      (d) => d.id === id && d.droppedItem?.name === "wheat",
    );
    if (item)
      this.grain = {
        id,
        dimension: v.dimension,
        position: cell(item.position),
      };
  }

  recheck(
    {
      w,
      c,
      v,
      risk,
      restricted,
      threatened,
    }: Pick<Conditions, "w" | "c" | "v" | "risk" | "restricted" | "threatened">,
    failures: Map<string, number>,
  ) {
    const grain = this.grain;
    if (!grain) return;
    const stamp = JSON.stringify({ kind: "collect_item", entityId: grain.id });
    const drop = v.perception.nearbyDroppedItems?.entities.find(
      (d) =>
        d.id === grain.id &&
        d.position.dimension === c.dimension &&
        d.droppedItem?.name === "wheat",
    );
    if (!drop || c.dimension !== grain.dimension || !failures.has(stamp)) {
      delete this.grain;
      return;
    }
    if (
      threatened ||
      !quickPickup(c.position, drop.position) ||
      risk(drop.position) ||
      restricted(drop.position)
    )
      return;
    const p = standingCell(w, drop.position);
    const floor = offset(p, 0, -1);
    if (
      (p.x === grain.position.x && p.z === grain.position.z) ||
      Math.abs(drop.position.y - p.y) > 1 / 16 ||
      restricted(p) ||
      restricted(floor) ||
      !["air", "wheat"].includes(w.block(p) ?? "") ||
      w.block(offset(p)) !== "air"
    )
      return;
    const soil = w.block(floor);
    if (
      !(
        soil === "farmland" ||
        soil === "grass_block" ||
        galleryFloor(soil ?? "")
      ) ||
      w.safeApproach?.(drop.position, "supply") === false
    )
      return;
    failures.delete(stamp);
    delete this.grain;
  }
}
