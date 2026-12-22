import datetime as dt
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from scripts import evaluation_observer as m


class ObserverTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "test #store.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript("""
            CREATE TABLE life_decisions(seq INTEGER PRIMARY KEY, boot, at, missed, payload, report);
            CREATE TABLE companion_runtime_state(singleton_id, payload_json);
            CREATE TABLE companion_journal(journal_id INTEGER PRIMARY KEY, operation_id, kind, payload_json);
            INSERT INTO companion_runtime_state VALUES(1,'{"stopped":false}');
            INSERT INTO life_decisions VALUES(1,1,0,0,'{}',NULL);
        """)
        self.o = m.Observer("move_to")
        self.o.read(self.path, 0)
        self.assertFalse(self.o.events)

    def state(self, stop=False, wait=None):
        until = dt.datetime.fromtimestamp(wait, dt.timezone.utc).isoformat() if wait else None
        self.db.execute("UPDATE companion_runtime_state SET payload_json=?",
                        (json.dumps(dict(stopped=stop, waitUntil=until)),))
        self.db.commit()

    def add(self, seq, x=1, *, when=None, op="move_to", boot=1, lost=0, key=None, deferred=False,
            result="目標差分なし", home=False, failure=False, gain=0, reject=False, delta=0, code=None):
        when = seq if when is None else when
        key = key or "private-operation-" + str(seq)
        d = dict(version=1, op=op, stage="selection", before=dict(raw=0),
                 checks=[dict(area="再計画", blocked=reject)])
        position = dict(x=x, y=1, z=2)
        body = dict(dimension="private-dim", position=dict(position, x=x+delta))
        status = "failed" if failure else "successful"
        actual = dict(operationId=key, status=status,
                      operation=dict(kind=op, position=position, range=1),
                      purpose="資材の探索を終え拠点に戻る" if home else "private-purpose",
                      bodyEvidence=dict(sameLife=True, before=body, after=body, reasonCode=code))
        report = json.dumps(dict(result=result, ended=when*1000+500, after=dict(raw=gain),
                                 operations=[dict(kind=op, id=key, status=status)]))
        self.db.execute("INSERT INTO companion_journal(operation_id,kind,payload_json) VALUES(?,?,?)",
                        (key, "outcome", json.dumps(actual)))
        self.db.execute("INSERT INTO life_decisions VALUES(?,?,?,?,?,?)",
                        (seq, boot, when*1000, lost, json.dumps(d), None if deferred else report))
        self.db.commit()
        return report

    def test_delayed_and_duplicate_delivery(self):
        report = self.add(2, deferred=True, key="private-key")
        self.o.read(self.path, 3000)
        self.assertEqual(self.o.pending, {2: 2000})
        self.db.execute("UPDATE life_decisions SET report=? WHERE seq=2", (report,))
        self.add(3, key="private-key")
        self.o.read(self.path, 5000)
        self.o.read(self.path, 6000)
        self.assertEqual(self.o.events, {"target": 1, "arrival": 1})
        self.assertEqual(self.o.stats["duplicates"], 1)
        self.assertEqual(self.o.stats["maxDetectionMs"], 2500)
        self.assertNotIn("private", json.dumps(self.o.flush(True)))
        self.assertIsNone(self.o.flush())

    def test_return_requires_observed_trip_and_no_acquisition(self):
        self.add(2, home=True)
        self.add(3, result="初回到達")
        self.add(4, op="collect_item", result="鉄を取得", gain=1)
        self.add(5, home=True)
        self.add(6, result="初回到達")
        self.add(7, home=True)
        self.add(8, op="dig", result="鉄を取得")
        self.o.read(self.path, 10000)
        self.assertEqual(self.o.events["emptyReturn"], 1)
        self.assertEqual(self.o.events["acquired"], 1)
        self.assertEqual(self.o.events["gap"], 1)

    def test_repeat_requires_real_arrivals_and_is_coalesced(self):
        self.add(2, delta=2)
        for i in range(3, 9):
            self.add(i, i % 2)
        self.o.read(self.path, 9500)
        self.assertEqual(self.o.events, {"target": 7, "arrival": 6, "routeRepeat": 1})

    def test_selection_failure_transitions(self):
        for i in (2, 3):
            self.add(i, op="dig", reject=True, result="採掘失敗", failure=True)
        self.add(4, failure=True, result="採掘失敗", op="dig", code="private-failure")
        self.add(5, failure=True, result="未到達")
        self.add(6)
        self.o.read(self.path, 7000)
        self.assertEqual(self.o.events, dict(failure=1, reasonChanged=2,
                                             resumed=1, target=2, arrival=1))

    def test_restart_gap_missing_evidence(self):
        self.add(2, result="初回到達")
        self.add(4, home=True, lost=1)
        self.add(5, boot=2)
        self.db.execute("DELETE FROM companion_journal WHERE journal_id=3")
        self.db.commit()
        self.o.read(self.path, 10000)
        self.assertEqual(self.o.events, dict(target=2, arrival=2, gap=2, restart=1))

    def test_silence_wait_stop_recovery_and_disconnect(self):
        self.state(wait=300)
        self.o.read(self.path, 180000)
        self.assertEqual(self.o.health, "waiting")
        self.assertFalse(self.o.events)
        for t in (301000, 302000):
            self.o.read(self.path, t)
        self.state(stop=True)
        self.o.read(self.path, 303000)
        missing = self.path.with_name("absent")
        self.o.read(missing, 304000)
        self.o.read(missing, 305000)
        self.assertFalse(missing.exists())
        self.state()
        self.add(2, when=306)
        self.o.read(self.path, 307000)
        self.assertEqual(self.o.events, dict(expired=1, stopped=1, disconnected=1,
                                             reconnected=1, arrival=1, target=1))

    def test_pending_timeout_and_eviction(self):
        self.add(2, deferred=True)
        self.o.read(self.path, 123000)
        self.assertEqual(self.o.events["gap"], 1)
        self.add(3, when=124, deferred=True)
        self.o.read(self.path, 125000)
        self.db.execute("DELETE FROM life_decisions WHERE seq=3")
        self.add(4, when=125)
        self.o.read(self.path, 126000)
        self.assertEqual(self.o.events["gap"], 2)
        self.assertFalse(self.o.pending)

    def test_watch_backoff_and_grouping(self):
        clock, delays, notices = [0], [], []
        def advance(delay):
            delays.append(delay)
            clock[0] += delay
            if clock[0] == 70:
                self.add(2, when=65)
                self.add(3, when=67)
        self.state(wait=300)
        with patch.dict("os.environ", {"CI": "1"}), patch.object(m.time, "monotonic", lambda: clock[0]), \
             patch.object(m.time, "time_ns", lambda: int(clock[0]*1e9)), \
             patch.object(m.time, "sleep", advance):
            m.watch(self.path, "move_to", 10, 200, lambda raw, **kw: notices.append(json.loads(raw)))
        self.assertEqual(delays[:4], [10, 20, 40, 10])
        self.assertEqual(notices[0]["events"], {"target": 2, "arrival": 2})
        self.assertEqual(notices[-1]["summary"]["maxNoticeMs"], 118000)
        self.assertEqual(notices[-1]["summary"]["notices"], 1)


    def test_malformed_report_is_not_a_permanent_disconnect(self):
        self.add(2)
        self.db.execute("UPDATE life_decisions SET report='invalid' WHERE seq=2")
        self.add(3)
        self.o.read(self.path, 5000)
        self.assertEqual(self.o.events, dict(gap=1, target=1, arrival=1))

    def test_watch_without_db_does_not_report_success_or_quiet(self):
        with patch.dict("os.environ", {"CI": "1"}):
            messages = []
            status = m.watch(self.path.with_name("missing"), None, 10, 0.001,
                             lambda raw, **kw: messages.append(json.loads(raw)))
        self.assertEqual(status, 1)
        self.assertEqual(messages[0]["events"], {"disconnected": 1})
        self.assertEqual(messages[-1]["summary"]["quiet"], 0)
        self.assertEqual(messages[-1]["summary"]["notices"], 1)


    def test_replan_rejection_without_action_and_resume(self):
        for seq, reason in enumerate(("private-a", "private-a", "private-b"), 2):
            payload = dict(version=1, stage="selection", checks=[
                dict(area="再計画", blocked=True, detail=reason)])
            self.db.execute("INSERT INTO life_decisions VALUES(?,1,?,0,?,NULL)",
                            (seq, seq*1000, json.dumps(payload)))
        self.add(5)
        self.o.read(self.path, 6000)
        self.assertEqual(self.o.events, dict(replanRejected=1, reasonChanged=1, resumed=1,
                                             target=1, arrival=1))
        self.assertNotIn("private", json.dumps(self.o.flush(True)))

    def test_previews_alone_signal_once_and_clear_on_selection(self):
        for seq, when in enumerate([60, 121, 140], 2):
            self.db.execute("INSERT INTO life_decisions VALUES(?,1,?,0,?,NULL)",
                            (seq, when*1000, json.dumps(dict(stage="preview", version=1))))
            self.db.commit()
            self.o.read(self.path, when*1000)
        self.assertEqual(self.o.events, {"noSelection": 1})
        self.assertEqual(self.o.health, "previewOnly")
        self.assertEqual(self.o.stats["maxDetectionMs"], 1000)
        self.add(5, when=150)
        self.o.read(self.path, 151000)
        self.assertEqual(self.o.health, "active")
        self.assertEqual(self.o.events["resumed"], 1)

    def test_busy_previews_and_no_latency_without_events(self):
        self.db.execute("UPDATE companion_runtime_state SET payload_json=?",
                        (json.dumps(dict(stopped=False, activeOperation={})),))
        self.db.execute("INSERT INTO life_decisions VALUES(2,1,130000,0,?,NULL)",
                        (json.dumps(dict(stage="preview", version=1)),))
        self.db.commit()
        self.o.read(self.path, 131000)
        self.assertFalse(self.o.events)
        report = self.o.flush(True)["summary"]
        self.assertIsNone(report["maxDetectionMs"])
        self.assertIsNone(report["maxNoticeMs"])
