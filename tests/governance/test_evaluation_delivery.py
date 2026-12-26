from copy import deepcopy
from unittest.mock import Mock

import pytest

from scripts import evaluation_delivery as view, evaluation_github as hub


@pytest.fixture
def record():
    return dict(
        issue=7, parent=2,
        body="""## 背景
親 #2

## 受入契約
区分　運用
成果　照合を再開する
条件　検査対象が変更された
観測　変更の有無を確認
失敗　古い内容を上書き
継続　差分を検査する

## 受入条件
- [ ] 再実行で保全する""",
        stages=[["検査", 60, 1, 3, True], ["読戻し", 40, 0, 1, False]],
        evidence="手順を検証。再実行を残す。",
        agents=[["メイン", "gpt-6.3-astra / high", "試験", "担当を固定"]],
        skills=[["example", "私製", "架空の検査"]],
        weekly=[dict(at="2026-01-01T16:00Z", used=4, minutes=10080,
                     reset="2026-01-04T10:00Z", note="着手")],
        status="In Progress", previous_status=None,
        pr=dict(number=8, head="b"*40, body="運用の変更を検査した。"),
        expected=dict.fromkeys(["issue", "progress", "staff", "usage", "pr"]))


class Store:
    def __init__(self):
        self.data = {}
        self.reads = self.writes = 0
        self.linked = True
        self.reject = None
        self.block = False

    def read(self):
        self.reads += 1
        return self.data.copy()

    def write(self, key, text):
        if key == self.reject:
            raise OSError
        if key == "parent":
            self.linked = True
        else:
            self.data[key] = text
        self.writes += 1

    def board(self, status, apply):
        if self.block:
            raise ValueError
        return "matched"


def test_noop_readback_and_permission_boundary(record):
    store = Store()
    preview = hub.sync(record, store)
    assert preview["writes"] == 0 and len(preview["changes"]) == 5
    store.block = True
    assert hub.sync(record, store, True)["project"] == "unverified"
    assert store.writes == 5
    assert hub.sync(record, store, True)["changes"] == []
    assert store.writes == 5
    assert store.data["pr"].startswith("Refs #7")
    assert "|1/3|33.33%|20%|" in store.data["progress"]
    assert "|96%|20%|0|" in store.data["usage"]


def test_partial_failure_and_resume(record):
    store = Store()
    store.reject = "staff"
    with pytest.raises(OSError):
        hub.sync(record, store, True)
    assert set(store.data) == {"issue", "progress"}
    store.reject = None
    assert hub.sync(record, store, True)["changes"] == ["staff", "usage", "pr"]
    assert store.writes == 5


def test_concurrent_edit_stops_next_write(record):
    store = Store()
    original = store.write
    def edit(key, text):
        original(key, text)
        store.data["progress"] = "someone else's update"
    store.write = edit
    with pytest.raises(ValueError):
        hub.sync(record, store, True)
    with pytest.raises(ValueError):
        hub.sync(record, store, True)
    assert store.data["progress"] == "someone else's update"
    assert store.writes == 1


def test_ancestry_requires_explicit_link(record):
    store = Store()
    store.linked = False
    with pytest.raises(ValueError):
        hub.sync(record, store, True)
    record["attach_parent"] = True
    hub.sync(record, store, True)
    assert store.linked and store.writes == 6


def test_invalid_progress_and_false_completion(record):
    for stages in ([["test", 99, 1, 2, True]], [["test", 100, 2, 1, True]],
                   [["test", 100, 1, 1, True]]):
        with pytest.raises(ValueError):
            view.render(dict(record, stages=stages))
    with pytest.raises(ValueError):
        view.render(dict(record, body=record["body"].replace("[ ]", "[x]")))
    with pytest.raises(ValueError):
        view.render(dict(record, status="Done"))
    with pytest.raises(ValueError):
        view.render(dict(record, pr=dict(record["pr"], body="Closes #7")))
    with pytest.raises(ValueError):
        view.render(dict(record, agents=[["メイン", "gpt / high", "変更", "確認"]]))


def test_completion_table_uses_utc(record):
    record["stages"] = [["検査", 100, 1, 1, True]]
    record["body"] = record["body"].replace("[ ]", "[x]")
    record["proof"] = dict(revision="a"*40, counter="重複を検査", continued="実運用でも一致",
                          rows=[["再投稿", "更新なし", "2026-01-02T01:00+09:00",
                                 "https://github.com/example/repo/pull/1"]])
    report = view.render(record)
    assert "|2026-01-01|" in report["issue"]
    assert "|100%|1/1|—|100%|" in report["progress"]


def test_missing_usage_and_reset(record):
    first = record["weekly"][0]
    record["weekly"] = [dict(at="2026-01-01T10:00Z", note="着手", progress="0%", missing="週次枠なし"),
                        dict(first, progress="5%"), dict(first, at="2026-01-03T10:00Z", used=8, progress="8%"),
                        dict(first, at="2026-01-05T10:00Z", reset="2026-01-11T10:00Z", used=1)]
    report = view.render(record)["usage"]
    assert "初回観測基準" in report and "|欠測|0%|—|" in report
    assert "|92%|8%|4|" in report and "|99%|20%|0|" in report


def test_previous_rows_cannot_disappear(record):
    before = view.render(record)
    for key in ("staff", "usage", "progress"):
        with pytest.raises(ValueError):
            hub.preserve(key, before[key], "erased")


def test_remote_refuses_foreign_or_repeated_sections(record, monkeypatch):
    issue = dict(id="id", number=7, parent=None, viewerDidAuthor=True, body="a", state="OPEN",
                 comments=dict(pageInfo=dict(hasNextPage=False), nodes=[]))
    record.pop("pr")
    record.pop("parent")
    monkeypatch.setattr(hub, "graph", lambda *a, **kw: dict(repository=dict(issue=issue)))
    remote = hub.Remote(record)
    assert remote.read() == {"issue": "a"}
    comment = dict(id="c", viewerDidAuthor=False, body="## WBS example")
    issue["comments"]["nodes"].append(comment)
    with pytest.raises(ValueError):
        remote.read()
    comment["viewerDidAuthor"] = True
    issue["comments"]["nodes"].append(deepcopy(comment))
    with pytest.raises(ValueError):
        remote.read()


def test_project_update_and_readback(record, monkeypatch):
    def data(status):
        item = dict(id="item", project=dict(id="board"), fieldValueByName=dict(name=status))
        board = dict(id="board", field=dict(id="field", options=[dict(id="go", name="In Progress")]))
        return dict(repository=dict(owner=dict(projectV2=board), issue=dict(
            projectItems=dict(pageInfo=dict(hasNextPage=False), nodes=[item]))))
    send = Mock(side_effect=[data("Todo"), {}, data("In Progress")])
    monkeypatch.setattr(hub, "graph", send)
    remote = hub.Remote(dict(record, previous_status="Todo"))
    assert remote.board("In Progress", True) == "matched"
    assert remote.reads == 2 and remote.writes == 1


def test_legacy_dates_keep_day_and_content(record):
    legacy = "|12/23 09:30 JST|93%|0%|0|着手|"
    hub.preserve("usage", legacy, "|2026-12-23 09:30 JST|93%|0%|0|着手|")
    with pytest.raises(ValueError):
        hub.preserve("usage", legacy, "|2026-12-24 09:30 JST|93%|0%|0|着手|")


def test_existing_pr_is_bound_to_the_reviewed_head(monkeypatch, record):
    issue = dict(id="id", number=7, parent=None, viewerDidAuthor=True, body="a", state="OPEN",
                 comments=dict(pageInfo=dict(hasNextPage=False), nodes=[]))
    pr = dict(id="pr", number=8, viewerDidAuthor=True, body="b", state="OPEN",
              baseRefName="main", headRepository=dict(nameWithOwner=hub.REPO), headRefOid="b"*40)
    monkeypatch.setattr(hub, "graph", lambda *a, **kw: dict(repository=dict(issue=issue, pullRequest=pr)))
    record.pop("parent")
    remote = hub.Remote(record)
    assert remote.read()["pr"] == "b"
    pr["headRefOid"] = "a"*40
    with pytest.raises(ValueError):
        remote.read()


def test_batch_read_matches_individual_and_rejects_conflicts(record, monkeypatch):
    rendered = view.render(record)
    previous = dict(progress=rendered["progress"].replace("## WBS ", "## 進捗判定　"),
                    staff=rendered["staff"].split("\n\n", 1)[1],
                    usage="週次枠 codex（共有）\n|01/02 01:00|96%|20%|0|着手|")
    issue = dict(id="id", number=7, parent=None, viewerDidAuthor=True, body="a", state="OPEN",
                 comments=dict(pageInfo=dict(hasNextPage=False), nodes=[
                     dict(id=k, body=v, viewerDidAuthor=True) for k,v in previous.items()]))
    second = dict(deepcopy(issue), number=9, id="second")
    pr = dict(id="pr", number=8, viewerDidAuthor=True, body="Refs #7\nRefs #9", state="OPEN",
              baseRefName="main", headRepository=dict(nameWithOwner=hub.REPO), headRefOid="b"*40)
    graph = Mock(return_value=dict(repository=dict(item7=issue,item9=second,pullRequest=pr)))
    monkeypatch.setattr(hub,"graph",graph)
    request = dict(pr=record["pr"],issues=[7,9])
    result = hub.inspect_batch(request)
    graph.assert_called_once()
    assert result["issues"]["7"] == {k:view.fingerprint(v) for k,v in dict(previous,issue="a").items()}
    request["expected"] = result
    assert hub.inspect_batch(request) == result
    with pytest.raises(ValueError):
        hub.inspect_batch(dict(request,issues=[7,7]))
    second["body"] = "another editor"
    with pytest.raises(ValueError):
        hub.inspect_batch(request)
    request.pop("expected")
    pr["body"] = "Refs #7\nRefs #90"
    with pytest.raises(ValueError):
        hub.inspect_batch(request)
    pr["body"] = "Refs #7\nRefs #9"
    comment = issue["comments"]["nodes"][-1]
    comment["body"] = previous["usage"].replace("20%", "30%")
    with pytest.raises(ValueError):
        hub.inspect_batch(request)
    comment["body"] = previous["usage"]
    issue["comments"]["nodes"].append(dict(id="copy",body=rendered["usage"],viewerDidAuthor=True))
    with pytest.raises(ValueError):
        hub.inspect_batch(request)


def test_migration_keeps_legacy_progress_and_usage():
    old = "## 進捗判定　2026-12-23（水）09:30 JST"
    hub.preserve("progress",old, "## WBS new\n### 2026-12-23（水）09:30 JST")
    with pytest.raises(ValueError):
        hub.preserve("progress",old,"## WBS new")
    legacy = "|12/23 09:30|93%|0%|0|着手|"
    hub.preserve("usage",legacy,"|2026-12-23 09:30 JST|93%|0%|0|着手|")
    with pytest.raises(ValueError):
        hub.preserve("usage",legacy,"|2026-12-23 09:30 JST|99%|0%|0|別|")
