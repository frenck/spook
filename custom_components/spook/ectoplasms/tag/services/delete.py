"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.tag import DOMAIN

from ....ui_helpers.managing import AbstractSpookDeleteHelperService


class SpookService(AbstractSpookDeleteHelperService):
    """Tag service to delete tags on the fly.

    By the entity of the tag: Home Assistant gives every tag one, and takes
    it away with the tag.
    """

    domain = DOMAIN
