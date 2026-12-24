"""Spook - Your homie. The house and the clock as a dry run sees them.

"What would this do if the leak sensor were wet?" Without this, the only
way to find out is to make the sensor wet, or set its state by hand, and
that is the house acting. With it, the dry run reads the state asked for
instead of the one Home Assistant has, everywhere it reads that entity: in
conditions, in templates, in what a call reaches and in each verdict. The
same goes for the time: "what would this do at 23:00?"

A walk sees one moment, from its first step to its last: every state and
the clock as they were when it was asked. A sensor that changes meanwhile
does not end up in half of an answer, and two versions walked one after the
other see the same house.

Spook's own reads ask `state_of`. Home Assistant's condition checkers and
templates read `hass.states` and the clock themselves, and have no seam to
hand them others. So while one of them runs, `pretending` puts a stand-in in
their place, and puts the real ones back right after. That is safe because:

- It only happens around code that does not await. The event loop runs
  nothing else in between, so no other part of Home Assistant meets a
  stand-in there.
- The stand-ins only pretend inside the dry run's own context. Any other
  thread that reads one in that moment gets the real states, and the real
  time. That holds for ever: an integration imported by a thread right then
  can take the stand-in of the clock along, and it keeps telling the time.
- They pretend on reads only. Everything else goes straight to the real
  state machine, and the dry run calls nothing that writes.

At another time than now, two things are not known, and reading them is
refused the way every `Unknown` value is: how long something has been as it
is, and the state of what follows the clock itself, see `clock`.
"""

# What the walk asks is named after what it was asked with.
# pylint: disable=redefined-outer-name
from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import AbstractContextManager, contextmanager, nullcontext
from contextvars import ContextVar
from dataclasses import dataclass, field, replace
from inspect import currentframe
from typing import TYPE_CHECKING, Any, Final, override

from homeassistant.core import State, StateMachine, valid_entity_id
from homeassistant.util import dt as dt_util

from .clock import follows_the_clock
from .reads import Reads
from .unknown import Unknown
from .why import why

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable
    from datetime import datetime, tzinfo

    from homeassistant.core import HomeAssistant

    from .why import Why

# What the dry run pretends, while it runs.
_ASSUMED: ContextVar[Assumed | None] = ContextVar("spook_dry_run_assumed", default=None)

# What a state given as {state, attributes} may hold.
_KEYS = frozenset({"state", "attributes"})

# Where the persistent notifications are: they have no state.
_NOTIFICATIONS: Final = "persistent_notification"

# What stamps a moment on its own bookkeeping. That is no look at the clock:
# nothing in the walk depends on it.
_ONLY_STAMPS: Final = frozenset({"homeassistant.core", "homeassistant.helpers.trace"})


class NotAssumable(Exception):  # noqa: N818 - it says what happened
    """What was asked to assume cannot be, and why."""

    def __init__(self, because: Why) -> None:
        """Keep why."""
        super().__init__(because)
        self.why = because


@dataclass(slots=True)
class Assumed:  # pylint: disable=too-many-instance-attributes
    """What one dry run sees of the house, and which assumptions it read."""

    hass: HomeAssistant
    #: Every state at the moment it was asked, the pretended ones in place.
    house: StateMachine
    #: When it was asked, and the moment the walk is at: that one, or another.
    asked_at: datetime
    now: datetime
    #: The persistent notifications shown when it was asked, by their ID.
    notifications: dict[str, Any] = field(default_factory=dict)
    #: The pretended state of each entity, by entity ID.
    states: dict[str, State] = field(default_factory=dict)
    #: And what each of those really is.
    real_states: dict[str, State] = field(default_factory=dict)
    #: Entities asked for that Home Assistant has no state of.
    not_found: list[str] = field(default_factory=list)
    #: The entities whose pretended state the walk read.
    read: set[str] = field(default_factory=set)
    #: At another time: the entities whose state follows the clock, so the
    #: one of now says nothing. Not the ones somebody assumed a state for.
    follow_the_clock: frozenset[str] = frozenset()
    #: What the walk looked at, kept for the editor. An agent is not told.
    reads: Reads | None = None

    @property
    def another_time(self) -> bool:
        """Return whether the walk is at another moment than it was asked."""
        return self.now != self.asked_at

    def again(self) -> Assumed:
        """Return the same house at the same moment, for another walk."""
        return replace(self, read=set(), reads=None if self.reads is None else Reads())

    def get(self, entity_id: str) -> State | None:
        """Return the state of this entity, and note a pretended one was read."""
        state = self.house.get(entity_id)
        if state is not None and state.entity_id in self.states:
            self.read.add(state.entity_id)
        return state

    def real(self, entity_id: str) -> State | None:
        """Return what an entity really was when it was asked, pretended or not."""
        return self.real_states.get(entity_id) or self.house.get(entity_id)

    def hand_over(self, state: State) -> State:
        """Return a state the way Home Assistant's own code gets to see it."""
        if state.entity_id in self.states:
            self.read.add(state.entity_id)
        if self.reads is None and not self.another_time:
            return state
        return _Watched(
            state,
            self.reads,
            another_time=self.another_time,
            follows_the_clock=state.entity_id in self.follow_the_clock,
        )

    def report(self) -> dict[str, Any]:
        """Return which assumptions the walk read, which not, and which not used."""
        report: dict[str, Any] = {
            "read": sorted(self.read),
            "not_read": sorted(set(self.states) - self.read),
        }
        if self.not_found:
            report["not_found"] = sorted(self.not_found)
        return report


def assumptions(
    hass: HomeAssistant,
    asked: Mapping[str, Any],
    *,
    at: datetime | None = None,
    for_the_editor: bool = False,
) -> Assumed:
    """Return the house as it is now, with the states and the time asked for.

    Raises `NotAssumable` when what was asked is no state.

    An entity Home Assistant has no state of is not pretended: it is listed
    as not found, and the walk reads it as missing, the way a real run
    would. Pretending it there would walk a path no real run can take, and
    judge calls on an entity no call can reach. Assuming changes a state,
    it does not add a device to the house.
    """
    asked_at = dt_util.utcnow()
    now = asked_at if at is None else dt_util.as_utc(at)
    assumed = Assumed(
        hass,
        StateMachine(hass.bus, hass.loop),
        asked_at,
        now,
        notifications=dict(hass.data.get(_NOTIFICATIONS) or {}),
        reads=Reads() if for_the_editor else None,
    )
    for asked_id, value in asked.items():
        entity_id = str(asked_id).lower()
        if not valid_entity_id(entity_id):
            raise NotAssumable(why("not_an_entity_id", asked=str(asked_id)))

        if (real := hass.states.get(entity_id)) is None:
            assumed.not_found.append(entity_id)
            continue
        assumed.states[entity_id] = _pretended(real, value, now)
        assumed.real_states[entity_id] = real

    # A state machine of its own, that nobody else knows of and nothing is
    # announced from: the states go right into its store.
    store = assumed.house._states  # noqa: SLF001 # pylint: disable=protected-access
    for state in hass.states.async_all():
        store[state.entity_id] = assumed.states.get(state.entity_id, state)

    if assumed.another_time:
        assumed.follow_the_clock = follows_the_clock(hass) - set(assumed.states)
    return assumed


def _pretended(real: State, asked: Any, now: datetime) -> State:
    """Return the state to pretend for an entity, on top of its real one.

    Given as a state, the attributes stay as they are: a leak sensor that
    is wet is still a moisture sensor. Given as {state, attributes}, the
    attributes given go over the real ones, and a state left out stays.
    """
    if isinstance(asked, Mapping):
        if unknown_keys := set(asked) - _KEYS:
            raise NotAssumable(
                why(
                    "assume_unknown_keys",
                    entity_id=real.entity_id,
                    names=sorted(map(str, unknown_keys)),
                )
            )
        attributes_given = asked.get("attributes") or {}
        if not isinstance(attributes_given, Mapping):
            raise NotAssumable(why("assume_no_attributes", entity_id=real.entity_id))
        state = asked.get("state", real.state)
        attributes = {**real.attributes, **attributes_given}
    else:
        state = asked
        attributes = dict(real.attributes)

    # A yes or no is no state: Home Assistant writes "on" or "off".
    if isinstance(state, bool) or not isinstance(state, (str, int, float)):
        raise NotAssumable(why("assume_no_state", entity_id=real.entity_id))

    # As a real change would stamp it: now, when something changed.
    state = str(state)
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
    """See the house this way in the dry run inside, and only there."""
    token = _ASSUMED.set(assumed)
    try:
        yield assumed
    finally:
        _ASSUMED.reset(token)


def house(hass: HomeAssistant) -> StateMachine:
    """Return the states as the dry run sees them, for Spook's own bookkeeping.

    Like which groups hold an entity: that walks the whole house, and would
    mark every assumption as read.
    """
    return hass.states if (assumed := _ASSUMED.get()) is None else assumed.house


def state_of(hass: HomeAssistant, entity_id: str) -> State | None:
    """Return the state the dry run reads for an entity: pretended, or real."""
    if (assumed := _ASSUMED.get()) is None:
        return hass.states.get(entity_id)
    return assumed.get(entity_id)


def walks_now() -> datetime:
    """Return the moment the walk is at."""
    return dt_util.utcnow() if (assumed := _ASSUMED.get()) is None else assumed.now


def another_time() -> bool:
    """Return whether the walk is at another moment than now."""
    return (assumed := _ASSUMED.get()) is not None and assumed.another_time


def later_than_now() -> bool:
    """Return whether the walk is at a moment that is still to come."""
    return (assumed := _ASSUMED.get()) is not None and assumed.now > assumed.asked_at


def follows_the_pretended_clock(entity_id: str) -> bool:
    """Return whether the state of an entity says nothing at the walk's moment."""
    return (
        assumed := _ASSUMED.get()
    ) is not None and entity_id in assumed.follow_the_clock


def for_the_editor() -> bool:
    """Return whether the editor asked, which gets more than an agent does."""
    return (assumed := _ASSUMED.get()) is not None and assumed.reads is not None


def notifications(hass: HomeAssistant) -> Mapping[str, Any]:
    """Return the persistent notifications shown at the moment of the walk."""
    if (assumed := _ASSUMED.get()) is None:
        return hass.data.get(_NOTIFICATIONS) or {}
    return assumed.notifications


def _reads() -> Reads | None:
    """Return where to note what the walk looks at, None when nobody asked."""
    return None if (assumed := _ASSUMED.get()) is None else assumed.reads


def at_step(step: str) -> AbstractContextManager[None]:
    """Note what the walk looks at inside as looked at by this step."""
    return nullcontext() if (reads := _reads()) is None else reads.at(step)


def taking_notes() -> AbstractContextManager[None]:
    """Note what Home Assistant's own code looks at inside."""
    return nullcontext() if (reads := _reads()) is None else reads.taking()


def note_compared(state: State, attribute: str | None = None) -> None:
    """Note a state or an attribute that Spook itself holds a call against."""
    if (reads := _reads()) is None:
        return
    with reads.taking():
        if attribute is None:
            reads.state(state)
        else:
            reads.attribute(state, attribute)


@contextmanager
def at_the_real_moment() -> Iterator[None]:
    """Look at the house at the moment it was asked, inside, and note nothing."""
    if (assumed := _ASSUMED.get()) is None:
        yield
        return
    with assuming(
        replace(assumed, now=assumed.asked_at, follow_the_clock=frozenset(), reads=None)
    ):
        yield


@contextmanager
def pretending() -> Iterator[None]:
    """Let Home Assistant's own code see the house and the clock of the walk.

    Only around code that does not await: see the top of this module.
    """
    assumed = _ASSUMED.get()
    if assumed is None or isinstance(assumed.hass.states, _StandIn):
        # Nothing to pretend, or already pretending around this.
        yield
        return

    hass = assumed.hass
    states, utcnow, now = hass.states, dt_util.utcnow, dt_util.now
    hass.states = _StandIn(states, assumed)  # type: ignore[assignment]
    dt_util.utcnow = _stand_in_utcnow(utcnow)
    dt_util.now = _stand_in_now(now)
    try:
        yield
    finally:
        hass.states = states
        dt_util.utcnow = utcnow
        dt_util.now = now


def _look_at_the_clock(assumed: Assumed) -> datetime:
    """Return the moment of the walk, and note what looked, if it matters."""
    if assumed.reads is not None:
        # The one that asked is the caller of the stand-in that calls this.
        frame = currentframe()
        for _up in range(2):
            frame = None if frame is None else frame.f_back
        asked_by = "" if frame is None else frame.f_globals.get("__name__", "")
        if asked_by not in _ONLY_STAMPS:
            assumed.reads.clock(assumed.now)
    return assumed.now


def _stand_in_utcnow(real: Callable[[], datetime]) -> Callable[[], datetime]:
    """Return a clock in UTC that tells the walk its own time, and others theirs."""

    def utcnow() -> datetime:
        if (assumed := _ASSUMED.get()) is None:
            return real()
        return _look_at_the_clock(assumed)

    return utcnow


def _stand_in_now(real: Callable[..., datetime]) -> Callable[..., datetime]:
    """Return a clock in local time that tells the walk its own time."""

    def now(time_zone: tzinfo | None = None) -> datetime:
        if (assumed := _ASSUMED.get()) is None:
            return real(time_zone)
        return _look_at_the_clock(assumed).astimezone(
            time_zone or dt_util.get_default_time_zone()
        )

    return now


class _AllStates:
    """The backing store of all states, as the stand-in shows it.

    Home Assistant's templates walk it directly for `states` as a whole.
    """

    __slots__ = ("_assumed", "_real")

    def __init__(self, real: Any, assumed: Assumed) -> None:
        """Hold the real store, and what the dry run sees."""
        self._real = real
        self._assumed = assumed

    def values(self) -> Iterator[State]:
        """Return every state, as the dry run sees it when it is the one asking."""
        if _ASSUMED.get() is not self._assumed:
            yield from self._real.values()
            return
        for state in self._assumed.house.async_all():
            yield self._assumed.hand_over(state)

    def __getattr__(self, name: str) -> Any:
        """Hand anything else to the real store."""
        return getattr(self._real, name)


class _StandIn:
    """The state machine, as the dry run sees it, inside the dry run only."""

    __slots__ = ("_assumed", "_real")

    def __init__(self, real: StateMachine, assumed: Assumed) -> None:
        """Hold the real state machine, and what the dry run sees."""
        self._real = real
        self._assumed = assumed

    def _pretends(self) -> bool:
        """Return whether this read is the dry run's, in its own context."""
        return _ASSUMED.get() is self._assumed

    def _seen(self) -> StateMachine:
        """Return the states for whoever asks: the dry run's, or the real ones."""
        return self._assumed.house if self._pretends() else self._real

    def get(self, entity_id: str) -> State | None:
        """Return the state of an entity, as the dry run sees it."""
        state = self._seen().get(entity_id)
        if not self._pretends():
            return state
        if state is None:
            if self._assumed.reads is not None:
                self._assumed.reads.missing(entity_id)
            return None
        return self._assumed.hand_over(state)

    def is_state(self, entity_id: str, state: str) -> bool:
        """Return whether an entity is in this state, as the dry run sees it."""
        found = self.get(entity_id)
        return found is not None and found.state == state

    def async_all(
        self, domain_filter: str | Iterable[str] | None = None
    ) -> list[State]:
        """Return the states of a domain, or all, as the dry run sees them."""
        states = self._seen().async_all(domain_filter)
        if not self._pretends():
            return states
        return [self._assumed.hand_over(state) for state in states]

    def async_entity_ids(
        self, domain_filter: str | Iterable[str] | None = None
    ) -> list[str]:
        """Return the entities there are, as the dry run sees them."""
        return self._seen().async_entity_ids(domain_filter)

    def async_entity_ids_count(
        self, domain_filter: str | Iterable[str] | None = None
    ) -> int:
        """Return how many entities there are, as the dry run sees them."""
        return self._seen().async_entity_ids_count(domain_filter)

    @property
    def _states(self) -> _AllStates:
        """Return the backing store, as Home Assistant's templates walk it."""
        # pylint: disable-next=protected-access
        return _AllStates(self._real._states, self._assumed)  # noqa: SLF001

    def __getattr__(self, name: str) -> Any:
        """Hand anything else to the real state machine."""
        return getattr(self._real, name)


class _Watched(State):  # pylint: disable=too-many-instance-attributes
    """A state that notes what is read of it, and refuses what is not known.

    It holds the state and the notes, not the house: Home Assistant keeps
    the last states its templates met, and would keep a whole house alive.
    """

    __slots__ = ("_another_time", "_follows_the_clock", "_reads", "_real")

    # A state for whatever checks that it is one, that hands on the real one.
    # pylint: disable-next=super-init-not-called
    def __init__(
        self,
        real: State,
        reads: Reads | None,
        *,
        another_time: bool,
        follows_the_clock: bool,
    ) -> None:
        """Hold the real state, and where to note what is read."""
        self._real = real
        self._reads = reads
        self._another_time = another_time
        self._follows_the_clock = follows_the_clock

        self._cache: dict[str, Any] = {}
        self.entity_id = real.entity_id
        self.domain = real.domain
        self.object_id = real.object_id
        self.context = real.context
        self.state_info = real.state_info

    @property
    @override
    def state(self) -> str:  # type: ignore[override]
        """Return the state, and note it was read."""
        real = self._real
        if self._reads is not None:
            self._reads.state(real, of_now=self._follows_the_clock)
        return self._not_followed(real.state)

    @property
    @override
    def attributes(self) -> Any:  # type: ignore[override]
        """Return the attributes, that note which of them are read."""
        if self._follows_the_clock:
            if self._reads is not None:
                self._reads.state(self._real, of_now=True)
            return self._not_followed(None)
        if self._reads is None:
            return self._real.attributes
        return _WatchedAttributes(self._real, self._reads)

    def _not_followed(self, value: Any) -> Any:
        """Return the value, or refuse it for what follows the pretended clock."""
        if not self._follows_the_clock:
            return value
        return Unknown(self.entity_id, why("state_of_now"))

    def _since(self, value: Any, what: str) -> Any:
        """Return since when it is so, or refuse it at another time than now."""
        if self._reads is not None:
            self._reads.since(self._real, of_now=self._another_time)
        if self._another_time:
            return Unknown(f"{self.entity_id}.{what}", why("how_long_at_another_time"))
        return value

    @property
    @override
    def last_changed(self) -> datetime:  # type: ignore[override]
        """Return when the state last changed."""
        return self._since(self._real.last_changed, "last_changed")

    @property
    @override
    def last_reported(self) -> datetime:  # type: ignore[override]
        """Return when the state was last reported."""
        return self._since(self._real.last_reported, "last_reported")

    @property
    @override
    def last_updated(self) -> datetime:  # type: ignore[override]
        """Return when the state or its attributes last changed."""
        return self._since(self._real.last_updated, "last_updated")

    @property
    @override
    def last_updated_timestamp(self) -> float:  # type: ignore[override]
        """Return when the state or its attributes last changed, as a number."""
        return self._since(self._real.last_updated_timestamp, "last_updated")


def _readonly(*_args: Any, **_kwargs: Any) -> Any:
    """Refuse a change, as Home Assistant's own attributes do."""
    message = "Cannot modify the attributes of a state"
    raise RuntimeError(message)


class _WatchedAttributes(dict[str, Any]):
    """The attributes of a state, that note which of them are read."""

    __slots__ = ("_reads", "_state")

    __delitem__ = _readonly
    __ior__ = _readonly
    __setitem__ = _readonly
    clear = _readonly
    pop = _readonly
    popitem = _readonly
    setdefault = _readonly
    update = _readonly

    def __init__(self, state: State, reads: Reads) -> None:
        """Hold the attributes of this state."""
        super().__init__(state.attributes)
        self._state = state
        self._reads = reads

    def _all(self) -> None:
        """Note that every attribute was read at once."""
        self._reads.attributes(self._state)

    @override
    def __getitem__(self, key: str) -> Any:
        """Return an attribute, and note it was read."""
        self._reads.attribute(self._state, key)
        return super().__getitem__(key)

    @override
    def get(self, key: str, default: Any = None) -> Any:  # type: ignore[override]
        """Return an attribute, and note it was read."""
        self._reads.attribute(self._state, key)
        return super().get(key, default)

    @override
    def __contains__(self, key: object) -> bool:
        """Return whether there is such an attribute, and note when there is none.

        When there is, whoever asked reads it next.
        """
        if not (there := super().__contains__(key)):
            self._reads.attribute(self._state, str(key))
        return there

    @override
    def __iter__(self) -> Iterator[str]:
        """Go over the names of the attributes."""
        self._all()
        return super().__iter__()

    @override
    def __repr__(self) -> str:
        """Return the attributes in text."""
        self._all()
        return super().__repr__()

    __str__ = __repr__

    @override
    def items(self) -> Any:
        """Return the attributes."""
        self._all()
        return super().items()

    @override
    def values(self) -> Any:
        """Return what the attributes hold."""
        self._all()
        return super().values()
