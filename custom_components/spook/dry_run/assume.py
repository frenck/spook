"""Spook - Your homie. States a dry run pretends, so nobody has to set them.

"What would this do if the leak sensor were wet?" Without this, the only
way to find out is to make the sensor wet, or set its state by hand, and
that is the house acting. With it, the dry run reads the state asked for
instead of the one Home Assistant has, everywhere it reads that entity: in
conditions, in templates, in what a call reaches and in each verdict.

Spook's own reads ask `state_of`. Home Assistant's condition checkers and
templates read `hass.states` themselves, and have no seam to hand them
other states. So while one of them runs, `pretending` puts a stand-in in
its place, and puts the real one back right after. That is safe because:

- It only happens around code that does not await. The event loop runs
  nothing else in between, so no other part of Home Assistant meets the
  stand-in there.
- The stand-in only pretends inside the dry run's own context. Any other
  thread that reads it in that moment gets the real states.
- It pretends on reads only. Everything else goes straight to the real
  state machine, and the dry run calls nothing that writes.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from homeassistant.core import State, valid_entity_id
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.core import HomeAssistant, StateMachine

# The states the dry run pretends, while it runs.
_ASSUMED: ContextVar[Assumed | None] = ContextVar("spook_dry_run_assumed", default=None)

# What a state given as {state, attributes} may hold.
_KEYS = frozenset({"state", "attributes"})


class NotAssumable(Exception):  # noqa: N818 - it says what happened
    """What was asked to assume cannot be, and why, in words."""


@dataclass(slots=True)
class Assumed:
    """The states pretended in one dry run, and which of them it read."""

    hass: HomeAssistant
    #: The pretended state of each entity, by entity ID.
    states: dict[str, State] = field(default_factory=dict)
    #: Entities asked for that Home Assistant has no state of.
    not_found: list[str] = field(default_factory=list)
    #: The entities whose pretended state the walk read.
    read: set[str] = field(default_factory=set)

    def get(self, entity_id: str) -> State | None:
        """Return the pretended state of this entity, and note it was read."""
        state = self.states.get(entity_id) or self.states.get(entity_id.lower())
        if state is not None:
            self.read.add(state.entity_id)
        return state

    def swap(self, state: State) -> State:
        """Return the pretended state in place of this one, if there is one."""
        return self.get(state.entity_id) or state

    def report(self) -> dict[str, Any]:
        """Return which assumptions the walk read, which not, and which not used."""
        report: dict[str, Any] = {
            "read": sorted(self.read),
            "not_read": sorted(set(self.states) - self.read),
        }
        if self.not_found:
            report["not_found"] = sorted(self.not_found)
        return report


def assumptions(hass: HomeAssistant, asked: Mapping[str, Any]) -> Assumed:
    """Return the states to pretend, from what was asked.

    Raises `NotAssumable` when what was asked is no state.

    An entity Home Assistant has no state of is not pretended: it is listed
    as not found, and the walk reads it as missing, the way a real run
    would. Pretending it there would walk a path no real run can take, and
    judge calls on an entity no call can reach. Assuming changes a state,
    it does not add a device to the house.
    """
    assumed = Assumed(hass)
    for asked_id, value in asked.items():
        entity_id = str(asked_id).lower()
        if not valid_entity_id(entity_id):
            message = f"{asked_id} is no entity ID, like binary_sensor.kitchen_leak."
            raise NotAssumable(message)

        if (real := hass.states.get(entity_id)) is None:
            assumed.not_found.append(entity_id)
            continue
        assumed.states[entity_id] = _pretended(real, value)
    return assumed


def _pretended(real: State, asked: Any) -> State:
    """Return the state to pretend for an entity, on top of its real one.

    Given as a state, the attributes stay as they are: a leak sensor that
    is wet is still a moisture sensor. Given as {state, attributes}, the
    attributes given go over the real ones, and a state left out stays.
    """
    if isinstance(asked, Mapping):
        if unknown_keys := set(asked) - _KEYS:
            message = (
                f"Assume {real.entity_id} as a state, or as {{state, attributes}}, "
                f"not with {', '.join(sorted(map(str, unknown_keys)))}."
            )
            raise NotAssumable(message)
        attributes_given = asked.get("attributes") or {}
        if not isinstance(attributes_given, Mapping):
            message = f"The attributes to assume for {real.entity_id} are no object."
            raise NotAssumable(message)
        state = asked.get("state", real.state)
        attributes = {**real.attributes, **attributes_given}
    else:
        state = asked
        attributes = dict(real.attributes)

    # A yes or no is no state: Home Assistant writes "on" or "off".
    if isinstance(state, bool) or not isinstance(state, (str, int, float)):
        message = (
            f"Give the state to assume for {real.entity_id} the way Home "
            "Assistant writes it, like 'on' or '21.5'."
        )
        raise NotAssumable(message)

    # As a real change would stamp it: now, when something changed.
    state = str(state)
    now = dt_util.utcnow()
    state_changed = state != real.state
    return State(
        real.entity_id,
        state,
        attributes,
        last_changed=now if state_changed else real.last_changed,
        last_updated=now
        if state_changed or attributes != dict(real.attributes)
        else real.last_updated,
        context=real.context,
    )


@contextmanager
def assuming(assumed: Assumed) -> Iterator[Assumed]:
    """Pretend these states for the dry run inside, and only there."""
    token = _ASSUMED.set(assumed)
    try:
        yield assumed
    finally:
        _ASSUMED.reset(token)


def state_of(hass: HomeAssistant, entity_id: str) -> State | None:
    """Return the state the dry run reads for an entity: pretended, or real."""
    if (assumed := _ASSUMED.get()) is not None and (
        state := assumed.get(entity_id)
    ) is not None:
        return state
    return hass.states.get(entity_id)


def glance_at(hass: HomeAssistant, entity_id: str) -> State | None:
    """Return the state the dry run sees for an entity, without reading it.

    For Spook's own bookkeeping, like which groups hold an entity: that
    walks the whole house, and would mark every assumption as read.
    """
    if (assumed := _ASSUMED.get()) is not None and (
        state := assumed.states.get(entity_id)
    ) is not None:
        return state
    return hass.states.get(entity_id)


@contextmanager
def pretending() -> Iterator[None]:
    """Let Home Assistant's own code read the pretended states, inside.

    Only around code that does not await: see the top of this module.
    """
    assumed = _ASSUMED.get()
    if assumed is None or not assumed.states:
        yield
        return

    hass = assumed.hass
    if isinstance(hass.states, _StandIn):
        # Already pretending, around this.
        yield
        return

    real = hass.states
    hass.states = _StandIn(real, assumed)  # type: ignore[assignment]
    try:
        yield
    finally:
        hass.states = real


class _AllStates:
    """The backing store of all states, as the stand-in shows it.

    Home Assistant's templates walk it directly for `states` as a whole.
    """

    __slots__ = ("_assumed", "_real")

    def __init__(self, real: Any, assumed: Assumed) -> None:
        """Hold the real store, and the states to pretend."""
        self._real = real
        self._assumed = assumed

    def values(self) -> Iterator[State]:
        """Return every state, the pretended ones in place of the real ones."""
        if _ASSUMED.get() is not self._assumed:
            yield from self._real.values()
            return
        for state in self._real.values():
            yield self._assumed.swap(state)

    def __getattr__(self, name: str) -> Any:
        """Hand anything else to the real store."""
        return getattr(self._real, name)


class _StandIn:
    """The state machine, pretending some states inside the dry run only."""

    __slots__ = ("_assumed", "_real")

    def __init__(self, real: StateMachine, assumed: Assumed) -> None:
        """Hold the real state machine, and the states to pretend."""
        self._real = real
        self._assumed = assumed

    def _pretends(self) -> bool:
        """Return whether this read is the dry run's, in its own context."""
        return _ASSUMED.get() is self._assumed

    def get(self, entity_id: str) -> State | None:
        """Return the state of an entity, the pretended one in the dry run."""
        if self._pretends() and (state := self._assumed.get(entity_id)) is not None:
            return state
        return self._real.get(entity_id)

    def is_state(self, entity_id: str, state: str) -> bool:
        """Return whether an entity is in this state, as the dry run sees it."""
        found = self.get(entity_id)
        return found is not None and found.state == state

    def async_all(
        self, domain_filter: str | Iterable[str] | None = None
    ) -> list[State]:
        """Return the states of a domain, or all, the pretended ones swapped in."""
        states = self._real.async_all(domain_filter)
        if not self._pretends():
            return states
        return [self._assumed.swap(state) for state in states]

    @property
    def _states(self) -> _AllStates:
        """Return the backing store, as Home Assistant's templates walk it."""
        # pylint: disable-next=protected-access
        return _AllStates(self._real._states, self._assumed)  # noqa: SLF001

    def __getattr__(self, name: str) -> Any:
        """Hand anything else to the real state machine."""
        return getattr(self._real, name)
