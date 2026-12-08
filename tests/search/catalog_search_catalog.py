"""A real catalog of what Home Assistant can do, for the catalog search tests.

Home Assistant's own integrations, set up the way it sets them up, and
Spook's actions, triggers and conditions on top. So the names, descriptions
and translations the search reads are the ones people see.

Two integrations are left out: tts and conversation need libraries the
tests do not install (mutagen, hassil). For the same reason, reading which
features an action's fields filter on skips the integrations whose module
cannot be imported here: Home Assistant imports every one of them for any
action that filters on a feature.
"""

from __future__ import annotations

from functools import cache
import importlib
from typing import TYPE_CHECKING
from unittest.mock import MagicMock

from homeassistant.helpers import service
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.services import SpookServiceManager

if TYPE_CHECKING:
    from collections.abc import Callable
    from types import ModuleType

    from homeassistant.core import HomeAssistant
    import pytest

# The integrations of the catalog: the everyday ones, the helpers, and those
# that bring the classic triggers and conditions.
CATALOG_INTEGRATIONS = (
    "homeassistant",
    "light",
    "switch",
    "cover",
    "climate",
    "media_player",
    "notify",
    "persistent_notification",
    "input_boolean",
    "input_number",
    "input_select",
    "select",
    "input_text",
    "input_datetime",
    "input_button",
    "timer",
    "counter",
    "scene",
    "script",
    "automation",
    "sun",
    "zone",
    "device_automation",
    "template",
    "calendar",
    "todo",
    "lock",
    "fan",
    "vacuum",
    "person",
    "schedule",
)

# Home Assistant's list of the integrations an action field may filter on
# a feature of, in `homeassistant.helpers.service._base_components`.
_FEATURE_INTEGRATIONS = (
    "ai_task",
    "alarm_control_panel",
    "assist_satellite",
    "calendar",
    "camera",
    "climate",
    "cover",
    "fan",
    "humidifier",
    "light",
    "lock",
    "media_player",
    "notify",
    "remote",
    "siren",
    "todo",
    "update",
    "vacuum",
    "water_heater",
)


@cache
def _importable_feature_integrations() -> dict[str, ModuleType]:
    """Return the integrations of features that import here."""
    found = {}
    for domain in _FEATURE_INTEGRATIONS:
        try:
            found[domain] = importlib.import_module(
                f"homeassistant.components.{domain}"
            )
        except ModuleNotFoundError:
            continue
    return found


async def async_load_catalog(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    integrations: tuple[str, ...] = CATALOG_INTEGRATIONS,
) -> Callable[[], None]:
    """Set up the integrations and Spook's actions, and return what stops them.

    Spook's services the way it registers them when it sets up, without the
    rest of setting Spook up: its repairs and platforms are not what this
    is about. Spook itself loads, so its triggers and conditions are there.
    The tests that use this skip setting up dependencies, so an integration
    that serves a view gets a stand-in for the HTTP server.
    """
    monkeypatch.setattr(service, "_base_components", _importable_feature_integrations)
    hass.http = MagicMock()

    for domain in integrations:
        assert await async_setup_component(hass, domain, {}), domain
    assert await async_setup_component(hass, DOMAIN, {})
    await hass.async_block_till_done()

    manager = SpookServiceManager(hass)
    await manager.async_setup()
    await hass.async_block_till_done()
    return manager.async_on_unload
