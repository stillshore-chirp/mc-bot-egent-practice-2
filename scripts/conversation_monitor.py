"""Count retained records, never transcript text or unique exchanges."""
import json
import re
import sqlite3
import sys
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path


def millis(value):
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)", value):
        raise ValueError
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return (stamp - datetime(1970, 1, 1, tzinfo=timezone.utc)) // timedelta(milliseconds=1)


def room(db):
    row = db.execute("SELECT payload FROM companion_room WHERE id=1").fetchone()
    if row is None:
        raise ValueError
    messages = json.loads(row[0])["messages"]
    if not isinstance(messages, list):
        raise ValueError
    for m in messages:
        channel = m.get("channel", "unspecified")
        if ("channel" in m and channel not in ("dashboard", "game", "note")) or m["from"] not in (
            "owner", "bot", "system"
        ):
            raise ValueError
        yield m["at"], channel, m["from"], m["text"]


def journal(db):
    for at, role, content in db.execute(
        "SELECT recorded_at, role, content FROM companion_journal WHERE kind='message'"
    ):
        if role not in ("owner", "companion"):
            raise ValueError
        yield millis(at), "message", role, content


def summarize(records, start, end, matches):
    counts = {}
    before = after = False
    for at, channel, role, content in records:
        if type(at) is not int or not 0 <= at <= 253402300799999 or not isinstance(content, str):
            raise ValueError
        if at < start:
            before = True
        elif at >= end:
            after = True
        elif matches is None or matches(content):
            counts.setdefault(channel, Counter())[role] += 1
    return {"status": "ok", "counts": counts, "hasEarlier": before, "hasLater": after}


def inspect(path, since, until, matches=None):
    """Optional local predicate sees only in-window text. Never print its input."""
    start, end = millis(since), millis(until)
    if start >= end or not path.is_absolute():
        raise ValueError
    result = {}
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA query_only = ON")
        db.execute("BEGIN")
        for name, source in (("room", room), ("journal", journal)):
            try:
                result[name] = summarize(source(db), start, end, matches)
            except (sqlite3.Error, ValueError, KeyError, TypeError, AttributeError, RecursionError):
                result[name] = {"status": "unavailable"}
    return result


def main():
    try:
        _, path, since, until = sys.argv
        data = inspect(Path(path), since, until)
        print(json.dumps(data, sort_keys=True))
        return 0 if all(v["status"] == "ok" for v in data.values()) else 2
    except Exception:
        print("Cannot inspect history. Check database and time range.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
