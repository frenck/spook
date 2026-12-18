"""Spook - Your homie."""

from ....writing.managed_editor import AUTOMATIONS
from ..editor import SAVE, SaveCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(SaveCommand):
    """Save one existing UI-managed automation."""

    command = SAVE
    admin_only = True
    editor = AUTOMATIONS
