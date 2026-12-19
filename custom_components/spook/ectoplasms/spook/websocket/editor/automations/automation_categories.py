"""Category assignments from Home Assistant's automations page."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.helpers import category_registry as cr, entity_registry as er

from ......base.websocket import AbstractSpookWebSocketCommand
from ....editor.session import AUTOMATION_CATEGORIES, editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


def _assignments(hass: HomeAssistant) -> list[dict[str, str]]:
    """Resolve assigned categories in one pass over the entity registry."""
    categories = cr.async_get(hass)
    result = []
    for entry in er.async_get(hass).entities.values():
        if entry.domain != AUTOMATION_DOMAIN:
            continue
        if not (category_id := entry.categories.get(AUTOMATION_DOMAIN)):
            continue
        category = categories.async_get_category(
            scope=AUTOMATION_DOMAIN, category_id=category_id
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
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """List the categories assigned to automations."""

    command = AUTOMATION_CATEGORIES
    admin_only = True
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
            connection.send_result(msg["id"], _assignments(hass))
