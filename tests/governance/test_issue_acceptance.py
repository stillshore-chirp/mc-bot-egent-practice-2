import unittest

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


class Gate(unittest.TestCase):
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
