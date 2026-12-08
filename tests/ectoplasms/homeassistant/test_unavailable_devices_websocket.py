"""Tests for spook/unavailable_devices/subscribe."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import STATE_ON, STATE_UNAVAILABLE
from homeassistant.core import CoreState
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.xray.device_availability import SETTLE_AFTER_START
from custom_components.spook.repairs import RepairSetupState

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

COMMAND = "spook/unavailable_devices/subscribe"


class _NoServices:
    """Service manager that sets up no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


class _NoRepairs:
    """Repair manager that sets up no repairs."""

    # What Spook's happiness reads of a repair manager: no rules at all.
    setup_state = RepairSetupState.SET_UP
    repairs: frozenset[Any] = frozenset()
    rules: dict[str, Any] = {}

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the repair manager."""
        self.hass = hass

    async def async_setup(self, *, spread_first_inspections: bool = False) -> None:
        """Set up no repairs."""

    async def async_on_unload(self) -> None:
        """Unload no repairs."""

    def async_note_the_unload(self) -> None:
        """Note an unload, with no rules to stop switching."""


@pytest.fixture(name="lamp")
def fixture_lamp(hass: HomeAssistant) -> tuple[str, str]:
    """Return a lamp of a loaded integration, on, as device and entity ID."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    entry.mock_state(hass, ConfigEntryState.LOADED)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", "lamp")}, name="Lamp"
    )
    light = er.async_get(hass).async_get_or_create(
        "light", "test", "lamp", config_entry=entry, device_id=device.id
    )
    hass.states.async_set(light.entity_id, STATE_ON)
    return device.id, light.entity_id


@pytest.fixture(name="spook_entry")
async def fixture_spook_entry(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
    lamp: tuple[str, str],
    freezer: FrozenDateTimeFactory,
) -> MockConfigEntry:
    """Set up Spook, with only what the command needs, in a home that runs.

    With the clock frozen first: frozen after, it jumps, and the wait for
    the home to settle is over at once.
    """
    _ = skip_dependency_setup, lamp, freezer
    assert await async_setup_component(hass, "http", {})

    async def _async_forward_no_platforms(
        _hass: HomeAssistant, _entry: ConfigEntry
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoRepairs)

    hass.set_state(CoreState.running)
    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def _subscribe(client: MockHAClientWebSocket) -> int:
    """Subscribe, check Home Assistant took it, and return its message ID."""
    await client.send_json_auto_id({"type": COMMAND})
    response = await client.receive_json()

    assert response["success"], response
    return response["id"]


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription."""
    message = await client.receive_json()

    assert message["id"] == msg_id
    assert message["type"] == "event"
    return message["event"]


@pytest.mark.usefixtures("spook_entry")
async def test_a_user_without_admin_rights_follows_what_dropped_off(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    lamp: tuple[str, str],
    freezer: FrozenDateTimeFactory,
) -> None:
    """Test the first event is the whole picture, and a device that goes follows.

    For a user without admin rights: a dashboard is for everybody. Spook
    was just added to a home that runs, so it waits for the home first.
    """
    device_id, entity_id = lamp
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await _subscribe(client)

    waiting = await _next_event(client, msg_id)
    assert waiting["settled"] is False

    freezer.tick(SETTLE_AFTER_START)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    first = await _next_event(client, msg_id)
    assert first["settled"] is True
    assert first["devices"] == []

    hass.states.async_set(entity_id, STATE_UNAVAILABLE)
    went = hass.states.get(entity_id).last_changed
    freezer.tick(timedelta(seconds=10))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()

    gone = await _next_event(client, msg_id)
    assert gone["devices"] == [
        {
            "device_id": device_id,
            "domain": "test",
            "since": went.isoformat(),
            "behind": [],
        }
    ]
    assert gone["integrations"] == []


async def test_spook_going_ends_the_subscription(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    spook_entry: MockConfigEntry,
) -> None:
    """Test an unloading Spook says so, so the frontend waits for it."""
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    assert await hass.config_entries.async_unload(spook_entry.entry_id)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {"not_loaded": True}
