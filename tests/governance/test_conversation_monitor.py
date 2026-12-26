import json
import shlex
import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path

import pytest

from scripts.conversation_monitor import inspect

ROOT = Path(__file__).resolve().parents[2]
SINCE = "2025-01-01T09:00:00+09:00"
UNTIL = "2025-01-01T00:00:01.000Z"


def run(path, start=SINCE, end=UNTIL):
    # Exercise the published example without evaluating shell input.
    skill = ROOT / ".agents/skills/companion-conversation-inspection/SKILL.md"
    cmd = shlex.split(skill.read_text().split("```sh\n")[1].split("\n```")[0])
    assert cmd[:2] == ["python3", "scripts/conversation_monitor.py"]
    args = {"$DB": str(path), "$SINCE": start, "$UNTIL": end}
    result = subprocess.run([*cmd[:2], *(args[k] for k in cmd[2:])],
                            cwd=ROOT, capture_output=True, text=True, timeout=5)
    for value in ("sample-marker", str(path), "Traceback"):
        assert value not in result.stdout + result.stderr
    return result


@pytest.fixture
def history(tmp_path):
    path = tmp_path / "db?#.sqlite"
    with closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE companion_room(id, payload)")
        db.execute("CREATE TABLE companion_journal(kind, role, recorded_at, content)")
        m = {"at": 1735689600000, "from": "owner", "text": "sample-marker"}
        data = [m, dict(m, channel="dashboard"), dict(m, **{"from": "system"}),
                dict(m, channel="game", at=m["at"] - 1),
                dict(m, channel="note", at=m["at"] + 1000)]
        db.execute("INSERT INTO companion_room VALUES(1, ?)", (json.dumps({"messages": data}),))
        db.execute("INSERT INTO companion_journal VALUES('outcome', NULL, ?, NULL)", (SINCE,))
        db.commit()
    return path


def test_dashboard_without_journal_messages_and_time_boundaries(history):
    before = history.read_bytes()
    result = run(history)
    assert result.returncode == 0
    body = json.loads(result.stdout)
    assert body["room"] == dict(status="ok", hasEarlier=True, hasLater=True, counts={
        "dashboard": {"owner": 1}, "unspecified": {"owner": 1, "system": 1}})
    assert body["journal"]["counts"] == {}
    assert inspect(history, SINCE, UNTIL, lambda text: "absent" in text)["room"]["counts"] == {}
    assert history.read_bytes() == before


@pytest.mark.parametrize("sql,bad", [
    ("DROP TABLE companion_journal", "journal"),
    ("UPDATE companion_room SET payload='sample-marker'", "room"),
    ("UPDATE companion_room SET payload='{}'", "room"),
    ("UPDATE companion_room SET payload=json_set(payload,'$.messages[0].channel','new')", "room"),
    ("INSERT INTO companion_journal VALUES('message','owner','invalid','sample-marker')", "journal"),
])
def test_partial_observation(history, sql, bad):
    with closing(sqlite3.connect(history)) as db:
        db.execute(sql)
        db.commit()
    result = run(history)
    assert result.returncode == 2
    body = json.loads(result.stdout)
    assert body.pop(bad) == {"status": "unavailable"}
    assert next(iter(body.values()))["status"] == "ok"


def test_no_creation_or_implicit_timezone(history, tmp_path):
    missing = tmp_path / "sample-marker"
    assert run(missing).returncode == 2 and not missing.exists()
    for start in (UNTIL, SINCE[:-6], SINCE[:-6] + "+00:60"):
        assert run(history, start).returncode == 2
