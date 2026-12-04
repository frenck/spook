"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.counter import DOMAIN, STORAGE_FIELDS

from ....helper_collections import AbstractSpookUpdateHelperService


class SpookService(AbstractSpookUpdateHelperService):
    """Counter service to change a counter made in the UI, and keep the change."""

    domain = DOMAIN
    fields = STORAGE_FIELDS
