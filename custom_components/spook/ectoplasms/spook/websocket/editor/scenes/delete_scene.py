"""Spook - Your homie."""

from ......writing.managed_editor import SCENES
from ....editor.documents import DeleteCommand
from ....editor.session import DELETE_SCENE


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one existing UI-managed scene."""

    command = DELETE_SCENE
    admin_only = True
    editor = SCENES
