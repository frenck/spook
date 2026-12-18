"""Editor hints follow the home's registered trigger and condition validators."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

from homeassistant.helpers.condition import CONDITIONS
from homeassistant.helpers.trigger import TRIGGERS

from custom_components.spook.writing.platform_schema import (
    async_platform_schema,
    classic_platforms,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


async def test_classic(hass: HomeAssistant) -> None:
    """Classic and legacy trigger inputs sit at the top level."""
    hass.data[TRIGGERS] = {"device_automation": "device_automation", "zone": "zone"}
    assert "device_automation" not in classic_platforms(hass, "trigger")
    assert "template" in classic_platforms(hass, "trigger")
    for key, field in (
        ("state", "to"),
        ("numeric_state", "above"),
        ("time", "at"),
        ("event", "event_type"),
        ("template", "value_template"),
        ("zone", "zone"),
    ):
        schema = await async_platform_schema(hass, "trigger", key)
        assert schema
        assert field in schema["properties"]


async def test_options(hass: HomeAssistant) -> None:
    """Use only the options of registered classes, never their target fields."""
    hass.data[TRIGGERS] = {"light.turned_on": "light"}
    hass.data[CONDITIONS] = {"light.is_on": "light"}
    for kind, key in (("trigger", "light.turned_on"), ("condition", "light.is_on")):
        schema = await async_platform_schema(hass, kind, key)
        assert schema
        assert "behavior" in schema["properties"]
        assert "target" not in schema["properties"]


async def test_unknown(hass: HomeAssistant) -> None:
    """An unregistered name cannot select a module for import."""
    with patch(
        "custom_components.spook.writing.platform_schema.async_get_integration"
    ) as load:
        assert await async_platform_schema(hass, "trigger", "unknown.test") is None
        assert await async_platform_schema(hass, "condition", "unknown") is None
        load.assert_not_called()
