"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import valid_entity_id
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....ui_helpers.writing import caller
from ....usage.reference_fixing import (
    NOT_THE_LIST_SHOWN,
    confirm_token,
    more_than_listed,
    places_data,
    to_change,
)
from ....usage.reference_removing import (
    NoProofError,
    async_check_removed,
    async_remove_reference,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Take an entity Home Assistant removed out of groups, scenes and helpers."""

    domain = DOMAIN
    name = "spook__remove_reference"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:link-variant-off"
    title = "Remove a dead member"
    description = (
        "Take an entity that Home Assistant removed out of every group, scene "
        "and min/max helper made in the UI that still has it as a member. Use "
        "it when someone wants to clean up a deleted entity that groups, "
        "scenes or helpers still list. Only with proof it was removed: Home "
        "Assistant's own record of deleting it. An entity that is just not "
        "there, maybe not yet, is refused, and so is one that was renamed "
        "(use spook__replace_reference for that). Two steps: without confirm "
        "it changes nothing, and lists every place, with what Spook leaves "
        "alone and why, with a confirm token. Show that to the person. Only "
        "after they agree, call again with confirm set to that token. It "
        "checks the proof again, refuses when the places are no longer what "
        "the list showed, and only takes it out of what it showed. "
        "Hand-written YAML is listed, never changed."
    )
    # A member taken out only comes back by adding it again. Asked twice,
    # the second finds nothing left to take out.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_id",
                description="The removed entity, like 'light.old_lamp'.",
            ): str,
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the list the person saw and agreed "
                    "to, to take it out. Left out, it only lists."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of places listed "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT}). The "
                    "totals count them all. A list cut at the limit gets no "
                    "confirm token: a confirm only changes what was shown."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List every place, or take it out of each once confirmed.

        The proof is asked for on every call: on the one that acts too, as
        the entity can have come back since the list was shown.
        """
        entity_id = args["entity_id"].strip().lower()
        if not valid_entity_id(entity_id):
            return error(f"{entity_id!r} is not an entity ID. Nothing was changed.")

        try:
            removed = async_check_removed(hass, entity_id)
        except NoProofError as err:
            return error(str(err))

        confirm: str | None = args.get("confirm")
        context = caller(llm_context)

        # Looked at without changing anything first, on a confirm too: it
        # only changes what the list with the token it hands back showed.
        shown = await async_remove_reference(hass, removed, act=False, context=context)
        token = confirm_token(shown, entity_id)
        if confirm is not None and confirm != token:
            return error(NOT_THE_LIST_SHOWN)

        act = confirm is not None
        places = (
            await async_remove_reference(
                hass, removed, act=True, context=context, only=to_change(shown)
            )
            if act
            else shown
        )

        data: dict[str, Any] = {
            "action": "removed" if act else "nothing_changed",
            "removing": entity_id,
            # A confirm reports every place it found, written or not, uncut.
            **places_data(places, len(places) if act else args["limit"]),
        }
        if not places:
            data["note"] = (
                f"Spook found {entity_id} nowhere it looked. Nothing to take out."
            )
        elif act:
            data["note"] = (
                "Each place says what happened to it: changed, left alone, "
                "or failed, with why. Nothing else changed."
            )
        elif (cut := more_than_listed(shown, args["limit"], MAX_LIMIT)) is not None:
            data["next"] = cut
        else:
            data["confirm"] = token
            data["next"] = (
                "Show the person the places, and what is left alone and why. "
                "Only when they agree, call again with confirm set to this "
                "confirm token."
            )
        return ToolResult(data=data)
