"""Tests for the spook__thread_network tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

import asyncio
import json
import threading
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from python_otbr_api import OTBRError
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.setup import async_setup_component
import pytest

from ..conftest import (
    HOME_EXTENDED_PAN_ID,
    HOME_NAME,
    HOME_MESH_LOCAL_PREFIX,
    HOME_PREFIX,
    HOME_TLV,
    NEST_ADDRESS,
    NEST_EXTENDED_ADDRESS,
    NEST_EXTENDED_PAN_ID,
    NEST_NAME,
    OTBR,
    OTBR_ADDRESS,
    OTBR_BORDER_AGENT_ID,
    OTBR_EXTENDED_ADDRESS,
    OTBR_LINK_LOCAL,
    OTBR_SERVER,
    OTBR_URL,
    SECRETS,
    add_home_router,
    add_nest_network,
    add_nest_router,
    add_router,
    dataset_id,
    prefer,
)

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable
    from unittest.mock import MagicMock

    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

    from ..conftest import BorderRouter, Host
    from .conftest import CallTool

_NAME = "spook__thread_network"
_BUDGET = "custom_components.spook.ectoplasms.thread.networks.TOOL_BUDGET"
_OUT_OF_TIME = "Not asked: Spook's time for this answer ran out first."


def _codes(data: dict[str, Any]) -> list[str]:
    """Return the codes of the problems found, in order."""
    return [problem["code"] for problem in data["problems"]]


@pytest.mark.usefixtures("network")
async def test_the_whole_picture(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    mock_async_zeroconf: MagicMock,
) -> None:
    """Two networks, a router on each, none preferred: all of it told."""
    otbr = await make_otbr()
    await add_nest_network(hass)
    add_home_router(mock_async_zeroconf)
    add_nest_router(mock_async_zeroconf)

    result = await call(_NAME, hass_admin_user)

    assert not result.error
    data = result.data
    home = await dataset_id(hass, HOME_NAME)
    nest = await dataset_id(hass, NEST_NAME)

    assert [
        {key: row[key] for key in row if key != "created"} for row in data["networks"]
    ] == [
        {
            "dataset_id": home,
            "network_name": HOME_NAME,
            "channel": 15,
            "extended_pan_id": HOME_EXTENDED_PAN_ID,
            "pan_id": "1234",
            "preferred": False,
            "preferred_border_agent_id": OTBR_BORDER_AGENT_ID,
            "preferred_extended_address": OTBR_EXTENDED_ADDRESS,
            "source": "otbr",
        },
        {
            "dataset_id": nest,
            "network_name": NEST_NAME,
            "channel": 20,
            "extended_pan_id": NEST_EXTENDED_PAN_ID,
            "pan_id": "abcd",
            "preferred": False,
            "preferred_border_agent_id": None,
            "preferred_extended_address": None,
            "source": "Google",
        },
    ]

    assert data["border_router_total"] == len(data["border_routers"])
    assert data["border_routers"] == [
        {
            "extended_address": OTBR_EXTENDED_ADDRESS,
            "border_agent_id": OTBR_BORDER_AGENT_ID,
            "extended_pan_id": HOME_EXTENDED_PAN_ID,
            "network_name": HOME_NAME,
            "vendor_name": "HomeAssistant",
            "model_name": "OpenThreadBorderRouter",
            "brand": "homeassistant",
            "thread_version": "1.3.0",
            "server": OTBR_SERVER,
            "addresses": [OTBR_ADDRESS, OTBR_LINK_LOCAL],
            "unconfigured": None,
            "on_preferred_network": None,
            "routes": [
                {
                    "prefix": HOME_PREFIX,
                    "metrics": 1024,
                    "priority": 100,
                    "is_nexthop": False,
                }
            ],
            "neighbours": [
                {
                    "address": OTBR_LINK_LOCAL,
                    "link_layer_address": "aa:bb:cc:dd:ee:ff",
                    "state": "reachable",
                    "probes": 0,
                }
            ],
        },
        {
            "extended_address": NEST_EXTENDED_ADDRESS,
            "border_agent_id": None,
            "extended_pan_id": NEST_EXTENDED_PAN_ID,
            "network_name": NEST_NAME,
            "vendor_name": "Google Inc.",
            "model_name": "Google Nest Hub",
            "brand": "google",
            "thread_version": "1.3.0",
            "server": "nest-hub.local.",
            "addresses": [NEST_ADDRESS],
            "unconfigured": None,
            "on_preferred_network": None,
            "routes": [],
            "neighbours": [],
        },
    ]

    assert data["home_assistant_border_routers"] == [
        {
            "entry_id": otbr.entry_id,
            "title": "OpenThread Border Router",
            "state": "loaded",
            "url": OTBR_URL,
            "extended_address": OTBR_EXTENDED_ADDRESS,
            "border_agent_id": OTBR_BORDER_AGENT_ID,
            "has_active_dataset": True,
            "channel": 15,
            "extended_pan_id": HOME_EXTENDED_PAN_ID,
            "network_name": HOME_NAME,
            "coprocessor_version": "SL-OPENTHREAD/2.4.4.0_GitHub-7074a43e4",
            "errors": {},
            "on_preferred_network": None,
        }
    ]

    assert data["routing"] == [
        {
            "extended_pan_id": HOME_EXTENDED_PAN_ID,
            "network_name": HOME_NAME,
            "prefixes": [HOME_MESH_LOCAL_PREFIX, HOME_PREFIX],
            "unexpected_routers": [],
        },
        {
            "extended_pan_id": NEST_EXTENDED_PAN_ID,
            "network_name": NEST_NAME,
            "prefixes": ["fd22:bbbb::"],
            "unexpected_routers": [],
        },
    ]

    assert data["problems"] == [
        {
            "code": "no_preferred_network",
            "message": (
                "Home Assistant knows 2 Thread networks, and none is "
                "preferred. New Matter devices have no network to be "
                "commissioned onto."
            ),
            "about": {"dataset_ids": [home, nest]},
        },
    ]

    # Two networks is how many homes are: a fact, not a problem.
    assert data["networks_seen"] == [
        {
            "extended_pan_id": HOME_EXTENDED_PAN_ID,
            "network_name": HOME_NAME,
            "router_count": 1,
            "home_assistant_knows": True,
        },
        {
            "extended_pan_id": NEST_EXTENDED_PAN_ID,
            "network_name": NEST_NAME,
            "router_count": 1,
            "home_assistant_knows": True,
        },
    ]

    # Home Assistant raises this one itself: the network key is the
    # well-known default.
    assert data["repairs"] == [
        {
            "issue_id": f"insecure_thread_network_{otbr.entry_id}",
            "domain": OTBR,
            "translation_key": "insecure_thread_network",
            "severity": "warning",
            "placeholders": {},
        }
    ]
    assert data["next"] == (
        "spook__thread_set_preferred_network with the dataset_id of the "
        "network the border routers are on, once a person agreed."
    )

    # The credentials are nowhere: not the keys, not the TLVs they are in.
    told = json.dumps(data).lower()
    for secret in SECRETS:
        assert secret.lower() not in told


@pytest.mark.usefixtures("network")
async def test_a_healthy_network(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    mock_async_zeroconf: MagicMock,
) -> None:
    """One network, preferred, with its border router seen: nothing to fix."""
    await make_otbr()
    await prefer(hass, HOME_NAME)
    add_home_router(mock_async_zeroconf)

    result = await call(_NAME, hass_admin_user)

    data = result.data
    assert data["problems"] == []
    assert data["networks"][0]["preferred"] is True
    assert data["border_routers"][0]["on_preferred_network"] is True
    assert data["home_assistant_border_routers"][0]["on_preferred_network"] is True
    assert data["next"] == "Nothing more to look at."

    # The Thread role of each Matter device is only pointed at while Matter
    # is there to tell it.
    hass.config.components.add("matter")
    result = await call(_NAME, hass_admin_user)
    assert result.data["next"] == (
        "spook__matter_network with filter 'thread' for the Thread role of "
        "each Matter device."
    )


@pytest.mark.usefixtures("network")
async def test_the_preferred_network_has_no_border_router(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    mock_async_zeroconf: MagicMock,
) -> None:
    """The Google network is preferred, but only Home Assistant's router is around."""
    otbr = await make_otbr()
    await add_nest_network(hass)
    await prefer(hass, NEST_NAME)
    add_home_router(mock_async_zeroconf)

    result = await call(_NAME, hass_admin_user)

    data = result.data
    nest = await dataset_id(hass, NEST_NAME)
    assert data["problems"] == [
        {
            "code": "preferred_network_without_border_router",
            "message": (
                "Home Assistant sees no border router on mDNS on the "
                f"preferred network, {NEST_NAME}. Home Assistant reaches the "
                "devices on a Thread network through a border router on it."
            ),
            "about": {"dataset_id": nest, "extended_pan_id": NEST_EXTENDED_PAN_ID},
        },
        {
            "code": "own_router_off_preferred_network",
            "message": (
                "The border router OpenThread Border Router is on the network "
                f"{HOME_NAME}, not on the preferred network, {NEST_NAME}."
            ),
            "about": {
                "entry_id": otbr.entry_id,
                "title": "OpenThread Border Router",
                "extended_pan_id": HOME_EXTENDED_PAN_ID,
            },
        },
    ]
    assert data["border_routers"][0]["on_preferred_network"] is False
    assert data["home_assistant_border_routers"][0]["on_preferred_network"] is False
    assert "spook__thread_set_preferred_network" in data["next"]


@pytest.mark.usefixtures("network")
async def test_a_border_router_without_a_dataset(
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    border_router: BorderRouter,
) -> None:
    """Home Assistant's border router forms no network: told, not guessed at."""
    border_router.answers["get_active_dataset_tlvs"] = None
    border_router.answers["get_active_dataset"] = None
    otbr = await make_otbr()

    result = await call(_NAME, hass_admin_user)

    data = result.data
    assert data["networks"] == []
    own = data["home_assistant_border_routers"][0]
    assert own["has_active_dataset"] is False
    assert own["extended_pan_id"] is None
    assert own["errors"] == {}
    assert data["problems"] == [
        {
            "code": "own_router_without_dataset",
            "message": (
                "The border router OpenThread Border Router has no active "
                "dataset: it forms no Thread network."
            ),
            "about": {"entry_id": otbr.entry_id, "title": "OpenThread Border Router"},
        }
    ]


@pytest.mark.usefixtures("network")
async def test_an_unconfigured_border_router(
    call: CallTool,
    hass_admin_user: MockUser,
    mock_async_zeroconf: MagicMock,
) -> None:
    """A border router of Home Assistant that announces no active timestamp.

    It announces an extended PAN ID of no network, which is no network seen.
    """
    add_home_router(mock_async_zeroconf)
    add_router(
        mock_async_zeroconf,
        instance="HomeAssistant OpenThreadBorderRouter #AAAA",
        server="otbr-2.local.",
        addresses=["fd33::1"],
        extended_address="aaaaaaaaaaaaaaaa",
        extended_pan_id="0badc0de0badc0de",
        network_name="OpenThread-1234",
        vendor="HomeAssistant",
        model="OpenThreadBorderRouter",
        configured=False,
    )

    result = await call(_NAME, hass_admin_user)

    data = result.data
    assert [row["unconfigured"] for row in data["border_routers"]] == [True, None]
    assert data["problems"] == [
        {
            "code": "unconfigured_router",
            "message": (
                "The border router otbr-2.local. is not configured: it forms "
                "no network."
            ),
            "about": {
                "extended_address": "aaaaaaaaaaaaaaaa",
                "server": "otbr-2.local.",
            },
        }
    ]
    assert data["networks_seen"] == [
        {
            "extended_pan_id": HOME_EXTENDED_PAN_ID,
            "network_name": HOME_NAME,
            "router_count": 1,
            "home_assistant_knows": False,
        }
    ]


@pytest.mark.usefixtures("network")
async def test_an_own_router_without_a_dataset_is_told_once(
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    border_router: BorderRouter,
    mock_async_zeroconf: MagicMock,
) -> None:
    """Home Assistant's border router without a dataset is unconfigured on mDNS too.

    The same router: told as Home Assistant's own, not twice.
    """
    border_router.answers["get_active_dataset_tlvs"] = None
    border_router.answers["get_active_dataset"] = None
    await make_otbr()
    add_router(
        mock_async_zeroconf,
        instance="HomeAssistant OpenThreadBorderRouter #0BBF",
        server=OTBR_SERVER,
        addresses=[OTBR_ADDRESS],
        extended_address=OTBR_EXTENDED_ADDRESS,
        extended_pan_id="0badc0de0badc0de",
        network_name="OpenThread-1234",
        vendor="HomeAssistant",
        model="OpenThreadBorderRouter",
        configured=False,
    )

    result = await call(_NAME, hass_admin_user)

    assert result.data["border_routers"][0]["unconfigured"] is True
    assert _codes(result.data) == ["own_router_without_dataset"]
    assert result.data["networks_seen"] == []


@pytest.mark.usefixtures("network")
async def test_stray_routes(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    mock_async_zeroconf: MagicMock,
    host: Host,
) -> None:
    """The host routes into the network via a router nobody announces."""
    await make_otbr()
    await prefer(hass, HOME_NAME)
    add_home_router(mock_async_zeroconf)
    host.routes.append({**host.routes[0], "gateway": "fe80::dead:beef"})

    result = await call(_NAME, hass_admin_user)

    data = result.data
    assert data["routing"][0]["unexpected_routers"] == ["fe80::dead:beef"]
    assert data["problems"] == [
        {
            "code": "stray_routes",
            "message": (
                f"The host has routes into the network {HOME_NAME} via "
                "fe80::dead:beef, which no border router on mDNS announces: left "
                "over, or not a border router."
            ),
            "about": {
                "extended_pan_id": HOME_EXTENDED_PAN_ID,
                "unexpected_routers": ["fe80::dead:beef"],
            },
        }
    ]


@pytest.mark.usefixtures("network")
@pytest.mark.parametrize(
    ("error", "reason", "logged"),
    [
        (
            OSError("Operation not permitted"),
            "Reading the routes of the host failed: Operation not permitted",
            False,
        ),
        (
            RuntimeError("pyroute2 broke"),
            "Reading the routes of the host failed: pyroute2 broke",
            True,
        ),
    ],
)
async def test_routes_that_cannot_be_read(  # noqa: PLR0913, PLR0917  # pylint: disable=too-many-arguments,too-many-positional-arguments
    call: CallTool,
    hass_admin_user: MockUser,
    mock_async_zeroconf: MagicMock,
    host: Host,
    caplog: pytest.LogCaptureFixture,
    error: Exception,
    reason: str,
    logged: bool,  # noqa: FBT001
) -> None:
    """A host without netlink: the routes are not known, and that is told."""
    host.error = error
    add_home_router(mock_async_zeroconf)

    result = await call(_NAME, hass_admin_user)

    data = result.data
    assert data["routing"] is None
    assert data["border_routers"][0]["routes"] is None
    assert data["border_routers"][0]["neighbours"] is None
    assert data["problems"] == [
        {
            "code": "routes_not_read",
            "message": (
                f"{reason} The routes and neighbours of the border routers are "
                "not known."
            ),
            "about": {},
        }
    ]
    # A host that does not allow it is told. Anything else is a bug, for
    # the log.
    assert ("Reading the routes of the Thread networks failed" in caplog.text) is logged


@pytest.mark.usefixtures("network")
async def test_a_failing_call_is_told_per_field(
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    border_router: BorderRouter,
) -> None:
    """The coprocessor version fails: the rest is still read."""
    await make_otbr()
    border_router.answers["get_coprocessor_version"] = OTBRError(
        "unexpected http status 500"
    )

    result = await call(_NAME, hass_admin_user)

    own = result.data["home_assistant_border_routers"][0]
    assert own["coprocessor_version"] is None
    assert own["extended_address"] == OTBR_EXTENDED_ADDRESS
    assert own["extended_pan_id"] == HOME_EXTENDED_PAN_ID
    assert own["errors"] == {
        "coprocessor_version": (
            "The border router failed to answer: unexpected http status 500"
        )
    }


@pytest.mark.usefixtures("network")
async def test_a_dataset_that_cannot_be_read(
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    border_router: BorderRouter,
) -> None:
    """A dataset cut off halfway is told, without a word of what is in it."""
    await make_otbr()
    border_router.answers["get_active_dataset_tlvs"] = bytes.fromhex(HOME_TLV)[:-1]

    result = await call(_NAME, hass_admin_user)

    own = result.data["home_assistant_border_routers"][0]
    assert own["has_active_dataset"] is True
    assert own["network_name"] is None
    assert own["errors"] == {
        "active_dataset": "The border router has a dataset that Spook cannot read."
    }


@pytest.mark.usefixtures("network")
async def test_the_time_runs_out(
    call: CallTool,
    hass_admin_user: MockUser,
    make_otbr: Callable[[], Awaitable[MockConfigEntry]],
    border_router: BorderRouter,
) -> None:
    """A border router that takes its time: what is left is not asked."""
    await make_otbr()

    async def _slow() -> bytes:
        await asyncio.sleep(10)
        return bytes(8)

    border_router.answers["get_extended_address"] = _slow

    with patch(_BUDGET, 0.5):
        result = await call(_NAME, hass_admin_user)

    own = result.data["home_assistant_border_routers"][0]
    assert own["errors"] == {
        "extended_address": (
            "Spook's time for the whole answer, 0.5 seconds, ran out before "
            "the border router answered."
        ),
        "border_agent_id": _OUT_OF_TIME,
        "active_dataset": _OUT_OF_TIME,
        "coprocessor_version": _OUT_OF_TIME,
    }
    assert own["has_active_dataset"] is None


async def test_a_border_router_that_is_not_loaded(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    network: MockConfigEntry,
    border_router: BorderRouter,
) -> None:
    """Home Assistant could not reach its border router when it set up."""
    _ = network
    border_router.answers["get_border_agent_id"] = OTBRError(
        "unexpected http status 503"
    )
    entry = MockConfigEntry(
        domain=OTBR, title="OpenThread Border Router", data={"url": OTBR_URL}
    )
    entry.add_to_hass(hass)
    assert await async_setup_component(hass, OTBR, {})
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY

    result = await call(_NAME, hass_admin_user)

    assert result.data["home_assistant_border_routers"] == [
        {
            "entry_id": entry.entry_id,
            "title": "OpenThread Border Router",
            "state": "setup_retry",
            "url": OTBR_URL,
            "extended_address": None,
            "border_agent_id": None,
            "has_active_dataset": None,
            "channel": None,
            "extended_pan_id": None,
            "network_name": None,
            "coprocessor_version": None,
            "errors": {
                "config_entry": (
                    "The OpenThread Border Router integration has not loaded "
                    "this border router (setup_retry): Spook cannot ask it "
                    "anything."
                )
            },
            "on_preferred_network": None,
        }
    ]


@pytest.mark.usefixtures("network")
async def test_nothing_known(call: CallTool, hass_admin_user: MockUser) -> None:
    """Thread is there, but nothing on it: said plainly."""
    result = await call(_NAME, hass_admin_user)

    data = result.data
    assert data["networks"] == []
    assert data["border_routers"] == []
    assert data["home_assistant_border_routers"] == []
    assert data["problems"] == []
    assert data["next"] == (
        "Nothing to look at: Thread is set up, but Home Assistant knows no "
        "Thread network, sees no border router, and has no border router of "
        "its own."
    )


@pytest.mark.usefixtures("network")
async def test_the_border_routers_page_by_page(
    call: CallTool, hass_admin_user: MockUser, mock_async_zeroconf: MagicMock
) -> None:
    """The border routers seen on mDNS come in pages. The problems see them all."""
    add_home_router(mock_async_zeroconf)
    add_nest_router(mock_async_zeroconf)

    first = await call(_NAME, hass_admin_user, limit=1)

    assert first.data["border_router_total"] == 2  # noqa: PLR2004
    assert [row["extended_address"] for row in first.data["border_routers"]] == [
        OTBR_EXTENDED_ADDRESS
    ]
    assert _codes(first.data) == []
    assert first.data["next"].startswith(
        "spook__thread_network with an offset of 1 for the rest of the 2 border routers"
    )

    second = await call(_NAME, hass_admin_user, limit=1, offset=1)
    assert [row["extended_address"] for row in second.data["border_routers"]] == [
        NEST_EXTENDED_ADDRESS
    ]

    past = await call(_NAME, hass_admin_user, offset=5)
    assert past.data["border_routers"] == []
    assert past.data["next"] == (
        "The offset 5 is past the end: there are 2 border routers. Ask again "
        "with a lower offset."
    )


@pytest.mark.usefixtures("network")
async def test_a_non_admin_is_refused(
    call: CallTool, hass_read_only_user: MockUser
) -> None:
    """The networks of the house are for an administrator."""
    result = await call(_NAME, hass_read_only_user)

    assert result.error
    assert result.data["error"] == "Spook's tools are for administrators only."


@pytest.mark.usefixtures("network")
async def test_a_routes_read_that_hangs(
    hass: HomeAssistant,
    call: CallTool,
    hass_admin_user: MockUser,
    mock_async_zeroconf: MagicMock,
    host: Host,
) -> None:
    """Netlink hangs: told as not read, and the next call joins the same read."""
    add_home_router(mock_async_zeroconf)
    host.hang = threading.Event()

    with patch(_BUDGET, 0.2):
        first = await call(_NAME, hass_admin_user)
        second = await call(_NAME, hass_admin_user)

    for result in (first, second):
        data = result.data
        assert data["routing"] is None
        assert data["border_routers"][0]["routes"] is None
        assert data["border_routers"][0]["neighbours"] is None
        assert data["problems"] == [
            {
                "code": "routes_not_read",
                "message": (
                    "Spook's time for the whole answer, 0.2 seconds, ran out "
                    "before the routes of the host were read. The routes and "
                    "neighbours of the border routers are not known."
                ),
                "about": {},
            }
        ]

    # One read in the executor, not one per call.
    assert host.opened == 1

    # Once it ends, the next call reads again.
    host.hang.set()
    await hass.async_block_till_done(wait_background_tasks=True)
    third = await call(_NAME, hass_admin_user)

    assert third.data["routing"] is not None
    assert third.data["border_routers"][0]["routes"] != []
    assert host.opened == 2  # noqa: PLR2004
