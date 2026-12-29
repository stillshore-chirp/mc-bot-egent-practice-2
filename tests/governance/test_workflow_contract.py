from __future__ import annotations

from pathlib import Path
import re
import subprocess
import pytest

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

    assert workflows == ["ci.yml", "pr-metadata.yml"]
    edits = yaml.load((WORKFLOW_DIR / "pr-metadata.yml").read_text(), Loader=yaml.BaseLoader)
    assert edits["on"]["pull_request"]["types"] == ["edited"]
    assert edits["jobs"]["retarget"]["if"] == "github.event.changes.base"
    assert edits["jobs"]["retarget"]["uses"] == "./.github/workflows/ci.yml"
    description = edits["jobs"]["description"]
    assert description["concurrency"]["group"].startswith("description-")
    assert [s["run"] for s in description["steps"] if "run" in s] == ["python3 scripts/issue_acceptance.py"]
    assert set(edits["permissions"].values()) == {"read"}
    document = load_workflow()
    triggers = document["on"]
    assert "push" in triggers
    assert "workflow_call" in triggers
    assert set(triggers["pull_request"]["types"]) == {"opened","synchronize","reopened"}
    assert document["concurrency"]["group"].startswith("ci-product-")
    assert "pull_request" in triggers
    assert "paths" not in triggers["pull_request"]


def test_workflow_uses_classifier_selected_jobs_and_aggregate_gate() -> None:
    document = load_workflow()
    jobs = document["jobs"]

    assert set(jobs) == {
        "verification_scope",
        "product",
        "static_checks",
        "governance",
        "workflow_contract",
        "quality_gate",
    }
    assert jobs["quality_gate"]["name"] == "Quality gate (selected checks)"
    assert jobs["quality_gate"]["if"] == "always()"
    assert set(jobs["quality_gate"]["needs"]) == {
        "verification_scope",
        "product",
        "static_checks",
        "governance",
        "workflow_contract",
    }


def test_every_step_level_external_action_is_immutably_pinned() -> None:
    uses_lines = [
        line.strip().removeprefix("- ")
        for path in (WORKFLOW, WORKFLOW_DIR / "pr-metadata.yml")
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip().removeprefix("- ").startswith("uses:") and "./.github/" not in line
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
        "python -m pytest -q tests/governance",
    ):
        assert command in source
    assert "if: always()" in source
    assert "classification_ok" in source


def test_parallel_steps_preserve_coverage_and_prerequisites():
    jobs = load_workflow()["jobs"]
    workflow = jobs["quality_gate"]["steps"][0]
    static = jobs["static_checks"]
    assert static["needs"] == jobs["product"]["needs"] == "verification_scope"
    code = "needs.verification_scope.outputs.code == 'true'"
    assert static["if"] == jobs["product"]["if"] + " && " + code
    assert workflow["env"]["STATIC_SELECTED"] == "${{ " + static["if"] + " }}"
    assert workflow["env"]["STATIC_RESULT"] == "${{ needs.static_checks.result }}"
    product = jobs["product"]["steps"]
    commands = [step.get("run") for step in product]
    assert commands.index("python3 scripts/behavior_ci.py") < commands.index("npm test")
    assert product[commands.index("npm test")]["if"] == code
    docs = next(step for step in product if "architecture-docs.test.ts" in step.get("run", ""))
    assert "companion-dashboard.test.ts" in docs["run"]
    assert docs["if"] == ("needs.verification_scope.outputs.code != 'true' && "
                          "needs.verification_scope.outputs.reuse != 'true'")
    assert "if" not in product[commands.index("npm run format:check")]
    for command in ("npm run lint", "npm run typecheck"):
        assert command not in commands
        assert [s.get("if") for s in static["steps"] if s.get("run") == command] == [None]
    for lane in ("product","static_checks"):
        assert "strategy" not in jobs[lane]
        assert not any("--acceptance" in step.get("run","") or "test:behavior" in step.get("run","")
                       for step in jobs[lane]["steps"])


def test_aggregate_rejects_any_missing_or_failed_lane():
    step = load_workflow()["jobs"]["quality_gate"]["steps"][0]
    env = {k: "success" if k.endswith("_RESULT") else "true" for k in step["env"]}
    def passed(**changes):
        return subprocess.run(["bash","-e","-c",step["run"]],env={**env,**changes},capture_output=True).returncode == 0
    assert passed()
    for key in env:
        if key.endswith("_RESULT"):
            for result in ("failure","skipped","cancelled"):
                assert not passed(**{key:result})
    assert passed(STATIC_SELECTED="false", STATIC_RESULT="skipped")
    assert not passed(STATIC_SELECTED="false")


@pytest.mark.parametrize("lane", ["product", "static_checks"])
def test_product_audits_before_install_and_enforces_script_policy(lane) -> None:
    steps = load_workflow()["jobs"][lane]["steps"]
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
    paired = [s["if"] for s in jobs["product"]["steps"]
              if s.get("run") in ("npm run build","npm run check:assets:dist")]
    assert paired == ["needs.verification_scope.outputs.distribution == 'true'"] * 2
