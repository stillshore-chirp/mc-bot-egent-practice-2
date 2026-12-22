import unittest
from datetime import datetime
from scripts.behavior_history import report, outcomes
from scripts.behavior_workflow import select


class History(unittest.TestCase):
    def test_half_open_flow_and_cohort(self):
        t = "2026-12-20T15:00:00Z"
        late = "2026-12-21T15:00:00Z"
        begin = datetime.fromisoformat("2026-12-21T00:00:00+09:00")
        end = datetime.fromisoformat(late)
        rows = [{"events":[["created","2026-12-19T06:00:00Z"],["closed",t],["reopened",t],["closed",t]]},
                {"events":[["created",t],["closed",late]]}]
        data = report(rows,begin,end)
        self.assertEqual((data["remaining"],data["carried_closed"],data["reopened"]),(1,1,1))
        self.assertEqual((data["closure_flow"],data["cohort_rate"]),(2,0))
        self.assertIsNone(report(rows[:1],begin,end)["cohort_rate"])
        with self.assertRaises(ValueError):
            report([{"events":[["reopened",t]]}],begin,end)

    def test_shared_and_untracked(self):
        rows=[dict(number=1),dict(number=2,parent=1),dict(number=3,parent=2,blocks=[1,2])]
        sample=dict(id="a",issues=[1,2,3],scope="local",passed=True,elapsed_ms=5)
        self.assertIsNone(outcomes(rows,[sample])["miss_rate"])
        data=outcomes(rows,[sample,sample,dict(sample,id="b",followup="unrelated"),
                            dict(sample,id="c",followup="missed")])
        self.assertEqual(data["miss_rate"],.5)
        self.assertEqual(data["measurements"]["elapsed_ms"],15)
        self.assertEqual(data["measurements"]["untracked"],1)
        self.assertEqual(data["measurements"]["missing_wait_ms"],3)
        self.assertEqual(data["families"][1]["depth"],2)
        self.assertEqual(data["families"][1]["blockers"],1)
        with self.assertRaises(ValueError):
            outcomes(rows,[sample,dict(sample,elapsed_ms=8)])
        with self.assertRaises(ValueError):
            outcomes(rows[1:],[])

    def test_automatic_scope_preserves_competitors_and_full_integration(self):
        change={"required":["timber","kiln"]}
        self.assertEqual(select(change),["kiln","timber"])
        self.assertEqual(select(change,True),["full"])
        self.assertEqual(select({"required":["future"]}),["full"])
        self.assertEqual(select({"required":["full"]}),["full"])

    def test_required_owners_cannot_be_removed_or_substituted(self):
        from scripts.behavior_ci import check_owners
        checked=[]
        def validate(n):
            if n not in (1001,1002):
                raise ValueError("owner changed")
            checked.append(n)
        self.assertEqual(check_owners(["timber","kiln"],[1001,1002],validate),["kiln","timber"])
        self.assertEqual(sorted(checked),[1001,1002])
        for refs in ([],[1003],[1001,1003]):
            with self.assertRaises(ValueError):
                check_owners(["kiln"],refs,validate)

    def test_followup_at_period_boundary_does_not_leak_into_earlier_report(self):
        import tempfile
        import json
        from pathlib import Path
        from scripts.behavior_summary import summarize
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            begin="2026-12-20T00:00:00Z"
            end="2026-12-21T00:00:00Z"
            later="2026-12-22T00:00:00Z"
            (root/"behavior-events.json").write_text(json.dumps(dict(as_of=later,
                issues=[dict(number=1,kind="行動",events=[["created",begin]])])))
            trial=dict(at=begin,issue=1,required=["kiln"],executed=["kiln"],reused=[],
                       excluded=["timber"],passed=True,elapsed_ms=40)
            (root/"behavior-decisions.jsonl").write_text(json.dumps(trial))
            (root/"behavior-followup.jsonl").write_text(json.dumps(
                dict(id=begin,observed=end,outcome="missed")))
            first=summarize(root,datetime.fromisoformat(begin),datetime.fromisoformat(end))
            second=summarize(root,datetime.fromisoformat(begin),datetime.fromisoformat(later))
            self.assertEqual(first["untracked"],1)
            self.assertIsNone(first["miss_rate"])
            self.assertEqual(second["miss_rate"],1)
            self.assertEqual(second["tracked"],1)
