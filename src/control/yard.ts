import { key, type Point } from "../minecraft/survey.js";
import type { LostBlock } from "../minecraft/blast-observer.js";
import type { World } from "./planning.js";
import { offset, distance } from "./homestead.js";

export const boundary = (name: string) =>
  /^(?:[a-z_]+_fence|[a-z_]+_wall)$/u.test(name);
const soil = (n: string) => n === "dirt" || n === "grass_block";
const axes = [
  [1, 0],
  [0, 1],
] as const;
const sides = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

// Only interpolate between two matching, continuous runs. Recheck both
// ends on dispatch: the player may have installed a gate in the meantime.
export function span(w: World, p: Point, name: string) {
  for (const [dx, dz] of axes) {
    let a = 0,
      b = 0;
    const at = (i: number) => w.block(offset(p, i * dx, 0, i * dz));
    while (a < 7 && at(-a - 1) === "air") a++;
    while (b < 7 && at(b + 1) === "air") b++;
    if (
      a + b > 5 ||
      at(-a - 1) !== name ||
      at(-a - 2) !== name ||
      at(b + 1) !== name ||
      at(b + 2) !== name ||
      (!boundary(name) &&
        [-a - 2, -a - 1, b + 1, b + 2].some(
          (i) => !openAbove(w, offset(p, i * dx, 0, i * dz)),
        ))
    )
      continue;
    return Array.from({ length: a + b + 1 }, (_, i) =>
      offset(p, (i - a) * dx, 0, (i - a) * dz),
    );
  }
}

const paving = (name: string) =>
  /^(?:[a-z_]+_planks|cobblestone|bricks|stone_bricks|smooth_stone|polished_andesite|deepslate_bricks|cobbled_deepslate|[a-z_]+_concrete)$/u.test(
    name,
  );

function openAbove(w: World, p: Point) {
  return w.block(offset(p)) === "air" && w.block(offset(p, 0, 2)) === "air";
}
export function walkableGap(w: World, p: Point) {
  return (
    openAbove(w, p) &&
    /^(?:dirt|grass_block|stone|andesite|diorite|granite|deepslate|tuff)$/u.test(
      w.block(offset(p, 0, -1)) ?? "",
    )
  );
}

export function pavedGap(w: World, p: Point, item: string) {
  if (!paving(item) || !walkableGap(w, p)) return false;
  // Extend from either intact end. A lone tile in the middle could
  // invalidate both surviving spans before the next repair.
  const line = span(w, p, item);
  return !!line?.some(
    (q, index) =>
      (index === 0 || index === line.length - 1) && key(q) === key(p),
  );
}

export function yardDamage(
  w: World,
  home: Point,
  blocked: (p: Point) => boolean,
) {
  const cache = new Map<string, string>();
  const read = (q: Point) => {
    const k = key(q);
    let n = cache.get(k);
    if (n === undefined) {
      n = w.block(q) ?? "unknown";
      cache.set(k, n);
    }
    return n;
  };
  const repairs = new Map<string, LostBlock>();
  const allow = (p: Point) => !blocked(p) && distance(home, p) <= 40;
  const depth = (top: Point) => {
    for (let d = 0; d <= 4; d++) {
      const position = offset(top, 0, -d);
      const block = read(position);
      if (block !== "air")
        return /^(?:dirt|grass_block|stone|andesite|granite|diorite)$/u.test(
          block,
        )
          ? d
          : undefined;
      if (
        !allow(position) ||
        sides.some(([x, z]) =>
          /^(?:water|lava|farmland|dirt_path|unknown|.*_door|.*_gate|.*_stairs|ladder)$/u.test(
            read(offset(position, x, 0, z)),
          ),
        )
      )
        return;
    }
  };
  const add = (cells: LostBlock[]) => {
    for (const cell of cells) repairs.set(key(cell.position), cell);
  };
  // A depression in bare ground is never a construction plan. Only
  // bridge gaps between matching runs of manufactured paving or fencing.
  for (const level of [0, -1, 1, -2, 2]) {
    for (let x = -28; x <= 28; x++)
      for (let z = -28; z <= 28; z++) {
        const p = offset(home, x, level, z);

        const name = read(p);
        if (boundary(name)) {
          for (const [dx, dz] of axes) {
            const q = offset(p, dx, 0, dz);
            if (read(q) !== "air") continue;
            const line = span(w, q, name);
            if (
              !line ||
              line.some((r) => !allow(r) || read(offset(r)) !== "air")
            )
              continue;
            const foundations = line.map((r) => depth(offset(r, 0, -1)));
            if (foundations.some((d) => d === undefined)) continue;
            // A level opening is normally an entrance. Require direct damage
            // below it, or a crater that runs into the centre of a short gap.
            if (
              !foundations.some((d) => d) &&
              !(
                line.length === 1 &&
                sides.some(([i, k]) => {
                  const edge = offset(q, i, -1, k);
                  return (
                    read(edge) === "air" &&
                    (depth(offset(edge, i, 0, k)) ?? 0) >= 2
                  );
                })
              )
            )
              continue;

            add(line.map((position) => ({ position, item: name })));
          }
        }
        if (!paving(name) || read(offset(p)) !== "air") continue;
        for (const [dx, dz] of axes) {
          const q = offset(p, dx, 0, dz);
          if (read(q) !== "air") continue;
          const line = span(w, q, name);
          if (!line?.every((r) => allow(r) && walkableGap(w, r))) continue;
          add(line.map((position) => ({ position, item: name })));
        }
      }
  }
  return [...repairs.values()];
}

// Skim a raised edge down to its neighbour, never dig a new pit in
// the walking surface. Keep away from buildings, paths and the repair.
export function soilBanks(
  w: World,
  home: Point,
  from: Point,
  blocked: (p: Point) => boolean,
  outer = false,
) {
  const choices: Point[] = [];
  const radius = outer ? 38 : 24;
  for (let x = -radius; x <= radius; x++)
    for (let z = -radius; z <= radius; z++) {
      const d = Math.hypot(x, z);
      if (outer ? d <= 26 || d > radius : d < 10 || d > 26) continue;
      if (outer && Math.hypot(home.x + x - from.x, home.z + z - from.z) > 40)
        continue;
      for (let y = -6; y <= 3; y++) {
        const p = offset(home, x, y, z);
        const b = w.block(p);
        if (
          !b ||
          !soil(b) ||
          !soil(w.block(offset(p, 0, -1)) ?? "") ||
          w.block(offset(p)) !== "air" ||
          (Math.floor(from.x) === p.x && Math.floor(from.z) === p.z) ||
          blocked(p)
        )
          continue;
        let edge = false,
          valid = true;
        for (let i = -1; i <= 1; i++)
          for (let j = -1; j <= 1; j++) {
            const q = offset(p, i, 0, j);
            const n = w.block(q) ?? "unknown";
            if (
              blocked(q) ||
              (!soil(n) && n !== "air") ||
              !soil(w.block(offset(q, 0, -1)) ?? "") ||
              !/^(air|grass_block|dirt|short_grass)$/u.test(
                w.block(offset(q)) ?? "",
              )
            )
              valid = false;
            if (!i || !j) edge ||= n === "air";
          }
        if (valid && edge) choices.push(p);
      }
    }
  return choices.sort((a, b) => distance(a, from) - distance(b, from));
}

// Geometry for ranking walking positions. This cannot authorize a dig:
// drySandEdge also requires a fresh unobstructed view and safe approach.
export function supportedLip(
  w: World,
  p: Point,
  blocked: (q: Point) => boolean,
) {
  const ground = /^(sand|sandstone|dirt|grass_block|stone|gravel)$/u;
  const clear = /^(air|short_grass)$/u;
  // A two-block solid hillside outside the working area is not an
  // overhang. Keep the headroom test at the lip and all approach cells.
  const stable = /^(stone|dirt|grass_block|sandstone)$/u;
  const headroom = (q: Point, lateral: number) => {
    const cap = offset(q, 0, 2);
    if (blocked(cap)) return false;
    const name = w.block(cap) ?? "";
    if (clear.test(name)) return true;
    if (
      lateral <= 2 ||
      !stable.test(name) ||
      !stable.test(w.block(q) ?? "") ||
      !stable.test(w.block(offset(q)) ?? "")
    )
      return false;
    const sky = offset(cap);
    return !blocked(sky) && clear.test(w.block(sky) ?? "");
  };
  // The block to dig and its four possible footholds need direct support.
  // Away from them the shore can descend once more. Even at the outer
  // edge, water must stay below the entire working layer.
  const lowerShore = (below: Point, lateral: number) => {
    const floor = offset(below, 0, -1);
    if (lateral < 2 || blocked(floor)) return false;
    const name = w.block(floor) ?? "";
    return ground.test(name) || (lateral >= 3 && name === "water");
  };
  let step = false;
  for (let i = -2; i <= 2; i++)
    for (let j = -2; j <= 2; j++) {
      const q = offset(p, i, 0, j),
        below = offset(q, 0, -1),
        above = offset(q);
      const n = w.block(q),
        top = w.block(above) ?? "",
        under = w.block(below) ?? "",
        lateral = Math.abs(i) + Math.abs(j);
      if (
        !(
          ground.test(under) ||
          (under === "air" &&
            n === "air" &&
            clear.test(top) &&
            lowerShore(below, lateral))
        ) ||
        !n ||
        (n !== "air" && n !== "short_grass" && !ground.test(n)) ||
        (!clear.test(top) &&
          (!ground.test(n) || !ground.test(top) || !headroom(q, lateral))) ||
        [q, above, below].some(blocked)
      )
        return false;
      if (lateral === 1 && n === "air") step = true;
    }
  return step;
}

// Skim a single exposed edge. Reject even diagonal gaps below it, nearby
// water, unknown terrain, stacked sand and structures. Reuse on dispatch.
export function drySandEdge(
  w: World,
  from: Point,
  p: Point,
  blocked: (q: Point) => boolean,
  onVisible?: () => void,
) {
  if (
    w.block(p) !== "sand" ||
    w.block(offset(p)) !== "air" ||
    (Math.floor(from.x) === p.x && Math.floor(from.z) === p.z) ||
    !w.visibleFloor?.(offset(p), true)
  )
    return false;
  onVisible?.();

  return supportedLip(w, p, blocked);
}

// The survey and the on-site visibility check must agree on the same bank.
export const sandRadius = 64;

export function sandEdges(
  w: World,
  from: Point,
  home: Point,
  blocked: (q: Point) => boolean,
  onVisible?: () => void,
) {
  const options: Point[] = [];
  const start = {
    x: Math.floor(from.x),
    y: Math.floor(from.y),
    z: Math.floor(from.z),
  };
  for (let x = -24; x <= 24; x++)
    for (let z = -24; z <= 24; z++) {
      if (x * x + z * z > 24 * 24) continue;
      for (let y = -6; y <= 1; y++) {
        const p = offset(start, x, y, z);
        if (w.block(p) !== "sand") continue;
        const d = distance(home, p);
        if (
          d >= 10 &&
          d <= sandRadius &&
          drySandEdge(w, from, p, blocked, onVisible)
        )
          options.push(p);
      }
    }
  return options.sort((a, b) => distance(a, from) - distance(b, from));
}
