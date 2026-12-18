"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.update import (
    DOMAIN,
    UpdateEntityFeature,
    UpdateEntityStateAttribute,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....system.update_tools import ENTITY_ID_DESCRIPTION, lookup, unavailable
from ....system.updates import (
    async_fetch_release_notes,
    async_get_update_entity,
    features,
)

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
        return await async_fetch_release_notes(entity)
    except HomeAssistantError as err:
        return error(
            f"The release notes of {entity.entity_id} could not be fetched: "
            f"{err}. The release summary and link from spook__list_updates "
            "may help instead."
        )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show the release notes of one update."""

    domain = DOMAIN
    name = "spook__release_notes"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:newspaper-variant-outline"
    title = "Show the release notes of an update"
    description = (
        "Show the full release notes of one update, the ones the update "
        "dialog of Home Assistant shows: what changed in the latest version, "
        "and what to look out for before installing it. "
        "Use it when someone asks what is new or changed in an update, for "
        "the changelog, or whether an update has breaking changes or is "
        "safe to install. "
        "Not every update "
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
            "release_summary": state.attributes.get(
                UpdateEntityStateAttribute.RELEASE_SUMMARY
            ),
            "release_url": state.attributes.get(UpdateEntityStateAttribute.RELEASE_URL),
        }

        notes: str | None = None
        has_release_notes = UpdateEntityFeature.RELEASE_NOTES in features(state)
        if has_release_notes:
            entity = async_get_update_entity(hass, state.entity_id)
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
