"""Spook - Your homie. Templates that call what a limited template may not.

Home Assistant renders a few templates of an automation or a script in a
limited environment: the variables only the triggers see, what some
triggers render, like the `event_type` of an event trigger, and a
templated `enabled` of a trigger or a condition. Those are rendered when
the triggers are set up, or when the condition is made, before anything
happened. In there, every function that looks something up in the home,
like `states`, `is_state` or `now`, is a stub that raises: `Use of 'states'
is not supported in limited templates`. Every time.

What the limited environment refuses is asked of Home Assistant itself, at
the time of the look: the stubs it put in place of those functions. A name
refused as a function is reported only where it is called, one refused as
a filter only where it filters, and one refused as a test only where it
tests. A stub is a plain function, so reading it two steps deep, like
`states.sensor.temperature`, raises too: the first step gives nothing,
and the second one reads that nothing. One step, like `states.sensor`,
gives nothing and raises nothing, and is left alone.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from homeassistant.helpers.template import Template, TemplateEnvironment
from homeassistant.helpers.template.extensions.base import BaseTemplateExtension
from homeassistant.util.hass_dict import HassKey

from .rendered_in_full import (
    names_given_when_set_up,
    names_given_while_running,
    rendered_limited,
)
from .template_reading import FunctionUse, functions_used_in_configuration

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Where Home Assistant keeps the limited environment, once the first limited
# template is rendered (`Template._env`, helpers/template/__init__.py). A
# test holds this to Home Assistant.
LIMITED_TEMPLATE_ENVIRONMENT: HassKey[TemplateEnvironment] = HassKey(
    "template.environment_limited"
)

# Every stub Home Assistant puts in a limited environment is the same inner
# function of `_create_unsupported_function`, made again per name: they all
# share its code. A test holds this to Home Assistant, so a change there
# fails a test instead of finding nothing.
_REFUSING_CODE = BaseTemplateExtension._create_unsupported_function(  # noqa: SLF001 # pylint: disable=protected-access
    ""
).__code__

# How each use is written in short in the repair. What is read two steps
# deep is written as it is.
_SHORT = {
    FunctionUse.CALLED: "{}()",
    FunctionUse.FILTER: "| {}",
    FunctionUse.TEST: "is {}",
    FunctionUse.READ_DEEP: "{}",
}

# The name in front of what is read two steps deep: `states` of
# `states.sensor.temperature`.
_ROOT = re.compile(r"\w+")
# What is read two steps deep is a function of the environment, read.
_REGISTRY_OF = {FunctionUse.READ_DEEP: FunctionUse.CALLED}


def refused_in_limited_templates(
    hass: HomeAssistant,
) -> dict[FunctionUse, frozenset[str]]:
    """Return what the limited environment refuses, as a function, a filter and a test.

    The environment is made the first time a limited template is rendered.
    Before that, rendering one makes it, the same way: it is the one every
    limited template after gets.
    """
    if (environment := hass.data.get(LIMITED_TEMPLATE_ENVIRONMENT)) is None:
        Template("{{ none }}", hass).async_render(limited=True)
        environment = hass.data.get(
            LIMITED_TEMPLATE_ENVIRONMENT
        ) or TemplateEnvironment(hass, limited=True)

    return {
        use: frozenset(
            name
            for name, value in registry.items()
            if getattr(value, "__code__", None) is _REFUSING_CODE
        )
        for use, registry in (
            (FunctionUse.CALLED, environment.globals),
            (FunctionUse.FILTER, environment.filters),
            (FunctionUse.TEST, environment.tests),
        )
    }


def limited_template_functions(hass: HomeAssistant, config: Any) -> set[str]:
    """Return what the limited templates of an automation or script use that raises.

    Each in a short form: `states()`, `| states`, `is is_state`, or
    `states.sensor.temperature` as written. Read from
    what Home Assistant renders in its limited environment, see
    `rendered_limited`, each part with the names it is given.
    """
    if not isinstance(config, dict):
        return set()

    limited = rendered_limited(config)
    used = functions_used_in_configuration(
        limited.when_set_up, names_given_when_set_up(config)
    ) | functions_used_in_configuration(
        limited.while_running, names_given_while_running(config)
    )
    if not used:
        return set()

    refused = refused_in_limited_templates(hass)
    return {
        _SHORT[use].format(name)
        for use, name in used
        if _refused_name(use, name) in refused[_REGISTRY_OF.get(use, use)]
    }


def _refused_name(use: FunctionUse, name: str) -> str:
    """Return the name to look up among the refused ones: the root of a read."""
    if use is FunctionUse.READ_DEEP and (root := _ROOT.match(name)):
        return root.group()
    return name
