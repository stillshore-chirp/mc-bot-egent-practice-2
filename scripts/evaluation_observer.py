"""Coalesce normal-world decision evidence without exposing journal content."""
from collections import Counter, deque
from contextlib import closing
import json
import math
import sqlite3
import time

if __package__:
    from .movement_monitor import instant, xyz
    from .evaluation_checkpoints import monitored
else:
    from movement_monitor import instant, xyz
    from evaluation_checkpoints import monitored

TIMEOUT = 120_000
# Leave time for the SQLite busy timeout and scheduling before the two-minute goal.
NOTIFY_AFTER = TIMEOUT - 2_000
FAILURES = {"採掘失敗", "回収失敗", "未到達", "死亡・再照合", "未確認", "実行未確認"}
ERRORS = (OSError, sqlite3.Error, ValueError, KeyError, TypeError, AttributeError,
          IndexError, OverflowError, RecursionError)


def snapshot(path, cursor, pending):
    # A report is filled in after the decision INSERT. Revisit unfinished rows.
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("BEGIN")
        stopped, until, busy = db.execute(
            "SELECT json_extract(payload_json,'$.stopped'),json_extract(payload_json,'$.waitUntil'),"
            "json_type(payload_json,'$.activeOperation')='object' "
            "FROM companion_runtime_state WHERE singleton_id=1").fetchone()
        seq, boot, at = db.execute(
            "SELECT seq,boot,at FROM life_decisions ORDER BY seq DESC LIMIT 1").fetchone()
        if stopped not in (0, 1) or any(type(x) is not int for x in (seq, boot, at)):
            raise ValueError()
        wait = int(instant(until).timestamp() * 1000) if until else 0
        rows, ops = [], {}
        if cursor is not None and seq >= cursor and (seq > cursor or pending):
            floor = min([cursor + 1, *pending])
            rows = db.execute(
                "SELECT seq,boot,at,missed,payload,report FROM life_decisions "
                "WHERE seq>=? ORDER BY seq", (floor,)).fetchall()
            if any(type(x) is not int for row in rows for x in row[:4]):
                raise ValueError()
            # Only load journal entries referenced by the selected decisions.
            for i, _, _, _, _, report in rows:
                if not report or (i <= cursor and i not in pending):
                    continue
                try:
                    for sub in json.loads(report)["operations"]:
                        key = sub["id"]
                        item = db.execute(
                            "SELECT payload_json FROM companion_journal WHERE kind='outcome' "
                            "AND operation_id=? ORDER BY journal_id DESC LIMIT 1", (key,)).fetchone()
                        if item:
                            ops[key] = json.loads(item[0])
                except (KeyError, ValueError, TypeError, RecursionError):
                    # Malformed decisions are gaps. Keep processing subsequent records.
                    continue
        return seq, boot, at, bool(stopped), wait, rows, ops, bool(busy)


def arrived(outcome):
    body, op = outcome["bodyEvidence"], outcome["operation"]
    before, after = body["before"], body["after"]
    goal, end = xyz(op["position"]), xyz(after["position"])
    radius = op["range"]
    if (not goal or not end or not before["dimension"] or
            type(radius) not in (int, float) or not 0 <= radius <= 3):
        raise ValueError()
    if body["sameLife"] is not True or before["dimension"] != after["dimension"]:
        return None
    point = tuple(map(math.floor, goal))
    if math.dist(point, tuple(map(math.floor, end))) <= radius:
        return before["dimension"], point
    return None


class Observer:
    def __init__(self, target):
        self.target = target
        self.cursor = self.boot = self.health = self.no_choice_since = None
        self.pending = {}
        self.seen = deque(maxlen=512)
        self.events = Counter()
        self.total = Counter()
        self.stats = Counter(reads=0, quiet=0, notices=0)
        self.oldest = None
        self.reset_path()

    def reset_path(self):
        self.route = deque(maxlen=6)
        self.failure = None
        self.trip = False
        self.replanning = None
        self.repeat = False

    def event(self, name, when=None):
        self.events[name] += 1
        when = self.now if when is None else when
        if when > self.now:
            self.events["clockSkew"] += 1
        self.oldest = min(when, self.oldest) if self.oldest is not None else when
        self.stats["maxDetectionMs"] = max(self.stats["maxDetectionMs"], self.now - when)

    def gap(self):
        self.event("gap")
        self.reset_path()

    def result(self, d, report, ops):
        when = report["ended"]
        result = report["result"]
        if type(when) is not int or when < d.get("at", 0):
            raise ValueError()
        if not report["operations"]:
            self.event("unconfirmed", when)
            self.reset_path()
            return
        matched = []
        for sub in report["operations"]:
            key = sub["id"]
            if key in self.seen:
                self.stats["duplicates"] += 1
                continue
            actual = ops.get(key)
            if (not actual or actual["operationId"] != key or
                    actual["operation"]["kind"] != sub["kind"] or actual["status"] != sub["status"]):
                self.gap()
                return
            self.seen.append(key)
            matched.append(actual)
        if not matched:
            return
        if len(matched) != len(report["operations"]):
            self.gap()
            return
        for actual in matched:
            op = actual["operation"]["kind"]
            if op == self.target:
                self.event("target", when)
            if actual["status"] != "successful":
                self.trip = False
                continue
            if op == "move_to":
                point = arrived(actual)
                if not point:
                    self.reset_path()
                    continue
                self.event("arrival", when)
                self.route.append(point)
                path = list(self.route)
                repeat = any(len(path) >= 2*n and path[-n:] == path[-2*n:-n]
                             for n in (2, 3))
                if repeat and not self.repeat:
                    self.event("routeRepeat", when)
                self.repeat = repeat
                if result in ("初回到達", "再訪・目標差分なし"):
                    self.trip = True
                if "資材の探索を終え拠点に戻る" in (actual.get("purpose") or ""):
                    if self.trip and result == "目標差分なし":
                        self.event("emptyReturn", when)
                    self.trip = False
            else:
                self.route.clear()
                self.repeat = False
        if result == "鉄を取得":
            if (any(a["status"] == "successful" and a["operation"]["kind"] in ("dig", "collect_item")
                    for a in matched) and report["after"]["raw"] > d["before"]["raw"]):
                self.event("acquired", when)
            else:
                self.gap()
            self.trip = False
        if result in FAILURES:
            self.trip = False
            reason = (result, tuple((a.get("bodyEvidence") or {}).get("reasonCode")
                                    for a in matched if a["status"] != "successful"))
            if self.failure != reason:
                self.event("reasonChanged" if self.failure else "failure", when)
            self.failure = reason
        elif (self.failure or self.replanning is not None) and all(
                a["status"] == "successful" for a in matched):
            self.event("resumed", when)
            self.failure = self.replanning = None

    def process(self, data):
        seq, boot, at, stopped, wait, rows, ops, busy = data
        selected = False
        if self.cursor is not None:
            if seq < self.cursor or (seq == self.cursor and boot != self.boot):
                self.gap()
                self.pending.clear()
            if self.pending.keys() - {r[0] for r in rows}:
                self.gap()
                self.pending.clear()
            for i, run, started, missed, payload, report in rows:
                fresh = i > self.cursor
                if not fresh and i not in self.pending:
                    continue
                if fresh:
                    if run != self.boot:
                        self.event("restart")
                        self.reset_path()
                        if self.pending:
                            self.gap()
                            self.pending.clear()
                    if i != self.cursor + 1 or missed:
                        self.gap()
                    self.cursor, self.boot = i, run
                try:
                    d = json.loads(payload)
                    if d["version"] != 1 or d["stage"] not in ("preview", "selection"):
                        raise ValueError()
                    if d["stage"] != "selection":
                        continue
                    selected |= fresh
                    if fresh:
                        # Rejection of one candidate is not a failed plan if another was selected.
                        rejected = [c for c in d["checks"] if c["area"] == "再計画" and c["blocked"]]
                        if rejected and not d.get("op"):
                            reason = rejected[-1].get("detail", "")
                            if self.replanning is None:
                                self.event("replanRejected", started)
                            elif self.replanning != reason:
                                self.event("reasonChanged", started)
                            self.replanning = reason
                    if report:
                        self.pending.pop(i, None)
                        self.result(d, json.loads(report), ops)
                    elif d.get("op"):
                        if self.now - started >= TIMEOUT:
                            self.pending.pop(i, None)
                            self.gap()
                        else:
                            self.pending[i] = started
                except ERRORS:
                    self.pending.pop(i, None)
                    self.gap()
        self.cursor, self.boot = seq, boot
        if at > self.now:
            self.event("clockSkew")
        if self.health == "disconnected":
            self.event("reconnected")
        health = ("stopped" if stopped else "waiting" if wait > self.now else
                  "expired" if self.now - at >= TIMEOUT else "active")
        # Fresh previews alone do not establish that any action was selected.
        # Silence is a diagnostic, never evidence that the bot should be restarted.
        if (health != "active" or busy or selected or
                self.health not in ("active", "previewOnly") or "gap" in self.events or
                "restart" in self.events):
            self.no_choice_since = None
        elif self.no_choice_since is not None and self.now - self.no_choice_since >= TIMEOUT:
            health = "previewOnly"
        if health == "active" and not busy and self.no_choice_since is None:
            self.no_choice_since = self.now
        if health != self.health:
            if health == "previewOnly":
                self.event("noSelection", self.no_choice_since + TIMEOUT)
            elif health in ("stopped", "expired"):
                self.event(health)
                self.reset_path()
            elif self.health in ("stopped", "expired") or (self.health == "previewOnly" and selected):
                self.event("resumed")
            self.health = health

    def read(self, path, now=None):
        self.stats["reads"] += 1
        try:
            data = snapshot(path, self.cursor, self.pending)
        except ERRORS:
            self.now = now if now is not None else time.time_ns() // 1_000_000
            if self.health != "disconnected":
                self.event("disconnected")
                self.health = "disconnected"
        else:
            self.now = now if now is not None else time.time_ns() // 1_000_000
            self.process(data)

    def flush(self, final=False):
        if not self.events and not final:
            return
        if self.events:
            self.stats["notices"] += 1
            self.stats["maxNoticeMs"] = max(self.stats["maxNoticeMs"], self.now - self.oldest)
        message = dict(events=dict(self.events), health=self.health, pending=len(self.pending))
        if final:
            message["summary"] = dict(self.stats)
            for key in ("maxDetectionMs", "maxNoticeMs"):
                message["summary"].setdefault(key, None)
        self.total.update(self.events)
        self.events.clear()
        self.oldest = None
        return message


def watch(path, target, interval, duration, emit=print):
    observer = Observer(target)
    counts = {}

    def run():
        try:
            follow(observer, path, interval, duration, emit)
            if observer.health in ("disconnected", "expired"):
                return 1
            return 0
        finally:
            counts.update(observer.stats)
            for key in ("maxDetectionMs", "maxNoticeMs"):
                counts.setdefault(key, None)
            counts["pending"] = len(observer.pending)
            counts["events"] = dict(observer.total + observer.events)

    return monitored("observation", run, metrics=counts)


def follow(observer, path, interval, duration, emit):
    end = time.monotonic() + duration if duration else math.inf
    delay = interval
    while True:
        previous = observer.events.copy()
        observer.read(path)
        changed = previous != observer.events
        unavailable = observer.health in ("expired", "disconnected")
        if unavailable:
            observer.stats["unavailable"] += 1
        elif not changed and observer.stats["reads"] > 1:
            observer.stats["quiet"] += 1
        urgent = observer.events.keys() - {"arrival", "target"}
        final = time.monotonic() >= end
        due = NOTIFY_AFTER if observer.oldest is None else NOTIFY_AFTER - (observer.now - observer.oldest)
        if final or urgent or due <= 0:
            notice = observer.flush(final)
            if notice:
                emit(json.dumps(notice), flush=True)
            if final:
                return
            due = NOTIFY_AFTER
        if changed:
            delay = interval
        elif observer.stats["reads"] > 1:
            delay = min(60, delay * 2)
        time.sleep(max(0, min(delay, due / 1000, end - time.monotonic())))
