"""Summarize one captured companion-smoke decision result per file.

No raw input, file paths, identities or unvalidated strings are echoed.
"""
import json
import sys
from collections import Counter
from pathlib import Path


def read_trial(path):
    results = []
    with Path(path).open() as stream:
        for line in stream:
            if not line.startswith("{"):
                continue
            value = json.loads(line)
            if "status" in value:
                results.append(value)
    result, = results
    evidence = result["evidence"]
    if (result["status"] != "pass" or result["actions"] != ["decision"]
            or result["scope"] != "isolated-local-minecraft-no-provider"
            or evidence["providerCalls"] != 0 or len(result["cleanup"]) != 9
            or not all(v is True for v in result["cleanup"].values())):
        raise ValueError
    d = evidence["decision"]
    scene, mode, t = d["scene"], d["mode"], d["t"]
    if mode not in ("A", "B", "C", "D") or scene not in ("front", "empty", "wall"):
        raise ValueError
    if not all(type(v) is int and v >= 0 for v in t.values()):
        raise ValueError
    if (not isinstance(d["complete"], bool) or "clear" not in t
            or t["clear"] < 4500 or "reply" not in t
            or (scene != "empty" and "present" not in t)):
        raise ValueError
    if not all(type(d[k]) is int and d[k] >= 0 for k in
               ("calls", "logs", "deaths", "losses", "maxGap", "elapsed", "steps", "loopMax", "overlap")):
        raise ValueError
    return d


def metrics(d):
    t = d["t"]
    front = d["scene"] == "front"
    away = all(k in t for k in ("away", "danger", "move")) and (
        t["danger"] <= t["move"] <= t["away"]
        < min(t.get("removed", t["clear"]), t.get("damaged", t["clear"])))
    return Counter(
        trials=1, notified=int("notified" in t), missed=int(front and "danger" not in t),
        escaped=int(front and away), false_alarm=int(not front and "interrupt" in t),
        damaged=int("damaged" in t), deaths=max(d["losses"], d["deaths"]),
        overlap=d["overlap"], requests=d["calls"], reused=int("reuse" in t),
        retry=int("retry" in t), missing_receipt=int(d["scene"] != "empty" and "received" not in t),
        complete=int(d["complete"] is True and
            "complete" in t and d["logs"] >= 4 and not d["deaths"] and not d["losses"]))


def main(paths):
    if not paths or len({Path(p).resolve() for p in paths}) != len(paths):
        raise ValueError
    groups = {}
    for path in paths:
        d = read_trial(path)
        groups.setdefault((d["scene"], d["mode"]), Counter()).update(metrics(d))
    for (scene, mode), totals in sorted(groups.items()):
        print(json.dumps(dict(scene=scene, mode=mode, **totals)))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (ValueError, OSError, KeyError, AttributeError, TypeError):
        sys.exit("Invalid, missing, duplicate or incomplete trial input.")
