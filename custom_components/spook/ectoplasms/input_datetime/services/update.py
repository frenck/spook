"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.input_datetime import DOMAIN, STORAGE_FIELDS

from ....ui_helpers.managing import AbstractSpookUpdateHelperService


class SpookService(AbstractSpookUpdateHelperService):
    """Input datetime service to change a date and/or time helper made in the UI, and keep the change."""

    domain = DOMAIN
    fields = STORAGE_FIELDS
