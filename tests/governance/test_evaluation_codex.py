import json
from pathlib import Path
import subprocess
import sys
import unittest

from scripts.evaluation_codex import CATEGORIES, TOKENS, decisions, history, instant, replay

START = instant("2026-01-01T09:00+09:00")
END = instant("2026-01-01T00:01Z")


def event(second, kind="response_item", **payload):
    return json.dumps(dict(timestamp=f"2026-01-01T00:{second//60:02}:{second%60:02}Z",
                           type=kind, payload=payload))


def sample(second, count):
    values = dict(zip(TOKENS, [count*3, count, count*2, count]))
    return event(second, "event_msg", type="token_count", info=dict(total_token_usage=values),
                 rate_limits=dict(credits=dict(balance="12.0")))


def request(key, second, source):
    return event(second, type="custom_tool_call", call_id=key, input=source)


def response(key, *texts):
    return event(20, type="custom_tool_call_output", call_id=key,
                 output=[dict(text=t) for t in texts])


class Replay(unittest.TestCase):
    def test_usage_and_window(self):
        events = [sample(0, 1), sample(5, 4), event(12, "compacted"), sample(60, 8)]
        result = replay(events, START, END)
        self.assertEqual(result["samples"], 2)
        self.assertEqual(result["tokens"], dict(input_tokens=9, cached_input_tokens=3,
                                                uncached=6, output_tokens=6, reasoning_output_tokens=3))
        self.assertEqual(result["compactions"], 1)
        self.assertIsNone(result["credits"])
        self.assertEqual(result["balance_levels"], 1)
        self.assertIsNone(result["monitor"])
        self.assertIsNone(result["categories"])

    def test_partial_or_reset_is_not_zero(self):
        with self.assertRaises(ValueError):
            replay([], START, END)
        with self.assertRaises(ValueError):
            replay([event(0, "session_meta")]*2, START, END)
        for events in [[sample(1, 1)], [sample(0, 3), sample(2, 1), sample(3, 8)],
                       [sample(0, 1), event(2, "event_msg", type="token_count"), sample(4, 5)]]:
            self.assertIsNone(replay(events, START, END)["tokens"])
        with self.assertRaises(ValueError):
            instant("2026-01-01")
        with self.assertRaises(ValueError):
            replay([], END, START)

    def test_overlap_counts_once_across_calls_only(self):
        text = "\n".join(str(i)*16 for i in range(6))
        wrapper = json.dumps([0, text])
        reads = [request("a", 0, "sed -n '3,5p;9,3010p' a.ts"),
                 response("a", wrapper, text), request("b", 21, "sed -n '4,6p' a.ts"),
                 response("b", text, "Truncated output"), response("c", text)]
        result = replay(reads, START, END)
        self.assertEqual(result["reads"], dict(lines=6, repeated_lines=2, characters=288,
                                               repeated_characters=96, truncated=1))
        self.assertEqual(result["outputs_without_call"], 1)
        self.assertEqual(result["response_chars"], len(wrapper)+3*len(text)+16)
        self.assertEqual(result, replay(reads, START, END))

    def test_short_matches_and_monitor_boundaries(self):
        source = """rg abc; eval(load("check"))()"""
        tiny = "\n".join(["x"]*5)
        events = [request(str(i), i, source) for i in (0, 15, 45)]
        events.extend([response("0", tiny), response("15", tiny),
                       event(46, type="function_call_output", output="missing"),
                       event(47, type="function_call", name="git", call_id="other", arguments="{}")])
        rules = dict.fromkeys(CATEGORIES, "rg")
        result = replay(events, START, END, rules, "check")
        self.assertEqual(result["reads"]["repeated_characters"], 0)
        self.assertEqual(result["monitor"], dict(calls=3, intervals=2, median_seconds=22.5,
                                                 under_15=0, under_30=1))
        self.assertEqual(result["categories"], dict(github=3, misc=1))
        self.assertEqual(result["calls_without_output"], 2)
        self.assertEqual(result["outputs_without_call"], 1)
        with self.assertRaises(ValueError):
            replay(events*2, START, END)

    def test_journal_scoped_separately(self):
        row = dict(issue=5, at="t", integration=True, executed=["full"], reused=[],
                   revision="v", elapsed_ms=123, passed=False)
        journal = [json.dumps(row), json.dumps(dict(row, issue=6)),
                   json.dumps(dict(row, at="u", integration=False, executed=["test"], reused=["walk"],
                                   passed=True))]
        self.assertEqual(decisions(journal, 5), dict(total=2, full=1, partial=1, reuse=1,
                                                    integration=1, passed=1, failed=1,
                                                    elapsed_ms=246, revisions=1))
        self.assertIsNone(decisions(journal, 7))
        with self.assertRaises(ValueError):
            decisions(journal*2, 5)
        with self.assertRaises(ValueError):
            history("--help", "x")

    def test_cli_no_input_echo(self):
        script = Path(__file__).parents[2] / "scripts/evaluation_codex.py"
        command = [sys.executable, str(script), "--start", START.isoformat(), "--end", END.isoformat()]
        for data in ["private-sample", request("x", 0, "private-sample")]:
            result = subprocess.run(command, input=data, text=True, capture_output=True)
            self.assertNotIn("private-sample", result.stdout+result.stderr)
            self.assertEqual(result.returncode, int(data == "private-sample"))
            if result.returncode:
                self.assertEqual(result.stdout, "")
