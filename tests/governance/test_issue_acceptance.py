import hashlib
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from scripts.issue_acceptance import check_issue, check_pr

START = """## 受入契約
区分　行動
成果　着用して帰宅する
条件　装備なしで開始
観測　帰宅後の装備欄で確認
失敗　装備欄が空
継続　作業再開後も確認
## 受入条件
- [ ] 防具着用
"""
DONE = START.replace("[ ]", "[x]") + """## 受入照合
対象　#2
版　""" + "a" * 40 + """
残件　0
反証確認　装備の消失はなかった
継続結果　作業に復帰後も装着
|条件|環境|変更前|変更後|確認日|根拠|判定|
|---|---|---|---|---|---|---|
|防具着用|通常ワールド|空|鉄の靴を装着|2025-01-02|https://github.com/example/test/issues/2|合格|
"""


ISOLATED = DONE.replace("区分　行動", "区分　行動\n実証　隔離ワールド").replace(
    "|通常ワールド|", "|隔離ワールド|").replace("残件　0", """残件　0
単体試験　装備を外す反例を含む3件合格
隔離試験　Paperで装備なしから装着後の帰宅まで確認
通常観測　機会なし""")


class Gate(unittest.TestCase):
    def test_isolated_evidence_and_live_counterexamples(self):
        check_issue(2, ISOLATED, True)
        check_issue(2, ISOLATED.replace("機会なし", "別原因\n別因根拠　帰宅後の作物不足"), True)
        with self.assertRaises(ValueError):
            check_issue(2, DONE, True, legacy=False)
        live = ISOLATED.replace("隔離ワールド", "通常ワールド")
        with self.assertRaises(ValueError):
            check_issue(2, live, True)
        check_issue(2, live.replace("機会なし", "改善確認"), True)
        for wrong in ["単体試験", "隔離試験", "通常観測", "継続結果", "実証"]:
            with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                check_issue(2, ISOLATED.replace(wrong, "欠落"), True)
        for old, new in [("機会なし", "別原因"), ("機会なし", "同因再発"), ("機会なし", "原因不明"),
                         ("実証　隔離ワールド", "実証　通常ワールド"),
                         ("|隔離ワールド|", "|通常ワールド|"), ("|空|","|未観測|"),
                         ("装備を外す反例を含む3件合格", "未実施"), ("区分　行動","区分　運用")]:
            with self.subTest(new=new), self.assertRaises(ValueError):
                check_issue(2, ISOLATED.replace(old,new), True)

    def test_render_uses_contract_and_does_not_guess_the_environment(self):
        from scripts.evaluation_delivery import acceptance
        body = ISOLATED.split("## 受入照合")[0]
        proof = dict(revision="a"*40, counter="無断装備なし", continued="装着を維持",
                     unit="装備条件を検査", paper="Paper 26.3で再現後に回復", live="機会なし",
                     rows=[["空", "着用", "2025-01-03T09:00:00+09:00",
                            "https://github.com/example/test/pull/9"]])
        rendered, count = acceptance(2, body, proof)
        self.assertEqual(count, "1/1")
        self.assertIn("|防具着用|隔離ワールド|", rendered)
        self.assertNotIn("通常ワールド", rendered)
        with self.assertRaises(ValueError):
            acceptance(2, body.replace("実証　隔離ワールド", ""), proof)
        with self.assertRaises(ValueError):
            acceptance(2, body, dict(proof, live="同因再発"))

    def test_evidence_date_uses_the_utc_day(self):
        from scripts.evaluation_delivery import acceptance

        # The same observation is already on the next calendar day in Japan.
        stamp = "2026-12-29T00:24:20+09:00"
        proof = dict(revision="a"*40, counter="対象外の品も比較", continued="装着を維持",
                     unit="装備条件を検査", paper="Paperで再現", live="改善確認",
                     rows=[["空", "装着", stamp, "https://github.com/example/test/pull/9"]])
        with patch("scripts.evaluation_delivery.datetime", wraps=datetime) as clock:
            clock.now.return_value = datetime.fromisoformat(stamp).astimezone(timezone.utc)
            rendered, _ = acceptance(2, ISOLATED.split("## 受入照合")[0], proof)
        self.assertIn("|2026-12-28|", rendered)
        for utc, next_day_allowed in [("2026-12-28T15:24:20+00:00", False),
                           ("2026-12-28T23:59:59+00:00", False),
                           ("2026-12-29T00:00:00+00:00", True)]:
            with self.subTest(utc=utc), patch("scripts.issue_acceptance.datetime") as clock:
                instant = datetime.fromisoformat(utc)
                clock.now.side_effect = lambda tz=None: instant.astimezone(tz)
                check_issue(2, rendered, True)
                check_issue(2, DONE, True)
                next_day = rendered.replace("|2026-12-28|", "|2026-12-29|")
                if next_day_allowed:
                    check_issue(2, next_day, True)
                else:
                    with self.assertRaisesRegex(ValueError, "未来の確認日"):
                        check_issue(2, next_day, True)
                for bad in ("2026-12-30", "2026-02-29"):
                    with self.assertRaises(ValueError):
                        check_issue(2, rendered.replace("|2026-12-28|", "|" + bad + "|"), True)

    def test_contract(self):
        check_issue(2, START)
        check_issue(2, DONE, True)
        with self.assertRaises(ValueError):
            check_issue(2, START.replace("観測　", ""))
        for bad in [START, START.replace("[ ]", "[x]"), DONE.replace("通常ワールド", "隔離"),
                    DONE.replace("対象　#2", "対象　#3"), DONE.replace("残件　0", "残件　1"),
                    DONE.replace("鉄の靴を装着", "未確認"), DONE.replace("合格", "保留"),
                    DONE.replace("防具着用|", "修繕|"), DONE.replace("[x]", "[ ]")]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                check_issue(2, bad, True)

    def test_parent(self):
        parent = DONE.replace("行動", "親")
        for children in [[], [{"state": "open"}], [{"state": "closed", "state_reason": "not_planned"}]]:
            with self.assertRaises(ValueError):
                check_issue(2, parent, True, children)
        check_issue(2, parent, True, [{"state": "closed", "state_reason": "completed"}])

    def test_auto_close(self):
        check_pr(["Refs #2", "Fix exits"])
        for bad in ["Closes #2\nCloses #3", "fixed: org/name#20",
                    "RESOLVES https://github.com/example/test/issues/8"]:
            with self.assertRaises(ValueError):
                check_pr(["Refs #2", bad])


class Graph(unittest.TestCase):
    def setUp(self):
        from unittest.mock import patch
        import base64
        import json
        from scripts.issue_acceptance import verify_remote
        self.parent = {1: None, 2: 1, 3: 2, 4: None}
        self.items = {}
        self.check = lambda n: verify_remote("owner/repo", n, True)
        for n, p in self.parent.items():
            children = int(n in (1, 2))
            text = DONE.replace("#2", f"#{n}") + """
連続試行　同一日の運転で帰宅後に装着
中断後の再開　就寝後に収納確認を再開
総合試験入力　""" + "b"*64 + f"""
## 行動関係
責務　{'派生' if p else '目標'}
主親　{'#'+str(p) if p else '該当なし'}
発見元　{'#4' if p else '該当なし'}
直接阻害　{'#1 #2' if n == 3 else '該当なし'}
関連　該当なし
判定根拠　別の観測から発見
"""
            self.items[n] = dict(number=n, state="closed", state_reason="completed", body=text,
                url=f"https://api.github.com/repos/owner/repo/issues/{n}",
                sub_issues_summary={"total": children})
        def request(path):
            if "/contents/" in path:
                result = dict(inputs="b"*64, result=dict(status="pass", actions=["ordeal"],
                    cleanup={str(i): True for i in range(9)}, evidence={"ordeal": {"worn": 1, "rested": True}}))
                packed = json.dumps(result, sort_keys=True, separators=(",", ":"))
                result["checksum"] = hashlib.sha256(packed.encode()).hexdigest()
                if getattr(self, "tamper", False):
                    result["result"]["evidence"]["ordeal"]["worn"] = 2
                return {"content": base64.b64encode(json.dumps(result).encode())}
            if "/sub_issues?" in path:
                return [self.items[int(path.split("/")[4])+1]] if int(path.split("/")[4]) < 3 else []
            return self.items[int(path.split("/")[-1])]
        for name, fn in [("full_input", lambda rev: getattr(self, "inputs", "b"*64)), ("api", request), ("ancestry", lambda repo, n, board: self.parent[n])]:
            obj = patch("scripts.issue_acceptance."+name, side_effect=fn)
            obj.start()
            self.addCleanup(obj.stop)

    def test_parent_rejects_stale_proof_even_if_issue_matches_report(self):
        self.inputs = "d"*64
        with self.assertRaisesRegex(ValueError, "検証版の全体入力が不一致"):
            self.check(1)

    def test_altered_positive_observation_cannot_pass(self):
        self.tamper = True
        with self.assertRaisesRegex(ValueError, "総合試験記録の改変"):
            self.check(1)

    def test_multi_level_shared_discovery_and_reopen(self):
        self.check(1)
        self.items[3].update(state="open", state_reason=None)
        with self.assertRaises(ValueError):
            self.check(3)

    def test_missing_parent_or_wrong_goal(self):
        for parent in (None, 4, 3):
            self.parent[3] = parent
            with self.assertRaises(ValueError):
                self.check(1)

    def test_integrated_proof_and_individual_readback(self):
        before = self.items[2]["body"]
        for bad in [before.replace("総合試験入力", "局所"), before.replace("通常ワールド", "隔離"),
                    before.replace("中断後の再開", "対象外"), before.replace("発見元　#4","発見元　#4 #4"),
                    before.replace("b"*64, "f"*64)]:
            self.items[2]["body"] = bad
            with self.assertRaises(ValueError):
                self.check(1)

    def test_independent_follow_up_requires_a_reason_and_no_blocker(self):
        self.items[3].update(state="open", state_reason=None,
                             body=START + "## 行動関係" + self.items[3]["body"].split("## 行動関係")[1])
        def independent(n, child):
            self.items[n]["body"] = self.items[n]["body"].replace(
                "残件　0", f"残件　0\n独立追跡　#{child}\n分離理由　装備後の採取を別に評価")
        independent(2, 3)
        with self.assertRaises(ValueError):
            self.check(1)
        self.items[3]["body"] = self.items[3]["body"].replace("直接阻害　#1 #2", "直接阻害　#1")
        with self.assertRaises(ValueError):
            self.check(1)
        self.items[3]["body"] = self.items[3]["body"].replace("直接阻害　#1", "直接阻害　該当なし")
        self.items[2]["body"] = self.items[2]["body"].replace("総合試験入力", "単独行動")
        self.check(1)
        action = self.items[2]["body"]
        self.items[2]["body"] = action.replace("区分　行動", "区分　親")
        with self.assertRaises(ValueError):
            self.check(1)
        self.items[2]["body"] = action.replace("分離理由", "未記入")
        with self.assertRaises(ValueError):
            self.check(1)

    def test_full_page_of_siblings_shares_only_this_checks_verified_listing(self):
        from unittest.mock import patch
        from scripts.issue_acceptance import api

        self.items[1]["sub_issues_summary"]["total"] = 100
        siblings = []
        for n in range(10, 110):
            self.parent[n] = 1
            self.items[n] = dict(self.items[2], number=n,
                body=self.items[2]["body"].replace("#2", f"#{n}"),
                url=f"https://api.github.com/repos/owner/repo/issues/{n}",
                sub_issues_summary={"total": 0})
            siblings.append(self.items[n])

        pages = []
        def request(path):
            if "/sub_issues?" not in path:
                return api(path)
            if "/issues/1/" in path:
                pages.append(path)
                return siblings if path.endswith("page=1") else []
            return []

        with patch("scripts.issue_acceptance.api", side_effect=request):
            self.check(1)
            self.assertEqual(len(pages), 2)  # Full page plus end of list.
            self.items[109]["body"] = START
            with self.assertRaises(ValueError):
                self.check(1)
            self.assertEqual(len(pages), 4)
            siblings.pop()
            with self.assertRaisesRegex(ValueError, "子課題の件数不一致"):
                self.check(1)

    def test_missing_page_and_api_error(self):
        from unittest.mock import patch
        from scripts.issue_acceptance import child_list
        self.items[2]["sub_issues_summary"]["total"] = 2
        with self.assertRaises(ValueError):
            self.check(1)
        with patch("scripts.issue_acceptance.api", side_effect=[
                [{"number": i} for i in range(100)], [{"number": 100}]]):
            self.assertEqual(len(child_list("path", {"sub_issues_summary": {"total": 101}})),101)
        with patch("scripts.issue_acceptance.api", side_effect=OSError), self.assertRaises(OSError):
            self.check(2)
