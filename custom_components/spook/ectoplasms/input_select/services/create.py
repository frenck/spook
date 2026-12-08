"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.input_select import DOMAIN, STORAGE_FIELDS

from ....ui_helpers.managing import AbstractSpookCreateHelperService


class SpookService(AbstractSpookCreateHelperService):
    """Input select service to create a new dropdown on the fly."""

    domain = DOMAIN
    fields = STORAGE_FIELDS
