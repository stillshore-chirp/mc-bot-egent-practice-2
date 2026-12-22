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
