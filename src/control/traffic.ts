import { compareRoad, type RoadMap, type Comparison } from "./road-review.js";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  stepLimit,
  type Footfall,
  type Trail,
} from "../minecraft/footfalls.js";
import type { Point } from "../minecraft/survey.js";

const lifetime = 4 * 60 * 60 * 1000;
// Frequent short advances in a gallery otherwise evict the return trips
// within half an hour. Keep the same time bound and review cadence.
const legs = 384;
const coordinate = z.number().int().min(-30000000).max(30000000);
const saved = z
  .array(
    z.tuple([
      coordinate,
      coordinate,
      coordinate,
      z.number().int().min(0).max(1200),
    ]),
  )
  .max(stepLimit);

const point = ([x, y, z]: Footfall): Point => ({ x, y, z });
const tile = ([x, y, z]: Footfall) => [x, y, z].join(",");
const distance = (a: Footfall, b: Footfall) =>
  Math.hypot(a[0] - b[0], a[2] - b[2]);
export interface Crossing {
  kind: "step" | "detour";
  from: Point;
  to: Point;
  forward: number;
  reverse: number;
  ms: number;
  blocks: number;
  climbs: number;
  excessMs: number;
  last: number;
  // Latest measured walk, in its actual direction, not a hypothetical path.
  witness: Footfall[];
  // Endpoints of successful operations containing this exact ascent.
  // They do not supply elapsed time or fill gaps in the sampled route.
  journeys?: { start: Point; end: Point }[];
}

// Group exact pairs of witnessed landings. A loop or repeated jitter in
// one operation is not evidence of multiple journeys. Never connect runs.
function accumulate(
  groups: Map<string, Crossing>,
  journeys: Map<string, number>,
  steps: Footfall[],
  at: number,
) {
  const seen = new Set<string>();
  for (const [i, a] of steps.entries()) {
    let blocks = 0,
      ms = 0,
      climbs = 0;
    const start = tile(a);
    const visited = new Set([start]);
    for (let k = i + 1; k <= i + 16; k++) {
      const b = steps[k],
        p = steps[k - 1];
      if (
        !b ||
        !p ||
        !b[3] ||
        Math.max(Math.abs(b[0] - p[0]), Math.abs(b[2] - p[2])) !== 1 ||
        Math.abs(b[1] - p[1]) > 1
      )
        break;
      const end = tile(b);
      if (visited.has(end)) break;
      visited.add(end);
      ms += b[3];
      blocks += distance(p, b);
      if (b[1] > p[1]) climbs++;
      const direct = distance(a, b);
      const step = k === i + 1 && a[1] !== b[1];
      // Short turns and ordinary grid diagonals are not detours.
      if (
        !step &&
        (direct < 2 || blocks - direct < 2.5 || blocks < direct * 1.5)
      )
        continue;
      const kind = step ? "step" : "detour";
      const forward = start < end;
      const key =
        kind + "/" + (forward ? start + "/" + end : end + "/" + start);
      if (seen.has(key)) continue;
      seen.add(key);
      const group: Crossing = groups.get(key) ?? {
        kind,
        from: point(forward ? a : b),
        to: point(forward ? b : a),
        forward: 0,
        reverse: 0,
        ms: 0,
        blocks: 0,
        climbs: 0,
        excessMs: 0,
        last: 0,
        witness: steps.slice(i, k + 1),
      };
      const first = steps[0],
        last = steps.at(-1);
      if (step && climbs === 1 && first && last && steps.length < stepLimit) {
        // Two identical endpoint pairs suffice for onWay. Other routes
        // over this rise must not evict the evidence for a bend.
        const pair = key + "/" + tile(first) + "/" + tile(last);
        const count = journeys.get(pair) ?? 0;
        if (count < 2) {
          journeys.set(pair, count + 1);
          (group.journeys ??= []).push({
            start: point(first),
            end: point(last),
          });
        }
      }
      if (forward) group.forward++;
      else group.reverse++;
      group.ms += ms;
      group.blocks += blocks;
      group.climbs += climbs;
      group.last = Math.max(group.last, at);
      // Reference only: level walking at about 4.3 blocks/s. This is not
      // a claim that a straight line is passable or can be constructed.
      group.excessMs += Math.max(0, ms - Math.round((1000 * direct) / 4.3));
      groups.set(key, group);
    }
  }
}

export class Traffic {
  constructor(private readonly db: Database.Database) {}
  record(trail: Trail, at = Date.now()) {
    const { dimension, steps, gaps } = trail;
    try {
      this.db.transaction(() => {
        this.db
          .prepare(
            "INSERT INTO travel_legs(at,dimension,steps,gaps) VALUES(?,?,?,?)",
          )
          .run(at, dimension, JSON.stringify(steps), gaps);
        this.db
          .prepare(
            "DELETE FROM travel_legs WHERE seq <= (SELECT max(seq) FROM travel_legs) - ? OR at < ?",
          )
          .run(legs, at - lifetime);
      })();
    } catch {
      // Observation is optional. Do not turn a successful move into a retry.
      return false;
    }
    return true;
  }
  // Persist the watermark along with the result so a restart neither
  // replays every leg nor freezes a decision when fresh walks arrive.
  review(
    dimension: string,
    map: RoadMap,
    now = Date.now(),
  ): Comparison[] | undefined {
    try {
      const latest = this.db
        .prepare<[string], { at: number; leg: number }>(
          "SELECT at,leg FROM road_reviews WHERE dimension=? ORDER BY seq DESC LIMIT 1",
        )
        .get(dimension);
      if (latest && latest.at <= now && now - latest.at < 45000) return;
      const leg = this.db
        .prepare<[string, number, number], { seq: number }>(
          "SELECT seq FROM travel_legs WHERE dimension=? AND at BETWEEN ? AND ? ORDER BY seq DESC LIMIT 1",
        )
        .get(dimension, now - lifetime, now);
      if (!leg || leg.seq === latest?.leg) return;
      const { candidates } = this.read(dimension, now);
      // Compare the busiest bends and steps independently. A single
      // winding road should not crowd out every heavily used slope.
      const take = (kind: Crossing["kind"], limit: number) =>
        candidates.filter((c) => c.kind === kind).slice(0, limit);
      const comparisons = [...take("detour", 4), ...take("step", 24)].map((c) =>
        compareRoad(c, map),
      );
      this.db.transaction(() => {
        this.db
          .prepare(
            "INSERT INTO road_reviews(at,dimension,leg,comparisons) VALUES(?,?,?,?)",
          )
          .run(now, dimension, leg.seq, JSON.stringify(comparisons));
        this.db
          .prepare(
            "DELETE FROM road_reviews WHERE seq <= (SELECT max(seq) FROM road_reviews) - 64 OR at < ?",
          )
          .run(now - lifetime);
      })();
      return comparisons;
    } catch {
      // A missing world or an unavailable archive must not retry a move.
      return;
    }
  }
  read(dimension: string, now = Date.now()) {
    const rows = this.db
      .prepare<
        [string, number, number, number],
        { steps: string; at: number; gaps: number }
      >(
        "SELECT steps,at,gaps FROM travel_legs WHERE dimension=? AND at BETWEEN ? AND ? ORDER BY seq DESC LIMIT ?",
      )
      .all(dimension, now - lifetime, now, legs);
    const groups = new Map<string, Crossing>();
    const journeys = new Map<string, number>();
    let samples = 0,
      gaps = 0,
      invalid = 0;
    for (const row of rows) {
      try {
        const steps = saved.parse(JSON.parse(row.steps));
        samples += steps.length;
        gaps += row.gaps;
        accumulate(groups, journeys, steps, row.at);
      } catch {
        invalid++;
      }
    }
    const ranked = [...groups.values()]
      .filter((s) => s.forward + s.reverse >= 2 && s.excessMs > 0)
      .sort((a, b) => b.excessMs - a.excessMs || b.last - a.last);
    // Shifted windows on the same bend can crowd out every other road.
    // Keep the highest burden first. Never add the hidden counts to it.
    const covered = new Set<string>();
    const candidates = ranked.filter((candidate) => {
      if (candidate.kind === "step") return true;
      const edges: string[] = [];
      let prior: string | undefined;
      for (const cell of candidate.witness) {
        const next = tile(cell);
        if (prior)
          edges.push(prior < next ? prior + "/" + next : next + "/" + prior);
        prior = next;
      }
      if (
        edges.filter((edge) => covered.has(edge)).length * 3 >=
        edges.length * 2
      )
        return false;
      for (const edge of edges) covered.add(edge);
      return true;
    });
    return {
      legs: rows.length,
      samples,
      gaps,
      invalid,
      overlap: ranked.length - candidates.length,
      candidates,
    };
  }
}
