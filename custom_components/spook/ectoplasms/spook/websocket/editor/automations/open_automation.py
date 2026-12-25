"""Spook - Your homie."""

from ......writing.managed_editor import AUTOMATIONS
from ....editor.capabilities import OPEN_AUTOMATION
from ....editor.documents import OpenCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(OpenCommand):
    """Open one existing UI-managed automation."""

    command = OPEN_AUTOMATION
    admin_only = True
    editor = AUTOMATIONS
