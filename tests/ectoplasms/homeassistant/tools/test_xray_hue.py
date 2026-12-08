"""Tests for Spook's X-ray tools on a Hue Bridge: its word, never a route."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntryState
import pytest

from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links import async_setup_xray_links
from custom_components.spook.xray.usage import DATA_XRAY_USAGE
from tests.xray.links.xray_hue import BRIDGE, CEILING, FLOOR_LAMP, SOCKET, STRIP, Hue

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

WEAK_LINKS = "spook__xray_weak_links"
PATH = "spook__xray_path"
SINGLE_POINTS = "spook__xray_single_points"


@pytest.fixture(autouse=True)
async def links(hass: HomeAssistant) -> AsyncIterator[None]:
    """Follow the links the way Spook does, and stop it all after."""
    stop = await async_setup_xray_links(hass)
    yield
    stop()
    for key in (DATA_XRAY_USAGE, DATA_XRAY):
        if (kept := hass.data.get(key)) is not None:
            kept.async_stop()
    for entry in hass.config_entries.async_entries("hue"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


async def _hue(hass: HomeAssistant) -> Hue:
    """Return a bridge with a device of every word."""
    hue = Hue(hass)
    await hue.async_load(
        **{
            CEILING: "connectivity_issue",
            STRIP: "unidirectional_incoming",
            SOCKET: "disconnected",
        }
    )
    return hue


async def test_weak_signals_with_the_bridge_s_word(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test only one way is weak, with its word; the rest is not.

    Connected says nothing of how well. An issue and disconnected are as
    often a lamp switched off at the wall: never a weak way in. Those two
    are what the bridge does not reach, each with its word.
    """
    hue = await _hue(hass)

    weak = await call(WEAK_LINKS, hass_admin_user)

    assert not weak.error, weak.data
    assert weak.data["total"] == 0
    assert weak.data["links"] == []
    signals = {row["device"]["id"]: row for row in weak.data["weak_signals"]}
    assert set(signals) == {hue.devices[STRIP]}
    assert signals[hue.devices[STRIP]]["status"] == "one_way"
    unreachable = {
        row["device"]["id"]: row["status"] for row in weak.data["unreachable"]
    }
    assert unreachable == {
        hue.devices[CEILING]: "issue",
        hue.devices[SOCKET]: "unreachable",
    }
    assert weak.data["unreachable_total"] == len(unreachable)
    assert signals[hue.devices[STRIP]]["value"] is None
    assert weak.data["networks"] == []
    assert weak.data["networks_read"] == ["Hue Bridge"]

    path = await call(PATH, hass_admin_user, thing=hue.devices[CEILING])

    assert not path.error, path.data
    assert path.data["route"] == []
    assert path.data["route_known"] is False


async def test_a_first_bridge_is_said_too_old(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test a bridge on the old API says why it has nothing."""
    hue = Hue(hass, api_version=1)
    await hue.async_load()

    weak = await call(WEAK_LINKS, hass_admin_user)

    assert not weak.error, weak.data
    (network,) = weak.data["networks"]
    assert network["integration"] == "hue"
    assert "first Hue Bridge" in network["problem"]


async def test_a_word_makes_no_single_point(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test what the bridge says adds nothing to what hangs on it.

    The bridge is a hub by the registry: its devices hang on it there. A
    weak or lost word of a device moves nothing.
    """
    calm = Hue(hass)
    await calm.async_load()

    before = await call(SINGLE_POINTS, hass_admin_user)

    assert not before.error, before.data
    for hue_device in (CEILING, STRIP):
        await calm.async_say(hue_device, "connectivity_issue")
    await calm.async_say(SOCKET, "disconnected")
    await hass.async_block_till_done()

    after = await call(SINGLE_POINTS, hass_admin_user)

    assert not after.error, after.data
    assert _hubs(after.data) == _hubs(before.data)
    bridge = next(
        hub for hub in after.data["hubs"] if hub["id"] == calm.devices[BRIDGE]
    )
    # The five devices it holds in the registry, no more and no less.
    assert bridge["behind"] == len(calm.devices) - 1
    assert calm.devices[FLOOR_LAMP] not in {hub["id"] for hub in after.data["hubs"]}


def _hubs(data: dict[str, Any]) -> list[tuple[str, int]]:
    """Return each hub and how many devices hang on it."""
    return [(hub["id"], hub["behind"]) for hub in data["hubs"]]
