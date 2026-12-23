import json
import subprocess

import pytest

from scripts import evaluation_retention as storage
from scripts import evaluation_rollout as rollout


def generation(root, i):
    rev = f"{i:012x}" + "a"*28
    path = root/(rev[:12]+"-abcdefgh")
    path.mkdir(mode=0o700)
    (path/"before.sqlite").write_bytes(b"version" + bytes([i]))
    (path/"dist").mkdir()
    (path/"dist/index.js").write_bytes(b"app")
    (path/"link").symlink_to("dist")
    rollout.record(root/f"{100+i}.json", dict(result="applied", verified=True,
                   target=rev, revision=rev, backup=True, launched=True,
                   storage=storage.receipt(path)))
    return path


def test_rotation_and_repeat(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "open_files", lambda: set())
    for i in range(8):
        current = generation(tmp_path, i)
        result = storage.prune(tmp_path, [current/"dist/index.js"])
        assert result == dict(removed=int(i >= 3), skipped=0, pending=False)
        assert len(list(tmp_path.glob("*/before.sqlite"))) == min(3, i+1)
    assert len(list(tmp_path.glob("*.json"))) == 8
    assert not storage.prune(tmp_path, [])["removed"]


@pytest.mark.parametrize("case", ["pin", "changed", "active", "open", "replaced",
                                  "unknown", "record", "link", "lsof", "extra"])
def test_preserve(tmp_path, monkeypatch, case):
    old, *_ = [generation(tmp_path, i) for i in range(4)]
    monkeypatch.setattr(storage, "open_files", lambda: set())
    protected = []
    if case == "pin":
        (old/"KEEP").touch()
    if case == "changed":
        (old/"before.sqlite").write_bytes(b"modified")
    if case == "active":
        protected.append(old/"dist/index.js")
    if case == "open":
        monkeypatch.setattr(storage, "open_files", lambda: {str(old/"before.sqlite")})
    if case == "replaced":
        old.rename(tmp_path/"original")
        old.mkdir(mode=0o700)
    if case == "unknown":
        (tmp_path/"100.json").unlink()
    if case == "record":
        (tmp_path/"102.json").write_text("{")
    if case == "link":
        old.rename(tmp_path/"original")
        old.symlink_to(tmp_path/"original")
    if case == "extra":
        (old/"notes").touch()
    if case == "lsof":
        def failed():
            raise subprocess.TimeoutExpired("lsof", 15)
        monkeypatch.setattr(storage, "open_files", failed)
    summary = storage.prune(tmp_path, protected)
    assert summary["pending"] == (case in ("lsof", "record"))
    assert old.exists() and not summary["removed"]


def test_non_generation_paths_cannot_escape(tmp_path):
    folder = generation(tmp_path, 1)
    journal = tmp_path/"101.json"
    data = json.loads(journal.read_text())
    data["storage"]["folder"] = "../"+folder.name
    journal.write_text(json.dumps(data))
    assert storage.prune(tmp_path, [])["pending"]
    assert folder.exists()


@pytest.mark.parametrize("signalled", [False, True])
def test_stage_failure_boundary(tmp_path, monkeypatch, signalled):
    from unittest.mock import Mock
    (tmp_path/".git").mkdir()
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(rollout.sys, "argv", ["rollout", "--running", "a"*40,
                                             "--target", "b"*40, "--apply"])
    monkeypatch.setattr(rollout, "rev", lambda value: value)
    monkeypatch.setattr(rollout, "command", lambda *args: b".git" if args[1] == "rev-parse"
                        else b"https://github.com/stillshore-chirp/mc-bot-egent-practice-2")
    monkeypatch.setattr(rollout.os, "umask", lambda _: None)
    work = tmp_path/"data/evaluation/rollouts/work"
    bot = Mock(work=work, stop_requested=signalled, start=1, stopped=False,
               backup=True, started=False, verified=None)
    monkeypatch.setattr(rollout, "Normal", lambda *args: bot)
    bot.stage.side_effect = lambda: work.mkdir()
    bot.stop.side_effect = rollout.Hold("busy")
    assert rollout.main({}) == 1
    assert work.exists() == signalled
    bot.launch.assert_not_called()
