import json
from pathlib import Path
import subprocess
from unittest.mock import Mock

import pytest

from scripts import evaluation_state as state, validate_governance as validator

meter = state.meter


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL).decode().strip()


def issue(number=7):
    return dict(number=number, state="open", body="## 受入契約\n成果　検査を再開する\n"
                "## 受入条件\n- [x] 記録\n- [ ] 再照合")


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("CI", raising=False)
    home = tmp_path / "data"
    monkeypatch.setenv("CODEX_HOME", str(home))
    monkeypatch.setenv("CODEX_THREAD_ID", "2"*32)
    log = home / "sessions/2026/01/01" / ("example-" + "2"*32 + ".jsonl")
    log.parent.mkdir(parents=True)
    log.touch()
    git("init", "-q")
    Path(".gitignore").write_text("data/\n")
    Path("main.py").write_text("example")
    git("add", ".gitignore", "main.py")
    git("-c", "user.name=fixture", "-c", "user.email=test@example.invalid",
        "-c", "commit.gpgSign=false", "commit", "-qm", "fixture")
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    meter.enable(7)
    monkeypatch.setattr(state.issues, "api", Mock(return_value=issue()))
    return log


def test_resume_git_and_compaction(repo, tmp_path):
    info = state.update(full=True)
    assert info["document"]["remaining_work"] == ["再照合"]
    assert state.update()["changed"] == []
    Path("main.py").write_text("different")
    Path("private-name").write_text("private-content")
    result = state.update()
    assert result["tracked"] == ["main.py"] and result["otherChanges"] == 1
    Path("main.py").write_text("re-edited")
    assert state.update()["tracked"] == ["main.py"]
    Path("private-name").write_text("alternative")
    assert state.update()["changed"] == ["git.dirty"]
    git("add", "main.py")
    assert "git.index" in state.update()["changed"]
    repo.write_text(json.dumps(dict(timestamp="2026-01-01T00:00:10Z", type="compacted"))+"\n")
    assert state.update()["changed"] == ["compactions"]
    assert state.update()["changed"] == []
    assert b"private-" not in (meter.directory()/"checkpoints.sqlite").read_bytes()
    file = tmp_path/"state.json"
    file.write_text(json.dumps(info["document"]))
    validator.validate_task_state(file, tmp_path)


def test_head_and_base_move_separately(repo):
    state.update()
    git("-c", "user.name=fixture", "-c", "user.email=test@example.invalid",
        "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-qm", "next")
    assert state.update()["changed"] == ["git.head"]
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    assert state.update()["changed"] == ["git.base"]


def test_expiry_closure_and_runtime(repo, monkeypatch, tmp_path):
    now = 1000000
    monkeypatch.setattr(state.time, "time", lambda: now)
    state.CACHE.parent.mkdir()
    state.CACHE.write_text(json.dumps(dict(at=now-1, key="matching")))
    monkeypatch.setattr(state, "current_key", lambda: "matching")
    state.RUNTIME.write_text(json.dumps(dict(revision="a"*40, observed=now-1, verified=True)))
    result = state.update(full=True)
    assert result["runtime"]["revision"] != result["document"]["snapshot"]["head"]
    # This isolated repository lacks the required project instructions.
    assert result["recheck"] == ["mandatory-instructions"]
    assert "rules" not in result
    file = tmp_path/"state.json"
    file.write_text(json.dumps(result["document"]))
    validator.validate_task_state(file, tmp_path)
    monkeypatch.setattr(state, "current_key", lambda: "changed")
    assert state.update()["tests"]["state"] == "inputsChanged"
    monkeypatch.setattr(state.time, "time", lambda: now+86399)
    expired = state.update(full=True)
    assert expired["runtime"]["state"] == "stale"
    assert expired["tests"]["state"] == "expired"
    assert not expired["document"]["completed_evidence"]


def test_notes_survive_failure_and_changed_contract(repo):
    state.update(note={"decision": "Keep the gate.", "next": "Verify."})
    state.issues.api.side_effect = OSError("private-error")
    info = state.update(full=True, note={"failed_change": "Stale result."})
    assert info["remote"] == "unavailable" and "issue" in info["recheck"]
    assert info["notes"]["decision"] == "Keep the gate."
    assert len(info["journal"]) == 2
    assert "private-error" not in json.dumps(info)
    state.issues.api.side_effect = None
    state.issues.api.return_value["body"] += "\n- [ ] 追加"
    info = state.update(full=True)
    assert info["remaining"] == 2 and info["changed"] == ["contract"]
    with pytest.raises(ValueError):
        state.update(note={"other": "unsupported"})


def test_checkpoint_updates_without_losing_changes(repo):
    state.update()
    assert meter.monitored("tests", lambda: 1) == 1
    assert state.issues.api.call_count == 1
    with meter.connect(meter.directory()) as db:
        _, _, last = state.read_state(db)
    assert last["history"]["latest"]["tests"]["outcome"] == "failed"
    result = state.update(full=True)
    assert result["failures"] == 1 and result["changed"] == ["history"]
    assert state.update()["changed"] == []
    meter.switch(8)
    with pytest.raises(ValueError):
        state.update(offline=True)
    meter.switch(7)
    assert state.update()["failures"] == 1


def test_concurrent_change_never_overwrites_notes(repo):
    state.update(note={"next": "First"})
    def race(*args):
        state.update(offline=True, note={"next": "Newer"})
        return issue()
    state.issues.api.side_effect = race
    with pytest.raises(ValueError):
        state.update(note={"next": "Stale"})
    assert state.update(offline=True, full=True)["notes"]["next"] == "Newer"


def test_latest_failure_and_planner_error_prevent_reuse(repo, monkeypatch):
    state.update()
    state.CACHE.parent.mkdir()
    state.CACHE.write_text(json.dumps(dict(at=state.time.time()-5, key="ok")))
    monkeypatch.setattr(state, "current_key", lambda: "ok")
    assert meter.monitored("tests", lambda: 1) == 1
    assert state.update()["tests"]["state"] == "checkLatestRun"
    monkeypatch.setattr(state, "current_key", Mock(side_effect=OSError("private message")))
    assert state.update()["tests"]["state"] == "unavailable"
