"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.recorder import async_migration_in_progress
from homeassistant.helpers.translation import async_get_translations

from ....energy_dashboard.checks import energy_findings
from ....energy_dashboard.findings import PARTS, async_validate_in_time, with_issues
from ....energy_dashboard.tools import ENERGY_DOMAIN, PASSING_ISSUES
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    conversation_language,
    error,
    render,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.components.energy.validate import ValidationIssues
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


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
        "kind": item.get("type", PARTS[part]),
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


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Show what the energy dashboard reports about its own settings."""

    domain = ENERGY_DOMAIN
    name = "spook__energy_validate"
    group = ToolGroup.ENERGY
    icon = "mdi:clipboard-check-outline"
    title = "Check the energy dashboard"
    description = (
        "Show what the energy dashboard of Home Assistant reports about its "
        "own settings, the way its settings page does: per source (grid, "
        "solar, battery, gas, water) and per device, each issue with the "
        "entity it is about. Use it when the energy dashboard shows errors or "
        "warnings, its numbers look wrong, double counted or missing, or "
        "someone asks whether their energy setup is right. Like a sensor that "
        "is gone, has the wrong unit, or has no statistics yet. Issues of a "
        "sensor made minutes ago go away by themselves: goes_away_by_itself "
        "says which. Only what has an issue is listed. On top, findings: what "
        "Home Assistant does not check, each with the sensor it is about and "
        "why. A battery's state of charge or power sensor on another device "
        "than its energy sensors, a solar device counted as a device that uses "
        "energy, an estimate next to a meter of the same device, devices with "
        "the same name or without one. Use spook__energy_gaps for what is "
        "missing from the energy dashboard."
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

        if (answer := await async_validate_in_time(hass)) is None:
            return error(
                "The energy dashboard could not be checked now: the recorder "
                "did not answer in time, or its settings kept changing while "
                "they were checked. Try again in a while."
            )
        preferences, validation = answer
        strings = await async_get_translations(
            hass, conversation_language(hass, llm_context), "issues", {ENERGY_DOMAIN}
        )

        checked, found = with_issues(preferences, validation)
        rows = [_item(strings, part, item, issues) for part, item, issues in found]

        findings = energy_findings(hass, preferences)
        data: dict[str, Any] = {
            "checked": checked,
            "total": len(rows),
            "with_issues": rows[: args["limit"]],
            "findings_total": len(findings),
            "findings": [finding.as_dict() for finding in findings[: args["limit"]]],
        }
        if not checked:
            data["note"] = (
                "Nothing is on the energy dashboard yet, so there is nothing "
                "to check. spook__energy_gaps finds what could go on it."
            )

        return ToolResult(data=data)
