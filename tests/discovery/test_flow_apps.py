"""Tests for discovery of apps, from the Supervisor's list to the integration's flow.

The path after the card is the one zeroconf takes, tested in `test_flow.py`.
These are about what apps do differently: an app is its slug, its message
goes away when it stops, and the hand-off is the Supervisor's own.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import json
import sys
from typing import TYPE_CHECKING, Any
from unittest.mock import AsyncMock, patch

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant import loader
from homeassistant.config_entries import SOURCE_HASSIO, SOURCE_IGNORE, SOURCE_USER
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers.discovery_flow import DiscoveryKey

import custom_components
from custom_components.spook.const import DOMAIN
from custom_components.spook.discovery import guards

from .conftest import fake_install
from .helpers import app_message, fixtures

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator
    from pathlib import Path

    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.marketplace.conftest import AddRepository

    from .conftest import Discovery

SERVICE, RANZENPOST = app_message(fixtures("ranzenpost", "matches", "apps")[0])
APP_UNIQUE_ID = "ranzenpost:75fd3202_ranzenpost"

# What Ranzenpost does with a message: only its own app, then confirm.
_FAKE_CONFIG_FLOW = '''
"""Config flow of the Ranzenpost stand-in."""

from homeassistant.config_entries import ConfigFlow


class RanzenpostStandInFlow(ConfigFlow, domain="ranzenpost"):
    """Handle a discovered app."""

    async def async_step_hassio(self, discovery_info):
        """Take the app's message."""
        if not discovery_info.slug.endswith("_ranzenpost"):
            return self.async_abort(reason="wrong_addon")
        config = discovery_info.config
        await self.async_set_unique_id(f"{config['host']}:{config['port']}")
        self._abort_if_unique_id_configured()
        return await self.async_step_hassio_confirm()

    async def async_step_hassio_confirm(self, user_input=None):
        """Ask to connect."""
        return self.async_show_form(step_id="hassio_confirm")
'''


@pytest.fixture
def drop_ranzenpost(
    hass: HomeAssistant, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Callable[[], None]]:
    """Return what puts the Ranzenpost stand-in into `custom_components`."""
    folder = tmp_path / "custom_components"
    monkeypatch.setattr(
        custom_components, "__path__", [*custom_components.__path__, str(folder)]
    )

    def _drop() -> None:
        integration = folder / "ranzenpost"
        integration.mkdir(parents=True)
        (integration / "__init__.py").write_text('"""Stand-in."""\n')
        (integration / "config_flow.py").write_text(_FAKE_CONFIG_FLOW)
        (integration / "manifest.json").write_text(
            json.dumps(
                {
                    "domain": "ranzenpost",
                    "name": "Ranzenpost",
                    "codeowners": [],
                    "config_flow": True,
                    "documentation": "https://github.com/githuber110/ranzenpost",
                    "iot_class": "local_push",
                    "requirements": [],
                    "version": "2611.3.1",
                }
            )
        )
        loader.async_clear_custom_components_cache(hass)

    yield _drop

    for module in [
        name for name in sys.modules if name.startswith("custom_components.ranzenpost")
    ]:
        del sys.modules[module]


@pytest.fixture
def ranzenpost_repository(add_repository: AddRepository) -> Repository:
    """Return Ranzenpost, in the Marketplace's default catalog."""
    return add_repository("githuber110/ranzenpost", domain="ranzenpost")


async def test_an_app_gets_a_discovered_card(discovery: Discovery) -> None:
    """An app that asks for an integration shows up under Spook, keyed by its slug."""
    await discovery.announce_app(SERVICE, RANZENPOST)

    (flow,) = discovery.flows()
    assert flow["step_id"] == "explain"
    assert flow["context"]["unique_id"] == APP_UNIQUE_ID
    assert flow["context"]["title_placeholders"] == {
        "device": "Ranzenpost (IServ) app",
        "name": "Ranzenpost",
    }
    assert flow["context"]["discovery_key"] == DiscoveryKey(
        domain=DOMAIN, key=("apps", "75fd3202_ranzenpost"), version=1
    )


async def test_another_app_gets_no_card(discovery: Discovery) -> None:
    """Only the integration's own app."""
    await discovery.announce_app(
        *app_message(fixtures("ranzenpost", "look_alikes", "apps")[0])
    )

    assert discovery.flows() == []


async def test_an_app_that_stops_loses_its_card(discovery: Discovery) -> None:
    """Its message goes when it stops, and so does the card."""
    await discovery.announce_app(SERVICE, RANZENPOST)

    discovery.apps.withdraw(RANZENPOST.uuid)
    await discovery.hass.async_block_till_done()

    assert discovery.flows() == []


async def test_ignoring_an_app_sticks_and_taking_it_back_shows_it_again(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Ignore and un-ignore work through Spook's own key, by the app's slug."""
    await discovery.announce_app(SERVICE, RANZENPOST)
    (flow,) = discovery.flows()

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": flow["context"]["discovery_key"],
        },
        data={"unique_id": APP_UNIQUE_ID, "title": "Ranzenpost"},
    )
    await hass.async_block_till_done()

    await discovery.announce_app(SERVICE, RANZENPOST)
    assert discovery.flows() == []

    (ignored,) = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]
    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        APP_UNIQUE_ID
    ]


async def test_installed_when_home_assistant_started_is_left_to_it(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Home Assistant read the app's message itself when it started."""
    # Spook remembered what there was as it started, without Ranzenpost.
    # Forgotten here, for a start with it.
    # pylint: disable-next=protected-access
    del hass.data[guards._INSTALLED_AT_START]  # noqa: SLF001

    with patch.object(
        guards,
        "async_get_custom_components",
        AsyncMock(return_value={"ranzenpost": object()}),
    ):
        await guards.async_remember_installed(hass)
        await discovery.announce_app(SERVICE, RANZENPOST)

    assert discovery.flows() == []


async def test_installed_since_the_start_keeps_the_card(discovery: Discovery) -> None:
    """Home Assistant reads it only after a restart; until then the card is Spook's."""
    with patch.object(
        guards,
        "async_get_custom_components",
        AsyncMock(return_value={"ranzenpost": object()}),
    ):
        await discovery.announce_app(SERVICE, RANZENPOST)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        APP_UNIQUE_ID
    ]


async def test_a_reload_of_spook_is_no_restart(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Installed since Home Assistant started, then Spook reloads: the card stays.

    Home Assistant's discovery of apps still does not know the integration,
    so what Spook remembers is what there was when it first started: no
    Ranzenpost.
    """
    with patch.object(
        guards,
        "async_get_custom_components",
        AsyncMock(return_value={"ranzenpost": object()}),
    ):
        await guards.async_remember_installed(hass)
        await discovery.announce_app(SERVICE, RANZENPOST)

    assert [flow["context"]["unique_id"] for flow in discovery.flows()] == [
        APP_UNIQUE_ID
    ]


@pytest.mark.parametrize("source", [SOURCE_USER, SOURCE_IGNORE])
async def test_an_entry_made_meanwhile_takes_the_card_down(
    hass: HomeAssistant, discovery: Discovery, source: str
) -> None:
    """Set up or ignored elsewhere before the next read: the card goes with it."""
    await discovery.announce_app(SERVICE, RANZENPOST)
    assert len(discovery.flows()) == 1

    MockConfigEntry(domain="ranzenpost", source=source).add_to_hass(hass)
    await discovery.announce_app(SERVICE, RANZENPOST)

    assert discovery.flows() == []


async def test_install_and_hand_off_to_the_apps_flow(
    hass: HomeAssistant,
    discovery: Discovery,
    ranzenpost_repository: Repository,
    drop_ranzenpost: Callable[[], None],
) -> None:
    """The integration's own flow gets the message as Home Assistant would give it."""
    fake_install(ranzenpost_repository, drop_ranzenpost)
    await discovery.announce_app(SERVICE, RANZENPOST)
    (flow,) = discovery.flows()
    card = await hass.config_entries.flow.async_configure(flow["flow_id"])

    result: dict[str, Any] = await hass.config_entries.flow.async_configure(
        card["flow_id"], {}
    )
    if result["type"] is FlowResultType.SHOW_PROGRESS:
        await hass.async_block_till_done()
        result = await hass.config_entries.flow.async_configure(card["flow_id"])

    assert result["reason"] == "handed_off"
    handed_to = hass.config_entries.flow.async_get(result["next_flow"][1])
    assert handed_to["handler"] == "ranzenpost"
    assert handed_to["step_id"] == "hassio_confirm"
    assert handed_to["context"]["unique_id"] == "75fd3202-ranzenpost:8099"
    assert handed_to["context"]["source"] == SOURCE_HASSIO
    assert handed_to["context"]["discovery_key"] == DiscoveryKey(
        domain="hassio", key=RANZENPOST.uuid, version=1
    )


async def test_home_assistant_taking_the_message_takes_the_card_down(
    hass: HomeAssistant,
    discovery: Discovery,
    drop_ranzenpost: Callable[[], None],
) -> None:
    """Installed since the start, then the app announces: Home Assistant's card wins.

    Home Assistant hears a new message at once, and starts the integration's
    own flow for it. Spook's card goes, and does not come back on the next
    read of the list.
    """
    await discovery.announce_app(SERVICE, RANZENPOST)
    assert len(discovery.flows()) == 1

    # What Home Assistant does with the message, now that it has Ranzenpost.
    drop_ranzenpost()
    await hass.config_entries.flow.async_init(
        "ranzenpost",
        context={
            "source": SOURCE_HASSIO,
            "discovery_key": DiscoveryKey(
                domain="hassio", key=RANZENPOST.uuid, version=1
            ),
        },
        data=RANZENPOST,
    )
    await discovery.announce_app(SERVICE, RANZENPOST)

    assert discovery.flows() == []
    assert [
        flow["context"]["source"]
        for flow in hass.config_entries.flow.async_progress_by_handler("ranzenpost")
    ] == [SOURCE_HASSIO]

    await discovery.announce_app(SERVICE, RANZENPOST)
    assert discovery.flows() == []


async def test_a_card_somebody_works_through_stays(
    hass: HomeAssistant,
    discovery: Discovery,
    drop_ranzenpost: Callable[[], None],
) -> None:
    """Taken over by Home Assistant's card, but not while somebody is in Spook's."""
    await discovery.announce_app(SERVICE, RANZENPOST)
    (flow,) = discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    drop_ranzenpost()
    await hass.config_entries.flow.async_init(
        "ranzenpost",
        context={
            "source": SOURCE_HASSIO,
            "discovery_key": DiscoveryKey(
                domain="hassio", key=RANZENPOST.uuid, version=1
            ),
        },
        data=RANZENPOST,
    )
    await discovery.announce_app(SERVICE, RANZENPOST)

    assert [card["flow_id"] for card in discovery.flows()] == [flow["flow_id"]]
