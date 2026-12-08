"""Shared helpers for the actions that set an entity's settings."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.core import Context
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

if TYPE_CHECKING:
    import pytest

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
    from pytest_homeassistant.common import MockUser

_INTEGRATION = "fake"


async def async_set_up_entities(
    hass: HomeAssistant, entities: dict[str, list[Entity]]
) -> None:
    """Set up an integration that brings these entities, by platform.

    Real entities, registered and in the state machine, so what the entity
    makes of its settings shows in its state.
    """
    assert await async_setup_component(hass, "homeassistant", {})

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(entry, list(entities))

    def _platform(platform_entities: list[Entity]) -> MockPlatform:
        async def _setup_platform(
            _hass: HomeAssistant,
            _entry: ConfigEntry,
            add: AddConfigEntryEntitiesCallback,
        ) -> None:
            add(platform_entities)

        return MockPlatform(async_setup_entry=_setup_platform)

    mock_integration(hass, MockModule(_INTEGRATION, async_setup_entry=_setup_entry))
    mock_platform(hass, f"{_INTEGRATION}.config_flow")
    for platform, platform_entities in entities.items():
        mock_platform(hass, f"{_INTEGRATION}.{platform}", _platform(platform_entities))

    class _Flow(ConfigFlow, domain=_INTEGRATION):
        """A config flow that does nothing."""

    with mock_config_flow(_INTEGRATION, _Flow):
        entry = MockConfigEntry(domain=_INTEGRATION)
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()


async def async_call(
    hass: HomeAssistant,
    user: MockUser,
    action: str,
    data: dict[str, Any],
) -> None:
    """Call an action as this user, and wait for what it changed to show."""
    domain, service = action.split(".")
    await hass.services.async_call(
        domain, service, data, blocking=True, context=Context(user_id=user.id)
    )
    await hass.async_block_till_done()


def options(hass: HomeAssistant, entity_id: str, domain: str) -> dict[str, Any]:
    """Return the options the registry keeps for an entity, for one domain."""
    entry = er.async_get(hass).async_get(entity_id)
    assert entry is not None
    return dict(entry.options.get(domain, {}))


def spook_log(caplog: pytest.LogCaptureFixture) -> str:
    """Return what Spook's own loggers wrote, and nothing Home Assistant did.

    Home Assistant itself logs the data of an action call at debug level,
    code included. Spook cannot keep a code out of that, only out of its own.
    """
    return "\n".join(
        record.getMessage()
        for record in caplog.records
        if record.name.startswith("custom_components.spook")
    )
