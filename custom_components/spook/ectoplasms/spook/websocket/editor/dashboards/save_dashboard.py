"""Spook - Your homie."""

from ......dashboards.editor import DASHBOARDS
from ....editor.documents import SaveCommand
from ....editor.session import SAVE_DASHBOARD


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(SaveCommand):
    """Save one existing UI-managed dashboard."""

    command = SAVE_DASHBOARD
    admin_only = True
    editor = DASHBOARDS
