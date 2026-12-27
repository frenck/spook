"""Spook - Your homie."""

from ......writing.managed_editor import SCRIPTS
from ....editor.capabilities import OPEN_SCRIPT
from ....editor.documents import OpenCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(OpenCommand):
    """Open one existing UI-managed script."""

    command = OPEN_SCRIPT
    admin_only = True
    editor = SCRIPTS
