"""Tests for Spook's X-ray tools about real links, on a Z-Wave network.

Z-Wave routes by source: each node has a route of its own. The house is
the one of `tests/xray/links/test_zwave_js.py`.
"""

# The fixtures of the network are found by pytest where they are imported.
# pylint: disable=redefined-outer-name,unused-import
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import device_registry as dr
import pytest

from custom_components.spook.ectoplasms.homeassistant.tools.xray_weak_links import (
    _weakest,
)
from custom_components.spook.xray.model import DATA_XRAY
from custom_components.spook.xray.links import async_setup_xray_links
from custom_components.spook.xray.links.link import (
    KNOWN_ROUTE_TABLE,
    KNOWN_TRIED,
    NONE,
    UNKNOWN,
    Link,
)
from tests.xray.links.test_zwave_js import (  # noqa: F401
    LIGHT,
    LOCK,
    SENSOR,
    STICK,
    network,
    route,
    send,
    statistics,
)
from tests.xray.links.zwave_network import (  # noqa: F401
    HOME_ID,
    device_id,
    make_network,
    server,
    set_node,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from pytest_homeassistant.common import MockConfigEntry, MockUser

    from homeassistant.core import HomeAssistant

    from .conftest import CallTool

WEAK_LINKS = "spook__xray_weak_links"
PATH = "spook__xray_path"


@pytest.fixture(autouse=True)
async def links(
    hass: HomeAssistant,
    network: MockConfigEntry,  # noqa: F811
) -> AsyncIterator[None]:
    """Follow the links of the house, and stop it all after."""
    _ = network
    stop = await async_setup_xray_links(hass)
    yield
    stop()
    if (xray := hass.data.get(DATA_XRAY)) is not None:
        xray.async_stop()


async def test_a_weak_hop_once_with_whose_routes_cross_it(
    hass: HomeAssistant,
    network: MockConfigEntry,  # noqa: F811
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test a weak hop on two routes is one line: the weakest reading, both behind.

    The light hears the stick badly, on its own route and the sensor's.
    The lock goes straight, so it is not behind it.
    """
    set_node(network, LIGHT, statistics=statistics(lwr=route(rssi=-90)))
    set_node(
        network,
        SENSOR,
        canSleep=True,
        statistics=statistics(lwr=route(LIGHT, LOCK, rssi=-86, heard=[-70, -60])),
    )

    result = await call(WEAK_LINKS, hass_admin_user, protocol="zwave")

    assert not result.error, result.data
    assert result.data["total"] == 1
    (link,) = result.data["links"]
    assert (link["from"]["id"], link["to"]["id"]) == (
        device_id(hass, LIGHT),
        device_id(hass, STICK),
    )
    assert (link["strength"], link["value"], link["unit"]) == ("weak", -90, "dBm")
    assert {row["id"] for row in link["behind"]} == {
        device_id(hass, LIGHT),
        device_id(hass, SENSOR),
    }
    assert link["behind_total"] == len(link["behind"])
    assert result.data["networks_read"] == ["Z-Wave JS"]


async def test_a_route_that_failed_comes_first(
    hass: HomeAssistant,
    network: MockConfigEntry,  # noqa: F811
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test the hop a message broke at comes before the weak ones, with no number.

    The message did not arrive: no route, the hop it broke at tried, with
    the sensor behind it.
    """
    send(
        network,
        SENSOR,
        commandsDroppedTX=1,
        lwr=route(LIGHT, LOCK, rssi=-62, failed=(LOCK, SENSOR)),
    )
    set_node(network, LIGHT, statistics=statistics(lwr=route(rssi=-90)))

    result = await call(WEAK_LINKS, hass_admin_user)

    assert not result.error, result.data
    first, second = result.data["links"]
    assert (first["from"]["id"], first["to"]["id"]) == (
        device_id(hass, SENSOR),
        device_id(hass, LOCK),
    )
    assert (first["strength"], first["value"], first["unit"]) == ("none", None, None)
    assert (first["uses"], first["known_from"]) == (False, "tried")
    assert [row["id"] for row in first["behind"]] == [device_id(hass, SENSOR)]
    assert second["strength"] == "weak"


async def test_a_link_a_try_failed_at(
    hass: HomeAssistant,
    network: MockConfigEntry,  # noqa: F811
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test a link a message was tried over and failed at, off the route it took.

    The sensor's message got through over the light alone, after a try over
    the light and the lock broke between the two. That link is named, with
    the sensor behind it.
    """
    send(
        network,
        SENSOR,
        commandsTX=1,
        lwr=route(LIGHT, rssi=-62, heard=[-70], failed=(LIGHT, LOCK)),
    )

    result = await call(WEAK_LINKS, hass_admin_user, protocol="zwave")

    assert not result.error, result.data
    (link,) = result.data["links"]
    assert (link["from"]["id"], link["to"]["id"]) == (
        device_id(hass, LOCK),
        device_id(hass, LIGHT),
    )
    assert (link["uses"], link["known_from"], link["strength"]) == (
        False,
        "tried",
        "none",
    )
    assert [row["id"] for row in link["behind"]] == [device_id(hass, SENSOR)]


async def test_the_path_is_the_route_of_its_own(
    hass: HomeAssistant, call: CallTool, hass_admin_user: MockUser
) -> None:
    """Test the path of the sensor is its own route, not the lock's way home."""
    result = await call(PATH, hass_admin_user, thing=device_id(hass, SENSOR))

    assert not result.error, result.data
    assert [(hop["from"]["id"], hop["to"]["id"]) for hop in result.data["route"]] == [
        (device_id(hass, SENSOR), device_id(hass, LOCK)),
        (device_id(hass, LOCK), device_id(hass, LIGHT)),
        (device_id(hass, LIGHT), device_id(hass, STICK)),
    ]
    assert result.data["route_known"] is True


async def test_the_path_of_a_message_that_did_not_get_through(
    hass: HomeAssistant,
    network: MockConfigEntry,  # noqa: F811
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test a message that did not arrive leaves no route known: none is."""
    send(
        network,
        SENSOR,
        commandsDroppedTX=1,
        lwr=route(LIGHT, LOCK, rssi=-62, failed=(LOCK, SENSOR)),
    )

    result = await call(PATH, hass_admin_user, thing=device_id(hass, SENSOR))

    assert not result.error, result.data
    assert result.data["route"] == []
    assert result.data["route_known"] is False


async def test_an_endpoint_takes_the_route_of_its_node(
    hass: HomeAssistant,
    network: MockConfigEntry,  # noqa: F811
    call: CallTool,
    hass_admin_user: MockUser,
) -> None:
    """Test a device of one endpoint of a node goes home by the node's own route.

    Z-Wave JS gives an endpoint with a label a device of its own, a part of
    the node's device: same radio, same route.
    """
    socket = dr.async_get(hass).async_get_or_create_child(
        config_entry_id=network.entry_id,
        identifiers={("zwave_js", f"{HOME_ID}-{SENSOR}-1")},
        name="Garden sensor socket",
        parent_device_id=device_id(hass, SENSOR),
    )

    result = await call(PATH, hass_admin_user, thing=socket.id)

    assert not result.error, result.data
    assert [hop["from"]["id"] for hop in result.data["route"]] == [
        device_id(hass, SENSOR),
        device_id(hass, LOCK),
        device_id(hass, LIGHT),
    ]
    assert result.data["route_known"] is True


def test_a_hop_tried_and_broken_comes_before_a_route_at_none() -> None:
    """Test a try that broke comes first, also next to a route heard at none.

    A Zigbee route at LQI 0 is `none` too, at 0. The try has no number at
    all: it broke there, and that comes first.
    """

    def hop(from_node: str, **kwargs: object) -> Link:
        return Link(
            protocol="any",
            source="any",
            entry_id="entry",
            from_node=from_node,
            to_node="home",
            from_device=None,
            to_device=None,
            strength=NONE,
            heard_by=None,
            measured=UNKNOWN,
            **kwargs,  # type: ignore[arg-type]
        )

    route = hop("a", uses=True, known_from=KNOWN_ROUTE_TABLE, value=0, unit="lqi")
    tried = hop(
        "b",
        uses=False,
        known_from=KNOWN_TRIED,
        value=None,
        unit=None,
        route_for="b",
    )

    assert _weakest([route, tried]) == [tried, route]
