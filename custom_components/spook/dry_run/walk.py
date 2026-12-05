"""Spook - Your homie. What a dry run carries from one step to the next."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from .taint import Taint

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.script_variables import ScriptRunVariables

    from .unknown import TriggerData

# How a walk ends, in Spook's words. Home Assistant's trace says `finished`
# for a run that got to its end and for one a stop ended, and `aborted` for a
# stop with an error and for a condition step that did not hold. Spook tells
# those apart, as they answer different questions.
FINISHED: Final = "finished"
STOPPED: Final = "stopped"
ERROR: Final = "error"
CONDITION_FAILED: Final = "condition_failed"
CANNOT_TELL: Final = "cannot_tell"


class Ended(Exception):  # noqa: N818 - it says what happened
    """The walk reached an end: the run ends here, or Spook cannot tell on."""

    def __init__(self, how: str, *, recoverable: bool = False, **details: Any) -> None:
        """Keep how it ended, and where and why.

        `recoverable` is for an error that `continue_on_error` on a step
        around the one that failed lets pass, the way Home Assistant hands a
        failing nested step on to the step around it.
        """
        super().__init__(how)
        self.how = how
        self.recoverable = recoverable
        self.details = details


class StepError(Exception):
    """An error Home Assistant would raise at this step, for real.

    Some stop the run also with `continue_on_error`: Home Assistant counts
    an action that does not exist, invalid data and a template that does
    not render as a mistake in the configuration, not a hiccup.
    """

    def __init__(self, message: str, *, stops_always: bool) -> None:
        """Keep what went wrong, and whether continue_on_error lets it pass."""
        super().__init__(message)
        self.message = message
        self.stops_always = stops_always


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
    unsure: list[str] = field(default_factory=list)
    #: What about the house now matters for a real start.
    notes: list[str] = field(default_factory=list)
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
    #: Shown with text that is not known: why, under "unknown". A later
    #: step reads these, not what Home Assistant shows now.
    notifications: dict[str, dict[str, Any] | None] = field(default_factory=dict)

    def enter_scope(self) -> None:
        """Start a nested sequence, with variables of its own, as a run does."""
        self.variables = self.variables.enter_scope()

    def exit_scope(self) -> None:
        """Leave a nested sequence, back to the variables around it."""
        self.variables = self.variables.exit_scope()
