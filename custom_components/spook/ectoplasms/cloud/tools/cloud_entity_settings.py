"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....llm_tools.cloud import (
    CLOUD_DOMAIN,
    CLOUD_INTERNALS,
    SECURE_DEVICES,
    alexa_row,
    disable_2fa_entities,
    entity_exists,
    entity_row,
    google_row,
    google_secure_devices,
    signed_in_cloud,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_MAX_ENTITIES: Final = DEFAULT_LIMIT


def _read(read: Any, *args: Any) -> JsonObjectType:
    """Return what one assistant does with an entity, or why it is not known."""
    try:
        return read(*args)
    except CLOUD_INTERNALS as err:
        return {"read": False, "reason": f"Could not be read: {type(err).__name__}"}


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what Alexa and Google Assistant do with entities, per entity."""

    domain = CLOUD_DOMAIN
    name = "spook__cloud_entity_settings"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:cloud-outline"
    title = "Alexa and Google settings per entity"
    description = (
        "What Alexa and Google Assistant through Home Assistant Cloud do "
        "with an entity, beyond whether it is exposed. Use it when someone "
        "asks whether Google asks for a PIN or code before it unlocks a "
        "door, opens the garage or disarms the alarm, which entities skip "
        "that two-factor question (disable_2fa), what name and nicknames "
        "Google hears an entity by, or what Alexa sees it as. Without "
        "entity_ids it lists the secure devices exposed to Google (locks, "
        "alarms, garage doors, gates) with secure_action per entity: "
        "'asks_for_pin', 'opens_without_pin', or 'refuses_no_pin_set'; "
        "plus every entity disable_2fa is on for. With entity_ids, per "
        "entity: for Google whether it is exposed and supported, its traits, "
        "whether it is a secure device, disable_2fa, and its Google name "
        "and nicknames (the entity's own name and aliases); for Alexa "
        "whether it is exposed and supported, its display categories and "
        "interfaces. Alexa keeps nothing else per entity. Read only. Use "
        "spook__update_cloud_entity_settings to change disable_2fa, and "
        "spook__set_exposure to expose or hide an entity."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_ids",
                description=(
                    "The entities to look at (at most "
                    f"{_MAX_ENTITIES}). Leave it out for the secure devices."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=_MAX_ENTITIES)),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of secure devices to list "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Read the settings the way the cloud's own entity dialogs do."""
        cloud, refusal = signed_in_cloud(hass)
        if refusal is not None:
            return error(refusal)

        try:
            google_config = await cloud.client.get_google_config()
            alexa_config = await cloud.client.get_alexa_config()
            pin_set = bool(cloud.client.prefs.google_secure_devices_pin)
        except CLOUD_INTERNALS as err:
            return error(
                "Home Assistant Cloud could not be read: "
                f"{type(err).__name__}. Its settings page has the answer."
            )

        if "entity_ids" not in args:
            return self._secure_devices(
                hass, cloud, google_config, pin_set, args["limit"]
            )

        rows: list[JsonObjectType] = []
        not_found: list[str] = []
        for entity_id in dict.fromkeys(args["entity_ids"]):
            if not entity_exists(hass, entity_id):
                not_found.append(entity_id)
                continue

            rows.append(
                {
                    **entity_row(hass, entity_id),
                    "google_assistant": _read(
                        google_row, hass, cloud, google_config, entity_id
                    ),
                    "alexa": _read(alexa_row, hass, cloud, alexa_config, entity_id),
                }
            )

        data: JsonObjectType = {
            "secure_devices_pin_set": pin_set,
            "entities": rows,
            "note": SECURE_DEVICES,
        }
        if not_found:
            data["not_found"] = not_found
        return ToolResult(data=data)

    @staticmethod
    def _secure_devices(
        hass: HomeAssistant,
        cloud: Any,
        google_config: Any,
        pin_set: bool,  # noqa: FBT001
        limit: int,
    ) -> ToolResult:
        """List the secure devices Google reaches, the ones without PIN first."""
        try:
            secure = google_secure_devices(hass, cloud, google_config)
        except CLOUD_INTERNALS as err:
            return error(
                "Google Assistant's view of the entities could not be read: "
                f"{type(err).__name__}."
            )

        secure.sort(
            key=lambda row: (
                row["secure_action"] != "opens_without_pin",
                row["entity_id"],
            )
        )
        without_pin = disable_2fa_entities(hass)

        data: JsonObjectType = {
            "secure_devices_pin_set": pin_set,
            "google_secure_devices": {
                "total": len(secure),
                "entities": secure[:limit],
            },
            # Also the ones not exposed now: exposed again, they open
            # without a PIN straight away.
            "disable_2fa_on": [
                entity_row(hass, entity_id) for entity_id in without_pin
            ][:limit],
            "note": SECURE_DEVICES,
        }
        if len(secure) > limit or len(without_pin) > limit:
            data["next"] = (
                f"Lists were cut at {limit}. Ask again with a higher limit "
                f"(max {MAX_LIMIT})."
            )
        return ToolResult(data=data)
