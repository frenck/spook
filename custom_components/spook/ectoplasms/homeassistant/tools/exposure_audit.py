"""Spook - Your homie."""

from __future__ import annotations

from collections import Counter
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import ATTR_DEVICE_CLASS, ATTR_ENTITY_ID
from homeassistant.helpers.llm import ToolResult

from ....assist.tools import (
    ASSISTANT_DESCRIPTION,
    ASSISTANT_NAMES,
    CLOUD_NOT_SET_UP,
    IN_USE,
    SENSITIVE_DOMAINS,
    STATUS_NOTES,
    assistant_status,
    exposed_entities,
    is_exposed,
)
from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _row(state: State) -> JsonObjectType:
    """Return what tells an exposed entity apart."""
    row: JsonObjectType = {ATTR_ENTITY_ID: state.entity_id, "name": state.name}
    if device_class := state.attributes.get(ATTR_DEVICE_CLASS):
        row[ATTR_DEVICE_CLASS] = device_class
    return row


def _sensitive_first(state: State) -> tuple[int, str]:
    """Sort the sensitive entities by how much they let in, then by ID."""
    return (SENSITIVE_DOMAINS.index(state.domain), state.entity_id)


def _audit(
    hass: HomeAssistant, assistant: str, states: list[State], domain: str, limit: int
) -> tuple[JsonObjectType, bool]:
    """Return what one assistant gets, and whether a list was cut at the limit."""
    exposed = [
        state for state in states if is_exposed(hass, assistant, state.entity_id)
    ]
    sensitive = sorted(
        (state for state in exposed if state.domain in SENSITIVE_DOMAINS),
        key=_sensitive_first,
    )
    per_domain = Counter(state.domain for state in exposed)

    audit: JsonObjectType = {
        "assistant": assistant,
        "name": ASSISTANT_NAMES[assistant],
        "status": IN_USE,
        "expose_new_entities": exposed_entities(hass).async_get_expose_new_entities(
            assistant
        ),
        "exposed": len(exposed),
        "per_domain": dict(sorted(per_domain.items())),
        "sensitive_total": len(sensitive),
        "sensitive": [_row(state) for state in sensitive[:limit]],
    }
    cut_short = len(sensitive) > limit

    if domain:
        in_domain = sorted(
            (state for state in exposed if state.domain == domain),
            key=lambda state: state.entity_id,
        )
        audit["domain"] = domain
        audit["domain_total"] = len(in_domain)
        audit["entities"] = [_row(state) for state in in_domain[:limit]]
        cut_short = cut_short or len(in_domain) > limit

    return audit, cut_short


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Tell what each assistant can reach."""

    domain = DOMAIN
    name = "spook__exposure_audit"
    group = ToolGroup.VOICE_AND_AI
    icon = "mdi:eye-check-outline"
    title = "What assistants can reach"
    description = (
        "What each voice assistant can see and control in this house, per "
        "assistant. Use it when someone asks what Assist, Alexa or Google "
        "Assistant can see or control, which entities are exposed to voice, "
        "or whether a voice assistant can unlock a door or open the garage. "
        "For who can reach the house from outside, use spook__access_audit "
        "instead. It says how many entities each gets, per domain, whether new "
        "entities are exposed to it on their own, and the locks, alarms, "
        "covers (garage doors, gates, blinds) and cameras it can reach, "
        "listed by name. Give a domain to list every exposed entity of that "
        f"domain. {ASSISTANT_DESCRIPTION} Those two are only counted when "
        "Home Assistant Cloud is signed in and they are switched on; "
        "otherwise their status says why not, and 'yaml_filter' means YAML "
        "decides what they reach, not these settings. Exposed is what these "
        "settings allow: Google Assistant and Alexa still only take the kinds "
        "of entities they support, so they can reach fewer. Use "
        "spook__set_exposure to change it."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "assistant",
                description="Only this assistant. Leave it out for all of them.",
            ): probatio.In(list(ASSISTANT_NAMES)),
            probatio.Optional(
                "domain",
                description=(
                    "Also list the exposed entities of this domain, like "
                    "'light' or 'sensor'."
                ),
            ): str,
            probatio.Optional(
                "limit",
                description=(
                    "Maximum number of entities per list "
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
        """Count and list what each assistant gets."""
        if "assistant" in args:
            wanted = [args["assistant"]]
        else:
            # Without the cloud, its assistants are not worth a line each.
            wanted = [
                assistant
                for assistant in ASSISTANT_NAMES
                if assistant_status(hass, assistant) != CLOUD_NOT_SET_UP
            ]

        statuses = {
            assistant: assistant_status(hass, assistant) for assistant in wanted
        }
        in_use = [
            assistant for assistant, status in statuses.items() if status == IN_USE
        ]

        limit = args["limit"]
        domain = args.get("domain", "").strip().lower()

        # The entities that are there now, as Assist itself looks at them.
        # One without a state is nothing an assistant could act on.
        states = hass.states.async_all()
        audits = [
            _audit(hass, assistant, states, domain, limit) for assistant in in_use
        ]

        # What is exposed to an assistant that is not in use is not what it
        # reaches, so it is not counted as that: it says why, and no more.
        not_in_use: list[JsonObjectType] = [
            {
                "assistant": assistant,
                "name": ASSISTANT_NAMES[assistant],
                "status": status,
                "note": STATUS_NOTES[status],
            }
            for assistant, status in statuses.items()
            if status != IN_USE
        ]

        data: JsonObjectType = {
            "assistants": [audit for audit, _ in audits] + not_in_use
        }
        if any(cut_short for _, cut_short in audits):
            data["next"] = (
                f"Lists were cut at {limit}. Ask again with a higher limit "
                f"(max {MAX_LIMIT})."
            )
        return ToolResult(data=data)
