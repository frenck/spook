"""Spook - Your homie. What a dry run no longer knows after a step acts.

A call that would change an entity leaves the walk with the state of that
entity as it is now, not as it would be after the call. A later step that
reads it would be judged on the wrong state. So the entity is tainted, and
a step that reads a tainted entity is unknown instead of wrong.

A call that is `already` changes nothing, and taints nothing. That is where
an idempotent automation pays off: the rest of its walk stays known.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Final

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import split_entity_id
from homeassistant.helpers import entity_registry as er

from .assume import glance_at

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import HomeAssistant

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
    entities: dict[str, str] = field(default_factory=dict)
    #: Why nothing is known anymore, like "action/3 runs shell_command.x",
    #: once a step acted beyond what Spook can bound.
    everything: str | None = None
    #: Why the clock is not now anymore, like "action/2 waits", once a
    #: step waited: a later read of the time reads a later time.
    time: str | None = None

    def add(self, hass: HomeAssistant, entity_ids: Iterable[str], why: str) -> None:
        """Taint what these entities reach, for this reason."""
        entity_ids = set(entity_ids)
        if not entity_ids:
            return

        if TAINT_THE_WHOLE_HOUSE:
            self.add_everything(why)
            return

        for entity_id in sorted(reach(hass, entity_ids)):
            self.entities.setdefault(entity_id, why)

    def add_everything(self, why: str) -> None:
        """Taint every state, after a step whose effect Spook cannot bound."""
        if self.everything is None:
            self.everything = why

    def add_time(self, why: str) -> None:
        """Note that the clock moved on, after a step that waits."""
        if self.time is None:
            self.time = why

    def read_time(self) -> str | None:
        """Return why reading the clock is not known anymore, or None if it is."""
        if self.time is None:
            return None
        return f"it reads the time, after {self.time}"

    def read(
        self,
        entity_ids: Iterable[str] = (),
        domains: Iterable[str] = (),
        *,
        all_states: bool = False,
    ) -> str | None:
        """Return why reading these is not known anymore, or None if it is."""
        entity_ids = set(entity_ids)
        domains = set(domains)
        if not entity_ids and not domains and not all_states:
            return None

        if self.everything is not None:
            return f"it reads the house, after {self.everything}"

        for entity_id in sorted(entity_ids):
            if entity_id in self.entities:
                return self._reads(entity_id)

        tainted_domains = {
            split_entity_id(entity_id)[0]: entity_id for entity_id in self.entities
        }
        for domain in sorted(domains):
            if (entity_id := tainted_domains.get(domain)) is not None:
                return self._reads(entity_id)

        if all_states and self.entities:
            return self._reads(min(self.entities))
        return None

    def _reads(self, entity_id: str) -> str:
        """Return why reading this entity is not known, in words."""
        return f"it reads {entity_id}, {self.entities[entity_id]}"


def _members(hass: HomeAssistant, entity_id: str) -> list[str]:
    """Return the entities a group, or anything listing them, holds.

    As the dry run assumes them, like the call that reached them did.
    """
    if (state := glance_at(hass, entity_id)) is None:
        return []
    members = state.attributes.get(ATTR_ENTITY_ID)
    if isinstance(members, str):
        return [members]
    if isinstance(members, (list, tuple)):
        return [member for member in members if isinstance(member, str)]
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


def reach(hass: HomeAssistant, entity_ids: set[str]) -> set[str]:
    """Return what a change of these entities reaches, by the rule above.

    A group is anything that lists entities in its `entity_id` attribute,
    an old-style group or a group helper alike. That takes a scene along
    too, which only taints a little more than needed.
    """
    entity_registry = er.async_get(hass)
    reached = set(entity_ids)

    # Their devices' other entities, and what the groups among them hold,
    # all the way down. Together: a lamp in a light group changes with the
    # group, and so does the power sensor on that lamp's device.
    _close(
        reached,
        lambda entity_id: [
            *_members(hass, entity_id),
            *_device_siblings(entity_registry, entity_id),
        ],
    )

    # And the groups they are in change along, all the way up. Not the other
    # members of those groups: they stay as they are.
    holding: dict[str, set[str]] = {}
    for state in hass.states.async_all():
        for member in _members(hass, state.entity_id):
            holding.setdefault(member, set()).add(state.entity_id)
    _close(reached, lambda entity_id: holding.get(entity_id, ()))

    return reached


def _close(reached: set[str], neighbours: Callable[[str], Iterable[str]]) -> None:
    """Add to `reached` whatever its entities lead to, until nothing is new."""
    pending = sorted(reached)
    while pending:
        for other in neighbours(pending.pop()):
            if other not in reached:
                reached.add(other)
                pending.append(other)
