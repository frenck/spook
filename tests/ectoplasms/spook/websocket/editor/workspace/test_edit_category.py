"""Category folder changes through the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from homeassistant.helpers import category_registry as cr, entity_registry as er

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, EDIT_CATEGORY, ask

if TYPE_CHECKING:
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("editor_home")


@pytest.mark.parametrize("scope", ["automation", "script"])
async def test_edit_category(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, scope: str
) -> None:
    """Rename, set and clear an icon, then remove the empty category."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    registry = cr.async_get(hass)
    category = registry.async_create(scope=scope, name="Hall", icon="mdi:lamp")
    current = {
        "category_id": category.category_id,
        "name": category.name,
        "icon": category.icon,
    }
    for change, value in (
        ("rename", "Kitchen"),
        ("icon", None),
        ("icon", "mdi:door"),
        ("delete", None),
    ):
        command = {
            **EDIT_CATEGORY,
            "scope": scope,
            **current,
            "change": change,
            "value": value,
        }
        response = await ask(client, command)
        if change != "delete":
            current["name" if change == "rename" else "icon"] = value
        assert response["result"] == {**current, "deleted": change == "delete"}
        updated = registry.async_get_category(
            scope=scope, category_id=category.category_id
        )
        if change == "delete":
            assert updated is None
        else:
            assert updated is not None
            assert (updated.name, updated.icon) == (current["name"], current["icon"])
        assert (await ask(client, command))["error"]["code"] == "conflict"


async def test_joined_emoji(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """An emoji made of several joined ones is a fine name, hidden text is not."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    category = cr.async_get(hass).async_create(scope="automation", name="Hall")
    command = {**EDIT_CATEGORY, "category_id": category.category_id}
    cook = "\U0001f9d1\u200d\U0001f373 Cook"
    result = await ask(client, {**command, "change": "rename", "value": cook})
    assert result["result"]["name"] == cook
    hidden = {**command, "name": cook, "change": "rename", "value": "Cook\u202e"}
    assert (await ask(client, hidden))["error"]["code"] == "invalid_config"


async def test_invalid_changes(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Reject stale, foreign and malformed changes without mutating the registry."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    registry = cr.async_get(hass)
    category = registry.async_create(scope="automation", name="Hall")
    registry.async_create(scope="automation", name="Other")
    command = {**EDIT_CATEGORY, "category_id": category.category_id}
    for fields in ({"scope": "script"}, {"name": "Old"}, {"icon": "mdi:door"}):
        assert (await ask(client, {**command, **fields}))["error"]["code"] == "conflict"
    for fields in ({"scope": "scene"}, {"change": "remove"}):
        assert not (await ask(client, {**command, **fields}))["success"]
    for change, value in (
        ("rename", "OTHER"),
        ("rename", None),
        ("rename", "  "),
        ("rename", "A/B"),
        ("rename", "A\nB"),
        ("icon", "invalid"),
        ("delete", "Hall"),
    ):
        result = await ask(client, {**command, "change": change, "value": value})
        assert result["error"]["code"] == "invalid_config"
    assert (
        registry.async_get_category(
            scope="automation", category_id=category.category_id
        )
        == category
    )


async def test_nonempty_category(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Even a hidden, disabled or recoverable assignment prevents deletion."""
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    registry = cr.async_get(hass)
    category = registry.async_create(scope="automation", name="Hall")
    entities = er.async_get(hass)
    entity = entities.async_get_or_create("script", "spook", "other")
    entities.async_update_entity(
        entity.entity_id,
        categories={"automation": category.category_id},
        hidden_by=er.RegistryEntryHider.USER,
        disabled_by=er.RegistryEntryDisabler.USER,
    )
    command = {
        **EDIT_CATEGORY,
        "category_id": category.category_id,
        "change": "delete",
        "value": None,
    }
    assert (await ask(client, command))["error"]["code"] == "not_editable"
    entities.async_remove(entity.entity_id)
    assert (await ask(client, command))["error"]["code"] == "not_editable"
    assert (
        registry.async_get_category(
            scope="automation", category_id=category.category_id
        )
        == category
    )
