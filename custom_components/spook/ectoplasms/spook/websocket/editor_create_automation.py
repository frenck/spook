"""Spook - Your homie."""

from ....writing.managed_editor import AUTOMATIONS
from ..editor import CREATE, CreateCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(CreateCommand):
    """Create one UI-managed automation."""

    command = CREATE
    admin_only = True
    editor = AUTOMATIONS
