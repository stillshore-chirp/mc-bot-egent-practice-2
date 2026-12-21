"""Read ONLY. Require a real matching owner and the scope recomputed from git."""
import json
import os
import re
import subprocess
from pathlib import Path
if __package__:
    from .behavior_workflow import TARGETS, REPO
    from .issue_acceptance import verify_remote, relation, api
else:
    from behavior_workflow import TARGETS, REPO
    from issue_acceptance import verify_remote, relation, api


def check_owners(required, refs, read):
    active = set()
    for n in set(refs):
        if n not in TARGETS:
            raise ValueError("unmapped issue")
        parent, scene = TARGETS[n]
        if read(n) != parent:
            raise ValueError("owner changed")
        active.add(scene)
    if not active:
        raise ValueError("mismatched scope")
    return sorted(set(required) | active)


def owner(number):
    verify_remote(REPO, number, False)
    issue = api(f"repos/{REPO}/issues/{number}")
    return relation(issue["body"], True)["parent"]


def run(base):
    def gate(mode):
        result = subprocess.run(["node", "--import", "tsx", "scripts/behavior-gate.ts", mode, base],
                                check=True, capture_output=True)
        return json.loads(result.stdout)
    verified = gate("verify")
    print(json.dumps(verified))
    if verified["required"] == ["full"]:
        # A passing hash by itself cannot excuse a change outside the known
        # manifest. Fail closed if an unknown executable/config changed
        # without replacing the old proof.
        if re.fullmatch(r"[0-9a-f]{40}", base) and base != "0"*40:
            changes = subprocess.check_output(
                ["git","diff","--name-only","--no-renames","-z",base,"--"]).decode().split("\0")
            if "tests/e2e/behavior-result.json" not in changes:
                for path in filter(None, changes):
                    if re.search(r"^(?:config/|scripts/(?:behavior-|behavior_workflow|behavior_ci)|tests/e2e/.*\.(?:yml|yaml|json|toml)|tsconfig.*\.json)",path):
                        if not re.fullmatch(r"tests/e2e/behavior-[a-z]+\.json",path):
                            raise ValueError("changed environment")
        return
    plan = gate("plan")
    if plan["required"] != verified["required"]:
        raise ValueError("inconsistent plan")
    data = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    pr = data.get("pull_request")
    messages = [pr["title"], pr["body"] or ""] if pr else [
        c["message"] for c in data.get("commits", [])]
    refs = [int(n) for n in re.findall(r"\bRefs\s+#([0-9]+)", "\n".join(messages), re.I)]
    required = check_owners(plan["required"], refs, owner)
    for scene in required:
        subprocess.run(["node", "--import", "tsx", "scripts/behavior-reuse.ts", scene, "ci"],
                       check=True, capture_output=True)
    print(json.dumps({"required":required, "excluded":sorted(set(plan["excluded"])-set(required)),
                      "reason":"issue obligations and changed inputs"}))


if __name__ == "__main__":
    try:
        run(os.environ["BEHAVIOR_BASE"])
    except (ValueError, KeyError, OSError, TypeError, subprocess.SubprocessError):
        raise SystemExit("Unverified Paper scope, references or input. Run continuous acceptance.")
