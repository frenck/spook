"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.input_button import DOMAIN, STORAGE_FIELDS

from ....ui_helpers.managing import AbstractSpookUpdateHelperService


class SpookService(AbstractSpookUpdateHelperService):
    """Input button service to change a button made in the UI, and keep the change."""

    domain = DOMAIN
    fields = STORAGE_FIELDS
