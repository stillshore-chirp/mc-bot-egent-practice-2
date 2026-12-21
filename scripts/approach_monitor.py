"""Read aggregate route checks from the local dashboard; never emit world data."""
import argparse
from collections import Counter
import http.client
import json
import time


def current():
    conn = http.client.HTTPConnection("127.0.0.1", 4310, timeout=2)
    try:
        conn.request("GET", "/api/history?at=0&lite=1",
                     headers={"Sec-Fetch-Site": "same-origin", "X-Companion-Dashboard": "1"})
        resp = conn.getresponse()
        if resp.status != 200:
            raise ValueError()
        frame = json.loads(resp.read(4 * 1024 * 1024))
        if frame.get("gap") is not False:
            raise ValueError()
        return frame["sample"]["status"].get("decisions") or []
    finally:
        conn.close()


def tally(rows, seen, counts):
    # The six most recent decisions overlap. A pending move can complete on
    # a later read. Only its first terminal result contributes to the total.
    if not isinstance(rows, list) or len(rows) > 6:
        raise ValueError()
    for row in rows:
        when = row.get("at")
        audit = row.get("approach")
        if row.get("stage") != "selection" or not audit:
            continue
        if type(when) is not int or not isinstance(audit, dict):
            raise ValueError()
        fields = ("covered", "unshielded", "otherRisk")
        if any(type(audit.get(k)) is not int or audit[k] < 0 for k in fields):
            raise ValueError()
        chosen = audit.get("selectedCovered")
        state = audit.get("arrival")
        if (type(chosen) is not bool or
                (chosen and (row.get("op") != "move_to" or not audit["covered"]
                             or state not in ("pending", "confirmed", "missed"))) or
                (not chosen and state is not None)):
            raise ValueError()
        if when not in seen:
            counts["selections"] += 1
            for k in fields:
                counts[k] += audit[k]
            if chosen:
                counts["coveredSelections"] += 1
            seen[when] = False
        if chosen and not seen[when] and state in ("confirmed", "missed"):
            counts[state] += 1
            seen[when] = True
    for old in sorted(seen)[:-24]:
        del seen[old]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=int, default=0)
    args = parser.parse_args()
    if not 0 <= args.seconds <= 86400:
        parser.error("duration must be within one day")
    counts = Counter()
    seen = {}
    end = time.monotonic() + args.seconds
    previous = None
    while True:
        try:
            tally(current(), seen, counts)
        except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError, AttributeError):
            counts["gaps"] += 1
        if previous != counts:
            print(json.dumps(dict(counts, at=int(time.time())), sort_keys=True), flush=True)
            previous = counts.copy()
        if time.monotonic() >= end:
            return 0 if counts["selections"] else 2
        time.sleep(min(2, max(0, end - time.monotonic())))


if __name__ == "__main__":
    raise SystemExit(main())
