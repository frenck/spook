"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import split_entity_id, valid_entity_id
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....house.things import THING_KINDS, ThingNotFoundError, async_find_thing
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
from ....usage.reference_replacing import Replacing, async_replace_reference

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

    from ....house.things import Thing


def _mismatch(old: str, new: Thing) -> str | None:
    """Return why the old ID cannot be swapped for the new thing, if it cannot."""
    if new.id == old:
        return f"{old} is what it would be replaced by."

    if new.kind != "entity":
        if valid_entity_id(old):
            return f"{new.id} is a {new.kind}, and {old} is an entity ID."
        return None

    if not valid_entity_id(old):
        return f"{new.id} is an entity, and {old!r} is not an entity ID."

    # A light is switched with light actions, a switch with switch ones.
    if split_entity_id(old)[0] != split_entity_id(new.id)[0]:
        return (
            f"{old} and {new.id} are of different domains. What uses one "
            "does not work with the other, like a light action on a switch."
        )
    return None


def _replacing(hass: HomeAssistant, args: dict[str, Any]) -> Replacing | ToolResult:
    """Return what is replaced by what, or why it cannot be.

    The new one has to be there. The old one does not: a reference to
    something that is gone is the usual reason to replace it.
    """
    old = args["old"].strip()
    if not old:
        return error("Say which ID to replace.")

    try:
        new = async_find_thing(hass, args["new"].strip(), args.get("kind"))
    except ThingNotFoundError as err:
        return error(f"{err} Nothing was changed.")

    if new.kind == "entity":
        old = old.lower()
    if (refusal := _mismatch(old, new)) is not None:
        return error(f"{refusal} Nothing was changed.")

    return Replacing(new.kind, old, new.id)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Swap an old ID for a new one, everywhere Home Assistant can write it."""

    domain = DOMAIN
    name = "spook__replace_reference"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "mdi:find-replace"
    title = "Replace a reference everywhere"
    description = (
        "Swap an old entity ID, device ID, area, floor or label for a new "
        "one, in every automation, script and scene made in the UI, every "
        "dashboard Home Assistant stores, every helper made in the UI, and "
        "the temperature and humidity sensor of an area. Use it when someone "
        "renamed or replaced an entity or device, like a broken sensor "
        "swapped for a new one, and wants everything that used the old one to "
        "use the new one. To see what a rename breaks first, use "
        "spook__rename_impact. What sits in an old area, on an old floor or "
        "carries an old label is listed, not moved: that would be a merge. "
        "Two steps: without confirm it changes nothing, and lists every place "
        "with what would change, and what Spook leaves alone and why, with a "
        "confirm token. Show that to the person. Only after they agree, call "
        "again with confirm set to that token. It looks again, refuses when "
        "the places are no longer what the list showed, and only changes what "
        "it showed. Hand-written YAML is listed with where it is, never "
        "changed. Never renames an entity ID itself: rename that in Home "
        "Assistant first, then use this for what still names the old one."
    )
    prompt_hint = (
        "Use spook__replace_reference to swap an old ID for a new one "
        "everywhere, without confirm first, and show the person the list."
    )
    # Overwrites what the places held. Asked twice, the second finds
    # nothing left to swap.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "old",
                description=(
                    "The ID to replace, as it is written in the places using "
                    "it: an entity ID like 'light.kitchen_old', a device ID, "
                    "or the ID of an area, floor or label. It does not have "
                    "to exist any more."
                ),
            ): str,
            probatio.Required(
                "new",
                description=(
                    "What to put in its place, which has to exist: an entity "
                    "ID, a device ID, or the ID or name of an area, floor or "
                    "label. Of the same kind as the old one."
                ),
            ): str,
            probatio.Optional(
                "kind",
                description=(
                    "What the new one is, if known. Needed when an area and a "
                    "label share an ID."
                ),
            ): probatio.In(THING_KINDS),
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the list the person saw and agreed "
                    "to, to swap. Left out, it only lists."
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
        """List every place, or swap in every one of them once confirmed."""
        if isinstance(replacing := _replacing(hass, args), ToolResult):
            return replacing

        confirm: str | None = args.get("confirm")
        limit: int = args["limit"]
        context = caller(llm_context)

        # Looked at without changing anything first, on a confirm too: it
        # only changes what the list with the token it hands back showed.
        shown = await async_replace_reference(
            hass, replacing, act=False, context=context
        )
        token = confirm_token(
            shown.places, replacing.kind, replacing.old, replacing.new
        )
        if confirm is not None and confirm != token:
            return error(NOT_THE_LIST_SHOWN)

        act = confirm is not None
        replacement = (
            await async_replace_reference(
                hass,
                replacing,
                act=True,
                context=context,
                only=to_change(shown.places),
            )
            if act
            else shown
        )

        data: dict[str, Any] = {
            "action": "replaced" if act else "nothing_changed",
            "replacing": {
                "kind": replacing.kind,
                "old": replacing.old,
                "new": replacing.new,
            },
            # A confirm reports every place it found, written or not, uncut.
            **places_data(
                replacement.places,
                len(replacement.places) if act else limit,
            ),
            "not_looked_at": list(replacement.not_looked_at),
        }

        if not replacement.places:
            data["note"] = (
                f"Spook found {replacing.old} nowhere it looked. Nothing to swap."
            )
        elif act:
            data["note"] = (
                "Each place says what happened to it: changed, left alone, "
                "or failed, with why. Nothing else changed."
            )
        elif (cut := more_than_listed(shown.places, limit, MAX_LIMIT)) is not None:
            data["next"] = cut
        else:
            data["confirm"] = token
            data["next"] = (
                "Show the person the places, and what is left alone and why. "
                "Only when they agree, call again with confirm set to this "
                "confirm token."
            )
        return ToolResult(data=data)
