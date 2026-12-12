"""Tests for spook/happiness/list_found.

The shape is what Spook's panel reads, and a panel out there keeps reading it
after Spook moved on. So it is pinned here exactly, key for key.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
import re
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import area_registry as ar, device_registry as dr

from custom_components.spook.happiness.catalogue import CHECKS
from custom_components.spook.happiness.gathering import DATA_HAPPINESS
from custom_components.spook.happiness.model import measure_happiness
from custom_components.spook.happiness.readings import (
    CheckState,
    Found,
    FoundKind,
    Reading,
)
from custom_components.spook.xray.model import async_get_xray

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

COMMAND = "spook/happiness/list_found"

# Every key of a thing, and of the integration behind one. Forever, once shipped.
THING_KEYS = {
    "kind",
    "thing_id",
    "counts",
    "first_seen",
    "name",
    "area",
    "integration",
}
INTEGRATION_KEYS = {
    "domain",
    "reason",
    "error_reason_translation_domain",
    "error_reason_translation_key",
    "error_reason_translation_placeholders",
}

SEEN = datetime(2026, 12, 9, 8, tzinfo=UTC)


async def _list(client: Any) -> dict[str, Any]:
    """Return the answer to the command."""
    await client.send_json_auto_id({"type": COMMAND})
    return await client.receive_json()


def _found(hass: HomeAssistant, **found: tuple[Found, ...]) -> None:
    """Have the happiness be one where these checks found these things."""
    readings = {check.key: Reading(CheckState.PASSED) for check in CHECKS}
    for key, things in found.items():
        readings[key] = replace(Reading(CheckState.FAILED), found=things)
    hass.data[DATA_HAPPINESS].happiness = measure_happiness(readings)


def _device(hass: HomeAssistant, name: str, **kwargs: Any) -> dr.DeviceEntry:
    """Return a device of an integration of its own."""
    entry = MockConfigEntry(domain="test")
    entry.add_to_hass(hass)
    return dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={("test", entry.entry_id)},
        name=name,
        **kwargs,
    )


async def test_the_whole_shape(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test a device and an integration, key for key."""
    await set_up_spook()
    device = _device(hass, "0x00158d")
    hallway = ar.async_get(hass).async_create("Hallway")
    dr.async_get(hass).async_update_device(
        device.id, name_by_user="Motion sensor", area_id=hallway.id
    )
    entry = MockConfigEntry(
        domain="hue",
        title="Bridge",
        state=ConfigEntryState.SETUP_RETRY,
        reason="Timed out",
    )
    entry.add_to_hass(hass)
    _found(
        hass,
        mesh_devices_offline=(Found(FoundKind.DEVICE, device.id, first_seen=SEEN),),
        integration_retrying=(
            Found(FoundKind.CONFIG_ENTRY, entry.entry_id, counts=False),
        ),
    )

    response = await _list(await hass_ws_client(hass))

    assert response["success"], response
    found = response["result"]["found"]
    assert found == {
        "mesh_devices_offline": [
            {
                "kind": "device",
                "thing_id": device.id,
                "counts": True,
                "first_seen": "2026-12-09T08:00:00+00:00",
                "name": "Motion sensor",
                "area": "Hallway",
                "integration": None,
            }
        ],
        "integration_retrying": [
            {
                "kind": "config_entry",
                "thing_id": entry.entry_id,
                "counts": False,
                "first_seen": None,
                "name": "Bridge",
                "area": None,
                "integration": {
                    "domain": "hue",
                    "reason": "Timed out",
                    "error_reason_translation_domain": None,
                    "error_reason_translation_key": None,
                    "error_reason_translation_placeholders": None,
                },
            }
        ],
    }
    assert set(found["mesh_devices_offline"][0]) == THING_KEYS
    assert set(found["integration_retrying"][0]["integration"]) == INTEGRATION_KEYS


async def test_the_oldest_comes_first_and_what_is_gone_is_left_out(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test the order, a thing gone since, and a check with nothing left to name."""
    await set_up_spook()
    newer = _device(hass, "Newer")
    older = _device(hass, "Older")
    between = _device(hass, "Between")
    _found(
        hass,
        low_batteries=(
            Found(FoundKind.DEVICE, newer.id, first_seen=SEEN + timedelta(hours=2)),
            Found(FoundKind.DEVICE, "gone", first_seen=SEEN),
            Found(FoundKind.DEVICE, between.id, first_seen=SEEN + timedelta(hours=1)),
            Found(FoundKind.DEVICE, older.id, first_seen=SEEN),
        ),
        integration_setup_failed=(Found(FoundKind.CONFIG_ENTRY, "gone"),),
    )

    response = await _list(await hass_ws_client(hass))

    found = response["result"]["found"]
    assert [thing["name"] for thing in found["low_batteries"]] == [
        "Older",
        "Between",
        "Newer",
    ]
    assert "integration_setup_failed" not in found


async def test_xray_has_a_page_for_every_device(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test X-ray knows the devices its overview draws no square for either.

    The panel links every device named here to its page in X-ray.
    """
    await set_up_spook()
    service = _device(hass, "Service", entry_type=dr.DeviceEntryType.SERVICE)
    nowhere = _device(hass, "Nowhere")
    _found(
        hass,
        low_batteries=tuple(
            Found(FoundKind.DEVICE, device.id, first_seen=SEEN)
            for device in (service, nowhere)
        ),
    )

    response = await _list(await hass_ws_client(hass))

    model = await async_get_xray(hass).async_index()
    named = {
        thing["thing_id"] for thing in response["result"]["found"]["low_batteries"]
    }
    assert named == {service.id, nowhere.id}
    assert named <= model.devices.keys()


async def test_no_word_yet_names_nothing(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, set_up_spook: Any
) -> None:
    """Test there is nothing to name until the home settled."""
    await set_up_spook()

    response = await _list(await hass_ws_client(hass))

    assert response["result"] == {"found": {}}


async def test_what_is_found_is_for_administrators(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    set_up_spook: Any,
) -> None:
    """Test a user without admin rights gets Home Assistant's own refusal."""
    await set_up_spook()
    client = await hass_ws_client(hass, hass_read_only_access_token)

    response = await _list(client)

    assert not response["success"]
    assert response["error"]["code"] == websocket_api.ERR_UNAUTHORIZED


def test_the_panel_knows_every_key() -> None:
    """Test the panel's types have exactly the keys and kinds sent."""
    shared = Path(__file__).parents[3] / "frontend/shared/src"
    types = (shared / "websocket/happiness-list-found.ts").read_text(encoding="utf-8")
    reason = (shared / "config-entry.ts").read_text(encoding="utf-8")

    def _keys(source: str, name: str) -> set[str]:
        match = re.search(rf"export interface {name} \{{(.*?)\n\}}", source, re.DOTALL)
        assert match, f"{name} is gone"
        return set(re.findall(r"^  (\w+)\??:", match.group(1), re.MULTILINE))

    assert _keys(types, "HappinessFound") == THING_KEYS
    assert _keys(reason, "ConfigEntryReason") == INTEGRATION_KEYS

    kinds = re.search(r"export type HappinessFoundKind =(.*?);", types, re.DOTALL)
    assert kinds
    assert set(re.findall(r'"([^"]+)"', kinds.group(1))) == {
        kind.value for kind in FoundKind
    }
