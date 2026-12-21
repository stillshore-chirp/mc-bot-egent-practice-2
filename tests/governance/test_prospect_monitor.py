import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from scripts import prospect_monitor as m


def dest(n):
    return dict(x=12345+n, y=67, z=-4)


def walk(n, status="successful", gap=0, label=m.SURVEYS[0]):
    return dict(operation=dict(kind="move_to", position=dict(dest(n), z=-3.5), range=1.5),
                status=status, purpose="private " + label,
                bodyEvidence=dict(sameLife=True, before=dict(dimension="hidden"),
                                  after=dict(dimension="hidden", position=dest(n+gap))))


def fixture(path, visits, actions):
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE companion_room(id,payload)")
        db.execute("CREATE TABLE companion_journal(journal_id INTEGER PRIMARY KEY,kind,recorded_at,payload_json)")
        db.execute("INSERT INTO companion_room VALUES(1,?)",
                   (json.dumps({"prospect": [dest(i) for i in visits]}),))
        db.executemany("INSERT INTO companion_journal VALUES(?, 'outcome', 't', ?)",
                       [(i, json.dumps(v)) for i, v in enumerate(actions)])
    db.close()


class ProspectMonitorTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.a = Path(tmp.name) / "start #1.db"
        self.b = Path(tmp.name) / "current.db"
        self.anchor = walk(17)
        fixture(self.a, range(18), [self.anchor])

    def test_repeat_and_interruption(self):
        fixture(self.b, [*range(3, 18), 20, 20, 22],
                [self.anchor, walk(20, gap=1), walk(21, "failed"), walk(20, "interrupted"),
                 walk(20, label=m.SURVEYS[1]), walk(21, gap=2), walk(22), walk(0, label=m.HOME)])
        contents = self.b.read_bytes()
        report = m.compare(self.a, self.b)
        self.assertEqual(contents, self.b.read_bytes())
        self.assertEqual(report, dict(matched=True, arrivals=3, compared=3, distinct=2, saved=18,
                                      failed=1, interrupted=1, outsideRange=1, returns=1))

    def test_new_sector_counts_but_local_inspection_does_not(self):
        fixture(self.b, [*range(1, 18), 24],
                [self.anchor, walk(21, label="未確認の露頭で鉄の露出面を調査"),
                 walk(23, "failed", label=m.SURVEYS[2]),
                 walk(24, label="鉄と食料の探索を別の方面から再開")])
        self.assertEqual(m.compare(self.a, self.b), dict(matched=True, arrivals=1, compared=1,
                                                       distinct=1, saved=18, failed=1))

    def test_reordered(self):
        fixture(self.b, [*range(2, 18), 23, 22], [self.anchor, walk(22), walk(23)])
        self.assertFalse(m.compare(self.a, self.b)["matched"])

    def test_false_visit(self):
        fixture(self.b, [*range(1, 18), 23], [self.anchor, walk(23, "unverified")])
        self.assertFalse(m.compare(self.a, self.b)["matched"])

    def test_mismatched_history(self):
        fixture(self.b, range(18), [walk(16)])
        with self.assertRaises(ValueError):
            m.compare(self.a, self.b)

    def test_missing_or_unrelated_observation(self):
        for i, patch in enumerate((dict(position=None), dict(dimension="other"))):
            row = walk(18)
            row["bodyEvidence"]["after"].update(patch)
            path = self.b.with_suffix(f".{i}")
            fixture(path, range(18), [self.anchor, row])
            with self.assertRaises(ValueError):
                m.compare(self.a, path)

    def test_gallery_round_trip_needs_a_climb_and_continuous_evidence(self):
        for i, interruption in enumerate(([], [dict(operation=dict(kind="look"), bodyEvidence=dict(sameLife=False))],
                                         [walk(5, label=m.HOME)])):
            stop = walk(24, label=m.SURVEYS[1] + "・" + m.GALLERY)
            up = walk(15, label=m.CLIMB)
            home = walk(0, label=m.HOME)
            for row, height in ((up, 73), (home, 84)):
                row["operation"]["position"]["y"] = height
                row["bodyEvidence"]["after"]["position"]["y"] = height
            path = self.b.with_suffix(f".trip{i}")
            fixture(path, [*range(1, 18), 24], [self.anchor, stop, *interruption, up, home])
            report = m.compare(self.a, path)
            self.assertTrue(report["matched"])
            self.assertEqual(report["galleryArrivals"], 1)
            self.assertEqual(report.get("galleryAscents", 0), int(not interruption))
            self.assertEqual(report.get("galleryReturns", 0), int(not interruption))
            self.assertNotRegex(json.dumps(report), "12345|private|hidden")

    def test_stair_restarts_require_actual_moves_and_return_in_one_life(self):
        def leg(n, start, end, label):
            row = walk(n, label=label)
            row["operation"]["position"]["y"] = end
            row["bodyEvidence"]["before"]["position"] = dict(dest(n-1), y=start)
            row["bodyEvidence"]["after"]["position"]["y"] = end
            return row

        for direct in (False, True):
            first = leg(1, 67, 66, m.DIRECT if direct else m.SURVEYS[2])
            second = leg(2, 66, 64, m.STAIR)
            y = 59 if direct else 62
            third = leg(3, 64, y, m.STAIR)
            back = leg(4, y, 67, m.HOME)

            def counts(*rows):
                return m.approach_counts([(json.dumps(r),) for r in rows])

            result = counts(first, second, third, back)
            self.assertEqual(result, dict(directReturns=1, directDeepReturns=1)
                             if direct else dict(shallowDetours=1))
            self.assertFalse(counts(first, second, third))
            self.assertFalse(counts(first, second, dict(third, status="failed"), back))
            self.assertFalse(counts(first, second, {}, third, back))
            third["bodyEvidence"]["after"]["position"]["x"] += 5
            self.assertFalse(counts(first, second, third, back))
            third["bodyEvidence"]["after"]["position"]["x"] -= 5
            third["bodyEvidence"]["sameLife"] = False
            self.assertFalse(counts(first, second, third, back))
