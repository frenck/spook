"""Spook - Your homie. What a run opens, unlocks or arms, or may.

Somebody who is about to run something wants to read about the garage door
first. So the locks, the alarms, the doors and gates among the covers, and
the valves a run reaches are told apart from the rest, by what the entity
says of itself: its domain and its device class.

What the walk reaches for sure is one list. The other is what the run may
reach where the walk cannot tell: a call on something not known, and every
step that may still come after the walk stops. That one claims too much
rather than too little.

Neither says anything of what follows by itself: another automation that
listens to what changes, or a switch that happens to open a gate.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_ENTITY_ID,
    CONF_ACTION,
    CONF_CHOOSE,
    CONF_DEFAULT,
    CONF_DEVICE_ID,
    CONF_DOMAIN,
    CONF_ELSE,
    CONF_ENABLED,
    CONF_PARALLEL,
    CONF_REPEAT,
    CONF_SCENE,
    CONF_SEQUENCE,
    CONF_SERVICE_DATA,
    CONF_TARGET,
    CONF_THEN,
)
from homeassistant.core import split_entity_id
from homeassistant.helpers import config_validation as cv, entity_registry as er

from .assume import house
from .calls import (
    NOT_REACHED,
    STARTS_SCRIPTS,
    entities_reached,
    starts_another_run,
)
from .prepare import AIM_KEYS
from .reading import templates_in
from .taint import members
from .why import why

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator, Sequence

    from homeassistant.core import State

    from .walk import Stop, Walk

# What an entity of a domain is, whatever it says of itself.
_BY_DOMAIN: Final = {
    "alarm_control_panel": "alarm",
    "lock": "lock",
    "valve": "valve",
}
# And a cover, by its device class. The others shade or damp.
_COVER: Final = "cover"
_COVERS: Final = {"door": "door", "garage": "garage", "gate": "gate"}
# One that says nothing of itself: it can be any of them.
_ANY_COVER: Final = "cover"

# The domains whose actions reach one, whatever they aim at.
_DOMAINS: Final = frozenset({*_BY_DOMAIN, _COVER, "homeassistant"})

# Where in a path a number counts steps, so a higher one comes later.
_SEQUENCES: Final = frozenset(
    {CONF_ACTION, CONF_DEFAULT, CONF_ELSE, CONF_SEQUENCE, CONF_THEN}
)


def door(state: State | None) -> str | None:
    """Return what an entity opens, unlocks or arms, None when nothing."""
    if state is None:
        return None
    if state.domain != _COVER:
        return _BY_DOMAIN.get(state.domain)
    if (device_class := state.attributes.get(ATTR_DEVICE_CLASS)) is None:
        return _ANY_COVER
    return _COVERS.get(device_class)


class Doors:
    """Looks for them in one walk, also behind groups."""

    def __init__(self, walk: Walk, steps: Sequence[tuple[str, dict[str, Any]]]) -> None:
        """Hold the walk, and every step there is, by its path.

        Those of the scripts the walk went into too.
        """
        self._walk = walk
        self._steps = {
            **dict(steps),
            **{
                path: step
                for start, inside in walk.entered.items()
                for path, step in steps_in(inside, start)
            },
        }
        self._house = house(walk.hass)
        self._found: dict[tuple[str | None, ...], dict[str, Any]] = {}

    def reached(self) -> list[dict[str, Any]]:
        """Return the ones the run reaches for sure, in its order.

        A round of a loop can do something else with one than the round before
        it. So each of those is there, with the first round that does it.
        """
        self._found = {}
        for row in self._walk.steps:
            # A condition has entities as well: the ones it looked at.
            verdicts = row.get("entities", {}) if "call" in row else {}
            for entity_id, verdict in verdicts.items():
                if isinstance(verdict, str) and verdict in NOT_REACHED:
                    continue
                kind = verdict if isinstance(verdict, str) else next(iter(verdict))
                which_round = {"rounds": row["rounds"]} if "rounds" in row else {}
                for held, through in self._behind(entity_id):
                    self._note(
                        row["path"],
                        held,
                        through,
                        (row["call"], through, kind),
                        action=row["call"],
                        verdict=verdict,
                        **which_round,
                    )
        return list(self._found.values())

    def may_reach(self) -> list[dict[str, Any]]:
        """Return the ones the run may reach, where the walk cannot tell."""
        self._found = {}
        rows = {
            (row["path"], tuple(row.get("rounds", ()))): row for row in self._walk.steps
        }
        stopped_at = {(stop.at, stop.rounds) for stop in self._walk.stops}
        for (path, rounds), beside in self._walk.beside.items():
            row = rows.get((path, rounds), {})
            action = row.get("call")
            if "action" in beside:
                # The walk stopped before it knew what the call aims at.
                self._note_any(path, beside["action"])
            elif (path, rounds) in stopped_at and "entities" not in row:
                self._note_call(path, action, beside.get("reached", ()))

            for entity_id in beside.get("handed", ()):
                self._note_handed(path, action, entity_id)
            if (hands_over := beside.get("hands_over")) is not None:
                self._note(path, None, None, action=action, why=hands_over)

        for stop in self._walk.stops:
            self._look_after(stop)
        return list(self._found.values())

    def _look_after(self, stop: Stop) -> None:
        """Look at every step that may still come where the walk stopped.

        In a loop, those are the steps of all of it: another round can take
        what this one passed by.
        """
        walked = {path for path, _rounds in self._walk.beside}
        loop = self._loop_around(stop)
        inside = "" if stop.started_by is None else f"{stop.started_by}/"
        for path, step in self._steps.items():
            if not path.startswith(inside):
                continue
            again = loop is not None and path.startswith(f"{loop}/")
            if again or (path not in walked and _may_still_come(path, stop.at)):
                self._look_at(path, step)

    def _loop_around(self, stop: Stop) -> str | None:
        """Return the outermost loop the walk was in where it stopped, by its path."""
        start = 0 if stop.started_by is None else len(stop.started_by)
        if (inside := stop.at.find(f"/{CONF_REPEAT}/", start)) != -1:
            return stop.at[:inside]
        return stop.at if CONF_REPEAT in self._steps.get(stop.at, {}) else None

    def _behind(self, entity_id: str) -> Iterator[tuple[str, str | None]]:
        """Return an entity and all it holds, with the one it was reached through."""
        seen = {entity_id}
        pending = [entity_id]
        while pending:
            held = pending.pop(0)
            yield held, None if held == entity_id else entity_id
            for member in members(self._house.get(held)):
                if member not in seen:
                    seen.add(member)
                    pending.append(member)

    def _note(
        self,
        step: str,
        entity_id: str | None,
        through: str | None,
        how: tuple[str | None, ...] = (),
        **facts: Any,
    ) -> None:
        """Keep one, the first time this step reaches it like this."""
        if entity_id is None:
            facts["any"] = True
        elif (what := door(self._house.get(entity_id))) is None:
            return
        else:
            facts |= {ATTR_ENTITY_ID: entity_id, "door": what}
        if through is not None:
            facts["through"] = through
        self._found.setdefault((step, entity_id, *how), {"step": step, **facts})

    def _note_any(self, step: str, action: str | None) -> None:
        """Keep that a call may reach any of them: what it aims at is not known.

        So may a script, whatever it is called with.
        """
        if (
            action is None
            or action.partition(".")[0] in _DOMAINS
            or starts_another_run(action)
        ):
            self._note(
                step,
                None,
                None,
                action=action,
                why=why("may_reach_any", action=action or "a call"),
            )

    def _note_call(self, step: str, action: str, entity_ids: Iterable[str]) -> None:
        """Keep the ones among these: the run may get to them.

        A scene says which entities it sets. Any other run that is started
        can do anything.
        """
        entity_ids = [*entity_ids]
        started = [
            entity_id
            for entity_id in entity_ids
            if split_entity_id(entity_id)[0] in {"scene", "script"}
        ]
        if (starts_another_run(action) and not started) or any(
            not members(self._house.get(entity_id)) for entity_id in started
        ):
            another = why("runs_something_else", action=action)
            self._note(step, None, None, action=action, why=another)

        for entity_id in entity_ids:
            for held, through in self._behind(entity_id):
                self._note(
                    step,
                    held,
                    through,
                    action=action,
                    why=why("may_reach_this", action=action, entity_id=held),
                )

    def _note_handed(self, step: str, action: str, entity_id: str) -> None:
        """Keep one that a call is handed in its data, not aimed at."""
        for held, through in self._behind(entity_id):
            self._note(
                step,
                held,
                through,
                action=action,
                why=why("handed_over", action=action, entity_id=held),
            )

    def _look_at(self, path: str, step: dict[str, Any]) -> None:
        """Look at what a step nobody walked would reach, as it is written."""
        if CONF_SCENE in step:
            self._note_call(path, "scene.turn_on", [step[CONF_SCENE]])
            return
        if CONF_DEVICE_ID in step and CONF_DOMAIN in step:
            self._look_at_a_device_action(path, step)
            return
        if (action := step.get(CONF_ACTION)) is None:
            return
        if not isinstance(action, str):
            self._note_any(path, None)
            return
        if any(start.startswith(f"{path}/") for start in self._walk.entered) and (
            action != STARTS_SCRIPTS
        ):
            # The walk went into this script, so its own steps are here too.
            return

        if (aimed_at := _aimed_at(step)) is None:
            self._note_any(path, action)
            return
        domain = split_entity_id(action)[0]
        reached, _named = entities_reached(self._walk, domain, aimed_at)
        self._note_call(path, action, reached)

    def _look_at_a_device_action(self, path: str, step: dict[str, Any]) -> None:
        """Look at the entity a device action is about, if it names one."""
        action = f"{step[CONF_DOMAIN]}.{step.get('type', 'device')}"
        named = step.get(ATTR_ENTITY_ID)
        registry = er.async_get(self._walk.hass)
        if isinstance(named, str) and (
            entity_id := er.async_resolve_entity_id(registry, named)
        ):
            self._note_call(path, action, [entity_id])
        else:
            self._note_any(path, action)


def _aimed_at(step: dict[str, Any]) -> dict[str, Any] | None:
    """Return what a call aims at as it is written, None when a template says it."""
    aimed_at: dict[str, Any] = {}
    for part in (step.get(CONF_SERVICE_DATA) or {}, step.get(CONF_TARGET) or {}):
        if not isinstance(part, dict):
            return None
        aimed_at |= {key: aim for key, aim in part.items() if key in AIM_KEYS}
    if any(templates_in(aimed_at)):
        return None

    if ATTR_ENTITY_ID in aimed_at:
        try:
            aimed_at[ATTR_ENTITY_ID] = cv.comp_entity_ids(aimed_at[ATTR_ENTITY_ID])
        except probatio.Invalid:
            return None
    return aimed_at


def steps_in(steps: Any, path: str) -> Iterator[tuple[str, dict[str, Any]]]:
    """Return every step of a validated sequence, all the way down, by its path.

    Not the ones that are written as disabled: a run passes those by.
    """
    for index, step in enumerate(steps or ()):
        if not isinstance(step, dict) or step.get(CONF_ENABLED) is False:
            continue
        here = f"{path}/{index}"
        yield here, step

        for key in (CONF_THEN, CONF_ELSE, CONF_DEFAULT, CONF_SEQUENCE):
            yield from steps_in(step.get(key), f"{here}/{key}")
        for number, option in enumerate(step.get(CONF_CHOOSE) or ()):
            yield from steps_in(
                option.get(CONF_SEQUENCE), f"{here}/choose/{number}/sequence"
            )
        for number, branch in enumerate(step.get(CONF_PARALLEL) or ()):
            yield from steps_in(
                branch.get(CONF_SEQUENCE), f"{here}/parallel/{number}/sequence"
            )
        if isinstance(repeat := step.get(CONF_REPEAT), dict):
            yield from steps_in(repeat.get(CONF_SEQUENCE), f"{here}/repeat/sequence")


def _may_still_come(path: str, at: str) -> bool:
    """Return whether a run that got to `at` can still take the step at `path`.

    That is anything in the step it is at, and what comes after it, in the
    sequence it is in and the ones around that. A branch not taken is not.
    """
    here, there = at.split("/"), path.split("/")
    before_the_first = here[0] not in (CONF_ACTION, CONF_SEQUENCE)
    if before_the_first or there[: len(here)] == here:
        return True

    same = 0
    while same < len(there) and here[same] == there[same]:
        same += 1
    if same == len(there):
        # A step around the one it is at: that one has started already.
        return False
    if here[same - 1] in _SEQUENCES:
        return int(there[same]) > int(here[same])

    # Stopped at the conditions of an option: the next one, or the default.
    if here[-2] != CONF_CHOOSE:
        return False
    if same == len(here) - 1:
        return int(there[same]) > int(here[same])
    return same == len(here) - 2 and there[same] == CONF_DEFAULT
