"""Tests for stepping a thermostat to its next or previous mode."""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
import importlib
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from homeassistant.components.climate import (
    ClimateEntity,
    ClimateEntityFeature,
    HVACMode,
)
from homeassistant.exceptions import ServiceNotSupported, ServiceValidationError
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
import voluptuous as vol

from tests.controls.thermostat_helpers import (
    BEDROOM,
    LIVING_ROOM,
    Thermostat,
    async_set_up_thermostats,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Each setting, the feature it takes, and the values a thermostat has for it.
SETTINGS: dict[str, tuple[ClimateEntityFeature | None, list[Any]]] = {
    "hvac_mode": (None, [HVACMode.OFF, HVACMode.HEAT, HVACMode.COOL]),
    "preset_mode": (ClimateEntityFeature.PRESET_MODE, ["eco", "comfort", "boost"]),
    "fan_mode": (ClimateEntityFeature.FAN_MODE, ["low", "medium", "high"]),
    "swing_mode": (ClimateEntityFeature.SWING_MODE, ["off", "vertical", "both"]),
    "swing_horizontal_mode": (
        ClimateEntityFeature.SWING_HORIZONTAL_MODE,
        ["off", "left", "right"],
    ),
}
WITH_A_FEATURE = [setting for setting, (feature, _) in SETTINGS.items() if feature]

EVERYTHING = (
    ClimateEntityFeature.PRESET_MODE
    | ClimateEntityFeature.FAN_MODE
    | ClimateEntityFeature.SWING_MODE
    | ClimateEntityFeature.SWING_HORIZONTAL_MODE
)


class ModalThermostat(Thermostat):
    """A thermostat with every kind of mode, that remembers what it was told."""

    def __init__(
        self,
        name: str,
        setting: str,
        current: Any,
        values: list[Any] | None = None,
        *,
        features: ClimateEntityFeature = EVERYTHING,
    ) -> None:
        """Initialize the thermostat, with one setting where a test wants it.

        The other settings get their own lists, and the first of them.
        """
        super().__init__(name, HVACMode.HEAT, features=features)
        for other, (_, own) in SETTINGS.items():
            setattr(self, f"_attr_{other}s", own)
            setattr(self, f"_attr_{other}", own[0])
        self._attr_hvac_mode = HVACMode.HEAT
        setattr(self, f"_attr_{setting}", current)
        if values is not None:
            setattr(self, f"_attr_{setting}s", values)
        self.told: list[tuple[str, Any]] = []

    def _take(self, setting: str, value: Any) -> None:
        """Take a new value, and say so."""
        self.told.append((setting, value))
        setattr(self, f"_attr_{setting}", value)
        self.async_write_ha_state()

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        """Go to a mode."""
        self._take("hvac_mode", hvac_mode)

    async def async_set_preset_mode(self, preset_mode: str) -> None:
        """Go to a preset."""
        self._take("preset_mode", preset_mode)

    async def async_set_fan_mode(self, fan_mode: str) -> None:
        """Go to a fan mode."""
        self._take("fan_mode", fan_mode)

    async def async_set_swing_mode(self, swing_mode: str) -> None:
        """Go to a swing mode."""
        self._take("swing_mode", swing_mode)

    async def async_set_swing_horizontal_mode(self, swing_horizontal_mode: str) -> None:
        """Go to a horizontal swing mode."""
        self._take("swing_horizontal_mode", swing_horizontal_mode)


async def _setup(
    hass: HomeAssistant, *thermostats: ModalThermostat, parallel_updates: int = 0
) -> None:
    """Set up these thermostats and all ten actions."""
    assert await async_setup_component(hass, "homeassistant", {})
    await async_set_up_thermostats(
        hass, *thermostats, parallel_updates=parallel_updates
    )

    for direction in ("next", "previous"):
        for setting in SETTINGS:
            module = importlib.import_module(
                "custom_components.spook.ectoplasms.climate.services."
                f"{direction}_{setting}"
            )
            assert module.SpookService(hass).async_register()
    await hass.async_block_till_done()


async def _step(
    hass: HomeAssistant, direction: str, setting: str, target: Any, **data: Any
) -> None:
    """Step a thermostat, or several, through one of its settings."""
    if isinstance(target, str):
        target = {"entity_id": target}
    await hass.services.async_call(
        "climate", f"{direction}_{setting}", {**target, **data}, blocking=True
    )


@pytest.mark.parametrize("setting", SETTINGS)
@pytest.mark.parametrize(
    ("direction", "position", "expected"),
    [("next", 1, 2), ("previous", 1, 0)],
)
async def test_a_step_along_its_own_list(
    hass: HomeAssistant, setting: str, direction: str, position: int, expected: int
) -> None:
    """Test a step goes to the neighbour in the thermostat's own order."""
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[position])
    await _setup(hass, living)

    await _step(hass, direction, setting, LIVING_ROOM)

    assert living.told == [(setting, values[expected])]


@pytest.mark.parametrize("setting", SETTINGS)
@pytest.mark.parametrize(
    ("direction", "position", "expected"),
    [("next", -1, 0), ("previous", 0, -1)],
)
async def test_past_the_end_it_goes_round(
    hass: HomeAssistant, setting: str, direction: str, position: int, expected: int
) -> None:
    """Test the last steps on to the first, and the first back to the last."""
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[position])
    await _setup(hass, living)

    await _step(hass, direction, setting, LIVING_ROOM)

    assert living.told == [(setting, values[expected])]


@pytest.mark.parametrize("setting", SETTINGS)
@pytest.mark.parametrize(("direction", "position"), [("next", -1), ("previous", 0)])
async def test_without_cycle_the_end_is_the_end(
    hass: HomeAssistant, setting: str, direction: str, position: int
) -> None:
    """Test a thermostat at the end stays there, and is sent nothing."""
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[position])
    await _setup(hass, living)

    await _step(hass, direction, setting, LIVING_ROOM, cycle=False)

    assert not living.told


@pytest.mark.parametrize("setting", SETTINGS)
async def test_without_cycle_the_middle_still_moves(
    hass: HomeAssistant, setting: str
) -> None:
    """Test turning cycle off only matters at the end."""
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[0])
    await _setup(hass, living)

    await _step(hass, "next", setting, LIVING_ROOM, cycle=False)

    assert living.told == [(setting, values[1])]


@pytest.mark.parametrize("setting", SETTINGS)
@pytest.mark.parametrize("current", ["none", "unlisted"])
@pytest.mark.parametrize(("direction", "expected"), [("next", 0), ("previous", -1)])
async def test_from_outside_the_list_to_one_end(
    hass: HomeAssistant, setting: str, current: str, direction: str, expected: int
) -> None:
    """Test a value not in the list, or none, goes to the first or the last.

    For HVAC modes, a thermostat in `dry` that does not list it: Home
    Assistant only lets a thermostat report a mode from its own enum.
    """
    values = SETTINGS[setting][1]
    unlisted = HVACMode.DRY if setting == "hvac_mode" else "something else"
    living = ModalThermostat(
        "living room", setting, unlisted if current == "unlisted" else None
    )
    await _setup(hass, living)

    await _step(hass, direction, setting, LIVING_ROOM)

    assert living.told == [(setting, values[expected])]


@pytest.mark.parametrize("setting", SETTINGS)
async def test_options_go_in_the_order_given(hass: HomeAssistant, setting: str) -> None:
    """Test the options are stepped through in their order, not the entity's.

    The thermostat's own order would go from the first to the second.
    """
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[0])
    await _setup(hass, living)

    await _step(
        hass, "next", setting, LIVING_ROOM, options=[values[0], values[2], values[1]]
    )

    assert living.told == [(setting, values[2])]


@pytest.mark.parametrize("setting", SETTINGS)
@pytest.mark.parametrize(("direction", "expected"), [("next", 0), ("previous", 2)])
async def test_a_value_outside_the_options_goes_to_one_end_of_them(
    hass: HomeAssistant, setting: str, direction: str, expected: int
) -> None:
    """Test a value the thermostat has, but the options leave out.

    Its own neighbour is not where it goes: the options say where to go.
    """
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[1])
    await _setup(hass, living)

    await _step(hass, direction, setting, LIVING_ROOM, options=[values[0], values[2]])

    assert living.told == [(setting, values[expected])]


@pytest.mark.parametrize("setting", SETTINGS)
async def test_options_it_does_not_have_send_nothing_to_anyone(
    hass: HomeAssistant, setting: str
) -> None:
    """Test one thermostat without an option refuses the call for all of them.

    The living room has every option and comes first. It is still not
    stepped: nothing is sent until every thermostat has passed.
    """
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[0])
    bedroom = ModalThermostat("bedroom", setting, values[0], values[:2])
    await _setup(hass, living, bedroom)

    with pytest.raises(ServiceValidationError) as refused:
        await _step(
            hass,
            "next",
            setting,
            {"entity_id": [LIVING_ROOM, BEDROOM]},
            options=[values[0], values[2]],
        )

    assert refused.value.translation_key == "cycle_options_unsupported"
    assert refused.value.translation_placeholders == {
        "entity_id": BEDROOM,
        "options": values[2],
        "values": ", ".join(values[:2]),
    }
    assert not living.told
    assert not bedroom.told


@pytest.mark.parametrize("setting", SETTINGS)
@pytest.mark.parametrize("direction", ["next", "previous"])
async def test_a_list_of_one_it_is_on_sends_nothing(
    hass: HomeAssistant, setting: str, direction: str
) -> None:
    """Test there is nowhere to go when the only value is the current one."""
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[0], values[:1])
    bedroom = ModalThermostat("bedroom", setting, values[1])
    await _setup(hass, living, bedroom)

    await _step(hass, direction, setting, LIVING_ROOM)
    await _step(hass, direction, setting, BEDROOM, options=[values[1]])

    assert not living.told
    assert not bedroom.told


async def test_duplicate_options_are_refused(hass: HomeAssistant) -> None:
    """Test an option given twice is refused, rather than skipping the rest.

    At eco, there is no telling which of the two it is at.
    """
    living = ModalThermostat("living room", "preset_mode", "eco")
    await _setup(hass, living)

    with pytest.raises(vol.Invalid):
        await _step(
            hass,
            "next",
            "preset_mode",
            LIVING_ROOM,
            options=["eco", "comfort", "eco", "boost"],
        )

    assert not living.told


@pytest.mark.parametrize("setting", WITH_A_FEATURE)
async def test_named_without_the_feature_is_refused(
    hass: HomeAssistant, setting: str
) -> None:
    """Test a thermostat named outright, without the setting, says so."""
    values = SETTINGS[setting][1]
    living = ModalThermostat(
        "living room", setting, values[0], features=ClimateEntityFeature(0)
    )
    await _setup(hass, living)

    with pytest.raises(ServiceNotSupported):
        await _step(hass, "next", setting, LIVING_ROOM)

    assert not living.told


@pytest.mark.parametrize("setting", WITH_A_FEATURE)
async def test_an_area_passes_over_one_without_the_feature(
    hass: HomeAssistant, setting: str
) -> None:
    """Test a thermostat picked up through an area, without the setting.

    It is passed over, and the one that has it is stepped, the way Home
    Assistant's own actions do. Even with options the other one lacks: it
    is not part of the call at all.
    """
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[0])
    bedroom = ModalThermostat(
        "bedroom", setting, values[0], [], features=ClimateEntityFeature(0)
    )
    await _setup(hass, living, bedroom)

    entities = er.async_get(hass)
    home = ar.async_get(hass).async_create("Home")
    for entity_id in (LIVING_ROOM, BEDROOM):
        entities.async_update_entity(entity_id, area_id=home.id)

    await _step(hass, "next", setting, {"area_id": home.id}, options=values[:2])

    assert living.told == [(setting, values[1])]
    assert not bedroom.told


async def test_off_is_an_hvac_mode_like_any_other(hass: HomeAssistant) -> None:
    """Test `off` is on the way round, and options are the way around it."""
    living = ModalThermostat("living room", "hvac_mode", HVACMode.COOL)
    bedroom = ModalThermostat("bedroom", "hvac_mode", HVACMode.COOL)
    await _setup(hass, living, bedroom)

    await _step(hass, "next", "hvac_mode", LIVING_ROOM)
    await _step(hass, "next", "hvac_mode", BEDROOM, options=["heat", "cool"])

    assert living.told == [("hvac_mode", HVACMode.OFF)]
    assert bedroom.told == [("hvac_mode", HVACMode.HEAT)]


async def test_an_hvac_mode_asked_for_is_sent_as_the_entitys_own(
    hass: HomeAssistant,
) -> None:
    """Test `heat` from the options reaches the thermostat as `HVACMode.HEAT`."""
    living = ModalThermostat("living room", "hvac_mode", HVACMode.COOL)
    await _setup(hass, living)

    await _step(hass, "next", "hvac_mode", LIVING_ROOM, options=["cool", "heat"])

    assert living.told == [("hvac_mode", HVACMode.HEAT)]
    assert isinstance(living.told[0][1], HVACMode)


@pytest.mark.parametrize("setting", SETTINGS)
async def test_the_value_goes_through_home_assistants_own_checks(
    hass: HomeAssistant, setting: str
) -> None:
    """Test the value is set the way Home Assistant's own action sets it.

    Through the handler `climate.set_preset_mode` and friends call, which
    checks the value against the thermostat's own list first, rather than
    straight to the thermostat's setter.
    """
    values = SETTINGS[setting][1]
    living = ModalThermostat("living room", setting, values[0])
    await _setup(hass, living)

    handler = f"async_handle_set_{setting}_service"
    handle = getattr(ClimateEntity, handler)
    handled: list[Any] = []

    async def _handle(entity: ClimateEntity, **value: Any) -> None:
        handled.append(value[setting])
        await handle(entity, **value)

    with patch.object(ClimateEntity, handler, _handle):
        await _step(hass, "next", setting, LIVING_ROOM)

    assert handled == [values[1]]
    assert living.told == [(setting, values[1])]


async def test_each_thermostat_steps_from_where_it_is(hass: HomeAssistant) -> None:
    """Test two thermostats in one call each take their own next step."""
    living = ModalThermostat("living room", "preset_mode", "eco")
    bedroom = ModalThermostat("bedroom", "preset_mode", "boost")
    await _setup(hass, living, bedroom)

    await _step(hass, "next", "preset_mode", {"entity_id": [LIVING_ROOM, BEDROOM]})

    assert living.told == [("preset_mode", "comfort")]
    assert bedroom.told == [("preset_mode", "eco")]


async def test_one_at_a_time_platforms_are_not_held_up(hass: HomeAssistant) -> None:
    """Test a platform that updates one thermostat at a time gets every step.

    The action holds no platform lock of its own while it sends the value,
    so there is nothing for the thermostat's own handler to wait on.
    """
    living = ModalThermostat("living room", "fan_mode", "low")
    bedroom = ModalThermostat("bedroom", "fan_mode", "medium")
    await _setup(hass, living, bedroom, parallel_updates=1)

    async with asyncio.timeout(5):
        await _step(hass, "next", "fan_mode", {"entity_id": [LIVING_ROOM, BEDROOM]})

    assert living.told == [("fan_mode", "medium")]
    assert bedroom.told == [("fan_mode", "high")]
