"""Apply a reviewed milestone; read back every mutation and stop on drift."""
from contextlib import contextmanager
import fcntl
from datetime import datetime
import json
import re
from pathlib import Path
import subprocess
import sys

if __package__:
    from .evaluation_checkpoints import monitored
    from .evaluation_delivery import ROLES, fingerprint, need, render
    from .evaluation_state import REPO
else:
    from evaluation_checkpoints import monitored
    from evaluation_delivery import ROLES, fingerprint, need, render
    from evaluation_state import REPO

OWNER, NAME = REPO.split("/")
LEGACY = {"progress": "## 進捗判定　", "staff": "|区分・名称|LLM名・推論努力|実際の担当範囲|分担理由|",
          "usage": "週次枠 codex（"}

TARGET = """issue(number:$n){id number body state viewerDidAuthor
 parent {number repository{nameWithOwner}}
 comments(first:100){pageInfo{hasNextPage} nodes{id body viewerDidAuthor}}}"""
PULL = """pullRequest(number:$pr){id number body state viewerDidAuthor headRefOid baseRefName
 headRepository{nameWithOwner}}"""
BOARD = """{projectV2(number:9){id field(name:"Status"){
 ... on ProjectV2SingleSelectField{id options{id name}}}}}"""
PROJECT = """query($n:Int!){repository(owner:"%s",name:"%s"){
 owner{... on User %s ... on Organization %s}
 issue(number:$n){projectItems(first:100){pageInfo{hasNextPage} nodes{id project{id}
 fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}""" % (
    OWNER, NAME, BOARD, BOARD)


def signature(record):
    return fingerprint(json.dumps(record, sort_keys=True, separators=(",", ":")))


def graph(query, **variables):
    result = subprocess.run(["gh", "api", "graphql", "--input", "-"],
                            input=json.dumps(dict(query=query, variables=variables)).encode(),
                            capture_output=True, timeout=45)
    need(result.returncode == 0)
    data = json.loads(result.stdout)
    need(not data.get("errors") and data.get("data"))
    return data["data"]


class Remote:
    def __init__(self, record):
        self.record = record
        self.issue = record["issue"]
        self.ids = {}
        self.reads = self.writes = 0

    def read(self):
        declaration, variables, fields = "$n:Int!", dict(n=self.issue), TARGET
        if self.record.get("pr"):
            declaration += ",$pr:Int!"
            variables["pr"] = self.record["pr"]["number"]
            fields += PULL
        if self.record.get("parent"):
            declaration += ",$parent:Int!"
            variables["parent"] = self.record["parent"]
            fields += " main:issue(number:$parent){id number}"
        query = 'query(%s){repository(owner:"%s",name:"%s"){%s}}' % (declaration, OWNER, NAME, fields)
        self.reads += 1
        repo = graph(query, **variables)["repository"]
        return self.decode(repo, variables)

    def decode(self, repo, variables):
        issue = repo["issue"]
        need(issue["number"] == self.issue and issue["viewerDidAuthor"])
        self.closed = issue["state"] == "CLOSED"
        self.ids = {"issue": issue["id"]}
        bodies = {"issue": issue["body"]}
        comments = issue["comments"]
        need(not comments["pageInfo"]["hasNextPage"])
        for role, heading in ROLES.items():
            matches = [c for c in comments["nodes"] if c["body"].startswith((heading, LEGACY[role]))]
            need(len(matches) <= 1)
            if matches:
                item, = matches
                need(item["viewerDidAuthor"])
                self.ids[role] = item["id"]
                bodies[role] = item["body"]
        if "pr" in variables:
            pr = repo["pullRequest"]
            need(pr["viewerDidAuthor"] and pr["number"] == variables["pr"] and
                 pr["headRepository"]["nameWithOwner"] == REPO and pr["baseRefName"] == "main"
                 and pr["headRefOid"] == self.record["pr"]["head"])
            self.ids["pr"] = pr["id"]
            self.pr_open = pr["state"] == "OPEN"
            bodies["pr"] = pr["body"]
        if "parent" in variables:
            linked = issue["parent"]
            need(repo["main"]["number"] == variables["parent"])
            self.ids["parent"] = repo["main"]["id"]
            need(linked is None or (linked["number"] == variables["parent"] and
                                    linked["repository"]["nameWithOwner"] == REPO))
            self.linked = linked is not None
        return bodies

    def write(self, key, body):
        self.writes += 1
        if key == "parent":
            graph("mutation($p:ID!,$s:ID!){addSubIssue(input:{issueId:$p,subIssueId:$s}){issue{id}}}",
                  p=self.ids["parent"], s=self.ids["issue"])
            return
        if key == "issue":
            action = "updateIssue(input:{id:$id,body:$text}){issue{id}}"
        elif key == "pr":
            need(self.pr_open)
            action = "updatePullRequest(input:{pullRequestId:$id,body:$text}){pullRequest{id}}"
        elif key in self.ids:
            action = "updateIssueComment(input:{id:$id,body:$text}){issueComment{id}}"
        else:
            action = "addComment(input:{subjectId:$id,body:$text}){clientMutationId}"
        graph("mutation($id:ID!,$text:String!){"+action+"}",
              id=self.ids.get(key, self.ids["issue"]), text=body)

    def board(self, desired, apply, added=False):
        self.reads += 1
        result = graph(PROJECT, n=self.issue)["repository"]
        project = result["owner"]["projectV2"]
        field = project["field"]
        option, = [v["id"] for v in field["options"] if v["name"] == desired]
        items = result["issue"]["projectItems"]
        need(not items["pageInfo"]["hasNextPage"])
        matches = [v for v in items["nodes"] if v["project"]["id"] == project["id"]]
        need(len(matches) <= 1)
        current = ((matches[0]["fieldValueByName"] or {}).get("name") if matches else None)
        if current == desired:
            return "matched"
        need(current == self.record["previous_status"])
        if not apply:
            return "pending"
        need(desired != "Done" or self.closed)
        if not matches:
            need(not added)
            self.writes += 1
            graph("mutation($p:ID!,$i:ID!){addProjectV2ItemById(input:{projectId:$p,contentId:$i})"
                  "{item{id}}}", p=project["id"], i=self.ids["issue"])
            return self.board(desired, True, added=True)
        self.writes += 1
        graph("mutation($p:ID!,$i:ID!,$f:ID!,$v:String!){updateProjectV2ItemFieldValue(input:"
              "{projectId:$p,itemId:$i,fieldId:$f,value:{singleSelectOptionId:$v}}){clientMutationId}}",
              p=project["id"], i=matches[0]["id"], f=field["id"], v=option)
        return self.board(desired, False)


def inspect_batch(request):
    """One read only. Never reuse the snapshot as a post-mutation readback."""
    numbers, pr = request["issues"], request["pr"]
    need(isinstance(numbers, list) and 1 <= len(numbers) <= 10)
    need(all(type(n) is int and n > 0 for n in numbers) and len(set(numbers)) == len(numbers))
    need(type(pr["number"]) is int and pr["number"] > 0 and pr["number"] not in numbers)
    need(re.fullmatch("[0-9a-f]{40}", pr["head"]))
    fields = " ".join(f"item{n}:"+TARGET.replace("$n", str(n)) for n in numbers)
    query = 'query($pr:Int!){repository(owner:"%s",name:"%s"){%s %s}}' % (OWNER, NAME, fields, PULL)
    repo = graph(query, pr=pr["number"])["repository"]
    snapshots = {}
    for n in numbers:
        reader = Remote(dict(issue=n, pr=pr))
        bodies = reader.decode(dict(issue=repo[f"item{n}"], pullRequest=repo["pullRequest"]),
                               dict(pr=pr["number"]))
        text = bodies.pop("pr")
        need(re.search(fr"(?im)^Refs +#{n}[ \t]*\r?$", text))
        need(set(bodies) == {"issue", *ROLES})
        progress, = re.findall(r"^\|合計\|.*?\|([0-9.]+%)\|[ \t]*\r?$", bodies["progress"], re.M)
        need(re.fullmatch(r"(?:100|[0-9]{1,2}(?:[.][0-9]{1,2})?)%", progress))
        history = observations(bodies["usage"])
        need(history and len(history[-1][1]) == 4 and history[-1][1][1] == progress)
        snapshots[str(n)] = {key: fingerprint(value) for key, value in bodies.items()}
    result = dict(issues=snapshots, pr=fingerprint(repo["pullRequest"]["body"]))
    if "expected" in request:
        need(result == request["expected"])
    return result


def observations(text):
    rows = []
    for line in text.splitlines():
        if not re.match(r"^\|(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}/[0-9]{2}) [0-9]{2}:[0-9]{2}(?: JST)?\|", line):
            continue
        stamp, *cells = line.strip("|").split("|")
        stamp = stamp.removesuffix(" JST")
        if "/" in stamp:
            # The legacy table omitted the year.
            at = datetime.strptime("2000/"+stamp, "%Y/%m/%d %H:%M")
            stamp = at.strftime("%m-%d %H:%M")
        rows.append((stamp, cells))
    return rows


def preserve(key, old, new):
    if key == "staff":
        for row in old.splitlines():
            if old.startswith(LEGACY[key]) and row.startswith("- "):
                need("|"+row.split()[1]+"|" in new or row in new.splitlines())
            if not row.startswith("|") or row.startswith("|---"):
                continue
            cells = row.strip("|").split("|")
            if len(cells) == 4:
                need("|"+"|".join(cells[:2])+"|" in new)
            elif len(cells) == 3:
                need("|"+cells[0]+"|" in new)
    elif key == "progress":
        heading = LEGACY[key] if old.startswith(LEGACY[key]) else ROLES[key]
        stamp = old.splitlines()[0][len(heading):]
        need(stamp in new)
        need(all(line in new for line in old.splitlines() if line.startswith("### ")))
    elif key == "usage":
        # Existing observations are immutable even when a new quota window starts.
        previous, updated = observations(old), observations(new)
        need(len(updated) >= len(previous) > 0)
        for (when, values), (stamp, cells) in zip(previous, updated):
            need(stamp.endswith(when) and cells == values)


def plan(desired, current, expected):
    need(set(expected) == set(desired))
    pending = []
    for key, text in desired.items():
        actual = fingerprint(current[key]) if key in current else None
        if actual == fingerprint(text):
            continue
        need(actual == expected[key])
        if key in current:
            preserve(key, current[key], text)
        pending.append(key)
    return pending


def sync(record, remote, apply=False):
    desired = render(record)
    expected = record["expected"]
    if record.get("proof"):
        need(all(link.startswith("https://github.com/"+REPO+"/") for *_, link in record["proof"]["rows"]))
    current = remote.read()
    pending = plan(desired, current, expected)
    if record.get("parent") and not remote.linked:
        need(record.get("attach_parent") is True)
        pending.insert(0, "parent")
    if apply:
        if record.get("proof"):
            revision = record["proof"]["revision"]
            need(subprocess.run(["git", "merge-base", "--is-ancestor", revision, "origin/main"],
                                capture_output=True, timeout=10).returncode == 0)
        for i, key in enumerate(pending):
            remote.write(key, desired.get(key))
            # The returned snapshot also guards the next operation. Do not
            # retry a write if its outcome is ambiguous, even for a new comment.
            current = remote.read()
            if record.get("parent"):
                need(remote.linked)
            need(plan(desired, current, expected) == pending[i+1:])
    board = "notRequested"
    if record.get("status"):
        try:
            board = remote.board(record["status"], apply)
        except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError):
            board = "unverified"
    return dict(changes=pending, applied=apply, project=board, reads=remote.reads,
                writes=remote.writes, review=signature(record))


@contextmanager
def locked():
    root = Path(subprocess.check_output(["git", "rev-parse", "--git-common-dir"],
                                        stderr=subprocess.DEVNULL, text=True).strip())
    url = subprocess.check_output(["git", "remote", "get-url", "origin"],
                                  stderr=subprocess.DEVNULL, text=True).strip().removesuffix(".git")
    need(url in ("https://github.com/"+REPO, "git@github.com:"+REPO, "ssh://git@github.com/"+REPO))
    with (root/"evaluation-delivery.lock").open("a") as guard:
        fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def main():
    try:
        record = json.load(sys.stdin)
        if sys.argv[1:] == ["--inspect"]:
            with locked():
                snapshot = inspect_batch(record)
            print(json.dumps(snapshot, sort_keys=True))
            return 0
        if sys.argv[1:] == ["--baseline"]:
            desired = render(record)
            with locked():
                current = Remote(record).read()
            print(json.dumps({key: fingerprint(current[key]) if key in current else None for key in desired}))
            return 0
        apply = len(sys.argv) == 3
        need(len(sys.argv) == 1 or
             (apply and sys.argv[1] == "--apply" and sys.argv[2] == signature(record)))
        report = {}
        counts = {}

        def publish():
            remote = Remote(record)
            try:
                with locked():
                    report.update(sync(record, remote, apply))
            finally:
                counts.update(reads=remote.reads, writes=remote.writes)
            return 0

        monitored("delivery", publish, metrics=counts)
        print(json.dumps(report))
        if report["project"] == "unverified":
            return 2
        if apply and report["project"] == "pending":
            return 2
        return 0
    except Exception:
        print("Delivery stopped. Check target, review, evidence, permissions and current records.",
              file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
