"""Suggest repository authorities, keeping environment and task instructions mandatory."""
import json
from pathlib import Path
import re
import subprocess
import sys

if __package__:
    from .classify_verification_inputs import classify_paths
    from .evaluation_codex import PrivateParser
else:
    from classify_verification_inputs import classify_paths
    from evaluation_codex import PrivateParser


# Identify links, not copies of their instructions. Keep each condition attached
# to its own destination even if the table is reordered.
TARGETS = {
    "技術文書": "docs/documentation-structure.md#図解の残し方",
    "描画": "docs/assets/rights.md",
    "起票": "docs/ai-governance/14-issue-quality-gate.md",
    "自律行動": "docs/ai-player-e2e.md#自律行動の複合再現試験",
    "検証": "evaluation/README.md",
    "製品の設計": "docs/agent-principles.md",
    "ルール配置": "docs/agent-harness.md",
    "実環境": ".agents/skills/production-investigation/SKILL.md",
    "ユーザーやBot": ".agents/skills/companion-conversation-inspection/SKILL.md",
    "GitHub上": ".agents/skills/github-delivery/SKILL.md",
    "gitへ": ".agents/skills/security-publication/SKILL.md",
    "rule": "docs/ai-governance/13-maintenance-policy.md",
}
BEHAVIOR = "docs/ai-governance/15-behavior-evidence.md"
ACTIONS = ("behavior", "live", "conversation", "assets", "governance", "documentation")


def authorities(root):
    def read(name):
        path = root / name
        if path.resolve() != path or not path.is_file():
            raise ValueError("authority")
        return path.read_text(encoding="utf8")

    entry = read("AGENTS.md")
    result = {"AGENTS.md": len(entry.encode())}
    if entry.count("]("+BEHAVIOR+")") != 1:
        raise ValueError("behavior")
    result[BEHAVIOR] = len(read(BEHAVIOR).encode())
    for line in entry.splitlines():
        if not line.startswith("|") or line.startswith(("|---", "| 作業対象")):
            continue
        cells = [c.strip() for c in line.strip("|").split("|")]
        if len(cells) != 2:
            raise ValueError("table")
        labels = [k for k in TARGETS if cells[0].startswith(k)]
        links = re.findall(r"\]\(([^)]+)\)", line)
        if len(labels) != 1 or links != [TARGETS[labels[0]]]:
            raise ValueError("conflict")
        name, _, heading = links[0].partition("#")
        if name in result:
            raise ValueError("duplicate")
        text = read(name)
        if heading and len(re.findall(r"^#+ +"+re.escape(heading)+r"$", text, re.M)) != 1:
            raise ValueError("heading")
        result[name] = len(text.encode())
    if len(result) != len(TARGETS)+2:
        raise ValueError("missing")
    return result


def guide(root, paths, actions=()):
    sizes = authorities(root.resolve())
    paths, tasks = set(paths), set(actions)
    if tasks.difference(ACTIONS):
        raise ValueError("activity")
    classification = classify_paths(paths)
    selected = {"AGENTS.md", BEHAVIOR, *(TARGETS[k] for k in ("起票", "GitHub上", "gitへ", "検証"))}
    changed = paths.intersection(sizes)
    selected.update(changed)
    if classification["governance"]:
        tasks.add("governance")
    for name in paths:
        if name in {"src/control/room.ts", "src/control/dialogue.ts", "src/control/model.ts",
                    "src/player/store.ts", "scripts/conversation_monitor.py"}:
            tasks.add("conversation")
        if name in {"scripts/question-monitor.ts", "src/control/question-health.ts"}:
            tasks.add("live")
        if name.endswith((".md", ".mdc")):
            tasks.add("documentation")
        if name.startswith(("src/", "tests/e2e/", "scripts/behavior", "tests/unit/")):
            tasks.add("behavior")
        if (name.startswith(("src/dashboard/", "assets/", "docs/assets/", "public/"))
                or name.endswith((".png", ".svg", ".webp", ".jpg", ".woff2"))
                or name in ("package.json", "package-lock.json")):
            tasks.add("assets")
    if "conversation" in tasks or "behavior" in tasks:
        tasks.add("live")
    for task, names in {
        "behavior": ("自律行動", "製品の設計"), "conversation": ("ユーザーやBot",),
        "live": ("実環境",), "assets": ("描画",), "documentation": ("技術文書",),
        "governance": ("ルール配置", "rule"),
    }.items():
        if task in tasks:
            selected.update(TARGETS[key].partition("#")[0] for key in names)
    broad = (not paths or not classification["classification_ok"] or
             any(Path(p).name == "AGENTS.md" for p in paths))
    if broad:
        selected = set(sizes)
    return dict(authorities=sorted(selected), changed=sorted(changed), broad=broad,
                bytes=sum(sizes[k] for k in selected), all_bytes=sum(sizes.values()),
                manual=["environment", "nested", "activities"])


def changes(base, head=None):
    def git(*args):
        out = subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL, timeout=15)
        return set(filter(None, out.decode().split("\0")))
    if not all(re.fullmatch("[0-9a-f]{40}", rev) for rev in (base, head or base)):
        raise ValueError("revision")
    diff = git("diff", "--no-renames", "--name-only", "-z", base, *([head] if head else []), "--")
    return diff if head else diff | git("ls-files", "--others", "--exclude-standard", "-z")


def main():
    parser = PrivateParser()
    parser.add_argument("--base", required=True)
    parser.add_argument("--head")
    parser.add_argument("--activity", action="append", choices=ACTIONS, default=[])
    args = parser.parse_args()
    try:
        if __package__:
            from .validate_governance import validate_repository
        else:
            from validate_governance import validate_repository
        root = Path.cwd()
        validate_repository(root)
        print(json.dumps(guide(root, changes(args.base, args.head), args.activity), ensure_ascii=False))
    except Exception:
        sys.exit("Check mandatory instructions, governance validation, links and comparison base.")


if __name__ == "__main__":
    main()
