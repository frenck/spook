"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ..history_forms import (
    CONF_COMPARISON,
    CONF_DURATION,
    CONF_STATE,
    CONF_WINDOW,
    HistoryCondition,
    window,
)

if TYPE_CHECKING:
    from datetime import datetime

    from ....recorder_database.history import Answers


class SpookCondition(HistoryCondition):
    """Spook condition: how long an entity spent in a state within a window.

    Adds up every stretch in the state, cut off at the window's edges; a
    stretch still going counts up to the end of the window. Each entity on
    its own: two doors open half an hour each are not open an hour.
    """

    condition = "time_spent"
    # Only looks at the history of its entities, never at the run it is in.
    needs_run_context = False
    options_schema = {
        vol.Required(CONF_STATE): cv.string,
        vol.Required(CONF_WINDOW): window,
        vol.Required(CONF_COMPARISON): vol.In(("at_least", "less_than")),
        vol.Required(CONF_DURATION): cv.positive_time_period,
    }

    def _decide(self, answers: Answers, now: datetime) -> bool:  # noqa: ARG002
        """Compare the time in the state with the duration."""
        if self._options[CONF_COMPARISON] == "at_least":
            return answers.time_spent >= self._options[CONF_DURATION]
        return answers.time_spent < self._options[CONF_DURATION]
