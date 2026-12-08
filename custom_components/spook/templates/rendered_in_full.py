"""Spook - Your homie. What of an automation or a script renders in which environment.

Home Assistant renders most templates of an automation or a script in its
full template environment, with every function there is. Some it renders in
a limited one, and some never at all. The repairs that judge a template by
what Home Assistant does with it read the first kind, or the second, and
the names the configuration and Home Assistant give those templates.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from homeassistant.const import MAJOR_VERSION, MINOR_VERSION

from ..base.configuration_cache import per_configuration
from ..references.extraction import (
    VALUE_KEYS,
    names_given_to_templates,
    without_disabled_steps,
    without_never_rendered,
)

# What Home Assistant hands the templates of an automation or a script while
# it runs, on top of what the configuration gives them: the entity itself,
# what triggered it, the current repeat, the last wait, and the context.
_GIVEN_BY_HOME_ASSISTANT = frozenset({"context", "repeat", "this", "trigger", "wait"})

# Where an automation keeps its triggers, the current key and the old one.
_TRIGGER_KEYS = ("triggers", "trigger")
_WAIT_FOR_TRIGGER = "wait_for_trigger"
_GROUP_OF_TRIGGERS = "triggers"

# What a trigger is read for: the template it is watched by, its own
# `variables`, rendered in full each time it fires (`_trigger_action_wrapper`,
# helpers/trigger/__init__.py), and how long it has to hold, rendered in full
# by the state, numeric state and template triggers (`render_complex`). Also
# in a `wait_for_trigger`. Home Assistant renders several other fields of a
# trigger in a limited environment, which ones depends on the platform.
_TRIGGER_TEMPLATE = "value_template"
_TRIGGER_VARIABLES = "variables"
_TRIGGER_DURATION = "for"
_READ_OF_A_TRIGGER = (_TRIGGER_TEMPLATE, _TRIGGER_VARIABLES, _TRIGGER_DURATION)

_ENABLED = "enabled"
# Rendered in a limited environment, wherever they are.
_VARIABLES_OF_THE_TRIGGERS = "trigger_variables"

# Where conditions are kept. A templated `enabled` of a condition is rendered
# in the limited environment when the condition is made (`async_from_config`,
# helpers/condition/__init__.py). Not one of a condition step: its `enabled`
# is rendered with the run, like that of any other step, and left out when
# the condition is made (`_async_step_condition`, helpers/script.py).
_CONDITION_KEYS = frozenset(
    {"and", "condition", "conditions", "if", "not", "or", "until", "while"}
)

# From here, the `enabled` of a step is rendered with the run variables, in
# full (`_async_step`, helpers/script.py, home-assistant/core#187013). Before,
# it was rendered limited, without them: on those versions it is left out
# here, and `rendered_limited` does not read it either.
_STEP_ENABLED_IN_FULL = (2026, 11)

# A branch of a `parallel` written with its own `sequence` becomes a script
# of its own, handed its `enabled` as it is. A template there is never
# rendered: the branch always runs (`_async_get_parallel_scripts`,
# helpers/script.py). A step written straight into the list is wrapped in a
# branch without one, and keeps its own.
_PARALLEL = "parallel"
_SEQUENCE = "sequence"


def _step_enabled_rendered_in_full() -> bool:
    """Return whether this Home Assistant renders the `enabled` of a step in full.

    Can go once Spook requires Home Assistant 2026.11 or later.
    """
    return (MAJOR_VERSION, MINOR_VERSION) >= _STEP_ENABLED_IN_FULL


def _trigger_templates(triggers: Any) -> list[Any]:
    """Return the triggers with only what of each is rendered in full."""
    kept: list[Any] = []
    for trigger in triggers if isinstance(triggers, list) else [triggers]:
        if not isinstance(trigger, dict):
            continue
        if _GROUP_OF_TRIGGERS in trigger and len(trigger) == 1:
            kept.extend(_trigger_templates(trigger[_GROUP_OF_TRIGGERS]))
        elif read := {
            key: trigger[key] for key in _READ_OF_A_TRIGGER if key in trigger
        }:
            kept.append(read)
    return kept


def _parallel_branches(branches: Any) -> list[Any]:
    """Return the branches of a `parallel`, without an `enabled` that is never rendered."""
    return [
        {key: value for key, value in branch.items() if key != _ENABLED}
        if isinstance(branch, dict) and _SEQUENCE in branch
        else branch
        for branch in (branches if isinstance(branches, list) else [branches])
    ]


def _without_limited_part(config: Any, *, enabled_in_full: bool) -> Any:
    """Return a part of a configuration without what renders in a limited environment.

    `enabled_in_full` tells whether an `enabled` at this level is rendered
    in full: that of a step is, that of a condition is not. A payload is
    kept whole: its keys are somebody's own, and all of it is rendered.
    """
    if isinstance(config, list):
        return [
            _without_limited_part(item, enabled_in_full=enabled_in_full)
            for item in config
        ]
    if not isinstance(config, dict):
        return config

    kept: dict[Any, Any] = {}
    for key, value in config.items():
        if key == _VARIABLES_OF_THE_TRIGGERS or (
            key == _ENABLED and not enabled_in_full
        ):
            continue

        if key in VALUE_KEYS:
            kept[key] = value
        elif key == _WAIT_FOR_TRIGGER:
            kept[key] = _trigger_templates(value)
        else:
            part = _parallel_branches(value) if key == _PARALLEL else value
            kept[key] = _without_limited_part(
                part, enabled_in_full=enabled_in_full and key not in _CONDITION_KEYS
            )
    return kept


@per_configuration
def rendered_in_full(config: Any) -> Any:
    """Return what of a configuration Home Assistant renders, in its full environment.

    Without its disabled steps and what is never rendered, and without what
    is rendered in a limited environment. Remembered per configuration, so
    every round reads the same copy, and what was read from it with it.
    """
    running = without_never_rendered(without_disabled_steps(config))
    if not isinstance(running, dict):
        return running

    kept = _without_limited_part(
        {key: value for key, value in running.items() if key not in _TRIGGER_KEYS},
        enabled_in_full=_step_enabled_rendered_in_full(),
    )
    for key in _TRIGGER_KEYS:
        if key in running:
            kept[key] = _trigger_templates(running[key])
    return kept


def _without_waits_for_triggers(config: Any) -> Any:
    """Return a part of a configuration without the triggers its steps wait for.

    A payload is kept whole: its keys are somebody's own.
    """
    if isinstance(config, list):
        return [_without_waits_for_triggers(item) for item in config]
    if not isinstance(config, dict):
        return config

    return {
        key: value if key in VALUE_KEYS else _without_waits_for_triggers(value)
        for key, value in config.items()
        if key != _WAIT_FOR_TRIGGER
    }


@per_configuration
def rendered_in_full_while_running(config: Any) -> Any:
    """Return what a run of an automation or a script renders in full, but the triggers.

    Like `rendered_in_full`, without any trigger: those of the automation,
    and those a `wait_for_trigger` waits for. A trigger renders its
    templates with names of its own, like `value_json` for MQTT or `state`
    for a numeric state, and those of the automation without what a run is
    given.
    """
    kept = rendered_in_full(config)
    if not isinstance(kept, dict):
        return kept
    return _without_waits_for_triggers(
        {key: value for key, value in kept.items() if key not in _TRIGGER_KEYS}
    )


# What a trigger renders in the limited environment, by its platform: the
# event trigger its `event_type`, `event_data` and `context`
# (homeassistant/triggers/event.py), the time trigger its `at`
# (homeassistant/triggers/time.py), and the MQTT trigger its `topic`
# (mqtt/trigger.py). And a templated `enabled` of any trigger
# (`async_initialize_triggers`, helpers/trigger/__init__.py).
_LIMITED_OF_A_TRIGGER = {
    "event": ("event_type", "event_data", "context"),
    "mqtt": ("topic",),
    "time": ("at",),
}
_PLATFORM_KEYS = ("trigger", "platform")

# What Home Assistant hands the variables only the triggers see: the
# automation itself (`_async_attach_triggers`, components/automation/entity.py).
_GIVEN_TO_VARIABLES_OF_THE_TRIGGERS = frozenset({"this"})


@dataclass(frozen=True, slots=True)
class RenderedLimited:
    """What of an automation or a script Home Assistant renders in its limited environment.

    `when_set_up` is rendered when the automation is set up: the variables
    only the triggers see, what the triggers render, and the `enabled` of
    its own conditions. `while_running` is rendered during a run: the
    `enabled` of a condition in the actions, and what a trigger of a
    `wait_for_trigger` renders. Kept apart, as each is given other names.
    """

    when_set_up: list[Any]
    while_running: list[Any]


def _limited_of_triggers(triggers: Any) -> list[Any]:
    """Return the triggers with only what of each is rendered limited."""
    kept: list[Any] = []
    for trigger in triggers if isinstance(triggers, list) else [triggers]:
        if not isinstance(trigger, dict):
            continue
        if _GROUP_OF_TRIGGERS in trigger and len(trigger) == 1:
            kept.extend(_limited_of_triggers(trigger[_GROUP_OF_TRIGGERS]))
            continue

        platform = next(
            (trigger[key] for key in _PLATFORM_KEYS if key in trigger), None
        )
        # A draft is not validated yet: its platform may be anything.
        if not isinstance(platform, str):
            platform = None
        fields = (_ENABLED, *_LIMITED_OF_A_TRIGGER.get(platform, ()))
        if read := {key: trigger[key] for key in fields if key in trigger}:
            kept.append(read)
    return kept


def _limited_of_steps(config: Any, kept: list[Any], *, conditions: bool) -> None:
    """Collect what of a part of a configuration is rendered limited while it runs.

    The `enabled` of a condition, and what a trigger of a `wait_for_trigger`
    renders. A payload is somebody's own data, and holds neither.
    """
    if isinstance(config, list):
        for item in config:
            _limited_of_steps(item, kept, conditions=conditions)
        return
    if not isinstance(config, dict):
        return

    if conditions and _ENABLED in config:
        kept.append(config[_ENABLED])

    for key, value in config.items():
        if key in VALUE_KEYS or key == _ENABLED:
            continue
        if key == _WAIT_FOR_TRIGGER:
            kept.extend(_limited_of_triggers(value))
        else:
            _limited_of_steps(value, kept, conditions=key in _CONDITION_KEYS)


@per_configuration
def rendered_limited(config: Any) -> RenderedLimited:
    """Return what of a configuration Home Assistant renders, in its limited environment.

    Without its disabled steps and what is never rendered, like
    `rendered_in_full`. Remembered per configuration, the same way.
    """
    running = without_never_rendered(without_disabled_steps(config))
    if not isinstance(running, dict):
        return RenderedLimited([], [])

    when_set_up: list[Any] = []
    if _VARIABLES_OF_THE_TRIGGERS in running:
        when_set_up.append(running[_VARIABLES_OF_THE_TRIGGERS])
    for key in _TRIGGER_KEYS:
        if key in running:
            when_set_up.extend(_limited_of_triggers(running[key]))
    for key in ("conditions", "condition"):
        if key in running:
            _limited_of_steps(running[key], when_set_up, conditions=True)

    # The rest goes through the same walk as a whole, so a payload at the
    # top, like the `variables`, is skipped the way one further in is.
    while_running: list[Any] = []
    rest = {
        key: value
        for key, value in running.items()
        if key
        not in (*_TRIGGER_KEYS, _VARIABLES_OF_THE_TRIGGERS, "conditions", "condition")
    }
    _limited_of_steps(rest, while_running, conditions=False)
    return RenderedLimited(when_set_up, while_running)


def names_given_when_set_up(config: Any) -> frozenset[str]:
    """Return the names the limited templates of an automation get when it is set up.

    The variables only the triggers see, each given to the ones after it
    and to the triggers, and the automation itself. A condition of the
    automation gets none of them, and is not told apart: a name one of them
    gives is left alone there too. That may miss a call, never report one
    that works.
    """
    given = set(_GIVEN_TO_VARIABLES_OF_THE_TRIGGERS)
    if isinstance(config, dict) and isinstance(
        variables := config.get(_VARIABLES_OF_THE_TRIGGERS), dict
    ):
        given.update(name for name in variables if isinstance(name, str))
    return frozenset(given)


def names_given_while_running(config: Any) -> frozenset[str]:
    """Return every name the templates of an automation or script may be given.

    What the configuration gives them, taken from all of it, disabled steps
    too, like the other readers. And what Home Assistant hands every run.
    """
    return names_given_to_templates(config) | _GIVEN_BY_HOME_ASSISTANT
