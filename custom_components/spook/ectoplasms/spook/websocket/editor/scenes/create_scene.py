"""Spook - Your homie."""

from ......writing.managed_editor import SCENES
from ....editor.documents import CreateCommand
from ....editor.session import CREATE_SCENE


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(CreateCommand):
    """Create one UI-managed scene."""

    command = CREATE_SCENE
    admin_only = True
    editor = SCENES
