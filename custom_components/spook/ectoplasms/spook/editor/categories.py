"""Home Assistant category assignments for editor documents."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.helpers import category_registry as cr, entity_registry as er

from ....base.websocket import AbstractSpookWebSocketCommand
from ....writing import config_writing
from ....writing.managed_editor import AUTOMATIONS, SCRIPTS, NotEditableError
from .session import editor_request

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant

    from ....writing.managed_editor import ManagedEditor


def _assignments(hass: HomeAssistant, scopes: tuple[str, ...]) -> list[dict[str, str]]:
    """Resolve assigned categories in one pass over the entity registry."""
    categories = cr.async_get(hass)
    result = []
    for entry in er.async_get(hass).entities.values():
        if entry.domain not in scopes:
            continue
        if not (category_id := entry.categories.get(entry.domain)):
            continue
        category = categories.async_get_category(
            scope=entry.domain, category_id=category_id
        )
        if category is not None:
            result.append(
                {
                    "entity_id": entry.entity_id,
                    "category_id": category_id,
                    "name": category.name,
                }
            )
    return result


# pylint: disable-next=too-few-public-methods
class CategoriesCommand(AbstractSpookWebSocketCommand):
    """List assigned categories for the requested document kinds."""

    scopes: tuple[str, ...]
    schema = {}

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Return the current assignments for this home."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            connection.send_result(msg["id"], _assignments(hass, self.scopes))


def _editor(entity_id: str) -> ManagedEditor:
    """Only automations and scripts have a managed document and a category."""
    for editor in (AUTOMATIONS, SCRIPTS):
        if entity_id.startswith(editor.kind.domain + "."):
            return editor
    raise NotEditableError(entity_id)


async def category_options(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """Bind the choices to the managed document and its registry entry."""
    document = await _editor(entity_id).async_open(hass, entity_id)
    entry = er.async_get(hass).async_get(entity_id)
    if entry is None or entry.unique_id != document.key:
        raise config_writing.ConfigConflictError
    choices = {
        category.category_id: {"id": category.category_id, "name": category.name}
        for category in cr.async_get(hass).async_list_categories(scope=entry.domain)
    }
    current = entry.categories.get(entry.domain)
    if current is not None and current not in choices:
        raise config_writing.ConfigConflictError
    return {
        "entity_id": entity_id,
        "key": document.key,
        "revision": document.revision,
        "registry_id": entry.id,
        "current": choices[current] if current is not None else None,
        "categories": list(choices.values()),
    }


async def change_category(
    hass: HomeAssistant, msg: dict[str, Any], check: Callable[[], None]
) -> None:
    """Compare the confirmed choices and update only the document's own scope."""
    entity_id = msg["entity_id"]
    editor = _editor(entity_id)
    async with config_writing.mutation_lock(hass, editor.kind):
        options = await category_options(hass, entity_id)
        check()
        if any(
            options[field] != msg[field]
            for field in ("key", "revision", "registry_id", "current")
        ):
            raise config_writing.ConfigConflictError
        selected = msg["category"]
        if selected is not None and selected not in options["categories"]:
            raise config_writing.ConfigConflictError
        if selected == options["current"]:
            return
        registry = er.async_get(hass)
        entry = registry.async_get(entity_id)
        if entry is None:
            raise config_writing.ConfigConflictError
        categories = entry.categories.copy()
        if selected is None:
            categories.pop(entry.domain, None)
        else:
            categories[entry.domain] = selected["id"]
        registry.async_update_entity(entity_id, categories=categories)
