"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    CONF_ENTITIES,
    ENTITY_MATCH_ALL,
    EVENT_STATE_CHANGED,
    STATE_UNAVAILABLE,
)
from homeassistant.core import callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.entity import entity_sources
from homeassistant.helpers.group import get_group_entities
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
    DOMAIN,
    RULE_ABOVE,
    RULE_STATE,
    RULE_UNAVAILABLE,
)

# The group integration: old style groups, and the light, cover, switch and
# other groups of the group helper. Hue's own groups do the same.
_GROUP_INTEGRATION = "group"
_HUE_GROUP = "is_hue_group"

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


def group_members(
    hass: HomeAssistant, entity_id: str, state: State | None
) -> list[str] | None:
    """Return the members of an entity that is a group, or None.

    What is set up comes first: core's own list of groups, and the settings
    of a group helper. Not every group is on that list yet, so an entity of
    the group integration, or a Hue group, that lists members in `entity_id`
    is one too. Other entities put a list there as well, the min/max sensor
    its inputs, and those are no group: they count as themselves.
    """
    if (members := set_up_members(hass, entity_id)) is not None:
        return members

    source = entity_sources(hass).get(entity_id)
    of_group_integration = entity_id.startswith(f"{_GROUP_INTEGRATION}.") or (
        source is not None and source["domain"] == _GROUP_INTEGRATION
    )
    attributes = state.attributes if state is not None else {}
    if not of_group_integration and attributes.get(_HUE_GROUP) is not True:
        return None

    members = attributes.get(ATTR_ENTITY_ID)
    if isinstance(members, list | tuple | set | frozenset):
        return [member for member in members if isinstance(member, str)]

    # Of the group integration, but nothing to say who is in it: an
    # unavailable group from YAML. Still a group, never counted itself.
    return [] if of_group_integration else None


def set_up_members(hass: HomeAssistant, entity_id: str) -> list[str] | None:
    """Return the members a group was set up with, available or not, or None.

    From core's own list of groups, or from the settings of a group helper
    made in the UI. None when neither knows the entity.
    """
    if (entity := get_group_entities(hass).get(entity_id)) is not None:
        return list(entity.group.member_entity_ids)

    registry = er.async_get(hass)
    if (
        not (registry_entry := registry.async_get(entity_id))
        or registry_entry.platform != _GROUP_INTEGRATION
        or not registry_entry.config_entry_id
        or not (
            config_entry := hass.config_entries.async_get_entry(
                registry_entry.config_entry_id
            )
        )
        or CONF_ENTITIES not in config_entry.options
    ):
        return None

    try:
        return er.async_validate_entity_ids(
            registry, config_entry.options[CONF_ENTITIES]
        )
    except vol.Invalid:
        return []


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
        self._entity_registry = er.async_get(hass)

        options = entry.options
        self._target = TargetSelection(options.get(CONF_TARGET) or {})
        self._domains = set(options.get(CONF_DOMAINS) or ())
        self._device_classes = set(options.get(CONF_DEVICE_CLASSES) or ())
        self._rule: str = options[CONF_RULE]
        self._states = set(options.get(CONF_STATES) or ())
        self._number: float | None = options.get(CONF_NUMBER)

        # Picked by hand, and the members of the groups in the selection.
        # These count even when hidden: someone picked them on purpose.
        self._picked: set[str] = set()
        # The groups in the selection, or left out of it, with the members
        # the selection was resolved with. When those change, so does the
        # selection.
        self._groups: dict[str, frozenset[str]] = {}
        # The members each group had when last seen available. An unavailable
        # group shows none, and still stands for the same members.
        self._last_members: dict[str, list[str]] = {}
        # Every entity that can count. None when the whole home is the
        # selection: no target and only domains, or `entity_id: all`.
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
        if entity_id in self._groups or entity_id in self._excluded:
            return True

        if self._candidates is None:
            return not self._domains or entity_id.partition(".")[0] in self._domains
        return entity_id in self._candidates

    @callback
    def _async_state_changed(self, event: Event[EventStateChangedData]) -> None:
        """Look at the one entity that changed."""
        if not self.counting:
            return

        entity_id = event.data["entity_id"]
        new_state = event.data["new_state"]

        if self._async_changes_selection(entity_id, event):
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
    def _async_changes_selection(
        self, entity_id: str, event: Event[EventStateChangedData]
    ) -> bool:
        """Return if a state change changes the selection, not just the count.

        A group stands for its members. When those change, so does the
        selection. So it does when an entity turns out to be a group only
        now: a group helper that reloaded, a Hue group that was unavailable
        at the start.
        """
        members = self._async_group_members(entity_id, event.data["new_state"])
        if entity_id in self._groups:
            return frozenset(members or ()) != self._groups[entity_id]

        if members is None:
            return False

        # A group the selection leaves out stays out, it does not get looked
        # at again on every change.
        return entity_id in self._excluded or not self._async_left_out_by_registry(
            entity_id
        )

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
        excluded = async_extract_excluded_entity_ids(
            self._hass, self._target, expand_group=False
        )
        self._excluded = self._async_with_group_members(excluded)

        whole_home = (
            not self._target.has_any_target
            or ENTITY_MATCH_ALL in self._target.entity_ids
        )
        if whole_home:
            self._picked = self._target.entity_ids - {ENTITY_MATCH_ALL}
            found = {
                state.entity_id
                for state in self._hass.states.async_all(self._domains or None)
                if not self._async_left_out_by_registry(state.entity_id)
            }
        else:
            selected = async_extract_referenced_entity_ids(
                self._hass, self._target, expand_group=False
            )
            self._picked = selected.referenced
            found = selected.indirectly_referenced

        # A group stands for its members, picked by hand or found through an
        # area, label or domain. Its members count in its place, even when
        # hidden: a group helper that hides its members still means them.
        found_groups = {
            entity_id
            for entity_id in found
            if self._async_group_members(entity_id) is not None
        }
        self._picked = self._async_with_group_members(self._picked | found_groups)
        self._candidates = None if whole_home else self._picked | found

        self._groups = {
            entity_id: frozenset(members)
            for entity_id in self._picked | self._excluded
            if (members := self._async_group_members(entity_id)) is not None
        }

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
            to_visit.extend(self._async_group_members(entity_id) or ())
        return found

    @callback
    def _async_group_members(
        self, entity_id: str, state: State | None = None
    ) -> list[str] | None:
        """Return the members of a group.

        An unavailable group shows no members. What it was set up with still
        says, edits included. Only when nothing does, like for a Hue group,
        the members it last showed stand in.
        """
        if state is None:
            state = self._hass.states.get(entity_id)

        if (
            state is not None
            and state.state == STATE_UNAVAILABLE
            and set_up_members(self._hass, entity_id) is None
            and entity_id in self._last_members
        ):
            return self._last_members[entity_id]

        members = group_members(self._hass, entity_id, state)

        if members is None:
            self._last_members.pop(entity_id, None)
        else:
            self._last_members[entity_id] = members
        return members

    @callback
    def _async_recount(
        self, context: Context | None, *, notify_always: bool = False
    ) -> None:
        """Count the whole selection again."""
        if self._candidates is None:
            states: Iterable[State | None] = self._hass.states.async_all(
                self._domains or None
            )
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
        if self._async_group_members(entity_id, state) is not None:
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

        # A count never counts a count, itself or another. Two of them
        # counting each other would chase each other's tail forever.
        if registry_entry.platform == DOMAIN:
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
