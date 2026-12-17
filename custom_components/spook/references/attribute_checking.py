"""Spook - Your homie. Telling an attribute an entity has from one it never had.

An attribute is only unknown when every source agrees it is: what the kind of
entity offers in Home Assistant, what every entity offers, what this entity
has right now, and what the recorder remembers it ever having. Absence from
one of those means nothing. A media player that is off drops most of its
attributes, an integration adds its own that only show up now and then. The
same when the recorder only kept it off, unavailable or unknown: those are
the states where it drops them, so that history is not the whole story.

The recorder is asked last, and only about what is left after the rest.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field, replace
from datetime import timedelta
from enum import StrEnum
import importlib
import re
import sys
from typing import TYPE_CHECKING, Final
import unicodedata

from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError

from homeassistant.components.recorder import is_entity_recorded
from homeassistant.components.recorder.db_schema import (
    StateAttributes,
    States,
    StatesMeta,
)
from homeassistant.const import (
    ATTR_EDITABLE,
    ATTR_ENTITY_ID,
    ATTR_ID,
    MATCH_ALL,
    STATE_OFF,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    EntityCapabilityAttribute,
    EntityStateAttribute,
)
from homeassistant.core import callback, split_entity_id
from homeassistant.helpers.recorder import get_instance, session_scope
from homeassistant.util import dt as dt_util
from homeassistant.util.collection import chunked_or_all
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.json import json_loads_object

from ..const import LOGGER
from ..recorder_database.questions import (
    RecorderDidNotAnswer,
    async_ask_in_time,
    recorder_can_answer,
)
from ..templates.reading import ProbedAttribute

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator, Mapping
    from datetime import datetime
    from types import ModuleType

    from sqlalchemy.orm import Session

    from homeassistant.core import HomeAssistant, State

# Attributes any entity can carry, whatever its domain. Core's own list of
# them, plus the few it sets on entities of many domains without a domain
# enum saying so: `editable` on every helper, `id` on the helpers made in
# the UI, and `entity_id` on anything that has members, groups and scenes
# among them. Too many here only means Spook says less.
GENERIC_ATTRIBUTES: Final = frozenset(
    {
        *EntityStateAttribute,
        *EntityCapabilityAttribute,
        ATTR_EDITABLE,
        ATTR_ENTITY_ID,
        ATTR_ID,
    }
)

# States in which an entity drops the attributes it only carries while it is
# doing something. MeteoAlarm's `headline` exists while the binary sensor is
# on, and is gone while it is off; unavailable and unknown drop them too. A
# history that kept nothing else cannot prove an attribute was never there.
# #2020.
_INACTIVE_STATES: Final = frozenset({STATE_OFF, STATE_UNAVAILABLE, STATE_UNKNOWN})

# How core names the enums of a domain's attributes. Not only
# `<Domain>EntityStateAttribute`: a capability is an attribute too, and water
# heaters and device trackers spell theirs a little differently.
_ATTRIBUTE_ENUM_SUFFIXES = ("StateAttribute", "CapabilityAttribute")

# How long a full read of an entity's history stays good. In between, only
# what the recorder wrote since the last read is read, which is a handful of
# rows at most: an attribute that came and went between two rounds counts,
# without reading everything again.
HISTORY_IS_GOOD_FOR: Final = timedelta(days=1)

# How far back from the last read the next one starts. The recorder writes in
# batches, so a state can land in the database a little after it happened.
# Reading a few rows twice costs nothing; missing one is a false finding.
NEWS_OVERLAP: Final = timedelta(minutes=10)

# How much of an entity's history is read, newest first, and bounded in the
# database itself: the most states looked at, and of the attribute sets those
# used, the most read. A sensor carrying a timestamp in its attributes has a
# new set for nearly every state, and reading all of them buys nothing: the
# keys repeat. An entity with more than either is read partially, and then
# nothing missing from it is reported, because the part not read might have
# had it.
MOST_STATES_PER_ENTITY: Final = 50_000
MOST_ATTRIBUTE_SETS_PER_ENTITY: Final = 1000

# A one-letter slip is only a slip in a name long enough to have letters to
# spare. `mode` and `node` are both real words.
_SHORTEST_NAME_TO_CORRECT = 5

# Marks without a shape of their own that Unicode does not file under the
# characters that only format: the joiner, and the selectors that pick a
# variant of the character before them.
_GRAPHEME_JOINER = "\u034f"
_VARIATION_SELECTORS = (("\ufe00", "\ufe0f"), ("\U000e0100", "\U000e01ef"))

_SEPARATORS = re.compile(r"[\s_-]+")

# Attributes somebody names that are the entity's state itself. A climate
# entity is in its HVAC mode, and has no attribute for it; the one closest
# by name, `hvac_modes`, is the list of modes it can be in, which is never
# what was meant. #1973.
_THE_STATE_BY_ANOTHER_NAME: Final = {"climate": frozenset({"hvac_mode"})}

#: Said of an attribute that is the state itself, in place of a suggestion.
NAMES_THE_STATE_HINT: Final = "that is its state, not an attribute"

DATA_DOMAIN_ATTRIBUTES: HassKey[dict[str, frozenset[str]]] = HassKey(
    "spook_domain_attributes"
)
DATA_ATTRIBUTE_KNOWLEDGE: HassKey[dict[str, _Knowledge]] = HassKey(
    "spook_attribute_knowledge"
)


@dataclass(frozen=True, slots=True)
class UnknownAttribute:
    """An attribute somebody named that its entity does not have."""

    entity_id: str
    # Read only to see whether it is there, it says so, see `ProbedAttribute`.
    attribute: str | ProbedAttribute
    suggestion: str | None


def attribute_of(named: str | ProbedAttribute) -> str:
    """Return the attribute itself, however it was read."""
    return named.attribute if isinstance(named, ProbedAttribute) else named


@dataclass(frozen=True, slots=True)
class HistoryAnswer:
    """What the recorder said about an entity, beyond what it showed.

    Shared with the state checks, which ask the recorder the same way.
    """

    # Whether the entity's whole history was read, so absence means
    # something. False when it was never recorded, has more than is read, or
    # has states the recorder did not keep whole.
    complete: bool
    # When the whole history was read, and when anything was read last.
    asked_at: datetime
    read_until: datetime
    # Whether a full attribute history read found only inactive states.
    inactive_only: bool = False

    def holds(self, now: datetime) -> bool:
        """Return whether this is recent enough to go by."""
        return now - self.asked_at < HISTORY_IS_GOOD_FOR


@dataclass(slots=True)
class _Knowledge:
    """What Spook knows about the attributes of one entity."""

    # Every key ever seen, on the entity's state or in the recorder. Grows
    # only: an attribute that went away again, or was purged from history,
    # was still real, and is never asked about again.
    seen: set[str] = field(default_factory=set)
    answer: HistoryAnswer | None = None

    def see(self, keys: Iterable[str], *, active: bool = False) -> None:
        """Note keys the entity shows right now.

        A key not seen before means the entity changed since the recorder was
        asked, so its answer no longer tells the whole story. An active
        state also makes an answer based only on inactive states stale.
        """
        if new := set(keys) - self.seen:
            self.seen |= new
            self.answer = None
        if active and self.answer is not None and self.answer.inactive_only:
            self.answer = None


def _attributes_from_module(module: ModuleType) -> frozenset[str]:
    """Return the attributes the attribute enums in a module list."""
    return frozenset(
        member.value
        for name, value in vars(module).items()
        if name.endswith(_ATTRIBUTE_ENUM_SUFFIXES)
        and isinstance(value, type)
        and issubclass(value, StrEnum)
        for member in value
    )


async def async_domain_attributes(hass: HomeAssistant, domain: str) -> frozenset[str]:
    """Return the attributes core says entities of a domain can have.

    Read live from core rather than copied, so a release adding one is
    picked up without Spook doing anything. Imported off the event loop the
    first time, and remembered per domain from then on. A domain without
    such a module, or one that fails to import, has none: that makes Spook
    say less, never more.
    """
    known = hass.data.setdefault(DATA_DOMAIN_ATTRIBUTES, {})
    if (attributes := known.get(domain)) is not None:
        return attributes

    module_name = f"homeassistant.components.{domain}.const"
    if (module := sys.modules.get(module_name)) is None:
        try:
            module = await hass.async_add_import_executor_job(
                importlib.import_module, module_name
            )
        # An integration's package can fail to import in any way it likes,
        # and none of them are a reason to fail an inspection.
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.debug("Spook found no attribute enums for %s", domain)
            module = None

    attributes = frozenset() if module is None else _attributes_from_module(module)
    known[domain] = attributes
    return attributes


def _unrecorded(state: State) -> frozenset[str]:
    """Return the attributes the recorder leaves out for this entity."""
    if not (state_info := state.state_info):
        return frozenset()
    return state_info["unrecorded_attributes"]


def _folded(name: str) -> str:
    """Return a name without case or separators."""
    return _SEPARATORS.sub("", name).casefold()


def _one_edit_apart(name: str, other: str) -> bool:
    """Return whether one insert, delete, swap or replace turns one into other."""
    if name == other or abs(len(name) - len(other)) > 1:
        return False

    if len(name) == len(other):
        differ = [
            index
            for index, (a, b) in enumerate(zip(name, other, strict=True))
            if a != b
        ]
        if len(differ) == 1:
            return True
        # Two neighbours swapped.
        return (
            len(differ) == 2  # noqa: PLR2004
            and differ[1] == differ[0] + 1
            and name[differ[0]] == other[differ[1]]
            and name[differ[1]] == other[differ[0]]
        )

    shorter, longer = sorted((name, other), key=len)
    index = 0
    while index < len(shorter) and shorter[index] == longer[index]:
        index += 1
    return shorter[index:] == longer[index + 1 :]


def names_the_state(entity_id: str, attribute: str) -> bool:
    """Return whether an attribute somebody named is the entity's state."""
    domain, _ = split_entity_id(entity_id)
    return attribute.casefold() == "state" or attribute in (
        _THE_STATE_BY_ANOTHER_NAME.get(domain, frozenset())
    )


def did_you_mean(written: object, suggestion: str, *, as_code: bool = True) -> str:
    """Return the best guess the way it is added to a finding.

    A name can differ from the one that was meant without it showing: a
    space at the end of `preset_modes ` is not seen on screen, and neither
    is a character that has no shape at all. Home Assistant looks a name up
    exactly as written, so it finds nothing, and the finding would show the
    same name twice. What differs is said in words then. #2047.
    """
    meant = f"`{suggestion}`" if as_code else suggestion
    if (differs := _differs_out_of_sight(written, suggestion)) is None:
        return f" (did you mean {meant}?)"
    return f" ({differs}, did you mean {meant}?)"


def _differs_out_of_sight(written: object, suggestion: str) -> str | None:
    """Return what tells a name from its best guess, when the eye cannot."""
    if not isinstance(written, str) or written == suggestion:
        return None

    if written.strip() == suggestion:
        at_the_start = written != written.lstrip()
        at_the_end = written != written.rstrip()
        if at_the_start and at_the_end:
            return "has a space at the start and the end"
        return f"has a space at the {'start' if at_the_start else 'end'}"

    seen = "".join(character for character in written if not _has_no_shape(character))
    if seen != written and seen.strip() == suggestion:
        return "has a character in it that does not show"

    return None


def _has_no_shape(character: str) -> bool:
    """Return whether a character takes up no room on screen at all.

    Like a zero-width space or a soft hyphen pasted along, and the marks
    that only say how the character before them is to be drawn. Not a space
    inside a name: that leaves a gap anybody can see. And not an accent,
    which changes what is seen.
    """
    if character.isspace():
        return False

    return (
        unicodedata.category(character) in {"Cc", "Cf"}
        or character == _GRAPHEME_JOINER
        or any(first <= character <= last for first, last in _VARIATION_SELECTORS)
    )


def suggest_name(name: str, known: Iterable[str]) -> str | None:
    """Return what somebody most likely meant, but only when it is near certain.

    The same name up to case and separators: `Brightness`, `color temp` and
    `colorTemp` are `brightness` and `color_temp`. Otherwise one edit away,
    for names of five characters or more, and only when exactly one known
    name qualifies. Attributes and states alike. Anything vaguer is a guess,
    and a wrong suggestion is worse than none.
    """
    known = set(known)

    folded = _folded(name)
    same = {candidate for candidate in known if _folded(candidate) == folded}
    same.discard(name)
    if same:
        return same.pop() if len(same) == 1 else None

    if len(name) < _SHORTEST_NAME_TO_CORRECT:
        return None

    close = {
        candidate
        for candidate in known
        if _one_edit_apart(name.casefold(), candidate.casefold())
    }
    return close.pop() if len(close) == 1 else None


def recorder_metadata_ids(
    session: Session, entity_ids: list[str], max_bind_vars: int
) -> dict[int, str]:
    """Return the recorder's metadata ID of each entity it has a history of."""
    found: dict[int, str] = {}
    for chunk in chunked_or_all(entity_ids, max_bind_vars):
        rows = session.execute(
            select(StatesMeta.metadata_id, StatesMeta.entity_id).where(
                StatesMeta.entity_id.in_(chunk)
            )
        )
        found.update(dict(rows.all()))
    return found


def newest_attribute_sets(
    session: Session, metadata_id: int, since: float | None
) -> tuple[list[int], bool]:
    """Return an entity's newest distinct attribute sets, and if that is all.

    Both bounds are in the query: the newest states only, through the index
    the recorder keeps on entity and time, and of the sets those used, the
    newest only. Neither the work nor the answer grows with history. With a
    `since`, only the states from then on.

    A state without a set of its own is from before the recorder kept them
    apart, and is not read: then this is not all.
    """
    newest = select(States.attributes_id, States.last_updated_ts).where(
        States.metadata_id == metadata_id
    )
    if since is not None:
        newest = newest.where(States.last_updated_ts >= since)
    newest = (
        newest.order_by(States.last_updated_ts.desc())
        .limit(MOST_STATES_PER_ENTITY + 1)
        .subquery()
    )
    rows = session.execute(
        select(newest.c.attributes_id, func.count())  # pylint: disable=not-callable
        .group_by(newest.c.attributes_id)
        .order_by(func.max(newest.c.last_updated_ts).desc())
        .limit(MOST_ATTRIBUTE_SETS_PER_ENTITY + 1)
    ).all()

    complete = (
        len(rows) <= MOST_ATTRIBUTE_SETS_PER_ENTITY
        and sum(count for _attributes_id, count in rows) <= MOST_STATES_PER_ENTITY
        and all(attributes_id is not None for attributes_id, _count in rows)
    )
    attribute_ids = [
        attributes_id
        for attributes_id, _count in rows[:MOST_ATTRIBUTE_SETS_PER_ENTITY]
        if attributes_id is not None
    ]
    return attribute_ids, complete


def _retained_an_active_state(session: Session, metadata_id: int) -> bool:
    """Return whether the recorder kept a state other than an inactive one.

    One active row is enough. Only the newest states are looked at, through
    the index the recorder keeps on entity and time, and that bound is on
    the rows read: a history of nothing but inactive states has no match,
    and limiting the matches would still walk every row the entity kept.
    Neither the work nor the answer grows with history. Off, unavailable
    and unknown are not it: an entity can drop attributes in all three, and
    a history of only those has not shown what it carries the rest of the
    time.
    """
    # Limit first, then filter. The other way round lets a miss scan the
    # whole history before `limit` ever applies.
    newest = (
        select(States.state)
        .where(States.metadata_id == metadata_id)
        .order_by(States.last_updated_ts.desc())
        .limit(MOST_STATES_PER_ENTITY)
        .subquery()
    )
    return (
        session.execute(
            select(newest.c.state)
            .where(
                newest.c.state.is_not(None),
                newest.c.state.notin_(_INACTIVE_STATES),
            )
            .limit(1)
        ).first()
        is not None
    )


def _read_recorded_attribute_keys(
    hass: HomeAssistant, since_by_entity: Mapping[str, float | None]
) -> dict[str, tuple[set[str], bool, bool]]:
    """Return keys, completeness and whether only inactive states were found.

    Runs on the recorder's executor, as one job in one session: which
    entities it knows, the newest attribute sets of each, bounded, and then
    the keys of those sets. Per entity either all of it, or only what was
    written since a moment. A full read also looks for one state that is not
    off, unavailable or unknown, and without one the history is not whole.
    What came in since the last read does not get that look: those rows being
    off must not undo a full read that already saw an active state.

    An entity missing from the answer was never recorded.
    """
    instance = get_instance(hass)
    keys_by_entity: dict[str, set[str]] = {}
    complete_entities: set[str] = set()
    inactive_only_entities: set[str] = set()
    # One set can be shared by several entities: the recorder stores each
    # distinct set once.
    entities_by_set: dict[int, list[str]] = defaultdict(list)

    with session_scope(hass=hass, read_only=True) as session:
        for metadata_id, entity_id in recorder_metadata_ids(
            session, list(since_by_entity), instance.max_bind_vars
        ).items():
            since = since_by_entity[entity_id]
            attribute_ids, complete = newest_attribute_sets(session, metadata_id, since)
            # Only a full read can call a history nothing but inactive states.
            # An incremental one continues the answer it already has.
            if (
                complete
                and since is None
                and not _retained_an_active_state(session, metadata_id)
            ):
                complete = False
                inactive_only_entities.add(entity_id)
            keys_by_entity[entity_id] = set()
            if complete:
                complete_entities.add(entity_id)
            for attributes_id in attribute_ids:
                entities_by_set[attributes_id].append(entity_id)

        for attributes_id, keys in _keys_of_sets(
            session, list(entities_by_set), instance.max_bind_vars
        ):
            for entity_id in entities_by_set[attributes_id]:
                keys_by_entity[entity_id].update(keys)
                # The recorder stores an empty set for attributes too big to
                # keep. Whatever they were, they are not in the history.
                if not keys:
                    complete_entities.discard(entity_id)

    return {
        entity_id: (
            keys,
            entity_id in complete_entities,
            entity_id in inactive_only_entities,
        )
        for entity_id, keys in keys_by_entity.items()
    }


def _keys_of_sets(
    session: Session, attribute_ids: list[int], max_bind_vars: int
) -> Iterator[tuple[int, Iterable[str]]]:
    """Yield the keys of each stored attribute set, a chunk at a time."""
    for chunk in chunked_or_all(attribute_ids, max_bind_vars):
        rows = session.execute(
            select(StateAttributes.attributes_id, StateAttributes.shared_attrs).where(
                StateAttributes.attributes_id.in_(chunk)
            )
        )
        for attributes_id, shared_attrs in rows:
            yield attributes_id, json_loads_object(shared_attrs or "{}").keys()


def _knowledge(hass: HomeAssistant, entity_id: str) -> _Knowledge:
    """Return what Spook knows about an entity, starting from nothing."""
    known = hass.data.setdefault(DATA_ATTRIBUTE_KNOWLEDGE, {})
    if (knowledge := known.get(entity_id)) is None:
        knowledge = known[entity_id] = _Knowledge()
    return knowledge


@callback
def async_note_attributes(
    hass: HomeAssistant, entity_id: str, keys: Iterable[str]
) -> None:
    """Note attributes an entity showed, outside of any look at it.

    One that shows up and is gone again before the next look still counts,
    even when the recorder has not written it down yet.
    """
    _knowledge(hass, entity_id).see(keys)


async def _async_ask_the_recorder(
    hass: HomeAssistant, previous_answers: dict[str, HistoryAnswer | None]
) -> bool:
    """Ask the recorder about these entities, in one go, and remember it.

    An entity without a previous answer has its whole history read. One
    with an answer has only what was written since, which is added to it.

    Returns whether it answered. Without an answer, what it said before is
    no longer the whole history: what was written since has not been read.
    """
    started = dt_util.utcnow()
    since_by_entity = {
        entity_id: (
            None
            if previous is None
            else (previous.read_until - NEWS_OVERLAP).timestamp()
        )
        for entity_id, previous in previous_answers.items()
    }
    try:
        recorded = await async_ask_in_time(
            hass, _read_recorded_attribute_keys, hass, since_by_entity
        )
    # A database error is logged by the recorder already; a damaged attribute
    # set is not, and fails to parse; a recorder that did not answer in time
    # says so itself. Either way, without an answer only what is certain
    # without history gets reported, and nothing is remembered as read.
    except SQLAlchemyError, ValueError, RecorderDidNotAnswer:
        LOGGER.debug(
            "Spook could not read attribute history for %s",
            ", ".join(previous_answers),
            exc_info=True,
        )
        return False

    for entity_id, previous in previous_answers.items():
        keys, complete, inactive_only = recorded.get(entity_id, (set(), False, False))
        knowledge = _knowledge(hass, entity_id)
        # Taken in before the answer is written down: these are what the
        # answer is about, not news that makes it stale.
        knowledge.seen |= keys
        if previous is None:
            knowledge.answer = HistoryAnswer(
                complete=complete,
                asked_at=started,
                read_until=started,
                inactive_only=inactive_only,
            )
        # Only added to the answer it continues. One dropped meanwhile,
        # because the entity showed something new, is read in full next time.
        elif knowledge.answer is previous:
            knowledge.answer = replace(
                previous, complete=previous.complete and complete, read_until=started
            )

    return True


def answers_to_continue(
    answers: Mapping[str, HistoryAnswer | None], now: datetime
) -> dict[str, HistoryAnswer | None]:
    """Return the answer each entity's next read continues, in entity order.

    None means all of its history is read: there is no answer yet, or the
    one there is has gone stale.
    """
    return {
        entity_id: answer if answer is not None and answer.holds(now) else None
        for entity_id, answer in sorted(answers.items())
    }


def history_can_tell(state: State, attribute: str) -> bool:
    """Return whether the recorder would have kept this attribute of the entity."""
    unrecorded = _unrecorded(state)
    return MATCH_ALL not in unrecorded and attribute not in unrecorded


@dataclass(slots=True)
class _Look:
    """One look at an entity: its state, what is known of it, what is not."""

    state: State
    known: set[str]
    unknown: set[str]


async def _async_look(
    hass: HomeAssistant, entity_id: str, attributes: set[str]
) -> _Look | None:
    """Look at an entity as it is right now.

    Everything it shows is noted as seen first, so it counts from then on,
    also once it is gone again.
    """
    if (state := hass.states.get(entity_id)) is None:
        return None

    knowledge = _knowledge(hass, entity_id)
    knowledge.see(state.attributes, active=state.state not in _INACTIVE_STATES)
    known = {
        *GENERIC_ATTRIBUTES,
        *await async_domain_attributes(hass, split_entity_id(entity_id)[0]),
        *knowledge.seen,
    }
    return _Look(state=state, known=known, unknown=attributes - known)


def _attributes_of_the_domain(hass: HomeAssistant, domain: str) -> set[str] | None:
    """Return every attribute an entity of a domain shows now, or was seen with.

    What each shows is noted as seen, so it still counts once it is gone.
    `None` while that cannot be told: an entity of the domain is unavailable
    and was never seen any other way since Home Assistant started, and an
    unavailable entity shows none of the attributes of its integration.
    """
    for state in hass.states.async_all(domain):
        knowledge = _knowledge(hass, state.entity_id)
        if state.state == STATE_UNAVAILABLE and not knowledge.seen - set(
            state.attributes
        ):
            return None
        knowledge.see(state.attributes, active=state.state not in _INACTIVE_STATES)

    found: set[str] = set()
    for entity_id, knowledge in hass.data.get(DATA_ATTRIBUTE_KNOWLEDGE, {}).items():
        if split_entity_id(entity_id)[0] == domain:
            found.update(knowledge.seen)
    return found


def _worth_asking_about(hass: HomeAssistant, entity_id: str, look: _Look) -> bool:
    """Return whether the recorder can say anything about what is unknown."""
    return any(
        history_can_tell(look.state, attribute) for attribute in look.unknown
    ) and is_entity_recorded(hass, entity_id)


async def async_unknown_attributes(
    hass: HomeAssistant,
    pairs: Iterable[tuple[str, str | ProbedAttribute]],
) -> set[UnknownAttribute]:
    """Return the (entity ID, attribute) pairs whose attribute is unknown.

    An entity without a state is passed over: whether it exists is another
    repair's business, and one that is not loaded cannot say what it has.

    Without a complete history for an entity, an attribute is only reported
    when it differs from a known one in case alone. `Brightness` next to a
    real `brightness` is never meant; anything else might be an attribute
    that simply has not shown up yet.

    An attribute only read to see whether it is there works fine on an
    entity that never had it: see `ProbedAttribute`. That is how a template
    tells one kind of light from another, so it is left alone as long as
    another entity of the same domain has it. A slip is still reported, of
    case or of one letter of an attribute the entity has: that one is never
    found, and its guard never holds. So is an attribute no entity of the
    domain has: the template asks for something that is not there at all,
    like `old_state`, which only a `state_changed` event carries.
    """
    attributes_by_entity: dict[str, set[str]] = defaultdict(set)
    named_by_entity: dict[str, set[str | ProbedAttribute]] = defaultdict(set)
    for entity_id, named in pairs:
        attributes_by_entity[entity_id].add(attribute_of(named))
        named_by_entity[entity_id].add(named)

    # Read outright somewhere, it has to be there: the probe adds nothing,
    # and would only be reported twice.
    for named_here in named_by_entity.values():
        named_here -= {
            named
            for named in named_here
            if isinstance(named, ProbedAttribute) and named.attribute in named_here
        }

    # Worked out from memory first: the enums, the generic attributes, and
    # every key ever seen. In a normal house that settles all of it.
    suspects: dict[str, _Look] = {}
    for entity_id, attributes in attributes_by_entity.items():
        if (look := await _async_look(hass, entity_id, attributes)) and look.unknown:
            suspects[entity_id] = look

    # What is left goes to the recorder, all of it in one go, and only for
    # entities it keeps a history of, about attributes it would have kept.
    # All of the history when it has not answered for a while, otherwise only
    # what it wrote since.
    with_history = (
        {
            entity_id
            for entity_id, look in suspects.items()
            if _worth_asking_about(hass, entity_id, look)
        }
        if recorder_can_answer(hass)
        else set()
    )
    now = dt_util.utcnow()
    if to_ask := answers_to_continue(
        {entity_id: _knowledge(hass, entity_id).answer for entity_id in with_history},
        now,
    ):
        if not await _async_ask_the_recorder(hass, to_ask):
            # What it said before stops where it was read, and what the
            # entity went through since is unread. Going by it as the whole
            # history would report something the entity may well have had.
            with_history = set()

        now = dt_util.utcnow()

    return await _async_findings(hass, suspects, named_by_entity, with_history, now)


async def _async_findings(
    hass: HomeAssistant,
    suspects: dict[str, _Look],
    named_by_entity: Mapping[str, set[str | ProbedAttribute]],
    with_history: set[str],
    now: datetime,
) -> set[UnknownAttribute]:
    """Return what is still unknown, looking at every suspect once more.

    Looked at again after asking: the entity may have changed meanwhile, and
    what it shows now counts as much as what it showed before.
    """
    found: set[UnknownAttribute] = set()
    # Worked out once per domain, and only for a probe that needs it.
    of_the_domain: dict[str, set[str] | None] = {}
    for entity_id, before in suspects.items():
        if (look := await _async_look(hass, entity_id, before.unknown)) is None:
            continue

        answer = _knowledge(hass, entity_id).answer
        # An entity that changed while the recorder was asked may have passed
        # through something the recorder has not written yet. Its history is
        # not whole this round; the next one reads what came since.
        history_is_whole = (
            entity_id in with_history
            and answer is not None
            and answer.holds(now)
            and answer.complete
            # Core omits an unavailable entity's integration-specific state
            # attributes. Recorder absence cannot prove one of them is unknown.
            and look.state.state != STATE_UNAVAILABLE
            and look.state.last_updated == before.state.last_updated
        )
        for named in named_by_entity[entity_id]:
            if attribute_of(named) not in look.unknown:
                continue

            finding = _judged(
                hass,
                named,
                look=look,
                history_is_whole=history_is_whole,
                of_the_domain=of_the_domain,
            )
            if finding is not None:
                found.add(finding)

    return found


def _judged(
    hass: HomeAssistant,
    named: str | ProbedAttribute,
    *,
    look: _Look,
    history_is_whole: bool,
    of_the_domain: dict[str, set[str] | None],
) -> UnknownAttribute | None:
    """Return the finding for one attribute the entity does not show, if any.

    `of_the_domain` holds what every entity of a domain has, filled in only
    for a probe that needs it, or `None` where that cannot be told yet.
    """
    entity_id = look.state.entity_id
    attribute = attribute_of(named)
    suggestion = (
        None
        if names_the_state(entity_id, attribute)
        else suggest_name(attribute, look.known)
    )
    folded = {candidate.casefold() for candidate in look.known}
    case_slip = attribute.casefold() in folded and attribute not in _unrecorded(
        look.state
    )
    never_had = history_is_whole and history_can_tell(look.state, attribute)

    if isinstance(named, ProbedAttribute) and never_had and suggestion is None:
        # Asking which kind of entity this is: fine as long as there is
        # another kind that has it.
        domain = split_entity_id(entity_id)[0]
        if domain not in of_the_domain:
            of_the_domain[domain] = _attributes_of_the_domain(hass, domain)
        known_in_the_domain = of_the_domain[domain]
        never_had = (
            known_in_the_domain is not None and attribute not in known_in_the_domain
        )

    if case_slip or never_had:
        return UnknownAttribute(entity_id, named, suggestion)
    return None
