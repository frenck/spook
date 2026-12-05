"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from ....const import DOMAIN as SPOOK_DOMAIN
from ..scheduling import SCHEDULE_FIELDS, AbstractScheduleRunService, nonexistent_time

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import ServiceCall

ATTR_AT = "at"


class SpookService(AbstractScheduleRunService):
    """Script service that starts a script once, at a time.

    The same as `script.run_in`, with the time given rather than worked out.
    """

    service = "run_at"
    schema = cv.make_entity_service_schema(
        {vol.Required(ATTR_AT): cv.datetime, **SCHEDULE_FIELDS}
    )

    def _when(self, call: ServiceCall) -> datetime:
        """Return the time asked for in UTC, or refuse one that is not ahead.

        A time without a zone is local time, the way Home Assistant reads
        one everywhere else, and the way the date and time picker hands it
        over.
        """
        at: datetime = call.data[ATTR_AT]

        try:
            at_utc = dt_util.as_utc(at)
        except OverflowError as err:
            raise nonexistent_time() from err

        # Running it right away would be `script.turn_on`. A time already
        # gone is far more often a mistake, like yesterday's date in a
        # template, than a wish to start it now.
        if at_utc <= dt_util.utcnow():
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="script_run_at_in_the_past",
                translation_placeholders={
                    "at": dt_util.as_local(at_utc).isoformat(),
                },
            )

        return at_utc
