from datetime import datetime, timezone
import unittest
from life_window import measure, stamp


def event(i, a, b, kind="look", ok=True):
    def time(t):
        return datetime.fromtimestamp(t, timezone.utc).isoformat()

    return dict(operationId=i, operation=dict(kind=kind), purpose="試掘" if kind == "dig" else "",
                status="successful" if ok else "failed",
                bodyEvidence=dict(startedAt=time(a), completedAt=time(b), sameLife=True))


class LifeWindow(unittest.TestCase):
    def test_union_censoring_and_duplicates(self):
        first = event(1, -30, 2)
        result = measure([first, first, event(2, 1, 3), event(3, 63, 64),
                          event(4, 3598, 3603), event(5, 3700, 7200)], 0, 2)
        self.assertEqual(result["duplicates"], 1)
        self.assertEqual(result["total"]["operations"], 4)
        self.assertEqual(result["hours"][0]["active_ms"], 6000)
        self.assertEqual(result["hours"][1]["active_ms"], 3503000)
        self.assertEqual(result["total"]["gaps"], 3)
        self.assertEqual(result["trailing_ms"], 0)

    def test_missing_or_look_only_cannot_pass(self):
        self.assertEqual(stamp("1970-01-01T09:00:00+09:00"), 0)
        with self.assertRaises(ValueError):
            stamp("1970-01-01T09:00:00")
        r = measure([{}, event(1, 0, 1), event(1, 0, 2)], 0)
        self.assertEqual(r["missing"], 2)
        self.assertFalse(measure([event(i, i, i+1) for i in range(1, 3600)], 0)["timing_and_pickup_only"])

    def test_only_immediate_pickup(self):
        rows = [event(1, 0, 1, "dig"), event(2, 2, 3, "collect_item", False),
                event(3, 4, 5, "collect_item"), event(4, 6, 7, "dig"),
                event(5, 8, 9, "collect_item")]
        r = measure(rows, 0)["total"]
        self.assertEqual((r["attempts"], r["picked"]), (2, 1))

    def test_exact_link_and_missing_history(self):
        import json
        import sqlite3
        from life_window import crosscheck

        from contextlib import closing

        with closing(sqlite3.connect(":memory:")) as db:
            self.assertFalse(crosscheck(db, 0, [])["recorded"])
            db.execute("CREATE TABLE life_decisions(seq,boot,at,missed,payload,report)")
            choice = json.dumps(dict(version=1, stage="selection", op="dig", checks=[]))
            for seq, action in enumerate(["dig", "dig", "sleep"]):
                outcome = json.dumps(dict(ended=2000, result="未確認", operations=[
                    dict(id=1, kind=action, status="successful")
                ]))
                db.execute("INSERT INTO life_decisions VALUES(?,?,?,?,?,?)",
                           (seq, 1, 1000, 0, choice, outcome))
            db.execute("INSERT INTO life_decisions VALUES(4,2,122000,1,?,NULL)", (choice,))
            result = crosscheck(db, 0, [event(1, 1, 2, "dig"), event(2, 1, 2, "dig")])
            self.assertEqual(result["linked"], 1)
            self.assertEqual(result["boots"], 2)
            self.assertEqual(result["decisions"]["duplicates"], 2)
            self.assertEqual(result["decisions"]["unconfirmed"], 1)
            self.assertEqual(result["decisions"]["missed"], 1)

    def test_only_count_verified_switch_once(self):
        import json
        import sqlite3
        from contextlib import closing
        from life_window import crosscheck

        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE life_decisions(seq,boot,at,missed,payload,report)")
            for seq, ident in enumerate([1, 2, 2, 3, 4]):
                choice = dict(version=1, stage="selection", op="move_to", checks=[])
                outcome = dict(ended=2000, result="初回到達", operations=[
                    dict(id=ident, kind="move_to", status="successful")
                ])
                if seq == 0:
                    choice["checks"].append(dict(area="方針転換"))
                else:
                    outcome["transition"] = "地下から地表へ"
                if seq == 3:
                    outcome["result"] = "未確認"
                db.execute("INSERT INTO life_decisions VALUES(?,?,?,?,?,?)",
                           (seq, 1, 1000, 0, json.dumps(choice), json.dumps(outcome)))
            results = crosscheck(db, 0, [event(i, 1, 2, "move_to") for i in (1, 2, 3)])
            self.assertEqual(results["decisions"]["旧方針転換記録"], 1)
            self.assertEqual(results["decisions"]["方針転換"], 1)

    def test_incomplete_window_is_not_accepted_by_fast_pickups(self):
        from life_window import audit_window
        rows = [event(2*i+1, 2*i, 2*i+1, "dig") for i in range(8)]
        rows.extend(event(2*i+2, 2*i+1, 2*i+2, "collect_item") for i in range(8))
        report = measure(rows, 0)
        self.assertTrue(report["timing_and_pickup_only"])
        audit = dict(recorded=True, boots=2, hourly=[1, 1, 0, 0], decisions={"missed": 2})
        result = audit_window(0, 16000, report, audit)
        self.assertTrue(result["requires_world_review"])
        self.assertEqual(result["review_flags"], ["observation_in_progress", "split_or_missing_window",
                                                 "decision_evidence", "inspect_censored_edges"])
