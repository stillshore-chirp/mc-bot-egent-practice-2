import json
from pathlib import Path
import subprocess
import sys

import pytest

from scripts.evaluation_source import index, render, repository_file


def test_shift_insert_replace_delete_and_read_again():
    text = "one\ntwo\nthree\nfour\n"
    _, state, initial = render(text, {}, 2, 3)
    assert initial["sent"] == 2
    changed = "zero\none\ntwo\nthree\nfive\n"
    result, state, stats = render(changed, state)
    assert result.endswith("@@ 1 @@\nzero\none\n@@ 5 @@\nfive\n")
    assert (stats["known"], stats["sent"], stats["repeated"]) == (2, 3, 0)
    result, state, stats = render(changed, state, 1, 4)
    assert result == "unchanged\n" and stats["sent"] == 0
    result, state, stats = render(changed, state, full=True)
    assert result.endswith(changed) and stats["repeated"] == 5
    result, state, stats = render(changed.replace("one\n", ""), state)
    assert "delete old[2,3)" in result and stats["sent"] == 0
    result, state, stats = render("", state)
    assert "deleted" in result and stats["deleted"] == 4


def test_continuation_and_edits():
    text = "a\na\na\na\n"
    result, state, first = render(text, {}, limit=4)
    assert state["next"] == [3, 4, False] and "next 3..4" in result
    _, state, _ = render(text, state, 1, 1)
    with pytest.raises(ValueError):
        render("new\n"+text, state, resume=True)
    result, state, second = render(text, state, resume=True)
    assert result == "@@ 3 @@\na\na\n" and state["next"] is None
    assert first["baseline"]+second["baseline"] == 8
    _, state, _ = render(text, state, limit=2, full=True)
    result, state, stats = render(text, state, resume=True)
    assert result.endswith("a\na\na\n") and stats["repeated"] == 3
    with pytest.raises(ValueError):
        render(text, state, resume=True)
    result, _, _ = render("a\nnew\na\na\na\n", state)
    assert "new\n" in result


def test_index_syntax_only():
    functions, calls = index("def load():\n    return read()\nload()\n", ".py")
    assert functions == [["load", 1, 2]]
    assert calls == [["load", "read", 2], ["<module>", "load", 3]]


def test_no_external_paths_or_hidden_inputs(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    Path("scripts").mkdir()
    Path("local.py").write_text("private-sample")
    Path("scripts/read.py").symlink_to("../local.py")
    for name in ("../source.ts", "scripts/read.py", "local.py", "scripts/../local.py",
                 "scripts/.hidden.py", "data/input.ts", "scripts/private.env"):
        with pytest.raises(ValueError):
            repository_file(name)


def test_real_cli_keeps_hashes_only(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setenv("CODEX_THREAD_ID", "synthetic")
    Path("scripts").mkdir()
    path = Path("scripts/sample.py")
    path.write_text("def run():\n    return 'example-only'\nrun()\n")
    script = Path(__file__).resolve().parents[2] / "scripts/evaluation_source.py"

    def read(*args):
        return subprocess.check_output([sys.executable, str(script), *args], text=True)

    assert "run" in read(path, "--index")
    assert "<module>->run" in read(path, "--calls", "run")
    assert "example-only" in read(path, "--symbol", "run")
    assert read(path, "--symbol", "run") == "unchanged\n"
    assert "example-only" in read(path, "--full")
    stats = json.loads(read("--stats"))
    assert (stats["requested"], stats["sent"], stats["repeated"], stats["lookups"]) == (7, 5, 2, 2)
    db, = Path("data/evaluation/source-reads").glob("*.sqlite")
    assert b"example-only" not in db.read_bytes()
    monkeypatch.setenv("CODEX_THREAD_ID", "different")
    assert "example-only" in read(path)


def test_domain_reading_refuses_missing_calls_and_dispatch_from_selection():
    from scripts.evaluation_source import DECISIONS, decisions

    calls = [("run" if name in {"execute", "run", "recordResult"} else "evaluate", name, i)
             for i, (_, *names) in enumerate(DECISIONS, 1) for name in names]
    rows = decisions(calls).splitlines()
    assert len(rows) == 11
    assert "shortages@1" in rows[0] and "execute@11" in rows[-1]
    with pytest.raises(KeyError):
        decisions(calls[1:])
    for effect in ("execute", "run", "recordResult"):
        with pytest.raises(ValueError):
            decisions([*calls, ("evaluate", effect, 12)])
