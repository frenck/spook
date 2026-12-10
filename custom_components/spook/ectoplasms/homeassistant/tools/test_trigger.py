"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, NamedTuple, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.core import Event, State, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolResult
from homeassistant.helpers.trigger import (
    async_initialize_triggers,
    async_validate_trigger_config,
)

from ....const import DOMAIN as SPOOK_DOMAIN, LOGGER
from ....llm_tools.base import READ_ONLY, AbstractSpookTool, ToolGroup, error
from ....writing.draft_checking import DraftError, draft_config

if TYPE_CHECKING:
    from homeassistant.core import CALLBACK_TYPE, Context, HomeAssistant
    from homeassistant.helpers.llm import LLMContext

DEFAULT_SECONDS: Final = 10

# A conversation waits for the answer, and so does the person in it.
MAX_SECONDS: Final = 30


# One answer for each kind of value, which reads plainer than a lookup.
# pylint: disable-next=too-many-return-statements
def _plain(value: Any) -> Any:  # noqa: PLR0911
    """Return a value of a trigger the way a model can read it.

    A state becomes the state it was in, an event its type and data, a
    moment its time. Anything else that is not a plain value says what it
    is, rather than fail the answer.
    """
    if value is None or isinstance(value, str | int | float | bool):
        return value
    if isinstance(value, State):
        return value.state
    if isinstance(value, Event):
        return {"event_type": value.event_type, "data": _plain(value.data)}
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, timedelta):
        return value.total_seconds()
    if isinstance(value, Mapping):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [_plain(item) for item in value]
    return type(value).__name__


def _fired(trigger: dict[str, Any]) -> dict[str, Any]:
    """Return what fired, compact: the description and the plain values."""
    return {key: _plain(value) for key, value in trigger.items()}


def _did_fire(trigger: dict[str, Any]) -> ToolResult:
    """Return the answer for a trigger that fired, with what fired it."""
    return ToolResult(data={"fired": True, "trigger": _fired(trigger)})


def _did_not_fire(seconds: int) -> ToolResult:
    """Return the answer for a trigger that did not fire in time."""
    return ToolResult(
        data={
            "fired": False,
            "seconds": seconds,
            "note": f"It did not fire in {seconds} seconds.",
        }
    )


@callback
def _stop_once_attached(attaching: asyncio.Task[CALLBACK_TYPE | None]) -> None:
    """Stop listening as soon as a late start to listening is done."""
    if attaching.cancelled() or attaching.exception() is not None:
        return
    if (stop_listening := attaching.result()) is not None:
        stop_listening()


class _Asked(NamedTuple):
    """What to listen for, and the variables its templates can read."""

    triggers: list[dict[str, Any]]
    variables: dict[str, Any]


async def _async_asked_for(
    hass: HomeAssistant, args: dict[str, Any]
) -> _Asked | ToolResult:
    """Return the triggers and the variables to listen with, or why not."""
    try:
        triggers = await async_validate_trigger_config(
            hass, cv.TRIGGER_SCHEMA(args["trigger"])
        )
    except (probatio.Invalid, HomeAssistantError) as err:
        return error(f"This is not a trigger Home Assistant takes: {err}")

    # Wrapped like a draft by some conversation agents, so read the same.
    try:
        variables = draft_config(args.get("variables") or {})
    except DraftError as err:
        return error(f"The variables could not be read. {err}")

    return _Asked(triggers, variables)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Listen for a trigger a little while, and say whether it fired."""

    # What is home, who is where: answers can tell as much.
    about_people = True

    domain = DOMAIN
    name = "spook__test_trigger"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:automation-trigger"
    title = "Test a trigger"
    description = (
        "Listen for a trigger, written the way an automation writes it, "
        "for a few seconds, and say whether it fired and what fired it. "
        "Use it when someone wants to check that a trigger works, whether "
        "their automation would fire, or try a button, motion sensor or door "
        "before saving; for the raw events, use spook__event_listen. "
        "Runs nothing and changes nothing; it stops listening when it fires "
        f"or the time is up, at most {MAX_SECONDS} seconds. Use it while the "
        "person does what should fire it, like opening a door. Not firing "
        "only says it did not fire in that window."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "trigger",
                description=(
                    "One trigger, or a list of them, as the JSON an automation "
                    "holds, like {'trigger': 'state', 'entity_id': "
                    "'binary_sensor.front_door', 'to': 'on'}."
                ),
            ): probatio.Any(dict, [dict]),
            probatio.Optional(
                "seconds",
                description=(
                    f"How long to listen (default: {DEFAULT_SECONDS}, max: "
                    f"{MAX_SECONDS})."
                ),
                default=DEFAULT_SECONDS,
            ): probatio.All(
                probatio.Coerce(int), probatio.Range(min=1, max=MAX_SECONDS)
            ),
            probatio.Optional(
                "variables",
                description="Variables the templates in the trigger can read.",
            ): dict,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Validate the trigger, listen, and always stop listening again."""
        if isinstance(asked := await _async_asked_for(hass, args), ToolResult):
            return asked

        fired: asyncio.Future[dict[str, Any]] = hass.loop.create_future()

        @callback
        def _async_fired(
            run_variables: dict[str, Any],
            _context: Context | None = None,
        ) -> None:
            """Keep the first time it fires, which ends the listening."""
            if not fired.done():
                fired.set_result(run_variables.get("trigger") or {})

        # The time starts now, starting to listen included. Starting is not
        # cancelled when it runs out, though: what it attached by then would
        # never be detached again. It finishes on its own, and is stopped
        # right after.
        seconds: int = args["seconds"]
        deadline = hass.loop.time() + seconds
        attaching = hass.async_create_task(
            async_initialize_triggers(
                hass,
                asked.triggers,
                _async_fired,
                SPOOK_DOMAIN,
                self.name,
                LOGGER.log,
                variables=asked.variables,
            ),
            eager_start=True,
        )
        # A trigger can fire while another one of the list is still being
        # attached. That counts: it fired while Spook listened.
        # Starting keeps going when the call itself is cancelled, so the
        # cleanup goes with it, or what it attached stays attached for good.
        try:
            done, _ = await asyncio.wait({attaching}, timeout=seconds)
        except asyncio.CancelledError:
            attaching.add_done_callback(_stop_once_attached)
            raise
        if not done:
            attaching.add_done_callback(_stop_once_attached)
            return _did_fire(fired.result()) if fired.done() else _did_not_fire(seconds)

        try:
            stop_listening = attaching.result()
        except HomeAssistantError as err:
            return error(f"Home Assistant could not listen for this trigger: {err}")
        if stop_listening is None:
            return error(
                "Home Assistant could not listen for this trigger. Its log says why."
            )

        try:
            async with asyncio.timeout_at(deadline):
                trigger = await fired
        except TimeoutError:
            return _did_not_fire(seconds)
        finally:
            stop_listening()

        return _did_fire(trigger)
