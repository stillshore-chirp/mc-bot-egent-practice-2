"""Opt-in, thread-local work measurements. Never store prompts, commands or tool text."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from contextlib import closing
from datetime import datetime, timezone

if __package__:
    from .evaluation_tokens import extract, price
    from .evaluation_codex import PrivateParser, TOKENS, instant, usage_delta
else:
    from evaluation_tokens import extract, price
    from evaluation_codex import PrivateParser, TOKENS, instant, usage_delta

ROOT = Path("data/evaluation/development")
GUARD_BYTES = 512
EVENTS = ("task_started", "task_complete", "turn_aborted", "token_count")


def clock():
    return datetime.now(timezone.utc).isoformat()


def directory():
    thread = os.environ.get("CODEX_THREAD_ID", "")
    if not re.fullmatch(r"[a-fA-F0-9-]{32,36}", thread):
        raise ValueError
    return ROOT / hashlib.sha256(thread.encode()).hexdigest()


def source():
    thread = os.environ["CODEX_THREAD_ID"]
    home = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    path, = (home / "sessions").glob(f"????/??/??/*-{thread}.jsonl")
    if path.is_symlink() or not path.is_file():
        raise ValueError
    return path


def guard(stream, offset):
    size = min(offset, GUARD_BYTES)
    stream.seek(offset-size)
    block = stream.read(size)
    if len(block) != size:
        raise ValueError
    return hashlib.sha256(block).digest()


def sample(line):
    event = json.loads(line)
    at = instant(event["timestamp"]).isoformat()
    kind = event["type"]
    payload = event.get("payload") or {}
    if kind == "token_usage_record":
        return at, "usage", json.dumps(extract(payload))
    if kind == "compacted":
        return at, kind, None
    if kind == "event_msg" and payload.get("type") in EVENTS:
        kind = payload["type"]
        if kind != "token_count":
            return at, kind, None
        usage = (payload.get("info") or {}).get("total_token_usage") or {}
        if any(type(usage.get(k)) is not int or usage[k] < 0 for k in TOKENS):
            return at, "missing", None
        return at, kind, json.dumps({k: usage[k] for k in TOKENS})
    if kind == "response_item":
        name = payload.get("type")
        if name in ("custom_tool_call", "function_call"):
            return at, "call", None
        if name in ("custom_tool_call_output", "function_call_output"):
            output = payload.get("output")
            if isinstance(output, str):
                count = len(output)
            elif isinstance(output, list):
                count = sum(len(item["text"]) for item in output if isinstance(item, dict)
                            and isinstance(item.get("text"), str))
            else:
                return at, "missing", None
            return at, "response", str(count)
    return None


def collect(db, stream):
    position, signature = db.execute("SELECT pos, signature FROM cursor").fetchone()
    if guard(stream, position) != signature:
        raise ValueError
    stream.seek(0, 2)
    limit = stream.tell()
    stream.seek(position)
    while position < limit:
        line = stream.readline(limit-position)
        if not line.endswith(b"\n"):
            break
        record = sample(line)
        if record:
            db.execute("INSERT INTO observations VALUES (?,?,?,?)", (position, *record))
        position = stream.tell()
    db.execute("UPDATE cursor SET pos=?, signature=?", (position, guard(stream, position)))


def revision():
    value = subprocess.check_output(["git", "rev-parse", "HEAD"], stderr=subprocess.DEVNULL,
                                    timeout=3).decode().strip()
    if not re.fullmatch("[a-f0-9]{40}", value):
        raise ValueError
    return value


def connect(folder, create=False):
    if (folder.resolve() != Path.cwd().resolve() / folder or folder.stat().st_mode & 0o077
            or folder.stat().st_uid != os.getuid()):
        raise ValueError
    path = folder / "checkpoints.sqlite"
    if not create and not path.exists():
        raise ValueError
    if path.is_symlink() or (path.exists() and (not path.is_file() or path.stat().st_nlink != 1)):
        raise ValueError
    return sqlite3.connect(path, timeout=3)


def enable(issue):
    if issue <= 0:
        raise ValueError
    folder = directory()
    if any(p.is_symlink() for p in (folder, *folder.parents)):
        raise ValueError
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(connect(folder, create=True)) as db, db, source().open("rb") as stream:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS cursor(pos INTEGER, signature BLOB, issue INTEGER)")
        db.execute("CREATE TABLE IF NOT EXISTS observations(pos INTEGER PRIMARY KEY, at TEXT, kind TEXT, value TEXT)")
        db.execute("""CREATE TABLE IF NOT EXISTS checkpoints(
            id INTEGER PRIMARY KEY, issue INTEGER, operation TEXT, revision TEXT,
            started TEXT, finished TEXT, outcome TEXT, first_pos INTEGER, last_pos INTEGER)""")
        db.execute("CREATE TABLE IF NOT EXISTS periods(id INTEGER PRIMARY KEY, pos INTEGER, issue INTEGER)")
        settings = db.execute("SELECT issue FROM cursor").fetchone()
        if settings:
            if not (folder / "disabled").exists():
                if settings[0] != issue:
                    raise ValueError
                collect(db, stream)
                return
            pos, signature = db.execute("SELECT pos,signature FROM cursor").fetchone()
            if guard(stream, pos) != signature:
                raise ValueError
        position = stream.seek(0, 2)
        if position:
            stream.seek(position-1)
            if stream.read(1) != b"\n":
                raise ValueError
        if settings:
            db.execute("UPDATE cursor SET pos=?,signature=?,issue=?", (position, guard(stream, position), issue))
        else:
            db.execute("INSERT INTO cursor VALUES (?,?,?)", (position, guard(stream, position), issue))
        period = db.execute("INSERT INTO periods(pos,issue) VALUES (?,?)", (position, issue))
        if settings:
            db.execute("CREATE TABLE IF NOT EXISTS restarts(period_id INTEGER PRIMARY KEY)")
            db.execute("INSERT INTO restarts VALUES (?)", (period.lastrowid,))
            db.commit()
            (folder / "disabled").unlink()


def switch(issue):
    folder = directory()
    if issue <= 0 or (folder / "disabled").exists():
        raise ValueError
    with closing(connect(folder)) as db, db, source().open("rb") as stream:
        db.execute("BEGIN IMMEDIATE")
        collect(db, stream)
        pos, current = db.execute("SELECT pos,issue FROM cursor").fetchone()
        if stream.seek(0, 2) != pos:
            raise ValueError
        if issue != current:
            db.execute("INSERT INTO periods(pos,issue) VALUES (?,?)", (pos, issue))
            db.execute("UPDATE cursor SET issue=?", (issue,))


def checkpoint(operation, issue=None, finish=None, metrics=None):
    folder = directory()
    with closing(connect(folder)) as db, db, source().open("rb") as stream:
        db.execute("BEGIN IMMEDIATE")
        if (folder / "disabled").exists():
            raise ValueError
        collect(db, stream)
        pos, default_issue = db.execute("SELECT pos,issue FROM cursor").fetchone()
        if finish is None:
            if not issue:
                issue = default_issue
            return db.execute("""INSERT INTO checkpoints(issue,operation,revision,started,first_pos)
                                 VALUES (?,?,?,?,?)""", (issue, operation, revision(), clock(), pos)).lastrowid
        key, outcome = finish
        changed = db.execute("""UPDATE checkpoints SET finished=?,outcome=?,last_pos=?
                                WHERE id=? AND finished IS NULL""", (clock(), outcome, pos, key))
        if changed.rowcount != 1:
            raise ValueError
        if metrics is not None:
            db.execute("CREATE TABLE IF NOT EXISTS measurements(id INTEGER PRIMARY KEY, counts TEXT)")
            db.execute("INSERT INTO measurements VALUES (?,?)", (key, json.dumps(metrics)))


def monitored(operation, action, issue=None, *, metrics=None):
    """A failed measurement cannot change a gate result or replay an action."""
    try:
        active = (not os.getenv("CI") and os.getenv("CODEX_THREAD_ID")
                  and (directory() / "checkpoints.sqlite").is_file()
                  and not (directory() / "disabled").exists())
    except (OSError, ValueError):
        active = False
    if not active:
        return action()
    try:
        key = checkpoint(operation, issue)
    except Exception:
        print("Development measurement unavailable.", file=sys.stderr)
        return action()
    outcome = "interrupted"
    try:
        status = action()
        outcome = "passed" if status in (None, 0) else "failed"
        return status
    except (Exception, SystemExit):
        outcome = "failed"
        raise
    finally:
        try:
            checkpoint(operation, finish=(key, outcome), metrics=metrics)
        except Exception:
            print("Development measurement incomplete.", file=sys.stderr)
        else:
            try:
                if __package__:
                    from .evaluation_state import update
                else:
                    from evaluation_state import update
                update(automatic=True)
            except Exception:
                print("Resume state incomplete.", file=sys.stderr)
            try:
                if __package__:
                    from .evaluation_outcomes import update as compare_outcomes
                else:
                    from evaluation_outcomes import update as compare_outcomes
                compare_outcomes(automatic=True)
            except Exception:
                print("Outcome comparison incomplete.", file=sys.stderr)


def record_activity(**counts):
    """Buffer small numeric observations. Do not replay a session for every read."""
    try:
        if os.getenv("CI") or not os.getenv("CODEX_THREAD_ID"):
            return
        folder = directory()
        if not (folder/"checkpoints.sqlite").is_file() or (folder/"disabled").exists():
            return
        names = {"read_lines", "reread_lines", "pending_reads", "resume_queries",
                 "guide_bytes", "github_reads"}
        if not all(k in names and type(v) is int and v >= 0 for k, v in counts.items()):
            raise ValueError
        with closing(connect(folder)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""CREATE TABLE IF NOT EXISTS activity(
                issue INTEGER, name TEXT, n INTEGER, PRIMARY KEY(issue,name))""")
            db.executemany("""INSERT INTO activity SELECT issue,?,? FROM cursor WHERE true
                              ON CONFLICT(issue,name) DO UPDATE SET n=n+excluded.n""", counts.items())
    except Exception:
        print("Activity measurement incomplete.", file=sys.stderr)


def independent_costs(periods, receipts, pricing, retention, starts):
    """Only an explicit re-enrollment may break the cumulative chain."""
    if pricing["duplicates"] or pricing["sources"] != 1:
        return set()
    if len(starts) == 1:
        return {issue for _, issue in periods} if pricing["equivalent_usd"] is not None else set()

    seen, repeated, valid = set(), set(), set()
    previous = None
    for start, end in zip(starts, starts[1:] + [len(periods)], strict=True):
        issues = {issue for _, issue in periods[start:end]}
        repeated.update(seen & issues)
        seen.update(issues)
        batch = [r for part in receipts[start:end] for r in part]
        # A pause may skip receipts, never roll the thread counters back.
        for row in batch:
            if row is None:
                continue
            if previous and any(c - n < old for c, n, old in
                                zip(row["cumulative"], row["usage"], previous, strict=True)):
                return set()
            previous = row["cumulative"]
        if price(batch, retention)["equivalent_usd"] is not None:
            valid.update(issues)
    return valid - repeated


def summary(retention=None, *, assignments=False):
    folder = directory()
    with closing(connect(folder)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not (folder / "disabled").exists():
            with source().open("rb") as stream:
                collect(db, stream)
        rows = db.execute("SELECT pos,at,kind,value FROM observations ORDER BY pos")
        restarts = set()
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='restarts'").fetchone():
            restarts = {key for key, in db.execute("SELECT period_id FROM restarts")}
        periods = []
        starts = [0]
        for key, pos, issue in db.execute("SELECT id,pos,issue FROM periods ORDER BY id"):
            # Older meters could only resume on the same issue. A normal switch
            # never repeats the current issue, even at the same stream offset.
            if periods and (key in restarts or periods[-1][1] == issue):
                starts.append(len(periods))
            periods.append((pos, issue))
        groups = [[] for _ in periods]
        receipts = [[] for _ in periods]
        indexed = [[] for _ in periods]
        activity = [dict(first=None, last=None, calls=0, compactions=0, response_chars=0)
                    for _ in periods]
        group = 0
        samples, counters = [], {}
        characters = 0
        for pos, at, kind, value in rows:
            while group+1 < len(periods) and periods[group+1][0] <= pos:
                group += 1
            part = activity[group]
            part["first"] = part["first"] or at
            part["last"] = at
            part["calls"] += int(kind == "call")
            part["compactions"] += int(kind == "compacted")
            if kind == "response":
                part["response_chars"] += int(value)
            counters[kind] = counters.get(kind, 0) + 1
            if kind == "token_count":
                samples.append((at, json.loads(value)))
                groups[group].append(samples[-1])
            elif kind == "usage":
                receipts[group].append(json.loads(value))
                if assignments:
                    indexed[group].append((pos, receipts[group][-1]))
            elif kind == "response":
                characters += int(value)
        invalid = "missing" in counters or any(
            a[0] > b[0] or any(a[1][k] > b[1][k] for k in TOKENS)
            for a, b in zip(samples, samples[1:]))
        measured = {}
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='measurements'").fetchone():
            measured = {i: json.loads(v) for i, v in db.execute("SELECT id,counts FROM measurements")}
        checkpoints = [dict(issue=issue, operation=op, revision=rev, started=start,
                            finished=end, outcome=result or "incomplete",
                            **({"metrics": measured[key]} if key in measured else {}))
                       for key, issue, op, rev, start, end, result in db.execute(
                           "SELECT id,issue,operation,revision,started,finished,outcome FROM checkpoints ORDER BY id")]
        parts = [dict(issue=issue, samples=len(batch), cumulative_delta=None if invalid else usage_delta(batch),
                      api=price(records, retention))
                 for (_, issue), batch, records in zip(periods, groups, receipts)]
        pricing = price((item for records in receipts for item in records), retention)
        pauses = len(starts) - 1
        if pauses:
            pricing["equivalent_usd"] = None
        priced = independent_costs(periods, receipts, pricing, retention, starts)
        source_matches = all(row is None or row["source"] == folder.name
                             for batch in receipts for row in batch)
        if not source_matches:
            priced.clear()
            pricing["equivalent_usd"] = None
        for part in parts:
            if part["issue"] not in priced:
                part["api"]["equivalent_usd"] = None
        result = dict(version=1, events=counters, response_chars=characters, checkpoints=checkpoints,
                    periods=parts, api=pricing, pauses=pauses,
                    first=samples[0][0] if samples else None, last=samples[-1][0] if samples else None,
                    tokens=usage_delta(samples) if not (invalid or pauses) else None)
        if assignments:
            if __package__:
                from .evaluation_assignments import report
            else:
                from evaluation_assignments import report
            result["activity"] = {}
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='activity'").fetchone():
                for issue, name, count in db.execute("SELECT issue,name,n FROM activity"):
                    result["activity"].setdefault(issue, {})[name] = count
            result["source_matches"] = source_matches
            for part, details in zip(parts, activity, strict=True):
                part["activity"] = details
            with source().open("rb") as stream:
                result["assignments"] = report(stream, periods, indexed, checkpoints, pricing, retention,
                                               priced_issues=priced)
        return result


def main():
    parser = PrivateParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--enable", type=int, metavar="ISSUE")
    mode.add_argument("--switch", type=int, metavar="ISSUE")
    mode.add_argument("--compare", action="store_true")
    mode.add_argument("--assignments", action="store_true")
    mode.add_argument("--disable", action="store_true")
    parser.add_argument("--retention", choices=["30m", "12h"])
    args = parser.parse_args()
    try:
        if args.disable:
            folder = directory()
            if folder.resolve() != Path.cwd().resolve() / folder:
                raise ValueError
            if not (folder / "disabled").exists():
                with (folder / "disabled").open("x"):
                    pass
        elif args.switch is not None:
            switch(args.switch)
        elif args.enable is not None:
            enable(args.enable)
        elif args.compare:
            if __package__:
                from .evaluation_assignments import review
            else:
                from evaluation_assignments import review
            data = summary(args.retention, assignments=True)
            print(json.dumps(review(data["assignments"], json.load(sys.stdin)), sort_keys=True))
        else:
            print(json.dumps(summary(args.retention, assignments=args.assignments), sort_keys=True))
    except Exception:
        sys.exit("Development measurement unavailable. Check enrollment and source continuity.")


if __name__ == "__main__":
    main()
