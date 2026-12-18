"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from functools import partial
from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.components.update import (
    DOMAIN,
    UpdateEntityFeature,
    UpdateEntityStateAttribute,
    UpdateService,
    UpdateServiceArgument,
)
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....const import LOGGER
from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ....system.update_tools import ENTITY_ID_DESCRIPTION, lookup
from ....system.updates import features, has_update

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State
    from homeassistant.helpers.llm import LLMContext

# An install takes seconds or many minutes, and an update of Home Assistant
# or its operating system ends in a restart. No update entity says which
# kind it is. So the tool waits this long, in seconds: enough for the
# action's own checks and a quick install, short of holding up the
# conversation for a slow one.
ANSWER_WITHIN = 5

_WHAT_HAPPENS_NEXT = (
    "Some updates only count after a restart of Home Assistant, which it "
    "then asks for under Settings. This tool never restarts it."
)


def _refusal(state: State, *, version: str | None, backup: bool) -> ToolResult | None:
    """Return why the update cannot be installed like this, or None if it can.

    The checks of the `update.install` action, in its order, with one more.
    The action only knows an install is running from an entity that reports
    its progress itself. The state knows it of every entity, so that is
    what is asked here.
    """
    entity_id = state.entity_id
    supported = features(state)

    if UpdateEntityFeature.INSTALL not in supported:
        return error(
            f"{entity_id} cannot be installed from Home Assistant: it only "
            "tells that an update is out. It is updated the way its maker "
            "says, like in its own app or on the device itself. Its "
            "release_url, from spook__list_updates, may say how."
        )

    if version is None and not has_update(state):
        return error(
            f"{entity_id} has no update to install: version "
            f"{state.attributes.get(UpdateEntityStateAttribute.INSTALLED_VERSION)} is installed, "
            "and no newer one is known. spook__list_updates shows what has "
            "an update waiting."
        )

    if version is not None and UpdateEntityFeature.SPECIFIC_VERSION not in supported:
        return error(
            f"{entity_id} cannot install a specific version, only the latest "
            f"one ({state.attributes.get(UpdateEntityStateAttribute.LATEST_VERSION)}). Leave the "
            "version out to install that."
        )

    if backup and UpdateEntityFeature.BACKUP not in supported:
        return error(
            f"{entity_id} cannot make a backup before it installs. Make one "
            "with spook__create_backup first, wait for it to finish, then "
            "install without a backup."
        )

    if state.attributes.get(UpdateEntityStateAttribute.IN_PROGRESS):
        return error(
            f"{entity_id} is being installed right now. Wait for it to finish: "
            "spook__list_updates shows in_progress until it is done."
        )

    return None


def _log_failure(entity_id: str, install: asyncio.Task[Any]) -> None:
    """Log an install that failed after the tool stopped waiting for it.

    The model was told it started, and nobody is listening anymore. The
    log is where the user finds out why it did not finish.
    """
    if install.cancelled() or (err := install.exception()) is None:
        return

    LOGGER.error("Installing the update of %s failed: %s", entity_id, err)


def _started(state: State, *, target: str | None, backup: bool) -> ToolResult:
    """Return the answer for an install that started and is not seen to be done."""
    return ToolResult(
        data={
            "entity_id": state.entity_id,
            "action": "install_started",
            "version_before": state.attributes.get(
                UpdateEntityStateAttribute.INSTALLED_VERSION
            ),
            "version": target,
            "backup_first": backup,
            "note": (
                "The install started and runs on in the background, which "
                "can take minutes. spook__list_updates shows in_progress "
                "while the update reports it, and the new installed version "
                "once it is done. An update of Home Assistant itself or of "
                "its operating system restarts Home Assistant or the machine "
                f"when it is done. {_WHAT_HAPPENS_NEXT}"
            ),
        }
    )


def _installed(
    hass: HomeAssistant, state: State, *, target: str | None, backup: bool
) -> ToolResult | None:
    """Return the answer for an install the entity says is done, None if not.

    The action being done is not the install being done. Some updates only
    pass the request on, to a device that installs in its own time and
    reports back later. Installed is what the entity says: the version
    asked for, and another one than before. The same version installed
    again cannot be seen to be done, so that is not said either.
    """
    version_before = state.attributes.get(UpdateEntityStateAttribute.INSTALLED_VERSION)
    state_after = hass.states.get(state.entity_id)
    version_after = (
        None
        if state_after is None
        else state_after.attributes.get(UpdateEntityStateAttribute.INSTALLED_VERSION)
    )
    if version_after != target or version_after == version_before:
        return None

    return ToolResult(
        data={
            "entity_id": state.entity_id,
            "action": "installed",
            "version_before": version_before,
            "version_after": version_after,
            "backup_first": backup,
            "note": _WHAT_HAPPENS_NEXT,
        }
    )


def _failure(entity_id: str, install: asyncio.Task[Any]) -> ToolResult | None:
    """Return the answer for an install that failed while waited for, if so."""
    try:
        install.result()
    except HomeAssistantError as err:
        return error(f"Installing the update of {entity_id} failed: {err}")
    # The integration's own code, which can fail in any way.
    # pylint: disable-next=broad-exception-caught
    except Exception:  # noqa: BLE001
        LOGGER.exception("Installing the update of %s failed", entity_id)
        return error(
            f"Installing the update of {entity_id} failed, the integration "
            "behind it ran into an error. Its log, under Settings > System "
            "> Logs, says more."
        )

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Install one update."""

    domain = DOMAIN
    name = "spook__install_update"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:update"
    title = "Install an update"
    description = (
        "Install one update, the way the Install button of the update dialog "
        "of Home Assistant does. "
        "Use it when someone asks to update, upgrade or install a new "
        "version of Home Assistant, an app (add-on), an integration or "
        "device firmware. "
        "Optionally a specific version, and "
        "optionally with a backup first, where the update supports that "
        "(spook__list_updates says what each supports). This changes the "
        "house: only do it when the user asked for it, and read "
        "spook__release_notes with them first. An install can take minutes "
        "and runs on in the background: the result says installed only "
        "when the update itself reports the new version, and started "
        "otherwise. spook__list_updates shows how it stands after. An update of Home Assistant itself or of its operating "
        "system restarts Home Assistant or the machine when it is done. "
        "This tool never restarts anything by itself."
    )
    # It replaces what is installed, and downloads what it installs.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=True
    )
    parameters = probatio.Schema(
        {
            probatio.Required("entity_id", description=ENTITY_ID_DESCRIPTION): str,
            probatio.Optional(
                "version",
                description=(
                    "Install this version rather than the latest. Only for an "
                    "update that supports a specific version."
                ),
            ): str,
            probatio.Optional(
                "backup",
                description=(
                    "Make a backup before installing (default: false). Only "
                    "for an update that supports a backup first."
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
        """Install the update, through the `update.install` action.

        The action does its own checks and its own bookkeeping, like
        marking the entity as in progress. It is waited for a little while,
        so what it refuses and what finishes quickly is told as it is.
        After that it runs on as a call that does not wait would.
        """
        if isinstance(state := lookup(hass, args["entity_id"]), ToolResult):
            return state

        entity_id = state.entity_id
        version: str | None = args.get("version")
        backup: bool = args["backup"]

        if (refusal := _refusal(state, version=version, backup=backup)) is not None:
            return refusal

        action_data: dict[str, Any] = {
            ATTR_ENTITY_ID: entity_id,
            UpdateServiceArgument.BACKUP: backup,
        }
        if version is not None:
            action_data[UpdateServiceArgument.VERSION] = version

        install = hass.async_create_task(
            hass.services.async_call(
                DOMAIN,
                UpdateService.INSTALL,
                action_data,
                blocking=True,
                context=llm_context.context,
            ),
            name=f"spook_install_update_{entity_id}",
        )
        done, _ = await asyncio.wait({install}, timeout=ANSWER_WITHIN)

        target = version or state.attributes.get(
            UpdateEntityStateAttribute.LATEST_VERSION
        )
        started = _started(state, target=target, backup=backup)

        if not done:
            install.add_done_callback(partial(_log_failure, entity_id))
            return started

        if (failed := _failure(entity_id, install)) is not None:
            return failed

        return _installed(hass, state, target=target, backup=backup) or started
