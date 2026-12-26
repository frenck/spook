"""Spook - Your homie."""

from ......writing.managed_editor import SCENES
from ....editor.capabilities import DELETE_SCENE
from ....editor.documents import DeleteCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one existing UI-managed scene."""

    command = DELETE_SCENE
    admin_only = True
    editor = SCENES
