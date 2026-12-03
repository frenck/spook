"""Spook - Your homie."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util

from ....house_tools import (
    async_failed_entries,
    async_failed_entry_row,
    async_low_batteries,
    async_oldest_state,
    async_unavailable,
)
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool
from ....settings import async_get_settings

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

_INTEGRATIONS: Final = "integrations"
_UNAVAILABLE: Final = "unavailable"
_BATTERIES: Final = "batteries"
_SECTIONS: Final = (_INTEGRATIONS, _UNAVAILABLE, _BATTERIES)

# A device that is off for an evening is ordinary. One that has been gone
# for a day is worth a look.
_DEFAULT_HOURS: Final = 24
_MAX_HOURS: Final = 24 * 30


def _section(
    rows: list[JsonObjectType], name: str, limit: int, nothing_found: str
) -> JsonObjectType:
    """Return the rows of one section, as far as the limit goes.

    An empty section says why it is empty, so nobody reads it as not looked.
    """
    section: JsonObjectType = {"total": len(rows), "items": rows[:limit]}
    if not rows:
        section["hint"] = nothing_found
    if len(rows) > limit:
        section["next"] = (
            f"{len(rows) - limit} more. Ask again with section '{name}' and a "
            f"higher limit (max {MAX_LIMIT})."
        )
    return section


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what is broken in the house right now."""

    domain = DOMAIN
    name = "spook__health"
    title = "Health of the house"
    description = (
        "What is broken in this house right now, in three sections. "
        "'integrations': config entries that did not set up, are retrying, "
        "or would not unload, with the reason Home Assistant gave. "
        "'unavailable': entities unavailable for longer than a number of "
        "hours, oldest first, leaving out disabled ones and those of an "
        "integration already listed as failing; 'restored' means nothing "
        "set the entity up in this run. 'batteries': devices with a battery "
        "at or below a level, or that say their battery is low; a device "
        "that says whether it is low decides that over its level. Phones and "
        "robots that charge themselves are left out. For Spook's repair "
        "issues, use spook__overview."
    )
    prompt_hint = "Use spook__health for what is broken or offline in a house."
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "section",
                description="Only this section. Leave it out for all three.",
            ): probatio.In(list(_SECTIONS)),
            probatio.Optional(
                "unavailable_for_hours",
                description=(
                    "How long an entity has to be unavailable to be listed "
                    f"(default: {_DEFAULT_HOURS})."
                ),
                default=_DEFAULT_HOURS,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=_MAX_HOURS)
            ),
            probatio.Optional(
                "battery_level",
                description=(
                    "A battery at or below this percentage is low. Leave it "
                    "out for the level set in Spook's settings."
                ),
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=100)),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of rows per section "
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
        """Look at the integrations, the entities and the batteries."""
        sections = [args["section"]] if "section" in args else list(_SECTIONS)
        limit = args["limit"]
        data: dict[str, Any] = {}

        # Always read, also when the section is not asked for: what failed
        # is said once, at the integration, and not again for every entity.
        failed = async_failed_entries(hass)

        if _INTEGRATIONS in sections:
            data[_INTEGRATIONS] = _section(
                [async_failed_entry_row(hass, entry) for entry in failed],
                _INTEGRATIONS,
                limit,
                "Every integration that is not disabled set up.",
            )

        if _UNAVAILABLE in sections:
            longer_than = timedelta(hours=args["unavailable_for_hours"])
            unavailable = async_unavailable(
                hass, longer_than, {entry.entry_id for entry in failed}
            )
            section = _section(
                unavailable.rows,
                _UNAVAILABLE,
                limit,
                "No entity has been unavailable for that long.",
            )
            section["for_at_least_hours"] = args["unavailable_for_hours"]
            section["per_integration"] = dict(unavailable.per_integration)

            # A state that changed within the window says nothing about how
            # long it was unavailable before. When every state did, which a
            # restart causes but so does a busy house, nothing older can be
            # told. Said as that, not as a restart: Home Assistant keeps no
            # start time to check it against.
            oldest = async_oldest_state(hass)
            if oldest is not None and dt_util.utcnow() - oldest < longer_than:
                section["note"] = (
                    "Every state in this house changed within that window, the "
                    f"oldest at {oldest.isoformat()}. A restart does that, as "
                    "every state starts over then. How long an entity was "
                    "unavailable before its last change cannot be told, so "
                    "this list can be short or empty for that reason alone. "
                    "Ask with fewer hours."
                )
            data[_UNAVAILABLE] = section

        if _BATTERIES in sections:
            level = args.get(
                "battery_level", async_get_settings(hass).low_battery_level
            )
            batteries = async_low_batteries(hass, level)
            section = _section(
                batteries.rows,
                _BATTERIES,
                limit,
                f"None of the {batteries.devices} devices with a battery that "
                "could be read is low."
                if batteries.devices
                else "No device in this house reports a battery that does not "
                "charge itself and could be read.",
            )
            section["at_or_below"] = level
            if batteries.unreadable:
                section["unreadable"] = batteries.unreadable
                section["unreadable_note"] = (
                    f"{batteries.unreadable} devices with a battery have one "
                    "or more battery entities that are unavailable or "
                    "unknown, and none that says low, so how their battery is "
                    "doing is not known."
                )
            data[_BATTERIES] = section

        return ToolResult(data=data)
