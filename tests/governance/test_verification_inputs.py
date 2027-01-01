from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "classify_verification_inputs",
    ROOT / "scripts" / "classify_verification_inputs.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def test_product_change_selects_only_product_gate() -> None:
    result = MODULE.classify_paths(["src/player/runtime.ts"])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["governance"] is False
    assert result["workflow_contract"] is False


@pytest.mark.parametrize(
    "path",
    (
        "scripts/clean-dist.ts",
        "scripts/render-observation.sh",
        "scripts/render-observation.swift",
    ),
)
def test_build_and_replay_scripts_select_product_gate(path: str) -> None:
    result = MODULE.classify_paths([path])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["governance"] is False
    assert result["workflow_contract"] is False


@pytest.mark.parametrize("path", (".prettierignore", ".npmrc", ".nvmrc"))
def test_format_and_runtime_configuration_selects_product_gate(path: str) -> None:
    result = MODULE.classify_paths([path])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["governance"] is False
    assert result["workflow_contract"] is False


def test_minecraft_version_guide_selects_product_gate() -> None:
    result = MODULE.classify_paths(["docs/minecraft-26-1.md"])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["governance"] is False
    assert result["workflow_contract"] is False


def test_minecraft_26_3_migration_guide_selects_only_product_gate() -> None:
    result = MODULE.classify_paths(["docs/minecraft-26-3.md"])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["unknown_paths"] == []
    assert result["governance"] is False
    assert result["workflow_contract"] is False


@pytest.mark.parametrize("path", ("docs/simplification.md", "vitest.config.ts"))
def test_simplification_and_test_runner_config_select_product_gate(
    path: str,
) -> None:
    result = MODULE.classify_paths([path])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["unknown_paths"] == []
    assert result["governance"] is False
    assert result["workflow_contract"] is False


def test_behavior_memory_e2e_guide_selects_product_gate() -> None:
    result = MODULE.classify_paths(["docs/behavior-memory-e2e.md"])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["governance"] is False
    assert result["workflow_contract"] is False


@pytest.mark.parametrize(
    "path",
    (
        "docs/mc-bot-skills.md",
        "docs/player-body.md",
        "docs/autonomous-player.md",
        "docs/observation-examples/ascent.webp",
        "docs/observation-examples/circuit.webp",
        "docs/observation-examples/control-activity.png",
        "docs/observation-examples/control-after.png",
        "docs/observation-examples/control-before.png",
        "docs/observation-examples/mission-before.png",
        "docs/observation-examples/answer-before.png",
        "docs/observation-examples/answer-after.png",
        "docs/observation-examples/mission-after.png",
        "docs/observation-examples/terrain-before.png",
        "docs/observation-examples/terrain-after.png",
        "docs/observation-examples/map-before.png",
        "docs/observation-examples/map-after.png",
        "docs/observation-examples/goal-before.png",
        "docs/observation-examples/goal-after.png",
        "docs/observation-examples/idle-activity.png",
        "docs/observation-examples/idle-upkeep.png",
        "docs/observation-examples/upkeep-wait-old.png",
        "docs/observation-examples/upkeep-wait-new.png",
        "docs/observation-examples/decision-monitor.png",
        "docs/observation-examples/material-question-before.png",
        "docs/observation-examples/material-question-after.png",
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
        "docs/observation-examples/crossing.webp",
        "docs/observation-examples/door-closed.png",
        "docs/observation-examples/door-open.png",
        "docs/observation-examples/defense.webp",
        "docs/observation-examples/magma.webp",
        "docs/observation-examples/view-animals.png",
        "docs/observation-examples/view-day.png",
        "docs/observation-examples/view-figures.png",
        "docs/observation-examples/view-items.png",
        "docs/observation-examples/view-materials.png",
        "docs/observation-examples/view-night.png",
        "docs/observation-examples/recovery.webp",
        "docs/observation-examples/refuge.webp",
        "docs/observation-examples/return.webp",
        "docs/observation-examples/supplies.webp",
        "docs/observation-examples/victory.webp",
        "docs/observation-examples/workshop.webp",
    ),
)
def test_player_architecture_and_acceptance_docs_select_only_product_gate(
    path: str,
) -> None:
    result = MODULE.classify_paths([path])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["unknown_paths"] == []
    assert result["governance"] is False
    assert result["workflow_contract"] is False


def test_dashboard_retirement_change_selects_product_only() -> None:
    result = MODULE.classify_paths(["src/trace/service.ts"])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["unknown_paths"] == []


def test_governance_change_does_not_run_product_gates() -> None:
    result = MODULE.classify_paths(["docs/ai-governance/13-maintenance-policy.md"])

    assert result["classification_ok"] is True
    assert result["governance"] is True
    assert result["product"] is False


def test_workflow_change_selects_every_gate() -> None:
    result = MODULE.classify_paths([".github/workflows/ci.yml"])

    assert result["classification_ok"] is True
    assert all(result[gate] is True for gate in MODULE.GATES)


@pytest.mark.parametrize(
    "path",
    (
        "new-surface/contract.fixture",
        "docs/observation-examples/other.webp",
        "docs/observation-examples/other.png",
        "docs/observation-examples/session.ndjson",
    ),
)
def test_unknown_path_fails_closed_and_selects_diagnostics(path: str) -> None:
    result = MODULE.classify_paths([path])

    assert result["classification_ok"] is False
    assert result["unknown_paths"] == [path]
    assert all(result[gate] is True for gate in MODULE.GATES)


def test_full_profile_selects_every_gate() -> None:
    result = MODULE.classify_paths([], full=True)

    assert result["classification_ok"] is True
    assert all(result[gate] is True for gate in MODULE.GATES)


def test_diff_contract_keeps_deleted_and_renamed_sides_visible() -> None:
    source = (ROOT / "scripts" / "classify_verification_inputs.py").read_text(
        encoding="utf-8"
    )

    assert '"--no-renames"' in source
    assert 'f"{base}...{head}"' in source
    assert '"-z"' in source


def test_retired_harness_paths_remain_classifiable_when_deleted() -> None:
    result = MODULE.classify_paths(
        ["scripts/validate_agent_frontmatter.py", "scripts/verify-agent-harness.sh"]
    )

    assert result["classification_ok"] is True
    assert result["governance"] is True


def test_tree_protection_sources_and_contract_select_product() -> None:
    for path in (
        "server/tree-guard/pom.xml",
        "server/tree-guard/src/main/java/companion/guard/TreeGuardPlugin.java",
        "docs/building-protection.md",
    ):
        result = MODULE.classify_paths([path])
        assert result["classification_ok"] is True
        assert result["product"] is True


def test_base_construction_contract_selects_product_gate() -> None:
    result = MODULE.classify_paths(["docs/base-construction.md"])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["unknown_paths"] == []


def test_shared_minecraft_fixture_selects_product_gate() -> None:
    result = MODULE.classify_paths(["tests/support/fake-minecraft.ts"])

    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["unknown_paths"] == []


def test_acceptance_script_selects_governance() -> None:
    result = MODULE.classify_paths(["scripts/issue_acceptance.py"])
    assert result["classification_ok"] and result["governance"]

@pytest.mark.parametrize("path", [
    "evaluation/history/ledger.json", "evaluation/results/result-1.json",
    "docs/evaluation/terrain-navigation.md", "scripts/evaluation-report.ts",
    "scripts/evaluation_import.py", "scripts/evaluation_fetch.py",
])
def test_research_publication_selects_offline_verification(path):
    assert MODULE.classify_paths([path])["product"] is True


@pytest.mark.parametrize("path", ["docs/operations.md", "docs/ai-player-e2e.md"])
def test_skill_destinations_keep_product_checks_and_validate_section_links(path):
    result = MODULE.classify_paths([path])
    assert result["classification_ok"] and result["governance"] and result["product"]
    assert not result["code"] and not result["workflow_contract"]


@pytest.mark.parametrize("monitor", ["movement", "repair", "conversation", "contact"])
def test_monitor_selects_its_python_checks(monitor) -> None:
    result = MODULE.classify_paths([f"scripts/{monitor}_monitor.py"])
    assert result["classification_ok"] and result["governance"]
    assert not result["product"]


def test_product_subsets_expand_for_unknown_changes_and_new_tests():
    for path in ["tests/unit/future.test.ts", "tests/integration/future.test.ts"]:
        selected = MODULE.classify_paths([path])
        assert selected["product"] and selected["code"] and not selected["distribution"]
    assert MODULE.classify_paths(["tests/future/new.test.ts"])["product"]
    for path in ["src/future/model.ts", "package-lock.json", "unclassified"]:
        selected = MODULE.classify_paths(["tests/unit/example.test.ts", path])
        assert selected["code"] and selected["distribution"]
    docs = MODULE.classify_paths(["README.md"])
    assert docs["product"] and not docs["code"] and not docs["distribution"]


@pytest.mark.parametrize(("path", "governance"), (
    ("docs/research/decision-interruption.md", False),
    ("docs/research/death-evidence.md", False),
    ("docs/research/life-outcomes.md", False),
    ("scripts/decision_trials.py", True),
))
def test_decision_comparison_inputs(path: str, governance: bool) -> None:
    result = MODULE.classify_paths([path])
    assert result["classification_ok"] is True
    assert result["product"] is True
    assert result["governance"] is governance
    assert result["workflow_contract"] is False


def test_unregistered_research_still_requires_classification() -> None:
    result = MODULE.classify_paths(["docs/research/unregistered.md"])
    assert result["classification_ok"] is False
    assert result["unknown_paths"] == ["docs/research/unregistered.md"]
