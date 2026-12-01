"""Tests for discovery's apps listener, against a stand-in for the Supervisor."""

# pylint: disable=redefined-outer-name
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch
from uuid import UUID

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import Discovery as SupervisorMessage
import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.components import hassio
from homeassistant.util import dt as dt_util

from custom_components.spook.discovery.entries import load_catalog
from custom_components.spook.discovery.listeners.apps import (
    REFRESH_INTERVAL,
    AppsListener,
)

from .helpers import fixtures

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.service_info.hassio import HassioServiceInfo

    from custom_components.spook.discovery.entries import CatalogEntry


def _message(fixture: dict[str, Any]) -> SupervisorMessage:
    """Return a fixture as the Supervisor lists it."""
    return SupervisorMessage(
        addon=fixture["slug"],
        service=fixture["service"],
        uuid=UUID(fixture["uuid"]),
        config=dict(fixture["config"]),
    )


RANZENPOST = _message(fixtures("ranzenpost", "matches", "apps")[0])
OTHER_APP = _message(fixtures("ranzenpost", "look_alikes", "apps")[0])
MQTT = SupervisorMessage(
    addon="core_mosquitto",
    service="mqtt",
    uuid=UUID("11111111111111111111111111111111"),
    config={"host": "core-mosquitto"},
)


@dataclass
class Supervisor:
    """The Supervisor, as far as discovery asks it things."""

    messages: list[SupervisorMessage] = field(default_factory=list)
    names: dict[str, str] = field(
        default_factory=lambda: {
            "75fd3202_ranzenpost": "Ranzenpost (IServ)",
            "a1b2c3d4_other_app": "Other app",
            "core_mosquitto": "Mosquitto broker",
        }
    )
    down: bool = False
    asked_for_names: list[str] = field(default_factory=list)

    async def list(self) -> list[SupervisorMessage]:
        """Return the messages of the apps that run."""
        if self.down:
            msg = "Supervisor is restarting"
            raise SupervisorError(msg)
        return list(self.messages)

    async def addon_info(self, slug: str) -> SimpleNamespace:
        """Return an app's details, its name among them."""
        self.asked_for_names.append(slug)
        if slug not in self.names:
            msg = f"App {slug} is not installed"
            raise SupervisorError(msg)
        return SimpleNamespace(name=self.names[slug])


@pytest.fixture
def supervisor(hass: HomeAssistant) -> Iterator[Supervisor]:
    """Return the Supervisor stand-in, on a system that has one."""
    hass.config.components.add("hassio")
    stand_in = Supervisor()
    client = SimpleNamespace(
        discovery=SimpleNamespace(list=stand_in.list),
        addons=SimpleNamespace(addon_info=stand_in.addon_info),
    )
    with patch.object(hassio, "get_supervisor_client", return_value=client):
        yield stand_in


def _listener(
    hass: HomeAssistant,
) -> tuple[AppsListener, list[tuple[str, HassioServiceInfo]], list[str]]:
    """Return a listener for the real catalog, and what it reports."""
    found: list[tuple[str, HassioServiceInfo]] = []
    gone: list[str] = []

    def _found(entry: CatalogEntry, info: HassioServiceInfo) -> None:
        found.append((entry.domain, info))

    listener = AppsListener(hass, load_catalog().values(), _found, gone.append)
    return listener, found, gone


async def test_it_reads_the_list_when_it_starts(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """An app that runs already is reported, the way Home Assistant hands it over."""
    supervisor.messages = [RANZENPOST, MQTT]
    listener, found, _ = _listener(hass)

    await listener.async_start()

    assert len(found) == 1
    domain, info = found[0]
    assert domain == "ranzenpost"
    assert info.slug == "75fd3202_ranzenpost"
    assert info.name == "Ranzenpost (IServ)"
    assert info.uuid == RANZENPOST.uuid.hex
    assert info.config == {**RANZENPOST.config, "addon": "Ranzenpost (IServ)"}

    # Only the apps of the catalog are looked up, Mosquitto is none of them.
    assert supervisor.asked_for_names == ["75fd3202_ranzenpost"]
    await listener.async_stop()


async def test_another_app_with_the_same_service_is_not_reported(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """The integration only takes the message of its own app, and so does Spook."""
    supervisor.messages = [OTHER_APP]
    listener, found, _ = _listener(hass)

    await listener.async_start()

    assert not found
    await listener.async_stop()


async def test_it_reads_the_list_again_on_a_timer(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """An app that starts later is found, one that stops is gone."""
    listener, found, gone = _listener(hass)
    await listener.async_start()
    assert not found

    supervisor.messages = [RANZENPOST]
    async_fire_time_changed(hass, dt_util.utcnow() + REFRESH_INTERVAL)
    await hass.async_block_till_done()

    assert [domain for domain, _ in found] == ["ranzenpost"]

    supervisor.messages = []
    async_fire_time_changed(hass, dt_util.utcnow() + REFRESH_INTERVAL * 2)
    await hass.async_block_till_done()

    assert gone == [RANZENPOST.uuid.hex]

    # The name was asked once, not on every read.
    assert supervisor.asked_for_names == ["75fd3202_ranzenpost"]
    await listener.async_stop()


async def test_a_supervisor_that_does_not_answer_changes_nothing(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """Nothing found, nothing gone: the next read tells."""
    supervisor.messages = [RANZENPOST]
    listener, found, gone = _listener(hass)
    await listener.async_start()

    supervisor.down = True
    await listener.async_refresh()

    assert len(found) == 1
    assert not gone
    await listener.async_stop()


async def test_an_app_that_cannot_be_looked_up_is_skipped(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """Uninstalled while its message lingers: no card, and asked again next time."""
    supervisor.messages = [RANZENPOST]
    del supervisor.names["75fd3202_ranzenpost"]
    listener, found, _ = _listener(hass)

    await listener.async_start()
    await listener.async_refresh()

    assert not found
    assert supervisor.asked_for_names == ["75fd3202_ranzenpost"] * 2
    await listener.async_stop()


async def test_without_the_supervisor_it_stays_silent(hass: HomeAssistant) -> None:
    """No Supervisor, no apps: nothing to read, and no timer."""
    listener, found, _ = _listener(hass)

    with patch.object(hassio, "get_supervisor_client") as client:
        await listener.async_start()
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(hours=1))
        await hass.async_block_till_done()

    client.assert_not_called()
    assert not found
    await listener.async_stop()


async def test_stopped_it_reads_no_more(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """Off is off: the timer goes with it."""
    listener, found, _ = _listener(hass)
    await listener.async_start()
    await listener.async_stop()

    supervisor.messages = [RANZENPOST]
    async_fire_time_changed(hass, dt_util.utcnow() + REFRESH_INTERVAL)
    await hass.async_block_till_done()

    assert not found


async def test_a_message_that_changes_keeps_its_id_and_is_read_again(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """The Supervisor keeps a message's ID when the app says something new.

    So the hand-off gets the new address, not the one Spook read first.
    """
    supervisor.messages = [RANZENPOST]
    listener, found, _ = _listener(hass)
    await listener.async_start()

    moved = replace(RANZENPOST, config={**RANZENPOST.config, "host": "moved"})
    supervisor.messages = [moved]
    await listener.async_refresh()

    assert [info.config["host"] for _, info in found] == [
        RANZENPOST.config["host"],
        "moved",
    ]
    assert {info.uuid for _, info in found} == {RANZENPOST.uuid.hex}

    # The app's name is asked once, not for every read.
    assert supervisor.asked_for_names == ["75fd3202_ranzenpost"]
    await listener.async_stop()


async def test_a_message_that_stops_matching_is_gone(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """The same message without its token is no longer one Spook suggests."""
    supervisor.messages = [RANZENPOST]
    listener, found, gone = _listener(hass)
    await listener.async_start()

    config = {key: value for key, value in RANZENPOST.config.items() if key != "token"}
    supervisor.messages = [replace(RANZENPOST, config=config)]
    await listener.async_refresh()

    assert len(found) == 1
    assert gone == [RANZENPOST.uuid.hex]
    await listener.async_stop()


async def test_a_message_that_starts_matching_is_found(
    hass: HomeAssistant, supervisor: Supervisor
) -> None:
    """A message that gets its token later is found then, under the same ID."""
    config = {key: value for key, value in RANZENPOST.config.items() if key != "token"}
    supervisor.messages = [replace(RANZENPOST, config=config)]
    listener, found, _ = _listener(hass)
    await listener.async_start()
    assert not found

    supervisor.messages = [RANZENPOST]
    await listener.async_refresh()

    assert [info.uuid for _, info in found] == [RANZENPOST.uuid.hex]
    await listener.async_stop()
