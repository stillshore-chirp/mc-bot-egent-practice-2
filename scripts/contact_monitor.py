"""Reconcile recorded movement, shooter sightings and planner observations.

Only fixed categories and counts leave the process. No inference of survival,
successful cover, cause of damage or resumption across operation boundaries.
"""
import argparse
import json
import math
import sqlite3
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from scripts.life_window import stamp
from scripts.quality_monitor import decision

SHOOTERS = {"skeleton", "stray", "bogged", "pillager"}
ERRORS = (ValueError, KeyError, TypeError, AttributeError, IndexError, OverflowError, RecursionError)


def sight(contact, key):
    if not isinstance(contact, dict) or key not in contact:
        return "unknown"
    mob = contact[key]
    if mob is None:
        return "clear"
    if not isinstance(mob, dict):
        return "unknown"
    distance = mob.get("distance")
    if type(distance) not in (float, int) or not 0 <= distance <= 16:
        return "unknown"
    name = mob.get("species")
    if name in ("witch", "drowned"):
        return "other"
    return "shooter" if isinstance(name, str) and name in SHOOTERS else "unknown"


def moves(records, start, end, counts):
    index, contacts = {}, {}
    for raw, in records:
        counts["records"] += 1
        try:
            item = json.loads(raw)
            op = item["outcome"]
            key = op["operationId"]
            if not isinstance(key, str) or not key:
                raise ValueError
        except ERRORS:
            counts["invalid"] += 1
            continue
        if key in index:
            counts["duplicates"] += 1
            index[key] = None
        else:
            index[key] = op
            contacts[key] = item.get("ranged")

    observed = {}
    for key, op in index.items():
        if op is None:
            continue
        try:
            body = op["bodyEvidence"]
            if not start <= stamp(body["startedAt"]) <= stamp(body["completedAt"]) < end:
                counts["outside"] += 1
                index[key] = None
                continue
            if op["operation"]["kind"] != "move_to":
                continue
            counts["moves"] += 1
            if op["status"] != "successful":
                counts["interrupted" if op["status"] == "interrupted" else "otherStatus"] += 1
                continue
            counts["successful"] += 1
            if body["sameLife"] is not True or body["recoveryRequired"] is not False:
                counts["discontinuous"] += 1
                continue
            left, right = body["before"], body["after"]
            if not left["dimension"] or left["dimension"] != right["dimension"]:
                raise ValueError
            first, last = sight(contacts[key], "before"), sight(contacts[key], "after")
            counts[f"{first}_{last}"] += 1
            if first == "shooter":
                hp = [left.get("health"), right.get("health")]
                known = all(type(x) in (int, float) and math.isfinite(x) for x in hp)
                if not known:
                    counts["unknownHealth"] += 1
                elif hp[1] < hp[0]:
                    counts[f"healthDown_{last}"] += 1
                # A version-specific marker, not proof of the chosen route.
                if op.get("expectedOutcome") == "退避後の位置と敵との距離を再確認":
                    counts[f"escapeLabel_{last}"] += 1
                observed[key] = last
        except ERRORS:
            index[key] = None
            counts["invalid"] += 1
    return index, observed


def choices(rows, index, observed, end):
    counts, references = Counter(), Counter()
    reports = []
    previous = None
    for row in rows:
        seq, boot, at, missed, raw, report = row
        counts["records"] += 1
        try:
            d = json.loads(raw)
            stage = d["stage"]
            if (d["version"] != 1 or d["at"] != at or stage not in ("selection", "preview")
                    or type(boot) is not int):
                raise ValueError
            alarm, method = d["review"]["alarm"], d["review"]["method"]
            if not isinstance(alarm, str) or not isinstance(method, str):
                raise ValueError
        except ERRORS:
            counts["invalid"] += 1
            previous = None
            continue
        counts[stage] += 1
        if alarm:
            counts[stage + "WithAlarm"] += 1
        if (previous is None or missed or previous[0] != seq - 1 or boot != previous[1]
                or not 0 <= at - previous[2] <= 60000):
            counts["segments"] += 1
            if alarm:
                counts["activeAtBoundary"] += 1
        else:
            prior, plan = previous[3:]
            if alarm and not prior:
                counts["becameActive"] += 1
            elif prior and not alarm:
                counts["cleared"] += 1
            elif alarm:
                counts["sameAlarm" if alarm == prior else "changedAlarm"] += 1
                if plan != method:
                    counts["methodChangedWhileActive"] += 1
        previous = seq, boot, at, alarm, method
        if stage != "selection":
            continue
        if not report:
            counts["missingReport" if d.get("op") else "noOperation"] += 1
            continue
        try:
            result = json.loads(report)
            if type(result["ended"]) is not int or not isinstance(result["operations"], list):
                raise ValueError
            keys = [ref["id"] for ref in result["operations"]]
            if not all(isinstance(k, str) and k for k in keys):
                raise ValueError
            references.update(keys)
            # Validate kind, status, dimension, ordering and life continuity.
            if result["ended"] >= end or not decision(row, index, end):
                raise ValueError
            reports.append(keys)
        except ERRORS:
            counts["unverifiedReports"] += 1
    linked = set()
    for keys in reports:
        if all(references[key] == 1 for key in keys):
            linked.update(keys)
            counts["matchedReports"] += 1
        else:
            counts["unverifiedReports"] += 1
    for key, last in observed.items():
        if references[key] > 1:
            counts["ambiguous"] += 1
        elif key in linked:
            counts["linked_" + last] += 1
        else:
            counts["unlinked_" + last] += 1
    return counts


def summarize(db, start, end):
    def utc(t):
        return datetime.fromtimestamp(t / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    if end <= start:
        raise ValueError
    records = db.execute("SELECT metadata_json FROM companion_memories WHERE kind='episode' "
                         "AND created_at>=? AND created_at<?", (utc(start), utc(end)))
    counts = Counter()
    index, observed = moves(records, start, end, counts)
    rows = db.execute("SELECT seq,boot,at,missed,payload,report FROM life_decisions "
                      "WHERE at>=? AND at<? ORDER BY seq", (start, end))
    return dict(operations=counts, decisions=choices(rows, index, observed, end))


def read(path, start, end):
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
    try:
        db.execute("BEGIN")
        return summarize(db, start, end)
    finally:
        db.close()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--db", type=Path, required=True)
    cli.add_argument("--start", required=True)
    cli.add_argument("--end", required=True)
    args = cli.parse_args()
    try:
        print(json.dumps(read(args.db, stamp(args.start), stamp(args.end)), sort_keys=True))
    except ERRORS + (OSError, sqlite3.Error):
        cli.exit(1, "Contact observations unavailable. Check interval and archive.\n")
