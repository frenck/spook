"""Find entities, devices, areas, floors and labels by what people call them."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from ......base.websocket import AbstractSpookWebSocketCommand
from ......search.home_search import async_home_search
from ....editor.capabilities import FIND_HOME
from ....editor.session import editor_request

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

    from ......search.home_search import HomeIndex

_LIMIT: Final = 100


def _find(index: HomeIndex, query: str) -> JsonObjectType:
    """Keep the highest ranked hit for each editor target."""
    seen: set[tuple[str, str]] = set()
    matches: list[JsonObjectType] = []
    for hit in index.search([query], include_disabled=False).hits:
        thing = hit.thing
        # The editor addresses automations, scripts and scenes by full entity ID.
        kind = (
            "entity" if thing.kind in {"automation", "script", "scene"} else thing.kind
        )
        key = (kind, thing.id)
        if key in seen:
            continue
        if len(matches) == _LIMIT:
            return {"matches": matches, "more": True}
        seen.add(key)
        matches.append(
            {
                "kind": kind,
                "id": thing.id,
                "name": thing.name,
                "partial": hit.partial,
            }
        )
    return {"matches": matches, "more": False}


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Search the home for a negotiated administrator session."""

    command = FIND_HOME
    admin_only = True
    schema = {
        vol.Required("query"): vol.All(str, str.strip, vol.Length(min=1, max=120))
    }

    @override
    async def async_handle(
        self, hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
    ) -> None:
        """Check access before indexing, searching and returning results."""
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            index = await async_home_search(hass).async_index()
            check()
            result = await hass.async_add_executor_job(_find, index, msg["query"])
            check()
            connection.send_result(msg["id"], result)
