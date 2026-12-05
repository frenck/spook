"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.system_log import DOMAIN
from homeassistant.core import SupportsResponse
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.components.system_log import LogErrorHandler
    from homeassistant.core import ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType

CONF_INTEGRATION = "integration"
CONF_LEVEL = "level"
CONF_LIMIT = "limit"

# The system log keeps warnings and worse, nothing below that.
LEVELS = ["critical", "error", "warning"]


def log_entry_integration(name: str, source: str) -> str | None:
    """Return the integration a log entry is about, None when unknown.

    The same reading the logs page and the integration page use, so an
    entry is filed under the same integration here as it is there. The
    logger name first, then the file the entry was logged from.
    """
    if name.startswith("homeassistant.components."):
        return name.split(".")[2]
    if name.startswith("custom_components."):
        return name.split(".")[1]

    for prefix, position in (
        ("custom_components/", 1),
        ("homeassistant/components/", 2),
        ("components/", 1),
    ):
        if source.startswith(prefix):
            return source.split("/")[position]

    return None


def _entry_row(entry: dict[str, Any]) -> JsonObjectType:
    """Return a log entry, as the logs page shows it."""
    source, line = entry["source"]

    return {
        "name": entry["name"],
        "integration": log_entry_integration(entry["name"], source),
        "level": entry["level"].lower(),
        "message": list(entry["message"]),
        "exception": entry["exception"],
        "source": source,
        "line": line,
        "count": entry["count"],
        "first_occurred": dt_util.utc_from_timestamp(
            entry["first_occurred"]
        ).isoformat(),
        "last_occurred": dt_util.utc_from_timestamp(entry["timestamp"]).isoformat(),
    }


class SpookService(AbstractSpookAdminService):
    """System log service to list the errors and warnings.

    The ones on the logs page: an automation can send them on, or count the
    ones of one integration. An admin action, like the websocket command the
    logs page reads: a traceback can tell more than everybody should read.
    """

    domain = DOMAIN
    service = "list"
    schema = {
        vol.Optional(CONF_LEVEL): vol.All(
            cv.ensure_list, [vol.All(cv.string, vol.Lower, vol.In(LEVELS))]
        ),
        vol.Optional(CONF_INTEGRATION): vol.All(
            cv.ensure_list, [vol.All(cv.string, vol.Strip, vol.Lower)]
        ),
        vol.Optional(CONF_LIMIT): vol.All(vol.Coerce(int), vol.Range(min=1)),
    }
    supports_response = SupportsResponse.ONLY

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Handle the service call."""
        # An empty list is a field left out, the way a blueprint passes an
        # input nobody filled in.
        levels = set(call.data.get(CONF_LEVEL, []))
        integrations = {
            domain for domain in call.data.get(CONF_INTEGRATION, []) if domain
        }

        handler: LogErrorHandler = self.hass.data[DOMAIN]

        # Newest first, by when it last happened, as the logs page lists them.
        # Built anew, so what an automation does with the response never
        # reaches the log Home Assistant keeps.
        rows = [
            row
            for row in map(_entry_row, handler.records.to_list())
            if (not levels or row["level"] in levels)
            and (not integrations or row["integration"] in integrations)
        ]

        if CONF_LIMIT in call.data:
            rows = rows[: call.data[CONF_LIMIT]]

        return {"entries": rows}
