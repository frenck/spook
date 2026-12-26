"""Tests that every repair X-ray can show says what its findings are."""

# pylint: disable=protected-access

from __future__ import annotations

import importlib
import inspect
from pathlib import Path
from typing import TYPE_CHECKING, Final

import pytest

if TYPE_CHECKING:
    from custom_components.spook.repairs import AbstractSpookRepairBase

_SPOOK: Final = Path(__file__).parent.parent / "custom_components" / "spook"

# The kinds of owner X-ray places a repair by, and lists what is gone for.
_IN_THE_HOUSE: Final = frozenset({"entity", "area", "floor"})

# Repairs X-ray can show whose findings are no thing in the house, so they
# say no kind and X-ray says nothing about what one was. Each with why.
_NO_THING: Final = {
    "alert.unknown_notifiers": "notify actions",
    "automation.limited_template_functions": "template functions",
    "automation.never_true_templates": "templates",
    "automation.parts_that_cannot_work": "places in the configuration",
    "automation.settings_that_do_nothing": "places in the configuration",
    "automation.split_device_event_triggers": "device triggers to split",
    "automation.split_device_references": "devices to split, all still there",
    "automation.state_compared_with_number": "states compared",
    "automation.state_used_as_number": "states used as numbers",
    "automation.unknown_attribute_references": "attributes of entities",
    "automation.unknown_condition_references": "conditions",
    "automation.unknown_config_entry_references": "config entries",
    "automation.unknown_icons": "icons",
    "automation.unknown_service_references": "actions",
    "automation.unknown_state_references": "states of entities",
    "automation.unknown_template_functions": "template functions",
    "automation.unknown_template_variables": "template variables",
    "automation.unknown_trigger_id_references": "trigger IDs",
    "automation.unknown_trigger_references": "triggers",
    "automation.unknown_user_references": "users",
    "automation.wrong_domain_targets": "targets of the wrong domain, all there",
    "scene.parts_that_cannot_work": "places in the configuration",
    "script.limited_template_functions": "template functions",
    "script.never_true_templates": "templates",
    "script.parts_that_cannot_work": "places in the configuration",
    "script.settings_that_do_nothing": "places in the configuration",
    "script.split_device_references": "devices to split, all still there",
    "script.state_compared_with_number": "states compared",
    "script.state_used_as_number": "states used as numbers",
    "script.unknown_attribute_references": "attributes of entities",
    "script.unknown_condition_references": "conditions",
    "script.unknown_config_entry_references": "config entries",
    "script.unknown_icons": "icons",
    "script.unknown_service_references": "actions",
    "script.unknown_state_references": "states of entities",
    "script.unknown_template_functions": "template functions",
    "script.unknown_trigger_references": "triggers",
    "script.unknown_user_references": "users",
    "script.wrong_domain_targets": "targets of the wrong domain, all there",
    "template.never_true_templates": "templates",
    "template.unknown_attribute_references": "attributes of entities",
    "template.unknown_service_references": "actions",
    "template.unknown_state_references": "states of entities",
}


def _repairs_x_ray_can_show() -> dict[str, type[AbstractSpookRepairBase]]:
    """Return every repair that lists findings about a thing in the house.

    By `<domain>.<module>`. One that files under an entity, area or floor
    and hands over `references`, itself or through what it is built on.
    """
    found: dict[str, type[AbstractSpookRepairBase]] = {}
    for path in sorted(_SPOOK.glob("ectoplasms/*/repairs/*.py")):
        if path.name == "__init__.py":
            continue
        module = importlib.import_module(
            "custom_components.spook."
            + ".".join(path.relative_to(_SPOOK).with_suffix("").parts)
        )
        repair = getattr(module, "SpookRepair", None)
        if repair is None:
            continue
        owners = {repair.excluded_by_label, *repair.excluded_as_well}
        if not owners & _IN_THE_HOUSE:
            continue
        hands_over = any(
            "references=" in inspect.getsource(cls)
            for cls in repair.__mro__
            if cls.__module__.startswith("custom_components.spook")
        )
        if hands_over:
            found[f"{path.parent.parent.name}.{path.stem}"] = repair
    return found


def _kind(repair: type[AbstractSpookRepairBase]) -> str | None:
    """Return the kind a repair says its findings are.

    Asked of the class: what it says depends on its class attributes only,
    never on the home it looks at.
    """
    return repair._references_kind(repair)  # type: ignore[arg-type]  # noqa: SLF001


@pytest.mark.parametrize("name", sorted(_repairs_x_ray_can_show()))
def test_a_repair_x_ray_shows_says_what_its_findings_are(name: str) -> None:
    """Test it says a kind, or is listed as finding no thing, with why.

    Neither means X-ray says nothing about what a gone one was, while the
    repair knows. A new repair has to pick.
    """
    kind = _kind(_repairs_x_ray_can_show()[name])

    assert (kind is None) == (name in _NO_THING), (
        f"{name} says {kind!r}: give it a `references_kind`, or put it in "
        "_NO_THING with why its findings are no thing"
    )


def test_every_repair_listed_as_finding_no_thing_is_still_there() -> None:
    """Test the list of repairs finding no thing has nothing left over."""
    assert set(_NO_THING) <= set(_repairs_x_ray_can_show())
