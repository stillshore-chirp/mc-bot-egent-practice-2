import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../minecraft/player-body.js";
import type { Worksite } from "../minecraft/worksite.js";

interface Point {
  x: number;
  y: number;
  z: number;
}
const rock = (name: string | null) =>
  !!name &&
  /^(?:stone|andesite|diorite|granite|tuff|deepslate|calcite)$/.test(name);
const air = (name: string | null) => name === "air" || name === "cave_air";
const up = (p: Point, dy: number) => ({ ...p, y: p.y + dy });
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y && a.z === b.z;

function clear(map: Worksite, p: Point) {
  return air(map.cell(p)) && air(map.cell(up(p, 1)));
}

// A short, life-local record of cells actually occupied outbound. No guessing
// between path nodes and no excavation based on a saved project after restart.
export class ReturnTrail {
  private readonly cells: Point[] = [];
  private lastStep = 0;
  private digs = 0;
  blocked = false;
  remember(p: Point) {
    const prev = this.cells.at(-1);
    if (prev && same(prev, p)) return;
    this.cells.push({ ...p });
    if (this.cells.length > 48) this.cells.shift();
    this.lastStep = Date.now();
  }

  next(
    view: PlayerBodyObservation,
    map: Worksite,
  ): PlayerOperation | undefined {
    const { self, perception } = view;
    if (
      !this.blocked ||
      this.digs >= 4 ||
      Date.now() - this.lastStep > 120000 ||
      !self.health ||
      self.health < 12 ||
      self.inWater ||
      self.inLava ||
      self.onFire ||
      self.suffocating ||
      perception.nearbyHostiles?.entities.length !== 0 ||
      perception.entities.some((e) => e.isPlayer && e.distance < 6)
    )
      return;
    const pos = self.position;
    const here = {
      x: Math.floor(pos.x),
      y: Math.floor(pos.y),
      z: Math.floor(pos.z),
    };
    const trail = this.cells.slice().reverse();
    const start = trail.findIndex((p) => same(p, here));
    if (start < 0) return;
    const segment = trail.slice(start, start + 8);
    const first = segment[1];
    if (!first) return;
    const dx = first.x - here.x,
      dz = first.z - here.z;
    if (Math.abs(dx) + Math.abs(dz) !== 1) return;
    const step = (i: number) => ({
      x: here.x + i * dx,
      y: here.y,
      z: here.z + i * dz,
    });
    const move = (i: number): PlayerOperation => {
      const p = step(i);
      return {
        kind: "move_to",
        position: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 },
        range: 0.5,
      };
    };
    for (let i = 0; i < segment.length; i++) {
      const p = segment[i];
      if (!p || !same(p, step(i)) || !rock(map.cell(up(p, -1)))) return;
      if (clear(map, p)) {
        if (i === 6 && this.digs === 0) return move(5);
        continue;
      }
      if (i === 0) return;
      if (i >= 4) return move(i - 2);
      // A known gap immediately behind a thin obstruction, stable support,
      // and only air or ordinary rock around the entire opening are required.
      for (let j = i; j <= i + 2; j++) {
        const cell = segment[j];
        if (!cell || !same(cell, step(j)) || !rock(map.cell(up(cell, -1))))
          return;
        if (clear(map, cell)) {
          const target = air(map.cell(up(p, 1))) ? p : up(p, 1);
          if (
            !view.perception.blocks.some(
              (b) => same(b.position, target) && b.name === map.cell(target),
            )
          ) {
            return {
              kind: "look",
              target: {
                x: target.x + 0.5,
                y: target.y + 0.5,
                z: target.z + 0.5,
              },
            };
          }
          return { kind: "dig", position: target };
        }
        if (j === i + 2) return;
        for (const [x, z] of [
          [0, 0],
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          for (let y = 0; y <= 2; y++) {
            const name = map.cell({
              x: cell.x + x,
              y: cell.y + y,
              z: cell.z + z,
            });
            if (!air(name) && !rock(name)) return;
          }
        }
      }
    }
    return;
  }

  dispatched() {
    this.digs++;
  }
}
