from __future__ import annotations

from pathlib import Path
import re

import yaml


ROOT = Path(__file__).resolve().parents[2]
WORKFLOW_DIR = ROOT / ".github" / "workflows"
WORKFLOW = WORKFLOW_DIR / "ci.yml"


def load_workflow() -> dict[str, object]:
    return yaml.load(WORKFLOW.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)


def test_normal_pr_has_one_always_created_workflow() -> None:
    workflows = sorted(
        path.name for path in WORKFLOW_DIR.glob("*.yml")
        if "pull_request" in yaml.load(path.read_text(), Loader=yaml.BaseLoader)["on"]
    )
    acceptance = yaml.load((WORKFLOW_DIR / "acceptance.yml").read_text(), Loader=yaml.BaseLoader)
    assert set(acceptance["on"]) == {"issues"}
    assert "closed" in acceptance["on"]["issues"]["types"]
    assert set(acceptance["permissions"].values()) == {"read"}
    assert "python3 scripts/issue_acceptance.py" in WORKFLOW.read_text()

    assert workflows == ["ci.yml"]
    document = load_workflow()
    triggers = document["on"]
    assert "push" in triggers
    assert "pull_request" in triggers
    assert "paths" not in triggers["pull_request"]


def test_workflow_uses_classifier_selected_jobs_and_aggregate_gate() -> None:
    document = load_workflow()
    jobs = document["jobs"]

    assert set(jobs) == {
        "verification_scope",
        "product",
        "governance",
        "workflow_contract",
        "quality_gate",
    }
    assert jobs["quality_gate"]["name"] == "Quality gate (selected checks)"
    assert jobs["quality_gate"]["if"] == "always()"
    assert set(jobs["quality_gate"]["needs"]) == {
        "verification_scope",
        "product",
        "governance",
        "workflow_contract",
    }


def test_every_step_level_external_action_is_immutably_pinned() -> None:
    uses_lines = [
        line.strip()
        for line in WORKFLOW.read_text(encoding="utf-8").splitlines()
        if line.strip().startswith("uses:")
    ]

    assert uses_lines
    for line in uses_lines:
        assert re.fullmatch(
            r"uses: [a-z0-9_.-]+/[a-z0-9_.-]+@[0-9a-f]{40} # [A-Za-z0-9_.-]+",
            line,
        ), line


def test_workflow_preserves_product_and_governance_commands() -> None:
    source = WORKFLOW.read_text(encoding="utf-8")

    for command in (
        "npm run format:check",
        "npm run lint",
        "npm run typecheck",
        "npm test",
        "npm run build",
        "npm run audit:moderate",
        "python scripts/validate_governance.py",
        "python scripts/verify_task_skills.py",
    ):
        assert command in source
    assert "if: always()" in source
    assert "classification_ok" in source


def test_single_node_lane_runs_static_checks_once() -> None:
    document = load_workflow()
    product_steps = document["jobs"]["product"]["steps"]
    guarded = {
        step["name"]: step.get("if")
        for step in product_steps
        if step["name"] in {
            "Check formatting",
            "Lint",
            "Type-check",
            "Audit moderate and higher vulnerabilities",
        }
    }

    assert len(guarded) == 4
    assert set(guarded.values()) == {None}
    assert "strategy" not in document["jobs"]["product"]


def test_product_audits_before_install_and_enforces_script_policy() -> None:
    steps = load_workflow()["jobs"]["product"]["steps"]
    setup = next(
        step for step in steps if step.get("uses", "").startswith("actions/setup-node@")
    )
    assert setup["with"]["check-latest"] == "true"
    commands = [step.get("run", "").strip() for step in steps]
    audit = commands.index("npm run audit:moderate")
    install = commands.index("npm ci")
    assert setup["with"]["node-version"] == "24.x"
    assert audit < install
    assert "if" not in steps[audit] and "if" not in steps[install]
    assert commands.count("npm ci") == 1
    assert "strict-allow-scripts=true" in (ROOT / ".npmrc").read_text()
    assert "engine-strict=true" in (ROOT / ".npmrc").read_text()


def test_asset_checks_run_before_classification_and_after_build() -> None:
    jobs = load_workflow()["jobs"]
    steps = jobs["verification_scope"]["steps"]
    checks = next(i for i, s in enumerate(steps) if "scripts/check_assets.py" in s.get("run", ""))
    assert "if" not in steps[checks]
    assert "test_assets.py" in steps[checks]["run"]
    assert checks < next(i for i, s in enumerate(steps) if s.get("id") == "classify")
    runs = [step.get("run") for step in jobs["product"]["steps"]]
    assert runs.index("npm run build") < runs.index("npm run check:assets:dist")
