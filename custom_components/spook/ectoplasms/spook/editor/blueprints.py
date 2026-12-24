"""An automation or script of a blueprint, written out in full."""

from __future__ import annotations

from datetime import date
from math import isfinite
from typing import TYPE_CHECKING, Any, Final

from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.yaml import UndefinedSubstitution

from ....writing.blueprint_writing import domain_blueprints

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

# JavaScript, and so the editor, rounds a whole number past this.
_LARGEST_WHOLE_NUMBER: Final = 2**53 - 1


class BlueprintError(Exception):
    """Home Assistant cannot fill in this blueprint, with why."""


async def async_fill_in(
    hass: HomeAssistant, domain: str, config: dict[str, Any]
) -> tuple[dict[str, Any], list[str]]:
    """Return what Home Assistant runs for this, and where that is not kept.

    With the blueprint as Home Assistant has it now, not read again: a file
    that changed since the last reload is not what the home runs.
    """
    if (blueprints := domain_blueprints(hass, domain)) is None:
        message = f"Home Assistant has no {domain} blueprints set up."
        raise BlueprintError(message)

    try:
        inputs = await blueprints.async_inputs_from_config(config)
        filled_in = inputs.async_substitute()
    except (HomeAssistantError, UndefinedSubstitution) as err:
        raise BlueprintError(str(err)) from err
    return filled_in, list(_not_kept(filled_in, ()))


def _not_kept(value: Any, path: tuple[str, ...]) -> Iterator[str]:
    """Yield the place of each value that comes out of a save as another one.

    A home saves an automation as text and plain numbers. A date without
    quotes becomes text, and so does a number that is a key.
    """
    if isinstance(value, dict):
        for key, item in value.items():
            inside = (*path, str(key))
            if isinstance(key, str):
                yield from _not_kept(item, inside)
            else:
                yield ".".join(inside)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _not_kept(item, (*path, str(index)))
    elif (
        isinstance(value, date)
        or (isinstance(value, float) and not isfinite(value))
        or (isinstance(value, int) and abs(value) > _LARGEST_WHOLE_NUMBER)
    ):
        yield ".".join(path)
