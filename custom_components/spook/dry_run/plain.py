"""Spook - Your homie. Values of a dry run, plain enough for an answer."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any

from homeassistant.core import State

from .unknown import Unknown
from .why import not_said


# One return per kind of value.
# pylint: disable-next=too-many-return-statements
def plain(value: Any) -> Any:  # noqa: PLR0911
    """Return a value as JSON can hold it, and an unknown one in words.

    A state is its state: the whole object, attributes and all, is more than
    an answer needs.
    """
    if isinstance(value, Unknown):
        return not_said(value.reason)
    if isinstance(value, dict):
        return {str(key): plain(inner) for key, inner in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [plain(inner) for inner in value]
    if isinstance(value, State):
        return value.state
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return value.total_seconds()
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    return str(value)
