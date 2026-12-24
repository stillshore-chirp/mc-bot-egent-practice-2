from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json

import pytest

from scripts import evaluation_checkpoints as meter
from scripts import evaluation_outcomes as ledger
from scripts.evaluation_comparison import compare, QUALITY, TOKEN_FIELDS

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
REV = "b"*40
MODEL = "gpt-6.3-astra"
SAFE = dict.fromkeys(QUALITY, 0)


def row(issue, role, usd, pair=None):
    field = role in ("before", "after")
    return dict(issue=issue, role=role, pair=pair, criteria=REV, schedule="one",
                accepted=NOW.isoformat() if field else None, complete=True, quality=True,
                follow={"7": "clear", "30": "clear"}, metrics={**SAFE, "delay_ms": issue},
                assignments=[dict(model=MODEL, effort="high")], usd=str(usd),
                tokens={**dict.fromkeys(TOKEN_FIELDS, 0), "input": usd*100})


def sample(n=3):
    rows = [row(1, "setup", 8), row(2, "maintenance", 3)]
    for i in range(1, n+1):
        rows.extend([row(2*i+1, "before", 12+i, i), row(2*i+2, "after", 6, i)])
    return rows


def final(rows):
    return compare(rows, NOW+timedelta(days=31))


def test_unit_cost_distribution_and_recovery():
    rows = sample()
    result = final(rows)
    assert result["status"] == "supported"
    assert result["median"] == 8 and result["spread"] == [7, 9]
    assert result["saving_usd"] == 8 and result["saving_tokens"] == 800
    assert result["reduction"] == pytest.approx(8/14)
    assert result["net_usd"] == 13 and result["estimated_avoided_usd"] == 24
    assert result["break_even"] == 2 and result["comparison"]["delay_ms"]["after"] == 8
    assert result["comparison"]["missed"]["delta"] is None
    assert compare(rows, NOW)["status"] == "provisional"
    assert final(sample(2))["status"] == "provisional"
    rows[-1]["usd"] = "60"
    assert final(rows)["saving_usd"] == -10
    assert "no_reduction" in final(rows)["reasons"]


@pytest.mark.parametrize("change,reason", [
    (dict(complete=False), "open_work"), (dict(usd=None), "missing_cost"),
    (dict(criteria="c"*40), "unmatched"), (dict(schedule="two"), "different_rates"),
    (dict(assignments=[]), "different_settings"), (dict(quality=False), "quality_pending"),
    (dict(metrics={**SAFE, "safety": 1}), "regression"), (dict(follow={}), "review_due"),
    (dict(follow={"7": "recurred", "30": "clear"}), "recurrence"),
    (dict(accepted=None), "incomplete_pair"), (dict(role="unassigned"), "unassigned"),
])
def test_never_approve_without_comparable_evidence(change, reason):
    rows = sample()
    rows[-1].update(change)
    report = final(rows)
    assert report["status"] == "withheld" and reason in report["reasons"]


def test_no_acceptance_failed_work_and_duplicate():
    rows = sample(1)
    rows[-1]["accepted"] = None
    result = final(rows)
    assert result["groups"]["after"]["values"]["usd"] == 6
    assert result["saving_usd"] is None and result["net_usd"] is None
    rows.append(row(5, "after", 5, 1))
    assert final(rows)["groups"]["after"]["values"]["unit_usd"] == 11
    assert "lower_acceptance" in final(rows)["reasons"]
    with pytest.raises(ValueError):
        final(rows+[rows[0]])


def event(kind, **payload):
    return json.dumps(dict(timestamp=NOW.isoformat(), type=kind, payload=payload))+"\n"


def receipt(n, thread="1"*32):
    usage = dict(input_tokens=5, cached_input_tokens=3, cache_write_input_tokens=0,
                 output_tokens=1, reasoning_output_tokens=1, total_tokens=6)
    return event("token_usage_record", thread_id=thread, turn_id="hidden", model=MODEL,
                 response_id=thread+str(n), usage=usage,
                 thread_token_usage={k:v*n for k,v in usage.items()})


def enroll(tmp_path, monkeypatch, thread="1"*32):
    monkeypatch.setenv("CODEX_THREAD_ID", thread)
    path = tmp_path / "sessions/2026/01/01" / ("example-"+thread+".jsonl")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(event("event_msg", type="task_started", turn_id="hidden") +
                    event("turn_context", turn_id="hidden", model=MODEL, effort="high") +
                    receipt(1, thread))
    return path


@pytest.fixture
def log(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    monkeypatch.setattr(meter, "revision", lambda: REV)
    path = enroll(tmp_path, monkeypatch)
    ledger.update("register", [dict(issue=7, role="after", pair=1, criteria=REV),
                               dict(issue=8, role="setup"), dict(issue=9, role="setup")])
    meter.enable(7)
    with path.open("a") as f:
        f.write(receipt(2)+event("compacted")+event("response_item",
                type="function_call_output", output="hidden"))
    return path


def resume(log, first=5):
    meter.switch(8)
    with log.open("a") as f:
        f.write(receipt(3))
    meter.summary()
    (meter.directory()/"disabled").touch()
    with log.open("a") as f:
        f.write(receipt(4))
    meter.enable(8)
    with log.open("a") as f:
        f.write(receipt(first))
    meter.switch(9)


def test_entirely_foreign_receipts_cannot_be_priced(log):
    # The pre-enrollment prefix is protected by the cursor signature.
    log.write_text(log.read_text().replace(receipt(2), receipt(2, "2"*32)))
    data = meter.summary(assignments=True)
    assert not data["source_matches"]
    assert data["api"]["equivalent_usd"] is None
    assert data["assignments"][0]["equivalent_usd"] is None


def test_pause_preserves_only_independent_costs(log):
    resume(log)
    with log.open("a") as f:
        f.write(receipt(6))
    data = meter.summary(assignments=True)
    assert data["pauses"] == 1 and data["api"]["equivalent_usd"] is None
    assert data["api"]["responses"] == 4 and data["api"]["gaps"] == 1
    one = "0.000057200"
    assert [p["api"]["equivalent_usd"] for p in data["periods"]] == [one, None, None, one]
    before = ledger.update("refresh")
    assert before == ledger.update("refresh") == ledger.update("read")
    rows = before["issues"]
    assert [r["usd"] for r in rows] == [one, None, one]
    assert [r["tokens"]["cached"] for r in rows] == [3, 6, 3]
    assert rows[2]["assignments"][0]["equivalent_usd"] == one
    assert before["result"]["status"] == "withheld"
    # Revisiting the first issue also makes it span the pause.
    meter.switch(7)
    with log.open("a") as f:
        f.write(receipt(7))
    assert [r["usd"] for r in ledger.update("refresh")["issues"]] == [None, None, one]


@pytest.mark.parametrize("bad", ["gap", "duplicate", "foreign", "reset"])
def test_pause_does_not_authorize_bad_receipts(log, bad):
    resume(log, first=1 if bad == "reset" else 5)
    with log.open("a") as f:
        f.write({"gap":receipt(7), "duplicate":receipt(2),
                 "foreign":receipt(6, "2"*32), "reset":receipt(4)}[bad])
    data = meter.summary(assignments=True)
    assert data["api"]["equivalent_usd"] is None
    assert data["assignments"][-1]["equivalent_usd"] is None
    if bad == "foreign":
        with pytest.raises(ValueError):
            ledger.update("refresh")


def test_automatic_serialized_retry_and_earlier_cost(log):
    assert meter.monitored("tests", lambda: 1) == 1
    assert meter.monitored("tests", lambda: 0) == 0
    before = ledger.update("read")
    assert before == ledger.update("refresh")
    with ThreadPoolExecutor(3) as pool:
        assert list(pool.map(ledger.update, ["refresh"]*3)) == [before]*3
    job = before["issues"][0]
    assert job["retries"] == 1 and job["metrics"]["compactions"] == 1
    assert job["metrics"]["response_chars"] == 6 and "hidden" not in json.dumps(before)
    assert job["assignments"][0]["effort"] == "high"
    start = dict(issue=8, start=NOW.isoformat())
    ledger.update("earlier", start)
    merged = ledger.update("pool", dict(issue=9, included_in=8))
    assert ledger.update("earlier", start) == merged
    assert merged["issues"][1]["includes_prior"] == [9]
    assert merged["result"]["groups"]["setup"]["measured_usd"] == "0.000057200"
    assert len(ledger.update("history")) == 1
    with pytest.raises(ValueError):
        ledger.update("register", [dict(issue=7, role="setup")])
    with pytest.raises(ValueError):
        ledger.update("pool", dict(issue=7, included_in=8))
    assert merged == ledger.update("read")


def test_invalidate_after_new_activity_and_block_early_followup(log):
    meter.monitored("tests", lambda: 0)
    data = dict(issue=7, accepted=True, revision=REV, quality=True, metrics=SAFE)
    report = ledger.update("outcome", data)
    assert report["issues"][0]["accepted"] and report == ledger.update("outcome", data)
    with pytest.raises(ValueError):
        ledger.update("outcome", dict(data, metrics={}))
    evidence = dict(issue=7, day=7, recurred=True, revision=REV)
    with pytest.raises(ValueError):
        ledger.update("follow", evidence)
    with closing(ledger.connect()) as db, db:
        future = datetime.now(timezone.utc)+timedelta(days=8)
        ledger.follow(db, future, evidence)
        assert ledger.build(db, future)["result"]["follow"]["7"]["recurred"] == 1
    with log.open("a") as f:
        f.write(receipt(3))
    job = ledger.update("refresh")["issues"][0]
    assert job["stale"] and not job["accepted"] and not job["follow"]


def test_switch_missing_and_parallel_threads(log, tmp_path, monkeypatch):
    ledger.update("refresh")
    meter.switch(10)
    with log.open("a") as f:
        f.write(receipt(3))
    with pytest.raises(ValueError):
        ledger.update("register", [dict(issue=10, role="before", pair=1, criteria=REV)])
    assert "unassigned" in ledger.update("refresh")["result"]["reasons"]
    thread = "2"*32
    other = enroll(tmp_path, monkeypatch, thread)
    meter.enable(7)
    with other.open("a") as f:
        f.write(receipt(2, thread))
    job = ledger.update("refresh")["issues"][0]
    assert job["usd"] == "0.000114400" and len(job["periods"]) == 2
    with other.open("a") as f:
        f.write(receipt(4, thread))
    report = ledger.update("refresh")
    assert report["issues"][0]["usd"] is None
    with other.open("a") as f:
        f.write(receipt(5))
    with pytest.raises(ValueError):
        ledger.update("refresh")
    assert ledger.update("read") == report


def test_unknown_retention_and_verified_write_price(log):
    with log.open("a") as f:
        data = json.loads(receipt(3))
        for name in ("usage", "thread_token_usage"):
            data["payload"][name]["cache_write_input_tokens"] = 1
        f.write(json.dumps(data)+"\n")
    job = ledger.update("refresh")["issues"][0]
    assert job["usd"] is None and job["tokens"]["write_unknown"] == 1
    fixed = ledger.update("retention", "30m")
    assert fixed["issues"][0]["usd"] == "0.000116400"
    with pytest.raises(ValueError):
        ledger.update("retention", "12h")
    assert ledger.update("read") == fixed


def test_activity_precedes_first_usage_receipt(log):
    with log.open("a") as f:
        f.write(receipt(3))
    meter.summary()
    with closing(meter.connect(meter.directory())) as db, db:
        db.execute("UPDATE observations SET kind='call',value=NULL WHERE pos=(SELECT MIN(pos) FROM observations)")
    report = ledger.update("earlier", dict(issue=8, start=NOW.isoformat()))
    assert report["issues"][1]["usd"] == "0.000114400"
    assert report["issues"][0]["usd"] == "0.000057200"


def test_missing_receipt_on_initial_boundary(log):
    log.write_text(log.read_text().replace(receipt(2), receipt(3)))
    with pytest.raises(ValueError):
        ledger.update("earlier", dict(issue=8, start=NOW.isoformat()))


def test_reading_and_resume_counts_stop_at_issue_switch(log):
    meter.record_activity(read_lines=10, reread_lines=2, pending_reads=1)
    meter.record_activity(read_lines=5, reread_lines=1, pending_reads=0)
    meter.record_activity(resume_queries=1, github_reads=1, guide_bytes=1234)
    meter.monitored("delivery", lambda: 0, metrics=dict(reads=2, writes=1))
    meter.switch(8)
    meter.record_activity(read_lines=4, reread_lines=0)
    report = ledger.update("refresh")
    metrics = report["issues"][0]["metrics"]
    assert metrics["github_reads"] == 3 and metrics["github_writes"] == 1
    assert metrics["guide_bytes"] == 1234 and "rule_bytes" not in metrics
    assert report["issues"][1]["metrics"]["read_lines"] == 4
    assert report["result"]["comparison"]["reread_rate"]["after"] == 0.2


def test_exact_recovery_does_not_count_as_profit():
    rows = sample(1)
    for record, value in zip(rows, ["0.1", "0.2", "0.4", "0.1"], strict=True):
        record["usd"] = value
    report = final(rows)
    assert report["net_usd"] == 0 and report["break_even"] == 1
    assert "not_recovered" in report["reasons"]


def test_delivery_alone_does_not_establish_field_acceptance(log):
    data = dict(issue=7, accepted=True, revision=REV, quality=True, metrics=SAFE)
    meter.monitored("delivery", lambda: 0)
    with pytest.raises(ValueError):
        ledger.update("outcome", data)
    meter.monitored("tests", lambda: 1)
    with pytest.raises(ValueError):
        ledger.update("outcome", data)
    assert ledger.update("read")["result"]["groups"]["after"]["values"]["accepted"] == 0


def test_restart_on_different_issue_keeps_previous_acceptance(log):
    meter.monitored("tests", lambda: 0)
    data = dict(issue=7, accepted=True, revision=REV, quality=True, metrics=SAFE)
    previous = ledger.update("outcome", data)["issues"][0]
    assert previous["accepted"] and previous["usd"]
    (meter.directory() / "disabled").touch()
    with log.open("a") as f:
        f.write(receipt(3))
    meter.enable(8)
    with log.open("a") as f:
        f.write(receipt(4))
    result = meter.summary(assignments=True)
    assert result["pauses"] == 1 and result["api"]["equivalent_usd"] is None
    assert result["api"]["responses"] == 2
    rows = ledger.update("refresh")["issues"]
    assert rows[0] == previous
    assert rows[1]["usd"] == previous["usd"]
    assert ledger.update("refresh")["issues"] == rows
    meter.switch(7)
    with log.open("a") as f:
        f.write(receipt(5))
    changed = ledger.update("refresh")["issues"][0]
    assert changed["usd"] is None and changed["stale"] and changed["accepted"] is None


def test_legacy_and_explicit_restarts_without_token_gap(log):
    meter.summary()
    (meter.directory() / "disabled").touch()
    # An older meter only stored adjacent periods with equal issue numbers.
    with closing(meter.connect(meter.directory())) as db, db:
        db.execute("INSERT INTO periods(pos,issue) SELECT pos,issue FROM cursor")
    assert meter.summary()["pauses"] == 1
    meter.enable(8)
    with log.open("a") as f:
        f.write(receipt(3))
    result = meter.summary(assignments=True)
    assert result["pauses"] == 2 and result["api"]["gaps"] == 0
    assert result["api"]["equivalent_usd"] is None
    assert [r["equivalent_usd"] for r in result["assignments"]] == [None, "0.000057200"]
