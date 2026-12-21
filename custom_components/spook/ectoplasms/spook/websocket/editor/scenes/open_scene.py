"""Spook - Your homie."""

from ......writing.managed_editor import SCENES
from ....editor.documents import OpenCommand
from ....editor.session import OPEN_SCENE


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(OpenCommand):
    """Open one existing UI-managed scene."""

    command = OPEN_SCENE
    admin_only = True
    editor = SCENES
