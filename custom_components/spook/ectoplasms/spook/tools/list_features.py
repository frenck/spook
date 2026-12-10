"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.translation import async_get_translations

from ....condition import async_get_conditions
from ....const import DOMAIN
from ....llm_tools.base import (
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    conversation_language,
)
from ....trigger import async_get_triggers
from ....ui_helpers.needs import HELPERS, SPOOK

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_FEATURE_KINDS = ("triggers", "conditions", "actions", "helpers")


def _first_sentence(text: str) -> str:
    """Return the first sentence, which is what a list of features needs."""
    sentence, period, _ = text.partition(". ")
    return f"{sentence}{period}".strip()


def _registered_action(hass: HomeAssistant, key: str) -> str | None:
    """Return the action behind a Spook services key, if it is registered."""
    if hass.services.has_service(DOMAIN, key):
        return f"{DOMAIN}.{key}"

    parts = key.split("_")
    for split in range(1, len(parts)):
        domain, service = "_".join(parts[:split]), "_".join(parts[split:])
        if hass.services.has_service(domain, service):
            return f"{domain}.{service}"

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the triggers, conditions, actions and helpers Spook adds."""

    domain = DOMAIN
    name = "spook__list_features"
    group = ToolGroup.REPAIRS_AND_IDEAS
    icon = "spook:waving"
    title = "List what Spook adds"
    description = (
        "List the triggers, conditions, actions and helpers Spook adds to Home "
        "Assistant. Use it when someone asks what Spook can do, what it adds, "
        "or whether Spook has an action, trigger, condition or helper for "
        "something. Triggers and conditions are used as 'spook.<name>' in "
        "automations and scripts, actions by their full name. A helper is "
        "named by its integration, and made under Settings > Devices & "
        "services > Helpers. Each comes with its name and a one-line "
        "description. That is a lot: start with summary, and ask for the "
        "details of one kind after."
    )
    prompt_hint = (
        "Use spook__list_features for the triggers, conditions, actions and "
        "helpers Spook adds."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Optional(
                "kind",
                description=(
                    "Only list 'triggers', 'conditions', 'actions' or 'helpers'."
                ),
            ): probatio.In(_FEATURE_KINDS),
            probatio.Optional(
                "summary",
                description=(
                    "True for only the names, per kind (default: false). "
                    "Start with this, then ask for one kind without it for "
                    "the titles and descriptions."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List the features."""
        language = conversation_language(hass, llm_context)
        wanted = (args["kind"],) if "kind" in args else _FEATURE_KINDS
        features: dict[str, list[dict[str, str]]] = {}

        if "triggers" in wanted:
            features["triggers"] = await self._async_described(
                hass, language, "triggers", await async_get_triggers(hass)
            )
        if "conditions" in wanted:
            features["conditions"] = await self._async_described(
                hass, language, "conditions", await async_get_conditions(hass)
            )
        if "actions" in wanted:
            features["actions"] = await self._async_actions(hass, language)
        if "helpers" in wanted:
            # Each an integration of its own, there whenever Spook is.
            features["helpers"] = [
                {
                    "name": helper.domain,
                    "title": helper.name,
                    "description": helper.why,
                }
                for helper in HELPERS
                if helper.made_by == SPOOK
            ]

        if args["summary"]:
            return ToolResult(
                data={
                    kind: [feature["name"] for feature in listed]
                    for kind, listed in features.items()
                }
            )

        return ToolResult(data=features)

    @staticmethod
    async def _async_described(
        hass: HomeAssistant, language: str, category: str, keys: Iterable[str]
    ) -> list[dict[str, str]]:
        """Return Spook's triggers or conditions, named the way they are used."""
        strings = await async_get_translations(hass, language, category, {DOMAIN})
        prefix = f"component.{DOMAIN}.{category}"
        return [
            {
                "name": f"{DOMAIN}.{key}",
                "title": strings.get(f"{prefix}.{key}.name", key),
                "description": _first_sentence(
                    strings.get(f"{prefix}.{key}.description", "")
                ),
            }
            for key in sorted(keys)
        ]

    @staticmethod
    async def _async_actions(
        hass: HomeAssistant, language: str
    ) -> list[dict[str, str]]:
        """Return the actions Spook has registered right now.

        Spook keeps them under one key per action, its own bare and those it
        adds to another integration as `<domain>_<action>`. Plenty of domains
        have an underscore in them, so rather than guess where the domain
        ends, each split is tried against what Home Assistant actually has.
        That also leaves out the actions of integrations that are not set up.
        """
        strings = await async_get_translations(hass, language, "services", {DOMAIN})
        prefix = f"component.{DOMAIN}.services."
        keys = {
            key.removeprefix(prefix).partition(".")[0]
            for key in strings
            if key.startswith(prefix)
        }

        actions: list[dict[str, str]] = []
        for key in sorted(keys):
            if (action := _registered_action(hass, key)) is None:
                continue
            actions.append(
                {
                    "name": action,
                    "title": strings.get(f"{prefix}{key}.name", action),
                    "description": _first_sentence(
                        strings.get(f"{prefix}{key}.description", "")
                    ),
                }
            )
        return actions
