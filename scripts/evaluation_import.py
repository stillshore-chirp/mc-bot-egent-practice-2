"""Offline reconciliation. A source change never silently rewrites reviewed data."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import os
from evaluation_fetch import ROOT, REPO, persist


def digest(refs):
    canonical = json.dumps(refs, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


def reconcile(folder, ledger):
    state = json.loads((folder / "progress.json").read_text())
    numbers = state["numbers"]
    if not state.get("done") or len(set(numbers)) != state["total"] or numbers != sorted(set(numbers)):
        raise ValueError("incomplete snapshot")
    indexed = {p["pr"]: p for p in ledger["pulls"]}
    if not set(indexed).issubset(numbers):
        raise ValueError("previous PR missing")
    changes = []
    for n in numbers:
        refs = json.loads((folder / f"refs-{n}.json").read_text())
        url = f"https://github.com/{REPO}/pull/{n}"
        if refs[0][0] != url:
            raise ValueError("PR mismatch")
        source_hash = digest(refs)
        old = indexed.get(n)
        if old and old["sourceHash"] == source_hash:
            if len(refs) != old["references"] or old["documents"] != [u for u, _ in refs if "/blob/" in u]:
                raise ValueError("source mismatch")
            continue
        changes.append(dict(pr=n, url=url, sourceHash=source_hash, references=len(refs),
                            documents=[u for u, _ in refs if "/blob/" in u],
                            decision="review", reason="要原典照合", records=[],
                            previousHash=old["sourceHash"] if old else None))
    return changes


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--snapshot", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    if (ROOT / "pending").exists() and args.snapshot is None:
        raise ValueError("unfinished download")
    folder = args.snapshot or ROOT / json.loads((ROOT / "latest.json").read_text())
    ledger = json.loads(Path("evaluation/history/ledger.json").read_text())
    changes = reconcile(folder, ledger)
    persist(ROOT / "changes.json", changes)
    print(f"verified {ledger['total']} baseline PRs; review required: {len(changes)}")
    if changes:
        print("PR numbers", [x["pr"] for x in changes])
        sys.exit(2)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Import incomplete. Check the local snapshot.", type(error).__name__, file=sys.stderr)
        sys.exit(1)
