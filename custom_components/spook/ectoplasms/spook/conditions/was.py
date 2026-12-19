"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ..history_forms import (
    CONF_ENTITY,
    CONF_STATE,
    CONF_WINDOW,
    HistoryCondition,
    window,
)

if TYPE_CHECKING:
    from datetime import datetime

    from ....recorder_database.history import Answers


class SpookCondition(HistoryCondition):
    """Spook condition: was the entity in this state at any point in a window.

    Counts the state it was in when the window started too: a door open
    since yesterday was open today.
    """

    condition = "was"
    # Only looks at the history of its entity, never at the run it is in.
    needs_run_context = False
    options_schema = {
        vol.Required(CONF_ENTITY): cv.entity_id,
        vol.Required(CONF_STATE): cv.string,
        vol.Required(CONF_WINDOW): window,
    }

    def _decide(self, answers: Answers, now: datetime) -> bool:  # noqa: ARG002
        """Pass when it was in the state at any moment."""
        return answers.was
