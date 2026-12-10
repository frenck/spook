"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant import auth as ha_auth, const as ha_const
from homeassistant.components.homeassistant import DOMAIN
from homeassistant.const import MATCH_ALL, MAX_LENGTH_EVENT_EVENT_TYPE
from homeassistant.core import Context
from homeassistant.helpers import (
    area_registry as ar,
    category_registry as cr,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    issue_registry as ir,
    label_registry as lr,
)
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

# Home Assistant's own events: what it fires when it starts and stops, when
# an action is called or registered, a state changes, its configuration or
# a registry changes. Parts of Home Assistant act on those, and take them
# at their word: a fake homeassistant_stop has integrations close their
# connections, a fake entity_registry_updated has them look for an entity
# that did not change, a fake state_changed puts a state in the history
# that no entity had, a fake user_removed has the mobile app and person
# integrations let go of a user that is still there. Taken from the
# constants Home Assistant keeps for them, so one it adds is refused too.
_HOME_ASSISTANTS_OWN: Final = frozenset(
    str(value)
    for module in (ha_const, ha_auth)
    for name, value in vars(module).items()
    if name.startswith("EVENT_")
) | {
    str(event_type)
    for event_type in (
        ar.EVENT_AREA_REGISTRY_UPDATED,
        cr.EVENT_CATEGORY_REGISTRY_UPDATED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
        fr.EVENT_FLOOR_REGISTRY_UPDATED,
        ir.EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED,
        lr.EVENT_LABEL_REGISTRY_UPDATED,
    )
}

# What an automation or script that ran fires. The logbook writes them down
# as a run, so a fake one is a run that never happened.
_RUNS: Final = frozenset({"automation_triggered", "script_started"})


def _refusal(event_type: str) -> ToolResult | None:
    """Return why an event type is not fired, None when it can be."""
    if not event_type or len(event_type) > MAX_LENGTH_EVENT_EVENT_TYPE:
        return error(
            "An event type is a name of at most "
            f"{MAX_LENGTH_EVENT_EVENT_TYPE} characters, like my_doorbell_pressed. "
            "Nothing was fired."
        )

    if event_type == MATCH_ALL:
        return error(
            "* is not an event type: it is how a listener hears every event. "
            "Name the event type to fire. Nothing was fired."
        )

    if event_type in _HOME_ASSISTANTS_OWN or event_type in _RUNS:
        return error(
            f"{event_type} is one of Home Assistant's own events. Parts of "
            "Home Assistant act on it as if it really happened, like closing "
            "connections, reading a registry again or writing a run in the "
            "logbook, so Spook does not fire it. To change a state, call the "
            "action that changes it; to test an automation's trigger, use "
            "spook__test_trigger. Nothing was fired."
        )

    return None


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Fire an event on Home Assistant's event bus."""

    domain = DOMAIN
    name = "spook__fire_event"
    group = ToolGroup.AUTOMATIONS
    icon = "spook:automation-event"
    title = "Fire an event"
    description = (
        "Fire an event on Home Assistant's event bus, with the event type and "
        "the data given, like Settings > Tools > Events does. Use it when "
        "someone wants to fire, send or simulate an event, test an "
        "automation with an event trigger, or nudge something that listens "
        "for a custom event. To see what fires when something happens, use "
        "spook__event_listen instead. Returns the event type, its data, the "
        "context it was fired with, and how many listeners Home Assistant "
        "has for that event type: none means no automation or integration "
        "listens for it, only those that hear every event, like the "
        "recorder. Refuses Home Assistant's own events, like state_changed, "
        "call_service, homeassistant_start or stop, component_loaded, "
        "core_config_updated, service_registered, themes_updated, the "
        "registry updates, user_added, user_updated, user_removed, "
        "automation_triggered and script_started: Home "
        "Assistant acts on those as if they really happened. Fired as the "
        "person, so it shows in the logbook as theirs. Each call fires "
        "again: firing twice is two events."
    )
    # An event is out once fired, and whatever listens for it has acted.
    # Nothing is lost by it, though.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=False, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "event_type",
                description=(
                    "The event type to fire, like 'my_doorbell_pressed' or 'zha_event'."
                ),
            ): str,
            probatio.Optional(
                "event_data",
                description=(
                    "The data the event carries, like {'button': 'up'}. "
                    "Left out, it carries none."
                ),
            ): dict,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Fire the event, unless it is one of Home Assistant's own."""
        event_type: str = args["event_type"].strip()
        if (refusal := _refusal(event_type)) is not None:
            return refusal

        event_data: dict[str, Any] = args.get("event_data") or {}

        # Fired as the person who asked, the way Settings > Tools does, so
        # the logbook and a trigger's context say who it was.
        user_id = llm_context.context.user_id if llm_context.context else None
        context = Context(
            user_id=user_id,
            parent_id=llm_context.context.id if llm_context.context else None,
        )

        # Counted before firing: a listener that is there only once may be
        # gone after it heard this one.
        listeners = hass.bus.async_listeners().get(event_type, 0)
        hass.bus.async_fire(event_type, event_data, context=context)

        if listeners:
            note = (
                f"Fired. {listeners} listeners in Home Assistant listen for "
                f"{event_type}, like automations with an event trigger on it."
            )
        else:
            note = (
                f"Fired, but nothing in Home Assistant listens for {event_type} "
                "right now, only what hears every event, like the recorder. "
                "Check the event type of the trigger it is meant for."
            )

        return ToolResult(
            data={
                "action": "fired",
                "event_type": event_type,
                "event_data": event_data,
                "context": {"id": context.id, "user_id": context.user_id},
                "listeners": listeners,
                "note": note,
            }
        )
