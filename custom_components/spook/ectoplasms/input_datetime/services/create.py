"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.input_datetime import DOMAIN, STORAGE_FIELDS

from ....ui_helpers.managing import AbstractSpookCreateHelperService


class SpookService(AbstractSpookCreateHelperService):
    """Input datetime service to create a new date and/or time on the fly."""

    domain = DOMAIN
    fields = STORAGE_FIELDS
