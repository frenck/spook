"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.timer import DOMAIN, STORAGE_FIELDS

from ....ui_helpers.managing import AbstractSpookUpdateHelperService


class SpookService(AbstractSpookUpdateHelperService):
    """Timer service to change a timer made in the UI, and keep the change."""

    domain = DOMAIN
    fields = STORAGE_FIELDS
