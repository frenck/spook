"""The Z-Wave JS actions: one network, and Spook's actions registered for it."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.helpers.translation import async_get_translations
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.zwave_js.services import (
    rebuild_node_routes,
    rebuild_routes,
    reinterview_node,
)
import pytest

from ..conftest import ZWAVE_JS

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse


@pytest.fixture
async def network(
    hass: HomeAssistant, make_network: Callable[..., Awaitable[MockConfigEntry]]
) -> MockConfigEntry:
    """Set Z-Wave JS up with one network, and Spook's actions for it."""
    assert await async_setup_component(hass, "homeassistant", {})
    entry = await make_network()

    # A message is read from the translations of what is loaded, so Spook
    # counts as loaded, as it is when its actions are there.
    hass.config.components.add(DOMAIN)
    await async_get_translations(hass, "en", "exceptions", {ZWAVE_JS, DOMAIN})

    for module in (rebuild_node_routes, rebuild_routes, reinterview_node):
        assert module.SpookService(hass).async_register()

    return entry


async def async_call(
    hass: HomeAssistant,
    service: str,
    user: MockUser,
    *,
    return_response: bool = False,
    **data: Any,
) -> ServiceResponse:
    """Call one of the Z-Wave JS actions as this user."""
    return await hass.services.async_call(
        ZWAVE_JS,
        service,
        data,
        blocking=True,
        return_response=return_response,
        context=Context(user_id=user.id),
    )
