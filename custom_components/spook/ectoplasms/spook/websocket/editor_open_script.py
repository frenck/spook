"""Spook - Your homie."""

from ....writing.managed_editor import SCRIPTS
from ..editor import OPEN_SCRIPT, OpenCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(OpenCommand):
    """Open one existing UI-managed script."""

    command = OPEN_SCRIPT
    admin_only = True
    editor = SCRIPTS
