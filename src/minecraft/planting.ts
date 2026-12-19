// Planting consumes an item whose registry name differs from the resulting block.
const plants = new Map([
  ["wheat_seeds", "wheat"],
  ["beetroot_seeds", "beetroots"],
  ["potato", "potatoes"],
  ["carrot", "carrots"],
]);
export function placedName(item: string) {
  return (
    plants.get(item) ?? (item.endsWith("_bucket") ? item.slice(0, -7) : item)
  );
}
export const isSeed = (item: string) => plants.has(item);
