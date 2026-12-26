// Solid blocks the route planner may use underfoot, in preference order.
export const footingMaterials: readonly string[] = [
  "cobblestone",
  "cobbled_deepslate",
  "dirt",
  "stone",
  "andesite",
  "granite",
  "diorite",
  "netherrack",
  "blackstone",
];

// Farmland and paths support feet and resting drops 1/16 below the
// walkable cell. Preserve actual coordinates for physics and falling items.
export function walkingHeight(
  y: number,
  surface: () => string | null | undefined,
) {
  const floor = Math.floor(y);
  if (y - floor !== 15 / 16) return floor;
  const name = surface();
  return name === "farmland" || name === "dirt_path" ? floor + 1 : floor;
}
