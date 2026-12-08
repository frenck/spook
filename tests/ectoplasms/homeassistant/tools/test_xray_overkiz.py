"""Tests for Spook's X-ray tools on an Overkiz box: the box's word, never a route."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.config_entries import ConfigEntryState
import pytest

from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links import async_setup_xray_links
from tests.xray.links.xray_overkiz import SECOND_BOX, TAHOMA, Overkiz, device

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

WEAK_LINKS = "spook__xray_weak_links"
PATH = "spook__xray_path"

# From Home Assistant's own Overkiz fixtures.
BLINDS = f"io://{TAHOMA}/6380765"  # low, 20
SCREEN = f"io://{TAHOMA}/3248049"  # normal, 58
SIREN = f"zigbee://{TAHOMA}/23531/1"  # verylow, -57 dBm
SHUTTER = f"rts://{TAHOMA}/16730022"
OTHER_SHUTTER = f"rts://{SECOND_BOX}/16749917"


@pytest.fixture(autouse=True)
async def links(hass: HomeAssistant) -> AsyncIterator[None]:
    """Follow the links the way Spook does, and stop it all after."""
    stop = await async_setup_xray_links(hass)
    yield
    stop()
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()
    for entry in hass.config_entries.async_entries("overkiz"):
        entry.mock_state(hass, ConfigEntryState.NOT_LOADED)


def _overkiz(hass: HomeAssistant) -> Overkiz:
    """Return a box with a device of every kind, one of them out of reach."""
    return Overkiz(
        hass,
        [
            device(BLINDS, word="low", number=20),
            device(SCREEN, word="normal", number=58, available=False),
            device(f"{SIREN}#1", word="verylow", number=-57),
            device(SHUTTER, status=None),
            device(OTHER_SHUTTER, status=None),
        ],
    )


async def test_weak_signals_and_what_only_listens(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the box's word sorts the weak, too weak first, and RTS is counted.

    A device the box cannot reach is unreachable, never weak. An RTS device
    only listens: counted, and never a problem.
    """
    overkiz = _overkiz(hass)

    weak = await call(WEAK_LINKS, hass_admin_user)

    assert not weak.error, weak.data
    assert weak.data["links"] == []
    assert [
        (row["device"]["id"], row["protocol"], row["strength"])
        for row in weak.data["weak_signals"]
    ] == [
        (overkiz.devices[SIREN], "zigbee", "none"),
        (overkiz.devices[BLINDS], "io_homecontrol", "weak"),
    ]
    assert {row["device"]["id"]: row["status"] for row in weak.data["unreachable"]} == {
        overkiz.devices[SCREEN]: "unreachable"
    }
    assert weak.data["listen_only_total"] == 2  # noqa: PLR2004
    assert weak.data["networks"] == []
    assert weak.data["networks_read"] == ["TaHoma"]

    path = await call(PATH, hass_admin_user, thing=overkiz.devices[BLINDS])

    assert not path.error, path.data
    assert path.data["route"] == []
    assert path.data["route_known"] is False


async def test_only_one_network(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test asking for Zigbee leaves io-homecontrol and RTS out."""
    overkiz = _overkiz(hass)

    weak = await call(WEAK_LINKS, hass_admin_user, protocol="zigbee")

    assert not weak.error, weak.data
    assert [row["device"]["id"] for row in weak.data["weak_signals"]] == [
        overkiz.devices[SIREN]
    ]
    assert weak.data["unreachable"] == []
    assert weak.data["listen_only_total"] == 0

    weak = await call(WEAK_LINKS, hass_admin_user, protocol="io_homecontrol")

    assert not weak.error, weak.data
    assert weak.data["listen_only_total"] == 2  # noqa: PLR2004


async def test_a_box_that_cannot_be_reached_is_said(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test every box down says why it has nothing, and counts nothing."""
    Overkiz(
        hass,
        [device(BLINDS, word="low", number=20), device(SHUTTER, status=None)],
        unreachable={TAHOMA},
    )

    weak = await call(WEAK_LINKS, hass_admin_user)

    assert not weak.error, weak.data
    assert weak.data["weak_signals"] == []
    assert weak.data["listen_only_total"] == 0
    (network,) = weak.data["networks"]
    assert network["integration"] == "overkiz"
    assert network["problem"] == (
        "Its box cannot be reached right now, so what it said last is not now."
    )
