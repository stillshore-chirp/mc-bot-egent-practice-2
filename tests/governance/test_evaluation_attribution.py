import json
from pathlib import Path
import subprocess
import sys
import unittest

from scripts.evaluation_attribution import instant, measure, TOKENS

START = "2026-01-01T00:00:00Z"
END = "2026-01-01T00:01:00Z"
MID = "2026-01-01T00:00:30Z"
DIRECT = dict(start=START, end=END, kind="direct", unit="credits", coverage="complete",
              same_scope=True, final=True, precision="0.01", amount="3.25", attributed=True)
BALANCE = dict(DIRECT, kind="balance", opening="10", closing="9.5", exclusive=True,
               refill=False, reset=False, expiry=False, interrupted=False)


def event(at, kind, **data):
    return json.dumps(dict(type="event_msg", timestamp=at, payload=dict(type=kind, **data)))


def sample(at, n, balance, reset=1800000000, used=20):
    return event(at, "token_count", info=dict(total_token_usage=dict.fromkeys(TOKENS, n)),
                 rate_limits=dict(limit_id="sample", credits=dict(balance=balance),
                                  primary=dict(window_minutes=10080, used_percent=used, resets_at=reset)))


ROWS = [sample(START, 1, "10"), sample(MID, 2, "9.5", used=21)]


def report(rows=ROWS, **kwargs):
    return measure(rows, instant(START), instant(END), **kwargs)


class Attribution(unittest.TestCase):
    def test_only_settled_direct_usage_can_survive_overlap(self):
        self.assertEqual(report(others=[ROWS], statements=[DIRECT])["credits"], "3.25")
        self.assertEqual(report(statements=[BALANCE])["credits"], "0.5")
        self.assertIsNone(report(others=[ROWS], statements=[BALANCE])["credits"])
        self.assertIsNone(report()["credits"])
        self.assertEqual(report()["intervals"][0]["weekly_points"], 1)
        self.assertIsNone(report([])["intervals"][0]["tokens"])
        self.assertEqual(report(statements=[dict(DIRECT, amount="0")])["credits"], "0")

    def test_unresolved_costs(self):
        for patch in [dict(unit="points"), dict(final=False), dict(coverage="partial"),
                      dict(same_scope=False), dict(attributed=False), dict(amount="0.01")]:
            with self.subTest(patch=patch):
                self.assertIsNone(report(statements=[dict(DIRECT, **patch)])["credits"])
        for patch in [dict(refill=True), dict(expiry=True), dict(reset=True),
                      dict(interrupted=True), dict(exclusive=False), dict(opening="15"),
                      dict(precision="0.5")]:
            with self.subTest(patch=patch):
                self.assertIsNone(report(statements=[dict(BALANCE, **patch)])["credits"])
        self.assertIsNone(report([ROWS[0], sample(MID, 2, "10")],
                                 statements=[dict(BALANCE, closing="10")])["credits"])
        with self.assertRaises(ValueError):
            report(statements=[DIRECT, DIRECT])
        with self.assertRaises(ValueError):
            report(statements=[dict(DIRECT, amount="NaN")])

    def test_discrepancy_vs_changed_window(self):
        result = report([ROWS[0], sample(MID, 2, "9.5", reset=1800000001)], statements=[BALANCE])
        self.assertEqual(result["reset_discrepancies"], 1)
        self.assertEqual(result["reasons"], {"uncertain_reset": 1})
        self.assertIsNone(result["intervals"][0]["weekly_points"])
        for point, reason in [(sample(MID, 2, "9.5", reset=1800000010), "window_mismatch"),
                              (sample(MID, 2, "9.5", used=0), "allowance_increase"),
                              (sample(MID, 2, "20"), "balance_increase"),
                              (sample(MID, 0, "9"), "counter_reset"),
                              (event(MID, "token_count"), "gap")]:
            result = report([ROWS[0], point])
            self.assertIn(reason, result["intervals"][1]["causes"])
            self.assertEqual(result["missing"], 2)
            with self.assertRaises(ValueError):
                report([ROWS[0], point], statements=[DIRECT])

    def test_retries_and_missing_statements(self):
        marks = [dict(at=MID, kind="retry"), dict(at=MID, kind="switch")]
        first = dict(DIRECT, end=MID)
        second = dict(DIRECT, start=MID)
        partial = report(marks=marks, statements=[first])
        self.assertIsNone(partial["credits"])
        self.assertEqual(partial["missing"], 1)
        self.assertEqual(partial["intervals"][1]["causes"], ["retry", "switch"])
        self.assertEqual(report(marks=marks, statements=[first, second])["credits"], "6.50")
        with self.assertRaises(ValueError):
            report(marks=marks, statements=[DIRECT])

    def test_task_events_and_input_privacy(self):
        events = [ROWS[0], event(MID, "turn_aborted"), ROWS[1], event(END, "task_started")]
        result = report(events, others=[[ROWS[1]]])
        self.assertEqual(result["intervals"][1]["causes"], ["abort"])
        self.assertEqual([s["other_usage"] for s in result["intervals"]], [False, True])
        with self.assertRaises(ValueError):
            report(ROWS[::-1])
        command = [sys.executable, str(Path(__file__).parents[2] / "scripts/evaluation_attribution.py"),
                   "--start", START, "--end", END]
        for data in ["private-sample", event(START, "task_started", text="private-sample")]:
            proc = subprocess.run(command, input=data, text=True, capture_output=True)
            self.assertNotIn("private-sample", proc.stdout+proc.stderr)
            self.assertEqual(proc.returncode, int(data == "private-sample"))
