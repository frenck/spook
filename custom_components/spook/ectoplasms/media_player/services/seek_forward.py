"""Spook - Your homie."""

from __future__ import annotations

from ..seeking import AbstractSeekService


class SpookService(AbstractSeekService):
    """Media player service that seeks forward by a number of seconds."""

    service = "seek_forward"
    direction = 1
