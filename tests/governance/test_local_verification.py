"""Cache only a complete, unchanged local success; never substitute it for CI."""
import json
from unittest.mock import patch

import pytest

from scripts import verification


def test_cache_identity_age_failure_and_gate(tmp_path, monkeypatch):
    monkeypatch.setattr(verification, "CACHE", tmp_path)
    monkeypatch.delenv("CI", raising=False)
    record = tmp_path / "tests.json"
    with patch.object(verification, "key", return_value="same") as key, \
            patch.object(verification.subprocess, "call", return_value=0) as call:
        assert verification.run([]) == 0
        assert verification.run([]) == 0
        assert call.call_count == 1
        with patch.object(verification, "prepare_evidence", return_value=1):
            assert verification.run(["--acceptance"]) == 1
            assert call.call_count == 1
        with patch.object(verification, "prepare_evidence", return_value=0):
            assert verification.run(["--acceptance"]) == 0
        monkeypatch.setenv("CI", "true")
        assert verification.run([]) == 0
        monkeypatch.delenv("CI")
        assert call.call_count == 3
        for stale in ("{", "null", json.dumps({"key":"same", "at":0}),
                      json.dumps({"key":"same", "at":1e20})):
            record.write_text(stale)
            assert verification.run([]) == 0
        assert call.call_count == 7
        key.return_value = "different"
        call.return_value = 1
        assert verification.run([]) == 1
        assert verification.run([]) == 1
        assert call.call_count == 9 and not record.exists()
        key.side_effect = ["before", "after"]
        call.return_value = 0
        with pytest.raises(SystemExit):
            verification.run([])
        assert not record.exists()


def test_configured_runtime_must_match_even_with_valid_committed_proof(monkeypatch):
    from subprocess import CompletedProcess
    monkeypatch.setenv("COMPANION_SMOKE_SERVER_JAR", "synthetic.jar")
    monkeypatch.delenv("BEHAVIOR_BASE", raising=False)
    valid = CompletedProcess([], 0, b'{"required":["full"]}')
    with patch.object(verification.subprocess, "run", side_effect=[valid, CompletedProcess([], 1)]), \
            patch.object(verification.subprocess, "call", return_value=0) as call:
        assert verification.prepare_evidence() == 0
        assert call.call_args.args[0][-1] == "--integration"
    monkeypatch.delenv("COMPANION_SMOKE_SERVER_JAR")
    with patch.object(verification.subprocess, "run", return_value=CompletedProcess([], 1)), \
            patch.object(verification.subprocess, "call") as call:
        assert verification.prepare_evidence() == 1
        call.assert_not_called()


def test_submission_never_starts_paper_or_reuses_cached_tests(tmp_path, monkeypatch):
    monkeypatch.setattr(verification, "CACHE", tmp_path)
    monkeypatch.setenv("COMPANION_SMOKE_SERVER_JAR", "synthetic.jar")
    monkeypatch.setenv("BEHAVIOR_BASE", "a" * 40)
    with patch.object(verification, "prepare_evidence") as prepare, \
            patch.object(verification.subprocess, "call", side_effect=[1, 0, 0, 0, 1]) as call:
        assert verification.run(["--submission"]) == 1
        assert verification.run(["--submission"]) == 0
        assert verification.run(["--submission"]) == 1
        prepare.assert_not_called()
        gate = ["node", "--import", "tsx", "scripts/behavior-gate.ts", "submission", "a" * 40]
        assert [c.args[0] for c in call.call_args_list] == [
            gate, gate, verification.NODE, gate, verification.NODE]


def test_explanation_can_change_but_execution_identity_cannot():
    plan = dict(reason="full or missing diff", tests=["one", "two"], full=True)
    digest = verification.plan_bytes(plan)
    assert verification.plan_bytes({**plan, "reason": "unknown"}) == digest
    for delta in (dict(tests=["two","one"]), dict(tests=["one"]), dict(full=False),
                  dict(inputs=["other"]), dict(extra=True)):
        assert verification.plan_bytes({**plan, **delta}) != digest


def test_waiter_rechecks_locked_result_and_retries_failure(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    import threading

    monkeypatch.setattr(verification, "CACHE", tmp_path)
    monkeypatch.delenv("CI", raising=False)
    entered, contended = threading.Event(), threading.Event()
    lock = verification.fcntl.flock

    def acquire(stream, flags):
        try:
            lock(stream, flags)
        except BlockingIOError:
            contended.set()
            raise

    def finish(_):
        entered.set()
        assert contended.wait(5)
        return 0

    first, waiter = {}, {}
    with patch.object(verification, "key", return_value="same"), \
            patch.object(verification.fcntl, "flock", side_effect=acquire), \
            patch.object(verification.subprocess, "call", side_effect=finish) as call, \
            ThreadPoolExecutor(max_workers=2) as pool:
        result = pool.submit(verification.run, [], first)
        assert entered.wait(5)
        other = pool.submit(verification.run, [], waiter)
        assert result.result(timeout=10) == other.result(timeout=10) == 0
        assert call.call_count == 1 and first["executed"] == 1
        assert waiter["waited"] == waiter["reused"] == 1
        assert not waiter["executed"]
        call.side_effect = [1, 0]
        assert verification.run(["--all"]) == 1
        retry = {}
        assert verification.run([], retry) == 0
        assert retry["cache"] == "retry" and retry["executed"] == 1


def test_interruption_is_not_a_pass_on_resume(tmp_path, monkeypatch):
    from scripts import evaluation_state

    monkeypatch.setattr(verification, "CACHE", tmp_path)
    monkeypatch.setattr(evaluation_state, "CACHE", tmp_path / "tests.json")
    monkeypatch.delenv("CI", raising=False)
    with patch.object(verification, "key", return_value="same"), \
            patch.object(verification.subprocess, "call", side_effect=[0, KeyboardInterrupt, 0]):
        assert verification.run([]) == 0
        with pytest.raises(KeyboardInterrupt):
            verification.run(["--all"])
        assert evaluation_state.test_status(verification.time.time(), False)["state"] == "incomplete"
        metrics = {}
        assert verification.run([], metrics) == 0
        assert metrics["cache"] == "retry" and metrics["executed"] == 1
        assert not (tmp_path / "tests.pending").exists()
