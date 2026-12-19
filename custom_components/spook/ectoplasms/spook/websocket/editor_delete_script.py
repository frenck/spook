"""Spook - Your homie."""

from ....writing.managed_editor import SCRIPTS
from ..editor import DELETE_SCRIPT, DeleteCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one existing UI-managed script."""

    command = DELETE_SCRIPT
    admin_only = True
    editor = SCRIPTS
