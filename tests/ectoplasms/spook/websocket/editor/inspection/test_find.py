"""Find Home Assistant objects by what people call them in the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")

FIND = {"type": "spook/editor/find", "query": "lamp"}


async def test_find(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> None:
    """Combine a synonym with an inherited area alias, without disclosing details."""
    floor = fr.async_get(hass).async_create("Ground")
    area = ar.async_get(hass).async_create(
        "Library", aliases={"Study"}, floor_id=floor.floor_id
    )
    label = lr.async_get(hass).async_create("Reading", description="private")
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=editor_home.entry_id,
        identifiers={("spook", "private")},
        name="Fixture",
        serial_number="private",
    )
    dr.async_get(hass).async_update_device(device.id, area_id=area.id)
    light = er.async_get(hass).async_get_or_create(
        "light", "spook", "private", device_id=device.id, suggested_object_id="desk"
    )
    hass.states.async_set(
        light.entity_id, "on", {"friendly_name": "Desk", "access_token": "private"}
    )
    disabled = er.async_get(hass).async_get_or_create(
        "light",
        "spook",
        "disabled",
        device_id=device.id,
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    hass.states.async_set("light.outside", "off")
    client = await hass_ws_client(hass)
    assert "editor.find" in (await ask(client, CHECK))["result"]["capabilities"]
    result = (await ask(client, {**FIND, "query": "  Study lamp  "}))["result"]
    assert result["more"] is False
    assert result["matches"][0] == {
        "kind": "entity",
        "id": light.entity_id,
        "name": "Desk",
        "partial": False,
    }
    assert {row["id"] for row in result["matches"] if row["kind"] == "entity"} == {
        light.entity_id
    }
    assert disabled.entity_id not in str(result)
    assert "private" not in str(result)

    for name, kind, identifier in [
        ("Fixture", "device", device.id),
        ("Library", "area", area.id),
        ("Ground", "floor", floor.floor_id),
        ("Reading", "label", label.label_id),
    ]:
        result = (await ask(client, {**FIND, "query": name}))["result"]
        assert {
            "kind": kind,
            "id": identifier,
            "name": name,
            "partial": False,
        } in result["matches"]
        assert "private" not in str(result)
    partial = (await ask(client, {**FIND, "query": "Study lamp volcano"}))["result"]
    assert partial["matches"][0]["id"] == light.entity_id
    assert partial["matches"][0]["partial"] is True


async def test_limit(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    """Map callable entities and limit the response to the best matches."""
    for index in range(101):
        hass.states.async_set(f"light.lantern_{index:03}", "off")
    for domain in ("automation", "script", "scene"):
        hass.states.async_set(f"{domain}.moonrise", "on")
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    result = (await ask(client, {**FIND, "query": "lantern"}))["result"]
    grouped = (await ask(client, {**FIND, "query": "moonrise"}))["result"]
    assert {(row["kind"], row["id"]) for row in grouped["matches"]} == {
        ("entity", f"{domain}.moonrise") for domain in ("automation", "script", "scene")
    }
    assert result["more"] is True
    assert [row["id"] for row in result["matches"]] == [
        f"light.lantern_{index:03}" for index in range(100)
    ]


async def test_scope_and_query(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Require a negotiated administrator and bound the trimmed query."""
    denied = await hass_ws_client(hass, hass_read_only_access_token)
    assert (await ask(denied, FIND))["error"]["code"] == "unauthorized"
    client = await hass_ws_client(hass)
    assert (await ask(client, FIND))["error"]["code"] == "negotiation_required"
    await ask(client, CHECK)
    for query in ("", "  \t ", "x" * 121, None, 42):
        assert (await ask(client, {**FIND, "query": query}))["error"][
            "code"
        ] == "invalid_format"
    for query in (" a ", " " + "x" * 120 + " "):
        assert (await ask(client, {**FIND, "query": query}))["success"]
