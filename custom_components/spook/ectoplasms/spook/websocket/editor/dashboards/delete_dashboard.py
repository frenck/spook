"""Delete a managed dashboard by revision."""

from ......dashboards.editor import DASHBOARDS
from ....editor.capabilities import DELETE_DASHBOARD
from ....editor.documents import DeleteCommand


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one named dashboard."""

    command = DELETE_DASHBOARD
    admin_only = True
    editor = DASHBOARDS
