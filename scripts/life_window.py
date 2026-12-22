"""Aggregate private operation evidence. Never print operation arguments or ids."""
import argparse
import json
import sqlite3
from datetime import datetime, timedelta, timezone
from collections import Counter
from pathlib import Path


def stamp(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise ValueError("explicit time zone required")
    return round(t.timestamp() * 1000)


def measure(rows, start, hours=4):
    hour = 3600000
    end = start + hours * hour
    buckets = [Counter(operations=0, active_ms=0, gaps=0, gap_ms=0) for _ in range(hours)]
    seen = {}
    missing = duplicates = 0
    for row in rows:
        try:
            key = row["operationId"]
            body = row["bodyEvidence"]
            a, b = stamp(body["startedAt"]), stamp(body["completedAt"])
            if not key or a > b:
                raise ValueError
            entry = (a, b, row["operation"]["kind"], row["status"],
                     "試掘" in (row.get("purpose") or ""), body.get("sameLife"),
                     body.get("reasonCode"))
        except (KeyError, TypeError, ValueError, AttributeError):
            missing += 1
            continue
        if key in seen:
            duplicates += 1
            if seen[key] != entry:
                missing += 1
            continue
        seen[key] = entry
    last = None
    probe = False
    longest = 0
    failures = Counter()
    for a, b, kind, status, sample, same, reason in sorted(seen.values(), key=lambda v: v[1]):
        if not start <= b < end:
            continue
        bucket = buckets[(b - start) // hour]
        bucket.update(["operations", status, kind])
        if same is False:
            bucket["life_interruptions"] += 1
        if probe and kind == "collect_item":
            bucket["attempts"] += 1
            if status == "successful" and same is True:
                bucket["picked"] += 1
            else:
                failures[reason if reason in ("pickup_out_of_range", "path_timeout") else "other"] += 1
        probe = kind == "dig" and sample
        if probe:
            bucket["samples"] += 1
    for a, b, *_ in sorted(seen.values()):
        if b < start or a >= end:
            continue
        a, b = max(start, a), min(end, b)
        if last is None:
            first = a - start
        elif a - last >= 60000:
            target = buckets[(last - start) // hour]
            target["gaps"] += 1
            target["gap_ms"] += a - last
            longest = max(longest, a - last)
        cursor = max(a, last or a)
        while cursor < b:
            i = (cursor - start) // hour
            stop = min(b, start + (i + 1) * hour)
            buckets[i]["active_ms"] += stop - cursor
            cursor = stop
        last = max(last or b, b)
    total = sum(buckets, Counter())
    goals = (last is not None and not missing and not total["life_interruptions"]
             and total["gaps"] <= 20 and total["gap_ms"] <= 3600000
             and total["attempts"] >= 7 and total["picked"] * 10 >= total["attempts"] * 9)
    return dict(hours=buckets, total=total, longest_ms=longest, missing=missing,
                duplicates=duplicates, pickup_failures=failures,
                leading_ms=first if last is not None else None,
                trailing_ms=end-last if last is not None else None,
                timing_and_pickup_only=goals, requires_world_review=True)


def episodes(db, begin, finish):
    # Include operations crossing the end. Do not count their completion.
    def iso(ms):
        return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    for (data,) in db.execute(
        "SELECT metadata_json FROM companion_memories WHERE kind='episode' "
        "AND created_at>=? AND created_at<? ORDER BY created_at",
        (iso(begin), iso(finish + timedelta(hours=1).total_seconds()*1000)),
    ):
        try:
            yield json.loads(data)["outcome"]
        except (ValueError, KeyError, TypeError):
            yield {}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("database", type=Path)
    parser.add_argument("start")
    args = parser.parse_args()
    t = stamp(args.start)
    with sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        print(json.dumps(measure(episodes(db, t, t + 14400000), t)))
