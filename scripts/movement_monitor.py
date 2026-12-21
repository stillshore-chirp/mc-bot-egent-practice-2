"""Read-only move_to diagnostics. Never emit locations, purposes or journal text."""
import argparse
import datetime as dt
import json
import math
from pathlib import Path
import sqlite3
import statistics
import sys
import time
from collections import Counter

UTC = dt.timezone.utc
STATUSES = ("successful", "failed", "unverified", "cancelled", "interrupted")
SURVEYS = ("食料と鉄を探す", "露出した岩場を調査", "鉄と食料の探索を別の方面から再開")
MISSES = ("failed", "unverified")
DEPARTURE = ("aboveFromLevel", "aboveFromSlope", "aboveFromUnknown")


def iso(t):
    return t.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def instant(value):
    t = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise ValueError()
    return t.astimezone(UTC)


def xyz(p):
    if not isinstance(p, dict):
        return None
    values = tuple(p.get(k) for k in "xyz")
    if all(type(v) in (int, float) and abs(v) <= 32_000_000 for v in values):
        return values


def sample(path, start, end, threshold=2):
    # One consistent WAL snapshot. Release the read transaction before sleeping.
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
    try:
        db.execute("PRAGMA query_only = ON")
        db.execute("BEGIN")
        state = db.execute("SELECT json_extract(payload_json,'$.outcomeRetention') "
                           "FROM companion_runtime_state WHERE singleton_id=1").fetchone()
        retention = json.loads(state[0]) if state and state[0] else None
        rows = db.execute("SELECT recorded_at,payload_json FROM companion_journal "
                          "WHERE kind='outcome' AND recorded_at>=? AND recorded_at<? "
                          "ORDER BY recorded_at,journal_id", (iso(start), iso(end))).fetchall()
    finally:
        db.close()
    coverage = "unknown"
    if retention:
        through = retention.get("evictedThrough")
        gap = start < instant(retention["coverageFrom"]) or (through and start <= instant(through))
        coverage = "partial" if gap else "retained"
    groups = {}
    total = Counter()
    invalid = missing = 0
    for at, payload in rows:
        try:
            o = json.loads(payload)
            op = o["operation"]
            if op["kind"] != "move_to":
                continue
            status = o["status"]
            if status not in STATUSES:
                raise ValueError()
            t = instant(at)
            b = o.get("bodyEvidence") or {}
            dim = (b.get("before") or {}).get("dimension")
            target = xyz(op.get("position"))
            after = b.get("after") or {}
            actual = xyz(after.get("position"))
            purpose = o.get("purpose") or ""
            if not isinstance(purpose, str):
                raise ValueError()
            category = "other_move"
            if "修繕箇所の脇に足場を確保" in purpose:
                category = "repair_stance"
            elif any(label in purpose for label in SURVEYS):
                category = "prospecting"
            if not isinstance(dim, str) or not dim or not target:
                raise ValueError()
            comparable = actual and after.get("dimension") == dim and b.get("sameLife") is True
        except (KeyError, ValueError, TypeError, AttributeError, OverflowError, RecursionError):
            invalid += 1
            continue
        total[status] += 1
        g = groups.setdefault((dim, target, category), {
            "first": iso(t), "counts": Counter(), "vertical": [], "horizontal": [],
            "above": 0, **dict.fromkeys(DEPARTURE, 0), "missesSinceSuccess": 0, "relapses": 0,
            "category": category})
        g["last"] = iso(t)
        g["counts"][status] += 1
        if status == "successful":
            g["missesSinceSuccess"] = 0
        if status not in MISSES:
            continue
        if g["counts"]["successful"] and not g["missesSinceSuccess"]:
            g["relapses"] += 1
        g["missesSinceSuccess"] += 1
        if not comparable:
            missing += 1
            continue
        dx, dy, dz = (a - b for a, b in zip(actual, target))
        h = math.hypot(dx, dz)
        g["vertical"].append(dy)
        g["horizontal"].append(h)
        if h <= 1 and dy >= 2:
            g["above"] += 1
            # Compare the departure and target cells in the same outcome.
            # A missing start still contributes to the observed end count.
            origin = xyz(b["before"].get("position"))
            if not origin:
                g["aboveFromUnknown"] += 1
            elif abs(math.floor(origin[1]) - math.floor(target[1])) <= 1:
                g["aboveFromLevel"] += 1
            else:
                g["aboveFromSlope"] += 1
    by_category = {}
    repeated = []
    for g in groups.values():
        g["misses"] = sum(g["counts"][k] for k in MISSES)
        c = by_category.setdefault(g["category"], Counter())
        c["targets"] += 1
        c["misses"] += g["misses"]
        c["successful"] += g["counts"]["successful"]
        c["repeatArrivals"] += max(0, g["counts"]["successful"] - 1)
        for k in ("above", *DEPARTURE):
            c[k] += g[k]
        if g["misses"] < threshold:
            continue
        g["measured"] = len(g["vertical"])
        for k in ("horizontal", "vertical"):
            values = g.pop(k)
            g[k + "Median"] = round(statistics.median(values), 2) if values else None
        repeated.append(g)
    repeated.sort(key=lambda g: (-g["misses"], g["first"]))
    return {"coverage": coverage, "byCategory": by_category, "invalid": invalid, "unmeasuredMisses": missing,
            "outcomes": len(rows), "moves": dict(total), "targets": len(groups),
            "repeatCount": len(repeated), "repeated": repeated}


def monitor(path, minutes, end, threshold, interval):
    previous = None
    while True:
        until = end or dt.datetime.now(UTC)
        start = until - dt.timedelta(minutes=minutes)
        report = sample(path, start, until, threshold)
        if report != previous:
            print(json.dumps(dict(report, start=iso(start), end=iso(until)),
                             separators=(",", ":")), flush=True)
            previous = report
        if not interval:
            return
        time.sleep(interval)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=Path("data/companion.sqlite"))
    parser.add_argument("--minutes", type=int, default=60)
    parser.add_argument("--min-misses", type=int, default=2)
    parser.add_argument("--watch", type=int, default=0, help="seconds between reads (>=10)")
    parser.add_argument("--until", help="exclusive end time, ISO 8601 with timezone")
    args = parser.parse_args()
    if (not 1 <= args.minutes <= 10080 or args.min_misses < 1 or
            (args.watch and (args.watch < 10 or args.until))):
        parser.error("invalid window, threshold or watch options")
    try:
        monitor(args.db, args.minutes, instant(args.until) if args.until else None,
                args.min_misses, args.watch)
    except KeyboardInterrupt:
        return 0
    except (sqlite3.Error, OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError):
        print("Movement history unavailable. Check time, store path and schema.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
