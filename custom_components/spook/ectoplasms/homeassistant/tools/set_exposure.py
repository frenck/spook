"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.homeassistant.exposed_entities import (
    async_expose_entity,
)
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools import DEFAULT_LIMIT, AbstractSpookTool, error
from ....voice_tools import (
    ASSIST,
    ASSISTANT_DESCRIPTION,
    ASSISTANT_NAMES,
    CLOUD_NOT_SET_UP,
    IN_USE,
    STATUS_NOTES,
    YAML_FILTER,
    assistant_status,
    is_exposed,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_MAX_ENTITIES: Final = DEFAULT_LIMIT


def _write(
    hass: HomeAssistant,
    entity_ids: list[str],
    assistants: list[str],
    should_expose: bool,  # noqa: FBT001
) -> tuple[list[JsonObjectType], list[JsonObjectType], list[str]]:
    """Expose or hide entities, and return what changed, what was, what is not.

    Looked at and written with nothing awaited in between: what is reported
    as changed is what was there right before.
    """
    entity_registry = er.async_get(hass)
    changed: list[JsonObjectType] = []
    already: list[JsonObjectType] = []
    not_found: list[str] = []

    for entity_id in entity_ids:
        if (
            hass.states.get(entity_id) is None
            and entity_registry.async_get(entity_id) is None
        ):
            not_found.append(entity_id)
            continue

        for assistant in assistants:
            row: JsonObjectType = {ATTR_ENTITY_ID: entity_id, "assistant": assistant}
            was_exposed = is_exposed(hass, assistant, entity_id)

            # Written also when it already was that way, like Home
            # Assistant's own settings do: an entity nobody set follows the
            # defaults, and a later change of those would flip it.
            async_expose_entity(hass, assistant, entity_id, should_expose)
            (already if was_exposed == should_expose else changed).append(row)

    return changed, already, not_found


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Expose entities to an assistant, or hide them from it."""

    domain = DOMAIN
    name = "spook__set_exposure"
    title = "Expose or hide entities"
    description = (
        "Expose entities to voice assistants, or hide them, like the "
        "exposure settings of Home Assistant's voice assistants page. Says "
        "per entity and assistant what changed, what already was that way, "
        f"and which entities do not exist. {ASSISTANT_DESCRIPTION} Where a "
        "YAML filter of Home Assistant Cloud decides for one of those, "
        "nothing is written for it and assistants_not_in_use says so. "
        "Exposing a "
        "lock, alarm, garage door or camera lets anyone who can talk to that "
        "assistant use it: ask the person first. Use spook__exposure_audit "
        "to see what is exposed now."
    )
    # Setting it again does the same, and it is undone by setting it back.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "entity_ids",
                description=f"The entities to change (at most {_MAX_ENTITIES}).",
            ): probatio.All([str], probatio.Length(min=1, max=_MAX_ENTITIES)),
            probatio.Required(
                "expose",
                description="True to expose them, false to hide them.",
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "assistants",
                description=f"The assistants to change it for (default: ['{ASSIST}']).",
                default=[ASSIST],
            ): probatio.All(
                [probatio.In(list(ASSISTANT_NAMES))], probatio.Length(min=1)
            ),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change what was asked, and say what that changed."""
        statuses = {
            assistant: assistant_status(hass, assistant)
            for assistant in args["assistants"]
        }
        if missing := [
            assistant
            for assistant, status in statuses.items()
            if status == CLOUD_NOT_SET_UP
        ]:
            verb = "is" if len(missing) == 1 else "are"
            return error(
                f"{', '.join(missing)} {verb} not set up in this house: Home "
                "Assistant Cloud is not set up. Nothing was changed."
            )

        # Where YAML decides, a setting changes nothing, so none is written
        # and none is reported as changed.
        writable = [
            assistant for assistant, status in statuses.items() if status != YAML_FILTER
        ]

        should_expose: bool = args["expose"]
        changed, already, not_found = _write(
            hass, list(dict.fromkeys(args["entity_ids"])), writable, should_expose
        )

        data: JsonObjectType = {
            "action": "exposed" if should_expose else "hidden",
            "changed": changed,
            "already_that_way": already,
        }
        if not_in_use := {
            assistant: {"status": status, "note": STATUS_NOTES[status]}
            for assistant, status in statuses.items()
            if status != IN_USE
        }:
            data["assistants_not_in_use"] = not_in_use
        if not_found:
            data["not_found"] = not_found
            data["hint"] = (
                "Entities under not_found do not exist, and were left alone. "
                "Check the entity IDs with spook__exposure_audit or a search."
            )
        return ToolResult(data=data)
