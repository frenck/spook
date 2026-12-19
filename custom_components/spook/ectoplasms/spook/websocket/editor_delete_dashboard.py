"""Delete a managed dashboard by revision."""

from ....dashboards.editor import DASHBOARDS
from ..editor import DELETE_DASHBOARD, DeleteCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one named dashboard."""

    command = DELETE_DASHBOARD
    admin_only = True
    editor = DASHBOARDS
