"""Read-only checks. Never infer completion from a PR, a test run or a checklist."""
import argparse
import json
import os
import re
import subprocess
import sys
from datetime import date
from pathlib import Path

AUTO = re.compile(
    r"\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\b\s*:?\s*"
    r"(?:(?:[\w.-]+/[\w.-]+)?#\d+|https?://github\.com/[^/]+/[^/]+/issues/\d+)", re.I
)
MISSING = re.compile(r"^(?:（.*）|未確認|不明|なし|TODO|TBD|[-—…]+)$", re.I)
BLOCKED = re.compile(r"未確認|未達|未実証|未観測|未検証|未解決|未実施|確認待ち|未判定|未完了")


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def section(body, key):
    blocks = re.split(r"^## +(.+?) *$", body, flags=re.M)
    require(blocks[1::2].count(key) == 1, key + " の欠落または重複")
    return blocks[2::2][blocks[1::2].index(key)].strip()


def field(text, name):
    values = re.findall(r"^" + name + r"[ 　]+([^\n]+)$", text, flags=re.M)
    require(len(values) == 1 and values[0].strip() and not MISSING.fullmatch(values[0].strip()),
            name + " を具体化してください")
    return values[0].strip()


def check_issue(number, body, complete=False, children=()):
    body = re.sub(r"<!--.*?-->", "", body.replace("\r", ""), flags=re.S)
    contract = section(body, "受入契約")
    kind = field(contract, "区分")
    require(kind in ("親", "行動", "運用"), "区分を選んでください")
    for key in ("成果", "条件", "観測", "失敗", "継続"):
        field(contract, key)
    criteria = re.findall(r"^- \[([ xX])\] +(.+)$", section(body, "受入条件"), re.M)
    goals = [goal.strip() for _, goal in criteria]
    require(goals and len(set(goals)) == len(goals) and
            all(g and not MISSING.fullmatch(g) for g in goals), "固有の受入条件が必要です")
    if not complete and not all(mark.lower() == "x" for mark, _ in criteria):
        return
    require(all(mark.lower() == "x" for mark, _ in criteria), "未達の受入条件")
    require(kind != "親" or children, "子課題の情報なし")
    require(all(c["state"] == "closed" and c.get("state_reason") == "completed"
                for c in children), "子課題が未受入")
    result = section(body, "受入照合")
    require(field(result, "対象") == f"#{number}", "別課題の判定")
    require(re.fullmatch("[0-9a-f]{40}", field(result, "版")), "検証版が必要です")
    require(field(result, "残件") == "0", "残件あり")
    for key in ("反証確認", "継続結果"):
        require(not BLOCKED.search(field(result, key)), key + " が未確認")
    rows = [line.strip("|").split("|") for line in result.splitlines() if line.startswith("|")]
    require(len(rows) == len(goals) + 2 and rows[0] ==
            ["条件", "環境", "変更前", "変更後", "確認日", "根拠", "判定"], "各条件に照合行が必要です")
    for goal, row in zip(goals, rows[2:]):
        require(len(row) == 7, "照合行の列数が不正")
        label, env, before, after, observed, link, passed = map(str.strip, row)
        require(label == goal and passed == "合格", "条件名または判定が不一致")
        require(env == ("運用" if kind == "運用" else "通常ワールド"), "検証環境が不一致")
        require(before and after and before != after and not MISSING.fullmatch(after)
                and not BLOCKED.search(after), "前後の実測が不足")
        require(date.fromisoformat(observed) <= date.today(), "未来の確認日")
        require(re.fullmatch(r"https://github\.com/[^/]+/[^/]+/\S+", link), "証拠への直接リンクが必要です")


def check_pr(messages):
    for text in messages:
        require(not AUTO.search(text), "自動終了指定を外し、Refs と個別の受入照合を使用してください")


def api(path):
    result = subprocess.run(["gh", "api", path], capture_output=True, timeout=30)
    require(result.returncode == 0, "GitHubの読み戻し失敗")
    return json.loads(result.stdout)


def verify_remote(repo, number, complete):
    path = f"repos/{repo}/issues/{number}"
    issue = api(path)
    require(issue["number"] == number and "pull_request" not in issue, "Issue番号不一致")
    children = []
    # Retrieve all pages. Never assume an absent summary means zero children.
    if complete or issue["state"] == "closed" or "## 受入照合" in (issue["body"] or ""):
        complete = True
        for page in range(1, 12):
            batch = api(path + f"/sub_issues?per_page=100&page={page}")
            children.extend(batch)
            if len(batch) < 100:
                break
        else:
            raise ValueError("子課題の取得未完了")
        require(len(children) == issue.get("sub_issues_summary", {}).get("total", len(children)),
                "子課題の件数不一致")
    check_issue(number, issue["body"] or "", complete, children)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--issue", type=int)
    parser.add_argument("--complete", action="store_true")
    args = parser.parse_args()
    repo = os.environ.get("GITHUB_REPOSITORY", "stillshore-chirp/mc-bot-egent-practice-2")
    if args.issue:
        verify_remote(repo, args.issue, args.complete)
        return
    data = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    if "issue" in data:
        issue = data["issue"]
        if issue.get("state_reason") != "not_planned":
            verify_remote(repo, issue["number"], issue["state"] == "closed")
    else:
        pr = data["pull_request"]
        revs = pr["base"]["sha"] + ".." + pr["head"]["sha"]
        log = subprocess.run(["git", "log", "--format=%B", revs], capture_output=True)
        require(log.returncode == 0, "コミット取得失敗")
        check_pr([pr["title"], pr["body"] or "", log.stdout.decode(errors="replace")])


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, TypeError, subprocess.SubprocessError) as error:
        # Never echo private bodies, CLI output, or invalid field values.
        print("Issue acceptance failed:", str(error) if type(error) is ValueError
              and not str(error).startswith("Invalid") else "input or API error", file=sys.stderr)
        sys.exit(1)
