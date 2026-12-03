"""Spook - Your homie."""

from __future__ import annotations

from ..seeking import AbstractSeekService


class SpookService(AbstractSeekService):
    """Media player service that seeks backward by a number of seconds."""

    service = "seek_backward"
    direction = -1
