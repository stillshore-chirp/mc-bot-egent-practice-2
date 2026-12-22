"""Append-only local outcome register for enrolled development work."""
from collections import Counter, defaultdict
from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys

if __package__:
    from . import evaluation_checkpoints as meter
    from .evaluation_codex import PrivateParser, instant
    from .evaluation_comparison import compare, TOKEN_FIELDS, QUALITY, COUNTERS, ROLES
    from .evaluation_tokens import extract, price
else:
    import evaluation_checkpoints as meter
    from evaluation_codex import PrivateParser, instant
    from evaluation_comparison import compare, TOKEN_FIELDS, QUALITY, COUNTERS, ROLES
    from evaluation_tokens import extract, price


def encode(value):
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(",", ":"))


def connect():
    folder = meter.ROOT / "outcomes"
    if folder.resolve() != Path.cwd().resolve()/folder:
        raise ValueError
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = folder/"history.sqlite"
    if (folder.stat().st_mode & 0o077 or folder.stat().st_uid != os.getuid() or
            path.is_symlink() or (path.exists() and (not path.is_file() or path.stat().st_nlink != 1))):
        raise ValueError
    db = sqlite3.connect(path, timeout=10)
    db.execute("""CREATE TABLE IF NOT EXISTS history(
        id INTEGER PRIMARY KEY, at TEXT, kind TEXT, subject TEXT, body TEXT)""")
    db.execute("CREATE INDEX IF NOT EXISTS by_subject ON history(kind,subject,id)")
    return db


def latest(db, kind):
    return {key: json.loads(value) for key, value in db.execute(
        """SELECT subject,body FROM history WHERE id IN
           (SELECT MAX(id) FROM history WHERE kind=? GROUP BY subject)""", (kind,))}


def append(db, now, kind, subject, body):
    old = db.execute("SELECT body FROM history WHERE kind=? AND subject=? ORDER BY id DESC LIMIT 1",
                     (kind, subject)).fetchone()
    encoded = encode(body)
    if old and old[0] == encoded:
        return False
    db.execute("INSERT INTO history(at,kind,subject,body) VALUES (?,?,?,?)",
               (now.isoformat(), kind, subject, encoded))
    return True


def check(value):
    if not value:
        raise ValueError


def issue_id(issue):
    check(type(issue) is int and issue > 0)
    return str(issue)


def register(db, now, plan):
    key = issue_id(plan["issue"])
    role = plan["role"]
    check(role in ROLES and role != "unassigned")
    if role in ("before", "after"):
        check(set(plan) == {"issue", "role", "pair", "criteria"})
        check(type(plan["pair"]) is int and plan["pair"] > 0)
        check(re.fullmatch("[0-9a-f]{40}", plan["criteria"]))
    else:
        check(set(plan) == {"issue", "role"})
    existing = latest(db, "plan").get(key)
    if existing:
        check(existing == plan)
        return
    if role in ("before", "after"):
        folder = meter.directory()
        if (folder/"checkpoints.sqlite").exists():
            with closing(meter.connect(folder)) as local:
                check(not local.execute("SELECT 1 FROM periods WHERE issue=?", (plan["issue"],)).fetchone())
        check(not any(key in row["jobs"] for row in latest(db, "stream").values()))
    append(db, now, "plan", key, plan)


def fingerprint(db, key):
    parts = [stream["jobs"][key] for _, stream in sorted(latest(db, "stream").items())
             if key in stream["jobs"]]
    return digest(parts)


def digest(parts):
    return hashlib.sha256(encode(parts).encode()).hexdigest() if parts else None


def outcome(db, now, evidence):
    key = issue_id(evidence["issue"])
    check(key in latest(db, "plan"))
    check(set(evidence) == {"issue", "accepted", "quality", "metrics", "revision"})
    check(re.fullmatch("[0-9a-f]{40}", evidence["revision"]))
    check(type(evidence["quality"]) is bool and type(evidence["accepted"]) is bool)
    metrics = evidence["metrics"]
    check(isinstance(metrics, dict))
    check(all(k in COUNTERS and type(v) is int and v >= 0 for k, v in metrics.items()))
    check(not evidence["quality"] or all(metrics.get(k) == 0 for k in QUALITY))
    if evidence["accepted"]:
        check(latest(db, "plan")[key]["role"] in ("before", "after"))
        parts = [s["jobs"][key] for s in latest(db, "stream").values() if key in s["jobs"]]
        check(all(p.get("checks_ok") and not p.get("unfinished") for p in parts))
        check(any(c["operation"] in ("tests", "submission") and c["outcome"] == "passed"
                  for p in parts for c in p["checkpoints"]))
    basis = fingerprint(db, key)
    check(basis is not None)
    old = latest(db, "outcome").get(key)
    unchanged = old and old["revision"] == evidence["revision"] and old["basis"] == basis
    stamp = old["accepted"] if unchanged and old["accepted"] else now.isoformat()
    append(db, now, "outcome", key, dict(evidence, basis=basis, accepted=stamp if evidence["accepted"] else None))


def follow(db, now, evidence):
    key = issue_id(evidence["issue"])
    record = latest(db, "outcome")[key]
    day = evidence["day"]
    check(set(evidence) == {"issue", "day", "recurred", "revision"})
    check(type(day) is int and day in (7, 30) and type(evidence["recurred"]) is bool)
    check(re.fullmatch("[0-9a-f]{40}", evidence["revision"]))
    check(record["basis"] == fingerprint(db, key))
    check(record["accepted"] and now >= instant(record["accepted"])+timedelta(days=day))
    subject = key+"/"+str(day)
    prior = latest(db, "follow").get(subject)
    if prior and prior["accepted"] == record["accepted"] and prior["recurred"]:
        check(evidence["recurred"])
    append(db, now, "follow", subject, dict(evidence, accepted=record["accepted"]))


def measured(checkpoints):
    counts = Counter()
    for step in checkpoints:
        metrics = step.get("metrics", {})
        op = step["operation"]
        if op in ("tests", "submission") and "executed" in metrics:
            if metrics["cache"] != "forced":
                counts["eligible"] += 1
                counts["reused"] += metrics["reused"]
            if metrics["executed"] and "full" in metrics:
                counts["partial_runs"] += 0
                counts["full_runs"] += 0
                counts["full_runs" if metrics["full"] else "partial_runs"] += 1
                if "execution_ms" in metrics:
                    counts["execution_ms"] += metrics["execution_ms"]
                if step["outcome"] in ("passed", "failed"):
                    counts["passed"] += int(step["outcome"] == "passed")
                    counts["failed"] += int(step["outcome"] == "failed")
        if op == "observation" and metrics:
            for name, field in (("reads","monitor_reads"), ("quiet","quiet"), ("notices","notices")):
                if name in metrics:
                    counts[field] += metrics[name]
            if metrics.get("maxDetectionMs") is not None:
                counts["delay_ms"] = max(counts["delay_ms"], metrics["maxDetectionMs"])
        if op == "rollout" and metrics:
            counts["rollout_failures"] += int(step["outcome"] == "failed" and not metrics.get("held"))
            for name, field in (("launched","restarts"), ("held","held"), ("restored","restored")):
                counts[field] += metrics.get(name, 0)
        if op == "delivery":
            for name in ("reads", "writes"):
                if name in metrics:
                    counts["github_"+name] += metrics[name]
    return dict(counts)


def digits(groups):
    return {k: sum(g["tokens"][k] for g in groups) for k in TOKEN_FIELDS} if groups else {}


def capture(summary):
    check(summary["source_matches"])
    jobs = {}
    for row in summary["assignments"]:
        issue = row["issue"]
        steps = [c for c in summary["checkpoints"] if c["issue"] == issue]
        periods = [p for p in summary["periods"] if p["issue"] == issue]
        activity = [p["activity"] for p in periods if p["activity"]["first"]]
        metrics = measured(steps)
        for k, value in summary["activity"].get(issue, {}).items():
            metrics[k] = metrics.get(k, 0)+value
        if activity:
            for name in ("calls", "compactions", "response_chars"):
                metrics[name] = sum(p[name] for p in activity)
        groups = [g for p in periods for g in p["api"]["groups"]]
        jobs[issue_id(issue)] = dict(tokens=digits(groups), usd=row["equivalent_usd"],
            metrics=metrics, periods=[[a["first"], a["last"]] for a in activity],
            assignments=row["assignments"], retries=row["retries"],
            setting_missing=row["missing"], unfinished=row["incomplete"],
            checks_ok=all(v == "passed" for v in row["latest"].values()),
            checkpoints=[{k: c[k] for k in ("operation","revision","started","finished","outcome")} for c in steps])
    return dict(jobs=jobs, first=summary["first"], last=summary["last"],
                pauses=summary["pauses"], schedule=summary["api"]["schedule"],
                calls=summary["events"].get("call"), compactions=summary["events"].get("compacted"),
                response_chars=summary["response_chars"])


def earlier(db, stream, issue, start, retention):
    # Only with explicit scope. Older collectors logged activity before
    # collecting per-response usage. Split at the first priced receipt.
    with closing(meter.connect(meter.directory())) as local:
        first = local.execute("SELECT pos,value FROM observations WHERE kind='usage' ORDER BY pos LIMIT 1").fetchone()
    check(first)
    offset, raw = first
    stream.seek(0)
    records, times, indexed = [], [], []
    while stream.tell() < offset:
        pos = stream.tell()
        data = stream.readline()
        check(data and stream.tell() <= offset)
        event = json.loads(data)
        if event["type"] == "token_usage_record" and instant(event["timestamp"]) >= start:
            records.append(extract(event["payload"]))
            times.append(event["timestamp"])
            indexed.append((pos, records[-1]))
    check(all(r and r["source"] == meter.directory().name for r in records))
    check(records)
    boundary = price([records[-1], json.loads(raw)], retention)
    check(boundary["equivalent_usd"] is not None and not boundary["duplicates"])
    result = price(records, retention)
    check(result["equivalent_usd"] is not None and not result["duplicates"])
    if __package__:
        from .evaluation_assignments import report
    else:
        from evaluation_assignments import report
    assigned, = report(stream, [(0, issue)], [indexed], [], result, retention)
    check(not assigned["missing"])
    key = issue_id(issue)
    check(latest(db, "plan")[key]["role"] == "setup")
    return dict(jobs={key: dict(tokens=digits(result["groups"]), usd=result["equivalent_usd"],
                metrics={}, assignments=assigned["assignments"], checkpoints=[],
                periods=[[times[0], times[-1]]])},
                schedule=result["schedule"], first=start.isoformat())


def pooled(db, now, record):
    """A shared setup interval can cover an earlier job without a separate bill."""
    check(set(record) == {"issue", "included_in"})
    key, parent = (issue_id(record[k]) for k in ("issue", "included_in"))
    plans = latest(db, "plan")
    check(parent != key and plans[key]["role"] == plans[parent]["role"] == "setup")
    streams = latest(db, "stream")
    check(not any(key in s["jobs"] for s in streams.values()))
    check(any(parent in s["jobs"] and name.endswith("-initial") for name, s in streams.items()))
    check(key not in latest(db, "pool") or latest(db, "pool")[key] == parent)
    append(db, now, "pool", key, parent)


def build(db, now):
    plans = latest(db, "plan")
    results = latest(db, "outcome")
    reviews = latest(db, "follow")
    grouped = defaultdict(list)
    rates = set()
    for _, stream in sorted(latest(db, "stream").items()):
        rates.add(stream["schedule"])
        for key, value in stream["jobs"].items():
            grouped[key].append(value)
    pools = latest(db, "pool")
    rows = []
    for key in sorted(set(grouped) | set(plans), key=int):
        if key in pools and key not in grouped:
            continue
        plan = plans.get(key, dict(issue=int(key), role="unassigned"))
        row = results.get(key, {})
        parts = grouped[key]
        costs = [part["usd"] for part in parts]
        tokens = {k: sum(p["tokens"][k] for p in parts)
                  for k in TOKEN_FIELDS if parts and all(k in p["tokens"] for p in parts)}
        metrics = {}
        for part in parts:
            for k, value in part["metrics"].items():
                if k == "delay_ms":
                    metrics[k] = max(metrics.get(k, 0), value)
                else:
                    metrics[k] = metrics.get(k, 0)+value
        stale = bool(row) and row["basis"] != digest(parts)
        if stale:
            row = {}
        for name, value in row.get("metrics", {}).items():
            if name in metrics:
                check(metrics[name] == value)
            metrics[name] = value
        followup = {}
        for day in ("7", "30"):
            item = reviews.get(key+"/"+day)
            if item and item["accepted"] == row.get("accepted"):
                followup[day] = "recurred" if item["recurred"] else "clear"
        covered = sorted(int(k) for k, parent in pools.items() if parent == key)
        rows.append(dict(**plan, includes_prior=covered, schedule=next(iter(rates)) if len(rates)==1 else None,
            usd=str(sum(map(Decimal, costs))) if costs and None not in costs and len(rates)==1 else None,
            tokens=tokens, metrics=metrics, stale=stale, revision=row.get("revision"),
            periods=[interval for p in parts for interval in p["periods"]],
            checkpoints=[step for p in parts for step in p["checkpoints"]],
            assignments=[a for p in parts for a in p["assignments"]],
            complete=bool(row) and not any(p.get("unfinished") for p in parts),
            accepted=row.get("accepted"), quality=row.get("quality"), follow=followup,
            retries=sum(p.get("retries", 0) for p in parts)))
    return dict(version=1, issues=rows, week=now.strftime("%G-W%V"),
                revisions=sorted({s["revision"] for s in latest(db, "stream").values() if "revision" in s}),
                result=compare(rows, now))


def history(db):
    weeks = {}
    for at, body in db.execute("SELECT at,body FROM history WHERE kind='report' ORDER BY id"):
        report = json.loads(body)
        result = report["result"]
        weeks[report["week"]] = dict(at=at, status=result["status"], pairs=result["pairs"],
            saving_usd=result["saving_usd"], net_usd=result["net_usd"], median=result["median"],
            spread=result["spread"], follow=result["follow"],
            groups={k: dict(count=g["count"], missing=g["missing"], usd=g["values"]["usd"],
                            accepted=g["values"]["accepted"]) for k, g in result["groups"].items()})
    return weeks


def update(action=None, data=None, automatic=False):
    folder = meter.directory()
    if automatic and not (folder/"checkpoints.sqlite").exists():
        return
    with closing(connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        now = datetime.now(timezone.utc)
        if action == "retention":
            check(data in ("30m", "12h"))
            previous = latest(db, "retention").get(folder.name)
            check(previous is None or previous == data)
            check(folder.name+"-initial" not in latest(db, "stream"))
            append(db, now, "retention", folder.name, data)
        retention = latest(db, "retention").get(folder.name)
        if action == "history":
            return history(db)
        if action == "register":
            check(isinstance(data, list) and data)
            for plan in data:
                register(db, now, plan)
        if action == "pool":
            pooled(db, now, data)
        if action == "earlier":
            with meter.source().open("rb") as stream:
                item = earlier(db, stream, data["issue"], instant(data["start"]), retention)
            key = folder.name+"-initial"
            old = latest(db, "stream").get(key)
            check(old is None or item == old)
            append(db, now, "stream", key, item)
        refresh = action not in ("pool", "register", "read", "follow")
        if refresh or (action == "follow" and (folder/"checkpoints.sqlite").exists()):
            sample = capture(meter.summary(retention, assignments=True))
            sample["revision"] = meter.revision()
            append(db, now, "stream", folder.name, sample)
        if action == "follow":
            follow(db, now, data)
        if action == "outcome":
            outcome(db, now, data)
        report = build(db, now)
        if action != "read":
            append(db, now, "report", "comparison", report)
        report["snapshots"] = db.execute("SELECT count(*) FROM history WHERE kind='report'").fetchone()[0]
        return report


def main():
    parser = PrivateParser()
    parser.add_argument("--brief", action="store_true")
    parser.add_argument("action", choices=["retention", "register", "outcome", "follow", "earlier", "pool", "read", "refresh", "history"])
    args = parser.parse_args()
    try:
        request = None if args.action in ("refresh", "read", "history") else json.load(sys.stdin)
        output = update(args.action, request)
        if args.brief and "result" in output:
            result = output["result"]
            output = {k: result[k] for k in ("status", "reasons", "pairs", "saving_usd",
                      "reduction", "net_usd", "follow")}
            output["groups"] = {key: dict(count=g["count"], missing=g["missing"],
                measured_usd=g["measured_usd"], accepted=g["values"]["accepted"],
                unit_usd=g["values"]["unit_usd"]) for key, g in result["groups"].items()}
        print(encode(output))
    except Exception:
        sys.exit("Comparison unavailable. Check enrollment, fixed scope and evidence.")


if __name__ == "__main__":
    main()
