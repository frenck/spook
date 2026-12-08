"""Tests for the generic_thermostat.set_preset_temperature action."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from custom_components.spook.ectoplasms.generic_thermostat.services import (
    set_preset_temperature,
)
from tests.ui_helpers.helper_options_helpers import Watched, reloads_that_wait, watching

from .conftest import (
    GENERIC_THERMOSTAT,
    HEATER,
    LIVING_ROOM_OPTIONS,
    TEMPERATURE,
    async_add_thermostat,
    async_set_preset_temperature,
    async_set_up,
)

if TYPE_CHECKING:
    from collections.abc import Iterator

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

LIVING_ROOM = "climate.living_room"


@pytest.fixture
def watched(hass: HomeAssistant, living_room: MockConfigEntry) -> Iterator[Watched]:
    """Watch the options flows and the reloads of the living room."""
    _ = living_room
    with watching(hass) as watched:
        yield watched


def preset_and_target(hass: HomeAssistant) -> tuple[str, float, list[str]]:
    """Return the preset of the thermostat, its target, and the presets it has."""
    state = hass.states.get(LIVING_ROOM)
    assert state is not None
    return (
        state.attributes["preset_mode"],
        state.attributes["temperature"],
        state.attributes["preset_modes"],
    )


async def async_climate(hass: HomeAssistant, service: str, **data: Any) -> None:
    """Call a climate action on the living room, the way a dashboard does."""
    await hass.services.async_call(
        "climate", service, {"entity_id": LIVING_ROOM, **data}, blocking=True
    )


async def test_both_pages_keep_everything_else(
    hass: HomeAssistant,
    living_room: MockConfigEntry,
    watched: Watched,
    hass_admin_user: MockUser,
) -> None:
    """The sensor, heater, tolerances, limits and other presets stay.

    They are on the first page of the dialog, the presets on the second,
    and the walk goes through both in one flow, with one reload.
    """
    await async_set_preset_temperature(
        hass, hass_admin_user, entity_id=LIVING_ROOM, preset="away", temperature=14
    )

    assert dict(living_room.options) == {**LIVING_ROOM_OPTIONS, "away_temp": 14.0}
    assert watched.flows.await_count == 1
    assert watched.reloads.await_count == 1


async def test_the_thermostat_follows_the_new_temperature(
    hass: HomeAssistant, living_room: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Away, picked after the change, heats to the new temperature."""
    _ = living_room
    await async_set_preset_temperature(
        hass, hass_admin_user, entity_id=LIVING_ROOM, preset="away", temperature=14
    )

    await async_climate(hass, "set_preset_mode", preset_mode="away")

    assert preset_and_target(hass)[:2] == ("away", 14.0)


async def test_a_preset_it_does_not_have_is_added(
    hass: HomeAssistant, living_room: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Filling in an empty preset, as in the dialog, gives the thermostat it."""
    await async_set_preset_temperature(
        hass, hass_admin_user, entity_id=LIVING_ROOM, preset="eco", temperature=17.5
    )

    assert dict(living_room.options) == {**LIVING_ROOM_OPTIONS, "eco_temp": 17.5}
    assert preset_and_target(hass)[2] == ["none", "away", "comfort", "eco", "sleep"]


async def test_null_removes_the_preset(
    hass: HomeAssistant, living_room: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Gone from the options, the way emptying it in the dialog does it."""
    await async_set_preset_temperature(
        hass, hass_admin_user, entity_id=LIVING_ROOM, preset="sleep", temperature=None
    )

    assert dict(living_room.options) == {
        key: value for key, value in LIVING_ROOM_OPTIONS.items() if key != "sleep_temp"
    }
    assert preset_and_target(hass)[2] == ["none", "away", "comfort"]


async def test_the_active_preset_keeps_its_old_target_until_picked_again(
    hass: HomeAssistant, living_room: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """What Home Assistant does after the reload, written down.

    The thermostat comes back in the preset it was in, at the target it
    had: the old temperature. Picking the same preset again does nothing.
    Setting the new temperature keeps the preset, because it matches. Back
    to none, it goes to the first preset it has, not the 20 from before:
    a reload in a preset forgets that.
    """
    _ = living_room
    await async_climate(hass, "set_temperature", temperature=20)
    await async_climate(hass, "set_preset_mode", preset_mode="away")
    assert preset_and_target(hass)[:2] == ("away", 16.0)

    await async_set_preset_temperature(
        hass, hass_admin_user, entity_id=LIVING_ROOM, preset="away", temperature=14
    )
    assert preset_and_target(hass)[:2] == ("away", 16.0)

    await async_climate(hass, "set_preset_mode", preset_mode="away")
    assert preset_and_target(hass)[:2] == ("away", 16.0)

    await async_climate(hass, "set_temperature", temperature=14)
    assert preset_and_target(hass)[:2] == ("away", 14.0)

    await async_climate(hass, "set_preset_mode", preset_mode="none")
    assert preset_and_target(hass)[:2] == ("none", 14.0)


async def test_no_preset_after_a_reload_in_one_is_the_first_preset(
    hass: HomeAssistant, living_room: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Not the 20 it had before sleep: Home Assistant forgets that on a reload."""
    _ = living_room
    await async_climate(hass, "set_temperature", temperature=20)
    await async_climate(hass, "set_preset_mode", preset_mode="sleep")

    await async_set_preset_temperature(
        hass, hass_admin_user, entity_id=LIVING_ROOM, preset="sleep", temperature=17
    )
    await async_climate(hass, "set_preset_mode", preset_mode="none")

    assert preset_and_target(hass)[:2] == ("none", 16.0)


async def test_removing_the_active_preset_keeps_its_target(
    hass: HomeAssistant, living_room: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The thermostat comes back in none, still heating to the removed 16."""
    _ = living_room
    await async_climate(hass, "set_preset_mode", preset_mode="away")

    await async_set_preset_temperature(
        hass, hass_admin_user, entity_id=LIVING_ROOM, preset="away", temperature=None
    )

    assert preset_and_target(hass) == ("none", 16.0, ["none", "comfort", "sleep"])


async def test_a_preset_the_dialog_does_not_offer_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Boost is a preset of thermostats, but not one of generic ones."""
    with pytest.raises(vol.Invalid):
        await async_set_preset_temperature(
            hass, hass_admin_user, entity_id=LIVING_ROOM, preset="boost", temperature=25
        )

    watched.flows.assert_not_called()


@pytest.mark.parametrize(
    "data", [{"preset": "away"}, {"temperature": 14}], ids=["temperature", "preset"]
)
async def test_both_fields_are_needed(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    data: dict[str, Any],
) -> None:
    """Without a preset there is no setting, without a temperature no change."""
    with pytest.raises(vol.Invalid):
        await async_set_preset_temperature(
            hass, hass_admin_user, entity_id=LIVING_ROOM, **data
        )

    watched.flows.assert_not_called()


@pytest.mark.parametrize(
    ("preset", "temperature"),
    [("away", 16), ("eco", None)],
    ids=["same temperature", "removing one it does not have"],
)
async def test_unchanged_does_not_reload(
    hass: HomeAssistant,
    watched: Watched,
    hass_admin_user: MockUser,
    preset: str,
    temperature: float | None,
) -> None:
    """A thermostat that has it already is left alone: no flow, no reload."""
    await async_set_preset_temperature(
        hass,
        hass_admin_user,
        entity_id=LIVING_ROOM,
        preset=preset,
        temperature=temperature,
    )

    watched.assert_untouched()


async def test_changes_several(
    hass: HomeAssistant, living_room: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """Each one through its own options flow, with its own other settings."""
    bedroom = await async_add_thermostat(
        hass, {**LIVING_ROOM_OPTIONS, "name": "Bedroom", "away_temp": 15.0}
    )

    await async_set_preset_temperature(
        hass,
        hass_admin_user,
        entity_id=[LIVING_ROOM, "climate.bedroom"],
        preset="away",
        temperature=13,
    )

    assert dict(living_room.options) == {**LIVING_ROOM_OPTIONS, "away_temp": 13.0}
    assert dict(bedroom.options) == {
        **LIVING_ROOM_OPTIONS,
        "name": "Bedroom",
        "away_temp": 13.0,
    }


async def test_a_thermostat_from_yaml_is_refused(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Its presets are in the YAML, and it is not in the entity registry.

    Next to one made in the UI, so the integration is there either way.
    """
    hass.states.async_set(TEMPERATURE, "20")
    hass.states.async_set(HEATER, "off")
    assert await async_setup_component(
        hass,
        "climate",
        {
            "climate": {
                "platform": GENERIC_THERMOSTAT,
                "name": "From YAML",
                "heater": HEATER,
                "target_sensor": TEMPERATURE,
                "away_temp": 16,
            }
        },
    )
    await hass.async_block_till_done()
    assert hass.states.get("climate.from_yaml") is not None
    assert er.async_get(hass).async_get("climate.from_yaml") is None
    await async_set_up(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await async_set_preset_temperature(
            hass,
            hass_admin_user,
            entity_id="climate.from_yaml",
            preset="away",
            temperature=14,
        )

    assert raised.value.translation_key == "helper_options_from_yaml"
    assert not hass.config_entries.options.async_progress()


async def test_an_entity_of_another_integration_is_refused(
    hass: HomeAssistant, watched: Watched, hass_admin_user: MockUser
) -> None:
    """Registered or not, it is no generic thermostat."""
    hass.states.async_set("climate.hallway", "heat")
    er.async_get(hass).async_get_or_create(
        "climate", "nest", "attic", suggested_object_id="attic"
    )

    for entity_id in ("climate.hallway", "climate.attic"):
        with pytest.raises(ServiceValidationError) as raised:
            await async_set_preset_temperature(
                hass,
                hass_admin_user,
                entity_id=entity_id,
                preset="away",
                temperature=14,
            )

        assert raised.value.translation_key == "helper_options_not_a_helper"
        assert raised.value.translation_placeholders == {
            "entity_id": entity_id,
            "integration": GENERIC_THERMOSTAT,
        }

    watched.flows.assert_not_called()


async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    living_room: MockConfigEntry,
    watched: Watched,
    hass_read_only_user: MockUser,
) -> None:
    """Changing how a helper is set up is for admins, as in the interface."""
    with pytest.raises(Unauthorized):
        await async_set_preset_temperature(
            hass,
            hass_read_only_user,
            entity_id=LIVING_ROOM,
            preset="away",
            temperature=14,
        )

    assert dict(living_room.options) == LIVING_ROOM_OPTIONS
    watched.flows.assert_not_called()


async def test_waits_for_generic_thermostat(hass: HomeAssistant) -> None:
    """Without the generic thermostat integration there is nothing to change."""
    service = set_preset_temperature.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(GENERIC_THERMOSTAT, "set_preset_temperature")


async def test_the_next_step_sees_the_new_preset(
    hass: HomeAssistant, living_room: MockConfigEntry, hass_admin_user: MockUser
) -> None:
    """The example on the page: lower away, and heat to it at once.

    The action returns once the thermostat is back, so the step right after
    it sets the new temperature on the new thermostat, which stays in away.
    The old one would not know 14 as away, and drop the preset.
    """
    _ = living_room
    await async_climate(hass, "set_preset_mode", preset_mode="away")

    with reloads_that_wait(hass):
        await hass.services.async_call(
            GENERIC_THERMOSTAT,
            "set_preset_temperature",
            {"entity_id": LIVING_ROOM, "preset": "away", "temperature": 14},
            blocking=True,
            context=Context(user_id=hass_admin_user.id),
        )
    assert preset_and_target(hass) == (
        "away",
        16.0,
        ["none", "away", "comfort", "sleep"],
    )

    await async_climate(hass, "set_temperature", temperature=14)
    assert preset_and_target(hass)[:2] == ("away", 14.0)
