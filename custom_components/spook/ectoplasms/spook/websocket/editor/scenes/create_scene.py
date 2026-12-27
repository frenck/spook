"""Spook - Your homie."""

from ......writing.managed_editor import SCENES
from ....editor.capabilities import CREATE_SCENE
from ....editor.documents import CreateCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(CreateCommand):
    """Create one UI-managed scene."""

    command = CREATE_SCENE
    admin_only = True
    editor = SCENES
