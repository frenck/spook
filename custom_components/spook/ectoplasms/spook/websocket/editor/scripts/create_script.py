"""Spook - Your homie."""

from ......writing.managed_editor import SCRIPTS
from ....editor.documents import CreateCommand
from ....editor.session import CREATE_SCRIPT


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(CreateCommand):
    """Create one UI-managed script."""

    command = CREATE_SCRIPT
    admin_only = True
    editor = SCRIPTS
