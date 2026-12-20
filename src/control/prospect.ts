import type { Point } from "../minecraft/survey.js";
import { move, type Context, type Step, type World } from "./planning.js";
const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Probe a different part of the surface only when local supplies and recipes
// have run out. Mark a stop on dispatch, not on a maintenance preview.
export interface Walk extends Step {
  survey: Point;
  returning: boolean;
}
export class Prospect {
  private home: Point | undefined;
  private dimension = "";
  private visits: Point[] = [];
  private next = 0;
  private turn = 0;
  plan(
    w: World,
    c: Context,
    store: Point | undefined,
    reject: (p: Point) => boolean,
    recent: Point[] = [],
  ): Walk | undefined {
    if (
      !w.safeApproach ||
      !["overworld", "minecraft:overworld"].includes(c.dimension)
    )
      return;
    if (
      c.dimension !== this.dimension ||
      (this.home && distance(c.position, this.home) > 68)
    ) {
      this.dimension = c.dimension;
      this.home = undefined;
      this.visits = [];
      this.next = 0;
    }
    const home = this.home ?? store;
    if (
      !home ||
      c.health < 14 ||
      c.food < 10 ||
      Date.now() < this.next ||
      c.tick >= 12541 ||
      c.rain
    )
      return;
    this.home = home;
    const plan = (p: Point, returning: boolean): Walk => ({
      ...move(
        p,
        returning
          ? "資材の探索を終え拠点に戻る"
          : "食料と鉄を探す・周辺の地表を確認",
        returning ? 2.8 : 1.5,
      ),
      survey: p,
      returning,
    });
    if (this.visits.length < 3 && c.tick < 11000 && c.food >= 14) {
      // Sample the outer ring after a dry trip. Remember dispatched
      // ground positions across restarts, never the location of unseen ore.
      // Finishing a repair can already put us on the first ring.
      // Continue out from that side rather than crossing the base again.
      const outward = !this.visits.length && distance(c.position, home) >= 14;
      const bearing = outward
        ? Math.round(
            (Math.atan2(c.position.z - home.z, c.position.x - home.x) * 6) /
              Math.PI,
          )
        : this.turn;
      for (const radius of outward
        ? [32, 44, 20]
        : this.visits.length === 1
          ? recent.length > 3
            ? [48, 32]
            : [32, 44]
          : [20, 30]) {
        for (let i = 0; i < 12; i++) {
          const angle = ((bearing + i) * Math.PI) / 6;

          const x = Math.floor(home.x + Math.cos(angle) * radius),
            z = Math.floor(home.z + Math.sin(angle) * radius);
          const p = landing(
            w,
            c.position,
            x,
            z,
            home.y,
            (q) =>
              reject(q) ||
              this.visits.some((v) => distance(q, v) < 15) ||
              recent.slice(-9).some((v) => distance(q, v) < 11),
            reject,
          );
          if (p) return plan(p, false);
        }
      }
    }
    if (
      this.visits.length &&
      distance(c.position, home) > 5 &&
      !reject(home) &&
      w.safeApproach(home, "supply")
    )
      return plan(home, true);
    if (distance(c.position, home) <= 5 && this.visits.length) this.pause();
  }
  private pause() {
    this.visits = [];
    this.next = Date.now() + 180000;
    this.home = undefined;
  }
  dispatched(a: Walk, recent: Point[] = []) {
    if (a.returning) this.pause();
    else {
      this.visits.push(a.survey);
      recent.push(a.survey);
      if (recent.length > 18) recent.shift();
      this.turn = (this.turn + (this.visits.length === 1 ? 1 : 2)) % 12;
    }
  }
}

// A surface waypoint is only a candidate. The movement controller still
// verifies a path and the next decision uses fresh terrain and threats.
function landing(
  w: World,
  from: Point,
  x: number,
  z: number,
  elevation: number,
  reject: (p: Point) => boolean,
  blocked: (p: Point) => boolean,
) {
  for (let dy = 6; dy >= -8; dy--) {
    const y = Math.floor(elevation) + dy;
    const p = { x, y, z };
    if (
      !/^(?:grass_block|stone|dirt|podzol|gravel|andesite|granite)$/u.test(
        w.block({ ...p, y: y - 1 }) ?? "",
      ) ||
      !/^(?:air|short_grass|fern)$/u.test(w.block(p) ?? "") ||
      w.block({ ...p, y: y + 1 }) !== "air"
    )
      continue;
    if (
      distance(p, from) < 9 ||
      distance(p, from) > 37 ||
      reject(p) ||
      !w.safeApproach?.(p)
    )
      return;
    const steps = Math.ceil(distance(p, from));
    for (let k = 1; k < steps; k++) {
      const q = {
        x: Math.floor(from.x + ((x - from.x) * k) / steps),
        y: Math.floor(from.y + ((y - from.y) * k) / steps),
        z: Math.floor(from.z + ((z - from.z) * k) / steps),
      };
      if (
        blocked(q) ||
        /^(?:water|lava|fire|cactus|powder_snow|unknown)$/u.test(
          w.block(q) ?? "unknown",
        )
      )
        return;
    }
    return p;
  }
}

// Never override a rejected straight route. Every new leg must make
// measurable progress, even when the pathfinder stops short of the target.
export function shelterLeg(
  w: World,
  from: Point,
  home: Point,
  blocked: (p: Point) => boolean,
) {
  const remaining = distance(from, home);
  if (remaining < 18) return;
  const bearing = Math.atan2(home.z - from.z, home.x - from.x);
  for (const radius of [22, 12]) {
    for (const turn of [0, 1, -1, 2, -2, 3, -3]) {
      const angle = bearing + (turn * Math.PI) / 9;
      const p = landing(
        w,
        from,
        Math.floor(from.x + radius * Math.cos(angle)),
        Math.floor(from.z + radius * Math.sin(angle)),
        from.y,
        (q) => distance(q, home) > remaining - 5 || blocked(q),
        blocked,
      );
      if (p) return p;
    }
  }
}
