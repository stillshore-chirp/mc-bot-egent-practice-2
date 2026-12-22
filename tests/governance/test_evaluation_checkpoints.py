import json
from unittest.mock import Mock

import pytest

from scripts import evaluation_checkpoints as meter


@pytest.fixture
def history(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    monkeypatch.setenv("CODEX_THREAD_ID", "1"*32)
    monkeypatch.setattr(meter, "revision", lambda: "a"*40)
    history = tmp_path / "sessions/2026/01/01" / ("example-" + "1"*32 + ".jsonl")
    history.parent.mkdir(parents=True)
    history.write_text(sample(1) + "\n")
    meter.enable(7)
    return history


def sample(n):
    return json.dumps(dict(timestamp=f"2026-01-01T00:00:{n:02}Z", type="event_msg",
                           payload=dict(type="token_count", info=dict(total_token_usage=dict(
                               zip(meter.TOKENS, (n*5, n*3, n*2, n)))))))


def append(path, *lines):
    with path.open("a") as stream:
        for line in lines:
            stream.write(line+"\n")


def test_enrollment_continuation_and_private_fields(history):
    def item(kind, **kwargs):
        return json.dumps(dict(timestamp="2026-01-01T00:00:03Z", type="response_item",
                               payload=dict(type=kind, **kwargs)))

    append(history, sample(2), item("function_call", arguments="private-sample"),
           item("function_call_output", output=[dict(text="private-sample")]))
    meter.enable(7)
    with history.open("a") as stream:
        stream.write(sample(4)[:-1])
    assert meter.summary()["tokens"] is None
    append(history, "}")
    before = meter.summary()
    assert before == meter.summary()
    assert before["events"] == dict(token_count=2, call=1, response=1)
    assert before["tokens"]["uncached"] == 4
    assert before["tokens"]["output_tokens"] == 4
    assert before["response_chars"] == 14
    assert b"private-sample" not in (meter.directory()/"checkpoints.sqlite").read_bytes()
    with pytest.raises(ValueError):
        meter.enable(8)


def test_failed_gate_retry_and_interrupt(history):
    assert meter.monitored("tests", lambda: 1) == 1
    assert meter.monitored("tests", lambda: 0) == 0
    with pytest.raises(SystemExit):
        meter.monitored("submission", lambda: (_ for _ in ()).throw(SystemExit(2)))
    with pytest.raises(KeyboardInterrupt):
        meter.monitored("paper", lambda: (_ for _ in ()).throw(KeyboardInterrupt()), 9)
    meter.checkpoint("paper")
    entries = meter.summary()["checkpoints"]
    assert [e["outcome"] for e in entries] == ["failed", "passed", "failed", "interrupted", "incomplete"]
    assert [e["issue"] for e in entries] == [7, 7, 7, 9, 7]


def test_source_lost_or_replaced_never_replays_action(history, capsys):
    history.write_text("private-sample\n")
    action = Mock(side_effect=ValueError("example"))
    with pytest.raises(ValueError, match="example"):
        meter.monitored("tests", action)
    action.assert_called_once()
    assert capsys.readouterr().err == "Development measurement unavailable.\n"
    with pytest.raises(ValueError):
        meter.summary()


def test_error_at_finish_preserves_exit_code(history, capsys):
    def fail():
        history.unlink()
        return 8
    assert meter.monitored("tests", fail) == 8
    assert capsys.readouterr().err == "Development measurement incomplete.\n"


def test_no_cross_thread_ci_or_disabled_reads(history, monkeypatch):
    append(history, sample(3))
    monkeypatch.setenv("CI", "1")
    action = Mock(side_effect=OSError("original"))
    with pytest.raises(OSError, match="original"):
        meter.monitored("paper", action)
    action.assert_called_once()
    monkeypatch.delenv("CI")
    monkeypatch.setenv("CODEX_THREAD_ID", "2"*32)
    assert meter.monitored("paper", lambda: 1) == 1
    monkeypatch.setenv("CODEX_THREAD_ID", "1"*32)
    assert meter.summary()["checkpoints"] == []
    (meter.directory() / "disabled").touch()
    history.unlink()
    assert meter.monitored("tests", lambda: 0) == 0
    assert meter.summary()["events"] == {"token_count": 1}


def test_no_delta_across_reset_or_missing_sample(history):
    append(history, sample(5), sample(2), sample(7))
    assert meter.summary()["tokens"] is None


def test_switch_does_not_assign_tokens_across_issue_boundaries(history):
    append(history, sample(2), sample(3))
    meter.switch(8)
    meter.switch(8)
    append(history, sample(5), sample(8))
    assert meter.monitored("tests", lambda: 0) == 0
    result = meter.summary()
    assert [p["issue"] for p in result["periods"]] == [7, 8]
    assert [p["cumulative_delta"]["uncached"] for p in result["periods"]] == [2, 6]
    assert result["tokens"]["uncached"] == 12
    assert result["checkpoints"][0]["issue"] == 8


def test_per_response_cost_and_switch(history):
    def item(n):
        values = dict(input_tokens=1000, cached_input_tokens=600, output_tokens=50,
                      cache_write_input_tokens=0, reasoning_output_tokens=10, total_tokens=1050)
        return json.dumps(dict(type="token_usage_record", timestamp=f"2026-01-01T00:00:0{n}Z",
                               payload=dict(model="gpt-6.3-astra", usage=values, response_id=f"private-sample-{n}",
                                            thread_id="private-thread", thread_token_usage={
                                                k: v*n for k, v in values.items()})))
    append(history, item(1))
    meter.switch(8)
    append(history, item(2))
    data = meter.summary()
    assert data["api"]["equivalent_usd"] == "0.010880000"
    assert [p["api"]["equivalent_usd"] for p in data["periods"]] == ["0.005440000"]*2
    assert b"private-" not in (meter.directory()/"checkpoints.sqlite").read_bytes()
    append(history, item(4))
    assert meter.summary()["api"]["equivalent_usd"] is None


def test_disabled_gap_is_not_backfilled(history):
    append(history, sample(2))
    assert meter.summary()["events"]["token_count"] == 1
    (meter.directory() / "disabled").touch()
    append(history, sample(3))
    meter.enable(7)
    append(history, sample(4))
    result = meter.summary()
    assert [part["samples"] for part in result["periods"]] == [1, 1]
    assert result["events"]["token_count"] == 2
    assert result["pauses"] == 1 and result["tokens"] is None


def test_monitoring_retains_only_run_counts(history):
    counts = {}

    def monitor():
        counts.update(reads=4, quiet=2, notices=1, events={"arrival": 3})
        return 0

    assert meter.monitored("observation", monitor, metrics=counts) == 0
    assert meter.monitored("tests", lambda: 1) == 1
    before = meter.summary()
    assert before["checkpoints"][0]["metrics"] == counts
    assert "metrics" not in before["checkpoints"][1]
    assert meter.summary() == before
