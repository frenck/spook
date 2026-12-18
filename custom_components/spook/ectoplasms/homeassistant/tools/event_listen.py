"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from functools import partial
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.components.diagnostics import REDACTED
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.components.text import (
    DOMAIN as TEXT_DOMAIN,
    TextMode,
    TextService,
    TextServiceArgument,
)
from homeassistant.const import (
    ATTR_AREA_ID,
    ATTR_DEVICE_ID,
    ATTR_DOMAIN,
    ATTR_ENTITY_ID,
    ATTR_FLOOR_ID,
    ATTR_LABEL_ID,
    ATTR_MODE,
    ATTR_SERVICE,
    ATTR_SERVICE_DATA,
    ENTITY_MATCH_ALL,
    EVENT_CALL_SERVICE,
    EVENT_STATE_CHANGED,
    EVENT_STATE_REPORTED,
    MATCH_ALL,
    MAX_LENGTH_EVENT_EVENT_TYPE,
)
from homeassistant.core import Event, State, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.llm import ToolResult
from homeassistant.util import dt as dt_util

from ....llm_tools.base import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    READ_ONLY,
    AbstractSpookTool,
    ToolGroup,
    error,
)
from ....llm_tools.listening import (
    DEFAULT_SECONDS,
    MAX_SECONDS,
    SECONDS_ARGUMENT,
    compact,
)

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Enough for what one thing in the house sets off: the button press, the
# automation it triggers, the actions that runs, the states they change.
MAX_EVENT_TYPES: Final = 20

# A text helper or a text entity in password mode holds the password as its
# state, and is set by a call that carries it as `value`. Both say so with
# the same mode attribute, and the same word in it.
_TEXT_DOMAINS: Final = frozenset({"input_text", TEXT_DOMAIN})

# Targets that reach entities without naming them. Home Assistant puts the
# target of a call in its data, so they show up there.
_INDIRECT_TARGETS: Final = (ATTR_AREA_ID, ATTR_DEVICE_ID, ATTR_FLOOR_ID, ATTR_LABEL_ID)


def _is_password(state: State | None) -> bool:
    """Return whether a state is that of a text in password mode."""
    return state is not None and state.attributes.get(ATTR_MODE) == TextMode.PASSWORD


def _state_value(state: State | None) -> str | None:
    """Return the value of a state, unless it is a password."""
    if state is None:
        return None
    if _is_password(state):
        return REDACTED
    return state.state


def _entity_ids_in(entity_ids: Any) -> set[str]:
    """Return the entity IDs in a value that names one, or a list of them."""
    if isinstance(entity_ids, str):
        return {entity_ids}
    if isinstance(entity_ids, list | tuple):
        return {entity_id for entity_id in entity_ids if isinstance(entity_id, str)}
    return set()


def _entity_ids(event_type: str, data: Mapping[str, Any]) -> set[str]:
    """Return the entities an event is about, as far as its data says.

    Most events name one under `entity_id`, some a list. An action call
    names them in the data it was called with, where they are just as much
    what the call is about.
    """
    named: list[Any] = [data.get(ATTR_ENTITY_ID)]
    if event_type == EVENT_CALL_SERVICE and isinstance(
        service_data := data.get(ATTR_SERVICE_DATA), dict
    ):
        named.append(service_data.get(ATTR_ENTITY_ID))

    found: set[str] = set()
    for entity_ids in named:
        found |= _entity_ids_in(entity_ids)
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

    # A password that is set, or changes its mode either way, stays hidden
    # on both sides: the side in text mode is the same text.
    if _is_password(old) or _is_password(new):
        return {
            "entity_id": data.get(ATTR_ENTITY_ID),
            "old_state": None if old is None else REDACTED,
            "new_state": None if new is None else REDACTED,
            "changed_attributes": changed,
        }

    return {
        "entity_id": data.get(ATTR_ENTITY_ID),
        "old_state": _state_value(old),
        "new_state": _state_value(new),
        "changed_attributes": changed,
    }


def _state_report(data: Mapping[str, Any]) -> dict[str, Any]:
    """Return a state report: an entity that said the same state again."""
    return {
        "entity_id": data.get(ATTR_ENTITY_ID),
        "state": _state_value(data.get("new_state")),
        "old_last_reported": data.get("old_last_reported"),
    }


def _action_call(hass: HomeAssistant, data: Mapping[str, Any]) -> Mapping[str, Any]:
    """Return an action call, without the password a text is set to.

    The value stays only when the call names every entity it reaches by ID,
    and each of those is a text that exists and is not a password. An area,
    a device, a floor, a label or `all` could reach a password too, and an
    entity that does not exist cannot be looked at.
    """
    service_data = data.get(ATTR_SERVICE_DATA)
    if (
        data.get(ATTR_DOMAIN) not in _TEXT_DOMAINS
        or data.get(ATTR_SERVICE) != TextService.SET_VALUE
        or not isinstance(service_data, dict)
        or TextServiceArgument.VALUE not in service_data
    ):
        return data

    entity_ids = _entity_ids_in(service_data.get(ATTR_ENTITY_ID))
    states = [hass.states.get(entity_id) for entity_id in entity_ids]
    if (
        entity_ids
        and ENTITY_MATCH_ALL not in entity_ids
        and not any(service_data.get(target) for target in _INDIRECT_TARGETS)
        and all(state is not None and not _is_password(state) for state in states)
    ):
        return data

    return {
        **data,
        ATTR_SERVICE_DATA: {**service_data, TextServiceArgument.VALUE: REDACTED},
    }


def _heard(hass: HomeAssistant, event: Event[Mapping[str, Any]]) -> dict[str, Any]:
    """Return an event compact: when, what, where from, who, and its data."""
    context = {
        "id": event.context.id,
        "user_id": event.context.user_id,
        "parent_id": event.context.parent_id,
    }
    data: Mapping[str, Any]
    if event.event_type == EVENT_STATE_CHANGED:
        data = _state_change(event.data)
    elif event.event_type == EVENT_STATE_REPORTED:
        data = _state_report(event.data)
    elif event.event_type == EVENT_CALL_SERVICE:
        data = _action_call(hass, event.data)
    else:
        data = event.data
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
    group = ToolGroup.AUTOMATIONS
    icon = "mdi:ear-hearing"
    title = "Listen for events"
    description = (
        "Listen on Home Assistant's event bus for a few seconds, and return "
        "the events of the types asked for that fired meanwhile. Use it when "
        "someone wants to see what really happens when something is done: "
        "which event a button or remote sends (zha_event, "
        "zwave_js_value_notification, deconz_event, a custom event), which "
        "actions an automation calls (call_service), which states change and "
        "in what order, or to debug or watch the event bus. For MQTT "
        "messages, use spook__mqtt_listen instead. Each event comes with "
        "when, the event type, its origin, the context (user_id, parent_id) "
        "and its data. A state_changed event comes as the entity, its old and "
        "new state and only the attributes that changed. The call blocks for the "
        f"whole window, at most {MAX_SECONDS} seconds: tell the person "
        "before calling, so they press the button or open the door while it "
        "listens. Name the event types: listening for every event at once "
        "is refused, and state_reported needs an entity_id. Long values are "
        "cut, and what looks like a secret, a password, a lock code or the "
        "text of a helper in password mode, is redacted. Changes nothing. "
        "Nothing heard only says nothing fired in that window."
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

        # Home Assistant only lets a listener hear state reports with a
        # filter: they come every time anything says its state again, which
        # in a house is all the time.
        if EVENT_STATE_REPORTED in event_types and entity_ids is None:
            return error(
                "state_reported needs an entity_id: it fires every time an "
                "entity reports a state that did not change, and Home "
                "Assistant only lets a listener hear it for the entities it "
                "names. Name the entities, or listen for state_changed."
            )

        limit: int = args["limit"]
        heard: list[dict[str, Any]] = []
        more = 0

        @callback
        def _async_about_entities(event_type: str, data: Mapping[str, Any]) -> bool:
            """Return whether an event is about the entities asked for.

            Asked by the event bus before the event is made, with its data
            only, so the event type comes along from here.
            """
            return entity_ids is not None and bool(
                entity_ids & _entity_ids(event_type, data)
            )

        @callback
        def _async_heard(event: Event[Mapping[str, Any]]) -> None:
            """Keep an event, up to the limit; after that, count it."""
            nonlocal more

            # Made compact right away: two full states are not something to
            # hold on to for a minute, and what is only counted costs nothing.
            if len(heard) < limit:
                heard.append(_heard(hass, event))
            else:
                more += 1

        stop: list[CALLBACK_TYPE] = []
        try:
            stop.extend(
                hass.bus.async_listen(
                    event_type,
                    _async_heard,
                    event_filter=None
                    if entity_ids is None
                    else partial(_async_about_entities, event_type),
                )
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
