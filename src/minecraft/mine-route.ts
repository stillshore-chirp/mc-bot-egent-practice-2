import { Vec3 } from "vec3";
export const natural =
  /^(?:grass_block|dirt|stone|granite|andesite|diorite|deepslate|tuff|calcite|dripstone_block|gravel|sand|(?:deepslate_)?(?:coal|iron|copper|diamond|gold|lapis|redstone|emerald)_ore)$/u;
export const air =
  /^(?:air|cave_air|short_grass|tall_grass|torch|wall_torch)$/u;
export const dirs = [
  new Vec3(1, 0, 0),
  new Vec3(0, 0, 1),
  new Vec3(-1, 0, 0),
  new Vec3(0, 0, -1),
];
export interface Stock {
  diamond: number;
  pickaxes: number;
  sticks: number;
}
export function crafted(before: Stock, after: Stock, credited: number) {
  return (
    credited >= 3 &&
    before.diamond === credited &&
    after.diamond === before.diamond - 3 &&
    after.sticks === before.sticks - 2 &&
    after.pickaxes === before.pickaxes + 1
  );
}
// Only the first collision of an eye ray is a possible observation.
export function visibleFace(
  eye: Vec3,
  cell: Vec3,
  cast: (
    eye: Vec3,
    dir: Vec3,
    distance: number,
  ) => { position: Vec3; name: string } | null,
) {
  const delta = cell.offset(0.5, 0.5, 0.5).minus(eye);
  // Vec3.normalize mutates its receiver. Capture the range first.
  const distance = delta.norm();
  if (distance === 0 || distance > 4.8) return;
  const hit = cast(eye, delta.normalize(), Math.min(4.5, distance + 0.01));
  return hit?.position.equals(cell) ? hit.name : undefined;
}
// The heading and target depth do not have access to a block map.
export function heading(index: number, initial: number) {
  const d = dirs[(initial + Math.floor(index / 14)) % 4];
  if (!d) throw Error("heading");
  return d;
}
