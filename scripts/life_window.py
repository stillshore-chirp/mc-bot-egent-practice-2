"""Aggregate private operation evidence. Never print operation arguments or ids."""
import argparse
import json
import sqlite3
from datetime import datetime, timezone
from collections import Counter
from bisect import bisect_right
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


def episodes(db, begin, finish, *, include_crossing=True):
    # Time accounting includes operations crossing the end, not their completion.
    if include_crossing:
        finish += 3600000
    def iso(ms):
        return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    for (data,) in db.execute(
        "SELECT metadata_json FROM companion_memories WHERE kind='episode' "
        "AND created_at>=? AND created_at<? ORDER BY created_at",
        (iso(begin), iso(finish)),
    ):
        try:
            yield json.loads(data)["outcome"]
        except (ValueError, KeyError, TypeError):
            yield {}


def audit_window(start, now, metrics, audit):
    """Necessary evidence for comparing runs. Never auto-accept a mission."""
    problems = []
    if now < start + 14400000:
        problems.append("observation_in_progress")
    if not audit.get("recorded"):
        problems.append("no_decisions")
    elif audit["boots"] != 1 or not all(audit["hourly"]):
        problems.append("split_or_missing_window")
    if any(audit.get("decisions", {}).get(k) for k in
           ("duplicates", "missed", "unconfirmed", "unreadable", "unsupported", "mismatch")):
        problems.append("decision_evidence")
    if metrics["missing"] or metrics["duplicates"]:
        problems.append("operation_evidence")
    if audit.get("recorded") and not audit.get("iron_steps", {}).get("resumed"):
        problems.append("iron_evidence")
    if metrics["total"].get("life_interruptions") or audit.get("results", {}).get("死亡・再照合"):
        problems.append("life_interruption")
    if not metrics["timing_and_pickup_only"]:
        problems.append("timing_or_pickup")
    if any(metrics[k] is None or metrics[k] >= 60000 for k in ("leading_ms", "trailing_ms")):
        problems.append("inspect_censored_edges")
    return dict(review_flags=problems, requires_world_review=True)


def iron_step(result, before, after, successful):
    """Evidence for one stage, never a claim of item provenance."""
    def rises(key):
        return (type(before.get(key)) is int and type(after.get(key)) is int
                and 0 <= before[key] < after[key])

    if result == "鉄を取得" and rises("raw") and successful & {"dig", "collect_item"}:
        return "acquired"
    if result == "鉄を製錬" and rises("ingots") and "window_transfer" in successful:
        return "smelted"
    if (result == "鉄防具を製作" and rises("armor") and "craft" in successful
            and type(before.get("ingots")) is int and type(after.get("ingots")) is int
            and 0 <= after["ingots"] < before["ingots"]):
        return "crafted"
    if result == "鉄防具を装着" and rises("worn") and "equip" in successful:
        return "equipped"
    if (type(before.get("worn")) is int and type(after.get("worn")) is int
            and before["worn"] > 0 and after["worn"] > 0
            and successful & {"dig", "place", "collect_item", "consume", "sleep", "craft"}):
        return "resumed"


def crosscheck(db, start, operations):
    """Match local identities, never nearest timestamps. Separate other Body work."""
    end = start + 14400000
    ops = {}
    ambiguous = set()
    for o in operations:
        try:
            if start <= stamp(o["bodyEvidence"]["completedAt"]) < end:
                if o["operationId"] in ops:
                    ambiguous.add(o["operationId"])
                ops[o["operationId"]] = o
        except (KeyError, TypeError, ValueError, AttributeError):
            # The independent measurement counts malformed operation rows.
            continue
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='life_decisions'").fetchone():
        return {"recorded": False}
    interruptions = sorted(stamp(o["bodyEvidence"]["completedAt"]) for o in ops.values()
                           if o["bodyEvidence"].get("sameLife") is False)
    life = 0
    boots = set()
    decisions = Counter()
    results = Counter()
    linked = set()
    iron_steps = Counter()
    iron_observations = Counter()
    sequence = ("acquired", "smelted", "crafted", "equipped", "resumed")
    stage = 0
    prior_boot = None
    slices = [0] * 4
    last = None
    for boot, at, lost, payload, report in db.execute(
        "SELECT boot,at,missed,payload,report FROM life_decisions "
        "WHERE at>=? AND at<? ORDER BY at,seq", (start, end)
    ):
        try:
            if prior_boot != boot or lost:
                stage = 0
            prior_boot = boot
            d = json.loads(payload)
            if d["version"] != 1:
                stage = 0
                decisions["unsupported"] += 1
                continue
            slices[(at-start)//3600000] += 1
            boots.add(boot)
            decisions["missed"] += lost
            decisions["preview" if d["stage"] == "preview" else "selection"] += 1
            if last is not None and at-last > 60000:
                decisions["long_intervals"] += 1
            last = at
            if not report:
                if d["stage"] == "selection" and d.get("op"):
                    stage = 0
                    decisions["unconfirmed"] += 1
                continue
            actual = json.loads(report)
            if actual["ended"] >= end:
                stage = 0
                decisions["cross_boundary"] += 1
                continue
            confirmed_move = False
            successful = set()
            linked_life = True
            for sub in actual["operations"]:
                k = sub["id"]
                if k in linked:
                    linked_life = False
                    decisions["duplicates"] += 1
                elif (k not in ops or ops[k]["operation"]["kind"] != sub["kind"]
                      or ops[k]["status"] != sub["status"]):
                    linked_life = False
                    decisions["mismatch"] += 1
                else:
                    linked.add(k)
                    body = ops[k]["bodyEvidence"]
                    try:
                        within = at <= stamp(body["startedAt"]) <= stamp(body["completedAt"]) <= actual["ended"]
                    except (KeyError, ValueError, TypeError, AttributeError):
                        within = False
                    if k in ambiguous or not within or body.get("sameLife") is not True:
                        linked_life = False
                    elif sub["status"] == "successful":
                        successful.add(sub["kind"])
                    if sub["kind"] == "move_to" and sub["status"] == "successful":
                        confirmed_move = True
            before = d.get("before") or {}
            after = actual.get("after") or {}
            for item in ("raw", "ingots", "worn", "bread", "torches"):
                old, new = before.get(item), after.get(item)
                if isinstance(old, int) and isinstance(new, int) and old != new:
                    decisions[item + ("_up" if new > old else "_down")] += abs(new - old)
            kind = actual["result"]
            # A life boundary can also occur outside the autonomous planner.
            current_life = bisect_right(interruptions, actual["ended"])
            if current_life != life:
                stage = 0
                life = current_life
            # Only advance on ordered, independently matched operations.
            # A later unrelated action cannot stand in for a missed stage.
            if (not linked_life or kind == "死亡・再照合"
                    or (current_life and interruptions[current_life-1] >= at)
                    or (before.get("health") or 0) <= 0):
                stage = 0
            elif not after and actual["operations"] and all(
                    sub["status"] == "failed" for sub in actual["operations"]):
                # No view on failed travel. The matched Body records still
                # confirm continuity, but cannot advance any stage.
                pass
            elif (after.get("health") or 0) <= 0:
                stage = 0
            elif d["stage"] == "selection":
                step = iron_step(kind, before, after, successful)
                if step and step != "resumed":
                    iron_observations[step] += 1
                if sequence[stage] == "resumed" and not (before.get("worn") and after.get("worn")):
                    stage = 0
                if step == sequence[stage]:
                    iron_steps[step] += 1
                    stage = (stage + 1) % len(sequence)
            if kind in {"鉄を取得", "鉄を製錬", "鉄防具を製作", "鉄防具を装着", "新しい岩面", "生活維持",
                        "初回到達", "再訪・目標差分なし", "死亡・再照合", "目標差分なし", "未到達", "回収失敗", "採掘失敗", "消費・再照合"}:
                results[kind] += 1
            else:
                results["other"] += 1
            if d.get("review", {}).get("alarm"):
                decisions["alarm_active"] += 1
            # Older checks describe candidates, sometimes once per dig.
            # Count a switch only on an independently matched arrival.
            if (actual.get("transition") == "地下から地表へ" and confirmed_move
                    and d["stage"] == "selection" and d.get("op") == "move_to"
                    and kind in {"初回到達", "再訪・目標差分なし", "生活維持", "消費・再照合"}):
                decisions["方針転換"] += 1
            for check in d["checks"]:
                if check["area"] == "方針転換":
                    decisions["旧方針転換記録"] += 1
                elif check["area"] in ("割り込み", "復帰"):
                    decisions[check["area"]] += 1
        except (TypeError, KeyError, ValueError, AttributeError):
            stage = 0
            decisions["unreadable"] += 1
    return dict(recorded=bool(boots), boots=len(boots), linked=len(linked),
                hourly=slices, other_or_unlinked=len(ops)-len(linked),
                decisions=decisions, results=results, iron_steps=iron_steps,
                iron_observations=iron_observations)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("database", type=Path)
    parser.add_argument("start")
    args = parser.parse_args()
    t = stamp(args.start)
    with sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        db.execute("BEGIN")
        rows = list(episodes(db, t, t + 14400000))
        audit = crosscheck(db, t, rows)
        metrics = measure(rows, t)
        now = int(datetime.now(timezone.utc).timestamp()*1000)
        metrics.update(audit_window(t, now, metrics, audit))
        print(json.dumps(dict(metrics, audit=audit), ensure_ascii=False))
