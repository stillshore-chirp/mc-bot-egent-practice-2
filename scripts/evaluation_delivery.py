"""Render linked issue records from a reviewed, local milestone. Never close issues."""
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
import re
import sys
from zoneinfo import ZoneInfo

if __package__:
    from . import issue_acceptance as gate
else:
    import issue_acceptance as gate

ROLES = {"progress": "## WBS ", "staff": "## 担当実績", "usage": "## Codex週次残量と進捗"}
HEADERS = ("成果物・完了条件", "状況", "重み", "達成数/総数", "項目達成率", "加重進捗")


def need(condition):
    if not condition:
        raise ValueError


def fingerprint(body):
    return hashlib.sha256(body.replace("\r", "").strip().encode()).hexdigest()


def cell(value):
    need(isinstance(value, str) and value.strip() and not any(c in value for c in "|\r\n"))
    return value


def table(headers, rows):
    result = [headers, ["---"]*len(headers), *rows]
    need(all(len(row) == len(headers) for row in result))
    return "\n".join("|"+"|".join(map(cell, row))+"|" for row in result)


def percent(value):
    # Never round an incomplete result up to 100%.
    points = min(9999, round(value*100)) if value < 100 else 10000
    return str(points/100).removesuffix(".0")+"%"


def progress(stages):
    done = total = weight = 0
    score = Fraction(0)
    rows = []
    for title, mass, count, size, active in stages:
        need(all(type(v) is int for v in (mass, count, size)) and type(active) is bool)
        need(0 <= count <= size and size > 0 and mass > 0)
        weight += mass
        done += count
        total += size
        status = "済" if count == size else "対応中" if count or active else "未着手"
        share = Fraction(count, size)
        score += share * mass
        rows.append([title, status, f"{mass}%", f"{count}/{size}", percent(100*share), percent(mass*share)])
    need(weight == 100)
    rows.append(["合計", "済" if score == 100 else "対応中", "100%", f"{done}/{total}", "—", percent(score)])
    return table(HEADERS, rows), percent(score)


def staff(agents, skills):
    need(agents and skills)
    for _, model, _, _ in agents:
        need(re.fullmatch(r"gpt-[0-9]+(?:[.][0-9]+)*-[a-z0-9-]+ / (?:none|minimal|low|medium|high|xhigh|max|ultra)", model))
    need(len(set(row[0] for row in skills)) == len(skills))
    need(all(row[1] in {"公式", "私製", "サードパーティ製"} for row in skills))
    return (ROLES["staff"]+"\n\n"+table(["区分・名称", "LLM名・推論努力", "実際の担当範囲", "分担理由"], agents)
            +"\n\n"+table(["Skill", "分類", "概要・使用場面"], skills))


def instant(value):
    at = datetime.fromisoformat(value.replace("Z", "+00:00"))
    need(at.tzinfo is not None)
    return at.astimezone(ZoneInfo("Asia/Tokyo"))


def usage(entries, score):
    need(entries)
    rows, windows = [], []
    previous = reset = baseline = None
    for i, entry in enumerate(entries):
        at = instant(entry["at"])
        need(previous is None or previous < at)
        previous = at
        when = at.strftime("%Y-%m-%d %H:%M JST")
        note = entry["note"]
        pct = score if i == len(entries)-1 else entry["progress"]
        need(re.fullmatch(r"(?:100|[0-9]{1,2}(?:[.][0-9]{1,2})?)%", pct))
        used = entry.get("used")
        left, delta = "欠測", "—"
        if used is not None:
            need(type(used) is int and 0 <= used <= 100 and entry["minutes"] == 10080)
            end = instant(entry["reset"])
            need(at < end)
            if end != reset:
                label = "初回観測基準" if i and not windows else "基準"
                baseline = used
                reset = end
                windows.append(f"{label} {when}、リセット予定 {end:%Y-%m-%d %H:%M} JST。")
            left, delta = f"{100-used}%", str(used-baseline)
        else:
            note = "get_usage_limits 欠測。"+cell(entry["missing"])+"。"+note
        rows.append([when, left, pct, delta, note])
    return (ROLES["usage"]+"\n\ncodex 10,080分枠。get_usage_limits の共有枠で単独消費に帰属しない。"
            +"\n\n"+"\n\n".join(windows)+"\n\n"
            +table(["日時", "週次残量", "加重進捗", "基準からの残量減少（ポイント）", "備考"], rows))


def acceptance(number, body, proof):
    need("## 受入照合" not in body)
    checked = re.findall(r"^- \[([ xX])\] +(.+)$", gate.section(body, "受入条件"), re.M)
    count = sum(flag != " " for flag, _ in checked)
    if proof:
        need(len(checked) == len(proof["rows"]) and count == len(checked))
        contract = gate.section(body, "受入契約")
        category = gate.field(contract, "区分")
        env = gate.environment(contract, category)
        extra = ""
        if category != "運用":
            for key, label in (("unit", "単体試験"), ("paper", "隔離試験"), ("live", "通常観測")):
                extra += "\n" + label + "　" + cell(proof.get(key))
            if proof["live"] == "別原因":
                extra += "\n別因根拠　" + cell(proof.get("other"))
        rows = []
        for (_, name), (before, after, when, link) in zip(checked, proof["rows"]):
            observed = instant(when).astimezone(timezone.utc).date()
            need(observed <= datetime.now(timezone.utc).date())
            rows.append([name, env,
                         before, after, observed.isoformat(), link, "合格"])
        body += (f"\n\n## 受入照合\n\n表の確認日はUTC。\n\n対象　#{number}\n版　"
                 +cell(proof["revision"])+"\n残件　0\n反証確認　"+cell(proof["counter"])
                 +"\n継続結果　"+cell(proof["continued"])+extra+"\n\n"
                 +table(["条件", "環境", "変更前", "変更後", "確認日", "根拠", "判定"], rows))
    need(bool(proof) == (count == len(checked)))
    # Parent completion additionally needs the live child set. Do not synthesize it.
    gate.check_issue(number, body, bool(proof))
    return body, f"{count}/{len(checked)}"


def render(record):
    n = record["issue"]
    need(type(n) is int and n > 0)
    body, accepted = acceptance(n, record["body"].strip(), record.get("proof"))
    matrix, score = progress(record["stages"])
    need((score == "100%") == bool(record.get("proof")))
    at = instant(record["weekly"][-1]["at"])
    day = "月火水木金土日"[at.weekday()]
    wbs = (ROLES["progress"]+f"{at:%Y-%m-%d}（{day}）{at:%H:%M} JST\n\n"+matrix+
           "\n\n受入"+accepted+"。"+cell(record["evidence"]))
    if record.get("history"):
        history = "\n\n".join("### "+cell(when)+"\n"+cell(note) for when, note in record["history"])
        wbs += "\n\n<details><summary>過去の判定</summary>\n\n"+history+"\n</details>"
    result = dict(issue=body, progress=wbs, staff=staff(record["agents"], record["skills"]),
                  usage=usage(record["weekly"], score))
    if record.get("pr"):
        pr = record["pr"]
        need(type(pr["number"]) is int and pr["number"] > 0 and pr["number"] != n)
        need(re.fullmatch("[0-9a-f]{40}", pr["head"]))
        result["pr"] = f"Refs #{n}\n\n"+pr["body"].strip()
        gate.check_pr([result["pr"]])
    if record.get("parent"):
        parent = record["parent"]
        need(type(parent) is int and parent > 0 and parent != n)
        need(re.search(fr"#{parent}(?![0-9])", body))
    if record.get("status"):
        need(record["status"] in ("Todo", "In Progress", "In Review", "Done"))
        need(record["status"] != "Done" or score == "100%")
    for value in result.values():
        need(len(value) <= 65000 and not re.search(
            r"/Users/|/private/|gh[pousr]_|sk-[A-Za-z0-9]{12}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", value))
    return result


if __name__ == "__main__":
    try:
        output = render(json.load(sys.stdin))
        print(json.dumps(output, ensure_ascii=False))
    except Exception:
        sys.exit("Invalid milestone. Check evidence and fields.")
