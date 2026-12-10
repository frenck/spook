"""Spook - Your homie."""

from __future__ import annotations

from fnmatch import fnmatchcase
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.diagnostics import REDACTED
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.text import TextMode
from homeassistant.const import ATTR_FRIENDLY_NAME, ATTR_MODE
from homeassistant.helpers.llm import ToolResult

from ....house.integration_diagnostics import text_without_secrets
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....llm_tools.listening import compact, is_code

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# What makes an entity ID a pattern rather than one entity.
_WILDCARDS: Final = frozenset("*?[")

# Patterns and domains asked for in one call. Plenty for "these sensors".
_MAX_FILTERS: Final = 50


def _as_list(value: str | list[str] | None) -> list[str]:
    """Return a value that is one or a list as a list, cleaned of spaces."""
    if value is None:
        return []
    values = [value] if isinstance(value, str) else value
    return [item.strip().lower() for item in values if item.strip()]


def _is_pattern(entity_id: str) -> bool:
    """Return whether an entity ID asked for is a pattern, like sensor.*_battery."""
    return bool(_WILDCARDS & set(entity_id))


def _row(state: State) -> JsonObjectType:
    """Return one state: its value, its attributes and since when.

    A text in password mode holds the password as its state, and is
    hidden. Any other state is cleaned of what looks like a secret, like a
    token in a URL a text helper or template sensor holds, or a lock code
    like user_code=1234, by the same check as the attributes, but never
    cut: a state is short already. The
    attributes are cut short and cleaned too, like the token in a camera's
    picture URL.
    """
    password = state.attributes.get(ATTR_MODE) == TextMode.PASSWORD
    attributes = {
        key: value
        for key, value in state.attributes.items()
        if key != ATTR_FRIENDLY_NAME
    }
    return {
        "entity_id": state.entity_id,
        "name": state.name,
        "state": (REDACTED if password else text_without_secrets(state.state, is_code)),
        "attributes": compact(attributes),
        "last_changed": state.last_changed.isoformat(),
        "last_updated": state.last_updated.isoformat(),
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Read the states of several entities at once."""

    # Where people are, and their phones, are states too.
    about_people = True

    domain = DOMAIN
    name = "spook__get_states"
    group = ToolGroup.HOME_AT_A_GLANCE
    icon = "mdi:list-status"
    title = "Get states"
    description = (
        "Read the current state of several entities at once, with their "
        "attributes and since when, like Settings > Tools > States. "
        "Use it when someone asks for the values, readings or attributes of "
        "many entities together, like all battery levels, every light that is "
        "on, the temperatures of all rooms, or what a set of sensors says "
        "right now. By entity ID, a pattern like sensor.*_battery or "
        "light.living_*, or whole domains like 'climate'. Every entity, not "
        "only those exposed to Assist. Each with its name, state, attributes, "
        "last_changed and last_updated. Long attribute values are cut, and "
        "what looks like a secret, like a token or the text of a helper in "
        "password mode, is redacted. Entity IDs asked for by name that do not "
        "exist are listed in not_found. For one entity with everything "
        "around it, use spook__describe. For devices and entities by area, "
        "floor or label, use spook__list_devices_and_entities. For how a "
        "state changed over time, use history__get_history. Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "entity_id",
                description=(
                    "Entity IDs or patterns, like 'sun.sun', "
                    "['sensor.*_battery', 'light.kitchen']."
                ),
            ): probatio.Any(
                str, probatio.All([str], probatio.Length(max=_MAX_FILTERS))
            ),
            probatio.Optional(
                "domain",
                description="Whole domains, like 'climate' or ['light', 'switch'].",
            ): probatio.Any(
                str, probatio.All([str], probatio.Length(max=_MAX_FILTERS))
            ),
            probatio.Optional(
                "limit",
                description=(
                    "The most states to return; more are only counted "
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
        """Find the states asked for, and return them up to the limit."""
        asked = _as_list(args.get("entity_id"))
        domains = set(_as_list(args.get("domain")))

        if not asked and not domains:
            return error(
                "Name what to read: entity IDs, a pattern like "
                "sensor.*_battery, or a domain like climate. Reading every "
                "state of the house at once is not offered."
            )

        exact = {entity_id for entity_id in asked if not _is_pattern(entity_id)}
        patterns = [entity_id for entity_id in asked if _is_pattern(entity_id)]

        found = [
            state
            for state in hass.states.async_all()
            if state.entity_id in exact
            or state.domain in domains
            or any(fnmatchcase(state.entity_id, pattern) for pattern in patterns)
        ]
        found.sort(key=lambda state: state.entity_id)

        limit: int = args["limit"]
        not_found = sorted(exact - {state.entity_id for state in found})

        data: JsonObjectType = {
            "count": len(found),
            "states": [_row(state) for state in found[:limit]],
        }
        if not_found:
            data["not_found"] = not_found
        if len(found) > limit:
            data["more"] = len(found) - limit
            data["note"] = (
                f"Only the first {limit} of {len(found)} are here, by entity "
                "ID. Ask for fewer, with a narrower pattern, or a higher limit."
            )
        return ToolResult(data=data)
