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
      for (let i = 0; i < 12; i++) {
        const angle = ((this.turn + i) * Math.PI) / 6;
        const radius = this.visits.length === 1 ? 32 : 20;
        const x = Math.floor(home.x + Math.cos(angle) * radius),
          z = Math.floor(home.z + Math.sin(angle) * radius);
        for (let dy = 5; dy >= -5; dy--) {
          const y = Math.floor(home.y) + dy,
            p = { x, y, z };
          if (
            !/^(?:grass_block|stone|dirt|podzol|gravel|andesite|granite)$/u.test(
              w.block({ ...p, y: y - 1 }) ?? "",
            )
          )
            continue;
          if (
            !/^(?:air|short_grass|fern)$/u.test(w.block(p) ?? "") ||
            w.block({ ...p, y: y + 1 }) !== "air"
          )
            continue;
          if (
            distance(p, c.position) < 9 ||
            distance(p, c.position) > 37 ||
            this.visits.some((q) => distance(p, q) < 15) ||
            reject(p) ||
            !w.safeApproach(p)
          )
            break;
          // Ignore destinations across open water, recent loss sites and
          // protected corridors. The movement controller still verifies a path.
          let clear = true;
          for (let k = 1; k < 10; k++) {
            const q = {
              x: Math.floor(c.position.x + ((x - c.position.x) * k) / 10),
              y: Math.floor(c.position.y + ((y - c.position.y) * k) / 10),
              z: Math.floor(c.position.z + ((z - c.position.z) * k) / 10),
            };
            if (
              reject(q) ||
              /^(?:water|lava|fire|cactus|powder_snow|unknown)$/u.test(
                w.block(q) ?? "unknown",
              )
            ) {
              clear = false;
              break;
            }
          }
          if (clear) return plan(p, false);
          break;
        }
      }
    }
    if (
      this.visits.length &&
      distance(c.position, home) > 5 &&
      !reject(home) &&
      w.safeApproach(home)
    )
      return plan(home, true);
    if (distance(c.position, home) <= 5 && this.visits.length) this.pause();
  }
  private pause() {
    this.visits = [];
    this.next = Date.now() + 180000;
    this.home = undefined;
  }
  dispatched(a: Walk) {
    if (a.returning) this.pause();
    else {
      this.visits.push(a.survey);
      this.turn = (this.turn + 2) % 12;
    }
  }
}
