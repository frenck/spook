"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    EVENT_STATE_CHANGED,
    STATE_UNAVAILABLE,
)
from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_excluded_entity_ids,
    async_extract_referenced_entity_ids,
)

from .const import (
    CONF_DEVICE_CLASSES,
    CONF_DOMAINS,
    CONF_NUMBER,
    CONF_RULE,
    CONF_STATES,
    CONF_TARGET,
    RULE_ABOVE,
    RULE_STATE,
    RULE_UNAVAILABLE,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import (
        CALLBACK_TYPE,
        Context,
        Event,
        EventStateChangedData,
        HomeAssistant,
        State,
    )


def group_members(state: State | None) -> list[str] | None:
    """Return the members of an entity that is a group, or None.

    A group is anything that lists its members in `entity_id`: an old style
    group, and the light, cover, switch and other groups of the group helper.
    """
    if state is None:
        return None

    members = state.attributes.get(ATTR_ENTITY_ID)
    if not isinstance(members, list | tuple):
        return None

    return [member for member in members if isinstance(member, str)]


class Counter:  # pylint: disable=too-many-instance-attributes
    """Keeps count of the entities in a selection that match a rule.

    Cheap on a big home. One listener, filtered on the selection, so a state
    change elsewhere costs a set lookup. A state change in the selection
    looks at that one entity. Only a registry change, an entity getting a
    label or moving to another area, resolves and counts the selection again.
    """

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Initialize the counter."""
        self._hass = hass
        self._entry_id = entry.entry_id
        self._entity_registry = er.async_get(hass)

        options = entry.options
        self._target = TargetSelection(options.get(CONF_TARGET) or {})
        self._domains = set(options.get(CONF_DOMAINS) or ())
        self._device_classes = set(options.get(CONF_DEVICE_CLASSES) or ())
        self._rule: str = options[CONF_RULE]
        self._states = set(options.get(CONF_STATES) or ())
        self._number: float | None = options.get(CONF_NUMBER)

        # Picked by hand, with the members of the groups among them. These
        # count even when hidden: someone picked them on purpose.
        self._picked: set[str] = set()
        # Every entity that can count. None when there is no target and the
        # domains are the whole selection.
        self._candidates: set[str] | None = None
        # Left out on purpose, with "Exclude target". Kept apart, so it holds
        # for the members of a group picked by hand, and for a domain alone.
        self._excluded: set[str] = set()

        self._listeners: list[Callable[[Context | None], None]] = []

        self.counting = False
        self.members: set[str] = set()

    @callback
    def async_start(self) -> CALLBACK_TYPE:
        """Start counting, once Home Assistant has started."""
        unsubscribers = [
            self._hass.bus.async_listen(
                EVENT_STATE_CHANGED,
                self._async_state_changed,
                event_filter=self._async_in_selection,
            ),
            *(
                self._hass.bus.async_listen(event_type, self._async_registry_changed)
                for event_type in (
                    er.EVENT_ENTITY_REGISTRY_UPDATED,
                    dr.EVENT_DEVICE_REGISTRY_UPDATED,
                    ar.EVENT_AREA_REGISTRY_UPDATED,
                )
            ),
        ]

        # While Home Assistant starts, entities trickle in one by one. Counting
        # along would show "1 light on, 2, 3" after every restart, and turn
        # "any" on as if a window was opened just now.
        @callback
        def _async_started(_: HomeAssistant) -> None:
            self.counting = True
            self._async_resolve()
            self._async_recount(None, notify_always=True)

        unsubscribers.append(async_at_started(self._hass, _async_started))

        @callback
        def _async_stop() -> None:
            for unsubscribe in unsubscribers:
                unsubscribe()

        return _async_stop

    @callback
    def async_add_listener(
        self, listener: Callable[[Context | None], None]
    ) -> CALLBACK_TYPE:
        """Call back on every change to the count or its members."""
        self._listeners.append(listener)

        @callback
        def _async_remove() -> None:
            self._listeners.remove(listener)

        return _async_remove

    @callback
    def _async_in_selection(self, event_data: EventStateChangedData) -> bool:
        """Return if a state change is about the selection at all."""
        entity_id = event_data["entity_id"]
        if self._candidates is None:
            return entity_id.partition(".")[0] in self._domains
        return entity_id in self._candidates

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Look at the one entity that changed."""
        if not self.counting:
            return

        entity_id = event.data["entity_id"]
        new_state = event.data["new_state"]

        # A group picked by hand stands for its members. When those change,
        # so does the selection.
        if entity_id in self._picked and group_members(
            event.data["old_state"]
        ) != group_members(new_state):
            self._async_resolve()
            self._async_recount(event.context)
            return

        counts = self._async_counts(entity_id, new_state)
        if counts == (entity_id in self.members):
            return

        if counts:
            self.members.add(entity_id)
        else:
            self.members.discard(entity_id)
        self._async_notify(event.context)

    @callback
    def _async_registry_changed(self, event: Event[Any]) -> None:
        """Resolve and count again: what is in the selection may have changed."""
        if not self.counting:
            return

        self._async_resolve()
        self._async_recount(event.context)

    @callback
    def _async_resolve(self) -> None:
        """Turn the target into the entities that can count.

        Through core's own target resolution, so an area, floor, label or
        device means here what it means to an action. That leaves hidden,
        config and diagnostic entities out, unless picked by hand.
        """
        self._excluded = async_extract_excluded_entity_ids(
            self._hass, self._target, expand_group=False
        )

        if not self._target.has_any_target:
            self._picked = set()
            self._candidates = None
            return

        selected = async_extract_referenced_entity_ids(
            self._hass, self._target, expand_group=False
        )
        self._picked = self._async_with_group_members(selected.referenced)
        self._candidates = self._picked | selected.indirectly_referenced

    @callback
    def _async_with_group_members(self, entity_ids: Iterable[str]) -> set[str]:
        """Return the entities, and the members of those that are groups.

        The groups stay in, though they never count themselves: their state
        changes tell when their members do.
        """
        found: set[str] = set()
        to_visit = list(entity_ids)
        while to_visit:
            entity_id = to_visit.pop()
            if entity_id in found:
                continue
            found.add(entity_id)
            to_visit.extend(group_members(self._hass.states.get(entity_id)) or ())
        return found

    @callback
    def _async_recount(
        self, context: Context | None, *, notify_always: bool = False
    ) -> None:
        """Count the whole selection again."""
        if self._candidates is None:
            states: Iterable[State | None] = self._hass.states.async_all(self._domains)
        else:
            states = map(self._hass.states.get, self._candidates)

        members = {
            state.entity_id
            for state in states
            if state is not None and self._async_counts(state.entity_id, state)
        }
        if members == self.members and not notify_always:
            return

        self.members = members
        self._async_notify(context)

    @callback
    def _async_counts(self, entity_id: str, state: State | None) -> bool:
        """Return if this entity, in this state, counts."""
        if state is None or entity_id in self._excluded:
            return False

        # A group and its members would be counted twice. The members count,
        # the group does not.
        if group_members(state) is not None:
            return False

        if self._domains and state.domain not in self._domains:
            return False

        if (
            self._device_classes
            and state.attributes.get(ATTR_DEVICE_CLASS) not in self._device_classes
        ):
            return False

        if self._async_left_out_by_registry(entity_id):
            return False

        return self._async_matches(state.state)

    @callback
    def _async_left_out_by_registry(self, entity_id: str) -> bool:
        """Return if what the registry says about this entity leaves it out."""
        if not (registry_entry := self._entity_registry.async_get(entity_id)):
            return False

        # Counting itself, the count would chase its own tail.
        if registry_entry.config_entry_id == self._entry_id:
            return True

        # Found through a domain alone, core's target resolution did not get
        # to leave these out. Same rule, applied here.
        return entity_id not in self._picked and (
            registry_entry.hidden_by is not None
            or registry_entry.entity_category is not None
        )

    @callback
    def _async_matches(self, value: str) -> bool:
        """Return if a state matches the rule."""
        if self._rule == RULE_UNAVAILABLE:
            return value == STATE_UNAVAILABLE

        if self._rule == RULE_STATE:
            return value in self._states

        # Above or below. Something that is not a number, unavailable for one,
        # is neither.
        if self._number is None:
            return False
        try:
            number = float(value)
        except ValueError:
            return False
        if self._rule == RULE_ABOVE:
            return number > self._number
        return number < self._number

    @callback
    def _async_notify(self, context: Context | None) -> None:
        """Tell the entities the count changed."""
        for listener in self._listeners:
            listener(context)
