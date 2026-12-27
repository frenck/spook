"""Spook - Your homie."""

from ......writing.managed_editor import SCRIPTS
from ....editor.capabilities import SAVE_SCRIPT
from ....editor.documents import SaveCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(SaveCommand):
    """Save one existing UI-managed script."""

    command = SAVE_SCRIPT
    admin_only = True
    editor = SCRIPTS
