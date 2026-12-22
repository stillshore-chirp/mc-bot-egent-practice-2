"""Serialize local verification. Only development tests may use local results."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

CACHE = Path("data/verification")
NODE = ["node", "--import", "tsx", "scripts/selected-tests.ts"]


@contextlib.contextmanager
def exclusive(name):
    CACHE.mkdir(parents=True, exist_ok=True)
    with (CACHE / (name + ".lock")).open("a") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def key(args):
    # Hash file contents, never HEAD. Untracked tests and configuration count.
    plan = subprocess.check_output([*NODE, "--plan", *args])
    selected = json.loads(plan)
    inputs = set(selected.get("inputs", []))
    h = hashlib.sha256(plan)
    h.update(subprocess.check_output(["node", "-p", "JSON.stringify([process.versions,process.platform,process.arch])"]))
    h.update(json.dumps(sorted((k,v) for k,v in os.environ.items()
        if k.startswith(("NODE_", "VITE", "COMPANION_", "LC_")) or k in ("TZ","LANG","PATH","CI"))).encode())
    lock = Path("node_modules/.package-lock.json")
    h.update(str(lock.stat().st_mtime_ns).encode())
    h.update(hashlib.sha256(lock.read_bytes()).digest())
    paths = subprocess.check_output(["git","ls-files","-co","--exclude-standard","-z"]).split(b"\0")
    for raw in sorted(filter(None,paths)):
        path = Path(os.fsdecode(raw))
        # Non-module fixtures, configuration and the runner are always
        # relevant. For a proven graph, omit only unrelated source modules.
        if inputs and path.suffix == ".ts" and path.parts[0] in ("src", "tests") and str(path) not in inputs:
            continue
        if path.is_file():
            h.update(raw+b"\0"+hashlib.sha256(path.read_bytes()).digest())
    return h.hexdigest()


def prepare_evidence():
    """Do not start evidence-dependent tests while a Paper proof is missing."""
    base = os.environ.get("BEHAVIOR_BASE")
    verify = ["node", "--import", "tsx", "scripts/behavior-gate.ts", "verify"]
    status = subprocess.run(verify + ([base] if base else []), capture_output=True)
    if not os.environ.get("COMPANION_SMOKE_SERVER_JAR"):
        if not status.returncode:
            return 0
        print("Paper evidence pending. Configure the isolated server and run npm run behavior.")
        return 1
    command = [sys.executable, "scripts/behavior_workflow.py"]
    if base:
        command += ["--base", base]
    # A structural match alone cannot attest to the configured Java and JARs
    # or a later failure. Recheck through the same locked workflow on a miss.
    if not status.returncode:
        required = json.loads(status.stdout)["required"]
        if all(subprocess.run(["node", "--import", "tsx", "scripts/behavior-reuse.ts", scene],
                              capture_output=True).returncode == 0 for scene in required):
            return 0
        if required == ["full"]:
            command.append("--integration")
    return subprocess.call(command)


def run(args):
    submission = "--submission" in args
    if submission:
        base = os.environ.get("BEHAVIOR_BASE")
        gate = ["node", "--import", "tsx", "scripts/behavior-gate.ts", "submission"]
        if subprocess.call(gate + ([base] if base else [])):
            return 1
        # Run uncached even when the caller is outside CI.
        args = [arg for arg in args if arg != "--submission"]
    if "--acceptance" in args and not os.environ.get("CI"):
        if prepare_evidence():
            return 1
    with exclusive("tests"):
        path = CACHE / "tests.json"
        if submission or os.environ.get("CI") or args:
            result = subprocess.call([*NODE,*args])
            if result:
                path.unlink(missing_ok=True)
            return result
        before = key(args)
        try:
            record = json.loads(path.read_text())
            if (record["key"] == before and isinstance(record["at"], (int,float))
                    and 0 <= time.time()-record["at"] < 86400):
                print("Reused matching local tests. Paper evidence pending acceptance.")
                return 0
        except (OSError, ValueError, KeyError, TypeError):
            pass
        path.unlink(missing_ok=True)
        result = subprocess.call(NODE)
        if not result:
            if key(args) != before:
                raise SystemExit("Verification inputs changed during execution")
            path.write_text(json.dumps(dict(key=before, at=time.time())))
        return result


if __name__ == "__main__":
    if __package__:
        from .evaluation_checkpoints import monitored
    else:
        from evaluation_checkpoints import monitored

    arguments = sys.argv[1:]
    operation = "submission" if "--submission" in arguments else "tests"
    sys.exit(monitored(operation, lambda: run(arguments)))
