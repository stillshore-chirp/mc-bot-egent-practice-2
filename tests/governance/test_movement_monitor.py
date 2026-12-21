import contextlib
import datetime as dt
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from scripts import movement_monitor as m


class MovementMonitorTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "fixture #1.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript("""
        CREATE TABLE companion_journal(journal_id INTEGER PRIMARY KEY, kind, recorded_at, payload_json);
        CREATE TABLE companion_runtime_state(singleton_id, payload_json);
        """)
        self.start = m.instant("2026-01-01T00:00:00Z")
        self.end = self.start + dt.timedelta(minutes=1)
        self.state = {"coverageFrom": m.iso(self.start), "evictedThrough": None}
        self.db.execute("INSERT INTO companion_runtime_state VALUES(1,?)",
                        (json.dumps({"outcomeRetention": self.state}),))
        self.db.commit()

    def add(self, status, dim="fixture-private", life=True, t=2, delta=4, kind="outcome",
            height=38, departure=None):
        dest = dict(x=12345, y=height, z=42)
        body = {"operation": {"kind": "move_to", "position": dest}, "status": status,
                "purpose": "test-only-private",
                "bodyEvidence": {"sameLife": life, "before": {"dimension": dim, "position": dict(dest, y=departure)},
                                 "after": {"dimension": dim, "position": dict(dest, y=height+delta)}}}
        self.db.execute("INSERT INTO companion_journal(kind,recorded_at,payload_json) VALUES(?,?,?)",
                        (kind, m.iso(self.start+dt.timedelta(seconds=t)), json.dumps(body)))
        self.db.commit()

    def test_timber_observations_do_not_infer_a_dry_route_from_success(self):
        for status, wet, life in [("successful", True, True), ("failed", True, True),
                                  ("successful", False, True), ("successful", None, True),
                                  ("successful", True, False)]:
            self.add(status, life=life)
            row = self.db.execute("SELECT max(journal_id) FROM companion_journal").fetchone()[0]
            raw = self.db.execute("SELECT payload_json FROM companion_journal WHERE journal_id=?", (row,)).fetchone()
            event = json.loads(raw[0])
            event["purpose"] = "原木の調達・test-only-private"
            event["bodyEvidence"]["after"]["inWater"] = wet
            self.db.execute("UPDATE companion_journal SET payload_json=? WHERE journal_id=?", (json.dumps(event), row))
            self.db.commit()
        self.add("successful")
        report = m.sample(self.path, self.start, self.end)
        self.assertEqual(report["timber"], {"legs": 5, "observed": 3, "wetEnd": 2,
                                            "wetSuccess": 1, "missing": 2})
        self.assertNotIn("test-only-private", json.dumps(report))

    def test_mixed_runs(self):
        self.add("failed", t=0)
        self.add("successful")
        self.add("interrupted")
        self.add("failed", life=False)
        self.add("unverified")
        self.add("failed", "different")
        self.add("failed", kind="message")
        self.add("failed", t=60)
        original = self.path.read_bytes()
        r = m.sample(self.path, self.start, self.end)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual((r["coverage"], r["targets"], r["outcomes"]), ("retained", 2, 6))
        self.assertEqual(r["unmeasuredMisses"], 1)
        g, = r["repeated"]
        self.assertEqual((g["misses"], g["relapses"], g["missesSinceSuccess"]), (3, 1, 2))
        self.assertEqual((g["above"], g["measured"], g["verticalMedian"]), (2, 2, 4))
        self.assertNotRegex(json.dumps(r), "private|12345")

    def test_departure_height_bins_only_for_measured_overheads(self):
        for height in (-3.01, -3, -2, -0.1, 0, None):
            self.add("failed", height=-2, departure=height)
        self.add("unverified", height=-2, departure=-2.2)
        self.add("successful", height=-2, departure=-2)
        self.add("cancelled", height=-2, departure=-2)
        self.add("failed", height=-2, departure=-2, life=False)
        self.add("failed", height=-2, departure=-2, delta=1)
        self.add("failed", "other", height=-2, departure=-2)
        r = m.sample(self.path, self.start, self.end)
        g, = r["repeated"]
        c = r["byCategory"]["other_move"]
        self.assertEqual([g[k] for k in m.DEPARTURE], [4, 2, 1])
        self.assertEqual([c[k] for k in m.DEPARTURE], [5, 2, 1])
        for row in (c, g):
            self.assertEqual(sum(row[k] for k in m.DEPARTURE), row["above"])
        self.assertNotRegex(json.dumps(r), "private|12345")

    def test_repeat_arrivals_are_not_misses(self):
        self.add("successful")
        self.add("successful")
        self.add("successful", "another")
        r = m.sample(self.path, self.start, self.end)
        self.assertEqual(r["byCategory"]["other_move"]["repeatArrivals"], 1)
        self.assertEqual(r["repeatCount"], 0)

    def test_coverage_and_bad_rows(self):
        self.add("unverified", life=None)
        self.db.execute("INSERT INTO companion_journal VALUES(2,'outcome',?,'{')", (m.iso(self.start),))
        self.db.commit()
        r = m.sample(self.path, self.start-dt.timedelta(seconds=1), self.end, 1)
        self.assertEqual((r["coverage"], r["invalid"]), ("partial", 1))
        self.assertIsNone(r["repeated"][0]["verticalMedian"])
        with self.assertRaises(sqlite3.Error):
            m.sample(self.path.parent / "missing", self.start, self.end)
        self.assertFalse((self.path.parent / "missing").exists())

    def test_only_changes_are_emitted(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), patch.object(m, "sample", side_effect=[
            {"moves": {}}, {"moves": {}}, {"moves": {"failed": 1}}, KeyboardInterrupt,
        ]), patch.object(m.time, "sleep"), self.assertRaises(KeyboardInterrupt):
            m.monitor(self.path, 60, None, 2, 15)
        self.assertEqual(len(output.getvalue().splitlines()), 2)

    def test_lip_revisits_only_before_expiry_or_a_success_on_another_face(self):
        lip = dict(x=12345.5, y=64, z=-1.5)
        target = dict(x=12344, y=61, z=-2)
        def record(t, kind, status, pos, face=None, same=True, purpose="修繕箇所の脇に足場を確保"):
            b = {"position": lip, "dimension": "test-only-private"}
            result = {"operation": dict(kind=kind, position=pos, face=face), "status": status,
                      "purpose": purpose, "bodyEvidence": {"sameLife": same, "before": b, "after": b}}
            self.db.execute("INSERT INTO companion_journal(kind,recorded_at,payload_json) VALUES('outcome',?,?)",
                            (m.iso(self.start+dt.timedelta(seconds=t)), json.dumps(result)))
        record(0, "place", "unverified", target, "east")
        record(1, "move_to", "successful", lip)
        record(2, "move_to", "successful", lip, purpose="other")
        record(3, "move_to", "successful", dict(lip, y=63))
        record(60, "move_to", "successful", lip)
        record(61, "place", "failed", target, "east")
        record(62, "place", "successful", target, "west")
        record(63, "move_to", "successful", lip)
        record(64, "place", "failed", target, "north")
        record(65, "place", "failed", target, "east")
        record(66, "move_to", "successful", lip, same=False)
        record(67, "move_to", "successful", lip)
        record(68, "place", "failed", target, "east")
        record(69, "look", "successful", lip, same=False)
        record(70, "move_to", "successful", lip)
        self.db.commit()
        r = m.sample(self.path, self.start, self.end+dt.timedelta(seconds=20))
        self.assertEqual((r["failedFaces"], r["earlyLipArrivals"]), (4, 1))
        self.assertNotRegex(json.dumps(r), "private|12345")
