"""Spook - Your homie."""

from ....writing.managed_editor import AUTOMATIONS
from ..editor import OPEN, OpenCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(OpenCommand):
    """Open one existing UI-managed automation."""

    command = OPEN
    admin_only = True
    editor = AUTOMATIONS
