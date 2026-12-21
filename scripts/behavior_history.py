"""Aggregate public lifecycle events, never raw issue text. Use JST half-open intervals."""
import argparse
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from collections import Counter
if __package__:
    from .evaluation_fetch import cmd, persist
else:
    from evaluation_fetch import cmd, persist

JST = timezone(timedelta(hours=9))
QUERY = """query($after:String){
 repository(owner:"stillshore-chirp",name:"mc-bot-egent-practice-2"){
 issues(first:40,after:$after,orderBy:{field:CREATED_AT,direction:ASC}){
 totalCount pageInfo{hasNextPage endCursor}
 nodes{number createdAt body parent{number} state
 timelineItems(first:100,itemTypes:[CLOSED_EVENT,REOPENED_EVENT]){
 pageInfo{hasNextPage} nodes{
 __typename ... on ClosedEvent{createdAt} ... on ReopenedEvent{createdAt}}}
 }}}}"""


def snapshot():
    rows = {}
    cursor = None
    while True:
        args = ["gh", "api", "graphql", "-f", "query=" + QUERY]
        if cursor:
            args += ["-f", "after=" + cursor]
        page = json.loads(cmd(*args))["data"]["repository"]["issues"]
        for issue in page["nodes"]:
            history = issue["timelineItems"]
            if history["pageInfo"]["hasNextPage"] or issue["number"] in rows:
                raise ValueError("incomplete timeline")
            match = re.search(r"^区分[ 　]+(親|行動|運用)\s*$", issue["body"], re.M)
            dependencies = re.findall(r"^直接阻害[ 　]+([^\n]+)$",issue["body"],re.M)
            blocks = [int(n) for n in re.findall(r"#([0-9]+)",dependencies[0])] if len(dependencies)==1 else None
            origin = re.findall(r"^発見区分[ 　]+(新規要望|既存障害|回帰|試験不備|監査訂正|重複|不明) *$",issue["body"],re.M)
            if not history["nodes"] and issue["state"]=="CLOSED":
                raise ValueError("missing closure")
            event = history["nodes"][-1] if history["nodes"] else {}
            if (event.get("__typename")=="ClosedEvent") != (issue["state"]=="CLOSED"):
                raise ValueError("inconsistent final state")
            rows[issue["number"]] = dict(
                origin=origin[0] if len(origin)==1 else "unknown",
                blocks=blocks, acceptance="closed" if issue["state"]=="CLOSED" else (
                    "pending" if "確認待ち" in issue["body"] else "open"),
                number=issue["number"], kind=match[1] if match else "未分類",
                parent=(issue["parent"] or {}).get("number"),
                events=[["created", issue["createdAt"]]] + [
                    [{"ClosedEvent": "closed", "ReopenedEvent": "reopened"}[e["__typename"]],
                     e["createdAt"]] for e in history["nodes"]])
        if not page["pageInfo"]["hasNextPage"]:
            if len(rows) != page["totalCount"]:
                raise ValueError("incomplete snapshot")
            return list(rows.values())
        cursor = page["pageInfo"]["endCursor"]


def report(rows, start, end, kind=None):
    if start.tzinfo is None or end.tzinfo is None or start >= end:
        raise ValueError("invalid interval")
    ages = []
    counts = Counter(dict(initial=0, created=0, reopened=0, closed=0, remaining=0,
                          carried_closed=0, cohort_closed=0))
    for row in rows:
        if kind and row["kind"] != kind:
            continue
        active = False
        initial = False
        cohort = False
        previous = None
        for index, (k, timestamp) in enumerate(row["events"]):
            t = datetime.fromisoformat(timestamp)
            if (previous and t < previous) or (index == 0) != (k == "created"):
                raise ValueError("incomplete event sequence")
            previous = t
            if t >= end:
                break
            if (k == "closed") != active:
                raise ValueError("event sequence")
            active = k != "closed"
            if t < start:
                initial = active
            else:
                counts[k] += 1
                cohort |= k == "created"
        if active:
            ages.append((end-datetime.fromisoformat(row["events"][0][1])).total_seconds()/86400)
        counts["initial"] += initial
        counts["remaining"] += active
        counts["carried_closed"] += initial and not active
        counts["cohort_closed"] += cohort and not active
    return dict(counts, oldest_days=max(ages,default=None), start=start.isoformat(), end=end.isoformat(), kind=kind,
                closure_flow=counts["closed"]/counts["created"] if counts["created"] else None,
                cohort_rate=counts["cohort_closed"]/counts["created"] if counts["created"] else None)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--fetch", action="store_true")
    p.add_argument("--cache", type=Path, default=Path("data/evaluation/behavior-events.json"))
    p.add_argument("--start", required=True)
    p.add_argument("--end", required=True)
    args = p.parse_args()
    if args.fetch:
        args.cache.parent.mkdir(parents=True, exist_ok=True)
        persist(args.cache, dict(as_of=datetime.now(JST).isoformat(), issues=snapshot()))
    data = json.loads(args.cache.read_text())
    end = datetime.fromisoformat(args.end)
    if end > datetime.fromisoformat(data["as_of"]):
        raise ValueError("period not covered")
    for kind in (None, "行動", "親", "運用", "未分類"):
        print(json.dumps(report(data["issues"], datetime.fromisoformat(args.start), end, kind),
                         ensure_ascii=False))


def outcomes(rows, runs):
    """Group a shared trial once. Do not infer attribution from timestamps."""
    graph = {i["number"]: i.get("parent") for i in rows}
    if len(graph) != len(rows):
        raise ValueError("duplicate issue")

    def lineage(n):
        path = []
        while n is not None:
            if n in path or n not in graph:
                raise ValueError("incomplete ancestry")
            path.append(n)
            n = graph[n]
        return path

    families = {}
    for issue in rows:
        path = lineage(issue["number"])
        bucket = families.setdefault(path[-1], dict(depth=0, derived=0, blockers=0,
                                                      origins=Counter(), states=Counter()))
        bucket["depth"] = max(bucket["depth"], len(path)-1)
        bucket["derived"] += len(path) > 1
        bucket["origins"][issue.get("origin", "unknown")] += 1
        bucket["states"][issue.get("acceptance", "unobserved")] += 1
        if issue.get("blocks") is not None:
            bucket["blockers"] += bool(issue["blocks"])
        else:
            bucket["missing_dependencies"] = bucket.get("missing_dependencies", 0)+1

    unique = {}
    counts = Counter()
    for trial in runs:
        ident = trial["id"]
        if ident in unique:
            if trial != unique[ident]:
                raise ValueError("inconsistent shared trial")
            continue
        unique[ident] = trial
        for root in {lineage(n)[-1] for n in trial["issues"]}:
            families[root].setdefault("runs", []).append(ident)
        for metric in ("elapsed_ms", "wait_ms", "retries"):
            if trial.get(metric) is None:
                counts["missing_"+metric] += 1
            else:
                if trial[metric] < 0:
                    raise ValueError("invalid measurement")
                counts[metric] += trial[metric]
        if trial["scope"] == "local" and trial["passed"]:
            outcome = trial.get("followup")
            if outcome not in ("missed", "unrelated", "confirmed"):
                counts["untracked"] += 1
            else:
                counts["tracked"] += 1
                counts[outcome] += 1
        if set(trial.get("executed", [])) & set(trial.get("reused", [])):
            raise ValueError("overlapping execution and reuse")
        for label in ("executed", "reused", "excluded"):
            counts[label] += len(set(trial.get(label, [])))
    return dict(families=families, trials=len(unique), measurements=dict(counts),
                tracked=counts["tracked"], untracked=counts["untracked"],
                miss_rate=counts["missed"]/counts["tracked"] if counts["tracked"] else None)


if __name__ == "__main__":
    main()
