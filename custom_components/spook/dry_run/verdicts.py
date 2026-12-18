"""Spook - Your homie. Would this call change this entity, judged by its state.

Home Assistant has no "would this change anything" for an action. The
closest are the `reproduce_state` modules of the domains, which compare a
wanted state with the current one before they call; those act, so they
cannot be asked. This is Spook's own table instead, and every row is a
choice made on purpose. No row, no verdict: `unknown`, never a guess.

A verdict is one of:

- `already`: everything the call asks for is how the entity is now. A
  second run of this call changes nothing.
- `changes`: something differs, with the values before and after.
- `every_run`: the call changes something every time, whatever the state:
  a toggle, a notification. A fact about idempotency on its own.
- `unknown`: with why.

A device can round what it is asked for, a bulb asked for 153 can report
152. The verdict stays factual: that is a change, the next run too. Spook
does not guess a tolerance.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.light import (
    LightEntityCapabilityAttribute,
    LightEntityStateAttribute,
    LightServiceArgument,
)
from homeassistant.components.light.const import (
    DATA_PROFILES,
    ColorMode,
    LightEntityFeature,
)
from homeassistant.components.light.helper import (
    brightness_supported,
    color_supported,
    color_temp_supported,
)
from homeassistant.components.select import SelectEntityCapabilityAttribute
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    STATE_OFF,
    STATE_ON,
)
from homeassistant.core import split_entity_id
from homeassistant.util import slugify

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.core import HomeAssistant, State

ALREADY: Final = "already"
EVERY_RUN: Final = "every_run"

# Actions that change something every time they run, whatever the state.
_EVERY_RUN_ACTIONS: Final = frozenset({"media_play_pause", "toggle"})
# The same, of one domain. The state of a button is when it was last
# pressed, a timer starts over, and media plays from its start again.
_EVERY_RUN_CALLS: Final = frozenset(
    {
        ("button", "press"),
        ("input_button", "press"),
        ("media_player", "play_media"),
        ("timer", "start"),
    }
)

# Actions that start something that then runs by itself, like a cleaning
# round. Running one again while it runs may do nothing, or start over:
# that is the device's to decide, so no verdict by state. Still never safe
# to run just because an automation looked again.
_STARTS_SOMETHING: Final = frozenset(
    {
        ("lawn_mower", "start_mowing"),
        ("vacuum", "start"),
    }
)

# Actions that step from where an entity is. Most stop at the end of their
# range: an input_number at its max stays there, and so does a select_next
# that does not cycle. Spook's own stepping family too: increase_brightness,
# next_preset_mode and the like. Where an entity is decides, so they get a
# verdict by its state, or unknown.
_STEPS: Final = frozenset(
    {
        "decrement",
        "increment",
        "random",
        "select_next",
        "select_previous",
        "volume_down",
        "volume_up",
    }
)
_STEP_PREFIXES: Final = ("decrease_", "increase_", "next_", "previous_")

# What only says something: running it twice says it twice. A notify or
# tts entity it reaches does change: its state is when it last spoke. And so
# does the media player tts.speak plays on.
_SAYS_SOMETHING_DOMAINS: Final = frozenset({"notify", "tts"})
# What a domain that says things also has, that says nothing: clearing the
# cache of spoken audio. What that changes is not known to Spook.
_SAYS_NOTHING_ACTIONS: Final = frozenset({("tts", "clear_cache")})
# What says something and changes no state at all, so it taints nothing.
_SAYS_SOMETHING_ACTIONS: Final = frozenset(
    {
        ("logbook", "log"),
        ("persistent_notification", "create"),
        ("system_log", "write"),
    }
)

# Domains whose turn_on and turn_off come down to the state on or off.
_ON_OFF_DOMAINS: Final = frozenset(
    {
        "automation",
        "fan",
        "humidifier",
        "input_boolean",
        "light",
        "remote",
        "siren",
        "switch",
    }
)

# What a fan is asked for as its preset mode, and the ones it lists.
_PRESET_MODE: Final = "preset_mode"
_PRESET_MODES: Final = "preset_modes"

# What a turn_on or turn_off can ask for besides on or off, judged by the
# attribute that reports it, per domain. Anything else asked for is not
# judged, and the verdict is unknown.
_JUDGED_ATTRIBUTES: Final = {
    "fan": {"percentage": "percentage", "preset_mode": "preset_mode"},
}
# What changes nothing about where an entity ends up.
_NOT_ABOUT_THE_END_STATE: Final = {
    "automation": frozenset({"stop_actions", "skip_condition"}),
    "light": frozenset({LightServiceArgument.TRANSITION}),
}

# What a light can be asked for that Spook judges. The colors are not: a
# light converts between color modes, and what it reports after is its own.
_LIGHT_ATTRIBUTES: Final = frozenset(
    {
        LightServiceArgument.BRIGHTNESS,
        LightServiceArgument.BRIGHTNESS_PCT,
        LightServiceArgument.COLOR_TEMP_KELVIN,
        LightServiceArgument.EFFECT,
    }
)
# A brightness step stops at full, and at off.
_LIGHT_STEPS: Final = frozenset({"brightness_step", "brightness_step_pct"})

# Plain setters: the action, and the field it sets the state to. Each holds
# the value to what the entity says it takes first: a number to its range,
# an option to its options, a text to its length and pattern.
_SETTERS: Final = {
    ("input_number", "set_value"): "value",
    ("input_select", "select_option"): "option",
    ("input_text", "set_value"): "value",
    ("number", "set_value"): "value",
    ("select", "select_option"): "option",
    ("text", "set_value"): "value",
}
_NUMBER_SETTERS: Final = frozenset({"input_number", "number"})
_OPTION_SETTERS: Final = frozenset({"input_select", "select"})
_PICK_FROM_OPTIONS: Final = {"select_first": 0, "select_last": -1}

# What is a number, and the same number however it is written: 40 and
# "40.0". Anything else, like an option or a text, is only the same as
# written: "01" is another option than "1".
_NUMERIC_ATTRIBUTES: Final = frozenset(
    {
        LightEntityStateAttribute.BRIGHTNESS,
        LightEntityStateAttribute.COLOR_TEMP_KELVIN,
        "percentage",
    }
)


def says_something(domain: str, service: str) -> bool:
    """Return whether this action only says something, and changes no state."""
    if (domain, service) in _SAYS_NOTHING_ACTIONS:
        return False
    return domain in _SAYS_SOMETHING_DOMAINS or (domain, service) in (
        _SAYS_SOMETHING_ACTIONS
    )


# Persistent notifications have no state since 2023.6, so dismissing one
# changes nothing a condition or template could read.
_CHANGES_NO_STATE_ACTIONS: Final = _SAYS_SOMETHING_ACTIONS | {
    ("persistent_notification", "dismiss"),
    ("persistent_notification", "dismiss_all"),
}


def changes_no_state(domain: str, service: str) -> bool:
    """Return whether this action changes no state, not even of what it reaches."""
    return (domain, service) in _CHANGES_NO_STATE_ACTIONS


def every_run(domain: str, service: str) -> bool:
    """Return whether this action changes something every time it runs."""
    return (
        service in _EVERY_RUN_ACTIONS
        or (domain, service) in _EVERY_RUN_CALLS
        or says_something(domain, service)
    )


def not_safe_to_repeat(domain: str, service: str) -> bool:
    """Return whether running this action again can do something new.

    What changes something on every run, what steps from where an entity
    is, and what starts something that runs by itself. The linter reads
    this, so a dry run and a check of a draft never disagree on a call.
    """
    return (
        every_run(domain, service)
        or _steps(service)
        or (domain, service) in _STARTS_SOMETHING
    )


# A notification can be a state: shown while something is true, by one
# identity, and taken away once it is not. A persistent notification by its
# ID, a phone by its tag: the companion app's documentation of basic
# notifications, under replacing. A phone still alerts again on a
# replacement, unless it is told to alert once, which only Android reads.
_PERSISTENT_NOTIFICATION: Final = "persistent_notification"
_NOTIFICATION_ID: Final = "notification_id"
_PHONE_PREFIX: Final = "mobile_app_"
_CLEAR_NOTIFICATION: Final = "clear_notification"
_ALERTS_ONCE: Final = "Android"


def _tag(data: dict[str, Any]) -> Any:
    """Return the tag of a phone notification, as written, or None."""
    inner = data.get("data")
    return inner.get("tag") if isinstance(inner, dict) else None


def _phone_os(hass: HomeAssistant, service: str) -> str | None:
    """Return the operating system of the phone a notify action reaches, if known.

    The companion app names its notify action after the device name it
    registered with, and keeps the operating system next to it.
    """
    for entry in hass.config_entries.async_entries("mobile_app"):
        if slugify(f"{_PHONE_PREFIX}{entry.data.get('device_name')}") == service:
            return entry.data.get("os_name")
    return None


def repeat_safe(
    hass: HomeAssistant, domain: str, service: str, data: dict[str, Any] | None
) -> bool:
    """Return whether running this notification again shows nothing new.

    A persistent notification with an ID, and dismissing one. On a phone:
    clearing by a tag, and a tagged one an Android phone alerts about once.
    """
    if not isinstance(data, dict):
        return False
    if domain == _PERSISTENT_NOTIFICATION:
        return service == "dismiss" or (
            service == "create" and data.get(_NOTIFICATION_ID) is not None
        )
    if domain != "notify" or not service.startswith(_PHONE_PREFIX):
        return False
    if _tag(data) is None:
        return False
    if data.get("message") == _CLEAR_NOTIFICATION:
        return True
    return (data.get("data") or {}).get("alert_once") is True and (
        _phone_os(hass, service) == _ALERTS_ONCE
    )


def alerts_again(domain: str, service: str, data: dict[str, Any] | None) -> str | None:
    """Return what a tagged phone notification that is not safe to repeat does."""
    if (
        domain != "notify"
        or not service.startswith(_PHONE_PREFIX)
        or not isinstance(data, dict)
        or (tag := _tag(data)) is None
    ):
        return None
    return (
        f"it replaces the notification with tag {tag} on the phone, and still "
        "alerts again: only an Android phone told alert_once does not"
    )


def notification_text(value: Any) -> str | None:
    """Return a notification field the way Home Assistant stores it: as text."""
    return None if value is None else str(value)


def _judge_persistent_notification(
    hass: HomeAssistant,
    service: str,
    data: dict[str, Any],
    earlier: Mapping[str, dict[str, Any] | None],
) -> str | dict[str, Any]:
    """Return what creating or dismissing a persistent notification by its ID does."""
    # Home Assistant takes the ID, message and title as text, so 1 and "1"
    # are the same one.
    notification_id = notification_text(data.get(_NOTIFICATION_ID))
    message = notification_text(data.get("message"))
    title = notification_text(data.get("title"))
    if notification_id in earlier:
        shown = earlier[notification_id]
    else:
        shown = (hass.data.get(_PERSISTENT_NOTIFICATION) or {}).get(notification_id)
    before = None if shown is None else shown.get("message")
    if service == "dismiss":
        if shown is None:
            return ALREADY
        return {"changes": {"notification": [before, None]}}

    # An earlier step of the run shows it, with text that is not known.
    if shown is not None and "unknown" in shown:
        return unknown(
            "an earlier step shows it with text that is not known, so whether "
            f"this text is new is not known either: {shown['unknown']}"
        )
    if shown is not None and (shown.get("message"), shown.get("title")) == (
        message,
        title,
    ):
        return ALREADY
    return {"changes": {"notification": [before, message]}}


def judge_notification(
    hass: HomeAssistant,
    domain: str,
    service: str,
    data: dict[str, Any],
    earlier: Mapping[str, dict[str, Any] | None] | None = None,
) -> str | dict[str, Any] | None:
    """Return what a notification that is safe to repeat does right now.

    None for any other call. A persistent notification is in Home
    Assistant, so whether it is shown is known. What a phone shows is not.
    `earlier` holds what earlier steps of the run did to persistent
    notifications, by ID; that wins over what is shown now.
    """
    if not repeat_safe(hass, domain, service, data):
        return None

    if domain == _PERSISTENT_NOTIFICATION:
        return _judge_persistent_notification(hass, service, data, earlier or {})

    tag = _tag(data)
    if data.get("message") == _CLEAR_NOTIFICATION:
        return unknown(
            f"it clears the notification with tag {tag}; whether the phone "
            "shows one now, Home Assistant does not know. A second run "
            "changes nothing"
        )
    return unknown(
        f"it replaces the notification with tag {tag} and alerts once; whether "
        "the phone shows it now, Home Assistant does not know. A second run "
        "changes nothing"
    )


def can_refuse(domain: str, service: str, data: dict[str, Any] | None) -> bool:
    """Return whether this action can refuse an entity, by what the entity takes.

    `data` is None when it is not known: a fan can then be asked for a
    preset mode it does not have.
    """
    if (domain, service) in _SETTERS:
        return True
    return (domain, service) == ("fan", "turn_on") and (
        data is None or _PRESET_MODE in data
    )


def _steps(service: str) -> bool:
    """Return whether this action steps from where an entity is."""
    return service in _STEPS or service.startswith(_STEP_PREFIXES)


def unknown(why: str) -> dict[str, str]:
    """Return the verdict that cannot be given, with why."""
    return {"unknown": why}


def _same(before: Any, after: Any, *, numeric: bool) -> bool:
    """Return whether two values are the same, numbers by their value."""
    if numeric:
        try:
            return float(before) == float(after)
        except TypeError, ValueError:
            pass
    return str(before) == str(after)


def _changes(
    state: State, wanted: dict[str, Any], *, numeric_state: bool = False
) -> str | dict[str, Any]:
    """Return `already`, or what differs between the state and what is wanted.

    The state is compared as a number with `numeric_state`, an attribute
    when it is one of the numeric ones; anything else exactly as written.
    """
    differs: dict[str, list[Any]] = {}
    for key, after in wanted.items():
        if key == "state":
            before, numeric = state.state, numeric_state
        else:
            before, numeric = state.attributes.get(key), key in _NUMERIC_ATTRIBUTES
        if before is None or not _same(before, after, numeric=numeric):
            differs[key] = [before, after]
    return {"changes": differs} if differs else ALREADY


# pylint: disable-next=too-many-return-statements
def judge(  # noqa: PLR0911
    hass: HomeAssistant, domain: str, service: str, data: dict[str, Any], state: State
) -> str | dict[str, Any]:
    """Return what this call would do to this entity, judged by its state now.

    `data` is the call's data as rendered, without what it targets.
    """
    if every_run(domain, service):
        return EVERY_RUN

    acting = _acting_domain(state, domain, service, data)
    if isinstance(acting, dict):
        return acting
    domain = acting

    if (domain, service) in _SETTERS:
        return _judge_setter(state, domain, data, _SETTERS[domain, service])

    if _steps(service):
        return _judge_step(state, domain, service, data)

    if service in _PICK_FROM_OPTIONS and domain in ("input_select", "select"):
        options = state.attributes.get(SelectEntityCapabilityAttribute.OPTIONS)
        if not options:
            return unknown(f"{state.entity_id} lists no options")
        return _changes(state, {"state": options[_PICK_FROM_OPTIONS[service]]})

    if domain in _ON_OFF_DOMAINS and service in ("turn_on", "turn_off"):
        if domain == "light":
            return _judge_light(hass, state, service, data)
        return _judge_on_off(state, domain, service, data)

    return unknown(f"Spook has no rule for {domain}.{service} yet")


def _acting_domain(
    state: State, domain: str, service: str, data: dict[str, Any]
) -> str | dict[str, str]:
    """Return the domain whose action acts on this entity, or why it is not known."""
    # A group hands the call on to its members, and what it reports is all
    # of them together: a light group is on while one lamp is.
    if isinstance(state.attributes.get(ATTR_ENTITY_ID), list):
        return unknown(
            f"{state.entity_id} is a group: Home Assistant hands the call on "
            "to its members, each as it is"
        )

    entity_domain = split_entity_id(state.entity_id)[0]

    # Home Assistant's own turn_on and turn_off hand each entity to the
    # turn_on or turn_off of its own domain, data and all. That data goes
    # through that domain's own schema there, which is not judged here.
    if domain == "homeassistant" and service in ("turn_on", "turn_off"):
        if data:
            return unknown(
                f"homeassistant.{service} hands its data on to "
                f"{entity_domain}.{service}, which Spook does not judge"
            )
        return entity_domain

    if domain != entity_domain:
        return unknown(
            f"{state.entity_id} is no {domain} entity; what {domain}.{service} "
            "does with it is up to the action"
        )
    return domain


class MayRefuse(Exception):  # noqa: N818 - it says what happened
    """Whether the action refuses the entity is not known."""

    def __init__(self, why: str) -> None:
        """Keep why, in words."""
        super().__init__(why)
        self.why = why


def refusal(
    domain: str, service: str, data: dict[str, Any], state: State
) -> tuple[str, bool] | None:
    """Return why the action refuses this entity, and whether that always stops.

    A number outside the range of an input_number is invalid data, which
    stops a run also with continue_on_error. Outside the range of a number,
    or an option that is not one, is an error continue_on_error passes over.
    None when it does not refuse, or the entity does not say enough.
    Raises `MayRefuse` where not saying enough leaves it open.
    """
    if (domain, service) == ("fan", "turn_on"):
        return _fan_refusal(data, state)
    if (domain, service) == ("text", "set_value") and not _text_is_taken(
        state, data.get("value")
    ):
        # A text entity refuses a value too long, too short or off its
        # pattern, with an error that stops the run. An input_text quietly
        # leaves it alone.
        why = (
            f"{state.entity_id} may refuse this text: it says nothing of what "
            "it takes, or the text is too long, too short or off its pattern"
        )
        raise MayRefuse(why)
    if (
        domain == "input_number"
        and service in ("increment", "decrement")
        and data.get("amount") is not None
    ):
        # Spook's own increment refuses an amount that is not a multiple of
        # the step, an error that stops the run.
        why = (
            f"{domain}.{service} refuses an amount that is not a multiple of "
            "the step, which Spook does not judge yet"
        )
        raise MayRefuse(why)
    if (domain, service) not in _SETTERS:
        return None

    attributes = state.attributes
    if domain in _NUMBER_SETTERS:
        value = data.get("value")
        try:
            outside = not (
                float(attributes["min"]) <= float(value) <= float(attributes["max"])
            )
        except KeyError, TypeError, ValueError:
            return None
        if outside:
            message = (
                f"{value} is outside the range of {state.entity_id}, "
                f"{attributes['min']} to {attributes['max']}."
            )
            return message, domain == "input_number"

    if domain in _OPTION_SETTERS:
        options = attributes.get(SelectEntityCapabilityAttribute.OPTIONS)
        if isinstance(options, list) and data.get("option") not in options:
            message = f"{data.get('option')} is not an option of {state.entity_id}."
            return message, False
    return None


def _fan_refusal(data: dict[str, Any], state: State) -> tuple[str, bool] | None:
    """Return why a fan refuses to turn on with this preset mode, if it does.

    The fan checks the preset mode before it turns on, and raises an error
    continue_on_error passes over. It holds it to its preset modes, which
    it only reports when it supports speeds or preset modes.
    """
    if (preset_mode := data.get(_PRESET_MODE)) is None:
        return None
    if _PRESET_MODES not in state.attributes:
        why = (
            f"{state.entity_id} does not report its preset modes, so whether "
            f"it takes {preset_mode} is not known"
        )
        raise MayRefuse(why)

    preset_modes = state.attributes[_PRESET_MODES]
    if isinstance(preset_modes, list) and preset_mode in preset_modes:
        return None
    message = f"{preset_mode} is not a preset mode of {state.entity_id}."
    return message, False


def _judge_setter(state: State, domain: str, data: dict[str, Any], field: str) -> Any:
    """Return what a plain setter does: the state becomes the value asked for.

    Only when the entity says what it takes; `refusal` has held the value to
    that already, except a text, which Home Assistant quietly leaves alone.
    """
    if field not in data:
        return unknown(f"the call gives no {field}")

    attributes = state.attributes
    if domain in _NUMBER_SETTERS and not {"min", "max"} <= set(attributes):
        return unknown(f"{state.entity_id} does not say its range")
    if domain in _OPTION_SETTERS and not isinstance(
        attributes.get(SelectEntityCapabilityAttribute.OPTIONS), list
    ):
        return unknown(f"{state.entity_id} does not list its options")
    if domain in ("input_text", "text") and not _text_is_taken(state, data[field]):
        return unknown(
            f"{state.entity_id} may not take this text: it says nothing of "
            "what it takes, or the text is too long, too short or off its pattern"
        )
    return _changes(
        state, {"state": data[field]}, numeric_state=domain in _NUMBER_SETTERS
    )


def _judge_step(
    state: State, domain: str, service: str, data: dict[str, Any]
) -> str | dict[str, Any]:
    """Return what a step does, where Spook knows how far it goes.

    An input_number steps by its step and stops at its range. A select that
    cycles through more than one option always moves on. The rest stop
    somewhere Spook does not know, so they are unknown.
    """
    if domain == "input_number" and service in ("increment", "decrement"):
        # Spook's own increment and decrement take an amount and can cycle
        # round: how far that goes is not judged yet.
        if data.get("cycle") or data.get("amount") is not None:
            return unknown(
                f"{domain}.{service} with an amount or cycle is not judged yet"
            )
        attributes = state.attributes
        try:
            value = float(state.state)
            step = float(attributes["step"])
            stepped = (
                min(value + step, float(attributes["max"]))
                if service == "increment"
                else max(value - step, float(attributes["min"]))
            )
        except KeyError, TypeError, ValueError:
            return unknown(f"{state.entity_id} does not say its value, step and range")
        return _changes(state, {"state": stepped}, numeric_state=True)

    if (
        domain in _OPTION_SETTERS
        and service in ("select_next", "select_previous")
        and data.get("cycle") is True
    ):
        # Two options with the same label would let it move on to the same.
        options = state.attributes.get(SelectEntityCapabilityAttribute.OPTIONS)
        if (
            isinstance(options, list)
            and len(set(options)) == len(options) > 1
            and state.state in options
        ):
            return EVERY_RUN

    return unknown(
        f"{domain}.{service} steps from where {state.entity_id} is, and stops "
        "at the end of its range, which Spook does not judge yet"
    )


def _text_is_taken(state: State, value: Any) -> bool:
    """Return whether a text entity says it takes this text as it is."""
    attributes = state.attributes
    try:
        text = str(value)
        if not int(attributes["min"]) <= len(text) <= int(attributes["max"]):
            return False
        pattern = attributes.get("pattern")
        return not pattern or re.match(pattern, text) is not None
    except KeyError, TypeError, ValueError, re.error:
        return False


def _not_judged(domain: str, data: dict[str, Any], judged: set[str]) -> str | None:
    """Return the first thing the call asks for that Spook does not judge."""
    ignored = _NOT_ABOUT_THE_END_STATE.get(domain, frozenset())
    for key in sorted(data):
        if key not in judged and key not in ignored:
            return key
    return None


def _judge_on_off(
    state: State, domain: str, service: str, data: dict[str, Any]
) -> str | dict[str, Any]:
    """Return what turning an on and off kind of entity on or off does."""
    attributes = _JUDGED_ATTRIBUTES.get(domain, {}) if service == "turn_on" else {}
    if (key := _not_judged(domain, data, set(attributes))) is not None:
        return unknown(f"it asks for {key}, which Spook does not judge yet")

    wanted: dict[str, Any] = {"state": STATE_ON if service == "turn_on" else STATE_OFF}
    for key, attribute in attributes.items():
        if key in data:
            wanted[attribute] = data[key]
    return _changes(state, wanted)


# pylint: disable-next=too-many-return-statements
def _judge_light(  # noqa: PLR0911
    hass: HomeAssistant, state: State, service: str, data: dict[str, Any]
) -> str | dict[str, Any]:
    """Return what turning a light on or off does.

    `data` is what the schema of light.turn_on makes of it, where there is
    one: a percentage is a brightness by then, and clamped. Only what the
    light supports counts: Home Assistant leaves out the rest before the
    light gets the call.
    """
    # Home Assistant leaves out a flash for a light that cannot flash.
    features = int(state.attributes.get(ATTR_SUPPORTED_FEATURES) or 0)
    if not features & LightEntityFeature.FLASH:
        data = {
            key: value
            for key, value in data.items()
            if key != LightServiceArgument.FLASH
        }
    elif LightServiceArgument.FLASH in data:
        return EVERY_RUN
    if _LIGHT_STEPS.intersection(data):
        return unknown(
            "it steps the brightness, which stops at full and at off; "
            "Spook does not judge that yet"
        )

    judged = set(_LIGHT_ATTRIBUTES) if service == "turn_on" else set()
    if (key := _not_judged("light", data, judged)) is not None:
        return unknown(f"it asks for {key}, which Spook does not judge yet")

    brightness: int | None = None
    if service == "turn_on":
        try:
            brightness = _brightness_asked(data)
        except TypeError, ValueError:
            return unknown("the brightness it asks for is no number")

        # Home Assistant turns a light off when it is asked for no brightness.
        if brightness == 0:
            service = "turn_off"

    if service == "turn_off":
        return _changes(state, {"state": STATE_OFF})

    if _default_profile_applies(hass, state, data):
        return unknown("a default light profile applies to it")

    return _judge_light_on(state, data, brightness)


def _brightness_asked(data: dict[str, Any]) -> int | None:
    """Return the brightness a call asks for, the way light.turn_on works it out.

    A percentage wins over a brightness, rounded like Home Assistant rounds
    it, and a brightness is clamped to what a light takes.
    """
    if (percentage := data.get(LightServiceArgument.BRIGHTNESS_PCT)) is not None:
        return round(255 * float(percentage) / 100)
    if (brightness := data.get(LightServiceArgument.BRIGHTNESS)) is not None:
        return max(0, min(255, int(float(brightness))))
    return None


def _judge_light_on(
    state: State, data: dict[str, Any], brightness: int | None
) -> str | dict[str, Any]:
    """Return what turning a light on does, for what the light supports."""
    modes = (
        state.attributes.get(LightEntityCapabilityAttribute.SUPPORTED_COLOR_MODES) or ()
    )
    features = state.attributes.get(ATTR_SUPPORTED_FEATURES) or 0

    wanted: dict[str, Any] = {"state": STATE_ON}
    if brightness is not None and brightness_supported(modes):
        wanted[LightEntityStateAttribute.BRIGHTNESS] = brightness

    if (kelvin := data.get(LightServiceArgument.COLOR_TEMP_KELVIN)) is not None:
        if not color_temp_supported(modes):
            # Home Assistant turns it into a color for a light that has
            # colors, and leaves it out for one that has none.
            if ColorMode.RGBWW in modes or color_supported(modes):
                return unknown(
                    "it asks for a color temperature, which Home Assistant "
                    "turns into a color for this light"
                )
        elif not _within_kelvin_range(state, kelvin):
            return unknown("the color temperature is outside what the light reports")
        else:
            wanted[LightEntityStateAttribute.COLOR_TEMP_KELVIN] = kelvin

    # Home Assistant leaves out an effect for a light without effects.
    if (
        LightServiceArgument.EFFECT in data
        and int(features) & LightEntityFeature.EFFECT
    ):
        wanted[LightEntityStateAttribute.EFFECT] = data[LightServiceArgument.EFFECT]

    return _changes(state, wanted)


def _within_kelvin_range(state: State, kelvin: Any) -> bool:
    """Return whether a light says it takes this color temperature as it is."""
    try:
        return (
            float(
                state.attributes[LightEntityCapabilityAttribute.MIN_COLOR_TEMP_KELVIN]
            )
            <= float(kelvin)
            <= float(
                state.attributes[LightEntityCapabilityAttribute.MAX_COLOR_TEMP_KELVIN]
            )
        )
    except KeyError, TypeError, ValueError:
        return False


def _default_profile_applies(
    hass: HomeAssistant, state: State, data: dict[str, Any]
) -> bool:
    """Return whether a default light profile fills in what a call leaves open.

    It does for a call to an off light, or one without data, and what it
    holds is the profile's, not the call's. To a light that is on, a call
    with data only gets the profile's transition, which ends up nowhere.
    """
    if state.state == STATE_ON and data:
        return False
    if (profiles := hass.data.get(DATA_PROFILES)) is None:
        return False
    return any(
        f"{name}.default" in profiles.data
        for name in (state.entity_id, "group.all_lights")
    )
