"""Spook - Your homie."""

from ....writing.managed_editor import AUTOMATIONS
from ..editor import DELETE, DeleteCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one existing UI-managed automation."""

    command = DELETE
    admin_only = True
    editor = AUTOMATIONS
