"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.translation import async_get_translations

from ....llm_tools.base import (
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    conversation_language,
)
from ..preview_features import LABS_DOMAIN, is_enabled, is_shown, preview_features

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """List the preview features of Home Assistant Labs."""

    domain = LABS_DOMAIN
    name = "spook__list_preview_features"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:flask-outline"
    title = "List preview features"
    description = (
        "List the preview features of Home Assistant Labs, as its page under "
        "Settings > System > Labs shows them: what integrations offer to try "
        "before it is done, like winter mode, which has snow fall on the "
        "screen. Use it when someone asks about Labs, experimental, beta or "
        "preview features, or what new things they can try early. Each with "
        "its full name to switch it with spook__set_preview_feature, its name "
        "and description in the user's language, whether it is on, and a page "
        "to learn more when there is one. Only those of integrations that are "
        "set up, as on the Labs page."
    )
    annotations = READ_ONLY

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """List them by their full name, the same order every time."""
        shown = sorted(
            (
                feature
                for feature in preview_features(hass).values()
                if is_shown(hass, feature)
            ),
            key=lambda feature: feature.full_key,
        )
        translations = await async_get_translations(
            hass,
            conversation_language(hass, llm_context),
            "preview_features",
            {feature.domain for feature in shown},
        )

        rows: list[JsonObjectType] = []
        for feature in shown:
            prefix = (
                f"component.{feature.domain}.preview_features.{feature.preview_feature}"
            )
            row: JsonObjectType = {
                "preview_feature": feature.full_key,
                "integration": feature.domain,
                "name": translations.get(f"{prefix}.name", feature.preview_feature),
                "description": translations.get(f"{prefix}.description", ""),
                "enabled": is_enabled(hass, feature),
            }
            # Labs keeps an empty one for a feature without a page.
            if feature.learn_more_url:
                row["learn_more_url"] = feature.learn_more_url
            rows.append(row)

        return ToolResult(data={"preview_features": rows})
