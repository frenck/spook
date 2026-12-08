"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.person import DOMAIN

from ....ui_helpers.managing import AbstractSpookDeleteHelperService


class SpookService(AbstractSpookDeleteHelperService):
    """Person service to delete persons on the fly.

    The user a person is linked to stays, the same as when Home Assistant
    deletes a person. Only the person dialog deletes that user as well.
    """

    domain = DOMAIN
