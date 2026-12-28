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
                                                 "decision_evidence", "iron_evidence", "inspect_censored_edges"])

    def test_fast_no_yield_window_still_requires_iron_evidence(self):
        from life_window import audit_window
        metrics = dict(missing=0, duplicates=0, timing_and_pickup_only=True,
                       leading_ms=0, trailing_ms=0, total={"move_to": 900, "craft": 1500})
        audit = dict(recorded=True, boots=1, hourly=[1]*4, decisions={}, iron_steps={})

        def check():
            return audit_window(0, 14400000, metrics, audit)["review_flags"]

        self.assertIn("iron_evidence", check())
        metrics["total"]["life_interruptions"] = 1
        self.assertIn("life_interruption", check())

    def test_only_matching_iron_actions_with_observed_stock_count(self):
        import json
        import sqlite3
        from contextlib import closing
        from life_window import crosscheck, audit_window
        actions = [
            ("collect_item", "鉄を取得", {"raw": 1}),
            ("window_transfer", "鉄を製錬", {"ingots": 5}),
            ("craft", "鉄防具を製作", {"armor": 1, "ingots": 1}),
            ("equip", "鉄防具を装着", {"worn": 1}),
            ("dig", "新しい岩面", {}),
        ]
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE life_decisions(seq,boot,at,missed,payload,report)")
            stock = dict(health=20, raw=0, ingots=4, armor=0, worn=0)
            ops = []
            for i, (kind, result, change) in enumerate(actions, 1):
                row = dict(version=1, stage="selection", op=kind, before=stock, checks=[])
                stock = {**stock, **change}
                outcome = dict(ended=i*1000+500, after=stock, result=result,
                               operations=[dict(id=i, kind=kind, status="successful")])
                db.execute("INSERT INTO life_decisions VALUES(?,1,?,0,?,?)",
                           (i, i*1000, json.dumps(row), json.dumps(outcome)))
                ops.append(event(i, i, i+.5, kind))

            def check():
                return crosscheck(db, 0, ops)

            metrics = measure(ops, 0)
            review = audit_window(0, 14400000, metrics, check())
            self.assertNotIn("iron_evidence", review["review_flags"])
            self.assertTrue(review["requires_world_review"])
            self.assertEqual(check()["iron_steps"]["resumed"], 1)
            self.assertNotIn("equipped", crosscheck(db, 0, ops[:3])["iron_steps"])
            self.assertNotIn("resumed", crosscheck(db, 0, [*ops, ops[1]])["iron_steps"])
            started = ops[1]["bodyEvidence"].pop("startedAt")
            self.assertNotIn("smelted", check()["iron_steps"])
            self.assertEqual(check()["results"]["鉄を製錬"], 1)
            ops[1]["bodyEvidence"]["startedAt"] = started
            db.execute("UPDATE life_decisions SET missed=1 WHERE seq=3")
            self.assertNotIn("crafted", check()["iron_steps"])
            db.execute("UPDATE life_decisions SET missed=0")
            db.execute("UPDATE life_decisions SET report=json_set(report,'$.after.worn',0) WHERE seq=5")
            self.assertNotIn("resumed", check()["iron_steps"])
            db.execute("UPDATE life_decisions SET report=json_set(report,'$.after.worn',1) WHERE seq=5")
            ops[1]["bodyEvidence"]["sameLife"] = False
            self.assertNotIn("smelted", check()["iron_steps"])
            ops[1]["bodyEvidence"]["sameLife"] = True
            interrupted = event(6, 2.6, 2.7)
            interrupted["bodyEvidence"]["sameLife"] = False
            split = crosscheck(db, 0, [*ops, interrupted])
            self.assertNotIn("resumed", split["iron_steps"])
            self.assertEqual(split["iron_observations"]["equipped"], 1)
            # A failed detour with verified continuity need not return a view.
            detour = event(6, 2.6, 2.7, "move_to", False)
            row = dict(version=1, stage="selection", op="move_to", before=stock, checks=[])
            outcome = dict(ended=2700, after=None, result="未到達",
                           operations=[dict(id=6, kind="move_to", status="failed")])
            db.execute("INSERT INTO life_decisions VALUES(6,1,2600,0,?,?)",
                       (json.dumps(row), json.dumps(outcome)))
            self.assertEqual(crosscheck(db, 0, [*ops, detour])["iron_steps"]["resumed"], 1)
            detour["bodyEvidence"]["sameLife"] = None
            self.assertNotIn("resumed", crosscheck(db, 0, [*ops, detour])["iron_steps"])
            db.execute("DELETE FROM life_decisions WHERE seq=6")
            db.execute("UPDATE life_decisions SET boot=2 WHERE seq>=4")
            self.assertNotIn("resumed", check()["iron_steps"])
            db.execute("UPDATE life_decisions SET boot=1")
            for mutation in ("after.raw", "after.health"):
                with self.subTest(mutation):
                    db.execute("UPDATE life_decisions SET report=json_set(report,?,0) WHERE seq=1",
                               ("$."+mutation,))
                    self.assertNotIn("acquired", check()["iron_steps"])
                    db.execute("UPDATE life_decisions SET report=json_set(report,'$.after.raw',1) WHERE seq=1")
            self.assertIn("iron_evidence", audit_window(0, 14400000, metrics, check())["review_flags"])
