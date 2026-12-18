"""Spook - Your homie. Templates that read a name nothing gives a value.

`{{ state_attr('update.x', installed_version) }}` meant the text
`'installed_version'`, `{{ states('light.x') != off }}` meant `'off'`, and
`{{ sensor.temperature }}` meant `states('sensor.temperature')`. Home
Assistant renders such a name empty, or as nothing, and goes on: the
lookup finds nothing and the comparison always comes out the same. Read a
step deeper, it raises.

What counts as there is what the template gives a value itself, what the
configuration gives its templates anywhere, what Home Assistant hands every
run, and what its template environment has, asked of the running Home
Assistant at the time of the look. A name guarded by asking whether it is
there, or given a `default`, is never reported.

Only what a run renders, and no trigger: those render with names of their
own. `automation.trigger` can hand a run variables of its own, so the
claim is no wider than this: undefined on every run the automation's own
triggers start. An automation without triggers of its own is only ever
run like that, and left alone. A name a condition of the automation asks
for, like `{{ desk_action is defined }}`, is given on every run that gets
past it: the steps after it read it with a value, or not at all. Issue
#3297.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import probatio

from homeassistant.helpers import config_validation as cv

from ..base.configuration_cache import read_once
from ..references.extraction import without_disabled_steps
from .reading import names_defined_where_true_in_template, read_names_in_configuration
from .rendered_in_full import names_given_while_running, rendered_in_full_while_running
from .unknown_functions import template_globals

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# What Home Assistant hands the `value_template` of a numeric state
# condition on top of the run variables: the state object of the entity
# (`async_numeric_state`, helpers/condition/conditions.py). Left out
# everywhere, not only there: that may miss a name, never report one that
# is there. Taken off after the reading, not handed to the reader, so each
# template is read with the same names the other repairs read it with.
_GIVEN_TO_A_NUMERIC_STATE = frozenset({"state"})

# Where an automation keeps its triggers and its conditions, the current
# key and the old one.
_TRIGGER_KEYS = ("triggers", "trigger")
_CONDITION_KEYS = ("conditions", "condition")
# Rendered when the automation is triggered, before its conditions.
_VARIABLES = "variables"
_TEMPLATE_CONDITION = "template"
_VALUE_TEMPLATE = "value_template"
_ENABLED = "enabled"


def unknown_template_variables(hass: HomeAssistant, config: Any) -> set[str]:
    """Return the names the templates of an automation read that nothing gives a value.

    Read from what a run renders in Home Assistant's full environment, see
    `rendered_in_full_while_running`, with the names it may be given while
    it runs.
    """
    if not isinstance(config, dict):
        return set()

    # Only run by a caller, like `automation.trigger`, which hands it the
    # variables it reads.
    if not any(config.get(key) for key in _TRIGGER_KEYS):
        return set()

    shadowed = names_given_while_running(config)
    rendered = rendered_in_full_while_running(config)
    if not (read := read_names_in_configuration(rendered, shadowed)):
        return set()

    read -= _asked_for_by_the_conditions(config, rendered, read, shadowed)
    return set(read - template_globals(hass) - _GIVEN_TO_A_NUMERIC_STATE)


def _conditions_of(config: dict[str, Any]) -> list[Any]:
    """Return the conditions of an automation, each of which must hold."""
    conditions = next((config[key] for key in _CONDITION_KEYS if key in config), [])
    return conditions if isinstance(conditions, list) else [conditions]


def _asked_for(condition: Any) -> frozenset[str]:
    """Return the names a condition only holds with, given a value.

    A template condition, written out or as a template on its own, that is
    always checked: a templated `enabled` may skip it.
    """
    if isinstance(condition, str):
        return names_defined_where_true_in_template(condition)
    if (
        not isinstance(condition, dict)
        or condition.get("condition") != _TEMPLATE_CONDITION
        or not _always_checked(condition)
        or not isinstance(template := condition.get(_VALUE_TEMPLATE), str)
    ):
        return frozenset()
    return names_defined_where_true_in_template(template)


def _always_checked(condition: dict[str, Any]) -> bool:
    """Return whether a condition is switched on for good, not by a template.

    Home Assistant takes what `cv.boolean` takes there, like `"on"` or `1`.
    """
    if _ENABLED not in condition:
        return True
    try:
        return cv.boolean(condition[_ENABLED])
    except probatio.Invalid:
        return False


def _asked_for_by_the_conditions(
    config: dict[str, Any],
    rendered: dict[str, Any],
    read: frozenset[str],
    shadowed: frozenset[str],
) -> set[str]:
    """Return the names read that a condition of the automation asks for first.

    The conditions of the automation are checked in order, and the first
    that does not hold stops the run. One that only holds with a value for
    a name gives it to every condition after it and every step. What is
    rendered before it, its `variables` and the conditions before it, may
    still read the name without one: there it is not given. So may the
    condition itself, like `x.y and x is string`: a name the reader reports
    there stays reported.
    """
    # Disabled conditions are left out of both, so they line up.
    conditions = _conditions_of(without_disabled_steps(config))
    rendered_conditions = _conditions_of(rendered)

    asked_for: set[str] = set()
    for index, condition in enumerate(conditions):
        if not (names := (_asked_for(condition) & read) - asked_for):
            continue

        before = {
            _VARIABLES: rendered.get(_VARIABLES, {}),
            _CONDITION_KEYS[0]: rendered_conditions[: index + 1],
        }
        with read_once():
            read_before = read_names_in_configuration(before, shadowed)
        asked_for |= names - read_before
    return asked_for
