"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.repairs import DOMAIN
from homeassistant.core import callback
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.llm import ToolResult

from ....issues.exclusions import async_get_issue_owners
from ....issues.tools import (
    FixFlowUnavailableError,
    IssueStrings,
    async_fix_flow,
    async_ghost,
    summary,
    unknown_ghost,
)
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....references.entity_suggestions import (
    async_explain_warmed_unknown_entity,
    async_warm_rename_suggestions,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....issues.exclusions import IssueOwner

# The repairs whose findings are entity IDs that do not exist, the ones that
# describe each with what became of it. The findings of any other repair are
# something else: an action, an attribute, an area, and are listed as found.
_REPORTS_UNKNOWN_ENTITIES: Final = frozenset(
    {
        "alert_unknown_entity_references",
        "automation_unknown_entity_references",
        "group_unknown_members",
        "homekit_unknown_entity_references",
        "lovelace_unknown_entity_references",
        "min_max_unknown_sources",
        "person_unknown_device_trackers",
        "proximity_unknown_ignored_zones",
        "proximity_unknown_tracked_entities",
        "scene_unknown_entity_references",
        "script_unknown_entity_references",
        "template_unknown_entity_references",
        "unknown_area_sensors",
        "unknown_customized_entities",
        "unknown_engines",
        "unknown_integration_option_references",
    }
)

# What a template repair adds to a reference nothing running uses any more.
_DISABLED_SUFFIX: Final = " (disabled)"


def _decode(repair: str, finding: str) -> tuple[str, JsonObjectType]:
    """Return the entity ID in a finding, and what the repair said with it.

    A few repairs keep more than the entity ID in a finding, so an ignore of
    one is no answer to the same entity somewhere else: the area setting it
    is in, whether HomeKit excludes or links it, whether only a disabled
    step uses it. Taken apart here, or the explainer reads the whole thing
    as something that is no entity ID at all.
    """
    if repair == "unknown_area_sensors":
        field, _, entity_id = finding.partition(":")
        return entity_id, {"field": field}

    if repair == "homekit_unknown_entity_references":
        if finding.startswith("excluded:"):
            return finding.removeprefix("excluded:"), {"role": "excluded"}
        if finding.startswith("linked:"):
            # An entity ID has no colon, so the last one ends the accessory.
            accessory, _, entity_id = finding.removeprefix("linked:").rpartition(":")
            return entity_id, {"role": "linked", "accessory": accessory}
        return finding, {"role": "included"}

    if repair == "template_unknown_entity_references" and finding.endswith(
        _DISABLED_SUFFIX
    ):
        return finding.removesuffix(_DISABLED_SUFFIX), {"disabled": True}

    return finding, {}


@callback
def _async_referenced_by(hass: HomeAssistant, owner: IssueOwner) -> set[str]:
    """Return the entities that reference the findings, never a suggestion.

    A template sensor told it meant itself is no help. #1967. A helper made
    in the UI, like a template or min/max helper, is filed under its config
    entry, so its entities are the ones of that entry.
    """
    if owner.kind == "entity":
        return {owner.thing_id}

    if owner.kind == "config_entry":
        return {
            entity.entity_id
            for entity in er.async_entries_for_config_entry(
                er.async_get(hass), owner.thing_id
            )
        }

    return set()


async def _async_findings(
    hass: HomeAssistant, issue: ir.IssueEntry, owner: IssueOwner
) -> JsonObjectType:
    """Return what the issue found, and where, as data rather than markdown.

    The description has the same in a bulleted list with emoji, which is for
    people. A missing entity comes with what became of it and the entity it
    was likely meant to be, each candidate with why.
    """
    found: JsonObjectType = {
        "found_in": {"kind": owner.kind, "id": owner.thing_id},
    }
    if edit := (issue.translation_placeholders or {}).get("edit"):
        found["found_in"]["edit_url"] = edit

    # Sorted: a repair hands them over in whatever order it found them.
    findings = sorted(owner.findings)
    # By the ID, which starts with the repair's name: a repair can word one
    # of its issues with a translation of another name.
    repair = next(
        (
            repair
            for repair in _REPORTS_UNKNOWN_ENTITIES
            if issue.issue_id.startswith(f"{repair}_")
        ),
        None,
    )
    if repair is None:
        found["findings"] = [{"reference": finding} for finding in findings]
        return found

    decoded = [_decode(repair, finding) for finding in findings]
    await async_warm_rename_suggestions(hass, [entity_id for entity_id, _ in decoded])
    referenced_by = _async_referenced_by(hass, owner)
    found["findings"] = [
        _with_a_fix(
            {
                **async_explain_warmed_unknown_entity(
                    hass, entity_id, referenced_by=referenced_by
                ),
                **qualifiers,
            }
        )
        for entity_id, qualifiers in decoded
    ]
    return found


def _with_a_fix(finding: JsonObjectType) -> JsonObjectType:
    """Return a finding, with the swap to its one candidate when it has one.

    Only one: with more, or none, there is nothing to pick for the person.
    Not for a reference with capitals in it: the swap reads an entity ID in
    lower case, and finds a place that wrote it otherwise nowhere, or, when
    it differs in case only, the two the same.
    """
    candidates = finding.get("candidates")
    if not isinstance(candidates, list) or len(candidates) != 1:
        return finding
    reference = str(finding["reference"])
    if reference != reference.lower():
        return finding

    return {
        **finding,
        "replace_with": {
            "tool": "spook__replace_reference",
            "arguments": {
                "old": finding["reference"],
                "new": candidates[0]["entity_id"],
            },
            "note": (
                "Without confirm it only lists the places it would change: "
                "show them to the person, and confirm once they agree."
            ),
        },
    }


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Explain one of Spook's repair issues."""

    domain = DOMAIN
    name = "spook__explain_ghost"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "spook:puzzled"
    title = "Explain a Spook ghost"
    description = (
        "Explain one Spook repair issue: the full description people see in "
        "the Repairs dashboard, the fix options it offers, and the raw details "
        "Spook worked out. Use it when someone asks what a Spook repair means, "
        "why it was raised, how to fix it, or which entity a missing one was "
        "meant to be. Also, as data, what it found and where: for a missing "
        "entity whether it was deleted or renamed, and the entity it was "
        "likely meant to be, with why and how alike the names are. A finding "
        "with one candidate has replace_with: the spook__replace_reference "
        "call that swaps it, with its arguments. Not when the two differ in "
        "case only: that is fixed by hand."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "issue_id", description="The ID of the issue, from spook__list_ghosts."
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Explain the ghost."""
        if (issue := async_ghost(hass, args["issue_id"])) is None:
            return unknown_ghost(args["issue_id"])

        strings = await IssueStrings.async_load(hass, llm_context)
        data: JsonObjectType = {
            **summary(issue, strings),
            "description": strings.description(issue),
            "fix_options": [],
            "placeholders": dict(issue.translation_placeholders or {}),
        }
        if (owner := async_get_issue_owners(hass).get(issue.issue_id)) is not None:
            data.update(await _async_findings(hass, issue, owner))
        if issue.is_fixable:
            data.update(await self._async_fix_options(hass, issue, strings))

        return ToolResult(data=data)

    @staticmethod
    async def _async_fix_options(
        hass: HomeAssistant, issue: ir.IssueEntry, strings: IssueStrings
    ) -> JsonObjectType:
        """Return what the fix offers right now, by asking the fix itself.

        The translations list every option a fix can have, not the ones it
        has today. A dashboard resource from YAML gets no menu at all, just a
        note saying where the file is, and a model reading the translations
        would offer a button that is not there.
        """
        try:
            async with async_fix_flow(hass, issue) as (_, result):
                if result["type"] is FlowResultType.ABORT:
                    return {"fix_unavailable": strings.abort_reason(issue, result)}

                # A form wants a person in the dashboard, which is not
                # something spook__fix_ghost can be.
                if result["type"] is not FlowResultType.MENU:
                    return {}

                step = result["step_id"]
                placeholders = result.get("description_placeholders")
                return {
                    "fix_options": [
                        {
                            "option": option,
                            "label": strings.render(
                                issue,
                                f"fix_flow.step.{step}.menu_options.{option}",
                                placeholders,
                            )
                            or option,
                        }
                        for option in result["menu_options"]
                    ]
                }
        except FixFlowUnavailableError as err:
            return {"fix_unavailable": str(err)}
