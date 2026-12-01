"""Spook - Your homie. What moved Spook's happiness, and why, over restarts."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import timedelta
from fractions import Fraction
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from ..const import DOMAIN, LOGGER
from .readings import CheckState

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant

    from .model import Happiness

STORAGE_KEY: Final = f"{DOMAIN}.happiness_timeline"
STORAGE_VERSION: Final = 1

# A home where an integration keeps dropping off moves the number a few
# times a day. Five hundred moves is months of that, and a year of a quiet
# home. Older than a year tells nobody anything about today.
KEPT_MOVES: Final = 500
KEPT_FOR: Final = timedelta(days=365)

# A move is worth keeping, not worth a write the moment it happens. Home
# Assistant writes what is still waiting when it stops.
_SAVE_DELAY: Final = 30

# A number of the home is a score: nothing above this.
HIGHEST_NUMBER: Final = 100

DATA_HAPPINESS_TIMELINE: HassKey[Timeline] = HassKey(f"{DOMAIN}_happiness_timeline")

_STATES: Final = {state.value: state for state in CheckState}


@dataclass(frozen=True, slots=True)
class Standing:
    """Where the home stood, as far as a move is concerned.

    Only the scored checks: a noticed one never moves the number. The credit
    is only kept for a check that fails and kept part of its weight.
    """

    model_version: int
    number: int | None
    states: Mapping[str, CheckState]
    credits: Mapping[str, Fraction]

    @classmethod
    def of(cls, happiness: Happiness) -> Standing:
        """Return where a happiness puts the home."""
        scored = [
            result for result in happiness.checks.values() if not result.check.noticed
        ]

        return cls(
            model_version=happiness.model_version,
            number=happiness.number,
            states={result.key: result.state for result in scored},
            credits={
                result.key: result.credit
                for result in scored
                if result.state is CheckState.FAILED and result.credit
            },
        )

    def as_dict(self) -> dict[str, Any]:
        """Return it the way it goes on disk."""
        return {
            "model_version": self.model_version,
            "number": self.number,
            "states": {key: state.value for key, state in self.states.items()},
            "credits": {key: str(credit) for key, credit in self.credits.items()},
        }


def _is_number(value: object) -> bool:
    """Return whether a value read back from disk can be a number of the home."""
    return (
        isinstance(value, int)
        and not isinstance(value, bool)
        and 0 <= value <= HIGHEST_NUMBER
    )


def _is_version(value: object) -> bool:
    """Return whether a value read back from disk can be a model version."""
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def _read_standing(stored: object) -> Standing | None:
    """Return the standing read back from disk, or None if it makes no sense.

    Without one, the next move starts the timeline over, which says so,
    rather than making up what changed.
    """
    if not isinstance(stored, Mapping):
        return None

    model_version = stored.get("model_version")
    number = stored.get("number")
    states = stored.get("states")
    stored_credits = stored.get("credits")
    if (
        not _is_version(model_version)
        or not (number is None or _is_number(number))
        or not isinstance(states, Mapping)
        or not isinstance(stored_credits, Mapping)
    ):
        return None

    read_credits: dict[str, Fraction] = {}
    for key, credit in stored_credits.items():
        if not isinstance(credit, str):
            continue
        try:
            value = Fraction(credit)
        except ValueError, ZeroDivisionError:
            continue

        # Only a failing check keeps part of its weight, never all of it or
        # none: anything else would say "worse" or "better" for nothing.
        if 0 < value < 1:
            read_credits[key] = value

    return Standing(
        model_version=model_version,
        number=number,
        states={
            key: _STATES[state]
            for key, state in states.items()
            # A list or a mapping cannot even be looked up: only a string can
            # be a state.
            if isinstance(key, str) and isinstance(state, str) and state in _STATES
        },
        credits=read_credits,
    )


def _check_moves(
    before: Standing, after: Standing, order: list[str]
) -> list[dict[str, Any]]:
    """Return what each check that moved did, in the order of the catalogue.

    A check the model does not have on one side was added or removed by a
    new model version, and has None there.
    """
    gone = sorted(before.states.keys() - after.states.keys())

    moves: list[dict[str, Any]] = []
    for key in [*order, *gone]:
        old = before.states.get(key)
        new = after.states.get(key)

        if old is not new:
            moves.append(
                {
                    "check": key,
                    "from": None if old is None else old.value,
                    "to": None if new is None else new.value,
                }
            )
            continue

        # Still failing, but by more or by less, like Home Assistant falling
        # another month behind.
        old_credit = before.credits.get(key, Fraction(0))
        new_credit = after.credits.get(key, Fraction(0))
        if new is CheckState.FAILED and old_credit != new_credit:
            moves.append(
                {
                    "check": key,
                    "from": old.value,
                    "to": new.value,
                    "worse": new_credit < old_credit,
                }
            )

    return moves


def what_moved(
    before: Standing | None, happiness: Happiness, at: str
) -> dict[str, Any] | None:
    """Return the move from one standing to a happiness, or None if none.

    A move is the number, the model version, or a scored check that went
    somewhere else. Anything else the happiness holds, like what a check
    would gain, follows from those.
    """
    after = Standing.of(happiness)

    if before is None:
        return {
            "at": at,
            "started": True,
            "number": after.number,
            "previous": None,
            "model_version": after.model_version,
            "previous_model_version": None,
            "checks": [],
        }

    checks = _check_moves(before, after, list(after.states))
    if (
        not checks
        and before.number == after.number
        and before.model_version == after.model_version
    ):
        return None

    return {
        "at": at,
        "started": False,
        "number": after.number,
        "previous": before.number,
        "model_version": after.model_version,
        "previous_model_version": before.model_version,
        "checks": checks,
    }


def _is_state(value: object) -> bool:
    """Return whether a value read back from disk is a state, or None for none.

    A string first: a list cannot even be looked up.
    """
    return value is None or (isinstance(value, str) and value in _STATES)


def _is_check_move(stored: object) -> bool:
    """Return whether something read back from disk looks like a check's move."""
    return (
        isinstance(stored, Mapping)
        and isinstance(stored.get("check"), str)
        and all(key in stored and _is_state(stored[key]) for key in ("from", "to"))
        and ("worse" not in stored or isinstance(stored["worse"], bool))
    )


def _is_move(stored: object) -> bool:
    """Return whether something read back from disk looks like a move.

    The file can be edited by hand. A move that does not look like one is
    dropped rather than sent to a frontend that would trip over it.
    """
    if not isinstance(stored, Mapping):
        return False

    try:
        at = dt_util.parse_datetime(stored["at"])
    except KeyError, TypeError, ValueError:
        return False

    return (
        at is not None
        and at.tzinfo is not None
        and isinstance(stored.get("started"), bool)
        # Null is fine for these, missing is not: a frontend reads every key.
        # A number is a score, so 0 to 100: a chart that gets 150 has
        # nowhere to draw it.
        and all(
            key in stored and (stored[key] is None or _is_number(stored[key]))
            for key in ("number", "previous")
        )
        and "previous_model_version" in stored
        and (
            stored["previous_model_version"] is None
            or _is_version(stored["previous_model_version"])
        )
        and _is_version(stored.get("model_version"))
        and isinstance(stored.get("checks"), list)
        and all(_is_check_move(move) for move in stored["checks"])
    )


class Timeline:
    """Every move of Spook's happiness, and why, kept over a restart.

    The standing of the last move is kept with them. After a restart the
    first happiness is held against it, so a restart is no move, and what
    did change while Home Assistant was down is one.
    """

    def __init__(
        self,
        hass: HomeAssistant,
        store: Store[dict[str, Any]] | None = None,
        stored: dict[str, Any] | None = None,
    ) -> None:
        """Hold what was loaded."""
        self._hass = hass
        self._store = store

        if stored is not None and not isinstance(stored, Mapping):
            LOGGER.debug("Spook could not read what moved its happiness")
            stored = None

        stored = stored or {}
        self._standing = _read_standing(stored.get("standing"))

        moves = stored.get("moves")
        if not isinstance(moves, list):
            moves = []
        self._moves: list[dict[str, Any]] = [
            dict(move) for move in moves if _is_move(move)
        ]

        # Without a standing, the next move starts over: the moves from
        # before cannot say what it moved from.
        if self._standing is None:
            self._moves = []

        # A quiet home notes nothing for months, and nobody may ask. What is
        # past its year goes now, from the disk too, not on the next move.
        self._async_drop_old(dt_util.utcnow())

    @callback
    def async_moves(self) -> list[dict[str, Any]]:
        """Return the moves that are kept, the oldest first."""
        self._async_drop_old(dt_util.utcnow())
        return list(self._moves)

    @callback
    def async_note(self, happiness: Happiness) -> None:
        """Note a happiness, as a move if it is one."""
        at = dt_util.utcnow()
        if (move := what_moved(self._standing, happiness, at.isoformat())) is None:
            return

        self._standing = Standing.of(happiness)
        self._moves.append(move)
        self._async_drop_old(at)
        self._async_schedule_save()

    @callback
    def _async_drop_old(self, now: datetime) -> None:
        """Drop the moves past the most and the oldest that are kept."""
        oldest = now - KEPT_FOR
        kept = [
            move
            for move in self._moves[-KEPT_MOVES:]
            if (at := dt_util.parse_datetime(move["at"])) is not None and at >= oldest
        ]
        if len(kept) != len(self._moves):
            self._moves = kept
            self._async_schedule_save()

    async def async_remove(self) -> None:
        """Remove what is on disk, for Spook being removed."""
        self._standing = None
        self._moves = []
        if self._store is None:
            return

        # A write landing after the remove would put the file back.
        await self._store.async_save(self._data_to_save())
        await self._store.async_remove()

    @callback
    def _async_schedule_save(self) -> None:
        """Write it down, soon."""
        if self._store is not None:
            self._store.async_delay_save(self._data_to_save, _SAVE_DELAY)

    @callback
    def _data_to_save(self) -> dict[str, Any]:
        """Return what goes on disk."""
        return {
            "standing": None if self._standing is None else self._standing.as_dict(),
            "moves": self._moves,
        }


async def async_load_timeline(hass: HomeAssistant) -> Timeline:
    """Return what moved Spook's happiness, loaded from disk once.

    Kept over a reload of Spook, like how long findings lasted: a reload
    inside the save delay that read the disk again would lose the latest
    move.
    """
    if (timeline := hass.data.get(DATA_HAPPINESS_TIMELINE)) is not None:
        return timeline

    store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    timeline = hass.data[DATA_HAPPINESS_TIMELINE] = Timeline(
        hass, store, await store.async_load()
    )
    return timeline


async def async_remove_timeline(hass: HomeAssistant) -> None:
    """Remove what moved the happiness, on disk too, for Spook being removed."""
    if (timeline := hass.data.pop(DATA_HAPPINESS_TIMELINE, None)) is not None:
        await timeline.async_remove()
        return

    # Not loaded in this run, like Spook disabled before the restart.
    await Store(hass, STORAGE_VERSION, STORAGE_KEY).async_remove()
