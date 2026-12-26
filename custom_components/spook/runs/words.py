"""Spook - Your homie. Triggers and conditions in words, with no secrets in them."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import valid_entity_id
from homeassistant.helpers.template import is_template_string

from .calls import as_list
from .investigation import FROM_TRACE, name_of, sources

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

_TOP_LEVEL_CONDITION: Final = re.compile(r"condition/(\d+)")


# What of a trigger, a condition or its result an answer may show. A
# trigger or condition as written can hold a secret, like the ID of a
# webhook that anyone who knows it can call, or a template with one in it.
# So only these, and nothing else.
_SHOWN: Final = frozenset(
    {
        "above",
        "after",
        "alias",
        "at",
        "attribute",
        "before",
        "below",
        "condition",
        "conditions",
        "device_id",
        "entity_id",
        "event",
        "event_type",
        "for",
        "from",
        "id",
        "match",
        "not_from",
        "not_to",
        "offset",
        "platform",
        "result",
        "state",
        "to",
        "trigger",
        "wanted_state",
        "weekday",
        "zone",
        # The parts of a duration, like the `for` of a trigger.
        "days",
        "hours",
        "minutes",
        "seconds",
        "milliseconds",
    }
)

# What stands in for a template.
_A_TEMPLATE: Final = "(a template)"

# Parts of a finding that come from a configuration or a trace as written.
_AS_WRITTEN: Final = ("condition", "triggers", "result", "reason")


def shown(value: Any) -> Any:
    """Return a trigger, condition or result with only what may be shown.

    Nested conditions, like the ones of an `and`, the same way. A template
    is never shown, wherever it sits, also as a condition of its own: it
    can read anything.
    """
    if isinstance(value, str) and is_template_string(value):
        return _A_TEMPLATE
    if isinstance(value, list):
        return [shown(item) for item in value]
    if not isinstance(value, dict):
        return value
    return {key: shown(item) for key, item in value.items() if key in _SHOWN}


def make_finding(
    kind: str, detail: str, rests_on: Iterable[str], **extra: Any
) -> JsonObjectType:
    """Return one finding, and what it rests on."""
    for key in _AS_WRITTEN:
        if key in extra:
            extra[key] = shown(extra[key])
    return {"finding": kind, **extra, "detail": detail, "rests_on": sources(rests_on)}


def _number(value: Any) -> float | None:
    """Return a state or a configured limit as a number, None if it is none."""
    if isinstance(value, bool):
        return None
    try:
        return float(value)
    except TypeError, ValueError:
        return None


def missed_by_trigger(
    trigger: dict[str, Any],
    before: str | None,
    states: list[str | None],
    *,
    complete: bool = True,
) -> dict[str, Any] | None:
    """Return what a trigger waited for that a watched entity never did.

    The states it did not get to, or the limit it did not pass. Only for
    what can be read without running anything: a template or another entity
    as a limit is left alone. So is a trigger on an attribute, or on what a
    template makes of the state: the history holds the state only. And a
    "never" needs all of the window read.
    """
    if not complete or "attribute" in trigger or "value_template" in trigger:
        return None
    if platform_of(trigger) == "state":
        return _missed_state(trigger, states)
    return _missed_limit(trigger, _numbers_of([before, *states]))


def _missed_state(
    trigger: dict[str, Any], states: list[str | None]
) -> dict[str, Any] | None:
    """Return the states a state trigger waits for, when none was reached."""
    wanted = [str(to) for to in as_list(trigger.get("to"))]
    # A template says what it waits for only once it renders.
    if (
        not wanted
        or any(is_template_string(to) for to in wanted)
        or any(state in wanted for state in states)
    ):
        return None
    return {"to": wanted}


def _missed_limit(
    trigger: dict[str, Any], numbers: list[float]
) -> dict[str, Any] | None:
    """Return the limit a numeric state trigger waits for, when never passed."""
    if not numbers:
        return None
    above, below = _number(trigger.get("above")), _number(trigger.get("below"))
    if above is not None and max(numbers) <= above:
        return {"above": trigger["above"]}
    if below is not None and min(numbers) >= below:
        return {"below": trigger["below"]}
    return None


def _numbers_of(states: list[str | None]) -> list[float]:
    """Return the states that are numbers."""
    return [number for state in states if (number := _number(state)) is not None]


def describe_reached(
    trigger: dict[str, Any],
    name: str,
    before: str | None,
    states: list[str | None],
    *,
    complete: bool = True,
) -> JsonObjectType:
    """Return whether a watched entity got where a state trigger waits for it."""
    reached: JsonObjectType = {}
    if (
        complete
        and "attribute" not in trigger
        and "value_template" not in trigger
        and platform_of(trigger) != "state"
        and (numbers := _numbers_of([before, *states]))
    ):
        reached |= {"lowest": min(numbers), "highest": max(numbers)}

    missed = missed_by_trigger(trigger, before, states, complete=complete)
    if missed is None:
        return reached
    if "to" in missed:
        return {"deduction": f"{name} never became {' or '.join(missed['to'])}"}
    [(side, limit)] = missed.items()
    return {**reached, "deduction": f"{name} never went {side} {limit}"}


def _said(value: Any) -> str:
    """Return a value from a shown configuration as words.

    The words are made from what `shown` left, so a template is never in
    them: it is only ever said to be one.
    """
    if isinstance(value, dict):
        return " and ".join(f"{_said(amount)} {unit}" for unit, amount in value.items())
    return "a template" if value == _A_TEMPLATE else str(value)


def _names(hass: HomeAssistant, entity_ids: Any) -> list[str]:
    """Return the names of the entities a configuration names."""
    return [
        _said(entity_id) if entity_id == _A_TEMPLATE else name_of(hass, entity_id)
        for entity_id in as_list(entity_ids)
    ]


def _either(values: Any) -> str:
    """Return one value, or several as alternatives."""
    return " or ".join(_said(value) for value in as_list(values))


def _between(config: dict[str, Any], above: str, below: str) -> str:
    """Return the limits of a numeric state, or the times of a time condition."""
    limits = [
        f"{word} {_said(config[key])}"
        for key, word in ((above, "above"), (below, "below"))
        if config.get(key) is not None
    ]
    return " and ".join(limits)


def _clock(value: Any) -> str:
    """Return a time from a trace, which keeps it as text or as an object."""
    if isinstance(value, dict):
        value = value.get("isoformat", value)
    return str(value)[:5]


def _when(config: dict[str, Any]) -> str:
    """Return the after, before and weekdays of a time or sun condition."""
    when = [
        f"{key} {_said(config[key])}" for key in ("after", "before") if key in config
    ]
    if "weekday" in config:
        when.append(f"on {_either(config['weekday'])}")
    return f" ({', '.join(when)})" if when else ""


def _state_condition(hass: HomeAssistant, condition: dict[str, Any]) -> str:
    """Return a state condition in words."""
    entities = " and ".join(_names(hass, condition.get(ATTR_ENTITY_ID)))
    if attribute := condition.get("attribute"):
        entities = f"the {_said(attribute)} of {entities}"
    return f"the condition that {entities} is {_either(condition.get('state'))}"


def _numeric_state_condition(hass: HomeAssistant, condition: dict[str, Any]) -> str:
    """Return a numeric state condition in words."""
    entities = " and ".join(_names(hass, condition.get(ATTR_ENTITY_ID)))
    return f"the condition that {entities} is {_between(condition, 'above', 'below')}"


_CONDITION_WORDS: Final[dict[str, Callable[[HomeAssistant, dict[str, Any]], str]]] = {
    "state": _state_condition,
    "numeric_state": _numeric_state_condition,
    "time": lambda _hass, condition: f"the time condition{_when(condition)}",
    "sun": lambda _hass, condition: f"the sun condition{_when(condition)}",
    "template": lambda _hass, _condition: "a template",
    "and": lambda _hass, _condition: "the and of its conditions",
    "or": lambda _hass, _condition: "the or of its conditions",
    "not": lambda _hass, _condition: "the not of its conditions",
}


def describe_condition(hass: HomeAssistant, condition: Any) -> str:
    """Return a condition in a few words, the way somebody would say it."""
    if isinstance(condition, str):
        return "a template"
    if not isinstance(condition, dict):
        return "a condition"

    condition = shown(condition)
    kind = condition.get("condition")
    if (words := _CONDITION_WORDS.get(str(kind))) is None:
        return f"the {kind} condition"
    return words(hass, condition)


def seen_in(
    condition: Any, steps: list[dict[str, Any]], path: str
) -> dict[str, Any] | None:
    """Return what a condition saw when it said no, if its trace kept that.

    The entity and the state it had then, or the time it was. The path is
    where the condition itself is in the trace.
    """
    if not isinstance(condition, dict):
        return None

    entity_ids = as_list(condition.get(ATTR_ENTITY_ID))
    for step in steps:
        at = str(step.get("path", ""))
        result = step.get("result") or {}
        if not at.startswith(path) or result.get("result") is not False:
            continue
        if (
            "state" in result
            and (matched := re.search(r"/entity_id/(\d+)$", at)) is not None
        ):
            position = int(matched.group(1))
            if position < len(entity_ids) and not is_template_string(
                str(entity_ids[position])
            ):
                return {ATTR_ENTITY_ID: entity_ids[position], "state": result["state"]}
        if "now_time" in result:
            return {"time": _clock(result["now_time"])}
    return None


def _observed(
    hass: HomeAssistant, condition: Any, steps: list[dict[str, Any]], index: int
) -> str | None:
    """Return what a condition saw when it said no, in words."""
    if (seen := seen_in(condition, steps, f"condition/{index}")) is None:
        return None
    if "time" in seen:
        return f"it was {seen['time']}"
    return f"{name_of(hass, seen[ATTR_ENTITY_ID])} was {seen['state']}"


def condition_said_no(
    hass: HomeAssistant,
    extended: dict[str, Any],
    steps: list[dict[str, Any]],
    when: str,
    trace_id: str,
) -> JsonObjectType:
    """Return which condition turned a run down, in words, as its trace says."""
    config = extended.get("config") or {}
    conditions = as_list(config.get("conditions", config.get("condition")))
    for step in steps:
        if (
            matched := _TOP_LEVEL_CONDITION.fullmatch(str(step.get("path", "")))
        ) is None or (step.get("result") or {}).get("result") is not False:
            continue

        index = int(matched.group(1))
        condition = conditions[index] if index < len(conditions) else None
        detail = f"It ran, but {describe_condition(hass, condition)} said no"
        if (observed := _observed(hass, condition, steps, index)) is not None:
            detail += f": {observed}"
        return make_finding(
            "condition_said_no",
            f"{detail}.",
            {FROM_TRACE},
            when=when,
            condition=condition,
            at_step=step["path"],
            result=step.get("result"),
            trace_id=trace_id,
        )

    return make_finding(
        "condition_said_no",
        "It ran, but its conditions said no.",
        {FROM_TRACE},
        when=when,
        trace_id=trace_id,
    )


def _state_words(state: Any) -> str:
    """Return what reaching a state is called."""
    if state in ("on", "off"):
        return f"turn {state}"
    return f"become {_said(state)}"


def _state_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a state trigger waits for."""
    entities = " or ".join(_names(hass, trigger.get(ATTR_ENTITY_ID)))
    to, came_from = trigger.get("to"), trigger.get("from")
    if to is not None and came_from is not None:
        words = f"{entities} to go from {_either(came_from)} to {_either(to)}"
    elif to is not None:
        words = (
            f"{entities} to {' or '.join(_state_words(state) for state in as_list(to))}"
        )
    elif came_from is not None:
        words = f"{entities} to change from {_either(came_from)}"
    else:
        words = f"{entities} to change"

    if (duration := trigger.get("for")) is not None:
        words += f" for {_said(duration)}"
    return words


def _numeric_state_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a numeric state trigger waits for."""
    entities = " or ".join(_names(hass, trigger.get(ATTR_ENTITY_ID)))
    return f"{entities} to go {_between(trigger, 'above', 'below')}"


def _time_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a time trigger waits for: a time, or the time an entity holds."""
    times = [
        name_of(hass, at) if isinstance(at, str) and valid_entity_id(at) else _said(at)
        for at in as_list(trigger.get("at"))
    ]
    return f"the time to be {' or '.join(times)}"


def _sun_trigger(_hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a sun trigger waits for."""
    offset = f" (offset {_said(trigger['offset'])})" if trigger.get("offset") else ""
    return f"{trigger.get('event', 'the sun')}{offset}"


def _home_assistant_trigger(_hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a trigger on Home Assistant itself waits for."""
    if trigger.get("event") == "shutdown":
        return "Home Assistant to shut down"
    return "Home Assistant to start"


_TRIGGER_WORDS: Final[dict[str, Callable[[HomeAssistant, dict[str, Any]], str]]] = {
    "state": _state_trigger,
    "numeric_state": _numeric_state_trigger,
    "time": _time_trigger,
    "sun": _sun_trigger,
    "homeassistant": _home_assistant_trigger,
    "event": lambda _hass, trigger: f"the event {_either(trigger.get('event_type'))}",
    "template": lambda _hass, _trigger: "a template to turn true",
    "time_pattern": lambda _hass, _trigger: "a time pattern",
}


def describe_trigger(hass: HomeAssistant, trigger: dict[str, Any]) -> str:
    """Return what a trigger waits for, in a few words."""
    trigger = shown(trigger)
    platform = platform_of(trigger)
    if (words := _TRIGGER_WORDS.get(str(platform))) is None:
        return f"a {platform} trigger"
    return words(hass, trigger)


def platform_of(trigger: dict[str, Any]) -> str | None:
    """Return what kind of trigger a trigger is."""
    return trigger.get("trigger", trigger.get("platform"))
