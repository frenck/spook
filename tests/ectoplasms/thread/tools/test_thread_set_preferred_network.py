"""Tests for the spook__thread_set_preferred_network tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from ..conftest import (
    HOME_EXTENDED_PAN_ID,
    HOME_NAME,
    NEST_EXTENDED_PAN_ID,
    NEST_NAME,
    add_nest_network,
    dataset_id,
    prefer,
    preferred,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

_NAME = "spook__thread_set_preferred_network"


@pytest.fixture
async def two_networks(
    hass: HomeAssistant,
    network: MockConfigEntry,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
) -> None:
    """Home Assistant's own network, and the one of a Google speaker."""
    _ = network
    await make_otbr()
    await add_nest_network(hass)


@pytest.mark.usefixtures("two_networks")
async def test_making_a_network_preferred(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """None preferred, then Home, then the Google one: each answer says what was."""
    home = await dataset_id(hass, HOME_NAME)
    nest = await dataset_id(hass, NEST_NAME)
    home_summary = {
        "dataset_id": home,
        "network_name": HOME_NAME,
        "channel": 15,
        "extended_pan_id": HOME_EXTENDED_PAN_ID,
    }

    result = await call(_NAME, hass_admin_user, dataset_id=home)

    assert not result.error
    assert result.data["changed"] is True
    assert result.data["preferred"] == home_summary
    assert result.data["previous"] is None
    assert await preferred(hass) == home

    result = await call(_NAME, hass_admin_user, dataset_id=nest)

    assert result.data["changed"] is True
    assert result.data["preferred"] == {
        "dataset_id": nest,
        "network_name": NEST_NAME,
        "channel": 20,
        "extended_pan_id": NEST_EXTENDED_PAN_ID,
    }
    assert result.data["previous"] == home_summary
    assert result.data["message"] == (
        f"{NEST_NAME} is the preferred Thread network now. New Matter devices "
        "join it when they are commissioned."
    )
    assert await preferred(hass) == nest


@pytest.mark.usefixtures("two_networks")
async def test_already_preferred(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Asked for the network that already is preferred: nothing changes."""
    await prefer(hass, HOME_NAME)
    home = await dataset_id(hass, HOME_NAME)

    result = await call(_NAME, hass_admin_user, dataset_id=home)

    assert not result.error
    assert result.data["changed"] is False
    assert result.data["preferred"] == result.data["previous"]
    assert result.data["message"] == (
        f"{HOME_NAME} already is the preferred network. Nothing changed."
    )
    assert await preferred(hass) == home


@pytest.mark.usefixtures("two_networks")
async def test_an_unknown_network(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """A dataset_id Home Assistant does not know: refused, and nothing changes."""
    result = await call(_NAME, hass_admin_user, dataset_id="nope")

    assert result.error
    assert result.data["error"] == (
        "Home Assistant knows no Thread network with dataset_id nope. Use "
        "spook__thread_network for the networks it knows."
    )
    assert await preferred(hass) is None


@pytest.mark.usefixtures("two_networks")
async def test_a_non_admin_is_refused(
    hass: HomeAssistant, call: CallTool, hass_read_only_user: MockUser
) -> None:
    """Choosing the network new devices join is for an administrator."""
    result = await call(
        _NAME, hass_read_only_user, dataset_id=await dataset_id(hass, HOME_NAME)
    )

    assert result.error
    assert result.data["error"] == "Spook's tools are for administrators only."
    assert await preferred(hass) is None


@pytest.mark.usefixtures("two_networks")
async def test_a_request_without_a_user_is_refused(
    hass: HomeAssistant, call: CallTool
) -> None:
    """No user, no change."""
    result = await call(_NAME, None, dataset_id=await dataset_id(hass, HOME_NAME))

    assert result.error
    assert result.data["error"] == (
        "Spook only makes changes for a signed-in administrator, and this "
        "request has no user."
    )
    assert await preferred(hass) is None
