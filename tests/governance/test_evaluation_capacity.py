from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from scripts import evaluation_capacity as capacity
from scripts import evaluation_rollout as rollout


def space(monkeypatch, free):
    monkeypatch.setattr(capacity.shutil, "disk_usage", lambda _: SimpleNamespace(free=free))


def test_categories_skip_links_and_count_wal(tmp_path, monkeypatch):
    space(monkeypatch, 40*capacity.GB)
    deps = tmp_path/"data/evaluation/node_modules"
    deps.mkdir(parents=True)
    (deps/"lib").write_bytes(b"abc")
    (deps/"loop").symlink_to(tmp_path)
    (tmp_path/"test-results").mkdir()
    (tmp_path/"test-results/result").write_bytes(b"ab")
    (tmp_path/"data/legacy").mkdir()
    (tmp_path/"data/legacy/old").write_bytes(b"1234")
    db = tmp_path/"data/live"
    db.write_bytes(b"1234567")
    (tmp_path/"data/live-wal").write_bytes(b"abcdefgh")
    assert capacity.estimate(deps, db) == capacity.BUILD_MARGIN+18
    result = capacity.report(tmp_path, 12)
    assert (result["evaluation"], result["tests"], result["other_data"]) == (3, 2, 4)
    assert result["projected"] == 17 and result["hold"] is None


@pytest.mark.parametrize("free,extra,warning,reason", [
    (30, 0, False, None), (29, 0, True, None), (40, 15, True, None),
    (40, 20, True, None), (40, 21, True, "storage_budget"),
    (16, 1, True, None), (16, 2, True, "storage_free"),
])
def test_limits(tmp_path, monkeypatch, free, extra, warning, reason):
    space(monkeypatch, free*capacity.GB)
    state = capacity.report(tmp_path, extra*capacity.GB)
    assert state["warning"] is warning and state["hold"] == reason


@pytest.mark.parametrize("reason", ["storage_free", "storage_budget", "storage_unavailable"])
def test_refusal_precedes_copy_and_signal(tmp_path, monkeypatch, reason):
    bot = object.__new__(rollout.Normal)
    bot.root = bot.deps = tmp_path
    bot.db = tmp_path/"sample.sqlite"
    bot.db.touch()
    bot.prepare = Mock(return_value=True)
    bot.stop = Mock()
    build = Mock()
    monkeypatch.setattr(rollout, "build", build)
    space(monkeypatch, 0 if reason == "storage_free" else 50*capacity.GB)
    if reason == "storage_budget":
        monkeypatch.setattr(capacity, "LIMIT", 1)
    if reason == "storage_unavailable":
        (tmp_path/"data").symlink_to(tmp_path)
    with pytest.raises(rollout.Hold, match=reason):
        rollout.deliver(bot, True)
    build.assert_not_called()
    bot.stop.assert_not_called()


def test_unanticipated_growth_holds_before_stop(tmp_path, monkeypatch):
    bot = object.__new__(rollout.Normal)
    bot.root = bot.directory = bot.deps = tmp_path
    bot.db = tmp_path/"sample"
    bot.db.touch()
    bot.target = "b"*40
    bot.node, bot.candidate = None, {}
    bot.prepare = Mock(return_value=True)
    bot.stop = Mock()
    monkeypatch.setattr(rollout, "build", lambda *a, **kw: tmp_path/"index.js")
    monkeypatch.setattr(rollout, "command", lambda *a: bot.target.encode())
    monkeypatch.setattr(rollout, "executable", lambda p: {})
    monkeypatch.setattr(rollout, "backup", lambda *a: space(monkeypatch, 1))
    space(monkeypatch, 40*capacity.GB)
    with pytest.raises(rollout.Hold, match="storage_free"):
        rollout.deliver(bot, True)
    bot.stop.assert_not_called()


@pytest.mark.parametrize("when", ["wait", "last_check"])
def test_space_lost_while_waiting_never_sends_signal(tmp_path, monkeypatch, when):
    bot = object.__new__(rollout.Normal)
    bot.root = tmp_path
    bot.target = "c"*40
    bot.stop_requested = False
    bot.old = SimpleNamespace(pid=99999)
    signal = Mock(side_effect=AssertionError("unexpected signal"))
    monkeypatch.setattr(rollout.os, "kill", signal)
    monkeypatch.setattr(rollout, "command", lambda *a: bot.target.encode())
    space(monkeypatch, 40*capacity.GB)
    bot.check_capacity(False)

    bot.db = tmp_path / "state.sqlite"
    bot.db.touch()
    bot.before = SimpleNamespace(generation=1, boot=1, memories=set(), jobs=set(), busy=False, ended=None)
    bot.read = Mock(return_value=bot.before)

    def after_wait(path, generation, confirm):
        bot.refresh_capacity = 0
        return confirm()

    monkeypatch.setattr(rollout, "idle_window", after_wait)

    def check_old():
        if when == "last_check":
            space(monkeypatch, capacity.MIN_FREE-1)
        return bot.before

    if when == "wait":
        space(monkeypatch, capacity.MIN_FREE-1)
    bot.verify_old = check_old
    with pytest.raises(rollout.Hold, match="storage_free"):
        bot.stop()
    signal.assert_not_called()
    assert not bot.stop_requested
