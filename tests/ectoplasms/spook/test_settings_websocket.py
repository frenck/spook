"""Tests for spook/settings/subscribe and spook/settings/update.

The shape of an event is what Spook's frontends read, a card on a
dashboard among them, and frontends out there keep reading it after Spook
moved on. So it is pinned here exactly, key for key.
"""

from __future__ import annotations

from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry
import pytest

from homeassistant.components import websocket_api
from homeassistant.components.energy.data import async_get_manager
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr, entity_registry as er

from custom_components.spook.frontend.browser_tab import ICON_SIZES, ICON_UPLOAD_URL
from custom_components.spook.ectoplasms.spook.websocket.settings_subscribe import (
    async_describe_settings,
)
from custom_components.spook.base.settings import (
    BROWSER_TAB_ICON,
    BROWSER_TAB_TITLE,
    BROWSER_TAB_TITLE_LONGEST,
    CHOICE_SETTINGS,
    DEFAULT_LOW_BATTERY_LEVEL,
    LOW_BATTERY_LEVEL,
    DISCOVERY,
    NUMBER_SETTINGS,
    SWITCH_SETTINGS,
    TEXT_SETTINGS,
    VSCODE_ACCESS,
    async_get_settings,
)

from tests.bare_spook_helpers import bare_spook
from tests.base.websocket_helpers import next_event, nothing_sent, subscribe_to_events
from tests.energy_settings_helpers import async_save_energy

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

    from tests.conftest import Upload

SUBSCRIBE = "spook/settings/subscribe"
UPDATE = "spook/settings/update"

# A level somebody set, other than the default.
SET_LEVEL = 30


def _settings(**changes: int | bool | str | None) -> dict[str, Any]:
    """Return an event with every setting at its default, but these.

    Without an energy dashboard, so without a home battery.
    """
    return {
        "settings": {
            **{key: setting.default for key, setting in NUMBER_SETTINGS.items()},
            **SWITCH_SETTINGS,
            **dict.fromkeys(TEXT_SETTINGS),
            **{key: setting.default for key, setting in CHOICE_SETTINGS.items()},
        }
        | changes,
        "home_batteries": {"devices": [], "entities": []},
    }


@pytest.fixture(name="set_up_spook")
def fixture_set_up_spook(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    skip_dependency_setup: None,
) -> Any:
    """Return what sets Spook up, without its repairs, actions and platforms."""
    _ = skip_dependency_setup
    return bare_spook(hass, monkeypatch)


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
    msg_id = await subscribe_to_events(client, SUBSCRIBE)

    assert await next_event(client, msg_id) == _settings(low_battery_level=20)

    async_get_settings(hass).async_set_numbers({LOW_BATTERY_LEVEL: 35})
    await hass.async_block_till_done()

    assert await next_event(client, msg_id) == _settings(low_battery_level=35)


async def test_the_home_batteries_come_along(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test the energy dashboard's batteries are sent, and again when changed.

    The batteries card leaves them out: they are run down on purpose.
    """
    entry = MockConfigEntry(domain="inverter")
    entry.add_to_hass(hass)
    device_id = (
        dr.async_get(hass)
        .async_get_or_create(
            config_entry_id=entry.entry_id, identifiers={("inverter", "battery")}
        )
        .id
    )
    hass.config.components.add("energy")
    energy = await async_get_manager(hass)
    meter = (
        er.async_get(hass)
        .async_get_or_create("sensor", "inverter", "meter", device_id=device_id)
        .entity_id
    )
    await async_save_energy(
        energy, {"energy_sources": [{"type": "battery", "stat_energy_from": meter}]}
    )
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)

    assert await next_event(client, msg_id) == _settings() | {
        "home_batteries": {"devices": [device_id], "entities": [meter]}
    }

    await async_save_energy(energy, {"energy_sources": []})
    await hass.async_block_till_done()

    assert await next_event(client, msg_id) == _settings()


async def test_an_administrator_sets_the_low_battery_level(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the answer holds every setting as it is now, and followers hear it."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    await client.send_json_auto_id({"type": UPDATE, "low_battery_level": SET_LEVEL})

    # The followers hear it first: the store tells them as it changes, the
    # answer goes once the change is done.
    event = await client.receive_json()
    assert event["id"] == msg_id
    assert event["event"] == _settings(low_battery_level=SET_LEVEL)

    response = await client.receive_json()
    assert response["success"], response
    assert response["result"] == _settings(low_battery_level=SET_LEVEL)
    assert async_get_settings(hass).low_battery_level == SET_LEVEL


async def test_several_settings_are_one_change(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test settings asked together are set together, and heard about once."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    await client.send_json_auto_id(
        {
            "type": UPDATE,
            "low_battery_level": SET_LEVEL,
            "unused_custom_integrations_grace_days": 30,
        }
    )

    expected = _settings(
        low_battery_level=SET_LEVEL, unused_custom_integrations_grace_days=30
    )
    assert (await client.receive_json())["event"] == expected
    assert (await client.receive_json())["result"] == expected
    assert await nothing_sent(client)


async def test_an_administrator_switches_discovery_off(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test discovery is on until switched off, and followers hear the flip."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    assert (await next_event(client, msg_id))["settings"]["discovery"] is True

    await client.send_json_auto_id({"type": UPDATE, "discovery": False})

    assert (await client.receive_json())["event"] == _settings(discovery=False)
    response = await client.receive_json()
    assert response["success"], response
    assert response["result"] == _settings(discovery=False)
    assert not async_get_settings(hass).switch(DISCOVERY)


async def test_a_number_and_a_switch_are_one_change(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a number and a switch asked together are heard about once."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    await client.send_json_auto_id(
        {"type": UPDATE, "low_battery_level": SET_LEVEL, "discovery": False}
    )

    expected = _settings(low_battery_level=SET_LEVEL, discovery=False)
    assert (await client.receive_json())["event"] == expected
    assert (await client.receive_json())["result"] == expected
    assert await nothing_sent(client)


async def test_a_number_and_a_text_are_one_change(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a number and a text asked together are heard about once, as one."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    await client.send_json_auto_id(
        {
            "type": UPDATE,
            "low_battery_level": SET_LEVEL,
            BROWSER_TAB_TITLE: "Beach house",
        }
    )

    expected = _settings(low_battery_level=SET_LEVEL, browser_tab_title="Beach house")
    assert (await client.receive_json())["event"] == expected
    assert (await client.receive_json())["result"] == expected
    assert await nothing_sent(client)


async def test_an_administrator_picks_where_vscode_connects_from(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test VS Code connects from the home network until somebody picks another."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    settings = (await next_event(client, msg_id))["settings"]
    assert settings[VSCODE_ACCESS] == "home_network"

    for access in ("anywhere", "home_network_tailscale", "nowhere", "home_network"):
        await client.send_json_auto_id({"type": UPDATE, VSCODE_ACCESS: access})

        assert (await client.receive_json())["event"] == _settings(vscode_access=access)
        assert (await client.receive_json())["result"] == _settings(
            vscode_access=access
        )
        assert async_get_settings(hass).choice(VSCODE_ACCESS) == access


@pytest.mark.parametrize("access", ["home", "Nowhere", "", None, True, 1])
async def test_a_place_vscode_connects_from_that_is_no_choice_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    access: Any,
) -> None:
    """Test only one of the choices changes it: no guessing."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    await client.send_json_auto_id({"type": UPDATE, VSCODE_ACCESS: access})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT
    assert async_get_settings(hass).choice(VSCODE_ACCESS) == "home_network"


@pytest.mark.parametrize("switch", [0, 1, "off", "false", None])
async def test_a_switch_that_is_no_yes_or_no_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    switch: Any,
) -> None:
    """Test anything but true or false changes nothing: no guessing."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    await client.send_json_auto_id({"type": UPDATE, "discovery": switch})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT
    assert async_get_settings(hass).switch(DISCOVERY)


@pytest.mark.parametrize("days", [-1, 366, 7.5])
async def test_a_grace_that_makes_no_sense_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    days: Any,
) -> None:
    """Test a grace outside 0 to 365 days, or not whole, changes nothing."""
    await set_up_spook()
    client = await hass_ws_client(hass)

    await client.send_json_auto_id(
        {"type": UPDATE, "unused_custom_integrations_grace_days": days}
    )
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT


async def test_nothing_asked_changes_nothing(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test an update without a setting answers, and nobody hears a change."""
    await set_up_spook()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    await client.send_json_auto_id({"type": UPDATE})
    response = await client.receive_json()

    assert response["result"] == _settings(low_battery_level=20)
    assert await nothing_sent(client)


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


async def test_an_administrator_sets_a_browser_tab_title_and_icon(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test a title and an uploaded icon are taken, and followed.

    And an empty field clears one: what the panel sends for it.
    """
    await set_up_spook()
    image_id = await upload()
    client = await hass_ws_client(hass)
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    await client.send_json_auto_id(
        {
            "type": UPDATE,
            BROWSER_TAB_TITLE: " Beach house ",
            BROWSER_TAB_ICON: image_id,
        }
    )

    expected = _settings(browser_tab_title="Beach house", browser_tab_icon=image_id)
    assert (await client.receive_json())["event"] == expected
    assert (await client.receive_json())["result"] == expected

    await client.send_json_auto_id({"type": UPDATE, BROWSER_TAB_TITLE: ""})

    expected = _settings(browser_tab_icon=image_id)
    assert (await client.receive_json())["event"] == expected
    assert (await client.receive_json())["result"] == expected


async def test_an_icon_that_is_not_there_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test an icon that is not an uploaded image is refused, and says which.

    It would show as a broken image in every tab, for everybody.
    """
    await set_up_spook()
    await upload()
    client = await hass_ws_client(hass)
    nowhere = "0123456789abcdef0123456789abcdef"

    await client.send_json_auto_id(
        {
            "type": UPDATE,
            BROWSER_TAB_TITLE: "Beach house",
            BROWSER_TAB_ICON: nowhere,
        }
    )
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND
    assert nowhere in response["error"]["message"]
    # Refused as a whole: the title is not set either.
    assert async_get_settings(hass).text(BROWSER_TAB_TITLE) is None


async def test_an_image_of_somebody_else_is_refused_as_icon(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    upload: Upload,
) -> None:
    """Test an uploaded image that Spook did not upload is refused.

    Like the picture of a person, even under the name the panel gives an
    icon. Spook deletes the icon it replaces, and that is not Spook's to
    delete.
    """
    await set_up_spook()
    picture = await upload(through_spook=False)
    client = await hass_ws_client(hass)

    await client.send_json_auto_id({"type": UPDATE, BROWSER_TAB_ICON: picture})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_NOT_FOUND
    assert async_get_settings(hass).text(BROWSER_TAB_ICON) is None


@pytest.mark.parametrize(
    "refused",
    [
        (BROWSER_TAB_TITLE, "x" * 65, "64 characters"),
        (BROWSER_TAB_TITLE, 42, "expected text"),
        (BROWSER_TAB_ICON, "/local/tab.png", "uploaded"),
        (BROWSER_TAB_ICON, "https://example.com/tab.png", "uploaded"),
        (BROWSER_TAB_ICON, "../../secrets.yaml", "uploaded"),
    ],
)
async def test_a_text_that_makes_no_sense_is_refused(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    set_up_spook: Any,
    refused: tuple[str, Any, str],
) -> None:
    """Test a title or icon Spook cannot use is refused, and says why."""
    key, value, reason = refused
    await set_up_spook()
    client = await hass_ws_client(hass)

    await client.send_json_auto_id({"type": UPDATE, key: value})
    response = await client.receive_json()

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_INVALID_FORMAT
    assert reason in response["error"]["message"]
    assert async_get_settings(hass).text(key) is None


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
    msg_id = await subscribe_to_events(client, SUBSCRIBE)
    await next_event(client, msg_id)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED

    assert await next_event(client, msg_id) == {"not_loaded": True}

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    new_id = await subscribe_to_events(client, SUBSCRIBE)
    assert await next_event(client, new_id) == _settings(low_battery_level=20)

    async_get_settings(hass).async_set_numbers({LOW_BATTERY_LEVEL: 40})
    await hass.async_block_till_done()

    assert await next_event(client, new_id) == _settings(low_battery_level=40)
    assert await nothing_sent(client)


async def test_the_frontend_types_match(hass: HomeAssistant) -> None:
    """Test the frontend's types know every setting, and the same limits.

    TypeScript cannot see Python: a setting added on one side only would
    type check fine and break at runtime.
    """
    shared = Path(__file__).parents[3] / "frontend" / "shared" / "src" / "websocket"
    subscribe = (shared / "settings-subscribe.ts").read_text(encoding="utf-8")
    update = (shared / "settings-update.ts").read_text(encoding="utf-8")

    # The numbers, the switches, the texts and the choices each have an
    # interface of their own, and `SpookSettings` is them together.
    keys: list[str] = []
    for interface in (
        "SpookNumberSettings",
        "SpookSwitchSettings",
        "SpookTextSettings",
        "SpookChoiceSettings",
    ):
        match = re.search(
            rf"export interface {interface} \{{(.*?)\}}", subscribe, re.DOTALL
        )
        assert match
        keys += re.findall(r"^\s*(\w+)\??:", match.group(1), re.MULTILINE)
    assert keys == list(async_describe_settings(hass))

    limits = {
        key: (int(lowest), int(highest))
        for key, lowest, highest in re.findall(
            r"(\w+):\s*\{\s*lowest:\s*(\d+),\s*highest:\s*(\d+),?\s*\}", update
        )
    }
    assert limits == {
        key: (setting.lowest, setting.highest)
        for key, setting in NUMBER_SETTINGS.items()
    }

    # Each choice, in the same order: the panel shows them in it.
    choices = {
        key: tuple(re.findall(r'"(\w+)"', listed))
        for key, listed in re.findall(r"(\w+):\s*\[([^\]]*)\]\s*as const", update)
    }
    assert choices == {key: setting.choices for key, setting in CHOICE_SETTINGS.items()}

    longest = re.search(r"BROWSER_TAB_TITLE_LONGEST = (\d+);", update)
    assert longest
    assert int(longest.group(1)) == BROWSER_TAB_TITLE_LONGEST

    # Where the panel uploads an icon, the only way Spook takes one, and
    # the smallest it takes: the biggest copy the manifest names.
    url = re.search(r'BROWSER_TAB_ICON_UPLOAD = "([^"]+)";', update)
    assert url
    assert url.group(1) == ICON_UPLOAD_URL

    smallest = re.search(r"BROWSER_TAB_ICON_SMALLEST = (\d+);", update)
    assert smallest
    assert int(smallest.group(1)) == max(ICON_SIZES)
