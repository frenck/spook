"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....ui_helpers.writing import caller
from ....usage.entity_renaming import (
    PLACEHOLDERS,
    Plan,
    References,
    RenameError,
    apply_rename,
    async_references,
    async_update_references,
    finish_plan,
    plan_from_list,
    plan_from_rule,
    plan_token,
)
from ....usage.reference_fixing import more_than_listed

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# More than this in one go is more than a person reads before agreeing.
_MAX_RENAMES: Final = MAX_LIMIT
# The entities already named so are listed up to this many, and counted.
_UNCHANGED_LISTED: Final = DEFAULT_LIMIT

_NOT_WHAT_WAS_SHOWN: Final = (
    "The renames are not what the preview with this confirm token showed: an "
    "entity, its name, or a place naming it changed since, or the token is "
    "of another plan. Nothing was changed. Call again without confirm, show "
    "the person that preview, and confirm with its token."
)

_PLACEHOLDER_LIST: Final = "; ".join(
    f"{{{name}}}: {what}" for name, what in PLACEHOLDERS.items()
)


def _plan(hass: HomeAssistant, args: dict[str, Any]) -> Plan:
    """Return the plan of a list or a rule, or raise why it cannot be done."""
    entity_ids_too: bool = args["entity_ids_too"]
    if (rule := args.get("rule")) is not None:
        planned, skipped = plan_from_rule(hass, rule, entity_ids_too=entity_ids_too)
    else:
        planned = plan_from_list(hass, args["renames"], entity_ids_too=entity_ids_too)
        skipped = []

    plan = finish_plan(planned, _MAX_RENAMES)
    plan.skipped = skipped
    return plan


def _plan_data(plan: Plan, references: list[References], limit: int) -> JsonObjectType:
    """Return the plan the way the tool hands it over."""
    by_entity_id = {ref.old: ref for ref in references}
    rows: list[JsonObjectType] = []
    for rename in plan.renames:
        row = rename.as_dict()
        if (ref := by_entity_id.get(rename.entity_id)) is not None:
            row["references"] = ref.as_dict(limit)
        rows.append(row)

    data: JsonObjectType = {
        "renames": rows,
        "unchanged": {
            "total": len(plan.unchanged),
            "entity_ids": [
                rename.entity_id for rename in plan.unchanged[:_UNCHANGED_LISTED]
            ],
        },
    }
    if plan.skipped:
        data["skipped"] = plan.skipped
    if plan.warnings:
        data["warnings"] = plan.warnings
    if plan.left_for_next_call:
        data["left_for_next_call"] = plan.left_for_next_call
        data["left_for_next_call_note"] = (
            f"More than {_MAX_RENAMES} entities would change, so this call "
            f"plans the first {_MAX_RENAMES}. Once these are done, the same "
            "call finds them named so already, and plans the next ones."
        )
    if references:
        data["not_looked_at"] = list(references[0].not_looked_at)
    return data


async def _async_references(
    hass: HomeAssistant, plan: Plan, llm_context: LLMContext
) -> list[References]:
    """Return what each entity ID change does to the places naming the entity."""
    context = caller(llm_context)
    return [
        await async_references(
            hass, rename.entity_id, rename.new_entity_id, context=context
        )
        for rename in plan.renames
        if rename.new_entity_id is not None and rename.new_entity_id != rename.entity_id
    ]


def _preview(
    plan: Plan, references: list[References], token: str, limit: int
) -> ToolResult:
    """Return the preview, with its confirm token when it shows everything."""
    data = _plan_data(plan, references, limit)
    # Every list shown counts, of every rename: one cut anywhere is a
    # preview that did not show it all.
    if cut := next(
        (
            reason
            for ref in references
            if (reason := more_than_listed(ref.longest_list(), limit, MAX_LIMIT))
        ),
        None,
    ):
        return ToolResult(data={"action": "nothing_changed", **data, "next": cut})

    return ToolResult(
        data={
            "action": "nothing_changed",
            **data,
            "confirm": token,
            "next": (
                "Show the person the renames: the names shown, and for each "
                "entity ID change what Spook updates and what breaks. Only "
                "when they agree, call again with the same input and confirm "
                "set to this confirm token."
            ),
        }
    )


async def _async_confirm(
    hass: HomeAssistant,
    args: dict[str, Any],
    plan: Plan,
    references: list[References],
    llm_context: LLMContext,
) -> ToolResult:
    """Rename what the confirmed preview showed, then swap the entity IDs along."""
    # The places were read with awaits in between: the plan is made
    # again, and the registry changed with nothing awaited from there.
    try:
        again = _plan(hass, args)
    except RenameError as err:
        return error(str(err))
    if again.key() != plan.key():
        return error(_NOT_WHAT_WAS_SHOWN)

    renamed = [apply_rename(hass, rename) for rename in again.renames]

    context = caller(llm_context)
    renamed_to = {
        row["old_entity_id"]: row["entity_id"]
        for row in renamed
        if row["status"] == "renamed" and "old_entity_id" in row
    }
    updated = [
        await async_update_references(hass, ref, context=context, renamed=renamed_to)
        for ref in references
        if ref.old in renamed_to
    ]

    result: JsonObjectType = {
        "action": "renamed",
        "renamed": renamed,
        "note": (
            "Each entity says how it went. Spook writes each entity ID "
            "change down, and its repairs about unknown entities name the "
            "new one. What broke is in the preview: change it by hand."
        ),
    }
    if updated:
        result["references"] = updated
    return ToolResult(data=result)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Rename many entities in one go, from a list or from a rule."""

    domain = DOMAIN
    name = "spook__rename_entities"
    group = ToolGroup.ORGANIZING
    icon = "mdi:rename-outline"
    title = "Rename entities"
    description = (
        "Rename many entities in one go: the names people see, from a list "
        "of renames or from a rule like '{device} {what}' for the entities "
        "of an area, floor, device, domain or label. Use it when someone wants "
        "to rename, tidy up or clean up entity names, give them consistent "
        "naming, give the devices of a room the same format, fix ugly or "
        "long names, or rename what came with a new device. For what one "
        "entity ID rename breaks, use spook__rename_impact; for other "
        "settings of entities, spook__update_entity_settings; for how to "
        "name things, spook__best_practices with topic naming. "
        "Names are safe: only the name changes. Home Assistant shows an "
        "entity on a device as the device name, then its own name, so a "
        "name that starts with the device name is stored without it, and "
        "the preview says what is shown. A name that holds the area or the "
        "device name gets a warning in the preview, with the naming guide's "
        "reason: Home Assistant shows those already. A name the integration gives "
        "already clears the name set on it, rather than copying it. Entity "
        "IDs are the person's: they change only when asked, with "
        "new_entity_id or entity_ids_too. For each, the preview lists the "
        "automations, scripts, scenes, dashboards and helpers made in the "
        "UI that Spook updates along, what Home Assistant follows by itself, "
        "and what breaks: YAML written by hand, with where it is, which "
        "Spook never changes. Two steps: without confirm it changes nothing, "
        "and returns the preview with a confirm token. Show it to the "
        "person; only after they agree, call again with the same input and "
        "confirm set to that token. Refused when anything changed since, "
        "for an unknown entity, one without a unique ID, or an entity ID "
        "that is not valid, in another domain, or taken. Entities named so "
        "already are listed as unchanged: the same call again changes nothing."
    )
    prompt_hint = (
        "To rename entities, use spook__rename_entities: names by default, "
        "entity IDs only when the person asks."
    )
    # A name is set again with one call. An entity ID change breaks what
    # names the old one by hand, so it is shown first, but it is destructive.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "renames",
                description=(
                    "The entities to rename, each with the name to show, a "
                    "new entity ID, or both. Give this, or rule."
                ),
            ): probatio.All(
                [
                    probatio.Schema(
                        {
                            probatio.Required(
                                "entity_id",
                                description="The entity, by its entity ID now.",
                            ): str,
                            probatio.Optional(
                                "name",
                                description=(
                                    "The name to show, in full, like "
                                    "'Kitchen sensor Temperature'. Null goes "
                                    "back to the integration's own name."
                                ),
                            ): probatio.Any(None, str),
                            probatio.Optional(
                                "new_entity_id",
                                description=(
                                    "A new entity ID, in the same domain. "
                                    "Only when the person asks for it."
                                ),
                            ): str,
                        }
                    )
                ],
                probatio.Length(min=1, max=_MAX_RENAMES),
            ),
            probatio.Optional(
                "rule",
                description=(
                    "A rule for many entities at once: which entities, and "
                    "the name format they get. Give this, or renames."
                ),
            ): probatio.Schema(
                {
                    probatio.Required(
                        "entities",
                        description=(
                            "Which entities: every filter given has to "
                            "match, at least one is needed."
                        ),
                    ): probatio.Schema(
                        {
                            probatio.Optional(
                                "area",
                                description="An area, by ID, name or alias.",
                            ): str,
                            probatio.Optional(
                                "floor",
                                description="A floor, by ID, name or alias.",
                            ): str,
                            probatio.Optional(
                                "device",
                                description="A device, by ID or name.",
                            ): str,
                            probatio.Optional(
                                "domain",
                                description="A domain, like light or sensor.",
                            ): str,
                            probatio.Optional(
                                "label",
                                description="A label, by ID or name.",
                            ): str,
                            probatio.Optional(
                                "entity_id",
                                description=(
                                    "A pattern on the entity ID, like "
                                    "'sensor.*_temperature'."
                                ),
                            ): str,
                        }
                    ),
                    probatio.Required(
                        "name_format",
                        description=(
                            "The name to show, with placeholders, like "
                            f"'{{device}} {{what}}'. {_PLACEHOLDER_LIST}. An "
                            "entity without the area, floor or device the "
                            "format uses is skipped, and said so."
                        ),
                    ): probatio.All(str, probatio.Length(min=1)),
                }
            ),
            probatio.Optional(
                "entity_ids_too",
                description=(
                    "Also give each entity the entity ID its new name makes, "
                    "in its own domain, made unique the way Home Assistant "
                    "does. Only when the person asks for it."
                ),
                default=False,
            ): bool,
            probatio.Optional(
                "confirm",
                description=(
                    "The confirm token of the preview the person saw and "
                    "agreed to, to rename. Left out, it only previews."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of places listed for each entity ID "
                    f"change (default: {DEFAULT_LIMIT}, max: {MAX_LIMIT}). "
                    "A list cut at the limit gets no confirm token: a "
                    "confirm only changes what was shown."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Preview the renames, or rename once the preview is confirmed."""
        if ("renames" in args) == ("rule" in args):
            return error(
                "Say what to rename: a list in renames, or a rule, one of "
                "the two. Nothing was changed."
            )

        try:
            plan = _plan(hass, args)
        except RenameError as err:
            return error(str(err))

        if not plan.renames:
            return ToolResult(
                data={
                    "action": "nothing_to_change",
                    **_plan_data(plan, [], args["limit"]),
                    "note": "Every entity is named so already. Nothing was changed.",
                }
            )

        references = await _async_references(hass, plan, llm_context)
        token = plan_token(plan, references)
        if (confirm := args.get("confirm")) is None:
            return _preview(plan, references, token, args["limit"])
        if confirm != token:
            return error(_NOT_WHAT_WAS_SHOWN)

        return await _async_confirm(hass, args, plan, references, llm_context)
