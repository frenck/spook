"""Spook - Your homie."""

from ......writing.managed_editor import SCENES
from ....editor.capabilities import OPEN_SCENE
from ....editor.documents import OpenCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(OpenCommand):
    """Open one existing UI-managed scene."""

    command = OPEN_SCENE
    admin_only = True
    editor = SCENES
