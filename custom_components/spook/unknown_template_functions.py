"""Spook - Your homie. Templates that call a function Home Assistant does not have.

`{{ state('light.hall') }}` meant `states`, `{{ float_or(x, 0) }}` meant
`float(x, 0)`. Jinja raises on such a call every time it gets there, under
the undefined Home Assistant uses too, so the step it is in fails every
time. A `default` after it does not help: the call raises before that runs.

What counts as there is asked of the template environment of the running
Home Assistant at the time of the look, so a function another integration
or a custom component adds counts as soon as it is added. What the template
gives a value itself, and every name the configuration or Home Assistant
may hand it while it runs, is never reported: calling a variable fails too,
but that is somebody else's business. Neither is a call guarded by asking
whether the name is there.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.helpers.template import Template, TemplateEnvironment
from homeassistant.util.hass_dict import HassKey

from .configuration_cache import per_configuration
from .reference_extraction import (
    VALUE_KEYS,
    names_given_to_templates,
    without_disabled_steps,
    without_never_rendered,
)
from .template_reading import called_names_in_configuration

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Where Home Assistant keeps the environment every template of an automation
# or a script is rendered in, once the first one is (`Template._env`,
# helpers/template/__init__.py). A test holds this to Home Assistant.
TEMPLATE_ENVIRONMENT: HassKey[TemplateEnvironment] = HassKey("template.environment")

# What Home Assistant hands the templates of an automation or a script while
# it runs, on top of what the configuration gives them: the entity itself,
# what triggered it, the current repeat, the last wait, and the context.
_GIVEN_BY_HOME_ASSISTANT = frozenset({"context", "repeat", "this", "trigger", "wait"})

# Where an automation keeps its triggers, the current key and the old one.
_TRIGGER_KEYS = ("triggers", "trigger")
_WAIT_FOR_TRIGGER = "wait_for_trigger"
_GROUP_OF_TRIGGERS = "triggers"

# What a trigger is read for: the template it is watched by, and its own
# `variables`, rendered in full each time it fires (`_trigger_action_wrapper`,
# helpers/trigger/__init__.py), also in a `wait_for_trigger`. Home Assistant
# renders several other fields of a trigger in a limited environment, which
# ones depends on the platform.
_TRIGGER_TEMPLATE = "value_template"
_TRIGGER_VARIABLES = "variables"
_READ_OF_A_TRIGGER = (_TRIGGER_TEMPLATE, _TRIGGER_VARIABLES)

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
def _rendered_in_full(config: Any) -> Any:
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


def template_globals(hass: HomeAssistant) -> frozenset[str]:
    """Return every name a template can call, as Home Assistant has them now.

    The environment is made the first time a template is compiled. Before
    that, compiling one makes it, the same way: it is the one every
    template after gets.
    """
    if (environment := hass.data.get(TEMPLATE_ENVIRONMENT)) is None:
        Template("{{ none }}", hass).ensure_valid()
        environment = hass.data.get(TEMPLATE_ENVIRONMENT) or TemplateEnvironment(hass)
    return frozenset(environment.globals)


def unknown_template_functions(hass: HomeAssistant, config: Any) -> set[str]:
    """Return the names the templates of an automation or script call that nothing has.

    Read from what Home Assistant renders in its full environment, see
    `_rendered_in_full`. The names the configuration gives its templates
    are taken from all of it, disabled steps too, like the other readers.
    """
    if not isinstance(config, dict):
        return set()

    shadowed = names_given_to_templates(config) | _GIVEN_BY_HOME_ASSISTANT
    if not (
        called := called_names_in_configuration(_rendered_in_full(config), shadowed)
    ):
        return set()
    return set(called - template_globals(hass))
