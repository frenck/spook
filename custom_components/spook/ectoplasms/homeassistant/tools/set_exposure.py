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

from ....assist.tools import (
    ASSIST,
    ASSISTANT_DESCRIPTION,
    ASSISTANT_NAMES,
    CLOUD_NOT_SET_UP,
    IN_USE,
    SENSITIVE_DOMAINS,
    STATUS_NOTES,
    YAML_FILTER,
    assistant_status,
    is_exposed,
)
from ....dashboards.tools import fingerprint
from ....llm_tools.base import DEFAULT_LIMIT, AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_MAX_ENTITIES: Final = DEFAULT_LIMIT

_NOT_WHAT_WAS_SHOWN: Final = (
    "What this would expose is not what the list with this confirm token "
    "showed: something changed since, or the token is of another list. "
    "Nothing was changed. Call again without confirm, show the person that "
    "list, and confirm with its token."
)


def _sensitive(
    hass: HomeAssistant, entity_ids: list[str], assistants: list[str]
) -> list[JsonObjectType]:
    """Return the locks, alarms, covers and cameras this would newly expose.

    The ones spook__exposure_audit puts first. One already exposed to that
    assistant lets nobody in who was not in before, so it is left out.
    """
    entity_registry = er.async_get(hass)
    sensitive: list[JsonObjectType] = []
    for entity_id in entity_ids:
        if entity_id.partition(".")[0] not in SENSITIVE_DOMAINS:
            continue

        state = hass.states.get(entity_id)
        entry = entity_registry.async_get(entity_id)
        if state is None and entry is None:
            continue

        name = state.name if state is not None else entry.name or entry.original_name
        sensitive.extend(
            {ATTR_ENTITY_ID: entity_id, "name": name, "assistant": assistant}
            for assistant in assistants
            if not is_exposed(hass, assistant, entity_id)
        )
    return sensitive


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


def _held_back(
    hass: HomeAssistant,
    entity_ids: list[str],
    assistants: list[str],
    confirm: str | None,
) -> ToolResult | None:
    """Return the list to show, or why the confirm is refused, None to go ahead.

    Only when exposing lets people in who were not before. Anything else
    goes in one step.
    """
    entity_ids = list(dict.fromkeys(entity_ids))
    if not (sensitive := _sensitive(hass, entity_ids, assistants)):
        return None

    token = fingerprint([entity_ids, assistants, sensitive])
    if confirm is None:
        return ToolResult(
            data={
                "action": "nothing_changed",
                "sensitive": sensitive,
                "confirm": token,
                "next": (
                    "Show the person what anyone who can talk to these "
                    "assistants could then open, unlock, disarm or watch. "
                    "Only when they agree, call again with the same "
                    "entities and assistants, and confirm set to this "
                    "confirm token."
                ),
            }
        )
    if confirm != token:
        return error(_NOT_WHAT_WAS_SHOWN)
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Expose entities to an assistant, or hide them from it."""

    domain = DOMAIN
    name = "spook__set_exposure"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:eye-outline"
    title = "Expose or hide entities"
    description = (
        "Expose entities to voice assistants, or hide them, like the "
        "exposure settings of Home Assistant's voice assistants page. Use it "
        "when someone wants Assist, Alexa or Google Assistant to see or "
        "control a device, or to stop it, or to expose or unexpose entities "
        "for voice. Says per entity and assistant what changed, what already "
        "was that way, and which entities do not exist. "
        f"{ASSISTANT_DESCRIPTION} Where a "
        "YAML filter of Home Assistant Cloud decides for one of those, "
        "nothing is written for it and assistants_not_in_use says so. "
        "Exposing a lock, alarm, cover like a garage door, or camera lets "
        "anyone who can talk to that assistant use it, so that takes two "
        "steps: without confirm it changes nothing, and returns the locks, "
        "alarms, covers and cameras it would expose, with a confirm token. "
        "Show that to the person. Only after they agree, call again with the "
        "same entities and assistants, and confirm set to that token. It "
        "refuses when anything in the list changed since. Hiding, and "
        "exposing anything else, is one step. To see what is exposed now, "
        "use spook__exposure_audit."
    )
    prompt_hint = (
        "Before exposing a lock, alarm, cover or camera to an assistant, call "
        "spook__set_exposure without confirm and show the person what it lists."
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
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the list the person saw and agreed "
                    "to, to expose a lock, alarm, cover or camera. Only asked "
                    "for then."
                ),
            ): str,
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

        # Nothing awaited from this look to the write: the confirm exposes
        # what the list showed, or nothing.
        if should_expose and (
            held_back := _held_back(
                hass, args["entity_ids"], writable, args.get("confirm")
            )
        ):
            return held_back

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
