"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import person
from homeassistant.components.device_tracker import DOMAIN as DEVICE_TRACKER_DOMAIN
from homeassistant.const import EVENT_COMPONENT_LOADED, EVENT_STATE_CHANGED
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES

from ....const import LOGGER
from ....references.entity_suggestions import async_describe_unknown_entities
from ....repairs import LOOK_AT_LEAST_DAILY, AbstractSpookRepair

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import Event, State
    from homeassistant.helpers.entity_component import EntityComponent


# The state attribute a person lists its device trackers in. Spelled out:
# `PersonEntityStateAttribute` is younger than the oldest Home Assistant
# Spook supports.
_DEVICE_TRACKERS = "device_trackers"


def _trackers_of(state: State | None) -> Any:
    """Return the device trackers a person's state lists, if any."""
    return None if state is None else state.attributes.get(_DEVICE_TRACKERS)


class SpookRepair(AbstractSpookRepair):
    """Spook repair finds device trackers a person points at that are gone.

    A person tracks a set of device trackers. When one is renamed or its
    integration is removed, the person keeps pointing at an entity that no
    longer exists. Device trackers can be state-only, so both the entity
    registry and the current states are checked before flagging one.
    """

    domain = person.DOMAIN
    repair = "person_unknown_device_trackers"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        er.EVENT_ENTITY_REGISTRY_UPDATED,
    }
    inspect_interval = LOOK_AT_LEAST_DAILY
    automatically_clean_up_issues = True
    excluded_by_label = "entity"
    references_kind = "entity"

    async def async_activate(self) -> None:
        """Handle activating the repair."""
        await super().async_activate()

        # A device tracker can be state-only, which is the normal case for
        # anything reporting over MQTT or the legacy known_devices.yaml. Those
        # come and go without the entity registry hearing a thing, so registry
        # events alone miss both the moment a person breaks and the moment it
        # recovers.
        #
        # Limited to device trackers, unlike the sibling repairs that watch
        # every domain. Home Assistant validates a person's `device_trackers`
        # with `cv.entities_domain(device_tracker)`, so nothing else can ever
        # end up in that list and nothing else is worth waking up for.
        @callback
        def _tracker_entity_changed(event_data: Mapping[str, Any]) -> bool:
            """Return if a device tracker state entity was added or removed."""
            entity_id = event_data.get("entity_id")
            return (
                isinstance(entity_id, str)
                and entity_id.startswith(f"{DEVICE_TRACKER_DOMAIN}.")
                and (
                    event_data.get("old_state") is None
                    or event_data.get("new_state") is None
                )
            )

        @callback
        def _async_call_inspect_debouncer(_: Event) -> None:
            """Trigger an inspection."""
            self.inspect_debouncer.async_schedule_call()

        self._event_subs.add(
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                _async_call_inspect_debouncer,
                event_filter=_tracker_entity_changed,
            ),
        )

        # A person changes in place: a `person.reload`, or an edit in the
        # UI, hands the new configuration to the entity that is already
        # there, which then writes a state listing its device trackers. That
        # state is the moment there is something new to look at. The reload
        # being called comes before anything was reloaded, and an edit in
        # the UI sends nothing else at all. A person coming or going lists
        # them where there was nothing before, or the other way around.
        @callback
        def _trackers_of_a_person_changed(event_data: Mapping[str, Any]) -> bool:
            """Return if a person now lists other device trackers."""
            entity_id = event_data.get("entity_id")
            return (
                isinstance(entity_id, str)
                and entity_id.startswith(f"{person.DOMAIN}.")
                and _trackers_of(event_data.get("old_state"))
                != _trackers_of(event_data.get("new_state"))
            )

        self._event_subs.add(
            self.hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                _async_call_inspect_debouncer,
                event_filter=_trackers_of_a_person_changed,
            ),
        )

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        component: EntityComponent[person.Person] | None
        if not (component := self.hass.data.get(DATA_INSTANCES, {}).get(self.domain)):
            return  # Person is not set up; nothing to do.

        entity_registry = er.async_get(self.hass)
        # Taken as a snapshot: describing what is missing can hand the event
        # loop a turn, and a change to the live collection during it ends the
        # inspection in a `RuntimeError`. #1558.
        for person_entity in list(component.entities):
            unknown = [
                device_tracker
                for device_tracker in person_entity.device_trackers
                if entity_registry.async_get(device_tracker) is None
                and self.hass.states.get(device_tracker) is None
            ]
            if not unknown:
                continue

            self.async_create_issue(
                issue_id=person_entity.entity_id,
                references=unknown,
                is_fixable=True,
                data={
                    "person_entity_id": person_entity.entity_id,
                    "person": person_entity.name,
                    "device_trackers": await async_describe_unknown_entities(
                        self.hass, sorted(unknown)
                    ),
                    "unknown_trackers": ",".join(sorted(unknown)),
                },
                translation_placeholders={"person": person_entity.name},
            )
            LOGGER.debug(
                "Spook found unknown device trackers for %s: %s",
                person_entity.entity_id,
                ", ".join(sorted(unknown)),
            )
