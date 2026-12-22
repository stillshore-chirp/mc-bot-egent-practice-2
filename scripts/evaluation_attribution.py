"""Private measurement of development intervals. No network, pricing or agent control."""
import bisect
from collections import Counter
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import sys

if __package__:
    from .evaluation_codex import PrivateParser, TOKENS, instant, usage_delta
else:
    from evaluation_codex import PrivateParser, TOKENS, instant, usage_delta

BOUNDARIES = {"task_started": "start", "task_complete": "end", "turn_aborted": "abort"}
MILESTONES = {"switch", "retry", "field_acceptance", "review", "verification", "maintenance"}


def number(value):
    if not isinstance(value, (int, str)) or isinstance(value, bool):
        raise ValueError
    result = Decimal(value)
    if not result.is_finite() or result < 0 or result.adjusted() > 12 or result.as_tuple().exponent < -9:
        raise ValueError
    return result


def read_window(payload):
    rates = payload.get("rate_limits") or {}
    windows = [rates.get(k) or {} for k in ("primary", "secondary")]
    weekly = [w for w in windows if w.get("window_minutes") == 10080]
    reset = weekly[0].get("resets_at") if len(weekly) == 1 else None
    used = weekly[0].get("used_percent") if len(weekly) == 1 else None
    if type(reset) is not int or type(used) not in (int, float) or not 0 <= used <= 100:
        return None, None, None
    credits = rates.get("credits") or {}
    value = credits.get("balance")
    balance = None if value is None or credits.get("unlimited") else number(value)
    return (rates.get("limit_id"), reset), used, balance


def boundaries(stream, begin, end, marks):
    cuts = {begin: {"begin"}, end: {"end"}}
    rows = []
    previous = None
    anchor = None
    jitter = 0
    settings = None
    streams = 0
    for mark in marks:
        at = instant(mark["at"])
        if not begin < at < end or mark["kind"] not in MILESTONES:
            raise ValueError
        cuts.setdefault(at, set()).add(mark["kind"])
    for line in stream:
        event = json.loads(line)
        at = instant(event["timestamp"])
        if event["type"] == "session_meta":
            streams += 1
            if streams > 1:
                raise ValueError
        if not begin <= at < end:
            continue
        payload = event.get("payload") or {}
        kind = payload.get("type")
        if event["type"] == "turn_context":
            current = (payload.get("model"), payload.get("effort"))
            if settings is not None and settings != current:
                cuts.setdefault(at, set()).add("settings")
            settings = current
        if event["type"] != "event_msg":
            continue
        if kind in BOUNDARIES:
            cuts.setdefault(at, set()).add(BOUNDARIES[kind])
        if kind != "token_count":
            continue
        key, used, balance = read_window(payload)
        if (key and anchor and key[0] == anchor[0] and key != anchor
                and abs(key[1] - anchor[1]) <= 1 and at.timestamp() < min(key[1], anchor[1])):
            # A timestamp discrepancy is not proof of a reset. Retain the
            # original key in the row to disqualify a balance calculation.
            jitter += 1
            effective = anchor
        else:
            effective = anchor = key
        total = (payload.get("info") or {}).get("total_token_usage") or {}
        if any(type(total.get(k)) is not int or total[k] < 0 for k in TOKENS):
            total = None
        if previous:
            prior, old_key, old_used, old_balance, old_total = previous
            if at < prior:
                raise ValueError
            reasons = set()
            if effective != old_key:
                reasons.add("window_mismatch")
            elif key and used < old_used:
                reasons.add("allowance_increase")
            if balance is not None and old_balance is not None and balance > old_balance:
                reasons.add("balance_increase")
            if total and old_total and any(total[k] < old_total[k] for k in TOKENS):
                reasons.add("counter_reset")
            if (total is None) != (old_total is None) or (balance is None) != (old_balance is None):
                reasons.add("gap")
            if reasons:
                cuts.setdefault(at, set()).update(reasons)
        previous = (at, effective, used, balance, total)
        rows.append((at, key, used, balance, total, effective))
    return cuts, rows, jitter


def settlement(record, parallel, rows, stop):
    """An external, reconciled interval statement is required even for an exclusive balance."""
    if record is None:
        return None, "no_statement"
    if record.get("unit") != "credits" or record.get("final") is not True:
        return None, "unit_or_delay"
    if record.get("coverage") != "complete" or record.get("same_scope") is not True:
        return None, "scope_or_gap"
    precision = number(record["precision"])
    if precision <= 0:
        raise ValueError
    if record["kind"] == "direct":
        if record.get("attributed") is not True:
            return None, "unattributed"
        amount = number(record["amount"])
    elif record["kind"] == "balance":
        if parallel or record.get("exclusive") is not True:
            return None, "not_exclusive"
        if any(record.get(k) is not False for k in ("refill", "reset", "expiry", "interrupted")):
            return None, "adjustment_or_gap"
        if len(rows) < 2 or any(not r[1] or not r[1][0] or r[3] is None or not r[4] for r in rows):
            return None, "missing_samples"
        if any(r[1] != r[5] or stop.timestamp() > r[1][1] for r in rows):
            return None, "uncertain_reset"
        first, last = number(record["opening"]), number(record["closing"])
        if first < last or first != rows[0][3] or last != rows[-1][3]:
            return None, "unreconciled"
        amount = first-last
    else:
        raise ValueError
    # A separately settled zero may be real. An unchanged allowance cannot prove it.
    if amount <= precision and not (record["kind"] == "direct" and amount == 0):
        return None, "below_resolution"
    return format(amount, "f"), record["kind"]


def measure(stream, begin, end, others=(), marks=(), statements=()):
    if begin >= end:
        raise ValueError
    cuts, rows, jitter = boundaries(stream, begin, end, marks)
    parallel = []
    for other in others:
        for line in other:
            event = json.loads(line)
            if event["type"] == "event_msg" and event["payload"].get("type") == "token_count":
                at = instant(event["timestamp"])
                if begin <= at < end:
                    parallel.append(at)
    parallel.sort()
    lookup = {}
    for record in statements:
        key = (instant(record["start"]), instant(record["end"]))
        if key in lookup:
            raise ValueError
        lookup[key] = record
    times = [row[0] for row in rows]
    points = sorted(cuts)
    segments = []
    for start, stop in zip(points, points[1:]):
        batch = rows[bisect.bisect_left(times, start):bisect.bisect_left(times, stop)]
        concurrent = bisect.bisect_left(parallel, stop) > bisect.bisect_left(parallel, start)
        record = lookup.pop((start, stop), None)
        cost, reason = settlement(record, concurrent, batch, stop)
        usage = [(row[0], row[4]) for row in batch if row[4]]
        weekly = None
        if len(batch) >= 2 and all(row[1] and row[1][0] and row[1] == row[5]
                                   and row[0].timestamp() < row[1][1] for row in batch):
            weekly = batch[-1][2] - batch[0][2]
        segments.append(dict(start=start.isoformat(), end=stop.isoformat(), causes=sorted(cuts[start]),
                             samples=len(batch), other_usage=concurrent,
                             first=batch[0][0].isoformat() if batch else None,
                             last=batch[-1][0].isoformat() if batch else None,
                             tokens=usage_delta(usage) if len(usage) == len(batch) else None,
                             weekly_points=weekly, credits=cost, reason=reason,
                             precision=str(number(record["precision"])) if cost is not None else None))
    if lookup:
        raise ValueError
    # Never add weekly points across windows, or sum token deltas over unobserved boundaries.
    costs = [Decimal(s["credits"]) for s in segments if s["credits"] is not None]
    return dict(version=1, reset_discrepancies=jitter, intervals=segments, samples=len(rows), other_events=len(parallel),
                reasons=dict(Counter(s["reason"] for s in segments)),
                missing=len(segments)-len(costs),
                credits=format(sum(costs), "f") if len(costs) == len(segments) else None)


def main():
    parser = PrivateParser()
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--other", type=Path, action="append", default=[])
    parser.add_argument("--marks", type=Path)
    parser.add_argument("--statements", type=Path)
    parser.add_argument("--intervals", action="store_true")
    args = parser.parse_args()
    try:
        def lines(path):
            with path.open() as stream:
                yield from stream

        report = measure(sys.stdin, instant(args.start), instant(args.end),
                         [lines(p) for p in args.other],
                         json.loads(args.marks.read_text()) if args.marks else [],
                         json.loads(args.statements.read_text()) if args.statements else [])
        if not args.intervals:
            report["intervals"] = len(report["intervals"])
        print(json.dumps(report, sort_keys=True, allow_nan=False))
    except (ValueError, KeyError, TypeError, AttributeError, OSError, OverflowError,
            InvalidOperation, RecursionError):
        sys.exit("Cannot reconcile inputs. Check intervals, usage and statements.")


if __name__ == "__main__":
    main()
