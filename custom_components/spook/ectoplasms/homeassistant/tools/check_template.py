"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.helpers.llm import ToolResult

from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup
from ....templates.formatting import parse_error
from ....writing.template_checking import ROLES, Context, async_check_text

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Enough for every template of one automation or dashboard in one call.
_MAX_TEMPLATES = 50

# What each kind of finding means, said once per answer rather than once
# per finding.
_KINDS: Final = {
    "syntax_error": (
        "Jinja cannot read the template, so Home Assistant refuses it. "
        "Nothing else in it was checked."
    ),
    "unknown_entity": (
        "The entity does not exist. deleted_on and was_provided_by say when "
        "it was deleted and by what, renamed_to and renamed_on what Spook saw "
        "it renamed to and when, did_you_mean what it was likely meant to be."
    ),
    "not_entity_id": "Looked up as an entity, but no entity ID at all.",
    "unknown_area": "No area has this ID, name or alias.",
    "unknown_floor": "No floor has this ID, name or alias.",
    "unknown_label": "No label has this ID or name.",
    "unknown_device": "No device has this ID.",
    "unknown_attribute": "The entity never has this attribute.",
    "unknown_state": "The entity is never in this state.",
    "unknown_function": (
        "Home Assistant has no function of this name. The call raises every "
        "time it is reached."
    ),
    "state_used_as_number": (
        "A state is text: used as a number as it is, it raises every time. "
        "Make it a number first, like | float(0)."
    ),
    "state_compared_with_number": (
        "A state is text, and text is never equal to a number or a boolean: "
        "this never holds the way it reads. Compare with text, like '20', "
        "or make it a number first."
    ),
    "never_true": "Can never render what it has to, to pass.",
    "never_fires": (
        "A trigger fires when its template changes from false to true, and "
        "this one never does."
    ),
}


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Check templates the way Spook's template repairs would, before they are saved."""

    domain = DOMAIN
    name = "spook__check_template"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:code-braces-alert"
    title = "Check templates"
    description = (
        "Check Home Assistant templates (Jinja) for mistakes before using or "
        "saving them, the way Spook's repairs would check them after. Use it "
        "when writing or changing a template, and when someone asks why a "
        "template does not work, to validate, debug, lint or find what is "
        "wrong with one. Finds entities, areas, floors, labels and devices "
        "that do not exist, attributes and states an entity never has, "
        "functions Home Assistant does not have, syntax errors, a state "
        "used as a number or compared with one as it is, and, given the "
        "role, a condition, trigger or wait that can never pass. Each "
        "finding says what was written and on which line, but a syntax "
        "error, which gives Jinja's own message instead. Give the "
        "templates themselves, not the YAML around them, at most 50 a call. "
        "For a whole automation, script or dashboard card, use "
        "spook__check_draft."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "templates",
                description=(
                    "The templates to check, each as the text of the template "
                    "itself, not the YAML around it."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=_MAX_TEMPLATES)),
            probatio.Optional(
                "role",
                description=(
                    "What the templates do, when they have to pass: the value "
                    "template of a template condition, of a template trigger, "
                    "or a wait template. Leave it out for anything that renders "
                    "a value."
                ),
            ): probatio.In(list(ROLES)),
            probatio.Optional(
                "variables",
                description=(
                    "The names whatever renders the templates hands them, like "
                    "the variables of an automation."
                ),
            ): [str],
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check each template, and say what was found in it, and where."""
        context = Context(
            role=args.get("role"), variables=frozenset(args.get("variables", ()))
        )
        answers = []
        found_kinds: set[str] = set()
        for template in args["templates"]:
            # The checks say nothing of a template that does not parse:
            # the code editor shows Home Assistant's own error for it. Here
            # nothing else does, so it is said, rather than called clean.
            if (error := parse_error(template)) is not None:
                found_kinds.add("syntax_error")
                answers.append(
                    {
                        "clean": False,
                        "findings": [
                            {
                                "kind": "syntax_error",
                                "severity": "error",
                                "error": error,
                            }
                        ],
                    }
                )
                continue

            findings = []
            for placed in await async_check_text(hass, template, "jinja2", context):
                # A trigger that never fires is a kind of its own: it is not
                # that it can never render true.
                kind = placed.key if placed.key in _KINDS else placed.kind
                found_kinds.add(kind)
                findings.append(
                    {
                        "kind": kind,
                        "severity": placed.severity,
                        "written": template[placed.start : placed.end],
                        "line": template.count("\n", 0, placed.start) + 1,
                        **placed.placeholders,
                    }
                )
            answers.append({"clean": not findings, "findings": findings})

        data: dict[str, Any] = {"templates": answers}
        if found_kinds:
            data["kinds"] = {kind: _KINDS[kind] for kind in sorted(found_kinds)}
        return ToolResult(data=data)
