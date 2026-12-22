"""Replay one private Codex stream. Emit counts only, never source text or IDs."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import json
from pathlib import Path
import re
from statistics import median
import subprocess
import sys

CATEGORIES = ("github", "observation", "verification", "source", "change", "poll")
TOKENS = ("input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens")
RANGES = re.compile(r"""sed -n ['"]([^'" ]+)['"] ([\w./-]+\.ts)""")


def instant(value):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError
    return stamp.astimezone(timezone.utc)


def elements(output):
    if isinstance(output, str):
        yield output
    elif isinstance(output, list):
        for element in output:
            if isinstance(element, dict) and isinstance(element.get("text"), str):
                yield element["text"]
    else:
        raise ValueError


def unwrap(text):
    try:
        value = json.loads(text)
    except ValueError:
        return text
    if isinstance(value, list) and len(value) > 1 and isinstance(value[1], str):
        return value[1]
    return text


class Reads:
    """Compare only with other calls, including when a call returns multiple elements."""

    def __init__(self):
        self.ranges = set()
        self.windows = {}
        self.lines = self.characters = self.overlap = self.truncated = 0

    def request(self, source):
        for match in RANGES.finditer(source):
            for start, end in re.findall(r"(\d+),(\d+)p", match[1]):
                if int(end) - int(start) <= 3000:
                    for index in range(int(start), int(end) + 1):
                        self.lines += 1
                        self.ranges.add((match[2], index))

    def observe(self, key, text):
        self.truncated += "truncated output" in text.lower()
        lines = text.splitlines()
        if len(lines) < 5:
            return
        self.characters += sum(map(len, lines))
        counted = 0
        for end in range(5, len(lines) + 1):
            block = tuple(lines[end - 5:end])
            if sum(map(len, block)) < 80:
                continue
            if self.windows.setdefault(block, key) != key:
                self.overlap += sum(map(len, lines[max(counted, end - 5):end]))
                counted = end

    def report(self):
        return dict(lines=self.lines, repeated_lines=self.lines - len(self.ranges),
                    characters=self.characters, repeated_characters=self.overlap,
                    truncated=self.truncated)


def usage_delta(samples):
    if len(samples) < 2:
        return None
    result = {k: samples[-1][1][k] - samples[0][1][k] for k in TOKENS}
    result["uncached"] = result["input_tokens"] - result["cached_input_tokens"]
    if min(result.values()) < 0 or result["reasoning_output_tokens"] > result["output_tokens"]:
        return None
    return result


def replay(stream, start, end, rules=None, monitor=None):
    if end <= start:
        raise ValueError
    if rules is not None and tuple(rules) != CATEGORIES:
        raise ValueError
    patterns = [(key, re.compile(pattern)) for key, pattern in (rules or {}).items()]
    detector = re.compile(r"""eval\(load\(['"]""" + re.escape(monitor) + r"""['"]\)\)\(""") if monitor else None
    calls, outputs, searches = set(), set(), set()
    reads, categories = Reads(), Counter()
    samples, observations = [], []
    balances = set()
    unlinked = compactions = response_chars = missing_usage = missing_balance = resets = 0
    streams = 0
    for line in stream:
        event = json.loads(line)
        if event["type"] == "session_meta":
            streams += 1
            if streams > 1:
                raise ValueError
        at = instant(event["timestamp"])
        if not start <= at < end:
            continue
        kind = event["type"]
        payload = event.get("payload") or {}
        name = payload.get("type")
        if kind == "compacted":
            compactions += 1
        elif kind == "event_msg" and name == "token_count":
            credits = (payload.get("rate_limits") or {}).get("credits") or {}
            if credits.get("balance") is None:
                missing_balance += 1
            else:
                balances.add(credits["balance"])
            total = (payload.get("info") or {}).get("total_token_usage") or {}
            if any(type(total.get(k)) is not int or total[k] < 0 for k in TOKENS):
                missing_usage += 1
                continue
            if samples and (at < samples[-1][0] or any(total[k] < samples[-1][1][k] for k in TOKENS)):
                resets += 1
            samples.append((at, total))
        elif kind == "response_item" and name in ("custom_tool_call", "function_call"):
            key = payload["call_id"]
            if not key or key in calls:
                raise ValueError
            calls.add(key)
            source = payload.get("input") or payload.get("arguments") or ""
            action = source + " " + payload.get("name", "")
            if patterns:
                categories[next((k for k, pattern in patterns if pattern.search(action)), "misc")] += 1
            if name == "custom_tool_call":
                if detector and detector.search(source):
                    observations.append(at)
                if "sed -n" in source or "rg " in source:
                    searches.add(key)
                    reads.request(source)
        elif kind == "response_item" and name in ("custom_tool_call_output", "function_call_output"):
            key = payload.get("call_id")
            if key:
                outputs.add(key)
            else:
                unlinked += 1
            for text in elements(payload["output"]):
                response_chars += len(text)
                if key in searches:
                    reads.observe(key, unwrap(text))
    if not (samples or calls or outputs or missing_usage or compactions or unlinked):
        raise ValueError
    intervals = [(b-a).total_seconds() for a, b in zip(observations, observations[1:])]
    if intervals and min(intervals) < 0:
        raise ValueError
    return dict(protocol=1, start=start.isoformat(), end=end.isoformat(),
                calls=len(calls), response_chars=response_chars, compactions=compactions,
                calls_without_output=len(calls-outputs), outputs_without_call=len(outputs-calls) + unlinked,
                categories=dict(categories) if patterns else None, searches=len(searches),
                reads=reads.report(), monitor=None if not detector else dict(
                    calls=len(observations), intervals=len(intervals),
                    median_seconds=median(intervals) if intervals else None,
                    under_30=sum(x < 30 for x in intervals), under_15=sum(x < 15 for x in intervals)),
                samples=len(samples), missing_usage=missing_usage, resets=resets,
                first=samples[0][0].isoformat() if samples else None,
                last=samples[-1][0].isoformat() if samples else None,
                tokens=None if resets or missing_usage else usage_delta(samples),
                balance_levels=len(balances), missing_balance=missing_balance, credits=None)


def decisions(stream, issue):
    rows = [json.loads(line) for line in stream]
    rows = [r for r in rows if r["issue"] == issue]
    if not rows:
        return None
    if len({r["at"] for r in rows}) != len(rows):
        raise ValueError
    for r in rows:
        if (type(r["passed"]) is not bool or type(r["integration"]) is not bool
                or type(r["elapsed_ms"]) is not int or r["elapsed_ms"] < 0
                or not isinstance(r["executed"], list) or not isinstance(r["reused"], list)
                or not r["revision"]):
            raise ValueError
    return dict(total=len(rows), full=sum("full" in r["executed"] for r in rows),
                partial=sum(bool(set(r["executed"]) - {"full"}) for r in rows),
                reuse=sum(bool(r["reused"]) for r in rows), passed=sum(r["passed"] for r in rows),
                failed=sum(not r["passed"] for r in rows), elapsed_ms=sum(r["elapsed_ms"] for r in rows),
                integration=sum(r["integration"] for r in rows), revisions=len({r["revision"] for r in rows}))


def history(base, head):
    if not all(re.fullmatch("[0-9a-f]{40}", rev) for rev in (base, head)):
        raise ValueError

    def git(*args):
        return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL).decode().splitlines()

    stats = git("diff", "--numstat", base + "..." + head)
    counts, files = Counter(), Counter()
    for commit in git("rev-list", "--no-merges", base + ".." + head):
        paths = git("diff-tree", "--no-commit-id", "--name-only", "-r", commit)
        files.update(paths)
        if any(p.startswith("src/") for p in paths):
            counts["product"] += 1
        elif "tests/e2e/behavior-result.json" in paths:
            counts["proof"] += 1
        else:
            counts["other"] += 1
    control = {}
    for name in ("provision", "room", "prospect", "outcomes"):
        path = "src/control/" + name + ".ts"
        control[name] = dict(lines=len(git("show", head + ":" + path)), commits=files[path])
    return dict(base=base, head=head, files=len(stats), commits=sum(counts.values()),
                added=sum(int(row.split("\t")[0]) for row in stats if not row.startswith("-")),
                deleted=sum(int(row.split("\t")[1]) for row in stats if not row.startswith("-")),
                classes=dict(counts), control=control)


class PrivateParser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "Invalid arguments. See --help.\n")


def main():
    parser = PrivateParser()
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--monitor")
    parser.add_argument("--rules", type=Path)
    parser.add_argument("--base")
    parser.add_argument("--head")
    parser.add_argument("--journal", type=Path)
    parser.add_argument("--issue", type=int)
    args = parser.parse_args()
    try:
        if bool(args.base) != bool(args.head) or bool(args.journal) != bool(args.issue):
            raise ValueError
        rules = json.loads(args.rules.read_text()) if args.rules else None
        result = replay(sys.stdin, instant(args.start), instant(args.end), rules, args.monitor)
        result["git"] = history(args.base, args.head) if args.base else None
        result["decisions"] = None
        if args.journal:
            with args.journal.open() as journal:
                result["decisions"] = decisions(journal, args.issue)
        print(json.dumps(result, sort_keys=True))
    except (ValueError, TypeError, KeyError, AttributeError, OSError, re.error,
            subprocess.SubprocessError, RecursionError, OverflowError):
        sys.exit("Cannot verify input. Check schema, time range and local sources.")


if __name__ == "__main__":
    main()
