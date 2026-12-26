"""Compare adjacent windows of recorded fieldwork. No identifiers or free text leave this process."""
import argparse
import json
import math
import re
import sqlite3
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from scripts.life_window import episodes, stamp
from scripts.movement_monitor import xyz

FIELD = {"move_to", "move_relative", "dig", "collect_item"}
WORK = {"dig", "craft", "place", "collect_item"}
HOUR = 3_600_000


def ratio(n, d):
    return round(n / d, 4) if d else None


def actions(db, start, end):
    # Link decisions to executed operations by unique identity, never by proximity.
    index = {}
    for op in episodes(db, start, end, include_crossing=False):
        key = op.get("operationId") if isinstance(op, dict) else None
        if isinstance(key, str) and key:
            index[key] = op if key not in index else None
    return index


def decision(row, index, end):
    seq, boot, at, missed, payload, report = row
    d = json.loads(payload)
    if d["version"] != 1 or d["at"] != at or type(boot) is not int:
        raise ValueError
    if d["stage"] == "preview":
        return None
    if d["stage"] != "selection":
        raise ValueError
    result = json.loads(report)
    finished = result["ended"]
    if type(finished) is not int or not at <= finished <= end:
        raise ValueError
    previous = at
    steps = []
    for ref in result["operations"]:
        op = index.get(ref["id"])
        b = op["bodyEvidence"]
        first, last = b["before"], b["after"]
        a, z = stamp(b["startedAt"]), stamp(b["completedAt"])
        if (not isinstance(ref["kind"], str) or op["operation"]["kind"] != ref["kind"] or op["status"] != ref["status"]
                or not previous <= a <= z <= finished or b["sameLife"] is not True
                or not first["dimension"] or first["dimension"] != last["dimension"]
                or d["dimension"] != last["dimension"]):
            raise ValueError
        previous = z
        steps.append((ref["kind"], ref["status"], z-a, xyz(first["position"]), xyz(last["position"])))
    if not steps:
        raise ValueError
    return d, result, steps


def fieldwork(rows, index, start, end):
    totals = Counter()
    gain, coverage = Counter(), Counter()
    prior = boot = last = seq = None
    watermark = start
    used = set()
    for row in rows:
        n, run, at, missed = row[:4]
        gap = bool(missed or (seq is not None and n != seq+1))
        if run != boot or gap:
            if gap:
                totals["gaps"] += 1
            if run != boot:
                totals["boots"] += 1
            prior = last = None
        seq, boot = n, run
        try:
            parsed = decision(row, index, end)
            if parsed is None:
                continue
            d, result, steps = parsed
            ids = [r["id"] for r in result["operations"]]
            if (len(set(ids)) != len(ids) or used.intersection(ids) or
                    at < watermark or not isinstance(d.get("reason"), str)):
                raise ValueError
            used.update(ids)
        except (KeyError, ValueError, TypeError, AttributeError, OverflowError, RecursionError):
            if not gap:
                totals["gaps"] += 1
            prior = last = None
            continue
        if last is None or at-last > 5000:
            prior = None
        else:
            totals["observed"] += at-last
        watermark = last = result["ended"]
        totals["observed"] += last-at
        totals["decisions"] += 1
        if all(step[0] in FIELD for step in steps):
            totals["eligible"] += 1
            for key in ("raw", "diamond"):
                before, after = d.get("before"), result.get("after")
                a, b = (v.get(key) if isinstance(v, dict) else None for v in (before, after))
                if all(type(x) is int and x >= 0 for x in (a, b)):
                    coverage[key] += 1
                    gain[key] += max(0, b-a)
        mining = any(term in (d.get("reason") or "") for term in
                     ("ダイヤ自動調達", "採掘", "掘進", "試掘", "坑道", "鉄鉱"))
        if mining:
            totals["mining"] += last-at
        for kind, status, ms, a, b in steps:
            if kind == "dig" and status == "successful":
                totals["digs"] += 1
                if mining:
                    totals["digTime"] += ms
            if kind not in ("move_to", "move_relative") or not a or not b:
                prior = None
                continue
            totals["moves"] += 1
            if math.dist(a, b) < 0.25:
                if status == "failed":
                    totals["stalled"] += ms
                    totals["stalls"] += 1
                prior = None
                continue
            if prior and prior[0] == d["dimension"] and math.dist(prior[2], a) < 0.75:
                totals["pairs"] += 1
                if math.dist(prior[1], b) < 0.75 and math.dist(a, b) >= 1:
                    totals["returns"] += 1
            prior = (d["dimension"], a, b)
    ms = totals["observed"]
    def mineral(key):
        count = coverage[key]
        return dict(sampled=count, eligible=totals["eligible"],
                    gained=gain[key] if count else None,
                    perObservedHour=ratio(gain[key]*HOUR, ms)
                    if count and count == totals["eligible"] else None)
    return dict(observedMs=ms, unobservedMs=end-start-ms, boots=totals["boots"],
                decisions=totals["decisions"], gaps=totals["gaps"],
                ironOre=mineral("raw"), diamonds=mineral("diamond"),
                miningMs=totals["mining"], successfulDigMs=totals["digTime"],
                digShare=ratio(totals["digTime"], totals["mining"]),
                successfulDigs=totals["digs"] if ms else None,
                movePairs=totals["pairs"], returns=totals["returns"],
                returnShare=ratio(totals["returns"], totals["pairs"]),
                moves=totals["moves"], stalledMoves=totals["stalls"],
                stalledMoveMs=totals["stalled"] if totals["moves"] else None)


def survival(lives, index, start, end):
    recovered = []
    for op in index.values():
        try:
            body = op["bodyEvidence"]
            if (op["status"] == "successful" and op["operation"]["kind"] in WORK
                    and body["sameLife"] is True):
                recovered.append((stamp(body["startedAt"]), stamp(body["completedAt"])))
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
    deaths = sorted({stamp(e["deathAt"]): e.get("respawnAt") if
                     e.get("respawnSource") == "minecraft_observed" else None for e in lives
                     if e["deathSource"] == "minecraft_observed"}.items())
    partial = len(deaths) >= 8 and deaths[0][0] > start
    selected = [(a, b) for a, b in deaths if start <= a < end]
    returned = resumed = pending = 0
    for i, (death, respawn) in enumerate(selected):
        stop = selected[i+1][0] if i+1 < len(selected) else end
        r = stamp(respawn) if respawn else stop
        if death <= r < stop:
            returned += 1
            if any(r <= a <= b < min(stop, r+120000) for a, b in recovered):
                resumed += 1
            elif stop == end and (end-r < 120000 or not any(a >= r for a, _ in recovered)):
                pending += 1
        elif stop == end:
            pending += 1
    return dict(observedDeaths=len(selected) if lives else None, partial=partial or not lives,
                respawned=returned, resumedWork=resumed, pending=pending,
                observedResumeShare=ratio(resumed, len(selected)-pending) if not partial else None)


def missions(room, start, end):
    # Only count system completion events. A chat suggestion is not a completion.
    done = assisted = automatic = 0
    changes = room.get("changes", [])
    for m in room.get("messages", []):
        if not (m["from"] == "system" and m["topic"] == "mission" and m.get("job")
                and start <= m["at"] < end and m["text"].endswith(" 完了")):
            continue
        done += 1
        prefix = "#" + str(m["job"]) + " "
        trace = [v["text"][len(prefix):] for v in changes
                 if v["at"] <= m["at"] and v["text"].startswith(prefix)]
        inserted = re.compile(r"^#\d+ (?:会話|指令)・#" + str(m["job"]) + "へ工程を挿入")
        if (any(x.startswith(("会話・", "指令・", "回答を受けて")) for x in trace)
                or any(v["at"] <= m["at"] and inserted.match(v["text"]) for v in changes)):
            assisted += 1
        elif (any(x in ("作業を追加", "即時割り込みで追加") for x in trace)
              and not any(x.startswith(("確認待ち", "再試行", "調達方法の確認")) for x in trace)):
            automatic += 1
    return dict(completions=done, withoutRecordedHelp=automatic, assisted=assisted,
                unknown=done-automatic-assisted, unassistedShare=ratio(automatic, assisted+automatic),
                limitedHistory=len(room.get("messages", [])) >= 400 or len(changes) >= 60)


def compare(path, end, width):
    db = sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True, timeout=2)
    try:
        db.execute("BEGIN")
        room = json.loads(db.execute("SELECT payload FROM companion_room WHERE id=1").fetchone()[0])
        life = db.execute("SELECT json_extract(metadata_json,'$.observedLifeEpisodes.episodes') "
                          "FROM companion_memories WHERE kind='life' AND source='minecraft_observed' "
                          "AND status='active' AND json_extract(metadata_json,"
                          "'$.observedLifeEpisodes.version')=1 "
                          "ORDER BY updated_at DESC, memory_id DESC LIMIT 1").fetchone()
        lives = json.loads(life[0]) if life else []
        def window(begin):
            stop = begin + width
            idx = actions(db, begin, stop)
            rows = db.execute("SELECT seq,boot,at,missed,payload,report FROM life_decisions "
                              "WHERE at>=? AND at<? ORDER BY seq", (begin, stop))
            return dict(start=begin, end=stop, field=fieldwork(rows, idx, begin, stop),
                        survival=survival(lives, idx, begin, stop), missions=missions(room, begin, stop))
        return {"previous": window(end-2*width), "current": window(end-width)}
    finally:
        db.close()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--db", type=Path, required=True)
    cli.add_argument("--minutes", type=int, default=15)
    cli.add_argument("--until", help="exclusive ISO timestamp with timezone")
    args = cli.parse_args()
    try:
        if not 1 <= args.minutes <= 120:
            raise ValueError
        until = stamp(args.until or datetime.now(timezone.utc).isoformat())
        print(json.dumps(compare(args.db, until, args.minutes*60000), allow_nan=False))
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, OSError, sqlite3.Error, OverflowError):
        cli.exit(1, "Quality observations unavailable. Check the interval and archive.\n")
