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

from .reading import called_names_in_configuration
from .rendered_in_full import names_given_while_running, rendered_in_full

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Where Home Assistant keeps the environment every template of an automation
# or a script is rendered in, once the first one is (`Template._env`,
# helpers/template/__init__.py). A test holds this to Home Assistant.
TEMPLATE_ENVIRONMENT: HassKey[TemplateEnvironment] = HassKey("template.environment")


def template_environment(hass: HomeAssistant) -> TemplateEnvironment:
    """Get the full environment used by Home Assistant templates.

    The environment is made the first time a template is compiled. Before
    that, compiling one makes it, the same way: it is the one every
    template after gets.
    """
    if (environment := hass.data.get(TEMPLATE_ENVIRONMENT)) is None:
        Template("{{ none }}", hass).ensure_valid()
        environment = hass.data.get(TEMPLATE_ENVIRONMENT) or TemplateEnvironment(hass)
    return environment


def template_globals(hass: HomeAssistant) -> frozenset[str]:
    """Return every name a template can call, as Home Assistant has them now."""
    return frozenset(template_environment(hass).globals)


def unknown_template_functions(hass: HomeAssistant, config: Any) -> set[str]:
    """Return the names the templates of an automation or script call that nothing has.

    Read from what Home Assistant renders in its full environment, see
    `rendered_in_full`, with the names it may be given while it runs.
    """
    if not isinstance(config, dict):
        return set()

    shadowed = names_given_while_running(config)
    if not (
        called := called_names_in_configuration(rendered_in_full(config), shadowed)
    ):
        return set()
    return set(called - template_globals(hass))
