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
def exclusive(name, metrics=None):
    CACHE.mkdir(parents=True, exist_ok=True)
    with (CACHE / (name + ".lock")).open("a") as stream:
        started = time.monotonic()
        waited = False
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            waited = True
            fcntl.flock(stream, fcntl.LOCK_EX)
        if metrics is not None:
            metrics.update(waited=int(waited), wait_ms=int(1000*(time.monotonic()-started)))
        yield


REASONS = {
    "shared, deleted or unknown input": "shared",
    "full or missing diff": "full",
    "no proven test coverage": "coverage",
    "dependency and regression": "dependencies",
    "dynamic dependency": "dynamic",
    "unresolved import": "unresolved",
}


def selection(args, metrics=None):
    plan = json.loads(subprocess.check_output([*NODE, "--plan", *args]))
    if metrics is not None:
        metrics.update(full=int(plan["full"]), files=len(plan["tests"]),
                       inputs=len(plan.get("inputs", [])),
                       reason=REASONS.get(plan.get("reason"), "other"))
    return plan


def plan_bytes(plan):
    # The explanation is not an input to Vitest. Preserve list order, scope,
    # dependency closure and any new (unknown) fields.
    return json.dumps({k: v for k, v in plan.items() if k != "reason"},
                      sort_keys=True, separators=(",", ":")).encode()


def key(args, metrics=None):
    # Hash file contents, never HEAD. Untracked tests and configuration count.
    selected = selection(args, metrics)
    inputs = set(selected.get("inputs", []))
    h = hashlib.sha256(plan_bytes(selected))
    runtime = subprocess.check_output(
        ["node", "-p", "JSON.stringify([process.versions,process.platform,process.arch])"])
    h.update(runtime)
    if metrics is not None:
        versions, platform, arch = json.loads(runtime)
        metrics.update(node=versions["node"], platform=platform, arch=arch)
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
        if all(subprocess.run(["node", "--import", "tsx", "scripts/behavior-reuse.ts", scene, "--read-only"],
                              capture_output=True).returncode == 0 for scene in required):
            return 0
        if required == ["full"]:
            command.append("--integration")
    return subprocess.call(command)


def cache_state(path, before):
    try:
        record = json.loads(path.read_text())
        if record["key"] != before:
            return "changed"
        if type(record["at"]) not in (float, int):
            return "invalid"
        return "matching" if 0 <= time.time()-record["at"] < 86400 else "expired"
    except FileNotFoundError:
        return "missing"
    except (OSError, ValueError, KeyError, TypeError, OverflowError):
        return "invalid"


def run(args, metrics=None):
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
    collect = metrics is not None
    if metrics is None:
        metrics = {}
    with exclusive("tests", metrics):
        path = CACHE / "tests.json"
        pending = CACHE / "tests.pending"
        forced = submission or bool(os.environ.get("CI")) or bool(args)
        if forced:
            if collect and (not args or args == ["--acceptance"]):
                # Diagnostics must never be a prerequisite for a forced run.
                try:
                    selection(args, metrics)
                except Exception:
                    metrics["plan_missing"] = 1
            state = "forced"
        else:
            before = key(args, metrics)
            state = "retry" if pending.exists() else cache_state(path, before)
        metrics.update(cache=state, reused=int(state == "matching"), executed=0)
        if state == "matching":
            print("Reused matching local tests. Paper evidence pending acceptance.")
            return 0

        # An interrupted or failed run cannot leave a stale pass eligible.
        if not forced or pending.exists():
            path.unlink(missing_ok=True)
        pending.touch()
        started = time.monotonic()
        metrics["executed"] = 1
        try:
            result = subprocess.call([*NODE, *args])
            if result:
                path.unlink(missing_ok=True)
                return result
            if not forced:
                if key(args) != before:
                    metrics["changed_during_run"] = 1
                    raise SystemExit("Verification inputs changed during execution")
                path.write_text(json.dumps(dict(key=before, at=time.time())))
            pending.unlink()
            return result
        finally:
            metrics["execution_ms"] = int(1000*(time.monotonic()-started))


if __name__ == "__main__":
    if __package__:
        from .evaluation_checkpoints import monitored
    else:
        from evaluation_checkpoints import monitored

    arguments = sys.argv[1:]
    operation = "submission" if "--submission" in arguments else "tests"
    counts = {}
    sys.exit(monitored(operation, lambda: run(arguments, counts), metrics=counts))
