"""Spook - Your homie. Templates that use a state as a number, as it is.

A state is always text. `{{ states('sensor.temperature') > 20 }}` holds
`'21.5'` against `20`, and Python refuses: `'>' not supported between
instances of 'str' and 'int'`. Every time, whatever the sensor says, and
for an entity that is not there too, as its state is `unknown`. The same
goes for `+`, `-`, `/`, `//` and `**` with a number. `| float(0)` makes it
a number first.

Only the state as it is, straight against a number written out, is
reported. Anything in between may make it a number, and is left alone.
"""

from __future__ import annotations

from typing import Any

from .rendered_in_full import names_given_while_running, rendered_in_full
from .template_reading import states_used_as_numbers_in_configuration


def states_used_as_numbers(config: Any) -> set[str]:
    """Return the states the templates of an automation or script use as a number.

    Each in a short form, like `states('sensor.temperature') > 20`. Read
    from what Home Assistant renders in its full environment, see
    `rendered_in_full`: `states` is not there in a limited one anyway.
    Where the configuration gives `states` a value, it is not Home
    Assistant's, and nothing is counted.
    """
    if not isinstance(config, dict):
        return set()

    return {
        str(used)
        for used in states_used_as_numbers_in_configuration(
            rendered_in_full(config), names_given_while_running(config)
        )
    }
