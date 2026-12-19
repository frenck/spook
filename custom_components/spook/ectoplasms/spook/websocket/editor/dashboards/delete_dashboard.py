"""Delete a managed dashboard by revision."""

from ......dashboards.editor import DASHBOARDS
from ....editor.documents import DeleteCommand
from ....editor.session import DELETE_DASHBOARD


# pylint: disable-next=too-few-public-methods
class SpookWebSocketCommand(DeleteCommand):
    """Delete one named dashboard."""

    command = DELETE_DASHBOARD
    admin_only = True
    editor = DASHBOARDS
