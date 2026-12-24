"""Spook - Your homie. What a dry run carries from one step to the next."""

from __future__ import annotations

from collections import Counter
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from .taint import Taint

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.script_variables import ScriptRunVariables

    from .unknown import TriggerData
    from .why import Why

# How a walk ends, in Spook's words. Home Assistant's trace says `finished`
# for a run that got to its end and for one a stop ended, and `aborted` for a
# stop with an error and for a condition step that did not hold. Spook tells
# those apart, as they answer different questions.
FINISHED: Final = "finished"
STOPPED: Final = "stopped"
ERROR: Final = "error"
CONDITION_FAILED: Final = "condition_failed"
CANNOT_TELL: Final = "cannot_tell"

# How far the walk follows loops, and scripts that run other scripts. A loop
# can go round ten thousand times, and nobody reads more steps than this. The
# steps outside of loops and scripts do not count: somebody wrote those out.
MOST_STEPS: Final = 1000
# And how long, in seconds. A round can be slow, with a template that goes
# over every state there is. The editor waits longer than this, for two walks.
_FOLLOWS_FOR: Final = 5


# The kinds of error that somebody else than `continue_on_error` stops.
# One that ends only the script it is in, like a delay that is no time:
# whoever called that script goes on.
ABORTS: Final = "aborts"
# A condition that goes wrong where a run does not expect one: a wait. When
# that is in an option of a choose, Home Assistant tries the next option.
BAD_CONDITION: Final = "bad_condition"
# One nobody expected. Only at the call of the script it is in,
# continue_on_error lets that pass.
UNEXPECTED: Final = "unexpected"


class Ended(Exception):  # noqa: N818 - it says what happened
    """The walk reached an end: the run ends here, or Spook cannot tell on."""

    def __init__(
        self,
        how: str,
        *,
        recoverable: bool = False,
        kind: str | None = None,
        **details: Any,
    ) -> None:
        """Keep how it ended, and where and why.

        `recoverable` is for an error that `continue_on_error` on a step
        around the one that failed lets pass, the way Home Assistant hands a
        failing nested step on to the step around it. The `kind` of an error
        says who else does not hand it on: see `ABORTS` and the ones below it.
        """
        super().__init__(how)
        self.how = how
        self.recoverable = recoverable
        self.kind = kind
        self.details = details
        #: What a stop step hands to whoever called this script.
        self.response: Any = None
        #: Whether it ends every script around it as well.
        self.whole_run = False


class StepError(Exception):
    """An error Home Assistant would raise at this step, for real.

    Some stop the run also with `continue_on_error`: Home Assistant counts
    an action that does not exist, invalid data and a template that does
    not render as a mistake in the configuration, not a hiccup.
    """

    def __init__(
        self,
        message: Why,
        *,
        stops_always: bool,
        kind: str | None = None,
    ) -> None:
        """Keep what went wrong, and whether continue_on_error lets it pass."""
        super().__init__(message)
        self.message = message
        self.stops_always = stops_always
        self.kind = kind


@dataclass(frozen=True, slots=True)
class Stop:
    """Where the walk, or a script beside it, cannot tell what comes next."""

    at: str
    rounds: tuple[int, ...]
    #: How many steps the walk had by then.
    after: int
    #: Whether only a script that runs beside the rest stops here: the call
    #: that started it. The walk itself went on.
    started_by: str | None = None


@dataclass(slots=True)
class Walk:  # pylint: disable=too-many-instance-attributes
    """One dry run, step by step."""

    hass: HomeAssistant
    variables: ScriptRunVariables
    #: How many entities a call lists before it counts the rest.
    limit: int
    taint: Taint = field(default_factory=Taint)
    #: One row per step that did something, in the order of the run.
    steps: list[dict[str, Any]] = field(default_factory=list)
    #: Whether a call changes something, now or on every run.
    changes: bool = False
    #: Why the answer is not sure, if it is not: an unknown verdict, data
    #: that could not be rendered, a random draw.
    unsure: list[Why] = field(default_factory=list)
    #: Why something a step only sets is not known, like a variable. That
    #: changes nothing by itself, but rendering it can fail, and then the run
    #: ends there. An agent reads it off the step; this is for the editor.
    may_go_wrong: list[Why] = field(default_factory=list)
    #: What about the house now matters for a real start.
    notes: list[Why] = field(default_factory=list)
    #: The trigger of the run, when one was asked for.
    trigger: TriggerData | None = None
    #: The saved automation or script walked; None for a draft.
    entity_id: str | None = None
    #: How many steps around the one walked now, itself included, have
    #: continue_on_error: an error an integration raises there passes, and
    #: the run goes on without what the failing step would have set.
    errors_pass: int = 0
    #: The persistent notifications an earlier step of this run created or
    #: took away, by their ID: what is shown then, or None when nothing is.
    #: Shown with text that is not known: why, under "unknown". Not known
    #: whether it is shown at all: why, under "unsure". A later step reads
    #: these, not what Home Assistant shows now.
    notifications: dict[str, dict[str, Any] | None] = field(default_factory=dict)
    #: More about a step than its row says, by its path. The rows are what an
    #: agent reads, and stay as they are; this is for the editor.
    #: In a loop, one path is there once for each round.
    beside: dict[tuple[str, tuple[int, ...]], dict[str, Any]] = field(
        default_factory=dict
    )
    #: The steps the walk got to, as they are written, by their path.
    walked: dict[str, dict[str, Any]] = field(default_factory=dict)
    #: Which round of each repeat around the step walked now this is, from
    #: the outermost in.
    rounds: tuple[int, ...] = ()
    #: What is walked itself, and the scripts it went into to get to the step
    #: walked now, from the outermost in.
    scripts: tuple[str, ...] = ()
    #: Whether anything may come after the step walked now.
    more_follows: bool = False
    #: Set in a script that runs beside whatever started it, when that goes
    #: on: why the house is not known once both of them do something.
    beside_others: Why | None = None
    #: Whether the step walked now is in a script that nobody waits for.
    in_background: bool = False
    #: The scripts this run started without waiting for them, and how often.
    started: Counter[str] = field(default_factory=Counter)
    #: Whether one of those may turn off the automation that is walked.
    may_be_turned_off: bool = False
    #: The scripts the walk went into: their steps, by the path those start
    #: with. And how Home Assistant has each of them, by entity ID.
    entered: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    loaded: dict[str, dict[str, Any]] = field(default_factory=dict)
    #: Says of a script, by entity ID, whether its text may be told. None when
    #: all of them may.
    may_tell: Callable[[str], Awaitable[bool]] | None = None
    #: Every place where the walk cannot tell what comes next.
    stops: list[Stop] = field(default_factory=list)
    #: The rounds, and the steps in loops and scripts, so far.
    _followed: int = 0
    _started_at: float = 0.0

    def __post_init__(self) -> None:
        """Start outside of any other script, now."""
        self.scripts = (self.entity_id or "",)
        self._started_at = self.hass.loop.time()

    def add(self, row: dict[str, Any]) -> dict[str, Any]:
        """Add what a step does to the answer, with where in the run that is."""
        if self.rounds:
            row["rounds"] = list(self.rounds)
        if self.in_background:
            row["background"] = True
        self.steps.append(row)
        return row

    def row_of(self, path: str) -> dict[str, Any] | None:
        """Return what the last step says, when that is the one at this path.

        For one that calls a script, the steps of that script come after it.
        """
        for row in reversed(self.steps):
            if row["path"] == path and row.get("rounds", []) == [*self.rounds]:
                return row if row is self.steps[-1] or "runs" in row else None
        return None

    def note_beside(self, path: str, **facts: Any) -> None:
        """Keep more about the step at this path, for the editor."""
        self.beside.setdefault((path, self.rounds), {}).update(facts)

    def beside_row(self, row: dict[str, Any]) -> dict[str, Any]:
        """Return what is kept about a step next to what its row says."""
        return self.beside.get((row["path"], tuple(row.get("rounds", ()))), {})

    def count(self) -> None:
        """Count a round, or a step of a loop or of another script."""
        if self.rounds or self.in_background or len(self.scripts) > 1:
            self._followed += 1

    def followed_any(self) -> bool:
        """Return whether the walk went into a loop, or into another script."""
        return bool(self._followed)

    def followed_enough(self) -> bool:
        """Return whether the walk went on for so long that it stops here."""
        return (
            self._followed >= MOST_STEPS
            or self.hass.loop.time() - self._started_at > _FOLLOWS_FOR
        )

    def others_act(self) -> None:
        """Note that whatever runs beside this script may have done something."""
        if self.beside_others is not None:
            self.taint.add_everything(self.beside_others, acts=False)

    @contextmanager
    def in_round(self, number: int) -> Iterator[None]:
        """Walk one round of a loop inside."""
        around, self.rounds = self.rounds, (*self.rounds, number)
        try:
            yield
        finally:
            self.rounds = around

    def enter_scope(self) -> None:
        """Start a nested sequence, with variables of its own, as a run does."""
        self.variables = self.variables.enter_scope()

    def exit_scope(self) -> None:
        """Leave a nested sequence, back to the variables around it."""
        self.variables = self.variables.exit_scope()
