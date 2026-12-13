import { setTimeout as pause } from "node:timers/promises";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import { readServerPosition, readScore } from "./server-checks.js";
export interface Point {
  x: number;
  y: number;
  z: number;
}
export interface Crossing {
  name: string;
  start: Point;
  end: Point;
  // For controlled courses only. This is used for scoring, never for navigation.
  bridgeSide?: number;
}
export interface Sample extends Point {
  ms: number;
}
export const horizontal = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.z - b.z);
export function reached(a: Point, b: Point) {
  return (
    Math.floor(a.x) === Math.floor(b.x) &&
    Math.floor(a.z) === Math.floor(b.z) &&
    Math.abs(a.y - b.y) < 0.25
  );
}
export function measure(course: Crossing, reverse: boolean, points: Sample[]) {
  const from = reverse ? course.end : course.start,
    to = reverse ? course.start : course.end;
  const span = horizontal(from, to);
  let anchor = points[0] ?? { ...from, ms: 0 },
    previous = anchor;
  let walked = 0,
    backtrack = 0,
    longest = 0,
    startMs = 0,
    gap = 0,
    peak = from.y,
    low = from.y,
    limit = 0,
    crossed = 0,
    side = 0,
    invalid = false,
    offRoute = false,
    stillMs = 0;
  for (const p of points) {
    const dx = p.x - previous.x,
      dz = p.z - previous.z,
      dt = p.ms - previous.ms;
    walked += Math.hypot(dx, dz);
    gap = Math.max(gap, dt);
    const progress =
      ((p.x - from.x) * (to.x - from.x) + (p.z - from.z) * (to.z - from.z)) /
      span;
    if (progress < limit - 0.1)
      backtrack = Math.max(backtrack, limit - progress);
    limit = Math.max(limit, progress);
    longest = Math.max(longest, p.ms - anchor.ms);
    if (horizontal(anchor, p) >= 0.38 || Math.abs(anchor.y - p.y) > 1.3) {
      anchor = p;
      if (!startMs) startMs = p.ms;
    }
    // The server may publish a burst after returning an unchanged position.
    // Credit at most 300 ms of that delay, never a full gap across the ravine.
    const step = Math.hypot(dx, dz),
      rise = Math.abs(p.y - previous.y);
    if (
      ![p.ms, p.x, p.y, p.z].every(Number.isFinite) ||
      dt < 0 ||
      step > Math.min(4, (dt + stillMs) * 0.009 + 1.6) ||
      rise > Math.min(3.5, (dt + stillMs) * 0.024 + 1.5)
    )
      invalid = true;
    stillMs = step + rise < 0.001 ? Math.min(stillMs + dt, 300) : 0;
    if (course.bridgeSide !== undefined && p.x >= 13 && p.x < 17) {
      side ||= Math.sign(p.z - 0.5);
      if (
        (p.z - 0.5) * side < 2.45 ||
        p.y < 284.9 ||
        (course.bridgeSide !== 0 && side !== course.bridgeSide)
      )
        offRoute = true;
      crossed++;
    }
    peak = Math.max(peak, p.y);
    low = Math.min(low, p.y);
    previous = p;
  }
  const ms = previous.ms,
    ratio = walked / span;
  const failure =
    points.length < 8 || gap > 1250 || invalid
      ? "samples"
      : !reached(points[0] ?? previous, from) || !reached(previous, to)
        ? "endpoint"
        : course.bridgeSide !== undefined &&
            (offRoute ||
              !crossed ||
              low < Math.min(from.y, to.y) - 0.5 ||
              peak - low < 5)
          ? "crossing"
          : !startMs || startMs > 2200
            ? "start"
            : longest > 2500
              ? "stall"
              : ratio > 1.8 || walked < span - 1.5
                ? "detour"
                : backtrack > (course.bridgeSide !== undefined ? 3 : 8)
                  ? "reversal"
                  : ms > 25000
                    ? "slow"
                    : "";
  return {
    ms,
    startMs,
    longest,
    gap,
    ratio: +ratio.toFixed(2),
    backtrack: +backtrack.toFixed(2),
    climb: +(peak - low).toFixed(1),
    samples: points.length,
    side,
    failure,
  };
}
export interface Leg extends ReturnTypeOfMeasure {
  success: boolean;
  updates: number;
}
type ReturnTypeOfMeasure = ReturnType<typeof measure>;
export async function travel(
  r: LocalRcon,
  body: PlayerBody,
  player: string,
  course: Crossing,
  reverse: boolean,
) {
  const controller = new AbortController();
  let updates = 0;
  const state = { unsafe: false, done: false };
  const trace: Sample[] = [{ ...(await readServerPosition(r, player)), ms: 0 }];
  const detach = body.onEvent((e) => {
    if (e.type === "operation_path_updated") updates++;
    if (
      [
        "bot_death",
        "bot_respawn",
        "bot_damaged",
        "disconnected",
        "reconnected",
      ].includes(e.type)
    )
      state.unsafe = true;
  });
  const destination = reverse ? course.start : course.end;
  const start = performance.now();
  const outcome = body
    .execute(
      { kind: "move_to", position: destination, range: 0.5 },
      controller.signal,
    )
    .then(
      (result) => {
        state.done = true;
        return result;
      },
      () => {
        state.done = true;
        return undefined;
      },
    );
  try {
    do {
      await pause(90);
      const p = await readServerPosition(r, player);
      const ms = Math.round(performance.now() - start);
      trace.push({ ...p, ms });
      if (
        ms > 25000 ||
        state.unsafe ||
        p.y < Math.min(course.start.y, course.end.y) - 8
      )
        controller.abort();
    } while (!state.done);
    const result = await outcome;
    if (!result || result.recoveryRequired)
      throw new Error("Movement did not settle");
    for (let i = 0; i < 3; i++) {
      await pause(100);
      trace.push({
        ...(await readServerPosition(r, player)),
        ms: Math.round(performance.now() - start),
      });
    }
    const stats = measure(course, reverse, trace);
    if (
      state.unsafe ||
      (await readScore(r, player, "damage")) !== 0 ||
      (await readScore(r, player, "loss")) !== 0
    )
      stats.failure = "harm";
    else if (
      result.sameLife !== true ||
      result.status !== "successful" ||
      !result.after ||
      !reached((await body.observe()).self.position, destination)
    )
      stats.failure =
        result.status === "successful" ? "unconfirmed" : result.status;
    return { ...stats, success: !stats.failure, updates };
  } finally {
    detach();
    controller.abort();
    await outcome;
  }
}
