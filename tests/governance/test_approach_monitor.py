from collections import Counter
import json
import unittest
from unittest.mock import patch

from scripts.approach_monitor import tally, main


def decision(at, state, stage="selection"):
    return dict(at=at, op="move_to", stage=stage, reason="private", approach=dict(
        covered=2, unshielded=1, otherRisk=3, selectedCovered=state is not None, arrival=state))


class ApproachTest(unittest.TestCase):
    def test_preview_rechecks_and_pending_are_not_arrivals(self):
        counts, seen = Counter(), {}
        tally([decision(1, "pending", "preview"), decision(2, None)], seen, counts)
        tally([decision(3, "pending"), decision(2, None)], seen, counts)
        self.assertEqual(counts["confirmed"], 0)
        rows = [decision(4, "missed"), decision(3, "confirmed"), decision(2, None)]
        tally(rows, seen, counts)
        tally(rows, seen, counts)
        self.assertEqual(counts, dict(selections=3, covered=6, unshielded=3, otherRisk=9,
                                      coveredSelections=2, confirmed=1, missed=1))
        self.assertNotIn("private", json.dumps(counts))

    def test_invalid_selection_does_not_supply_evidence(self):
        for patch in (dict(selectedCovered=False), dict(covered=0), dict(unshielded=-1),
                      dict(arrival="other")):
            row = decision(3, "confirmed")
            row["approach"].update(patch)
            counts = Counter()
            with self.assertRaises(ValueError):
                tally([row], {}, counts)
            self.assertFalse(counts)

    @patch("sys.argv", ["monitor"])
    @patch("builtins.print")
    @patch("http.client.HTTPConnection")
    def test_stale_recorder_does_not_confirm_old_arrivals(self, http, output):
        response = http.return_value.getresponse.return_value
        response.status = 200
        for gap in (True, None, False):
            response.read.return_value = json.dumps(dict(
                gap=gap, sample=dict(status=dict(decisions=[decision(1, "confirmed")]))))
            self.assertEqual(main(), 0 if gap is False else 2)
            report = json.loads(output.call_args.args[0])
            self.assertEqual(report.get("gaps", 0), int(gap is not False))
            self.assertEqual(report.get("confirmed", 0), int(gap is False))
