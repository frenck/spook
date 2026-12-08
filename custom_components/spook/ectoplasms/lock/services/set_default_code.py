"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.lock import DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.helpers import config_validation as cv

from ....controls.entity_settings import (
    CONF_DEFAULT_CODE,
    AbstractSpookDefaultCodeService,
    default_code_not_taken,
    default_code_wrong_format,
    entity_setting_not_loaded,
)

if TYPE_CHECKING:
    from homeassistant.helpers import entity_registry as er


class SpookService(AbstractSpookDefaultCodeService):
    """Lock service to set the code used when none is given.

    The same setting as Default code in the entity settings dialog, for
    many locks at once. Empty or null takes it away again.
    """

    domain = DOMAIN
    service = "set_default_code"
    schema = {
        vol.Required(ATTR_ENTITY_ID): cv.entity_ids,
        vol.Required(CONF_DEFAULT_CODE): vol.Any(None, cv.string),
    }

    def check_code(self, entry: er.RegistryEntry, code: str) -> None:
        """Raise when the lock cannot use this code.

        A lock only uses its default code when it has a code format and the
        code matches it. Stored anyway, it would sit there doing nothing. Only
        the lock itself knows its code format, so it has to be loaded.
        """
        if (entity := self.async_loaded_entity(entry.entity_id)) is None:
            raise entity_setting_not_loaded(entity_id=entry.entity_id)

        if entity.code_format_cmp is None:
            raise default_code_not_taken(entity_id=entry.entity_id)

        if not entity.code_format_cmp.match(code):
            raise default_code_wrong_format(
                entity_id=entry.entity_id,
                code_format=entity.code_format,
            )
