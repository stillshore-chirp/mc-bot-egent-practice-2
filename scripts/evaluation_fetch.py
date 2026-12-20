"""Read-only GitHub snapshot. Raw public material stays in the private cache."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from datetime import datetime, timezone

REPO = "stillshore-chirp/mc-bot-egent-practice-2"
ROOT = Path("data/evaluation/sources")
QUERY = """query($after:String) {
 repository(owner:"stillshore-chirp",name:"mc-bot-egent-practice-2"){
 pullRequests(first:20, after:$after,orderBy:{field:CREATED_AT,direction:ASC}){
 totalCount pageInfo{hasNextPage endCursor}
 nodes{number createdAt body url mergeCommit{oid} headRefOid
 comments(first:50){totalCount nodes{body url}}
 reviews(first:50){totalCount nodes{body url}}
 }}}}"""


def cmd(*args):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=100, check=True)
    return result.stdout.decode()


def persist(path, obj):
    tmp = path.with_suffix(".part")
    tmp.write_text(json.dumps(obj, sort_keys=True, ensure_ascii=False) + "\n")
    tmp.replace(path)


def fetch(cursor):
    args = ["gh", "api", "graphql", "-f", "query=" + QUERY]
    if cursor:
        args += ["-f", "after=" + cursor]
    return json.loads(cmd(*args))["data"]["repository"]["pullRequests"]


def collect(folder, request=fetch):
    folder.mkdir(parents=True, exist_ok=True)
    state = folder / "progress.json"
    s = json.loads(state.read_text()) if state.exists() else dict(cursor=None, numbers=[], started=datetime.now(timezone.utc).isoformat())
    if len(set(s["numbers"])) != len(s["numbers"]):
        raise ValueError()
    while not s.get("done"):
        page = request(s["cursor"])
        total = s.setdefault("total", page["totalCount"])
        nodes = page["nodes"][:total-len(s["numbers"])]
        if not nodes and total != len(s["numbers"]):
            raise ValueError()
        for pr in nodes:
            n = pr["number"]
            if n in s["numbers"] or pr["url"] != f"https://github.com/{REPO}/pull/{n}":
                raise ValueError()
            for key in ("comments", "reviews"):
                block = pr[key]
                if len(block["nodes"]) != block["totalCount"]:
                    endpoint = "issues/{}/comments" if key == "comments" else "pulls/{}/reviews"
                    pages = json.loads(cmd("gh", "api", "--paginate", "--slurp", f"repos/{REPO}/"+endpoint.format(n)+"?per_page=100"))
                    block["nodes"] = [{"body": row["body"], "url": row["html_url"]} for batch in pages for row in batch]
                    if len(block["nodes"]) != block["totalCount"]:
                        raise ValueError()
            persist(folder / f"{n}.json", pr)
            s["numbers"].append(n)
        done = len(s["numbers"]) == total
        cursor = page["pageInfo"]["endCursor"]
        if not done and (not page["pageInfo"]["hasNextPage"] or not cursor or cursor == s["cursor"]):
            raise ValueError()
        s.update(cursor=cursor, done=done)
        persist(state, s)
        print(f"PR {len(s['numbers'])}/{total}", flush=True)
    return s


def sources(folder, pr):
    """Only Markdown verification material in the same repository, never execute it."""
    docs = [(pr["url"], pr["body"] or "")]
    for k in ("comments", "reviews"):
        docs += [(x["url"], x["body"] or "") for x in pr[k]["nodes"] if x["body"]]
    oid = (pr["mergeCommit"] or {}).get("oid") or pr["headRefOid"]
    paths = set()
    for _, body in docs:
        for ref, path in re.findall(r"(?:(?:https://github.com/"+REPO+r"/blob/([a-zA-Z0-9.-]+)/)|(?:\]\(|\x60)(?:\./)?)(docs/[\w./-]+\.md|tests/e2e/behavior-result\.json)", body):
            ref = ref if re.fullmatch("[0-9a-f]{7,40}", ref) else oid
            if ".." not in path and re.fullmatch("[0-9a-f]{7,40}", ref):
                paths.add((ref, path))
    for ref, path in sorted(paths):
        url = f"https://github.com/{REPO}/blob/{ref}/{path}"
        local = folder / ("doc-" + sha256(url.encode()).hexdigest())
        if not local.exists():
            try:
                content = cmd("git", "show", f"{ref}:{path}")
            except subprocess.CalledProcessError:
                content = cmd("gh", "api", "-H", "Accept: application/vnd.github.raw+json", f"repos/{REPO}/contents/{path}?ref={ref}")
            persist(local, content)
        docs.append((url, json.loads(local.read_text())))
    return docs


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    folder = ROOT / "pending"
    if args.refresh and folder.exists():
        raise ValueError()
    s = collect(folder)
    for n in s["numbers"]:
        docs = sources(folder, json.loads((folder / f"{n}.json").read_text()))
        persist(folder / f"refs-{n}.json", docs)
    name = s["started"].replace(":", "-")
    folder.rename(ROOT / name)
    persist(ROOT / "latest.json", name)
    print("snapshot complete", s["total"], max(s["numbers"]))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("snapshot incomplete", type(exc).__name__, file=sys.stderr)
        sys.exit(1)
