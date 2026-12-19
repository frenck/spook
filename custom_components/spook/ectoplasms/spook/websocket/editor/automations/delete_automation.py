"""Spook - Your homie."""

from ......writing.managed_editor import AUTOMATIONS
from ....editor.documents import DeleteCommand
from ....editor.session import DELETE_AUTOMATION


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one existing UI-managed automation."""

    command = DELETE_AUTOMATION
    admin_only = True
    editor = AUTOMATIONS
