"""Spook - Your homie."""

from __future__ import annotations

from collections import Counter
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....lint_rules import FAMILIES, RULES, RULES_BY_ID, Family, Rule
from ....llm_tools import DEFAULT_LIMIT, MAX_LIMIT, READ_ONLY, AbstractSpookTool
from ....migration_checking import MIGRATION_KINDS, async_migration_check

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


def _rules_asked_for(args: dict[str, Any]) -> tuple[Rule, ...]:
    """Return the rules to check by, narrowed by family and rule.

    Advice is for whoever asks for it, by its family or by one of its
    rules: in a house of hundreds of automations it would bury what is
    wrong.
    """
    with_advice = args.get("family") == Family.ADVICE or "rule" in args
    return tuple(
        rule
        for rule in RULES
        if args.get("family") in (None, rule.family)
        and args.get("rule") in (None, rule.id)
        and (with_advice or rule.family is not Family.ADVICE)
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Hold everything saved to the rules a draft is checked by."""

    domain = DOMAIN
    name = "spook__migration_check"
    title = "Check what is saved"
    description = (
        "Check every saved automation, script, scene and dashboard against "
        "the rules spook__check_draft lints a draft by: steps that fail every "
        "time, settings that do nothing, and what Home Assistant removed, "
        "deprecated or renamed. Use it when someone asks whether their "
        "automations, scripts or dashboards (Lovelace) still work after an "
        "update or upgrade, what is deprecated or outdated in them, or to "
        "clean up old configuration. One row per finding: what it is in "
        "(kind, ID, name), the rule, where in it, and what was found. A row "
        "marked yaml was written in YAML without an ID, and only the YAML can "
        "change it; one with a blueprint is the blueprint's to fix. A "
        "dashboard is checked for its markdown card templates, and how its "
        "views, sections, cards and tap actions are written. Each rule is "
        "explained once under rules, with a link to the docs, and counts says "
        "how often each was found. Changes nothing."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "kind", description="Only check this kind of configuration."
            ): probatio.In(MIGRATION_KINDS),
            probatio.Optional(
                "family",
                description=(
                    "Only rules of this family: mistake (does not do what it "
                    "says), removed, deprecated, renamed (an old name Home "
                    "Assistant still reads), or advice (works, but the docs "
                    "write it another way). Advice is only checked when asked "
                    "for here, or by rule."
                ),
            ): probatio.In(FAMILIES),
            probatio.Optional(
                "rule", description="Only this rule, by its ID."
            ): probatio.In(tuple(RULES_BY_ID)),
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of findings to return "
                    f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
                ),
                default=DEFAULT_LIMIT,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
            probatio.Optional(
                "offset",
                description=(
                    "Skip this many findings first, to read on where the "
                    "last answer stopped (default: 0)."
                ),
                default=0,
            ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check everything saved, worst first."""
        rules = _rules_asked_for(args)
        kinds = (args["kind"],) if "kind" in args else MIGRATION_KINDS

        result = await async_migration_check(hass, kinds, rules)

        # The rules come worst first, and so do the findings: a step that
        # fails every time before a name that still works.
        order = {rule.id: index for index, rule in enumerate(RULES)}
        findings = sorted(result.findings, key=lambda row: order[row["rule"]])
        offset, limit = args["offset"], args["limit"]
        shown = findings[offset : offset + limit]

        data: dict[str, Any] = {
            "checked": result.checked,
            "total": len(findings),
            "counts": dict(Counter(row["rule"] for row in findings)),
            "findings": shown,
            "rules": {
                rule_id: RULES_BY_ID[rule_id].as_dict()
                for rule_id in {row["rule"] for row in shown}
            },
        }

        # A rule that cannot see a saved configuration is said, not passed:
        # a clean answer would claim something nobody looked at.
        if not_checked := [rule.id for rule in rules if not rule.seen_when_saved]:
            data["not_checked"] = {
                "rules": not_checked,
                "why": (
                    "Home Assistant rewrites these old names as it loads, so "
                    "what it keeps of a saved configuration never shows them."
                ),
            }
        if result.unreadable:
            data["unreadable_dashboards"] = result.unreadable

        if (left := len(findings) - offset - len(shown)) > 0:
            data["next"] = (
                f"{left} more. Ask again with offset {offset + len(shown)} "
                "and the same filters, or narrow it down with a kind, family "
                "or rule."
            )
        return ToolResult(data=data)
