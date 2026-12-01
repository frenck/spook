"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.energy.data import async_get_manager
from homeassistant.components.energy.validate import async_validate
from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.recorder import async_migration_in_progress
from homeassistant.helpers.translation import async_get_translations
from homeassistant.util.hass_dict import HassKey

from ....energy_tools import ENERGY_DOMAIN, PASSING_ISSUES
from ....llm_tools import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    conversation_language,
    error,
    render,
)
from ....recorder_questions import RECORDER_ANSWERS_WITHIN

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.components.energy.validate import (
        EnergyPreferencesValidation,
        ValidationIssues,
    )
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The lists of the preferences the energy dashboard checks, and what each
# holds. Gas devices only from Home Assistant 2026.12.
_PARTS = {
    "energy_sources": "source",
    "device_consumption": "device",
    "device_consumption_water": "water device",
    "device_consumption_gas": "gas device",
}


def _issue(strings: Mapping[str, str], issue_type: str, issue: Any) -> JsonObjectType:
    """Return one issue the way the energy settings page shows it."""
    prefix = f"component.{ENERGY_DOMAIN}.issues.{issue_type}"
    placeholders = issue.translation_placeholders or {}
    description = strings.get(f"{prefix}.description")

    return {
        "type": issue_type,
        "title": strings.get(f"{prefix}.title", issue_type),
        "description": render(description, placeholders) if description else None,
        "entities": [
            {"entity_id": entity_id, "detail": detail}
            for entity_id, detail in sorted(issue.affected_entities, key=str)
        ],
        "goes_away_by_itself": issue_type in PASSING_ISSUES,
    }


def _item(
    strings: Mapping[str, str],
    part: str,
    item: Mapping[str, Any],
    issues: ValidationIssues,
) -> JsonObjectType:
    """Return one source or device of the energy dashboard, with its issues."""
    return {
        "part": part,
        "kind": item.get("type", _PARTS[part]),
        "name": item.get("name"),
        "statistics": sorted(
            value
            for key, value in item.items()
            if key.startswith("stat_") and isinstance(value, str)
        ),
        "issues": [
            _issue(strings, issue_type, issue)
            for issue_type, issue in sorted(issues.issues.items())
        ],
    }


# How often the check is run again when the settings changed while it ran.
_CHECK_TRIES = 3

# The check running now, shared by every call. One that was given up on
# keeps the recorder busy until it is done. A next call waits for that one
# rather than asking again, so calls against a slow recorder do not pile up.
_CHECKING: HassKey[
    asyncio.Task[tuple[Mapping[str, Any], EnergyPreferencesValidation]]
] = HassKey("spook_energy_validate_running")


async def _async_check(
    hass: HomeAssistant,
) -> tuple[Mapping[str, Any], EnergyPreferencesValidation]:
    """Return the settings, and the energy dashboard's check of them.

    So a call that waits for a check started earlier gets the settings that
    check is about, also when they changed since. The check reads them
    itself, a moment later. Saving the settings puts new ones in place, so
    whether they are the same is certain, and checked again when they are
    not.
    """
    manager = await async_get_manager(hass)
    for _ in range(_CHECK_TRIES):
        preferences = manager.data
        validation = await async_validate(hass)
        if manager.data is preferences:
            return preferences or {}, validation

    raise _SettingsKeptChanging


class _SettingsKeptChanging(Exception):  # noqa: N818
    """Raised when the settings changed during every check of them."""


def _done(hass: HomeAssistant, checking: asyncio.Task[Any]) -> None:
    """Forget the check once it is done, and take its outcome so none is lost."""
    if hass.data.get(_CHECKING) is checking:
        del hass.data[_CHECKING]
    if not checking.cancelled():
        checking.exception()


async def _async_validate_in_time(
    hass: HomeAssistant,
) -> tuple[Mapping[str, Any], EnergyPreferencesValidation] | None:
    """Return the energy dashboard's check, None when the recorder is too slow.

    The check asks the recorder, which can be slow to answer. It is waited
    for a limited time, and left to finish on its own after that. Until it
    has, a next call waits for the same one.
    """
    if (checking := hass.data.get(_CHECKING)) is None:
        checking = hass.async_create_task(
            _async_check(hass), name="spook_energy_validate"
        )
        hass.data[_CHECKING] = checking
        checking.add_done_callback(partial(_done, hass))

    done, _ = await asyncio.wait({checking}, timeout=RECORDER_ANSWERS_WITHIN)
    if not done:
        return None
    try:
        return checking.result()
    except _SettingsKeptChanging:
        return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what the energy dashboard reports about its own settings."""

    domain = ENERGY_DOMAIN
    name = "spook__energy_validate"
    title = "Check the energy dashboard"
    description = (
        "Show what the energy dashboard of Home Assistant reports about its "
        "own settings, the way its settings page does: per source (grid, "
        "solar, battery, gas, water) and per device, each issue with the "
        "entity it is about. Like a sensor that is gone, has the wrong unit, "
        "or has no statistics yet. Issues of a sensor made minutes ago go "
        "away by themselves: goes_away_by_itself says which. Only what has "
        "an issue is listed. Use spook__energy_gaps for what is missing "
        "from the energy dashboard."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of sources and devices to return "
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
        """Run the energy dashboard's validation, and pair it with its settings.

        The validation reads the settings before it waits for anything, and
        reports per item in their order. They are read here at that same
        moment, so each issue lands with the item it is about.
        """
        if async_migration_in_progress(hass):
            # The validation asks the recorder, which waits for the whole
            # migration before it answers.
            return error(
                "The recorder is upgrading its database, and the energy "
                "dashboard cannot be checked until it is done. Try again later."
            )

        if (answer := await _async_validate_in_time(hass)) is None:
            return error(
                "The energy dashboard could not be checked now: the recorder "
                "did not answer in time, or its settings kept changing while "
                "they were checked. Try again in a while."
            )
        preferences, validation = answer
        strings = await async_get_translations(
            hass, conversation_language(hass, llm_context), "issues", {ENERGY_DOMAIN}
        )

        checked = 0
        with_issues: list[JsonObjectType] = []
        for part in _PARTS:
            items = preferences.get(part) or []
            checked += len(items)
            for item, issues in zip(items, getattr(validation, part, []), strict=False):
                if issues.issues:
                    with_issues.append(_item(strings, part, item, issues))

        data: dict[str, Any] = {
            "checked": checked,
            "total": len(with_issues),
            "with_issues": with_issues[: args["limit"]],
        }
        if not checked:
            data["note"] = (
                "Nothing is on the energy dashboard yet, so there is nothing "
                "to check. spook__energy_gaps finds what could go on it."
            )

        return ToolResult(data=data)
