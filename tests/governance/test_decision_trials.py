import json
import tempfile
import unittest
from pathlib import Path

from scripts.decision_trials import main, metrics, read_trial


class DecisionTrials(unittest.TestCase):
    def setUp(self):
        self.d = dict(mode="C", scene="front", calls=1, logs=4, deaths=0,
                      losses=0, maxGap=100, elapsed=25000, steps=500, loopMax=10,
                      overlap=0, complete=True,
                      t=dict(present=300, received=310, notified=600, danger=610,
                             interrupt=620, move=630, away=1000, clear=4500,
                             reply=3000, complete=24500))
        self.record = dict(status="pass", actions=["decision"],
                           scope="isolated-local-minecraft-no-provider",
                           evidence=dict(providerCalls=0, decision=self.d),
                           cleanup={str(i): True for i in range(9)})

    def test_does_not_credit_late_motion_or_partial_inventory(self):
        self.assertEqual(metrics(self.d)["escaped"], 1)
        self.d["t"]["damaged"] = 900
        self.assertEqual(metrics(self.d)["escaped"], 0)
        self.assertEqual(metrics(self.d)["complete"], 1)
        self.d["logs"] = 3
        self.assertEqual(metrics(self.d)["complete"], 0)

    def test_unobserved_contact_and_control_are_distinct(self):
        del self.d["t"]["danger"]
        self.assertEqual(metrics(self.d)["missed"], 1)
        self.d["scene"] = "wall"
        self.assertEqual(metrics(self.d)["missed"], 0)
        self.assertEqual(metrics(self.d)["false_alarm"], 1)

    def test_one_clean_run_per_file(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "result.jsonl"
            line = json.dumps(self.record) + "\n"
            path.write_text(line)
            self.assertEqual(read_trial(path), self.d)
            with self.assertRaises(ValueError):
                main([path, path])
            path.write_text(line * 2)
            with self.assertRaises(ValueError):
                read_trial(path)
            self.record["cleanup"]["1"] = False
            path.write_text(json.dumps(self.record))
            with self.assertRaises(ValueError):
                read_trial(path)
