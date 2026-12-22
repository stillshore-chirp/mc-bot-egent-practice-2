"""Plan from git and GitHub, never accept a manually supplied set of scenarios."""
import argparse
import datetime
import os
import json
from pathlib import Path
import subprocess
import time

if __package__:
    from .verification import exclusive
    from .issue_acceptance import api, relation, verify_remote
else:
    from verification import exclusive
    from issue_acceptance import api, relation, verify_remote

REPO = "stillshore-chirp/mc-bot-egent-practice-2"
GROUPS = {
    "kiln": ("kilnRepair",), "lower": ("lowerRepair",), "rock": ("rockSurvey",),
    "timber": ("dryTimber", "stumpPickup"), "repairs": ("repairEscape", "rainyRepair"),
    "storage": ("stored",), "escape": ("escapeTurn",),
}
JOURNAL = Path("data/evaluation/behavior-decisions.jsonl")


def select(plan, integration=False):
    if integration or "full" in plan["required"]:
        return ["full"]
    selected = set(plan["required"])
    if not selected.issubset(GROUPS):
        return ["full"]
    return sorted(selected)


def ensure(scene, env, row):
    node = ["node", "--import", "tsx"]
    if subprocess.run([*node, "scripts/behavior-reuse.ts", scene], env=env).returncode == 0:
        row["reused"].append(scene)
    else:
        row["executed"].append(scene)
        subprocess.run([*node, "scripts/run-behavior.ts", scene], check=True, env=env)


def log(row):
    JOURNAL.parent.mkdir(exist_ok=True, parents=True)
    with JOURNAL.open("a") as stream:
        stream.write(json.dumps(row, sort_keys=True)+"\n")


def run(issue, base, integration=False, weekly=False, dry=False):
    start = time.monotonic()
    revision = subprocess.check_output(["git","rev-parse","HEAD"], text=True).strip()
    env = dict(os.environ,COMPANION_EVAL_BASE=base)
    if issue:
        env["COMPANION_EVAL_ISSUE"] = str(issue)
    owner = None
    if issue and not weekly:
        verify_remote(REPO, issue, False, True)
        info = api(f"repos/{REPO}/issues/{issue}")
        if info["state"] != "open":
            raise ValueError("inactive issue")
        rel = relation(info["body"], False)
        owner = rel["parent"] if rel else None
    result = subprocess.run(["node", "--import", "tsx", "scripts/behavior-gate.ts", "plan", base],
                            check=True, capture_output=True)
    plan = json.loads(result.stdout)
    scenes = select(plan, integration or weekly)
    if integration or weekly:
        plan["reason"] = "parent integration" if integration else "periodic regression"
    row = dict(schema=1, at=datetime.datetime.now(datetime.timezone.utc).isoformat(), issue=issue,
               owner=owner, base=base, revision=revision, periodic=weekly, integration=integration, required=scenes,
               excluded=[] if scenes == ["full"] else sorted(set(GROUPS)-set(scenes)),
               reason=plan["reason"], executed=[], reused=[], passed=False, evidence={})
    if dry:
        print(json.dumps(row, sort_keys=True))
        return
    try:
        for scene in scenes:
            row["stage"] = scene
            ensure(scene, env, row)
            path = "result" if scene == "full" else scene
            doc = json.loads(Path(f"tests/e2e/behavior-{path}.json").read_text())
            row["evidence"][scene] = {k:doc[k] for k in ("inputs","completed","checksum")}
        row["stage"] = "verification"
        subprocess.run(["node", "--import", "tsx", "scripts/behavior-gate.ts",
                        "weekly" if weekly else "integration" if integration else "verify", base], check=True)
        row["stage"] = "complete"
        row["passed"] = True
    finally:
        row["elapsed_ms"] = round((time.monotonic()-start)*1000)
        log(row)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base")
    parser.add_argument("--scene", choices=GROUPS)
    parser.add_argument("--issue", type=int)
    parser.add_argument("--integration", action="store_true")
    parser.add_argument("--weekly", action="store_true")
    parser.add_argument("--plan", action="store_true")
    args = parser.parse_args()
    import re
    if not args.base:
        args.base = subprocess.check_output(["git","merge-base","origin/main","HEAD"],text=True).strip()
    if not re.fullmatch(r"[0-9a-f]{40}", args.base):
        parser.error("base must be a full commit id")
    if args.scene and (args.weekly or args.integration or args.plan or args.issue):
        parser.error("diagnostic only")
    if __package__:
        from .evaluation_checkpoints import monitored
    else:
        from evaluation_checkpoints import monitored


    def execute():
        with exclusive("paper"):
            if args.scene:
                ensure(args.scene, os.environ, {"executed":[], "reused":[]})
            else:
                run(args.issue, args.base, args.integration, args.weekly, args.plan)

    try:
        monitored("plan" if args.plan else "paper", execute, args.issue)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        raise SystemExit("Behavior evidence incomplete. Check issue, base, environment and scene.")
