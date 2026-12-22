import json
from decimal import Decimal

import pytest

from scripts.evaluation_tokens import extract, instant, price, replay

MODEL = "gpt-6.3-astra"


def record(key="a", model=MODEL, tokens=1000, cached=600, write=100, output=50,
           reasoning=10, thread="one", previous=None):
    values = dict(input_tokens=tokens, cached_input_tokens=cached, output_tokens=output,
                  cache_write_input_tokens=write, reasoning_output_tokens=reasoning,
                  total_tokens=tokens+output)
    total = {k: v+(previous or {}).get(k, 0) for k, v in values.items()}
    return dict(response_id=key, model=model, usage=values, thread_token_usage=total, thread_id=thread)


@pytest.mark.parametrize("model,expected", [
    (MODEL, "0.005640000"), ("gpt-6.2-sol", "0.001410000"),
    ("gpt-6.1-terra", "0.000705000"), ("gpt-6-luna", "0.000073500"),
])
def test_standard_rates_by_model(model, expected):
    result = price([extract(record(model=model))], "30m")
    assert result["equivalent_usd"] == expected
    row = result["groups"][0]
    assert row["tokens"]["input"] == 300
    assert row["tokens"]["output"] == 50
    assert row["reasoning_in_output"] == 10
    assert sum(map(Decimal, row["usd"].values())) == Decimal(expected)


def test_full_request_long_and_write_tier():
    short = record(tokens=272000)
    long = record("b", tokens=272001, cached=601, previous=short["usage"])
    result = price([extract(short), extract(long)], "12h")
    a, b = result["groups"]
    assert [a["context"], b["context"]] == ["short", "long"]
    assert Decimal(b["usd"]["input"]) == 2*Decimal(a["usd"]["input"])
    assert Decimal(b["usd"]["write_12h"]) == Decimal("0.004")
    assert Decimal(b["usd"]["output"]) == Decimal("0.003")
    assert Decimal(b["usd"]["cached"]) == Decimal("0.0004808")


def test_missing_and_duplicates_do_not_make_a_cheaper_total():
    first = record(write=0)
    other = record("b", "gpt-6-luna", write=0, previous=first["usage"])
    one, two = map(extract, (first, other))
    assert price([one, two, one])["duplicates"] == 1
    assert price([one, two, one])["equivalent_usd"] == price([one, two])["equivalent_usd"]
    assert len(price([one, two])["groups"]) == 2
    assert price([one, two])["equivalent_usd"] is not None
    with pytest.raises(ValueError):
        price([one, extract(record())])
    for cases in [[], [None], [extract(record())], [extract(record(model="unrecognized"))],
                  [one, extract(record("b", write=0))], [one, extract(record("b", thread="two", write=0))]]:
        assert price(cases)["equivalent_usd"] is None
    assert extract(record(tokens=100)) is None
    assert extract(record(reasoning=99)) is None


def test_half_open_window_and_no_raw_fields():
    events = [json.dumps(dict(type="token_usage_record", timestamp=f"2026-01-01T00:00:0{n}Z",
                              payload=record("private-sample"+str(n), write=0))) for n in range(3)]
    result = replay(events, instant("2026-01-01T09:00:01+09:00"), instant("2026-01-01T00:00:02Z"))
    assert result["responses"] == 1
    assert result["equivalent_usd"] == "0.005440000"
    assert "private-sample" not in json.dumps(result)
