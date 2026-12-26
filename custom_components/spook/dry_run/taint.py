"""Spook - Your homie. What a dry run no longer knows after a step acts.

A call that would change an entity leaves the walk with the state of that
entity as it is now, not as it would be after the call. A later step that
reads it would be judged on the wrong state. So the entity is tainted, and
a step that reads a tainted entity is unknown instead of wrong.

A call that is `already` changes nothing, and taints nothing. That is where
an idempotent automation pays off: the rest of its walk stays known.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Final

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import split_entity_id
from homeassistant.helpers import entity_registry as er

from .assume import house
from .why import why

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import HomeAssistant, State

    from .why import Why

# How far a change reaches, Frenck's call (2026-12-04): the entities a call
# changes, the other entities of their devices, and the groups they are in
# or hold. That can miss a side effect through another automation, or
# physics, like a switch that powers a sensor; the real run races the same
# way, as Home Assistant does not wait for a device to report. True taints
# the whole house after the first change instead: never wrong, rarely known.
TAINT_THE_WHOLE_HOUSE: Final = False


@dataclass(slots=True)
class Taint:
    """What the walk no longer knows the state of, and why."""

    #: Each entity, with why, like "which action/0 changes".
    entities: dict[str, Why] = field(default_factory=dict)
    #: Why nothing is known anymore, like "action/3 runs shell_command.x",
    #: once a step acted beyond what Spook can bound.
    everything: Why | None = None
    #: The first of those reasons that is about a step that acts, like
    #: calling shell_command.x. Not about one that only waits: whoever does
    #: not wait along still knows the house.
    acted: Why | None = None
    #: Why the clock is not now anymore, like "action/2 waits", once a
    #: step waited: a later read of the time reads a later time.
    time: Why | None = None
    #: The groups each entity is in. The walk sees one moment of the house,
    #: so going over all of it once is enough.
    groups: dict[str, set[str]] | None = None

    def add(self, hass: HomeAssistant, entity_ids: Iterable[str], because: Why) -> None:
        """Taint what these entities reach, for this reason."""
        entity_ids = set(entity_ids)
        if not entity_ids:
            return

        if TAINT_THE_WHOLE_HOUSE:
            self.add_everything(because)
            return

        if self.groups is None:
            self.groups = _groups(hass)
        for entity_id in sorted(_reach(hass, entity_ids, self.groups)):
            self.entities.setdefault(entity_id, because)

    def add_everything(self, because: Why, *, acts: bool = True) -> None:
        """Taint every state, after a step whose effect Spook cannot bound.

        One that `acts` changes the house. After any other, it is only that
        time went by, or that something else may have acted meanwhile.
        """
        if self.everything is None:
            self.everything = because
        if acts and self.acted is None:
            self.acted = because

    def beside(self) -> Taint:
        """Return what a script that starts now does not know, to go on with."""
        return replace(self, entities=dict(self.entities), acted=None)

    def add_from(self, beside: Taint) -> None:
        """Take over what a script did that runs beside this.

        How long it waits says nothing here: nobody waits for it.
        """
        for entity_id, because in beside.entities.items():
            self.entities.setdefault(entity_id, because)
        if beside.acted is not None:
            self.add_everything(beside.acted)

    def add_time(self, because: Why) -> None:
        """Note that the clock moved on, after a step that waits."""
        if self.time is None:
            self.time = because

    def read_time(self) -> Why | None:
        """Return why reading the clock is not known anymore, or None if it is."""
        if self.time is None:
            return None
        return why("reads_clock", because=self.time)

    def read(
        self,
        entity_ids: Iterable[str] = (),
        domains: Iterable[str] = (),
        *,
        all_states: bool = False,
    ) -> Why | None:
        """Return why reading these is not known anymore, or None if it is."""
        entity_ids = set(entity_ids)
        domains = set(domains)
        if not entity_ids and not domains and not all_states:
            return None

        if self.everything is not None:
            return why("reads_house", because=self.everything)

        for entity_id in sorted(entity_ids):
            if entity_id in self.entities:
                return self._reads(entity_id)

        # This goes over everything that changed, and a call to many entities
        # asks about each of them. So only when a domain is what it is about.
        if domains:
            tainted_domains = {
                split_entity_id(entity_id)[0]: entity_id for entity_id in self.entities
            }
            for domain in sorted(domains):
                if (entity_id := tainted_domains.get(domain)) is not None:
                    return self._reads(entity_id)

        if all_states and self.entities:
            return self._reads(min(self.entities))
        return None

    def _reads(self, entity_id: str) -> Why:
        """Return why reading this entity is not known."""
        return why(
            "reads_changed", entity_id=entity_id, because=self.entities[entity_id]
        )


def members(state: State | None) -> list[str]:
    """Return the entities a group, or anything listing them, holds."""
    if state is None:
        return []
    held = state.attributes.get(ATTR_ENTITY_ID)
    if isinstance(held, str):
        return [held]
    if isinstance(held, (list, tuple)):
        return [member for member in held if isinstance(member, str)]
    return []


def _device_siblings(entity_registry: er.EntityRegistry, entity_id: str) -> list[str]:
    """Return the entities of the device this entity is on, itself included."""
    entry = entity_registry.async_get(entity_id)
    if entry is None or entry.device_id is None:
        return []
    return [
        device_entry.entity_id
        for device_entry in er.async_entries_for_device(
            entity_registry, entry.device_id, include_disabled_entities=True
        )
    ]


def _groups(hass: HomeAssistant) -> dict[str, set[str]]:
    """Return the groups that hold each entity, as the dry run sees them."""
    groups: dict[str, set[str]] = {}
    for state in house(hass).async_all():
        for member in members(state):
            groups.setdefault(member, set()).add(state.entity_id)
    return groups


def _reach(
    hass: HomeAssistant, entity_ids: set[str], groups: dict[str, set[str]]
) -> set[str]:
    """Return what a change of these entities reaches, by the rule above.

    A group is anything that lists entities in its `entity_id` attribute,
    an old-style group or a group helper alike. That takes a scene along
    too, which only taints a little more than needed.
    """
    entity_registry = er.async_get(hass)
    states = house(hass)
    reached = set(entity_ids)

    # Their devices' other entities, and what the groups among them hold,
    # all the way down. Together: a lamp in a light group changes with the
    # group, and so does the power sensor on that lamp's device.
    _close(
        reached,
        lambda entity_id: [
            *members(states.get(entity_id)),
            *_device_siblings(entity_registry, entity_id),
        ],
    )

    # And the groups they are in change along, all the way up. Not the other
    # members of those groups: they stay as they are.
    _close(reached, lambda entity_id: groups.get(entity_id, ()))

    return reached


def _close(reached: set[str], neighbours: Callable[[str], Iterable[str]]) -> None:
    """Add to `reached` whatever its entities lead to, until nothing is new."""
    pending = sorted(reached)
    while pending:
        for other in neighbours(pending.pop()):
            if other not in reached:
                reached.add(other)
                pending.append(other)
