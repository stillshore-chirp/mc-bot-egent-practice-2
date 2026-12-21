from collections import Counter
import json
import unittest

from scripts.approach_monitor import tally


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
