"""Cost per accepted field outcome. Missing evidence is never free work."""
from datetime import timedelta
from decimal import Decimal
from fractions import Fraction
from math import ceil
from statistics import median

if __package__:
    from .evaluation_codex import instant
    from .evaluation_tokens import KINDS
else:
    from evaluation_codex import instant
    from evaluation_tokens import KINDS


TOKEN_FIELDS = (*KINDS, "write_unknown")
ROLES = ("before", "after", "setup", "maintenance", "unassigned")
QUALITY = ("regressions", "safety", "omissions", "reopened")
COUNTERS = ("calls", "response_chars", "truncated", "read_lines", "reread_lines",
            "compactions", "resume_queries", "rule_bytes", "guide_bytes", "pending_reads", "monitor_reads", "quiet",
            "notices", "missed", "false_positive", "delay_ms", "github_reads",
            "github_writes", "manual", "automated", "full_runs", "partial_runs",
            "passed", "failed", "execution_ms", "eligible", "reused", "duplicates",
            "restarts", "held", "restored", "rollout_failures", "attempts",
            "acceptance_ms", "acquired", "returned", "resumed", *QUALITY)


def ratio(n, d):
    return None if n is None or not d else float(Decimal(str(n))/Decimal(str(d)))


def total(values):
    values = list(values)
    return sum(values) if values and None not in values else None


def aggregate(rows):
    accepted = sum(bool(row.get("accepted")) for row in rows)
    costs = [Decimal(row["usd"]) if row.get("usd") is not None else None for row in rows]
    cost = total(costs)
    metrics = {name: total(row.get("metrics", {}).get(name) for row in rows)
               for name in COUNTERS}
    tokens = {name: total(row.get("tokens", {}).get(name) for row in rows) for name in TOKEN_FIELDS}
    for name, num, den in (("reread_rate", "reread_lines", "read_lines"),
                           ("quiet_rate", "quiet", "monitor_reads"),
                           ("reuse_rate", "reused", "eligible")):
        metrics[name] = ratio(metrics[num], metrics[den])
    metrics["automation_rate"] = ratio(metrics["automated"], total([metrics["manual"], metrics["automated"]]))
    metrics["delay_ms"] = max((row["metrics"]["delay_ms"] for row in rows), default=None) if metrics["delay_ms"] is not None else None
    metrics.update(tokens)
    metrics.update(accepted=accepted, acceptance_rate=ratio(accepted, len(rows)),
                   usd=float(cost) if cost is not None else None, tokens=total(tokens.values()),
                   unit_tokens=ratio(total(tokens.values()), accepted), unit_usd=ratio(cost, accepted))
    measured = [v for v in costs if v is not None]
    return dict(count=len(rows), missing=costs.count(None), missing_rate=ratio(costs.count(None), len(rows)),
                measured_usd=str(sum(measured)) if measured else None,
                subjects=sorted(row["issue"] for row in rows), values=metrics)


def differences(before, after):
    rows = {}
    for name, a in before["values"].items():
        b = after["values"][name]
        delta = None if a is None or b is None else b-a
        rows[name] = dict(before=a, after=b, delta=delta, change=ratio(delta, a),
                          missing=[a is None, b is None])
    return rows


def compare(items, now):
    # One row per issue, including its failed attempts. Never count the same
    # acceptance twice, even when multiple sessions shared that issue.
    if len({r["issue"] for r in items}) != len(items):
        raise ValueError
    groups = {role: [r for r in items if r["role"] == role] for role in ROLES}
    if sum(map(len, groups.values())) != len(items):
        raise ValueError
    totals = {role: aggregate(rows) for role, rows in groups.items()}
    old, new = totals["before"], totals["after"]
    changes = differences(old, new)
    observed = groups["before"] + groups["after"]
    reasons = set()
    if groups["unassigned"]:
        reasons.add("unassigned")
    if any(t["missing"] for t in totals.values()):
        reasons.add("missing_cost")
    if not old["values"]["unit_usd"] or new["values"]["unit_usd"] is None:
        reasons.add("no_unit")
    if any(not r.get("complete") for r in observed):
        reasons.add("open_work")
    if items and (len({r.get("schedule") for r in items}) != 1 or not items[0].get("schedule")):
        reasons.add("different_rates")
    if any(not r.get("quality") or any(r.get("metrics", {}).get(k) != 0 for k in QUALITY)
           for r in observed):
        reasons.add("quality_pending")
    if any(r.get("metrics", {}).get(k, 0) for k in QUALITY for r in observed):
        reasons.add("regression")
    follow = {}
    for days in (7, 30):
        states = {k: 0 for k in ("early", "due", "clear", "recurred")}
        for row in observed:
            if not row.get("accepted"):
                continue
            if now < instant(row["accepted"])+timedelta(days=days):
                state = "early"
            else:
                state = row.get("follow", {}).get(str(days), "due")
            states[state] += 1
        if states["recurred"]:
            reasons.add("recurrence")
        if states["due"]:
            reasons.add("review_due")
        follow[str(days)] = states
    paired = []
    for pair in sorted({r["pair"] for r in observed if r.get("pair")}):
        sides = [[r for r in groups[role] if r.get("pair") == pair] for role in ("before", "after")]
        if not all(sides) or len({r["criteria"] for side in sides for r in side}) != 1:
            reasons.add("unmatched")
            continue
        if len(sides[0]) != len(sides[1]):
            reasons.add("different_samples")
        owners = [{(a["model"], a["effort"]) for r in side for a in r["assignments"]}
                  for side in sides]
        if not owners[0] or owners[0] != owners[1]:
            reasons.add("different_settings")
            continue
        a, b = (aggregate(side)["values"] for side in sides)
        if not a["unit_usd"] or b["unit_usd"] is None:
            reasons.add("incomplete_pair")
            continue
        if b["acceptance_rate"] < a["acceptance_rate"]:
            reasons.add("lower_acceptance")
        paired.append(a["unit_usd"] - b["unit_usd"])
    if not paired or any(not r.get("pair") for r in observed):
        reasons.add("unmatched")
    if not all(groups[k] for k in ("setup", "maintenance")):
        reasons.add("overhead_unknown")
    a, b = old["values"]["unit_usd"], new["values"]["unit_usd"]
    blocked = reasons - {"quality_pending", "regression", "recurrence", "lower_acceptance",
                          "overhead_unknown", "review_due"}
    x = saving = token_saving = net = payback = avoided = None
    if not blocked:
        # Compare exact fractions even at the break-even point. Round only for display.
        n = new["values"]["accepted"]
        previous = old["values"]["accepted"]
        unit_delta = Fraction(old["measured_usd"])/previous - Fraction(new["measured_usd"])/n
        saving = float(unit_delta)
        x, y = old["values"]["unit_tokens"], new["values"]["unit_tokens"]
        token_saving = None if x is None or y is None else x-y
        if unit_delta <= 0:
            reasons.add("no_reduction")
        avoided = float(unit_delta*n)
        if "overhead_unknown" not in reasons:
            setup = Fraction(totals["setup"]["measured_usd"])
            maintenance = Fraction(totals["maintenance"]["measured_usd"])
            net = float(unit_delta*n-setup-maintenance)
            margin = unit_delta-maintenance/n
            if margin > 0:
                payback = ceil(setup/margin)
            if net <= 0:
                reasons.add("not_recovered")
    provisional = len(paired) < 3 or any(s["early"] for s in follow.values())
    status = "withheld" if reasons else "provisional" if provisional else "supported"
    return dict(status=status, reasons=sorted(reasons), groups=totals, comparison=changes,
                saving_tokens=token_saving, token_reduction=ratio(token_saving, x),
                saving_usd=saving, reduction=ratio(saving, a), estimated_avoided_usd=avoided,
                net_usd=net, break_even=payback, follow=follow, pairs=len(paired),
                median=median(paired) if paired else None,
                spread=[min(paired), max(paired)] if paired else None)
