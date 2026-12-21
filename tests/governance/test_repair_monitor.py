import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from scripts import repair_monitor as m


def repair(x, item="smooth_stone"):
    return {"item": item, "dimension": "overworld", "position": {"x": x, "y": 60, "z": 1}}


def placement(r, dimension="overworld", status="successful", life=True):
    return {"status": status, "operation": dict(r, kind="place"),
            "bodyEvidence": {"before": {"dimension": "overworld"},
                             "after": {"dimension": dimension}, "sameLife": life}}


def fixture(path, repairs, records):
    db = sqlite3.connect(path)
    try:
        db.execute("CREATE TABLE companion_room(id,payload)")
        db.execute("CREATE TABLE companion_journal(journal_id INTEGER PRIMARY KEY,kind,recorded_at,payload_json)")
        db.execute("INSERT INTO companion_room VALUES(1,?)", (json.dumps({"repairs": repairs}),))
        db.executemany("INSERT INTO companion_journal VALUES(?, 'outcome', 't', ?)",
                       [(i, json.dumps(v)) for i, v in enumerate(records)])
        db.commit()
    finally:
        db.close()


class ReconcileTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.a = Path(root.name) / "old #1.db"
        self.b = Path(root.name) / "new.db"

    def test_intersection_and_deduplication(self):
        past = placement(repair(1))
        a, b, c, d = repair(12345), repair(2), repair(3), repair(4, "private-material")
        fixture(self.a, [a, b, c, d, repair(1)], [past])
        fixture(self.b, [b, repair(5)], [past, placement(a), placement(a), placement(c), placement(d)])
        observed = []
        def tile(x, z, cut):
            observed.append(cut)
            name = {12345: "smooth_stone", 3: "dirt", 4: "private-material"}[x]
            return {"top": 63 + cut, "columns": [[x, 60, z, name]]}
        original = self.b.read_bytes()
        result = m.report(self.a, self.b, tile)
        self.assertEqual(result, {"before": 5, "current": 2, "pending": 1, "added": 1,
                                  "removed": 4, "matchedMaterials": {"smooth_stone": 1, "other": 1},
                                  "removedResults": {"noPlacement": 1, "matched": 2, "different": 1}})
        self.assertEqual(observed.count(-3), 3)
        self.assertNotIn("12345", json.dumps(result))
        self.assertNotIn("private", json.dumps(result))
        self.assertEqual(original, self.b.read_bytes())

    def test_foreign_failed_and_interrupted(self):
        fixture(self.a, [repair(i) for i in range(4)], [{}])
        fixture(self.b, [], [{}, placement(repair(0), "the_nether"), placement(repair(1), life=False),
                            placement(repair(2), status="unverified"), placement(repair(3, "glass"))])
        result = m.report(self.a, self.b, lambda *_: self.fail("no matching placements"))
        self.assertEqual(result["removedResults"], {"noPlacement": 4})

    def test_unavailable_unloaded_and_moving_cut(self):
        fixture(self.a, [repair(1)], [{}])
        fixture(self.b, [], [{}, placement(repair(1))])
        def fail(*_):
            raise TimeoutError()
        for read in (fail, lambda *_: None, lambda *_: {"top": 60, "columns": []},
                     lambda *_: {"top": 59, "columns": [[1, 60, 1, "smooth_stone"]]}):
            result = m.report(self.a, self.b, read)
            self.assertEqual(result["removedResults"], {"unobserved": 1})

    def test_missing_or_divergent_boundary(self):
        fixture(self.a, [repair(1)], [{"id": 1}])
        fixture(self.b, [], [{"id": 2}, placement(repair(1))])
        with self.assertRaises(ValueError):
            m.report(self.a, self.b, lambda *_: self.fail("incomparable snapshots"))
        self.b.unlink()
        with self.assertRaises(sqlite3.Error):
            m.report(self.a, self.b)
        self.assertFalse(self.b.exists())

    def test_body_floors_fractional_placements_even_at_negative_coordinates(self):
        fixture(self.a, [repair(-2)], [{}])
        fixture(self.b, [], [{}, placement(repair(1.5)), placement(repair(-1.5))])
        result = m.report(self.a, self.b, lambda x, z, _: {
            "top": 60, "columns": [[x, 60, z, "smooth_stone"]]})
        self.assertEqual(result["removedResults"], {"matched": 1})
        with self.assertRaises(ValueError):
            m.cell(repair(1.5))
