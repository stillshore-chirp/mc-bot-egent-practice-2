"""Read-only checks. Never infer completion from a PR, a test run or a checklist."""
import argparse
import base64
import functools
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import date, datetime, timezone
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


def environment(contract, kind, *, legacy=False):
    # Historical records without a scope were always verified in the live world.
    declared = re.search(r"^実証(?:[ 　]|$)", contract, re.M)
    if kind == "運用":
        require(not declared, "運用の成果と行動の実証は分けてください")
        return "運用"
    if legacy and not declared:
        return "通常ワールド"
    value = field(contract, "実証")
    require(value in ("通常ワールド", "隔離ワールド"), "実証環境を選んでください")
    return value


def independent_children(result):
    if not re.search(r"^独立追跡(?:[ 　]|$)", result, re.M):
        return set()
    ids = field(result, "独立追跡")
    require(re.fullmatch(r"#[1-9]\d*(?: +#[1-9]\d*)*", ids), "独立追跡の番号が不正")
    require(not BLOCKED.search(field(result, "分離理由")), "分離理由が未確認")
    numbers = {int(x[1:]) for x in ids.split()}
    require(len(numbers) == len(ids.split()), "独立追跡の重複")
    return numbers


def check_issue(number, body, complete=False, children=(), *, legacy=True):
    body = re.sub(r"<!--.*?-->", "", body.replace("\r", ""), flags=re.S)
    contract = section(body, "受入契約")
    kind = field(contract, "区分")
    require(kind in ("親", "行動", "運用"), "区分を選んでください")
    expected = environment(contract, kind, legacy=legacy)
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
    result = section(body, "受入照合")
    independent = independent_children(result)
    require(not independent or kind != "運用" and independent <= {c["number"] for c in children},
            "独立追跡は直下の行動関係に限定")
    for child in children:
        if child.get("number") in independent:
            rel = relation(child["body"], True)
            require(rel["parent"] == number and number not in rel["blocks"],
                    "直接阻害を独立追跡にできません")
        else:
            require(child["state"] == "closed" and child.get("state_reason") == "completed",
                    "子課題が未受入")
    if expected == "隔離ワールド" or re.search(r"^実証[ 　]", contract, re.M):
        for key in ("単体試験", "隔離試験"):
            value = field(result, key)
            require(not BLOCKED.search(value) and not re.search(r"不合格|省略|対象外|失敗のみ|^失敗$", value),
                    key + " の実証が不足")
        live = field(result, "通常観測")
        if live == "別原因":
            require(not BLOCKED.search(field(result, "別因根拠")), "別原因の根拠が不足")
        require(live == "改善確認" or expected == "隔離ワールド" and live in ("機会なし", "別原因"),
                "通常運転での反証または通常固有の成果が未確認")
    require(field(result, "対象") == f"#{number}", "別課題の判定")
    require(re.fullmatch("[0-9a-f]{40}", field(result, "版")), "検証版が必要です")
    require(field(result, "残件") == "0", "残件あり")
    for key in ("反証確認", "継続結果"):
        require(not BLOCKED.search(field(result, key)), key + " が未確認")
    rows = [line.strip("|").split("|") for line in result.splitlines() if line.startswith("|")]
    require(len(rows) == len(goals) + 2 and rows[0] ==
            ["条件", "環境", "変更前", "変更後", "確認日", "根拠", "判定"], "各条件に照合行が必要です")
    today = datetime.now(timezone.utc).date()
    for goal, row in zip(goals, rows[2:]):
        require(len(row) == 7, "照合行の列数が不正")
        label, env, before, after, observed, link, passed = map(str.strip, row)
        require(label == goal and passed == "合格", "条件名または判定が不一致")
        require(env == expected, "検証環境が不一致")
        if expected == "隔離ワールド":
            require(not MISSING.fullmatch(before) and not BLOCKED.search(before), "変更前の再現が不足")
        require(before and after and before != after and not MISSING.fullmatch(after)
                and not BLOCKED.search(after), "前後の実測が不足")
        require(date.fromisoformat(observed) <= today, "未来の確認日")
        require(re.fullmatch(r"https://github\.com/[^/]+/[^/]+/\S+", link), "証拠への直接リンクが必要です")


def check_pr(messages):
    for text in messages:
        require(not AUTO.search(text), "自動終了指定を外し、Refs と個別の受入照合を使用してください")


def api(path):
    result = subprocess.run(["gh", "api", path], capture_output=True, timeout=30)
    require(result.returncode == 0, "GitHubの読み戻し失敗")
    return json.loads(result.stdout)


def relation(body, required):
    text = re.sub(r"<!--.*?-->", "", body.replace("\r", ""), flags=re.S)
    if not required and not re.search(r"^## 行動関係 *$", text, re.M):
        return None
    fields = section(text, "行動関係")
    scope = field(fields, "責務")
    require(scope in ("目標", "派生", "計測"), "責務が不正")

    def refs(name):
        value = field(fields, name)
        if value == "該当なし":
            return []
        require(re.fullmatch(r"#[1-9]\d*(?: +#[1-9]\d*)*", value), "番号形式が不正")
        numbers = [int(x[1:]) for x in value.split()]
        require(len(set(numbers)) == len(numbers), "同一課題の重複")
        return numbers

    parent = refs("主親")
    require(len(parent) == int(scope != "目標"), "主親を一つ指定してください")
    source = refs("発見元")
    require(scope == "目標" or source, "発見元なし")
    field(fields, "判定根拠")
    return dict(parent=parent[0] if parent else None, source=source,
                blocks=refs("直接阻害"), related=refs("関連"), scope=scope)


def child_list(path, issue):
    children = []
    for page in range(1, 12):
        batch = api(path + f"/sub_issues?per_page=100&page={page}")
        require(isinstance(batch, list) and len(batch) <= 100, "子課題の取得未完了")
        children.extend(batch)
        if len(batch) < 100:
            break
    else:
        raise ValueError("子課題の取得未完了")
    require(len(children) == issue["sub_issues_summary"]["total"] ==
            len({child["number"] for child in children}), "子課題の件数不一致")
    return children


def ancestry(repo, number, board=False):
    owner, name = repo.split("/")
    projects = """projectItems(first:100){pageInfo{hasNextPage} nodes{
        project{number} fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}
    }}""" if board else ""
    query = """query($owner:String!, $name:String!, $n:Int!){
      repository(owner:$owner,name:$name){issue(number:$n){
        number parent{number repository{nameWithOwner}} """ + projects + "}}}"
    result = subprocess.run(["gh", "api", "graphql", "-f", "query="+query, "-f", "owner="+owner,
                             "-f", "name="+name, "-F", "n="+str(number)], capture_output=True, timeout=30)
    require(result.returncode == 0, "所属の取得失敗")
    data = json.loads(result.stdout)
    require(not data.get("errors"), "所属の一部未取得")
    issue = data["data"]["repository"]["issue"]
    require(issue["number"] == number and "parent" in issue, "所属の照合失敗")
    if board:
        items = issue["projectItems"]
        require(not items["pageInfo"]["hasNextPage"], "Project取得未完了")
        values = [v["fieldValueByName"]["name"] for v in items["nodes"] if v["project"]["number"] == 9]
        require(len(values) == 1 and values[0] in ("In Progress", "In Review"), "着手状態と不一致")
    parent = issue["parent"]
    if parent is not None:
        require(parent["repository"]["nameWithOwner"] == repo, "別リポジトリの親")
        return parent["number"]


def full_input(revision):
    """Reproduce behavior-proof.ts on committed bytes. Never execute the referenced tree."""
    require(re.fullmatch("[0-9a-f]{40}", revision), "版の形式が不正")
    fixed = {".npmrc", ".nvmrc", "scripts/behavior-reuse.ts", "scripts/behavior_workflow.py",
             "scripts/behavior_ci.py", "package-lock.json", "package.json", "tsconfig.json",
             "scripts/behavior-proof.ts", "scripts/behavior-inputs.ts", "scripts/behavior-scenes.ts",
             "scripts/behavior-gate.ts", "scripts/run-behavior.ts",
             "scripts/patch-mineflayer-respawn-position-delay.ts"}
    tree = subprocess.check_output(["git", "ls-tree", "-rz", revision], stderr=subprocess.PIPE)
    files = {}
    for row in tree.split(b"\0"):
        if not row:
            continue
        meta, path = row.decode().split("\t", 1)
        mode, kind, oid = meta.split()
        if path in fixed or (re.fullmatch(r"(src|tests/e2e|config)/.*\.(?:[cm]?[jt]s|json|yaml|yml|toml)", path)
                             and not re.fullmatch(r"tests/e2e/behavior-[a-z]+\.json", path)
                             and not path.startswith("src/dashboard/")):
            require(mode in ("100644", "100755") and kind == "blob", "試験入力が通常ファイルではありません")
            files[path] = oid
    require(fixed <= files.keys(), "試験入力に不足")
    names = sorted(files, key=lambda name: name.encode("utf-16-be"))
    packed = subprocess.run(["git", "cat-file", "--batch"],
                            input="".join(files[name]+"\n" for name in names).encode(),
                            check=True, capture_output=True).stdout
    h = hashlib.sha256()
    offset = 0
    for name in names:
        start = packed.index(b"\n", offset)+1
        oid, kind, size = packed[offset:start].decode().split()
        end = start + int(size)
        require(oid == files[name] and kind == "blob" and packed[end:end+1] == b"\n", "入力の読取失敗")
        h.update(json.dumps([name, int(size)], separators=(",", ":"), ensure_ascii=False).encode())
        h.update(packed[start:end])
        offset = end + 1
    return h.hexdigest()


def check_integration(repo, evidence):
    digest = field(evidence, "総合試験入力")
    require(re.fullmatch(r"[0-9a-f]{64}", digest), "総合試験未照合")
    revision = field(evidence, "版")
    require(full_input(revision) == digest, "検証版の全体入力が不一致")
    obj = api(f"repos/{repo}/contents/tests/e2e/behavior-result.json?ref={revision}")
    result = json.loads(base64.b64decode(obj["content"]))
    run = result["result"]
    # Paper evidence contains integer measurements and ASCII fields. Match
    # the sorted JSON representation used by the runner before reading them.
    expected = result.pop("checksum", None)
    packed = json.dumps(result, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    require(hashlib.sha256(packed.encode()).hexdigest() == expected, "総合試験記録の改変")
    require(result["inputs"] == digest and
            run["status"] == "pass" and run["actions"] == ["ordeal"] and
            run["evidence"]["ordeal"]["worn"] > 0 and run["evidence"]["ordeal"]["rested"] and
            len(run["cleanup"]) == 9 and all(v is True for v in run["cleanup"].values()),
            "連続試験の版と結果が不一致")


def verify_remote(repo, number, complete, start=False):
    root = f"repos/{repo}/issues/"
    cache = {}
    parents = {}

    def read(n):
        if n not in cache:
            obj = api(root + str(n))
            require(obj["number"] == n and "pull_request" not in obj, "Issue番号不一致")
            cache[n] = obj
        return cache[n]

    def parent(n):
        if n not in parents:
            parents[n] = ancestry(repo, n, start and n == number)
        return parents[n]

    # Each child must be reachable from its parent. Read and validate all
    # pages once per parent, never carry the snapshot into a later check.
    @functools.cache
    def children_of(n):
        return child_list(root + str(n), read(n))

    def visit(n, done, chain, expected=None):
        require(n not in chain, "依存関係の循環")
        issue = read(n)
        text = issue["body"] or ""
        done = done or issue["state"] == "closed" or "## 受入照合" in text
        if not done:
            checks = re.findall(r"^- \[([ xX])\] +", section(text, "受入条件"), re.M)
            done = bool(checks) and all(v.lower() == "x" for v in checks)
        kind = field(section(text, "受入契約"), "区分")
        # Existing open issues can still be edited during migration. Starting
        # or completing work always requires the new contract.
        active = kind in ("親", "行動") and (n > 429 or start or done)
        rel = relation(text, active)
        if rel:
            require(parent(n) == rel["parent"], "主親とGitHubの所属が不一致")
            require(rel["scope"] != "計測" or kind == "運用", "行動を計測扱いにできません")
            for linked in set(rel["source"] + rel["related"] + rel["blocks"]):
                require(linked != n, "自己参照")
                read(linked)
            if rel["parent"]:
                require(any(c["number"] == n for c in children_of(rel["parent"])), "親から辿れません")
        if expected is not None:
            require(parent(n) == expected, "子からの所属が不一致")
        children = children_of(n) if done else []
        # Preserve old, closed live evidence. Reopened or newly accepted
        # actions declare their scope before completion.
        check_issue(n, text, done, children, legacy=n < 850 and (
            not done or issue["state"] == "closed"))
        if done:
            evidence = section(re.sub(r"<!--.*?-->", "", text, flags=re.S), "受入照合")
            independent = independent_children(evidence)
            if kind == "親" or (kind == "行動" and len(children) > len(independent)):
                for label in ("連続試行", "中断後の再開"):
                    require(not BLOCKED.search(field(evidence, label)), "連続運転の証拠不足")
                check_integration(repo, evidence)
            for child in children:
                require(child["url"] == "https://api.github.com/" + root + str(child["number"]),
                        "別リポジトリの子")
                child_id = child["number"]
                if child_id in independent:
                    # Only a leaf can be set aside. Never hide a dependency
                    # further down the tree or a direct block on any ancestor.
                    current = read(child_id)
                    rel = relation(current["body"], True)
                    require(not set(rel["blocks"]).intersection(chain | {n})
                            and not children_of(child_id),
                            "独立追跡に目標の阻害または子課題あり")
                    require(parent(child_id) == n and rel["parent"] == n, "独立追跡の所属が不一致")
                    continue
                visit(child_id, True, chain | {n}, n)

    visit(number, complete, set())
    # On reopen re-evaluate closed ancestors, even through open intermediates.
    seen = {number}
    p = parent(number)
    while p is not None:
        require(p not in seen, "親子関係の循環")
        seen.add(p)
        if read(p)["state"] == "closed":
            visit(p, True, set())
        p = parent(p)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--issue", type=int)
    parser.add_argument("--complete", action="store_true")
    parser.add_argument("--start", action="store_true")
    args = parser.parse_args()
    repo = os.environ.get("GITHUB_REPOSITORY", "stillshore-chirp/mc-bot-egent-practice-2")
    if args.issue:
        verify_remote(repo, args.issue, args.complete, args.start)
        return
    data = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    if "issue" in data:
        issue = data["issue"]
        if issue.get("state_reason") != "not_planned" or issue.get("parent_issue_url"):
            verify_remote(repo, issue["number"], issue["state"] == "closed")
    else:
        pr = data["pull_request"]
        revs = pr["base"]["sha"] + ".." + pr["head"]["sha"]
        log = subprocess.run(["git", "log", "--format=%B", revs], capture_output=True)
        require(log.returncode == 0, "コミット取得失敗")
        check_pr([pr["title"], pr["body"] or "", log.stdout.decode(errors="replace")])
        # An edit cannot remove the issue obligations of a scoped Paper run.
        # Compare committed bytes without installing or executing Node code.
        if data.get("action") == "edited" and "base" not in data.get("changes", {}):
            revision = subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip()
            anchor = json.loads(Path("tests/e2e/behavior-result.json").read_text())
            if anchor["inputs"] != full_input(revision):
                refs = re.findall(r"\bRefs\s+#([0-9]+)", pr["title"]+"\n"+(pr["body"] or ""), re.I)
                require(refs, "局所試験には課題の参照が必要です")
                for number in set(refs):
                    verify_remote(repo, int(number), False)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, TypeError, subprocess.SubprocessError) as error:
        # Never echo private bodies, CLI output, or invalid field values.
        print("Issue acceptance failed:", str(error) if type(error) is ValueError
              and not str(error).startswith("Invalid") else "input or API error", file=sys.stderr)
        sys.exit(1)
