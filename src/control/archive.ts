import type Database from "better-sqlite3";
import type { RoadTrip } from "./roadwork.js";
import type { Provisioner } from "./provision.js";
import type { Reading } from "./outcomes.js";
type Decision = Provisioner["decisions"][number];
interface Report {
  road?: RoadTrip["report"];
  result: string;
  transition?: "地下から地表へ";
  after: Reading | null;
  operations: { id: string; kind: string; status: string }[];
  ended: number;
}

// Observation only. A missing row must never veto a retreat or authorize a retry.
export class Archive {
  private lost = 0;
  private readonly boot = Date.now();
  constructor(private db: Database.Database) {}
  add(row: Decision, before: Reading) {
    try {
      const result = this.db
        .prepare(
          "INSERT INTO life_decisions(at,boot,missed,payload) VALUES(?,?,?,?)",
        )
        .run(
          row.at,
          this.boot,
          this.lost,
          JSON.stringify({ ...row, before, version: 1 }),
        );
      this.lost = 0;
      const id = Number(result.lastInsertRowid);
      if (id % 128 === 0)
        this.db
          .prepare("DELETE FROM life_decisions WHERE seq<=? OR at<?")
          .run(id - 30000, row.at - 7 * 86400000);
      return id;
    } catch {
      this.lost++;
      return;
    }
  }
  finish(id: number, report: Report) {
    try {
      if (
        !this.db
          .prepare(
            "UPDATE life_decisions SET report=? WHERE seq=? AND report IS NULL",
          )
          .run(JSON.stringify(report), id).changes
      )
        this.lost++;
    } catch {
      this.lost++;
    }
  }
  read(from: number, after?: number) {
    const end = from + 300000;
    // Multiple selections can share a millisecond. Never advance by time
    // alone or silently start over after the retention limit drops a page.
    const previous =
      after === undefined
        ? undefined
        : this.db
            .prepare<[number, number, number], { at: number; boot: number }>(
              "SELECT at,boot FROM life_decisions WHERE seq=? AND at>=? AND at<?",
            )
            .get(after, from, end);
    if (after !== undefined && !previous) throw Error("Expired history page");
    const rows = this.db
      .prepare<
        [number, number, number],
        {
          at: number;
          seq: number;
          boot: number;
          missed: number;
          payload: string;
          report: string | null;
        }
      >(
        "SELECT at,seq,boot,missed,payload,report FROM life_decisions WHERE (at,seq)>(?,?) AND at<? ORDER BY at,seq LIMIT 251",
      )
      .all(previous?.at ?? from, after ?? 0, end);
    const truncated = rows.length > 250;
    return {
      lost: this.lost,
      truncated,
      next: truncated ? rows[249]?.seq : undefined,
      previous,
      entries: rows.slice(0, 250).map((r) => {
        const v = JSON.parse(r.payload) as Decision & {
          before: Reading;
          version: number;
        };
        const report = r.report ? (JSON.parse(r.report) as Report) : null;
        return {
          at: r.at,
          boot: r.boot,
          missed: r.missed,
          stage: v.stage,
          reason: v.reason,
          checks: v.checks,
          omitted: v.omitted,
          route: v.route,
          op: v.op,
          retry: v.retry,
          review: v.review,
          before: v.before,
          after: report?.after,
          result: report?.result,
          transition: report?.transition,
          operations: report?.operations.map((o) => ({
            kind: o.kind,
            status: o.status,
          })),
        };
      }),
    };
  }
}
