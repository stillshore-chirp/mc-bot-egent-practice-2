"""Join enrolled response receipts to actual execution settings, locally only."""
from collections import Counter
from decimal import Decimal
import json

if __package__:
    from .evaluation_tokens import extract, price
else:
    from evaluation_tokens import extract, price


def settings(stream, positions):
    # Only read through the last enrolled receipt. Do not retain turn identifiers.
    started, contexts, found = set(), {}, {}
    stream.seek(0)
    last = max(positions, default=-1)
    while stream.tell() <= last:
        offset = stream.tell()
        line = stream.readline()
        if not line:
            raise ValueError
        if offset not in positions and b'task_started' not in line and b'turn_context' not in line:
            continue
        event = json.loads(line)
        payload = event.get("payload") or {}
        turn = payload.get("turn_id")
        if offset in positions:
            if event["type"] != "token_usage_record" or extract(payload) != positions[offset]:
                raise ValueError
            model, effort = contexts.get(turn, (None, None))
            if (turn and turn in started and model == payload.get("model")
                    and effort in ("none", "minimal", "low", "medium", "high", "xhigh", "max")):
                found[offset] = effort
        elif event["type"] == "event_msg" and payload.get("type") == "task_started":
            started.add(turn)
        elif event["type"] == "turn_context":
            contexts[turn] = payload.get("model"), payload.get("effort")
    return found


def outcomes(checkpoints):
    pending, latest, counts = set(), {}, Counter()
    for row in checkpoints:
        op, status = row["operation"], row["outcome"]
        if op in pending:
            counts["retries"] += 1
            pending.remove(op)
        if status == "failed":
            counts["failures"] += 1
            pending.add(op)
        elif status != "passed":
            counts["incomplete"] += 1
        latest[op] = status
    return dict(checks=len(checkpoints), retries=counts["retries"], failures=counts["failures"],
                incomplete=counts["incomplete"], latest=latest)


def report(stream, periods, indexed, checkpoints, pricing, retention, *, priced_issues=None):
    effort = settings(stream, {pos: row for batch in indexed for pos, row in batch})
    issues = {}
    if priced_issues is None:
        priced_issues = {issue for _, issue in periods} if pricing["equivalent_usd"] is not None else set()
    for (_, issue), batch in zip(periods, indexed, strict=True):
        entry = issues.setdefault(issue, dict(issue=issue, assignments=[], missing=0, intervals=0))
        entry["intervals"] += 1
        previous = None
        for pos, row in batch:
            owner = (row["model"], effort[pos]) if row and row["model"] and pos in effort else None
            if not owner:
                entry["missing"] += 1
                previous = None
                continue
            if owner != previous:
                entry["assignments"].append(dict(model=owner[0], effort=owner[1], records=[]))
                previous = owner
            entry["assignments"][-1]["records"].append(row)

    for issue, entry in issues.items():
        reliable = issue in priced_issues and not pricing["duplicates"]
        entry.update(outcomes([c for c in checkpoints if c["issue"] == issue]))
        total = Decimal(0)
        valid = reliable and not entry["missing"] and bool(entry["assignments"])
        for group in entry["assignments"]:
            result = price(group.pop("records"), retention)
            cost = result["equivalent_usd"] if reliable else None
            group.update(responses=result["responses"], equivalent_usd=cost, groups=result["groups"])
            if cost is None:
                valid = False
            else:
                total += Decimal(cost)
        entry["equivalent_usd"] = str(total) if valid else None
    return list(issues.values())


def compare(baseline, candidate, *, matched, accepted, regression):
    """A matched job includes all its attempts. A decision never changes routing."""
    if regression or candidate["retries"] > baseline["retries"]:
        return "restore"
    owners = []
    for row in (baseline, candidate):
        actual = {(a["model"], a["effort"]) for a in row["assignments"]}
        if (len(actual) != 1 or row["missing"] or row["incomplete"]
                or row["equivalent_usd"] is None or not row["checks"]
                or any(v != "passed" for v in row["latest"].values())):
            return "unverified"
        owners.append(actual)
    if owners[0] == owners[1]:
        return "same_setting"
    if not matched or not accepted or baseline["latest"].keys() != candidate["latest"].keys():
        return "unmatched"
    if Decimal(candidate["equivalent_usd"]) >= Decimal(baseline["equivalent_usd"]):
        return "retain"
    return "review"


def review(rows, evidence):
    jobs = {row["issue"]: row for row in rows}
    a, b = evidence["baseline"], evidence["candidate"]
    if type(a) is not int or type(b) is not int or a == b:
        raise ValueError
    task = evidence["task"]
    if task not in ("inspection", "verification", "delivery", "planning", "observation"):
        raise ValueError
    flags = {k: evidence[k] for k in ("matched", "accepted", "regression")}
    if any(type(v) is not bool for v in flags.values()):
        raise ValueError
    decision = compare(jobs[a], jobs[b], **flags)
    return dict(task=task, baseline=a, candidate=b, decision=decision, **flags)
