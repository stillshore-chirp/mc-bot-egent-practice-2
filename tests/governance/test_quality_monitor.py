import json
import sqlite3
from datetime import datetime, timezone

from scripts.quality_monitor import compare, fieldwork, missions, survival


def ts(ms):
    return datetime.fromtimestamp(ms/1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sample(n, start, kind="dig", status="successful", x=1, y=2, run=1, missed=0):
    def at(x):
        return dict(dimension="private", position=dict(x=x, y=55, z=1))
    key = f"private-{n}"
    op = dict(operationId=key, operation=dict(kind=kind), status=status,
              bodyEvidence=dict(startedAt=ts(start+100), completedAt=ts(start+600),
                                before=at(x), after=at(y), sameLife=True))
    d = dict(at=start, version=1, stage="selection", dimension="private", reason="試掘",
             before=dict(raw=1, diamond=0))
    r = dict(ended=start+700, operations=[dict(id=key, kind=kind, status=status)],
             after=dict(raw=2, diamond=2))
    return (n, run, start, missed, json.dumps(d), json.dumps(r)), {key: op}


def test_windows_and_read_only_cli_data(tmp_path):
    path = tmp_path/"test #1.sqlite"
    db = sqlite3.connect(path)
    db.executescript("""
    CREATE TABLE life_decisions(seq,boot,at,missed,payload,report);
    CREATE TABLE companion_memories(memory_id,kind,created_at,metadata_json,source,status,updated_at);
    CREATE TABLE companion_room(id,payload);
    INSERT INTO companion_room VALUES(1,'{}');
    """)
    for n, start in enumerate([100, 10000]):
        row, index = sample(n, start)
        op = next(iter(index.values()))
        db.execute("INSERT INTO life_decisions VALUES(?,?,?,?,?,?)", row)
        db.execute("INSERT INTO companion_memories VALUES(?, 'episode', ?, ?, NULL, NULL, NULL)",
                   (n, ts(start+600), json.dumps(dict(outcome=op))))
    db.commit()
    db.close()
    original = path.read_bytes()
    r = compare(path, 20000, 10000)
    assert r["previous"]["field"] == r["current"]["field"]
    assert r["current"]["field"]["successfulDigs"] == 1
    assert r["current"]["field"]["digShare"] == 0.7143
    assert r["current"]["field"]["diamonds"]["gained"] == 2
    assert r["current"]["survival"]["observedDeaths"] is None
    assert "private" not in json.dumps(r)
    assert path.read_bytes() == original


def test_gaps_do_not_become_idle_or_returns():
    a, x = sample(1, 0, "move_to")
    b, y = sample(2, 1000, "move_to", x=2, y=1)
    c, z = sample(3, 2000, "move_to", "failed", x=1, y=1)
    r = fieldwork([a,b,c], x | y | z, 0, 10000)
    assert (r["returnShare"], r["stalledMoveMs"], r["unobservedMs"]) == (1, 500, 7300)
    for altered in [(2, 2, *b[2:]), (2, 1, 1000, 1, *b[4:]), (3, *b[1:])]:
        r = fieldwork([a,altered], x | y, 0, 10000)
        assert r["returnShare"] is None
        assert r["observedMs"] == 1400
    bad = fieldwork([a,a,b], x, 0, 10000)
    assert bad["gaps"] == 2 and bad["ironOre"]["gained"] == 1
    assert fieldwork([], {}, 0, 10000)["stalledMoveMs"] is None


def test_legacy_stock_transfer_and_life_change():
    a, x = sample(1, 0)
    legacy = (*a[:4], a[4].replace('"diamond"', '"old"'), a[5])
    b, y = sample(2, 1000, "withdraw")
    r = fieldwork([legacy,b], x | y, 0, 10000)
    assert r["diamonds"]["gained"] is None
    assert r["ironOre"]["gained"] == 1
    x["private-1"]["bodyEvidence"]["sameLife"] = False
    assert fieldwork([a], x, 0, 10000)["observedMs"] == 0


def test_resume_requires_work_after_spawn_before_next_death():
    def event(a):
        return dict(deathAt=ts(a), respawnAt=ts(a+500), respawnSource="minecraft_observed",
                    deathSource="minecraft_observed")
    _, x = sample(1, 4000)
    r = survival([event(0), event(3000), event(6000)], x, 0, 10000)
    assert (r["respawned"], r["resumedWork"], r["pending"]) == (3, 1, 1)
    assert r["observedResumeShare"] == 0.5
    assert survival([event(i*1000) for i in range(1,9)], x, 0, 10000)["partial"]


def test_missing_plan_history_is_not_autonomy():
    messages = [dict(at=99, job=i, topic="mission", text="private 完了", **{"from":"system"})
                for i in (1, 2, 3, 4)]
    changes = [dict(at=1, text=x) for x in ("#1 作業を追加", "#2 指令・再開", "#3 作業を追加",
                                           "#3 確認待ち ・ 材料", "#40 作業を追加")]
    r = missions(dict(messages=messages, changes=changes), 0, 100)
    assert (r["completions"],r["assisted"],r["unknown"],r["unassistedShare"]) == (4,1,2,0.5)
    assert missions(dict(messages=messages), 0, 99)["unassistedShare"] is None
    changes.append(dict(at=2, text="#99 会話・#1へ工程を挿入"))
    assert missions(dict(messages=messages, changes=changes), 0, 100)["assisted"] == 2
