import { expect, it } from "vitest";
import { EquipmentSearch } from "../../src/player/equipment-search.js";
import {
  makeObservation,
  gearItem,
  equipmentChestBlock,
} from "./runtime-fixture.js";

it("remembers a failed upgrade until an explicit request and checks the withdrawn item", () => {
  const search = new EquipmentSearch();
  const view = makeObservation({ inventory: [gearItem("diamond_helmet", 9)] });
  const result = search.upgrade(view);
  expect(result.kind).toBe("equip");
  if (result.kind !== "equip") throw new Error("Missing upgrade");
  expect(search.upgrade(view, []).kind).toBe("blocked");
  search.recordUpgrade(view, result.upgrade, false);
  expect(search.upgrade(view).kind).toBe("blocked");
  search.explicitRequest();
  expect(search.upgrade(view, [result.upgrade])).toEqual(result);
});
it("claims a chest before approach and resets the visited set on explicit request", () => {
  const search = new EquipmentSearch();
  const near = equipmentChestBlock(1);
  const far = equipmentChestBlock(3);
  const view = makeObservation({ blocks: [far, near] });
  expect(search.chest(view, true, undefined)).toEqual(near);
  search.beginChest(view, near);
  expect(search.chest(view, true, undefined)).toEqual(far);
  search.beginChest(view, far);
  expect(search.chest(view, true, undefined)).toBeUndefined();
  search.explicitRequest();
  expect(search.chest(view, true, undefined)).toEqual(near);
});
