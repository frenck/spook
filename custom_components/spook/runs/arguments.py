"""Spook - Your homie. The entity IDs and moments a tool takes, and tells.

Kept here rather than in one of the tools, so neither imports the other.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Final

import probatio

from homeassistant.core import valid_entity_id
from homeassistant.util import dt as dt_util

DEFAULT_WINDOW: Final = timedelta(days=1)


def entity_id_argument(value: str) -> str:
    """Return the entity ID a model asked about, without stray spaces or capitals.

    Done here and not with probatio's Strip and Lower: once Home Assistant
    converts the schema for a model, those turn a plain string into an
    `allOf` with formats no JSON Schema knows.
    """
    entity_id = value.strip().lower()
    if not valid_entity_id(entity_id):
        msg = f"Not an entity ID: {value}"
        raise probatio.Invalid(msg)
    return entity_id


def time_argument(value: str) -> datetime:
    """Return a moment a model gave, in local time when it gives no offset."""
    try:
        moment = dt_util.parse_datetime(value.strip(), raise_on_error=True)
    except ValueError:
        msg = f"Not an ISO 8601 datetime: {value}"
        raise probatio.Invalid(msg) from None

    # Home Assistant reads a moment without an offset as its own time.
    return dt_util.as_utc(moment)


# The window a tool looks in, as both `why_not` and `timeline` take it.
WINDOW_ARGUMENTS: Final = {
    probatio.Optional(
        "start_time",
        description=(
            "Start of the window as an ISO 8601 datetime. Local time is "
            "used when no UTC offset is given (default: 24 hours before "
            "end_time). No earlier than the recorder keeps."
        ),
    ): probatio.All(str, time_argument),
    probatio.Optional(
        "end_time",
        description=(
            "End of the window as an ISO 8601 datetime. Local time is "
            "used when no UTC offset is given (default: now)."
        ),
    ): probatio.All(str, time_argument),
}


def as_time(moment: datetime) -> str:
    """Return a moment as a local ISO 8601 time, the way the history tool does."""
    return dt_util.as_local(moment).isoformat(timespec="seconds")


def exact_time(moment: datetime) -> str:
    """Return a moment to the microsecond, to ask about that very one again."""
    return dt_util.as_local(moment).isoformat()


def spoken_time(moment: datetime | str | None) -> str:
    """Return a moment the way people say it, in the time zone of the house.

    Today and yesterday by name, anything older by its date. For the
    summaries: the fields keep the ISO time, which a model can count with.
    """
    if isinstance(moment, str):
        moment = dt_util.parse_datetime(moment)
    if moment is None:
        return "at an unknown moment"

    local = dt_util.as_local(moment)
    clock = local.strftime("%H:%M")
    days_ago = (dt_util.now().date() - local.date()).days
    if days_ago == 0:
        return f"today at {clock}"
    if days_ago == 1:
        return f"yesterday at {clock}"
    return f"on {local.date().isoformat()} at {clock}"
