"""Spook - Your homie. A configuration, checked anew for a dry run.

Always from what is written, never taken from the automation or script that
runs: rendering the templates of a running one in another way than it renders
them would change them for it.
"""

from __future__ import annotations

from copy import deepcopy
from typing import TYPE_CHECKING, Any

import probatio

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.automation.config import (
    async_validate_config_item as async_validate_automation,
)
from homeassistant.components.script.config import (
    async_validate_config_item as async_validate_script,
)
from homeassistant.core import split_entity_id
from homeassistant.exceptions import HomeAssistantError

from .why import of_home_assistant, why

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .why import Why


class DryRunError(Exception):
    """The dry run cannot start, and why."""

    def __init__(self, because: Why) -> None:
        """Keep why."""
        super().__init__(because)
        self.why = because


async def async_validated(
    hass: HomeAssistant, kind: str, entity_id: str | None, config: dict[str, Any]
) -> dict[str, Any]:
    """Return the configuration validated anew, the way Home Assistant loads it.

    Raises `DryRunError` when it is not valid.
    """
    key = split_entity_id(entity_id)[1] if entity_id else "dry_run"
    # Validation renames keys in place; what was given stays as it was.
    config = deepcopy(config)
    try:
        if kind == AUTOMATION_DOMAIN:
            validated = await async_validate_automation(hass, key, config)
        else:
            validated = await async_validate_script(hass, key, config)
    except (probatio.Invalid, HomeAssistantError) as err:
        raise DryRunError(why("invalid", because=of_home_assistant(err))) from err

    if validated is None:
        raise DryRunError(why("invalid_no_reason"))
    return validated
