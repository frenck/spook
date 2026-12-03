"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import valid_entity_id
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....helper_writing import caller
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, AbstractSpookTool, error
from ....reference_fixing import more_than_listed, places_data
from ....reference_removing import (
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
    title = "Remove a dead member"
    description = (
        "Take an entity that Home Assistant removed out of every group, "
        "scene and min/max helper made in the UI that still has it as a "
        "member. Only with proof it was removed: Home Assistant's own record "
        "of deleting it. An entity that is just not there, maybe not yet, "
        "is refused, and so is one that was renamed (use "
        "spook__replace_reference for that). Two steps: without confirm it "
        "changes nothing, and lists every place, with what Spook leaves "
        "alone and why. Show that to the person. Only after they agree, "
        "call again with confirm set to true, which checks the proof again "
        "and takes it out. Hand-written YAML is listed, never changed."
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
                    "True to take it out, once the person has seen the list "
                    "(default: false, which only lists)."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of places listed "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT}). The "
                    "totals count them all. A confirm is refused when there "
                    "are more places than this: it only changes what was shown."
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

        act: bool = args["confirm"]
        limit: int = args["limit"]
        context = caller(llm_context)
        if act:
            # Looked at first without changing anything: a confirm never
            # changes a place the list did not show.
            shown = await async_remove_reference(
                hass, removed, act=False, context=context
            )
            if (refusal := more_than_listed(shown, limit, MAX_LIMIT)) is not None:
                return error(f"{refusal} Nothing was changed.")

        places = await async_remove_reference(hass, removed, act=act, context=context)

        data: dict[str, Any] = {
            "action": "removed" if act else "nothing_changed",
            "removing": entity_id,
            **places_data(places, limit),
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
        elif (cut := more_than_listed(places, limit, MAX_LIMIT)) is not None:
            data["next"] = cut
        else:
            data["next"] = (
                "Show the person the places, and what is left alone and why. "
                "Only when they agree, call again with confirm set to true."
            )
        return ToolResult(data=data)
