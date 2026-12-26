import datetime as dt
import json
import pytest
from scripts import evaluation_ci_reuse as ci

HEAD, BASE, MERGE, PRIOR = [a*40 for a in 'abcd']
NOW = dt.datetime.now(dt.timezone.utc)
PATH = "tests/e2e/behavior-rock.json"


@pytest.fixture
def candidate(monkeypatch):
    repo = {"full_name": ci.REPO}
    event = {"action": "synchronize", "before": PRIOR, "pull_request": {"number": 1,
             "base": {"ref": "main", "repo": repo, "sha": BASE}, "head": {"repo": repo, "sha": HEAD}}}
    run = dict(event="pull_request", path=".github/workflows/ci.yml", id=1, run_attempt=1,
               head_sha=PRIOR, conclusion="success", status="completed", created_at=NOW.isoformat(),
               pull_requests=[event["pull_request"]])
    jobs = [dict(name=n, conclusion="success", steps=[dict(name=s, conclusion="success") for s in steps])
            for n,steps in {**ci.REQUIRED, "Verification scope": {f"Inputs {BASE} {PRIOR}"}}.items()]
    inputs = {"path": PATH, "revision": PRIOR}
    def git(command, *args):
        if command == "diff":
            return ":100644 100644 123 456 M\0"+inputs["path"]+"\0"
        if command == "merge-base":
            return BASE
        if ":" in args[-1]:
            return json.dumps(dict(meta=dict(revision=inputs["revision"], environment="same")))
        return PRIOR if args[-1] == HEAD else BASE+" "+HEAD
    monkeypatch.setattr(ci, "git", git)
    monkeypatch.setattr(ci, "api", lambda u: {"workflow_runs":[run]} if u.startswith("workflows/")
                        else {"total_count":len(jobs),"jobs":jobs})
    return event,run,jobs,inputs


def test_parent_check_uses_run_not_moving_pr(candidate):
    assert ci.eligible(candidate[0], MERGE, NOW)


@pytest.mark.parametrize("problem", ["fork", "base", "age", "head", "skipped", "missing", "failed",
                                     "code", "renamed", "revision", "rerun", "chain"])
def test_no_weakening(candidate, problem):
    event, run, jobs, inputs = candidate
    if problem == "fork":
        event["pull_request"]["head"]["repo"] = {"full_name":"other"}
    if problem == "base":
        jobs[-1]["steps"][0]["name"] = f"Inputs {HEAD} {PRIOR}"
    if problem == "age":
        run["created_at"] = (NOW-dt.timedelta(hours=2)).isoformat()
    if problem == "head":
        run["head_sha"] = HEAD
    if problem == "skipped":
        jobs[0]["steps"][0]["conclusion"] = "skipped"
    if problem == "missing":
        jobs.pop()
    if problem == "failed":
        run["conclusion"] = "failure"
    if problem == "code":
        inputs["path"] = "src/app.ts"
    if problem == "renamed":
        inputs["path"] = PATH+".tmp"
    if problem == "revision":
        inputs["revision"] = HEAD
    if problem == "rerun":
        run["run_attempt"] = 2
    if problem == "chain":
        jobs[1]["conclusion"] = "skipped"
    assert not ci.eligible(event,MERGE,NOW)
