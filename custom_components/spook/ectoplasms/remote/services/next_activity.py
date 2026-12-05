"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractRemoteCycleService


class SpookService(AbstractRemoteCycleService):
    """Remote service that starts the next activity of a remote."""

    service = "next_activity"
    direction = 1
