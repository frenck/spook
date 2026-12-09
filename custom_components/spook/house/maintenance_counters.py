"""Spook - Your homie. What a device says itself about the maintenance it needs.

A robot vacuum knows how many hours its filter has left. A cooker hood
knows when it wants a clean. A reminder every 30 days knows neither: it
nags while the filter is fine, and is quiet while it is clogged. So a
device's own counters come first, and a fixed interval only when it has
none.

A counter is one of two things, by its name or entity ID, in whole words:

- A binary sensor about maintenance, a filter or a brush: on means due,
  like `binary_sensor.cooker_hood_onderhoud_nodig`.
- A sensor about those that counts down, by a word like left or remaining,
  or by being a duration: below one means used up, whatever the unit. Like
  the filter, brush and sensor time left of a Roborock.

A level that counts up, like how full a waste drawer is, is neither: what
full means differs per device.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Final

from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import split_entity_id

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, State

_BINARY_SENSOR: Final = "binary_sensor"
_SENSOR: Final = "sensor"

# What the part or the job is called. In English, Dutch and German.
_ABOUT: Final = (
    "filter",
    "filters",
    "brush",
    "brushes",
    "borstel",
    "bürste",
    "maintenance",
    "onderhoud",
    "wartung",
    "consumable",
    "consumables",
    "descale",
    "descaling",
    "ontkalken",
    "entkalken",
)

# What says a sensor counts down to the moment it is due.
_COUNTS_DOWN: Final = (
    "left",
    "remaining",
    "resterend",
    "resterende",
    "verbleibend",
    "restzeit",
    "life",
    "levensduur",
    "lebensdauer",
)

_DURATION: Final = "duration"

# Enough to show what was found, not every sensor of a busy house.
_MAX_IN_HOUSE: Final = 10


def _has_a_word(text: str, words: tuple[str, ...]) -> bool:
    """Return whether a text holds one of the words, as a whole word."""
    text = text.casefold().replace("_", " ")
    return any(re.search(rf"\b{re.escape(word)}\b", text) for word in words)


def about_maintenance(text: str) -> bool:
    """Return whether a text is about maintenance: a filter, a brush, a chore."""
    return _has_a_word(text, (*_ABOUT, "chore", "chores"))


def is_counter(state: State) -> bool:
    """Return whether an entity tells when maintenance is due."""
    domain = split_entity_id(state.entity_id)[0]
    said = f"{state.entity_id} {state.name}"
    if domain not in (_BINARY_SENSOR, _SENSOR) or not _has_a_word(said, _ABOUT):
        return False
    if domain == _BINARY_SENSOR:
        return True

    counts_down = _has_a_word(said, _COUNTS_DOWN) or (
        state.attributes.get("device_class") == _DURATION
    )
    if not counts_down:
        return False

    # Unavailable now says nothing about what it counts; anything else has
    # to be a number to be counted down.
    if state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN):
        return True
    try:
        float(state.state)
    except ValueError:
        return False
    return True


def counters_in_house(hass: HomeAssistant) -> list[State]:
    """Return the counters of the whole house, the first few by entity ID."""
    found = [
        state
        for state in hass.states.async_all((_BINARY_SENSOR, _SENSOR))
        if is_counter(state)
    ]
    return sorted(found, key=lambda state: state.entity_id)[:_MAX_IN_HOUSE]
