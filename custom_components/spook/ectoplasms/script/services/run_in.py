"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....controls.timed_states import a_stretch_of_time
from ..scheduling import SCHEDULE_FIELDS, AbstractScheduleRunService, nonexistent_time

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import ServiceCall

ATTR_DURATION = "duration"


class SpookService(AbstractScheduleRunService):
    """Script service that starts a script once, after a while.

    A script with a delay in front does the same, until Home Assistant
    restarts during the delay: then the run is gone, and nothing says so.
    This one is written down, and survives the restart.
    """

    service = "run_in"
    schema = cv.make_entity_service_schema(
        {vol.Required(ATTR_DURATION): a_stretch_of_time, **SCHEDULE_FIELDS}
    )

    def _when(self, call: ServiceCall) -> datetime:
        """Return now plus the duration, or refuse one past the calendar.

        Time periods run further than datetimes do, so a big enough number
        of days lands past the end of the calendar.
        """
        try:
            return dt_util.utcnow() + call.data[ATTR_DURATION]
        except OverflowError as err:
            raise nonexistent_time() from err
