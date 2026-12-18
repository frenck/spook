"""Spook - Your homie."""

from ....dashboards.editor import DASHBOARDS
from ..editor import SAVE_DASHBOARD, SaveCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(SaveCommand):
    """Save one existing UI-managed dashboard."""

    command = SAVE_DASHBOARD
    admin_only = True
    editor = DASHBOARDS
