"""An automation or script of a blueprint, written out in full."""

from __future__ import annotations

from datetime import date
from math import isfinite
from typing import TYPE_CHECKING, Any, Final

import probatio
import yaml

from homeassistant.components.blueprint.models import Blueprint, BlueprintInputs
from homeassistant.components.blueprint.schemas import (
    BLUEPRINT_INSTANCE_FIELDS,
    BLUEPRINT_SCHEMA,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.yaml import UndefinedSubstitution, parse_yaml

from ....writing.blueprint_writing import domain_blueprints

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

# JavaScript, and so the editor, rounds a whole number past this.
_LARGEST_WHOLE_NUMBER: Final = 2**53 - 1


class BlueprintError(Exception):
    """Home Assistant cannot fill in this blueprint, with why."""


async def async_fill_in(
    hass: HomeAssistant,
    domain: str,
    config: dict[str, Any],
    unsaved: str | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """Return what Home Assistant runs for this, and where that is not kept.

    With the blueprint as Home Assistant has it now, not read again: a file
    that changed since the last reload is not what the home runs. Or with the
    text of one that is not in the home yet, which this does not save.
    """
    if unsaved is not None:
        filled_in = await hass.async_add_executor_job(
            _fill_in_unsaved, domain, config, unsaved
        )
        return filled_in, list(_not_kept(filled_in, ()))

    if (blueprints := domain_blueprints(hass, domain)) is None:
        message = f"Home Assistant has no {domain} blueprints set up."
        raise BlueprintError(message)

    try:
        inputs = await blueprints.async_inputs_from_config(config)
        filled_in = inputs.async_substitute()
    except (HomeAssistantError, UndefinedSubstitution) as err:
        raise BlueprintError(str(err)) from err
    return filled_in, list(_not_kept(filled_in, ()))


def _fill_in_unsaved(domain: str, config: dict[str, Any], text: str) -> dict[str, Any]:
    """Fill in a blueprint that is only text, the way the home does it."""
    try:
        # A blueprint in the home can include files of that home. Text that
        # comes in from outside does not get to read those.
        for token in yaml.scan(text):
            if isinstance(token, yaml.TagToken) and token.value != ("!", "input"):
                # One written out in full, like !<!include>, has no handle.
                handle, suffix = token.value
                message = f"A blueprint cannot use {handle or ''}{suffix} here."
                raise BlueprintError(message)

        data = parse_yaml(text)
        if not isinstance(data, dict):
            message = "This is not a blueprint."
            raise BlueprintError(message)
        blueprint = Blueprint(data, expected_domain=domain, schema=BLUEPRINT_SCHEMA)
        inputs = BlueprintInputs(blueprint, BLUEPRINT_INSTANCE_FIELDS(config))
        inputs.validate()
        return inputs.async_substitute()
    except (
        HomeAssistantError,
        UndefinedSubstitution,
        probatio.Invalid,
        yaml.YAMLError,
    ) as err:
        raise BlueprintError(str(err)) from err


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
