"""Tests for what the Z-Wave JS actions have in common: who and when."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.exceptions import Unauthorized
import pytest

from custom_components.spook.ectoplasms.zwave_js.services import (
    rebuild_node_routes,
    rebuild_routes,
    reinterview_node,
)

from ..conftest import ZWAVE_JS, device_id
from .conftest import async_call

if TYPE_CHECKING:
    from types import ModuleType

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import FakeServer

ACTIONS = (rebuild_node_routes, rebuild_routes, reinterview_node)


@pytest.mark.parametrize(
    "module", ACTIONS, ids=lambda module: module.__name__.rsplit(".", 1)[-1]
)
async def test_refused_for_a_non_admin(
    hass: HomeAssistant,
    hass_read_only_user: MockUser,
    network: MockConfigEntry,
    server: FakeServer,
    module: ModuleType,
) -> None:
    """Changing how the network is set up is for admins, as in the interface."""
    _ = network
    service = module.SpookService.service
    target = {} if service == "rebuild_routes" else {"device_id": device_id(hass, 2)}

    with pytest.raises(Unauthorized):
        await async_call(hass, service, hass_read_only_user, **target)

    assert [message["command"] for message in server.sent] == [
        "controller.get_provisioning_entry",
        "controller.get_provisioning_entry",
        "controller.get_provisioning_entry",
        "controller.get_provisioning_entry",
        "controller.get_provisioning_entries",
    ], "only what setting Z-Wave JS up sent"


@pytest.mark.parametrize(
    "module", ACTIONS, ids=lambda module: module.__name__.rsplit(".", 1)[-1]
)
async def test_waits_for_z_wave_js(hass: HomeAssistant, module: ModuleType) -> None:
    """Without Z-Wave JS there is nothing to aim at: not registered yet."""
    service = module.SpookService(hass)

    assert not service.async_register()
    assert not hass.services.has_service(ZWAVE_JS, service.service)
