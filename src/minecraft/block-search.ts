import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import { iterators } from "prismarine-world";
import { Vec3 } from "vec3";

interface Search {
  point?: Vec3;
  elevation?: { min: number; max: number };
  spherical?: boolean;
  maxDistance: number;
  count: number;
  matchesName: (name: string) => boolean;
  matchesBlock?: (block: Block) => boolean;
}

// The Java chunk implementation exposes a palette, a single state, or a
// direct container. Missing palette information must never exclude a section.
interface Section {
  palette?: readonly number[] | null;
  data?: { value?: number };
}

interface Column {
  sections: readonly (Section | null)[];
  getBlockStateId(local: Vec3): number;
}

function supportsStateIds(column: Partial<Column>): column is Column {
  return (
    Array.isArray(column.sections) &&
    typeof column.getBlockStateId === "function"
  );
}

function mayMatch(
  section: Section,
  matches: (state: number) => boolean,
): boolean {
  if (section.palette) return section.palette.some(matches);
  const single = section.data?.value;
  return typeof single !== "number" || matches(single);
}

/** Read state IDs from the current chunks. Only materialize blocks for
 * predicates that need properties, such as the head half of a bed. */
export function findBlocksByName(bot: Bot, search: Search): Vec3[] {
  const { maxDistance, count, matchesName, matchesBlock } = search;
  const fallback = () =>
    bot.findBlocks({
      ...(search.point ? { point: search.point } : {}),
      maxDistance,
      count,
      matching: (block) =>
        (!search.elevation ||
          (block.position.y >= search.elevation.min &&
            block.position.y <= search.elevation.max)) &&
        matchesName(block.name) &&
        (matchesBlock?.(block) ?? true),
    });
  const { world, registry } = bot as Partial<Bot>;
  const game = bot.game as { minY?: number; height?: number } | undefined;
  const { minY, height } = game ?? {};
  if (
    minY === undefined ||
    height === undefined ||
    minY > 0 ||
    minY % 16 !== 0 ||
    height % 16 !== 0 ||
    typeof world?.getColumn !== "function" ||
    registry?.version.type !== "pc" ||
    !registry.supportFeature("blockStateId")
  )
    return fallback();

  const radiusSquared = maxDistance ** 2;
  const center = search.point ?? bot.entity.position;
  const point = search.spherical ? center : center.floored();
  const start = new Vec3(
    Math.floor(point.x / 16),
    Math.floor(point.y / 16),
    Math.floor(point.z / 16),
  );
  const sections = new iterators.OctahedronIterator(
    start,
    Math.ceil((maxDistance + 8) / 16),
  );
  const visited = new Set<string>();
  const found: Vec3[] = [];
  const matchesState = (state: number) =>
    matchesName(registry.blocksByStateId[state]?.name ?? "");

  function scanSection(column: Column, p: Vec3): void {
    const baseX = p.x * 16;
    const baseZ = p.z * 16;
    const y0 = p.y * 16;
    // Chunk access uses local X/Z but world Y. Keep the upstream scan
    // order for distance ties, including ties at the count boundary.
    const local = new Vec3(0, y0, 0);
    for (local.x = 0; local.x < 16; local.x++) {
      const x = baseX + local.x;
      for (local.y = y0; local.y < y0 + 16; local.y++) {
        if (
          search.elevation &&
          (local.y < search.elevation.min || local.y > search.elevation.max)
        )
          continue;
        const xy = (x - point.x) ** 2 + (local.y - point.y) ** 2;
        if (xy > radiusSquared) continue;
        for (local.z = 0; local.z < 16; local.z++) {
          const z = baseZ + local.z;
          if (
            xy + (z - point.z) ** 2 > radiusSquared ||
            !matchesState(column.getBlockStateId(local))
          )
            continue;
          const position = new Vec3(x, local.y, z);
          if (matchesBlock) {
            const block = bot.blockAt(position, false);
            if (!block || !matchesBlock(block)) continue;
          }
          found.push(position);
        }
      }
    }
  }

  // The native octahedron can miss diagonal sections. For long-range
  // timber searches visit loaded sections by their minimum 3D distance
  // and stop only once the nearest results cannot change.
  if (search.spherical) {
    const pending: { column: Column; p: Vec3; min: number }[] = [];
    const gap = (n: number, i: number) =>
      Math.max(0, i * 16 - n, n - i * 16 - 15) ** 2;
    const r = Math.ceil(maxDistance / 16);
    for (let x = start.x - r; x <= start.x + r; x++)
      for (let z = start.z - r; z <= start.z + r; z++) {
        const horizontal = gap(point.x, x) + gap(point.z, z);
        if (horizontal > radiusSquared) continue;
        const col = world.getColumn(x, z) as Partial<Column> | undefined;
        if (!col) continue;
        if (!supportsStateIds(col)) return fallback();
        for (let i = 0; i < col.sections.length; i++) {
          const part = col.sections[i];
          const y = i + minY / 16;
          const min = horizontal + gap(point.y, y);
          if (part && min <= radiusSquared && mayMatch(part, matchesState))
            pending.push({ column: col, p: new Vec3(x, y, z), min });
        }
      }
    pending.sort((a, b) => a.min - b.min);
    let limit = radiusSquared;
    for (const entry of pending) {
      if (entry.min > limit) break;
      scanSection(entry.column, entry.p);
      if (found.length >= count) {
        found.sort(
          (a, b) => a.distanceSquared(point) - b.distanceSquared(point),
        );
        found.length = count;
        limit = found[count - 1]?.distanceSquared(point) ?? radiusSquared;
      }
    }
    return found.sort(
      (a, b) => a.distanceSquared(point) - b.distanceSquared(point),
    );
  }
  let previousLayer = 0;
  for (let p: Vec3 | null = start; p; p = sections.next()) {
    const key = p.toString();
    const column = world.getColumn(p.x, p.z) as Partial<Column> | undefined;
    const sectionIndex = p.y - minY / 16;
    if (
      column &&
      sectionIndex >= 0 &&
      sectionIndex < height / 16 &&
      !visited.has(key)
    ) {
      visited.add(key);
      if (!supportsStateIds(column)) return fallback();
      const section = column.sections[sectionIndex];
      if (section && mayMatch(section, matchesState)) scanSection(column, p);
    }
    // Mineflayer 4.39 checks its quota *after* visiting the first section
    // of a new layer. The origin and the first ring both use layer one.
    const layer = Math.max(
      1,
      Math.abs(p.x - start.x) +
        Math.abs(p.y - start.y) +
        Math.abs(p.z - start.z),
    );
    if (layer !== previousLayer && found.length >= count) break;
    previousLayer = layer;
  }
  return found
    .sort((a, b) => a.distanceSquared(point) - b.distanceSquared(point))
    .slice(0, count);
}
