"""Spook - Your homie. The fields of a person the actions on persons take."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.person import CREATE_FIELDS
from homeassistant.const import CONF_NAME

from ...ui_helpers.managing import trimmed

if TYPE_CHECKING:
    from homeassistant.helpers.typing import VolDictType

# The fields a person is made with, with the name trimmed the way the
# person dialog saves it. Home Assistant's own update fields make the name
# one that can be taken away: `name: null` then reaches the check for a
# blank name, which cannot read it. A person always has a name.
PERSON_FIELDS: VolDictType = {
    marker: vol.All(validator, trimmed) if str(marker) == CONF_NAME else validator
    for marker, validator in CREATE_FIELDS.items()
}
