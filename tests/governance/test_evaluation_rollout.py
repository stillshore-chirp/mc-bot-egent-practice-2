from dataclasses import replace
import json
import sqlite3
from unittest.mock import Mock

import pytest

from scripts import evaluation_rollout as rollout


@pytest.fixture
def database(tmp_path):
    path = tmp_path/"sample #.sqlite"
    with sqlite3.connect(path) as conn:
        conn.executescript("""
            CREATE TABLE companion_runtime_state(singleton_id,payload_json);
            INSERT INTO companion_runtime_state VALUES(1,'{"stopped":false,"stopGeneration":1,"activeOperation":null}');
            CREATE TABLE companion_room(id,payload);
            INSERT INTO companion_room VALUES(1,'{"jobs":[{"id":1,"status":"queued","schedule":"once"}]}');
            CREATE TABLE companion_memories(memory_id TEXT PRIMARY KEY);
            INSERT INTO companion_memories VALUES('first');
            CREATE TABLE life_decisions(seq INTEGER PRIMARY KEY,boot,at,payload,report);
            INSERT INTO life_decisions VALUES(1,12,30,'{"stage":"selection"}',NULL);
        """)
    return path


def fake():
    bot = Mock(running="source", target="candidate", verified=None)
    bot.prepare.return_value = True
    return bot


def test_apply_order_and_unchanged():
    bot = fake()
    assert rollout.deliver(bot, False) == "prepared"
    bot.prepare.return_value = False
    assert rollout.deliver(bot, True) == "unchanged"
    assert bot.verified == "source"
    bot.stage.assert_not_called()
    bot.stop.assert_not_called()
    bot.prepare.return_value = True
    assert rollout.deliver(bot, True) == "applied"
    assert bot.verified == "candidate"
    assert [c[0] for c in bot.method_calls[-4:]] == ["prepare", "stage", "stop", "launch"]


def test_backup_preserves_wal_and_never_overwrites(database):
    out = database.parent/"save.sqlite"
    with sqlite3.connect(database) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("INSERT INTO companion_memories VALUES('second')")
        conn.commit()
        rollout.backup(database, out)
        assert rollout.read(out) == rollout.read(database)
        with pytest.raises(rollout.Hold):
            rollout.backup(database, out)


def test_stop_and_identity_changes(database):
    initial = rollout.read(database)
    with sqlite3.connect(database) as conn:
        conn.execute("UPDATE companion_memories SET memory_id='replacement'")
    with pytest.raises(rollout.Hold, match="continuity"):
        rollout.same_state(initial, rollout.read(database))
    with pytest.raises(rollout.Hold, match="stop_changed"):
        rollout.same_state(initial, replace(initial, generation=2))
    with sqlite3.connect(database) as conn:
        conn.execute("UPDATE companion_runtime_state SET payload_json=?", (
            json.dumps(dict(stopped=True, stopGeneration=2, activeOperation=None)),))
    with pytest.raises(rollout.Hold, match="stopped"):
        rollout.read(database)


def test_concurrent_rollout_holds(tmp_path):
    with rollout.lock(tmp_path):
        with pytest.raises(rollout.Hold, match="another_rollout"), rollout.lock(tmp_path):
            pass


def set_operation(database, *, busy=False, stopped=False, generation=1):
    with sqlite3.connect(database) as db:
        state = dict(stopped=stopped, stopGeneration=generation,
                     activeOperation={"active": True} if busy else None)
        db.execute("UPDATE companion_runtime_state SET payload_json=?", (json.dumps(state),))


def test_selected_move_before_dispatch_is_not_an_idle_window(database, monkeypatch):
    bot = object.__new__(rollout.Normal)
    bot.db = database
    bot.identity = database.stat()
    bot.target = "candidate"
    bot.refresh_capacity = float("inf")
    monkeypatch.setattr(rollout, "command", lambda *args: b"candidate")
    bot.before = rollout.read(database)
    assert not bot.before.busy
    bot.verify_old = Mock(return_value=bot.before)
    with sqlite3.connect(database) as db:
        db.execute("INSERT INTO life_decisions VALUES(2,12,40,?,NULL)", (
            json.dumps(dict(stage="selection", op="move_to")),))
    assert bot.shutdown_candidate() is None
    assert rollout.read(database).busy
    with sqlite3.connect(database) as db:
        db.execute("UPDATE life_decisions SET report=? WHERE seq=2",
                   (json.dumps(dict(ended=41)),))
    assert not rollout.read(database).busy


def test_near_wake_avoids_planning_before_selection(monkeypatch):
    monkeypatch.setattr(rollout.time, "time", lambda: 2)
    assert not rollout.near_wake(None)
    assert not rollout.near_wake(1850)
    assert rollout.near_wake(1800)
    assert rollout.near_wake(1750)
    assert not rollout.near_wake(950)


def test_refuse_busy_without_signal(database, monkeypatch):
    bot = object.__new__(rollout.Normal)
    bot.db = database
    bot.before = rollout.read(database)
    bot.target = "candidate"
    bot.check_capacity = Mock()
    bot.verify_old = Mock(return_value=None)
    send = Mock()
    monkeypatch.setattr(rollout.os, "kill", send)
    monkeypatch.setattr(rollout, "command", lambda *args: b"candidate")
    monkeypatch.setattr(rollout.time, "monotonic", iter(range(0, 500, 10)).__next__)
    monkeypatch.setattr(rollout.time, "sleep", lambda delay: None)
    with pytest.raises(rollout.Hold, match="timeout"):
        bot.stop()
    assert bot.verify_old.called
    send.assert_not_called()


def test_brief_gap_reopens_without_rebuilding(database, monkeypatch):
    set_operation(database, busy=True)
    bot = object.__new__(rollout.Normal)
    bot.db = database
    bot.before = rollout.read(database)
    bot.refresh_capacity = 0
    bot.check_capacity = Mock()
    bot.target = "candidate"
    bot.identity = database.stat()
    monkeypatch.setattr(rollout, "command", lambda *args: b"candidate")
    def verify():
        state = rollout.read(database)
        if bot.verify_old.call_count == 1:
            set_operation(database, busy=True)
        return state
    bot.verify_old = Mock(side_effect=verify)
    monkeypatch.setattr(rollout.time, "sleep", lambda delay: set_operation(database))
    after = rollout.idle_window(database, 1, bot.shutdown_candidate, 1)
    assert not after.busy and bot.verify_old.call_count == 2
    bot.check_capacity.assert_called_once()


@pytest.mark.parametrize("change,reason", [
    (dict(stopped=True), "stopped"), (dict(generation=2), "stop_changed"),
])
def test_stop_while_waiting_never_reaches_shutdown(database, monkeypatch, change, reason):
    set_operation(database, busy=True)
    check = Mock()
    monkeypatch.setattr(rollout.time, "sleep", lambda delay: set_operation(database, **change))
    with pytest.raises(rollout.Hold, match=reason):
        rollout.idle_window(database, 1, check, 1)
    check.assert_not_called()


def test_competing_process_aborts_the_idle_wait(database):
    check = Mock(side_effect=rollout.Hold("process_changed"))
    with pytest.raises(rollout.Hold, match="process_changed"):
        rollout.idle_window(database, 1, check, 1)
    check.assert_called_once()


@pytest.mark.parametrize("reason", ["another_process", "stopped", "stop_changed", "timeout"])
def test_recheck_after_exit_prevents_start(reason):
    bot = fake()
    bot.stop.side_effect = rollout.Hold(reason)
    with pytest.raises(rollout.Hold, match=reason):
        rollout.deliver(bot, True)
    bot.launch.assert_not_called()


def test_only_spawn_failure_can_restore():
    bot = fake()
    bot.launch.side_effect = [False, True]
    assert rollout.deliver(bot, True) == "restored"
    assert bot.verified == bot.running
    bot.launch.assert_called_with(restore=True)
    bot = fake()
    bot.launch.side_effect = rollout.Hold("startup_exited")
    with pytest.raises(rollout.Hold, match="startup_exited"):
        rollout.deliver(bot, True)
    bot.launch.assert_called_once_with()


def test_vacant_checks_owner_and_active_operation(database, monkeypatch):
    bot = object.__new__(rollout.Normal)
    bot.db = database
    bot.before = rollout.read(database)
    bot.guard = lambda: replace(bot.before, busy=True)
    monkeypatch.setattr(rollout, "owners", lambda _: {42})
    with pytest.raises(rollout.Hold, match="another_process"):
        bot.vacant()
    monkeypatch.setattr(rollout, "owners", lambda _: set())
    with pytest.raises(rollout.Hold, match="unfinished_operation"):
        bot.vacant()


def test_invalid_dependency_blocks_before_shutdown(tmp_path):
    bot = fake()
    bot.stage.side_effect = rollout.Hold("build_changed")
    with pytest.raises(rollout.Hold, match="build_changed"):
        rollout.deliver(bot, True)
    bot.stop.assert_not_called()
    bot.launch.assert_not_called()


def test_reviewed_build_requires_entry_and_dependencies(tmp_path):
    entry = tmp_path/"index.js"
    entry.write_text("export {}")
    with pytest.raises(rollout.Hold, match="incomplete_build"):
        rollout.executable(tmp_path)
    (tmp_path/"module.js").write_text("test")
    before = rollout.executable(tmp_path)
    (tmp_path/"module.js").write_text("updated")
    assert rollout.executable(tmp_path) != before


@pytest.mark.parametrize("entry", [b"120000 blob id\tsrc/link", b"100644 blob id\t../outside"])
def test_sources_reject_links_and_escapes(monkeypatch, tmp_path, entry):
    monkeypatch.setattr(rollout, "command", lambda *_: entry+b"\0")
    with pytest.raises(rollout.Hold, match="source_"):
        rollout.sources("revision", tmp_path)


def test_sources_consume_only_selected_commit(tmp_path):
    rollout.sources("HEAD", tmp_path)
    assert (tmp_path/"src/index.ts").is_file()
    assert (tmp_path/"package-lock.json").is_file()
    assert not (tmp_path/"tests").exists()


@pytest.mark.parametrize("result,expected", [
    (set(), None),
    ({42}, "another_process"),
    (rollout.Hold("ownership_unknown"), "ownership_unknown"),
    (rollout.Hold("process_changed"), "process_changed"),
])
def test_vacancy_after_transient_query_failure(database, monkeypatch, result, expected):
    bot = object.__new__(rollout.Normal)
    bot.db = database
    bot.before = replace(rollout.read(database), busy=False)
    bot.guard = Mock(return_value=bot.before)
    probe = Mock(side_effect=[rollout.Hold("ownership_unknown"), result, result])
    pause = Mock()
    monkeypatch.setattr(rollout, "owners", probe)
    monkeypatch.setattr(rollout.time, "sleep", pause)
    if expected:
        with pytest.raises(rollout.Hold, match=expected):
            bot.vacant()
    else:
        assert bot.vacant() == bot.before
    count = 3 if expected == "ownership_unknown" else 2
    assert probe.call_count == count
    assert [c.args[0] for c in pause.call_args_list] == [1, 2][:count-1]


def test_stop_during_vacancy_backoff_prevents_launch(database, monkeypatch):
    bot = object.__new__(rollout.Normal)
    bot.db = database
    bot.before = replace(rollout.read(database), busy=False)
    bot.guard = Mock(side_effect=rollout.Hold("stop_changed"))
    probe = Mock(side_effect=[rollout.Hold("ownership_unknown"), set()])
    monkeypatch.setattr(rollout, "owners", probe)
    monkeypatch.setattr(rollout.time, "sleep", lambda _: None)
    with pytest.raises(rollout.Hold, match="stop_changed"):
        bot.vacant()
    assert probe.call_count == 1


def test_backup_snapshot_ignores_wal_restarts(database, monkeypatch):
    real = sqlite3.connect
    with real(database) as writer:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("CREATE TABLE ballast AS SELECT zeroblob(10000000) AS value")
        writer.commit()
        events = []

        class BusySource(sqlite3.Connection):
            def backup(self, target, *, progress, **kwargs):
                def inject(status, remaining, pages):
                    if remaining and not events:
                        writer.execute("INSERT INTO companion_memories VALUES('new')")
                        writer.commit()
                        events.append(remaining)
                    progress(status, remaining, pages)
                super().backup(target, progress=inject, **kwargs)

        def open_db(name, **kwargs):
            if kwargs.get("uri"):
                kwargs["factory"] = BusySource
            return real(name, **kwargs)

        monkeypatch.setattr(sqlite3, "connect", open_db)
        out = database.with_suffix(".copy")
        rollout.backup(database, out)
        assert events
        assert rollout.read(out).memories == {"first"}
        assert rollout.read(database).memories == {"first", "new"}


def test_handoff_checks_overlap_and_refuse_changed_process(database, monkeypatch):
    from threading import Barrier
    barrier = Barrier(5, timeout=3)
    bot = object.__new__(rollout.Normal)
    bot.db = database
    bot.root = database.parent
    bot.node = database
    bot.old = rollout.Process(42, b"start", database)
    bot.game = bot.port = 1
    bot.previous = {"build": True}
    bot.before = replace(rollout.read(database), at=int(rollout.time.time()*1000))
    def sync(value):
        def run(*args):
            barrier.wait()
            return value
        return run
    for name, value in (("dashboard", False), ("owners", {42}), ("identify", bot.old),
                        ("executable", bot.previous)):
        monkeypatch.setattr(rollout, name, sync(value))
    bot.guard = sync(bot.before)
    assert bot.verify_old() == bot.before
    def timed_out(*args):
        barrier.wait()
        raise TimeoutError("private input")
    monkeypatch.setattr(rollout, "dashboard", timed_out)
    with pytest.raises(rollout.Hold, match="^handoff_dashboard_timeout$"):
        bot.verify_old()
    monkeypatch.setattr(rollout, "dashboard", sync(False))
    monkeypatch.setattr(rollout, "owners", sync({43}))
    with pytest.raises(rollout.Hold, match="process_changed"):
        bot.verify_old()


@pytest.mark.parametrize("restore", [True, False])
def test_startup_requires_reconnection_new_boot_and_state(database, monkeypatch, restore):
    bot = object.__new__(rollout.Normal)
    bot.db = bot.node = database
    bot.game, bot.port = 1, 2
    bot.root = database.parent
    bot.before = rollout.read(database)
    bot.old = rollout.Process(42, b"start", database.parent/"old")
    bot.new = database.parent/"new"
    bot.previous = bot.candidate = {"index.js": True}
    child = Mock(pid=43)
    child.poll.return_value = None
    entry = bot.old.entry if restore else bot.new
    online = replace(bot.before, boot=13, at=int(rollout.time.time()*1000))
    bot.guard = Mock(side_effect=[bot.before, bot.before, online, online])
    monkeypatch.setattr(rollout, "executable", lambda _: bot.previous)
    monkeypatch.setattr(rollout, "owners", Mock(side_effect=[set(), {43}, {43}]))
    monkeypatch.setattr(rollout, "identify", lambda *_: rollout.Process(43, b"new", entry))
    dashboard = Mock(return_value=False)
    monkeypatch.setattr(rollout, "dashboard", dashboard)
    spawn = Mock(return_value=child)
    monkeypatch.setattr(rollout.subprocess, "Popen", spawn)
    monkeypatch.setattr(rollout.time, "sleep", lambda _: None)
    assert bot.launch(restore=restore)
    assert spawn.call_args.args[0][1] == entry
    assert child.poll.call_count == 2
    dashboard.assert_called_once_with(rollout.Process(43, b"new", entry), 1, 2)


@pytest.mark.parametrize("change", ["none", "add", "remove", "stop", "operation"])
def test_final_memory_snapshot_requires_unchanged_database(database, monkeypatch, change):
    bot = object.__new__(rollout.Normal)
    bot.db = database
    bot.identity = database.stat()
    bot.target = "candidate"
    bot.refresh_capacity = float("inf")
    bot.before = rollout.read(database)
    monkeypatch.setattr(rollout, "command", lambda *args: b"candidate")
    reads = []
    def verify():
        state = bot.read()
        if change == "operation":
            set_operation(database, busy=True)
        elif change == "stop":
            set_operation(database, stopped=True)
        elif change != "none":
            with sqlite3.connect(database) as db:
                db.execute("INSERT INTO companion_memories VALUES('extra')" if change == "add"
                           else "DELETE FROM companion_memories")
        return state
    bot.verify_old = verify
    read = rollout.read
    def counted(path, *, identities=True):
        reads.append(identities)
        return read(path, identities=identities)
    monkeypatch.setattr(rollout, "read", counted)
    if change == "stop":
        with pytest.raises(rollout.Hold, match="stopped"):
            bot.shutdown_candidate()
    elif change == "none":
        assert bot.shutdown_candidate() == bot.before
        assert reads == [True, False]
    else:
        assert bot.shutdown_candidate() is None


@pytest.mark.parametrize("job,accepted", [
    (dict(id=1, status="done", schedule="once"), True),
    (dict(id=2, status="done", schedule="once"), False),
    (dict(id=1, status="done", schedule="later"), False),
    (dict(id=1, status="cancelled", schedule="once"), False),
    (None, False),
])
def test_handoff_retains_completed_job_identity(database, job, accepted):
    before = rollout.read(database)
    with sqlite3.connect(database) as db:
        db.execute("UPDATE companion_room SET payload=?", (json.dumps(dict(jobs=[job] if job else [])),))
    after = rollout.read(database)
    assert not after.jobs
    if accepted:
        rollout.same_state(before, after)
        with pytest.raises(rollout.Hold, match="continuity"):
            rollout.same_state(replace(before, completed=after.completed), after)
        with pytest.raises(rollout.Hold, match="continuity"):
            rollout.same_state(before, replace(after, memories=frozenset()))
    else:
        with pytest.raises(rollout.Hold, match="continuity"):
            rollout.same_state(before, after)


@pytest.mark.parametrize("phase", ["prepare", "stage", "stop", "launch"])
def test_failure_reports_only_stage_and_category(phase):
    bot = fake()
    getattr(bot, phase).side_effect = TimeoutError("private input")
    with pytest.raises(rollout.Hold) as failure:
        rollout.deliver(bot, True)
    assert str(failure.value) == phase + "_timeout"
    assert bot.launch.call_count == int(phase == "launch")


@pytest.mark.parametrize("failure", ["transient", "timeout", "stop", "changed", "malformed"])
def test_startup_rechecks_read_only_and_never_spawns_again(database, monkeypatch, failure):
    bot = object.__new__(rollout.Normal)
    bot.db = bot.node = database
    bot.game, bot.port = 1, 2
    bot.root = database.parent
    bot.before = rollout.read(database)
    bot.old = rollout.Process(42, b"start", database.parent/"old")
    bot.new = database.parent/"new"
    bot.previous = bot.candidate = {"index.js": True}
    online = replace(bot.before, boot=13, at=int(rollout.time.time()*1000))
    bot.guard = Mock(side_effect=[bot.before, online,
                      rollout.Hold("stopped") if failure == "stop" else online, online])
    child = Mock(pid=43)
    child.poll.return_value = None
    spawn = Mock(return_value=child)
    monkeypatch.setattr(rollout.subprocess, "Popen", spawn)
    monkeypatch.setattr(rollout, "executable", lambda _: bot.candidate)
    monkeypatch.setattr(rollout, "owners", Mock(side_effect=[
        set(), {43}, {44} if failure == "changed" else {43}]))
    monkeypatch.setattr(rollout, "identify", lambda *_: rollout.Process(43, b"new", bot.new))
    first = ValueError("private input") if failure == "malformed" else TimeoutError("private input")
    status = Mock(side_effect=[first, TimeoutError() if failure == "timeout" else False])
    monkeypatch.setattr(rollout, "dashboard", status)
    monkeypatch.setattr(rollout.time, "sleep", lambda _: None)
    if failure == "transient":
        assert bot.launch()
    else:
        expected = {"stop": "stopped", "changed": "another_process",
                    "timeout": "online_dashboard_timeout", "malformed": "online_dashboard_invalid"}
        with pytest.raises(rollout.Hold) as result:
            bot.launch()
        assert str(result.value) == expected[failure]
    assert status.call_count == (2 if failure in ("timeout", "transient") else 1)
    spawn.assert_called_once()
