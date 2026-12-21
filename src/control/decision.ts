// One evaluation of the deterministic supply planner. Nothing here can
// schedule work, retain live world objects or trigger a new world query.
export interface Check {
  area: string;
  detail: string;
  blocked: boolean;
  count: number;
  until?: number;
}
export class DecisionChecks {
  readonly rows: Check[] = [];
  omitted = 0;

  add(area: string, detail: string, blocked = false, until?: number) {
    const match = this.rows.find(
      (row) =>
        row.area === area &&
        row.detail === detail &&
        row.blocked === blocked &&
        row.until === until,
    );
    if (match) match.count++;
    else if (this.rows.length < 24)
      this.rows.push({
        area,
        detail,
        blocked,
        count: 1,
        ...(until ? { until } : {}),
      });
    else this.omitted++;
  }

  reject(area: string, detail: string, until?: number) {
    this.add(area, detail, true, until);
    return false;
  }
}
