"""Spook - Your homie."""

from ......writing.managed_editor import AUTOMATIONS
from ....editor.capabilities import DELETE_AUTOMATION
from ....editor.documents import DeleteCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one existing UI-managed automation."""

    command = DELETE_AUTOMATION
    admin_only = True
    editor = AUTOMATIONS
