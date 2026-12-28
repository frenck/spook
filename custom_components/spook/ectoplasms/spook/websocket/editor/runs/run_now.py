"""Run an automation or script, once, for who asks."""

from __future__ import annotations

import asyncio
from contextlib import suppress
from typing import TYPE_CHECKING, Any, Final, override

import voluptuous as vol

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.automation.const import AutomationServiceArgument
from homeassistant.components.script.const import CONF_FIELDS
from homeassistant.components.trace.const import DATA_TRACE
from homeassistant.const import ATTR_ENTITY_ID

from ......base.websocket import AbstractSpookWebSocketCommand
from ......runs.loaded import loaded_config, loaded_entity, loaded_revision
from ......runs.trace_runs import stored_traces
from ......writing import config_writing
from ......writing.saved_version import CAN_RUN, async_is_loaded, async_saved
from ....editor.capabilities import RUN_NOW
from ....editor.session import editor_request

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.components.websocket_api import ActiveConnection
    from homeassistant.core import Context, HomeAssistant
    from homeassistant.helpers.entity import Entity

    from ......writing.managed_editor import ManagedEditor

# How long it may take before the run starts. The editor gives up on an answer
# after half a minute, and nothing may start behind the back of somebody who
# was told that Spook does not know.
_STARTS_WITHIN: Final = 10

# How long the answer waits for the run. Most are over by then, and the editor
# can go to them at once.
_OVER_WITHIN: Final = 1


# Why it was not started, next to why there is no saved version to read.
_CHANGED: Final = "changed"
_INVALID: Final = "invalid_no_reason"
_NEEDS_FIELDS: Final = "needs_fields"
_NOT_LOADED: Final = "not_loaded"
_NOT_SAVED: Final = "not_saved"
_TOO_SLOW: Final = "too_slow"


class _WillNotRunError(Exception):
    """It was not started, and why, as a code."""


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(AbstractSpookWebSocketCommand):
    """Run the version that somebody was asked about, and no other."""

    command = RUN_NOW
    admin_only = True
    schema = {
        vol.Required("kind"): vol.In(tuple(CAN_RUN)),
        vol.Required("key"): vol.All(str, vol.Length(min=1)),
        # The version it is about. Any other one does not run.
        vol.Required("revision"): vol.All(str, vol.Length(min=1)),
        # Whether that is the one Home Assistant has loaded, for what is
        # written by hand. Else it is the saved one, and has to be loaded.
        vol.Optional("loaded", default=False): bool,
        # What a script is called with: the fields that were filled in.
        vol.Optional("variables", default=dict): dict,
    }

    @override
    async def async_handle(
        self,
        hass: HomeAssistant,
        connection: ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        """Start it, and answer with where its run is.

        Not running it is an answer too, and no error: an error leaves open
        whether it ran.
        """
        editor = CAN_RUN[msg["kind"]]
        with editor_request(hass, connection, msg["id"]) as check:
            check()
            context = connection.context(msg)
            try:
                entity, run = await _async_start(hass, editor, msg, context, check)
            except _WillNotRunError as err:
                answer = {"started": False, "because": str(err)}
            else:
                await asyncio.wait({run}, timeout=_OVER_WITHIN)
                answer = {
                    "started": True,
                    "running": not run.done(),
                    **_kept_run(hass, entity, context),
                }
            connection.send_result(msg["id"], answer)


async def _async_start(
    hass: HomeAssistant,
    editor: ManagedEditor,
    msg: dict[str, Any],
    context: Context,
    check: Callable[[], None],
) -> tuple[Entity, asyncio.Task[None]]:
    """Start it when it is still what was asked about, and return its run.

    Under the locks that saving holds, so nobody saves in between. After the
    last wait everything is looked at again: a reload takes no lock, and the
    connection of who asked can be gone.
    """
    try:
        async with (
            asyncio.timeout(_STARTS_WITHIN),
            config_writing.writing(hass),
            config_writing.mutation_lock(hass, editor.kind),
        ):
            domain, key = editor.kind.domain, msg["key"]
            entity = loaded_entity(hass, domain, key)
            if msg["loaded"]:
                _check_loaded(hass, entity, msg)
            else:
                await _async_check_saved(hass, editor, msg)

            check()
            if entity is None or loaded_entity(hass, domain, key) is not entity:
                raise _WillNotRunError(_NOT_LOADED)
            if _needs_fields(entity, msg["variables"]):
                raise _WillNotRunError(_NEEDS_FIELDS)

            return entity, hass.async_create_background_task(
                _async_run(hass, domain, msg, entity, context),
                f"spook run now {entity.entity_id}",
            )
    except TimeoutError:
        raise _WillNotRunError(_TOO_SLOW) from None


async def _async_check_saved(
    hass: HomeAssistant, editor: ManagedEditor, msg: dict[str, Any]
) -> None:
    """Raise when another version is saved than asked about, or loaded."""
    saved = await async_saved(hass, editor, msg["key"])
    if saved.document is None:
        raise _WillNotRunError(saved.problem)
    if saved.document.revision != msg["revision"]:
        raise _WillNotRunError(_CHANGED)
    if not await async_is_loaded(hass, editor, saved):
        raise _WillNotRunError(_NOT_LOADED)


def _check_loaded(
    hass: HomeAssistant, entity: Entity | None, msg: dict[str, Any]
) -> None:
    """Raise when another version is loaded than asked about.

    There is no wait between this and the start, so nothing can be loaded in
    between.
    """
    if entity is None:
        raise _WillNotRunError(_NOT_SAVED)
    if (config := loaded_config(hass, entity)) is None:
        raise _WillNotRunError(_INVALID)
    if loaded_revision(msg["key"], config) != msg["revision"]:
        raise _WillNotRunError(_CHANGED)


def _needs_fields(entity: Entity, given: dict[str, Any]) -> bool:
    """Return whether a script has fields left that have to be filled in."""
    fields = (getattr(entity, "raw_config", None) or {}).get(CONF_FIELDS) or {}
    return any(
        isinstance(about, dict) and about.get("required") is True and name not in given
        for name, about in fields.items()
    )


async def _async_run(
    hass: HomeAssistant,
    domain: str,
    msg: dict[str, Any],
    entity: Entity,
    context: Context,
) -> None:
    """Run it the way Run in Home Assistant does, and wait until it is over.

    What goes wrong in it, Home Assistant logs, and the run says. There is
    nobody here to tell it to.
    """
    service, data = msg["key"], msg["variables"]
    if domain == AUTOMATION_DOMAIN:
        service = "trigger"
        data = {
            ATTR_ENTITY_ID: entity.entity_id,
            AutomationServiceArgument.SKIP_CONDITION: True,
        }
    with suppress(Exception):
        await hass.services.async_call(
            domain, service, data, blocking=True, context=context
        )


def _kept_run(hass: HomeAssistant, entity: Entity, context: Context) -> dict[str, Any]:
    """Return the run that was started, or that Home Assistant keeps none.

    An automation runs in a context of its own, under the one it was started
    with. A script runs in that one.
    """
    domain = entity.entity_id.partition(".")[0]
    bucket = hass.data.get(DATA_TRACE, {}).get(f"{domain}.{entity.unique_id}")
    for trace in reversed([*bucket.all_traces()] if bucket else []):
        if trace.not_triggered:
            continue
        if context.id in (trace.context.id, trace.context.parent_id):
            return {
                "run_id": trace.run_id,
                "start": trace.as_short_dict()["timestamp"]["start"],
            }
    return {"run_id": None, "keeps_runs": stored_traces(entity) > 0}
