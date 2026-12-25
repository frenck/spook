"""Spook - Your homie."""

from ......writing.managed_editor import AUTOMATIONS
from ....editor.capabilities import SAVE_AUTOMATION
from ....editor.documents import SaveCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(SaveCommand):
    """Save one existing UI-managed automation."""

    command = SAVE_AUTOMATION
    admin_only = True
    editor = AUTOMATIONS
