"""Spook - Your homie. The fields of a tag the actions on tags take."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant.components.tag import CREATE_FIELDS
from homeassistant.components.tag.const import TAG_ID
from homeassistant.const import CONF_NAME

from ...ui_helpers.managing import trimmed

if TYPE_CHECKING:
    from homeassistant.helpers.typing import VolDictType

DESCRIPTION: Final = "description"


def _core_validator(field: str) -> Any:
    """Return what Home Assistant checks a field of a new tag with."""
    return next(
        validator for marker, validator in CREATE_FIELDS.items() if str(marker) == field
    )


# What the tag dialog sets, and the description Home Assistant keeps
# besides. Not when it was last scanned or by what: scanning it says that.
# The dialog does not save a tag without a name, and trims the one it saves.
TAG_FIELDS: VolDictType = {
    vol.Required(CONF_NAME): vol.All(_core_validator(CONF_NAME), trimmed),
    vol.Optional(DESCRIPTION): _core_validator(DESCRIPTION),
}

# The ID a tag is read by, written on the tag itself.
TAG_ID_FIELD: VolDictType = {vol.Optional(TAG_ID): _core_validator(TAG_ID)}
