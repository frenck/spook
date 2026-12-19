"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.helpers import config_validation as cv

from ....recorder_database.history import answer
from ..history_forms import (
    CONF_COMPARISON,
    CONF_ENTITY,
    CONF_HOW_LONG_AGO,
    CONF_STATE,
    HistoryCondition,
)

if TYPE_CHECKING:
    from datetime import datetime, timedelta

    from ....recorder_database.history import Answers, Change


class SpookCondition(HistoryCondition):
    """Spook condition: how long ago the entity was last in a state.

    The last time is when the last stretch in the state ended, or now when
    it is still in it. Never in it within how long ago is more than that
    long ago, as far as the recorder can tell.
    """

    condition = "last_time"
    # Only looks at the history of its entity, never at the run it is in.
    needs_run_context = False
    options_schema = {
        vol.Required(CONF_ENTITY): cv.entity_id,
        vol.Required(CONF_STATE): cv.string,
        vol.Required(CONF_COMPARISON): vol.In(("more_than", "less_than")),
        vol.Required(CONF_HOW_LONG_AGO): cv.positive_time_period,
    }

    def _reach(self) -> timedelta:
        """Look back as far as how long ago."""
        return self._options[CONF_HOW_LONG_AGO]  # type: ignore[no-any-return]

    def _window(self, now: datetime) -> tuple[datetime, datetime]:
        """Look from how long ago until now."""
        return now - self._options[CONF_HOW_LONG_AGO], now

    def _answer(
        self, changes: list[Change], start: datetime, end: datetime, now: datetime
    ) -> Answers:
        """Answer for the window, counting a stretch ending at its start for more_than.

        Left exactly how long ago is neither more nor less than that long ago.
        Less than leaves that stretch out, so more than has to count it in.
        """
        return answer(
            changes,
            self._state,
            start,
            end,
            until_now=end >= now,
            ending_at_start=self._options[CONF_COMPARISON] == "more_than",
        )

    def _decide(self, answers: Answers, now: datetime) -> bool:  # noqa: ARG002
        """Pass on whether it was in the state since how long ago."""
        # In the state within that window is exactly "less than that long ago".
        if self._options[CONF_COMPARISON] == "less_than":
            return answers.was
        return not answers.was
