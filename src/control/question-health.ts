import type { RoomState } from "./model.js";

// Kept independent of the current mission and the browser polling rate.
// Durations signal a review opportunity, never consent or a retry deadline.
export function questionHealth(s: RoomState, now: number) {
  const pending = new Set(
    s.jobs.filter((j) => j.status === "waiting").map((j) => j.id),
  );
  const open = new Map<number, number>();
  const recent = new Map<number, Set<string>>();
  const repeated = new Set<number>();
  const stale = new Set<number>();
  let oldestAt: number | null = null;
  for (const m of s.messages) {
    if (
      m.job === null ||
      m.from === "owner" ||
      m.topic !== "question" ||
      m.at > now
    )
      continue;
    if (!m.resolved) {
      open.set(m.job, (open.get(m.job) ?? 0) + 1);
      oldestAt = Math.min(oldestAt ?? m.at, m.at);
      if (now - m.at >= 15 * 60_000) stale.add(m.job);
    }
    if (now - m.at > 60 * 60_000) continue;
    const seen = recent.get(m.job) ?? new Set<string>();
    const key = JSON.stringify([m.text, m.approval]);
    if (seen.has(key)) repeated.add(m.job);
    seen.add(key);
    recent.set(m.job, seen);
  }
  const broken = new Set<number>();
  for (const id of pending) if (open.get(id) !== 1) broken.add(id);
  for (const id of open.keys()) if (!pending.has(id)) broken.add(id);
  // Return aggregates only. No conversation, job titles or approval keys.
  return {
    waiting: pending.size,
    oldestAt,
    stale: stale.size,
    repeated: repeated.size,
    broken: broken.size,
  };
}
