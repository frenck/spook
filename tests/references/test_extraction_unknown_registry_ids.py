"""Tests for an entity registry ID in an action's target that leads nowhere.

Home Assistant takes an entity registry ID in place of an entity ID in the
`entity_id` of an action's target. It only looks it up when the step runs:
the automation loads fine, and the step fails every time it runs. Asked
through the real repairs, on automations and scripts Home Assistant loaded
itself.
"""

# The two hooks a repair runs per entity are protected; this is a round of
# one, the way the draft check runs it.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.automation import UnavailableAutomationEntity
from homeassistant.components.script import UnavailableScriptEntity
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES
from homeassistant.setup import async_setup_component

from custom_components.spook.ectoplasms.automation.repairs import (
    unknown_entity_references as automation_entities,
)
from custom_components.spook.ectoplasms.script.repairs import (
    unknown_entity_references as script_entities,
)
from tests.repair_helpers import async_delete_entity
import pytest

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_KINDS = ("automation", "script")

_REPAIRS = {
    "automation": automation_entities.SpookRepair,
    "script": script_entities.SpookRepair,
}

# Shaped like what the entity registry hands out, but no entry has it.
_GHOST = "0123456789abcdef0123456789abcdef"


def _config(kind: str, steps: list[Any]) -> dict[str, Any]:
    """Return an automation or a script running these steps."""
    if kind == "automation":
        return {
            "alias": "Spooky",
            "triggers": [{"trigger": "event", "event_type": "spooky"}],
            "actions": steps,
        }
    return {"alias": "Spooky", "sequence": steps}


async def _async_setup_house(hass: HomeAssistant) -> er.RegistryEntry:
    """Set up a switch the steps can turn off, and return its registry entry."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"bedroom_blind": {"initial": True}}}
    )
    await hass.async_block_till_done()

    entry = er.async_get(hass).async_get("input_boolean.bedroom_blind")
    assert entry is not None
    return entry


async def _async_load(hass: HomeAssistant, kind: str, config: dict[str, Any]) -> Any:
    """Load one automation or script the way Home Assistant does."""
    if kind == "automation":
        loaded = {"automation": {"id": "spooky", **config}}
    else:
        loaded = {"script": {"spooky": config}}
    assert await async_setup_component(hass, kind, loaded)
    await hass.async_block_till_done()

    return hass.data[DATA_INSTANCES][kind].get_entity(f"{kind}.spooky")


async def _async_reported(hass: HomeAssistant, kind: str, steps: list[Any]) -> set[str]:
    """Return what the entity repair reports for these steps."""
    entity = await _async_load(hass, kind, _config(kind, steps))
    assert not isinstance(
        entity, (UnavailableAutomationEntity, UnavailableScriptEntity)
    )

    repair = _REPAIRS[kind](hass)
    await repair._async_setup_inspection()
    return await repair._async_compute_unknown_references(entity)


def _turn_off(**fields: Any) -> dict[str, Any]:
    """Return a step turning off a switch, written as given."""
    return {"action": "input_boolean.turn_off", **fields}


# The premise: Home Assistant loads it, and the step fails when it runs.


async def test_an_unknown_registry_id_fails_the_step_when_it_runs(
    hass: HomeAssistant, caplog: pytest.LogCaptureFixture
) -> None:
    """Test the automation loads, and running it fails at the step.

    Nothing looks the registry ID up before the step runs, so Home Assistant
    has nothing to say until then.
    """
    await _async_setup_house(hass)
    entity = await _async_load(
        hass,
        "automation",
        _config("automation", [_turn_off(target={"entity_id": _GHOST})]),
    )
    assert not isinstance(entity, UnavailableAutomationEntity)
    assert hass.states.get("automation.spooky").state == "on"

    hass.bus.async_fire("spooky")
    await hass.async_block_till_done()

    assert "Template rendered invalid entity IDs" in caplog.text
    assert hass.states.get("input_boolean.bedroom_blind").state == "on"


async def test_an_unknown_registry_id_fails_the_script_when_it_runs(
    hass: HomeAssistant,
) -> None:
    """Test the script loads, and running it raises at the step."""
    await _async_setup_house(hass)
    await _async_load(
        hass, "script", _config("script", [_turn_off(target={"entity_id": _GHOST})])
    )

    with pytest.raises(HomeAssistantError, match="invalid entity IDs"):
        await hass.services.async_call("script", "spooky", blocking=True)


async def test_a_known_registry_id_runs_on_its_entity(hass: HomeAssistant) -> None:
    """Test a registry ID that resolves runs the action on its entity."""
    entry = await _async_setup_house(hass)
    await _async_load(
        hass,
        "automation",
        _config("automation", [_turn_off(target={"entity_id": entry.id})]),
    )

    hass.bus.async_fire("spooky")
    await hass.async_block_till_done()

    assert hass.states.get("input_boolean.bedroom_blind").state == "off"


async def test_an_unknown_registry_id_in_a_trigger_is_refused_at_load(
    hass: HomeAssistant,
) -> None:
    """Test a state trigger refuses it when it loads: Home Assistant says so.

    The automation becomes unavailable, which Home Assistant reports itself,
    so it is not this repair's.
    """
    await _async_setup_house(hass)
    entity = await _async_load(
        hass,
        "automation",
        {
            "alias": "Spooky",
            "triggers": [{"trigger": "state", "entity_id": _GHOST}],
            "actions": [],
        },
    )

    assert isinstance(entity, UnavailableAutomationEntity)


async def test_a_registry_id_on_the_step_is_refused_at_load(
    hass: HomeAssistant,
) -> None:
    """Test the `entity_id` on the step itself takes no registry ID at all.

    Not even a known one: Home Assistant refuses it when it loads, and says
    so itself.
    """
    entry = await _async_setup_house(hass)
    entity = await _async_load(
        hass, "automation", _config("automation", [_turn_off(entity_id=entry.id)])
    )

    assert isinstance(entity, UnavailableAutomationEntity)


# What the repairs report.


@pytest.mark.parametrize("kind", _KINDS)
@pytest.mark.parametrize(
    "value",
    [
        _GHOST,
        [_GHOST],
        ["input_boolean.bedroom_blind", _GHOST],
        f"input_boolean.bedroom_blind, {_GHOST}",
    ],
    ids=["text", "list", "with an entity ID", "comma separated"],
)
async def test_an_unknown_registry_id_in_a_target_is_reported(
    hass: HomeAssistant, kind: str, value: Any
) -> None:
    """Test a registry ID no entry has, in an action's target, is reported."""
    await _async_setup_house(hass)
    steps = [_turn_off(target={"entity_id": value})]

    assert await _async_reported(hass, kind, steps) == {_GHOST}


@pytest.mark.parametrize("kind", _KINDS)
async def test_a_known_registry_id_in_a_target_is_not_reported(
    hass: HomeAssistant, kind: str
) -> None:
    """Test a registry ID that resolves is left alone."""
    entry = await _async_setup_house(hass)
    steps = [_turn_off(target={"entity_id": entry.id})]

    assert await _async_reported(hass, kind, steps) == set()


@pytest.mark.parametrize("kind", _KINDS)
async def test_a_deleted_registry_id_says_what_it_was(
    hass: HomeAssistant, kind: str
) -> None:
    """Test a registry ID of a deleted entity names the entity it was."""
    await _async_setup_house(hass)
    deleted = async_delete_entity(hass, "sensor.gone")
    steps = [_turn_off(target={"entity_id": deleted.id})]
    entity = await _async_load(hass, kind, _config(kind, steps))

    repair = _REPAIRS[kind](hass)
    await repair._async_setup_inspection()
    reported = await repair._async_compute_unknown_references(entity)
    assert reported == {deleted.id}

    described = repair._format_references(sorted(reported))
    assert described.startswith(f"- `{deleted.id}` (deleted on ")
    assert ", was `sensor.gone`, provided by `spook_test`)" in described
    assert "not an entity ID" not in described


@pytest.mark.parametrize("kind", _KINDS)
@pytest.mark.parametrize(
    "step",
    [
        {"event": "spooky_relayed", "event_data": {"entity_id": _GHOST}},
        {"action": "persistent_notification.create", "data": {"message": _GHOST}},
        {
            "variables": {
                "later": {
                    "action": "input_boolean.turn_off",
                    "target": {"entity_id": _GHOST},
                }
            }
        },
        _turn_off(target={"device_id": _GHOST}),
        _turn_off(enabled=False, target={"entity_id": _GHOST}),
        _turn_off(
            target={"entity_id": f"{{# {_GHOST}, #}}input_boolean.bedroom_blind"}
        ),
        {
            "domain": "input_boolean",
            "device_id": _GHOST,
            "entity_id": _GHOST,
            "type": "turn_off",
        },
    ],
    ids=[
        "event data",
        "free text",
        "a value",
        "device ID",
        "disabled step",
        "template",
        "device action",
    ],
)
async def test_a_registry_id_shape_elsewhere_is_not_reported(
    hass: HomeAssistant, kind: str, step: dict[str, Any]
) -> None:
    """Test 32 hex characters anywhere but a target's `entity_id` are left alone.

    Event data and free text are anybody's. A device ID is the device
    repair's, and so is a device action, whose `entity_id` is a registry ID.
    """
    await _async_setup_house(hass)
    assert await async_setup_component(hass, "persistent_notification", {})

    entity = await _async_load(hass, kind, _config(kind, [step]))
    if isinstance(entity, (UnavailableAutomationEntity, UnavailableScriptEntity)):
        # Refused at load, which Home Assistant reports itself.
        return

    repair = _REPAIRS[kind](hass)
    await repair._async_setup_inspection()
    assert _GHOST not in await repair._async_compute_unknown_references(entity)


async def test_a_registry_id_in_a_field_default_is_not_reported(
    hass: HomeAssistant,
) -> None:
    """Test a script field's default is left alone, whatever it holds.

    A default only fills in the editor. Nothing runs it, so an action shaped
    object in there targets nothing.
    """
    await _async_setup_house(hass)
    config = {
        "alias": "Spooky",
        "fields": {
            "later": {
                "default": {
                    "action": "input_boolean.turn_off",
                    "target": {"entity_id": _GHOST},
                }
            }
        },
        "sequence": [_turn_off(target={"entity_id": "input_boolean.bedroom_blind"})],
    }
    entity = await _async_load(hass, "script", config)

    repair = _REPAIRS["script"](hass)
    await repair._async_setup_inspection()
    assert _GHOST not in await repair._async_compute_unknown_references(entity)


async def test_a_registry_id_in_the_target_of_a_templated_action_is_reported(
    hass: HomeAssistant,
) -> None:
    """Test an action named by the old `service_template` is an action too."""
    await _async_setup_house(hass)
    step = {
        "service_template": "{{ 'input_boolean.turn_off' }}",
        "target": {"entity_id": _GHOST},
    }

    assert await _async_reported(hass, "automation", [step]) == {_GHOST}
