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
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import split_entity_id
from homeassistant.helpers import entity_registry as er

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


def counters_of_device(hass: HomeAssistant, entity_id: str) -> list[State]:
    """Return the counters on the device of an entity, by entity ID.

    Diagnostic ones too: that is where most integrations put them.
    """
    registry = er.async_get(hass)
    if (entry := registry.async_get(entity_id)) is None or entry.device_id is None:
        return []

    found = [
        state
        for other in er.async_entries_for_device(registry, entry.device_id)
        if (state := hass.states.get(other.entity_id)) is not None and is_counter(state)
    ]
    return sorted(found, key=lambda state: state.entity_id)


def counters_in_house(hass: HomeAssistant) -> list[State]:
    """Return the counters of the whole house, the first few by entity ID."""
    found = [
        state
        for state in hass.states.async_all((_BINARY_SENSOR, _SENSOR))
        if is_counter(state)
    ]
    return sorted(found, key=lambda state: state.entity_id)[:_MAX_IN_HOUSE]


def counters_draft(name: str, counters: list[State]) -> dict[str, Any]:
    """Return an automation that raises a repair while a counter says it is due.

    Idempotent: every time, it looks at every counter, raises a repair for
    each that is due and removes the one of each that is not. A repair is
    what needs fixing in Home Assistant, and stays until it is: no
    notification that is swiped away and forgotten.
    """
    binaries = [
        state.entity_id
        for state in counters
        if split_entity_id(state.entity_id)[0] == _BINARY_SENSOR
    ]
    down = [
        state.entity_id
        for state in counters
        if split_entity_id(state.entity_id)[0] == _SENSOR
    ]

    triggers: list[dict[str, Any]] = []
    if binaries:
        # A change of state only, not of an attribute.
        triggers.append({"trigger": "state", "entity_id": binaries, "to": None})
    if down:
        triggers += [
            {"trigger": "numeric_state", "entity_id": down, "below": 1},
            {"trigger": "numeric_state", "entity_id": down, "above": 1},
        ]
    triggers += [
        {"trigger": "homeassistant", "event": "start"},
        {"trigger": "event", "event_type": "automation_reloaded"},
    ]

    issue_id = "maintenance_{{ repeat.item | slugify }}"
    return {
        "alias": f"{name} needs maintenance",
        "description": (
            f"Idempotent. Raises a repair for each part of {name} its own "
            "counters say is due, and removes it once the counter is reset. "
            "Looks again after a restart or a reload."
        ),
        "mode": "queued",
        "max_exceeded": "silent",
        "triggers": triggers,
        "actions": [
            {
                "repeat": {
                    "for_each": [state.entity_id for state in counters],
                    "sequence": [
                        {
                            "choose": [
                                {
                                    "alias": "Due: raise a repair",
                                    "conditions": [
                                        {
                                            "condition": "template",
                                            "value_template": (
                                                "{{ is_state(repeat.item, 'on') "
                                                "or (states(repeat.item) | is_number "
                                                "and states(repeat.item) | float < 1) }}"
                                            ),
                                        }
                                    ],
                                    "sequence": [
                                        {
                                            "action": "repairs.create",
                                            "data": {
                                                "issue_id": issue_id,
                                                "title": (
                                                    "{{ state_attr(repeat.item, "
                                                    "'friendly_name') }}: due"
                                                ),
                                                "description": (
                                                    f"{name} says this part is "
                                                    "due. Reset its counter once "
                                                    "done, and this repair goes "
                                                    "away by itself."
                                                ),
                                            },
                                        }
                                    ],
                                },
                                # One that is down is no part that is fine:
                                # its repair stays until it says so.
                                {
                                    "alias": "Fine: remove the repair",
                                    "conditions": [
                                        {
                                            "condition": "template",
                                            "value_template": (
                                                "{{ has_value(repeat.item) }}"
                                            ),
                                        }
                                    ],
                                    "sequence": [
                                        {
                                            "action": "repairs.remove",
                                            "data": {"issue_id": issue_id},
                                        }
                                    ],
                                },
                            ]
                        }
                    ],
                }
            }
        ],
    }
