"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.update import (
    DOMAIN,
    UpdateEntityStateAttribute,
    UpdateService,
)
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....system.update_tools import ENTITY_ID_DESCRIPTION, lookup

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext


def _refusal(state: State, *, clear: bool) -> ToolResult | None:
    """Return why the skip cannot be done or cleared, or None if it can.

    The checks of the `update.skip` and `update.clear_skipped` actions, in
    their order.
    """
    entity_id = state.entity_id

    if state.attributes.get(UpdateEntityStateAttribute.AUTO_UPDATE):
        return error(
            f"{entity_id} installs its updates by itself, so there is no "
            "skipping them in Home Assistant. Turning that off is done where "
            "it is set, in the integration or on the device."
        )

    if clear:
        return None

    latest_version = state.attributes.get(UpdateEntityStateAttribute.LATEST_VERSION)
    if latest_version is None:
        return error(
            f"{entity_id} does not know of a latest version, so there is "
            "nothing to skip."
        )

    if latest_version == state.attributes.get(
        UpdateEntityStateAttribute.INSTALLED_VERSION
    ):
        return error(
            f"{entity_id} is up to date: version {latest_version} is "
            "installed, there is nothing to skip."
        )

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Skip the waiting version of one update, or bring it back."""

    domain = DOMAIN
    name = "spook__skip_update"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "spook:package-up-off"
    title = "Skip an update"
    description = (
        "Skip the version one update waits with, the way the Skip button of "
        "the update dialog of Home Assistant does: it stops showing as an "
        "update waiting, until a newer version comes out. "
        "Use it when someone wants to ignore, hide, dismiss or postpone an "
        "update notification, or bring back an update they skipped. "
        "With clear set to "
        "true, it brings a skipped version back instead. Nothing is "
        "installed or removed either way. Use spook__list_updates to see "
        "what waits and what is skipped."
    )
    # A skip is undone by clearing it, and the other way around.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required("entity_id", description=ENTITY_ID_DESCRIPTION): str,
            probatio.Optional(
                "clear",
                description=(
                    "Bring a skipped version back, rather than skip one "
                    "(default: false)."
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
        """Skip the version, or clear the skip, through the `update` actions."""
        if isinstance(state := lookup(hass, args["entity_id"]), ToolResult):
            return state

        entity_id = state.entity_id
        clear: bool = args["clear"]

        if (refusal := _refusal(state, clear=clear)) is not None:
            return refusal

        skipped_before = state.attributes.get(
            UpdateEntityStateAttribute.SKIPPED_VERSION
        )
        latest_version = state.attributes.get(UpdateEntityStateAttribute.LATEST_VERSION)

        # Asked for what is already so. Said, rather than done again.
        if clear and skipped_before is None:
            return self._result(state, "nothing_skipped", changed=False)
        if not clear and skipped_before == latest_version:
            return self._result(state, "already_skipped", changed=False)

        try:
            await hass.services.async_call(
                DOMAIN,
                UpdateService.CLEAR_SKIPPED if clear else UpdateService.SKIP,
                {ATTR_ENTITY_ID: entity_id},
                blocking=True,
                context=llm_context.context,
            )
        except HomeAssistantError as err:
            return error(f"Could not change the skip of {entity_id}: {err}")

        return self._result(
            hass.states.get(entity_id) or state,
            "skip_cleared" if clear else "skipped",
            changed=True,
        )

    @staticmethod
    def _result(state: State, action: str, *, changed: bool) -> ToolResult:
        """Return where the update stands after the skip, or the clearing of it."""
        skipped_version = state.attributes.get(
            UpdateEntityStateAttribute.SKIPPED_VERSION
        )
        if skipped_version is not None:
            note = (
                f"Version {skipped_version} is skipped: it no longer shows as "
                "an update waiting, until a newer version comes out. It can "
                "still be installed, and clearing the skip with "
                "spook__skip_update brings it back."
            )
        else:
            note = (
                "Nothing is skipped: the latest version shows as an update "
                "waiting when it is newer than what is installed."
            )

        return ToolResult(
            data={
                "entity_id": state.entity_id,
                "action": action,
                "changed": changed,
                "state": state.state,
                "installed_version": state.attributes.get(
                    UpdateEntityStateAttribute.INSTALLED_VERSION
                ),
                "latest_version": state.attributes.get(
                    UpdateEntityStateAttribute.LATEST_VERSION
                ),
                "skipped_version": skipped_version,
                "note": note,
            }
        )
