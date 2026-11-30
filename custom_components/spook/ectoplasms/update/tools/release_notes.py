"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.update import (
    ATTR_RELEASE_SUMMARY,
    ATTR_RELEASE_URL,
    DOMAIN,
    UpdateEntityFeature,
)
from homeassistant.components.update.const import DATA_COMPONENT
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import LOGGER
from ....llm_tools import AbstractSpookTool, error
from ....update_tools import ENTITY_ID_DESCRIPTION, features, lookup, unavailable

if TYPE_CHECKING:
    from homeassistant.components.update import UpdateEntity
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Release notes run from a line to the changelog of a whole year. This
# keeps what they open with, which is what matters most, at about two
# thousand tokens.
RELEASE_NOTES_LIMIT = 8000


async def _async_fetch(entity: UpdateEntity) -> str | ToolResult | None:
    """Return the release notes of the entity, or why they did not come."""
    try:
        return await entity.async_release_notes()
    except HomeAssistantError as err:
        return error(
            f"The release notes of {entity.entity_id} could not be fetched: "
            f"{err}. The release summary and link from spook__list_updates "
            "may help instead."
        )
    # The integration's own code, which can fail in any way.
    # pylint: disable-next=broad-exception-caught
    except Exception:  # noqa: BLE001
        LOGGER.exception("Could not get the release notes of %s", entity.entity_id)
        return error(
            f"The release notes of {entity.entity_id} could not be fetched, "
            "the integration behind it failed. The release summary and link "
            "from spook__list_updates may help instead."
        )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show the release notes of one update."""

    domain = DOMAIN
    name = "spook__release_notes"
    title = "Show the release notes of an update"
    description = (
        "Show the full release notes of one update, the ones the update "
        "dialog of Home Assistant shows: what changed in the latest version, "
        "and what to look out for before installing it. Not every update "
        "has them; then the short release summary and its link are what "
        "there is. Find the update with spook__list_updates first, and use "
        "spook__install_update to install it."
    )
    # The integration behind the entity often fetches them from the internet.
    annotations = ToolAnnotations(
        read_only=True, destructive=False, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {probatio.Required("entity_id", description=ENTITY_ID_DESCRIPTION): str}
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Return the release notes.

        With the checks of the `update/release_notes` websocket command the
        update dialog uses, which is a websocket command and cannot be
        called. One difference: an entity without release notes is an
        answer with what it does have, rather than an error.
        """
        if isinstance(state := lookup(hass, args["entity_id"]), ToolResult):
            return state

        data: dict[str, Any] = {
            "entity_id": state.entity_id,
            "release_summary": state.attributes.get(ATTR_RELEASE_SUMMARY),
            "release_url": state.attributes.get(ATTR_RELEASE_URL),
        }

        notes: str | None = None
        has_release_notes = UpdateEntityFeature.RELEASE_NOTES in features(state)
        if has_release_notes:
            # The state can outlive the entity: restored after a restart,
            # before its integration is back.
            entity = hass.data[DATA_COMPONENT].get_entity(state.entity_id)
            if entity is None:
                return unavailable(state.entity_id)

            if isinstance(notes := await _async_fetch(entity), ToolResult):
                return notes

        if not notes:
            what = "for this version" if has_release_notes else "in Home Assistant"
            return ToolResult(
                data={
                    **data,
                    "release_notes": None,
                    "note": (
                        f"{state.entity_id} has no release notes {what}. The "
                        "release summary and the link to the release are what "
                        "there is."
                    ),
                }
            )

        return ToolResult(
            data={
                **data,
                "release_notes": notes[:RELEASE_NOTES_LIMIT],
                "release_notes_truncated": len(notes) > RELEASE_NOTES_LIMIT,
            }
        )
