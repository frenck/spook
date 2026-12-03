"""Spook - Your homie."""

from __future__ import annotations

from ..cycling import AbstractRemoteCycleService


class SpookService(AbstractRemoteCycleService):
    """Remote service that starts the previous activity of a remote."""

    service = "previous_activity"
    direction = -1
