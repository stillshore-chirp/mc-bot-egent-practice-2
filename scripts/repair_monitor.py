"""Reconcile saved overworld repair plans, subsequent placements and live tiles."""
import argparse
from collections import Counter
from contextlib import contextmanager
import http.client
import json
import math
from pathlib import Path
import sqlite3
import sys
import time

DIMENSIONS = ("overworld", "minecraft:overworld")
MATERIALS = ("glass", "stone_bricks", "smooth_stone", "dirt", "stone", "cobblestone")


@contextmanager
def snapshot(path):
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
    try:
        db.execute("PRAGMA query_only = ON")
        db.execute("BEGIN")
        yield db
    finally:
        db.close()


def cell(row, *, operation=False):
    pos = row["position"]
    point = tuple(pos[k] for k in "xyz")
    # Body accepts fractional placement targets, then floors each axis.
    # Saved repair cells themselves must already be integral.
    if operation and all(type(n) in (int, float) and abs(n) <= 30000001 for n in point):
        point = tuple(math.floor(n) for n in point)
    if not all(type(n) is int and abs(n) <= 30000000 for n in point):
        raise ValueError()
    if not isinstance(row["item"], str) or not row["item"]:
        raise ValueError()
    return (row["item"], *point)


def plan(db):
    row = db.execute("SELECT payload FROM companion_room WHERE id=1").fetchone()
    return {cell(r) for r in json.loads(row[0])["repairs"] if r["dimension"] in DIMENSIONS}


def evidence(before, current):
    # A journal sequence alone can overlap across worlds or restored branches.
    with snapshot(before) as db:
        old = plan(db)
        anchor = db.execute("SELECT journal_id,recorded_at,payload_json FROM companion_journal "
                            "WHERE kind='outcome' ORDER BY journal_id DESC LIMIT 1").fetchone()
    with snapshot(current) as db:
        new = plan(db)
        if not anchor or db.execute(
            "SELECT journal_id,recorded_at,payload_json FROM companion_journal "
            "WHERE journal_id=? AND kind='outcome'", (anchor[0],)
        ).fetchone() != anchor:
            raise ValueError()
        placed = set()
        rows = db.execute("SELECT payload_json FROM companion_journal "
                          "WHERE kind='outcome' AND journal_id>?", (anchor[0],))
        for (payload,) in rows:
            record = json.loads(payload)
            op = record.get("operation") or {}
            if op.get("kind") != "place" or record.get("status") != "successful":
                continue
            body = record.get("bodyEvidence") or {}
            if (body.get("sameLife") is True and
                    all((body.get(k) or {}).get("dimension") in DIMENSIONS for k in ("before", "after"))):
                placed.add(cell(op, operation=True))
    return old, new, placed


def tile(x, z, cut):
    # Fixed local endpoint, no redirects, proxies, cookies or credential loading.
    connection = http.client.HTTPConnection("127.0.0.1", 4310, timeout=2)
    try:
        connection.request("GET", f"/api/terrain?x={x}&z={z}&cut={cut}",
                           headers={"Sec-Fetch-Site": "same-origin", "X-Companion-Dashboard": "1"})
        response = connection.getresponse()
        if response.status != 200:
            return None
        data = json.loads(response.read(524288))
        if data["dimension"] in DIMENSIONS:
            return data
    finally:
        connection.close()


def observe(target, fetch):
    item, x, y, z = target
    data = fetch(x, z, 0)
    if data and data["top"] != y and abs(y - data["top"]) <= 48:
        data = fetch(x, z, y - data["top"])
    if data and data["top"] == y:
        for i, j, k, name in data["columns"]:
            if (i, k) == (x, z):
                return "matched" if (j, name) == (y, item) else "different"
    return "unobserved"


def report(before, current, fetch=tile):
    old, new, placed = evidence(before, current)
    counts = Counter()
    materials = Counter()
    deadline = time.monotonic() + 10
    for target in sorted(old - new):
        if target not in placed:
            counts["noPlacement"] += 1
            continue
        state = "unobserved"
        if time.monotonic() < deadline:
            try:
                state = observe(target, fetch)
            except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError, RecursionError):
                pass
        counts[state] += 1
        if state == "matched":
            materials[target[0] if target[0] in MATERIALS else "other"] += 1
    return {"before": len(old), "current": len(new), "pending": len(old & new),
            "removed": len(old - new), "added": len(new - old),
            "removedResults": dict(counts), "matchedMaterials": dict(materials)}


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--before", type=Path, required=True)
    args.add_argument("--db", type=Path, default=Path("data/companion.sqlite"))
    config = args.parse_args()
    try:
        result = report(config.before, config.db)
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError, RecursionError):
        print("No comparable repair snapshots or retained journal boundary.", file=sys.stderr)
        return 2
    print(json.dumps(result, sort_keys=True))
    return int(bool(result["removedResults"].get("unobserved")))


if __name__ == "__main__":
    sys.exit(main())
