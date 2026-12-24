"""Spook - Your homie. What a walk really looked at, step by step.

Somebody who asks what would happen asks next what would happen if one of
these were different. So this holds what the walk read, and nothing it
could have read: the states and attributes Home Assistant's own code took
while it checked a condition or rendered a template, the clock when it was
looked at, and the values a verdict compares.

Spook also looks at templates and conditions before they run, to see what
they would read. That is no read of the walk, so notes are only taken while
`taking` is on.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

if TYPE_CHECKING:
    from collections.abc import Hashable, Iterator
    from datetime import datetime

    from homeassistant.core import State

# How many are kept. A template can go over every state in the house, and
# nobody changes one of a thousand values by hand.
MOST: Final = 200


@dataclass(slots=True)
class Reads:
    """The notes of one walk, in the order of the run, each once per step."""

    found: dict[Hashable, dict[str, Any]] = field(default_factory=dict)
    #: How many more there were than are kept.
    more: int = 0
    #: The step the walk is at, by its path.
    step: str | None = None
    #: Whether what is read now is read by the walk.
    noting: bool = False
    _left_out: set[Hashable] = field(default_factory=set)

    @contextmanager
    def at(self, step: str) -> Iterator[None]:
        """Note what is read inside as read at this step."""
        before, self.step = self.step, step
        try:
            yield
        finally:
            self.step = before

    @contextmanager
    def taking(self) -> Iterator[None]:
        """Take notes inside."""
        before, self.noting = self.noting, True
        try:
            yield
        finally:
            self.noting = before

    def _note(self, what: Hashable, said: dict[str, Any], *, always: bool) -> None:
        """Keep one read, the first time it is done at this step."""
        if not (self.noting or always):
            return

        key = (self.step, what)
        if key in self.found:
            return
        if len(self.found) >= MOST:
            self._left_out.add(key)
            self.more = len(self._left_out)
            return
        self.found[key] = {"step": self.step, **said}

    def state(self, state: State, *, of_now: bool = False) -> None:
        """Note that a state was read.

        One that is `of_now`, at another time, stops the walk before it
        counts. It is noted all the same: it is the one to give a value.
        """
        said = {"entity_id": state.entity_id, "value": state.state}
        if of_now:
            said["of_now"] = True
        self._note((state.entity_id, "state"), said, always=of_now)

    def since(self, state: State, *, of_now: bool) -> None:
        """Note that it was read since when a state is so."""
        said: dict[str, Any] = {
            "entity_id": state.entity_id,
            "since": state.last_changed,
        }
        if of_now:
            said["of_now"] = True
        self._note((state.entity_id, "since"), said, always=of_now)

    def attribute(self, state: State, name: Any) -> None:
        """Note that an attribute was read, there or not.

        A template can ask for one by a variable that holds nothing. Nobody
        can give that a value.
        """
        if not isinstance(name, str):
            return
        said: dict[str, Any] = {"entity_id": state.entity_id, "attribute": name}
        if name in state.attributes:
            said["value"] = state.attributes[name]
        else:
            said["missing"] = True
        self._note((state.entity_id, "attribute", name), said, always=False)

    def attributes(self, state: State) -> None:
        """Note that every attribute was read at once."""
        self._note(
            (state.entity_id, "attributes"),
            {"entity_id": state.entity_id, "all_attributes": True},
            always=False,
        )

    def missing(self, entity_id: Any) -> None:
        """Note that an entity was read that Home Assistant has no state of."""
        if not isinstance(entity_id, str):
            return
        self._note(
            (entity_id, "state"),
            {"entity_id": entity_id, "missing": True},
            always=False,
        )

    def clock(self, now: datetime) -> None:
        """Note that the walk looked at the clock."""
        self._note("clock", {"clock": now}, always=False)
