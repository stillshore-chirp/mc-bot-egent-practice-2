import Database from "better-sqlite3";
import { z } from "zod";
import { deathRecord, notice } from "./death-evidence.js";

const instant = z.int().min(0).max(8640000000000000);
const date = (value: number) => new Date(value).toISOString();
const rowSchema = z.object({
  payload: z.string(),
  notice: z.string().nullable(),
  respawn: instant.nullable(),
});

// Never fall back to another case. Only output the strictly typed projection,
// even when the source was written by a newer version or is corrupted.
export function deathReport(path: string, at?: number) {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='death_evidence'",
        )
        .get()
    )
      return { status: "unavailable" as const };
    if (at === undefined) {
      const rows = z
        .array(z.object({ at: instant }))
        .parse(
          db
            .prepare("SELECT at FROM death_evidence ORDER BY seq DESC LIMIT 64")
            .all(),
        );
      return { status: "index" as const, deaths: rows.map((x) => date(x.at)) };
    }
    const raw = db
      .prepare("SELECT payload,notice,respawn FROM death_evidence WHERE at=?")
      .get(instant.parse(at));
    if (!raw) return { status: "missing" as const };
    const row = rowSchema.parse(raw);
    const data = deathRecord.parse(JSON.parse(row.payload));
    const correction =
      row.notice === null ? null : notice.parse(JSON.parse(row.notice));
    if (
      data.at !== at ||
      data.entries.some((item) => item.at > at || item.at < at - 30000) ||
      (data.active && data.active.started > at) ||
      (row.respawn !== null && row.respawn < at) ||
      (correction &&
        (correction.at < at ||
          correction.cause.evidence !== "death_notification"))
    )
      return { status: "invalid" as const };
    return {
      status: "found" as const,
      ...data,
      deathAt: date(at),
      correction,
      respawn: row.respawn,
      entries: data.entries.map((item) => ({
        ...item,
        relativeMs: item.at - at,
      })),
    };
  } finally {
    db.close();
  }
}
