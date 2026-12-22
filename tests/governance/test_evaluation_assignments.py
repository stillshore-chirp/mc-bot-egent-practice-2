from io import BytesIO
import json

import pytest

from scripts.evaluation_assignments import report, review, outcomes
from scripts.evaluation_tokens import extract, price


def run(model="gpt-6.3-astra", effort="high", *, start=True, mismatch=False, replay=False):
    stream = BytesIO()

    def write(kind, **payload):
        stream.write(json.dumps(dict(type=kind, payload=payload)).encode()+b"\n")

    if start:
        write("event_msg", type="task_started", turn_id="private-turn")
    write("turn_context", turn_id="private-turn", model="different" if mismatch else model, effort=effort)
    indices, receipts = [], []
    for i in range(2):
        amount = dict(input_tokens=5, cached_input_tokens=3, cache_write_input_tokens=0,
                      output_tokens=1, reasoning_output_tokens=1, total_tokens=6)
        token = dict(thread_id="private-thread", turn_id="private-turn", model=model,
                     response_id="private-answer"+str(i), usage=amount,
                     thread_token_usage={k:v*(i+1) for k,v in amount.items()})
        indices.append([(stream.tell(), extract(token))])
        receipts.append(extract(token))
        write("token_usage_record", **token)
    checks = [dict(operation="tests", outcome=value, issue=12) for value in ("failed","passed")]
    if replay:
        receipts.append(receipts[-1])
    rows = report(stream, [(0,12),(1,12)], indices, checks, price(receipts), None)
    assert "private" not in json.dumps(rows)
    return rows[0]


def test_effort_and_cost_include_the_failed_attempt_and_split_periods():
    data = run()
    assert data["retries"] == data["failures"] == 1
    assert data["intervals"] == 2
    assert data["equivalent_usd"] == "0.000114400"
    assert data["latest"] == {"tests":"passed"}
    assert [a["effort"] for a in data["assignments"]] == ["high","high"]
    assert outcomes([dict(operation="tests", outcome="failed"),
                     dict(operation="submission", outcome="passed")])["retries"] == 0


@pytest.mark.parametrize("options", [dict(start=False),dict(effort=None),dict(mismatch=True),
                                     dict(model="unpriced"),dict(replay=True)])
def test_missing_execution_evidence_is_not_a_saving(options):
    assert run(**options)["equivalent_usd"] is None


def test_manual_acceptance_and_cost_do_not_override_regression_or_more_retries():
    a = run()
    b = dict(run("gpt-6-luna","max"),issue=13)
    args = dict(baseline=12,candidate=13,task="verification",matched=True,accepted=True,regression=False)
    assert review([a,b],args)["decision"] == "review"
    assert review([a,dict(a,issue=13)],args)["decision"] == "same_setting"
    assert review([a,b],dict(args,accepted=False))["decision"] == "unmatched"
    assert review([a,b],dict(args,matched=False))["decision"] == "unmatched"
    assert review([a,b],dict(args,regression=True))["decision"] == "restore"
    assert review([a,dict(b,retries=2)],args)["decision"] == "restore"
    assert review([a,dict(b,incomplete=1)],args)["decision"] == "unverified"
    assert review([a,dict(b,equivalent_usd="4")],args)["decision"] == "retain"
    with pytest.raises(ValueError):
        review([a,b],dict(args,accepted="yes"))
