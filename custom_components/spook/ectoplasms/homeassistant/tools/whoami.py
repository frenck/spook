"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import MATCH_ALL
from homeassistant.helpers import area_registry as ar, device_registry as dr
from homeassistant.helpers.llm import ToolResult

from ....llm_tools import READ_ONLY, AbstractSpookTool
from ....people_tools import person_of_user, person_row, user_row

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _language(hass: HomeAssistant, llm_context: LLMContext) -> str:
    """Return the language of the conversation, as it was asked for.

    An agent that takes any language leaves the choice to the house, so
    then it is the language of the house.
    """
    if llm_context.language in (None, MATCH_ALL):
        return hass.config.language
    return llm_context.language


def _device(hass: HomeAssistant, device_id: str) -> JsonObjectType:
    """Return the device the conversation runs on, and the area it is in.

    A device in no area of its own can still be in the area of the device
    it is part of, the way Assist reads it.
    """
    if (device := dr.async_get(hass).async_get(device_id)) is None:
        return {"device_id": device_id, "name": None, "area": None}

    area = None
    if (area_id := dr.async_get_effective_area_id(hass, device)) is not None and (
        area_entry := ar.async_get(hass).async_get_area(area_id)
    ) is not None:
        area = {"area_id": area_entry.id, "name": area_entry.name}

    return {
        "device_id": device.id,
        "name": device.name_by_user or device.name,
        "area": area,
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell who is in this conversation, and from where."""

    domain = DOMAIN
    name = "spook__whoami"
    title = "Who am I"
    description = (
        "Tell who is in this conversation: the user's name, whether they "
        "are an administrator, and the person linked to that user, with "
        "where that person is right now (home, away, or the zone they are "
        "in). Also the language of the conversation, and the device it runs "
        "on with its area, when it runs on one, like a voice satellite. "
        "Answers 'who am I', 'where am I', and resolves 'me' and 'here' in "
        "a request. A conversation without a signed-in user, from a voice "
        "satellite or an automation, has no user and no person. Use "
        "spook__list_people for everyone else."
    )
    annotations = READ_ONLY

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Put together the user, their person, and the device."""
        data: JsonObjectType = {
            "user": None,
            "person": None,
            "language": _language(hass, llm_context),
            "device": (
                None
                if llm_context.device_id is None
                else _device(hass, llm_context.device_id)
            ),
        }

        # Only an administrator gets this far with a user at all: anyone
        # else was refused before the tool ran.
        user_id = llm_context.context.user_id if llm_context.context else None
        user = None if user_id is None else await hass.auth.async_get_user(user_id)
        if user is None:
            data["note"] = (
                "This conversation has no signed-in user. It comes from "
                "something like a voice satellite or an automation, so there "
                "is nobody to name. The device, when there is one, says "
                "where it is."
            )
            return ToolResult(data=data)

        data["user"] = user_row(user)

        if (person := person_of_user(hass, user.id)) is None:
            data["note"] = (
                "This user is not linked to a person, so Home Assistant does "
                "not track where they are. A user is linked to a person "
                "under Settings > People."
            )
            return ToolResult(data=data)

        data["person"] = person_row(hass, person)
        return ToolResult(data=data)
