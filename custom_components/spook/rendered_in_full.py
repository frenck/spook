"""Spook - Your homie. What of an automation or a script renders in the full environment.

Home Assistant renders most templates of an automation or a script in its
full template environment, with every function there is. Some it renders in
a limited one, and some never at all. The repairs that judge a template by
what Home Assistant does with it read only the first kind, and the names
the configuration and Home Assistant give those templates while they run.
"""

from __future__ import annotations

from typing import Any

from .configuration_cache import per_configuration
from .reference_extraction import (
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

# Rendered in a limited environment, wherever they are: the variables only
# the triggers see, and a templated `enabled` of a trigger or a condition.
_LIMITED_KEYS = frozenset({"enabled", "trigger_variables"})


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


def _without_limited_part(config: Any) -> Any:
    """Return a part of a configuration without what renders in a limited environment.

    A payload is kept whole: its keys are somebody's own, and all of it is
    rendered.
    """
    if isinstance(config, list):
        return [_without_limited_part(item) for item in config]
    if not isinstance(config, dict):
        return config

    kept: dict[Any, Any] = {}
    for key, value in config.items():
        if key in _LIMITED_KEYS:
            continue
        if key in VALUE_KEYS:
            kept[key] = value
        elif key == _WAIT_FOR_TRIGGER:
            kept[key] = _trigger_templates(value)
        else:
            kept[key] = _without_limited_part(value)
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
        {key: value for key, value in running.items() if key not in _TRIGGER_KEYS}
    )
    for key in _TRIGGER_KEYS:
        if key in running:
            kept[key] = _trigger_templates(running[key])
    return kept


def names_given_while_running(config: Any) -> frozenset[str]:
    """Return every name the templates of an automation or script may be given.

    What the configuration gives them, taken from all of it, disabled steps
    too, like the other readers. And what Home Assistant hands every run.
    """
    return names_given_to_templates(config) | _GIVEN_BY_HOME_ASSISTANT
