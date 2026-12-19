"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ..history_forms import (
    CONF_COMPARISON,
    CONF_ENTITY,
    CONF_STATE,
    CONF_TIMES,
    CONF_WINDOW,
    HistoryCondition,
    window,
)

if TYPE_CHECKING:
    from datetime import datetime

    from ....recorder_database.history import Answers


class SpookCondition(HistoryCondition):
    """Spook condition: how many times the entity went into a state in a window.

    Counts going into the state. Already in it when the window started is
    not going into it: a door open since yesterday opened zero times today.
    """

    condition = "how_often"
    # Only looks at the history of its entity, never at the run it is in.
    needs_run_context = False
    options_schema = {
        vol.Required(CONF_ENTITY): cv.entity_id,
        vol.Required(CONF_STATE): cv.string,
        vol.Required(CONF_WINDOW): window,
        vol.Required(CONF_COMPARISON): vol.In(("at_least", "at_most")),
        vol.Required(CONF_TIMES): vol.All(vol.Coerce(int), vol.Range(min=1)),
    }

    def _decide(self, answers: Answers, now: datetime) -> bool:  # noqa: ARG002
        """Compare how often it went into the state with the number."""
        if self._options[CONF_COMPARISON] == "at_least":
            return answers.how_often >= self._options[CONF_TIMES]
        return answers.how_often <= self._options[CONF_TIMES]
