"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant.exposed_entities import (
    async_set_assistant_option,
)
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....assist.tools import exposed_entities
from ....dashboards.tools import fingerprint
from ....llm_tools.base import DEFAULT_LIMIT, AbstractSpookTool, ToolGroup, error
from ....llm_tools.cloud import (
    CLOUD_DOMAIN,
    DISABLE_2FA,
    GOOGLE,
    SECURE_DEVICES,
    entity_exists,
    entity_row,
    signed_in_cloud,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_MAX_ENTITIES: Final = DEFAULT_LIMIT

_NOT_WHAT_WAS_SHOWN: Final = (
    "What this would change is not what the list with this confirm token "
    "showed: something changed since, or the token is of another list. "
    "Nothing was changed. Call again without confirm, show the person that "
    "list, and confirm with its token."
)


def _disable_2fa(hass: HomeAssistant, entity_id: str) -> bool:
    """Return whether Google skips the PIN for an entity now."""
    options = exposed_entities(hass).async_get_assistant_settings(GOOGLE)
    return options.get(entity_id, {}).get(DISABLE_2FA) is True


def _held_back(
    hass: HomeAssistant, entity_ids: list[str], confirm: str | None
) -> ToolResult | None:
    """Return the list to show, or why the confirm is refused, None to go ahead.

    Only when skipping the PIN goes on for an entity it was not on for:
    then whoever can talk to Google opens it, unasked. Back on, the PIN is
    one step.
    """
    newly = [
        entity_row(hass, entity_id)
        for entity_id in entity_ids
        if not _disable_2fa(hass, entity_id)
    ]
    if not newly:
        return None

    token = fingerprint([entity_ids, newly])
    if confirm is None:
        return ToolResult(
            data={
                "action": "nothing_changed",
                "would_open_without_pin": newly,
                "confirm": token,
                "next": (
                    "Show the person these entities: Google Assistant would "
                    "unlock, open or disarm them for anyone who can talk to "
                    "it, without asking for the secure devices PIN. Only when "
                    "they agree, call again with the same entities, and "
                    "confirm set to this confirm token."
                ),
            }
        )
    if confirm != token:
        return error(_NOT_WHAT_WAS_SHOWN)
    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Have Google ask for the PIN before it opens an entity, or not."""

    domain = CLOUD_DOMAIN
    name = "spook__update_cloud_entity_settings"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:cloud-outline"
    title = "Change Google's PIN question per entity"
    description = (
        "Have Google Assistant through Home Assistant Cloud ask for the "
        "secure devices PIN before it unlocks, opens or disarms an entity, "
        "or skip that question (disable_2fa), like the entity dialog of the "
        "Google Assistant page of Home Assistant Cloud. Use it when someone "
        "wants Google to stop or start asking for a PIN or code for a lock, "
        "garage door, gate or alarm, or turn two-factor for voice on or off "
        "per entity. That is the only setting the cloud keeps per entity: "
        "whether it is exposed is spook__set_exposure, its name and nicknames "
        "are the entity's own name and aliases, and Alexa keeps nothing per "
        "entity. Skipping the PIN lets anyone who can talk to Google open "
        "it, so that takes two steps: without confirm it changes nothing, "
        "and returns the entities that would open without the PIN, with a "
        "confirm token. Show that to the person. Only after they agree, call "
        "again with the same entities and confirm set to that token. Asking "
        "for the PIN again is one step. Read the current settings with "
        "spook__cloud_entity_settings."
    )
    prompt_hint = (
        "Before having Google skip the PIN for an entity, call "
        "spook__update_cloud_entity_settings without confirm and show the "
        "person what it lists."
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
                "disable_2fa",
                description=(
                    "True to have Google open them without asking for the "
                    "PIN, false to have it ask again."
                ),
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the list the person saw and agreed "
                    "to, to skip the PIN. Only asked for then."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Change what was asked, and say what that changed."""
        _, refusal = signed_in_cloud(hass)
        if refusal is not None:
            return error(refusal)

        entity_ids = list(dict.fromkeys(args["entity_ids"]))
        not_found = [
            entity_id for entity_id in entity_ids if not entity_exists(hass, entity_id)
        ]
        entity_ids = [
            entity_id for entity_id in entity_ids if entity_id not in not_found
        ]
        disable_2fa: bool = args["disable_2fa"]

        # Nothing awaited from this look to the write: the confirm changes
        # what the list showed, or nothing.
        if disable_2fa and (
            held_back := _held_back(hass, entity_ids, args.get("confirm"))
        ):
            return held_back

        changed: list[str] = []
        already: list[str] = []
        for entity_id in entity_ids:
            if _disable_2fa(hass, entity_id) == disable_2fa:
                already.append(entity_id)
                continue

            async_set_assistant_option(
                hass, GOOGLE, entity_id, DISABLE_2FA, disable_2fa
            )
            changed.append(entity_id)

        data: JsonObjectType = {
            "action": "opens_without_pin" if disable_2fa else "asks_for_pin",
            "changed": changed,
            "already_that_way": already,
            "note": SECURE_DEVICES,
        }
        if not_found:
            data["not_found"] = not_found
        return ToolResult(data=data)
