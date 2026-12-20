import tempfile
from pathlib import Path
import unittest
import sys
import json

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from evaluation_fetch import collect, REPO, persist
from evaluation_import import reconcile, digest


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
