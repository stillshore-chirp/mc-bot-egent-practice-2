"""Verified, single-host normal bot delivery. No administrative game operations."""
from contextlib import closing, contextmanager
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import fcntl
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time

if __package__:
    from . import evaluation_capacity as capacity
    from . import evaluation_retention as retention
    from .evaluation_codex import PrivateParser
    from .evaluation_checkpoints import monitored
else:
    import evaluation_capacity as capacity
    import evaluation_retention as retention
    from evaluation_codex import PrivateParser
    from evaluation_checkpoints import monitored


class Hold(Exception):
    """Only fixed, public reason codes may cross the CLI boundary."""


def check(condition, reason):
    if not condition:
        raise Hold(reason)


@contextmanager
def checking(phase):
    # Only literals supplied here may reach the private journal and CLI.
    try:
        yield
    except Hold:
        raise
    except (TimeoutError, subprocess.TimeoutExpired):
        raise Hold(phase + "_timeout") from None
    except (OSError, http.client.HTTPException):
        raise Hold(phase + "_io") from None
    except sqlite3.Error:
        raise Hold(phase + "_database") from None
    except (ValueError, KeyError, TypeError):
        raise Hold(phase + "_invalid") from None
    except Exception:
        raise Hold(phase + "_failed") from None


def command(*args, cwd=None, timeout=10):
    return subprocess.check_output(args, cwd=cwd, stderr=subprocess.DEVNULL, timeout=timeout)


def rev(value):
    check(re.fullmatch("[a-f0-9]{7,40}", value), "revision")
    return command("git", "rev-parse", "--verify", value+"^{commit}").decode().strip()


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def executable(directory):
    files = {str(p.relative_to(directory)): digest(p) for p in directory.rglob("*")
             if p.suffix in (".js", ".cjs", ".mjs", ".json")}
    check("index.js" in files and len(files) > 1, "incomplete_build")
    return files


def sources(commit, destination):
    # Read only regular source blobs. Avoid working tree filters and links.
    tree = command("git", "ls-tree", "-rz", commit, "--", "src", "package.json",
                   "package-lock.json", "tsconfig.json", "tsconfig.build.json")
    files = []
    for entry in tree.rstrip(b"\0").split(b"\0"):
        fields, name = entry.split(b"\t", 1)
        mode, kind, key = fields.split()
        check(mode in (b"100644", b"100755") and kind == b"blob", "source_link")
        path = destination/name.decode()
        check(path.resolve().is_relative_to(destination.resolve()), "source_path")
        files.append((key, path))
    blobs = io.BytesIO(subprocess.check_output(
        ["git", "cat-file", "--batch"], input=b"".join(key+b"\n" for key, _ in files),
        timeout=30, stderr=subprocess.DEVNULL))
    for key, path in files:
        actual, kind, size = blobs.readline().split()
        check(actual == key and kind == b"blob", "source_blob")
        data = blobs.read(int(size))
        check(len(data) == int(size) and blobs.read(1) == b"\n", "source_blob")
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as out:
            out.write(data)


def build(commit, destination, dependencies, node, *, isolate=False):
    sources(commit, destination)
    check(digest(destination/"package-lock.json") == digest(dependencies.parent/"package-lock.json"),
          "dependency_change")
    if isolate:
        shutil.copytree(dependencies, destination/"node_modules", symlinks=True,
                        ignore=shutil.ignore_patterns(".cache"))
    else:
        (destination/"node_modules").symlink_to(dependencies, target_is_directory=True)
    command(node, "node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json",
            cwd=destination, timeout=180)
    return destination/"dist/index.js"


def config(root, node):
    # Evaluate only the installed dotenv parser, without transmitting credentials.
    script = """
const env={};
for (const path of [".env.local",".env"]) {
  if(require("node:fs").existsSync(path) &&
     require("dotenv").config({path,processEnv:env,quiet:true}).error)process.exit(1)
}
const {MINECRAFT_HOST:h,MINECRAFT_PORT:p,DASHBOARD_PORT:d,DATABASE_PATH:b}=env;
if(!env.MINECRAFT_USERNAME||!env.OWNER_USERNAME||!env.OPENAI_API_KEY||
   !["localhost","127.0.0.1","::1"].includes(h)||env.DASHBOARD_ENABLED==="false"||
   env.DASHBOARD_AUTH_TOKEN||!["127.0.0.1",undefined].includes(env.DASHBOARD_HOST))process.exit(1);
process.stdout.write(JSON.stringify([b||"data/companion.sqlite",Number(p||25565),Number(d||4310)]))
"""
    database, game, dashboard = json.loads(command(node, "-e", script, cwd=root))
    files = [root/".env.local", root/".env"]
    signature = tuple(digest(f) if f.exists() else None for f in files)
    return (root/database).resolve(strict=True), game, dashboard, signature


@dataclass(frozen=True)
class Process:
    pid: int
    start: bytes
    entry: Path


def owners(db):
    result = subprocess.run(["lsof", "-nP", "-t", "-a", "-c", "node", db],
                            capture_output=True, timeout=5)
    check(not result.stderr and result.returncode in (0, 1), "ownership_unknown")
    return {int(p) for p in result.stdout.split()}


def identify(pid, root, node):
    # Resolve the exact process locally; no command lines or paths in reports.
    check(pid > 1, "process")
    stamp = command("ps", "-p", str(pid), "-o", "lstart=").strip()
    check(stamp and int(command("ps", "-p", str(pid), "-o", "uid=")) == os.getuid(), "process_owner")
    fields = command("lsof", "-nP", "-a", "-p", str(pid), "-d", "cwd,txt", "-Fn").decode()
    paths = [Path(line[1:]) for line in fields.splitlines() if line.startswith("n")]
    check(root in paths and node in paths, "startup_context")
    args = shlex.split(command("ps", "-p", str(pid), "-o", "command=").decode())
    check(len(args) == 2 and Path(args[0]).name == "node", "startup_flags")
    entry = (root/args[1]).resolve(strict=True)
    check(entry.name == "index.js" and (entry.parent.name == "dist" or
          entry.parent.name.endswith("-dist")), "entry")
    return Process(pid, stamp, entry)


def dashboard(process, game, port):
    nets = command("lsof", "-nP", "-a", "-p", str(process.pid), "-iTCP", "-Fn").decode().splitlines()
    check("n127.0.0.1:"+str(port) in nets and any(
        n.endswith(":"+str(game)) and re.search(r"->(?:127[.]0[.]0[.]1|\[::1\]):", n)
        for n in nets), "connection")
    with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=3)) as conn:
        conn.request("GET", "/api/snapshot", headers={
            "Sec-Fetch-Site": "same-origin", "X-Companion-Dashboard": "1"})
        reply = conn.getresponse()
        check(reply.status == 200, "dashboard")
        snapshot = json.loads(reply.read(8_000_000))
    live = snapshot["runtime"]
    check(not live["stopped"], "stopped")
    check(snapshot["connectionState"] == "connected" and live["running"], "disconnected")
    return bool(live["thinking"] or live["currentOperation"] or snapshot["activeOperation"])


@dataclass(frozen=True)
class Reading:
    generation: int
    busy: bool
    jobs: frozenset
    memories: frozenset
    boot: int
    at: int
    ended: int | None = None
    completed: frozenset = frozenset()


def latest_decision(db):
    # Selection is persisted before the body publishes activeOperation.
    # Treat that whole interval, including multi-step actions, as busy.
    return db.execute(
        "SELECT boot, at, report IS NULL "
        "AND json_extract(payload,'$.stage')='selection' "
        "AND json_extract(payload,'$.op') IS NOT NULL, json_extract(report,'$.ended') "
        "FROM life_decisions ORDER BY seq DESC LIMIT 1"
    ).fetchone()


def read(path, *, identities=True):
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=3)) as db:
        db.execute("BEGIN")
        stopped, generation, busy = db.execute(
            "SELECT json_extract(payload_json,'$.stopped'),json_extract(payload_json,'$.stopGeneration'),"
            "json_type(payload_json,'$.activeOperation') FROM companion_runtime_state WHERE singleton_id=1"
        ).fetchone()
        check(stopped == 0 and type(generation) is int and busy in ("null", "object"), "stopped")
        rows = db.execute(
            "SELECT json_extract(value,'$.id'),json_extract(value,'$.schedule'),"
            "json_extract(value,'$.status') FROM companion_room, json_each(payload,'$.jobs') "
            "WHERE companion_room.id=1").fetchall()
        jobs = frozenset((i, plan) for i, plan, status in rows
                         if status in ("queued", "working", "waiting"))
        completed = frozenset((i, plan) for i, plan, status in rows if status == "done")
        memories = (frozenset(row[0] for row in db.execute("SELECT memory_id FROM companion_memories"))
                    if identities else frozenset())
        boot, at, pending, ended = latest_decision(db)
        return Reading(generation, busy == "object" or bool(pending), jobs, memories, boot, at, ended, completed)


def backup(path, out):
    check(not out.exists() and shutil.disk_usage(out.parent).free > path.stat().st_size*2,
          "backup_space")
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True)) as db, \
            closing(sqlite3.connect(out)) as copy:
        deadline = time.monotonic()+90
        def budget(*_):
            check(time.monotonic() < deadline, "backup_timeout")
        # Pin a consistent WAL view. Otherwise every intervening commit can
        # restart sqlite3_backup from page one. Release before integrity scan.
        if db.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal":
            db.execute("BEGIN")
            db.execute("SELECT count(*) FROM sqlite_master").fetchone()
        try:
            db.backup(copy, pages=2048, progress=budget)
        finally:
            db.rollback()
        check(copy.execute("PRAGMA quick_check").fetchone() == ("ok",), "backup_invalid")


@contextmanager
def lock(root):
    path = root/"data/evaluation/rollouts"
    check(path.resolve() == path, "storage")
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    check(path.stat().st_uid == os.getuid() and not path.stat().st_mode & 0o077, "storage")
    with (path/"delivery.lock").open("a") as guard:
        try:
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Hold("another_rollout") from None
        yield path


def record(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as out:
        json.dump(data, out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)


def same_state(before, after):
    check(before.generation == after.generation, "stop_changed")
    # Work can finish between snapshots. Require the same ID and schedule
    # and a new completion. Never count a cancellation or an old receipt.
    finished = after.completed - before.completed
    check(before.memories <= after.memories and before.jobs <= (after.jobs | finished), "continuity")


def wait(checkpoint, seconds):
    deadline = time.monotonic()+seconds
    pause = 1
    while True:
        value = checkpoint()
        if value:
            return value
        remaining = deadline - time.monotonic()
        check(remaining > 0, "timeout")
        time.sleep(min(remaining, pause))
        pause = min(8, pause*2)


def idle_window(path, generation, confirm, seconds=90):
    # data_version is connection-local. Never hold a read transaction
    # while the player is moving. A write only wakes the full checks.
    end = time.monotonic() + seconds
    seen = None
    refresh = end
    retry = 1
    pause = 0.025
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
        while time.monotonic() < end:
            version = db.execute("PRAGMA data_version").fetchone()[0]
            if seen != version or time.monotonic() >= refresh:
                if seen != version:
                    retry = 1
                seen = version
                refresh = end
                pause = 0.025
                stopped, epoch, kind = db.execute(
                    "SELECT json_extract(payload_json,'$.stopped'),"
                    "json_extract(payload_json,'$.stopGeneration'),"
                    "json_type(payload_json,'$.activeOperation') "
                    "FROM companion_runtime_state WHERE singleton_id=1"
                ).fetchone()
                check(stopped == 0 and kind in ("null", "object"), "stopped")
                check(epoch == generation, "stop_changed")
                if kind == "null" and not latest_decision(db)[2]:
                    value = confirm()
                    if value and time.monotonic() < end:
                        return value
                    # The dashboard may finish thinking without a DB write.
                    refresh = time.monotonic() + retry
                    retry = min(8, retry*2)
            time.sleep(min(pause, max(0, end-time.monotonic())))
            pause = min(0.05, pause*2)
    raise Hold("timeout")


def near_wake(ended):
    # Provisioner schedules the next wake after 240 ms. Planning can
    # already be running before its selection hits SQLite. Use only the
    # early part of this gap, or a settled idle state after the wake.
    if ended is None:
        return False
    elapsed = time.time()*1000 - ended
    return elapsed < 0 or 200 <= elapsed < 1000


class Normal:
    def __init__(self, root, directory, running, target):
        self.root, self.directory = root, directory
        self.running, self.target = running, target
        self.node = Path(shutil.which("node")).resolve()
        self.settings = config(root, self.node)
        self.db, self.game, self.port, _ = self.settings
        self.identity = self.db.stat()
        self.start = time.time()
        self.stopped = False
        self.backup = False
        self.started = False
        self.verified = None
        self.work = None
        self.stop_requested = False

    def read(self, identities=True):
        check(os.path.samestat(self.identity, self.db.stat()), "database_changed")
        return read(self.db, identities=identities)

    def guard(self, identities=True):
        check(config(self.root, self.node) == self.settings, "config_changed")
        state = self.read(identities)
        check(state.generation == self.before.generation, "stop_changed")
        return state

    def prepare(self):
        self.before = self.read()
        pids = owners(self.db)
        check(len(pids) == 1, "not_single_owner")
        self.old = identify(next(iter(pids)), self.root, self.node)
        dashboard(self.old, self.game, self.port)
        deps = next(folder/"node_modules" for folder in self.old.entry.parents
                    if (folder/"node_modules").is_dir())
        self.deps = deps.resolve()
        with tempfile.TemporaryDirectory(dir=self.directory) as work:
            verified = build(self.running, Path(work), self.deps, self.node)
            self.previous = executable(verified.parent)
        check(executable(self.old.entry.parent) == self.previous, "unverified_build")
        self.change = False
        if self.running != self.target:
            # A deployment must point at a reviewed local commit, not a moving ref.
            check(self.target == rev(command("git", "rev-parse", "HEAD").decode().strip()), "target_moved")
            check(subprocess.run(["git", "merge-base", "--is-ancestor", self.running, self.target],
                                 capture_output=True).returncode == 0, "diverged")
            with tempfile.TemporaryDirectory(dir=self.directory) as work:
                new = build(self.target, Path(work), self.deps, self.node)
                self.candidate = executable(new.parent)
                self.change = self.candidate != self.previous
        self.verify_old()
        return self.change

    def verify_old(self):
        # The connection and local identity checks are read-only and can
        # overlap. Require both, then read the latest operation before stop.
        with ThreadPoolExecutor(max_workers=5) as pool:
            status = pool.submit(dashboard, self.old, self.game, self.port)
            guarding = pool.submit(self.guard)
            holder = pool.submit(owners, self.db)
            identity = pool.submit(identify, self.old.pid, self.root, self.node)
            binary = pool.submit(executable, self.old.entry.parent)
            check(holder.result() == {self.old.pid} and identity.result() == self.old, "process_changed")
            check(binary.result() == self.previous, "build_changed")
            current = guarding.result()
            with checking("handoff_dashboard"):
                busy = status.result()
        same_state(self.before, current)
        check(current.boot == self.before.boot and 0 <= time.time()-current.at/1000 <= 120,
              "observation_stale")
        return None if busy or current.busy else current

    def check_capacity(self, before_build):
        try:
            extra = capacity.estimate(self.deps, self.db) if before_build else 0
            self.capacity_report = capacity.report(self.root, extra)
        except (OSError, ValueError):
            raise Hold("storage_unavailable") from None
        if self.capacity_report["hold"]:
            raise Hold(self.capacity_report["hold"])

    def stage(self):
        self.check_capacity(True)
        check(command("git", "rev-parse", "HEAD").decode().strip() == self.target, "target_moved")
        self.work = Path(tempfile.mkdtemp(dir=self.directory, prefix=self.target[:12]+"-"))
        self.new = build(self.target, self.work, self.deps, self.node, isolate=True)
        check(executable(self.new.parent) == self.candidate, "build_changed")
        backup(self.db, self.work/"before.sqlite")
        self.backup = True
        self.storage = retention.receipt(self.work)
        self.check_capacity(False)

    def shutdown_candidate(self):
        # Never put a directory walk between the final idle check and
        # the signal. Refresh capacity during long waits, before validation.
        if time.monotonic() >= self.refresh_capacity:
            self.check_capacity(False)
            self.refresh_capacity = time.monotonic() + 8
        check(command("git", "rev-parse", "HEAD").decode().strip() == self.target, "target_moved")
        # data_version is connection-local. Observe the entire identity
        # scan and the final live check on one read-only connection, without
        # pinning a transaction. Any intervening commit requires a fresh scan.
        with closing(sqlite3.connect(self.db.as_uri()+"?mode=ro", uri=True, timeout=1)) as observer:
            version = observer.execute("PRAGMA data_version").fetchone()
            checked = self.verify_old()
            if not checked:
                return None
            latest = self.read(identities=False)
            check(latest.generation == checked.generation, "stop_changed")
            check(latest.boot == checked.boot, "process_changed")
            if not version or observer.execute("PRAGMA data_version").fetchone() != version:
                return None
            check(latest.jobs == checked.jobs, "continuity")
            if latest.busy or near_wake(latest.ended):
                return None
            return checked

    def stop(self):
        self.refresh_capacity = time.monotonic() + 8
        self.before = idle_window(self.db, self.before.generation, self.shutdown_candidate)
        # Avoid a second directory walk between the identity check and the signal.
        try:
            free = shutil.disk_usage(self.root).free
        except OSError:
            raise Hold("storage_unavailable") from None
        if free < capacity.MIN_FREE:
            self.capacity_report.update(free=free, warning=True, hold="storage_free")
            raise Hold("storage_free")
        # No forced shutdown, and no launch on timeout or PID replacement.
        self.stop_requested = True
        os.kill(self.old.pid, signal.SIGTERM)

        def gone():
            try:
                os.kill(self.old.pid, 0)
            except ProcessLookupError:
                return True
            return False

        wait(gone, 60)
        self.stopped = True
        self.vacant()

    def vacant(self):
        # A transient lsof warning after SIGTERM is not evidence of vacancy.
        # Retry only the read, never the shutdown or the process launch.
        for pause in (0, 1, 2):
            if pause:
                time.sleep(pause)
                self.guard()
            try:
                active = owners(self.db)
                break
            except Hold as exc:
                if str(exc) != "ownership_unknown" or pause == 2:
                    raise
        check(not active, "another_process")
        current = self.guard()
        check(not current.busy, "unfinished_operation")
        same_state(self.before, current)
        return current

    def launch(self, restore=False):
        entry = self.old.entry if restore else self.new
        expected = self.previous if restore else self.candidate
        check(executable(entry.parent) == expected, "build_changed")
        self.vacant()
        env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "TZ", "TMPDIR") if k in os.environ}
        try:
            child = subprocess.Popen([self.node, entry], cwd=self.root, env=env,
                                     start_new_session=True, stdin=subprocess.DEVNULL,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            return False
        self.started = True

        retry_dashboard = True

        def online():
            nonlocal retry_dashboard
            status = child.poll()
            check(status is None, "startup_exited")
            current = self.guard(False)
            pids = owners(self.db)
            check(not pids - {child.pid}, "another_process")
            if not pids or current.boot == self.before.boot or current.at <= self.before.at:
                return False
            process = identify(child.pid, self.root, self.node)
            check(process.entry == entry, "process_changed")
            with checking("online_dashboard"):
                try:
                    dashboard(process, self.game, self.port)
                except (TimeoutError, ConnectionError):
                    # Re-enter online() through wait so the same child's
                    # identity and stop generation are checked again first.
                    if not retry_dashboard:
                        raise
                    retry_dashboard = False
                    return False
            current = self.guard()
            same_state(self.before, current)
            check(0 <= time.time()-current.at/1000 <= 120, "observation_stale")
            return True

        wait(online, 90)
        return True


def deliver(bot, apply):
    with checking("prepare"):
        changed = bot.prepare()
    if not changed:
        bot.verified = bot.running
        return "unchanged"
    if not apply:
        bot.verified = bot.running
        return "prepared"
    with checking("stage"):
        bot.stage()
    with checking("stop"):
        bot.stop()
    with checking("launch"):
        launched = bot.launch()
    if launched:
        bot.verified = bot.target
        return "applied"
    # Only an OS failure to create a process is safe for automatic fallback.
    # A process that was launched and later disappeared might have been stopped.
    with checking("restore"):
        restored = bot.launch(restore=True)
    if restored:
        bot.verified = bot.running
        return "restored"
    raise Hold("launch_failed")


def main(metrics):
    parser = PrivateParser()
    parser.add_argument("--running", required=True, help="current build revision")
    parser.add_argument("--target", required=True, help="intended commit")
    parser.add_argument("--apply", action="store_true", help="allow an actual behavioral deployment")
    args = parser.parse_args()
    os.umask(0o077)
    cleanup = None
    usage = None
    result = "held"
    reason = "verification_failed"
    try:
        root = Path(command("git", "rev-parse", "--git-common-dir").decode().strip()).resolve().parent
        check((root/".git").is_dir(), "worktree")
        remote = command("git", "remote", "get-url", "origin").decode().strip().removesuffix(".git")
        check(remote in ("https://github.com/stillshore-chirp/mc-bot-egent-practice-2",
                         "git@github.com:stillshore-chirp/mc-bot-egent-practice-2"), "repository")
        current, target = rev(args.running), rev(args.target)
        with lock(root) as directory:
            bot = Normal(root, directory, current, target)
            try:
                result = deliver(bot, args.apply)
                reason = None
            except Hold as exc:
                reason = str(exc)
            finally:
                usage = getattr(bot, "capacity_report", None)
                info = dict(result=result, reason=reason, revision=bot.verified,
                            verified=bot.verified is not None, observed=time.time(),
                            target=target, started=bot.start, backup=bot.backup,
                            shutdown=bot.stopped, launched=bot.started)
                metrics.update(backup=int(bot.backup), shutdown=int(bot.stopped), launched=int(bot.started))
                journal = dict(info, storage=bot.storage) if result == "applied" else info
                record(directory/(str(time.time_ns())+".json"), journal)
                record(directory.parent/"normal-runtime.json", info)
                local = Path("data/evaluation")
                if local.resolve() != directory.parent:
                    check(local.resolve() == Path.cwd().resolve()/local, "storage")
                    local.mkdir(parents=True, exist_ok=True)
                    record(local/"normal-runtime.json", info)
                if result == "applied":
                    cleanup = retention.prune(directory, [bot.new, bot.old.entry, bot.db, bot.deps])
                elif bot.work is not None and not bot.stop_requested:
                    # Only our ephemeral build, before any signal or handoff.
                    if not os.path.lexists(bot.work/"KEEP"):
                        shutil.rmtree(bot.work)
    except Hold as exc:
        reason = str(exc)
    except Exception:
        result, reason = "held", "verification_failed"
    metrics[result] = 1
    report = dict(result=result, reason=reason)
    if isinstance(usage, dict):
        report["capacity"] = usage
    if cleanup is not None:
        report["cleanup"] = cleanup
    print(json.dumps(report))
    return 0 if result in ("applied", "unchanged", "prepared") and not reason else 1


if __name__ == "__main__":
    counts = {}
    sys.exit(monitored("rollout", lambda: main(counts), metrics=counts))
