"""Tests for the catalogue of checks Spook's happiness is made of."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from custom_components.spook.happiness.catalogue import (
    CHECKS,
    CHECKS_BY_KEY,
    HOME_ASSISTANT_AGE_CAPS,
    Check,
    Lens,
    Part,
)
from custom_components.spook.issues.documentation import REPAIR_DOCUMENTATION

_PANEL_STRINGS = json.loads(
    (
        Path(__file__).parents[2]
        / "custom_components"
        / "spook"
        / "translations"
        / "en.json"
    ).read_text(encoding="utf-8")
)["config_panel"]


def test_spook_rules_are_exactly_the_repairs() -> None:
    """Test every repair has a row, and no row is a repair that is gone.

    A new rule without a row fails here, so it cannot slip past the model.
    """
    assert {check.key for check in CHECKS if check.spook_rule} == set(
        REPAIR_DOCUMENTATION
    )


def test_keys_are_unique() -> None:
    """Test no check is in the catalogue twice."""
    assert len(CHECKS) == len(CHECKS_BY_KEY)


def test_no_key_is_another_key_with_more_after_it() -> None:
    """Test no key starts with another key and an underscore.

    Issue ids are the key of their rule, an underscore and more. A key that
    is another one plus a suffix would hand a finding to the wrong rule.
    """
    clashes = sorted(
        (shorter.key, longer.key)
        for shorter in CHECKS
        for longer in CHECKS
        if longer.key.startswith(f"{shorter.key}_")
    )

    assert not clashes


def test_weights_are_the_four_the_model_defines() -> None:
    """Test every weight is noticed, off, broken or loss."""
    assert {check.weight for check in CHECKS} <= {0, 1, 3, 5}


def test_caps_are_only_on_outside_checks() -> None:
    """Test none of Spook's own rules holds the number down."""
    assert not [check.key for check in CHECKS if check.spook_rule and check.cap]


def test_the_checks_that_can_be_switched_off() -> None:
    """Test which checks can be left out of the happiness, and no others.

    The ones that ask for one way of doing things, and have no issue to
    ignore. Spook's own rules are switched as rules.
    """
    assert {check.key for check in CHECKS if check.can_switch_off} == {
        "integration_setup_failed",
        "integration_retrying",
        "integration_failed_unload",
        "mesh_devices_offline",
        "low_batteries",
        "home_assistant_age",
        "automatic_backup_on",
        "automatic_backup_works",
        "backup_leaves_machine",
    }


def test_parts_are_only_in_the_configuration_lens() -> None:
    """Test every configuration check has a part, and no other check does."""
    assert all(
        (check.lens is Lens.CONFIGURATION) == (check.part is not None)
        for check in CHECKS
    )
    assert all(isinstance(check.part, Part | None) for check in CHECKS)
    assert all(isinstance(check.lens, Lens) for check in CHECKS)


def test_checks_are_in_lens_order() -> None:
    """Test the catalogue runs lens by lens, and part by part within one.

    A tie between two caps names the check listed first, so the order is
    part of the model.
    """
    lens_order = [list(Lens).index(check.lens) for check in CHECKS]
    part_order = [
        list(Part).index(check.part) for check in CHECKS if check.part is not None
    ]

    assert lens_order == sorted(lens_order)
    assert part_order == sorted(part_order)


@pytest.mark.parametrize(
    ("lens", "points"),
    [
        (Lens.RELIABLE, 18),
        (Lens.UP_TO_DATE, 13),
        (Lens.RECOVERABLE, 12),
        (Lens.SECURE, 17),
        (Lens.SYSTEM, 27),
    ],
)
def test_points_of_each_outside_lens(lens: Lens, points: int) -> None:
    """Test the points in each lens, so a changed weight is a visible diff."""
    assert sum(check.weight for check in CHECKS if check.lens is lens) == points


@pytest.mark.parametrize(
    ("part", "scored", "noticed", "points"),
    [
        (Part.AUTOMATIONS, 48, 1, 128),
        (Part.DASHBOARDS, 17, 1, 41),
        (Part.HELPERS, 23, 7, 63),
    ],
)
def test_checks_of_each_part(
    part: Part, scored: int, noticed: int, points: int
) -> None:
    """Test the scored and noticed checks of each part of the configuration."""
    checks = [check for check in CHECKS if check.part is part]

    assert len([check for check in checks if not check.noticed]) == scored
    assert len([check for check in checks if check.noticed]) == noticed
    assert sum(check.weight for check in checks) == points


@pytest.mark.parametrize(
    ("key", "part", "weight"),
    [
        ("homekit_unknown_entity_references", Part.HELPERS, 3),
        ("unknown_engines", Part.HELPERS, 3),
        ("orphaned_statistics", Part.HELPERS, 0),
        ("unused_blueprints", Part.AUTOMATIONS, 0),
        ("automations_not_loading", Part.AUTOMATIONS, 3),
        ("scripts_not_loading", Part.AUTOMATIONS, 3),
    ],
)
def test_checks_moved_from_round_one(key: str, part: Part, weight: int) -> None:
    """Test the rules the model moved out of the areas round one had."""
    check = CHECKS_BY_KEY[key]

    assert check.lens is Lens.CONFIGURATION
    assert check.part is part
    assert check.weight == weight


def test_capped_checks() -> None:
    """Test which checks hold the number down, and how far."""
    assert {check.key: check.cap for check in CHECKS if check.cap is not None} == {
        "automatic_backup_works": 74,
        "leaked_password": 74,
        "docker_exposed": 74,
        "supervisor_unhealthy": 74,
        "low_disk_space": 74,
        "storage_corruption": 74,
    }


def test_age_cap_ladder_runs_down() -> None:
    """Test the ladder runs from the most months behind to the fewest."""
    months = [months for months, _ in HOME_ASSISTANT_AGE_CAPS]
    caps = [cap for _, cap in HOME_ASSISTANT_AGE_CAPS]

    assert months == sorted(months, reverse=True)
    assert caps == sorted(caps)


def test_noticed_is_weight_zero() -> None:
    """Test a check is noticed exactly when it carries no weight."""
    assert Check("a", Lens.SYSTEM, 0).noticed
    assert not Check("a", Lens.SYSTEM, 1).noticed


def test_every_check_has_a_name() -> None:
    """Test the panel can name and explain every check of the catalogue.

    Spook's rules go by the names the Rules page shows, the other checks by
    their own, so there is one name per check and never a second.
    """
    rules = _PANEL_STRINGS["rules"]
    others = _PANEL_STRINGS["happiness"]["checks"]

    for check in CHECKS:
        strings = rules if check.spook_rule else others
        assert strings[check.key]["name"], check.key
        assert strings[check.key]["description"], check.key

    assert set(others) == {check.key for check in CHECKS if not check.spook_rule}
