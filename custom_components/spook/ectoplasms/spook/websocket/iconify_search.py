"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import voluptuous as vol

from ....base.websocket import AbstractSpookWebSocketCommand
from ....icons.cleaning import CleanedIcon, IconCleaningError, clean_icon
from ....icons.iconify import (
    MAX_PAGES,
    IconifyError,
    async_get_sets,
    async_icon_files,
    async_search,
)
from ....icons.uploads import describe_refusal

if TYPE_CHECKING:
    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import HomeAssistant


def _clean_all(
    files: dict[str, bytes | IconifyError],
) -> dict[str, CleanedIcon | IconCleaningError | IconifyError]:
    """Clean every icon that came. In the executor: it is work."""
    cleaned: dict[str, CleanedIcon | IconCleaningError | IconifyError] = {}
    for icon, file in files.items():
        if isinstance(file, IconifyError):
            cleaned[icon] = file
            continue
        try:
            cleaned[icon] = clean_icon(file)
        except IconCleaningError as err:
            cleaned[icon] = err
    return cleaned


# A command does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Search Iconify for icons, and hand out each one cleaned.

    What was typed goes to Iconify, and nothing else. The icons come back
    as Spook cleaned them, path data only: no SVG of somebody else ever
    reaches the browser. An icon the cleaner refuses, or one Iconify did
    not hand out, comes with why, not as an error: one in a page of 32
    is no failure of the search.
    """

    command = "spook/iconify/search"
    admin_only = True
    schema = {
        vol.Required("query"): vol.All(str, vol.Strip, vol.Length(min=1, max=100)),
        vol.Optional("page", default=0): vol.All(
            int, vol.Range(min=0, max=MAX_PAGES - 1)
        ),
        # Only these sets, by prefix. Left out, every set Spook takes from.
        vol.Optional("sets"): vol.All(
            [vol.All(str, vol.Length(min=1, max=100))], vol.Length(max=500)
        ),
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Search, fetch, clean, and answer with a page. Or why not."""
        try:
            sets = await async_get_sets(hass)
            found = await async_search(
                hass, msg["query"], page=msg["page"], prefixes=msg.get("sets")
            )
            files = await async_icon_files(hass, list(found.icons))
        except IconifyError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return

        cleaned = await hass.async_add_executor_job(_clean_all, files)
        icons: list[dict[str, Any]] = []
        for icon in found.icons:
            # Iconify's list of sets can be asked again in between, a day on.
            if (found_set := sets.get(icon.partition(":")[0])) is None:
                continue
            result: dict[str, Any] = {
                "icon": icon,
                "set": found_set.name,
                "license": found_set.license,
                **(
                    {"license_url": found_set.license_url}
                    if found_set.license_url
                    else {}
                ),
            }
            outcome = cleaned[icon]
            if isinstance(outcome, CleanedIcon):
                result["path"] = outcome.path
                if outcome.secondary_path:
                    result["secondaryPath"] = outcome.secondary_path
            elif isinstance(outcome, IconCleaningError):
                result["refused"] = describe_refusal(outcome)
            else:
                result["refused"] = {
                    "code": outcome.code,
                    "placeholders": {},
                    "message": str(outcome),
                }
            icons.append(result)

        connection.send_result(msg["id"], {"icons": icons, "more": found.more})
