"""Spook - Your homie."""

from ......writing.managed_editor import AUTOMATIONS
from ....editor.capabilities import CREATE_AUTOMATION
from ....editor.documents import CreateCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(CreateCommand):
    """Create one UI-managed automation."""

    command = CREATE_AUTOMATION
    admin_only = True
    editor = AUTOMATIONS
