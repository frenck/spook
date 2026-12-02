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
triggers start.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .rendered_in_full import names_given_while_running, rendered_in_full_while_running
from .template_reading import read_names_in_configuration
from .unknown_template_functions import template_globals

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# What Home Assistant hands the `value_template` of a numeric state
# condition on top of the run variables: the state object of the entity
# (`async_numeric_state`, helpers/condition/conditions.py). Left out
# everywhere, not only there: that may miss a name, never report one that
# is there. Taken off after the reading, not handed to the reader, so each
# template is read with the same names the other repairs read it with.
_GIVEN_TO_A_NUMERIC_STATE = frozenset({"state"})


def unknown_template_variables(hass: HomeAssistant, config: Any) -> set[str]:
    """Return the names the templates of an automation read that nothing gives a value.

    Read from what a run renders in Home Assistant's full environment, see
    `rendered_in_full_while_running`, with the names it may be given while
    it runs.
    """
    if not isinstance(config, dict):
        return set()

    shadowed = names_given_while_running(config)
    if not (
        read := read_names_in_configuration(
            rendered_in_full_while_running(config), shadowed
        )
    ):
        return set()
    return set(read - template_globals(hass) - _GIVEN_TO_A_NUMERIC_STATE)
