"""Resume an enrolled development issue. Never approve a gate from this view."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

if __package__:
    from . import evaluation_checkpoints as meter, issue_acceptance as issues
else:
    import evaluation_checkpoints as meter
    import issue_acceptance as issues

REPO = "stillshore-chirp/mc-bot-egent-practice-2"
CACHE = Path("data/verification/tests.json")
RUNTIME = Path("data/evaluation/normal-runtime.json")
SHA = re.compile("[a-f0-9]{40}")
NOTES = ("decision", "failed_change", "next")


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL, timeout=15)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def worktree():
    head = meter.revision()
    base = git("rev-parse", "origin/main").decode().strip()
    if not SHA.fullmatch(base):
        raise ValueError
    status = git("status", "--porcelain=v1", "--no-renames", "-z", "-uall")
    dirty = {}
    public = set(filter(None, git("ls-tree", "-r", "--name-only", "-z", base).split(b"\0")))
    visible = {}
    for entry in filter(None, status.split(b"\0")):
        name = entry[3:]
        path = Path(os.fsdecode(name))
        # Include content, even on a second edit with the same status. Never
        # follow symlinks or return private names in the summary.
        if path.is_symlink():
            value = os.readlink(name)
        elif path.is_file():
            with path.open("rb") as stream:
                value = hashlib.file_digest(stream, "sha256").digest()
        else:
            value = b"missing"
        dirty[digest(name)] = digest(entry[:2] + value)
        if name in public:
            visible[digest(name)] = os.fsdecode(name)
    index = digest(git("ls-files", "--stage", "-z"))
    if head != meter.revision():
        raise ValueError
    return dict(base=base, head=head, index=index, dirty=dirty, visible=visible)


def contract(number):
    issue = issues.api(f"repos/{REPO}/issues/{number}")
    if issue["number"] != number or "pull_request" in issue:
        raise ValueError
    body = re.sub(r"<!--.*?-->", "", issue["body"].replace("\r", ""), flags=re.S)
    goal = issues.field(issues.section(body, "受入契約"), "成果")
    checks = re.findall(r"^- \[([ xX])\] +(.+)$", issues.section(body, "受入条件"), re.M)
    if not checks or len(checks) > 50 or any(len(s) > 1000 for s in [goal, *(s for _, s in checks)]):
        raise ValueError
    return dict(goal=goal, acceptance=[s for _, s in checks],
                remaining=[s for flag, s in checks if flag == " "],
                state=issue["state"], body=digest(body.encode()))


def current_key():
    # Keep subprocess diagnostics (including local paths) out of the resume view.
    value = subprocess.check_output(
        [sys.executable, "-c", "from scripts.verification import key; print(key([]))"],
        stderr=subprocess.DEVNULL, timeout=60).decode().strip()
    if not re.fullmatch("[a-f0-9]{64}", value):
        raise ValueError
    return value


def test_status(now, verify):
    # The development cache owns its TTL and closure; a submission never uses it.
    try:
        if CACHE.with_name("tests.pending").exists():
            return {"state": "incomplete"}
        if CACHE.resolve() != Path.cwd().resolve() / CACHE or not CACHE.is_file():
            return {"state": "absent"}
        row = json.loads(CACHE.read_bytes())
        at = row["at"]
        if not (type(at) in (int, float) and 0 < at <= now):
            raise ValueError
        if now-at >= 86400:
            state = "expired"
        elif not verify:
            state = "unchecked"
        else:
            state = "matching" if current_key() == row["key"] else "inputsChanged"
            if CACHE.with_name("tests.pending").exists() or json.loads(CACHE.read_bytes()) != row:
                raise ValueError
        return dict(state=state, expires=at+86400)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return {"state": "unavailable"}


def runtime_status(now):
    # An observation has its own time and revision, independent of Git HEAD.
    try:
        if RUNTIME.resolve() != Path.cwd().resolve() / RUNTIME:
            raise ValueError
        row = json.loads(RUNTIME.read_bytes())
        revision, at = row["revision"], row["observed"]
        if (not SHA.fullmatch(revision) or row["verified"] is not True or
                type(at) not in (float, int) or not 0 < at <= now):
            raise ValueError
        return dict(revision=revision, observed=at,
                    state="recorded" if now-at < 300 else "stale")
    except (OSError, ValueError, TypeError, KeyError):
        return {"state": "unverified"}


def history(db, issue):
    latest, failures = {}, []
    rows = db.execute("SELECT operation,revision,finished,outcome FROM checkpoints "
                      "WHERE issue=? ORDER BY id DESC", (issue,))
    for op, revision, finished, result in rows:
        latest.setdefault(op, dict(revision=revision, finished=finished,
                                   outcome=result or "incomplete"))
        if result in ("failed", "interrupted") and len(failures) < 8:
            failures.append([op, revision, result])
    return dict(latest=latest, failures=failures)


def document(issue, state):
    info, repo = state["contract"], state["git"]
    note, cache = state["notes"], state["tests"]
    completed, invalid = [], []
    if cache["state"] == "matching":
        completed.append(dict(gate="development-tests", result="pass",
                              summary="Local cache matches the current test plan and inputs.",
                              artifact_reference=str(CACHE)))
    else:
        invalid.append(dict(gate="development-tests", reason=cache["state"],
                            reacquire_scope=["npm test"]))
    remaining = info["remaining"] or ["Confirm acceptance and delivery on GitHub."]
    return {
        "schema": "task-state/v1", "status": "running", "goal": info["goal"],
        "acceptance": info["acceptance"],
        "snapshot": dict(base=repo["base"], head=repo["head"], phase="development"),
        "lane": dict(id=f"issue-{issue}", owner="main", owned_paths=[]),
        "completed_evidence": completed, "invalidated_gates": invalid,
        "input_closure": dict(paths=["scripts/verification.py", "scripts/selected-tests.ts"],
                              config=["package-lock.json"], artifacts=[str(CACHE)] if completed else [],
                              conditions=["verification.key([]) matches", "age < 86400s"]),
        "remaining_work": remaining,
        "risks_blockers": dict(risks=[note["failed_change"]] if "failed_change" in note else [],
                               blockers=[]),
    }


def read_state(db):
    issue, = db.execute("SELECT issue FROM cursor").fetchone()
    db.execute("CREATE TABLE IF NOT EXISTS resume(issue INTEGER PRIMARY KEY, version INTEGER, data TEXT)")
    row = db.execute("SELECT version,data FROM resume WHERE issue=?", (issue,)).fetchone()
    return (issue, row[0], json.loads(row[1])) if row else (issue, 0, {})


def changes(before, after):
    fields = sorted(k for k in after if before.get(k) != after[k])
    old = before.get("git", {})
    fields = [k for k in fields if k != "git"]
    fields.extend("git."+k for k, v in after["git"].items() if k != "visible" and old.get(k) != v)
    return fields


def update(*, automatic=False, offline=False, note=None, full=False):
    folder = meter.directory()
    with closing(meter.connect(folder)) as db, db:
        if (folder / "disabled").exists():
            raise ValueError
        issue, version, before = read_state(db)
        if not version and automatic:
            return
        if not automatic:
            with meter.source().open("rb") as stream:
                db.execute("BEGIN IMMEDIATE")
                meter.collect(db, stream)
        records = history(db, issue)
        compactions, = db.execute("SELECT count(*) FROM observations WHERE kind='compacted'").fetchone()
    # Network and test planning are outside the write transaction.
    info = before.get("contract")
    remote = "unchecked"
    if not offline and not automatic:
        try:
            info = contract(issue)
            remote = "checked"
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
            remote = "unavailable"
    if not info:
        raise ValueError
    notes = before.get("notes", {})
    if note is not None:
        if not isinstance(note, dict) or not note or any(
                k not in NOTES or not isinstance(v, str) or not v.strip() or len(v) > 500
                for k, v in note.items()):
            raise ValueError
        notes = {**notes, **note}
    now = time.time()
    state = dict(contract=info, notes=notes, git=worktree(), history=records,
                 runtime=runtime_status(now), tests=test_status(now, not automatic),
                 compactions=compactions)
    previous = before.get("reviewed", {})
    last = records["latest"].get("tests")
    if last and last["outcome"] != "passed" and state["tests"]["state"] == "matching":
        state["tests"]["state"] = "checkLatestRun"
    delta = changes(previous, state)
    # A background checkpoint must not consume the next resume notice.
    reviewed = previous if automatic else state.copy()
    journal = before.get("journal", [])
    if note and notes != before.get("notes"):
        journal = [*journal, dict(head=state["git"]["head"], note=note)]
    current = dict(state, reviewed=reviewed, journal=journal)
    old = previous.get("git", {})
    now_git = state["git"]
    known = {**old.get("visible", {}), **now_git["visible"]}
    changed = {key for key in set(old.get("dirty", {})) | set(now_git["dirty"])
               if old.get("dirty", {}).get(key) != now_git["dirty"].get(key)}
    paths = sorted(known[key] for key in changed if key in known)
    with closing(meter.connect(folder)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if ((folder / "disabled").exists() or read_state(db)[:2] != (issue, version)
                or history(db, issue) != records):
            raise ValueError
        if current != before:
            db.execute("INSERT OR REPLACE INTO resume VALUES(?,?,?)",
                       (issue, version+1, json.dumps(current, ensure_ascii=False)))
    if automatic:
        return
    check = []
    if remote != "checked":
        check.append("issue")
    if state["runtime"]["state"] != "recorded":
        check.append("deployment")
    if state["tests"]["state"] != "matching":
        check.append("development-tests")
    result = dict(issue=issue, remote=remote, changed=delta, recheck=check,
                  base=state["git"]["base"][:10], head=state["git"]["head"][:10],
                  dirty=len(state["git"]["dirty"]), remaining=len(info["remaining"]),
                  tests=state["tests"], runtime=state["runtime"], compactions=compactions,
                  failures=len(records["failures"]), notes=sorted(notes))
    try:
        if __package__:
            from .evaluation_rules import changes as rule_inputs, guide
        else:
            from evaluation_rules import changes as rule_inputs, guide
        result["rules"] = guide(Path.cwd(), rule_inputs(state["git"]["base"]))
    except Exception:
        check.append("mandatory-instructions")
    if changed:
        result.update(tracked=paths[:20], otherChanges=len(changed)-len(paths[:20]))
    if full:
        result.update(document=document(issue, state), history=records, notes=notes,
                      journal=journal[-8:])
    return result


def main():
    parser = meter.PrivateParser()
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--note", action="store_true", help="read local decision JSON from stdin")
    args = parser.parse_args()
    try:
        result = update(offline=args.offline, full=args.full,
                        note=json.load(sys.stdin) if args.note else None)
        counts = dict(resume_queries=1, github_reads=int(not args.offline))
        if "rules" in result:
            counts["guide_bytes"] = result["rules"]["bytes"]
        meter.record_activity(**counts)
        print(json.dumps(result, ensure_ascii=False))
        return int(result["remote"] == "unavailable")
    except Exception:
        sys.exit("Resume unavailable. Check enrollment, Git, issue contract and simultaneous changes.")


if __name__ == "__main__":
    sys.exit(main())
