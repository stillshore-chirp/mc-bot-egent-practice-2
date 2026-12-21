"""Compare two local snapshots of prospecting progress without disclosing destinations."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import sqlite3
import sys

from scripts.movement_monitor import STATUSES, SURVEYS, xyz
from scripts.repair_monitor import snapshot

HOME = "資材の探索を終え拠点に戻る"
GALLERY = "水平な坑道を確認"
CLIMB = "資材探索の帰路・階段を上る"
STAIR = "照明をたどる"
DIRECT = "再開時から既設の照明をたどる"
LIMIT = 18
ANCHOR = ("SELECT journal_id,recorded_at,payload_json FROM companion_journal "
          "WHERE kind='outcome' ")


def point(value):
    p = xyz(value)
    if not p:
        raise ValueError()
    return tuple(math.floor(x) for x in p)


def history(db):
    state = db.execute("SELECT payload FROM companion_room WHERE id=1").fetchone()
    if not state:
        raise ValueError()
    rows = json.loads(state[0])["prospect"]
    if not isinstance(rows, list) or len(rows) > LIMIT:
        raise ValueError()
    result = [point(row) for row in rows]
    if any(p != xyz(row) for p, row in zip(result, rows)):
        raise ValueError()
    return result


def approach_counts(rows):
    """Only adjacent, observed moves can support an approach comparison."""
    counts = Counter()
    active = None
    for payload, in rows:
        row = json.loads(payload)
        op = row.get("operation") or {}
        evidence = row.get("bodyEvidence") or {}
        before = evidence.get("before") or {}
        after = evidence.get("after") or {}
        here = xyz(before.get("position"))
        there = xyz(after.get("position"))
        dim = before.get("dimension")
        if (not dim or dim != after.get("dimension") or not here or not there
                or evidence.get("sameLife") is not True):
            active = None
            continue
        if active and (active["dimension"] != dim or math.dist(here, active["last"]) > 3):
            active = None
        if op.get("kind") != "move_to":
            if active and math.dist(here, there) > 3:
                active = None
            continue
        purpose = row.get("purpose") or ""
        radius = op.get("range")
        if (row.get("status") != "successful" or type(radius) not in (float, int)
                or not 0 <= radius <= 3 or not xyz(op.get("position"))
                or math.dist(point(op["position"]), point(after["position"])) > radius):
            active = None
            continue
        if DIRECT in purpose or SURVEYS[2] in purpose:
            active = dict(dimension=dim, last=there, legs=1, low=there[1],
                          direct=DIRECT in purpose, climbing=False)
        elif active and STAIR in purpose and not active["climbing"]:
            active["legs"] += 1
            if active["legs"] <= 3:
                active["low"] = min(active["low"], there[1])
            active["last"] = there
        elif active and (CLIMB in purpose or GALLERY in purpose):
            active["climbing"] = True
            active["last"] = there
        elif active and HOME in purpose:
            # Compare to the return target, not a possibly lower restart point.
            depth = point(op["position"])[1] - math.floor(active["low"])
            if active["direct"]:
                counts["directReturns"] += 1
                if depth >= 8:
                    counts["directDeepReturns"] += 1
            elif active["legs"] == 3 and depth < 8 and not active["climbing"]:
                counts["shallowDetours"] += 1
            active = None
        else:
            active = None
    return counts


def compare(before, current):
    with snapshot(before) as db:
        expected = history(db)
        anchor = db.execute(ANCHOR + "ORDER BY journal_id DESC LIMIT 1").fetchone()
    with snapshot(current) as db:
        if not anchor or db.execute(ANCHOR + "AND journal_id=?", (anchor[0],)).fetchone() != anchor:
            raise ValueError()
        actual = history(db)
        rows = db.execute("SELECT payload_json FROM companion_journal WHERE kind='outcome' "
                          "AND journal_id>? ORDER BY journal_id", (anchor[0],)).fetchall()
    counts = Counter()
    counts.update(approach_counts(rows))
    visits = []
    gallery = None
    for payload, in rows:
        row = json.loads(payload)
        op = row.get("operation") or {}
        evidence = row.get("bodyEvidence") or {}
        if gallery and (evidence.get("sameLife") is not True or
                        any((evidence.get(k) or {}).get("dimension") != gallery[0]
                            for k in ("before", "after"))):
            gallery = None
        if op.get("kind") != "move_to":
            continue
        purpose = row.get("purpose") or ""
        if not isinstance(purpose, str):
            raise ValueError()
        home = HOME in purpose
        climb = CLIMB in purpose
        if not home and not climb and not any(label in purpose for label in SURVEYS):
            continue
        status = row["status"]
        if status not in STATUSES:
            raise ValueError()
        if climb and not gallery:
            continue
        if status != "successful":
            if climb:
                counts["galleryClimbMisses"] += 1
                continue
            counts["returnMisses" if home else status] += 1
            continue
        body = row["bodyEvidence"]
        start, end = body["before"], body["after"]
        reach = op["range"]
        if (not start["dimension"] or start["dimension"] != end["dimension"]
                or body["sameLife"] is not True or type(reach) not in (float, int)
                or not 0 <= reach <= 3):
            raise ValueError()
        target = point(op["position"])
        if math.dist(target, point(end["position"])) > reach:
            if climb:
                counts["galleryClimbMisses"] += 1
                continue
            counts["returnMisses" if home else "outsideRange"] += 1
        elif climb:
            if point(end["position"])[1] >= gallery[1] + 3 and not gallery[2]:
                counts["galleryAscents"] += 1
                gallery = (gallery[0], gallery[1], True)
        elif home:
            counts["returns"] += 1
            if gallery and gallery[2] and point(end["position"])[1] >= gallery[1] + 7:
                counts["galleryReturns"] += 1
            gallery = None
        else:
            visits.append(target)
            gallery = None
            if GALLERY in purpose:
                counts["galleryArrivals"] += 1
                gallery = (end["dimension"], point(end["position"])[1], False)
    return {"arrivals": len(visits), "distinct": len(set(visits)), "compared": min(LIMIT, len(visits)),
            "saved": len(actual), "matched": (expected + visits)[-LIMIT:] == actual, **counts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", required=True, type=Path)
    parser.add_argument("--db", type=Path, default=Path("data/companion.sqlite"))
    args = parser.parse_args()
    try:
        result = compare(args.before, args.db)
    except (sqlite3.Error, OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError):
        print("Cannot reconcile prospect history. Check overlap and observations.", file=sys.stderr)
        return 2
    print(json.dumps(result, sort_keys=True))
    return 0 if result["matched"] else 1


if __name__ == "__main__":
    sys.exit(main())
