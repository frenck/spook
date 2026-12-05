"""Lights to adjust, and a group of them."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.light import ColorMode, LightEntity, LightEntityFeature
from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.const import Platform
from homeassistant.helpers.group import IntegrationSpecificGroup
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import (
        AddConfigEntryEntitiesCallback,
    )

DIM = "light.dim"
BRIGHT = "light.bright"
OFF = "light.off"
PLAIN = "light.plain"
GROUP = "light.kitchen"
OWNED_GROUP = "light.theset"
EMPTY_GROUP = "light.nobody"
SET_GROUP = "light.hallway"
COLOUR = "light.colour"
WHITES = "light.whites"


class OnOffLight(LightEntity):
    """A light with no dimmer, the kind a relay drives."""

    _attr_supported_color_modes = {ColorMode.ONOFF}
    _attr_color_mode = ColorMode.ONOFF
    _attr_should_poll = False

    def __init__(self, name: str, *, on: bool) -> None:
        """Initialize the light."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_is_on = on

    async def async_turn_on(self, **_kwargs: Any) -> None:
        """Turn the light on."""
        self._attr_is_on = True
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Turn the light off."""
        self._attr_is_on = False
        self.async_write_ha_state()


class FakeLight(LightEntity):
    """A light that remembers what it was told."""

    _attr_supported_color_modes = {ColorMode.BRIGHTNESS}
    _attr_color_mode = ColorMode.BRIGHTNESS
    _attr_supported_features = LightEntityFeature.TRANSITION
    _attr_should_poll = False

    def __init__(self, name: str, brightness: int, *, on: bool) -> None:
        """Initialize the light."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_brightness = brightness
        self._attr_is_on = on
        self.transitions: list[float | None] = []

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn the light on, at a brightness if one was given."""
        self._attr_is_on = True

        if "brightness" in kwargs:
            self._attr_brightness = kwargs["brightness"]

        self.transitions.append(kwargs.get("transition"))
        self.async_write_ha_state()

    async def async_turn_off(self, **_kwargs: Any) -> None:
        """Turn the light off."""
        self._attr_is_on = False
        self.async_write_ha_state()


class ColourLight(FakeLight):
    """A light that can do colour and effects."""

    _attr_supported_color_modes = {ColorMode.RGB}
    _attr_color_mode = ColorMode.RGB
    _attr_supported_features = LightEntityFeature.TRANSITION | LightEntityFeature.EFFECT
    _attr_effect_list = ["Colorloop", "Random"]

    def __init__(self, name: str) -> None:
        """Initialize the light."""
        super().__init__(name, 255, on=True)
        self._attr_rgb_color = (255, 255, 255)
        self.calls: list[dict[str, Any]] = []

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn on, remembering everything it was asked for."""
        self.calls.append(dict(kwargs))

        if "rgb_color" in kwargs:
            self._attr_rgb_color = kwargs["rgb_color"]

        if "effect" in kwargs:
            self._attr_effect = kwargs["effect"]

        await super().async_turn_on(**kwargs)


class ColourTemperatureLight(FakeLight):
    """A light that only does whites, with a range of its own."""

    _attr_supported_color_modes = {ColorMode.COLOR_TEMP}
    _attr_color_mode = ColorMode.COLOR_TEMP
    _attr_supported_features = LightEntityFeature.TRANSITION
    _attr_min_color_temp_kelvin = 2202
    _attr_max_color_temp_kelvin = 4000

    def __init__(self, name: str, kelvin: int = 3000, *, on: bool = True) -> None:
        """Initialize the light."""
        super().__init__(name, 255, on=on)
        self._attr_color_temp_kelvin = kelvin
        self.calls: list[dict[str, Any]] = []

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Turn on, remembering everything it was asked for."""
        self.calls.append(dict(kwargs))

        if "color_temp_kelvin" in kwargs:
            self._attr_color_temp_kelvin = kwargs["color_temp_kelvin"]

        await super().async_turn_on(**kwargs)


class IntegrationGroupLight(FakeLight):
    """A group an integration owns, like the ones MQTT builds.

    Home Assistant gives these members under `group_entities` rather than
    `entity_id`, and it does so from `helpers/entity.py` for any entity with
    a group at all.
    """

    def __init__(self, name: str, member_unique_ids: list[str]) -> None:
        """Initialize the group."""
        super().__init__(name, 26, on=True)
        self.group = IntegrationSpecificGroup(self, member_unique_ids)


class SetGroupLight(FakeLight):
    """A group that hands its members out as a set, the way Hue does.

    Under the same `entity_id` attribute the group helper uses, so the only
    thing telling them apart is the container.
    """

    def __init__(self, name: str, members: set[str]) -> None:
        """Initialize the group."""
        super().__init__(name, 26, on=True)
        self._members = members

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Return the members, in the container Hue hands them out in."""
        return {"entity_id": self._members}


async def async_set_up_lights(hass: HomeAssistant, parallel_updates: int = 0) -> None:
    """Set up three lights: one dim, one bright, one off.

    With `parallel_updates`, the platform does that many calls at a time, the
    way plenty of integrations with a slow or fragile connection do.
    """

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(entry, [Platform.LIGHT])

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add(
            [
                FakeLight("dim", 26, on=True),
                FakeLight("bright", 255, on=True),
                FakeLight("off", 128, on=False),
                OnOffLight("plain", on=True),
                IntegrationGroupLight("theset", ["dim", "bright"]),
                IntegrationGroupLight("nobody", []),
                SetGroupLight("hallway", {DIM, BRIGHT}),
                ColourLight("colour"),
                ColourTemperatureLight("whites"),
            ]
        )

    mock_integration(hass, MockModule("fake", async_setup_entry=_setup_entry))
    mock_platform(hass, "fake.config_flow")
    platform = MockPlatform(async_setup_entry=_setup_platform)
    if parallel_updates:
        platform.PARALLEL_UPDATES = parallel_updates  # type: ignore[attr-defined]
    mock_platform(hass, "fake.light", platform)

    class _Flow(ConfigFlow, domain="fake"):
        """A config flow that does nothing."""

    with mock_config_flow("fake", _Flow):
        entry = MockConfigEntry(domain="fake")
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()


async def async_set_up_group(hass: HomeAssistant, members: list[str]) -> None:
    """Put the given lights behind a light group helper."""
    entry = MockConfigEntry(
        domain="group",
        data={},
        options={
            "group_type": "light",
            "name": "Kitchen",
            "entities": members,
            "hide_members": False,
        },
        title="Kitchen",
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
