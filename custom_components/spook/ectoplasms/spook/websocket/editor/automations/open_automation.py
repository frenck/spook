"""Spook - Your homie."""

from ......writing.managed_editor import AUTOMATIONS
from ....editor.documents import OpenCommand
from ....editor.session import OPEN_AUTOMATION


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(OpenCommand):
    """Open one existing UI-managed automation."""

    command = OPEN_AUTOMATION
    admin_only = True
    editor = AUTOMATIONS
