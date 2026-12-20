import tempfile
from pathlib import Path
import unittest
import sys
import json

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from evaluation_fetch import collect, REPO, persist, inline_comments, sources
from unittest.mock import patch
from evaluation_import import reconcile, digest, reviewed_bytes


class Recovery(unittest.TestCase):
    def test_frozen_restart_and_edited_body(self):
        def page(cursor):
            n = 5 if cursor else 2
            empty = dict(totalCount=0, nodes=[])
            return dict(totalCount=3 if cursor else 2,
                        pageInfo=dict(endCursor=str(n), hasNextPage=True),
                        nodes=[dict(number=n, url=f"https://github.com/{REPO}/pull/{n}",
                                    comments=empty, reviews=empty)])
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            with self.assertRaises(TimeoutError):
                collect(root, lambda c: (_ for _ in ()).throw(TimeoutError()) if c else page(c))
            self.assertEqual(collect(root, page)["numbers"], [2, 5])
            ledger = dict(pulls=[])
            for n in [2, 5]:
                refs = [[f"https://github.com/{REPO}/pull/{n}", "median 3 ms"]]
                persist(root/f"refs-{n}.json", refs)
                ledger["pulls"].append(dict(pr=n, sourceHash=digest(refs), documents=[], references=1))
            self.assertEqual(reconcile(root, ledger), [])
            self.assertEqual(reconcile(root, ledger), [])
            refs[0][1] = "median 2 ms"
            persist(root/"refs-5.json", refs)
            change, = reconcile(root, ledger)
            self.assertEqual(change["pr"], 5)
            self.assertEqual(change["previousHash"], ledger["pulls"][1]["sourceHash"])
            self.assertEqual(change["records"], [])
            state = json.loads((root/"progress.json").read_text())
            persist(root/"progress.json", {**state, "done": False})
            with self.assertRaises(ValueError):
                reconcile(root, ledger)

    def test_duplicate_or_short_page_is_not_complete(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ValueError):
                collect(Path(d), lambda _: dict(totalCount=2, nodes=[]))

    def test_paginated_line_reviews_are_scoped_cached_and_reconciled(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            pr = dict(url=f"https://github.com/{REPO}/pull/7", body="measured",
                      comments=dict(nodes=[]), reviews=dict(nodes=[]),
                      mergeCommit=None, headRefOid="a"*40)

            def comment(n, i):
                return dict(pull_request_url=f"https://api.github.com/repos/{REPO}/pulls/{n}",
                            html_url=f"https://github.com/{REPO}/pull/{n}#discussion_r{i}",
                            body=f"measurement correction {i}")
            pages = [[comment(7, 1), comment(8, 2)], [comment(7, 3)]]
            with patch("evaluation_fetch.cmd", return_value=json.dumps(pages)) as fetch:
                comments = inline_comments(folder, [7])
                self.assertEqual(inline_comments(folder, [7]), comments)
                self.assertEqual(fetch.call_count, 1)
            self.assertEqual(list(comments), ["7"])
            refs = sources(folder, pr, comments["7"])
            self.assertEqual(len(refs), 3)
            self.assertEqual(digest(refs), digest(sources(folder, pr, reversed(comments["7"]))))
            self.assertNotEqual(digest(refs), digest(sources(folder, pr)))


    @unittest.skipUnless(Path("node_modules/tsx").exists(), "requires product dependencies")
    def test_full_ledger_survives_validation_pipe(self):
        ledger = json.loads(Path("evaluation/history/ledger.json").read_text())
        data = reviewed_bytes(ledger)
        self.assertGreater(len(data), 65536)
        self.assertEqual(json.loads(data), ledger)
