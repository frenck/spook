"""Spook - Your homie. Templates that hold a state equal to a number, as it is.

A state is always text. `{{ states('sensor.temperature') == 20 }}` holds
`'20'` against `20`, and text is never equal to a number. Nothing raises:
`==` is just false, every time, whatever the sensor says, and `!=` always
true. The same goes for `true` and `false`, for `in` and `not in` a list of
only numbers and booleans, and for `is_state('sensor.temperature', 20)`,
which holds the state with `==` itself. Compared with text, like `== '20'`,
or made a number first, like `| int(0) == 20`, it works.

Only the state as it is, straight against a value written out, is
reported. Anything in between may make it a number, and is left alone.
"""

from __future__ import annotations

from typing import Any

from .rendered_in_full import names_given_while_running, rendered_in_full
from .template_reading import states_compared_with_numbers_in_configuration


def states_compared_with_numbers(config: Any) -> set[str]:
    """Return the states the templates of an automation or script hold equal to a number.

    Each in a short form, like `states('sensor.temperature') == 20`. Read
    from what Home Assistant renders in its full environment, see
    `rendered_in_full`: `states` and `is_state` are not there in a limited
    one anyway. Where the configuration gives `states` or `is_state` a
    value, it is not Home Assistant's, and nothing by it is counted.
    """
    if not isinstance(config, dict):
        return set()

    return {
        str(compared)
        for compared in states_compared_with_numbers_in_configuration(
            rendered_in_full(config), names_given_while_running(config)
        )
    }
