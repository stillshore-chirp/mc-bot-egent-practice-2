"""A fresh, successful full run for this exact PR parent can cover code only."""
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess

REPO = "stillshore-chirp/mc-bot-egent-practice-2"
SCENE = re.compile(r"tests/e2e/behavior-(kiln|lower|rock|timber|repairs|storage|escape)\.json")
REQUIRED = {
    "Product quality (Node 24)": {"Test", "Build", "Compare distribution with compiler output and inspect package"},
    "Static checks (Node 24)": {"Lint", "Type-check"},
    "Quality gate (selected checks)": {"Require every selected check"},
}


def git(*args):
    return subprocess.check_output(["git", *args], timeout=8, stderr=subprocess.DEVNULL).decode().strip("\n")


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", "repos/"+REPO+"/actions/"+path],
                                             timeout=12, stderr=subprocess.DEVNULL))


def eligible(event, merge, now):
    pr = event["pull_request"]
    head, base = pr["head"]["sha"], pr["base"]["sha"]
    parent = event.get("before", "")
    if (event["action"] != "synchronize" or pr["head"]["repo"]["full_name"] != REPO or
            pr["base"]["repo"]["full_name"] != REPO or pr["base"]["ref"] != "main" or
            not all(re.fullmatch("[0-9a-f]{40}", s) for s in (parent, base, head, merge)) or
            git("show", "-s", "--format=%P", head) != parent or
            git("merge-base", base, parent) != base or
            git("show", "-s", "--format=%P", merge) != base+" "+head):
        return False
    delta = git("diff", "--raw", "--no-renames", "-z", parent, head).split("\0")
    if len(delta) < 3 or len(delta) % 2 != 1 or delta[-1]:
        return False
    for mode, path in zip(delta[::2], delta[1::2]):
        if not (mode.startswith(":100644 100644 ") and mode.endswith(" M") and SCENE.fullmatch(path)):
            return False
        before = json.loads(git("show", parent+":"+path))["meta"]
        after = json.loads(git("show", head+":"+path))["meta"]
        if after["revision"] != parent or after["environment"] != before["environment"]:
            return False
    runs = api("workflows/ci.yml/runs?event=pull_request&head_sha="+parent+"&per_page=2")["workflow_runs"]
    if len(runs) != 1:
        return False
    run = runs[0]
    refs = run["pull_requests"]
    if (run["event"] != "pull_request" or run["path"] != ".github/workflows/ci.yml" or
            run["head_sha"] != parent or run["conclusion"] != "success" or run["status"] != "completed" or
            run["run_attempt"] != 1 or len(refs) != 1 or refs[0]["number"] != pr["number"] or
            refs[0]["base"]["sha"] != base or
            not 0 <= (now - dt.datetime.fromisoformat(run["created_at"])).total_seconds() <= 3600):
        return False
    jobs = api("runs/"+str(int(run["id"]))+"/jobs?per_page=100")
    if jobs["total_count"] != len(jobs["jobs"]):
        return False
    # Pull request fields can track a newer tip. Require the immutable step
    # recorded by the previous job, including the base used at that time.
    expected = {**REQUIRED, "Verification scope": {f"Inputs {base} {parent}"}}
    for name, steps in expected.items():
        matches = [j for j in jobs["jobs"] if j["name"] == name]
        if len(matches) != 1 or matches[0]["conclusion"] != "success":
            return False
        if not steps <= {s["name"] for s in matches[0]["steps"] if s["conclusion"] == "success"}:
            return False
    return True


def main():
    reuse = False
    if os.environ.get("GITHUB_EVENT_NAME") == "pull_request":
        try:
            reuse = eligible(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()),
                             os.environ["GITHUB_SHA"], dt.datetime.now(dt.timezone.utc))
        except (OSError, ValueError, KeyError, TypeError, IndexError, subprocess.SubprocessError):
            pass  # Missing history always falls back to full verification.
    print("Full parent verified; recheck evidence" if reuse else "Use normal verification scope")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
        print("reuse="+str(reuse).lower(), file=output)


if __name__ == "__main__":
    main()
