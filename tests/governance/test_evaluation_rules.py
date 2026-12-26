from pathlib import Path
import shutil

import pytest

from scripts.evaluation_rules import authorities, guide, BEHAVIOR, TARGETS

ROOT = Path(__file__).resolve().parents[2]


def test_diagnostic_and_writer_changes_surface_their_instructions():
    for path in ("scripts/conversation_monitor.py", "src/player/store.ts", "src/control/room.ts"):
        selected = guide(ROOT, [path])
        assert not selected["broad"]
        assert {TARGETS["ユーザーやBot"], TARGETS["実環境"]} <= set(selected["authorities"])
    for path in ("scripts/question-monitor.ts", "src/control/question-health.ts"):
        assert TARGETS["実環境"] in guide(ROOT, [path])["authorities"]
    assert TARGETS["ユーザーやBot"] not in guide(ROOT, ["scripts/repair_monitor.py"])["authorities"]


def test_scope_grows_on_ambiguity_and_activity():
    entire = set(authorities(ROOT))
    for paths in ([], ["new.unknown"], ["AGENTS.md"], ["src/AGENTS.md"]):
        assert set(guide(ROOT, paths)["authorities"]) == entire
    report = guide(ROOT, ["src/control/provision.ts"])
    assert {BEHAVIOR, "docs/ai-player-e2e.md", TARGETS["実環境"]} <= set(report["authorities"])
    assert report["bytes"] < report["all_bytes"]
    doc = guide(ROOT, ["docs/testing.md"], ["conversation"])
    assert {TARGETS["ユーザーやBot"], TARGETS["実環境"], "docs/documentation-structure.md"} <= set(doc["authorities"])
    assert TARGETS["描画"] in guide(ROOT, ["package-lock.json"])["authorities"]
    assert guide(ROOT, ["evaluation/README.md"])["changed"] == ["evaluation/README.md"]
    assert "private.unknown" not in str(guide(ROOT, ["private.unknown"]))


@pytest.mark.parametrize("kind", ["duplicate", "conflict", "removed", "heading", "file", "behavior"])
def test_broken_route_never_shortens_the_required_set(tmp_path, kind):
    for path in authorities(ROOT):
        (tmp_path/path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT/path, tmp_path/path)
    source = tmp_path/"AGENTS.md"
    text = source.read_text()
    line = next(row for row in text.splitlines() if row.startswith("| 技術文書"))
    if kind == "duplicate":
        text += "\n"+line
    elif kind == "conflict":
        text = text.replace(line, line.replace(TARGETS["技術文書"], TARGETS["描画"]))
    elif kind == "removed":
        text = text.replace(line, "")
    elif kind == "heading":
        (tmp_path/"docs/documentation-structure.md").write_text("# changed")
    elif kind == "behavior":
        text = text.replace(BEHAVIOR, "")
    else:
        (tmp_path/TARGETS["描画"]).unlink()
    source.write_text(text)
    with pytest.raises(ValueError):
        guide(tmp_path, ["tests/unit/example.test.ts"])
