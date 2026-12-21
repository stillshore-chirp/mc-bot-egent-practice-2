"""Combine the sanitized events, scenario journal and reviewed follow-ups."""
import argparse
import json
from pathlib import Path
from datetime import datetime
if __package__:
    from .behavior_history import outcomes, report
else:
    from behavior_history import outcomes, report


def read_lines(path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line]


def summarize(folder, begin, end):
    cache = json.loads((folder/"behavior-events.json").read_text())
    if end > datetime.fromisoformat(cache["as_of"]):
        raise ValueError("refresh events")
    decisions = read_lines(folder/"behavior-decisions.jsonl")
    reviews = {r["id"]: r for r in read_lines(folder/"behavior-followup.jsonl")
               if datetime.fromisoformat(r["observed"]) < end}
    attempts = []
    for row in decisions:
        if not begin <= datetime.fromisoformat(row["at"]) < end:
            continue
        follow = reviews.get(row["at"], {})
        attempts.append(dict(id=row["at"], issues=sorted(set(filter(None, [
            row["issue"], *follow.get("shared", [])]))),
            scope="full" if "full" in row["required"] else "local",
            passed=row["passed"],elapsed_ms=row["elapsed_ms"],wait_ms=follow.get("wait_ms"),
            retries=follow.get("retries"),executed=row["executed"],reused=row["reused"],
            excluded=row["excluded"],followup=follow.get("outcome")))
    result = outcomes(cache["issues"], attempts)
    result["decisions"] = [{
        key: row.get(key) for key in ("at","revision","issue","owner","base","periodic","integration",
                                      "reason","stage","evidence","executed","reused","excluded","elapsed_ms","passed")
    } for row in decisions if begin <= datetime.fromisoformat(row["at"]) < end]
    result["as_of"] = cache["as_of"]
    result["attempts"] = [{k: attempt.get(k) for k in
        ("scene","inputs","revision","started","elapsedMs","stage","phase","passed")}
        for attempt in read_lines(folder/"behavior-attempts.jsonl")
        if begin <= datetime.fromisoformat(attempt["started"]) < end]
    result["version"] = 1
    result["flow"] = [report(cache["issues"],begin,end,k) for k in (None,"行動","親","運用","未分類")]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--folder",type=Path,default=Path("data/evaluation"))
    parser.add_argument("--start",type=datetime.fromisoformat,required=True)
    parser.add_argument("--end",type=datetime.fromisoformat,required=True)
    args = parser.parse_args()
    print(json.dumps(summarize(args.folder,args.start,args.end),ensure_ascii=False))
