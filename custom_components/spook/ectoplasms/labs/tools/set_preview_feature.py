"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ..preview_features import LABS_DOMAIN, async_set_preview_feature

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Switch one preview feature of Home Assistant Labs on or off."""

    domain = LABS_DOMAIN
    name = "spook__set_preview_feature"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:flask-outline"
    title = "Switch a preview feature"
    description = (
        "Switch one preview feature of Home Assistant Labs on or off, like the "
        "switch on its page under Settings > System > Labs, and the "
        "labs.enable_preview_feature and labs.disable_preview_feature actions. "
        "Use it when someone wants to try, turn on or turn off an "
        "experimental, beta or Labs feature, like winter mode with its snow. "
        "By its full name, like frontend.winter_mode: "
        "spook__list_preview_features gives them. A preview feature is not "
        "done yet, and can change or go: ask the person before switching one "
        "on. One already as asked is left alone. With create_backup, Home "
        "Assistant first makes a backup with the automatic backup settings, "
        "only when switching one on; a backup that fails leaves it off. Like "
        "every automatic backup, it follows those settings, so afterwards they "
        "may delete the oldest automatic backups beyond the number they keep. "
        "Some integrations reload when one of theirs is switched."
    )
    # The same call twice is the same state. The backup can delete old
    # automatic backups by the user's own settings, as spook__create_backup
    # can. It goes to every location of the automatic backups, the cloud
    # too, and some preview features send what they need elsewhere.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=True, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "preview_feature",
                description="The full name of the preview feature, like "
                "frontend.winter_mode.",
            ): str,
            probatio.Required(
                "enabled", description="True to switch it on, false to switch it off."
            ): bool,
            probatio.Optional(
                "create_backup",
                description="Make a backup first, only when switching it on.",
                default=False,
            ): bool,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Switch it with the checks the actions make."""
        key = args["preview_feature"]
        enabled = args["enabled"]

        try:
            switched = await async_set_preview_feature(
                hass, key, enabled=enabled, create_backup=args["create_backup"]
            )
        except HomeAssistantError as err:
            return error(str(err))

        action = "enabled" if enabled else "disabled"
        if not switched.changed:
            action = "unchanged"

        return ToolResult(
            data={
                "action": action,
                "preview_feature": key,
                "enabled": enabled,
                "backup_made": switched.backup_made,
            }
        )
