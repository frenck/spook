"""Home Assistant category assignments for editor documents."""

from __future__ import annotations

from itertools import chain
from typing import TYPE_CHECKING, Any, Final, override
import unicodedata

from homeassistant.helpers import category_registry as cr, entity_registry as er

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.editor_icons import ICON_ID
from ....writing import config_writing
from ....writing.managed_editor import InvalidDraftError, NotEditableError
from .documents import document_editor, document_entry
from .session import editor_request

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


_MAX_FOLDER_NAME: Final = 120

# These hold emoji like a family together, and carry spelling in Persian.
_JOINERS: Final = "\u200c\u200d"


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


async def category_options(hass: HomeAssistant, entity_id: str) -> dict[str, Any]:
    """Bind the choices to the managed document and its registry entry."""
    identity, entry = await document_entry(hass, entity_id)
    choices = {
        category.category_id: {"id": category.category_id, "name": category.name}
        for category in cr.async_get(hass).async_list_categories(scope=entry.domain)
    }
    current = entry.categories.get(entry.domain)
    if current is not None and current not in choices:
        raise config_writing.ConfigConflictError
    return {
        **identity,
        "current": choices[current] if current is not None else None,
        "categories": list(choices.values()),
    }


async def change_category(
    hass: HomeAssistant, msg: dict[str, Any], check: Callable[[], None]
) -> None:
    """Compare the confirmed choices and update only the document's own scope."""
    entity_id = msg["entity_id"]
    editor = document_editor(entity_id)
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


def _folder_name(value: str | None) -> str:
    """Accept the same single folder names as the editor."""
    if not value:
        msg = "Enter a category name."
        raise InvalidDraftError(msg)
    if (
        value != value.strip()
        or len(value) > _MAX_FOLDER_NAME
        or value in {".", ".."}
        or any(part in value for part in ("/", "\\", "$("))
        or any(
            unicodedata.category(char) in {"Cc", "Cf"} and char not in _JOINERS
            for char in value
        )
    ):
        msg = "Enter a valid category name."
        raise InvalidDraftError(msg)
    return value


def edit_category(hass: HomeAssistant, msg: dict[str, Any]) -> dict[str, Any]:
    """Check and mutate the confirmed registry entry without yielding."""
    scope, category_id = msg["scope"], msg["category_id"]
    registry = cr.async_get(hass)
    category = registry.async_get_category(scope=scope, category_id=category_id)
    if category is None or (category.name, category.icon) != (msg["name"], msg["icon"]):
        raise config_writing.ConfigConflictError
    change, value = msg["change"], msg["value"]
    if change == "rename":
        name = _folder_name(value)
        try:
            category = registry.async_update(
                scope=scope, category_id=category_id, name=name
            )
        except ValueError as err:
            reason = "This category name is already in use."
            raise InvalidDraftError(reason) from err
    elif change == "icon":
        if value is not None and not ICON_ID.fullmatch(value):
            reason = "Enter a valid category icon."
            raise InvalidDraftError(reason)
        category = registry.async_update(
            scope=scope, category_id=category_id, icon=value
        )
    elif change == "delete" and value is None:
        # Home Assistant clears both active and restorable assignments on deletion.
        entities = er.async_get(hass)
        if any(
            entry.categories.get(scope) == category_id
            for entry in chain(
                entities.entities.values(), entities.deleted_entities.values()
            )
        ):
            reason = "Only empty categories can be deleted."
            raise NotEditableError(reason)
        registry.async_delete(scope=scope, category_id=category_id)
    else:
        reason = "Invalid category change."
        raise InvalidDraftError(reason)
    return {
        "category_id": category_id,
        "name": category.name,
        "icon": category.icon,
        "deleted": change == "delete",
    }
