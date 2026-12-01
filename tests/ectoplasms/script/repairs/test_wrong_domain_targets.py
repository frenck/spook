"""Tests for entities scripts hand an action of another kind.

What the automation and script repairs share is tested once, for both, next
to the automation repair. These are what only a script has.
"""

# pylint: disable=wrong-import-order,protected-access
# ruff: noqa: SLF001
from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.helpers import issue_registry as ir
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.script.repairs.wrong_domain_targets import (
    SpookRepair,
)
import pytest
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_WRONG = {
    "action": "input_number.set_value",
    "target": {"entity_id": "number.offset"},
    "data": {"value": 5},
}
_RIGHT = {
    "action": "number.set_value",
    "target": {"entity_id": "number.offset"},
    "data": {"value": 5},
}


@pytest.fixture(name="house")
async def _house(hass: HomeAssistant) -> None:
    """Set up the input number and number actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "input_number", {})
    assert await async_setup_component(hass, "number", {})
    await hass.async_block_till_done()


async def _async_set_up(hass: HomeAssistant, script: dict[str, Any]) -> None:
    """Set up a real script by this configuration."""
    assert await async_setup_component(hass, "script", {"script": {"offset": script}})
    await hass.async_block_till_done()


async def _wrong(hass: HomeAssistant, script: dict[str, Any]) -> set[str]:
    """Set up a real script, and ask the repair about it."""
    await _async_set_up(hass, script)

    repair = SpookRepair(hass)
    await repair._async_setup_inspection()
    return await repair._async_compute_unknown_references(
        hass.data["script"].get_entity("script.offset")
    )


@pytest.mark.usefixtures("house")
async def test_script_turn_on_only_acts_on_scripts(hass: HomeAssistant) -> None:
    """Turning on an automation through `script.turn_on` does nothing."""
    assert await async_setup_component(hass, "automation", {})
    step = {"action": "script.turn_on", "target": {"entity_id": "automation.lights"}}

    assert await _wrong(hass, {"sequence": [step]}) == {"automation.lights"}


@pytest.mark.usefixtures("house")
async def test_what_a_script_field_shows_is_never_run(hass: HomeAssistant) -> None:
    """The example of a field is shown in the editor, not run."""
    fields = {"step": {"example": _WRONG, "selector": {"object": {}}}}

    assert await _wrong(hass, {"sequence": [], "fields": fields}) == set()


@pytest.mark.usefixtures("house")
async def test_the_issue_goes_once_the_script_is_fixed(hass: HomeAssistant) -> None:
    """Fixed and reloaded, nothing is wrong any more."""
    await _async_set_up(hass, {"alias": "Offset", "sequence": [_WRONG]})
    repair = SpookRepair(hass)
    issue_id = f"{repair.repair}_script.offset"

    await repair._async_inspect_with_cleanup()
    issue = async_issue_about(ir.async_get(hass), issue_id)
    assert issue is not None
    assert issue.translation_placeholders is not None
    assert issue.translation_placeholders["targets"] == (
        "- `number.offset`, handed to `input_number.set_value`, "
        "which only acts on `input_number` entities"
    )

    fixed = {"script": {"offset": {"alias": "Offset", "sequence": [_RIGHT]}}}
    with patch(
        "homeassistant.config.load_yaml_config_file", autospec=True, return_value=fixed
    ):
        await hass.services.async_call("script", "reload", blocking=True)
    await hass.async_block_till_done()

    await repair._async_inspect_with_cleanup()
    assert async_issue_about(ir.async_get(hass), issue_id) is None
