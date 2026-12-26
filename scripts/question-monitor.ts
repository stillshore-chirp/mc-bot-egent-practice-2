// Read the persisted queue without opening CompanionStore (which performs
// migrations/recovery). The output is safe to compare across local snapshots.
import { DatabaseSync } from "node:sqlite";
import { roomSchema } from "../src/control/model.js";
import { questionHealth } from "../src/control/question-health.js";

function inspect(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT payload FROM companion_room WHERE id=1")
      .get();
    if (typeof row?.payload !== "string") throw Error();
    // Startup defaults would turn a missing collection into a clean bill of health.
    const raw: unknown = JSON.parse(row.payload);
    if (
      !raw ||
      typeof raw !== "object" ||
      !("jobs" in raw && "messages" in raw)
    )
      throw Error();
    const state = roomSchema.parse(raw);
    const messages = new Map(state.messages.map((m) => [m.id, m]));
    let missingRoots = 0,
      conflictingRoots = 0,
      crossChannel = 0;
    for (const m of state.messages) {
      if (m.from !== "owner" || m.thread === null || m.channel === "note")
        continue;
      const root = messages.get(m.thread);
      // Retention can remove an older root. Absence alone is not a broken reply.
      if (m.thread >= m.id) conflictingRoots++;
      else if (!root) missingRoots++;
      else if ((root.channel ?? "dashboard") !== (m.channel ?? "dashboard"))
        crossChannel++;
    }
    const now = Date.now();
    const { oldestAt, ...counts } = questionHealth(state, now);
    // The notifications tab also counts conversations with no mission.
    // Never attribute a pending proposal to a job by comparing its wording.
    const consultations = state.messages.filter(
      (m) =>
        m.job === null &&
        m.from !== "owner" &&
        !m.resolved &&
        (m.topic === "question" || m.proposal !== null || !!m.approval),
    );
    const overdueConsultations = consultations.filter(
      (m) => now - m.at >= 15 * 60_000,
    ).length;
    console.log(
      JSON.stringify({
        ...counts,
        missingRoots,
        conflictingRoots,
        crossChannel,
        consultations: consultations.length,
        overdueConsultations,
        oldestMinutes:
          oldestAt === null ? null : Math.floor((now - oldestAt) / 60000),
      }),
    );
    if (
      conflictingRoots ||
      counts.broken ||
      counts.repeated ||
      counts.stale ||
      overdueConsultations
    )
      process.exitCode = 1;
  } finally {
    db.close();
  }
}
try {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3) throw Error();
  inspect(path);
} catch {
  console.error(
    "Cannot inspect the saved queue. Supply one readable companion database.",
  );
  process.exitCode = 2;
}
