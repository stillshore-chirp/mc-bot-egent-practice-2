#!/usr/bin/env python3
"""Classify changed paths into the smallest safe CI gate set."""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
from pathlib import Path
import subprocess
import sys
from typing import Iterable


GATES = ("product", "governance", "workflow_contract")


def _matches(path: str, patterns: Iterable[str]) -> bool:
    return any(fnmatch.fnmatchcase(path, pattern) for pattern in patterns)


WORKFLOW_PATTERNS = (
    ".github/workflows/**",
    "scripts/classify_verification_inputs.py",
    "scripts/selected-tests.ts",
    "scripts/verification.py",
    "tests/governance/test_verification_inputs.py",
    "tests/governance/test_workflow_contract.py",
)

GOVERNANCE_PATTERNS = (
    "AGENTS.md",
    "**/AGENTS.md",
    "CLAUDE.md",
    ".agents/**",
    ".claude/**",
    ".cursor/**",
    ".github/ISSUE_TEMPLATE/**",
    ".github/pull_request_template.md",
    "docs/agent-harness.md",
    "docs/operations.md",
    "docs/ai-player-e2e.md",
    "docs/agent-principles.md",
    "docs/documentation-structure.md",
    "docs/security-publication-checklist.md",
    "docs/ai-governance/**",
    "requirements-agent-harness.txt",
    "scripts/validate_governance.py",
    "scripts/issue_acceptance.py",
    "scripts/behavior_history.py",
    "scripts/behavior_summary.py",
    "scripts/behavior_ci.py",
    "scripts/behavior_workflow.py",
    "scripts/movement_monitor.py",
    "scripts/quality_monitor.py",
    "scripts/contact_monitor.py",
    "scripts/conversation_monitor.py",
    "scripts/repair_monitor.py",
    "scripts/prospect_monitor.py",
    "scripts/approach_monitor.py",
    "scripts/life_window.py",
    "scripts/test_life_window.py",
    "scripts/evaluation_*.py",
    "scripts/decision_trials.py",
    "scripts/verify_task_skills.py",
    "scripts/validate_agent_frontmatter.py",
    "scripts/verify-agent-harness.sh",
    "tests/governance/**",
)

RETIRED_DASHBOARD_PATTERNS = (
    "dashboard/**",
    "src/dashboard/**",
    "src/trace/**",
    "tests/browser/**",
    "tests/e2e/dashboard-live.ts",
    "playwright.config.ts",
    "vite.config.ts",
    "tsconfig.dashboard.json",
    "dashboard/package.json",
)

PRODUCT_PATTERNS = (
    "NOTICE.md",
    "docs/assets/**",
    "scripts/check_assets.py",
    "tests/governance/test_assets.py",
    "scripts/review-dashboard.mjs",
    "docs/observation-examples/view-sentries.png",
    "docs/observation-examples/plant-stages.png",
    "docs/observation-examples/grass-passage.png",
    ".npmrc",
    ".nvmrc",
    "src/**",
    "scripts/*.ts",
    "scripts/verification.py",
    "scripts/behavior_ci.py",
    "scripts/behavior_workflow.py",
    "tests/governance/test_evaluation_import.py",
    "tests/**/*.test.ts",
    "tests/*.test.ts",
    "evaluation/**",
    "docs/evaluation/**",
    "docs/research/decision-interruption.md",
    "docs/research/death-evidence.md",
    "docs/research/life-outcomes.md",
    "scripts/evaluation_*.py",
    "scripts/decision_trials.py",
    "scripts/render-observation.sh",
    "scripts/render-observation.swift",
    "server/tree-guard/**",
    "docs/base-construction.md",
    "docs/building-protection.md",
    "docs/delivery-storage.md",
    "tests/unit/**",
    "tests/support/**",
    "tests/integration/**",
    "tests/e2e/**",
    "tests/browser/**",
    "README.md",
    ".env.example",
    ".gitignore",
    ".prettierignore",
    "config/**",
    "docs/architecture.md",
    "docs/dashboard.md",
    "docs/dashboard/**",
    "docs/behavior-memory-e2e.md",
    "docs/mc-bot-skills.md",
    "docs/memory.md",
    "docs/minecraft-26-3.md",
    "docs/minecraft-26-1.md",
    "docs/player-body.md",
    "docs/autonomous-player.md",
    "docs/ai-player-e2e.md",
    "docs/observation-examples/ascent.webp",
    "docs/observation-examples/circuit.webp",
    "docs/observation-examples/control-activity.png",
    "docs/observation-examples/control-after.png",
    "docs/observation-examples/control-before.png",
    "docs/observation-examples/mission-before.png",
    "docs/observation-examples/answer-before.png",
    "docs/observation-examples/answer-after.png",
    "docs/observation-examples/orders-before.png",
    "docs/observation-examples/orders-after.png",
    "docs/observation-examples/shortage-before.png",
    "docs/observation-examples/shortage-after.png",
    "docs/observation-examples/chat-before.png",
    "docs/observation-examples/chat-after.png",
    "docs/observation-examples/chat-grouped.png",
    "docs/observation-examples/chat-reply.png",
    "docs/observation-examples/task-list-before.png",
    "docs/observation-examples/task-list-after.png",
    "docs/observation-examples/task-list-answer.png",
    "docs/observation-examples/mission-after.png",
    "docs/observation-examples/terrain-before.png",
    "docs/observation-examples/terrain-after.png",
    "docs/observation-examples/map-before.png",
    "docs/observation-examples/map-after.png",
    "docs/observation-examples/goal-before.png",
    "docs/observation-examples/goal-after.png",
    "docs/observation-examples/goal-handoff-before.png",
    "docs/observation-examples/goal-handoff-after.png",
    "docs/observation-examples/idle-activity.png",
    "docs/observation-examples/idle-upkeep.png",
    "docs/observation-examples/upkeep-wait-old.png",
    "docs/observation-examples/upkeep-wait-new.png",
    "docs/observation-examples/decision-monitor.png",
    "docs/observation-examples/decision-pages-before.png",
    "docs/observation-examples/decision-pages-after.png",
    "docs/observation-examples/material-question-before.png",
    "docs/observation-examples/material-question-after.png",
    "docs/observation-examples/route-before.png",
    "docs/observation-examples/route-after.png",
    "docs/observation-examples/route-live.gif",
    "docs/observation-examples/expedition-sleep.png",
    "docs/observation-examples/expedition-mine.png",
    "docs/observation-examples/expedition-manual.png",
    "docs/observation-examples/expedition-route.png",
    "docs/observation-examples/route-desk.png",
    "docs/observation-examples/route-desk.gif",
    "docs/observation-examples/route-normal.png",
    "docs/observation-examples/route-layers.png",
    "docs/observation-examples/herd-before.png",
    "docs/observation-examples/herd-after.png",
    "docs/observation-examples/daily-empty.png",
    "docs/observation-examples/daily-provision.png",
    "docs/observation-examples/daily-iron.png",
    "docs/observation-examples/daily-escape.png",
    "docs/observation-examples/farm-growing.png",
    "docs/observation-examples/farm-replanted.png",
    "docs/observation-examples/sleep-wait.png",
    "docs/observation-examples/slept.png",
    "docs/observation-examples/control-layers.png",
    "docs/observation-examples/control-npcs.png",
    "docs/observation-examples/control-solid.png",
    "docs/observation-examples/control-deck.png",
    "docs/observation-examples/control-prior.png",
    "docs/observation-examples/control-roof.png",
    "docs/observation-examples/control-all.png",
    "docs/observation-examples/control-cut.png",
    "docs/observation-examples/control-items.png",
    "docs/observation-examples/control-foundation.png",
    "docs/observation-examples/control-gateway.png",
    "docs/observation-examples/control-theme.png",
    "docs/observation-examples/crossing.webp",
    "docs/observation-examples/door-closed.png",
    "docs/observation-examples/door-open.png",
    "docs/observation-examples/defense.webp",
    "docs/observation-examples/kit-back.png",
    "docs/observation-examples/kit-bag.png",
    "docs/observation-examples/kit-chat.png",
    "docs/observation-examples/kit-eye.png",
    "docs/observation-examples/magma.webp",
    "docs/observation-examples/view-animals.png",
    "docs/observation-examples/view-day.png",
    "docs/observation-examples/view-figures.png",
    "docs/observation-examples/view-items.png",
    "docs/observation-examples/view-materials.png",
    "docs/observation-examples/view-night.png",
    "docs/observation-examples/recovery.webp",
    "docs/observation-examples/night-rest-check.jpg",
    "docs/observation-examples/patrol-check.jpg",
    "docs/observation-examples/refuge.webp",
    "docs/observation-examples/return.webp",
    "docs/observation-examples/supplies.webp",
    "docs/observation-examples/timber-check.jpg",
    "docs/observation-examples/dawn-rest-check.jpg",
    "docs/observation-examples/sheltered-rest-check.jpg",
    "docs/observation-examples/meal-check.jpg",
    "docs/observation-examples/release-check.jpg",
    "docs/observation-examples/pursuit-check.jpg",
    "docs/observation-examples/supply-contact.jpg",
    "docs/observation-examples/potion-check.jpg",
    "docs/observation-examples/bank-shots-check.jpg",
    "docs/observation-examples/respawn-check.jpg",
    "docs/observation-examples/sentry-check.jpg",
    "docs/observation-examples/bank-check.jpg",
    "docs/observation-examples/victory.webp",
    "docs/observation-examples/workshop.webp",
    "docs/simplification.md",
    "docs/operations.md",
    "docs/testing.md",
    "docs/development-cycle.md",
    "package.json",
    "package-lock.json",
    "dashboard/**",
    "src/dashboard/**",
    "src/trace/**",
    "eslint.config.js",
    "playwright.config.ts",
    "tsconfig.json",
    "tsconfig.*.json",
    "vitest.config.ts",
    "vite.config.ts",
)


def classify_paths(paths: Iterable[str], *, full: bool = False) -> dict[str, object]:
    normalized = sorted({path.strip("/") for path in paths if path.strip("/")})
    selected = {gate: full for gate in GATES}
    unknown: list[str] = []

    for path in normalized:
        known = False
        if _matches(path, WORKFLOW_PATTERNS):
            selected = {gate: True for gate in GATES}
            known = True
        if _matches(path, GOVERNANCE_PATTERNS):
            selected["governance"] = True
            known = True
        if _matches(path, PRODUCT_PATTERNS):
            selected["product"] = True
            known = True
        if _matches(path, RETIRED_DASHBOARD_PATTERNS):
            selected["product"] = True
            known = True
        if not known:
            unknown.append(path)

    if unknown:
        # An unregistered path is a classifier defect. Select every gate as the
        # safe diagnostic profile, but keep classification_ok false so the
        # aggregate gate cannot pass silently.
        selected = {gate: True for gate in GATES}

    # Only exclude known non-code inputs. Keep distribution and compiler
    # readback paired; either both run or neither can have changed.
    broad = full or bool(unknown) or not normalized
    code = broad or any(not _matches(path, ("README.md", "docs/**/*.md", "docs/*.md"))
                        for path in normalized)
    distribution = broad or any(not _matches(path, ("README.md", "docs/*.md",
                         "tests/unit/*.ts", "tests/integration/*.ts", "tests/support/*.ts"))
                         for path in normalized)
    return {
        "code": code,
        "distribution": distribution,
        "classification_ok": not unknown,
        **selected,
        "changed_paths": normalized,
        "unknown_paths": unknown,
    }


def changed_paths(base: str, head: str) -> list[str]:
    command = [
        "git",
        "diff",
        "--name-only",
        "--no-renames",
        "-z",
        f"{base}...{head}",
        "--",
    ]
    completed = subprocess.run(command, check=True, capture_output=True)
    return [item.decode("utf-8") for item in completed.stdout.split(b"\0") if item]


def _write_github_output(result: dict[str, object], output_path: Path) -> None:
    lines: list[str] = []
    for key in ("classification_ok", "code", "distribution", *GATES):
        lines.append(f"{key}={str(result[key]).lower()}")
    lines.append(f"unknown_paths={json.dumps(result['unknown_paths'], ensure_ascii=False)}")
    output_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base")
    parser.add_argument("--head")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--paths", nargs="*")
    parser.add_argument("--github-output", action="store_true")
    args = parser.parse_args()

    try:
        if args.full:
            result = classify_paths([], full=True)
        elif args.paths is not None:
            result = classify_paths(args.paths)
        elif args.base and args.head:
            result = classify_paths(changed_paths(args.base, args.head))
        else:
            parser.error("use --full, --paths, or both --base and --head")
    except (OSError, subprocess.CalledProcessError, UnicodeDecodeError) as exc:
        result = classify_paths(["<diff-error>"])
        result["error"] = type(exc).__name__

    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    if args.github_output:
        output = os.environ.get("GITHUB_OUTPUT")
        if not output:
            print("GITHUB_OUTPUT is required with --github-output", file=sys.stderr)
            return 2
        _write_github_output(result, Path(output))
    return 0 if result["classification_ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
