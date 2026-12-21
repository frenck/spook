"""Spook - Your homie."""

from ......writing.managed_editor import SCENES
from ....editor.documents import SaveCommand
from ....editor.session import SAVE_SCENE


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(SaveCommand):
    """Save one existing UI-managed scene."""

    command = SAVE_SCENE
    admin_only = True
    editor = SCENES
