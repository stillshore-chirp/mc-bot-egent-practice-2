"""Offline reconciliation. A source change never silently rewrites reviewed data."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import subprocess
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


def apply_review(folder, ledger, changes, reviews):
    """Append approved facts only. Retain older rows so a correction is reversible."""
    by_pr = {row["pr"]: row for row in ledger["pulls"]}
    if len(reviews) != len(changes):
        raise ValueError("incomplete review")
    for reviewed, change in zip(reviews, changes):
        if any(reviewed.get(k) != change[k] for k in
               ("pr", "url", "references", "documents", "sourceHash", "previousHash")):
            raise ValueError("stale review")
        if reviewed["decision"] not in ("included", "excluded"):
            raise ValueError("missing decision")
        previous = by_pr.get(change["pr"], {})
        merged = {k: v for k, v in reviewed.items() if k != "previousHash"}
        merged["records"] = previous.get("records", []) + merged["records"]
        if previous:
            merged["priorSources"] = previous.get("priorSources", []) + [previous["sourceHash"]]
            prior_docs = previous.get("priorDocuments", []) + previous["documents"]
            archived = sorted(set(prior_docs) - set(change["documents"]))
            if archived:
                merged["priorDocuments"] = archived
        by_pr[merged["pr"]] = merged
    cutoff = max(by_pr)
    return {**ledger, "total": len(by_pr), "cutoff": cutoff,
            "end": json.loads((folder / f"{cutoff}.json").read_text())["createdAt"],
            "pulls": [by_pr[n] for n in sorted(by_pr)]}


def reviewed_bytes(candidate):
    # Large stdin pipes can return EAGAIN to synchronous reads on macOS.
    checked = subprocess.run(["node", "--import", "tsx", "--input-type=module", "-e",
        "import {currentRecords} from './scripts/evaluation-history.ts';"
        "import {format} from 'prettier';"
        "import {text} from 'node:stream/consumers';"
        "const {book}=currentRecords(JSON.parse(await text(process.stdin)));"
        "process.stdout.write(await format(JSON.stringify(book),{parser:'json'}))"],
        input=json.dumps(candidate).encode(), capture_output=True, check=True)
    if json.loads(checked.stdout) != candidate:
        raise ValueError("incomplete output")
    return checked.stdout


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--snapshot", type=Path)
    parser.add_argument("--reviewed", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    if (ROOT / "pending").exists() and args.snapshot is None:
        raise ValueError("unfinished download")
    folder = args.snapshot or ROOT / json.loads((ROOT / "latest.json").read_text())
    ledger = json.loads(Path("evaluation/history/ledger.json").read_text())
    changes = reconcile(folder, ledger)
    if args.reviewed and changes:
        candidate = apply_review(folder, ledger, changes, json.loads(args.reviewed.read_text()))
        if reconcile(folder, candidate):
            raise ValueError("partial update")
        # Validate before replacing. No raw GitHub output is copied to the tree.
        content = reviewed_bytes(candidate)
        dest = Path("evaluation/history/ledger.json")
        tmp = dest.with_suffix(".tmp")
        with tmp.open("xb") as f:
            f.write(content)
        tmp.replace(dest)
        print("updated", len(changes))
        return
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
