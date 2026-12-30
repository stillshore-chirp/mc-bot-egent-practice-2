import {
  reconnectAscent,
  escapeStep,
  rejoinStair,
  restoreTread,
} from "./escape.js";
import type { Action } from "./provision-action.js";

import { type Point } from "../minecraft/survey.js";
import { diagonalExit } from "./coast.js";
import { offset, reservedSite } from "./homestead.js";
import { allowed, availableStock, move } from "./planning.js";
import type { Prospect } from "./prospect.js";
import {
  type Conditions,
  protectedWall,
  type SupplyContext,
  wading,
} from "./provision-context.js";
import { range } from "./provision-policy.js";
import { type Trip } from "./storage.js";

export function waterExit(
  { v, s, checks, c, w, now, restricted, threatened, stores }: Conditions,
  {
    swimming,
    arrival,
    resumeWithdrawal,
    failures,
  }: {
    swimming: { p: Point; dimension: string; until: number } | undefined;
    arrival:
      | {
          dimension: string;
          until: number;
          at: Point;
          move: string;
          take?: { item: string; count: number; held: number };
        }
      | undefined;
    resumeWithdrawal: () => Trip | undefined;
    failures: ReadonlyMap<string, number>;
  },
): Action | undefined {
  if (v.self.inWater && !s.locks.includes("move_to")) {
    checks.add("安全", "水中では岸への退避を優先");
    const p = {
      x: Math.floor(c.position.x),
      y: Math.floor(c.position.y),
      z: Math.floor(c.position.z),
    };
    const dry = (q: Point) => /^(?:air|cave_air)$/u.test(w.block(q) ?? "");
    // A low ceiling rules out swimming over the lip, not walking on
    // continuous natural rock at the same height as the dry bank.
    const solid = (q: Point) =>
      /^(grass_block|dirt|stone|cobblestone|granite|andesite|diorite|tuff|deepslate|cobbled_deepslate|sand|[a-z_]+_planks)$/u.test(
        w.block(q) ?? "",
      );
    const below = { ...p, y: p.y - 1 };
    const continuation =
      swimming?.dimension === c.dimension &&
      swimming.until > now &&
      range(swimming.p, c.position) < 1.6;
    // A shelf can be wider than the local five-cell wading search.
    // Continue along it only with uninterrupted, verified footing.
    const shelf = solid(below);
    // Crossing several legs on one shallow shelf must admit the same
    // plants as wading. Never infer a deep swimming route from a plant.
    const passableWater = (q: Point) =>
      shelf ? wading(w, q) && solid(offset(q, 0, -1)) : w.block(q) === "water";
    const blocked = (q: Point) =>
      reservedSite(s, c.dimension, q) || restricted(q);
    const clearSwim = (target: Point, distance: number) => {
      const n = Math.min(distance, 6);
      for (let k = 1; k <= n; k++) {
        const q = offset(
          p,
          Math.sign(target.x - p.x) * k,
          0,
          Math.sign(target.z - p.z) * k,
        );
        if (
          blocked(q) ||
          blocked(offset(q, 0, 1)) ||
          !dry(offset(q, 0, 1)) ||
          !dry(offset(q, 0, 2))
        )
          return false;
        if (k === distance) {
          if (
            !solid(q) &&
            !["clay", "sandstone", "gravel"].includes(w.block(q) ?? "")
          )
            return false;
        } else if (!passableWater(q)) return false;
      }
      return true;
    };
    if (shelf && !continuation && wading(w, p) && dry(offset(p, 0, 1))) {
      // Finish an in-reach stock check before walking straight back
      // to shore. Revalidate any requested withdrawal as on dry land.
      const trip = arrival;
      if (
        trip?.dimension === c.dimension &&
        trip.until > now &&
        !threatened &&
        !v.self.suffocating &&
        !v.self.onFire &&
        (v.self.oxygen ?? 20) > 14
      ) {
        stores.refresh(s, w, c, restricted);
        const check = resumeWithdrawal() ?? stores.inspectAt(c, trip.at);
        if (
          check?.op?.kind === "open_window" &&
          allowed(check.op, s, c.dimension) &&
          !failures.has(JSON.stringify(check.op))
        )
          return check;
      }
      const exits: Point[] = [];
      for (const [x, z] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        for (let d = 1; d <= 5; d++) {
          const q = { x: p.x + x * d, y: p.y, z: p.z + z * d };
          if (
            reservedSite(s, c.dimension, q) ||
            restricted(q) ||
            reservedSite(s, c.dimension, offset(q, 0, 1)) ||
            !dry({ ...q, y: q.y + 1 })
          )
            break;
          if (wading(w, q) && solid({ ...q, y: q.y - 1 })) continue;
          const land = solid(q) ? { ...q, y: q.y + 1 } : q;
          if (
            dry(land) &&
            dry({ ...land, y: land.y + 1 }) &&
            solid({ ...land, y: land.y - 1 }) &&
            !reservedSite(s, c.dimension, land)
          )
            exits.push(land);
          break;
        }
      }
      for (const land of exits.sort(
        (a, b) => range(a, c.position) - range(b, c.position),
      )) {
        const exit = move(land, "浅瀬から岸へ戻る", 0.65);
        if (
          !failures.has(JSON.stringify(exit.op)) &&
          exit.op &&
          allowed(exit.op, s, c.dimension)
        ) {
          // A one-block lip in water needs sustained upward input.
          // Use the same bounded swim as on a longer shelf, preserving
          // flat walk-outs and the original nearest-bank order.
          const distance = Math.abs(land.x - p.x) + Math.abs(land.z - p.z);
          const clear = () => dry(offset(p, 0, 2)) && clearSwim(land, distance);
          if (land.y === p.y + 1 && clear())
            return { ...exit, swim: land, guardSwim: clear };
          return exit;
        }
      }
    }
    if (
      passableWater(p) &&
      (shelf || w.block(below) === "water" || continuation)
    ) {
      // At the surface, a long swim is only a series of short hops.
      // Find a real, loaded landing first. Never walk on an assumed floor.
      if (dry({ ...p, y: p.y + 1 }) && dry({ ...p, y: p.y + 2 })) {
        const options: { land: Point; target: Point; distance: number }[] = [];
        for (const [dx, dz] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          for (let d = 1; d <= 48; d++) {
            const q = offset(p, dx * d, 0, dz * d);
            const up = offset(q, 0, 1);
            if (blocked(q) || blocked(up) || !dry(up) || !dry(offset(up, 0, 1)))
              break;
            if (passableWater(q)) continue;
            const cell = w.block(q);
            if (
              solid(q) ||
              cell === "gravel" ||
              cell === "clay" ||
              cell === "sandstone"
            ) {
              const target = d <= 6 ? up : offset(p, dx * 6, 0, dz * 6);

              options.push({ land: up, target, distance: d });
            }
            break;
          }
        }
        for (const { land, target, distance } of options.sort(
          (a, b) => a.distance - b.distance,
        )) {
          const step = move(
            target,
            land === target ? "水面から岸へ上がる" : "水面を岸に向かって泳ぐ",
            0.65,
          );
          if (
            step.op &&
            allowed(step.op, s, c.dimension) &&
            !failures.has(JSON.stringify(step.op))
          ) {
            checks.add(
              "安全",
              "上陸できる岸まで " + String(distance) + " ブロック",
            );
            return {
              ...step,
              swim: target,
              guardSwim: () => clearSwim(target, distance),
            };
          }
        }
        if (!shelf) {
          const diagonal = diagonalExit(w, c.position, blocked);
          if (
            diagonal?.op &&
            allowed(diagonal.op, s, c.dimension) &&
            !failures.has(JSON.stringify(diagonal.op))
          ) {
            checks.add("安全", "斜めの岸まで水面と両脇を確認");
            return diagonal;
          }
        }
        checks.add("安全", "上陸地点なし・他の行動を検討");
      }
    }
  }
}

export function blockedExit(
  { overworld, s, c, w, restricted, eligible, choose }: SupplyContext,
  {
    reroute,
    exit,
  }: {
    reroute: boolean | undefined;
    exit:
      | {
          from: Point;
          toward: Point;
          dimension: string;
          until: number;
          failures: number;
        }
      | undefined;
  },
): Action | undefined {
  if (reroute && exit && overworld && !s.locks.includes("move_to")) {
    // Get off the floor of the hollow first. A range below one forces
    // an actual step, and failed landings remain excluded by eligible().
    const here = {
      x: Math.floor(c.position.x),
      y: Math.floor(c.position.y),
      z: Math.floor(c.position.z),
    };
    const options: Point[] = [];
    const free = (p: Point) =>
      ["air", "short_grass"].includes(w.block(p) ?? "");
    for (const [x, z] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const q = offset(here, x, 0, z);
      const up = !free(q);
      const p = up ? offset(q) : q;
      if (
        !free(p) ||
        !free(offset(p)) ||
        (up && !free(offset(here, 0, 2))) ||
        !/^(?:grass_block|dirt|stone|cobblestone|andesite|granite|diorite|gravel|[a-z_]+_planks)$/u.test(
          w.block(offset(p, 0, -1)) ?? "",
        ) ||
        restricted(p)
      )
        continue;
      if (up || range(p, exit.toward) < range(here, exit.toward))
        options.push(p);
    }
    options.sort(
      (a, b) =>
        Number(w.safeApproach?.(a, "supply") === false) -
          Number(w.safeApproach?.(b, "supply") === false) ||
        b.y - a.y ||
        range(a, exit.toward) - range(b, exit.toward),
    );
    for (const p of options) {
      const step = {
        ...move(p, "帰路の段差から離脱", 0.65),
        bed: exit.toward,
        exitStep: true,
      };
      if (eligible(step)) return choose(step, "安全な足場に移る");
    }
  }
}

export function workshopEscape(
  {
    overworld,
    front,
    threatened,
    distantBase,
    v,
    s,
    w,
    c,
    restricted,
    eligible,
    choose,
  }: SupplyContext,
  { prospecting }: { prospecting: Prospect },
): Action | undefined {
  const sideExit = () => {
    if (
      !overworld ||
      front ||
      !distantBase ||
      v.self.inWater ||
      prospecting.openingStair ||
      !s.workMisses?.length
    )
      return;
    const live = w.context();
    if (live.dimension !== c.dimension || live.position.y >= distantBase.y - 3)
      return;
    const reject = (p: Point) =>
      restricted(p) || protectedWall(s, live.dimension, p);
    const free = availableStock(s, live, w);
    return (
      rejoinStair(s, w, live, reject, free) ??
      (threatened
        ? undefined
        : reconnectAscent(
            s,
            w,
            live,
            reject,
            free,
            v.self.equipment.hand?.name,
            distantBase,
            eligible,
          ))
    );
  };
  const side = sideExit();
  const hand = v.self.equipment.hand?.name;
  if (eligible(side))
    return choose(
      {
        ...side,
        ...(s.experience?.passage &&
          side.op?.kind === "move_to" && { walkOnly: true as const }),
        ...(side.op?.kind === "dig" &&
          hand && {
            exitPick: hand,
          }),
        exitGuard: () => {
          const live = sideExit();
          return (
            live?.expectedBlock === side.expectedBlock &&
            JSON.stringify(live?.op) === JSON.stringify(side.op)
          );
        },
      },
      "帰路",
      "空洞から試掘の階段へ",
    );
  const repairStair = () => {
    const live = w.context();
    if (
      !overworld ||
      !s.experience?.depart ||
      !distantBase ||
      distantBase.y - live.position.y < 8 ||
      live.dimension !== c.dimension
    )
      return;
    return restoreTread(
      s,
      w,
      live,
      (p) => restricted(p) || protectedWall(s, live.dimension, p),
      availableStock(s, live, w),
    );
  };
  const tread = repairStair();
  if (eligible(tread))
    return choose(
      {
        ...tread,
        exitGuard: () =>
          JSON.stringify(repairStair()?.op) === JSON.stringify(tread.op),
      },
      "帰路",
      "上りの段差を復旧",
    );
  const escape = () =>
    escapeStep(
      s,
      w,
      w.context(),
      (p) => restricted(p) || protectedWall(s, c.dimension, p),
      v.self.equipment.hand?.name,
    );
  const notch = escape();
  if (eligible(notch))
    return choose(
      {
        ...notch,
        exitGuard: () =>
          JSON.stringify(escape()?.op) === JSON.stringify(notch.op),
      },
      "帰路",
      "採掘した低所から退避",
    );
}
