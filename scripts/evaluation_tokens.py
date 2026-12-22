"""Reprice per-response usage on one fixed Standard API schedule. No network access."""
from collections import Counter
from decimal import Decimal
import hashlib
import json
import sys

if __package__:
    from .evaluation_codex import PrivateParser, instant
else:
    from evaluation_codex import PrivateParser, instant

# https://developers.openai.com/api/docs/pricing, Standard, 2026-12-23.
# Integer billionths of a dollar per token. Order matches KINDS, short then long.
VERSION = "standard-2026-12-23"
KINDS = ("input", "cached", "write_30m", "write_12h", "output")
RATES = {
    "gpt-6.3-astra": ((8000, 400, 10000, 20000, 40000), (16000, 800, 20000, 40000, 60000)),
    "gpt-6.2-sol": ((2000, 100, 2500, 5000, 10000), (4000, 200, 5000, 10000, 15000)),
    "gpt-6.1-terra": ((1000, 50, 1250, 2500, 5000), (2000, 100, 2500, 5000, 7500)),
    "gpt-6-luna": ((100, 10, 125, 250, 500), (200, 20, 250, 500, 750)),
}
FIELDS = ("input_tokens", "cached_input_tokens", "cache_write_input_tokens",
          "output_tokens", "reasoning_output_tokens")


def amounts(usage):
    values = [usage[k] for k in FIELDS]
    if any(type(x) is not int or x < 0 for x in values):
        raise ValueError
    total, cached, write, output, reasoning = values
    if total < cached+write or reasoning > output or usage["total_tokens"] != total+output:
        raise ValueError
    return values


def fingerprint(value):
    if not isinstance(value, str) or not value:
        raise ValueError
    return hashlib.sha256(value.encode()).hexdigest()


def extract(payload):
    """Local-only deduplication keys and numeric fields. Never export this record."""
    try:
        model = payload["model"]
        return dict(model=model if model in RATES else None,
                    source=fingerprint(payload["thread_id"]), key=fingerprint(payload["response_id"]),
                    usage=amounts(payload["usage"]), cumulative=amounts(payload["thread_token_usage"]))
    except (KeyError, ValueError, TypeError):
        return None


def usd(nanos):
    return format(Decimal(nanos).scaleb(-9), "f")


def price(records, retention=None):
    """Unknown cache retention blocks a price only when a write actually occurred."""
    if retention not in (None, "30m", "12h"):
        raise ValueError
    seen, previous, groups = {}, {}, {}
    duplicates = missing = unpriced = gaps = 0
    for record in records:
        if record is None:
            missing += 1
            continue
        key = record["key"]
        if key in seen:
            if seen[key] != record:
                raise ValueError
            duplicates += 1
            continue
        seen[key] = record
        model, source = record["model"], record["source"]
        values, after = record["usage"], record["cumulative"]
        before = previous.get(source)
        if any(c < n for c, n in zip(after, values)) or (
            before is not None and any(c-b != n for c, b, n in zip(after, before, values))
        ):
            gaps += 1
        previous[source] = after
        total, cached, written, output, reasoning = values
        long = total > 272000
        group = groups.setdefault((model or "unknown", long), Counter())
        group.update(responses=1, input=total-cached-written, cached=cached, output=output,
                     reasoning_in_output=reasoning)
        group["write_" + (retention or "unknown")] += written
        if not model or (written and not retention):
            unpriced += 1
    rows = []
    cost = 0
    for (model, long), group in sorted(groups.items()):
        prices = None
        if model in RATES and not group["write_unknown"]:
            amounts_by_type = {k: group[k]*rate for k, rate in zip(KINDS, RATES[model][long])}
            cost += sum(amounts_by_type.values())
            prices = {k: usd(n) for k, n in amounts_by_type.items()}
        rows.append(dict(model=model, context="long" if long else "short",
                         responses=group["responses"], reasoning_in_output=group["reasoning_in_output"],
                         tokens={k: group[k] for k in (*KINDS, "write_unknown")}, usd=prices))
    complete = seen and not (missing or unpriced or gaps or len(previous) != 1)
    return dict(schedule=VERSION, retention=retention, responses=len(seen), duplicates=duplicates,
                invalid=missing, gaps=gaps, unpriced=unpriced, sources=len(previous), groups=rows,
                equivalent_usd=usd(cost) if complete else None)


def replay(stream, start, end, retention=None):
    if start >= end:
        raise ValueError

    def selected():
        for line in stream:
            item = json.loads(line)
            if item["type"] == "token_usage_record" and start <= instant(item["timestamp"]) < end:
                yield extract(item.get("payload"))
    return price(selected(), retention)


def main():
    parser = PrivateParser()
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--retention", choices=["30m", "12h"])
    args = parser.parse_args()
    try:
        result = replay(sys.stdin, instant(args.start), instant(args.end), args.retention)
        print(json.dumps(result, sort_keys=True))
    except (KeyError, ValueError, TypeError, OSError, RecursionError, OverflowError):
        sys.exit("Unable to reconcile response usage. Check input and bounds.")


if __name__ == "__main__":
    main()
