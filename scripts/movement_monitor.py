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


SIDES = {"east": (1, 0), "west": (-1, 0), "north": (0, -1), "south": (0, 1)}


def placement_window(windows, at, result):
    # Match only the lip actually occupied. A successful placement on any
    # side ends this opportunity. Do not infer the cause of a later visit.
    op = result["operation"]
    body = result.get("bodyEvidence") or {}
    before = body.get("before") or {}
    dim = before.get("dimension")
    if (not isinstance(dim, str) or not dim or body.get("sameLife") is not True or
            dim != (body.get("after") or {}).get("dimension")):
        windows.clear()
        return False
    cell = xyz(op.get("position"))
    if not cell:
        return False
    if result["status"] == "successful":
        for key, (target, _) in list(windows.items()):
            if key[0] == dim and target == cell:
                del windows[key]
        return False
    side = SIDES.get(op.get("face"))
    feet = xyz(before.get("position"))
    if not side or not feet or result["status"] not in MISSES:
        return False
    x, y, z = cell
    lip = (x + side[0], math.floor(feet[1]), z + side[1])
    if lip[1] - y not in (2, 3) or tuple(map(math.floor, feet)) != lip:
        return False
    windows[(dim, lip)] = (cell, instant(at) + dt.timedelta(seconds=60))
    return True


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
    windows = {}
    failures = returns = 0
    timber = Counter(dict.fromkeys(("legs", "observed", "wetEnd", "wetSuccess", "missing"), 0))
    invalid = missing = 0
    for at, payload in rows:
        try:
            o = json.loads(payload)
            op = o["operation"]
            if windows and (o.get("bodyEvidence") or {}).get("sameLife") is not True:
                windows.clear()
            if op["kind"] == "place":
                failures += placement_window(windows, at, o)
                continue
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
            windows.clear()
            invalid += 1
            continue
        # Endpoints do not establish whether a route was dry throughout.
        # Keep missing and cross-life observations out of the denominator.
        if "原木" in purpose:
            timber["legs"] += 1
            if comparable and type(after.get("inWater")) is bool:
                timber["observed"] += 1
                if after["inWater"]:
                    timber["wetEnd"] += 1
                    if status == "successful":
                        timber["wetSuccess"] += 1
            else:
                timber["missing"] += 1
        if not comparable:
            windows.clear()
        elif status == "successful" and category == "repair_stance":
            lip = tuple(map(math.floor, target))
            window = windows.get((dim, lip))
            if window and t < window[1] and tuple(map(math.floor, actual)) == lip:
                returns += 1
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
    return {"timber": dict(timber), "coverage": coverage, "byCategory": by_category, "invalid": invalid, "unmeasuredMisses": missing,
            "outcomes": len(rows), "moves": dict(total), "targets": len(groups),
            "failedFaces": failures, "earlyLipArrivals": returns,
            "repeatCount": len(repeated), "repeated": repeated}


def ore_returns(path, start, end):
    """Find candidate reversals in retained decisions, never infer a delivery."""
    if __package__:
        from .life_window import episodes, stamp
        from .evaluation_observer import arrived
    else:
        from life_window import episodes, stamp
        from evaluation_observer import arrived

    begin, finish = stamp(iso(start)), stamp(iso(end))
    counts = Counter(selections=0, carrying=0, climbs=0, lowerVisible=0,
                     priorMissVisible=0, climbedWithPriorMiss=0, pickupDescents=0,
                     failedDescents=0, afterClimb=0, maxPickupDescent=0,
                     unknownStockAfter=0, gaps=0)
    # The short operation journal can roll over before an investigation.
    # Resolve only unique IDs from the longer-lived episodes in one snapshot.
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
    outcomes = {}
    last_descent = None
    try:
        db.execute("BEGIN")
        rows = db.execute(
            "SELECT seq,boot,at,missed,payload,report FROM life_decisions "
            "WHERE at>=? AND at<? ORDER BY seq", (begin, finish)).fetchall()
        for actual in episodes(db, begin, finish, include_crossing=False):
            key = actual.get("operationId") if isinstance(actual, dict) else None
            if isinstance(key, str) and key:
                outcomes[key] = actual if key not in outcomes else None
    finally:
        db.close()

    last_seq = boot = climb = None
    for seq, run, at, missed, payload, report in rows:
        if type(missed) is not int or missed or (last_seq is not None and seq != last_seq + 1):
            counts["gaps"] += 1
            climb = None
        if run != boot:
            climb = None
        last_seq, boot = seq, run
        try:
            d = json.loads(payload)
            if (d["version"] != 1 or d["at"] != at or type(run) is not int
                    or type(at) is not int or type(seq) is not int):
                raise ValueError()
            if d["stage"] == "preview":
                continue
            if d["stage"] != "selection":
                raise ValueError()
            prior, climb = climb, None
            counts["selections"] += 1
            raw = d["before"]["raw"]
            if type(raw) is not int or raw < 0:
                raise ValueError()
            if not raw:
                continue
            counts["carrying"] += 1
            reasons = {c["detail"] for c in d["checks"]
                       if c["area"] == "製錬の帰路" and c["blocked"] is True}
            prior_miss = "階下の原料・拾得失敗後の逆行を回避" in reasons
            if prior_miss or "階下の原料・携行分の持ち帰りを優先" in reasons:
                counts["lowerVisible"] += 1
                counts["priorMissVisible"] += int(prior_miss)
            kind = d.get("op")
            if kind not in ("move_to", "collect_item"):
                continue
            result = json.loads(report)
            sub, = result["operations"]
            actual = outcomes.pop(sub["id"], None)
            if (not actual or type(result["ended"]) is not int or
                    sub["kind"] != kind or actual["operation"]["kind"] != kind or
                    actual["status"] != sub["status"] or sub["status"] not in STATUSES):
                raise ValueError()
            body = actual["bodyEvidence"]
            a, b = body["before"], body["after"]
            start_pos, end_pos = xyz(a["position"]), xyz(b["position"])
            if (body["sameLife"] is not True or not start_pos or not end_pos or
                    not a["dimension"] or a["dimension"] != b["dimension"] or
                    a["dimension"] != d["dimension"] or
                    not at <= stamp(body["startedAt"]) <= stamp(body["completedAt"])
                    <= result["ended"] < finish):
                raise ValueError()
            left = (result.get("after") or {}).get("raw")
            if type(left) is not int or left < 0:
                counts["unknownStockAfter"] += 1
                left = None
            dy = end_pos[1] - start_pos[1]
            if (kind == "move_to" and dy > 0 and actual["status"] == "successful"
                    and left and arrived(actual)):
                counts["climbs"] += 1
                counts["climbedWithPriorMiss"] += int(prior_miss)
                climb = (result["ended"], b["dimension"], end_pos, left)
            if kind == "collect_item" and dy < -1.5:
                counts["pickupDescents"] += 1
                last_descent = iso(instant(body["completedAt"]))
                counts["failedDescents"] += int(actual["status"] == "failed")
                counts["maxPickupDescent"] = max(counts["maxPickupDescent"], round(-dy, 2))
                if (prior and prior[0] <= at and prior[1] == a["dimension"]
                        and math.dist(prior[2], start_pos) <= 1.5 and prior[3] == raw):
                    counts["afterClimb"] += 1
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError, RecursionError):
            counts["gaps"] += 1
            climb = None
    # Zero matches in an empty or rolled-over history do not prove absence.
    summary = dict(counts, lastPickupDescent=last_descent, requiresWorldReview=True)
    if not counts["pickupDescents"]:
        summary["maxPickupDescent"] = None
    return summary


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
    parser.add_argument("--events", action="store_true", help="watch decision outcomes and signal gaps")
    parser.add_argument("--target", help="operation to count in event mode")
    parser.add_argument("--duration", type=int, help="end event watch after this many seconds")
    parser.add_argument("--ore-returns", action="store_true",
                        help="check recorded climbs and pickup descents once")
    args = parser.parse_args()
    if args.ore_returns and (args.watch or args.events):
        parser.error("ore returns only support a single historical query")
    if args.events:
        if (not 10 <= args.watch <= 60 or args.until or
                (args.duration is not None and args.duration < 1)):
            parser.error("event watch requires --watch 10..60 and a positive optional duration")
        if __package__:
            from .evaluation_observer import watch
        else:
            from evaluation_observer import watch
        try:
            return watch(args.db, args.target, args.watch, args.duration)
        except KeyboardInterrupt:
            pass
        return 0
    if args.duration is not None or args.target:
        parser.error("target and duration require event mode")
    if (not 1 <= args.minutes <= 10080 or args.min_misses < 1 or
            (args.watch and (args.watch < 10 or args.until))):
        parser.error("invalid window, threshold or watch options")
    try:
        if args.ore_returns:
            end = instant(args.until) if args.until else dt.datetime.now(UTC)
            start = end - dt.timedelta(minutes=args.minutes)
            print(json.dumps(ore_returns(args.db, start, end)))
            return 0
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
