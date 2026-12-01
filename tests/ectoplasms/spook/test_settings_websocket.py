"""Tests for spook/settings/subscribe and spook/settings/update.

The shape of an event is what Spook's frontends read, a card on a
dashboard among them, and frontends out there keep reading it after Spook
moved on. So it is pinned here exactly, key for key.
"""

from __future__ import annotations

from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntryState
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.spook.websocket.settings_subscribe import (
    async_describe_settings,
)
from custom_components.spook.repairs import RepairSetupState
from custom_components.spook.settings import (
    DEFAULT_LOW_BATTERY_LEVEL,
    LOW_BATTERY_LEVEL_MAX,
    LOW_BATTERY_LEVEL_MIN,
    async_get_settings,
)

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

SUBSCRIBE = "spook/settings/subscribe"
UPDATE = "spook/settings/update"

# A level somebody set, other than the default.
SET_LEVEL = 30


class _NoRepairs:
    """Repair manager that sets up no repairs."""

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


class _NoServices:
    """Service manager that sets up no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the service manager."""
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup

    async def _async_forward_no_platforms(
        _hass: HomeAssistant, _entry: ConfigEntry
    ) -> None:
        """Forward no ectoplasm setup."""

    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    monkeypatch.setattr(spook, "SpookRepairManager", _NoRepairs)

    async def _async_set_up() -> MockConfigEntry:
        # With dependencies skipped, the websocket API would find no web
        # server.
        assert await async_setup_component(hass, "http", {})
        await hass.async_block_till_done()

        entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        return entry

    return _async_set_up


async def _subscribe(client: MockHAClientWebSocket) -> int:
    """Subscribe, check Home Assistant took it, and return its message ID."""
    await client.send_json_auto_id({"type": SUBSCRIBE})
    response = await client.receive_json()

    assert response["success"], response
    return response["id"]


async def _next_event(client: MockHAClientWebSocket, msg_id: int) -> dict[str, Any]:
    """Return the next event of the subscription, which has to be on its way.

    A ping goes after it, answered in order: an event that never comes fails
    the test on the pong, instead of waiting for it forever.
    """
    await client.send_json_auto_id({"type": "ping"})
    message = await client.receive_json()

    assert message["type"] == "event", f"no event was on its way: {message}"
    assert message["id"] == msg_id
    assert (await client.receive_json())["type"] == "pong"
    return message["event"]


async def _nothing_sent(client: MockHAClientWebSocket) -> bool:
    """Return whether nothing was sent since the last message read."""
    await client.send_json_auto_id({"type": "ping"})
    return (await client.receive_json())["type"] == "pong"


async def test_every_user_follows_the_settings(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets them, and a change follows.

    A card on a dashboard reads them for whoever looks at it.
    """
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await _subscribe(client)

    assert await _next_event(client, msg_id) == {"settings": {"low_battery_level": 20}}

    async_get_settings(hass).async_set_low_battery_level(35)
    await hass.async_block_till_done()

    assert await _next_event(client, msg_id) == {"settings": {"low_battery_level": 35}}


async def test_an_administrator_sets_the_low_battery_level(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the answer holds every setting as it is now, and followers hear it."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    await client.send_json_auto_id({"type": UPDATE, "low_battery_level": SET_LEVEL})

    # The followers hear it first: the store tells them as it changes, the
    # answer goes once the change is done.
    event = await client.receive_json()
    assert event["id"] == msg_id
    assert event["event"] == {"settings": {"low_battery_level": SET_LEVEL}}

    response = await client.receive_json()
    assert response["success"], response
    assert response["result"] == {"settings": {"low_battery_level": SET_LEVEL}}
    assert async_get_settings(hass).low_battery_level == SET_LEVEL


async def test_nothing_asked_changes_nothing(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test an update without a setting answers, and nobody hears a change."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    await client.send_json_auto_id({"type": UPDATE})
    response = await client.receive_json()

    assert response["result"] == {"settings": {"low_battery_level": 20}}
    assert await _nothing_sent(client)


@pytest.mark.parametrize("level", [0, 100, 20.5, "30", True, None])
async def test_a_level_that_makes_no_sense_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    level: Any,
) -> None:
    """Test a level outside 1 to 99, or not a whole number, changes nothing."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    await client.send_json_auto_id({"type": UPDATE, "low_battery_level": level})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT
    assert async_get_settings(hass).low_battery_level == DEFAULT_LOW_BATTERY_LEVEL


async def test_changing_a_setting_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    await client.send_json_auto_id({"type": UPDATE, "low_battery_level": 30})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED
    assert async_get_settings(hass).low_battery_level == DEFAULT_LOW_BATTERY_LEVEL


async def test_an_unload_ends_it_and_says_so(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test unloading Spook sends a last event, and the subscription ends.

    Set up again, a new subscription works, and the old one hears nothing
    more.
    """
    entry = await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await _subscribe(client)
    await _next_event(client, msg_id)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED

    assert await _next_event(client, msg_id) == {"not_loaded": True}

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    new_id = await _subscribe(client)
    assert await _next_event(client, new_id) == {"settings": {"low_battery_level": 20}}

    async_get_settings(hass).async_set_low_battery_level(40)
    await hass.async_block_till_done()

    assert await _next_event(client, new_id) == {"settings": {"low_battery_level": 40}}
    assert await _nothing_sent(client)


async def test_the_frontend_types_match(hass: HomeAssistant) -> None:
    """Test the frontend's types know every setting, and the same limits.

    TypeScript cannot see Python: a setting added on one side only would
    type check fine and break at runtime.
    """
    shared = Path(__file__).parents[3] / "frontend" / "shared" / "src" / "websocket"
    subscribe = (shared / "settings-subscribe.ts").read_text(encoding="utf-8")
    update = (shared / "settings-update.ts").read_text(encoding="utf-8")

    match = re.search(r"export interface SpookSettings \{(.*?)\}", subscribe, re.DOTALL)
    assert match
    keys = re.findall(r"^\s*(\w+)\??:", match.group(1), re.MULTILINE)
    assert keys == list(async_describe_settings(hass))

    assert f"LOW_BATTERY_LEVEL_MIN = {LOW_BATTERY_LEVEL_MIN};" in update
    assert f"LOW_BATTERY_LEVEL_MAX = {LOW_BATTERY_LEVEL_MAX};" in update
