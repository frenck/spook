"""Entity registry icon overrides for managed editor documents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers import entity_registry as er

from ....writing import config_writing
from .documents import document_editor, document_entry

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant


async def icon_options(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """Read the override separately from the icon supplied by the entity."""
    identity, entry = await document_entry(hass, entity_id)
    return {**identity, "current": entry.icon}


async def change_icon(
    hass: HomeAssistant, msg: dict[str, Any], check: Callable[[], None]
) -> None:
    """Replace only the override confirmed for this document and registry entry."""
    entity_id = msg["entity_id"]
    editor = document_editor(entity_id)
    async with config_writing.mutation_lock(hass, editor.kind):
        options = await icon_options(hass, entity_id)
        check()
        if any(value != msg[key] for key, value in options.items()):
            raise config_writing.ConfigConflictError
        if msg["icon"] != options["current"]:
            er.async_get(hass).async_update_entity(entity_id, icon=msg["icon"])
