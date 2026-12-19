"""Spook - Your homie."""

from ......writing.managed_editor import AUTOMATIONS
from ....editor.documents import SaveCommand
from ....editor.session import SAVE_AUTOMATION


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(SaveCommand):
    """Save one existing UI-managed automation."""

    command = SAVE_AUTOMATION
    admin_only = True
    editor = AUTOMATIONS
