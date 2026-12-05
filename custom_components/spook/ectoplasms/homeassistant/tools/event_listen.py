"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SERVICE_DATA,
    EVENT_CALL_SERVICE,
    EVENT_STATE_CHANGED,
    MATCH_ALL,
    MAX_LENGTH_EVENT_EVENT_TYPE,
)
from homeassistant.core import Event, State, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util

from ....listen_tools import DEFAULT_SECONDS, MAX_SECONDS, SECONDS_ARGUMENT, compact
from ....llm_tools import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    error,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Enough for what one thing in the house sets off: the button press, the
# automation it triggers, the actions that runs, the states they change.
MAX_EVENT_TYPES: Final = 20


def _entity_ids(event: Event[Mapping[str, Any]]) -> set[str]:
    """Return the entities an event is about, as far as its data says.

    Most events name one under `entity_id`, some a list. An action call
    names them in the data it was called with, where they are just as much
    what the call is about.
    """
    named: list[Any] = [event.data.get(ATTR_ENTITY_ID)]
    if event.event_type == EVENT_CALL_SERVICE and isinstance(
        service_data := event.data.get(ATTR_SERVICE_DATA), dict
    ):
        named.append(service_data.get(ATTR_ENTITY_ID))

    found: set[str] = set()
    for entity_ids in named:
        if isinstance(entity_ids, str):
            found.add(entity_ids)
        elif isinstance(entity_ids, list | tuple):
            found.update(
                entity_id for entity_id in entity_ids if isinstance(entity_id, str)
            )
    return found


def _state_change(data: Mapping[str, Any]) -> dict[str, Any]:
    """Return a state change as what changed, not two whole states.

    Two full states of a media player or a weather entity are pages, and
    almost all of it the same on both sides. A new entity, or one that is
    removed, has nothing to compare with, and lists no attributes.
    """
    old: State | None = data.get("old_state")
    new: State | None = data.get("new_state")

    changed: dict[str, Any] = {}
    if old is not None and new is not None:
        changed = {
            name: new.attributes.get(name)
            for name in sorted(old.attributes.keys() | new.attributes.keys())
            if old.attributes.get(name) != new.attributes.get(name)
        }

    return {
        "entity_id": data.get(ATTR_ENTITY_ID),
        "old_state": old.state if old is not None else None,
        "new_state": new.state if new is not None else None,
        "changed_attributes": changed,
    }


def _heard(event: Event[Mapping[str, Any]]) -> dict[str, Any]:
    """Return an event compact: when, what, where from, who, and its data."""
    context = {
        "id": event.context.id,
        "user_id": event.context.user_id,
        "parent_id": event.context.parent_id,
    }
    data = (
        _state_change(event.data)
        if event.event_type == EVENT_STATE_CHANGED
        else event.data
    )
    return {
        "time": dt_util.as_local(event.time_fired).isoformat(timespec="milliseconds"),
        "event_type": event.event_type,
        "origin": event.origin.value,
        "context": {key: value for key, value in context.items() if value},
        "data": compact(data),
    }


def _event_types(asked: list[str]) -> list[str] | ToolResult:
    """Return the event types to listen for, each once, or why not."""
    event_types = list(dict.fromkeys(event_type.strip() for event_type in asked))

    if MATCH_ALL in event_types:
        return error(
            "Listening for every event at once is not offered: on a house of "
            "any size, that is state changes by the hundred, and what was "
            "asked for drowns in them. Name the event types, like "
            "state_changed, call_service, automation_triggered or zha_event."
        )

    if not all(event_types) or any(
        len(event_type) > MAX_LENGTH_EVENT_EVENT_TYPE for event_type in event_types
    ):
        return error(
            "An event type is a name of at most "
            f"{MAX_LENGTH_EVENT_EVENT_TYPE} characters, like state_changed."
        )

    return event_types


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Listen on the event bus a little while, and tell what fired."""

    # Who came home, who pressed what, and what someone typed into a
    # text helper: events can tell as much. A signed-in administrator only,
    # the same as Home Assistant's own subscription to events of any type.
    about_people = True

    domain = DOMAIN
    name = "spook__event_listen"
    title = "Listen for events"
    description = (
        "Listen on Home Assistant's event bus for a few seconds, and return "
        "the events of the types asked for that fired meanwhile: when, the "
        "event type, its origin, the context (user_id, parent_id) and its "
        "data. A state_changed event comes as the entity, its old and new "
        "state and only the attributes that changed. Use it to see what "
        "really happens when something is done: which event a button or "
        "remote sends (zha_event, zwave_js_value_notification, deconz_event, "
        "a custom event), which actions an automation calls (call_service), "
        "or which states change and in what order. The call blocks for the "
        f"whole window, at most {MAX_SECONDS} seconds: tell the person "
        "before calling, so they press the button or open the door while it "
        "listens. Name the event types: listening for every event at once "
        "is refused. Long values are cut, and what looks like a secret, a "
        "password or a lock code, is redacted. Changes nothing. Nothing "
        "heard only says nothing fired in that window."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema(
        {
            probatio.Required(
                "event_types",
                description=(
                    "The event types to listen for, like ['zha_event'] or "
                    "['state_changed', 'call_service']."
                ),
            ): probatio.All([str], probatio.Length(min=1, max=MAX_EVENT_TYPES)),
            probatio.Optional(
                "entity_id",
                description=(
                    "Only events about these entities, by the entity_id in "
                    "their data, or in the data an action was called with."
                ),
            ): probatio.Any(str, [str]),
            probatio.Optional(
                "seconds",
                description=(
                    f"How long to listen (default: {DEFAULT_SECONDS}, max: "
                    f"{MAX_SECONDS})."
                ),
                default=DEFAULT_SECONDS,
            ): SECONDS_ARGUMENT,
            probatio.Optional(
                "limit",
                description=(
                    "The most events to return; more are only counted "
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
        """Listen for the window, and always stop listening again."""
        if isinstance(event_types := _event_types(args["event_types"]), ToolResult):
            return event_types

        entity_ids: set[str] | None = None
        if "entity_id" in args:
            try:
                entity_ids = set(cv.entity_ids(args["entity_id"]))
            except probatio.Invalid as err:
                return error(f"Not a valid entity ID: {err}")

        limit: int = args["limit"]
        heard: list[dict[str, Any]] = []
        more = 0

        @callback
        def _async_heard(event: Event[Mapping[str, Any]]) -> None:
            """Keep an event, up to the limit; after that, count it."""
            nonlocal more
            if entity_ids is not None and not entity_ids & _entity_ids(event):
                return

            # Made compact right away: two full states are not something to
            # hold on to for a minute, and what is only counted costs nothing.
            if len(heard) < limit:
                heard.append(_heard(event))
            else:
                more += 1

        stop: list[CALLBACK_TYPE] = []
        try:
            stop.extend(
                hass.bus.async_listen(event_type, _async_heard)
                for event_type in event_types
            )
            await asyncio.sleep(args["seconds"])
        finally:
            for stop_one in stop:
                stop_one()

        return ToolResult(data=_answer(heard, more, args["seconds"]))


def _answer(heard: list[dict[str, Any]], more: int, seconds: float) -> dict[str, Any]:
    """Return what was heard, and a note saying what that means."""
    if not heard:
        note = (
            f"Nothing fired in {seconds:g} seconds. That only says nothing "
            "did in this window: the person may not have done it yet, or it "
            "sends another event type."
        )
    elif more:
        note = (
            f"Only the first {len(heard)} events are here; {more} more fired "
            "after them. Ask for fewer event types, or an entity_id, to see "
            "the ones that matter."
        )
    else:
        note = f"{len(heard)} events fired in {seconds:g} seconds, oldest first."

    return {
        "seconds": seconds,
        "count": len(heard) + more,
        "events": heard,
        "more": more,
        "note": note,
    }
