import datetime as dt
import json
import sqlite3
from contextlib import closing
from unittest.mock import patch

import pytest

from scripts import movement_monitor as monitor

BASE = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)


def fixture(path, steps):
    with closing(sqlite3.connect(path)) as db:
        db.executescript("""
            CREATE TABLE life_decisions(seq INTEGER PRIMARY KEY, boot, at, missed, payload, report);
            CREATE TABLE companion_memories(kind, created_at, metadata_json);
        """)
        for i, step in enumerate(steps, 1):
            at = BASE + dt.timedelta(seconds=i)
            ms = int(at.timestamp()) * 1000
            op = step.get("op", "move_to")
            key = "private-id-" + str(i)
            status = step.get("status", "successful")
            def body(y):
                return dict(position=dict(x=12345, y=y, z=5), dimension="private-dim")
            before, after = body(step["y"]), body(step["end"])
            if step.get("cross"):
                after["dimension"] = "other"
            check = dict(area="製錬の帰路", detail=step.get("detail", ""), blocked=True)
            decision = dict(stage=step.get("stage", "selection"), version=1, at=ms, op=op,
                            dimension="private-dim", checks=[check], before=dict(raw=step.get("raw", 2)),
                            route=["原料を回収"], reason="製錬の帰路・private-reason")
            report = dict(operations=[dict(id=key, kind=op, status=status)], ended=ms+500,
                          after=None if status == "failed" else dict(raw=step.get("left", 2)))
            db.execute("INSERT INTO life_decisions VALUES(?,?,?,?,?,?)",
                       (i, step.get("boot", 1), ms, step.get("missed", 0), json.dumps(decision),
                        None if step.get("pending") else json.dumps(report)))
            actual = dict(operationId=key, status=status, operation=dict(kind=op, range=1, **after),
                          bodyEvidence=dict(before=before, after=after, sameLife=step.get("same", True),
                                            startedAt=monitor.iso(at),
                                            completedAt=monitor.iso(at + dt.timedelta(milliseconds=400))))
            for _ in range(step.get("copies", 1)):
                db.execute("INSERT INTO companion_memories VALUES('episode',?,?)",
                           (monitor.iso(at), json.dumps(dict(outcome=actual))))
        db.commit()
    return monitor.ore_returns(path, BASE, BASE + dt.timedelta(minutes=1))


CLIMB = dict(y=10, end=20)
DESCENT = dict(y=20, end=10, op="collect_item", status="failed")
LOWER = "階下の原料・拾得失敗後の逆行を回避"


def test_failed_pickup_keeps_physical_descent_but_not_stock(tmp_path):
    result = fixture(tmp_path / "private.sqlite", [CLIMB, DESCENT])
    assert result["climbs"] == result["pickupDescents"] == result["afterClimb"] == 1
    assert result["failedDescents"] == result["unknownStockAfter"] == 1
    assert result["maxPickupDescent"] == 10
    assert result["gaps"] == 0
    assert "private" not in json.dumps(result)
    assert "12345" not in json.dumps(result)


@pytest.mark.parametrize("change", [
    dict(boot=2), dict(cross=True), dict(missed=1), dict(same=False), dict(copies=2),
    dict(copies=0), dict(pending=True), dict(raw=0), dict(y=16),
    dict(stage="preview"), dict(raw=None),
])
def test_does_not_join_unrelated_or_incomplete_evidence(tmp_path, change):
    result = fixture(tmp_path / "history", [CLIMB, dict(DESCENT, **change)])
    assert result["afterClimb"] == 0
    if set(change) & {"same", "copies", "pending", "missed", "cross"} or change == dict(raw=None):
        assert result["gaps"] > 0


def test_rejection_is_not_proof_of_further_ascent(tmp_path):
    result = fixture(tmp_path / "history", [
        dict(CLIMB, detail=LOWER), dict(y=20, end=20, detail=LOWER),
        dict(y=20, end=21, detail=LOWER, status="failed"),
        dict(y=21, end=24, detail="階下の原料・携行分の持ち帰りを優先"),
        dict(y=24, end=26, detail=LOWER, left=0),
    ])
    assert result["lowerVisible"] == 5
    assert result["priorMissVisible"] == 4
    assert result["climbedWithPriorMiss"] == 1
    assert result["afterClimb"] == 0


def test_single_query_and_cutoff(tmp_path, capsys):
    path = tmp_path / "private"
    fixture(path, [CLIMB, DESCENT])
    args = ["monitor", "--ore-returns", "--minutes", "1", "--db", str(path),
            "--until", monitor.iso(BASE + dt.timedelta(seconds=2, milliseconds=300))]
    with patch("sys.argv", args):
        assert monitor.main() == 0
    report = json.loads(capsys.readouterr().out)
    assert report["climbs"] == 1
    assert report["gaps"] == 1
    assert report["lastPickupDescent"] is None
    assert report["maxPickupDescent"] is None
    with patch("sys.argv", args + ["--watch", "10"]), pytest.raises(SystemExit):
        monitor.main()


def test_missing_database_is_not_created(tmp_path, capsys):
    path = tmp_path / "private"
    with patch("sys.argv", ["monitor", "--ore-returns", "--db", str(path)]):
        assert monitor.main() == 1
    assert not path.exists()
    assert "private" not in capsys.readouterr().err
