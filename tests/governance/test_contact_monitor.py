import json
import sqlite3

import pytest

from scripts.contact_monitor import read, summarize


@pytest.fixture
def archive(tmp_path):
    db = sqlite3.connect(tmp_path / "private #1.sqlite")
    db.executescript("""
        CREATE TABLE companion_memories(kind, created_at, metadata_json);
        CREATE TABLE life_decisions(seq, boot, at, missed, payload, report);
    """)
    yield db
    db.close()


def move(db, key="private", *, after=None, status="successful", same=True, contact=True):
    mob = {"species": "skeleton", "distance": 8}
    body = dict(startedAt="1970-01-01T00:00:00.100Z", completedAt="1970-01-01T00:00:00.200Z",
                before=dict(health=20, dimension="private", position=dict(x=1, y=2, z=3)), after=dict(health=18, dimension="private", position=dict(x=3, y=2, z=3)),
                sameLife=same, recoveryRequired=False)
    outcome = dict(operationId=key, status=status, operation=dict(kind="move_to"),
                   expectedOutcome="退避後の位置と敵との距離を再確認", bodyEvidence=body)
    row = dict(outcome=outcome)
    if contact:
        row["ranged"] = dict(before=mob, after=after)
    db.execute("INSERT INTO companion_memories VALUES ('episode', ?, ?)",
               (body["completedAt"], json.dumps(row)))


def choice(db, seq, alarm="", *, preview=False, boot=1, missed=0, plan="private", at=50, key=None):
    payload = dict(at=at, stage="preview" if preview else "selection", version=1,
                   review=dict(alarm=alarm, method=plan), dimension="private")
    report = None
    if key:
        payload["op"] = "move_to"
        report = json.dumps(dict(ended=220, operations=[dict(id=key, kind="move_to", status="successful")]))
    db.execute("INSERT INTO life_decisions VALUES(?,?,?,?,?,?)", (seq, boot, at, missed, json.dumps(payload), report))


def test_contact_is_not_clearance_or_survival(archive, tmp_path):
    move(archive, after=dict(species="pillager", distance=12))
    move(archive, "lost")
    move(archive, "old", contact=False)
    move(archive, "bad", after=dict(species="private", distance=5))
    move(archive, "mixed", after=dict(species="witch", distance=6))
    move(archive, "hit", status="interrupted")
    move(archive, "death", same=False)
    choice(archive, 1, key="private")
    archive.commit()
    path = tmp_path / "private #1.sqlite"
    before = path.read_bytes()
    result = read(path, 0, 300)
    assert path.read_bytes() == before
    assert "private" not in json.dumps(result)
    c, d = result["operations"], result["decisions"]
    assert (c["records"], c["successful"], c["interrupted"], c["discontinuous"]) == (7, 6, 1, 1)
    assert c["shooter_shooter"] == c["healthDown_shooter"] == c["escapeLabel_shooter"] == 1
    assert c["shooter_clear"] == c["unknown_unknown"] == c["shooter_unknown"] == c["shooter_other"] == 1
    assert d["linked_shooter"] == d["unlinked_clear"] == 1


def test_duplicates_boundary_and_broken_record(archive):
    move(archive)
    move(archive)
    move(archive, "second")
    archive.execute("INSERT INTO companion_memories VALUES ('episode','1970-01-01T00:00:00.199Z','{')")
    choice(archive, 1, key="private")
    choice(archive, 2, key="second")
    choice(archive, 3, key="second")
    result = summarize(archive, 0, 300)
    c, d = result["operations"], result["decisions"]
    assert c["duplicates"] == c["invalid"] == c["successful"] == 1
    assert d["unverifiedReports"] == 3 and d["ambiguous"] == 1
    assert not d["linked_clear"]
    assert summarize(archive, 0, 200)["operations"]["records"] == 1
    assert summarize(archive, 101, 300)["operations"]["outside"] == 1
    with pytest.raises(ValueError):
        summarize(archive, 0, 0)


def test_selected_alarm_is_neither_transition_nor_execution(archive):
    choice(archive, 1)
    choice(archive, 2, "A", preview=True)
    choice(archive, 3, "A")
    choice(archive, 4, "A", plan="next")
    choice(archive, 5, "B")
    choice(archive, 6)
    choice(archive, 7, "B", boot=2)
    choice(archive, 9, "B", boot=2)
    choice(archive, 10, "B", boot=2, missed=1)
    choice(archive, 11, "B", boot=2, at=60051)
    c = summarize(archive, 0, 70000)["decisions"]
    assert c["selectionWithAlarm"] == 7 and c["previewWithAlarm"] == 1
    assert c["becameActive"] == c["cleared"] == c["changedAlarm"] == 1
    assert c["sameAlarm"] == c["methodChangedWhileActive"] == 2
    assert c["segments"] == 5 and c["activeAtBoundary"] == 4
    assert c["noOperation"] == 9 and c["matchedReports"] == 0
