"""Tests for the empty areas, empty floors and unused labels repairs and reloads.

An existing automation or script, edited, is no new entity and no registry
change: what says it changed is its reload being done.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any, NamedTuple
from unittest.mock import patch

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.helpers import (
    area_registry as ar,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.repairs import (
    empty_areas,
    empty_floors,
    unused_labels,
)

from tests.ectoplasms.homeassistant.repairs.tidiness_helpers import (
    async_set_up_yaml_template,
    on_a_view,
    set_dashboard,
    tapped_to,
    template_helper_switch,
    yaml_template_switch,
)
from tests.repair_helpers import (
    async_reload_slower_than_the_repair_waits,
    async_wait_out_the_repair,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from custom_components.spook.repairs import AbstractSpookRepair

# Comfortably past the creation grace period.
_AGED = timedelta(days=2)

_SOMETHING_ELSE = {"entity_id": "light.porch"}


class _Reported(NamedTuple):
    """A repair, what makes the thing it reports, and how a target names it."""

    repair_class: type[AbstractSpookRepair]
    create: Callable[[HomeAssistant], str]
    target_key: str


def _new_area(hass: HomeAssistant) -> str:
    """Create an area, and return its ID."""
    return ar.async_get(hass).async_create("Attic").id


def _new_floor(hass: HomeAssistant) -> str:
    """Create a floor, and return its ID."""
    return fr.async_get(hass).async_create("Attic").floor_id


def _new_label(hass: HomeAssistant) -> str:
    """Create a label, and return its ID."""
    return lr.async_get(hass).async_create("Attic").label_id


_REPORTED = pytest.mark.parametrize(
    "reported",
    [
        _Reported(empty_areas.SpookRepair, _new_area, "area_id"),
        _Reported(empty_floors.SpookRepair, _new_floor, "floor_id"),
        _Reported(unused_labels.SpookRepair, _new_label, "label_id"),
    ],
    ids=["empty_areas", "empty_floors", "unused_labels"],
)


def _automations(target: dict[str, str]) -> dict[str, Any]:
    """Return a configuration holding one automation, with an ID."""
    return {
        "automation": [
            {
                "id": "lights",
                "alias": "Lights",
                "triggers": [{"trigger": "event", "event_type": "spook"}],
                "actions": [{"action": "light.turn_on", "target": target}],
            }
        ]
    }


def _scripts(target: dict[str, str]) -> dict[str, Any]:
    """Return a configuration holding one script."""
    return {
        "script": {
            "lights": {"sequence": [{"action": "light.turn_on", "target": target}]}
        }
    }


_CONFIGURED = pytest.mark.parametrize("configured", [_automations, _scripts])


async def _set_up(hass: HomeAssistant, configuration: dict[str, Any]) -> None:
    """Set up the one domain in a configuration."""
    (domain,) = configuration
    assert await async_setup_component(hass, domain, configuration)
    await hass.async_block_till_done()


async def _activated(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, reported: _Reported
) -> AbstractSpookRepair:
    """Activate the repair, and let its first look run."""
    repair = reported.repair_class(hass)
    await repair.async_activate()
    await async_wait_out_the_repair(hass, freezer)
    return repair


@_REPORTED
@_CONFIGURED
async def test_a_reload_that_starts_using_it_takes_the_issue_away(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    reported: _Reported,
    configured: Callable[[dict[str, str]], dict[str, Any]],
) -> None:
    """Test an edited automation or script, once reloaded, takes the issue away.

    The look the reload call brought came while the YAML was still being
    read, and nothing brought one once the reload was done. The issue stayed
    up, with a button to remove what is now used, until something unrelated
    brought a look, or the daily one did.
    """
    thing_id = reported.create(hass)
    issue = (DOMAIN, f"{reported.repair_class.repair}_{thing_id}")
    freezer.tick(_AGED)
    await _set_up(hass, configured(_SOMETHING_ELSE))
    repair = await _activated(hass, freezer, reported)
    assert issue in issue_registry.issues

    await async_reload_slower_than_the_repair_waits(
        hass, freezer, configured({reported.target_key: thing_id})
    )
    await repair.async_deactivate()

    assert issue not in issue_registry.issues


@_REPORTED
@_CONFIGURED
async def test_a_reload_that_stops_using_it_raises_the_issue(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    reported: _Reported,
    configured: Callable[[dict[str, str]], dict[str, Any]],
) -> None:
    """Test a reload taking the last use away reports the thing unused."""
    thing_id = reported.create(hass)
    issue = (DOMAIN, f"{reported.repair_class.repair}_{thing_id}")
    freezer.tick(_AGED)
    await _set_up(hass, configured({reported.target_key: thing_id}))
    repair = await _activated(hass, freezer, reported)
    assert issue not in issue_registry.issues

    await async_reload_slower_than_the_repair_waits(
        hass, freezer, configured(_SOMETHING_ELSE)
    )
    await repair.async_deactivate()

    assert issue in issue_registry.issues


@_REPORTED
async def test_a_dashboard_that_starts_using_it_takes_the_issue_away(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    reported: _Reported,
) -> None:
    """Test a dashboard saved with a button acting on it takes the issue away.

    Saving a dashboard is no registry change and no reload, so the change of
    the dashboard is what says to look again.
    """
    thing_id = reported.create(hass)
    issue = (DOMAIN, f"{reported.repair_class.repair}_{thing_id}")
    freezer.tick(_AGED)
    set_dashboard(hass, on_a_view(tapped_to(_SOMETHING_ELSE)))
    repair = await _activated(hass, freezer, reported)
    assert issue in issue_registry.issues

    set_dashboard(hass, on_a_view(tapped_to({reported.target_key: thing_id})))
    hass.bus.async_fire(EVENT_LOVELACE_UPDATED, {"url_path": "lovelace"})
    await hass.async_block_till_done()
    await async_wait_out_the_repair(hass, freezer)
    await repair.async_deactivate()

    assert issue not in issue_registry.issues


@_REPORTED
async def test_a_template_reload_that_starts_using_it_takes_the_issue_away(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    reported: _Reported,
) -> None:
    """Test a template entity from YAML, once reloaded, takes the issue away."""
    thing_id = reported.create(hass)
    issue = (DOMAIN, f"{reported.repair_class.repair}_{thing_id}")
    freezer.tick(_AGED)
    await async_set_up_yaml_template(hass, yaml_template_switch(_SOMETHING_ELSE))
    repair = await _activated(hass, freezer, reported)
    assert issue in issue_registry.issues

    with patch(
        "homeassistant.config.load_yaml_config_file",
        autospec=True,
        return_value={
            "template": [yaml_template_switch({reported.target_key: thing_id})]
        },
    ):
        await hass.services.async_call("template", "reload", blocking=True)
    await hass.async_block_till_done()
    await async_wait_out_the_repair(hass, freezer)
    await repair.async_deactivate()

    assert issue not in issue_registry.issues


@_REPORTED
async def test_a_template_helper_that_starts_using_it_takes_the_issue_away(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    issue_registry: ir.IssueRegistry,
    reported: _Reported,
) -> None:
    """Test a template helper changed in the UI to use it takes the issue away."""
    thing_id = reported.create(hass)
    issue = (DOMAIN, f"{reported.repair_class.repair}_{thing_id}")
    freezer.tick(_AGED)
    entry = MockConfigEntry(
        domain="template",
        title="Helper",
        options=template_helper_switch(_SOMETHING_ELSE),
    )
    entry.add_to_hass(hass)
    repair = await _activated(hass, freezer, reported)
    assert issue in issue_registry.issues

    hass.config_entries.async_update_entry(
        entry, options=template_helper_switch({reported.target_key: thing_id})
    )
    await hass.async_block_till_done()
    await async_wait_out_the_repair(hass, freezer)
    await repair.async_deactivate()

    assert issue not in issue_registry.issues
