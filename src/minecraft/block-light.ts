import { Vec3 } from "vec3";
import type { Point } from "./survey.js";

// The network loader and disk loader do not necessarily use the same
// packing. Probe the installed Java network reader on a fresh column once,
// never by writing to a column that belongs to the bot.
interface Column {
  minY: number;
  blockLightSections?: unknown[];
  emptyBlockLightMask?: { get(index: number): number };
  getBlockLight(p: Vec3): number;
  loadParsedLight(sky: Buffer[], block: Buffer[], ...masks: number[][][]): void;
}
type Factory = new (options: { minY: number; worldHeight: number }) => Column;
const layouts = new WeakMap<Factory, number | null>();
function correction(make: Factory) {
  if (layouts.has(make)) return layouts.get(make);
  let mask: number | null = null;
  try {
    const probe = new make({ minY: 0, worldHeight: 16 });
    const data = Buffer.alloc(2048);
    for (let x = 0; x < 16; x += 2) data[x / 2] = x | ((x + 1) << 4);
    const off = [[0, 0]];
    probe.loadParsedLight([], [data], off, [[0, 2]], off, off);
    // Two light values per byte. Some readers reverse the eight bytes of
    // each row, keeping the high/low nibbles within each byte unchanged.
    const row = Array.from({ length: 16 }, (_, x) =>
      probe.getBlockLight(new Vec3(x, 0, 0)),
    );
    mask =
      [0, 14].find((m) => row.every((value, x) => value === (x ^ m))) ?? null;
  } catch {
    // An unsupported loader cannot establish that a site is dark.
  }
  layouts.set(make, mask);
  return mask;
}

export function networkBlockLight(column: unknown, p: Point) {
  if (!column || ![p.x, p.y, p.z].every(Number.isInteger)) return null;
  const c = column as Column;
  const section = Math.floor((p.y - c.minY) / 16) + 1;
  if (
    !c.blockLightSections ||
    section < 1 ||
    section >= c.blockLightSections.length - 1
  )
    return null;
  if (!c.blockLightSections[section])
    return c.emptyBlockLightMask?.get(section) === 1 ? 0 : null;
  const mask = correction(c.constructor as Factory);
  if (mask == null) return null;
  const light = c.getBlockLight(new Vec3((p.x & 15) ^ mask, p.y, p.z & 15));
  return Number.isInteger(light) && light >= 0 && light <= 15 ? light : null;
}
